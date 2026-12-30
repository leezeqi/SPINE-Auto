// Makes a new head as big as the template's and puts its chin on the neck. Models draw heads at their own size (on a
// real run a quarter too small, the chin a good way above the collar), and a head that does not reach the neck floats.
// Every template's head bone starts at the chin, which says where the neck is. Pure module.
import { refString, type SkelDoc } from '../skel/codec.ts';
import { setupWorldTransforms } from '../skel/pose.ts';
import { templateFacing, templateIdOf, type TemplateRules } from './bodyParts.ts';
import type { PartPlacement, RgbaImage } from './contracts.ts';
import { largestCircle } from './distance.ts';
import { createImage } from './image.ts';
import { resizeRgba } from './resample.ts';
import { attachmentPath, weaponImageAffine } from './weaponSkeleton.ts';

export type Point = [number, number];
/** A template head in its own picture's pixels: the middles of the eyes (left one first), the chin, the skull's size (about the distance from the eyes to the chin), the radius of the largest circle a head as big as this one holds, and its facing direction. */
export type HeadGauge = { eyes: [Point, Point]; chin: Point; skull: number; radius: number; facing?: 'right' | 'left' | null; faceSize?: number };
/** Where a head goes: a point of the template head's picture moves to scale · point + (dx, dy), and when `turn` (degrees clockwise in the picture's space) is set, rotates around `pivot` (the chin after horizontal/vertical shift). */
export type HeadFit = { scale: number; dx: number; dy: number; turn?: number; pivot?: Point };

/** The template's eyes in its head picture's pixels, measured on every head shown in an idle pose (2026-12-02). */
const EYES: Record<string, Record<string, [number, number, number, number]>> = {
  '205张让': { tou: [67, 127, 109, 130] }, '216火攻兵1': { daiji: [61, 134, 94, 132] }, '217双刀兵': { head: [64, 97, 91, 99] }, '222短刀兵': { '00bu_01': [63, 102, 100, 108] },
  '500魔神张飞': { sc1_lian1: [73, 55, 102, 63] }, '501魔神诸葛亮': { z_lian: [70, 102, 90, 104] }, '505魔神马超': { daiji: [47, 97, 81, 100] }, '506魔神张角': { bu_0: [68, 106, 95, 110] },
  '6013孙尚香': { lian: [60, 88, 97, 88] }, '6014蔡文姬': { tou: [93, 91, 140, 90] }, '6018董卓': { dz_huzi: [58, 63, 89, 67] }, '6019甄姬': { '00bu_0': [46, 92, 72, 95] },
  '6020貂蝉': { daiji: [80, 92, 109, 91] }, '6025关羽': { '00bu_0': [41, 73, 63, 73] }, '6028吕布': { '00bu_01': [43, 107, 86, 116] }, '主角1': { tou: [84, 128, 128, 134] }, '主角2': { tou: [49, 105, 80, 113] },
};

/** The largest circle inside a head, in skulls: hair only makes it larger. */
const CIRCLE = 1.38;
/** √(area of skin) of a bare face, in skulls. */
const FACE = 1.6;
/** Heads drawn at least this much too small are enlarged, by no more than MAX_SCALE. */
const MIN_SCALE = 1.1, MAX_SCALE = 1.4;
/** How far (in skulls) a head may sit to the side of the template's before it is moved. */
const ASIDE = 0.3;
/** How far (in skulls) a head is ever raised: one that stands a little low is hidden by the collar, one raised by mistake floats. */
const MAX_RAISE = 0.2;
/** Where the chin of a face is below the middle of the head's largest circle, in its radii (0.99–1.25 on every bare face measured). */
export const CHIN: [number, number] = [0.75, 1.4];
/** Where that middle is above the chin, in skulls: 1.0–1.9 on the templates; rather low, for the same reason. */
const MIDDLE = 1.35;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const isSkin = (r: number, g: number, b: number) => (
  (r > 150 && g > 110 && r >= g && g >= b - 4 && r - g <= 70 && r - b >= 14 && r - b <= 115)
  || (r >= 200 && g >= 165 && b >= 165 && r - g >= 6 && r - g <= 55 && r - b >= 6 && r - b <= 55 && Math.abs(g - b) <= 22)
  || (r >= 210 && g >= 188 && b >= 188 && r <= 252 && r >= g && r - g >= 5 && r - g <= 38 && Math.abs(g - b) <= 12 && r - b >= 4 && r - b <= 36)
);

