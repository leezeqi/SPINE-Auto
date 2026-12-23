// Spine (libgdx) atlas text: parse and write back unchanged, and put replaced regions of a new size into
// the pages. Every other region stays exactly where it is (same pixels, same coordinates); the replaced
// ones move into free space — a page may grow up to ATLAS_MAX_SIDE — or onto a new page.
import type { RgbaImage } from './contracts.ts';
import { createImage, writeRect } from './image.ts';

export const ATLAS_MAX_SIDE = 2048;
export const ATLAS_HARD_MAX_SIDE = 4096;
const PADDING = 2;

/** One region: its original lines (name excluded) and the rectangle it occupies on its page. */
export type AtlasRegionEntry = { name: string; lines: string[]; x: number; y: number; packedWidth: number; packedHeight: number };
export type AtlasPageEntry = { name: string; headerLines: string[]; regions: AtlasRegionEntry[] };
export type AtlasDoc = { leadingBlankLines: number; pages: AtlasPageEntry[]; trailingNewline: boolean };

const field = (lines: string[], key: string) => lines.find((line) => line.trimStart().startsWith(`${key}:`))?.split(':')[1].split(',').map((value) => value.trim()) ?? null;

function regionEntry(name: string, lines: string[]): AtlasRegionEntry {
  const [x, y] = (field(lines, 'xy') ?? ['0', '0']).map(Number);
  const [width, height] = (field(lines, 'size') ?? ['0', '0']).map(Number);
  const rotate = (field(lines, 'rotate') ?? ['false'])[0];
  const turned = rotate === 'true' || rotate === '90' || rotate === '270';
  return { name, lines, x, y, packedWidth: turned ? height : width, packedHeight: turned ? width : height };
}

export function parseAtlasText(text: string): AtlasDoc {
  const trailingNewline = text.endsWith('\n');
  const lines = (trailingNewline ? text.slice(0, -1) : text).split('\n');
  let index = 0, leadingBlankLines = 0;
  while (index < lines.length && lines[index].trim() === '') { leadingBlankLines += 1; index += 1; }
  const pages: AtlasPageEntry[] = [];
  let page: AtlasPageEntry | null = null, region: { name: string; lines: string[] } | null = null;
  const closeRegion = () => { if (page && region) page.regions.push(regionEntry(region.name, region.lines)); region = null; };
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') { closeRegion(); page = null; continue; }
    if (!page) { page = { name: line, headerLines: [], regions: [] }; pages.push(page); continue; }
    if (/^\s/u.test(line)) { if (!region) throw new Error('ATLAS_FIELD_WITHOUT_REGION'); region.lines.push(line); continue; }
    if (!page.regions.length && !region && line.includes(':')) { page.headerLines.push(line); continue; }
    closeRegion();
    region = { name: line, lines: [] };
  }
  closeRegion();
  return { leadingBlankLines, pages, trailingNewline };
}

export function writeAtlasText(doc: AtlasDoc): string {
  const out: string[] = Array.from({ length: doc.leadingBlankLines }, () => '');
  doc.pages.forEach((page, pageIndex) => {
    if (pageIndex > 0) out.push('');
    out.push(page.name, ...page.headerLines);
    for (const region of page.regions) out.push(region.name, ...region.lines);
  });
  return out.join('\n') + (doc.trailingNewline ? '\n' : '');
}

const withSize = (headerLines: string[], width: number, height: number) => {
  const lines = headerLines.map((line) => (line.startsWith('size:') ? `size: ${width},${height}` : line));
  return lines.some((line) => line.startsWith('size:')) ? lines : [`size: ${width},${height}`, ...lines];
};

/** The free spot for a w×h rectangle that grows the page least, or null. */
function findSpot(
  occupied: Array<{ x: number; y: number; w: number; h: number }>,
  pageWidth: number,
  pageHeight: number,
  w: number,
  h: number,
  maxSide: number,
) {
  const limitX = Math.min(ATLAS_HARD_MAX_SIDE, Math.max(maxSide, pageWidth));
  const limitY = Math.min(ATLAS_HARD_MAX_SIDE, Math.max(maxSide, pageHeight));
  const xs = [0, ...occupied.map((r) => r.x + r.w + PADDING)], ys = [0, ...occupied.map((r) => r.y + r.h + PADDING)];
  let best: { x: number; y: number; area: number } | null = null;
  for (const y of ys) for (const x of xs) {
    if (x + w > limitX || y + h > limitY) continue;
    const clear = occupied.every((r) => x + w + PADDING <= r.x || r.x + r.w + PADDING <= x || y + h + PADDING <= r.y || r.y + r.h + PADDING <= y);
    if (!clear) continue;
    const area = Math.max(pageWidth, x + w) * Math.max(pageHeight, y + h);
    if (!best || area < best.area || (area === best.area && (y < best.y || (y === best.y && x < best.x)))) best = { x, y, area };
  }
  return best;
}

