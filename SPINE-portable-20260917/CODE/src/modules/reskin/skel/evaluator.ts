// Exact Spine 3.8.75 skeleton & animation evaluator on pure `SkelDoc` data (zero DOM/WebGL imports).
// Implements Spine 3.8's `Skeleton.updateCache` topological sort and full constraint pipeline:
// - All 5 Bone `TransformMode` variants (`Normal`, `OnlyTranslation`, `NoRotationOrReflection`, `NoScale`, `NoScaleOrReflection`)
// - 1-bone and 2-bone `IkConstraint` (softness, compress, stretch, uniform, bendDirection, mix, non-uniform parent scale)
// - `TransformConstraint` (all 4 combinations of `local` × `relative`, rotate/translate/scale/shear mixes & offsets)
// - `PathConstraint` (`Fixed`/`Percent` position, `Length`/`Fixed`/`Percent` spacing, `Tangent`/`Chain`/`ChainScale` rotate,
//   weighted & unweighted `SkelPathAttachment`, constant-speed & length-table cubic Bezier sampling)
// - Full animation timeline sampling at arbitrary time `t` (bone rotate/translate/scale/shear, slot attachment,
//   IK/Transform/Path constraint timelines, drawOrder timelines, and mesh deform timelines with 10-segment Bezier curves)
// - Helpers to decouple `SkelLinkedMesh` into standalone `SkelMesh` and expand `SkelClipping` polygons.

import {
  internString,
  refString,
  type Color8888,
  type SkelAnimation,
  type SkelAttachment,
  type SkelBone,
  type SkelCurve,
  type SkelDeformFrame,
  type SkelDoc,
  type SkelFrame,
  type SkelIk,
  type SkelLinkedMesh,
  type SkelMesh,
  type SkelPathAttachment,
  type SkelPathConstraint,
  type SkelSkin,
  type SkelTimeline,
  type SkelTransform,
  type SkelVertices,
  type StringRef,
} from './codec.ts';

export type BoneWorld = { a: number; b: number; c: number; d: number; worldX: number; worldY: number };

// Match official Spine 3.8 / `@pixi-spine/base` `MathUtils.PI = 3.1415927` for bit-exact parity at 90° / singular-matrix boundaries.
const PI = 3.1415927;
const PI2 = PI * 2;
const DEG_RAD = PI / 180;
const RAD_DEG = 180 / PI;

const TRANSFORM_NORMAL = 0;
const TRANSFORM_ONLY_TRANSLATION = 1;
const TRANSFORM_NO_ROTATION_OR_REFLECTION = 2;
const TRANSFORM_NO_SCALE = 3;
// 4 = NoScaleOrReflection

// 0 = Fixed, 1 = Percent
const POSITION_PERCENT = 1;
const SPACING_LENGTH = 0;
// 1 = Fixed, 2 = Percent
const SPACING_PERCENT = 2;
const ROTATE_TANGENT = 0;
const ROTATE_CHAIN = 1;
const ROTATE_CHAIN_SCALE = 2;

const BONE_ROTATE = 0;
const BONE_TRANSLATE = 1;
const BONE_SCALE = 2;
const BONE_SHEAR = 3;
const SLOT_ATTACHMENT = 0;
const SLOT_COLOR = 1;
const SLOT_TWO_COLOR = 2;
const PATH_POSITION = 0;
const PATH_SPACING = 1;
const PATH_MIX = 2;

const PATH_NONE = -1;
const PATH_BEFORE = -2;
const PATH_AFTER = -3;
const PATH_EPSILON = 1e-5;

const cosDeg = (deg: number) => Math.cos(deg * DEG_RAD);
const sinDeg = (deg: number) => Math.sin(deg * DEG_RAD);
const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);

/** Decodes a Spine 32-bit `RGBA8888` integer into normalized `[r, g, b, a]` floats in `[0, 1]`. */
export function decodeRgba8888(color: Color8888): [number, number, number, number] {
  const u = color >>> 0;
  return [
    ((u >>> 24) & 0xff) / 255,
    ((u >>> 16) & 0xff) / 255,
    ((u >>> 8) & 0xff) / 255,
    (u & 0xff) / 255,
  ];
}

/** Decodes a Spine 32-bit `RGB888` dark-tint integer into normalized `[r, g, b]` floats in `[0, 1]`. */
export function decodeRgb888(color: Color8888): [number, number, number] {
  const u = color >>> 0;
  return [
    ((u >>> 16) & 0xff) / 255,
    ((u >>> 8) & 0xff) / 255,
    (u & 0xff) / 255,
  ];
}

function wrapDegDelta(r: number): number {
  return r - (16384 - ((16384.499999999996 - r / 360) | 0)) * 360;
}

/** Exact Spine 3.8 10-segment forward-difference cubic Bezier curve interpolation (`CurveTimeline.getCurvePercent`). */
export function evaluateSpineCurvePercent(curve: SkelCurve | null, linearPercent: number): number {
  const percent = clamp(linearPercent, 0, 1);
  if (!curve || curve.type === 0) return percent;
  if (curve.type === 1) return 0;
  const bezier = curve.bezier;
  if (!bezier) return percent;
  const [cx1, cy1, cx2, cy2] = bezier;
  const tmpx = (-cx1 * 2 + cx2) * 0.03;
  const tmpy = (-cy1 * 2 + cy2) * 0.03;
  const dddfx = ((cx1 - cx2) * 3 + 1) * 0.006;
  const dddfy = ((cy1 - cy2) * 3 + 1) * 0.006;
  let ddfx = tmpx * 2 + dddfx;
  let ddfy = tmpy * 2 + dddfy;
  let dfx = cx1 * 0.3 + tmpx + dddfx * 0.16666667;
  let dfy = cy1 * 0.3 + tmpy + dddfy * 0.16666667;
  let x = dfx;
  let y = dfy;
  let prevX = 0;
  let prevY = 0;
  for (let step = 0; step < 9; step += 1) {
    if (x >= percent) {
      return x === prevX ? prevY : prevY + ((y - prevY) * (percent - prevX)) / (x - prevX);
    }
    prevX = x;
    prevY = y;
    dfx += ddfx;
    dfy += ddfy;
    ddfx += dddfx;
    ddfy += dddfy;
    x += dfx;
    y += dfy;
  }
  return prevX >= 1 ? prevY : prevY + ((1 - prevY) * (percent - prevX)) / (1 - prevX);
}

/** Finds index `idx >= 1` of the first frame whose time `> target` (assuming `frames[0].time <= target < frames[last].time`). */
function findNextFrameIndex(frames: readonly { time: number }[], target: number): number {
  let low = 0;
  let high = frames.length - 2;
  if (high <= 0) return 1;
  let current = high >>> 1;
  while (true) {
    if (frames[current + 1].time <= target) low = current + 1;
    else high = current;
    if (low === high) return low + 1;
    current = (low + high) >>> 1;
  }
}

function findNextSkelFrameIndex(frames: readonly SkelFrame[], target: number): number {
  let low = 0;
  let high = frames.length - 2;
  if (high <= 0) return 1;
  let current = high >>> 1;
  while (true) {
    if ((frames[current + 1].values[0] as number) <= target) low = current + 1;
    else high = current;
    if (low === high) return low + 1;
    current = (low + high) >>> 1;
  }
}

type EvalBone = {
  index: number;
  data: SkelBone;
  parent: EvalBone | null;
  children: EvalBone[];
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
  ax: number;
  ay: number;
  arotation: number;
  ascaleX: number;
  ascaleY: number;
  ashearX: number;
  ashearY: number;
  appliedValid: boolean;
  sorted: boolean;
  active: boolean;
  // Spine standard matrix convention: worldX' = a*x + b*y + worldX, worldY' = c*x + d*y + worldY
  a: number;
  b: number;
  c: number;
  d: number;
  worldX: number;
  worldY: number;
};

type EvalSlot = {
  index: number;
  bone: EvalBone;
  setupAttachment: string | null;
  attachmentName: string | null;
  setupColor: [number, number, number, number];
  color: [number, number, number, number];
  hasDarkColor: boolean;
  setupDarkColor: [number, number, number] | null;
  darkColor: [number, number, number] | null;
};

type EvalIk = {
  index: number;
  data: SkelIk;
  bones: EvalBone[];
  target: EvalBone;
  mix: number;
  softness: number;
  bendDirection: number;
  compress: boolean;
  stretch: boolean;
  active: boolean;
};

type EvalTransform = {
  index: number;
  data: SkelTransform;
  bones: EvalBone[];
  target: EvalBone;
  rotateMix: number;
  translateMix: number;
  scaleMix: number;
  shearMix: number;
  active: boolean;
};

type EvalPath = {
  index: number;
  data: SkelPathConstraint;
  bones: EvalBone[];
  target: EvalSlot;
  position: number;
  spacing: number;
  rotateMix: number;
  translateMix: number;
  active: boolean;
  spaces: number[];
  positions: number[];
  world: number[];
  curves: number[];
  lengths: number[];
  segments: number[];
};

type UpdateItem =
  | { kind: 'bone'; bone: EvalBone }
  | { kind: 'ik'; ik: EvalIk }
  | { kind: 'transform'; transform: EvalTransform }
  | { kind: 'path'; path: EvalPath };

export type EvaluatedPoseSnapshot = {
  bones: BoneWorld[];
  activeSlots: Array<{ slot: number; attachment: string }>;
  drawOrder: number[];
  deforms: Map<string, number[]>;
  /** Evaluated per-slot alpha (`0..1`) indexed by `slotIndex` (`0 .. doc.slots.length - 1`). */
  slotAlphas: number[];
  /** Evaluated per-slot RGBA (`[r, g, b, a]` in `0..1`) indexed by `slotIndex` (`0 .. doc.slots.length - 1`). */
  slotColors: Array<[number, number, number, number]>;
  /** Evaluated per-slot dark tint RGB (`[r, g, b]` in `0..1`, or `null` for single-color slots) indexed by `slotIndex`. */
  slotDarkColors?: Array<[number, number, number] | null>;
};

export type SkeletonEvaluator = {
  readonly doc: SkelDoc;
  readonly skinIndex: number;
  setToSetupPose(): void;
  applyAnimation(animationName: string, time: number, loop?: boolean): boolean;
  updateWorldTransform(): BoneWorld[];
  snapshot(): EvaluatedPoseSnapshot;
  getAttachment(slotIndex: number, attachmentName: string): { skinIndex: number; key: StringRef; attachment: SkelAttachment } | null;
  getDeform(slotIndex: number, attachmentName: string): number[] | null;
};

