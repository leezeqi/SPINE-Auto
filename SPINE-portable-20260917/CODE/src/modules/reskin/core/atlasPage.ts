// Converting between a region's packed rectangle in a premultiplied atlas page and the
// part at its original size (straight alpha). Supports all 4 Pixi/Spine D8 rotation codes:
// 0 = upright (0°), 6 = 90° CCW (`rotate: true` / `rotate: 90`), 4 = 180° (`rotate: 180`), 2 = 90° CW (`rotate: 270`).
import type { RgbaImage, SelfCheckResult, TemplateAtlasRegion } from './contracts.ts';
import { cloneImage, createImage, premultiply, readRect, unpremultiply, writeRect } from './image.ts';

/** Canonical Spine atlas `rotate:` value → Pixi groupD8 `textureRotate` code (0, 2, 4, or 6). */
export function parseAtlasRotateValue(raw: string | undefined | null): 0 | 2 | 4 | 6 {
  const clean = (raw ?? '').trim().toLowerCase();
  if (clean === 'true' || clean === '90') return 6;
  if (clean === '180') return 4;
  if (clean === '270') return 2;
  return 0;
}

/** Parses `rotate:` from an atlas region's raw field lines into canonical `textureRotate` (0, 2, 4, or 6). */
export function parseAtlasRegionRotate(lines: readonly string[]): 0 | 2 | 4 | 6 {
  const line = lines.find((entry) => entry.trimStart().startsWith('rotate:'));
  if (!line) return 0;
  return parseAtlasRotateValue(line.slice(line.indexOf(':') + 1));
}

/** Top-left of the trimmed area inside the original-size part. */
function trimmedOrigin(region: TemplateAtlasRegion): { left: number; top: number } {
  return { left: region.offsetX, top: region.originalHeight - region.offsetY - region.height };
}

/** Packed block (as stored in the page) → trimmed part in its original orientation. */
function unrotate(block: RgbaImage, region: TemplateAtlasRegion): RgbaImage {
  const rot = region.textureRotate;
  if (!rot) return block;
  const width = region.width, height = region.height;
  const out = createImage(width, height);
  if (rot === 2) {
    // 270° CCW / 90° CW packed: sx = height - 1 - ty, sy = tx
    for (let ty = 0; ty < height; ty += 1) for (let tx = 0; tx < width; tx += 1) {
      const from = (tx * block.width + (height - 1 - ty)) * 4;
      out.rgba.set(block.rgba.subarray(from, from + 4), (ty * width + tx) * 4);
    }
    return out;
  }
  if (rot === 4) {
    // 180° packed: sx = width - 1 - tx, sy = height - 1 - ty
    for (let ty = 0; ty < height; ty += 1) for (let tx = 0; tx < width; tx += 1) {
      const from = ((height - 1 - ty) * block.width + (width - 1 - tx)) * 4;
      out.rgba.set(block.rgba.subarray(from, from + 4), (ty * width + tx) * 4);
    }
    return out;
  }
  // Default Spine 3.8 `rotate: true` / `90` (rot === 6, or legacy truthy value): 90° CCW
  for (let ty = 0; ty < height; ty += 1) for (let tx = 0; tx < width; tx += 1) {
    const from = ((width - 1 - tx) * block.width + ty) * 4;
    out.rgba.set(block.rgba.subarray(from, from + 4), (ty * width + tx) * 4);
  }
  return out;
}

/** Trimmed part in original orientation → block as stored in the page. */
function rotate(trimmed: RgbaImage, region: TemplateAtlasRegion): RgbaImage {
  const rot = region.textureRotate;
  if (!rot) return trimmed;
  const out = createImage(region.packedWidth, region.packedHeight);
  if (rot === 2) {
    // Inverse of rot === 2: tx = y, ty = height - 1 - x
    for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
      const from = ((trimmed.height - 1 - x) * trimmed.width + y) * 4;
      out.rgba.set(trimmed.rgba.subarray(from, from + 4), (y * out.width + x) * 4);
    }
    return out;
  }
  if (rot === 4) {
    // Inverse of rot === 4: tx = width - 1 - x, ty = height - 1 - y
    for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
      const from = ((trimmed.height - 1 - y) * trimmed.width + (trimmed.width - 1 - x)) * 4;
      out.rgba.set(trimmed.rgba.subarray(from, from + 4), (y * out.width + x) * 4);
    }
    return out;
  }
  // rot === 6 (90° CCW): tx = width - 1 - y, ty = x
  for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
    const from = (x * trimmed.width + (trimmed.width - 1 - y)) * 4;
    out.rgba.set(trimmed.rgba.subarray(from, from + 4), (y * out.width + x) * 4);
  }
  return out;
}

export function extractOriginalPart(pagePma: RgbaImage, region: TemplateAtlasRegion): RgbaImage {
  const block = readRect(pagePma, region.x, region.y, region.packedWidth, region.packedHeight);
  const trimmed = unpremultiply(unrotate(block, region));
  const part = createImage(region.originalWidth, region.originalHeight);
  const { left, top } = trimmedOrigin(region);
  writeRect(part, trimmed, left, top);
  return part;
}

export function writePartIntoPage(pagePma: RgbaImage, region: TemplateAtlasRegion, part: RgbaImage): void {
  if (part.width !== region.originalWidth || part.height !== region.originalHeight) {
    throw new Error(`RESKIN_PART_SIZE_MISMATCH:${region.name}`);
  }
  const { left, top } = trimmedOrigin(region);
  const block = premultiply(rotate(readRect(part, left, top, region.width, region.height), region));
  writeRect(pagePma, createImage(region.packedWidth, region.packedHeight), region.x, region.y);
  writeRect(pagePma, block, region.x, region.y);
}

/**
 * Writes every region back from its original image (or, when there is none, from the page
 * itself) into a copy of the page, then compares each packed rectangle with the shipped page.
 */
export function selfCheckTemplate(pagePma: RgbaImage, entries: Array<{ region: TemplateAtlasRegion; original: RgbaImage | null }>): SelfCheckResult {
  const rebuilt = cloneImage(pagePma);
  for (const { region, original } of entries) writePartIntoPage(rebuilt, region, original ?? extractOriginalPart(pagePma, region));
  let maxAlphaDelta = 0, maxRgbDelta = 0;
  const failed = new Set<string>();
  for (const { region } of entries) {
    for (let y = region.y; y < region.y + region.packedHeight; y += 1) for (let x = region.x; x < region.x + region.packedWidth; x += 1) {
      const index = (y * pagePma.width + x) * 4;
      const alphaDelta = Math.abs(rebuilt.rgba[index + 3] - pagePma.rgba[index + 3]);
      let rgbDelta = 0;
      for (let channel = 0; channel < 3; channel += 1) rgbDelta = Math.max(rgbDelta, Math.abs(rebuilt.rgba[index + channel] - pagePma.rgba[index + channel]));
      maxAlphaDelta = Math.max(maxAlphaDelta, alphaDelta);
      maxRgbDelta = Math.max(maxRgbDelta, rgbDelta);
      if (alphaDelta > 1 || rgbDelta > 2) failed.add(region.name);
    }
  }
  return { ok: failed.size === 0, maxAlphaDelta, maxRgbDelta, failedRegions: [...failed].sort() };
}
