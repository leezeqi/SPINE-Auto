// Deterministic MotionSpec + RigProfile -> Spine 3.8.75 SkelAnimation compiler.
import type { SkelAnimation, SkelDeform, SkelDoc, SkelFrame, SkelTimeline } from '../skel/codec.ts';
import { setupWorldTransforms } from '../skel/pose.ts';
import {
  animationDuration,
  BONE_ROTATE,
  BONE_SCALE,
  BONE_SHEAR,
  BONE_TRANSLATE,
  cubicBezierYForX,
  decimateLinearFrames,
  evaluateWorldTransforms,
  FPS,
  FRAME_DT,
  normalizeAngleDeg,
  sampleAnimationLocalDeltas,
  shortestAngleDelta,
  type BonePoseLocal,
} from '../skel/timeline.ts';
import type { CoreBoneRole, RigProfile } from '../rig/types.ts';
import { EASING_BEZIERS, type BoneEdit, type EasingName, type Keypose, type MotionSpec, type TimeWarpPoint } from '../motion-spec/types.ts';
import { inferBendDir, solveTwoBoneIk } from './ik.ts';
import { bakeSecondaryPhysics, type PhysicsPostTune } from './physics.ts';

export type CompilePostTune = {
  speedScale?: number;      // 0.4..2.0 (default 1)
  amplitudeScale?: number;  // 0.3..2.0 (default 1)
  loopOverride?: boolean;
  envelopeScale?: number;   // Allowed expansion beyond P5-P95 (default 1.35)
  physics?: PhysicsPostTune;
  skipPhysics?: boolean;
};

function evalEasing(easing: EasingName, bezier: [number, number, number, number] | null | undefined, u: number): number {
  const x = Math.max(0, Math.min(1, u));
  if (easing === 'linear') return x;
  if (easing === 'stepped') return x >= 1 ? 1 : 0;
  const tuple = bezier ?? EASING_BEZIERS[easing] ?? EASING_BEZIERS.easeInOut;
  return cubicBezierYForX(tuple[0], tuple[1], tuple[2], tuple[3], x);
}

/** Maps a target time `dstTime` back to source animation time using piecewise linear timeWarp. */
export function invertTimeWarp(dstTime: number, timeWarp: TimeWarpPoint[], srcDuration: number, dstDuration: number): number {
  if (!timeWarp || timeWarp.length < 2) {
    return dstDuration > 1e-5 ? (dstTime / dstDuration) * srcDuration : 0;
  }
  const sorted = timeWarp.slice().sort((a, b) => a.dstTime - b.dstTime);
  if (dstTime <= sorted[0].dstTime) return Math.max(0, Math.min(srcDuration, sorted[0].srcTime));
  const last = sorted[sorted.length - 1];
  if (dstTime >= last.dstTime) return Math.max(0, Math.min(srcDuration, last.srcTime));
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    if (dstTime >= p0.dstTime && dstTime <= p1.dstTime) {
      const span = p1.dstTime - p0.dstTime;
      const u = span > 1e-5 ? (dstTime - p0.dstTime) / span : 0;
      return Math.max(0, Math.min(srcDuration, p0.srcTime + (p1.srcTime - p0.srcTime) * u));
    }
  }
  return 0;
}

/** Maps a source time `srcTime` forward to target time using piecewise linear timeWarp. */
export function forwardTimeWarp(srcTime: number, timeWarp: TimeWarpPoint[], srcDuration: number, dstDuration: number): number {
  if (!timeWarp || timeWarp.length < 2) {
    return srcDuration > 1e-5 ? (srcTime / srcDuration) * dstDuration : 0;
  }
  const sorted = timeWarp.slice().sort((a, b) => a.srcTime - b.srcTime);
  if (srcTime <= sorted[0].srcTime) return Math.max(0, Math.min(dstDuration, sorted[0].dstTime));
  const last = sorted[sorted.length - 1];
  if (srcTime >= last.srcTime) return Math.max(0, Math.min(dstDuration, last.dstTime));
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    if (srcTime >= p0.srcTime && srcTime <= p1.srcTime) {
      const span = p1.srcTime - p0.srcTime;
      const u = span > 1e-5 ? (srcTime - p0.srcTime) / span : 0;
      return Math.max(0, Math.min(dstDuration, p0.dstTime + (p1.dstTime - p0.dstTime) * u));
    }
  }
  return 0;
}