function updateBoneWorldWith(
  bone: EvalBone,
  x: number,
  y: number,
  rotation: number,
  scaleX: number,
  scaleY: number,
  shearX: number,
  shearY: number,
): void {
  bone.ax = x;
  bone.ay = y;
  bone.arotation = rotation;
  bone.ascaleX = scaleX;
  bone.ascaleY = scaleY;
  bone.ashearX = shearX;
  bone.ashearY = shearY;
  bone.appliedValid = true;

  const parent = bone.parent;
  if (parent === null) {
    const rotationY = rotation + 90 + shearY;
    bone.a = cosDeg(rotation + shearX) * scaleX;
    bone.b = cosDeg(rotationY) * scaleY;
    bone.c = sinDeg(rotation + shearX) * scaleX;
    bone.d = sinDeg(rotationY) * scaleY;
    bone.worldX = x;
    bone.worldY = y;
    return;
  }

  let pa = parent.a;
  let pb = parent.b;
  let pc = parent.c;
  let pd = parent.d;
  bone.worldX = pa * x + pb * y + parent.worldX;
  bone.worldY = pc * x + pd * y + parent.worldY;

  switch (bone.data.transformMode) {
    case TRANSFORM_NORMAL: {
      const rotationY = rotation + 90 + shearY;
      const la = cosDeg(rotation + shearX) * scaleX;
      const lb = cosDeg(rotationY) * scaleY;
      const lc = sinDeg(rotation + shearX) * scaleX;
      const ld = sinDeg(rotationY) * scaleY;
      bone.a = pa * la + pb * lc;
      bone.b = pa * lb + pb * ld;
      bone.c = pc * la + pd * lc;
      bone.d = pc * lb + pd * ld;
      return;
    }
    case TRANSFORM_ONLY_TRANSLATION: {
      const rotationY = rotation + 90 + shearY;
      bone.a = cosDeg(rotation + shearX) * scaleX;
      bone.b = cosDeg(rotationY) * scaleY;
      bone.c = sinDeg(rotation + shearX) * scaleX;
      bone.d = sinDeg(rotationY) * scaleY;
      return;
    }
    case TRANSFORM_NO_ROTATION_OR_REFLECTION: {
      let s = pa * pa + pc * pc;
      let prx = 0;
      if (s > 1e-4) {
        s = Math.abs(pa * pd - pb * pc) / s;
        pb = pc * s;
        pd = pa * s;
        prx = Math.atan2(pc, pa) * RAD_DEG;
      } else {
        pa = 0;
        pc = 0;
        prx = 90 - Math.atan2(pd, pb) * RAD_DEG;
      }
      const rx = rotation + shearX - prx;
      const ry = rotation + shearY - prx + 90;
      const la = cosDeg(rx) * scaleX;
      const lb = cosDeg(ry) * scaleY;
      const lc = sinDeg(rx) * scaleX;
      const ld = sinDeg(ry) * scaleY;
      bone.a = pa * la - pb * lc;
      bone.b = pa * lb - pb * ld;
      bone.c = pc * la + pd * lc;
      bone.d = pc * lb + pd * ld;
      return;
    }
    default: {
      // NoScale (3) and NoScaleOrReflection (4)
      const cos = cosDeg(rotation);
      const sin = sinDeg(rotation);
      let za = pa * cos + pb * sin;
      let zc = pc * cos + pd * sin;
      let s = Math.sqrt(za * za + zc * zc);
      if (s > 1e-5) s = 1 / s;
      za *= s;
      zc *= s;
      s = Math.sqrt(za * za + zc * zc);
      if (bone.data.transformMode === TRANSFORM_NO_SCALE && pa * pd - pb * pc < 0) s = -s;
      const r = PI / 2 + Math.atan2(zc, za);
      const zb = Math.cos(r) * s;
      const zd = Math.sin(r) * s;
      const la = cosDeg(shearX) * scaleX;
      const lb = cosDeg(90 + shearY) * scaleY;
      const lc = sinDeg(shearX) * scaleX;
      const ld = sinDeg(90 + shearY) * scaleY;
      bone.a = za * la + zb * lc;
      bone.b = za * lb + zb * ld;
      bone.c = zc * la + zd * lc;
      bone.d = zc * lb + zd * ld;
    }
  }
}

function updateAppliedTransform(bone: EvalBone): void {
  bone.appliedValid = true;
  const parent = bone.parent;
  if (parent === null) {
    bone.ax = bone.worldX;
    bone.ay = bone.worldY;
    bone.arotation = Math.atan2(bone.c, bone.a) * RAD_DEG;
    bone.ascaleX = Math.sqrt(bone.a * bone.a + bone.c * bone.c);
    bone.ascaleY = Math.sqrt(bone.b * bone.b + bone.d * bone.d);
    bone.ashearX = 0;
    bone.ashearY = Math.atan2(bone.a * bone.b + bone.c * bone.d, bone.a * bone.d - bone.b * bone.c) * RAD_DEG;
    return;
  }
  const pa = parent.a, pb = parent.b, pc = parent.c, pd = parent.d;
  const pid = 1 / (pa * pd - pb * pc);
  const dx = bone.worldX - parent.worldX;
  const dy = bone.worldY - parent.worldY;
  bone.ax = dx * pd * pid - dy * pb * pid;
  bone.ay = dy * pa * pid - dx * pc * pid;
  const ia = pid * pd;
  const id = pid * pa;
  const ib = pid * pb;
  const ic = pid * pc;
  const ra = ia * bone.a - ib * bone.c;
  const rb = ia * bone.b - ib * bone.d;
  const rc = id * bone.c - ic * bone.a;
  const rd = id * bone.d - ic * bone.b;
  bone.ashearX = 0;
  bone.ascaleX = Math.sqrt(ra * ra + rc * rc);
  if (bone.ascaleX > 1e-4) {
    const det = ra * rd - rb * rc;
    bone.ascaleY = det / bone.ascaleX;
    bone.ashearY = Math.atan2(ra * rb + rc * rd, det) * RAD_DEG;
    bone.arotation = Math.atan2(rc, ra) * RAD_DEG;
  } else {
    bone.ascaleX = 0;
    bone.ascaleY = Math.sqrt(rb * rb + rd * rd);
    bone.ashearY = 0;
    bone.arotation = 90 - Math.atan2(rd, rb) * RAD_DEG;
  }
}

function applyIk1(
  bone: EvalBone,
  targetX: number,
  targetY: number,
  compress: boolean,
  stretch: boolean,
  uniform: boolean,
  alpha: number,
): void {
  if (!bone.appliedValid) updateAppliedTransform(bone);
  const p = bone.parent;
  const pa = p ? p.a : 1;
  let pb = p ? p.b : 0;
  const pc = p ? p.c : 0;
  let pd = p ? p.d : 1;
  const ptx = p ? p.worldX : 0;
  const pty = p ? p.worldY : 0;

  let rotationIK = -bone.ashearX - bone.arotation;
  let tx = 0;
  let ty = 0;
  switch (bone.data.transformMode) {
    case TRANSFORM_ONLY_TRANSLATION:
      tx = targetX - bone.worldX;
      ty = targetY - bone.worldY;
      break;
    case TRANSFORM_NO_ROTATION_OR_REFLECTION: {
      const s = Math.abs(pa * pd - pb * pc) / (pa * pa + pc * pc);
      pb = -pc * s;
      pd = pa * s;
      rotationIK += Math.atan2(pc, pa) * RAD_DEG;
      const x = targetX - ptx;
      const y = targetY - pty;
      const d = pa * pd - pb * pc;
      tx = (x * pd - y * pb) / d - bone.ax;
      ty = (y * pa - x * pc) / d - bone.ay;
      break;
    }
    default: {
      const x = targetX - ptx;
      const y = targetY - pty;
      const d = pa * pd - pb * pc;
      tx = (x * pd - y * pb) / d - bone.ax;
      ty = (y * pa - x * pc) / d - bone.ay;
    }
  }
  rotationIK += Math.atan2(ty, tx) * RAD_DEG;
  if (bone.ascaleX < 0) rotationIK += 180;
  if (rotationIK > 180) rotationIK -= 360;
  else if (rotationIK < -180) rotationIK += 360;

  let sx = bone.ascaleX;
  let sy = bone.ascaleY;
  if (compress || stretch) {
    if (bone.data.transformMode === TRANSFORM_NO_SCALE || bone.data.transformMode === 4) {
      tx = targetX - bone.worldX;
      ty = targetY - bone.worldY;
    }
    const b = bone.data.length * sx;
    const dd = Math.sqrt(tx * tx + ty * ty);
    if ((compress && dd < b) || (stretch && dd > b && b > 1e-4)) {
      const s = (dd / b - 1) * alpha + 1;
      sx *= s;
      if (uniform) sy *= s;
    }
  }
  updateBoneWorldWith(bone, bone.ax, bone.ay, bone.arotation + rotationIK * alpha, sx, sy, bone.ashearX, bone.ashearY);
}

function applyIk2(
  parent: EvalBone,
  child: EvalBone,
  targetX: number,
  targetY: number,
  bendDir: number,
  stretch: boolean,
  softnessInput: number,
  alpha: number,
): void {
  if (alpha === 0) {
    updateBoneWorldWith(child, child.x, child.y, child.rotation, child.scaleX, child.scaleY, child.shearX, child.shearY);
    return;
  }
  if (!parent.appliedValid) updateAppliedTransform(parent);
  if (!child.appliedValid) updateAppliedTransform(child);

  const px = parent.ax;
  const py = parent.ay;
  let psx = parent.ascaleX;
  let sx = psx;
  let psy = parent.ascaleY;
  let csx = child.ascaleX;
  let os1 = 0;
  let os2 = 0;
  let s2 = 1;
  if (psx < 0) {
    psx = -psx;
    os1 = 180;
    s2 = -1;
  }
  if (psy < 0) {
    psy = -psy;
    s2 = -s2;
  }
  if (csx < 0) {
    csx = -csx;
    os2 = 180;
  }
  const cx = child.ax;
  let cy = 0;
  let cwx = 0;
  let cwy = 0;
  let a = parent.a;
  let b = parent.b;
  let c = parent.c;
  let d = parent.d;
  const u = Math.abs(psx - psy) <= 1e-4;
  if (!u) {
    cy = 0;
    cwx = a * cx + parent.worldX;
    cwy = c * cx + parent.worldY;
  } else {
    cy = child.ay;
    cwx = a * cx + b * cy + parent.worldX;
    cwy = c * cx + d * cy + parent.worldY;
  }

  const pp = parent.parent;
  a = pp ? pp.a : 1;
  b = pp ? pp.b : 0;
  c = pp ? pp.c : 0;
  d = pp ? pp.d : 1;
  const pptx = pp ? pp.worldX : 0;
  const ppty = pp ? pp.worldY : 0;
  const id = 1 / (a * d - b * c);
  let x = cwx - pptx;
  let y = cwy - ppty;
  const dx = (x * d - y * b) * id - px;
  const dy = (y * a - x * c) * id - py;
  const l1 = Math.sqrt(dx * dx + dy * dy);
  let l2 = child.data.length * csx;
  if (l1 < 1e-4) {
    applyIk1(parent, targetX, targetY, false, stretch, false, alpha);
    updateBoneWorldWith(child, cx, cy, 0, child.ascaleX, child.ascaleY, child.ashearX, child.ashearY);
    return;
  }

  x = targetX - pptx;
  y = targetY - ppty;
  let tx = (x * d - y * b) * id - px;
  let ty = (y * a - x * c) * id - py;
  let dd = tx * tx + ty * ty;
  let softness = softnessInput;
  if (softness !== 0) {
    softness *= (psx * (csx + 1)) / 2;
    const td = Math.sqrt(dd);
    const sd = td - l1 - l2 * psx + softness;
    if (sd > 0) {
      let p = Math.min(1, sd / (softness * 2)) - 1;
      p = (sd - softness * (1 - p * p)) / td;
      tx -= p * tx;
      ty -= p * ty;
      dd = tx * tx + ty * ty;
    }
  }

  let a1 = 0;
  let a2 = 0;
  outer: if (u) {
    l2 *= psx;
    let cos = (dd - l1 * l1 - l2 * l2) / (2 * l1 * l2);
    if (cos < -1) cos = -1;
    else if (cos > 1) {
      cos = 1;
      if (stretch) sx *= (Math.sqrt(dd) / (l1 + l2) - 1) * alpha + 1;
    }
    a2 = Math.acos(cos) * bendDir;
    a = l1 + l2 * cos;
    b = l2 * Math.sin(a2);
    a1 = Math.atan2(ty * a - tx * b, tx * a + ty * b);
  } else {
    a = psx * l2;
    b = psy * l2;
    const aa = a * a;
    const bb = b * b;
    const ta = Math.atan2(ty, tx);
    c = bb * l1 * l1 + aa * dd - aa * bb;
    const c1 = -2 * bb * l1;
    const c2 = bb - aa;
    d = c1 * c1 - 4 * c2 * c;
    if (d >= 0) {
      let q = Math.sqrt(d);
      if (c1 < 0) q = -q;
      q = -(c1 + q) / 2;
      const r0 = q / c2;
      const r1 = c / q;
      const r = Math.abs(r0) < Math.abs(r1) ? r0 : r1;
      if (r * r <= dd) {
        y = Math.sqrt(dd - r * r) * bendDir;
        a1 = ta - Math.atan2(y, r);
        a2 = Math.atan2(y / psy, (r - l1) / psx);
        break outer;
      }
    }
    let minAngle = PI;
    let minX = l1 - a;
    let minDist = minX * minX;
    let minY = 0;
    let maxAngle = 0;
    let maxX = l1 + a;
    let maxDist = maxX * maxX;
    let maxY = 0;
    c = (-a * l1) / (aa - bb);
    if (c >= -1 && c <= 1) {
      c = Math.acos(c);
      x = a * Math.cos(c) + l1;
      y = b * Math.sin(c);
      d = x * x + y * y;
      if (d < minDist) {
        minAngle = c;
        minDist = d;
        minX = x;
        minY = y;
      }
      if (d > maxDist) {
        maxAngle = c;
        maxDist = d;
        maxX = x;
        maxY = y;
      }
    }
    if (dd <= (minDist + maxDist) / 2) {
      a1 = ta - Math.atan2(minY * bendDir, minX);
      a2 = minAngle * bendDir;
    } else {
      a1 = ta - Math.atan2(maxY * bendDir, maxX);
      a2 = maxAngle * bendDir;
    }
  }

  const os = Math.atan2(cy, cx) * s2;
  let rotation = parent.arotation;
  a1 = (a1 - os) * RAD_DEG + os1 - rotation;
  if (a1 > 180) a1 -= 360;
  else if (a1 < -180) a1 += 360;
  updateBoneWorldWith(parent, px, py, rotation + a1 * alpha, sx, parent.ascaleY, 0, 0);

  rotation = child.arotation;
  a2 = ((a2 + os) * RAD_DEG - child.ashearX) * s2 + os2 - rotation;
  if (a2 > 180) a2 -= 360;
  else if (a2 < -180) a2 += 360;
  updateBoneWorldWith(child, cx, cy, rotation + a2 * alpha, child.ascaleX, child.ascaleY, child.ashearX, child.ashearY);
}

