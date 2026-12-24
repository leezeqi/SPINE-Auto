// Cutting repainted parts back out of a generated sheet:
// find where the model actually drew each part (it drifts a few pixels), scale it back to the
// original size, keep the original outline (alpha), and keep background colour out of soft edges.
import type { RecoveredPart, RgbaImage, SheetPlan, SheetSlot } from './contracts.ts';
import { channelDistance, parseHexColor, readRect } from './image.ts';
import { resizeRgba } from './resample.ts';

export const BACKGROUND_DISTANCE = 48;
export const SEARCH_MARGIN = 0.12;
export const SUSPECT_OVERLAP = 0.6;
const COARSE_MAX_SIDE = 64;
const BLEED_ROUNDS = 16;

type Mask = { width: number; height: number; bits: Uint8Array };

function downsample(mask: Mask, factor: number): Mask {
  if (factor === 1) return mask;
  const width = Math.ceil(mask.width / factor), height = Math.ceil(mask.height / factor), bits = new Uint8Array(width * height);
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    if (mask.bits[y * mask.width + x]) bits[Math.floor(y / factor) * width + Math.floor(x / factor)] = 1;
  }
  return { width, height, bits };
}

/** IoU of the part mask placed at (left, top) inside the window mask, counting window pixels under the part's box. */
function overlapAt(part: Mask, window: Mask, left: number, top: number): number {
  let both = 0, either = 0;
  for (let y = 0; y < part.height; y += 1) for (let x = 0; x < part.width; x += 1) {
    const wx = left + x, wy = top + y;
    const inWindow = wx >= 0 && wy >= 0 && wx < window.width && wy < window.height ? window.bits[wy * window.width + wx] : 0;
    const inPart = part.bits[y * part.width + x];
    if (inPart && inWindow) both += 1;
    if (inPart || inWindow) either += 1;
  }
  return either ? both / either : 0;
}

/** Coarse-to-fine translation search; returns the offset of the part relative to its slot. */
function register(part: Mask, window: Mask, margin: number): { dx: number; dy: number; overlap: number } {
  let factor = 1;
  while (Math.max(window.width, window.height) / (factor * 2) >= COARSE_MAX_SIDE) factor *= 2;
  let best = { dx: 0, dy: 0, overlap: -1 };
  for (let level = factor; level >= 1; level = level / 2) {
    const p = downsample(part, level), w = downsample(window, level), m = Math.ceil(margin / level);
    const centerX = Math.round(best.dx / level), centerY = Math.round(best.dy / level);
    const range = level === factor ? m : 2;
    let levelBest = { dx: centerX, dy: centerY, overlap: -1 };
    for (let dy = centerY - range; dy <= centerY + range; dy += 1) for (let dx = centerX - range; dx <= centerX + range; dx += 1) {
      if (Math.abs(dx) > m || Math.abs(dy) > m) continue;
      const score = overlapAt(p, w, m + dx, m + dy);
      // Ties prefer the smaller shift so a blank result reports (0, 0).
      if (score > levelBest.overlap || (score === levelBest.overlap && Math.abs(dx) + Math.abs(dy) < Math.abs(levelBest.dx) + Math.abs(levelBest.dy))) levelBest = { dx, dy, overlap: score };
    }
    best = { dx: levelBest.dx * level, dy: levelBest.dy * level, overlap: levelBest.overlap };
  }
  return { ...best, overlap: Math.max(0, overlapAt(part, window, margin + best.dx, margin + best.dy)) };
}

function foregroundMask(image: RgbaImage, background: [number, number, number]): Mask {
  const bits = new Uint8Array(image.width * image.height);
  for (let index = 0; index < bits.length; index += 1) {
    if (image.rgba[index * 4 + 3] > 0 && channelDistance(image.rgba, index * 4, background) > BACKGROUND_DISTANCE) bits[index] = 1;
  }
  return { width: image.width, height: image.height, bits };
}

/**
 * Where the part shows on our own sheet: the slot-sized part composited over the background,
 * judged by the same "visibly different from background" test as the generated result,
 * so soft edges count the same way on both sides of the comparison.
 */