/** The connected pieces of skin among the pixels `allowed`, largest first. */
export function skinPieces({ width, height, rgba }: RgbaImage, allowed: (at: number) => boolean = () => true): number[][] {
  const skin = (at: number) => rgba[at * 4 + 3] > 200 && isSkin(rgba[at * 4], rgba[at * 4 + 1], rgba[at * 4 + 2]) && allowed(at), seen = new Uint8Array(width * height);
  const pieces: number[][] = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || !skin(start)) continue;
    const piece = [start]; seen[start] = 1;
    for (let head = 0; head < piece.length; head += 1) {
      const at = piece[head], x = at % width;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) if (next >= 0 && next < seen.length && !seen[next] && skin(next)) { seen[next] = 1; piece.push(next); }
    }
    pieces.push(piece);
  }
  return pieces.sort((a, b) => b.length - a.length);
}

/**
 * The face on a head: its largest piece of skin, and the chin at the bottom of it. Null when the head shows no face of
 * a human colour, something solid goes on below it (a beard, a scarf), or it ends where no chin is (blond hair and warm
 * white beards have the colour of skin too): then the skin does not say where the chin is.
 */
function findFace(image: RgbaImage, circle: { y: number; radius: number }): { size: number; chin: number; chinX: number } | null {
  const { width, height, rgba } = image, face = skinPieces(image)[0] ?? [], size = Math.sqrt(face.length);
  if (size < 0.5 * circle.radius) return null;
  let top = height, bottom = 0, left = width, right = 0;
  for (const at of face) {
    const x = at % width, y = Math.floor(at / width);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    left = Math.min(left, x); right = Math.max(right, x);
  }
  const faceW = right - left + 1, faceH = bottom - top + 1;
  // Blindfolds, visors, or half-masks leave only a wide shallow cheek/chin strip; avoid mistaking a partial strip for a tiny full face.
  if (faceW > 2.05 * faceH && faceH < 0.58 * circle.radius) return null;
  // Warm golden-blonde hair or flowing side curls can share skin RGB and merge with the face into a blob wider/taller
  // than the cranium diameter (`> 1.95 * circle.radius`), falsely dragging `chin` down into the hair/collar and lifting the head off the neck!
  if (faceW > 1.95 * circle.radius || faceH > 1.95 * circle.radius) return null;
  const lowest = new Map<number, number>();
  for (const at of face) { const x = at % width, y = Math.floor(at / width); if (y >= bottom - 0.12 * (bottom - top)) lowest.set(x, Math.max(lowest.get(x) ?? 0, y)); }
  const below = [...lowest].map(([x, y]) => { let end = y; while (end + 1 < height && rgba[((end + 1) * width + x) * 4 + 3] > 128) end += 1; return end - y; }).sort((a, b) => a - b);
  const depth = (bottom + 1 - circle.y) / circle.radius;
  return below[below.length >> 1] > Math.max(4, 0.15 * circle.radius) || depth < CHIN[0] || depth > CHIN[1] ? null : { size, chin: bottom + 1, chinX: [...lowest.keys()].reduce((sum, x) => sum + x + 0.5, 0) / lowest.size };
}

/** Face core measurement without rejecting bearded templates where solid pixels continue below the face. */
function findFaceCore(image: RgbaImage, circle: { y: number; radius: number }): { size: number; chin: number; chinX: number } | null {
  const { width, height } = image, face = skinPieces(image)[0] ?? [], size = Math.sqrt(face.length);
  if (size < 0.42 * circle.radius) return null;
  let top = height, bottom = 0, left = width, right = 0, sumX = 0, chinXSum = 0, chinXCount = 0;
  for (const at of face) {
    const x = at % width, y = Math.floor(at / width);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    left = Math.min(left, x); right = Math.max(right, x);
    sumX += x + 0.5;
  }
  const faceW = right - left + 1, faceH = bottom - top + 1;
  if (faceW > 2.05 * faceH && faceH < 0.58 * circle.radius) return null;
  const depth = (bottom + 1 - circle.y) / circle.radius;
  if (depth < 0.45 || depth > CHIN[1]) return null;
  const centerY = (top + bottom) / 2;
  if (centerY < 0.25 * height || centerY > 0.92 * height) return null;
  for (const at of face) {
    const x = at % width, y = Math.floor(at / width);
    if (y >= bottom - 0.12 * faceH) { chinXSum += x + 0.5; chinXCount += 1; }
  }
  return { size, chin: bottom + 1, chinX: chinXCount ? chinXSum / chinXCount : sumX / face.length };
}