function applyIkConstraint(ik: EvalIk): void {
  const { target, bones, data } = ik;
  if (bones.length === 1) {
    applyIk1(bones[0], target.worldX, target.worldY, ik.compress, ik.stretch, data.uniform, ik.mix);
  } else if (bones.length >= 2) {
    applyIk2(bones[0], bones[1], target.worldX, target.worldY, ik.bendDirection, ik.stretch, ik.softness, ik.mix);
  }
}

function applyTransformConstraint(tc: EvalTransform): void {
  const { data, target, bones, rotateMix, translateMix, scaleMix, shearMix } = tc;
  if (data.local) {
    if (!target.appliedValid) updateAppliedTransform(target);
    for (const bone of bones) {
      if (!bone.appliedValid) updateAppliedTransform(bone);
      let rotation = bone.arotation;
      let x = bone.ax;
      let y = bone.ay;
      let scaleX = bone.ascaleX;
      let scaleY = bone.ascaleY;
      let shearY = bone.ashearY;
      if (data.relative) {
        if (rotateMix !== 0) rotation += (target.arotation + data.offsetRotation) * rotateMix;
        if (translateMix !== 0) {
          x += (target.ax + data.offsetX) * translateMix;
          y += (target.ay + data.offsetY) * translateMix;
        }
        if (scaleMix > 0) {
          if (scaleX > 1e-5) scaleX *= (target.ascaleX - 1 + data.offsetScaleX) * scaleMix + 1;
          if (scaleY > 1e-5) scaleY *= (target.ascaleY - 1 + data.offsetScaleY) * scaleMix + 1;
        }
        if (shearMix > 0) shearY += (target.ashearY + data.offsetShearY) * shearMix;
      } else {
        if (rotateMix !== 0) {
          const r = wrapDegDelta(target.arotation - rotation + data.offsetRotation);
          rotation += r * rotateMix;
        }
        if (translateMix !== 0) {
          x += (target.ax - x + data.offsetX) * translateMix;
          y += (target.ay - y + data.offsetY) * translateMix;
        }
        if (scaleMix > 0) {
          if (scaleX > 1e-5) scaleX = (scaleX + (target.ascaleX - scaleX + data.offsetScaleX) * scaleMix) / scaleX;
          if (scaleY > 1e-5) scaleY = (scaleY + (target.ascaleY - scaleY + data.offsetScaleY) * scaleMix) / scaleY;
        }
        if (shearMix > 0) {
          const r = wrapDegDelta(target.ashearY - shearY + data.offsetShearY);
          bone.shearY += r * shearMix;
        }
      }
      updateBoneWorldWith(bone, x, y, rotation, scaleX, scaleY, bone.ashearX, shearY);
    }
    return;
  }

  const ta = target.a, tb = target.b, tcMat = target.c, td = target.d;
  const degRadReflect = ta * td - tb * tcMat > 0 ? DEG_RAD : -DEG_RAD;
  const offsetRotation = data.offsetRotation * degRadReflect;
  const offsetShearY = data.offsetShearY * degRadReflect;

  for (const bone of bones) {
    let modified = false;
    if (data.relative) {
      if (rotateMix !== 0) {
        const a = bone.a, b = bone.b, c = bone.c, d = bone.d;
        let r = Math.atan2(tcMat, ta) + offsetRotation;
        if (r > PI) r -= PI2;
        else if (r < -PI) r += PI2;
        r *= rotateMix;
        const cos = Math.cos(r), sin = Math.sin(r);
        bone.a = cos * a - sin * c;
        bone.b = cos * b - sin * d;
        bone.c = sin * a + cos * c;
        bone.d = sin * b + cos * d;
        modified = true;
      }
      if (translateMix !== 0) {
        const wx = data.offsetX * ta + data.offsetY * tb + target.worldX;
        const wy = data.offsetX * tcMat + data.offsetY * td + target.worldY;
        bone.worldX += wx * translateMix;
        bone.worldY += wy * translateMix;
        modified = true;
      }
      if (scaleMix > 0) {
        let s = (Math.sqrt(ta * ta + tcMat * tcMat) - 1 + data.offsetScaleX) * scaleMix + 1;
        bone.a *= s;
        bone.c *= s;
        s = (Math.sqrt(tb * tb + td * td) - 1 + data.offsetScaleY) * scaleMix + 1;
        bone.b *= s;
        bone.d *= s;
        modified = true;
      }
      if (shearMix > 0) {
        let r = Math.atan2(td, tb) - Math.atan2(tcMat, ta);
        if (r > PI) r -= PI2;
        else if (r < -PI) r += PI2;
        const b = bone.b, d = bone.d;
        r = Math.atan2(d, b) + (r - PI / 2 + offsetShearY) * shearMix;
        const s = Math.sqrt(b * b + d * d);
        bone.b = Math.cos(r) * s;
        bone.d = Math.sin(r) * s;
        modified = true;
      }
    } else {
      if (rotateMix !== 0) {
        const a = bone.a, b = bone.b, c = bone.c, d = bone.d;
        let r = Math.atan2(tcMat, ta) - Math.atan2(c, a) + offsetRotation;
        if (r > PI) r -= PI2;
        else if (r < -PI) r += PI2;
        r *= rotateMix;
        const cos = Math.cos(r), sin = Math.sin(r);
        bone.a = cos * a - sin * c;
        bone.b = cos * b - sin * d;
        bone.c = sin * a + cos * c;
        bone.d = sin * b + cos * d;
        modified = true;
      }
      if (translateMix !== 0) {
        const wx = data.offsetX * ta + data.offsetY * tb + target.worldX;
        const wy = data.offsetX * tcMat + data.offsetY * td + target.worldY;
        bone.worldX += (wx - bone.worldX) * translateMix;
        bone.worldY += (wy - bone.worldY) * translateMix;
        modified = true;
      }
      if (scaleMix > 0) {
        let s = Math.sqrt(bone.a * bone.a + bone.c * bone.c);
        let ts = Math.sqrt(ta * ta + tcMat * tcMat);
        if (s > 1e-5) s = (s + (ts - s + data.offsetScaleX) * scaleMix) / s;
        bone.a *= s;
        bone.c *= s;
        s = Math.sqrt(bone.b * bone.b + bone.d * bone.d);
        ts = Math.sqrt(tb * tb + td * td);
        if (s > 1e-5) s = (s + (ts - s + data.offsetScaleY) * scaleMix) / s;
        bone.b *= s;
        bone.d *= s;
        modified = true;
      }
      if (shearMix > 0) {
        const b = bone.b, d = bone.d;
        const by = Math.atan2(d, b);
        let r = Math.atan2(td, tb) - Math.atan2(tcMat, ta) - (by - Math.atan2(bone.c, bone.a));
        if (r > PI) r -= PI2;
        else if (r < -PI) r += PI2;
        r = by + (r + offsetShearY) * shearMix;
        const s = Math.sqrt(b * b + d * d);
        bone.b = Math.cos(r) * s;
        bone.d = Math.sin(r) * s;
        modified = true;
      }
    }
    if (modified) bone.appliedValid = false;
  }
}

function computePathWorldVertices(
  path: SkelPathAttachment,
  slotBone: EvalBone,
  bones: readonly EvalBone[],
  deform: readonly number[] | null,
  start: number,
  count: number,
  worldVertices: number[],
  offset: number,
): void {
  const verts = path.vertices;
  if (!verts.weighted) {
    const xy = verts.xy;
    const a = slotBone.a, b = slotBone.b, c = slotBone.c, d = slotBone.d, wx = slotBone.worldX, wy = slotBone.worldY;
    for (let v = start, w = offset, end = start + count; v < end; v += 2, w += 2) {
      const vx = xy[v] + (deform?.[v] ?? 0);
      const vy = xy[v + 1] + (deform?.[v + 1] ?? 0);
      worldVertices[w] = vx * a + vy * b + wx;
      worldVertices[w + 1] = vx * c + vy * d + wy;
    }
    return;
  }
  const startVertex = start >>> 1;
  const vertexCount = count >>> 1;
  let deformAt = 0;
  for (let i = 0; i < startVertex; i += 1) deformAt += verts.perVertex[i].length * 2;
  for (let i = 0, w = offset; i < vertexCount; i += 1, w += 2) {
    const list = verts.perVertex[startVertex + i];
    let wx = 0;
    let wy = 0;
    for (const [boneIdx, bx, by, weight] of list) {
      const bone = bones[boneIdx];
      const vx = bx + (deform?.[deformAt] ?? 0);
      const vy = by + (deform?.[deformAt + 1] ?? 0);
      deformAt += 2;
      wx += (vx * bone.a + vy * bone.b + bone.worldX) * weight;
      wy += (vx * bone.c + vy * bone.d + bone.worldY) * weight;
    }
    worldVertices[w] = wx;
    worldVertices[w + 1] = wy;
  }
}

