// Where the approved pose image is wider than the template, and which parts grow because of it: the two
// outlines are laid over each other, everything clearly outside the template's is given to the part right
// next to it, and that part's original picture gets the missing area in the pose image's colours. The
// wider pictures then go on the parts sheet like any original. Pure module.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { canWiden, isCoreAnatomy, isExtremityForOutsideGrowth, isHead, isJointAnchor, isOrnament, templateFacing, type TemplateRules } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { ClothChainInfo } from './clothChains.ts';
import type { PartPlacement, RgbaImage, WidenedPart } from './contracts.ts';
import { distanceFrom, type Mask } from './distance.ts';
import { adaptiveFreePlacement, canApplyAbsentMask, FREE_CLOTH_MAX_ROOM, FREE_GROWN_MAX_ROOM, freePlacement, type GrownBounds } from './freePart.ts';
import { fitHead, fitInBox, headGauge, placeHeadInBox, type HeadGauge } from './headFit.ts';
import { headPlacement, layInto, polishCutoutEdges } from './headPicture.ts';
import { channelDistance, createImage, readRect } from './image.ts';
import { dropSpecks, FLAT_DISTANCE, FLAT_SHARE } from './keying.ts';
import { cutHeadOff, layHead, mirrorHead, wantedPlace, withoutHead } from './poseHead.ts';
import { poseMaps, shownRegions, slotsOnHead, type PoseFrame, type PoseMap } from './poseGeometry.ts';
import { BACKGROUND_DISTANCE } from './recover.ts';
import { resizeRgba } from './resample.ts';
import type { AnatomicalHint } from './slotLabels.ts';

/** A part grows outward by at most this share of its own size (√(width·height)), unless the user asks for another. */
export const GROWTH_LIMIT = 0.35;
/** Without a pose image every part that can be widened grows by this share all round, unless the user asks for another: 0.35 makes a robe much too fat. */
export const EVEN_GROWTH = 0.15;
/** The shares the user may ask for. */
export const GROWTH_RANGE: [number, number] = [0.01, 1];
/** A share the user typed, within GROWTH_RANGE and in whole per cent. */
export const clampGrowth = (share: number): number => Math.round(Math.min(GROWTH_RANGE[1], Math.max(GROWTH_RANGE[0], Number.isFinite(share) ? share : GROWTH_LIMIT)) * 100) / 100;
/** Differences up to about twice this share of the character's height are drawing error. */
const NOISE = 0.0035;
/** Growth smaller than this share of the part is left out. */
const MIN_GROWTH = 0.03;
/** How much smaller or larger than the template the pose image's character may be drawn. */
const SCALES: [number, number] = [0.55, 1.95];
/** The pose image must cover this much of the template's character, or the two do not match. */
export const MIN_MATCH = 0.7;

/** More new area than this share of the template's character is no wider outfit: the picture has a frame, or someone else stands there. */
const MAX_OUTSIDE = 1.2;
/** A pose image whose sides are off by more than this is not the template's picture frame. */
const MAX_ASPECT_ERROR = 0.02;

/** Pictures for the parts sheet have this many pixels per part pixel: about the pose image's own detail. */
const DETAIL = 3;
/** Darker than this is a drawn line. */
const LINE = 70;
/** A head of which less than this share is found on the pose image is left as the template has it. */
const MIN_HEAD = 0.3;
/** Nor one of which more than this is hidden behind a hand, a shoulder or a weapon. */
const MAX_HIDDEN = 0.1;
/** Nor one whose edge runs through plain colour over more than this share: it was torn off there, not outlined. */
const MAX_TORN = 0.12;

export type GrowthReason = 'ok' | 'none-needed' | 'pose-mismatch';
/** Guide pixels → pose image pixels, and how much of the template's character the pose image then covers. */
export type Alignment = { scale: number; dx: number; dy: number; matched: number; toPose: (x: number, y: number) => [number, number] };

const inverse = (mask: Mask): Mask => ({ ...mask, bits: mask.bits.map((bit) => (bit ? 0 : 1)) });
const maskOf = (width: number, height: number, test: (index: number) => boolean): Mask => {
  const bits = new Uint8Array(width * height);
  for (let index = 0; index < bits.length; index += 1) if (test(index)) bits[index] = 1;
  return { width, height, bits };
};

function hueSaturation(r: number, g: number, b: number): [hue: number, saturation: number] {
  const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
  if (!delta) return [0, 0];
  return [60 * (max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4), delta / max];
}

/**
 * The character of the pose image: everything visibly different from its plain background (taken from the picture's
 * rim). The background's own hue, darker or lighter, is background too: a shadow on the ground, a vignette. That hue
 * was chosen because neither the template nor the new character uses much of it. What is enclosed by the character (an
 * eye, a jewel) is background only when it is plainly that: the same flat colour.
 */
function silhouette(pose: RgbaImage): Mask & { background: [number, number, number] } {
  const { width, height, rgba } = pose, rim: number[] = [];
  for (let x = 0; x < width; x += 2) for (const y of [0, 1, height - 2, height - 1]) rim.push((y * width + x) * 4);
  for (let y = 0; y < height; y += 2) for (const x of [0, 1, width - 2, width - 1]) rim.push((y * width + x) * 4);
  let transparentRim = 0;
  for (const index of rim) if (rgba[index + 3] <= 128) transparentRim += 1;
  if (transparentRim * 2 >= rim.length) {
    return { ...maskOf(width, height, (index) => rgba[index * 4 + 3] > 128), background: [0, 0, 0] };
  }
  const background = [0, 1, 2].map((channel) => rim.map((index) => rgba[index + channel]).sort((a, b) => a - b)[rim.length >> 1]) as [number, number, number];
  const [hue, saturation] = hueSaturation(...background);
  const shaded = (at: number) => {
    if (saturation < 0.4 || Math.max(rgba[at], rgba[at + 1], rgba[at + 2]) < 40) return false;
    const [h, s] = hueSaturation(rgba[at], rgba[at + 1], rgba[at + 2]), gap = Math.abs(h - hue);
    return s >= saturation * 0.6 && Math.min(gap, 360 - gap) <= 15;
  };
  const like = maskOf(width, height, (index) => rgba[index * 4 + 3] <= 128 || channelDistance(rgba, index * 4, background) <= BACKGROUND_DISTANCE || shaded(index * 4));
  const seen = new Uint8Array(width * height), open = new Uint8Array(width * height);
  for (let start = 0; start < seen.length; start += 1) {
    if (!like.bits[start] || seen[start]) continue;
    const piece = [start]; seen[start] = 1; let onRim = false, flat = 0;
    for (let head = 0; head < piece.length; head += 1) {
      const at = piece[head], x = at % width, y = (at - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) onRim = true;
      if (channelDistance(rgba, at * 4, background) <= FLAT_DISTANCE) flat += 1;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) if (next >= 0 && like.bits[next] && !seen[next]) { seen[next] = 1; piece.push(next); }
    }
    if (onRim || flat > piece.length * FLAT_SHARE) for (const at of piece) open[at] = 1;
  }
  return { ...maskOf(width, height, (index) => !open[index]), background };
}

/**
 * The pose image's colours without its anti-aliased rim (which carries the background): pixels less than `rim`
 * inside the outline, or past it, take the colour of the nearest pixel further in.
 */
export function cleanColours(pose: RgbaImage, character: Mask, rim: number): RgbaImage {
  const { width, height } = pose, depth = distanceFrom(inverse(character)), out = createImage(width, height), queue: number[] = [];
  for (let index = 0; index < depth.length; index += 1) if (depth[index] >= rim) { out.rgba.set(pose.rgba.subarray(index * 4, index * 4 + 3), index * 4); out.rgba[index * 4 + 3] = 255; queue.push(index); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width, y = (at - x) / width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
      if (next < 0 || out.rgba[next * 4 + 3]) continue;
      out.rgba.copyWithin(next * 4, at * 4, at * 4 + 4); queue.push(next);
    }
  }
  return out;
}

function boxOf({ width, bits }: Mask): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let at = 0; at < bits.length; at += 1) if (bits[at]) { const x = at % width, y = (at - x) / width; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

/**
 * Lays the template's character over the pose image's: finds the scale and shift that jointly maximize
 * symmetric silhouette IoU and minimize clipped contour-to-rim distance. Including symmetric IoU prevents
 * scale-collapse (shrinking into a wider costume or sliding sideways onto interior folds) and eliminates
 * sensitivity to 1-pixel rasterization differences while keeping crisp edge alignment.
 */
export function alignPose(character: Mask, pose: Mask): Alignment {
  const { width, height, bits } = character;
  const box = boxOf(character), poseBox = boxOf(pose);
  const cx = box ? (box.minX + box.maxX + 1) / 2 : 0, cy = box ? (box.minY + box.maxY + 1) / 2 : 0;
  const make = (scale: number, dx: number, dy: number): Alignment => ({ scale, dx, dy, matched: 0, toPose: (x, y) => [(x - cx) * scale + cx + dx, (y - cy) * scale + cy + dy] });
  if (!box || !poseBox) return make(1, 0, 0);
  let poseArea = 0;
  for (let at = 0; at < pose.bits.length; at += 1) if (pose.bits[at]) poseArea += 1;
  if (!poseArea) return make(1, 0, 0);

  const boxW = box.maxX - box.minX + 1, boxH = box.maxY - box.minY + 1;
  const stride = Math.max(2, Math.round(Math.sqrt((boxW * boxH) / 600)));
  const contour: Array<[number, number]> = [];
  const interior: Array<[number, number]> = [];
  let charArea = 0;
  for (let y = box.minY; y <= box.maxY; y += 1) {
    const row = y * width;
    const onSampleY = (y - box.minY) % stride === 0;
    for (let x = box.minX; x <= box.maxX; x += 1) {
      const at = row + x;
      if (!bits[at]) continue;
      charArea += 1;
      if (onSampleY && (x - box.minX) % stride === 0) interior.push([x + 0.5, y + 0.5]);
      if (!x || !y || x + 1 === width || y + 1 === height || !bits[at - 1] || !bits[at + 1] || !bits[at - width] || !bits[at + width]) {
        contour.push([x + 0.5, y + 0.5]);
      }
    }
  }
  if (!interior.length) interior.push(...contour);
  const rim = maskOf(width, height, (at) => {
    if (!pose.bits[at]) return false;
    const x = at % width, y = (at - x) / width;
    return !x || !y || x + 1 === width || y + 1 === height || !pose.bits[at - 1] || !pose.bits[at + 1] || !pose.bits[at - width] || !pose.bits[at + width];
  });
  const toRim = distanceFrom(rim), tall = boxH, cut = Math.max(6, tall * 0.02);
  const every = Math.max(1, Math.floor(contour.length / 700)), samples = contour.filter((_, index) => index % every === 0);
  const sampleWeight = interior.length ? charArea / interior.length : 0;
  const cost = (scale: number, dx: number, dy: number) => {
    if (scale < SCALES[0] || scale > SCALES[1]) return Infinity;
    let rimSum = 0;
    for (const [x, y] of samples) {
      const px = Math.floor((x - cx) * scale + cx + dx), py = Math.floor((y - cy) * scale + cy + dy);
      rimSum += px < 0 || py < 0 || px >= width || py >= height ? cut : Math.min(cut, toRim[py * width + px]);
    }
    const rimNorm = samples.length ? rimSum / (samples.length * cut) : 1;
    let inside = 0;
    for (const [x, y] of interior) {
      const px = Math.floor((x - cx) * scale + cx + dx), py = Math.floor((y - cy) * scale + cy + dy);
      if (px >= 0 && py >= 0 && px < width && py < height && pose.bits[py * width + px]) inside += 1;
    }
    const s2 = scale * scale;
    const mappedArea = charArea * s2;
    const interArea = Math.min(poseArea, mappedArea, inside * sampleWeight * s2);
    const unionArea = mappedArea + poseArea - interArea;
    const iou = unionArea > 0 ? Math.min(1, interArea / unionArea) : 0;
    return 0.45 * rimNorm + 0.55 * (1 - iou);
  };
  const starts: Array<{ scale: number; dx: number; dy: number; cost: number }> = [];
  const pushStart = (scale: number, dx: number, dy: number) => {
    const value = cost(scale, dx, dy);
    if (!Number.isFinite(value)) return;
    if (starts.length < 16 || value < starts.at(-1)!.cost) {
      starts.push({ scale, dx, dy, cost: value });
      starts.sort((a, b) => a.cost - b.cost);
      if (starts.length > 16) starts.pop();
    }
  };
  // Always seed identity, feet-anchored height scale, and center-anchored height scale alongside the coarse grid.
  const reach = Math.ceil(tall * 0.08 / 8) * 8;
  const middle: [number, number] = [(poseBox.minX + poseBox.maxX + 1) / 2 - cx, (poseBox.minY + poseBox.maxY + 1) / 2 - cy];
  const poseTall = poseBox.maxY - poseBox.minY + 1;
  const hScale = Math.max(SCALES[0], Math.min(SCALES[1], poseTall / tall));
  const feetDy = poseBox.maxY - ((box.maxY - cy) * hScale + cy);
  pushStart(1, 0, 0);
  pushStart(hScale, middle[0], feetDy);
  pushStart(hScale, middle[0], middle[1]);
  if (hScale > 1.32 || hScale < 0.72) {
    for (const sSeed of [
      Math.max(SCALES[0], hScale * 0.90),
      Math.max(SCALES[0], hScale * 0.96),
      hScale,
      Math.min(SCALES[1], hScale * 1.05),
      Math.min(SCALES[1], hScale * 1.12),
    ]) {
      const fDy = poseBox.maxY - ((box.maxY - cy) * sSeed + cy);
      for (let oy = -reach; oy <= reach; oy += 16) for (let ox = -reach; ox <= reach; ox += 16) {
        pushStart(sSeed, middle[0] + ox, fDy + oy);
        pushStart(sSeed, middle[0] + ox, middle[1] + oy);
      }
    }
  }
  for (const [startX, startY] of [[0, 0], middle]) for (let scale = 0.7; scale <= 1.301; scale += 0.04) for (let oy = -reach; oy <= reach; oy += 8) for (let ox = -reach; ox <= reach; ox += 8) {
    pushStart(scale, startX + ox, startY + oy);
  }
  let best = { scale: 1, dx: 0, dy: 0, cost: cost(1, 0, 0) };
  for (const start of starts) {
    let here = { ...start };
    for (const [move, grow] of [[4, 0.008], [2, 0.004], [1, 0.002], [0.5, 0.001]]) for (let changed = true; changed;) {
      changed = false;
      for (const [dx, dy, scale] of [[move, 0, 0], [-move, 0, 0], [0, move, 0], [0, -move, 0], [0, 0, grow], [0, 0, -grow]]) {
        const value = cost(here.scale + scale, here.dx + dx, here.dy + dy);
        if (value < here.cost - 1e-6) { here = { scale: here.scale + scale, dx: here.dx + dx, dy: here.dy + dy, cost: value }; changed = true; }
      }
    }
    if (here.cost < best.cost) best = here;
  }
  const alignment = make(best.scale, best.dx, best.dy);
  let inside = 0, all = 0;
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) if (bits[y * width + x]) {
    const [px, py] = alignment.toPose(x + 0.5, y + 0.5).map(Math.floor);
    all += 1; if (px >= 0 && py >= 0 && px < width && py < height && pose.bits[py * width + px]) inside += 1;
  }
  return { ...alignment, matched: all ? inside / all : 0 };
}

/** The pixels of `found` that are part of something thicker than 2·radius. */
function withoutSlivers(found: Mask, radius: number): Mask {
  const depth = distanceFrom(inverse(found)), core = maskOf(found.width, found.height, (at) => depth[at] > radius), near = distanceFrom(core);
  return maskOf(found.width, found.height, (at) => found.bits[at] === 1 && near[at] <= radius + 1.5);
}