/** The origin of the bone that carries the head, in the head picture's pixels. */
function boneOrigin(doc: SkelDoc, regionName: string, size: { width: number; height: number }): Point | null {
  for (const [skinIndex, skin] of doc.skins.entries()) for (const group of skin.slots) for (const entry of group.entries) {
    const { attachment } = entry;
    if ((attachment.type !== 'region' && attachment.type !== 'mesh') || attachmentPath(doc, entry.key, attachment) !== regionName) continue;
    const [a, b, c, d, e, f] = weaponImageAffine(doc, { skin: skinIndex, slot: group.slot, attachment: refString(doc, entry.key)!, kind: attachment.type }, size), det = a * e - b * d;
    const x = (b * f - c * e) / det, y = (c * d - a * f) / det;
    // Anywhere else than in the lower part of the head it is no chin.
    return x > 0 && x < size.width && y > 0.5 * size.height && y < 1.1 * size.height ? [x, y] : null;
  }
  return null;
}

/** How big the template's head is and where its chin is; null when its skeleton does not say, or the template faces neither left nor right. */
export function headGauge(rules: TemplateRules, doc: SkelDoc, regionName: string, original: RgbaImage): HeadGauge | null {
  const facing = templateFacing(rules);
  if (facing === null) return null;
  const origin = boneOrigin(doc, regionName, original), circle = largestCircle(original);
  if (!origin || !circle) return null;
  const face = findFace(original, circle), chinY = face && Math.abs(face.chin - origin[1]) < 0.3 * circle.radius ? face.chin : origin[1] + 1, chin: Point = [origin[0], chinY];
  const faceCore = face ?? findFaceCore(original, circle);
  const known = EYES[templateIdOf(rules)]?.[regionName];
  if (known) {
    const eyes: [Point, Point] = [[known[0], known[1]], [known[2], known[3]]], toChin = Math.hypot(chin[0] - (known[0] + known[2]) / 2, chinY - (known[1] + known[3]) / 2);
    // Large eyes sit nearer to the chin, and a mane hides the skull: each alone is off by a quarter on some template.
    const skull = clamp(circle.radius / CIRCLE, 0.9 * toChin, 1.2 * toChin);
    return { eyes, chin, skull, radius: Math.min(circle.radius, CIRCLE * skull), facing, ...(faceCore ? { faceSize: faceCore.size } : {}) };
  }
  const baseSkull = Math.min(circle.radius / CIRCLE, chinY / 4);
  const skull = faceCore ? clamp(baseSkull, 0.72 * (faceCore.size / FACE), 1.25 * (faceCore.size / FACE)) : baseSkull;
  return { ...withEyes(chin, skull, facing), ...(faceCore ? { faceSize: faceCore.size } : {}) };
}

/** Default eye offsets relative to the chin for templates without measured eye landmarks. */
const withEyes = (chin: Point, skull: number, facing: 'right' | 'left'): HeadGauge => ({
  eyes: facing === 'left'
    ? [[chin[0] - 0.45 * skull, chin[1] - 0.96 * skull], [chin[0] + 0.55 * skull, chin[1] - 1.02 * skull]]
    : [[chin[0] - 0.55 * skull, chin[1] - 1.02 * skull], [chin[0] + 0.45 * skull, chin[1] - 0.96 * skull]],
  chin,
  skull,
  radius: CIRCLE * skull,
  facing,
});

export type FitHeadOptions = {
  /** True when the head was already extracted 1:1 from an aligned approved pose image: avoids blindly blowing up or lifting a head when `findFace` returns null against a bulky template crown. */
  poseAligned?: boolean;
};

/**
 * What it takes for a new head (at any resolution, in its box `placement`) to be as big as the template's and to stand
 * on its neck; null when it does, or when it cannot be told. Only ever enlarges: a big head may be big hair.
 */