function addBeforePosition(p: number, temp: readonly number[], i: number, out: number[], o: number): void {
  const x1 = temp[i], y1 = temp[i + 1];
  const r = Math.atan2(temp[i + 3] - y1, temp[i + 2] - x1);
  out[o] = x1 + p * Math.cos(r);
  out[o + 1] = y1 + p * Math.sin(r);
  out[o + 2] = r;
}

function addAfterPosition(p: number, temp: readonly number[], i: number, out: number[], o: number): void {
  const x1 = temp[i + 2], y1 = temp[i + 3];
  const r = Math.atan2(y1 - temp[i + 1], x1 - temp[i]);
  out[o] = x1 + p * Math.cos(r);
  out[o + 1] = y1 + p * Math.sin(r);
  out[o + 2] = r;
}

function addCurvePosition(
  pInput: number,
  x1: number,
  y1: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x2: number,
  y2: number,
  out: number[],
  o: number,
  tangents: boolean,
): void {
  const p = pInput === 0 || Number.isNaN(pInput) ? 1e-4 : pInput;
  const tt = p * p;
  const ttt = tt * p;
  const u = 1 - p;
  const uu = u * u;
  const uuu = uu * u;
  const ut = u * p;
  const ut3 = ut * 3;
  const uut3 = u * ut3;
  const utt3 = ut3 * p;
  const x = x1 * uuu + cx1 * uut3 + cx2 * utt3 + x2 * ttt;
  const y = y1 * uuu + cy1 * uut3 + cy2 * utt3 + y2 * ttt;
  out[o] = x;
  out[o + 1] = y;
  if (tangents) {
    out[o + 2] = Math.atan2(y - (y1 * uu + cy1 * ut * 2 + cy2 * tt), x - (x1 * uu + cx1 * ut * 2 + cx2 * tt));
  }
}

function computePathConstraintPositions(
  pc: EvalPath,
  path: SkelPathAttachment,
  allBones: readonly EvalBone[],
  deform: readonly number[] | null,
  spacesCount: number,
  tangents: boolean,
  percentPosition: boolean,
  percentSpacing: boolean,
): number[] {
  const slotBone = pc.target.bone;
  let position = pc.position;
  const spaces = pc.spaces;
  pc.positions.length = spacesCount * 3 + 2;
  const out = pc.positions;
  const closed = path.closed;
  let verticesLength = path.vertexCount * 2;
  let curveCount = verticesLength / 6;
  let prevCurve = PATH_NONE;

  if (!path.constantSpeed) {
    const lengths = path.lengths;
    curveCount -= closed ? 1 : 2;
    const pathLength = lengths[curveCount];
    if (percentPosition) position *= pathLength;
    if (percentSpacing) {
      for (let i = 0; i < spacesCount; i += 1) spaces[i] *= pathLength;
    }
    pc.world.length = 8;
    const world = pc.world;
    for (let i = 0, o = 0, curve = 0; i < spacesCount; i += 1, o += 3) {
      const space = spaces[i];
      position += space;
      let p = position;
      if (closed) {
        p %= pathLength;
        if (p < 0) p += pathLength;
        curve = 0;
      } else if (p < 0) {
        if (prevCurve !== PATH_BEFORE) {
          prevCurve = PATH_BEFORE;
          computePathWorldVertices(path, slotBone, allBones, deform, 2, 4, world, 0);
        }
        addBeforePosition(p, world, 0, out, o);
        continue;
      } else if (p > pathLength) {
        if (prevCurve !== PATH_AFTER) {
          prevCurve = PATH_AFTER;
          computePathWorldVertices(path, slotBone, allBones, deform, verticesLength - 6, 4, world, 0);
        }
        addAfterPosition(p - pathLength, world, 0, out, o);
        continue;
      }
      for (;; curve += 1) {
        const length = lengths[curve];
        if (p > length) continue;
        if (curve === 0) p /= length;
        else {
          const prev = lengths[curve - 1];
          p = (p - prev) / (length - prev);
        }
        break;
      }
      if (curve !== prevCurve) {
        prevCurve = curve;
        if (closed && curve === curveCount) {
          computePathWorldVertices(path, slotBone, allBones, deform, verticesLength - 4, 4, world, 0);
          computePathWorldVertices(path, slotBone, allBones, deform, 0, 4, world, 4);
        } else {
          computePathWorldVertices(path, slotBone, allBones, deform, curve * 6 + 2, 8, world, 0);
        }
      }
      addCurvePosition(p, world[0], world[1], world[2], world[3], world[4], world[5], world[6], world[7], out, o, tangents || (i > 0 && space === 0));
    }
    return out;
  }

  let world: number[];
  if (closed) {
    verticesLength += 2;
    pc.world.length = verticesLength;
    world = pc.world;
    computePathWorldVertices(path, slotBone, allBones, deform, 2, verticesLength - 4, world, 0);
    computePathWorldVertices(path, slotBone, allBones, deform, 0, 2, world, verticesLength - 4);
    world[verticesLength - 2] = world[0];
    world[verticesLength - 1] = world[1];
  } else {
    curveCount -= 1;
    verticesLength -= 4;
    pc.world.length = verticesLength;
    world = pc.world;
    computePathWorldVertices(path, slotBone, allBones, deform, 2, verticesLength, world, 0);
  }

  pc.curves.length = curveCount;
  const curves = pc.curves;
  let pathLength = 0;
  let x1 = world[0], y1 = world[1];
  let cx1 = 0, cy1 = 0, cx2 = 0, cy2 = 0, x2 = 0, y2 = 0;
  for (let i = 0, w = 2; i < curveCount; i += 1, w += 6) {
    cx1 = world[w]; cy1 = world[w + 1];
    cx2 = world[w + 2]; cy2 = world[w + 3];
    x2 = world[w + 4]; y2 = world[w + 5];
    const tmpx = (x1 - cx1 * 2 + cx2) * 0.1875;
    const tmpy = (y1 - cy1 * 2 + cy2) * 0.1875;
    const dddfx = ((cx1 - cx2) * 3 - x1 + x2) * 0.09375;
    const dddfy = ((cy1 - cy2) * 3 - y1 + y2) * 0.09375;
    let ddfx = tmpx * 2 + dddfx;
    let ddfy = tmpy * 2 + dddfy;
    let dfx = (cx1 - x1) * 0.75 + tmpx + dddfx * 0.16666667;
    let dfy = (cy1 - y1) * 0.75 + tmpy + dddfy * 0.16666667;
    pathLength += Math.hypot(dfx, dfy);
    dfx += ddfx; dfy += ddfy; ddfx += dddfx; ddfy += dddfy;
    pathLength += Math.hypot(dfx, dfy);
    dfx += ddfx; dfy += ddfy;
    pathLength += Math.hypot(dfx, dfy);
    dfx += ddfx + dddfx; dfy += ddfy + dddfy;
    pathLength += Math.hypot(dfx, dfy);
    curves[i] = pathLength;
    x1 = x2; y1 = y2;
  }

  if (percentPosition) position *= pathLength;
  if (percentSpacing) {
    for (let i = 0; i < spacesCount; i += 1) spaces[i] *= pathLength;
  }

  pc.segments.length = 10;
  const segments = pc.segments;
  let curveLength = 0;
  for (let i = 0, o = 0, curve = 0, segment = 0; i < spacesCount; i += 1, o += 3) {
    const space = spaces[i];
    position += space;
    let p = position;
    if (closed) {
      p %= pathLength;
      if (p < 0) p += pathLength;
      curve = 0;
    } else if (p < 0) {
      addBeforePosition(p, world, 0, out, o);
      continue;
    } else if (p > pathLength) {
      addAfterPosition(p - pathLength, world, verticesLength - 4, out, o);
      continue;
    }
    for (;; curve += 1) {
      const length = curves[curve];
      if (p > length) continue;
      if (curve === 0) p /= length;
      else {
        const prev = curves[curve - 1];
        p = (p - prev) / (length - prev);
      }
      break;
    }
    if (curve !== prevCurve) {
      prevCurve = curve;
      let ii = curve * 6;
      x1 = world[ii]; y1 = world[ii + 1];
      cx1 = world[ii + 2]; cy1 = world[ii + 3];
      cx2 = world[ii + 4]; cy2 = world[ii + 5];
      x2 = world[ii + 6]; y2 = world[ii + 7];
      const tmpx = (x1 - cx1 * 2 + cx2) * 0.03;
      const tmpy = (y1 - cy1 * 2 + cy2) * 0.03;
      const dddfx = ((cx1 - cx2) * 3 - x1 + x2) * 0.006;
      const dddfy = ((cy1 - cy2) * 3 - y1 + y2) * 0.006;
      let ddfx = tmpx * 2 + dddfx;
      let ddfy = tmpy * 2 + dddfy;
      let dfx = (cx1 - x1) * 0.3 + tmpx + dddfx * 0.16666667;
      let dfy = (cy1 - y1) * 0.3 + tmpy + dddfy * 0.16666667;
      curveLength = Math.hypot(dfx, dfy);
      segments[0] = curveLength;
      for (ii = 1; ii < 8; ii += 1) {
        dfx += ddfx; dfy += ddfy; ddfx += dddfx; ddfy += dddfy;
        curveLength += Math.hypot(dfx, dfy);
        segments[ii] = curveLength;
      }
      dfx += ddfx; dfy += ddfy;
      curveLength += Math.hypot(dfx, dfy);
      segments[8] = curveLength;
      dfx += ddfx + dddfx; dfy += ddfy + dddfy;
      curveLength += Math.hypot(dfx, dfy);
      segments[9] = curveLength;
      segment = 0;
    }
    p *= curveLength;
    for (;; segment += 1) {
      const length = segments[segment];
      if (p > length) continue;
      if (segment === 0) p /= length;
      else {
        const prev = segments[segment - 1];
        p = segment + (p - prev) / (length - prev);
      }
      break;
    }
    addCurvePosition(p * 0.1, x1, y1, cx1, cy1, cx2, cy2, x2, y2, out, o, tangents || (i > 0 && space === 0));
  }
  return out;
}

