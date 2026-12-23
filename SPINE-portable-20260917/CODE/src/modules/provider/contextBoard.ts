import { decodeStrictRgbaPng, encodeStrictRgbaPng, hashBytes } from '../image-processing/pngCodec.ts';

export const PROVIDER_REFERENCE_MAX_BYTES = 20 * 1024 * 1024;
export const DIRECT_REFERENCE_LIMIT = 4;

export type BoardInput = { order: number; role: string; requestHash: string; pngBytes: Uint8Array };
export type BoardRelation = { order: number; role: string; requestHash: string; cell: { x: number; y: number; width: number; height: number }; image: { x: number; y: number; width: number; height: number }; source: { width: number; height: number } };

export function createRequestProxy(pngBytes: Uint8Array, maxBytes = PROVIDER_REFERENCE_MAX_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > PROVIDER_REFERENCE_MAX_BYTES) throw new ContextBoardError('reference byte budget is invalid', 'provider-reference-budget-invalid');
  let decoded = decodeStrictRgbaPng(pngBytes, { alphaMode: 'straight', maxDecodedBytes: 256 * 1024 * 1024, rejectColorInterpretationMetadata: false });
  let bytes = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
  const originalDimensions = { width: decoded.width, height: decoded.height };
  while (bytes.byteLength > maxBytes && (decoded.width > 1 || decoded.height > 1)) {
    const width = Math.max(1, Math.floor(decoded.width / 2)); const height = Math.max(1, Math.floor(decoded.height / 2));
    const rgba = resizeNearest(decoded.rgba, decoded.width, decoded.height, width, height);
    bytes = encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
    decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 256 * 1024 * 1024, rejectColorInterpretationMetadata: true });
  }
  if (bytes.byteLength > maxBytes) throw new ContextBoardError('reference cannot fit byte budget', 'provider-reference-proxy-budget-exceeded');
  return { pngBytes: bytes, sha256: hashBytes(bytes), byteLength: bytes.byteLength, originalDimensions, requestDimensions: { width: decoded.width, height: decoded.height }, resized: originalDimensions.width !== decoded.width || originalDimensions.height !== decoded.height };
}

export function createContextBoard(inputs: BoardInput[], maxBytes = PROVIDER_REFERENCE_MAX_BYTES) {
  if (inputs.length < DIRECT_REFERENCE_LIMIT + 1) throw new ContextBoardError('context board requires at least five references', 'provider-context-board-not-required');
  const ordered = [...inputs].sort((a, b) => a.order - b.order); if (ordered.some((entry, index) => entry.order !== index)) throw new ContextBoardError('reference order must be contiguous', 'provider-reference-order-invalid');
  const decoded = ordered.map((entry) => ({ entry, image: decodeStrictRgbaPng(entry.pngBytes, { alphaMode: 'straight', maxDecodedBytes: 256 * 1024 * 1024, rejectColorInterpretationMetadata: false }) }));
  let cellSize = 512; let result: ReturnType<typeof renderBoard>;
  do { result = renderBoard(decoded, cellSize); if (result.pngBytes.byteLength <= maxBytes) break; cellSize = Math.floor(cellSize / 2); } while (cellSize >= 32);
  if (result.pngBytes.byteLength > maxBytes) throw new ContextBoardError('context board cannot fit byte budget', 'provider-context-board-budget-exceeded');
  return { ...result, sha256: hashBytes(result.pngBytes), byteLength: result.pngBytes.byteLength, relationMap: { schemaVersion: 'provider-context-board-map-1' as const, boardHash: hashBytes(result.pngBytes), columns: result.columns, rows: result.rows, cellSize: result.cellSize, relations: result.relations } };
}

export function extractPngRegion(pngBytes: Uint8Array, bounds: { x: number; y: number; width: number; height: number }) {
  const decoded = decodeStrictRgbaPng(pngBytes, { alphaMode: 'straight', maxDecodedBytes: 256 * 1024 * 1024, rejectColorInterpretationMetadata: false });
  const x = Math.floor(finite(bounds.x)); const y = Math.floor(finite(bounds.y)); const width = Math.max(1, Math.round(finite(bounds.width))); const height = Math.max(1, Math.round(finite(bounds.height)));
  if (width * height > 64_000_000) throw new ContextBoardError('local reference exceeds pixel budget', 'provider-local-reference-pixel-budget-exceeded');
  const rgba = new Uint8Array(width * height * 4);
  for (let targetY = 0; targetY < height; targetY += 1) for (let targetX = 0; targetX < width; targetX += 1) { const sourceX = x + targetX; const sourceY = y + targetY; if (sourceX < 0 || sourceY < 0 || sourceX >= decoded.width || sourceY >= decoded.height) continue; const sourceOffset = (sourceY * decoded.width + sourceX) * 4; rgba.set(decoded.rgba.subarray(sourceOffset, sourceOffset + 4), (targetY * width + targetX) * 4); }
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
}

function renderBoard(decoded: Array<{ entry: BoardInput; image: ReturnType<typeof decodeStrictRgbaPng> }>, cellSize: number) {
  const columns = Math.ceil(Math.sqrt(decoded.length)); const rows = Math.ceil(decoded.length / columns); const width = columns * cellSize; const height = rows * cellSize; const rgba = new Uint8Array(width * height * 4); const relations: BoardRelation[] = [];
  decoded.forEach(({ entry, image }, index) => { const cellX = index % columns * cellSize; const cellY = Math.floor(index / columns) * cellSize; const scale = Math.min(cellSize / image.width, cellSize / image.height); const drawWidth = Math.max(1, Math.round(image.width * scale)); const drawHeight = Math.max(1, Math.round(image.height * scale)); const imageX = cellX + Math.floor((cellSize - drawWidth) / 2); const imageY = cellY + Math.floor((cellSize - drawHeight) / 2); const resized = resizeNearest(image.rgba, image.width, image.height, drawWidth, drawHeight); for (let y = 0; y < drawHeight; y += 1) rgba.set(resized.subarray(y * drawWidth * 4, (y + 1) * drawWidth * 4), ((imageY + y) * width + imageX) * 4); relations.push({ order: entry.order, role: entry.role, requestHash: entry.requestHash, cell: { x: cellX, y: cellY, width: cellSize, height: cellSize }, image: { x: imageX, y: imageY, width: drawWidth, height: drawHeight }, source: { width: image.width, height: image.height } }); });
  return { pngBytes: encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba }), width, height, columns, rows, cellSize, relations };
}
function resizeNearest(source: Uint8Array, sourceWidth: number, sourceHeight: number, width: number, height: number) { const target = new Uint8Array(width * height * 4); for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const sourceX = Math.min(sourceWidth - 1, Math.floor(x * sourceWidth / width)); const sourceY = Math.min(sourceHeight - 1, Math.floor(y * sourceHeight / height)); const offset = (sourceY * sourceWidth + sourceX) * 4; target.set(source.subarray(offset, offset + 4), (y * width + x) * 4); } return target; }
function finite(value: number) { if (!Number.isFinite(value)) throw new ContextBoardError('bounds are invalid', 'provider-local-reference-bounds-invalid'); return value; }
export class ContextBoardError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