export function fitHead(image: RgbaImage, placement: PartPlacement, gauge: HeadGauge, options?: FitHeadOptions): HeadFit | null {
  const head = resizeRgba(image, placement.width, placement.height), circle = largestCircle(head);
  if (!circle) return null;
  const face = findFace(head, circle), byShape = gauge.radius / circle.radius;
  const targetFaceSize = gauge.faceSize ?? FACE * gauge.skull;
  const byFace = face ? clamp(targetFaceSize / face.size, 0.85, 1.5) : byShape, wanted = Math.cbrt(byShape * byShape * byFace);
  const minWanted = options?.poseAligned && !face ? 1.25 : MIN_SCALE;
  const bigHairSmallFaceOk = Boolean(face && byFace > 1.18 && byShape >= 0.72);
  const scale = byShape > 1.06 && wanted > minWanted ? Math.min(MAX_SCALE, wanted) : bigHairSmallFaceOk ? Math.min(1.38, byFace) : 1;
  if (!face && scale === 1) return null;
  const sideShift = gauge.facing === 'left' ? 0.35 : gauge.facing === 'right' ? -0.35 : 0;
  const x = circle.x + placement.offsetX, wantedX = gauge.chin[0] + sideShift * gauge.skull;
  // Aside only when its middle and its chin both are: a mane on one side moves the middle alone, a turned face the chin.
  const middleOff = (x - wantedX) * scale, chinOff = face ? (face.chinX + placement.offsetX - gauge.chin[0]) * scale : middleOff;
  const off = middleOff * chinOff <= 0 ? 0 : Math.sign(middleOff) * Math.min(Math.abs(middleOff), Math.abs(chinOff));
  const dx = wantedX * (1 - scale) + clamp(off, -ASIDE * gauge.skull, ASIDE * gauge.skull) - off;
  // Without a chin to go by, the middle of the head goes where it is on the templates.
  const wantedY = face ? gauge.chin[1] - scale * (face.chin + placement.offsetY) : gauge.chin[1] - MIDDLE * gauge.skull - scale * (circle.y + placement.offsetY);
  // Enlarged about the chin's height, a head keeps its chin where it was drawn: that, and a little more, is as high as it goes.
  // For a head already aligned from the approved pose image (`poseAligned`), NEVER lift it upward (`dy < 0`) off the neck!
  const rawDy = Math.max(wantedY, (1 - scale) * (circle.y + placement.offsetY + 1.1 * circle.radius) - MAX_RAISE * gauge.skull);
  const dy = options?.poseAligned ? Math.max(0, rawDy) : rawDy;
  return scale === 1 && Math.abs(dx) < 1 && Math.abs(dy) < 1 ? null : { scale, dx, dy };
}

/** Whether the first region or mesh attachment showing `regionName` is horizontally mirrored on screen in setup pose. */
export function isHeadMirrored(doc: SkelDoc, regionName: string, size: { width: number; height: number }): boolean {
  for (const [skinIndex, skin] of doc.skins.entries()) for (const group of skin.slots) for (const entry of group.entries) {
    const { attachment } = entry;
    if ((attachment.type !== 'region' && attachment.type !== 'mesh') || attachmentPath(doc, entry.key, attachment) !== regionName) continue;
    const name = refString(doc, entry.key);
    if (!name) continue;
    const [a, b, , d, e] = weaponImageAffine(doc, { skin: skinIndex, slot: group.slot, attachment: name, kind: attachment.type }, size);
    const det = a * e - b * d;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) continue;
    const bone = setupWorldTransforms(doc)[doc.slots[group.slot].bone];
    return (det > 0) !== (bone.a * bone.d - bone.b * bone.c < 0);
  }
  return false;
}

/** Screen-clockwise head rotation (`degrees`) expressed in `regionName`'s picture coordinates (+x right, +y down). */
export function headTurnInImage(doc: SkelDoc, regionName: string, size: { width: number; height: number }, degrees: number): number {
  if (!degrees) return 0;
  return isHeadMirrored(doc, regionName, size) ? -degrees : degrees;
}

/** Screen-rightward head shift (`percent`) expressed in `regionName`'s picture coordinates (+x right, +y down). */
export function headShiftInImage(doc: SkelDoc, regionName: string, size: { width: number; height: number }, shift: number): number {
  if (!shift) return 0;
  return isHeadMirrored(doc, regionName, size) ? -shift : shift;
}

