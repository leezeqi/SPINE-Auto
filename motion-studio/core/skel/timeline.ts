// Animated FK evaluation, Spine 3.8 curve sampling, angle helpers, and keyframe decimation.
import type { SkelAnimation, SkelBone, SkelCurve, SkelDoc, SkelFrame, SkelTimeline } from './codec.ts';
import type { BoneWorld } from './pose.ts';

export const FPS = 30;
export const FRAME_DT = 1 / FPS;
export const BONE_ROTATE = 0;
export const BONE_TRANSLATE = 1;
export const BONE_SCALE = 2;
export const BONE_SHEAR = 3;

const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const NORMAL = 0;
const ONLY_TRANSLATION = 1;
const NO_ROTATION_OR_REFLECTION = 2;
const NO_SCALE = 3;

export type BonePoseLocal = {
  rotate: number;
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
};

export function quantizeFrameTime(time: number, fps = FPS): number {
  return Math.max(0, Math.round(time * fps) / fps);
}

export function normalizeAngleDeg(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}

export function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return normalizeAngleDeg(toDeg - fromDeg);
}

export function worldAngleOf(w: BoneWorld): number {
  return Math.atan2(w.c, w.a) * RAD_TO_DEG;
}

export function animationDuration(anim: SkelAnimation): number {
  let maxT = 0;
  for (const b of anim.bones) {
    for (const tl of b.timelines) {
      if (tl.frames.length) {
        const t = Number(tl.frames[tl.frames.length - 1].values[0] ?? 0);
        if (t > maxT) maxT = t;
      }
    }
  }
  for (const s of anim.slots) {
    for (const tl of s.timelines) {
      if (tl.frames.length) {
        const t = Number(tl.frames[tl.frames.length - 1].values[0] ?? 0);
        if (t > maxT) maxT = t;
      }
    }
  }
  for (const d of anim.deform) {
    for (const s of d.slots) {
      for (const a of s.attachments) {
        if (a.frames.length) {
          const t = a.frames[a.frames.length - 1].time;
          if (t > maxT) maxT = t;
        }
      }
    }
  }
  for (const d of anim.drawOrder) {
    if (d.time > maxT) maxT = d.time;
  }
  return maxT;
}

/** Evaluates a Spine 3.8 curve for normalized segment progress u in [0, 1]. */
export function evalCurve(curve: SkelCurve | null, u: number): number {
  if (!curve || curve.type === 0) return u;
  if (curve.type === 1) return u >= 1 ? 1 : 0;
  if (curve.type === 2 && curve.bezier) {
    const [cx1, cy1, cx2, cy2] = curve.bezier;
    return cubicBezierYForX(cx1, cy1, cx2, cy2, Math.max(0, Math.min(1, u)));
  }
  return u;
}

export function cubicBezierYForX(cx1: number, cy1: number, cx2: number, cy2: number, targetX: number): number {
  if (targetX <= 0) return 0;
  if (targetX >= 1) return 1;
  // Binary search t in [0,1] for B_x(t) == targetX (robust even for extreme handles).
  let lo = 0;
  let hi = 1;
  let t = targetX;
  for (let i = 0; i < 16; i += 1) {
    t = (lo + hi) * 0.5;
    const mt = 1 - t;
    const bx = 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t;
    if (bx < targetX) lo = t;
    else hi = t;
  }
  const mt = 1 - t;
  return 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t;
}

export function sampleTimeline(tl: SkelTimeline, time: number, defaults: number[], isRotate = false): number[] {
  const frames = tl.frames;
  if (!frames.length) return defaults.slice();
  const t0 = Number(frames[0].values[0] ?? 0);
  if (time <= t0) return defaults.map((_, i) => Number(frames[0].values[i + 1] ?? defaults[i]));
  const last = frames[frames.length - 1];
  const tLast = Number(last.values[0] ?? 0);
  if (time >= tLast) return defaults.map((_, i) => Number(last.values[i + 1] ?? defaults[i]));

  let lo = 0;
  let hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (Number(frames[mid].values[0]) <= time) lo = mid;
    else hi = mid;
  }
  const f0 = frames[lo];
  const f1 = frames[hi];
  const ft0 = Number(f0.values[0]);
  const ft1 = Number(f1.values[0]);
  const span = ft1 - ft0;
  const u = span > 1e-6 ? evalCurve(f0.curve, (time - ft0) / span) : 0;

  return defaults.map((def, i) => {
    const v0 = Number(f0.values[i + 1] ?? def);
    const v1 = Number(f1.values[i + 1] ?? def);
    if (isRotate) return v0 + shortestAngleDelta(v0, v1) * u;
    return v0 + (v1 - v0) * u;
  });
}

