// Makes one part wider in the skeleton: its meshes get new outline vertices around the old ones, its
// fixed images a bigger box. Every old vertex keeps its place, weights and animation; a new vertex
// copies the weights and deform offsets of the outline vertex it grew from, and is placed where it belongs
// in the idle pose (some parts look nothing like their setup pose there). Pure module.
import { refString, type SkelDeformFrame, type SkelDoc, type SkelMesh } from '../skel/codec.ts';
import { decoupleLinkedMeshes, expandEnclosingClippingMasks, setupWorldTransforms, toBoneLocal, type BoneWorld } from '../skel/pose.ts';
import { extractMeshBoneChain } from './clothChains.ts';
import type { PartPlacement, RgbaImage, WidenedPart } from './contracts.ts';
import {
  attachmentName,
  firstDeform,
  meshWorldPoints,
  poseAttachmentDeform,
  resolvePoseDeforms,
  type PoseBones,
  type PoseDeformEvalOptions,
} from './poseGeometry.ts';
import { smoothMap } from './smoothMap.ts';
import { attachmentPath, resizeRegionAttachment } from './weaponSkeleton.ts';

/** One attachment showing the part: `entry` is its position in that skin's slot. */
export type PartUse = { skin: number; slot: number; entry: number };
type Point = [number, number];

/** How far past the last grown pixel the new outline runs. */
const RING_MARGIN = 1.5;
/** A corner turning more than this gets several new vertices, so the new outline goes round it. */
const CORNER_STEP = Math.PI / 3;

/** Every attachment showing this part, or none when a linked mesh is involved (it would lose its geometry). */
export function partUses(doc: SkelDoc, regionName: string): PartUse[] {
  const uses: PartUse[] = [], meshKeys = new Set<string>();
  let linked = false;
  doc.skins.forEach((skin, skinIndex) => skin.slots.forEach((group) => group.entries.forEach((entry, entryIndex) => {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return;
    if (attachmentPath(doc, entry.key, attachment) !== regionName) return;
    if (attachment.type === 'linkedmesh') { linked = true; return; }
    uses.push({ skin: skinIndex, slot: group.slot, entry: entryIndex });
    if (attachment.type === 'mesh') meshKeys.add(`${group.slot}/${refString(doc, entry.key)}`);
  })));
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) linked = true;
  }
  return linked ? [] : uses;
}

const entryOf = (doc: SkelDoc, use: PartUse) => doc.skins[use.skin].slots.find((group) => group.slot === use.slot)!.entries[use.entry];

/** Centres of the pixels the picture gained, in the original picture's pixels. */
function grownPixels(original: RgbaImage, widened: WidenedPart): Point[] {
  const { image, placement } = widened, points: Point[] = [];
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (!image.rgba[(y * image.width + x) * 4 + 3]) continue;
    const ox = x + placement.offsetX, oy = y + placement.offsetY;
    if (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3]) continue;
    points.push([ox + 0.5, oy + 0.5]);
  }
  return points;
}