function footprintMask(original: RgbaImage, width: number, height: number, background: [number, number, number]): Mask {
  const part = resizeRgba(original, width, height);
  const bits = new Uint8Array(width * height);
  for (let index = 0; index < bits.length; index += 1) {
    const alpha = part.rgba[index * 4 + 3];
    let distance = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const shown = Math.round((part.rgba[index * 4 + channel] * alpha + background[channel] * (255 - alpha)) / 255);
      distance = Math.max(distance, Math.abs(shown - background[channel]));
    }
    bits[index] = distance > BACKGROUND_DISTANCE ? 1 : 0;
  }
  return { width, height, bits };
}

/**
 * Where the new character is smaller than the old outline (e.g. no topknot), the model leaves sheet
 * background inside it. Background-coloured areas connected to the outside of the outline become
 * transparent (with their soft fringe); the outline can only shrink, never grow. Background holes
 * enclosed by painted pixels are left for bleedEdges to fill.
 */
function removeBackgroundLeftovers(part: RgbaImage, background: [number, number, number]): void {
  const { width, height, rgba } = part;
  const bgLike = (index: number) => rgba[index * 4 + 3] > 0 && channelDistance(rgba, index * 4, background) <= BACKGROUND_DISTANCE;
  const core = (index: number) => rgba[index * 4 + 3] >= 128;
  const cleared = new Uint8Array(width * height);
  const queue: number[] = [];
  for (let index = 0; index < width * height; index += 1) {
    if (!bgLike(index) || !core(index)) continue;
    const x = index % width, y = Math.floor(index / width);
    let touchesOutside = false;
    for (let oy = -1; oy <= 1 && !touchesOutside; oy += 1) for (let ox = -1; ox <= 1; ox += 1) {
      const nx = x + ox, ny = y + oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || !core(ny * width + nx)) { touchesOutside = true; break; }
    }
    if (touchesOutside) { cleared[index] = 1; queue.push(index); }
  }
  // Flood through background-coloured pixels: first the solid area, then the soft fringe next to it.
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head], x = index % width, y = Math.floor(index / width);
    for (let oy = -1; oy <= 1; oy += 1) for (let ox = -1; ox <= 1; ox += 1) {
      const nx = x + ox, ny = y + oy;
      if ((ox === 0 && oy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (cleared[next] || !bgLike(next)) continue;
      if (!core(next) || (ox === 0 || oy === 0)) { cleared[next] = 1; queue.push(next); }
    }
  }
  for (const index of queue) rgba.fill(0, index * 4, index * 4 + 4);
}

const EDGE_SEARCH_RADIUS = 3;
const MIN_UNMIX_ALPHA = 0.15;

/**
 * Soft-edge pixels come back as the model's paint blended with the sheet background (a green rim).
 * Each takes the colour of the nearest solid painted pixel within 3 px (edge padding, keeps outlines);
 * where there is none (e.g. fine semi-transparent strands) the known background is unmixed using the
 * pixel's own alpha. Alpha itself is never changed here.
 */
export function decontaminateSoftEdges(part: RgbaImage, background: [number, number, number]): void {
  const { width, height, rgba } = part;
  const solid = (index: number) => rgba[index * 4 + 3] === 255 && channelDistance(rgba, index * 4, background) > BACKGROUND_DISTANCE;
  const updates: Array<[number, number, number, number]> = [];
  for (let index = 0; index < width * height; index += 1) {
    const alpha = rgba[index * 4 + 3];
    if (alpha === 0 || alpha === 255) continue;
    const x = index % width, y = Math.floor(index / width);
    let best = -1, bestDistance = Infinity;
    for (let oy = -EDGE_SEARCH_RADIUS; oy <= EDGE_SEARCH_RADIUS; oy += 1) for (let ox = -EDGE_SEARCH_RADIUS; ox <= EDGE_SEARCH_RADIUS; ox += 1) {
      const nx = x + ox, ny = y + oy, distance = ox * ox + oy * oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || distance >= bestDistance) continue;
      if (solid(ny * width + nx)) { best = ny * width + nx; bestDistance = distance; }
    }
    if (best >= 0) { updates.push([index, rgba[best * 4], rgba[best * 4 + 1], rgba[best * 4 + 2]]); continue; }
    const a = alpha / 255;
    if (a < MIN_UNMIX_ALPHA) continue;
    const unmix = (channel: number) => Math.max(0, Math.min(255, Math.round((rgba[index * 4 + channel] - background[channel] * (1 - a)) / a)));
    updates.push([index, unmix(0), unmix(1), unmix(2)]);
  }
  for (const [index, r, g, b] of updates) { rgba[index * 4] = r; rgba[index * 4 + 1] = g; rgba[index * 4 + 2] = b; }
}

