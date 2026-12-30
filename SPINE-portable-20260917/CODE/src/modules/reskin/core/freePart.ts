// Free-shape reskin helpers:
// 1. Padded faint-silhouette slots for clothes/hair/ornaments drawn fresh from the three-view design sheet,
//    keyed out by background color instead of locked to the template outline.
// 2. Standalone exploded parts sheet plan, chroma-key extraction, and offline stand-ins.
// Pure module: no DOM, no bare package imports.
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import type { PartPlacement, RecoveredPart, RgbaImage, SheetPlan, SheetSlot } from './contracts.ts';
import type { Mask } from './distance.ts';
import { keepEnclosed, polishCutoutEdges } from './headPicture.ts';
import { channelDistance, createImage, parseHexColor, readRect } from './image.ts';
import { KEY_NEAR, borderBackground, keyOut } from './keying.ts';
import { bleedEdges, decontaminateSoftEdges, despillOutline, removeOutlineSpill } from './recover.ts';
import { resizeRgba } from './resample.ts';

/** Empty room on each side of a free-shape garment/hair/ornament part, as a share of its longer side. */
export const FREE_ROOM = 0.25;
/** Tight default padding around non-widened free-shape garment/limb parts so excess blank room does not invite AI duplication. */
export const FREE_TIGHT_ROOM = 0.1;
export const FREE_TIGHT_MIN_PX = 8;
/** Generous padding around joint anchors (hands/feet) so open hands/claws/boots are not clipped. */
export const FREE_ANCHOR_ROOM = 0.35;
export const FREE_ANCHOR_MIN_PX = 12;
/** Cap on outward expansion per side for grown free-shape parts, as a share of the part's longer side. */
export const FREE_GROWN_MAX_ROOM = 0.55;
/** Generous cap on outward expansion per side for multi-bone cloth-chain slots carrying wide sleeves/ribbons/skirts. */
export const FREE_CLOTH_MAX_ROOM = 1.15;
/** Small safety margin added around actual extracted outside-growth bounds. */
export const FREE_GROWN_MARGIN_PX = 8;
/** Baseline cap on spacious sheets for standard templates (`<= 80` parts); high-part-count rigs expand via `freeSheetMaxCount`. */
export const FREE_SHEET_MAX_COUNT = 5;
/** Hard upper cap on free-shape parts sheets for ultra-dense multi-directional rigs (up to ~250 parts at <= 16 slots/sheet). */
export const FREE_SHEET_HARD_MAX_COUNT = 16;

/**
 * Dynamic free-shape sheet cap: keeps the 5-sheet baseline for standard rigs (`<= 80` parts) while expanding
 * cleanly for large templates (80–200+ parts) so sheets stay strictly within `maxSlotsPerSheet` instead of
 * cramming 20–37 tiny slots onto 5 sheets.
 */
export function freeSheetMaxCount(partCount: number, maxSlotsPerSheet = 16): number {
  if (partCount <= 0 || maxSlotsPerSheet <= 0) return FREE_SHEET_MAX_COUNT;
  return Math.min(FREE_SHEET_HARD_MAX_COUNT, Math.max(FREE_SHEET_MAX_COUNT, Math.ceil(partCount / maxSlotsPerSheet)));
}
/** Solid silhouette shift from the chroma sheet background across every RGB channel (clearly visible to humans & vision models, yet below KEY_NEAR=48 so untouched guides never survive as edge burrs). */
export const FREE_GUIDE_DISTANCE = 44;
/** Free-shape parts must keep at least this share of the template part's opaque pixel count (after scaling) to avoid flagging as missing. */
const MIN_FREE_AREA_SHARE = 0.08;
/** Standalone exploded parts sheet canvas size (landscape gives generous separation between floating pieces). */
export const EXPLODED_SIZE = { width: 1536, height: 1024 } as const;

/** Inclusive bounds of real outside-growth pixels in template-original coordinates (may be negative or exceed original size). */
export type GrownBounds = { minX: number; minY: number; maxX: number; maxY: number };

export type AdaptiveFreePlacementOptions = {
  /** Joint anchor parts (hands/feet) get generous symmetric padding centered on the original anchor. */
  isAnchor?: boolean;
  /** Multi-bone cloth-chain parts (sashes/ribbons/capes/skirts) may expand up to FREE_CLOTH_MAX_ROOM when carrying real outside growth. */
  isClothChain?: boolean;
};

/** A free-shape part's padded box in template-original pixels, capped so atlas pages stay within ATLAS_MAX_SIDE. */
export function freePlacement(original: { width: number; height: number }): PartPlacement {
  const maxRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - Math.max(original.width, original.height)) / 2));
  const room = Math.min(maxRoom, Math.ceil(FREE_ROOM * Math.max(original.width, original.height)));
  return { width: original.width + 2 * room, height: original.height + 2 * room, offsetX: -room, offsetY: -room };
}

function capSymmetricPad(size: number, padA: number, padB: number): [number, number] {
  const budget = Math.max(0, ATLAS_MAX_SIDE - size);
  const total = padA + padB;
  if (total <= budget) return [padA, padB];
  if (total <= 0) return [0, 0];
  const nextA = Math.floor((padA * budget) / total);
  return [nextA, Math.max(0, budget - nextA)];
}