/** Spreads the slot numbers along the template's outline into the area outside it: every pixel goes to the nearest part (`skipped` slots take none). */
export function shareOut(outside: Mask, solid: Mask, slotAt: Uint16Array, skipped: Set<number>): Uint16Array {
  const { width, height } = outside, owner = new Uint16Array(outside.bits.length);
  // Breadth first along the 8 neighbours, side steps before diagonal ones, is near enough to a true distance here.
  let frontier: number[] = [];
  const claim = (at: number, slot: number, next: number[]) => { if (outside.bits[at] && !owner[at] && slot) { owner[at] = slot; next.push(at); } };
  const spread = (from: number[], value: (at: number) => number, next: number[]) => {
    for (const diagonal of [false, true]) for (const at of from) {
      const x = at % width, y = (at - x) / width, slot = value(at);
      for (const [ox, oy] of diagonal ? [[1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + ox, ny = y + oy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) claim(ny * width + nx, slot, next);
      }
    }
  };
  const edge: number[] = [];
  for (let at = 0; at < solid.bits.length; at += 1) if (solid.bits[at] && !skipped.has(slotAt[at])) edge.push(at);
  spread(edge, (at) => slotAt[at], frontier);
  while (frontier.length) { const next: number[] = []; spread(frontier, (at) => owner[at], next); frontier = next; }
  return owner;
}

/** One part's picture with the area the pose image adds (at most `share` of its size outward), or null when that is nothing to speak of. */
function widenPicture(original: RgbaImage, maps: PoseMap[], owner: Uint16Array, guideWidth: number, guideHeight: number, onFront: (map: PoseMap, x: number, y: number) => boolean, colourAt: (x: number, y: number) => ArrayLike<number>, share: number): WidenedPart | null {
  const limit = share * Math.sqrt(original.width * original.height), pad = Math.ceil(limit) + 3;
  const width = original.width + 2 * pad, height = original.height + 2 * pad;
  const alphaAt = (at: number) => { const x = at % width - pad, y = Math.floor(at / width) - pad; return x >= 0 && y >= 0 && x < original.width && y < original.height ? original.rgba[(y * original.width + x) * 4 + 3] : 0; };
  const solid = maskOf(width, height, (at) => alphaAt(at) >= 128), away = distanceFrom(solid);
  const colours = new Uint8Array(width * height * 3), added = new Uint8Array(width * height);
  const look = (at: number, map: PoseMap) => map.toGuide(at % width - pad + 0.5, Math.floor(at / width) - pad + 0.5);
  for (let at = 0; at < added.length; at += 1) {
    if (solid.bits[at] || away[at] > limit) continue;
    for (const map of maps) {
      const [gx, gy] = look(at, map), x = Math.floor(gx), y = Math.floor(gy);
      if (x < 0 || y < 0 || x >= guideWidth || y >= guideHeight || owner[y * guideWidth + x] !== map.slot + 1) continue;
      added[at] = 1; colours.set([...Array.from(colourAt(gx, gy)).slice(0, 3)], at * 3);
      break;
    }
  }
  // The seam: soft pixels between the part's solid edge and the new area are filled too.
  const toAdded = distanceFrom({ width, height, bits: added });
  for (let at = 0; at < added.length; at += 1) {
    if (added[at] || solid.bits[at] || toAdded[at] > 3 || away[at] > 3) continue;
    added[at] = 2; colours.set([...Array.from(colourAt(...look(at, maps[0]))).slice(0, 3)], at * 3);
  }
  // Only what hangs together with the part itself.
  const kept = new Uint8Array(added.length), queue: number[] = [];
  for (let at = 0; at < added.length; at += 1) if (added[at] && away[at] < 2) { kept[at] = 1; queue.push(at); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    for (const next of [at - 1, at + 1, at - width, at + width]) if (added[next] && !kept[next]) { kept[next] = 1; queue.push(next); }
  }
  // Torn little edges come from comparing two drawings pixel by pixel, and the model would copy them: round them off.
  for (let round = 0; round < 2; round += 1) {
    const before = kept.slice(), filled = (at: number) => before[at] || solid.bits[at];
    for (let y = 2; y < height - 2; y += 1) for (let x = 2; x < width - 2; x += 1) {
      const at = y * width + x;
      if (solid.bits[at] || away[at] > limit || (!before[at] && toAdded[at] > 3)) continue;
      let around = 0;
      for (let sy = -2; sy <= 2; sy += 1) for (let sx = -2; sx <= 2; sx += 1) if (filled(at + sy * width + sx)) around += 1;
      kept[at] = around >= 13 ? 1 : 0;
      if (kept[at] && !added[at]) { added[at] = 2; colours.set([...Array.from(colourAt(...look(at, maps[0]))).slice(0, 3)], at * 3); }
    }
  }
  let grown = 0, part = 0, furthest = 0;
  for (let at = 0; at < kept.length; at += 1) { if (solid.bits[at]) part += 1; if (kept[at] && added[at] === 1) { grown += 1; furthest = Math.max(furthest, away[at]); } }
  if (grown < part * MIN_GROWTH || furthest < 3) return null;
  let minX = pad, minY = pad, maxX = pad + original.width - 1, maxY = pad + original.height - 1;
  for (let at = 0; at < kept.length; at += 1) if (kept[at]) { const x = at % width, y = Math.floor(at / width); minX = Math.min(minX, x - 1); maxX = Math.max(maxX, x + 1); minY = Math.min(minY, y - 1); maxY = Math.max(maxY, y + 1); }
  const image = createImage(maxX - minX + 1, maxY - minY + 1);
  const full = (at: number) => kept[at] || solid.bits[at];
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    const at = (y + minY) * width + x + minX, to = (y * image.width + x) * 4;
    const ox = x + minX - pad, oy = y + minY - pad, inside = ox >= 0 && oy >= 0 && ox < original.width && oy < original.height;
    const from = inside ? (oy * original.width + ox) * 4 : -1, over = inside ? original.rgba[from + 3] / 255 : 0;
    if (over === 1 || !kept[at]) { if (inside) image.rgba.set(original.rgba.subarray(from, from + 4), to); continue; }
    // Soft outer rim: the share of the 3 × 3 pixels around that are filled.
    let filled = 0;
    for (let sy = -1; sy <= 1; sy += 1) for (let sx = -1; sx <= 1; sx += 1) if (full(at + sy * width + sx)) filled += 1;
    const under = filled / 9, alpha = over + under * (1 - over);
    for (let channel = 0; channel < 3; channel += 1) image.rgba[to + channel] = Math.round(((inside ? original.rgba[from + channel] : 0) * over + colours[at * 3 + channel] * under * (1 - over)) / alpha);
    image.rgba[to + 3] = Math.round(alpha * 255);
  }
  const placement: PartPlacement = { width: image.width, height: image.height, offsetX: minX - pad, offsetY: minY - pad };
  const here = (x: number, y: number) => (y + minY) * width + x + minX;
  return { image, placement, picture: detailed(original, placement, maps, (x, y) => full(here(x, y)) > 0, (x, y) => kept[here(x, y)] > 0, onFront, colourAt) };
}

/**
 * A widened part for the parts sheet, DETAIL times finer: the original with the new cloth in the pose image's own
 * detail and with clean edges. Right next to the new cloth the original's dark outline is painted over too where the
 * pose image shows this part, so that one garment is seen, not a patch sewn on.
 */
function detailed(original: RgbaImage, placement: PartPlacement, maps: PoseMap[], filled: (x: number, y: number) => boolean, isNew: (x: number, y: number) => boolean, onFront: (map: PoseMap, x: number, y: number) => boolean, colourAt: (x: number, y: number) => ArrayLike<number>): RgbaImage {
  const { width, height } = placement, base = resizeRgba(layInto(original, placement), width * DETAIL, height * DETAIL), out = createImage(base.width, base.height);
  const nearNew = distanceFrom(maskOf(width, height, (at) => isNew(at % width, Math.floor(at / width))));
  const inside = (x: number, y: number) => (x >= 0 && y >= 0 && x < width && y < height && filled(x, y) ? 1 : 0);
  for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
    const at = (y * out.width + x) * 4, px = Math.floor(x / DETAIL), py = Math.floor(y / DETAIL), near = nearNew[py * width + px];
    if (near > 3) { out.rgba.set(base.rgba.subarray(at, at + 4), at); continue; }
    // The filled area, smoothly between the part's pixels.
    const fx = (x + 0.5) / DETAIL - 0.5, fy = (y + 0.5) / DETAIL - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const share = (inside(ix, iy) * (1 - tx) + inside(ix + 1, iy) * tx) * (1 - ty) + (inside(ix, iy + 1) * (1 - tx) + inside(ix + 1, iy + 1) * tx) * ty;
    const under = Math.max(0, Math.min(1, (share - 0.5) * DETAIL + 0.5));
    const u = (x + 0.5) / DETAIL + placement.offsetX, v = (y + 0.5) / DETAIL + placement.offsetY;
    const map = maps.find((candidate) => onFront(candidate, ...candidate.toGuide(u, v))) ?? maps[0], guide = map.toGuide(u, v);
    const repaint = near <= 2.5 && onFront(map, ...guide), over = repaint ? 0 : base.rgba[at + 3] / 255, alpha = over + Math.max(under, repaint ? base.rgba[at + 3] / 255 : 0) * (1 - over);
    if (alpha <= 0) continue;
    const colour = colourAt(...guide);
    for (let channel = 0; channel < 3; channel += 1) out.rgba[at + channel] = Math.round((base.rgba[at + channel] * over + colour[channel] * (alpha - over)) / alpha);
    out.rgba[at + 3] = Math.round(alpha * 255);
  }
  return out;
}

/** Keeps the largest piece and what stands right next to it (a strand cut off by a thin line); an effect or a hand further off goes. */
function keepTogether(picture: RgbaImage): void {
  const whole = picture.rgba.slice();
  dropSpecks(picture, false, 1);
  const main = maskOf(picture.width, picture.height, (at) => picture.rgba[at * 4 + 3] > 0), near = distanceFrom(main), label = new Uint8Array(main.bits.length);
  for (let start = 0; start < label.length; start += 1) {
    if (label[start] || main.bits[start] || !whole[start * 4 + 3]) continue;
    const piece = [start]; label[start] = 1; let gap = Infinity;
    for (let head = 0; head < piece.length; head += 1) {
      const at = piece[head], x = at % picture.width; gap = Math.min(gap, near[at]);
      for (const next of [x ? at - 1 : -1, x + 1 < picture.width ? at + 1 : -1, at - picture.width, at + picture.width]) if (next >= 0 && next < label.length && !label[next] && !main.bits[next] && whole[next * 4 + 3]) { label[next] = 1; piece.push(next); }
    }
    if (gap <= 2 * DETAIL && piece.length >= 4 * DETAIL * DETAIL) for (const at of piece) picture.rgba[at * 4 + 3] = whole[at * 4 + 3];
  }
}

/**
 * A head as the pose image shows it, cut out along the new character's own outline and laid where the template's head
 * is: what the template's head covered, the hair and ornaments standing out of it, and a chin or cheek reaching past
 * it. Null when it is not found there, is hidden too much, or could only be torn off: then the sheet shows the template's
 * head and the words have to do.
 */
function headFromPose(
  original: RgbaImage,
  map: PoseMap,
  drawn: Mask,
  owner: Uint16Array,
  slotAt: Uint16Array,
  ownSlots: Set<number>,
  ornaments: Set<number>,
  toPose: Alignment['toPose'],
  colours: RgbaImage,
  limits?: { maxHidden?: number; maxTorn?: number },
): RgbaImage | null {
  const maxHidden = limits?.maxHidden ?? MAX_HIDDEN;
  const maxTorn = limits?.maxTorn ?? MAX_TORN;
  const placement = headPlacement(original), laid = layInto(original, placement), { width, height } = drawn, mine = map.slot + 1;
  const w = placement.width * DETAIL, h = placement.height * DETAIL, size = w * h, reach = 0.25 * Math.max(original.width, original.height) * DETAIL;
  // Everything the pose image shows in the head's box, at DETAIL; `state` 1 = the head, 2 = the rest of the character, 3 = head hidden by something in front.
  const rgb = new Uint8Array(size * 3), state = new Uint8Array(size);
  let wanted = 0, hidden = 0, found = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const at = y * w + x, onHead = laid.rgba[(Math.floor(y / DETAIL) * laid.width + Math.floor(x / DETAIL)) * 4 + 3] > 128;
    if (onHead) wanted += 1;
    const [gx, gy] = map.toGuide((x + 0.5) / DETAIL + placement.offsetX, (y + 0.5) / DETAIL + placement.offsetY), ix = Math.floor(gx), iy = Math.floor(gy);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
    const front = slotAt[iy * width + ix], [px, py] = toPose(gx, gy).map(Math.floor);
    const there = px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px] === 1;
    if (there) rgb.set(colours.rgba.subarray((py * width + px) * 4, (py * width + px) * 4 + 3), at * 3);
    if (there && (front === mine || owner[iy * width + ix] === mine || (onHead && ownSlots.has(front)))) { state[at] = 1; found += 1; }
    else if (onHead && front && front !== mine && !ownSlots.has(front)) { state[at] = 3; if (!ornaments.has(front)) hidden += 1; }
    else if (there) state[at] = 2;
  }
  if (found < MIN_HEAD * wanted || hidden > maxHidden * wanted) return null;
  // On through plain colour: the drawing's dark lines say where the chin ends, not the template's head.
  const light = (at: number) => 0.3 * rgb[at * 3] + 0.59 * rgb[at * 3 + 1] + 0.11 * rgb[at * 3 + 2];
  const smooth = (a: number, b: number) => light(a) >= LINE && light(b) >= LINE && Math.max(Math.abs(rgb[a * 3] - rgb[b * 3]), Math.abs(rgb[a * 3 + 1] - rgb[b * 3 + 1]), Math.abs(rgb[a * 3 + 2] - rgb[b * 3 + 2])) <= 16;
  const beside = (at: number) => { const x = at % w; return [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, at >= w ? at - w : -1, at + w < size ? at + w : -1]; };
  const away = distanceFrom({ width: w, height: h, bits: state.map((value) => (value === 1 ? 1 : 0)) }), queue: number[] = [];
  for (let at = 0; at < size; at += 1) if (state[at] === 1) queue.push(at);
  const ownPixels = queue.length;
  for (let head = 0; head < queue.length; head += 1) for (const next of beside(queue[head])) if (next >= 0 && state[next] === 2 && away[next] <= reach && smooth(queue[head], next)) { state[next] = 1; queue.push(next); }
  // The dark line around what was added belongs to it.
  for (let round = 0, from = ownPixels; round < 2 * DETAIL; round += 1) { const to = queue.length; for (; from < to; from += 1) for (const next of beside(queue[from])) if (next >= 0 && state[next] === 2 && light(next) < LINE) { state[next] = 1; queue.push(next); } }
  let edge = 0, torn = 0;
  for (let at = 0; at < size; at += 1) if (state[at] === 1) {
    let open = false, ripped = false;
    for (const next of beside(at)) if (next < 0 || state[next] !== 1) { open = true; if (next >= 0 && state[next] === 2 && smooth(at, next)) ripped = true; }
    if (open) edge += 1; if (ripped) torn += 1;
  }
  if (torn > maxTorn * edge) return null;
  const picture = createImage(w, h);
  for (const at of queue) { picture.rgba.set(rgb.subarray(at * 3, at * 3 + 3), at * 4); picture.rgba[at * 4 + 3] = 255; }
  for (let head = 0; head < queue.length; head += 1) for (const next of beside(queue[head])) if (next >= 0 && state[next] === 3) { state[next] = 1; picture.rgba.copyWithin(next * 4, queue[head] * 4, queue[head] * 4 + 4); queue.push(next); }
  keepTogether(picture);
  return softRim(picture);
}

/** A soft rim, so the sheet shows a clean outline. */
export function softRim(picture: RgbaImage): RgbaImage {
  const { width: w, height: h } = picture;
  const solid = picture.rgba.slice(), alphaAt = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? solid[(y * w + x) * 4 + 3] : 0);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (alphaAt(x, y)) {
    let sum = 0; for (let sy = -1; sy <= 1; sy += 1) for (let sx = -1; sx <= 1; sx += 1) sum += alphaAt(x + sx, y + sy);
    picture.rgba[(y * w + x) * 4 + 3] = Math.round(sum / 9);
  }
  return picture;
}

/** The heads the frame shows, as its picture has them. */
export function headMarks(rules: TemplateRules, doc: SkelDoc, frame: PoseFrame, originals: Map<string, RgbaImage>): HeadGauge[] {
  return poseMaps(doc, frame, originals).filter((map) => isHead(rules, map.regionName)).flatMap(({ regionName, toGuide }) => {
    const gauge = headGauge(rules, doc, regionName, originals.get(regionName)!);
    if (!gauge) return [];
    const { eyes: [left, right], chin, skull } = gauge, at = toGuide(...chin), above = toGuide(chin[0], chin[1] - skull), size = Math.hypot(above[0] - at[0], above[1] - at[1]);
    return [{ eyes: [toGuide(...left), toGuide(...right)], chin: at, skull: size, radius: gauge.radius * size / skull, facing: gauge.facing }];
  });
}

type Drawn = { template: StaticTemplate; doc: SkelDoc; frame: PoseFrame; pose: RgbaImage; originals: Map<string, RgbaImage> };

const OPTIONAL_ALIGNMENT_APPENDAGE_RE = /(?:weiba|tail|wing|chibang|houbai|lingjian|piaodai|fuzhi|talisman|hudiejie|youerduo|zuoerduo)/iu;

function isOptionalAlignmentAppendage(template: StaticTemplate, regionName: string): boolean {
  const role = template.custom?.rigProfile?.partRoles?.[regionName]?.anatomyRole;
  if (role === 'tail' || role === 'wing' || role === 'cape' || role === 'ribbon' || role === 'ornament') return true;
  return OPTIONAL_ALIGNMENT_APPENDAGE_RE.test(regionName);
}

const STRICT_CORE_ANATOMY_ROLES = new Set<string>([
  'torso', 'pelvis', 'neck',
  'l_upper_arm', 'l_forearm', 'l_hand',
  'r_upper_arm', 'r_forearm', 'r_hand',
  'l_thigh', 'l_shin', 'l_foot',
  'r_thigh', 'r_shin', 'r_foot',
]);

