import { decodeStrictRgbaPng, encodeStrictRgbaPng } from './pngCodec.ts';

export function createThumbnailPng(bytes: Uint8Array, maxEdge = 48): Uint8Array {
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 8 || maxEdge > 256) throw new Error('thumbnail-edge-invalid');
  const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: false });
  const scale = Math.min(1, maxEdge / Math.max(decoded.width, decoded.height));
  const width = Math.max(1, Math.round(decoded.width * scale));
  const height = Math.max(1, Math.round(decoded.height * scale));
  if (width === decoded.width && height === decoded.height) return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba: decoded.rgba });
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(decoded.height - 1, Math.floor((y + 0.5) * decoded.height / height));
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(decoded.width - 1, Math.floor((x + 0.5) * decoded.width / width));
      const sourceOffset = (sourceY * decoded.width + sourceX) * 4;
      const targetOffset = (y * width + x) * 4;
      rgba[targetOffset] = decoded.rgba[sourceOffset]; rgba[targetOffset + 1] = decoded.rgba[sourceOffset + 1]; rgba[targetOffset + 2] = decoded.rgba[sourceOffset + 2]; rgba[targetOffset + 3] = decoded.rgba[sourceOffset + 3];
    }
  }
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
}