const OUTLINE_BAND = 2;
const DEEP_SEARCH_RADIUS = 4;
const SPILL_MARGIN = 40;

/**
 * Scaling the sheet back down folds the model's own anti-aliasing against the background into the
 * outermost opaque pixels. Within 2 px of the outline, a pixel that is clearly closer to the background
 * than the nearest solid pixel further inside takes that pixel's colour; genuine edge colours are kept.
 */
/** Distance (in px, 8-connected) from the outside of the outline; 0 outside, capped above OUTLINE_BAND. */
function outlineDepth(part: RgbaImage, bandDepth = OUTLINE_BAND): Uint8Array {
  const { width, height, rgba } = part;
  const depth = new Uint8Array(width * height).fill(255);
  const queue: number[] = [];
  for (let index = 0; index < width * height; index += 1) {
    if (rgba[index * 4 + 3] < 128) { depth[index] = 0; queue.push(index); continue; }
    const x = index % width, y = Math.floor(index / width);
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) { depth[index] = 1; queue.push(index); }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head], x = index % width, y = Math.floor(index / width);
    if (depth[index] > bandDepth) continue;
    for (let oy = -1; oy <= 1; oy += 1) for (let ox = -1; ox <= 1; ox += 1) {
      const nx = x + ox, ny = y + oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (depth[next] > depth[index] + 1) { depth[next] = depth[index] + 1; queue.push(next); }
    }
  }
  return depth;
}

function hueSaturation(r: number, g: number, b: number): { hue: number; saturation: number } {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  if (!max || !delta) return { hue: 0, saturation: 0 };
  const h = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { hue: h * 60, saturation: delta / max };
}

const DESPILL_HUE_RANGE = 35;
const DESPILL_MIN_SATURATION = 0.25;

/**
 * Chroma-key style despill near the outline (and on soft pixels): a pixel whose hue sits next to the
 * sheet background's hue has the background's dominant channel(s) capped at its other channels, so a
 * dark-green tint on a green sheet becomes a neutral dark line. The background hue is chosen to be one
 * neither the template nor the reference uses, so genuine colours are almost never touched.
 */
export function despillOutline(part: RgbaImage, background: [number, number, number], bandDepth = OUTLINE_BAND): void {
  const { rgba } = part;
  const depth = outlineDepth(part, bandDepth);
  const bgMax = Math.max(...background);
  const dominant = [0, 1, 2].filter((channel) => background[channel] >= bgMax * 0.5);
  const others = [0, 1, 2].filter((channel) => !dominant.includes(channel));
  if (!others.length) return;
  const bgHue = hueSaturation(...background).hue;
  for (let index = 0; index < depth.length; index += 1) {
    const alpha = rgba[index * 4 + 3];
    if (alpha === 0 || (alpha === 255 && depth[index] > bandDepth)) continue;
    const { hue, saturation } = hueSaturation(rgba[index * 4], rgba[index * 4 + 1], rgba[index * 4 + 2]);
    const hueGap = Math.min(Math.abs(hue - bgHue), 360 - Math.abs(hue - bgHue));
    if (saturation < DESPILL_MIN_SATURATION || hueGap > DESPILL_HUE_RANGE) continue;
    const limit = Math.max(...others.map((channel) => rgba[index * 4 + channel]));
    for (const channel of dominant) rgba[index * 4 + channel] = Math.min(rgba[index * 4 + channel], limit);
  }
}

