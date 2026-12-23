import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';

export const FRAME_GUIDED_EXTRACTION_POLICY = Object.freeze({
  algorithmId: 'frame-guided-color-connectivity-v1',
  algorithmVersion: '2.1.0',
  colorTolerance: 32,
  quantizationStep: 16,
  minimumSeedPixels: 4,
  minimumBoundaryPixels: 2,
  maximumForegroundSharePermille: 800,
});

export type FrameGuidedLocator = {
  componentId: string;
  componentKind: 'planar' | 'dynamic-mesh';
  templateMaskPngBytes: Uint8Array;
  templateBounds: { x: number; y: number; width: number; height: number };
};

export type FrameGuidedExtraction = {
  componentId: string;
  status: 'extracted' | 'insufficient-evidence' | 'unsupported-mesh';
  maskPngBytes: Uint8Array | null;
  maskSha256: string | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
  pixelCount: number;
  evidence: {
    algorithmId: typeof FRAME_GUIDED_EXTRACTION_POLICY.algorithmId;
    exactReferencePixels: boolean;
    geometryProjectionApplied: boolean;
    seedPixelCount: number;
    seedColor: [number, number, number] | null;
    boundaryPixelCount: number;
    foregroundSharePermille: number;
    reasonCodes: string[];
  };
};

export function extractFrameGuidedComponents(input: {
  targetPngBytes: Uint8Array;
  foregroundMaskPngBytes: Uint8Array;
  referenceFramePngBytes: Uint8Array;
  locators: FrameGuidedLocator[];
}): FrameGuidedExtraction[] {
  const target = decode(input.targetPngBytes, 'FRAME_GUIDED_TARGET_INVALID');
  const foreground = decode(input.foregroundMaskPngBytes, 'FRAME_GUIDED_FOREGROUND_INVALID');
  const reference = decode(input.referenceFramePngBytes, 'FRAME_GUIDED_REFERENCE_INVALID');
  if (target.width !== foreground.width || target.height !== foreground.height) fail('FRAME_GUIDED_TARGET_MASK_DIMENSIONS_MISMATCH');
  if (input.locators.length === 0 || new Set(input.locators.map((entry) => entry.componentId)).size !== input.locators.length) fail('FRAME_GUIDED_LOCATORS_INVALID');
  const exactReferencePixels = target.width === reference.width
    && target.height === reference.height
    && bytesEqual(target.rgba, reference.rgba);
  const foregroundAlpha = alpha(foreground.rgba);
  const foregroundCount = foregroundAlpha.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0);
  const working = input.locators.map((locator) => locate({ locator, target, reference, foregroundAlpha, foregroundCount, exactReferencePixels }));
  const signatures = new Map<string, number>();
  for (const item of working) if (item.signature) signatures.set(item.signature, (signatures.get(item.signature) ?? 0) + 1);
  return working.map((item) => {
    const reasons = [...item.reasonCodes];
    if (item.signature && (signatures.get(item.signature) ?? 0) > 1) reasons.push('FRAME_GUIDED_INTERNAL_BOUNDARY_AMBIGUOUS');
    const reasonCodes = [...new Set(reasons)].sort();
    const status = item.componentKind === 'dynamic-mesh'
      ? 'unsupported-mesh'
      : reasonCodes.length === 0 ? 'extracted' : 'insufficient-evidence';
    const maskPngBytes = status === 'extracted' ? encodeMask(target.width, target.height, item.maskAlpha) : null;
    return {
      componentId: item.componentId,
      status,
      maskPngBytes,
      maskSha256: maskPngBytes ? hashBytes(maskPngBytes) : null,
      bounds: status === 'extracted' ? item.bounds : null,
      pixelCount: status === 'extracted' ? item.pixelCount : 0,
      evidence: {
        algorithmId: FRAME_GUIDED_EXTRACTION_POLICY.algorithmId,
        exactReferencePixels,
        geometryProjectionApplied: false,
        seedPixelCount: item.seedPixelCount,
        seedColor: item.seedColor,
        boundaryPixelCount: item.boundaryPixelCount,
        foregroundSharePermille: item.foregroundSharePermille,
        reasonCodes,
      },
    } as FrameGuidedExtraction;
  });
}

