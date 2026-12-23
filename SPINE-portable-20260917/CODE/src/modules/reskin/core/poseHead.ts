// A stopgap for a pose image whose head came back wrong: turned the way the template's looks, as big as the template's and
// with its chin on the neck. A head drawn right is left alone. A head seen from the front stays one when it is turned, and
// its lean goes the other way, so a picture drawn right is always better. Pure module.
import type { PartPlacement, RgbaImage } from './contracts.ts';
import { distanceFrom, largestCircle, type Mask } from './distance.ts';
import { CHIN, fitHead, placeHead, skinPieces, type HeadFit, type HeadGauge, type Point } from './headFit.ts';
import { cloneImage, createImage } from './image.ts';

export type Facing = 'left' | 'right';
/** A head cut off a character: its picture, where that lies on the character's picture, its chin there, and which way it looks (null: straight ahead, or it cannot be told). */
export type HeadCut = { image: RgbaImage; placement: PartPlacement; chin: Point; faces: Facing | null; bits: Uint8Array };

/** Where the chin is between the two sides of a bare face: 0.54–0.73 on the heads looking right, 0.39–0.42 on those looking left. */
const LEFT = 0.46, RIGHT = 0.54;
/** A head off its place by less than this (in skulls), and off the template's size by less than that, stays as drawn. */
const NEAR = 0.4, NEARLY = 1.2;
/** Darker than this is a drawn line; neighbours in one plain colour differ by no more than that. */
const LINE = 70, PLAIN = 16;

/** What hangs from the head alone once it is taken off: the end of a ribbon, an earring, a long strand that reaches no shoulder. */
function loosePieces(drawn: Mask, head: Uint8Array): number[][] {
  const { width, height } = drawn, seen = new Uint8Array(width * height), pieces: number[][] = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (!drawn.bits[start] || head[start] || seen[start]) continue;
    const piece = [start]; seen[start] = 1;
    for (let next = 0; next < piece.length; next += 1) { const at = piece[next], x = at % width; for (const beside of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) if (beside >= 0 && beside < seen.length && drawn.bits[beside] && !head[beside] && !seen[beside]) { seen[beside] = 1; piece.push(beside); } }
    pieces.push(piece);
  }
  const body = pieces.reduce((best, piece) => Math.max(best, piece.length), 0);
  return pieces.filter((piece) => piece.length < 0.2 * body && piece.some((at) => head[at - 1] || head[at + 1] || head[at - width] || head[at + width]));
}

/** The rest of a ribbon or a strand that was cut through beside the jaw but lies on the shoulder: on through its plain colour, up to the line drawn around it. */
function hangingOn({ width, height, rgba }: RgbaImage, drawn: Mask, head: Uint8Array, pixels: number[], jawLeft: number, jawRight: number): number[] {
  const taken = new Uint8Array(width * height), added: number[] = [];
  const plain = (a: number, b: number) => lightAt(rgba, a) >= LINE && lightAt(rgba, b) >= LINE && Math.max(Math.abs(rgba[a * 4] - rgba[b * 4]), Math.abs(rgba[a * 4 + 1] - rgba[b * 4 + 1]), Math.abs(rgba[a * 4 + 2] - rgba[b * 4 + 2])) <= PLAIN;
  const beside = (at: number) => { const x = at % width; return [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width].filter((next) => next >= 0 && next < width * height && drawn.bits[next] === 1 && !head[next] && !taken[next]); };
  for (const from of pixels) {
    const x = from % width, below = from + width;
    if ((x > jawLeft && x < jawRight) || Math.floor(below / width) >= height || !drawn.bits[below] || head[below] || taken[below] || !plain(from, below)) continue;
    const piece = [below]; taken[below] = 1;
    for (let next = 0; next < piece.length; next += 1) for (const near of beside(piece[next])) if (plain(piece[next], near)) { taken[near] = 1; piece.push(near); }
    // More than that has run into the clothes.
    if (piece.length > 0.12 * pixels.length) continue;
    for (let round = 0, start = 0; round < 4; round += 1) { const end = piece.length; for (; start < end; start += 1) for (const near of beside(piece[start])) if (lightAt(rgba, near) < LINE) { taken[near] = 1; piece.push(near); } }
    added.push(...piece);
  }
  return added;
}