function insidePolygon([x, y]: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** For each outline vertex, how far out the new outline has to run there (0 = stays). */
function reachOf(hull: Point[], grown: Point[]): number[] {
  const reach = hull.map(() => 0);
  for (const point of grown) {
    if (insidePolygon(point, hull)) continue;
    let best = Infinity, at = 0;
    for (let i = 0; i < hull.length; i += 1) {
      const [ax, ay] = hull[i], [bx, by] = hull[(i + 1) % hull.length], dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((point[0] - ax) * dx + (point[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
      const d = Math.hypot(point[0] - ax - t * dx, point[1] - ay - t * dy);
      if (d < best) { best = d; at = i; }
    }
    const next = (at + 1) % hull.length;
    reach[at] = Math.max(reach[at], best + RING_MARGIN); reach[next] = Math.max(reach[next], best + RING_MARGIN);
  }
  return reach;
}

/** The new outline vertices standing in front of hull vertex `index`, `distance` away from its two edges. */
function outerPoints(hull: Point[], index: number, distance: number, outward: 1 | -1): Point[] {
  const count = hull.length, here = hull[index];
  const step = (direction: 1 | -1): Point | null => {
    for (let k = 1; k < count; k += 1) {
      const other = hull[(index + direction * k + count * count) % count], dx = other[0] - here[0], dy = other[1] - here[1], length = Math.hypot(dx, dy);
      if (length > 1e-6) return [dx / length, dy / length];
    }
    return null;
  };
  const before = step(-1), after = step(1);
  if (!before || !after) return [here];
  // Outward normals of the edge arriving here and the edge leaving here.
  const arriving = Math.atan2(before[0] * outward, -before[1] * outward), leaving = Math.atan2(-after[0] * outward, after[1] * outward);
  let turn = (leaving - arriving) * outward;
  while (turn <= -Math.PI) turn += 2 * Math.PI;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  if (turn <= 0) {
    // Inward corner: one vertex between the two edges, no further than twice the distance.
    const angle = arriving + (turn * outward) / 2, length = distance / Math.max(0.5, Math.cos(turn / 2));
    return [[here[0] + Math.cos(angle) * length, here[1] + Math.sin(angle) * length]];
  }
  const steps = Math.max(1, Math.ceil(turn / CORNER_STEP - 1e-9)), length = distance / Math.cos(turn / (2 * steps));
  return Array.from({ length: steps }, (_, k): Point => {
    const angle = arriving + outward * turn * (k + 0.5) / steps;
    return [here[0] + Math.cos(angle) * length, here[1] + Math.sin(angle) * length];
  });
}

/** New vertex list of a mesh: outline first, then the old vertices inside it. `ring` entries stand in front of old vertex `from`. */
type Ring = { vertices: Array<{ from: number; at: Point | null }>; hullLength: number; triangles: number[] };

function ringOf(mesh: SkelMesh, original: { width: number; height: number }, grown: Point[]): Ring | null {
  const count = mesh.uvs.length / 2, hullCount = mesh.hullLength;
  const hull = Array.from({ length: hullCount }, (_, i): Point => [mesh.uvs[i * 2] * original.width, mesh.uvs[i * 2 + 1] * original.height]);
  const reach = reachOf(hull, grown);
  if (reach.every((distance) => distance === 0)) return null;
  const area = hull.reduce((sum, [x, y], i) => { const [nx, ny] = hull[(i + 1) % hullCount]; return sum + x * ny - nx * y; }, 0);
  const outward: 1 | -1 = area > 0 ? 1 : -1;
  const vertices: Ring['vertices'] = [];
  const outer: number[][] = [];
  for (let i = 0; i < hullCount; i += 1) {
    outer.push([]);
    if (reach[i] === 0) { outer[i].push(vertices.length); vertices.push({ from: i, at: null }); continue; }
    for (const at of outerPoints(hull, i, reach[i], outward)) { outer[i].push(vertices.length); vertices.push({ from: i, at }); }
  }
  const hullLength = vertices.length;
  const newIndex = new Array<number>(count);
  vertices.forEach((vertex, index) => { if (!vertex.at) newIndex[vertex.from] = index; });
  for (let i = 0; i < count; i += 1) if (i >= hullCount || reach[i] > 0) { newIndex[i] = vertices.length; vertices.push({ from: i, at: null }); }
  const triangles = mesh.triangles.map((index) => newIndex[index]);
  const add = (a: number, b: number, c: number) => { if (a !== b && b !== c && a !== c) triangles.push(a, b, c); };
  for (let i = 0; i < hullCount; i += 1) {
    const next = (i + 1) % hullCount;
    for (let k = 0; k + 1 < outer[i].length; k += 1) add(newIndex[i], outer[i][k], outer[i][k + 1]);
    add(newIndex[i], outer[i].at(-1)!, outer[next][0]);
    add(newIndex[i], outer[next][0], newIndex[next]);
  }
  return { vertices, hullLength, triangles };
}

/** Minimum share of total mesh vertex weight carried by a single bone chain to use chain-projected outer weighting. */
const MIN_CHAIN_WEIGHT_SHARE = 0.85;

/** Detects a single-chain multi-bone driver (>= 2 bones, excluding pure 2-bone IK joints and multi-branch capes) for `mesh`. */
function meshWeightChain(doc: SkelDoc, mesh: SkelMesh, world: readonly BoneWorld[]): number[] | null {
  const extracted = extractMeshBoneChain(doc, mesh, world);
  if (!extracted || extracted.bones.length < 2 || extracted.weightShare < MIN_CHAIN_WEIGHT_SHARE) return null;
  if (extracted.bones.length === 2 && doc.ik.length > 0) {
    const ikBones = new Set(doc.ik.flatMap((ik) => ik.bones));
    if (extracted.bones.every((bone) => ikBones.has(bone))) return null;
  }
  return extracted.bones;
}

/** Projects world points onto a multi-bone chain polyline (+ tip ray) and returns smooth 1–2 bone skin weights with exact `toBoneLocal` coordinates. */
function makeChainProjector(doc: SkelDoc, chain: readonly number[], world: readonly BoneWorld[], worldPoints: readonly Point[]) {
  const count = chain.length;
  const pts: Point[] = chain.map((bone) => [world[bone].worldX, world[bone].worldY]);
  const tipBone = chain[count - 1];
  const tipW = world[tipBone];
  const boneLen = doc.bones[tipBone].length;
  let tx = 0, ty = 0;
  if (boneLen > 1e-3) {
    tx = tipW.a * boneLen;
    ty = tipW.c * boneLen;
  }
  if (Math.hypot(tx, ty) <= 1e-4) {
    tx = pts[count - 1][0] - pts[count - 2][0];
    ty = pts[count - 1][1] - pts[count - 2][1];
  }
  if (Math.hypot(tx, ty) <= 1e-4 && worldPoints.length > 0) {
    for (const [wx, wy] of worldPoints) { tx += wx - pts[count - 1][0]; ty += wy - pts[count - 1][1]; }
  }
  const tLen = Math.hypot(tx, ty);
  const uTip: Point = tLen > 1e-5 ? [tx / tLen, ty / tLen] : [1, 0];

  return (wx: number, wy: number): Array<[number, number, number, number]> => {
    let bestDist2 = Infinity;
    let bestS = 0;
    for (let i = 0; i + 1 < count; i += 1) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const dx = bx - ax, dy = by - ay, d2 = dx * dx + dy * dy;
      const t = d2 > 1e-8 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wy - ay) * dy) / d2)) : 0;
      const px = ax + t * dx, py = ay + t * dy;
      const dist2 = (wx - px) * (wx - px) + (wy - py) * (wy - py);
      if (dist2 < bestDist2) { bestDist2 = dist2; bestS = i + t; }
    }
    // Extrapolated tip half-ray past the last bone origin: extended ribbon tips stay 100% on the tip bone.
    const tTip = Math.max(0, (wx - pts[count - 1][0]) * uTip[0] + (wy - pts[count - 1][1]) * uTip[1]);
    const rx = pts[count - 1][0] + tTip * uTip[0], ry = pts[count - 1][1] + tTip * uTip[1];
    const tipDist2 = (wx - rx) * (wx - rx) + (wy - ry) * (wy - ry);
    if (tipDist2 < bestDist2) { bestDist2 = tipDist2; bestS = count - 1; }

    if (bestS <= 1e-4) {
      const bone = chain[0];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    if (bestS >= count - 1 - 1e-4) {
      const bone = chain[count - 1];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    const seg = Math.floor(bestS);
    const frac = bestS - seg;
    const w1 = frac * frac * (3 - 2 * frac);
    if (w1 <= 1e-3) {
      const bone = chain[seg];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    if (w1 >= 1 - 1e-3) {
      const bone = chain[seg + 1];
      return [[bone, ...toBoneLocal(world[bone], wx, wy), 1]];
    }
    const b0 = chain[seg], b1 = chain[seg + 1];
    return [
      [b0, ...toBoneLocal(world[b0], wx, wy), 1 - w1],
      [b1, ...toBoneLocal(world[b1], wx, wy), w1],
    ];
  };
}

/**
 * Puts a deform frame's offsets into the new vertex order.
 * - Original vertices (`!at`) always keep their exact original deform offsets.
 * - New chain-weighted ring vertices (`at && newCounts`) get zero deform offsets matching their exact new weight count.
 * - Non-chain ring vertices copy the neighbour they stand in front of.
 */
function remapFrame(
  frame: SkelDeformFrame,
  counts: number[],
  vertices: Ring['vertices'],
  newCounts: number[] | null = null,
): SkelDeformFrame {
  if (!frame.values.length) return frame;
  const starts: number[] = []; let total = 0;
  for (const count of counts) { starts.push(total); total += count * 2; }
  const full = new Array<number>(total).fill(0);
  frame.values.forEach((value, index) => { full[frame.start + index] = value; });
  const moved = vertices.flatMap(({ from, at }, index) => (
    at && newCounts
      ? new Array<number>(newCounts[index] * 2).fill(0)
      : full.slice(starts[from], starts[from] + counts[from] * 2)
  ));
  // Stored like the editor does: only the stretch that is not zero.
  let start = 0, end = moved.length;
  while (start < end && moved[start] === 0) start += 1;
  while (end > start && moved[end - 1] === 0) end -= 1;
  return end > start ? { ...frame, start, values: moved.slice(start, end) } : { ...frame, start: 0, values: [] };
}

/** `world` and `offsets` are the pose the new vertices are placed in: its bones and the mesh's deform offsets then. */
function applyRing(doc: SkelDoc, use: PartUse, mesh: SkelMesh, original: { width: number; height: number }, ring: Ring, world: BoneWorld[], offsets: number[] | null): void {
  const slotBone = doc.slots[use.slot].bone, count = mesh.uvs.length / 2;
  const pixels = Array.from({ length: count }, (_, i): Point => [mesh.uvs[i * 2] * original.width, mesh.uvs[i * 2 + 1] * original.height]);
  const worldPoints = meshWorldPoints(mesh, slotBone, world, offsets);
  const place = smoothMap(pixels, worldPoints);
  const old = mesh.vertices;
  const counts = old.weighted ? old.perVertex.map((list) => list.length) : pixels.map(() => 1);
  const starts: number[] = []; counts.reduce((sum, value) => { starts.push(sum); return sum + value * 2; }, 0);
  // The vertex will be moved by its neighbour's offset, so that is taken off its resting place.
  const local = (bone: number, from: number, entry: number, wx: number, wy: number): [number, number] => {
    const [x, y] = toBoneLocal(world[bone], wx, wy), at = starts[from] + entry * 2;
    return [x - (offsets?.[at] ?? 0), y - (offsets?.[at + 1] ?? 0)];
  };
  let chainNewCounts: number[] | null = null;
  if (old.weighted) {
    const chain = meshWeightChain(doc, mesh, world);
    const projectChain = chain ? makeChainProjector(doc, chain, world, worldPoints) : null;
    const perVertex = ring.vertices.map(({ from, at }) => {
      if (!at) return old.perVertex[from];
      const [wx, wy] = place(...at);
      if (projectChain) return projectChain(wx, wy);
      return old.perVertex[from].map(([bone, , , weight], entry) => [bone, ...local(bone, from, entry, wx, wy), weight] as [number, number, number, number]);
    });
    mesh.vertices = { weighted: true, perVertex };
    if (projectChain) chainNewCounts = perVertex.map((list) => list.length);
  } else {
    mesh.vertices = { weighted: false, xy: ring.vertices.flatMap(({ from, at }) => (at ? local(slotBone, from, 0, ...place(...at)) : [old.xy[from * 2], old.xy[from * 2 + 1]])) };
  }
  mesh.uvs = ring.vertices.flatMap(({ from, at }) => { const [x, y] = at ?? pixels[from]; return [x / original.width, y / original.height]; });
  mesh.triangles = ring.triangles; mesh.hullLength = ring.hullLength;
  if (mesh.nonessential) {
    const newIndex = new Map(ring.vertices.flatMap(({ from, at }, index) => (at ? [] : [[from, index] as const])));
    const pairs = new Map<string, [number, number]>();
    const addEdge = (a: number, b: number) => pairs.set(a < b ? `${a}-${b}` : `${b}-${a}`, [a * 2, b * 2]);
    for (let i = 0; i < ring.hullLength; i += 1) addEdge(i, (i + 1) % ring.hullLength);
    for (let i = 0; i + 1 < mesh.nonessential.edges.length; i += 2) addEdge(newIndex.get(mesh.nonessential.edges[i] / 2)!, newIndex.get(mesh.nonessential.edges[i + 1] / 2)!);
    mesh.nonessential.edges = [...pairs.values()].flat();
  }
  const key = entryOf(doc, use).key;
  for (const animation of doc.animations) for (const deform of animation.deform) if (deform.skin === use.skin) for (const slot of deform.slots) if (slot.slot === use.slot) for (const attachment of slot.attachments) {
    if (attachment.key === key) attachment.frames = attachment.frames.map((frame) => remapFrame(frame, counts, ring.vertices, chainNewCounts));
  }
}

/**
 * Changes every attachment of `doc` that shows this part so it can show the wider picture; `idle` is the pose the
 * pose image was drawn in (attachments it does not show go by the setup pose). Returns the box
 * the atlas picture needs, in the original picture's pixels: `widened.placement`, or larger where a new
 * vertex stands outside it (the picture is transparent there).
 */
export function widenInPlace(
  doc: SkelDoc,
  regionName: string,
  original: RgbaImage,
  widened: WidenedPart,
  idle: PoseBones | null = null,
  options?: PoseDeformEvalOptions,
): PartPlacement {
  void firstDeform;
  decoupleLinkedMeshes(doc, regionName);
  const uses = partUses(doc, regionName);
  if (!uses.length) throw new Error('RESKIN_WIDEN_UNSUPPORTED');
  const setup = setupWorldTransforms(doc), grown = grownPixels(original, widened);
  const resolvedDeforms = idle ? resolvePoseDeforms(doc, idle, options) : null;
  const effectiveOpts: PoseDeformEvalOptions | undefined = resolvedDeforms
    ? { ...options, deforms: resolvedDeforms }
    : options;
  const meshes = uses.flatMap((use) => { const { attachment } = entryOf(doc, use); return attachment.type === 'mesh' ? [{ use, mesh: attachment, ring: ringOf(attachment, original, grown) }] : []; });
  let left = Math.min(0, widened.placement.offsetX), top = Math.min(0, widened.placement.offsetY);
  let right = Math.max(original.width, widened.placement.offsetX + widened.placement.width), bottom = Math.max(original.height, widened.placement.offsetY + widened.placement.height);
  for (const { ring } of meshes) for (const { at } of ring?.vertices ?? []) if (at) { left = Math.min(left, at[0]); top = Math.min(top, at[1]); right = Math.max(right, at[0]); bottom = Math.max(bottom, at[1]); }
  const canvas: PartPlacement = { offsetX: Math.floor(left), offsetY: Math.floor(top), width: Math.ceil(right) - Math.floor(left), height: Math.ceil(bottom) - Math.floor(top) };
  const maxPixelPad = Math.max(0, -canvas.offsetX, -canvas.offsetY, canvas.offsetX + canvas.width - original.width, canvas.offsetY + canvas.height - original.height);
  for (const { use, mesh, ring } of meshes) {
    const key = entryOf(doc, use).key;
    const shown = idle?.active.some((entry) => entry.slot === use.slot && (entry.attachment === attachmentName(doc, key, mesh) || entry.attachment === refString(doc, key)));
    const poseWorld = shown ? idle!.bones : setup;
    if (ring) {
      const deformOffsets = shown ? poseAttachmentDeform(doc, idle!, use.skin, use.slot, key, effectiveOpts) : null;
      applyRing(doc, use, mesh, original, ring, poseWorld, deformOffsets);
    }
    mesh.uvs = mesh.uvs.map((value, index) => (index % 2 ? (value * original.height - canvas.offsetY) / canvas.height : (value * original.width - canvas.offsetX) / canvas.width));
    if (mesh.nonessential) { mesh.nonessential.width *= canvas.width / original.width; mesh.nonessential.height *= canvas.height / original.height; }
    if (maxPixelPad > 0) expandEnclosingClippingMasks(doc, use.slot, maxPixelPad * 1.15, poseWorld);
  }
  for (const use of uses) {
    const { attachment } = entryOf(doc, use);
    if (attachment.type === 'region') {
      resizeRegionAttachment(attachment, original, canvas);
      if (maxPixelPad > 0) expandEnclosingClippingMasks(doc, use.slot, maxPixelPad * 1.15, setup);
    }
  }
  return canvas;
}