/** The pose image laid over the template in its pose. */
export function lineUp({ template, doc, frame, pose: given, originals }: Drawn) {
  const { width, height } = frame.guide, sameShape = Math.abs(given.width / given.height * height / width - 1) <= MAX_ASPECT_ERROR;
  const pose = given.width === width && given.height === height ? given : resizeRgba(given, width, height);
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const maps = poseMaps(doc, frame, originals).filter((map) => lanes.get(map.regionName) === 'character');
  const characterSlots = new Set(maps.map((map) => map.slot + 1));
  const coreSlots = new Set(
    maps
      .filter((map) => !isOptionalAlignmentAppendage(template, map.regionName))
      .map((map) => map.slot + 1),
  );
  const strictCoreSlots = new Set(
    maps
      .filter((map) => {
        const role = template.custom?.rigProfile?.partRoles?.[map.regionName]?.anatomyRole;
        return Boolean(role && STRICT_CORE_ANATOMY_ROLES.has(role));
      })
      .map((map) => map.slot + 1),
  );
  const solid = maskOf(width, height, (at) => frame.guide.rgba[at * 4 + 3] >= 128);
  const character = maskOf(width, height, (at) => solid.bits[at] === 1 && characterSlots.has(frame.slotAt[at]));
  const coreCharacter = maskOf(width, height, (at) => solid.bits[at] === 1 && coreSlots.has(frame.slotAt[at]));
  const drawn = silhouette(pose);

  const charBox = boxOf(character);
  const coreBox = boxOf(coreCharacter);
  const poseBox = boxOf(drawn);
  let charPx = 0, corePx = 0;
  for (let i = 0; i < character.bits.length; i += 1) {
    if (character.bits[i]) charPx += 1;
    if (coreCharacter.bits[i]) corePx += 1;
  }
  const hasDistinctCore = Boolean(
    charBox && coreBox && corePx >= Math.max(120, charPx * 0.25)
    && (
      charPx - corePx >= charPx * 0.12
      || (charBox.maxX - charBox.minX) - (coreBox.maxX - coreBox.minX) >= (charBox.maxX - charBox.minX + 1) * 0.16
    ),
  );
  const alignRefMask = hasDistinctCore ? coreCharacter : character;
  const alignRefBox = hasDistinctCore ? coreBox! : charBox;

  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  const body = maskOf(width, height, (at) => alignRefMask.bits[at] === 1 && !onHead.has(frame.slotAt[at] - 1));
  const fullBody = hasDistinctCore
    ? maskOf(width, height, (at) => character.bits[at] === 1 && !onHead.has(frame.slotAt[at] - 1))
    : body;
  const strictBody = strictCoreSlots.size >= 3
    ? maskOf(width, height, (at) => solid.bits[at] === 1 && strictCoreSlots.has(frame.slotAt[at]))
    : null;

  const whole = alignPose(character, drawn);
  const footed = (alignment: Alignment) => {
    const a = alignRefBox, b = poseBox;
    return a && b ? Math.abs(alignment.toPose(0, a.maxY)[1] - b.maxY) / (b.maxY - b.minY + 1) : 0;
  };
  const topUncovered = (alignment: Alignment) => {
    const a = alignRefBox, b = poseBox;
    if (!a || !b) return 0;
    const poseH = Math.max(1, b.maxY - b.minY + 1);
    return Math.max(0, alignment.toPose(0, a.minY)[1] - b.minY) / poseH;
  };
  const topOverflow = (alignment: Alignment) => {
    const a = alignRefBox, b = poseBox;
    if (!a || !b) return 0;
    const poseH = Math.max(1, b.maxY - b.minY + 1);
    return Math.max(0, b.minY - alignment.toPose(0, a.minY)[1]) / poseH;
  };
  // Whether the two match is for the core anatomical body (excluding optional tails/wings/wide outer skirts) to say.
  const matching = (alignment: Alignment): Alignment => {
    let inside = 0, all = 0;
    for (let at = 0; at < body.bits.length; at += 3) if (body.bits[at]) {
      const [x, y] = alignment.toPose(at % width + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
      all += 1;
      if (x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x]) inside += 1;
    }
    const coreMatched = all ? inside / all : alignment.matched;
    let bestMatched = coreMatched;
    if (hasDistinctCore) {
      let fInside = 0, fAll = 0;
      for (let at = 0; at < fullBody.bits.length; at += 3) if (fullBody.bits[at]) {
        const [x, y] = alignment.toPose(at % width + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
        fAll += 1;
        if (x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x]) fInside += 1;
      }
      if (fAll) bestMatched = Math.max(bestMatched, fInside / fAll);
    }
    if (strictBody && coreMatched >= 0.45) {
      let sInside = 0, sAll = 0;
      for (let at = 0; at < strictBody.bits.length; at += 3) if (strictBody.bits[at]) {
        const [x, y] = alignment.toPose(at % width + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
        sAll += 1;
        if (x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x]) sInside += 1;
      }
      if (sAll >= 80) bestMatched = Math.max(bestMatched, (sInside / sAll) * 0.96);
    }
    return { ...alignment, matched: bestMatched };
  };

  // Back views have no bare front face: never run bare-skin face detection on a back view (blonde back hair would false-trigger!).
  const activeHeadRegions = maps.filter((m) => isHead(template, m.regionName)).map((m) => m.regionName);
  const isBackViewFrame = activeHeadRegions.length > 0 && activeHeadRegions.every((r) => (
    template.custom?.rigProfile?.partRoles?.[r]?.view === 'back' || /^(?:b|bk|bei)_/iu.test(r)
  ));
  const [mark] = isBackViewFrame ? [] : headMarks(template, doc, frame, originals);
  const poseH = poseBox ? Math.max(1, poseBox.maxY - poseBox.minY + 1) : height;
  // Detect the real face on front/side pose images using a scale-invariant skull estimate (`~0.095 * poseH`)
  // and reject implausible chin positions outside the anatomical [24%, 62%] vertical face band.
  const rawPoseHeadCut = !isBackViewFrame && poseBox && mark
    ? (
      cutHeadOff(pose, drawn, {
        left: poseBox.minX,
        right: poseBox.maxX + 1,
        top: poseBox.minY,
        bottom: poseBox.minY + 0.62 * poseH,
        skull: Math.max(16, 0.095 * poseH),
      })
      ?? cutHeadOff(pose, drawn, {
        left: poseBox.minX,
        right: poseBox.maxX + 1,
        top: poseBox.minY,
        bottom: poseBox.minY + 0.62 * poseH,
        skull: Math.max(14, 0.6 * mark.skull),
      })
    )
    : null;
  const poseHeadCut = rawPoseHeadCut && poseBox
    && rawPoseHeadCut.chin[1] >= poseBox.minY + 0.24 * poseH
    && rawPoseHeadCut.chin[1] <= poseBox.minY + 0.62 * poseH
    ? rawPoseHeadCut
    : null;
  const chinErrOf = (al: Alignment): number => {
    if (!mark || !poseHeadCut) return 0;
    const [px, py] = al.toPose(...mark.chin);
    return Math.hypot(px - poseHeadCut.chin[0], py - poseHeadCut.chin[1]) / poseH;
  };

  const candidates: Alignment[] = [matching(whole)];
  const needsExtraAlign = hasDistinctCore
    || footed(whole) > FEET_OFF
    || topUncovered(whole) > 0.16
    || topOverflow(whole) > 0.16
    || candidates[0].matched < MIN_MATCH
    || (poseHeadCut !== null && chinErrOf(whole) > 0.10);

  if (needsExtraAlign) {
    if (hasDistinctCore) {
      candidates.push(matching(alignPose(coreCharacter, drawn)));
    }
    if (poseBox) {
      const poseBodyMask = poseHeadCut
        ? maskOf(width, height, (at) => drawn.bits[at] === 1 && !poseHeadCut.bits[at])
        : (() => {
          const refChinFrac = alignRefBox && mark
            ? Math.max(0.24, Math.min(0.62, (mark.chin[1] - alignRefBox.minY) / Math.max(1, alignRefBox.maxY - alignRefBox.minY + 1)))
            : 0.42;
          const neckY = poseBox.minY + refChinFrac * poseH;
          return maskOf(width, height, (at) => drawn.bits[at] === 1 && Math.floor(at / width) >= neckY);
        })();
      const bodies = alignPose(body, poseBodyMask);
      if (bodies.matched >= 0.45) candidates.push(matching(bodies));
    }
    // Chin-to-feet anatomical landmark alignment when both template head mark & pose face are present:
    // immune to giant tails/wings/wide skirts collapsing the template onto the lower torso!
    if (poseHeadCut && mark && alignRefBox && poseBox) {
      const strictBox = strictBody ? boxOf(strictBody) : null;
      const guideFootRefY = strictBox && strictBox.maxY > mark.chin[1] + 24
        ? Math.max(strictBox.maxY, alignRefBox.maxY - 6)
        : alignRefBox.maxY;
      const guideBodySpan = guideFootRefY - mark.chin[1];
      const poseBodySpan = poseBox.maxY - poseHeadCut.chin[1];
      if (guideBodySpan >= 24 && poseBodySpan >= 24) {
        const lmScale0 = Math.max(SCALES[0], Math.min(SCALES[1], poseBodySpan / guideBodySpan));
        const rcx = (alignRefBox.minX + alignRefBox.maxX + 1) / 2;
        const rcy = (alignRefBox.minY + alignRefBox.maxY + 1) / 2;
        const makeLm = (s: number, dx: number, dy: number): Alignment => ({
          scale: s,
          dx,
          dy,
          matched: 0,
          toPose: (x, y) => [(x - rcx) * s + rcx + dx, (y - rcy) * s + rcy + dy],
        });
        const baseDx = poseHeadCut.chin[0] - ((mark.chin[0] - rcx) * lmScale0 + rcx);
        const baseDy = poseHeadCut.chin[1] - ((mark.chin[1] - rcy) * lmScale0 + rcy);
        const refSamples: Array<[number, number]> = [];
        for (let y = alignRefBox.minY; y <= alignRefBox.maxY; y += 4) {
          const row = y * width;
          for (let x = alignRefBox.minX; x <= alignRefBox.maxX; x += 4) {
            if (alignRefMask.bits[row + x]) refSamples.push([x + 0.5, y + 0.5]);
          }
        }
        let poseSampleArea = 0;
        for (let y = 0; y < height; y += 4) {
          const row = y * width;
          for (let x = 0; x < width; x += 4) if (drawn.bits[row + x]) poseSampleArea += 1;
        }
        const scoreLm = (al: Alignment): number => {
          let hit = 0;
          for (const [gx, gy] of refSamples) {
            const [px, py] = al.toPose(gx, gy).map(Math.floor);
            if (px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px]) hit += 1;
          }
          const s2 = al.scale * al.scale;
          const mappedArea = refSamples.length * s2;
          const inter = Math.min(poseSampleArea, mappedArea, hit * s2);
          const union = mappedArea + poseSampleArea - inter;
          const iou = union > 0 ? inter / union : 0;
          const cErr = chinErrOf(al);
          const fErr = footed(al);
          const tOver = topOverflow(al);
          const footOver = Math.max(0, al.toPose(0, guideFootRefY)[1] - poseBox.maxY) / poseH;
          const scaleDrift = Math.abs(al.scale / lmScale0 - 1);
          return iou - 1.6 * cErr - 1.6 * fErr - 2.0 * tOver - 3.2 * footOver - 0.8 * scaleDrift;
        };
        let bestLm = makeLm(lmScale0, baseDx, baseDy);
        let bestLmScore = scoreLm(bestLm);
        for (const sm of [0.92, 0.96, 0.98, 1.0, 1.02, 1.05]) {
          const s = Math.max(SCALES[0], Math.min(SCALES[1], lmScale0 * sm));
          const anchorDx = poseHeadCut.chin[0] - ((mark.chin[0] - rcx) * s + rcx);
          const anchorDy = poseHeadCut.chin[1] - ((mark.chin[1] - rcy) * s + rcy);
          for (const oy of [-10, -5, 0, 5, 10]) {
            for (const ox of [-14, -7, 0, 7, 14]) {
              const cand = makeLm(s, anchorDx + ox, anchorDy + oy);
              const sc = scoreLm(cand);
              if (sc > bestLmScore) {
                bestLm = cand;
                bestLmScore = sc;
              }
            }
          }
        }
        candidates.push(matching(bestLm));
      }
    }
  }

  // Score all alignment candidates jointly on core IoU, anatomical coverage, foot line, top-head bounds, and chin landmark!
  const evalCandidate = (al: Alignment): number => {
    const fErr = footed(al);
    const tUnder = topUncovered(al);
    const tOver = topOverflow(al);
    const cErr = chinErrOf(al);
    let inside = 0, totalRef = 0;
    for (let y = 0; y < height; y += 4) {
      const row = y * width;
      for (let x = 0; x < width; x += 4) {
        if (!alignRefMask.bits[row + x]) continue;
        totalRef += 1;
        const [px, py] = al.toPose(x + 0.5, y + 0.5).map(Math.floor);
        if (px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px]) inside += 1;
      }
    }
    let totalPose = 0;
    for (let y = 0; y < height; y += 4) {
      const row = y * width;
      for (let x = 0; x < width; x += 4) if (drawn.bits[row + x]) totalPose += 1;
    }
    const s2 = al.scale * al.scale;
    const mappedArea = totalRef * s2;
    const inter = Math.min(totalPose, mappedArea, inside * s2);
    const union = mappedArea + totalPose - inter;
    const coreIoU = union > 0 ? inter / union : 0;
    const topPenalty = (tUnder > 0.16 ? (tUnder - 0.16) * 3.2 : tUnder * 0.4)
      + (tOver > 0.12 ? (tOver - 0.12) * 3.6 : tOver * 0.6);
    const footPenalty = fErr > FEET_OFF ? (fErr - FEET_OFF) * 2.4 : fErr * 0.5;
    const chinPenalty = poseHeadCut ? (cErr > 0.08 ? (cErr - 0.08) * 3.6 + 0.12 : cErr * 1.2) : 0;
    return 0.55 * coreIoU + 0.45 * al.matched - topPenalty - footPenalty - chinPenalty;
  };

  let alignment = candidates[0];
  let bestScore = evalCandidate(alignment);
  for (let i = 1; i < candidates.length; i += 1) {
    const sc = evalCandidate(candidates[i]);
    if (sc > bestScore + 1e-4) {
      alignment = candidates[i];
      bestScore = sc;
    }
  }
  return { sameShape, pose, maps, solid, character, drawn, alignment };
}

/** An alignment that puts the feet further off than this share of the character's height is doubted (0–0.7 % on the good ones, 5 % on the one that was wrong). */
const FEET_OFF = 0.025;
/** Empty room around a pose image that was put right. */
const MARGIN = 8;

/** The head on the pose image, found by its face, and where the template's head is there; null when no bare face is near that place. */
function headThere(input: Drawn, { pose, drawn, alignment }: ReturnType<typeof lineUp>) {
  const [mark] = headMarks(input.template, input.doc, input.frame, input.originals);
  if (!mark) return null;
  const chin = alignment.toPose(...mark.chin), skull = mark.skull * alignment.scale;
  const cut = cutHeadOff(pose, drawn, { left: chin[0] - 3.5 * skull, right: chin[0] + 3.5 * skull, top: chin[1] - 5 * skull, bottom: chin[1] + 0.8 * skull, skull });
  return cut && { cut, gauge: { eyes: mark.eyes, chin, skull, radius: mark.radius * alignment.scale, facing: mark.facing } };
}

/** Copies a picture into another at any place; what lies outside is left out. */
function writeInside(target: RgbaImage, source: RgbaImage, x: number, y: number): void {
  const from = Math.max(0, -x), to = Math.min(source.width, target.width - x);
  if (to > from) for (let row = Math.max(0, -y); row < Math.min(source.height, target.height - y); row += 1) target.rgba.set(source.rgba.subarray((row * source.width + from) * 4, (row * source.width + to) * 4), ((row + y) * target.width + x + from) * 4);
}

/** A head is made smaller by at most this to get all of it into its box on the sheet; the output brings it back to size. */
const SHRINK = 0.88;

/** That head alone, laid where the template's head is: like headFromPose, but by what belongs to the face instead of by what the template covers. */
function headByFace(original: RgbaImage, map: PoseMap, bits: Uint8Array, toPose: Alignment['toPose'], colours: RgbaImage, gauge: HeadGauge | null): RgbaImage {
  // Seen in a larger box first: what a ribbon or a tall topknot needs beyond the head's room, the whole head is made smaller by.
  const box = headPlacement(original), more = Math.ceil(0.35 * Math.max(original.width, original.height)), placement = { width: box.width + 2 * more, height: box.height + 2 * more, offsetX: box.offsetX - more, offsetY: box.offsetY - more };
  const picture = createImage(placement.width * DETAIL, placement.height * DETAIL);
  for (let y = 0; y < picture.height; y += 1) for (let x = 0; x < picture.width; x += 1) {
    const [px, py] = toPose(...map.toGuide((x + 0.5) / DETAIL + placement.offsetX, (y + 0.5) / DETAIL + placement.offsetY)).map(Math.floor), from = py * colours.width + px;
    if (px < 0 || py < 0 || px >= colours.width || py >= colours.height || !bits[from]) continue;
    picture.rgba.set(colours.rgba.subarray(from * 4, from * 4 + 3), (y * picture.width + x) * 4); picture.rgba[(y * picture.width + x) * 4 + 3] = 255;
  }
  const fit = gauge && fitInBox(picture, placement, gauge, { scale: 1, dx: 0, dy: 0 }, box, SHRINK), fitted = fit && fit.scale < 1 ? placeHeadInBox(picture, placement, fit) : picture;
  return readRect(softRim(fitted), more * DETAIL, more * DETAIL, box.width * DETAIL, box.height * DETAIL);
}