/** 头部大小, 头部高低, 头部左右 and 头部旋转 on top of that: `size` in % about the chin, `rise` in % of the template head's height (upwards), `turn` in degrees clockwise about the chin, `shift` in % of the template head's width (rightwards in picture space). */
export function adjustHead(
  fit: HeadFit | null,
  chin: Point,
  sizeOrHeight: number | { width: number; height: number },
  size: number,
  rise: number,
  turn = 0,
  shift = 0,
): HeadFit | null {
  if (size === 100 && !rise && !shift && !turn) return fit;
  const width = typeof sizeOrHeight === 'number' ? sizeOrHeight : sizeOrHeight.width;
  const height = typeof sizeOrHeight === 'number' ? sizeOrHeight : sizeOrHeight.height;
  const from = fit ?? { scale: 1, dx: 0, dy: 0 }, by = size / 100;
  const shiftPx = width * shift / 100;
  const risePx = height * rise / 100;
  const totalTurn = (from.turn ?? 0) + turn;
  return {
    scale: from.scale * by,
    dx: from.dx * by + chin[0] * (1 - by) + shiftPx,
    dy: from.dy * by + chin[1] * (1 - by) - risePx,
    ...(totalTurn ? { turn: totalTurn, pivot: [chin[0] + shiftPx, chin[1] - risePx] as Point } : {}),
  };
}

/** The same fit for a head that has to stay in `box`: enlarged (about the chin) only as far as the whole head has room there, and never to less than `least`. */
export function fitInBox(image: RgbaImage, placement: PartPlacement, gauge: HeadGauge, fit: HeadFit, box: PartPlacement = placement, least = 1): HeadFit {
  const detail = image.width / placement.width;
  let left = image.width, top = image.height, right = 0, bottom = 0;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) if (image.rgba[(y * image.width + x) * 4 + 3] > 40) { left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = y + 1; }
  if (right <= left) return fit;
  let room = 1;
  for (const [axis, from, to, size] of [[0, left, right, box.width], [1, top, bottom, box.height]] as const) {
    const offset = axis ? box.offsetY : box.offsetX, own = axis ? placement.offsetY : placement.offsetX, shift = axis ? fit.dy : fit.dx, chin = gauge.chin[axis], low = (from / detail + own) * fit.scale + shift, high = (to / detail + own) * fit.scale + shift;
    if (low < offset + 1 && low < chin) room = Math.min(room, (chin - offset - 1) / (chin - low));
    if (high > offset + size - 1 && high > chin) room = Math.min(room, (offset + size - 1 - chin) / (high - chin));
  }
  room = Math.min(1, Math.max(room, least / fit.scale));
  return room === 1 ? fit : { scale: fit.scale * room, dx: fit.dx * room + gauge.chin[0] * (1 - room), dy: fit.dy * room + gauge.chin[1] * (1 - room), ...(fit.turn ? { turn: fit.turn, pivot: fit.pivot } : {}) };
}