/**
 * Adaptive per-part padded box in template-original pixels:
 * - Joint anchors (hands/feet): generous padding (0.35×, min 12px) centered on the original anchor;
 * - Parts with real outside growth pixels: expands tightly around original + grownBounds + small margin (capped at 0.55× side & ATLAS_MAX_SIDE);
 * - Non-widened parts: tight padding (0.10×, min 8px) so excess blank room does not invite AI duplication.
 */
export function adaptiveFreePlacement(
  original: { width: number; height: number },
  grownBounds?: GrownBounds | null,
  options?: AdaptiveFreePlacementOptions,
): PartPlacement {
  const long = Math.max(original.width, original.height);
  const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
  if (options?.isAnchor) {
    const room = Math.min(maxSymRoom, Math.max(FREE_ANCHOR_MIN_PX, Math.ceil(FREE_ANCHOR_ROOM * long)));
    return { width: original.width + 2 * room, height: original.height + 2 * room, offsetX: -room, offsetY: -room };
  }
  const basePad = Math.min(maxSymRoom, Math.max(FREE_TIGHT_MIN_PX, Math.ceil(FREE_TIGHT_ROOM * long)));
  if (!grownBounds) {
    return { width: original.width + 2 * basePad, height: original.height + 2 * basePad, offsetX: -basePad, offsetY: -basePad };
  }
  const maxRoomShare = options?.isClothChain ? FREE_CLOTH_MAX_ROOM : FREE_GROWN_MAX_ROOM;
  const maxOut = Math.max(basePad, Math.ceil(maxRoomShare * long));
  const margin = Math.max(FREE_GROWN_MARGIN_PX, Math.ceil(0.06 * long));
  const rawLeft = Math.min(maxOut, Math.max(basePad, grownBounds.minX < 0 ? Math.ceil(-grownBounds.minX) + margin : basePad));
  const rawTop = Math.min(maxOut, Math.max(basePad, grownBounds.minY < 0 ? Math.ceil(-grownBounds.minY) + margin : basePad));
  const rawRight = Math.min(maxOut, Math.max(basePad, grownBounds.maxX >= original.width ? Math.ceil(grownBounds.maxX - (original.width - 1)) + margin : basePad));
  const rawBottom = Math.min(maxOut, Math.max(basePad, grownBounds.maxY >= original.height ? Math.ceil(grownBounds.maxY - (original.height - 1)) + margin : basePad));
  const [padLeft, padRight] = capSymmetricPad(original.width, rawLeft, rawRight);
  const [padTop, padBottom] = capSymmetricPad(original.height, rawTop, rawBottom);
  return { width: original.width + padLeft + padRight, height: original.height + padTop + padBottom, offsetX: -padLeft, offsetY: -padTop };
}

/** Solid silhouette tone shifted across all 3 channels by `distance` from `background` (high perceptual contrast while bounded in L-infinity norm by `distance`). */
export function guideToneOf(background: [number, number, number], distance = FREE_GUIDE_DISTANCE): [number, number, number] {
  const safe = Math.max(1, Math.min(127, Math.round(distance)));
  return background.map((channel) => (
    channel >= 128 ? Math.max(0, channel - safe) : Math.min(255, channel + safe)
  )) as [number, number, number];
}

/**
 * Renders `source`'s shape (`alpha > 0`) as a 100% uniform pure solid-color silhouette (`轮廓纯色`)
 * over `backgroundHex` (or with `alpha` preserved when `transparentBackground` is true).
 */
export function renderPureSilhouettePart(
  source: RgbaImage,
  backgroundHex: string,
  transparentBackground = false,
): RgbaImage {
  const background = parseHexColor(backgroundHex);
  const fillTone = guideToneOf(background, FREE_GUIDE_DISTANCE);
  const { width, height, rgba } = source;
  const out = transparentBackground ? createImage(width, height) : createImage(width, height, [...background, 255]);
  for (let i = 0; i < width * height; i += 1) {
    if (rgba[i * 4 + 3] < 64) continue;
    const to = i * 4;
    out.rgba[to] = fillTone[0];
    out.rgba[to + 1] = fillTone[1];
    out.rgba[to + 2] = fillTone[2];
    out.rgba[to + 3] = 255;
  }
  return out;
}

/**
 * Renders a weapon-gripping hand as a monochrome background-shifted finger-pose linework/shading guide
 * whose L-infinity distance from `backgroundHex` stays strictly inside `[18, FREE_GUIDE_DISTANCE]` (`<= 44 < KEY_NEAR = 48`).
 * Exposes exact finger curl, thumb opposition, and grip center while stripping old skin colors and letting
 * any untouched padding/outer edges key out cleanly for slender target hands.
 */
