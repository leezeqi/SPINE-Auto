// Automatic connected-component slicing and affine paste-back compositing for standalone exploded parts sheets.
// Pure module: no DOM, no bare package imports.
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import type { PartPlacement, RgbaImage } from './contracts.ts';
import { createImage, readRect } from './image.ts';
import { resizeRgba } from './resample.ts';

/** Maximum side length (in 1x template pixels) for a paste alignment box so repackAtlas and 2x sharp output stay safe. */
export const MAX_PASTE_BOX_SIDE = Math.min(1400, ATLAS_MAX_SIDE - 64);
/** Extra workspace margin on each side of the original part when free-shape expansion is allowed. */
export const PASTE_ROOM_RATIO = 0.55;
/** Default alpha threshold for distinguishing solid piece pixels from transparent background. */
const DEFAULT_ALPHA_THRESHOLD = 24;

export type ExplodedPiece = {
  /** 1-based id in reading order (top-to-bottom bands, left-to-right). */
  id: number;
  /** Tight bounding box in exploded-sheet pixel coordinates. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Number of pixels above alphaThreshold belonging to this piece. */
  pixelCount: number;
  /** Tightly cropped straight-alpha RGBA cutout containing only this piece's pixels (zero neighbor bleed). */
  image: RgbaImage;
};

export type OpaqueBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
};

export type PasteTransform = {
  /** Piece center in 1x template-original pixel coordinates. */
  centerX: number;
  centerY: number;
  /** Uniform scale factor: template-original pixels per source piece pixel (> 0). */
  scale: number;
  /** Clockwise rotation in degrees. */
  rotation: number;
  flipX: boolean;
  flipY: boolean;
};

/** Tight bounding box of pixels with alpha >= threshold, or null if the image is empty. */
export function opaqueBoundsOf(image: RgbaImage, alphaThreshold = 16): OpaqueBounds | null {
  const { width, height, rgba } = image;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(row + x) * 4 + 3] < alphaThreshold) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  return { x: minX, y: minY, width: bw, height: bh, centerX: minX + bw / 2, centerY: minY + bh / 2 };
}

/**
 * Splits a transparent exploded parts sheet into isolated non-bleeding pieces via 8-connected components.
 * Small detached specks near a major piece are absorbed into their nearest piece; isolated dust is dropped.
 * 1-pixel anti-aliased fringe pixels adjacent to each piece are preserved cleanly.
 */