export function removeOutlineSpill(part: RgbaImage, background: [number, number, number]): void {
  const { width, height, rgba } = part;
  const depth = outlineDepth(part);
  const updates: Array<[number, number]> = [];
  for (let index = 0; index < width * height; index += 1) {
    if (rgba[index * 4 + 3] !== 255 || depth[index] < 1 || depth[index] > OUTLINE_BAND) continue;
    const x = index % width, y = Math.floor(index / width);
    let best = -1, bestDistance = Infinity;
    for (let oy = -DEEP_SEARCH_RADIUS; oy <= DEEP_SEARCH_RADIUS; oy += 1) for (let ox = -DEEP_SEARCH_RADIUS; ox <= DEEP_SEARCH_RADIUS; ox += 1) {
      const nx = x + ox, ny = y + oy, distance = ox * ox + oy * oy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height || distance >= bestDistance) continue;
      const candidate = ny * width + nx;
      if (rgba[candidate * 4 + 3] === 255 && depth[candidate] > OUTLINE_BAND) { best = candidate; bestDistance = distance; }
    }
    if (best >= 0 && channelDistance(rgba, index * 4, background) + SPILL_MARGIN < channelDistance(rgba, best * 4, background)) updates.push([index, best]);
  }
  for (const [index, source] of updates) rgba.copyWithin(index * 4, source * 4, source * 4 + 3);
}

/** Pixels that still look like background (soft edges, small enclosed holes) take the average colour of their good neighbours. */
export function bleedEdges(part: RgbaImage, background: [number, number, number]): void {
  const { width, height, rgba } = part;
  const good = new Uint8Array(width * height);
  const pending: number[] = [];
  for (let index = 0; index < width * height; index += 1) {
    const alpha = rgba[index * 4 + 3];
    if (alpha === 0) continue;
    if (channelDistance(rgba, index * 4, background) <= BACKGROUND_DISTANCE) pending.push(index);
    else good[index] = 1;
  }
  for (let round = 0; round < BLEED_ROUNDS && pending.length; round += 1) {
    const fixed: Array<[number, number, number, number]> = [];
    for (const index of pending) {
      const x = index % width, y = Math.floor(index / width);
      let r = 0, g = 0, b = 0, n = 0;
      for (let oy = -1; oy <= 1; oy += 1) for (let ox = -1; ox <= 1; ox += 1) {
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || !good[ny * width + nx]) continue;
        const at = (ny * width + nx) * 4; r += rgba[at]; g += rgba[at + 1]; b += rgba[at + 2]; n += 1;
      }
      if (n) fixed.push([index, Math.round(r / n), Math.round(g / n), Math.round(b / n)]);
    }
    for (const [index, r, g, b] of fixed) { rgba[index * 4] = r; rgba[index * 4 + 1] = g; rgba[index * 4 + 2] = b; good[index] = 1; }
    const done = new Set(fixed.map(([index]) => index));
    for (let i = pending.length - 1; i >= 0; i -= 1) if (done.has(pending[i])) pending.splice(i, 1);
  }
}

function recoverSlot(slot: SheetSlot, result: RgbaImage, original: RgbaImage, background: [number, number, number], labelBand = 0): RecoveredPart {
  const margin = Math.max(2, Math.round(SEARCH_MARGIN * Math.max(slot.width, slot.height)));
  const topMargin = labelBand > 0 ? Math.min(margin, 4) : margin;
  const window = readRect(result, slot.x - margin, slot.y - topMargin, slot.width + 2 * margin, slot.height + topMargin + margin);
  const outline = footprintMask(original, slot.width, slot.height, background);
  const { dx, dy, overlap } = register(outline, foregroundMask(window, background), margin);
  const clampedDy = labelBand > 0 ? Math.max(-topMargin, Math.min(margin, dy)) : dy;
  const painted = resizeRgba(readRect(result, slot.x + dx, slot.y + clampedDy, slot.width, slot.height), original.width, original.height);
  for (let index = 3; index < painted.rgba.length; index += 4) painted.rgba[index] = original.rgba[index];
  removeBackgroundLeftovers(painted, background);
  decontaminateSoftEdges(painted, background);
  removeOutlineSpill(painted, background);
  despillOutline(painted, background);
  bleedEdges(painted, background);
  return { regionName: slot.regionName, image: painted, overlap, suspect: overlap < SUSPECT_OVERLAP, dx, dy: clampedDy };
}