function applyPathConstraint(
  pc: EvalPath,
  allBones: readonly EvalBone[],
  resolvePathAttachment: (slot: EvalSlot) => { path: SkelPathAttachment; deform: number[] | null } | null,
): void {
  const found = resolvePathAttachment(pc.target);
  if (!found) return;
  const { path, deform } = found;
  const { rotateMix, translateMix, data, bones } = pc;
  const translate = translateMix > 0;
  const rotate = rotateMix > 0;
  if (!translate && !rotate) return;

  const spacingMode = data.spacingMode;
  const lengthSpacing = spacingMode === SPACING_LENGTH;
  const rotateMode = data.rotateMode;
  const tangents = rotateMode === ROTATE_TANGENT;
  const scale = rotateMode === ROTATE_CHAIN_SCALE;
  const boneCount = bones.length;
  const spacesCount = tangents ? boneCount : boneCount + 1;
  pc.spaces.length = spacesCount;
  const spaces = pc.spaces;
  spaces[0] = 0;
  if (scale) pc.lengths.length = boneCount;
  const lengths = pc.lengths;
  const spacing = pc.spacing;

  if (scale || lengthSpacing) {
    for (let i = 0, n = spacesCount - 1; i < n;) {
      const bone = bones[i];
      const setupLength = bone.data.length;
      if (setupLength < PATH_EPSILON) {
        if (scale) lengths[i] = 0;
        spaces[++i] = 0;
      } else {
        const x = setupLength * bone.a;
        const y = setupLength * bone.c;
        const length = Math.hypot(x, y);
        if (scale) lengths[i] = length;
        spaces[++i] = ((lengthSpacing ? setupLength + spacing : spacing) * length) / setupLength;
      }
    }
  } else {
    for (let i = 1; i < spacesCount; i += 1) spaces[i] = spacing;
  }

  const positions = computePathConstraintPositions(
    pc,
    path,
    allBones,
    deform,
    spacesCount,
    tangents,
    data.positionMode === POSITION_PERCENT,
    spacingMode === SPACING_PERCENT,
  );
  let boneX = positions[0];
  let boneY = positions[1];
  let offsetRotation = data.offsetRotation;
  let tip = false;
  if (offsetRotation === 0) {
    tip = rotateMode === ROTATE_CHAIN;
  } else {
    const p = pc.target.bone;
    // Note: in Bone.mjs `p.a * p.d - p.b * p.c` used pixi matrix where pixi.b = spine.c and pixi.c = spine.b -> det = a*d - b*c!
    offsetRotation *= p.a * p.d - p.b * p.c > 0 ? DEG_RAD : -DEG_RAD;
  }

  for (let i = 0, p = 3; i < boneCount; i += 1, p += 3) {
    const bone = bones[i];
    bone.worldX += (boneX - bone.worldX) * translateMix;
    bone.worldY += (boneY - bone.worldY) * translateMix;
    const x = positions[p];
    const y = positions[p + 1];
    const dx = x - boneX;
    const dy = y - boneY;
    if (scale) {
      const length = lengths[i];
      if (length !== 0) {
        const s = (Math.hypot(dx, dy) / length - 1) * rotateMix + 1;
        bone.a *= s;
        bone.c *= s;
      }
    }
    boneX = x;
    boneY = y;
    if (rotate) {
      const a = bone.a, b = bone.b, c = bone.c, d = bone.d;
      let r = tangents ? positions[p - 1] : spaces[i + 1] === 0 ? positions[p + 2] : Math.atan2(dy, dx);
      r -= Math.atan2(c, a);
      if (tip) {
        const cos = Math.cos(r), sin = Math.sin(r);
        const length = bone.data.length;
        boneX += (length * (cos * a - sin * c) - dx) * rotateMix;
        boneY += (length * (sin * a + cos * c) - dy) * rotateMix;
      } else {
        r += offsetRotation;
      }
      if (r > PI) r -= PI2;
      else if (r < -PI) r += PI2;
      r *= rotateMix;
      const cos = Math.cos(r), sin = Math.sin(r);
      bone.a = cos * a - sin * c;
      bone.b = cos * b - sin * d;
      bone.c = sin * a + cos * c;
      bone.d = sin * b + cos * d;
    }
    bone.appliedValid = false;
  }
}

function entryNameOf(doc: SkelDoc, key: StringRef, attachment: SkelAttachment): string | null {
  return refString(doc, attachment.name) ?? refString(doc, key);
}

function findActiveSkinIndex(doc: SkelDoc, skinName?: string | null): number {
  if (!doc.skins.length) return -1;
  if (skinName) {
    const idx = doc.skins.findIndex((s) => (s.isDefault ? 'default' : refString(doc, s.name)) === skinName);
    if (idx >= 0) return idx;
  }
  const nonDefault = doc.skins.findIndex((s) => !s.isDefault && refString(doc, s.name) === 'default');
  if (nonDefault >= 0) return nonDefault;
  const def = doc.skins.findIndex((s) => s.isDefault);
  return def >= 0 ? def : 0;
}

/** Exact animation duration in seconds across all timeline types in `SkelAnimation`. */
export function skelAnimationDuration(animation: SkelAnimation): number {
  let dur = 0;
  for (const s of animation.slots) for (const tl of s.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const b of animation.bones) for (const tl of b.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const ik of animation.ik) if (ik.frames.length) dur = Math.max(dur, ik.frames[ik.frames.length - 1].values[0] as number);
  for (const tr of animation.transform) if (tr.frames.length) dur = Math.max(dur, tr.frames[tr.frames.length - 1].values[0] as number);
  for (const p of animation.paths) for (const tl of p.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const d of animation.deform) for (const s of d.slots) for (const a of s.attachments) if (a.frames.length) dur = Math.max(dur, a.frames[a.frames.length - 1].time);
  for (const o of animation.drawOrder) dur = Math.max(dur, o.time);
  for (const e of animation.events) dur = Math.max(dur, e.time);
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
}

/**
 * Builds a reusable stateful Spine 3.8.75 skeleton evaluator on `doc`.
 * Supports setup pose (`setToSetupPose()`) and arbitrary animation evaluation (`applyAnimation(name, time, loop)`),
 * followed by `updateWorldTransform()` with full IK + Transform + Path constraints.
 */
