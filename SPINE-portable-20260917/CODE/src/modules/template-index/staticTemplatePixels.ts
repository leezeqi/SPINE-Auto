import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec';
import type { TemplateAtlasRegion } from './staticTemplateContracts';

/** Restore an atlas texture frame without a canvas premultiply/unpremultiply round trip. */
export function restoreAtlasRegion(pagePng: Uint8Array, region: TemplateAtlasRegion): { blob: Blob; width: number; height: number } {
  const page = decodeBrowserRgbaPng(pagePng);
  const integer = (n: number, min = 0) => Number.isSafeInteger(n) && n >= min;
  const r = region;
  if (!r || ![r.x, r.y, r.offsetX, r.offsetY].every(n => integer(n))
    || ![r.width, r.height, r.originalWidth, r.originalHeight, r.packedWidth, r.packedHeight].every(n => integer(n, 1))
    || ![0, 2, 4, 6].includes(r.textureRotate)) throw new Error('原图集区域坐标或旋转格式不受支持。');
  const turned = r.textureRotate === 2 || r.textureRotate === 6;
  const top = r.originalHeight - r.offsetY - r.height;
  if (r.originalWidth * r.originalHeight > 16_000_000 || r.packedWidth !== (turned ? r.height : r.width)
    || r.packedHeight !== (turned ? r.width : r.height) || r.x + r.packedWidth > page.width || r.y + r.packedHeight > page.height
    || top < 0 || r.offsetX + r.width > r.originalWidth || top + r.height > r.originalHeight) throw new Error('原图集区域或裁边偏移超出画布。');
  const rgba = new Uint8ClampedArray(r.originalWidth * r.originalHeight * 4);
  for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
    const sx = r.textureRotate === 2 ? r.height - 1 - y : r.textureRotate === 4 ? r.width - 1 - x : r.textureRotate === 6 ? y : x;
    const sy = r.textureRotate === 2 ? x : r.textureRotate === 4 ? r.height - 1 - y : r.textureRotate === 6 ? r.width - 1 - x : y;
    const from = ((r.y + sy) * page.width + r.x + sx) * 4;
    rgba.set(page.rgba.subarray(from, from + 4), ((top + y) * r.originalWidth + r.offsetX + x) * 4);
  }
  const png = encodeBrowserRgbaPng({ width: r.originalWidth, height: r.originalHeight, rgba });
  return { blob: new Blob([new Uint8Array(png).buffer], { type: 'image/png' }), width: r.originalWidth, height: r.originalHeight };
}