const lightAt = (rgba: Uint8Array, at: number) => 0.3 * rgba[at * 4] + 0.59 * rgba[at * 4 + 1] + 0.11 * rgba[at * 4 + 2];

function pieceBounds(piece: number[], width: number): { left: number; right: number; top: number; bottom: number } {
  let left = Infinity, right = -1, top = Infinity, bottom = -1;
  for (const at of piece) {
    const x = at % width, y = (at - x) / width;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, right, top, bottom };
}

/** True when `other` sits within `gap` pixels of `target` (checked on perimeter pixels). */
function piecesWithinGap(target: Uint8Array, other: number[], width: number, height: number, gap: number): boolean {
  const reach = gap * gap;
  for (let i = 0; i < other.length; i += 2) {
    const at = other[i], x = at % width, y = (at - x) / width;
    const x0 = Math.max(0, x - gap), x1 = Math.min(width - 1, x + gap), y0 = Math.max(0, y - gap), y1 = Math.min(height - 1, y + gap);
    for (let ny = y0; ny <= y1; ny += 1) {
      const dy = ny - y, dy2 = dy * dy;
      for (let nx = x0; nx <= x1; nx += 1) {
        const dx = nx - x;
        if (dx * dx + dy2 <= reach && target[ny * width + nx]) return true;
      }
    }
  }
  return false;
}

/**
 * The head of the character `drawn` marks on `picture`, found by its face inside `within` (`skull`: about how big it should be);
 * null when no bare face is there or the face looks split by a scar/occlusion we cannot safely join.
 */