/** Computes every bone's animated local delta (rotate/x/y/scale/shear) at `time`. */
export function sampleAnimationLocalDeltas(doc: SkelDoc, anim: SkelAnimation, time: number): BonePoseLocal[] {
  const locals: BonePoseLocal[] = doc.bones.map(() => ({
    rotate: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0,
  }));
  for (const bt of anim.bones) {
    const dst = locals[bt.bone];
    if (!dst) continue;
    for (const tl of bt.timelines) {
      if (tl.type === BONE_ROTATE) {
        dst.rotate = sampleTimeline(tl, time, [0], true)[0];
      } else if (tl.type === BONE_TRANSLATE) {
        const [x, y] = sampleTimeline(tl, time, [0, 0]);
        dst.x = x;
        dst.y = y;
      } else if (tl.type === BONE_SCALE) {
        const [sx, sy] = sampleTimeline(tl, time, [1, 1]);
        dst.scaleX = sx;
        dst.scaleY = sy;
      } else if (tl.type === BONE_SHEAR) {
        const [shx, shy] = sampleTimeline(tl, time, [0, 0]);
        dst.shearX = shx;
        dst.shearY = shy;
      }
    }
  }
  return locals;
}

function updateBoneWorld(bone: SkelBone, index: number, local: BonePoseLocal, world: BoneWorld[]): BoneWorld {
  const x = bone.x + local.x;
  const y = bone.y + local.y;
  const rotation = bone.rotation + local.rotate;
  const scaleX = bone.scaleX * local.scaleX;
  const scaleY = bone.scaleY * local.scaleY;
  const shearX = bone.shearX + local.shearX;
  const shearY = bone.shearY + local.shearY;

  if (index === 0 || bone.parent < 0) {
    const ry = rotation + 90 + shearY;
    return {
      a: Math.cos((rotation + shearX) * DEG) * scaleX,
      b: Math.cos(ry * DEG) * scaleY,
      c: Math.sin((rotation + shearX) * DEG) * scaleX,
      d: Math.sin(ry * DEG) * scaleY,
      worldX: x,
      worldY: y,
    };
  }
  const parent = world[bone.parent];
  let pa = parent.a;
  let pb = parent.b;
  let pc = parent.c;
  let pd = parent.d;
  const worldX = pa * x + pb * y + parent.worldX;
  const worldY = pc * x + pd * y + parent.worldY;
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  if (bone.transformMode === NORMAL) {
    const ry = rotation + 90 + shearY;
    const la = Math.cos((rotation + shearX) * DEG) * scaleX;
    const lb = Math.cos(ry * DEG) * scaleY;
    const lc = Math.sin((rotation + shearX) * DEG) * scaleX;
    const ld = Math.sin(ry * DEG) * scaleY;
    a = pa * la + pb * lc;
    b = pa * lb + pb * ld;
    c = pc * la + pd * lc;
    d = pc * lb + pd * ld;
  } else if (bone.transformMode === ONLY_TRANSLATION) {
    const ry = rotation + 90 + shearY;
    a = Math.cos((rotation + shearX) * DEG) * scaleX;
    b = Math.cos(ry * DEG) * scaleY;
    c = Math.sin((rotation + shearX) * DEG) * scaleX;
    d = Math.sin(ry * DEG) * scaleY;
  } else if (bone.transformMode === NO_ROTATION_OR_REFLECTION) {
    let s = pa * pa + pc * pc;
    let prx: number;
    if (s > 1e-4) {
      s = Math.abs(pa * pd - pb * pc) / s;
      pb = pc * s;
      pd = pa * s;
      prx = Math.atan2(pc, pa) * RAD_TO_DEG;
    } else {
      pa = 0;
      pc = 0;
      prx = 90 - Math.atan2(pd, pb) * RAD_TO_DEG;
    }
    const rx = rotation + shearX - prx;
    const ry = rotation + shearY - prx + 90;
    const la = Math.cos(rx * DEG) * scaleX;
    const lb = Math.cos(ry * DEG) * scaleY;
    const lc = Math.sin(rx * DEG) * scaleX;
    const ld = Math.sin(ry * DEG) * scaleY;
    a = pa * la - pb * lc;
    b = pa * lb - pb * ld;
    c = pc * la + pd * lc;
    d = pc * lb + pd * ld;
  } else {
    const cos = Math.cos(rotation * DEG);
    const sin = Math.sin(rotation * DEG);
    let za = pa * cos + pb * sin;
    let zc = pc * cos + pd * sin;
    let s = Math.sqrt(za * za + zc * zc);
    if (s > 1e-5) s = 1 / s;
    za *= s;
    zc *= s;
    s = Math.sqrt(za * za + zc * zc);
    if (bone.transformMode === NO_SCALE && pa * pd - pb * pc < 0) s = -s;
    const r = Math.PI / 2 + Math.atan2(zc, za);
    const zb = Math.cos(r) * s;
    const zd = Math.sin(r) * s;
    const la = Math.cos(shearX * DEG) * scaleX;
    const lb = Math.cos((90 + shearY) * DEG) * scaleY;
    const lc = Math.sin(shearX * DEG) * scaleX;
    const ld = Math.sin((90 + shearY) * DEG) * scaleY;
    a = za * la + zb * lc;
    b = za * lb + zb * ld;
    c = zc * la + zd * lc;
    d = zc * lb + zd * ld;
  }
  return { a, b, c, d, worldX, worldY };
}