export function renderGripPoseGuidePart(
  source: RgbaImage,
  backgroundHex: string,
  transparentBackground = false,
): RgbaImage {
  const background = parseHexColor(backgroundHex);
  const { width, height, rgba } = source;
  const out = transparentBackground ? createImage(width, height) : createImage(width, height, [...background, 255]);
  const total = width * height;
  const solid = new Uint8Array(total);
  const luma = new Float32Array(total);
  const solidLumas: number[] = [];
  for (let i = 0; i < total; i += 1) {
    const idx = i * 4;
    if (rgba[idx + 3] < 64) continue;
    solid[i] = 1;
    const lum = (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]) / 255;
    luma[i] = lum;
    solidLumas.push(lum);
  }
  if (!solidLumas.length) return out;
  solidLumas.sort((a, b) => a - b);
  const lo = solidLumas[Math.floor(solidLumas.length * 0.05)];
  const hi = solidLumas[Math.min(solidLumas.length - 1, Math.floor(solidLumas.length * 0.95))];
  const span = Math.max(0.15, hi - lo);
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      if (!solid[at]) continue;
      const normLuma = clamp01((luma[at] - lo) / span);
      let isRim = false;
      let edgeMag = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        const ny = y + oy;
        for (let ox = -1; ox <= 1; ox += 1) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height || !solid[ny * width + nx]) {
            isRim = true;
          } else {
            const diff = Math.abs(luma[ny * width + nx] - luma[at]);
            if (diff > edgeMag) edgeMag = diff;
          }
        }
      }
      const darkness = clamp01((1 - normLuma) * 0.65 + clamp01(edgeMag * 2.4) * 0.55 + (isRim ? 0.35 : 0));
      const shift = Math.max(18, Math.min(FREE_GUIDE_DISTANCE, Math.round(18 + darkness * 26)));
      const tone = guideToneOf(background, shift);
      const to = at * 4;
      out.rgba[to] = tone[0];
      out.rgba[to + 1] = tone[1];
      out.rgba[to + 2] = tone[2];
      out.rgba[to + 3] = 255;
    }
  }
  return out;
}

function maskBitAt(mask: Mask, x: number, y: number, width: number, height: number): boolean {
  const mx = mask.width === width ? x : Math.min(mask.width - 1, Math.max(0, Math.floor(((x + 0.5) * mask.width) / width)));
  const my = mask.height === height ? y : Math.min(mask.height - 1, Math.max(0, Math.floor(((y + 0.5) * mask.height) / height)));
  return mask.bits[my * mask.width + mx] === 1;
}

function countConnectedComponents(bits: Uint8Array, width: number, height: number): number {
  const seen = new Uint8Array(bits.length);
  let count = 0;
  for (let start = 0; start < bits.length; start += 1) {
    if (!bits[start] || seen[start]) continue;
    count += 1;
    seen[start] = 1;
    const queue = [start];
    for (let head = 0; head < queue.length; head += 1) {
      const at = queue[head], x = at % width, y = (at - x) / width;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && bits[next] && !seen[next]) { seen[next] = 1; queue.push(next); }
      }
    }
  }
  return count;
}

/**
 * True when subtracting `absentMask` from `original`'s solid guide keeps >= 50% of the guide area
 * AND does not split the silhouette into more disconnected components than the original had.
 */
export function canApplyAbsentMask(original: RgbaImage, absentMask: Mask): boolean {
  const { width, height, rgba } = original;
  const origBits = new Uint8Array(width * height);
  const keptBits = new Uint8Array(width * height);
  let origArea = 0, keptArea = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x;
    if (rgba[at * 4 + 3] < 64) continue;
    origBits[at] = 1;
    origArea += 1;
    if (!maskBitAt(absentMask, x, y, width, height)) {
      keptBits[at] = 1;
      keptArea += 1;
    }
  }
  if (!origArea || keptArea * 2 < origArea) return false;
  return countConnectedComponents(keptBits, width, height) <= countConnectedComponents(origBits, width, height);
}

/**
 * Replaces a part's original colors, folds, outlines and face with a faint low-contrast silhouette guide
 * over the sheet background: shows placement, size and orientation without tempting the model to trace old pixels.
 * Because max distance from background is FREE_GUIDE_DISTANCE (36 < KEY_NEAR 48), any untouched guide area keys out cleanly.
 * When `absentMask` is provided, pixels marked absent (empty background in the pose image) receive no guide unless
 * subtracting `absentMask` would split the silhouette into disconnected pieces or shrink it below 50% area.
 * When `transparentBackground` is true, non-guide pixels stay transparent (`alpha = 0`) so `renderSheet` can composite
 * over any background and `cutFreePart` measures only guide pixels as `expectedCount`.
 */
export function renderFreePlaceholder(
  original: RgbaImage,
  backgroundHex: string,
  absentMask?: Mask,
  transparentBackground = false,
): RgbaImage {
  const background = parseHexColor(backgroundHex);
  const rimTone = guideToneOf(background, FREE_GUIDE_DISTANCE);
  const fillTone = guideToneOf(background, Math.round(FREE_GUIDE_DISTANCE * 0.55));
  const { width, height, rgba } = original;
  const effectiveAbsent = absentMask && canApplyAbsentMask(original, absentMask) ? absentMask : undefined;
  const out = transparentBackground ? createImage(width, height) : createImage(width, height, [...background, 255]);
  const solid = (x: number, y: number) => (
    x >= 0 && y >= 0 && x < width && y < height
    && rgba[(y * width + x) * 4 + 3] >= 64
    && (!effectiveAbsent || !maskBitAt(effectiveAbsent, x, y, width, height))
  );
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!solid(x, y)) continue;
    let isRim = false;
    for (let oy = -2; oy <= 2 && !isRim; oy += 1) for (let ox = -2; ox <= 2; ox += 1) {
      if (!solid(x + ox, y + oy)) { isRim = true; break; }
    }
    const to = (y * width + x) * 4;
    out.rgba.set(isRim ? rimTone : fillTone, to);
    out.rgba[to + 3] = 255;
  }
  return out;
}