export type StraightenOptions = { turn?: boolean; mode?: 'auto' | 'manual' };

/**
 * Adjusts the head on a pose image:
 * - `mode: 'manual'` (used by the UI button 头左右翻转): `turn: false` keeps the raw image untouched; `turn: true` mirrors
 *   the safely detected head in place around its chin without guessing orientation or resizing the body.
 * - `mode: 'auto'` (default for direct callers): compares detected face direction against `templateFacing(input.template)`
 *   (skipping auto-flip when template facing is unknown/front/other), fits head size/neck, and frames inside the canvas.
 * Returns null when no safe intact face is found near where the head should be, or the two pictures do not match.
 */
export function straightenHead(input: Drawn, turnOrOptions: boolean | StraightenOptions = false): { image: RgbaImage | null; turned: boolean; enlarged: boolean } | null {
  const options: StraightenOptions = typeof turnOrOptions === 'boolean' ? { turn: turnOrOptions, mode: 'auto' } : turnOrOptions;
  const turn = Boolean(options.turn), mode = options.mode ?? 'auto';
  if (mode === 'manual' && !turn) return { image: null, turned: false, enlarged: false };
  const lined = lineUp(input), { sameShape, pose, drawn, alignment } = lined, there = sameShape && alignment.matched >= MIN_MATCH ? headThere(input, lined) : null;
  if (!there) return null;
  const { cut, gauge } = there;
  if (mode === 'manual') {
    const head = mirrorHead(cut);
    const image = withoutHead(pose, drawn, cut, drawn.background);
    layHead(image, head, null);
    return { image, turned: true, enlarged: false };
  }
  const templateFaces = templateFacing(input.template);
  const autoTurned = templateFaces !== null && cut.faces !== null && cut.faces !== templateFaces;
  const turned = autoTurned !== turn, head = turned ? mirrorHead(cut) : cut;
  // On the neck this body has, where that is lower than the template's.
  const low = Math.min(cut.chin[1], gauge.chin[1] + 0.35 * gauge.skull), fit = wantedPlace(head, { ...gauge, chin: [gauge.chin[0], Math.max(gauge.chin[1], low)] });
  if (!turned && !fit) return { image: null, turned, enlarged: false };
  const { width, height } = pose, box = boxOf(drawn)!, size = fit?.scale ?? 1, [originX, originY] = alignment.toPose(0, 0);
  // Pose image → template picture, then as little smaller and aside as it takes for everything to be inside.
  const toGuide = (x: number, y: number): [number, number] => [(x - originX) / alignment.scale, (y - originY) / alignment.scale];
  const { offsetX, offsetY } = head.placement, headAt = [size * offsetX + (fit?.dx ?? 0), size * offsetY + (fit?.dy ?? 0)];
  const corners = [toGuide(box.minX, box.minY), toGuide(box.maxX + 1, box.maxY + 1), toGuide(headAt[0], headAt[1]), toGuide(headAt[0] + size * head.placement.width, headAt[1] + size * head.placement.height)];
  // The old head is gone: only its body counts downwards and sideways.
  const left = Math.min(...corners.map(([x]) => x)), right = Math.max(...corners.map(([x]) => x)), top = corners[2][1], bottom = Math.max(corners[1][1], corners[3][1]);
  const smaller = Math.min(1, (width - 2 * MARGIN) / (right - left), (height - 2 * MARGIN) / (bottom - top));
  const aside = (from: number, to: number, length: number) => Math.max(0, MARGIN - from * smaller) + Math.min(0, length - MARGIN - to * smaller);
  const scale = smaller / alignment.scale, moveX = aside(left, right, width) - scale * originX, moveY = aside(top, bottom, height) - scale * originY;
  const image = createImage(width, height, [...drawn.background, 255]), body = resizeRgba(withoutHead(pose, drawn, cut, drawn.background), Math.round(width * scale), Math.round(height * scale));
  writeInside(image, body, Math.round(moveX), Math.round(moveY));
  layHead(image, head, { scale: size * scale, dx: (fit?.dx ?? 0) * scale + moveX, dy: (fit?.dy ?? 0) * scale + moveY });
  return { image, turned, enlarged: Boolean(fit && fit.scale > 1) };
}

export type FindGrowthOptions = {
  /** When true (free-shape pose mode), absorb head-bone ornaments into HEAD so earrings/hairpins never punch holes out of bangs or cheeks. */
  absorbHeadOrnaments?: boolean;
};

/**
 * `originals` are the redrawn parts' original pictures. `parts` are the clothes made wider, `heads` every head shown in
 * the idle pose as the pose image has it (headPlacement's box, at DETAIL), also when nothing has to be widened. A part
 * grows by at most `share` of its own size.
 */
export function findGrowth(input: Drawn, share = GROWTH_LIMIT, options?: FindGrowthOptions): { reason: GrowthReason; alignment: Alignment; parts: Map<string, WidenedPart>; heads: Map<string, RgbaImage> } {
  const { frame, originals } = input, { width, height } = frame.guide;
  const lined = lineUp(input), { sameShape, pose, maps, solid, character, drawn, alignment } = lined;
  const parts = new Map<string, WidenedPart>(), heads = new Map<string, RgbaImage>();
  if (!sameShape || alignment.matched < MIN_MATCH) return { reason: 'pose-mismatch', alignment, parts, heads };
  const box = boxOf(character)!;
  const anyOutside = maskOf(width, height, (at) => {
    if (solid.bits[at]) return false;
    const [x, y] = alignment.toPose(at % width + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
    return x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x] === 1;
  });
  const outside = withoutSlivers(anyOutside, Math.max(2, NOISE * (box.maxY - box.minY + 1)));
  const count = (mask: Mask) => mask.bits.reduce((sum, bit) => sum + bit, 0);
  if (count(outside) > MAX_OUTSIDE * count(character)) return { reason: 'pose-mismatch', alignment, parts, heads };
  const ornaments = new Set(maps.filter((map) => isOrnament(input.template, map.regionName)).map((map) => map.slot + 1));
  const owner = shareOut(outside, solid, frame.slotAt, ornaments), clean = cleanColours(pose, drawn, 3);
  const colourAt = (gx: number, gy: number) => {
    const [x, y] = alignment.toPose(gx, gy), at = (Math.max(0, Math.min(height - 1, Math.floor(y))) * width + Math.max(0, Math.min(width - 1, Math.floor(x)))) * 4;
    return clean.rgba.subarray(at, at + 3);
  };
  const onFront = (map: PoseMap, x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && frame.slotAt[Math.floor(y) * width + Math.floor(x)] === map.slot + 1;
  // Heads keep the thinnest strands of hair, so nothing is taken for drawing error there.
  const onHead = slotsOnHead(input.doc, shownRegions(input.doc, frame), (regionName) => isHead(input.template, regionName));
  // Hair and crowns in front of the head are shown on it as drawn; in template mode an earring in front stays separate,
  // while in free-shape mode (absorbHeadOrnaments) HEAD absorbs all head-bone ornaments cleanly with zero holes.
  const ownSlots = options?.absorbHeadOrnaments
    ? new Set([...onHead].map((slot) => slot + 1))
    : new Set([...onHead].map((slot) => slot + 1).filter((slot) => !ornaments.has(slot)));
  const hairOwner = shareOut(anyOutside, solid, frame.slotAt, ornaments), crisp = cleanColours(pose, drawn, 1.5);
  const there = headThere(input, lined);
  for (const map of maps) if (isHead(input.template, map.regionName) && !heads.has(map.regionName)) {
    const original = originals.get(map.regionName)!, picture = there ? headByFace(original, map, there.cut.bits, alignment.toPose, crisp, headGauge(input.template, input.doc, map.regionName, original)) : headFromPose(original, map, drawn, hairOwner, frame.slotAt, ownSlots, ornaments, alignment.toPose, crisp);
    if (!picture) continue;
    // Drawn too small or off the neck, it goes on the sheet as it should be: the model redraws what the sheet shows.
    const gauge = headGauge(input.template, input.doc, map.regionName, original), placement = headPlacement(original), fit = gauge && fitHead(picture, placement, gauge, { poseAligned: true });
    heads.set(map.regionName, gauge && fit ? placeHeadInBox(picture, placement, fitInBox(picture, placement, gauge, fit)) : picture);
  }
  const owning = new Set(owner);
  for (const regionName of new Set(maps.map((map) => map.regionName))) {
    if (!canWiden(input.template, regionName)) continue;
    const uses = maps.filter((map) => map.regionName === regionName && owning.has(map.slot + 1));
    const widened = uses.length ? widenPicture(originals.get(regionName)!, uses, owner, width, height, onFront, colourAt, share) : null;
    if (widened) parts.set(regionName, widened);
  }
  return { reason: parts.size ? 'ok' : 'none-needed', alignment, parts, heads };
}

const FREE_POSE_DETAIL = 2;
const MIN_FREE_POSE_COVERAGE = 0.2;
const MIN_FREE_POSE_PIXELS = 120;
/** How far beyond the template silhouette (as a share of character height) free-mode pose extraction may absorb wider garments/ribbons. */
export const FREE_OUTSIDE_REACH_SHARE = 0.38;
/** Minimum 4-connected component size (guide pixels) to keep in free-mode outside mask; drops tiny keying specks while preserving thin ribbons/tassels. */
const MIN_FREE_OUTSIDE_SPECK_PX = 24;
/** Minimum outside pixels (and share of original area) + outward reach required to expand an adaptive free-mode placement box. */
const MIN_FREE_GROWTH_PIXELS = 24;
const MIN_FREE_GROWTH_SHARE = 0.03;
const MIN_FREE_GROWTH_REACH_PX = 4;
/** Small isolated scraps below this share of a slot's drawn pixels (or MIN_FREE_COMPONENT_PX at 1×) are stripped before sending to the model. */
const MIN_FREE_COMPONENT_SHARE = 0.08;
const MIN_FREE_COMPONENT_PX = 16;
/** Multi-island cutouts whose largest component is below this share fall back to a clean unbroken faint silhouette. */
const MIN_FREE_LARGEST_COHESION = 0.85;
/** Detached minor islands separated from the largest component by more than this (1× px) are stripped so Image 1 never shows floating shards. */
const MAX_FREE_MINOR_GAP_PX = 4;
/** Boundary cut-edge thresholds (universal geometric & color-continuity rules, zero template hardcoding). */
const MAX_FREE_BOX_RIM_CUT_SHARE = 0.15;
const ELONGATED_STRIP_ASPECT = 2.2;
const MAX_CLOTH_CUT_SHARE = 0.28;
const MAX_CLOTH_TORN_CUT_SHARE = 0.4;
const MAX_CLOTH_COMBINED_CUT_SHARE = 0.48;
const MAX_GENERAL_CUT_SHARE = 0.55;
const MAX_CORE_RETAINED_CUT_SHARE = 0.72;
const TORN_CUT_MIN_LUMA = 75;
const TORN_CUT_MAX_CHANNEL_DIFF = 28;
const SEAM_RETREAT_MAX_PX = 4;
const SEAM_RETREAT_MIN_PX = 2;

/** Drops tiny 4-connected specks below `minPixels` from a binary mask without eroding thin ribbons or tassels. */
export function dropMaskSpecks(found: Mask, minPixels = MIN_FREE_OUTSIDE_SPECK_PX): Mask {
  const { width, height, bits } = found;
  const seen = new Uint8Array(bits.length);
  const kept = new Uint8Array(bits.length);
  for (let start = 0; start < bits.length; start += 1) {
    if (!bits[start] || seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % width, y = (at - x) / width;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && bits[next] && !seen[next]) { seen[next] = 1; comp.push(next); }
      }
    }
    if (comp.length >= minPixels) for (const at of comp) kept[at] = 1;
  }
  return { width, height, bits: kept };
}

/** Keeps only outside-growth pixels near `solid` AND 4-connected to `solid`, dropping distant floating ribbons/scraps. */
export function limitFreeOutside(outside: Mask, solid: Mask, maxReach: number): Mask {
  const { width, height } = outside;
  const away = distanceFrom(solid);
  const kept = new Uint8Array(outside.bits.length);
  const queue: number[] = [];
  for (let at = 0; at < kept.length; at += 1) {
    if (outside.bits[at] && away[at] <= 1.5 && away[at] <= maxReach) { kept[at] = 1; queue.push(at); }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width, y = (at - x) / width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
      if (next >= 0 && outside.bits[next] && !kept[next] && away[next] <= maxReach) { kept[next] = 1; queue.push(next); }
    }
  }
  return { width, height, bits: kept };
}

/**
 * Strips tiny floating scraps and visibly detached minor islands from one slot's pose cutout and reports whether
 * a single cohesive piece remains to guide the model (applied universally to ALL parts, including cloth chains).
 */
export function pruneFreePoseCutout(
  image: RgbaImage,
  onOrigMask: Uint8Array,
  origTotal: number,
  options?: { isClothChain?: boolean; isCore?: boolean },
): { keep: boolean; share: number } {
  const { width, height, rgba } = image;
  const isClothChain = options?.isClothChain === true;
  const isCore = options?.isCore === true;
  const seen = new Uint8Array(width * height);
  const pieces: number[][] = [];
  let total = 0;
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || rgba[start * 4 + 3] < 128) continue;
    const comp = [start]; seen[start] = 1;
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % width, y = (at - x) / width;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && !seen[next] && rgba[next * 4 + 3] >= 128) { seen[next] = 1; comp.push(next); }
      }
    }
    pieces.push(comp);
    total += comp.length;
  }
  if (!total) return { keep: false, share: 0 };
  pieces.sort((a, b) => b.length - a.length);
  const minPiece = Math.max(
    MIN_FREE_COMPONENT_PX * FREE_POSE_DETAIL * FREE_POSE_DETAIL,
    total * MIN_FREE_COMPONENT_SHARE,
  );
  const keptComps: number[][] = [];
  let keptTotal = 0, origVisible = 0;
  for (const comp of pieces) {
    if (comp.length < minPiece) {
      for (const at of comp) rgba.fill(0, at * 4, at * 4 + 4);
      continue;
    }
    keptComps.push(comp);
    keptTotal += comp.length;
    for (const at of comp) if (onOrigMask[at]) origVisible += 1;
  }
  if (!keptComps.length) return { keep: false, share: 0 };
  const largest = keptComps[0].length;
  // Universal cohesion check: 2+ substantial floating islands fall back to a clean faint silhouette,
  // except on core anatomy (e.g. a torso split cleanly by an overlapping waist belt) where a dominant
  // >=72% main body piece survives by stripping the smaller belt-separated tail so Image 1 stays 1 unbroken piece.
  if (keptComps.length >= 2 && largest / keptTotal < MIN_FREE_LARGEST_COHESION) {
    if (isCore && largest / keptTotal >= 0.72) {
      for (let i = 1; i < keptComps.length; i += 1) {
        keptTotal -= keptComps[i].length;
        for (const at of keptComps[i]) {
          if (onOrigMask[at]) origVisible -= 1;
          rgba.fill(0, at * 4, at * 4 + 4);
        }
      }
      keptComps.length = 1;
    } else {
      return { keep: false, share: origTotal ? origVisible / origTotal : 0 };
    }
  }
  // Strip any minor component separated from the main island by a visible gap (> 4px at 1×).
  if (keptComps.length >= 2) {
    const mainBits = new Uint8Array(width * height);
    for (const at of keptComps[0]) mainBits[at] = 1;
    const toMain = distanceFrom({ width, height, bits: mainBits });
    const maxGap = MAX_FREE_MINOR_GAP_PX * FREE_POSE_DETAIL;
    for (let i = 1; i < keptComps.length; i += 1) {
      const comp = keptComps[i];
      let gap = Infinity;
      for (const at of comp) if (toMain[at] < gap) gap = toMain[at];
      if (gap > maxGap) {
        keptTotal -= comp.length;
        for (const at of comp) {
          if (onOrigMask[at]) origVisible -= 1;
          rgba.fill(0, at * 4, at * 4 + 4);
        }
      }
    }
  }
  const share = origTotal ? origVisible / origTotal : 0;
  const minPixels = Math.min(
    MIN_FREE_POSE_PIXELS * FREE_POSE_DETAIL * FREE_POSE_DETAIL,
    Math.max(24 * FREE_POSE_DETAIL * FREE_POSE_DETAIL, origTotal * 0.5),
  );
  const hasCoverage = share >= MIN_FREE_POSE_COVERAGE || (isClothChain && keptTotal >= origTotal * 0.35);
  return { keep: keptTotal >= minPixels && hasCoverage, share };
}

export type CutoutEdgeMetrics = {
  boundaryCount: number;
  boxRimCutShare: number;
  occlusionCutShare: number;
  tornCutShare: number;
  naturalShare: number;
  occBoundarySeed: Uint8Array;
};