export function sliceExplodedPieces(
  image: RgbaImage,
  options?: { alphaThreshold?: number; minPixels?: number; absorbGap?: number },
): ExplodedPiece[] {
  const { width, height, rgba } = image;
  const total = width * height;
  if (total === 0) return [];

  const alphaThreshold = options?.alphaThreshold ?? DEFAULT_ALPHA_THRESHOLD;
  const minPixels = options?.minPixels ?? Math.max(48, Math.min(240, Math.round(total * 0.000055)));
  const absorbGap = options?.absorbGap ?? Math.max(4, Math.min(12, Math.round(Math.min(width, height) * 0.006)));

  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  const compCounts: number[] = [0];
  let nextLabel = 0;

  for (let start = 0; start < total; start += 1) {
    if (labels[start] !== 0 || rgba[start * 4 + 3] < alphaThreshold) continue;
    nextLabel += 1;
    labels[start] = nextLabel;
    let head = 0, tail = 0;
    queue[tail++] = start;
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width, y = (idx - x) / width;
      const y0 = y > 0 ? y - 1 : y, y1 = y + 1 < height ? y + 1 : y;
      const x0 = x > 0 ? x - 1 : x, x1 = x + 1 < width ? x + 1 : x;
      for (let ny = y0; ny <= y1; ny += 1) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx += 1) {
          const nIdx = row + nx;
          if (labels[nIdx] !== 0 || rgba[nIdx * 4 + 3] < alphaThreshold) continue;
          labels[nIdx] = nextLabel;
          queue[tail++] = nIdx;
        }
      }
    }
    compCounts.push(tail);
  }

  if (nextLabel === 0) return [];

  const isMajor = new Uint8Array(nextLabel + 1);
  let majorCount = 0;
  for (let id = 1; id <= nextLabel; id += 1) {
    if (compCounts[id] >= minPixels) {
      isMajor[id] = 1;
      majorCount += 1;
    }
  }
  // If every piece is tiny (e.g. a very small fixture or single small prop), keep anything >= 12 px.
  if (majorCount === 0) {
    for (let id = 1; id <= nextLabel; id += 1) {
      if (compCounts[id] >= 12) {
        isMajor[id] = 1;
        majorCount += 1;
      }
    }
  }
  if (majorCount === 0) return [];

  // Multi-source BFS up to `absorbGap` from all major component pixels to absorb nearby tiny fragments
  // and assign 1-pixel anti-aliased fringe pixels cleanly to their parent piece.
  const owner = new Int32Array(total);
  const dist = new Uint8Array(total);
  dist.fill(255);
  let qHead = 0, qTail = 0;

  for (let i = 0; i < total; i += 1) {
    const id = labels[i];
    if (id > 0 && isMajor[id]) {
      owner[i] = id;
      dist[i] = 0;
      const x = i % width, y = (i - x) / width;
      const isEdge =
        (x > 0 && labels[i - 1] !== id)
        || (x + 1 < width && labels[i + 1] !== id)
        || (y > 0 && labels[i - width] !== id)
        || (y + 1 < height && labels[i + width] !== id);
      if (isEdge) queue[qTail++] = i;
    }
  }

  while (qHead < qTail) {
    const idx = queue[qHead++];
    const d = dist[idx];
    if (d >= absorbGap) continue;
    const nd = d + 1;
    const own = owner[idx];
    const x = idx % width, y = (idx - x) / width;
    if (x > 0 && dist[idx - 1] > nd) { dist[idx - 1] = nd; owner[idx - 1] = own; queue[qTail++] = idx - 1; }
    if (x + 1 < width && dist[idx + 1] > nd) { dist[idx + 1] = nd; owner[idx + 1] = own; queue[qTail++] = idx + 1; }
    if (y > 0 && dist[idx - width] > nd) { dist[idx - width] = nd; owner[idx - width] = own; queue[qTail++] = idx - width; }
    if (y + 1 < height && dist[idx + width] > nd) { dist[idx + width] = nd; owner[idx + width] = own; queue[qTail++] = idx + width; }
  }

  // Decide which minor components belong to a nearby major piece.
  const remap = new Int32Array(nextLabel + 1);
  for (let id = 1; id <= nextLabel; id += 1) {
    if (isMajor[id]) remap[id] = id;
  }
  const minorBestDist = new Uint8Array(nextLabel + 1);
  minorBestDist.fill(255);
  const minorBestMajor = new Int32Array(nextLabel + 1);
  for (let i = 0; i < total; i += 1) {
    const id = labels[i];
    if (id <= 0 || isMajor[id]) continue;
    const d = dist[i];
    if (d <= absorbGap && owner[i] > 0 && d < minorBestDist[id]) {
      minorBestDist[id] = d;
      minorBestMajor[id] = owner[i];
    }
  }
  for (let id = 1; id <= nextLabel; id += 1) {
    if (!isMajor[id] && minorBestMajor[id] > 0) remap[id] = minorBestMajor[id];
  }

  // Build final pixel ownership: major pixels, absorbed minor pixels, and 1-pixel anti-aliased fringe.
  const finalOwner = new Int32Array(total);
  const minX = new Int32Array(nextLabel + 1).fill(width);
  const minY = new Int32Array(nextLabel + 1).fill(height);
  const maxX = new Int32Array(nextLabel + 1).fill(-1);
  const maxY = new Int32Array(nextLabel + 1).fill(-1);
  const finalCounts = new Int32Array(nextLabel + 1);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = row + x;
      const a = rgba[idx * 4 + 3];
      if (a === 0) continue;
      let target = 0;
      const id = labels[idx];
      if (id > 0) {
        target = remap[id];
      } else if (dist[idx] === 1 && owner[idx] > 0) {
        target = owner[idx];
      }
      if (target <= 0) continue;
      finalOwner[idx] = target;
      if (a >= alphaThreshold) finalCounts[target] += 1;
      if (x < minX[target]) minX[target] = x;
      if (x > maxX[target]) maxX[target] = x;
      if (y < minY[target]) minY[target] = y;
      if (y > maxY[target]) maxY[target] = y;
    }
  }

  const rawPieces: Array<Omit<ExplodedPiece, 'id'>> = [];
  for (let id = 1; id <= nextLabel; id += 1) {
    if (!isMajor[id] || maxX[id] < minX[id]) continue;
    const x0 = minX[id], y0 = minY[id];
    const pw = maxX[id] - x0 + 1, ph = maxY[id] - y0 + 1;
    const cutout = createImage(pw, ph);
    for (let py = 0; py < ph; py += 1) {
      const srcRow = (y0 + py) * width + x0;
      const dstRow = py * pw;
      for (let px = 0; px < pw; px += 1) {
        if (finalOwner[srcRow + px] !== id) continue;
        const srcOff = (srcRow + px) * 4;
        const dstOff = (dstRow + px) * 4;
        cutout.rgba[dstOff] = rgba[srcOff];
        cutout.rgba[dstOff + 1] = rgba[srcOff + 1];
        cutout.rgba[dstOff + 2] = rgba[srcOff + 2];
        cutout.rgba[dstOff + 3] = rgba[srcOff + 3];
      }
    }
    rawPieces.push({ x: x0, y: y0, width: pw, height: ph, pixelCount: finalCounts[id], image: cutout });
  }

  // Sort in intuitive reading order: top-to-bottom bands, then left-to-right.
  const bandHeight = Math.max(48, Math.round(height * 0.14));
  rawPieces.sort((a, b) => {
    const bandA = Math.floor((a.y + a.height / 2) / bandHeight);
    const bandB = Math.floor((b.y + b.height / 2) / bandHeight);
    if (bandA !== bandB) return bandA - bandB;
    return (a.x + a.width / 2) - (b.x + b.width / 2);
  });

  return rawPieces.map((entry, index) => ({ ...entry, id: index + 1 }));
}