function getBoneEditMap(kp: Keypose): Map<CoreBoneRole, BoneEdit> {
  const m = new Map<CoreBoneRole, BoneEdit>();
  for (const b of kp.bones) m.set(b.role, b);
  return m;
}

function sampleKeyposesAt(keyposes: Keypose[], t: number, additive: boolean): Map<CoreBoneRole, { rot: number; tx?: number; ty?: number; sx?: number; sy?: number }> {
  const out = new Map<CoreBoneRole, { rot: number; tx?: number; ty?: number; sx?: number; sy?: number }>();
  if (!keyposes.length) return out;
  const sorted = keyposes;
  if (t <= sorted[0].time || sorted.length === 1) {
    for (const b of sorted[0].bones) out.set(b.role, { rot: b.rotDeg, tx: b.tx, ty: b.ty, sx: b.sx, sy: b.sy });
    return out;
  }
  const last = sorted[sorted.length - 1];
  if (t >= last.time) {
    for (const b of last.bones) out.set(b.role, { rot: b.rotDeg, tx: b.tx, ty: b.ty, sx: b.sx, sy: b.sy });
    return out;
  }

  let lo = 0;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    if (t >= sorted[i].time && t <= sorted[i + 1].time) { lo = i; break; }
  }
  const k0 = sorted[lo];
  const k1 = sorted[lo + 1];
  const span = k1.time - k0.time;
  const u = span > 1e-6 ? evalEasing(k0.easingOut, k0.bezier, (t - k0.time) / span) : 0;
  const m0 = getBoneEditMap(k0);
  const m1 = getBoneEditMap(k1);
  const roles = new Set<CoreBoneRole>([...m0.keys(), ...m1.keys()]);
  for (const role of roles) {
    const a = m0.get(role);
    const b = m1.get(role);
    const r0 = a?.rotDeg ?? 0;
    const r1 = b?.rotDeg ?? 0;
    const rot = additive ? r0 + (r1 - r0) * u : r0 + shortestAngleDelta(r0, r1) * u;
    const entry: { rot: number; tx?: number; ty?: number; sx?: number; sy?: number } = { rot };
    if (a?.tx !== undefined || b?.tx !== undefined) entry.tx = (a?.tx ?? 0) + ((b?.tx ?? 0) - (a?.tx ?? 0)) * u;
    if (a?.ty !== undefined || b?.ty !== undefined) entry.ty = (a?.ty ?? 0) + ((b?.ty ?? 0) - (a?.ty ?? 0)) * u;
    if (a?.sx !== undefined || b?.sx !== undefined) entry.sx = (a?.sx ?? 1) + ((b?.sx ?? 1) - (a?.sx ?? 1)) * u;
    if (a?.sy !== undefined || b?.sy !== undefined) entry.sy = (a?.sy ?? 1) + ((b?.sy ?? 1) - (a?.sy ?? 1)) * u;
    out.set(role, entry);
  }
  return out;
}