/**
 * Classifies every boundary pixel of a kept pose cutout into:
 * - box-rim cut edge (`<= 2px` from the slot's rectangular border),
 * - occlusion cut edge (borders `occludedMask === 1` where another foreground slot covered it),
 * - torn flat-color cut edge (borders solid `drawn === 1` pose pixels with continuous non-dark color and no ink line),
 * - natural contour edge (borders empty pose background `drawn === 0` or a crisp dark ink / high-contrast edge).
 */
export function classifyFreeCutoutEdges(
  image: RgbaImage,
  occludedMask?: Mask,
  poseSample?: (x: number, y: number) => { inPose: boolean; r: number; g: number; b: number },
): CutoutEdgeMetrics {
  const { width: w, height: h, rgba } = image;
  const occBoundarySeed = new Uint8Array(w * h);
  const occAt = (x: number, y: number): boolean => {
    if (!occludedMask || occludedMask.width <= 0 || occludedMask.height <= 0) return false;
    const mx = Math.min(occludedMask.width - 1, Math.max(0, Math.floor(((x + 0.5) * occludedMask.width) / w)));
    const my = Math.min(occludedMask.height - 1, Math.max(0, Math.floor(((y + 0.5) * occludedMask.height) / h)));
    return occludedMask.bits[my * occludedMask.width + mx] === 1;
  };
  const luma = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;
  let boundaryCount = 0, boxRim = 0, occCut = 0, tornCut = 0, natural = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const at = y * w + x;
    const idx = at * 4;
    if (rgba[idx + 3] < 128) continue;
    const onBoxRim = x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2;
    let hasEmpty = false, bordersOcc = false, bordersTorn = false;
    const hr = rgba[idx], hg = rgba[idx + 1], hb = rgba[idx + 2], hl = luma(hr, hg, hb);
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) { hasEmpty = true; continue; }
      if (rgba[(ny * w + nx) * 4 + 3] < 128) {
        hasEmpty = true;
        if (occAt(nx, ny)) bordersOcc = true;
        if (poseSample && hl >= TORN_CUT_MIN_LUMA) {
          const nb = poseSample(nx, ny);
          if (nb.inPose && luma(nb.r, nb.g, nb.b) >= TORN_CUT_MIN_LUMA) {
            const diff = Math.max(Math.abs(hr - nb.r), Math.abs(hg - nb.g), Math.abs(hb - nb.b));
            if (diff <= TORN_CUT_MAX_CHANNEL_DIFF) bordersTorn = true;
          }
        }
      }
    }
    if (!hasEmpty && !onBoxRim) continue;
    boundaryCount += 1;
    if (onBoxRim) {
      boxRim += 1;
    } else if (bordersOcc) {
      occCut += 1;
      occBoundarySeed[at] = 1;
    } else if (bordersTorn) {
      tornCut += 1;
    } else {
      natural += 1;
    }
  }
  const denom = Math.max(1, boundaryCount);
  return {
    boundaryCount,
    boxRimCutShare: boundaryCount ? boxRim / denom : 0,
    occlusionCutShare: boundaryCount ? occCut / denom : 0,
    tornCutShare: boundaryCount ? tornCut / denom : 0,
    naturalShare: boundaryCount ? natural / denom : 0,
    occBoundarySeed,
  };
}

/** Universal 2-tier rejection gate for raw cut edges (box-rim chops, straight-sliced cloth/strips, or mostly raw-cut slivers). */
export function shouldRejectCutoutEdges(
  metrics: CutoutEdgeMetrics,
  options: { isClothChain: boolean; isAnchor: boolean; aspect: number; coverage: number; postRetreatRatio?: number },
): boolean {
  if (!metrics.boundaryCount) return true;
  if (metrics.boxRimCutShare >= MAX_FREE_BOX_RIM_CUT_SHARE) return true;
  const occAndRim = metrics.occlusionCutShare + metrics.boxRimCutShare;
  const elongated = !options.isAnchor && (options.isClothChain || options.aspect >= ELONGATED_STRIP_ASPECT);
  if (elongated) {
    if (occAndRim >= MAX_CLOTH_CUT_SHARE) return true;
    // High-coverage intact garment panels (>=55% visible, low occlusion cut <25%) border adjacent continuous fabric
    // naturally on unified pose illustrations; keep their pose pixels instead of dropping them to blank outlines.
    const intactUnifiedPanel = options.coverage >= 0.55 && occAndRim < 0.25 && (options.postRetreatRatio ?? 1) >= 0.55;
    if (intactUnifiedPanel) return false;
    const combined = occAndRim + metrics.tornCutShare;
    return metrics.tornCutShare >= MAX_CLOTH_TORN_CUT_SHARE
      || combined >= MAX_CLOTH_COMBINED_CUT_SHARE;
  }
  if (occAndRim >= MAX_GENERAL_CUT_SHARE) {
    // Preserve chunky intact body parts (e.g. a torso surrounded by limb/collar joints) that retain substantial visible area
    // and survive seam retreat cleanly, while rejecting heavily occluded thin slivers.
    const substantialIntact = options.coverage >= 0.42
      && occAndRim < MAX_CORE_RETAINED_CUT_SHARE
      && metrics.tornCutShare < 0.35
      && (options.postRetreatRatio ?? 1) >= 0.55;
    if (!substantialIntact) return true;
  }
  return false;
}

/**
 * Erodes RGB pixels strictly within `retreatRadiusPx` of occlusion cut edges (`occBoundarySeed`) — never touching
 * natural outer contours — and marks the retreated band as `occludedMask = 1` so `renderFreePoseSlot` paints
 * soft faint guide tone across the seam instead of exposing a razor-straight cut line.
 * When `retreatRadiusPx` would pinch a thin intact bridge (e.g. a finger or sleeve neck) into fragments or drop
 * below `minRemainingPixels`, progressively steps down the radius (`[r, floor(r/2), 2]`, and optionally `0` when
 * `allowZeroFallback` is true) so clean intact single-piece cutouts are never falsely discarded.
 */
export function retreatCutEdges(
  image: RgbaImage,
  occludedMask: Mask,
  absentMask: Mask | undefined,
  occBoundarySeed: Uint8Array,
  retreatRadiusPx: number,
  minRemainingPixels: number,
  options?: { allowZeroFallback?: boolean },
): { keep: boolean; retreated: number; remainingRatio: number } {
  const { width: w, height: h, rgba } = image;
  let hasSeed = false;
  let beforeOpaque = 0;
  for (let at = 0; at < occBoundarySeed.length; at += 1) {
    if (occBoundarySeed[at]) hasSeed = true;
    if (rgba[at * 4 + 3] >= 128) beforeOpaque += 1;
  }
  if (!beforeOpaque) return { keep: false, retreated: 0, remainingRatio: 0 };
  if (!hasSeed || retreatRadiusPx <= 0) return { keep: true, retreated: 0, remainingRatio: 1 };

  const dist = distanceFrom({ width: w, height: h, bits: occBoundarySeed });
  const evaluateRadius = (radius: number) => {
    let afterOpaque = 0;
    for (let at = 0; at < dist.length; at += 1) {
      if (rgba[at * 4 + 3] >= 128 && dist[at] > radius) afterOpaque += 1;
    }
    const remainingRatio = afterOpaque / beforeOpaque;
    if (afterOpaque < minRemainingPixels || remainingRatio < 0.35) {
      return { ok: false as const, remainingRatio, afterOpaque, comps: [] as number[][] };
    }
    const seen = new Uint8Array(w * h);
    const comps: number[][] = [];
    for (let start = 0; start < seen.length; start += 1) {
      if (seen[start] || rgba[start * 4 + 3] < 128 || dist[start] <= radius) continue;
      const comp = [start]; seen[start] = 1;
      for (let head = 0; head < comp.length; head += 1) {
        const at = comp[head], x = at % w, y = (at - x) / w;
        for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
          if (next >= 0 && !seen[next] && rgba[next * 4 + 3] >= 128 && dist[next] > radius) {
            seen[next] = 1;
            comp.push(next);
          }
        }
      }
      comps.push(comp);
    }
    if (!comps.length) return { ok: false as const, remainingRatio: 0, afterOpaque: 0, comps };
    comps.sort((a, b) => b.length - a.length);
    const largest = comps[0].length;
    if (comps.length >= 2 && largest / Math.max(1, afterOpaque) < MIN_FREE_LARGEST_COHESION) {
      return { ok: false as const, remainingRatio, afterOpaque, comps };
    }
    const finalRatio = largest / beforeOpaque;
    if (largest < minRemainingPixels || finalRatio < 0.35) {
      return { ok: false as const, remainingRatio: finalRatio, afterOpaque: largest, comps };
    }
    return { ok: true as const, remainingRatio: finalRatio, afterOpaque: largest, comps };
  };

  const candidates = [...new Set([retreatRadiusPx, Math.floor(retreatRadiusPx / 2), FREE_POSE_DETAIL])]
    .filter((r) => r > 0 && r <= retreatRadiusPx)
    .sort((a, b) => b - a);
  let chosenRadius = -1;
  let chosenEval: ReturnType<typeof evaluateRadius> | null = null;
  let lastFailRatio = 0;
  for (const r of candidates) {
    const res = evaluateRadius(r);
    if (res.ok) {
      chosenRadius = r;
      chosenEval = res;
      break;
    }
    lastFailRatio = res.remainingRatio;
  }
  if (chosenRadius < 0 || !chosenEval) {
    if (options?.allowZeroFallback) return { keep: true, retreated: 0, remainingRatio: 1 };
    return { keep: false, retreated: Math.round(beforeOpaque * (1 - lastFailRatio)), remainingRatio: lastFailRatio };
  }

  const dropResidual = new Uint8Array(w * h);
  for (let i = 1; i < chosenEval.comps.length; i += 1) {
    for (const at of chosenEval.comps[i]) dropResidual[at] = 1;
  }

  let retreated = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const at = y * w + x;
    if (rgba[at * 4 + 3] < 128) continue;
    const clearByRetreat = dist[at] <= chosenRadius;
    if (!clearByRetreat && !dropResidual[at]) continue;
    rgba.fill(0, at * 4, at * 4 + 4);
    retreated += 1;
    if (clearByRetreat) {
      const mx = Math.min(occludedMask.width - 1, Math.max(0, Math.floor(((x + 0.5) * occludedMask.width) / w)));
      const my = Math.min(occludedMask.height - 1, Math.max(0, Math.floor(((y + 0.5) * occludedMask.height) / h)));
      const mIdx = my * occludedMask.width + mx;
      occludedMask.bits[mIdx] = 1;
      if (absentMask && absentMask.width === occludedMask.width && absentMask.height === occludedMask.height) {
        absentMask.bits[mIdx] = 0;
      }
    }
  }
  return { keep: true, retreated, remainingRatio: chosenEval.remainingRatio };
}

/** Facial expression/feature slots on head bone that must never be auto-hidden as duplicate hair/ornaments. */
const FACIAL_FEATURE_NAME = /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu;

/**
 * Character regions whose active idle slots are all children of the head bone (`slotsOnHead`), excluding
 * primary `isHead` regions and facial expression slots. In free-shape pose mode, the pose-extracted `HEAD`
 * already contains the new character's complete hair, beard, hat, and earrings, so keeping these template
 * head-bone attachments produces phantom duplicate bangs, back-hair, beards, feathers, and hairpins.
 */
export function headExtraRegions(
  template: StaticTemplate,
  doc: SkelDoc,
  frame: PoseFrame,
  originals: Map<string, RgbaImage>,
): Set<string> {
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const maps = poseMaps(doc, frame, originals).filter((map) => lanes.get(map.regionName) === 'character');
  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  const byRegion = new Map<string, PoseMap[]>();
  for (const map of maps) {
    const list = byRegion.get(map.regionName);
    if (list) list.push(map);
    else byRegion.set(map.regionName, [map]);
  }
  const extras = new Set<string>();
  for (const [regionName, uses] of byRegion) {
    if (isHead(template, regionName) || FACIAL_FEATURE_NAME.test(regionName)) continue;
    if (uses.length > 0 && uses.every((map) => onHead.has(map.slot))) extras.add(regionName);
  }
  return extras;
}

/** Normalized anatomical center of every visible character slot on a captured pose frame (for fallback slot labels). */
export function anatomicalHintsFromFrame(template: StaticTemplate, doc: SkelDoc, frame: PoseFrame, originals: Map<string, RgbaImage>): Map<string, AnatomicalHint> {
  const { width, height } = frame.guide;
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const maps = poseMaps(doc, frame, originals).filter((map) => lanes.get(map.regionName) === 'character');
  const slotToRegion = new Map(maps.map((map) => [map.slot + 1, map.regionName]));
  const characterSlots = new Set(slotToRegion.keys());
  const characterMask = maskOf(width, height, (at) => frame.guide.rgba[at * 4 + 3] >= 128 && characterSlots.has(frame.slotAt[at]));
  const box = boxOf(characterMask);
  const hints = new Map<string, AnatomicalHint>();
  if (!box) return hints;
  const cx = (box.minX + box.maxX + 1) / 2, spanX = Math.max(1, box.maxX - box.minX + 1);
  const topY = box.minY, spanY = Math.max(1, box.maxY - box.minY + 1);
  const stats = new Map<string, { sx: number; sy: number; n: number }>();
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
    const region = slotToRegion.get(frame.slotAt[y * width + x]);
    if (!region) continue;
    const entry = stats.get(region) ?? { sx: 0, sy: 0, n: 0 };
    entry.sx += x; entry.sy += y; entry.n += 1;
    stats.set(region, entry);
  }
  for (const [region, s] of stats) {
    hints.set(region, { nx: (s.sx / s.n - cx) / spanX, ny: (s.sy / s.n - topY) / spanY });
  }
  return hints;
}

export type FreePoseExtraction = {
  matched: boolean;
  /** Extracted 2× pose cutouts for kept free-shape regions (each sized to `placements.get(name)` × 2). */
  parts: Map<string, RgbaImage>;
  /** Adaptive per-region padded boxes (generous 0.35 for hands/feet, tight around real outside growth, tight 0.10 for non-widened). */
  placements: Map<string, PartPlacement>;
  /** Visible pose-pixel coverage ratio on each region's original footprint (0..1). */
  coverage: Map<string, number>;
  /** Normalized anatomical centers of visible character slots (for fallback slot labels). */
  hints: Map<string, AnatomicalHint>;
  /** Non-core character regions absent in the approved pose image (empty background in pose, negligible non-head body pixels). */
  absentRegions: Set<string>;
  /** Per-region 1× mask (at `placements.get(name)` size): 1 = truly occluded behind another slot or hair on the pose character. */
  occludedMasks: Map<string, Mask>;
  /** Per-region 1× mask (at `placements.get(name)` size): 1 = template pixel landing on empty pose background (never draw faint guide). */
  absentMasks: Map<string, Mask>;
  /** Guide → pose alignment computed during lineUp. */
  alignment: Alignment;
  /** Character silhouette mask of the aligned/resized pose image (guide canvas size). */
  drawn: Mask;
};

