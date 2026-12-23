// 成品清晰度: the same Spine output in more pixels. The skeleton gives every picture its size in the game, so an atlas
// whose pages, rectangles and pictures are all N times as large shows the same character, N times as fine. The models draw
// parts 1.2–2.7 times as large as the templates have them, and more at 2K: at the template's size most of that is lost. Pure module.
import type { TemplateAtlasRegion } from '../../template-index/staticTemplateContracts.ts';
import type { RgbaImage } from './contracts.ts';
import { parseAtlasRegionRotate, writePartIntoPage } from './atlasPage.ts';
import { parseAtlasText, writeAtlasText, type AtlasDoc } from './atlasWrite.ts';
import { createImage, readRect } from './image.ts';
import { resizeRgba } from './resample.ts';

/** How many times the template's pixels a sharp output has, each way. */
export const SHARP_SCALE = 2;
/** The largest texture phones and engines take without asking. */
export const SHARP_MAX_SIDE = 4096;

/** A page of this size can be made sharp; parts that take another shape never let one grow past ATLAS_MAX_SIDE. */
export const canBeSharp = (pages: Array<{ width: number; height: number }>): boolean => pages.every(({ width, height }) => Math.max(width, height) * SHARP_SCALE <= SHARP_MAX_SIDE);

const SCALED_FIELDS = new Set(['xy', 'size', 'orig', 'offset', 'split', 'pad']);

/** The atlas with every length in it `scale` times as large. */
export function scaleAtlas(doc: AtlasDoc, scale: number): AtlasDoc {
  const scaled = (lines: string[]) => lines.map((line) => {
    const colon = line.indexOf(':');
    return SCALED_FIELDS.has(line.slice(0, colon).trim()) ? line.slice(0, colon) + line.slice(colon).replace(/-?\d+/gu, (value) => String(Number(value) * scale)) : line;
  });
  return { ...doc, pages: doc.pages.map((page) => ({
    name: page.name, headerLines: scaled(page.headerLines),
    regions: page.regions.map((region) => ({ name: region.name, lines: scaled(region.lines), x: region.x * scale, y: region.y * scale, packedWidth: region.packedWidth * scale, packedHeight: region.packedHeight * scale })),
  })) };
}

/** One region of an atlas text as writePartIntoPage wants it. */
function geometryOf(pageName: string, region: AtlasDoc['pages'][number]['regions'][number]): TemplateAtlasRegion {
  const numbers = (key: string) => (region.lines.find((line) => line.trimStart().startsWith(`${key}:`))?.split(':')[1].split(',') ?? []).map(Number);
  const textureRotate = parseAtlasRegionRotate(region.lines), [width, height] = numbers('size'), [originalWidth, originalHeight] = numbers('orig'), [offsetX, offsetY] = numbers('offset');
  return { name: region.name, pageName, x: region.x, y: region.y, packedWidth: region.packedWidth, packedHeight: region.packedHeight, width, height, originalWidth: originalWidth ?? width, originalHeight: originalHeight ?? height, offsetX: offsetX ?? 0, offsetY: offsetY ?? 0, textureRotate };
}

/** The template's own pictures at the sharp size, by region, as they lie on its page. They never change, so they are made once per template. */
export type SharpBase = Map<string, RgbaImage>;
export function sharpBase(atlasText: string, pagesPma: RgbaImage[]): SharpBase {
  const base: SharpBase = new Map();
  parseAtlasText(atlasText).pages.forEach((page, index) => {
    for (const { name, x, y, packedWidth, packedHeight } of page.regions) base.set(name, resizeRgba(readRect(pagesPma[index], x, y, packedWidth, packedHeight), packedWidth * SHARP_SCALE, packedHeight * SHARP_SCALE, true));
  });
  return base;
}

/**
 * `atlasText` and `pages` are an output at the template's size; `pictures` the new parts by region, straight alpha, `SHARP_SCALE` times
 * the size the atlas gives them. The other regions show the template's picture, enlarged.
 */
export function sharpenOutput(input: { atlasText: string; pages: Array<{ width: number; height: number }>; base: SharpBase; pictures: Map<string, RgbaImage> }): { atlasText: string; pagesPma: Array<{ name: string; image: RgbaImage }> } {
  const doc = scaleAtlas(parseAtlasText(input.atlasText), SHARP_SCALE);
  const pagesPma = doc.pages.map((page, index) => {
    const image = createImage(input.pages[index].width * SHARP_SCALE, input.pages[index].height * SHARP_SCALE);
    // The new parts last: a template may show one rectangle under two names of which only one was redrawn.
    for (const region of page.regions) if (!input.pictures.has(region.name)) copyInto(image, input.base.get(region.name)!, region.x, region.y);
    for (const region of page.regions) { const picture = input.pictures.get(region.name); if (picture) writePartIntoPage(image, geometryOf(page.name, region), picture); }
    return { name: page.name, image };
  });
  return { atlasText: writeAtlasText(doc), pagesPma };
}

function copyInto(target: RgbaImage, source: RgbaImage, x: number, y: number): void {
  for (let row = 0; row < source.height; row += 1) target.rgba.set(source.rgba.subarray(row * source.width * 4, (row + 1) * source.width * 4), ((y + row) * target.width + x) * 4);
}

/** Alpha from at most this to at least `255 - this` next to each other is an edge, not a thin cloth. */
const SOLID_MARGIN = 24;

/**
 * A part's picture in `scale` times the pixels, for its outline: enlarging smears an edge over `scale` times as many pixels, so
 * edges are drawn together again to a pixel or two. Cloth that is meant to be seen through stays as it is.
 */
export function enlargeOutline(original: RgbaImage, scale: number): RgbaImage {
  const large = resizeRgba(original, Math.round(original.width * scale), Math.round(original.height * scale)), { width, height, rgba } = original;
  const edge = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    let low = 255, high = 0;
    for (let oy = -1; oy <= 1; oy += 1) for (let ox = -1; ox <= 1; ox += 1) {
      const nx = x + ox, ny = y + oy, alpha = nx >= 0 && ny >= 0 && nx < width && ny < height ? rgba[(ny * width + nx) * 4 + 3] : 0;
      low = Math.min(low, alpha); high = Math.max(high, alpha);
    }
    if (low <= SOLID_MARGIN && high >= 255 - SOLID_MARGIN) edge[y * width + x] = 1;
  }
  for (let y = 0; y < large.height; y += 1) for (let x = 0; x < large.width; x += 1) {
    const at = (y * large.width + x) * 4 + 3;
    if (large.rgba[at] === 0 || large.rgba[at] === 255 || !edge[Math.min(height - 1, Math.floor((y + 0.5) / scale)) * width + Math.min(width - 1, Math.floor((x + 0.5) / scale))]) continue;
    large.rgba[at] = Math.max(0, Math.min(255, Math.round(127.5 + (large.rgba[at] - 127.5) * scale)));
  }
  return large;
}
