// SA Game-Ready Quality Gate: deterministic checks before handing a motion to game runtime.
import { readSkel, writeSkel, type SkelAnimation, type SkelDoc } from '../skel/codec.ts';
import {
  animationDuration,
  evaluateWorldTransforms,
  FPS,
  sampleAnimationLocalDeltas,
  shortestAngleDelta,
  upsertAnimation,
} from '../skel/timeline.ts';
import type { RigProfile } from '../rig/types.ts';

export type QaFinding = {
  code: string;
  severity: 'error' | 'warn' | 'info';
  message: string;
  time?: number;
  bone?: string;
};

export type QaReport = {
  passed: boolean;
  score: number; // 0..100
  duration: number;
  frameCount: number;
  roundTripBytes: number;
  findings: QaFinding[];
  metrics: {
    loopRotErrDeg: number;
    loopPosErrPx: number;
    maxFootPenetrationPx: number;
    maxFootSlidePx: number;
    maxJointOvershootDeg: number;
    eventCount: number;
    anchorPresentCount: number;
    anchorExpectedCount: number;
  };
};

export function runSaGameReadyGate(
  baseDoc: SkelDoc,
  rig: RigProfile,
  anim: SkelAnimation,
  options: { loop: boolean; lockRoot?: boolean; allowedEnvelopeFactor?: number } = { loop: false },
): QaReport {
  const findings: QaFinding[] = [];
  const lockRoot = options.lockRoot ?? true;
  const envFactor = options.allowedEnvelopeFactor ?? 1.6;
  const duration = animationDuration(anim);
  const frameCount = Math.max(1, Math.round(duration * FPS) + 1);

  // 1) Spine 3.8.75 binary round-trip integrity.
  let roundTripBytes = 0;
  try {
    if (baseDoc.version !== '3.8.75') {
      findings.push({ code: 'VERSION_MISMATCH', severity: 'warn', message: `骨架版本为 ${baseDoc.version ?? '未知'}，SA 推荐使用 3.8.75` });
    }
    const clone = structuredClone(baseDoc);
    upsertAnimation(clone, structuredClone(anim), true);
    const bytes = writeSkel(clone);
    roundTripBytes = bytes.byteLength;
    const reparsed = readSkel(bytes);
    if (!reparsed.animations.some((a) => a.name === anim.name)) {
      findings.push({ code: 'ROUNDTRIP_MISSING', severity: 'error', message: '重新解析 .skel 后未找到新动作' });
    }
  } catch (err) {
    findings.push({ code: 'ROUNDTRIP_FAILED', severity: 'error', message: `二进制写回失败：${err instanceof Error ? err.message : String(err)}` });
  }

  // 2) Duration & 30fps alignment check.
  if (duration < 0.15) {
    findings.push({ code: 'DURATION_TOO_SHORT', severity: 'error', message: `动作时长过短 (${duration.toFixed(3)}s)` });
  } else if (duration > 10) {
    findings.push({ code: 'DURATION_TOO_LONG', severity: 'warn', message: `动作时长偏长 (${duration.toFixed(2)}s)，注意 SA 战斗节奏` });
  }
  let offGridCount = 0;
  for (const bt of anim.bones) {
    for (const tl of bt.timelines) {
      for (const f of tl.frames) {
        const t = Number(f.values[0]);
        if (Math.abs(t * FPS - Math.round(t * FPS)) > 0.05) offGridCount += 1;
      }
    }
  }
  if (offGridCount > 0) {
    findings.push({ code: 'FPS_OFF_GRID', severity: 'warn', message: `有 ${offGridCount} 个关键帧未对齐 30fps 整数帧` });
  }

  // 3) SA zero-event convention.
  if (anim.events.length > 0) {
    findings.push({ code: 'UNEXPECTED_EVENTS', severity: 'error', message: `检测到 ${anim.events.length} 个 Spine Event（SA 实测 0/46 实体使用事件帧）` });
  }

  // 4) SA engine anchor bones check.
  const anchorPresent = rig.anchors.filter((a) => anim.bones.some((b) => b.bone === a.boneIndex)).length;
  if (rig.anchors.length > 0 && anchorPresent < rig.anchors.length) {
    findings.push({
      code: 'ANCHOR_MISSING',
      severity: 'warn',
      message: `SA 挂点骨仅同步了 ${anchorPresent}/${rig.anchors.length} 个（HeadPosiAnim/BoxCenterAnim/RolePosiAnim）`,
    });
  }

  // 5) Root lock check.
  if (lockRoot) {
    const rootAnim = anim.bones.find((b) => b.bone === 0);
    if (rootAnim) {
      findings.push({ code: 'ROOT_MOVED', severity: 'error', message: '战斗原地动作检测到 root 根骨运动轨迹' });
    }
  }

  // 6) Loop seam continuity check.
  const l0 = sampleAnimationLocalDeltas(baseDoc, anim, 0);
  const lEnd = sampleAnimationLocalDeltas(baseDoc, anim, duration);
  let loopRotErrDeg = 0;
  let loopPosErrPx = 0;
  for (let b = 0; b < baseDoc.bones.length; b += 1) {
    const rErr = Math.abs(shortestAngleDelta(l0[b].rotate, lEnd[b].rotate));
    const pErr = Math.hypot(lEnd[b].x - l0[b].x, lEnd[b].y - l0[b].y);
    if (rErr > loopRotErrDeg) loopRotErrDeg = rErr;
    if (pErr > loopPosErrPx) loopPosErrPx = pErr;
  }
  if (options.loop && (loopRotErrDeg > 2.5 || loopPosErrPx > 1.5)) {
    findings.push({
      code: 'LOOP_SEAM',
      severity: loopRotErrDeg > 8 || loopPosErrPx > 4 ? 'error' : 'warn',
      message: `循环首尾存在跳变（旋转差 ${loopRotErrDeg.toFixed(1)}° / 位移差 ${loopPosErrPx.toFixed(1)}px）`,
    });
  }

  // 7) Ground penetration, foot slide & joint envelope check across sampled frames.
  let maxFootPenetrationPx = 0;
  let maxFootSlidePx = 0;
  let maxJointOvershootDeg = 0;
  let penTime = 0;
  let worstJoint = '';
  const footIndices = [rig.roles.l_foot, rig.roles.r_foot, rig.roles.l_toe, rig.roles.r_toe].filter((i): i is number => i !== undefined);
  const coreIndices = new Set(Object.values(rig.roles).filter((i): i is number => typeof i === 'number'));
  let prevFootX = new Map<number, number>();
  let prevFootNearGround = new Map<number, boolean>();
  const groundTol = Math.max(8, rig.characterHeight * 0.05);

  const steps = Math.max(2, Math.min(90, frameCount));
  for (let s = 0; s < steps; s += 1) {
    const t = (duration * s) / Math.max(1, steps - 1);
    const locals = sampleAnimationLocalDeltas(baseDoc, anim, t);
    const world = evaluateWorldTransforms(baseDoc, locals);

    for (const fi of footIndices) {
      const w = world[fi];
      const pen = rig.groundY - w.worldY;
      if (pen > maxFootPenetrationPx) {
        maxFootPenetrationPx = pen;
        penTime = t;
      }
      const nearGround = Math.abs(w.worldY - rig.groundY) < groundTol;
      if (s > 0 && nearGround && prevFootNearGround.get(fi)) {
        const slide = Math.abs(w.worldX - (prevFootX.get(fi) ?? w.worldX));
        if (slide > maxFootSlidePx) maxFootSlidePx = slide;
      }
      prevFootX.set(fi, w.worldX);
      prevFootNearGround.set(fi, nearGround);
    }

    for (const bi of coreIndices) {
      const env = rig.envelopes[bi];
      if (!env || bi === 0) continue;
      const rot = locals[bi].rotate;
      const center = (Math.min(env.rotMin, -45) + Math.max(env.rotMax, 45)) * 0.5;
      const half = Math.max(20, ((Math.max(env.rotMax, 45) - Math.min(env.rotMin, -45)) * 0.5) * envFactor);
      const overshoot = Math.max(0, Math.abs(rot - center) - half);
      if (overshoot > maxJointOvershootDeg) {
        maxJointOvershootDeg = overshoot;
        worstJoint = baseDoc.bones[bi].name ?? `#${bi}`;
      }
    }
  }

  if (maxFootPenetrationPx > 14) {
    findings.push({
      code: 'GROUND_PENETRATION',
      severity: maxFootPenetrationPx > 28 ? 'error' : 'warn',
      message: `t=${penTime.toFixed(2)}s 脚底低于基准地面 ${maxFootPenetrationPx.toFixed(1)}px`,
      time: penTime,
    });
  }
  if (maxFootSlidePx > 14) {
    findings.push({
      code: 'FOOT_SLIDE',
      severity: 'warn',
      message: `支撑相单帧脚部水平滑步最大 ${maxFootSlidePx.toFixed(1)}px`,
    });
  }
  if (maxJointOvershootDeg > 10) {
    findings.push({
      code: 'JOINT_OVERSHOOT',
      severity: maxJointOvershootDeg > 35 ? 'error' : 'warn',
      message: `骨骼 ${worstJoint} 超出模板历史安全角范围约 ${maxJointOvershootDeg.toFixed(1)}°`,
      bone: worstJoint,
    });
  }

  // 8) Hidden FX slots safety check.
  const unexpectedHidden = anim.slots.filter((s) => {
    const slotName = baseDoc.slots[s.slot]?.name ?? '';
    return rig.hiddenSlotNames.includes(slotName);
  });
  if (unexpectedHidden.length > 0) {
    findings.push({
      code: 'HIDDEN_SLOT_TOUCHED',
      severity: 'info',
      message: `包含 ${unexpectedHidden.length} 个隐藏/特效槽位轨（变体保留原显隐通常正常）`,
    });
  }

  const errors = findings.filter((f) => f.severity === 'error').length;
  const warns = findings.filter((f) => f.severity === 'warn').length;
  const score = Math.max(0, Math.min(100, 100 - errors * 25 - warns * 8));

  return {
    passed: errors === 0,
    score,
    duration,
    frameCount,
    roundTripBytes,
    findings,
    metrics: {
      loopRotErrDeg: Number(loopRotErrDeg.toFixed(2)),
      loopPosErrPx: Number(loopPosErrPx.toFixed(2)),
      maxFootPenetrationPx: Number(maxFootPenetrationPx.toFixed(2)),
      maxFootSlidePx: Number(maxFootSlidePx.toFixed(2)),
      maxJointOvershootDeg: Number(maxJointOvershootDeg.toFixed(2)),
      eventCount: anim.events.length,
      anchorPresentCount: anchorPresent,
      anchorExpectedCount: rig.anchors.length,
    },
  };
}
