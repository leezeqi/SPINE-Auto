// Setup-pose geometry of a skeleton document, in Spine's own y-up space: each bone's world transform
// (full Spine 3.8.75 Bone.updateWorldTransform + IK, Transform, and Path constraints via evaluator.ts),
// and where a mesh's vertices sit in a chosen bone's local space.
import type { SkelDoc, SkelMesh } from './codec.ts';
import {
  createSkeletonEvaluator,
  decoupleLinkedMeshes,
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  expandEnclosingClippingMasks,
  resolveLinkedMeshParent,
  skelAnimationDuration,
  type BoneWorld,
} from './evaluator.ts';

export {
  createSkeletonEvaluator,
  decoupleLinkedMeshes,
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  expandEnclosingClippingMasks,
  resolveLinkedMeshParent,
  skelAnimationDuration,
  type BoneWorld,
};

const DEG = Math.PI / 180;
const cosDeg = (degrees: number) => Math.cos(degrees * DEG);
const sinDeg = (degrees: number) => Math.sin(degrees * DEG);
// transformMode values as stored in the binary.
const NORMAL = 0, ONLY_TRANSLATION = 1, NO_ROTATION_OR_REFLECTION = 2, NO_SCALE = 3;

/** Unconstrained pure-bone-hierarchy world transforms (only used for diagnostic comparison against constrained pose). */
export function setupWorldTransformsUnconstrained(doc: SkelDoc): BoneWorld[] {
  const world: BoneWorld[] = [];
  doc.bones.forEach((bone, index) => {
    const { x, y, rotation, scaleX, scaleY, shearX, shearY } = bone;
    if (index === 0 || bone.parent < 0) {
      const rotationY = rotation + 90 + shearY;
      world.push({ a: cosDeg(rotation + shearX) * scaleX, b: cosDeg(rotationY) * scaleY, c: sinDeg(rotation + shearX) * scaleX, d: sinDeg(rotationY) * scaleY, worldX: x, worldY: y });
      return;
    }
    const parent = world[bone.parent];
    let pa = parent.a, pb = parent.b, pc = parent.c, pd = parent.d;
    const worldX = pa * x + pb * y + parent.worldX, worldY = pc * x + pd * y + parent.worldY;
    let a: number, b: number, c: number, d: number;
    if (bone.transformMode === NORMAL) {
      const rotationY = rotation + 90 + shearY;
      const la = cosDeg(rotation + shearX) * scaleX, lb = cosDeg(rotationY) * scaleY, lc = sinDeg(rotation + shearX) * scaleX, ld = sinDeg(rotationY) * scaleY;
      a = pa * la + pb * lc; b = pa * lb + pb * ld; c = pc * la + pd * lc; d = pc * lb + pd * ld;
    } else if (bone.transformMode === ONLY_TRANSLATION) {
      const rotationY = rotation + 90 + shearY;
      a = cosDeg(rotation + shearX) * scaleX; b = cosDeg(rotationY) * scaleY; c = sinDeg(rotation + shearX) * scaleX; d = sinDeg(rotationY) * scaleY;
    } else if (bone.transformMode === NO_ROTATION_OR_REFLECTION) {
      let s = pa * pa + pc * pc, prx: number;
      if (s > 1e-4) { s = Math.abs(pa * pd - pb * pc) / s; pb = pc * s; pd = pa * s; prx = Math.atan2(pc, pa) / DEG; }
      else { pa = 0; pc = 0; prx = 90 - Math.atan2(pd, pb) / DEG; }
      const rx = rotation + shearX - prx, ry = rotation + shearY - prx + 90;
      const la = cosDeg(rx) * scaleX, lb = cosDeg(ry) * scaleY, lc = sinDeg(rx) * scaleX, ld = sinDeg(ry) * scaleY;
      a = pa * la - pb * lc; b = pa * lb - pb * ld; c = pc * la + pd * lc; d = pc * lb + pd * ld;
    } else {
      const cos = cosDeg(rotation), sin = sinDeg(rotation);
      let za = pa * cos + pb * sin, zc = pc * cos + pd * sin;
      let s = Math.sqrt(za * za + zc * zc);
      if (s > 1e-5) s = 1 / s;
      za *= s; zc *= s;
      s = Math.sqrt(za * za + zc * zc);
      if (bone.transformMode === NO_SCALE && pa * pd - pb * pc < 0) s = -s;
      const r = Math.PI / 2 + Math.atan2(zc, za);
      const zb = Math.cos(r) * s, zd = Math.sin(r) * s;
      const la = cosDeg(shearX) * scaleX, lb = cosDeg(90 + shearY) * scaleY, lc = sinDeg(shearX) * scaleX, ld = sinDeg(90 + shearY) * scaleY;
      a = za * la + zb * lc; b = za * lb + zb * ld; c = zc * la + zd * lc; d = zc * lb + zd * ld;
    }
    world.push({ a, b, c, d, worldX, worldY });
  });
  return world;
}