/** Combines one or more selected pieces into a single cutout preserving their relative positions on the exploded sheet. */
export function combineExplodedPieces(
  pieces: readonly ExplodedPiece[],
): { x: number; y: number; width: number; height: number; image: RgbaImage } | null {
  if (!pieces.length) return null;
  if (pieces.length === 1) {
    const only = pieces[0];
    return { x: only.x, y: only.y, width: only.width, height: only.height, image: only.image };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const piece of pieces) {
    if (piece.x < minX) minX = piece.x;
    if (piece.y < minY) minY = piece.y;
    if (piece.x + piece.width > maxX) maxX = piece.x + piece.width;
    if (piece.y + piece.height > maxY) maxY = piece.y + piece.height;
  }
  const width = maxX - minX, height = maxY - minY;
  const out = createImage(width, height);
  for (const piece of pieces) {
    const ox = piece.x - minX, oy = piece.y - minY;
    for (let y = 0; y < piece.height; y += 1) {
      for (let x = 0; x < piece.width; x += 1) {
        const srcOff = (y * piece.width + x) * 4;
        const sa = piece.image.rgba[srcOff + 3];
        if (sa === 0) continue;
        const dstOff = ((oy + y) * width + (ox + x)) * 4;
        const da = out.rgba[dstOff + 3];
        if (da === 0 || sa >= da) {
          out.rgba[dstOff] = piece.image.rgba[srcOff];
          out.rgba[dstOff + 1] = piece.image.rgba[srcOff + 1];
          out.rgba[dstOff + 2] = piece.image.rgba[srcOff + 2];
          out.rgba[dstOff + 3] = sa;
        }
      }
    }
  }
  return { x: minX, y: minY, width, height, image: out };
}