function sampleIkGoalsAt(keyposes: Keypose[], t: number): Array<{ effector: 'l_foot' | 'r_foot' | 'l_hand' | 'r_hand'; targetX: number; targetY: number; weight: number; pinToGround?: boolean; bendDir?: 1 | -1 }> {
  const withIk = keyposes.filter((k) => k.ikGoals?.length);
  if (!withIk.length) return [];
  if (t <= withIk[0].time) return withIk[0].ikGoals!;
  const last = withIk[withIk.length - 1];
  if (t >= last.time) return last.ikGoals!;
  let lo = 0;
  for (let i = 0; i < withIk.length - 1; i += 1) {
    if (t >= withIk[i].time && t <= withIk[i + 1].time) { lo = i; break; }
  }
  const k0 = withIk[lo];
  const k1 = withIk[lo + 1];
  const u = k1.time - k0.time > 1e-5 ? evalEasing(k0.easingOut, k0.bezier, (t - k0.time) / (k1.time - k0.time)) : 0;
  const effs = new Set([...(k0.ikGoals ?? []).map((g) => g.effector), ...(k1.ikGoals ?? []).map((g) => g.effector)]);
  const out: Array<{ effector: 'l_foot' | 'r_foot' | 'l_hand' | 'r_hand'; targetX: number; targetY: number; weight: number; pinToGround?: boolean; bendDir?: 1 | -1 }> = [];
  for (const eff of effs) {
    const a = k0.ikGoals?.find((g) => g.effector === eff);
    const b = k1.ikGoals?.find((g) => g.effector === eff);
    if (!a && !b) continue;
    const g0 = a ?? { ...b!, weight: 0 };
    const g1 = b ?? { ...a!, weight: 0 };
    out.push({
      effector: eff,
      targetX: g0.targetX + (g1.targetX - g0.targetX) * u,
      targetY: g0.targetY + (g1.targetY - g0.targetY) * u,
      weight: g0.weight + (g1.weight - g0.weight) * u,
      pinToGround: u < 0.5 ? g0.pinToGround : g1.pinToGround,
      bendDir: g0.bendDir ?? g1.bendDir,
    });
  }
  return out;
}

function clampToEnvelope(value: number, pMin: number, pMax: number, scale: number, hardMin: number, hardMax: number): number {
  const center = (pMin + pMax) * 0.5;
  const half = Math.max(12, ((pMax - pMin) * 0.5) * scale);
  const lo = Math.max(hardMin, center - half);
  const hi = Math.min(hardMax, center + half);
  return Math.max(lo, Math.min(hi, value));
}

function remapDeform(deform: SkelDeform[], timeWarp: TimeWarpPoint[], srcDuration: number, dstDuration: number): SkelDeform[] {
  const cloned = structuredClone(deform);
  for (const d of cloned) {
    for (const s of d.slots) {
      for (const a of s.attachments) {
        for (const f of a.frames) {
          f.time = Number((Math.round(forwardTimeWarp(f.time, timeWarp, srcDuration, dstDuration) * FPS) / FPS).toFixed(5));
        }
        a.frames.sort((x, y) => x.time - y.time);
        if (a.frames.length) a.frames[a.frames.length - 1].curve = null;
      }
    }
  }
  return cloned;
}