/** Scans a region's surroundings at 1× for real connected outside-growth pixels assigned to `uses`, returning bounds in original-part pixels or null. */
function findGrownBounds(
  original: RgbaImage,
  uses: PoseMap[],
  owner: Uint16Array,
  solid: Mask,
  drawn: Mask,
  alignment: Alignment,
  onHead: Set<number>,
  headMaskPose: Uint8Array | null,
  isClothChain = false,
): GrownBounds | null {
  const { width: guideW, height: guideH } = drawn;
  const long = Math.max(original.width, original.height);
  const maxOut = Math.ceil((isClothChain ? FREE_CLOTH_MAX_ROOM : FREE_GROWN_MAX_ROOM) * long);
  const w = original.width + 2 * maxOut, h = original.height + 2 * maxOut;
  const origBits = new Uint8Array(w * h);
  const grownBits = new Uint8Array(w * h);
  let origSolid = 0, rawGrown = 0;
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const ox = x - maxOut, oy = y - maxOut, at = y * w + x;
    if (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3] >= 128) {
      origBits[at] = 1;
      origSolid += 1;
      continue;
    }
    const u = ox + 0.5, v = oy + 0.5;
    for (const map of uses) {
      const [gx, gy] = map.toGuide(u, v);
      const ix = Math.floor(gx), iy = Math.floor(gy);
      if (ix < 0 || iy < 0 || ix >= guideW || iy >= guideH) continue;
      const gIdx = iy * guideW + ix;
      if (solid.bits[gIdx] || owner[gIdx] !== map.slot + 1) continue;
      const [px, py] = alignment.toPose(gx, gy).map(Math.floor);
      if (px < 0 || py < 0 || px >= guideW || py >= guideH || drawn.bits[py * guideW + px] !== 1) continue;
      if (!onHead.has(map.slot) && headMaskPose && headMaskPose[py * guideW + px] === 1) continue;
      grownBits[at] = 1;
      rawGrown += 1;
      break;
    }
  }
  if (rawGrown < MIN_FREE_GROWTH_PIXELS || origSolid === 0) return null;
  const away = distanceFrom({ width: w, height: h, bits: origBits });
  const seen = new Uint8Array(w * h);
  let keptCount = 0, maxReach = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let start = 0; start < grownBits.length; start += 1) {
    if (!grownBits[start] || seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    let minAway = away[start], compMaxAway = away[start];
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % w, y = (at - x) / w;
      if (away[at] < minAway) minAway = away[at];
      if (away[at] > compMaxAway) compMaxAway = away[at];
      for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
        if (next >= 0 && grownBits[next] && !seen[next]) { seen[next] = 1; comp.push(next); }
      }
    }
    // Keep components anchored near the original silhouette; cloth chains allow bounded continuous reach across an occluding limb,
    // without letting tiny far-away disconnected fragments stretch the slot box wildly.
    const maxClothGap = Math.max(24, Math.round(0.45 * long));
    const minClothComp = Math.max(32, Math.round(origSolid * 0.06));
    const okComponent = isClothChain
      ? ((minAway <= 3.5 && comp.length >= 16) || (minAway <= maxClothGap && comp.length >= minClothComp))
      : (minAway <= 3.5 && comp.length >= 16);
    if (!okComponent) continue;
    keptCount += comp.length;
    if (compMaxAway > maxReach) maxReach = compMaxAway;
    for (const at of comp) {
      const ox = (at % w) - maxOut, oy = Math.floor(at / w) - maxOut;
      if (ox < minX) minX = ox;
      if (ox > maxX) maxX = ox;
      if (oy < minY) minY = oy;
      if (oy > maxY) maxY = oy;
    }
  }
  if (keptCount < Math.max(MIN_FREE_GROWTH_PIXELS, origSolid * MIN_FREE_GROWTH_SHARE) || maxReach < MIN_FREE_GROWTH_REACH_PX) {
    return null;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Cloth-chain side-priority outside pixel routing: assigns outside-template pixels in the body cloth zone
 * whose horizontal side matches an active cloth chain directly to the nearest matching-side cloth-chain slot,
 * keeping limbs/shins/thighs/forearms clean of ribbon pollution.
 */
export function shareOutWithClothPriority(
  outside: Mask,
  solid: Mask,
  frame: PoseFrame,
  maps: PoseMap[],
  skipped: Set<number>,
  clothChains: ReadonlyMap<string, ClothChainInfo>,
  charBox: { minX: number; minY: number; maxX: number; maxY: number },
): Uint16Array {
  const { width, height } = outside;
  const charCenterX = (charBox.minX + charBox.maxX + 1) / 2;
  const charSpanX = Math.max(1, charBox.maxX - charBox.minX + 1);
  const charHeight = Math.max(1, charBox.maxY - charBox.minY + 1);

  type ClothSlotSeed = { slotId: number; side: ClothChainInfo['side']; seeds: Array<[number, number]>; rootGuideY: number };
  const [ma, mb, mc, md, mtx, mty] = frame.worldToImage;
  const toGuide = (wx: number, wy: number): [number, number] => [ma * wx + mc * wy + mtx, mb * wx + md * wy + mty];

  const clothBySlot = new Map<number, ClothSlotSeed>();
  for (const map of maps) {
    const slotId = map.slot + 1;
    if (skipped.has(slotId)) continue;
    const info = clothChains.get(map.regionName);
    if (!info) continue;
    if (clothBySlot.has(slotId)) continue;
    const seeds: Array<[number, number]> = [];
    for (const bone of info.bones) {
      const bw = frame.bones[bone];
      if (!bw) continue;
      seeds.push(toGuide(bw.worldX, bw.worldY));
    }
    const rootBoneWorld = info.bones.length ? frame.bones[info.bones[0]] : undefined;
    const [, rootGuideY] = rootBoneWorld
      ? toGuide(rootBoneWorld.worldX, rootBoneWorld.worldY)
      : toGuide(info.rootWorld[0], info.rootWorld[1]);
    clothBySlot.set(slotId, { slotId, side: info.side, seeds, rootGuideY });
  }

  // Augment each cloth slot's seeds with sampled visible guide pixels on `frame.slotAt`.
  for (let y = 0; y < height; y += 6) for (let x = 0; x < width; x += 6) {
    const entry = clothBySlot.get(frame.slotAt[y * width + x]);
    if (entry) entry.seeds.push([x + 0.5, y + 0.5]);
  }

  const leftSlots = [...clothBySlot.values()].filter((entry) => entry.side === 'left');
  const rightSlots = [...clothBySlot.values()].filter((entry) => entry.side === 'right');
  const centerSlots = [...clothBySlot.values()].filter((entry) => entry.side === 'center');
  if (!leftSlots.length && !rightSlots.length) {
    return shareOut(outside, solid, frame.slotAt, skipped);
  }

  const minRootY = Math.min(...[...clothBySlot.values()].map((entry) => entry.rootGuideY));
  const clothZoneTopY = Math.max(charBox.minY + 0.30 * charHeight, minRootY - 0.16 * charHeight);
  const centerHalfBand = 0.14 * charSpanX;

  const nearestClothSlot = (candidates: ClothSlotSeed[], x: number, y: number): number => {
    if (candidates.length === 1) return candidates[0].slotId;
    let bestSlot = candidates[0].slotId;
    let bestDist2 = Infinity;
    for (const candidate of candidates) {
      for (const [sx, sy] of candidate.seeds) {
        const d2 = (x - sx) * (x - sx) + (y - sy) * (y - sy);
        if (d2 < bestDist2) { bestDist2 = d2; bestSlot = candidate.slotId; }
      }
    }
    return bestSlot;
  };

  const owner = new Uint16Array(outside.bits.length);
  const remainingBits = new Uint8Array(outside.bits.length);
  const seen = new Uint8Array(outside.bits.length);
  let hasRemaining = false;

  for (let start = 0; start < outside.bits.length; start += 1) {
    if (!outside.bits[start] || seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    let inZone = 0;
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % width, y = (at - x) / width;
      if (y >= clothZoneTopY) inZone += 1;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && outside.bits[next] && !seen[next]) { seen[next] = 1; comp.push(next); }
      }
    }
    const routeToCloth = inZone >= comp.length * 0.35;
    for (const at of comp) {
      if (!routeToCloth) { remainingBits[at] = 1; hasRemaining = true; continue; }
      const x = at % width, y = (at - x) / width;
      const isLeft = x < charCenterX;
      const sideCandidates = isLeft ? leftSlots : rightSlots;
      if (!sideCandidates.length) {
        remainingBits[at] = 1;
        hasRemaining = true;
        continue;
      }
      if (centerSlots.length && Math.abs(x - charCenterX) <= centerHalfBand) {
        owner[at] = nearestClothSlot([...sideCandidates, ...centerSlots], x + 0.5, y + 0.5);
      } else {
        owner[at] = nearestClothSlot(sideCandidates, x + 0.5, y + 0.5);
      }
    }
  }

  if (hasRemaining) {
    const fallbackOwner = shareOut({ width, height, bits: remainingBits }, solid, frame.slotAt, skipped);
    for (let at = 0; at < owner.length; at += 1) {
      if (!owner[at] && fallbackOwner[at]) owner[at] = fallbackOwner[at];
    }
  }
  return owner;
}

export type ExtractFreePartsOptions = {
  /** Guide-space mask of far-outside pixels already claimed by a separate back-accessory layer, excluded from `anyOutside` so body/limb slots do not duplicate them. */
  excludeOutsideMask?: Mask;
  /** Built-in multi-bone cloth chains (Route A), keyed by `regionName`, prioritized for same-side outside ribbons/sashes. */
  clothChains?: ReadonlyMap<string, ClothChainInfo>;
};

/**
 * Extracts per-part target-character pixels from the approved pose image into adaptive per-part padded boxes:
 * - Excludes head & hanging hair pixels (`headThere`) from all non-head-bone body slots.
 * - Detects `absentRegions` (non-core slots whose template footprint lands on empty pose background with negligible body).
 * - Distinguishes truly occluded template pixels (`occludedMasks`: behind another slot or hair on the pose character)
 *   from absent/narrowed template pixels (`absentMasks`: empty background in the pose image) so faint guides never trigger hallucinated armor.
 * - Preserves thin flowing outside ribbons/tassels (speck filter instead of sliver erosion, reach 0.38×) and skips
 *   extremities (head/hands/feet/forearms/wrists), ornaments, and absent slots in `shareOut` so ribbons attach to torso/hem/belt/skirt/armor/legs.
 * - When `options?.excludeOutsideMask` is supplied, excludes those far-outside pixels from `anyOutside` so body/limb slots do not duplicate a torso-mounted back accessory.
 */