export function createSkeletonEvaluator(doc: SkelDoc, skinName?: string | null): SkeletonEvaluator {
  const skinIndex = findActiveSkinIndex(doc, skinName);
  const activeSkin: SkelSkin | null = skinIndex >= 0 ? doc.skins[skinIndex] : null;
  const defaultSkinIndex = doc.skins.findIndex((s) => s.isDefault);
  const defaultSkin: SkelSkin | null = defaultSkinIndex >= 0 ? doc.skins[defaultSkinIndex] : null;

  const bones: EvalBone[] = doc.bones.map((data, index) => ({
    index,
    data,
    parent: null,
    children: [],
    x: data.x,
    y: data.y,
    rotation: data.rotation,
    scaleX: data.scaleX,
    scaleY: data.scaleY,
    shearX: data.shearX,
    shearY: data.shearY,
    ax: data.x,
    ay: data.y,
    arotation: data.rotation,
    ascaleX: data.scaleX,
    ascaleY: data.scaleY,
    ashearX: data.shearX,
    ashearY: data.shearY,
    appliedValid: false,
    sorted: false,
    active: true,
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    worldX: 0,
    worldY: 0,
  }));
  for (const bone of bones) {
    if (bone.data.parent >= 0 && bone.data.parent < bones.length) {
      bone.parent = bones[bone.data.parent];
      bone.parent.children.push(bone);
    }
  }

  const slots: EvalSlot[] = doc.slots.map((s, index) => {
    const setupAttachment = refString(doc, s.attachment);
    const setupColor = decodeRgba8888(s.color);
    const hasDarkColor = s.darkColor !== -1;
    const setupDarkColor = hasDarkColor ? decodeRgb888(s.darkColor) : null;
    return {
      index,
      bone: bones[s.bone] ?? bones[0],
      setupAttachment,
      attachmentName: setupAttachment,
      setupColor,
      color: [...setupColor],
      hasDarkColor,
      setupDarkColor,
      darkColor: setupDarkColor ? [...setupDarkColor] : null,
    };
  });
  let drawOrder: number[] = slots.map((_, i) => i);
  const deforms = new Map<string, number[]>();

  const ikConstraints: EvalIk[] = doc.ik.map((data, index) => ({
    index,
    data,
    bones: data.bones.map((idx) => bones[idx]).filter(Boolean),
    target: bones[data.target] ?? bones[0],
    mix: data.mix,
    softness: data.softness,
    bendDirection: data.bendDirection,
    compress: data.compress,
    stretch: data.stretch,
    active: false,
  }));

  const transformConstraints: EvalTransform[] = doc.transform.map((data, index) => ({
    index,
    data,
    bones: data.bones.map((idx) => bones[idx]).filter(Boolean),
    target: bones[data.target] ?? bones[0],
    rotateMix: data.rotateMix,
    translateMix: data.translateMix,
    scaleMix: data.scaleMix,
    shearMix: data.shearMix,
    active: false,
  }));

  const pathConstraints: EvalPath[] = doc.paths.map((data, index) => ({
    index,
    data,
    bones: data.bones.map((idx) => bones[idx]).filter(Boolean),
    target: slots[data.target] ?? slots[0],
    position: data.position,
    spacing: data.spacing,
    rotateMix: data.rotateMix,
    translateMix: data.translateMix,
    active: false,
    spaces: [],
    positions: [],
    world: [],
    curves: [],
    lengths: [],
    segments: [],
  }));

  function getAttachmentInSkin(sIdx: number, slotIndex: number, name: string): { skinIndex: number; key: StringRef; attachment: SkelAttachment } | null {
    const skin = doc.skins[sIdx];
    if (!skin) return null;
    const group = skin.slots.find((g) => g.slot === slotIndex);
    if (!group) return null;
    for (const entry of group.entries) {
      if (refString(doc, entry.key) === name || entryNameOf(doc, entry.key, entry.attachment) === name) {
        return { skinIndex: sIdx, key: entry.key, attachment: entry.attachment };
      }
    }
    return null;
  }

  function getAttachment(slotIndex: number, attachmentName: string): { skinIndex: number; key: StringRef; attachment: SkelAttachment } | null {
    if (skinIndex >= 0) {
      const hit = getAttachmentInSkin(skinIndex, slotIndex, attachmentName);
      if (hit) return hit;
    }
    if (defaultSkinIndex >= 0 && defaultSkinIndex !== skinIndex) {
      return getAttachmentInSkin(defaultSkinIndex, slotIndex, attachmentName);
    }
    return null;
  }

  const updateCache: UpdateItem[] = [];
  const updateCacheReset: EvalBone[] = [];

  function sortBone(bone: EvalBone | null): void {
    if (!bone || bone.sorted) return;
    if (bone.parent) sortBone(bone.parent);
    bone.sorted = true;
    updateCache.push({ kind: 'bone', bone });
  }

  function sortReset(list: readonly EvalBone[]): void {
    for (const bone of list) {
      if (!bone.active) continue;
      if (bone.sorted) sortReset(bone.children);
      bone.sorted = false;
    }
  }

  function isInUpdateCache(bone: EvalBone): boolean {
    return updateCache.some((item) => item.kind === 'bone' && item.bone === bone);
  }

  function sortPathAttachmentWith(att: SkelAttachment, slotBone: EvalBone): void {
    if (att.type !== 'path') return;
    if (!att.vertices.weighted) {
      sortBone(slotBone);
    } else {
      for (const list of att.vertices.perVertex) {
        for (const [bIdx] of list) sortBone(bones[bIdx] ?? null);
      }
    }
  }

  function sortPathSkin(skin: SkelSkin | null, slotIndex: number, slotBone: EvalBone): void {
    if (!skin) return;
    const group = skin.slots.find((g) => g.slot === slotIndex);
    if (!group) return;
    for (const entry of group.entries) sortPathAttachmentWith(entry.attachment, slotBone);
  }

  function buildUpdateCache(): void {
    updateCache.length = 0;
    updateCacheReset.length = 0;
    for (const bone of bones) {
      bone.sorted = bone.data.skinRequired;
      bone.active = !bone.sorted;
    }
    if (activeSkin) {
      for (const bIdx of activeSkin.bones) {
        let bone: EvalBone | null = bones[bIdx] ?? null;
        while (bone !== null) {
          bone.sorted = false;
          bone.active = true;
          bone = bone.parent;
        }
      }
    }

    const total = ikConstraints.length + transformConstraints.length + pathConstraints.length;
    outer: for (let order = 0; order < total; order += 1) {
      for (const ik of ikConstraints) {
        if (ik.data.order === order) {
          ik.active = ik.target.active && (!ik.data.skinRequired || Boolean(activeSkin?.ik.includes(ik.index)));
          if (ik.active && ik.bones.length > 0) {
            sortBone(ik.target);
            const parent = ik.bones[0];
            sortBone(parent);
            if (ik.bones.length > 1) {
              const child = ik.bones[ik.bones.length - 1];
              if (!isInUpdateCache(child)) updateCacheReset.push(child);
            }
            updateCache.push({ kind: 'ik', ik });
            sortReset(parent.children);
            ik.bones[ik.bones.length - 1].sorted = true;
          }
          continue outer;
        }
      }
      for (const tc of transformConstraints) {
        if (tc.data.order === order) {
          tc.active = tc.target.active && (!tc.data.skinRequired || Boolean(activeSkin?.transform.includes(tc.index)));
          if (tc.active) {
            sortBone(tc.target);
            if (tc.data.local) {
              for (const child of tc.bones) {
                sortBone(child.parent);
                if (!isInUpdateCache(child)) updateCacheReset.push(child);
              }
            } else {
              for (const child of tc.bones) sortBone(child);
            }
            updateCache.push({ kind: 'transform', transform: tc });
            for (const child of tc.bones) sortReset(child.children);
            for (const child of tc.bones) child.sorted = true;
          }
          continue outer;
        }
      }
      for (const pc of pathConstraints) {
        if (pc.data.order === order) {
          pc.active = pc.target.bone.active && (!pc.data.skinRequired || Boolean(activeSkin?.path.includes(pc.index)));
          if (pc.active) {
            const slotIndex = pc.target.index;
            const slotBone = pc.target.bone;
            sortPathSkin(activeSkin, slotIndex, slotBone);
            if (defaultSkin && defaultSkin !== activeSkin) sortPathSkin(defaultSkin, slotIndex, slotBone);
            for (const skin of doc.skins) sortPathSkin(skin, slotIndex, slotBone);
            if (pc.target.attachmentName) {
              const cur = getAttachment(slotIndex, pc.target.attachmentName);
              if (cur) sortPathAttachmentWith(cur.attachment, slotBone);
            }
            for (const b of pc.bones) sortBone(b);
            updateCache.push({ kind: 'path', path: pc });
            for (const b of pc.bones) sortReset(b.children);
            for (const b of pc.bones) b.sorted = true;
          }
          continue outer;
        }
      }
    }
    for (const bone of bones) sortBone(bone);
  }

  buildUpdateCache();

  function resolveLiveAttachmentName(slotIndex: number, name: string | null): string | null {
    if (!name) return null;
    return getAttachment(slotIndex, name) ? name : null;
  }

  function setToSetupPose(): void {
    for (const bone of bones) {
      bone.x = bone.data.x;
      bone.y = bone.data.y;
      bone.rotation = bone.data.rotation;
      bone.scaleX = bone.data.scaleX;
      bone.scaleY = bone.data.scaleY;
      bone.shearX = bone.data.shearX;
      bone.shearY = bone.data.shearY;
    }
    for (const slot of slots) {
      slot.attachmentName = resolveLiveAttachmentName(slot.index, slot.setupAttachment);
      slot.color = [...slot.setupColor];
      slot.darkColor = slot.setupDarkColor ? [...slot.setupDarkColor] : null;
    }
    drawOrder = slots.map((_, i) => i);
    deforms.clear();
    for (const ik of ikConstraints) {
      ik.mix = ik.data.mix;
      ik.softness = ik.data.softness;
      ik.bendDirection = ik.data.bendDirection;
      ik.compress = ik.data.compress;
      ik.stretch = ik.data.stretch;
    }
    for (const tc of transformConstraints) {
      tc.rotateMix = tc.data.rotateMix;
      tc.translateMix = tc.data.translateMix;
      tc.scaleMix = tc.data.scaleMix;
      tc.shearMix = tc.data.shearMix;
    }
    for (const pc of pathConstraints) {
      pc.position = pc.data.position;
      pc.spacing = pc.data.spacing;
      pc.rotateMix = pc.data.rotateMix;
      pc.translateMix = pc.data.translateMix;
    }
  }

  function sample1D(frames: readonly SkelFrame[], time: number): number | null {
    if (!frames.length || time < (frames[0].values[0] as number)) return null;
    const last = frames[frames.length - 1];
    if (time >= (last.values[0] as number)) return last.values[1] as number;
    const nextIdx = findNextSkelFrameIndex(frames, time);
    const prev = frames[nextIdx - 1];
    const next = frames[nextIdx];
    const t0 = prev.values[0] as number;
    const t1 = next.values[0] as number;
    const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
    const v0 = prev.values[1] as number;
    return v0 + ((next.values[1] as number) - v0) * pct;
  }

  function sample2D(frames: readonly SkelFrame[], time: number): [number, number] | null {
    if (!frames.length || time < (frames[0].values[0] as number)) return null;
    const last = frames[frames.length - 1];
    if (time >= (last.values[0] as number)) return [last.values[1] as number, last.values[2] as number];
    const nextIdx = findNextSkelFrameIndex(frames, time);
    const prev = frames[nextIdx - 1];
    const next = frames[nextIdx];
    const t0 = prev.values[0] as number;
    const t1 = next.values[0] as number;
    const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
    const x0 = prev.values[1] as number, y0 = prev.values[2] as number;
    return [x0 + ((next.values[1] as number) - x0) * pct, y0 + ((next.values[2] as number) - y0) * pct];
  }

  function applyBoneTimeline(bone: EvalBone, tl: SkelTimeline, time: number): void {
    if (!bone.active || !tl.frames.length) return;
    if (tl.type === BONE_ROTATE) {
      const frames = tl.frames;
      if (time < (frames[0].values[0] as number)) {
        bone.rotation = bone.data.rotation;
        return;
      }
      const last = frames[frames.length - 1];
      if (time >= (last.values[0] as number)) {
        bone.rotation = bone.data.rotation + (last.values[1] as number);
        return;
      }
      const nextIdx = findNextSkelFrameIndex(frames, time);
      const prev = frames[nextIdx - 1];
      const next = frames[nextIdx];
      const t0 = prev.values[0] as number, t1 = next.values[0] as number;
      const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
      const prevRot = prev.values[1] as number;
      const delta = wrapDegDelta((next.values[1] as number) - prevRot);
      bone.rotation = bone.data.rotation + wrapDegDelta(prevRot + delta * pct);
      return;
    }
    const xy = sample2D(tl.frames, time);
    if (tl.type === BONE_TRANSLATE) {
      bone.x = xy ? bone.data.x + xy[0] : bone.data.x;
      bone.y = xy ? bone.data.y + xy[1] : bone.data.y;
    } else if (tl.type === BONE_SCALE) {
      bone.scaleX = xy ? bone.data.scaleX * xy[0] : bone.data.scaleX;
      bone.scaleY = xy ? bone.data.scaleY * xy[1] : bone.data.scaleY;
    } else if (tl.type === BONE_SHEAR) {
      bone.shearX = xy ? bone.data.shearX + xy[0] : bone.data.shearX;
      bone.shearY = xy ? bone.data.shearY + xy[1] : bone.data.shearY;
    }
  }

  function expandDeformFrame(frame: SkelDeformFrame, totalLen: number): number[] {
    const out = new Array<number>(totalLen).fill(0);
    for (let i = 0; i < frame.values.length; i += 1) {
      if (frame.start + i < totalLen) out[frame.start + i] = frame.values[i];
    }
    return out;
  }

  function deformVectorLength(att: SkelAttachment): number {
    if (att.type === 'mesh') {
      return att.vertices.weighted
        ? att.vertices.perVertex.reduce((sum, l) => sum + l.length * 2, 0)
        : att.vertices.xy.length;
    }
    if (att.type === 'path' || att.type === 'boundingbox' || att.type === 'clipping') {
      return att.vertices.weighted
        ? att.vertices.perVertex.reduce((sum, l) => sum + l.length * 2, 0)
        : att.vertices.xy.length;
    }
    return 0;
  }

  function applyAnimation(animationName: string, rawTime: number, loop = false): boolean {
    const anim = doc.animations.find((a) => a.name === animationName);
    if (!anim) return false;
    const dur = skelAnimationDuration(anim);
    const time = loop && dur > 0 ? ((rawTime % dur) + dur) % dur : Math.max(0, rawTime);

    // 1. Slot attachment & color/two-color timelines
    for (const sEntry of anim.slots) {
      const slot = slots[sEntry.slot];
      if (!slot) continue;
      for (const tl of sEntry.timelines) {
        if (!tl.frames.length) continue;
        if (tl.type === SLOT_ATTACHMENT) {
          if (time < (tl.frames[0].values[0] as number)) {
            slot.attachmentName = resolveLiveAttachmentName(sEntry.slot, slot.setupAttachment);
          } else {
            const idx = time >= (tl.frames[tl.frames.length - 1].values[0] as number)
              ? tl.frames.length - 1
              : findNextSkelFrameIndex(tl.frames, time) - 1;
            slot.attachmentName = resolveLiveAttachmentName(sEntry.slot, refString(doc, tl.frames[idx].values[1] as number));
          }
        } else if (tl.type === SLOT_COLOR) {
          if (!slot.bone.active) continue;
          const frames = tl.frames;
          if (time < (frames[0].values[0] as number)) {
            slot.color = [...slot.setupColor];
          } else if (time >= (frames[frames.length - 1].values[0] as number)) {
            slot.color = decodeRgba8888(frames[frames.length - 1].values[1] as number);
          } else {
            const nextIdx = findNextSkelFrameIndex(frames, time);
            const prev = frames[nextIdx - 1];
            const next = frames[nextIdx];
            const t0 = prev.values[0] as number;
            const t1 = next.values[0] as number;
            const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
            const c0 = decodeRgba8888(prev.values[1] as number);
            const c1 = decodeRgba8888(next.values[1] as number);
            slot.color = [
              c0[0] + (c1[0] - c0[0]) * pct,
              c0[1] + (c1[1] - c0[1]) * pct,
              c0[2] + (c1[2] - c0[2]) * pct,
              c0[3] + (c1[3] - c0[3]) * pct,
            ];
          }
        } else if (tl.type === SLOT_TWO_COLOR) {
          if (!slot.bone.active) continue;
          const frames = tl.frames;
          if (time < (frames[0].values[0] as number)) {
            slot.color = [...slot.setupColor];
            slot.darkColor = slot.setupDarkColor ? [...slot.setupDarkColor] : null;
          } else if (time >= (frames[frames.length - 1].values[0] as number)) {
            const last = frames[frames.length - 1];
            slot.color = decodeRgba8888(last.values[1] as number);
            if (slot.hasDarkColor) slot.darkColor = decodeRgb888(last.values[2] as number);
          } else {
            const nextIdx = findNextSkelFrameIndex(frames, time);
            const prev = frames[nextIdx - 1];
            const next = frames[nextIdx];
            const t0 = prev.values[0] as number;
            const t1 = next.values[0] as number;
            const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
            const c0 = decodeRgba8888(prev.values[1] as number);
            const c1 = decodeRgba8888(next.values[1] as number);
            slot.color = [
              c0[0] + (c1[0] - c0[0]) * pct,
              c0[1] + (c1[1] - c0[1]) * pct,
              c0[2] + (c1[2] - c0[2]) * pct,
              c0[3] + (c1[3] - c0[3]) * pct,
            ];
            if (slot.hasDarkColor) {
              const d0 = decodeRgb888(prev.values[2] as number);
              const d1 = decodeRgb888(next.values[2] as number);
              slot.darkColor = [
                d0[0] + (d1[0] - d0[0]) * pct,
                d0[1] + (d1[1] - d0[1]) * pct,
                d0[2] + (d1[2] - d0[2]) * pct,
              ];
            }
          }
        }
      }
    }

    // 2. Bone timelines
    for (const bEntry of anim.bones) {
      const bone = bones[bEntry.bone];
      if (!bone) continue;
      for (const tl of bEntry.timelines) applyBoneTimeline(bone, tl, time);
    }

    // 3. IK constraint timelines
    for (const ikEntry of anim.ik) {
      const ik = ikConstraints[ikEntry.index];
      if (!ik || !ik.active || !ikEntry.frames.length) continue;
      const frames = ikEntry.frames;
      if (time < (frames[0].values[0] as number)) {
        ik.mix = ik.data.mix;
        ik.softness = ik.data.softness;
        ik.bendDirection = ik.data.bendDirection;
        ik.compress = ik.data.compress;
        ik.stretch = ik.data.stretch;
      } else if (time >= (frames[frames.length - 1].values[0] as number)) {
        const last = frames[frames.length - 1];
        ik.mix = last.values[1] as number;
        ik.softness = last.values[2] as number;
        ik.bendDirection = last.values[3] as number;
        ik.compress = Boolean(last.values[4]);
        ik.stretch = Boolean(last.values[5]);
      } else {
        const nextIdx = findNextSkelFrameIndex(frames, time);
        const prev = frames[nextIdx - 1], next = frames[nextIdx];
        const t0 = prev.values[0] as number, t1 = next.values[0] as number;
        const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
        ik.mix = (prev.values[1] as number) + ((next.values[1] as number) - (prev.values[1] as number)) * pct;
        ik.softness = (prev.values[2] as number) + ((next.values[2] as number) - (prev.values[2] as number)) * pct;
        ik.bendDirection = prev.values[3] as number;
        ik.compress = Boolean(prev.values[4]);
        ik.stretch = Boolean(prev.values[5]);
      }
    }

    // 4. Transform constraint timelines
    for (const trEntry of anim.transform) {
      const tc = transformConstraints[trEntry.index];
      if (!tc || !tc.active || !trEntry.frames.length) continue;
      const frames = trEntry.frames;
      if (time < (frames[0].values[0] as number)) {
        tc.rotateMix = tc.data.rotateMix;
        tc.translateMix = tc.data.translateMix;
        tc.scaleMix = tc.data.scaleMix;
        tc.shearMix = tc.data.shearMix;
      } else if (time >= (frames[frames.length - 1].values[0] as number)) {
        const last = frames[frames.length - 1];
        tc.rotateMix = last.values[1] as number;
        tc.translateMix = last.values[2] as number;
        tc.scaleMix = last.values[3] as number;
        tc.shearMix = last.values[4] as number;
      } else {
        const nextIdx = findNextSkelFrameIndex(frames, time);
        const prev = frames[nextIdx - 1], next = frames[nextIdx];
        const t0 = prev.values[0] as number, t1 = next.values[0] as number;
        const pct = evaluateSpineCurvePercent(prev.curve, t1 > t0 ? (time - t0) / (t1 - t0) : 0);
        tc.rotateMix = (prev.values[1] as number) + ((next.values[1] as number) - (prev.values[1] as number)) * pct;
        tc.translateMix = (prev.values[2] as number) + ((next.values[2] as number) - (prev.values[2] as number)) * pct;
        tc.scaleMix = (prev.values[3] as number) + ((next.values[3] as number) - (prev.values[3] as number)) * pct;
        tc.shearMix = (prev.values[4] as number) + ((next.values[4] as number) - (prev.values[4] as number)) * pct;
      }
    }

    // 5. Path constraint timelines
    for (const pEntry of anim.paths) {
      const pc = pathConstraints[pEntry.index];
      if (!pc || !pc.active) continue;
      for (const tl of pEntry.timelines) {
        if (tl.type === PATH_POSITION) {
          const val = sample1D(tl.frames, time);
          pc.position = val === null ? pc.data.position : val;
        } else if (tl.type === PATH_SPACING) {
          const val = sample1D(tl.frames, time);
          pc.spacing = val === null ? pc.data.spacing : val;
        } else if (tl.type === PATH_MIX) {
          const xy = sample2D(tl.frames, time);
          pc.rotateMix = xy === null ? pc.data.rotateMix : xy[0];
          pc.translateMix = xy === null ? pc.data.translateMix : xy[1];
        }
      }
    }

    // 6. Deform timelines
    for (const dSkin of anim.deform) {
      if (dSkin.skin !== skinIndex && dSkin.skin !== defaultSkinIndex) continue;
      for (const dSlot of dSkin.slots) {
        for (const dAtt of dSlot.attachments) {
          const frames = dAtt.frames;
          if (!frames.length) continue;
          const keyName = refString(doc, dAtt.key);
          if (!keyName) continue;
          const targetEntry = getAttachmentInSkin(dSkin.skin, dSlot.slot, keyName);
          if (!targetEntry) continue;
          const vecLen = deformVectorLength(targetEntry.attachment);
          if (vecLen <= 0) continue;
          const mapKey = `${dSkin.skin}:${dSlot.slot}:${dAtt.key}`;
          if (time < frames[0].time) {
            deforms.delete(mapKey);
          } else if (time >= frames[frames.length - 1].time) {
            deforms.set(mapKey, expandDeformFrame(frames[frames.length - 1], vecLen));
          } else {
            const nextIdx = findNextFrameIndex(frames, time);
            const prev = frames[nextIdx - 1], next = frames[nextIdx];
            const pct = evaluateSpineCurvePercent(prev.curve, next.time > prev.time ? (time - prev.time) / (next.time - prev.time) : 0);
            const v0 = expandDeformFrame(prev, vecLen);
            const v1 = expandDeformFrame(next, vecLen);
            for (let k = 0; k < vecLen; k += 1) v0[k] += (v1[k] - v0[k]) * pct;
            deforms.set(mapKey, v0);
          }
        }
      }
    }

    // 7. DrawOrder timeline
    if (anim.drawOrder.length > 0) {
      if (time < anim.drawOrder[0].time) {
        drawOrder = slots.map((_, i) => i);
      } else {
        const frameIdx = time >= anim.drawOrder[anim.drawOrder.length - 1].time
          ? anim.drawOrder.length - 1
          : findNextFrameIndex(anim.drawOrder, time) - 1;
        const offsets = anim.drawOrder[frameIdx].offsets;
        const slotCount = slots.length;
        const nextOrder = new Array<number>(slotCount).fill(-1);
        const unchanged = new Array<number>(Math.max(0, slotCount - offsets.length)).fill(0);
        let originalIndex = 0;
        let unchangedIndex = 0;
        for (const [slotIndex, offset] of offsets) {
          while (originalIndex !== slotIndex && originalIndex < slotCount) {
            unchanged[unchangedIndex++] = originalIndex++;
          }
          const dest = originalIndex + offset;
          if (dest >= 0 && dest < slotCount) nextOrder[dest] = originalIndex;
          originalIndex += 1;
        }
        while (originalIndex < slotCount) unchanged[unchangedIndex++] = originalIndex++;
        for (let i = slotCount - 1; i >= 0; i -= 1) {
          if (nextOrder[i] === -1) nextOrder[i] = unchanged[--unchangedIndex] ?? i;
        }
        drawOrder = nextOrder;
      }
    }

    return true;
  }

  function resolvePathAttachment(slot: EvalSlot): { path: SkelPathAttachment; deform: number[] | null } | null {
    if (!slot.attachmentName) return null;
    const found = getAttachment(slot.index, slot.attachmentName);
    if (!found || found.attachment.type !== 'path') return null;
    const deform = deforms.get(`${found.skinIndex}:${slot.index}:${found.key}`) ?? null;
    return { path: found.attachment, deform };
  }

  function updateWorldTransform(): BoneWorld[] {
    for (const bone of updateCacheReset) {
      bone.ax = bone.x;
      bone.ay = bone.y;
      bone.arotation = bone.rotation;
      bone.ascaleX = bone.scaleX;
      bone.ascaleY = bone.scaleY;
      bone.ashearX = bone.shearX;
      bone.ashearY = bone.shearY;
      bone.appliedValid = true;
    }
    for (const item of updateCache) {
      if (item.kind === 'bone') {
        const b = item.bone;
        updateBoneWorldWith(b, b.x, b.y, b.rotation, b.scaleX, b.scaleY, b.shearX, b.shearY);
      } else if (item.kind === 'ik') {
        applyIkConstraint(item.ik);
      } else if (item.kind === 'transform') {
        applyTransformConstraint(item.transform);
      } else {
        applyPathConstraint(item.path, bones, resolvePathAttachment);
      }
    }
    return bones.map((b) => ({ a: b.a, b: b.b, c: b.c, d: b.d, worldX: b.worldX, worldY: b.worldY }));
  }

  function getDeform(slotIndex: number, attachmentName: string): number[] | null {
    const found = getAttachment(slotIndex, attachmentName);
    if (!found) return null;
    if (found.attachment.type === 'linkedmesh') {
      const parentInfo = resolveLinkedMeshParent(doc, slotIndex, found.skinIndex, found.attachment);
      if (parentInfo && found.attachment.inheritDeform) {
        return deforms.get(`${found.skinIndex}:${slotIndex}:${found.key}`)
          ?? deforms.get(`${parentInfo.skinIndex}:${slotIndex}:${parentInfo.key}`)
          ?? null;
      }
    }
    return deforms.get(`${found.skinIndex}:${slotIndex}:${found.key}`) ?? null;
  }

  function snapshot(): EvaluatedPoseSnapshot {
    const worldBones = updateWorldTransform();
    const activeSlots: Array<{ slot: number; attachment: string }> = [];
    for (const slotIdx of drawOrder) {
      const name = slots[slotIdx]?.attachmentName;
      if (name) activeSlots.push({ slot: slotIdx, attachment: name });
    }
    const slotColors: Array<[number, number, number, number]> = slots.map((s) => [
      s.color[0],
      s.color[1],
      s.color[2],
      s.color[3],
    ]);
    const slotAlphas: number[] = slotColors.map((c) => clamp(c[3], 0, 1));
    const slotDarkColors: Array<[number, number, number] | null> = slots.map((s) => (
      s.darkColor ? [s.darkColor[0], s.darkColor[1], s.darkColor[2]] : null
    ));
    return {
      bones: worldBones,
      activeSlots,
      drawOrder: [...drawOrder],
      deforms: new Map(deforms),
      slotAlphas,
      slotColors,
      slotDarkColors,
    };
  }

  setToSetupPose();

  return {
    doc,
    skinIndex,
    setToSetupPose,
    applyAnimation,
    updateWorldTransform,
    snapshot,
    getAttachment,
    getDeform,
  };
}