function rotatedHeadPlacement(image: RgbaImage, placement: PartPlacement, fit: HeadFit): PartPlacement {
  const { scale, dx, dy, turn = 0 } = fit;
  const uLeft = placement.offsetX * scale + dx, uTop = placement.offsetY * scale + dy;
  const uWidth = placement.width * scale, uHeight = placement.height * scale;
  const [px0, py0] = fit.pivot ?? [uLeft + uWidth / 2, uTop + uHeight];
  const bounds = findOpaqueBounds(image, 1);
  let ux0 = uLeft, ux1 = uLeft + uWidth, uy0 = uTop, uy1 = uTop + uHeight;
  if (bounds) {
    const padX = Math.max(1, Math.ceil(image.width / Math.max(1, placement.width)));
    const padY = Math.max(1, Math.ceil(image.height / Math.max(1, placement.height)));
    const sx0 = Math.max(0, bounds.minX - padX), sx1 = Math.min(image.width, bounds.maxX + 1 + padX);
    const sy0 = Math.max(0, bounds.minY - padY), sy1 = Math.min(image.height, bounds.maxY + 1 + padY);
    ux0 = uLeft + (sx0 / image.width) * uWidth;
    ux1 = uLeft + (sx1 / image.width) * uWidth;
    uy0 = uTop + (sy0 / image.height) * uHeight;
    uy1 = uTop + (sy1 / image.height) * uHeight;
  }
  const rad = (turn * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  let minRx = Infinity, minRy = Infinity, maxRx = -Infinity, maxRy = -Infinity;
  for (const ux of [ux0, ux1]) {
    for (const uy of [uy0, uy1]) {
      const rx = px0 + (ux - px0) * cos - (uy - py0) * sin;
      const ry = py0 + (ux - px0) * sin + (uy - py0) * cos;
      if (rx < minRx) minRx = rx;
      if (rx > maxRx) maxRx = rx;
      if (ry < minRy) minRy = ry;
      if (ry > maxRy) maxRy = ry;
    }
  }
  const left = Math.floor(minRx), top = Math.floor(minRy);
  const right = Math.max(left + 1, Math.ceil(maxRx)), bottom = Math.max(top + 1, Math.ceil(maxRy));
  return { offsetX: left, offsetY: top, width: right - left, height: bottom - top };
}

function sampleRotatedHead(
  image: RgbaImage,
  placement: PartPlacement,
  fit: HeadFit,
  targetBox: PartPlacement,
  outWidth: number,
  outHeight: number,
): RgbaImage {
  const { scale, dx, dy, turn = 0 } = fit;
  const uLeft = placement.offsetX * scale + dx, uTop = placement.offsetY * scale + dy;
  const uWidth = Math.max(1e-6, placement.width * scale), uHeight = Math.max(1e-6, placement.height * scale);
  const detailX = outWidth / Math.max(1, targetBox.width), detailY = outHeight / Math.max(1, targetBox.height);
  const sw = Math.max(1, Math.round(uWidth * detailX)), sh = Math.max(1, Math.round(uHeight * detailY));
  const sized = resizeRgba(image, sw, sh);
  const src = sized.rgba;
  const stepX = sw / uWidth, stepY = sh / uHeight;
  const [px0, py0] = fit.pivot ?? [uLeft + uWidth / 2, uTop + uHeight];
  const rad = (turn * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const out = createImage(outWidth, outHeight);
  const dst = out.rgba;

  for (let oy = 0; oy < outHeight; oy += 1) {
    const ry = targetBox.offsetY + (oy + 0.5) / detailY;
    const dry = ry - py0;
    for (let ox = 0; ox < outWidth; ox += 1) {
      const rx = targetBox.offsetX + (ox + 0.5) / detailX;
      const drx = rx - px0;
      const ux = px0 + drx * cos + dry * sin;
      const uy = py0 - drx * sin + dry * cos;
      const fx = (ux - uLeft) * stepX - 0.5;
      const fy = (uy - uTop) * stepY - 0.5;
      if (fx <= -1 || fy <= -1 || fx >= sw || fy >= sh) continue;
      const ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = fx - ix, ty = fy - iy;
      let accR = 0, accG = 0, accB = 0, accA = 0;
      for (let ky = 0; ky <= 1; ky += 1) {
        const ny = iy + ky;
        if (ny < 0 || ny >= sh) continue;
        const wy = ky === 0 ? 1 - ty : ty;
        const rowOff = ny * sw;
        for (let kx = 0; kx <= 1; kx += 1) {
          const nx = ix + kx;
          if (nx < 0 || nx >= sw) continue;
          const w = (kx === 0 ? 1 - tx : tx) * wy;
          const idx = (rowOff + nx) * 4;
          const a = src[idx + 3];
          if (!a) continue;
          const wa = w * a;
          accA += wa;
          const pma = wa / 255;
          accR += src[idx] * pma;
          accG += src[idx + 1] * pma;
          accB += src[idx + 2] * pma;
        }
      }
      const outA = Math.min(255, Math.max(0, Math.round(accA)));
      if (outA <= 0) continue;
      const to = (oy * outWidth + ox) * 4;
      const inv = 255 / accA;
      dst[to] = Math.min(255, Math.max(0, Math.round(accR * inv)));
      dst[to + 1] = Math.min(255, Math.max(0, Math.round(accG * inv)));
      dst[to + 2] = Math.min(255, Math.max(0, Math.round(accB * inv)));
      dst[to + 3] = outA;
    }
  }
  return out;
}

/** The head at its new size/angle, and its new 1× box (`detailScale = 2` renders the image at 2× sharp pixel density for the same 1× box). */
export function placeHead(image: RgbaImage, placement: PartPlacement, fit: HeadFit, detailScale: 1 | 2 = 1): { image: RgbaImage; placement: PartPlacement } {
  const { scale, dx, dy, turn } = fit;
  if (!turn) {
    const width = Math.max(1, Math.round(placement.width * scale)), height = Math.max(1, Math.round(placement.height * scale));
    return {
      image: resizeRgba(image, width * detailScale, height * detailScale),
      placement: { width, height, offsetX: Math.round(placement.offsetX * scale + dx), offsetY: Math.round(placement.offsetY * scale + dy) },
    };
  }
  const outPlacement = rotatedHeadPlacement(image, placement, fit);
  return {
    image: sampleRotatedHead(image, placement, fit, outPlacement, outPlacement.width * detailScale, outPlacement.height * detailScale),
    placement: outPlacement,
  };
}

/** The same in the same box and at the same resolution, for the parts sheet; what runs out of the box is lost. */
export function placeHeadInBox(image: RgbaImage, placement: PartPlacement, fit: HeadFit): RgbaImage {
  const { scale, dx, dy, turn } = fit;
  if (turn) return sampleRotatedHead(image, placement, fit, placement, image.width, image.height);
  const detail = image.width / placement.width, out = createImage(image.width, image.height), moved = resizeRgba(image, Math.round(image.width * scale), Math.round(image.height * scale));
  const left = Math.round(((scale - 1) * placement.offsetX + dx) * detail), top = Math.round(((scale - 1) * placement.offsetY + dy) * detail);
  const from = Math.max(0, -left), to = Math.min(moved.width, out.width - left);
  if (to > from) for (let y = Math.max(0, -top); y < Math.min(moved.height, out.height - top); y += 1) out.rgba.set(moved.rgba.subarray((y * moved.width + from) * 4, (y * moved.width + to) * 4), ((y + top) * out.width + left + from) * 4);
  return out;
}

function findOpaqueBounds(image: RgbaImage, minAlpha = 96): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = image.width, minY = image.height, maxX = -1, maxY = -1;
  const { width, height, rgba } = image;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(row + x) * 4 + 3] >= minAlpha) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return maxX >= minX && maxY >= minY ? { minX, minY, maxX, maxY } : null;
}