function buildBoneTimelines(
  doc: SkelDoc,
  sampledLocals: BonePoseLocal[][],
  times: number[],
): SkelAnimation['bones'] {
  const bones: SkelAnimation['bones'] = [];
  for (let b = 0; b < doc.bones.length; b += 1) {
    const timelines: SkelTimeline[] = [];

    const hasRot = sampledLocals.some((f) => Math.abs(f[b].rotate) > 0.05);
    if (hasRot) {
      const rotFrames: SkelFrame[] = sampledLocals.map((f, i) => ({
        values: [times[i], Number(f[b].rotate.toFixed(3))],
        curve: i < sampledLocals.length - 1 ? { type: 0, bezier: null } : null,
      }));
      timelines.push({ type: BONE_ROTATE, frames: decimateLinearFrames(rotFrames, [0.18]) });
    }

    const hasTrans = sampledLocals.some((f) => Math.abs(f[b].x) > 0.05 || Math.abs(f[b].y) > 0.05);
    if (hasTrans) {
      const tFrames: SkelFrame[] = sampledLocals.map((f, i) => ({
        values: [times[i], Number(f[b].x.toFixed(3)), Number(f[b].y.toFixed(3))],
        curve: i < sampledLocals.length - 1 ? { type: 0, bezier: null } : null,
      }));
      timelines.push({ type: BONE_TRANSLATE, frames: decimateLinearFrames(tFrames, [0.12, 0.12]) });
    }

    const hasScale = sampledLocals.some((f) => Math.abs(f[b].scaleX - 1) > 0.004 || Math.abs(f[b].scaleY - 1) > 0.004);
    if (hasScale) {
      const sFrames: SkelFrame[] = sampledLocals.map((f, i) => ({
        values: [times[i], Number(f[b].scaleX.toFixed(4)), Number(f[b].scaleY.toFixed(4))],
        curve: i < sampledLocals.length - 1 ? { type: 0, bezier: null } : null,
      }));
      timelines.push({ type: BONE_SCALE, frames: decimateLinearFrames(sFrames, [0.004, 0.004]) });
    }

    const hasShear = sampledLocals.some((f) => Math.abs(f[b].shearX) > 0.05 || Math.abs(f[b].shearY) > 0.05);
    if (hasShear) {
      const shFrames: SkelFrame[] = sampledLocals.map((f, i) => ({
        values: [times[i], Number(f[b].shearX.toFixed(3)), Number(f[b].shearY.toFixed(3))],
        curve: i < sampledLocals.length - 1 ? { type: 0, bezier: null } : null,
      }));
      timelines.push({ type: BONE_SHEAR, frames: decimateLinearFrames(shFrames, [0.2, 0.2]) });
    }

    if (timelines.length) bones.push({ bone: b, timelines });
  }
  return bones;
}

/**
 * Compiles a MotionSpec onto `doc` using `rig`, returning a clean 30fps SA-compatible SkelAnimation.
 * Never mutates `doc`.
 */