export function cutHeadOff(picture: RgbaImage, drawn: Mask, within: { left: number; top: number; right: number; bottom: number; skull: number }): HeadCut | null {
  const { width, height, rgba } = picture;
  const inside = (at: number) => { const x = at % width, y = (at - x) / width; return drawn.bits[at] === 1 && x >= within.left && x < within.right && y >= within.top && y < within.bottom; };
  // Skin that goes on below is a chest or an arm, not a face.
  const candidates = skinPieces(picture, inside).filter((piece) => !piece.some((at) => Math.floor(at / width) + 1 >= within.bottom));
  const main = candidates[0];
  if (!main || Math.sqrt(main.length) < 0.5 * within.skull) return null;
  // Join nearby skin patches separated by a thin scar, bang, mouth or shadow line so we never slice across a face.
  const faceMask = new Uint8Array(width * height), face = [...main], merged = new Set<number>([0]);
  for (const at of main) faceMask[at] = 1;
  const gap = Math.max(8, Math.round(0.14 * within.skull)), minMerge = Math.max(24, Math.round(0.03 * main.length));
  const bounds = candidates.map((piece) => pieceBounds(piece, width));
  let faceBox = { ...bounds[0] };
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 1; i < candidates.length; i += 1) {
      if (merged.has(i)) continue;
      const other = candidates[i], box = bounds[i];
      if (other.length < minMerge) continue;
      const horizOverlap = box.right >= faceBox.left - gap && box.left <= faceBox.right + gap;
      const vertClose = box.top <= faceBox.bottom + Math.max(gap, 0.35 * within.skull) && box.bottom >= faceBox.top - gap;
      if (!horizOverlap || !vertClose || !piecesWithinGap(faceMask, other, width, height, gap)) continue;
      merged.add(i); changed = true;
      for (const at of other) { faceMask[at] = 1; face.push(at); }
      faceBox = { left: Math.min(faceBox.left, box.left), right: Math.max(faceBox.right, box.right), top: Math.min(faceBox.top, box.top), bottom: Math.max(faceBox.bottom, box.bottom) };
    }
  }
  // If a large unmerged skin patch still overlaps horizontally right below or across the face (e.g., split by a wide mask/blindfold/scar), refuse to slice the face in half.
  const minConflict = Math.max(64, Math.round(0.1 * face.length));
  for (let i = 1; i < candidates.length; i += 1) {
    if (merged.has(i) || candidates[i].length < minConflict) continue;
    const box = bounds[i];
    const horizOverlap = Math.min(box.right, faceBox.right) - Math.max(box.left, faceBox.left) >= Math.max(4, 0.2 * (box.right - box.left + 1));
    const vertSplit = box.top <= faceBox.bottom + 0.85 * within.skull && box.bottom >= faceBox.top;
    if (horizOverlap && vertSplit) return null;
  }
  const { left, right, top, bottom } = faceBox;
  const tall = bottom - top + 1, lowest = new Int32Array(width).fill(-1);
  let sum = 0, count = 0;
  for (const at of face) { const x = at % width, y = (at - x) / width; lowest[x] = Math.max(lowest[x], y); if (y > bottom - 0.06 * tall) { sum += x; count += 1; } }
  // The head ends at the jaw and the line drawn under it; beside the face at the height of the chin.
  const line = Math.max(3, Math.round(0.07 * tall)), end = new Int32Array(width).fill(bottom);
  for (let x = left; x <= right; x += 1) if (lowest[x] > bottom - 0.4 * tall) {
    let y = lowest[x];
    while (y + 1 < height && y - lowest[x] < line && drawn.bits[(y + 1) * width + x] && lightAt(rgba, (y + 1) * width + x) < 100) y += 1;
    end[x] = y;
  }
  // One even edge: single columns where dark hair hangs behind the jaw would stand out like the teeth of a comb.
  const reach = Math.max(2, Math.round(0.05 * (right - left))), even = end.map((value, x) => (x < left - reach || x > right + reach ? value : [...end.subarray(Math.max(0, x - reach), Math.min(width, x + reach + 1))].sort((a, b) => a - b)[reach]));
  const bits = new Uint8Array(width * height), queue = [face[0]];
  bits[face[0]] = 1;
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) if (next >= 0 && next < bits.length && !bits[next] && drawn.bits[next] && Math.floor(next / width) <= even[next % width]) { bits[next] = 1; queue.push(next); }
  }
  for (const at of hangingOn(picture, drawn, bits, queue, left + 0.15 * (right - left), right - 0.15 * (right - left))) { bits[at] = 1; queue.push(at); }
  for (const piece of loosePieces(drawn, bits)) for (const at of piece) { bits[at] = 1; queue.push(at); }
  let minX = width, maxX = 0, minY = height, maxY = 0;
  for (const at of queue) { const x = at % width, y = (at - x) / width; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const placement: PartPlacement = { width: maxX - minX + 1, height: maxY - minY + 1, offsetX: minX, offsetY: minY }, image = createImage(placement.width, placement.height);
  for (const at of queue) { const x = at % width, y = (at - x) / width; image.rgba.set([rgba[at * 4], rgba[at * 4 + 1], rgba[at * 4 + 2], 255], ((y - minY) * image.width + x - minX) * 4); }
  const circle = largestCircle(image), depth = circle ? (bottom + 1 - minY - circle.y) / circle.radius : 0;
  if (!circle || Math.sqrt(face.length) < 0.5 * circle.radius || depth < CHIN[0] || depth > CHIN[1]) return null;
  const chinX = sum / count, side = (chinX - left) / (right - left || 1);
  return { image, placement, chin: [chinX + 0.5, bottom + 1], faces: side < LEFT ? 'left' : side > RIGHT ? 'right' : null, bits };
}

/** The same head looking the other way, its chin in the same place. */
export function mirrorHead(cut: HeadCut): HeadCut {
  const { image, placement, chin } = cut, out = createImage(image.width, image.height);
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) out.rgba.set(image.rgba.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4), (y * image.width + image.width - 1 - x) * 4);
  return { ...cut, image: out, placement: { ...placement, offsetX: Math.round(2 * chin[0] - placement.offsetX - placement.width) }, faces: cut.faces === 'left' ? 'right' : cut.faces === 'right' ? 'left' : null };
}