export function extractFreePartsFromPose(
  input: Drawn,
  freeBoxes: ReadonlyMap<string, PartPlacement>,
  options?: ExtractFreePartsOptions,
): FreePoseExtraction {
  const { frame, originals, template, doc } = input;
  const { width, height } = frame.guide;
  const hints = anatomicalHintsFromFrame(template, doc, frame, originals);
  const parts = new Map<string, RgbaImage>();
  const placements = new Map<string, PartPlacement>(freeBoxes);
  const coverage = new Map<string, number>();
  const absentRegions = new Set<string>();
  const occludedMasks = new Map<string, Mask>();
  const absentMasks = new Map<string, Mask>();
  const lined = lineUp(input);
  const { sameShape, pose, maps, solid, character, drawn, alignment } = lined;
  if (!sameShape || alignment.matched < MIN_MATCH) {
    return { matched: false, parts, placements, coverage, hints, absentRegions, occludedMasks, absentMasks, alignment, drawn };
  }
  const box = boxOf(character);
  if (!box) {
    return { matched: false, parts, placements, coverage, hints, absentRegions, occludedMasks, absentMasks, alignment, drawn };
  }

  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  const there = headThere(input, lined);
  // Build unified pose-space head mask: prefer face-detected `headThere`, and when `cutHeadOff` returns null
  // (e.g. pale/anime/masked/helmeted characters) fall back to the exact `headFromPose` extraction used by `findGrowth`
  // so hair/headpieces baked into HEAD are always excluded from limbs/hands and duplicate head-bone slots are caught.
  let headMaskPose: Uint8Array | null = there ? there.cut.bits : null;
  if (!headMaskPose) {
    const headOrnaments = new Set(maps.filter((map) => isOrnament(template, map.regionName)).map((map) => map.slot + 1));
    const headOwnSlots = new Set([...onHead].map((slot) => slot + 1));
    const headAnyOutside = maskOf(width, height, (at) => {
      if (solid.bits[at]) return false;
      const [px, py] = alignment.toPose((at % width) + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
      return px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px] === 1;
    });
    const hairOwner = shareOut(headAnyOutside, solid, frame.slotAt, headOrnaments);
    const crisp = cleanColours(pose, drawn, 1.5);
    let projected: Uint8Array | null = null;
    const seenHeadRegions = new Set<string>();
    for (const map of maps) {
      if (!isHead(template, map.regionName) || seenHeadRegions.has(map.regionName)) continue;
      seenHeadRegions.add(map.regionName);
      const headOrig = originals.get(map.regionName);
      if (!headOrig) continue;
      const pic = headFromPose(headOrig, map, drawn, hairOwner, frame.slotAt, headOwnSlots, headOrnaments, alignment.toPose, crisp);
      if (!pic) continue;
      if (!projected) projected = new Uint8Array(width * height);
      const hp = headPlacement(headOrig);
      for (let py = 0; py < pic.height; py += 1) for (let px = 0; px < pic.width; px += 1) {
        if (pic.rgba[(py * pic.width + px) * 4 + 3] < 128) continue;
        const [gx, gy] = map.toGuide((px + 0.5) / DETAIL + hp.offsetX, (py + 0.5) / DETAIL + hp.offsetY);
        const [ox, oy] = alignment.toPose(gx, gy).map(Math.floor);
        if (ox >= 0 && oy >= 0 && ox < width && oy < height) projected[oy * width + ox] = 1;
      }
    }
    headMaskPose = projected;
  }

  // Pass 1: Detect absent non-core character regions (and head-bone child slots already absorbed into HEAD)
  // before shareOut so absent armor plates or template head hair/beards/feathers/ornaments never duplicate HEAD.
  for (const regionName of freeBoxes.keys()) {
    const original = originals.get(regionName);
    const uses = maps.filter((map) => map.regionName === regionName);
    if (!original || !uses.length) continue;
    const isOnHeadExtra = !isHead(template, regionName)
      && uses.every((map) => onHead.has(map.slot))
      && !FACIAL_FEATURE_NAME.test(regionName);
    if (isOnHeadExtra && headMaskPose !== null) {
      absentRegions.add(regionName);
      continue;
    }
    if (isCoreAnatomy(template, regionName)) continue;
    let origTotal = 0, bgTotal = 0, bodyTotal = 0, tmplVis = 0, visBg = 0, visBody = 0;
    for (let oy = 0; oy < original.height; oy += 1) for (let ox = 0; ox < original.width; ox += 1) {
      if (original.rgba[(oy * original.width + ox) * 4 + 3] < 128) continue;
      origTotal += 1;
      const u = ox + 0.5, v = oy + 0.5;
      let isFront = false, frontChar = false, frontBody = false, anyChar = false, anyBody = false;
      for (const map of uses) {
        const [gx, gy] = map.toGuide(u, v);
        const ix = Math.floor(gx), iy = Math.floor(gy);
        if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
        const idx = iy * width + ix;
        const mine = map.slot + 1;
        const [px, py] = alignment.toPose(gx, gy).map(Math.floor);
        const inChar = px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px] === 1;
        const inHeadMask = inChar && headMaskPose !== null && headMaskPose[py * width + px] === 1;
        const isExclHead = !onHead.has(map.slot) && inHeadMask;
        const inBody = inChar && !isExclHead;
        if (inChar) anyChar = true;
        if (inBody) anyBody = true;
        if (frame.slotAt[idx] === mine) {
          isFront = true;
          if (inChar) frontChar = true;
          if (inBody) frontBody = true;
          break;
        }
      }
      const pixelInChar = isFront ? frontChar : anyChar;
      const pixelInBody = isFront ? frontBody : anyBody;
      if (!pixelInChar) bgTotal += 1;
      if (pixelInBody) bodyTotal += 1;
      if (isFront) {
        tmplVis += 1;
        if (!frontChar) visBg += 1;
        if (frontBody) visBody += 1;
      }
    }
    if (!origTotal) continue;
    const bgShare = bgTotal / origTotal;
    const bodyShare = bodyTotal / origTotal;
    const visShare = tmplVis / origTotal;
    const visBodyShare = visBody / origTotal;
    const visNonHead = visBg + visBody;
    const visBgOfNonHead = visNonHead ? visBg / visNonHead : 0;
    const visBgOfAll = tmplVis ? visBg / tmplVis : 0;
    const visibleEmpty = visShare >= 0.15 && visBgOfNonHead >= 0.75 && visBgOfAll >= 0.65 && visBodyShare < 0.15 && bgShare >= 0.5;
    const occludedEmpty = bgShare >= 0.5 && bodyShare <= 0.12 && visBodyShare <= 0.05;
    if (visibleEmpty || occludedEmpty) absentRegions.add(regionName);
  }

  // Pass 2: Compute outside-silhouette mask (excluding head pixels and any separate back-accessory mask) and shareOut.
  const excludeOutside = options?.excludeOutsideMask;
  const excludeOutsideBits = excludeOutside && excludeOutside.width === width && excludeOutside.height === height
    ? excludeOutside.bits
    : null;
  const hasExcludeOutside = Boolean(excludeOutsideBits && excludeOutsideBits.some((bit) => bit !== 0));
  const activeClothChains = options?.clothChains && options.clothChains.size > 0 && !hasExcludeOutside
    ? options.clothChains
    : null;
  const anyOutside = maskOf(width, height, (at) => {
    if (solid.bits[at]) return false;
    if (excludeOutsideBits && excludeOutsideBits[at] === 1) return false;
    const [px, py] = alignment.toPose((at % width) + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
    if (px < 0 || py < 0 || px >= width || py >= height || drawn.bits[py * width + px] !== 1) return false;
    if (headMaskPose && headMaskPose[py * width + px] === 1) return false;
    return true;
  });
  const outside = limitFreeOutside(
    dropMaskSpecks(anyOutside, MIN_FREE_OUTSIDE_SPECK_PX),
    solid,
    Math.max(12, Math.round(FREE_OUTSIDE_REACH_SHARE * (box.maxY - box.minY + 1))),
  );
  // Protect ONLY genuine locally-adjacent cloth-chain slots (never tails, wings, dark linings, or hair extras!)
  // from being marked absent when outside ribbons/sashes actually protrude adjacent to that slot's own bounds.
  if (activeClothChains && absentRegions.size > 0) {
    const NON_RESCUABLE_CHAIN_RE = /(?:weiba|tail|wing|chibang|erduo|anbu|neichen|lining|rongmao|maoqiu|jiaoshen|hudiejie|lingdang)/iu;
    const padPx = Math.max(24, Math.round(0.06 * (box.maxY - box.minY + 1)));
    for (const regionName of [...absentRegions]) {
      const chain = activeClothChains.get(regionName);
      if (!chain) continue;
      if (NON_RESCUABLE_CHAIN_RE.test(regionName)) continue;
      const role = template.custom?.rigProfile?.partRoles?.[regionName]?.anatomyRole;
      if (role === 'tail' || role === 'wing' || role === 'ornament' || role === 'front_hair' || role === 'back_hair') continue;
      const uses = maps.filter((m) => m.regionName === regionName);
      if (!uses.length) continue;
      const original = originals.get(regionName);
      if (!original) continue;
      // Compute this chain's own projected bounding box in guide space and count nearby outside pixels ONLY inside that neighborhood!
      let minGX = width, minGY = height, maxGX = -1, maxGY = -1;
      for (const map of uses) {
        for (const [u, v] of [[0, 0], [original.width, 0], [original.width, original.height], [0, original.height]] as const) {
          const [gx, gy] = map.toGuide(u, v);
          if (gx < minGX) minGX = gx;
          if (gx > maxGX) maxGX = gx;
          if (gy < minGY) minGY = gy;
          if (gy > maxGY) maxGY = gy;
        }
      }
      if (maxGX < minGX) continue;
      const x0 = Math.max(0, Math.floor(minGX - padPx));
      const x1 = Math.min(width - 1, Math.ceil(maxGX + padPx));
      const y0 = Math.max(0, Math.floor(minGY - padPx));
      const y1 = Math.min(height - 1, Math.ceil(maxGY + padPx));
      let localOutside = 0;
      for (let y = y0; y <= y1; y += 1) {
        const row = y * width;
        for (let x = x0; x <= x1; x += 1) {
          if (outside.bits[row + x]) localOutside += 1;
        }
      }
      if (localOutside >= 160) absentRegions.delete(regionName);
    }
  }
  const skipped = new Set(
    maps
      .filter((map) => (
        isOrnament(template, map.regionName)
        || isExtremityForOutsideGrowth(template, map.regionName)
        || absentRegions.has(map.regionName)
      ))
      .map((map) => map.slot + 1),
  );
  const owner = activeClothChains
    ? shareOutWithClothPriority(outside, solid, frame, maps, skipped, activeClothChains, box)
    : shareOut(outside, solid, frame.slotAt, skipped);
  const owning = new Set<number>();
  for (let at = 0; at < owner.length; at += 1) if (owner[at]) owning.add(owner[at]);
  const clean = cleanColours(pose, drawn, 2);

  // Pass 3: Compute adaptive per-part placement, occluded/absent masks, and 2× pose cutouts.
  for (const [regionName, fallbackBox] of freeBoxes) {
    const original = originals.get(regionName);
    const uses = maps.filter((map) => map.regionName === regionName);
    if (!original || !uses.length) {
      placements.set(regionName, fallbackBox);
      continue;
    }
    const isAnchor = isJointAnchor(template, regionName);
    const isClothChain = Boolean(activeClothChains?.has(regionName));
    const isAbsent = absentRegions.has(regionName);
    const grownBounds = !isAnchor && !isAbsent && uses.some((map) => owning.has(map.slot + 1))
      ? findGrownBounds(original, uses, owner, solid, drawn, alignment, onHead, headMaskPose, isClothChain)
      : null;
    const placement = adaptiveFreePlacement(original, grownBounds, { isAnchor, isClothChain });
    placements.set(regionName, placement);

    const buildSlotMasks = (boxPlacement: PartPlacement): { occluded: Mask; absent: Mask } => {
      const occBits = new Uint8Array(boxPlacement.width * boxPlacement.height);
      const absBits = new Uint8Array(boxPlacement.width * boxPlacement.height);
      for (let y = 0; y < boxPlacement.height; y += 1) for (let x = 0; x < boxPlacement.width; x += 1) {
        const u = x + 0.5 + boxPlacement.offsetX, v = y + 0.5 + boxPlacement.offsetY;
        const ox = Math.floor(u), oy = Math.floor(v);
        if (ox < 0 || oy < 0 || ox >= original.width || oy >= original.height || original.rgba[(oy * original.width + ox) * 4 + 3] < 64) continue;
        let anyVisibleBody = false, anyOccludedOnChar = false;
        for (const map of uses) {
          const [gx, gy] = map.toGuide(u, v);
          const ix = Math.floor(gx), iy = Math.floor(gy);
          if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
          const idx = iy * width + ix;
          const mine = map.slot + 1;
          const [px, py] = alignment.toPose(gx, gy).map(Math.floor);
          const inPose = px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px] === 1;
          if (!inPose) continue;
          const isFront = frame.slotAt[idx] === mine;
          const isExclHead = !onHead.has(map.slot) && headMaskPose !== null && headMaskPose[py * width + px] === 1;
          if (isFront && !isExclHead) { anyVisibleBody = true; break; }
          anyOccludedOnChar = true;
        }
        const at = y * boxPlacement.width + x;
        if (!anyVisibleBody) {
          if (anyOccludedOnChar) occBits[at] = 1;
          else absBits[at] = 1;
        }
      }
      return {
        occluded: { width: boxPlacement.width, height: boxPlacement.height, bits: occBits },
        absent: { width: boxPlacement.width, height: boxPlacement.height, bits: absBits },
      };
    };

    if (isAbsent) {
      const masks = buildSlotMasks(placement);
      occludedMasks.set(regionName, masks.occluded);
      absentMasks.set(regionName, masks.absent);
      coverage.set(regionName, 0);
      continue;
    }

    const w = placement.width * FREE_POSE_DETAIL, h = placement.height * FREE_POSE_DETAIL;
    const out = createImage(w, h);
    const onOrigMask = new Uint8Array(w * h);
    let origTotal = 0;
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const u = (x + 0.5) / FREE_POSE_DETAIL + placement.offsetX;
      const v = (y + 0.5) / FREE_POSE_DETAIL + placement.offsetY;
      const ox = Math.floor(u), oy = Math.floor(v);
      const pixel = y * w + x;
      if (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3] >= 128) {
        origTotal += 1;
        onOrigMask[pixel] = 1;
      }
      for (const map of uses) {
        const [gx, gy] = map.toGuide(u, v);
        const ix = Math.floor(gx), iy = Math.floor(gy);
        if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
        const idx = iy * width + ix;
        const mine = map.slot + 1;
        const isFront = frame.slotAt[idx] === mine;
        const isOwnedGrowth = !solid.bits[idx] && owner[idx] === mine;
        if (!isFront && !isOwnedGrowth) continue;
        const [px, py] = alignment.toPose(gx, gy).map(Math.floor);
        if (px < 0 || py < 0 || px >= width || py >= height || drawn.bits[py * width + px] !== 1) continue;
        if (!onHead.has(map.slot) && headMaskPose && headMaskPose[py * width + px] === 1) continue;
        const to = pixel * 4;
        const from = (py * width + px) * 4;
        out.rgba.set(clean.rgba.subarray(from, from + 3), to);
        out.rgba[to + 3] = 255;
        break;
      }
    }
    const isCore = isCoreAnatomy(template, regionName);
    const pruned = pruneFreePoseCutout(out, onOrigMask, origTotal, { isClothChain, isCore });
    coverage.set(regionName, pruned.share);
    let keepCutout = pruned.keep;
    let masks = buildSlotMasks(placement);
    let mutatedMasks = false;
    // Joint-anchor (hands/feet) & core-limb joint-connection protection:
    // 1) Hands/feet must only paste a pose cutout when the pose hand/foot squarely covers the anchor (>=55%, <=38% absent);
    //    otherwise fall back to a complete unbroken faint silhouette so shifted wrists/hair never corrupt a hand slot.
    // 2) Core limbs/torso never get wrist/ankle/joint ends erased by absentMask; missing pixels stay as faint occluded guide.
    let origSolid1x = 0, origAbs1x = 0;
    for (let my = 0; my < placement.height; my += 1) for (let mx = 0; mx < placement.width; mx += 1) {
      const ox = Math.floor(mx + 0.5 + placement.offsetX), oy = Math.floor(my + 0.5 + placement.offsetY);
      if (ox < 0 || oy < 0 || ox >= original.width || oy >= original.height || original.rgba[(oy * original.width + ox) * 4 + 3] < 64) continue;
      origSolid1x += 1;
      if (masks.absent.bits[my * placement.width + mx]) origAbs1x += 1;
    }
    const origAbsShare = origSolid1x ? origAbs1x / origSolid1x : 0;
    if (isAnchor && keepCutout && (pruned.share < 0.55 || origAbsShare > 0.38)) {
      keepCutout = false;
    }
    if (keepCutout) {
      const minPixels = Math.min(
        MIN_FREE_POSE_PIXELS * FREE_POSE_DETAIL * FREE_POSE_DETAIL,
        Math.max(24 * FREE_POSE_DETAIL * FREE_POSE_DETAIL, origTotal * 0.5),
      );
      const minOrigSide = Math.min(original.width, original.height);
      const aspect = Math.max(original.width, original.height) / Math.max(1, minOrigSide);
      const retreatRadius1x = isAnchor
        ? (minOrigSide < 36 ? 1 : 2)
        : minOrigSide >= 45
          ? SEAM_RETREAT_MAX_PX
          : Math.max(SEAM_RETREAT_MIN_PX, Math.round(minOrigSide * 0.09));
      const retreatRadius2x = Math.round(retreatRadius1x * FREE_POSE_DETAIL);
      const minRetreatPixels = isAnchor ? Math.min(minPixels, Math.round(origTotal * 0.25)) : minPixels;
      const poseSample = (x: number, y: number) => {
        const u = (x + 0.5) / FREE_POSE_DETAIL + placement.offsetX;
        const v = (y + 0.5) / FREE_POSE_DETAIL + placement.offsetY;
        for (const map of uses) {
          const [gx, gy] = map.toGuide(u, v);
          const [px, py] = alignment.toPose(gx, gy).map(Math.floor);
          if (px >= 0 && py >= 0 && px < width && py < height) {
            const pIdx = (py * width + px) * 4;
            return { inPose: drawn.bits[py * width + px] === 1, r: pose.rgba[pIdx], g: pose.rgba[pIdx + 1], b: pose.rgba[pIdx + 2] };
          }
        }
        return { inPose: false, r: 0, g: 0, b: 0 };
      };
      const edgeMetrics = classifyFreeCutoutEdges(out, masks.occluded, poseSample);
      if (shouldRejectCutoutEdges(edgeMetrics, { isClothChain, isAnchor, aspect, coverage: pruned.share })) {
        keepCutout = false;
      } else {
        const allowZeroFallback = isAnchor
          || edgeMetrics.occlusionCutShare < 0.3
          || (isCore && pruned.share >= 0.45 && edgeMetrics.occlusionCutShare < MAX_CORE_RETAINED_CUT_SHARE);
        const retreated = retreatCutEdges(
          out,
          masks.occluded,
          masks.absent,
          edgeMetrics.occBoundarySeed,
          retreatRadius2x,
          minRetreatPixels,
          { allowZeroFallback },
        );
        if (retreated.keep && retreated.retreated > 0) mutatedMasks = true;
        if (!retreated.keep || shouldRejectCutoutEdges(edgeMetrics, {
          isClothChain, isAnchor, aspect, coverage: pruned.share, postRetreatRatio: retreated.remainingRatio,
        })) {
          keepCutout = false;
        }
      }
    }
    // Placement policy on fallback to faint silhouette:
    // - Non-cloth slots tighten back to tight/anchor box so blank expansion room does not invite hallucination.
    // - Cloth-chain slots retain smooth directional growth bounds when real outside cloth exists on their side,
    //   or clean moderate cloth room (freePlacement 0.25×) when falling back without outside bounds.
    let finalPlacement = placement;
    if (!keepCutout) {
      if (isClothChain) {
        finalPlacement = grownBounds ? placement : freePlacement(original);
      } else if (grownBounds) {
        finalPlacement = adaptiveFreePlacement(original, null, { isAnchor, isClothChain: false });
      }
      if (finalPlacement !== placement || mutatedMasks) masks = buildSlotMasks(finalPlacement);
      // Keep fallback faint silhouettes unbroken: clear absentMask if subtracting it would split or wipe > 50% of the guide.
      if (masks.absent.bits.includes(1) && !canApplyAbsentMask(layInto(original, finalPlacement), masks.absent)) {
        masks.absent.bits.fill(0);
      }
    }
    if (isAnchor) {
      // Never erase any part of a hand/foot anchor guide with absentMask.
      masks.absent.bits.fill(0);
    } else if (isCore) {
      // Never erase wrist/ankle/shoulder/hip stems on core anatomy with absentMask; convert missing pixels
      // into faint occluded guide so arms, legs, and torso always connect seamlessly across joints.
      for (let i = 0; i < masks.absent.bits.length; i += 1) {
        if (masks.absent.bits[i]) {
          masks.absent.bits[i] = 0;
          masks.occluded.bits[i] = 1;
        }
      }
    }
    placements.set(regionName, finalPlacement);
    occludedMasks.set(regionName, masks.occluded);
    absentMasks.set(regionName, masks.absent);
    if (keepCutout) parts.set(regionName, out);
  }
  return { matched: true, parts, placements, coverage, hints, absentRegions, occludedMasks, absentMasks, alignment, drawn };
}

/** The median of every channel along the picture's rim: the background a pose image was drawn on. */
function rimColour({ width, height, rgba }: RgbaImage): [number, number, number, number] {
  const rim: number[] = [];
  for (let x = 0; x < width; x += 1) for (const y of [0, height - 1]) rim.push((y * width + x) * 4);
  for (let y = 0; y < height; y += 1) for (const x of [0, width - 1]) rim.push((y * width + x) * 4);
  return [0, 1, 2, 3].map((channel) => rim.map((at) => rgba[at + channel]).sort((a, b) => a - b)[rim.length >> 1]) as [number, number, number, number];
}

/**
 * A pose image the user gave, of another shape than the template's picture (`width` × `height`): given room at the sides,
 * or above and below, in its own background, so that it lines up with that picture. As it is when it has that shape already.
 */
export function framePose(pose: RgbaImage, width: number, height: number): RgbaImage {
  if (Math.abs(pose.width / pose.height * height / width - 1) <= MAX_ASPECT_ERROR) return pose;
  const wide = pose.width / pose.height > width / height;
  const framed = createImage(wide ? pose.width : Math.round(pose.height * width / height), wide ? Math.round(pose.width * height / width) : pose.height, rimColour(pose));
  writeInside(framed, pose, (framed.width - pose.width) >> 1, (framed.height - pose.height) >> 1);
  return framed;
}

/** Darker than any cloth, the new edge is drawn in the outline colour this many pixels wide. */
const EVEN_OUTLINE = 1.5;

/**
 * Box blur (two passes each way, `radius` px) of the `made` pixels of an RGB picture, from the `inside` pixels around
 * them: the rest keep their colours and feed the made-up ones.
 */
export function smoothMadeUp(rgb: Uint8Array, width: number, height: number, inside: (at: number) => boolean, made: (at: number) => boolean, radius: number): void {
  const source = new Float32Array(rgb), weight = new Float32Array(width * height), changing = new Uint8Array(width * height);
  for (let at = 0; at < weight.length; at += 1) { weight[at] = inside(at) ? 1 : 0; changing[at] = made(at) ? 1 : 0; }
  const pass = (along: number, across: number, step: number, line: number) => {
    const sums = new Float32Array((along + 1) * 4), out = source.slice();
    for (let row = 0; row < across; row += 1) {
      for (let k = 0; k < along; k += 1) {
        const at = row * line + k * step, w = weight[at];
        for (let channel = 0; channel < 3; channel += 1) sums[(k + 1) * 4 + channel] = sums[k * 4 + channel] + source[at * 3 + channel] * w;
        sums[(k + 1) * 4 + 3] = sums[k * 4 + 3] + w;
      }
      for (let k = 0; k < along; k += 1) {
        const at = row * line + k * step;
        if (!changing[at]) continue;
        const from = Math.max(0, k - radius), to = Math.min(along, k + radius + 1), count = sums[to * 4 + 3] - sums[from * 4 + 3];
        if (count > 0) for (let channel = 0; channel < 3; channel += 1) out[at * 3 + channel] = (sums[to * 4 + channel] - sums[from * 4 + channel]) / count;
      }
    }
    source.set(out);
  };
  for (let round = 0; round < 2; round += 1) { pass(width, height, 1, width); pass(height, width, width, 1); }
  for (let at = 0; at < weight.length; at += 1) if (changing[at]) for (let channel = 0; channel < 3; channel += 1) rgb[at * 3 + channel] = Math.round(source[at * 3 + channel]);
}

/**
 * One part grown by `share` of its own size all round, for when there is no pose image to follow. The new cloth takes the
 * colour of the part a little way in, its old outline is painted over (else the model draws a seam there), and the new
 * edge gets the part's own outline colour. Null when it is empty or would grow by less than a pixel.
 */