/** Setup-pose world transforms for every bone in `doc` with all IK, Transform, and Path constraints applied. */
export function setupWorldTransforms(doc: SkelDoc): BoneWorld[] {
  return evaluateSetupWorldTransforms(doc);
}

/** World point → the bone's local space. */
export function toBoneLocal(bone: BoneWorld, x: number, y: number): [number, number] {
  const det = bone.a * bone.d - bone.b * bone.c;
  const dx = x - bone.worldX, dy = y - bone.worldY;
  return [(dx * bone.d - dy * bone.b) / det, (dy * bone.a - dx * bone.c) / det];
}

/** The mesh's setup-pose vertices in world space; unweighted vertices are relative to the slot's bone. */
export function meshSetupWorldPoints(doc: SkelDoc, mesh: SkelMesh, slotBone: number, world = setupWorldTransforms(doc)): Array<[number, number]> {
  const vertices = mesh.vertices;
  if (!vertices.weighted) {
    const bone = world[slotBone];
    const points: Array<[number, number]> = [];
    for (let i = 0; i < vertices.xy.length; i += 2) points.push([bone.a * vertices.xy[i] + bone.b * vertices.xy[i + 1] + bone.worldX, bone.c * vertices.xy[i] + bone.d * vertices.xy[i + 1] + bone.worldY]);
    return points;
  }
  return vertices.perVertex.map((list) => {
    let wx = 0, wy = 0;
    for (const [index, vx, vy, weight] of list) { const bone = world[index]; wx += (bone.a * vx + bone.b * vy + bone.worldX) * weight; wy += (bone.c * vx + bone.d * vy + bone.worldY) * weight; }
    return [wx, wy];
  });
}

/** The mesh's setup-pose vertices in `bone`'s local space. */
export function meshSetupPointsInBone(doc: SkelDoc, mesh: SkelMesh, slotBone: number, bone: number): Array<[number, number]> {
  const world = setupWorldTransforms(doc);
  return meshSetupWorldPoints(doc, mesh, slotBone, world).map(([x, y]) => toBoneLocal(world[bone], x, y));
}

/** Share of vertices whose largest weight is on `bone`; an unweighted mesh moves with its slot bone only, so 1. */
export function dominantBoneShare(mesh: SkelMesh, bone: number): number {
  if (!mesh.vertices.weighted) return 1;
  const lists = mesh.vertices.perVertex;
  if (!lists.length) return 0;
  const dominant = lists.filter((list) => list.reduce((best, entry) => (entry[3] > best[3] ? entry : best))[0] === bone).length;
  return dominant / lists.length;
}

export const MIN_FULL_CONTROL_WEIGHT = 0.98;

/**
 * Share of vertices (0..1) whose accumulated weight on `bone` is `>= minWeight` (default `0.98`).
 * Unlike `dominantBoneShare` (which can return 1.0 even when every vertex is split e.g. 0.40/0.35/0.25),
 * `fullControlBoneShare` enforces true single-bone rigid control on each passing vertex.
 */
export function fullControlBoneShare(mesh: SkelMesh, bone: number, minWeight = MIN_FULL_CONTROL_WEIGHT): number {
  if (!mesh.vertices.weighted) return 1;
  const lists = mesh.vertices.perVertex;
  if (!lists.length) return 0;
  let full = 0;
  for (const list of lists) {
    let weightOnBone = 0;
    for (const [bIdx, , , w] of list) {
      if (bIdx === bone) weightOnBone += w;
    }
    if (weightOnBone >= minWeight) full += 1;
  }
  return full / lists.length;
}

/** The mesh's vertices in world space in any evaluated pose, with optional deform vertex offsets. */
export function meshWorldPoints(
  mesh: SkelMesh,
  slotBone: number,
  bones: readonly BoneWorld[],
  offsets: readonly number[] | null,
): Array<[number, number]> {
  const shift = (index: number) => offsets?.[index] ?? 0;
  if (!mesh.vertices.weighted) {
    const { xy } = mesh.vertices;
    const bone = bones[slotBone];
    return Array.from({ length: xy.length / 2 }, (_, i) => {
      const x = xy[i * 2] + shift(i * 2);
      const y = xy[i * 2 + 1] + shift(i * 2 + 1);
      return [bone.a * x + bone.b * y + bone.worldX, bone.c * x + bone.d * y + bone.worldY];
    });
  }
  let at = 0;
  return mesh.vertices.perVertex.map((list) => {
    let wx = 0;
    let wy = 0;
    for (const [index, vx, vy, weight] of list) {
      const bone = bones[index];
      const x = vx + shift(at);
      const y = vy + shift(at + 1);
      at += 2;
      wx += (bone.a * x + bone.b * y + bone.worldX) * weight;
      wy += (bone.c * x + bone.d * y + bone.worldY) * weight;
    }
    return [wx, wy];
  });
}