/**
 * Strips detached printed slot-label artifacts (e.g. `BK SKIRT A1`, `THIGH`, `ALT R SHIN`) that leaked into the
 * top or bottom rim band of a cut slot when a drift-prone image model copies bitmap labels and shifts rows vertically.
 * Never removes the largest/main component or any component overlapping `expected`'s solid core.
 */
export function stripLeakedLabelArtifacts(
  keyed: RgbaImage,
  rawWindow: RgbaImage,
  expected: RgbaImage,
): number {
  const { width, height, rgba } = keyed;
  if (width < 24 || height < 24) return 0;
  const total = width * height;
  const compId = new Int32Array(total).fill(-1);
  type Comp = {
    id: number;
    pixels: number[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    expectedHits: number;
    achromaticCount: number;
    brightCount: number;
    darkCount: number;
  };
  const comps: Comp[] = [];
  const scaleExX = expected.width / width;
  const scaleExY = expected.height / height;

  for (let start = 0; start < total; start += 1) {
    if (compId[start] !== -1 || rgba[start * 4 + 3] <= 128) continue;
    const id = comps.length;
    const pixels: number[] = [];
    const stack = [start];
    compId[start] = id;
    let minX = width, maxX = 0, minY = height, maxY = 0;
    let expectedHits = 0, achromaticCount = 0, brightCount = 0, darkCount = 0;
    while (stack.length) {
      const idx = stack.pop()!;
      pixels.push(idx);
      const x = idx % width;
      const y = (idx - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const ex = Math.min(expected.width - 1, Math.floor((x + 0.5) * scaleExX));
      const ey = Math.min(expected.height - 1, Math.floor((y + 0.5) * scaleExY));
      if (expected.rgba[(ey * expected.width + ex) * 4 + 3] > 128) expectedHits += 1;
      const r = rawWindow.rgba[idx * 4], g = rawWindow.rgba[idx * 4 + 1], b = rawWindow.rgba[idx * 4 + 2];
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (maxC - minC <= 64) achromaticCount += 1;
      if (luma >= 180 && maxC - minC <= 72) brightCount += 1;
      if (luma <= 108 && maxC - minC <= 96) darkCount += 1;
      if (x > 0 && compId[idx - 1] === -1 && rgba[(idx - 1) * 4 + 3] > 128) { compId[idx - 1] = id; stack.push(idx - 1); }
      if (x + 1 < width && compId[idx + 1] === -1 && rgba[(idx + 1) * 4 + 3] > 128) { compId[idx + 1] = id; stack.push(idx + 1); }
      if (y > 0 && compId[idx - width] === -1 && rgba[(idx - width) * 4 + 3] > 128) { compId[idx - width] = id; stack.push(idx - width); }
      if (y + 1 < height && compId[idx + width] === -1 && rgba[(idx + width) * 4 + 3] > 128) { compId[idx + width] = id; stack.push(idx + width); }
    }
    comps.push({ id, pixels, minX, maxX, minY, maxY, expectedHits, achromaticCount, brightCount, darkCount });
  }
  if (comps.length <= 1) return 0;

  let mainId = 0;
  for (let i = 1; i < comps.length; i += 1) {
    if (comps[i].pixels.length > comps[mainId].pixels.length) mainId = i;
  }
  const mainSize = comps[mainId].pixels.length;
  const topBandMaxY = Math.max(16, Math.round(height * 0.25));
  const botBandMinY = Math.min(height - 16, Math.round(height * 0.70));
  const maxBarH = Math.max(40, Math.round(height * 0.16));
  const maxGlyphH = Math.max(24, Math.round(height * 0.13));
  const maxGlyphW = Math.max(32, Math.round(height * 0.16));

  const isRimCandidate = (c: Comp): boolean => (
    c.id !== mainId
    && c.pixels.length < mainSize * 0.35
    && c.expectedHits < c.pixels.length * 0.08
    && (c.maxY <= topBandMaxY || c.minY >= botBandMinY)
  );

  const dropIds = new Set<number>();
  const tinyGlyphCands: Comp[] = [];
  for (const c of comps) {
    if (!isRimCandidate(c)) continue;
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    const n = c.pixels.length;
    const achromaticShare = c.achromaticCount / n;
    const brightShare = c.brightCount / n;
    const darkShare = c.darkCount / n;
    // Signature A: horizontal dark-pill + white-ink banner (tolerating chroma-background tint inside the semi-transparent pill)
    // or pure bright/dark monochrome text strip.
    const isLabelBar = (
      bh <= maxBarH
      && bw >= Math.max(18, Math.round(bh * 1.6))
      && (
        (brightShare >= 0.10 && darkShare >= 0.30 && (brightShare + darkShare) >= 0.65)
        || (achromaticShare >= 0.72 && brightShare >= 0.75)
        || (achromaticShare >= 0.72 && darkShare >= 0.75 && bw >= bh * 2.4)
      )
    );
    if (isLabelBar) {
      dropIds.add(c.id);
      continue;
    }
    // Collect tiny monochrome rim glyphs for Signature B (aligned floating letters like `T H I G H`).
    if (bh <= maxGlyphH && bw <= maxGlyphW && achromaticShare >= 0.75 && (brightShare >= 0.50 || darkShare >= 0.50)) {
      tinyGlyphCands.push(c);
    }
  }

  // Signature B: >= 3 detached monochrome glyphs aligned on the same horizontal text baseline in top/bottom rim band.
  const yTol = Math.max(8, Math.round(height * 0.045));
  for (const c of tinyGlyphCands) {
    const cy = (c.minY + c.maxY) * 0.5;
    let peers = 0;
    for (const other of tinyGlyphCands) {
      const ocy = (other.minY + other.maxY) * 0.5;
      if (Math.abs(ocy - cy) <= yTol) peers += 1;
    }
    if (peers >= 3) dropIds.add(c.id);
  }
  if (!dropIds.size) return 0;

  let removed = 0;
  for (const c of comps) {
    if (!dropIds.has(c.id)) continue;
    for (const idx of c.pixels) {
      rgba[idx * 4] = 0;
      rgba[idx * 4 + 1] = 0;
      rgba[idx * 4 + 2] = 0;
      rgba[idx * 4 + 3] = 0;
      compId[idx] = -2;
      removed += 1;
    }
  }
  // Strip 2px soft-alpha fringe belonging solely to dropped label components.
  for (let i = 0; i < total; i += 1) {
    const a = rgba[i * 4 + 3];
    if (a === 0 || a > 128) continue;
    const x = i % width;
    const y = (i - x) / width;
    let nearDropped = false;
    let nearKept = false;
    for (let oy = -2; oy <= 2; oy += 1) {
      const ny = y + oy;
      if (ny < 0 || ny >= height) continue;
      for (let ox = -2; ox <= 2; ox += 1) {
        const nx = x + ox;
        if (nx < 0 || nx >= width) continue;
        const cid = compId[ny * width + nx];
        if (cid === -2) nearDropped = true;
        else if (cid >= 0 && !dropIds.has(cid)) nearKept = true;
      }
    }
    if (nearDropped && !nearKept) {
      rgba[i * 4] = 0;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 0;
    }
  }
  return removed;
}

/**
 * Cuts a freely redesigned part out of its padded slot by background color, without locking to the template alpha.
 * Stray pieces touching the slot rim (bleeding from neighbors) and leaked printed label bars are removed; enclosed painted details survive.
 */
export function cutFreePart(slot: SheetSlot, result: RgbaImage, background: [number, number, number], expected: RgbaImage): RecoveredPart & { detail: RgbaImage } {
  const window = readRect(result, slot.x, slot.y, slot.width, slot.height);
  const { keyed, onRim } = keyOut(window, background, true);
  decontaminateSoftEdges(keyed, background);
  removeOutlineSpill(keyed, background);
  despillOutline(keyed, background);
  bleedEdges(keyed, background);
  keepEnclosed(keyed, window, background, null, true);
  stripLeakedLabelArtifacts(keyed, window, expected);
  despillOutline(keyed, background, 3);
  polishCutoutEdges(keyed, window, background);
  const image = resizeRgba(keyed, expected.width, expected.height);
  let both = 0, either = 0, drawnCount = 0, expectedCount = 0;
  for (let index = 3; index < image.rgba.length; index += 4) {
    const drawn = image.rgba[index] > 128, wanted = expected.rgba[index] > 128;
    if (drawn) drawnCount += 1;
    if (wanted) expectedCount += 1;
    if (drawn && wanted) both += 1;
    if (drawn || wanted) either += 1;
  }
  const overlap = either ? both / either : 0;
  const tooSmall = expectedCount > 0 ? drawnCount < expectedCount * MIN_FREE_AREA_SHARE : drawnCount === 0;
  const clipped = onRim > 0.025 * (slot.width + slot.height);
  return { regionName: slot.regionName, image, overlap, suspect: tooSmall || clipped, dx: 0, dy: 0, detail: keyed };
}

/** Short Chinese anti-duplication instruction derived strictly from the slot labels present on one free-shape sheet. */
export function freeSheetSlotNote(plan: SheetPlan): string {
  const labels = [...new Set(plan.slots.map((slot) => slot.label).filter((label): label is string => Boolean(label)))];
  if (labels.length < 2) return '';
  const notes: string[] = [];
  const hasTorso = labels.some((label) => /\bTORSO\b/u.test(label));
  const separateFromTorso = labels.filter((label) => (
    label === 'L SHOULDER'
    || label === 'R SHOULDER'
    || label.startsWith('SHLDR')
    || label === 'BELT'
    || /\b(?:FRONT HEM|FR-HEM|SKIRT|SKRT|BK-SKRT|INNER HEM|IN-HEM|HIP GUARD|HIP-GD|CHEST ARMOR|CH-ARM|COLLAR|LAPEL|CAPE|WING)\b/u.test(label)
  ));
  if (hasTorso && separateFromTorso.length) {
    const hasSeparateCollarOrLapel = separateFromTorso.some((label) => /\b(?:COLLAR|LAPEL)\b/u.test(label));
    const neckSolidSuffix = hasSeparateCollarOrLapel
      ? '，但 TORSO 顶部颈部肤色与内领打底仍须画实闭合、严禁掏空露背景'
      : '';
    notes.push(`本张画布已单独列出 ${separateFromTorso.join('、')} 槽位：TORSO（躯干）槽位仅绘制胸腹主衣身，不要重复画出这些部件${neckSolidSuffix}。`);
  }
  const hasBelt = labels.some((label) => /\bBELT\b/u.test(label));
  const hasSkirtOrHem = labels.some((label) => /\b(?:FRONT HEM|FR-HEM|SKIRT|SKRT|BK-SKRT|INNER HEM|IN-HEM)\b/u.test(label));
  if (hasBelt && hasSkirtOrHem) {
    notes.push('BELT（腰带）槽位仅绘制腰带/腰封本体，不要重复画出裙摆或前摆。');
  }
  const hasShinOrLeg = labels.some((label) => /\b(?:SHIN|LEG|F-LEG|H-LEG)\b/u.test(label));
  const hasFoot = labels.some((label) => /\b(?:FOOT|BOOT|HOOF)\b/u.test(label));
  if (hasShinOrLeg && hasFoot) {
    notes.push('SHIN/LEG（小腿/腿）槽位仅绘制下肢或裤腿（不含鞋脚），FOOT/BOOT（脚/鞋）槽位仅绘制鞋靴或脚部。');
  }
  const hasForearm = labels.some((label) => /\b(?:FOREARM|F-ARM)\b/u.test(label));
  const hasHand = labels.some((label) => /\b(?:HAND|FINGERS|FNGR)\b/u.test(label));
  if (hasForearm && hasHand) {
    notes.push('FOREARM（小臂）槽位仅绘制手臂/衣袖（不含手掌），HAND/FINGERS（手/指）槽位仅绘制手部/腕口。');
  }
  const hasSleeve = labels.some((label) => /\bSLEEVE\b/u.test(label));
  if (hasForearm && hasSleeve) {
    notes.push('FOREARM（小臂）槽位仅绘制手臂主体，SLEEVE（垂袖）槽位仅绘制下垂袖摆，不要重复画出袖口或饰品。');
  } else if (hasSleeve) {
    notes.push(
      `SLEEVE（广袖/衣袖）槽位仅绘制宽大衣袖与袖口布料（严禁把垂袖画成裸露小臂，也严禁在袖口内多画出一只手或拳头）${hasHand ? '，HAND/FINGERS（手/指）槽位单独绘制手部。' : '。'}`,
    );
  }
  const hasBracer = labels.some((label) => /\b(?:BRACER|BRCR)\b/u.test(label));
  if (hasBracer && hasHand) {
    notes.push('BRACER（护腕）槽位仅绘制腕甲/护腕本体，勿画手掌。');
  }
  if (labels.some((label) => /\b(?:LEG ARMOR|LG-ARM)\b/u.test(label))) {
    notes.push('LEG ARMOR（腿甲）槽位仅绘制护腿甲片，勿重复画大腿主裤腿。');
  }
  const hasClothRibbon = labels.some((label) => /\b(?:SASH|RIBBON|CAPE)\b/u.test(label));
  if (hasClothRibbon) {
    notes.push(
      hasShinOrLeg || hasForearm
        ? '在 SASH/RIBBON/CAPE（飘带/绶带/披风）槽位中，请将零碎布片合并为 1–2 条带圆润腰部连接根部的连续飘带，严禁在 SHIN/LEG/FOREARM 槽位上重复画出飘带。'
        : '在 SASH/RIBBON/CAPE（飘带/绶带/披风）槽位中，请将零碎布片合并为 1–2 条带圆润腰部连接根部的连续飘带。',
    );
  }
  if (labels.some((label) => /\b(?:WING|TAIL)\b/u.test(label))) {
    notes.push('WING/TAIL（羽翼/尾部）槽位请绘出完整连续的羽翼或尾部轮廓，严禁重复画在躯干或腿部槽位上。');
  }
  if (labels.some((label) => label.startsWith('BK ') || label.startsWith('ALT ') || label.startsWith('SIDE ') || label.startsWith('C '))) {
    notes.push('带有 BK 前缀的槽位为纯背面视角部件（严格参考背面视图，严禁画正脸或前胸）；带有 SIDE、ALT 或 C 前缀的槽位为侧面或动作切换帧，请按该槽位引导朝向绘制对应的侧面/备用视角完整单件。');
  }
  return notes.join('');
}

/** Explicit Chinese view-isolation instruction appended to dedicated back/side parts sheets. */
export function viewSheetPromptNote(
  viewKind: 'front' | 'side_right' | 'side_left' | 'back' | 'local_variant' | undefined,
  hasOwnViewPose: boolean,
): string {
  if (viewKind === 'back') {
    return hasOwnViewPose
      ? '【纯背面视角专用部件版】本张画布的全部槽位均属于角色背影视角：请严格对齐图2（已确认的背面同姿势图）的后脑勺、背部衣领、后背裙摆、披风与四肢背面细节，严禁画出正面五官、正脸或前胸纹样。'
      : '【纯背面视角专用部件版】本张画布的全部槽位均属于角色背影视角：请以图2（三视图设定图最右侧的背面视图）为最高外观权威，完整绘制后脑勺、背部衣领、后背服装/披风与四肢背面；图3（正面同姿势图）仅用于保持画风、勾线粗细与配色一致，严禁把图3的正脸五官或前胸花纹照搬到本版任何槽位！';
  }
  if (viewKind === 'side_right' || viewKind === 'side_left') {
    const dir = viewKind === 'side_left' ? '朝向画面左侧' : '朝向画面右侧';
    return hasOwnViewPose
      ? `【侧面视角专用部件版（${dir}）】本张画布的全部槽位均属于角色${dir}的侧面视角：请严格对齐图2（已确认的侧面同姿势图）的侧脸轮廓、侧发层次与侧面服装剪裁，严禁画成正脸。`
      : `【侧面视角专用部件版（${dir}）】本张画布的全部槽位均属于角色${dir}的侧面视角：请以图2（三视图设定图中的侧面视图）为最高外观权威并按槽位引导自然转绘为${dir}侧面；图3（正面同姿势图）仅用于保持画风、勾线粗细与配色一致，严禁把正面五官或正面对称前胸照搬到侧面槽位！`;
  }
  return '';
}

/** Plan for a standalone exploded free-parts sheet (no fixed template slots). */
export function planExplodedRequest(backgroundColor: string): SheetPlan {
  return { sheetIndex: 0, width: EXPLODED_SIZE.width, height: EXPLODED_SIZE.height, scale: 1, backgroundColor, detailLossWarning: false, slots: [] };
}

/** Removes the solid background from a standalone exploded parts sheet while preserving every isolated floating part. */
export function extractExplodedSheet(raw: RgbaImage, fallbackBackground?: string): RgbaImage {
  const background = raw.width >= 16 && raw.height >= 16
    ? borderBackground(raw)
    : fallbackBackground ? parseHexColor(fallbackBackground) : [255, 255, 255] as [number, number, number];
  const { width, height, rgba } = raw;
  const out = createImage(width, height);
  const keyFar = 96;
  for (let index = 0; index < width * height; index += 1) {
    const distance = channelDistance(rgba, index * 4, background);
    out.rgba.set(rgba.subarray(index * 4, index * 4 + 3), index * 4);
    out.rgba[index * 4 + 3] = distance <= KEY_NEAR ? 0 : distance >= keyFar ? 255 : Math.round(((distance - KEY_NEAR) / (keyFar - KEY_NEAR)) * 255);
  }
  decontaminateSoftEdges(out, background);
  removeOutlineSpill(out, background);
  despillOutline(out, background);
  bleedEdges(out, background);
  keepEnclosed(out, raw, background, null, true);
  polishCutoutEdges(out, raw, background);
  return out;
}

export type RenderFreePoseSlotOptions = {
  /** Mask (1 = truly occluded behind another slot or hair on the pose character). When set, faint guide is ONLY drawn here. */
  occludedMask?: Mask;
  /** Mask (1 = template pixel landing on empty pose background). Faint guide is NEVER drawn where absentMask is 1. */
  absentMask?: Mask;
};

/**
 * Composites a pose-image cutout for one free-shape slot over a faint silhouette guide of the padded template part:
 * - Visible & expanded pose pixels stay crisp full-opacity RGB from the approved pose image (preserving finer 2× cutout detail when present).
 * - Truly occluded original pixels (where another slot or hair stood in front on the pose character) show the faint guide tone
 *   so the model knows to complete the hidden area seamlessly in matching fabric.
 * - Absent/narrowed areas (where the pose image clearly shows empty background) and untouched padding stay transparent
 *   so the model never hallucinates oversized template armor plates.
 */
export function renderFreePoseSlot(
  poseCutout: RgbaImage,
  paddedOriginal: RgbaImage,
  backgroundHex: string,
  options?: RenderFreePoseSlotOptions,
): RgbaImage {
  const background = parseHexColor(backgroundHex);
  const rimTone = guideToneOf(background, FREE_GUIDE_DISTANCE);
  const fillTone = guideToneOf(background, Math.round(FREE_GUIDE_DISTANCE * 0.55));
  const useCutoutSize = poseCutout.width >= paddedOriginal.width && poseCutout.height >= paddedOriginal.height;
  const width = useCutoutSize ? poseCutout.width : paddedOriginal.width;
  const height = useCutoutSize ? poseCutout.height : paddedOriginal.height;
  const target = poseCutout.width === width && poseCutout.height === height ? poseCutout : resizeRgba(poseCutout, width, height);
  const padded = paddedOriginal.width === width && paddedOriginal.height === height ? paddedOriginal : resizeRgba(paddedOriginal, width, height);
  const out = createImage(width, height);
  const occludedMask = options?.occludedMask;
  const rawAbsentMask = options?.absentMask;
  const absentMask = rawAbsentMask && canApplyAbsentMask(padded, rawAbsentMask) ? rawAbsentMask : undefined;
  const rimRadius = Math.max(2, Math.round((2 * width) / Math.max(1, paddedOriginal.width)));
  const guideAt = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    if (padded.rgba[(y * width + x) * 4 + 3] < 64) return false;
    if (absentMask && maskBitAt(absentMask, x, y, width, height)) return false;
    if (occludedMask && !maskBitAt(occludedMask, x, y, width, height)) return false;
    return true;
  };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const idx = (y * width + x) * 4;
    const pa = target.rgba[idx + 3];
    if (pa >= 200) {
      out.rgba.set(target.rgba.subarray(idx, idx + 3), idx);
      out.rgba[idx + 3] = 255;
      continue;
    }
    if (guideAt(x, y)) {
      let isRim = false;
      for (let oy = -rimRadius; oy <= rimRadius && !isRim; oy += 1) for (let ox = -rimRadius; ox <= rimRadius; ox += 1) {
        if (!guideAt(x + ox, y + oy)) { isRim = true; break; }
      }
      const guide = isRim ? rimTone : fillTone;
      if (pa > 0) {
        const a = pa / 255;
        for (let c = 0; c < 3; c += 1) out.rgba[idx + c] = Math.round(target.rgba[idx + c] * a + guide[c] * (1 - a));
        out.rgba[idx + 3] = 255;
      } else {
        out.rgba.set(guide, idx);
        out.rgba[idx + 3] = 255;
      }
    } else if (pa > 0) {
      out.rgba.set(target.rgba.subarray(idx, idx + 4), idx);
    }
  }
  return out;
}

