import { decodeStrictRgbaPng, encodeStrictRgbaPng } from './pngCodec.ts';

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type CutSelection = { kind: 'rectangle'; bounds: Rect } | { kind: 'polygon'; points: Point[] };
export type CutTransform = { translateX: number; translateY: number; scaleX: number; scaleY: number; rotation: number };
export type PsdAlphaMask = { enabled: boolean; inverted: boolean; normalizedPngBytes: Uint8Array; placement: Rect } | null;
export type CutRenderInput = { sourcePngBytes: Uint8Array; selection: CutSelection; transform: CutTransform; outputCanvas: Rect; psdMask: PsdAlphaMask; documentCanvas: { width: number; height: number } };

export type CutRenderResult = {
  fullCanvasPngBytes: Uint8Array;
  exportPngBytes: Uint8Array;
  exportBounds: Rect;
  fullCanvasRgbaHash: string;
  exportRgbaHash: string;
  maskUsage: 'disabled' | 'local-preprocess-and-postprocess';
  hiddenRgbPixelCount: number;
  diagnostics: string[];
};

export function renderCut(input: CutRenderInput): CutRenderResult {
  const source = decodeStrictRgbaPng(input.sourcePngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const selection = parseSelection(input.selection);
  const transform = parseTransform(input.transform);
  const canvas = parseIntegerRect(input.outputCanvas, 'output canvas');
  if (canvas.width * canvas.height > 16_000_000) throw new CutRenderError('output canvas exceeds the local RGBA safety budget', 'cut-canvas-pixel-budget-exceeded');
  const mask = input.psdMask?.enabled ? decodeStrictRgbaPng(input.psdMask.normalizedPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true }) : null;
  const maskPlacement = input.psdMask?.enabled ? parseRect(input.psdMask.placement, 'mask placement') : null;
  const pivot = selectionCenter(selection); const radians = transform.rotation * Math.PI / 180; const cos = Math.cos(radians); const sin = Math.sin(radians);
  const rgba = new Uint8Array(canvas.width * canvas.height * 4);
  for (let oy = 0; oy < canvas.height; oy += 1) for (let ox = 0; ox < canvas.width; ox += 1) {
    const gx = canvas.x + ox + 0.5; const gy = canvas.y + oy + 0.5;
    const dx = gx - pivot.x - transform.translateX; const dy = gy - pivot.y - transform.translateY;
    const sx = (cos * dx + sin * dy) / transform.scaleX + pivot.x; const sy = (-sin * dx + cos * dy) / transform.scaleY + pivot.y;
    const ix = Math.floor(sx); const iy = Math.floor(sy); const target = (oy * canvas.width + ox) * 4;
    if (ix < 0 || iy < 0 || ix >= source.width || iy >= source.height || !contains(selection, sx, sy)) continue;
    const sourceOffset = (iy * source.width + ix) * 4; let alpha = source.rgba[sourceOffset + 3] ?? 0;
    rgba[target] = source.rgba[sourceOffset] ?? 0; rgba[target + 1] = source.rgba[sourceOffset + 1] ?? 0; rgba[target + 2] = source.rgba[sourceOffset + 2] ?? 0;
    if (mask && maskPlacement) { let maskAlpha = sampleMask(mask.rgba, mask.width, mask.height, maskPlacement, sx, sy); if (input.psdMask?.inverted) maskAlpha = 255 - maskAlpha; alpha = Math.round(alpha * maskAlpha / 255); }
    rgba[target + 3] = alpha;
  }
  const crop = cropVisible(rgba, canvas);
  const fullCanvasPngBytes = encodeStrictRgbaPng({ width: canvas.width, height: canvas.height, alphaMode: 'straight', rgba });
  const exportPngBytes = encodeStrictRgbaPng({ width: crop.width, height: crop.height, alphaMode: 'straight', rgba: crop.rgba });
  const fullDecoded = decodeStrictRgbaPng(fullCanvasPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const exportDecoded = decodeStrictRgbaPng(exportPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const diagnostics = cutDiagnostics(selection, canvas, input.documentCanvas, source.width, source.height);
  return { fullCanvasPngBytes, exportPngBytes, exportBounds: { x: canvas.x + crop.x, y: canvas.y + crop.y, width: crop.width, height: crop.height }, fullCanvasRgbaHash: fullDecoded.rgbaHash, exportRgbaHash: exportDecoded.rgbaHash, maskUsage: mask ? 'local-preprocess-and-postprocess' : 'disabled', hiddenRgbPixelCount: fullDecoded.transparency.hiddenRgbPixelCount, diagnostics };
}

function parseSelection(value: CutSelection): CutSelection { if (value?.kind === 'rectangle') return { kind: 'rectangle', bounds: parseRect(value.bounds, 'selection') }; if (value?.kind === 'polygon' && Array.isArray(value.points) && value.points.length >= 3) return { kind: 'polygon', points: value.points.map((point) => pointOf(point)) }; throw new CutRenderError('selection is invalid', 'cut-selection-invalid'); }
function parseTransform(value: CutTransform): CutTransform { const fields = ['translateX', 'translateY', 'scaleX', 'scaleY', 'rotation'] as const; if (!value || fields.some((field) => typeof value[field] !== 'number' || !Number.isFinite(value[field])) || value.scaleX === 0 || value.scaleY === 0) throw new CutRenderError('transform is invalid', 'cut-transform-invalid'); return { ...value }; }
function parseRect(value: Rect, label: string): Rect { if (!value || ![value.x, value.y, value.width, value.height].every((entry) => typeof entry === 'number' && Number.isFinite(entry)) || value.width <= 0 || value.height <= 0) throw new CutRenderError(`${label} is invalid`, 'cut-bounds-invalid'); return { ...value }; }
function parseIntegerRect(value: Rect, label: string) { const parsed = parseRect(value, label); if (![parsed.x, parsed.y, parsed.width, parsed.height].every(Number.isInteger)) throw new CutRenderError(`${label} must use integer pixels`, 'cut-canvas-integer-required'); return parsed; }
function pointOf(value: Point) { if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) throw new CutRenderError('polygon point is invalid', 'cut-selection-invalid'); return { x: value.x, y: value.y }; }
function selectionCenter(selection: CutSelection): Point { if (selection.kind === 'rectangle') return { x: selection.bounds.x + selection.bounds.width / 2, y: selection.bounds.y + selection.bounds.height / 2 }; const box = polygonBounds(selection.points); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; }
function contains(selection: CutSelection, x: number, y: number) { if (selection.kind === 'rectangle') return x >= selection.bounds.x && y >= selection.bounds.y && x < selection.bounds.x + selection.bounds.width && y < selection.bounds.y + selection.bounds.height; let inside = false; for (let i = 0, j = selection.points.length - 1; i < selection.points.length; j = i++) { const a = selection.points[i]!; const b = selection.points[j]!; if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside; } return inside; }
function sampleMask(rgba: Uint8Array, width: number, height: number, placement: Rect, x: number, y: number) { if (x < placement.x || y < placement.y || x >= placement.x + placement.width || y >= placement.y + placement.height) return 0; const mx = Math.min(width - 1, Math.max(0, Math.floor((x - placement.x) / placement.width * width))); const my = Math.min(height - 1, Math.max(0, Math.floor((y - placement.y) / placement.height * height))); return rgba[(my * width + mx) * 4 + 3] ?? 0; }
function cropVisible(rgba: Uint8Array, canvas: Rect) { let minX = canvas.width; let minY = canvas.height; let maxX = -1; let maxY = -1; for (let y = 0; y < canvas.height; y += 1) for (let x = 0; x < canvas.width; x += 1) if ((rgba[(y * canvas.width + x) * 4 + 3] ?? 0) > 0) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); } if (maxX < minX) return { x: 0, y: 0, width: 1, height: 1, rgba: new Uint8Array(4) }; const width = maxX - minX + 1; const height = maxY - minY + 1; const crop = new Uint8Array(width * height * 4); for (let y = 0; y < height; y += 1) crop.set(rgba.subarray(((minY + y) * canvas.width + minX) * 4, ((minY + y) * canvas.width + minX + width) * 4), y * width * 4); return { x: minX, y: minY, width, height, rgba: crop }; }
function polygonBounds(points: Point[]): Rect { const xs = points.map((point) => point.x); const ys = points.map((point) => point.y); const x = Math.min(...xs); const y = Math.min(...ys); return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }; }
function cutDiagnostics(selection: CutSelection, canvas: Rect, documentCanvas: { width: number; height: number }, sourceWidth: number, sourceHeight: number) { const result = ['occluded-pixels-not-recoverable-warning']; const box = selection.kind === 'rectangle' ? selection.bounds : polygonBounds(selection.points); if (box.x < 0 || box.y < 0 || box.x + box.width > sourceWidth || box.y + box.height > sourceHeight) result.push('selection-outside-source-warning'); if (canvas.x < 0 || canvas.y < 0 || canvas.x + canvas.width > documentCanvas.width || canvas.y + canvas.height > documentCanvas.height) result.push('canvas-expanded-beyond-psd-warning'); return result; }

export class CutRenderError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