function locate(input: {
  locator: FrameGuidedLocator;
  target: ReturnType<typeof decode>;
  reference: ReturnType<typeof decode>;
  foregroundAlpha: Uint8Array;
  foregroundCount: number;
  exactReferencePixels: boolean;
}) {
  const { locator, target, reference, foregroundAlpha, foregroundCount, exactReferencePixels } = input;
  const locatorMask = decode(locator.templateMaskPngBytes, 'FRAME_GUIDED_LOCATOR_MASK_INVALID');
  const projected = projectLocator(locatorMask, locator.templateBounds, reference.width, reference.height, target.width, target.height);
  const reasons: string[] = [];
  if (locator.componentKind === 'dynamic-mesh') reasons.push('FRAME_GUIDED_DYNAMIC_MESH_UNSUPPORTED');
  if (projected.length === 0) reasons.push('FRAME_GUIDED_LOCATOR_EMPTY');
  let maskAlpha = new Uint8Array(target.width * target.height);
  let seedColor: [number, number, number] | null = null;
  let seedPixelCount = 0;
  let signature: string | null = null;
  if (exactReferencePixels) {
    for (const index of projected) maskAlpha[index] = foregroundAlpha[index]!;
    seedPixelCount = projected.filter((index) => foregroundAlpha[index]! > 0).length;
    signature = `exact:${hashBytes(locator.templateMaskPngBytes)}:${locator.templateBounds.x},${locator.templateBounds.y},${locator.templateBounds.width},${locator.templateBounds.height}`;
  } else if (projected.length > 0) {
    const dominant = dominantColor(target.rgba, foregroundAlpha, projected);
    seedColor = dominant.color;
    seedPixelCount = dominant.seedIndices.length;
    signature = dominant.signature;
    if (!seedColor || seedPixelCount < FRAME_GUIDED_EXTRACTION_POLICY.minimumSeedPixels) reasons.push('FRAME_GUIDED_SEED_EVIDENCE_MISSING');
    else maskAlpha = floodColor(target.rgba, foregroundAlpha, target.width, target.height, dominant.seedIndices, seedColor);
  }
  const pixelCount = count(maskAlpha);
  const bounds = pixelCount > 0 ? alphaBounds(maskAlpha, target.width, target.height) : null;
  const boundaryPixelCount = boundarySupport(maskAlpha, foregroundAlpha, target.rgba, target.width, target.height, seedColor);
  const foregroundSharePermille = foregroundCount === 0 ? 0 : Math.round(pixelCount * 1000 / foregroundCount);
  if (foregroundCount === 0) reasons.push('FRAME_GUIDED_FOREGROUND_EMPTY');
  if (pixelCount === 0) reasons.push('FRAME_GUIDED_COMPONENT_EMPTY');
  if (!exactReferencePixels && boundaryPixelCount < FRAME_GUIDED_EXTRACTION_POLICY.minimumBoundaryPixels) reasons.push('FRAME_GUIDED_BOUNDARY_EVIDENCE_MISSING');
  if (foregroundSharePermille > FRAME_GUIDED_EXTRACTION_POLICY.maximumForegroundSharePermille) reasons.push('FRAME_GUIDED_WHOLE_CHARACTER_REJECTED');
  return { componentId: locator.componentId, componentKind: locator.componentKind, maskAlpha, bounds, pixelCount, seedColor, seedPixelCount, signature, boundaryPixelCount, foregroundSharePermille, reasonCodes: reasons };
}

function projectLocator(mask: ReturnType<typeof decode>, bounds: FrameGuidedLocator['templateBounds'], referenceWidth: number, referenceHeight: number, targetWidth: number, targetHeight: number) {
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isInteger) || bounds.x < 0 || bounds.y < 0 || bounds.width < 1 || bounds.height < 1 || bounds.x + bounds.width > referenceWidth || bounds.y + bounds.height > referenceHeight) fail('FRAME_GUIDED_LOCATOR_BOUNDS_INVALID');
  const projected = new Set<number>();
  for (let y = 0; y < mask.height; y += 1) for (let x = 0; x < mask.width; x += 1) {
    if (mask.rgba[(y * mask.width + x) * 4 + 3]! === 0) continue;
    const sourceX = bounds.x + (x + 0.5) / mask.width * bounds.width;
    const sourceY = bounds.y + (y + 0.5) / mask.height * bounds.height;
    const targetX = Math.min(targetWidth - 1, Math.max(0, Math.floor(sourceX / referenceWidth * targetWidth)));
    const targetY = Math.min(targetHeight - 1, Math.max(0, Math.floor(sourceY / referenceHeight * targetHeight)));
    projected.add(targetY * targetWidth + targetX);
  }
  return [...projected];
}