/** Crops an arbitrary user-dragged rectangle from the exploded sheet and trims its empty margins. */
export function cropExplodedRect(
  sheet: RgbaImage,
  rect: { x: number; y: number; width: number; height: number },
): { x: number; y: number; width: number; height: number; image: RgbaImage } | null {
  const x0 = Math.max(0, Math.min(sheet.width - 1, Math.floor(rect.x)));
  const y0 = Math.max(0, Math.min(sheet.height - 1, Math.floor(rect.y)));
  const x1 = Math.max(x0 + 1, Math.min(sheet.width, Math.ceil(rect.x + rect.width)));
  const y1 = Math.max(y0 + 1, Math.min(sheet.height, Math.ceil(rect.y + rect.height)));
  const raw = readRect(sheet, x0, y0, x1 - x0, y1 - y0);
  const tight = opaqueBoundsOf(raw, 8);
  if (!tight) return null;
  const trimmed = readRect(raw, tight.x, tight.y, tight.width, tight.height);
  return { x: x0 + tight.x, y: y0 + tight.y, width: tight.width, height: tight.height, image: trimmed };
}

/** Workspace box in 1x template-original coordinates used for aligning a pasted piece over a template slot. */
export function pasteWorkspaceBox(
  original: { width: number; height: number },
  options?: { minBox?: PartPlacement | null; canExpand?: boolean; roomRatio?: number },
): PartPlacement {
  const canExpand = options?.canExpand ?? true;
  if (!canExpand) return { offsetX: 0, offsetY: 0, width: original.width, height: original.height };

  const roomRatio = options?.roomRatio ?? PASTE_ROOM_RATIO;
  const room = Math.ceil(roomRatio * Math.max(original.width, original.height));
  let left = -room;
  let top = -room;
  let right = original.width + room;
  let bottom = original.height + room;

  const minBox = options?.minBox;
  if (minBox) {
    left = Math.min(left, Math.floor(minBox.offsetX));
    top = Math.min(top, Math.floor(minBox.offsetY));
    right = Math.max(right, Math.ceil(minBox.offsetX + minBox.width));
    bottom = Math.max(bottom, Math.ceil(minBox.offsetY + minBox.height));
  }

  let width = right - left;
  let height = bottom - top;
  if (width > MAX_PASTE_BOX_SIDE) {
    const excess = width - MAX_PASTE_BOX_SIDE;
    left += Math.floor(excess / 2);
    width = MAX_PASTE_BOX_SIDE;
  }
  if (height > MAX_PASTE_BOX_SIDE) {
    const excess = height - MAX_PASTE_BOX_SIDE;
    top += Math.floor(excess / 2);
    height = MAX_PASTE_BOX_SIDE;
  }
  return { offsetX: left, offsetY: top, width: Math.max(1, width), height: Math.max(1, height) };
}

/** Computes a sensible initial transform that fits the piece cleanly over the template original's opaque area. */
export function initialPasteTransform(
  piece: { width: number; height: number },
  original: RgbaImage,
): { baseScale: number; transform: PasteTransform } {
  const bounds = opaqueBoundsOf(original, 24) ?? {
    x: 0, y: 0, width: original.width, height: original.height,
    centerX: original.width / 2, centerY: original.height / 2,
  };
  const rawScale = Math.min(bounds.width / Math.max(1, piece.width), bounds.height / Math.max(1, piece.height));
  const baseScale = Math.min(8, Math.max(0.05, Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1));
  return {
    baseScale,
    transform: {
      centerX: bounds.centerX,
      centerY: bounds.centerY,
      scale: baseScale,
      rotation: 0,
      flipX: false,
      flipY: false,
    },
  };
}

/** Premultiplied bilinear RGBA sample from `piece` at continuous pixel coordinates `(px, py)` (pixel centers at integer + 0.5 offset already removed). */
function samplePremulBilinear(piece: RgbaImage, px: number, py: number): [number, number, number, number] {
  const { width, height, rgba } = piece;
  if (px < -1 || py < -1 || px >= width || py >= height) return [0, 0, 0, 0];
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const fx = px - x0, fy = py - y0;
  const x1 = x0 + 1, y1 = y0 + 1;

  let pr = 0, pg = 0, pb = 0, pa = 0;
  const add = (x: number, y: number, w: number) => {
    if (w <= 0 || x < 0 || y < 0 || x >= width || y >= height) return;
    const off = (y * width + x) * 4;
    const a = rgba[off + 3] / 255;
    if (a <= 0) return;
    const wa = w * a;
    pr += rgba[off] * wa;
    pg += rgba[off + 1] * wa;
    pb += rgba[off + 2] * wa;
    pa += wa;
  };
  add(x0, y0, (1 - fx) * (1 - fy));
  add(x1, y0, fx * (1 - fy));
  add(x0, y1, (1 - fx) * fy);
  add(x1, y1, fx * fy);
  return [pr, pg, pb, pa];
}

