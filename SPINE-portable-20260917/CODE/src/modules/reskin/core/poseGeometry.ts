// Where each visible part's picture lies on the captured template picture (the guide): the pose comes
// from the capture's bones, the vertices and the animation's first deform offsets from the skeleton
// file. Pure module.
import { refString, type SkelDoc, type SkelMesh, type SkelRegion } from '../skel/codec.ts';
import { resolveLinkedMeshParent, type BoneWorld } from '../skel/pose.ts';
import type { RgbaImage } from './contracts.ts';
import { smoothMap } from './smoothMap.ts';
import { attachmentPath } from './weaponSkeleton.ts';

/** One captured frame, at its animation's time 0. */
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
};

export const attachmentName = (doc: SkelDoc, key: number, attachment: { name: number }) => refString(doc, attachment.name) ?? refString(doc, key);

export type PoseMap = { slot: number; regionName: string; toGuide: (x: number, y: number) => [number, number] };

/** The pose of one frame without its picture: what new vertices are placed in. */
export type PoseBones = Pick<PoseFrame, 'active' | 'bones' | 'animation'>;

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

/** The mesh's vertices in the world, in any pose. */
export function meshWorldPoints(mesh: SkelMesh, slotBone: number, bones: BoneWorld[], offsets: number[] | null): Array<[number, number]> {
  const shift = (index: number) => offsets?.[index] ?? 0;
  if (!mesh.vertices.weighted) {
    const { xy } = mesh.vertices, bone = bones[slotBone];
    return Array.from({ length: xy.length / 2 }, (_, i) => {
      const x = xy[i * 2] + shift(i * 2), y = xy[i * 2 + 1] + shift(i * 2 + 1);
      return [bone.a * x + bone.b * y + bone.worldX, bone.c * x + bone.d * y + bone.worldY];
    });
  }
  let at = 0;
  return mesh.vertices.perVertex.map((list) => {
    let wx = 0, wy = 0;
    for (const [index, vx, vy, weight] of list) {
      const bone = bones[index], x = vx + shift(at), y = vy + shift(at + 1);
      at += 2;
      wx += (bone.a * x + bone.b * y + bone.worldX) * weight; wy += (bone.c * x + bone.d * y + bone.worldY) * weight;
    }
    return [wx, wy];
  });
}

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

/** One entry per drawn attachment whose part is in `sizes` (part pictures by region name). */
export function poseMaps(doc: SkelDoc, frame: PoseFrame, sizes: Map<string, { width: number; height: number }>): PoseMap[] {
  const [a, b, c, d, tx, ty] = frame.worldToImage;
  const toImage = ([x, y]: [number, number]): [number, number] => [a * x + c * y + tx, b * x + d * y + ty];
  const maps: PoseMap[] = [];
  for (const { slot, attachment: name } of frame.active) for (const [skinIndex, skin] of doc.skins.entries()) {
    const entry = skin.slots.find((group) => group.slot === slot)?.entries.find(({ key, attachment }) => attachmentName(doc, key, attachment) === name);
    if (!entry || (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh')) continue;
    const regionName = attachmentPath(doc, entry.key, entry.attachment), size = regionName === null ? undefined : sizes.get(regionName);
    if (!regionName || !size) break;
    const slotBone = doc.slots[slot].bone;
    if (entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh') {
      const parentInfo = entry.attachment.type === 'linkedmesh' ? resolveLinkedMeshParent(doc, slot, skinIndex, entry.attachment) : null;
      const mesh = entry.attachment.type === 'mesh' ? entry.attachment : parentInfo?.mesh ?? null;
      if (!mesh) break;
      const deformOffsets = firstDeform(doc, frame.animation, skinIndex, slot, entry.key)
        ?? (entry.attachment.type === 'linkedmesh' && entry.attachment.inheritDeform && parentInfo
          ? firstDeform(doc, frame.animation, parentInfo.skinIndex, slot, parentInfo.key)
          : null);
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