function dominantColor(rgba: Uint8Array, foreground: Uint8Array, indices: number[]) {
  const bins = new Map<string, { count: number; r: number; g: number; b: number; indices: number[] }>();
  const step = FRAME_GUIDED_EXTRACTION_POLICY.quantizationStep;
  for (const index of indices) {
    if (foreground[index]! === 0) continue;
    const offset = index * 4;
    const r = rgba[offset]!; const g = rgba[offset + 1]!; const b = rgba[offset + 2]!;
    const key = `${Math.floor(r / step)},${Math.floor(g / step)},${Math.floor(b / step)}`;
    const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0, indices: [] };
    bin.count += 1; bin.r += r; bin.g += g; bin.b += b; bin.indices.push(index); bins.set(key, bin);
  }
  const selected = [...bins.entries()].sort((left, right) => right[1].count - left[1].count || left[0].localeCompare(right[0], 'en'))[0];
  if (!selected) return { color: null, seedIndices: [], signature: null };
  const [, value] = selected;
  return { color: [Math.round(value.r / value.count), Math.round(value.g / value.count), Math.round(value.b / value.count)] as [number, number, number], seedIndices: value.indices, signature: selected[0] };
}

function floodColor(rgba: Uint8Array, foreground: Uint8Array, width: number, height: number, seeds: number[], color: [number, number, number]) {
  const total = width * height;
  const mask = new Uint8Array(total); const visited = new Uint8Array(total); const queue = new Int32Array(total);
  let head = 0; let tail = 0;
  for (const seed of seeds) if (!visited[seed] && matches(rgba, foreground, seed, color)) { visited[seed] = 1; queue[tail++] = seed; }
  while (head < tail) {
    const index = queue[head++]!; mask[index] = foreground[index]!;
    const x = index % width;
    for (const next of [index - width, index - 1, index + 1, index + width]) {
      if (next < 0 || next >= total || visited[next] || (next === index - 1 && x === 0) || (next === index + 1 && x === width - 1)) continue;
      visited[next] = 1;
      if (matches(rgba, foreground, next, color)) queue[tail++] = next;
    }
  }
  return mask;
}

function matches(rgba: Uint8Array, foreground: Uint8Array, index: number, color: [number, number, number]) {
  if (foreground[index]! === 0) return false;
  const offset = index * 4; const dr = rgba[offset]! - color[0]; const dg = rgba[offset + 1]! - color[1]; const db = rgba[offset + 2]! - color[2];
  const tolerance = FRAME_GUIDED_EXTRACTION_POLICY.colorTolerance;
  return dr * dr + dg * dg + db * db <= tolerance * tolerance * 3;
}

function boundarySupport(mask: Uint8Array, foreground: Uint8Array, rgba: Uint8Array, width: number, height: number, color: [number, number, number] | null) {
  let count = 0;
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index]! === 0) continue;
    const x = index % width;
    for (const next of [index - width, index - 1, index + 1, index + width]) {
      if (next < 0 || next >= mask.length || (next === index - 1 && x === 0) || (next === index + 1 && x === width - 1) || mask[next]! > 0) continue;
      if (foreground[next]! === 0 || (color && !matches(rgba, foreground, next, color))) { count += 1; break; }
    }
  }
  return count;
}

function alphaBounds(values: Uint8Array, width: number, height: number) {
  let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let index = 0; index < values.length; index += 1) if (values[index]! > 0) { const x = index % width; const y = Math.floor(index / width); minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function encodeMask(width: number, height: number, values: Uint8Array) {
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < values.length; index += 1) rgba.set([255, 255, 255, values[index]!], index * 4);
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
}

function alpha(rgba: Uint8Array) { const output = new Uint8Array(rgba.length / 4); for (let index = 0; index < output.length; index += 1) output[index] = rgba[index * 4 + 3]!; return output; }
function bytesEqual(left: Uint8Array, right: Uint8Array) { if (left.byteLength !== right.byteLength) return false; for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false; return true; }
function count(values: Uint8Array) { let total = 0; for (const value of values) if (value > 0) total += 1; return total; }
function decode(bytes: Uint8Array, errorCode: string) { try { return decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true }); } catch { fail(errorCode); } }
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }
