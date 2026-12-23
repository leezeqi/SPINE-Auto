import { sha256Bytes } from '../contracts/canonical.ts';
import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { MAX_WORKING_PIXELS } from '../image-processing/workSource.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import type { BoardCompilation, BoardRegion, FrozenBoardReference, RenderedBoardPage } from './referenceBoardContracts.ts';

export class ReferenceBoardRenderError extends Error {
  constructor(readonly code: 'invalid-layout' | 'reference-missing' | 'reference-invalid', message: string, readonly regionId?: string) {
    super(message); this.name = 'ReferenceBoardRenderError';
  }
}

/** Render exactly one explicitly selected page. Browser-safe strict PNG encoding avoids a canvas alpha round trip. */
export async function renderReferenceBoardPage(
  input: BoardCompilation, pageId: string, references: readonly FrozenBoardReference[], signal?: AbortSignal,
): Promise<RenderedBoardPage> {
  signal?.throwIfAborted();
  const board = structuredClone(input);
  const sources = references.map(reference => ({ source: { ...reference.source }, png: reference.png }));
  const page = board.pages.find(candidate => candidate.pageId === pageId);
  if (board.algorithmVersion !== 'reference-board-1' || board.issues.length || !page?.arranged || !board.selectedPageIds.includes(pageId)
    || !Number.isSafeInteger(board.width) || !Number.isSafeInteger(board.height) || board.width < 1 || board.height < 1 || board.width * board.height > MAX_WORKING_PIXELS) {
    throw new ReferenceBoardRenderError('invalid-layout', '当前页没有可绘制的已选布局，请检查分页和区域设置。');
  }
  const rgba = new Uint8ClampedArray(board.width * board.height * 4);
  const regions = board.regions.filter(region => region.pageId === pageId);
  for (const [index, region] of regions.entries()) {
    signal?.throwIfAborted();
    validateRegion(region, board.width, board.height);
    drawGuide(rgba, board.width, region, index + 1);
    if (region.reference) {
      const source = region.reference.source;
      const matches = sources.filter(reference => sameSource(reference.source, source));
      if (matches.length !== 1 || !(matches[0]!.png instanceof Blob)) {
        throw new ReferenceBoardRenderError('reference-missing', '区域参考像素缺失或不唯一，请重新读取对应原件。', region.regionId);
      }
      let pixels: ReturnType<typeof decodeBrowserRgbaPng>;
      try {
        pixels = decodeBrowserRgbaPng(new Uint8Array(await matches[0]!.png.arrayBuffer()));
        signal?.throwIfAborted();
        if (pixels.width !== source.width || pixels.height !== source.height
          || await sha256Bytes(new Uint8Array(pixels.rgba.buffer, pixels.rgba.byteOffset, pixels.rgba.byteLength)) !== source.pixelHash) {
          throw new Error('source mismatch');
        }
      } catch (error) {
        signal?.throwIfAborted();
        throw new ReferenceBoardRenderError('reference-invalid', '区域参考 PNG 的工作像素与冻结来源不一致，请重新读取。', region.regionId);
      }
      signal?.throwIfAborted();
      placePixels(rgba, board.width, region, pixels);
    }
    // Let an AbortSignal interrupt long multi-item pages; no decoded image is cached across items.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  signal?.throwIfAborted();
  const bytes = encodeBrowserRgbaPng({ width: board.width, height: board.height, rgba });
  const [pixelHash, fileHash] = await Promise.all([sha256Bytes(new Uint8Array(rgba.buffer)), sha256Bytes(bytes)]);
  signal?.throwIfAborted();
  return { pageId, png: new Blob([new Uint8Array(bytes).buffer], { type: 'image/png' }), width: board.width, height: board.height, pixelHash, fileHash, byteLength: bytes.byteLength };
}

function sameSource(a: SourceKey, b: SourceKey): boolean {
  return a.imageId === b.imageId && a.pixelHash === b.pixelHash && a.width === b.width && a.height === b.height;
}
function validateRegion(region: BoardRegion, width: number, height: number): void {
  const r = region.rect, i = region.imageRect;
  if (![r.x, r.y, r.width, r.height, i.x, i.y, i.width, i.height].every(Number.isSafeInteger)
    || r.x < 0 || r.y < 0 || r.width <= 0 || r.height <= 0 || r.x + r.width > width || r.y + r.height > height
    || i.x < r.x || i.y < r.y || i.width <= 0 || i.height <= 0 || i.x + i.width > r.x + r.width || i.y + i.height > r.y + r.height) {
    throw new ReferenceBoardRenderError('invalid-layout', '区域像素边界无效，不能绘制参考板。', region.regionId);
  }
  if (region.reference) {
    const source = region.reference.source, matrix = region.sourceToLayoutMatrix;
    const s = Math.min(i.width / source.width, i.height / source.height);
    if (!matrix || !Number.isFinite(s) || s <= 0 || matrix.a !== s || matrix.d !== s || matrix.b !== 0 || matrix.c !== 0
      || matrix.tx !== i.x + (i.width - source.width * s) / 2 || matrix.ty !== i.y + (i.height - source.height * s) / 2) {
      throw new ReferenceBoardRenderError('invalid-layout', '区域参考变换与当前内框不一致。', region.regionId);
    }
  } else if (region.sourceToLayoutMatrix !== null) {
    throw new ReferenceBoardRenderError('invalid-layout', '无参考像素的区域不能携带来源变换。', region.regionId);
  }
}

function placePixels(target: Uint8ClampedArray, width: number, region: BoardRegion, pixels: { width: number; height: number; rgba: Uint8ClampedArray }): void {
  const matrix = region.sourceToLayoutMatrix!, inner = region.imageRect;
  for (let y = Math.max(inner.y, Math.floor(matrix.ty)); y < Math.min(inner.y + inner.height, Math.ceil(matrix.ty + pixels.height * matrix.a)); y++) {
    const sourceY = Math.floor((y + .5 - matrix.ty) / matrix.a);
    if (sourceY < 0 || sourceY >= pixels.height) continue;
    for (let x = Math.max(inner.x, Math.floor(matrix.tx)); x < Math.min(inner.x + inner.width, Math.ceil(matrix.tx + pixels.width * matrix.a)); x++) {
      const sourceX = Math.floor((x + .5 - matrix.tx) / matrix.a);
      if (sourceX < 0 || sourceX >= pixels.width) continue;
      const from = (sourceY * pixels.width + sourceX) * 4, to = (y * width + x) * 4;
      // Copy straight RGBA once, including hidden RGB and low alpha; no implicit background compositing.
      target.set(pixels.rgba.subarray(from, from + 4), to);
    }
  }
}

// Fixed 3x5 digits make repeated reference PNGs independent of installed fonts and browser text rasterizers.
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
function drawGuide(rgba: Uint8ClampedArray, width: number, region: BoardRegion, number: number): void {
  const r = region.rect;
  const pixel = (x: number, y: number) => {
    if (x < r.x || y < r.y || x >= r.x + r.width || y >= r.y + r.height) return;
    rgba.set(region.entryId === null ? [148, 148, 148, 255] : [75, 114, 190, 255], (y * width + x) * 4);
  };
  for (let x = r.x; x < r.x + r.width; x++) { pixel(x, r.y); pixel(x, r.y + r.height - 1); }
  for (let y = r.y; y < r.y + r.height; y++) { pixel(r.x, y); pixel(r.x + r.width - 1, y); }
  [...String(number)].forEach((digit, index) => {
    const bitmap = DIGITS[Number(digit)]!;
    for (let i = 0; i < 15; i++) if (bitmap[i] === '1') pixel(r.x + 2 + index * 4 + i % 3, r.y + 2 + Math.floor(i / 3));
  });
}