/** Offline stand-in for a free-mode sheet: draws a reshaped diamond/cloak silhouette inside placeholder slots and recolors locked slots (including pure-silhouette locked slots) without touching label pills outside slots. */
export function fakeRepaintFreeSheet(sheet: RgbaImage, backgroundHex: string, placeholders: Set<string>, plan: SheetPlan, shift = 140): RgbaImage {
  const background = parseHexColor(backgroundHex);
  const out = createImage(sheet.width, sheet.height, [...background, 255]);
  const placeholderSlots = plan.slots.filter((slot) => placeholders.has(slot.regionName));
  const lockedSlots = plan.slots.filter((slot) => !placeholders.has(slot.regionName));
  for (const slot of lockedSlots) {
    for (let y = Math.max(0, slot.y); y < Math.min(sheet.height, slot.y + slot.height); y += 1) {
      for (let x = Math.max(0, slot.x); x < Math.min(sheet.width, slot.x + slot.width); x += 1) {
        const from = (y * sheet.width + x) * 4;
        if (channelDistance(sheet.rgba, from, background) <= 6) continue;
        const [r, g, b] = sheet.rgba.subarray(from, from + 3);
        let nr = (r + shift) % 256, ng = (g + 40) % 256, nb = (b + 120) % 256;
        if (Math.max(Math.abs(nr - background[0]), Math.abs(ng - background[1]), Math.abs(nb - background[2])) <= KEY_NEAR + 24) {
          nr = (nr + 97) % 256;
          ng = (ng + 83) % 256;
          nb = (nb + 71) % 256;
        }
        out.rgba.set([nr, ng, nb, 255], from);
      }
    }
  }
  // Draw bold new shapes that clearly extend beyond the original template silhouette inside each padded placeholder slot.
  placeholderSlots.forEach((slot, idx) => {
    const cx = slot.x + slot.width / 2, cy = slot.y + slot.height / 2;
    const rx = Math.max(4, slot.width * 0.44), ry = Math.max(4, slot.height * 0.44);
    const colour: [number, number, number, number] = [
      (210 - idx * 37 + shift) % 220 + 20,
      (90 + idx * 53) % 200 + 20,
      (160 + idx * 29) % 220 + 20,
      255,
    ];
    for (let y = Math.max(0, slot.y + 3); y < Math.min(sheet.height, slot.y + slot.height - 3); y += 1) {
      for (let x = Math.max(0, slot.x + 3); x < Math.min(sheet.width, slot.x + slot.width - 3); x += 1) {
        const nx = (x + 0.5 - cx) / rx, ny = (y + 0.5 - cy) / ry;
        const shape = Math.abs(nx) * 0.85 + Math.abs(ny) * 0.72 <= 0.92 && (nx * nx + ny * ny) <= 1.0;
        if (shape) out.rgba.set(colour, (y * sheet.width + x) * 4);
      }
    }
  });
  return out;
}