export function evaluateWorldTransforms(doc: SkelDoc, locals: BonePoseLocal[]): BoneWorld[] {
  const world: BoneWorld[] = new Array(doc.bones.length);
  for (let i = 0; i < doc.bones.length; i += 1) {
    world[i] = updateBoneWorld(doc.bones[i], i, locals[i], world);
  }
  return world;
}

export function evaluateBoneWorldSingle(doc: SkelDoc, boneIndex: number, local: BonePoseLocal, world: BoneWorld[]): BoneWorld {
  return updateBoneWorld(doc.bones[boneIndex], boneIndex, local, world);
}

/**
 * Converts a desired world direction angle (deg) for `boneIndex` into its local rotate delta,
 * accounting for parent transformMode and negative scale reflection.
 */
export function worldAngleToLocalRotateDelta(
  doc: SkelDoc,
  boneIndex: number,
  targetWorldAngleDeg: number,
  world: BoneWorld[],
): number {
  const bone = doc.bones[boneIndex];
  if (bone.parent < 0 || bone.transformMode === ONLY_TRANSLATION) {
    return normalizeAngleDeg(targetWorldAngleDeg - bone.rotation);
  }
  const parent = world[bone.parent];
  const det = parent.a * parent.d - parent.b * parent.c;
  const parentAngle = Math.atan2(parent.c, parent.a) * RAD_TO_DEG;
  if (bone.transformMode === NO_ROTATION_OR_REFLECTION) {
    return normalizeAngleDeg(targetWorldAngleDeg - bone.rotation);
  }
  if (det < 0) {
    // Reflected parent frame flips local rotation sign.
    return normalizeAngleDeg((parentAngle - targetWorldAngleDeg) - bone.rotation);
  }
  return normalizeAngleDeg((targetWorldAngleDeg - parentAngle) - bone.rotation);
}

/** Converts a desired world position delta relative to parent frame into bone local translate delta. */
export function worldPosToLocalTranslateDelta(
  doc: SkelDoc,
  boneIndex: number,
  targetWorldX: number,
  targetWorldY: number,
  world: BoneWorld[],
): [number, number] {
  const bone = doc.bones[boneIndex];
  if (bone.parent < 0) {
    return [targetWorldX - bone.x, targetWorldY - bone.y];
  }
  const p = world[bone.parent];
  const det = p.a * p.d - p.b * p.c;
  if (Math.abs(det) < 1e-6) return [0, 0];
  const dx = targetWorldX - p.worldX;
  const dy = targetWorldY - p.worldY;
  const lx = (dx * p.d - dy * p.b) / det;
  const ly = (dy * p.a - dx * p.c) / det;
  return [lx - bone.x, ly - bone.y];
}

