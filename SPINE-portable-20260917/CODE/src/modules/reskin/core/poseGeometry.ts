// Where each visible part's picture lies on the captured template picture (the guide): the pose comes
// from the capture's bones, while mesh vertices and interpolated deform offsets at arbitrary reference
// sample times `t >= 0` come from the skeleton evaluator (`evaluateSampledPose` / `getPoseAttachmentDeform`).
// Pure module.
import { refString, type SkelDoc, type SkelRegion } from '../skel/codec.ts';
import { getPoseAttachmentDeform, type EvaluatedPoseSnapshot } from '../skel/evaluator.ts';
import { meshWorldPoints, resolveLinkedMeshParent, type BoneWorld } from '../skel/pose.ts';
import { evaluateSampledPose, type AnimationSamplingMode } from '../skel/sampleTime.ts';
import type { RgbaImage } from './contracts.ts';
import { smoothMap } from './smoothMap.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export type DeformLookupMap = ReadonlyMap<string, readonly number[] | Float32Array>;

export interface PoseDeformEvalOptions {
  animationName?: string;
  timeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
  skinName?: string | null;
  deforms?: DeformLookupMap;
}

/** One captured frame at its reference animation & sample timestamp (defaults to time 0 when `timeSeconds` is omitted). */
export type PoseFrame = {
  guide: RgbaImage;
  /** Per guide pixel: the frontmost slot drawn there plus 1, or 0. */
  slotAt: Uint16Array;
  /** The attachments drawn, by slot index and attachment name. */
  active: Array<{ slot: number; attachment: string }>;
  bones: BoneWorld[];
  /** World → guide pixels: x' = a·x + c·y + tx, y' = b·x + d·y + ty. */
  worldToImage: [number, number, number, number, number, number];
  animation: string;
  animationName?: string;
  timeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
  deforms?: DeformLookupMap;
};

export const attachmentName = (doc: SkelDoc, key: number, attachment: { name: number }) => refString(doc, attachment.name) ?? refString(doc, key);

export type PoseMap = { slot: number; regionName: string; toGuide: (x: number, y: number) => [number, number] };

/** The pose of one frame without its picture: what new vertices are placed in. */
export type PoseBones = Pick<PoseFrame, 'active' | 'bones' | 'animation'> & PoseDeformEvalOptions;

export interface PoseAttachmentWorldVertices {
  slot: number;
  attachment: string;
  regionName: string | null;
  vertices: Array<[number, number]>;
}

/** The mesh's deform offsets at time 0 of the animation, per stored vertex value (holes are 0); null when it has none then. */
export function firstDeform(doc: SkelDoc, animation: string, skin: number, slot: number, key: number): number[] | null {
  for (const deform of doc.animations.find((entry) => entry.name === animation)?.deform ?? []) {
    if (deform.skin !== skin) continue;
    const frame = deform.slots.find((entry) => entry.slot === slot)?.attachments.find((entry) => entry.key === key)?.frames[0];
    if (!frame || frame.time > 0 || !frame.values.length) continue;
    const offsets: number[] = [];
    frame.values.forEach((value, index) => { offsets[frame.start + index] = value; });
    return offsets;
  }
  return null;
}

function toNumberArray(vec: readonly number[] | Float32Array | undefined | null): number[] | null {
  if (!vec || !vec.length) return null;
  return Array.isArray(vec) ? (vec as number[]) : Array.from(vec);
}

/**
 * Evaluates (or normalizes a caller-supplied) deform map at arbitrary reference time `t >= 0` using
 * `evaluateSampledPose`. Returns `null` when `samplingMode === 'setup_pose'` or when the animation has no deform tracks.
 */
export function resolvePoseDeforms(
  doc: SkelDoc,
  frame?: (Partial<Pick<PoseFrame, 'animation'>> & PoseDeformEvalOptions) | null,
  options?: PoseDeformEvalOptions,
): DeformLookupMap | null {
  const explicit = options?.deforms ?? frame?.deforms;
  if (explicit) return explicit;
  const samplingMode = options?.samplingMode ?? frame?.samplingMode ?? 'continuous';
  if (samplingMode === 'setup_pose') return null;
  const animName = options?.animationName ?? frame?.animationName ?? frame?.animation ?? '';
  if (!animName) return null;
  const animObj = doc.animations.find((entry) => entry.name === animName);
  if (!animObj || animObj.deform.length === 0) return null;
  const timeSeconds = options?.timeSeconds ?? frame?.timeSeconds ?? 0;
  const { pose } = evaluateSampledPose(
    doc,
    { animation: animName, sourceTimeSeconds: timeSeconds, samplingMode },
    { skinName: options?.skinName ?? frame?.skinName },
  );
  return pose.deforms;
}

/**
 * Resolves mesh deform offsets for `(skinIndex, slot, key)` at arbitrary reference time `t >= 0`
 * (handling `linkedmesh` `inheritDeform`, pre-evaluated `deforms` maps keyed by `${skin}:${slot}:${key}`
 * or `${slot}:${attachmentName}`, and keeping `t = 0` 100% backward-compatible).
 */