export function widenEvenly(original: RgbaImage, share: number): WidenedPart | null {
  const reach = share * Math.sqrt(original.width * original.height);
  if (reach < 1) return null;
  const pad = Math.ceil(reach) + 2, width = original.width + 2 * pad, height = original.height + 2 * pad;
  const from = (at: number) => { const x = at % width - pad, y = Math.floor(at / width) - pad; return x >= 0 && y >= 0 && x < original.width && y < original.height ? (y * original.width + x) * 4 : -1; };
  const solid = maskOf(width, height, (at) => { const index = from(at); return index >= 0 && original.rgba[index + 3] >= 128; });
  if (!solid.bits.includes(1)) return null;
  const away = distanceFrom(solid), shape = maskOf(width, height, (at) => away[at] <= reach), depth = distanceFrom(inverse(solid));
  let deepest = 0;
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at]) deepest = Math.max(deepest, depth[at]);
  // The cloth's colour: what lies inside the outline, spread outward pixel by pixel.
  const keep = Math.min(3, deepest), colours = new Uint8Array(width * height * 3), coloured = new Uint8Array(width * height), queue: number[] = [];
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at] && depth[at] >= keep) { colours.set(original.rgba.subarray(from(at), from(at) + 3), at * 3); coloured[at] = 1; queue.push(at); }
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) if (next >= 0 && next < coloured.length && !coloured[next] && shape.bits[next]) { colours.copyWithin(next * 3, at * 3, at * 3 + 3); coloured[next] = 1; queue.push(next); }
  }
  // Copied pixel by pixel the colours run out in streaks, which the model would draw: the made-up ones are blurred, over the cloth only.
  smoothMadeUp(colours, width, height, (at) => coloured[at] === 1, (at) => coloured[at] === 1 && !(solid.bits[at] && depth[at] >= keep), Math.max(2, Math.min(8, Math.round(reach / 3))));
  // The outline colour: what the part has along its own edge.
  const edge: number[] = [];
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at] && depth[at] <= 1.5) edge.push(from(at));
  const line = [0, 1, 2].map((channel) => edge.map((index) => original.rgba[index + channel]).sort((a, b) => a - b)[edge.length >> 1] ?? 0);
  const newDepth = distanceFrom(inverse(shape));
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let at = 0; at < shape.bits.length; at += 1) if (shape.bits[at]) { const x = at % width, y = Math.floor(at / width); minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const image = createImage(maxX - minX + 1, maxY - minY + 1);
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    const at = (y + minY) * width + x + minX, to = (y * image.width + x) * 4;
    if (!shape.bits[at]) continue;
    // A thin piece standing apart from the rest may have no cloth colour of its own: it stays as it is.
    if (solid.bits[at] && ((depth[at] >= keep && newDepth[at] > EVEN_OUTLINE) || !coloured[at])) image.rgba.set(original.rgba.subarray(from(at), from(at) + 4), to);
    else {
      image.rgba.set(newDepth[at] <= EVEN_OUTLINE || !coloured[at] ? line : colours.subarray(at * 3, at * 3 + 3), to);
      // A soft outer rim: the share of the 3 × 3 pixels around that are filled. The part's own pixels are kept as they are.
      let filled = 0;
      if (newDepth[at] <= 1) for (let sy = -1; sy <= 1; sy += 1) for (let sx = -1; sx <= 1; sx += 1) filled += shape.bits[at + sy * width + sx];
      image.rgba[to + 3] = newDepth[at] <= 1 ? Math.round(255 * filled / 9) : 255;
    }
  }
  return { image, placement: { width: image.width, height: image.height, offsetX: minX - pad, offsetY: minY - pad } };
}

/** Every part of the template that can be widened, grown by `share` all round (widenEvenly); `originals` are the redrawn parts' original pictures. */
export function growEvenly(template: StaticTemplate, originals: Map<string, RgbaImage>, share: number): Map<string, WidenedPart> {
  const parts = new Map<string, WidenedPart>();
  for (const { regionName, lane } of classifyParts(template)) {
    const original = originals.get(regionName);
    if (lane !== 'character' || !original || !canWiden(template, regionName)) continue;
    const widened = widenEvenly(original, share);
    if (widened) parts.set(regionName, widened);
  }
  return parts;
}

/**
 * Places a part version image (drawn at `from`, scaled by `scale`) into the target box `to` (scaled by `scale`).
 * - `fill = false` (default): keeps existing pixels untouched and leaves any newly expanded area transparent.
 * - `fill = true`: fills newly expanded pixels inside `targetShape` (at `to`) with the version's smoothed interior colours
 *   and its median edge colour along the new outer rim, repainting only the old rim pixels adjacent to newly added cloth.
 * When `from` extends past `to` (shrinking back to a smaller box), pixels outside `to` are cropped and clamped to `targetShape`'s alpha.
 */
export function placePartVersion(input: {
  image: RgbaImage;
  from: PartPlacement;
  to: PartPlacement;
  targetShape: RgbaImage;
  scale?: number;
  fill?: boolean;
}): RgbaImage {
  const { image, from, to, targetShape, scale = 1, fill = false } = input;
  const sameBox = from.width === to.width && from.height === to.height && from.offsetX === to.offsetX && from.offsetY === to.offsetY;
  if (sameBox && !fill) return image;
  const width = Math.round(to.width * scale), height = Math.round(to.height * scale);
  const dx = Math.round((from.offsetX - to.offsetX) * scale), dy = Math.round((from.offsetY - to.offsetY) * scale);
  const laid = createImage(width, height);
  writeInside(laid, image, dx, dy);
  const shapeImg = targetShape.width === width && targetShape.height === height ? targetShape : resizeRgba(targetShape, width, height);
  const clipped = dx < 0 || dy < 0 || dx + image.width > width || dy + image.height > height;
  if (clipped) {
    for (let at = 3; at < laid.rgba.length; at += 4) if (shapeImg.rgba[at] < laid.rgba[at]) laid.rgba[at] = shapeImg.rgba[at];
  }
  if (!fill) return laid;
  const shape = maskOf(width, height, (at) => shapeImg.rgba[at * 4 + 3] >= 128);
  const solid = maskOf(width, height, (at) => laid.rgba[at * 4 + 3] >= 128);
  if (!solid.bits.includes(1) || !shape.bits.includes(1)) return laid;
  const added = maskOf(width, height, (at) => shape.bits[at] === 1 && solid.bits[at] === 0);
  if (!added.bits.includes(1)) return laid;
  const depth = distanceFrom(inverse(solid)), newDepth = distanceFrom(inverse(shape)), nearNew = distanceFrom(added);
  let deepest = 0;
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at]) deepest = Math.max(deepest, depth[at]);
  const keep = Math.min(3 * scale, deepest), rimReach = 2.5 * scale, outlineWidth = EVEN_OUTLINE * scale;
  const colours = new Uint8Array(width * height * 3), coloured = new Uint8Array(width * height), queue: number[] = [];
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at] && depth[at] >= keep) {
    colours.set(laid.rgba.subarray(at * 4, at * 4 + 3), at * 3); coloured[at] = 1; queue.push(at);
  }
  // Spread interior colours through every shape pixel so new cloth matches the version being widened.
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) {
      if (next >= 0 && next < coloured.length && !coloured[next] && shape.bits[next]) {
        colours.copyWithin(next * 3, at * 3, at * 3 + 3); coloured[next] = 1; queue.push(next);
      }
    }
  }
  let maxDist = 0;
  const away = distanceFrom(solid);
  for (let at = 0; at < added.bits.length; at += 1) if (added.bits[at]) maxDist = Math.max(maxDist, away[at]);
  smoothMadeUp(colours, width, height, (at) => coloured[at] === 1, (at) => coloured[at] === 1 && !(solid.bits[at] && depth[at] >= keep), Math.max(2, Math.min(8 * scale, Math.round(maxDist / 3))));
  const edge: number[] = [];
  for (let at = 0; at < depth.length; at += 1) if (solid.bits[at] && depth[at] <= 1.5 * scale) edge.push(at * 4);
  const line = [0, 1, 2].map((channel) => edge.map((index) => laid.rgba[index + channel]).sort((a, b) => a - b)[edge.length >> 1] ?? 0);
  const out = createImage(width, height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x, toPx = at * 4;
    if (!shape.bits[at]) {
      if (solid.bits[at]) out.rgba.set(laid.rgba.subarray(toPx, toPx + 4), toPx);
      continue;
    }
    const repaint = added.bits[at] === 1 || (nearNew[at] <= rimReach && (depth[at] < keep || newDepth[at] <= outlineWidth));
    if (!repaint || !coloured[at]) {
      out.rgba.set(laid.rgba.subarray(toPx, toPx + 4), toPx);
      continue;
    }
    const isOuter = newDepth[at] <= outlineWidth;
    out.rgba.set(isOuter ? line : colours.subarray(at * 3, at * 3 + 3), toPx);
    if (added.bits[at] === 1 && newDepth[at] <= 1) {
      let filled = 0;
      for (let sy = -1; sy <= 1; sy += 1) for (let sx = -1; sx <= 1; sx += 1) {
        const nx = x + sx, ny = y + sy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) filled += shape.bits[ny * width + nx];
      }
      out.rgba[toPx + 3] = Math.round((255 * filled) / 9);
    } else out.rgba[toPx + 3] = 255;
  }
  return out;
}

/**
 * Geometric jaw-arc head mask fallback in Pose Image space around `(chinPose, skull)` when neither `cutHeadOff`
 * (warm bare skin) nor `headFromPose` (dark outline break) succeeded — e.g. blindfolds, masks, pale/demon skin,
 * or dark hair resting over dark collars. Flood-fills `drawn` upward from the cranium core above the jaw arc
 * so shoulders and chest are excluded cleanly while face, headwear, bangs, and topknots are 100% preserved.
 */
function geometricPoseHeadMask(
  pose: RgbaImage,
  drawn: Mask,
  chinPose: [number, number],
  skull: number,
): Uint8Array | null {
  const { width, height, rgba } = pose;
  const cx = chinPose[0];
  const cy = chinPose[1];
  const maxHalfW = 2.6 * skull;
  const minY = Math.max(0, Math.floor(cy - 4.4 * skull));
  const maxY = Math.min(height - 1, Math.ceil(cy + 0.16 * skull));
  const minX = Math.max(0, Math.floor(cx - maxHalfW));
  const maxX = Math.min(width - 1, Math.ceil(cx + maxHalfW));
  if (maxX <= minX || maxY <= minY) return null;

  const jawLimitY = new Int32Array(width).fill(-1);
  for (let x = minX; x <= maxX; x += 1) {
    const adx = Math.abs(x + 0.5 - cx);
    if (adx <= 0.72 * skull) {
      let cutY = Math.round(cy + 0.05 * skull);
      const scanFrom = Math.max(minY, Math.round(cy - 0.18 * skull));
      const scanTo = Math.min(height - 1, Math.round(cy + 0.14 * skull));
      let darkestY = -1;
      let darkestLuma = 92;
      for (let y = scanFrom; y <= scanTo; y += 1) {
        const at = y * width + x;
        if (!drawn.bits[at]) continue;
        const idx = at * 4;
        const luma = 0.3 * rgba[idx] + 0.59 * rgba[idx + 1] + 0.11 * rgba[idx + 2];
        if (luma < darkestLuma) {
          darkestLuma = luma;
          darkestY = y;
        }
      }
      if (darkestY >= 0) cutY = darkestY;
      jawLimitY[x] = Math.min(height - 1, cutY);
    } else {
      const t = Math.min(1, (adx - 0.72 * skull) / Math.max(1, 1.15 * skull));
      jawLimitY[x] = Math.min(height - 1, Math.round(cy + (0.03 - 0.22 * t) * skull));
    }
  }

  const coreCy = cy - 1.08 * skull;
  const coreR2 = (0.88 * skull) * (0.88 * skull);
  const bits = new Uint8Array(width * height);
  const queue: number[] = [];
  for (let y = Math.max(minY, Math.floor(coreCy - 0.9 * skull)); y <= Math.min(maxY, Math.ceil(coreCy + 0.9 * skull)); y += 1) {
    const dy = y + 0.5 - coreCy;
    for (let x = Math.max(minX, Math.floor(cx - 0.9 * skull)); x <= Math.min(maxX, Math.ceil(cx + 0.9 * skull)); x += 1) {
      if (y > jawLimitY[x]) continue;
      const dx = x + 0.5 - cx;
      if (dx * dx + dy * dy > coreR2) continue;
      const at = y * width + x;
      if (drawn.bits[at] === 1 && !bits[at]) {
        bits[at] = 1;
        queue.push(at);
      }
    }
  }
  if (!queue.length) return null;

  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head];
    const x = at % width;
    const y = (at - x) / width;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < minX || nx > maxX || ny < minY || ny > jawLimitY[nx]) continue;
      const next = ny * width + nx;
      if (!bits[next] && drawn.bits[next] === 1) {
        bits[next] = 1;
        queue.push(next);
      }
    }
  }

  const minPixels = Math.max(64, Math.round(0.22 * Math.PI * skull * skull));
  return queue.length >= minPixels ? bits : null;
}

/**
 * Pure-CPU 3-tier Pose-Head extractor for pre-anchoring active idle `HEAD` slots on `free`-mode parts sheets
 * and for post-generation Pose-vs-Head horizontal facing verification (`alignHeadFacingToPose`).
 * Supports mannequin-assisted alignment for slim/wide cross-structure outfits and never drops blindfolded,
 * masked, pale/demon-skinned, or dark-haired characters.
 */
export function extractPoseHeadsForRig(
  input: Drawn & { mannequinGuide?: RgbaImage },
): Map<string, RgbaImage> {
  const { width, height } = input.frame.guide;
  const framedPose = Math.abs((input.pose.width / input.pose.height) * (height / width) - 1) <= MAX_ASPECT_ERROR
    ? input.pose
    : framePose(input.pose, width, height);
  const normalizedInput: Drawn = framedPose === input.pose ? input : { ...input, pose: framedPose };
  const lined = lineUp(normalizedInput);
  const { pose, maps, solid, character, drawn } = lined;
  let { alignment } = lined;

  if (input.mannequinGuide) {
    const mg = input.mannequinGuide.width === width && input.mannequinGuide.height === height
      ? input.mannequinGuide
      : resizeRgba(input.mannequinGuide, width, height);
    const bg: [number, number, number] = [mg.rgba[0], mg.rgba[1], mg.rgba[2]];
    const bgTransparent = mg.rgba[3] < 128;
    const mMask = maskOf(width, height, (at) => (bgTransparent ? mg.rgba[at * 4 + 3] >= 128 : channelDistance(mg.rgba, at * 4, bg) > 14));
    const cBox = boxOf(character);
    const dBox = boxOf(drawn);
    const footErr = cBox && dBox ? Math.abs(alignment.toPose(0, cBox.maxY)[1] - dBox.maxY) / (dBox.maxY - dBox.minY + 1) : 0;
    if (alignment.matched < MIN_MATCH || footErr > FEET_OFF) {
      const mAlign = alignPose(mMask, drawn);
      if (mAlign.matched >= 0.52 && (alignment.matched < MIN_MATCH || mAlign.matched > alignment.matched)) {
        alignment = mAlign;
      }
    }
  }

  const heads = new Map<string, RgbaImage>();
  if (alignment.matched < 0.38) return heads;

  const anyOutside = maskOf(width, height, (at) => {
    if (solid.bits[at]) return false;
    const [x, y] = alignment.toPose((at % width) + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
    return x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x] === 1;
  });
  const ornaments = new Set(maps.filter((map) => isOrnament(input.template, map.regionName)).map((map) => map.slot + 1));
  const onHead = slotsOnHead(input.doc, shownRegions(input.doc, input.frame), (regionName) => isHead(input.template, regionName));
  const ownSlots = new Set([...onHead].map((slot) => slot + 1));
  const hairOwner = shareOut(anyOutside, solid, input.frame.slotAt, ornaments);
  const crisp = cleanColours(pose, drawn, 1.5);
  const alignedState = { ...lined, alignment };
  const there = headThere(normalizedInput, alignedState);
  const marks = headMarks(input.template, input.doc, input.frame, input.originals);

  let markIdx = 0;
  for (const map of maps) {
    if (!isHead(input.template, map.regionName)) continue;
    const original = input.originals.get(map.regionName);
    if (!original) continue;
    const gauge = headGauge(input.template, input.doc, map.regionName, original);
    const mark = gauge ? marks[markIdx++] : undefined;
    if (heads.has(map.regionName)) continue;

    let picture: RgbaImage | null = there
      ? headByFace(original, map, there.cut.bits, alignment.toPose, crisp, gauge)
      : null;
    if (!picture) {
      picture = headFromPose(
        original, map, drawn, hairOwner, input.frame.slotAt, ownSlots, ornaments, alignment.toPose, crisp,
        { maxHidden: 0.38, maxTorn: 0.28 },
      );
    }
    if (!picture && mark) {
      const chinPose = alignment.toPose(...mark.chin);
      const skull = Math.max(16, mark.skull * alignment.scale);
      const geomBits = geometricPoseHeadMask(pose, drawn, chinPose, skull);
      if (geomBits) {
        picture = headByFace(original, map, geomBits, alignment.toPose, crisp, gauge);
      }
    }
    if (!picture) continue;
    polishCutoutEdges(picture);
    const placement = headPlacement(original);
    const fit = gauge && fitHead(picture, placement, gauge, { poseAligned: true });
    const fitted = gauge && fit ? placeHeadInBox(picture, placement, fitInBox(picture, placement, gauge, fit)) : picture;
    heads.set(map.regionName, fitted);
  }
  return heads;
}