export const EMPTY_AGREEMENT_MIN = 0.85;
const MIN_EMPTY_SAMPLES = 2000;

/**
 * Looks at the canvas away from every slot (beyond its search margin), which the model should
 * have left as plain background. Estimates the background it actually used (models drift off the
 * requested colour, e.g. to white) and says whether that empty area is still mostly background.
 */
export function assessSheet(plan: SheetPlan, result: RgbaImage): { background: [number, number, number]; emptyAgreement: number; layoutOk: boolean } {
  const requested = parseHexColor(plan.backgroundColor);
  const covered = new Uint8Array(result.width * result.height);
  for (const slot of plan.slots) {
    const margin = Math.max(2, Math.round(SEARCH_MARGIN * Math.max(slot.width, slot.height)));
    const top = Math.max(0, slot.y - Math.max(margin, plan.labelBand ?? 0));
    const padX = plan.labelBand ? Math.max(margin, 24) : margin;
    for (let y = top; y < Math.min(result.height, slot.y + slot.height + margin); y += 1) {
      covered.fill(1, y * result.width + Math.max(0, slot.x - padX), y * result.width + Math.min(result.width, slot.x + slot.width + padX));
    }
  }
  // Every other pixel of a picture as large as the sheet, as many of a larger one.
  const samples: number[] = [], step = Math.max(2, Math.round(2 * Math.max(result.width, result.height) / 1536));
  for (let y = 0; y < result.height; y += step) for (let x = 0; x < result.width; x += step) if (!covered[y * result.width + x]) samples.push((y * result.width + x) * 4);
  if (samples.length < MIN_EMPTY_SAMPLES) return { background: requested, emptyAgreement: 1, layoutOk: true };
  const median = [0, 1, 2].map((channel) => {
    const values = samples.map((index) => result.rgba[index + channel]).sort((a, b) => a - b);
    return values[values.length >> 1];
  }) as [number, number, number];
  const medianDistance = Math.max(...median.map((value, channel) => Math.abs(value - requested[channel])));
  const background = medianDistance <= BACKGROUND_DISTANCE ? requested : median;
  const agreeing = samples.filter((index) => channelDistance(result.rgba, index, background) <= BACKGROUND_DISTANCE).length;
  const emptyAgreement = agreeing / samples.length;
  return { background, emptyAgreement, layoutOk: emptyAgreement >= EMPTY_AGREEMENT_MIN };
}

/** Every part of the sheet but the `skipped` ones, each with its original's outline. */
export function recoverParts(plan: SheetPlan, result: RgbaImage, originals: Map<string, RgbaImage>, skipped: { has(regionName: string): boolean } = new Set()): RecoveredPart[] {
  if (result.width !== plan.width || result.height !== plan.height) throw new Error('RESKIN_RESULT_SIZE_MISMATCH');
  const sheet = assessSheet(plan, result);
  const parts = plan.slots.filter((slot) => !skipped.has(slot.regionName)).map((slot) => {
    const original = originals.get(slot.regionName);
    if (!original) throw new Error(`RESKIN_ORIGINAL_MISSING:${slot.regionName}`);
    return recoverSlot(slot, result, original, sheet.background, plan.labelBand ?? 0);
  });
  // A sheet whose empty area is cluttered, or where most pieces were not found in place, did not
  // follow the layout: every piece on it is unreliable, not just the ones that scored low.
  const broken = !sheet.layoutOk || parts.filter((part) => part.suspect).length * 2 > parts.length;
  return broken ? parts.map((part) => ({ ...part, suspect: true })) : parts;
}