function flipRgbaHorizontally(image: RgbaImage): RgbaImage {
  const { width, height, rgba } = image;
  const out = createImage(width, height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const from = (row + x) * 4;
      const to = (row + (width - 1 - x)) * 4;
      out.rgba[to] = rgba[from];
      out.rgba[to + 1] = rgba[from + 1];
      out.rgba[to + 2] = rgba[from + 2];
      out.rgba[to + 3] = rgba[from + 3];
    }
  }
  return out;
}

function cropBoxToGrid64(image: RgbaImage, box: { minX: number; minY: number; maxX: number; maxY: number }): RgbaImage {
  const w = Math.max(1, box.maxX - box.minX + 1);
  const h = Math.max(1, box.maxY - box.minY + 1);
  const crop = createImage(w, h);
  for (let y = 0; y < h; y += 1) {
    const srcStart = ((box.minY + y) * image.width + box.minX) * 4;
    crop.rgba.set(image.rgba.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return resizeRgba(crop, 64, 64);
}

/**
 * Shift-tolerant similarity on normalized 64×64 head crops combining silhouette IoU,
 * zero-mean brightness-invariant luminance correlation, and RGB L1 similarity.
 */
function headGridSimilarity64(a: RgbaImage, b: RgbaImage): number {
  const N = 64;
  let best = -1;
  for (const dy of [-3, 0, 3]) {
    for (const dx of [-4, -2, 0, 2, 4]) {
      let inter = 0, union = 0, cnt = 0;
      let sumLa = 0, sumLb = 0;
      for (let y = 0; y < N; y += 1) {
        const by = y + dy;
        for (let x = 0; x < N; x += 1) {
          const bx = x + dx;
          const aa = a.rgba[(y * N + x) * 4 + 3] >= 110;
          const bb = bx >= 0 && bx < N && by >= 0 && by < N && b.rgba[(by * N + bx) * 4 + 3] >= 110;
          if (aa || bb) union += 1;
          if (aa && bb) {
            inter += 1;
            const ia = (y * N + x) * 4;
            const ib = (by * N + bx) * 4;
            sumLa += 0.299 * a.rgba[ia] + 0.587 * a.rgba[ia + 1] + 0.114 * a.rgba[ia + 2];
            sumLb += 0.299 * b.rgba[ib] + 0.587 * b.rgba[ib + 1] + 0.114 * b.rgba[ib + 2];
            cnt += 1;
          }
        }
      }
      if (!union || cnt < 64) continue;
      const iou = inter / union;
      const mLa = sumLa / cnt;
      const mLb = sumLb / cnt;
      let numL = 0, vaL = 0, vbL = 0, l1Rgb = 0;
      for (let y = 0; y < N; y += 1) {
        const by = y + dy;
        if (by < 0 || by >= N) continue;
        for (let x = 0; x < N; x += 1) {
          const bx = x + dx;
          if (bx < 0 || bx >= N) continue;
          const ia = (y * N + x) * 4;
          const ib = (by * N + bx) * 4;
          if (a.rgba[ia + 3] < 110 || b.rgba[ib + 3] < 110) continue;
          const la = 0.299 * a.rgba[ia] + 0.587 * a.rgba[ia + 1] + 0.114 * a.rgba[ia + 2] - mLa;
          const lb = 0.299 * b.rgba[ib] + 0.587 * b.rgba[ib + 1] + 0.114 * b.rgba[ib + 2] - mLb;
          numL += la * lb;
          vaL += la * la;
          vbL += lb * lb;
          l1Rgb += (
            Math.abs(a.rgba[ia] - b.rgba[ib])
            + Math.abs(a.rgba[ia + 1] - b.rgba[ib + 1])
            + Math.abs(a.rgba[ia + 2] - b.rgba[ib + 2])
          ) / (3 * 255);
        }
      }
      const corrL = vaL > 1e-3 && vbL > 1e-3 ? numL / Math.sqrt(vaL * vbL) : 0;
      const rgbSim = 1 - l1Rgb / cnt;
      const score = 0.35 * iou + 0.35 * ((corrL + 1) / 2) + 0.30 * rgbSim;
      if (score > best) best = score;
    }
  }
  return best;
}

/**
 * Universal post-generation Pose-vs-Head horizontal facing verifier.
 * Compares `drawnHead` against `poseHead` (extracted from the approved Pose Image in the same `headPlacement` box):
 * if `mirrorX(drawnHead)` matches `poseHead`'s silhouette, luminance distribution (face vs hair/topknot), and markings
 * decisively better than `drawnHead` as-is, mirrors `drawnHead` horizontally and aligns it to `poseHead`'s neck X span
 * without clipping a single pixel. Immune to skin color, masks/blindfolds, scars, demon skin, and scale drift.
 */
export function alignHeadFacingToPose(
  drawnHead: RgbaImage,
  poseHead: RgbaImage,
): { image: RgbaImage; flipped: boolean; margin: number } {
  const dBox = findOpaqueBounds(drawnHead, 96);
  const pBox = findOpaqueBounds(poseHead, 96);
  if (
    !dBox
    || !pBox
    || dBox.maxX - dBox.minX < 10
    || dBox.maxY - dBox.minY < 10
    || pBox.maxX - pBox.minX < 10
    || pBox.maxY - pBox.minY < 10
  ) {
    return { image: drawnHead, flipped: false, margin: 0 };
  }

  const d64 = cropBoxToGrid64(drawnHead, dBox);
  const p64 = cropBoxToGrid64(poseHead, pBox);
  const p64Flip = flipRgbaHorizontally(p64);
  const poseSelfAsym = 1 - Math.max(0, headGridSimilarity64(p64, p64Flip));
  if (poseSelfAsym < 0.045) {
    return { image: drawnHead, flipped: false, margin: 0 };
  }

  const d64Flip = flipRgbaHorizontally(d64);
  const scoreSame = headGridSimilarity64(d64, p64);
  const scoreMirror = headGridSimilarity64(d64Flip, p64);
  const margin = scoreMirror - scoreSame;
  if (scoreMirror < 0 || margin < 0.055) {
    return { image: drawnHead, flipped: false, margin };
  }

  const flippedRaw = flipRgbaHorizontally(drawnHead);
  const fBox = findOpaqueBounds(flippedRaw, 32) ?? {
    minX: drawnHead.width - 1 - dBox.maxX,
    maxX: drawnHead.width - 1 - dBox.minX,
    minY: dBox.minY,
    maxY: dBox.maxY,
  };
  const scaleX = drawnHead.width / Math.max(1, poseHead.width);
  const targetCenterX = ((pBox.minX + pBox.maxX) / 2) * scaleX;
  const flippedCenterX = (fBox.minX + fBox.maxX) / 2;
  const minDx = -fBox.minX;
  const maxDx = drawnHead.width - 1 - fBox.maxX;
  const wantedDx = clamp(Math.round(targetCenterX - flippedCenterX), minDx, maxDx);
  if (wantedDx === 0) {
    return { image: flippedRaw, flipped: true, margin };
  }

  const out = createImage(drawnHead.width, drawnHead.height);
  for (let y = 0; y < drawnHead.height; y += 1) {
    const row = y * drawnHead.width;
    for (let x = 0; x < drawnHead.width; x += 1) {
      const tx = x + wantedDx;
      if (tx < 0 || tx >= drawnHead.width) continue;
      const from = (row + x) * 4;
      if (!flippedRaw.rgba[from + 3]) continue;
      out.rgba.set(flippedRaw.rgba.subarray(from, from + 4), (row + tx) * 4);
    }
  }
  return { image: out, flipped: true, margin };
}