/** Exact setup-pose world transforms for every bone in `doc` (including IK, Transform, and Path constraints). */
export function evaluateSetupWorldTransforms(doc: SkelDoc, skinName?: string | null): BoneWorld[] {
  const evaluator = createSkeletonEvaluator(doc, skinName);
  evaluator.setToSetupPose();
  return evaluator.updateWorldTransform();
}

/** Evaluates `doc` at `time` (seconds) of `animationName` (from clean setup pose) with all constraints applied. */
export function evaluateAnimationPose(
  doc: SkelDoc,
  animationName: string,
  time: number,
  options: { loop?: boolean; skinName?: string | null } = {},
): EvaluatedPoseSnapshot {
  const evaluator = createSkeletonEvaluator(doc, options.skinName);
  evaluator.setToSetupPose();
  evaluator.applyAnimation(animationName, time, options.loop ?? false);
  return evaluator.snapshot();
}

/** Resolves an attachment entry `(skinIndex, key, attachment)` on `slotIndex` matching active skin + default skin fallback. */
export function resolvePoseSkinAttachment(
  doc: SkelDoc,
  slotIndex: number,
  attachmentName: string,
  skinName?: string | null,
): { skinIndex: number; key: StringRef; attachment: SkelAttachment } | null {
  const skinIndex = findActiveSkinIndex(doc, skinName);
  const defaultSkinIndex = doc.skins.findIndex((s) => s.isDefault);
  const searchIn = (sIdx: number) => {
    const skin = doc.skins[sIdx];
    const group = skin?.slots.find((g) => g.slot === slotIndex);
    if (!group) return null;
    for (const entry of group.entries) {
      if (refString(doc, entry.key) === attachmentName || entryNameOf(doc, entry.key, entry.attachment) === attachmentName) {
        return { skinIndex: sIdx, key: entry.key, attachment: entry.attachment };
      }
    }
    return null;
  };
  if (skinIndex >= 0) {
    const hit = searchIn(skinIndex);
    if (hit) return hit;
  }
  if (defaultSkinIndex >= 0 && defaultSkinIndex !== skinIndex) {
    return searchIn(defaultSkinIndex);
  }
  return null;
}