/** Where a head has to go to be as big as the template's and on its neck; null when it is near enough as it is. */
export function wantedPlace(cut: HeadCut, gauge: HeadGauge): HeadFit | null {
  const fit = fitHead(cut.image, cut.placement, gauge);
  if (!fit) return null;
  const off = Math.hypot((fit.scale - 1) * cut.chin[0] + fit.dx, (fit.scale - 1) * cut.chin[1] + fit.dy);
  return fit.scale < NEARLY && off < NEAR * gauge.skull ? null : fit;
}

/** Lays a head over the picture. */
export function layHead(picture: RgbaImage, cut: HeadCut, fit: HeadFit | null): void {
  const { image, placement } = fit ? placeHead(cut.image, cut.placement, fit) : cut;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    const px = x + placement.offsetX, py = y + placement.offsetY, from = (y * image.width + x) * 4, alpha = image.rgba[from + 3] / 255;
    if (px < 0 || py < 0 || px >= picture.width || py >= picture.height || !alpha) continue;
    const to = (py * picture.width + px) * 4, under = picture.rgba[to + 3] / 255, over = alpha + under * (1 - alpha);
    for (let channel = 0; channel < 3; channel += 1) picture.rgba[to + channel] = Math.round((image.rgba[from + channel] * alpha + picture.rgba[to + channel] * under * (1 - alpha)) / over);
    picture.rgba[to + 3] = Math.round(over * 255);
  }
}

/**
 * The picture with the head gone: the plain background where it was, with the crumbs around it, up to the body's own edge.
 * Where a ribbon lay across the body, the body's colours next to it close the gap.
 */
export function withoutHead(picture: RgbaImage, drawn: Mask, cut: HeadCut, background: [number, number, number]): RgbaImage {
  const out = cloneImage(picture), { width, height } = picture, { placement } = cut, label = new Int32Array(width * height), sizes = [0];
  const beside = (at: number) => { const x = at % width; return [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width].filter((next) => next >= 0 && next < width * height); };
  for (let start = 0; start < label.length; start += 1) {
    if (!drawn.bits[start] || cut.bits[start] || label[start]) continue;
    const id = sizes.length, piece = [start]; label[start] = id;
    for (let next = 0; next < piece.length; next += 1) for (const near of beside(piece[next])) if (drawn.bits[near] && !cut.bits[near] && !label[near]) { label[near] = id; piece.push(near); }
    sizes.push(piece.length);
  }
  const largest = Math.max(...sizes), body = Uint8Array.from(label, (id) => (id && sizes[id] > 0.01 * largest ? 1 : 0));
  const open = new Uint8Array(width * height), queue = [0]; open[0] = 1;
  for (let next = 0; next < queue.length; next += 1) for (const near of beside(queue[next])) if (!open[near] && !body[near]) { open[near] = 1; queue.push(near); }
  const toBody = distanceFrom({ width, height, bits: body }), room = 12;
  for (let y = Math.max(0, placement.offsetY - room); y < Math.min(height, placement.offsetY + placement.height + room); y += 1) for (let x = Math.max(0, placement.offsetX - room); x < Math.min(width, placement.offsetX + placement.width + room); x += 1) {
    const at = y * width + x;
    if (open[at] && toBody[at] > 1.5) out.rgba.set([...background, 255], at * 4);
  }
  const edge: number[] = [], filled = new Uint8Array(width * height);
  for (let at = 0; at < body.length; at += 1) if (body[at]) { filled[at] = 1; if (beside(at).some((near) => cut.bits[near] && !open[near])) edge.push(at); }
  for (let next = 0; next < edge.length; next += 1) for (const near of beside(edge[next])) if (!filled[near] && cut.bits[near] && !open[near]) { filled[near] = 1; out.rgba.copyWithin(near * 4, edge[next] * 4, edge[next] * 4 + 4); edge.push(near); }
  return out;
}