export function poseAttachmentDeform(
  doc: SkelDoc,
  frame: Partial<Pick<PoseFrame, 'animation'>> & PoseDeformEvalOptions,
  skinIndex: number,
  slot: number,
  key: number,
  options?: PoseDeformEvalOptions,
): number[] | null {
  const samplingMode = options?.samplingMode ?? frame.samplingMode ?? 'continuous';
  if (samplingMode === 'setup_pose') return null;

  const deforms = options?.deforms ?? frame.deforms;
  const entry = doc.skins[skinIndex]?.slots
    .find((group) => group.slot === slot)?.entries
    .find((candidate) => candidate.key === key);
  const attName = entry ? (attachmentName(doc, entry.key, entry.attachment) ?? refString(doc, key)) : refString(doc, key);
  const regName = entry && (entry.attachment.type === 'region' || entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh')
    ? attachmentPath(doc, entry.key, entry.attachment)
    : null;
  const parentInfo = entry && entry.attachment.type === 'linkedmesh'
    ? resolveLinkedMeshParent(doc, slot, skinIndex, entry.attachment)
    : null;

  const lookupFromMap = (map: DeformLookupMap): number[] | null => {
    const direct = map.get(`${skinIndex}:${slot}:${key}`)
      ?? (attName ? map.get(`${slot}:${attName}`) ?? map.get(attName) : undefined)
      ?? (regName ? map.get(`${slot}:${regName}`) : undefined);
    if (direct) return toNumberArray(direct);
    if (entry?.attachment.type === 'linkedmesh' && entry.attachment.inheritDeform && parentInfo) {
      const parentKeyName = refString(doc, parentInfo.key);
      const inherited = map.get(`${parentInfo.skinIndex}:${slot}:${parentInfo.key}`)
        ?? (parentKeyName ? map.get(`${slot}:${parentKeyName}`) : undefined);
      if (inherited) return toNumberArray(inherited);
    }
    if (attName) {
      // Also support `getPoseAttachmentDeform` when `map` is an `EvaluatedPoseSnapshot['deforms']` on default/active skin
      const asPose = { deforms: map as unknown as EvaluatedPoseSnapshot['deforms'] };
      const viaHelper = getPoseAttachmentDeform(doc, asPose, slot, attName, options?.skinName ?? frame.skinName);
      if (viaHelper) return toNumberArray(viaHelper);
    }
    return null;
  };

  if (deforms) return lookupFromMap(deforms);

  const timeSeconds = options?.timeSeconds ?? frame.timeSeconds ?? 0;
  const animName = options?.animationName ?? frame.animationName ?? frame.animation ?? '';
  if (!animName) return null;

  if (timeSeconds === 0 && samplingMode === 'continuous') {
    return firstDeform(doc, animName, skinIndex, slot, key)
      ?? (entry?.attachment.type === 'linkedmesh' && entry.attachment.inheritDeform && parentInfo
        ? firstDeform(doc, animName, parentInfo.skinIndex, slot, parentInfo.key)
        : null);
  }

  const evaluated = resolvePoseDeforms(doc, frame, options);
  return evaluated ? lookupFromMap(evaluated) : null;
}

export { meshWorldPoints };

/** The region each drawn slot shows. */
export function shownRegions(doc: SkelDoc, frame: Pick<PoseFrame, 'active'>): Map<number, string> {
  const regions = new Map<number, string>();
  for (const { slot, attachment: name } of frame.active) for (const skin of doc.skins) {
    const entry = skin.slots.find((group) => group.slot === slot)?.entries.find(({ key, attachment }) => attachmentName(doc, key, attachment) === name);
    if (!entry || (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh')) continue;
    const region = attachmentPath(doc, entry.key, entry.attachment);
    if (region) regions.set(slot, region);
    break;
  }
  return regions;
}

/** The shown slots that move with the head: its own, and every one on a bone below the head's (hair, crowns, beards, earrings). */
export function slotsOnHead(doc: SkelDoc, regions: Map<number, string>, isHead: (regionName: string) => boolean): Set<number> {
  const bones = new Set([...regions].filter(([, region]) => isHead(region)).map(([slot]) => doc.slots[slot].bone));
  const below = (bone: number) => { for (let at = bone; at >= 0; at = doc.bones[at].parent) if (bones.has(at)) return true; return false; };
  return new Set([...regions.keys()].filter((slot) => below(doc.slots[slot].bone)));
}

/** Computes world-space vertices for all drawn region/mesh/linkedmesh attachments in `frame` at arbitrary reference time `t >= 0`. */
export function poseWorldVertices(
  doc: SkelDoc,
  frame: Pick<PoseFrame, 'active' | 'bones' | 'animation'> & PoseDeformEvalOptions,
  options?: PoseDeformEvalOptions,
): PoseAttachmentWorldVertices[] {
  const resolvedDeforms = resolvePoseDeforms(doc, frame, options);
  const effectiveOpts: PoseDeformEvalOptions | undefined = resolvedDeforms
    ? { ...options, deforms: resolvedDeforms }
    : options;
  const out: PoseAttachmentWorldVertices[] = [];

  for (const { slot, attachment: name } of frame.active) {
    for (const [skinIndex, skin] of doc.skins.entries()) {
      const entry = skin.slots
        .find((group) => group.slot === slot)?.entries
        .find(({ key, attachment }) => attachmentName(doc, key, attachment) === name || refString(doc, key) === name);
      if (!entry || (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh')) continue;
      const regionName = attachmentPath(doc, entry.key, entry.attachment);
      const slotBone = doc.slots[slot]?.bone ?? 0;
      const bone = frame.bones[slotBone];
      if (!bone) break;

      if (entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh') {
        const parentInfo = entry.attachment.type === 'linkedmesh'
          ? resolveLinkedMeshParent(doc, slot, skinIndex, entry.attachment)
          : null;
        const mesh = entry.attachment.type === 'mesh' ? entry.attachment : parentInfo?.mesh ?? null;
        if (!mesh) break;
        const deformOffsets = poseAttachmentDeform(doc, frame, skinIndex, slot, entry.key, effectiveOpts);
        const vertices = meshWorldPoints(mesh, slotBone, frame.bones, deformOffsets);
        out.push({ slot, attachment: name, regionName, vertices });
      } else {
        const region: SkelRegion = entry.attachment;
        const hw = (region.width * region.scaleX) / 2;
        const hh = (region.height * region.scaleY) / 2;
        const r = (region.rotation * Math.PI) / 180;
        const cos = Math.cos(r);
        const sin = Math.sin(r);
        const vertices: Array<[number, number]> = (
          [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]] as const
        ).map(([lx0, ly0]) => {
          const x = region.x + lx0 * cos - ly0 * sin;
          const y = region.y + lx0 * sin + ly0 * cos;
          return [bone.a * x + bone.b * y + bone.worldX, bone.c * x + bone.d * y + bone.worldY];
        });
        out.push({ slot, attachment: name, regionName, vertices });
      }
      break;
    }
  }
  return out;
}

/** One entry per drawn attachment whose part is in `sizes` (part pictures by region name), supporting arbitrary reference sample times `t >= 0`. */
export function poseMaps(
  doc: SkelDoc,
  frame: PoseFrame,
  sizes: Map<string, { width: number; height: number }>,
  options?: PoseDeformEvalOptions,
): PoseMap[] {
  const [a, b, c, d, tx, ty] = frame.worldToImage;
  const toImage = ([x, y]: [number, number]): [number, number] => [a * x + c * y + tx, b * x + d * y + ty];
  const resolvedDeforms = resolvePoseDeforms(doc, frame, options);
  const effectiveOpts: PoseDeformEvalOptions | undefined = resolvedDeforms
    ? { ...options, deforms: resolvedDeforms }
    : options;
  const maps: PoseMap[] = [];
  for (const { slot, attachment: name } of frame.active) for (const [skinIndex, skin] of doc.skins.entries()) {
    const entry = skin.slots
      .find((group) => group.slot === slot)?.entries
      .find(({ key, attachment }) => attachmentName(doc, key, attachment) === name || refString(doc, key) === name);
    if (!entry || (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh')) continue;
    const regionName = attachmentPath(doc, entry.key, entry.attachment), size = regionName === null ? undefined : sizes.get(regionName);
    if (!regionName || !size) break;
    const slotBone = doc.slots[slot].bone;
    if (entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh') {
      const parentInfo = entry.attachment.type === 'linkedmesh' ? resolveLinkedMeshParent(doc, slot, skinIndex, entry.attachment) : null;
      const mesh = entry.attachment.type === 'mesh' ? entry.attachment : parentInfo?.mesh ?? null;
      if (!mesh) break;
      const deformOffsets = poseAttachmentDeform(doc, frame, skinIndex, slot, entry.key, effectiveOpts);
      const points = meshWorldPoints(mesh, slotBone, frame.bones, deformOffsets);
      const pixels = points.map((_, i): [number, number] => [mesh.uvs[i * 2] * size.width, mesh.uvs[i * 2 + 1] * size.height]);
      maps.push({ slot, regionName, toGuide: smoothMap(pixels, points.map(toImage)) });
    } else {
      const region: SkelRegion = entry.attachment, bone = frame.bones[slotBone], r = region.rotation * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
      maps.push({ slot, regionName, toGuide: (px, py) => {
        const lx = (px / size.width - 0.5) * region.width * region.scaleX, ly = (0.5 - py / size.height) * region.height * region.scaleY;
        const x = region.x + lx * cos - ly * sin, y = region.y + lx * sin + ly * cos;
        return toImage([bone.a * x + bone.b * y + bone.worldX, bone.c * x + bone.d * y + bone.worldY]);
      } });
    }
    break;
  }
  return maps;
}