/** Looks up the interpolated deform vector for `(slotIndex, attachmentName)` from an `EvaluatedPoseSnapshot`. */
export function getPoseAttachmentDeform(
  doc: SkelDoc,
  pose: Pick<EvaluatedPoseSnapshot, 'deforms'>,
  slotIndex: number,
  attachmentName: string,
  skinName?: string | null,
): number[] | null {
  const found = resolvePoseSkinAttachment(doc, slotIndex, attachmentName, skinName);
  if (!found) return null;
  if (found.attachment.type === 'linkedmesh') {
    const parentInfo = resolveLinkedMeshParent(doc, slotIndex, found.skinIndex, found.attachment);
    if (parentInfo && found.attachment.inheritDeform) {
      return pose.deforms.get(`${found.skinIndex}:${slotIndex}:${found.key}`)
        ?? pose.deforms.get(`${parentInfo.skinIndex}:${slotIndex}:${parentInfo.key}`)
        ?? null;
    }
  }
  return pose.deforms.get(`${found.skinIndex}:${slotIndex}:${found.key}`) ?? null;
}

/** Finds the concrete `SkelMesh` parent of a `SkelLinkedMesh`. */
export function resolveLinkedMeshParent(
  doc: SkelDoc,
  slotIndex: number,
  currentSkinIndex: number,
  linked: SkelLinkedMesh,
): { skinIndex: number; key: StringRef; mesh: SkelMesh } | null {
  const parentName = refString(doc, linked.parent);
  if (!parentName) return null;
  const targetSkinName = refString(doc, linked.skin);
  let targetSkinIdx = currentSkinIndex;
  if (targetSkinName !== null) {
    const found = doc.skins.findIndex((s) => !s.isDefault && refString(doc, s.name) === targetSkinName);
    if (found >= 0) targetSkinIdx = found;
  } else {
    const def = doc.skins.findIndex((s) => s.isDefault);
    if (def >= 0) targetSkinIdx = def;
  }
  const skin = doc.skins[targetSkinIdx];
  const group = skin?.slots.find((g) => g.slot === slotIndex);
  if (!group) return null;
  for (const entry of group.entries) {
    if (entry.attachment.type !== 'mesh') continue;
    if (refString(doc, entry.key) === parentName || refString(doc, entry.attachment.name) === parentName) {
      return { skinIndex: targetSkinIdx, key: entry.key, mesh: entry.attachment };
    }
  }
  return null;
}

/**
 * Decouples `SkelLinkedMesh` attachments in `doc` (optionally filtered by `regionName`) into standalone
 * `SkelMesh` instances, duplicating inherited deform timelines so reshaping/widening never fails or mutates siblings.
 */
export function decoupleLinkedMeshes(doc: SkelDoc, targetRegionName?: string): number {
  let converted = 0;
  doc.skins.forEach((skin, skinIdx) => {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'linkedmesh') continue;
        const linked = entry.attachment;
        const region = refString(doc, linked.path) ?? refString(doc, linked.name) ?? refString(doc, entry.key);
        if (targetRegionName && region !== targetRegionName) continue;
        const parentInfo = resolveLinkedMeshParent(doc, group.slot, skinIdx, linked);
        if (!parentInfo) continue;
        const parentMesh = parentInfo.mesh;
        const clonedVertices: SkelVertices = parentMesh.vertices.weighted
          ? { weighted: true, perVertex: parentMesh.vertices.perVertex.map((l) => l.map((w) => [...w] as [number, number, number, number])) }
          : { weighted: false, xy: [...parentMesh.vertices.xy] };
        const standalone: SkelMesh = {
          type: 'mesh',
          name: linked.name,
          path: linked.path || (region ? internString(doc, region) : parentMesh.path),
          color: linked.color,
          uvs: [...parentMesh.uvs],
          triangles: [...parentMesh.triangles],
          vertices: clonedVertices,
          hullLength: parentMesh.hullLength,
          nonessential: doc.nonessential !== null
            ? {
                edges: [...(parentMesh.nonessential?.edges ?? [])],
                width: linked.size?.[0] ?? parentMesh.nonessential?.width ?? 0,
                height: linked.size?.[1] ?? parentMesh.nonessential?.height ?? 0,
              }
            : null,
        };
        entry.attachment = standalone;
        converted += 1;

        // If `inheritDeform` was true and no explicit deform timeline existed for this entry, copy parent's deform timeline.
        if (linked.inheritDeform) {
          for (const anim of doc.animations) {
            const parentDeformSkin = anim.deform.find((d) => d.skin === parentInfo.skinIndex);
            const parentDeformAtt = parentDeformSkin?.slots
              .find((s) => s.slot === group.slot)?.attachments
              .find((a) => a.key === parentInfo.key);
            if (!parentDeformAtt || !parentDeformAtt.frames.length) continue;

            let destSkin = anim.deform.find((d) => d.skin === skinIdx);
            if (!destSkin) {
              destSkin = { skin: skinIdx, slots: [] };
              anim.deform.push(destSkin);
            }
            let destSlot = destSkin.slots.find((s) => s.slot === group.slot);
            if (!destSlot) {
              destSlot = { slot: group.slot, attachments: [] };
              destSkin.slots.push(destSlot);
            }
            if (!destSlot.attachments.some((a) => a.key === entry.key)) {
              destSlot.attachments.push({
                key: entry.key,
                frames: parentDeformAtt.frames.map((f) => ({
                  time: f.time,
                  start: f.start,
                  values: [...f.values],
                  curve: f.curve ? { type: f.curve.type, bezier: f.curve.bezier ? [...f.curve.bezier] as [number, number, number, number] : null } : null,
                })),
              });
            }
          }
        }
      }
    }
  });
  return converted;
}

/**
 * Expands any `SkelClipping` polygon whose clipping slot range `[clipSlotIndex .. endSlot]` encloses
 * `targetSlotIndex` outward from its centroid by `marginWorld` Spine units, so widened garments inside
 * a clipping mask are never chopped off at runtime.
 */
export function expandEnclosingClippingMasks(
  doc: SkelDoc,
  targetSlotIndex: number,
  marginWorld: number,
  worldBones?: readonly BoneWorld[],
): number {
  if (!(marginWorld > 0)) return 0;
  const world = worldBones ?? evaluateSetupWorldTransforms(doc);
  let expanded = 0;

  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const clipSlot = group.slot;
      if (clipSlot > targetSlotIndex) continue;
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'clipping') continue;
        const clip = entry.attachment;
        if (targetSlotIndex > clip.endSlot) continue;
        const slotBone = world[doc.slots[clipSlot]?.bone ?? 0];
        if (!slotBone) continue;

        if (!clip.vertices.weighted) {
          const xy = clip.vertices.xy;
          const n = Math.floor(xy.length / 2);
          if (n < 3) continue;
          const pts: Array<[number, number]> = [];
          let cx = 0, cy = 0;
          for (let i = 0; i < n; i += 1) {
            const wx = slotBone.a * xy[i * 2] + slotBone.b * xy[i * 2 + 1] + slotBone.worldX;
            const wy = slotBone.c * xy[i * 2] + slotBone.d * xy[i * 2 + 1] + slotBone.worldY;
            pts.push([wx, wy]);
            cx += wx; cy += wy;
          }
          cx /= n; cy /= n;
          const det = slotBone.a * slotBone.d - slotBone.b * slotBone.c;
          if (Math.abs(det) < 1e-8) continue;
          for (let i = 0; i < n; i += 1) {
            const dx = pts[i][0] - cx, dy = pts[i][1] - cy;
            const len = Math.hypot(dx, dy);
            const wx = len > 1e-4 ? pts[i][0] + (dx / len) * marginWorld : pts[i][0];
            const wy = len > 1e-4 ? pts[i][1] + (dy / len) * marginWorld : pts[i][1];
            const rx = wx - slotBone.worldX, ry = wy - slotBone.worldY;
            xy[i * 2] = (rx * slotBone.d - ry * slotBone.b) / det;
            xy[i * 2 + 1] = (ry * slotBone.a - rx * slotBone.c) / det;
          }
          expanded += 1;
        } else {
          const pv = clip.vertices.perVertex;
          const n = pv.length;
          if (n < 3) continue;
          const pts: Array<[number, number]> = [];
          let cx = 0, cy = 0;
          for (const list of pv) {
            let wx = 0, wy = 0;
            for (const [bIdx, bx, by, w] of list) {
              const b = world[bIdx];
              wx += (b.a * bx + b.b * by + b.worldX) * w;
              wy += (b.c * bx + b.d * by + b.worldY) * w;
            }
            pts.push([wx, wy]);
            cx += wx; cy += wy;
          }
          cx /= n; cy /= n;
          for (let i = 0; i < n; i += 1) {
            const dx = pts[i][0] - cx, dy = pts[i][1] - cy;
            const len = Math.hypot(dx, dy);
            if (len <= 1e-4) continue;
            const wx = pts[i][0] + (dx / len) * marginWorld;
            const wy = pts[i][1] + (dy / len) * marginWorld;
            for (const tuple of pv[i]) {
              const b = world[tuple[0]];
              const det = b.a * b.d - b.b * b.c;
              if (Math.abs(det) < 1e-8) continue;
              const rx = wx - b.worldX, ry = wy - b.worldY;
              tuple[1] = (rx * b.d - ry * b.b) / det;
              tuple[2] = (ry * b.a - rx * b.c) / det;
            }
          }
          expanded += 1;
        }
      }
    }
  }
  return expanded;
}