/**
 * Replaces each named region with its image (already in the pages' pixel format, e.g. premultiplied).
 * The old rectangles are cleared first (unless another region that stays shows the same one: Spine packs equal
 * pictures once), then the largest image is placed first; the new ones are unrotated and untrimmed.
 */
export function repackAtlas(input: {
  doc: AtlasDoc;
  pagesPma: RgbaImage[];
  replace: Array<{ name: string; image: RgbaImage }>;
  maxSide?: number;
}): { doc: AtlasDoc; pagesPma: RgbaImage[] } {
  const maxSide = Math.min(ATLAS_HARD_MAX_SIDE, Math.max(ATLAS_MAX_SIDE, input.maxSide ?? ATLAS_MAX_SIDE));
  const doc: AtlasDoc = structuredClone(input.doc);
  const pages: RgbaImage[] = input.pagesPma.map((page) => ({ width: page.width, height: page.height, rgba: page.rgba.slice() }));
  const names = new Set(input.replace.map((entry) => entry.name));
  for (const [pageIndex, page] of doc.pages.entries()) {
    const stays = page.regions.filter((region) => !names.has(region.name)), shared = (old: AtlasRegionEntry) => stays.some((region) => region.x === old.x && region.y === old.y && region.packedWidth === old.packedWidth && region.packedHeight === old.packedHeight);
    for (const old of page.regions) if (names.has(old.name) && !shared(old)) writeRect(pages[pageIndex], createImage(old.packedWidth, old.packedHeight), old.x, old.y);
    page.regions = stays;
  }
  for (const entry of [...input.replace].sort((a, b) => b.image.height * b.image.width - a.image.height * a.image.width || (a.name < b.name ? -1 : 1))) placeRegion(doc, pages, entry, maxSide);
  return { doc, pagesPma: pages };
}

/** Puts one image into the first page with room for it (growing the page if needed), or onto a new page. */
function placeRegion(doc: AtlasDoc, pages: RgbaImage[], { name, image }: { name: string; image: RgbaImage }, maxSide: number): void {
  const entry = (x: number, y: number): AtlasRegionEntry => ({
    name, x, y, packedWidth: image.width, packedHeight: image.height,
    lines: ['  rotate: false', `  xy: ${x}, ${y}`, `  size: ${image.width}, ${image.height}`, `  orig: ${image.width}, ${image.height}`, '  offset: 0, 0', '  index: -1'],
  });
  for (const [pageIndex, page] of doc.pages.entries()) {
    const occupied = page.regions.map((region) => ({ x: region.x, y: region.y, w: region.packedWidth, h: region.packedHeight }));
    const spot = findSpot(occupied, pages[pageIndex].width, pages[pageIndex].height, image.width, image.height, maxSide);
    if (!spot) continue;
    const grown = { width: Math.max(pages[pageIndex].width, spot.x + image.width), height: Math.max(pages[pageIndex].height, spot.y + image.height) };
    if (grown.width !== pages[pageIndex].width || grown.height !== pages[pageIndex].height) {
      const bigger = createImage(grown.width, grown.height);
      writeRect(bigger, pages[pageIndex], 0, 0);
      pages[pageIndex] = bigger;
      page.headerLines = withSize(page.headerLines, grown.width, grown.height);
    }
    writeRect(pages[pageIndex], image, spot.x, spot.y);
    page.regions.push(entry(spot.x, spot.y));
    return;
  }
  const hardLimit = Math.max(maxSide, pages.reduce((m, p) => Math.max(m, p.width, p.height), ATLAS_MAX_SIDE));
  if (image.width > Math.min(ATLAS_HARD_MAX_SIDE, hardLimit) || image.height > Math.min(ATLAS_HARD_MAX_SIDE, hardLimit)) {
    throw new Error('ATLAS_REGION_TOO_LARGE');
  }
  const first = doc.pages[0];
  doc.pages.push({ name: `${first.name.replace(/\.png$/iu, '')}_${doc.pages.length + 1}.png`, headerLines: withSize(first.headerLines, image.width, image.height), regions: [entry(0, 0)] });
  const extra = createImage(image.width, image.height);
  writeRect(extra, image, 0, 0);
  pages.push(extra);
}