/**
 * Renders `piece` transformed by `transform` into `box` (1x template-original pixel coordinates) at resolution `detailScale`.
 * Uses premultiplied-alpha bilinear sampling (and 2x2 supersampling when downscaling strongly) to avoid dark edge halos.
 */
export function composePieceIntoBox(
  piece: RgbaImage,
  box: PartPlacement,
  transform: PasteTransform,
  detailScale: 1 | 2 = 1,
): RgbaImage {
  const outW = Math.max(1, Math.round(box.width * detailScale));
  const outH = Math.max(1, Math.round(box.height * detailScale));
  const out = createImage(outW, outH);
  const scale = Math.max(1e-4, transform.scale);
  const rad = (transform.rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const invScale = 1 / scale;
  const fxSign = transform.flipX ? -1 : 1;
  const fySign = transform.flipY ? -1 : 1;
  const halfW = piece.width / 2 - 0.5;
  const halfH = piece.height / 2 - 0.5;
  const supersample = scale * detailScale < 0.75;
  const subOffsets = supersample ? [-0.25, 0.25] : [0];
  const invSamples = 1 / (subOffsets.length * subOffsets.length);

  for (let dy = 0; dy < outH; dy += 1) {
    const row = dy * outW;
    for (let dx = 0; dx < outW; dx += 1) {
      let pr = 0, pg = 0, pb = 0, pa = 0;
      for (let sy = 0; sy < subOffsets.length; sy += 1) {
        const ty = box.offsetY + (dy + 0.5 + subOffsets[sy]) / detailScale;
        const vy = ty - transform.centerY;
        for (let sx = 0; sx < subOffsets.length; sx += 1) {
          const tx = box.offsetX + (dx + 0.5 + subOffsets[sx]) / detailScale;
          const vx = tx - transform.centerX;
          const rx = (vx * cos + vy * sin) * invScale * fxSign;
          const ry = (-vx * sin + vy * cos) * invScale * fySign;
          const [sr, sg, sb, sa] = samplePremulBilinear(piece, rx + halfW, ry + halfH);
          pr += sr; pg += sg; pb += sb; pa += sa;
        }
      }
      pa *= invSamples;
      if (pa <= 1e-4) continue;
      pr *= invSamples; pg *= invSamples; pb *= invSamples;
      const off = (row + dx) * 4;
      out.rgba[off] = Math.min(255, Math.max(0, Math.round(pr / pa)));
      out.rgba[off + 1] = Math.min(255, Math.max(0, Math.round(pg / pa)));
      out.rgba[off + 2] = Math.min(255, Math.max(0, Math.round(pb / pa)));
      out.rgba[off + 3] = Math.min(255, Math.max(0, Math.round(pa * 255)));
    }
  }
  return out;
}

/** Lowers each pixel's alpha in `image` to not exceed `outline`'s alpha (resized if needed). */
export function clipImageToOutline(image: RgbaImage, outline: RgbaImage): void {
  const mask = outline.width === image.width && outline.height === image.height
    ? outline
    : resizeRgba(outline, image.width, image.height);
  for (let i = 3; i < image.rgba.length; i += 4) {
    if (mask.rgba[i] < image.rgba[i]) image.rgba[i] = mask.rgba[i];
  }
}

/** Computes a tight sub-placement inside `box` containing all non-transparent pixels of `composed1x` (+ margin). */
export function tightPastePlacement(
  composed1x: RgbaImage,
  box: PartPlacement,
  margin = 2,
): PartPlacement | null {
  const bounds = opaqueBoundsOf(composed1x, 4);
  if (!bounds) return null;
  const x0 = Math.max(0, bounds.x - margin);
  const y0 = Math.max(0, bounds.y - margin);
  const x1 = Math.min(box.width, bounds.x + bounds.width + margin);
  const y1 = Math.min(box.height, bounds.y + bounds.height + margin);
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  return { offsetX: box.offsetX + x0, offsetY: box.offsetY + y0, width, height };
}