/** Offline stand-in for an exploded free-parts sheet: several well-separated painted pieces on solid background. */
export function fakeExplodedSheet(backgroundHex: string): RgbaImage {
  const { width, height } = EXPLODED_SIZE;
  const out = createImage(width, height, [...parseHexColor(backgroundHex), 255]);
  const pieces: Array<{ cx: number; cy: number; rx: number; ry: number; rgba: [number, number, number, number] }> = [
    { cx: 768, cy: 190, rx: 105, ry: 110, rgba: [235, 195, 165, 255] },
    { cx: 768, cy: 490, rx: 145, ry: 170, rgba: [180, 62, 74, 255] },
    { cx: 430, cy: 420, rx: 75, ry: 155, rgba: [214, 152, 72, 255] },
    { cx: 1106, cy: 420, rx: 75, ry: 155, rgba: [214, 152, 72, 255] },
    { cx: 610, cy: 800, rx: 80, ry: 145, rgba: [64, 92, 138, 255] },
    { cx: 926, cy: 800, rx: 80, ry: 145, rgba: [64, 92, 138, 255] },
    { cx: 1320, cy: 520, rx: 48, ry: 280, rgba: [110, 76, 52, 255] },
  ];
  for (const piece of pieces) {
    for (let y = Math.max(0, Math.floor(piece.cy - piece.ry)); y <= Math.min(height - 1, Math.ceil(piece.cy + piece.ry)); y += 1) {
      for (let x = Math.max(0, Math.floor(piece.cx - piece.rx)); x <= Math.min(width - 1, Math.ceil(piece.cx + piece.rx)); x += 1) {
        const d = ((x + 0.5 - piece.cx) / piece.rx) ** 2 + ((y + 0.5 - piece.cy) / piece.ry) ** 2;
        if (d <= 1) out.rgba.set(piece.rgba, (y * width + x) * 4);
      }
    }
  }
  return out;
}