export function compileMotionSpec(
  doc: SkelDoc,
  rig: RigProfile,
  spec: MotionSpec,
  postTune: CompilePostTune = {},
): SkelAnimation {
  const speedScale = Math.max(0.4, Math.min(2.0, postTune.speedScale ?? 1));
  const ampScale = Math.max(0.3, Math.min(2.2, (spec.amplitudeScale ?? 1) * (postTune.amplitudeScale ?? 1)));
  const loop = postTune.loopOverride ?? spec.loop;
  const envScale = Math.max(1.0, Math.min(2.5, postTune.envelopeScale ?? 1.45));

  const baseAnim = spec.baseAnimationName ? doc.animations.find((a) => a.name === spec.baseAnimationName) : undefined;
  const srcDuration = baseAnim ? Math.max(FRAME_DT, animationDuration(baseAnim)) : spec.duration;
  const dstDurationRaw = Math.max(0.25, spec.duration / speedScale);
  const frameCount = Math.max(3, Math.round(dstDurationRaw * FPS) + 1);
  const dstDuration = (frameCount - 1) * FRAME_DT;
  const times = Array.from({ length: frameCount }, (_, i) => Number((i * FRAME_DT).toFixed(5)));

  const setupWorld = setupWorldTransforms(doc);
  const sortedKeyposes = spec.keyposes.slice().sort((a, b) => a.time - b.time);
  const roleBoneMap = new Map<CoreBoneRole, number>();
  for (const [role, idx] of Object.entries(rig.roles)) {
    if (typeof idx === 'number') roleBoneMap.set(role as CoreBoneRole, idx);
  }
  const coreBoneIndices = new Set<number>(roleBoneMap.values());
  const secondaryBoneSet = new Set<number>(rig.secondaryChains.flatMap((c) => c.bones));
  const hiddenBoneSet = new Set<number>(rig.hiddenBoneIndices);
  const anchorBoneSet = new Set<number>(rig.anchors.map((a) => a.boneIndex));

  // Precompute natural IK bend directions from setup pose.
  const ikChains = {
    l_foot: [rig.roles.l_thigh, rig.roles.l_shin, rig.roles.l_foot],
    r_foot: [rig.roles.r_thigh, rig.roles.r_shin, rig.roles.r_foot],
    l_hand: [rig.roles.l_upper_arm, rig.roles.l_forearm, rig.roles.l_hand],
    r_hand: [rig.roles.r_upper_arm, rig.roles.r_forearm, rig.roles.r_hand],
  } as const;
  const defaultBend = {
    l_foot: ikChains.l_foot.every((i) => i !== undefined) ? inferBendDir(doc, ikChains.l_foot[0]!, ikChains.l_foot[1]!, ikChains.l_foot[2]!, setupWorld) : 1,
    r_foot: ikChains.r_foot.every((i) => i !== undefined) ? inferBendDir(doc, ikChains.r_foot[0]!, ikChains.r_foot[1]!, ikChains.r_foot[2]!, setupWorld) : 1,
    l_hand: ikChains.l_hand.every((i) => i !== undefined) ? inferBendDir(doc, ikChains.l_hand[0]!, ikChains.l_hand[1]!, ikChains.l_hand[2]!, setupWorld) : -1,
    r_hand: ikChains.r_hand.every((i) => i !== undefined) ? inferBendDir(doc, ikChains.r_hand[0]!, ikChains.r_hand[1]!, ikChains.r_hand[2]!, setupWorld) : -1,
  };

  // Scale timeWarp to match postTune.speedScale.
  const scaledTimeWarp: TimeWarpPoint[] = (spec.timeWarp?.length >= 2 ? spec.timeWarp : [{ srcTime: 0, dstTime: 0 }, { srcTime: srcDuration, dstTime: spec.duration }])
    .map((p) => ({ srcTime: p.srcTime, dstTime: p.dstTime / speedScale }));

  // 1) Sample core poses per 30fps frame.
  const sampledLocals: BonePoseLocal[][] = [];
  for (let i = 0; i < frameCount; i += 1) {
    const t = times[i];
    const specT = t * speedScale;
    let locals: BonePoseLocal[];
    if (baseAnim && spec.additiveOverBase) {
      const srcT = invertTimeWarp(t, scaledTimeWarp, srcDuration, dstDuration);
      locals = sampleAnimationLocalDeltas(doc, baseAnim, srcT);
      // Scale base motion gently around setup when user changes amplitudeScale (skipping root/anchors/hidden).
      if (Math.abs(ampScale - 1) > 0.01) {
        for (let b = 0; b < locals.length; b += 1) {
          if (b === 0 || anchorBoneSet.has(b) || hiddenBoneSet.has(b)) continue;
          locals[b].rotate *= ampScale;
          if (b === rig.roles.pelvis) {
            locals[b].x *= ampScale;
            locals[b].y *= ampScale;
          }
        }
      }
      const addMap = sampleKeyposesAt(sortedKeyposes, specT, true);
      for (const [role, delta] of addMap.entries()) {
        const boneIdx = roleBoneMap.get(role);
        if (boneIdx === undefined || (spec.lockRoot && boneIdx === 0)) continue;
        locals[boneIdx].rotate += delta.rot * ampScale;
        if (delta.tx !== undefined) locals[boneIdx].x += delta.tx * ampScale;
        if (delta.ty !== undefined) locals[boneIdx].y += delta.ty * ampScale;
        if (delta.sx !== undefined) locals[boneIdx].scaleX *= 1 + (delta.sx - 1) * ampScale;
        if (delta.sy !== undefined) locals[boneIdx].scaleY *= 1 + (delta.sy - 1) * ampScale;
      }
    } else {
      locals = doc.bones.map(() => ({ rotate: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0 }));
      const poseMap = sampleKeyposesAt(sortedKeyposes, specT, false);
      for (const [role, edit] of poseMap.entries()) {
        const boneIdx = roleBoneMap.get(role);
        if (boneIdx === undefined || (spec.lockRoot && boneIdx === 0)) continue;
        locals[boneIdx].rotate = edit.rot * ampScale;
        if (edit.tx !== undefined) locals[boneIdx].x = edit.tx * ampScale;
        if (edit.ty !== undefined) locals[boneIdx].y = edit.ty * ampScale;
        if (edit.sx !== undefined) locals[boneIdx].scaleX = 1 + (edit.sx - 1) * ampScale;
        if (edit.sy !== undefined) locals[boneIdx].scaleY = 1 + (edit.sy - 1) * ampScale;
      }
    }

    // 2) Clamp core bones softly against template P5-P95 envelope (keeps limbs natural, allows stylized swings).
    for (const boneIdx of coreBoneIndices) {
      if (boneIdx === 0 || anchorBoneSet.has(boneIdx)) continue;
      const env = rig.envelopes[boneIdx];
      if (!env) continue;
      const envSpan = env.rotMax - env.rotMin;
      if (envSpan < 5 && !spec.additiveOverBase) {
        // Still allow expressive motion when base animations barely moved this bone.
        locals[boneIdx].rotate = Math.max(-130, Math.min(130, normalizeAngleDeg(locals[boneIdx].rotate)));
      } else {
        locals[boneIdx].rotate = clampToEnvelope(
          normalizeAngleDeg(locals[boneIdx].rotate),
          Math.min(env.rotMin, -45),
          Math.max(env.rotMax, 45),
          envScale,
          -175,
          175,
        );
      }
    }

    // 3) Analytic 2-bone IK goals baked to FK rotate deltas.
    const ikGoals = sampleIkGoalsAt(sortedKeyposes, specT);
    const pelvisH = Math.max(20, rig.pelvisHeight);
    for (const g of ikGoals) {
      const chain = ikChains[g.effector];
      if (chain[0] === undefined || chain[1] === undefined || chain[2] === undefined) continue;
      const targetWorldX = g.targetX * pelvisH;
      const targetWorldY = g.pinToGround ? setupWorld[chain[2]].worldY : (rig.groundY + g.targetY * pelvisH);
      solveTwoBoneIk(doc, locals, chain[0], chain[1], chain[2], targetWorldX, targetWorldY, g.weight, g.bendDir ?? defaultBend[g.effector]);
    }

    // 4) Enforce SA root lock & keep hidden FX bones untouched unless variant preserves base animation.
    if (spec.lockRoot) {
      locals[0] = { rotate: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0 };
    }
    if (!baseAnim) {
      for (const hb of hiddenBoneSet) {
        locals[hb] = { rotate: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0 };
      }
    }

    sampledLocals.push(locals);
  }

  // 5) Enforce smooth loop closure for core bones before secondary physics warm-up.
  if (loop && frameCount > 3) {
    const blendLen = Math.min(4, Math.floor(frameCount / 3));
    for (let b = 1; b < doc.bones.length; b += 1) {
      if (anchorBoneSet.has(b) || secondaryBoneSet.has(b)) continue;
      const rotErr = shortestAngleDelta(sampledLocals[0][b].rotate, sampledLocals[frameCount - 1][b].rotate);
      const txErr = sampledLocals[frameCount - 1][b].x - sampledLocals[0][b].x;
      const tyErr = sampledLocals[frameCount - 1][b].y - sampledLocals[0][b].y;
      if (Math.abs(rotErr) < 0.05 && Math.abs(txErr) < 0.05 && Math.abs(tyErr) < 0.05) continue;
      for (let k = 0; k < blendLen; k += 1) {
        const w = (k + 1) / blendLen;
        const smoothW = w * w * (3 - 2 * w);
        const fIdx = frameCount - 1 - (blendLen - 1 - k);
        sampledLocals[fIdx][b].rotate -= rotErr * smoothW;
        sampledLocals[fIdx][b].x -= txErr * smoothW;
        sampledLocals[fIdx][b].y -= tyErr * smoothW;
      }
      sampledLocals[frameCount - 1][b].rotate = sampledLocals[0][b].rotate;
      sampledLocals[frameCount - 1][b].x = sampledLocals[0][b].x;
      sampledLocals[frameCount - 1][b].y = sampledLocals[0][b].y;
    }
  }

  // 6) Secondary physics solver for hair, robes, sleeves, weapon tails.
  if (!postTune.skipPhysics) {
    bakeSecondaryPhysics(doc, rig, sampledLocals, {
      loop,
      overrides: spec.physics,
      postTune: postTune.physics,
      additiveOverBase: Boolean(baseAnim && spec.additiveOverBase),
    });
  }

  // 7) Synchronize SA engine anchor bones (HeadPosiAnim, BoxCenterAnim, RolePosiAnim).
  const pelvisIdx = rig.roles.pelvis;
  const setupPelvisX = pelvisIdx !== undefined ? setupWorld[pelvisIdx].worldX : 0;
  for (let i = 0; i < frameCount; i += 1) {
    const world = evaluateWorldTransforms(doc, sampledLocals[i]);
    for (const anchor of rig.anchors) {
      const aBone = doc.bones[anchor.boneIndex];
      const driverW = world[anchor.driverBoneIndex];
      if (!aBone || !driverW) continue;
      if (anchor.kind === 'role') {
        const targetX = (pelvisIdx !== undefined ? world[pelvisIdx].worldX : 0) - setupPelvisX + aBone.x;
        sampledLocals[i][anchor.boneIndex] = { rotate: 0, x: targetX - aBone.x, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0 };
      } else {
        const targetX = driverW.worldX + anchor.offsetX;
        const targetY = driverW.worldY + anchor.offsetY;
        sampledLocals[i][anchor.boneIndex] = {
          rotate: 0,
          x: targetX - aBone.x,
          y: targetY - aBone.y,
          scaleX: 1,
          scaleY: 1,
          shearX: 0,
          shearY: 0,
        };
      }
    }
  }

  // 8) Build final SkelAnimation (preserving base deform/drawOrder/slots when variant mode requests it).
  const bones = buildBoneTimelines(doc, sampledLocals, times);
  const preserveMeta = Boolean(baseAnim && spec.preserveBaseSlotsAndDrawOrder);
  const slots: SkelAnimation['slots'] = preserveMeta
    ? structuredClone(baseAnim!.slots).map((s) => ({
      slot: s.slot,
      timelines: s.timelines.map((tl) => ({
        type: tl.type,
        frames: tl.frames.map((f) => ({
          ...f,
          values: [Number((Math.round(forwardTimeWarp(Number(f.values[0]), scaledTimeWarp, srcDuration, dstDuration) * FPS) / FPS).toFixed(5)), ...f.values.slice(1)],
        })),
      })),
    }))
    : [];
  const drawOrder: SkelAnimation['drawOrder'] = preserveMeta
    ? structuredClone(baseAnim!.drawOrder).map((d) => ({
      time: Number((Math.round(forwardTimeWarp(d.time, scaledTimeWarp, srcDuration, dstDuration) * FPS) / FPS).toFixed(5)),
      offsets: d.offsets,
    }))
    : [];
  const deform: SkelDeform[] = baseAnim && spec.preserveBaseDeform && baseAnim.deform.length
    ? remapDeform(baseAnim.deform, scaledTimeWarp, srcDuration, dstDuration)
    : [];

  return {
    name: spec.name,
    slots,
    bones,
    ik: [],
    transform: [],
    paths: [],
    deform,
    drawOrder,
    // SA Game-Ready rule: zero Spine events (engine drives timings from config & duration).
    events: [],
  };
}