/** Decimates collinear redundant linear keyframes while keeping endpoints and curved keys. */
export function decimateLinearFrames(
  frames: SkelFrame[],
  tolerances: number[],
): SkelFrame[] {
  if (frames.length <= 2) return frames.map((f) => ({ values: [...f.values], curve: f.curve ? { type: f.curve.type, bezier: f.curve.bezier ? [...f.curve.bezier] : null } : null }));
  const keep = new Array<boolean>(frames.length).fill(false);
  keep[0] = true;
  keep[frames.length - 1] = true;

  for (let i = 1; i < frames.length - 1; i += 1) {
    const prev = frames[i - 1];
    const curr = frames[i];
    const next = frames[i + 1];
    if (prev.curve && prev.curve.type !== 0) {
      keep[i] = true;
      continue;
    }
    if (curr.curve && curr.curve.type !== 0) {
      keep[i] = true;
      continue;
    }
    const t0 = Number(prev.values[0]);
    const t = Number(curr.values[0]);
    const t1 = Number(next.values[0]);
    const span = t1 - t0;
    const u = span > 1e-6 ? (t - t0) / span : 0;
    let exceeds = false;
    for (let k = 0; k < tolerances.length; k += 1) {
      const v0 = Number(prev.values[k + 1] ?? 0);
      const v = Number(curr.values[k + 1] ?? 0);
      const v1 = Number(next.values[k + 1] ?? 0);
      const interp = v0 + (v1 - v0) * u;
      if (Math.abs(v - interp) > tolerances[k]) {
        exceeds = true;
        break;
      }
    }
    if (exceeds) keep[i] = true;
  }

  // Re-run greedy pass against last kept index so long plateaus collapse to 2 keys.
  const out: SkelFrame[] = [cloneFrame(frames[0])];
  let lastKeptIdx = 0;
  for (let i = 1; i < frames.length - 1; i += 1) {
    if (keep[i]) {
      out.push(cloneFrame(frames[i]));
      lastKeptIdx = i;
      continue;
    }
    // Verify skipping i stays within tolerance from lastKeptIdx to next kept index.
    let nextKeptIdx = i + 1;
    while (nextKeptIdx < frames.length - 1 && !keep[nextKeptIdx]) nextKeptIdx += 1;
    const f0 = frames[lastKeptIdx];
    const f1 = frames[nextKeptIdx];
    const t0 = Number(f0.values[0]);
    const t1 = Number(f1.values[0]);
    const u = t1 - t0 > 1e-6 ? (Number(frames[i].values[0]) - t0) / (t1 - t0) : 0;
    let err = false;
    for (let k = 0; k < tolerances.length; k += 1) {
      const interp = Number(f0.values[k + 1]) + (Number(f1.values[k + 1]) - Number(f0.values[k + 1])) * u;
      if (Math.abs(Number(frames[i].values[k + 1]) - interp) > tolerances[k]) {
        err = true;
        break;
      }
    }
    if (err) {
      out.push(cloneFrame(frames[i]));
      lastKeptIdx = i;
    }
  }
  out.push(cloneFrame(frames[frames.length - 1]));
  // Ensure last frame has null curve (Spine 3.8 binary does not write curve on last frame).
  out[out.length - 1].curve = null;
  for (let i = 0; i < out.length - 1; i += 1) {
    if (!out[i].curve) out[i].curve = { type: 0, bezier: null };
  }
  return out;
}

function cloneFrame(f: SkelFrame): SkelFrame {
  return {
    values: [...f.values],
    curve: f.curve ? { type: f.curve.type, bezier: f.curve.bezier ? [...f.curve.bezier] : null } : null,
  };
}

/** Upserts a new animation in `doc.animations` without touching existing unrelated animations. */
export function upsertAnimation(doc: SkelDoc, anim: SkelAnimation, allowOverwrite = false): SkelDoc {
  const idx = doc.animations.findIndex((a) => a.name === anim.name);
  if (idx >= 0) {
    if (!allowOverwrite) throw new Error(`ANIMATION_EXISTS:${anim.name}`);
    doc.animations[idx] = anim;
  } else {
    doc.animations.push(anim);
  }
  return doc;
}

export function cloneDoc(doc: SkelDoc): SkelDoc {
  return structuredClone(doc);
}
