import { applyCutoutStages } from '../cutout-processing/stages.ts';
import { nearTransparentAlpha } from '../cutout-processing/morphology.ts';
import type { CutoutStage, Raster, RGB } from '../cutout-processing/types.ts';
import type { ColorDiagnostic, StageColorOutput } from './recoveryArtifacts.ts';
import * as v from './validationPrimitives.ts';

const MAXIMUM_PIXELS = 16_000_000;

export const EDGE_COLOR_OPERATOR_VERSION = 'edge-minimum-alpha-v2' as const;
export const ESTIMATE_RGB_MIN_OUTPUT_ALPHA = 26 as const;

export type EdgeColorEstimateOptions = {
  backgroundRgb: RGB;
  strengthPct: number;
  boundaryRadius: number;
  intent: 'automatic' | 'explicit-pollution';
  sourceRgbSemantics: 'foreground' | 'composited-known-background' | 'unknown';
  protection?: Uint8Array;
  recoveredScope?: Uint8Array;
};

/**
 * Legacy minimum-feasible-Alpha edge estimate, isolated from known-background
 * unmixing. Callers must always supply the stable stage base instead of feeding
 * a previous result back into this function.
 */
export function edgeColorEstimate(
  source: Raster,
  options: EdgeColorEstimateOptions,
  signal?: AbortSignal,
): StageColorOutput {
  const count = validateRaster(source);
  const values = v.object(
    options,
    'color.edgeColor',
    ['backgroundRgb', 'strengthPct', 'boundaryRadius', 'intent', 'sourceRgbSemantics'],
    ['protection', 'recoveredScope'],
  );
  const backgroundRgb = v.rgb(values.backgroundRgb, 'color.edgeColor.backgroundRgb');
  const strengthPct = v.number(values.strengthPct, 'color.edgeColor.strengthPct', 0, 100, 1);
  const boundaryRadius = v.integer(values.boundaryRadius, 'color.edgeColor.boundaryRadius', 1, 16);
  const intent = v.enumeration(values.intent, 'color.edgeColor.intent', ['automatic', 'explicit-pollution'] as const);
  const sourceRgbSemantics = v.enumeration(
    values.sourceRgbSemantics,
    'color.edgeColor.sourceRgbSemantics',
    ['foreground', 'composited-known-background', 'unknown'] as const,
  );
  const protection = optionalCoverage(values, 'protection', count, 'color.edgeColor.protection');
  const recoveredScope = optionalCoverage(values, 'recoveredScope', count, 'color.edgeColor.recoveredScope');
  checkAbort(signal);

  const rgba = new Uint8ClampedArray(source.rgba);
  const lowConfidenceScope = new Uint8Array(count);
  const clippedScope = new Uint8Array(count);
  const skippedHistoryPixels = { value: 0 };
  if (intent === 'automatic' && sourceRgbSemantics === 'foreground') {
    return colorOutput(source, rgba, diagnostic(
      'edge-color', 'minimum-feasible-alpha', intent, 'not-run', 'already-foreground',
      0, 0, 0, 0, 0, lowConfidenceScope, clippedScope,
    ));
  }
  if (strengthPct === 0) {
    return colorOutput(source, rgba, diagnostic(
      'edge-color', 'minimum-feasible-alpha', intent, 'not-run', 'neutral-parameter',
      0, 0, 0, 0, 0, lowConfidenceScope, clippedScope,
    ));
  }

  const boundary = nearTransparentAlpha(source.rgba, source.width, source.height, boundaryRadius);
  const processedScope = new Uint8Array(count);
  const blend = Math.round(strengthPct * 255 / 100) / 255;
  let processedPixels = 0;
  let alphaChangedPixels = 0;
  let clippedChannels = 0;
  let clampMagnitude = 0;
  for (let pixel = 0; pixel < count; pixel += 1) {
    if ((pixel & 65_535) === 0) checkAbort(signal);
    const offset = pixel * 4;
    if (boundary[pixel] === 0 || source.rgba[offset + 3] === 0 || (protection?.[pixel] ?? 0) > 0) continue;
    if (intent === 'automatic' && (recoveredScope?.[pixel] ?? 0) > 0) {
      skippedHistoryPixels.value += 1;
      continue;
    }

    processedPixels += 1;
    let factor = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const background = backgroundRgb[channel]!;
      const value = source.rgba[offset + channel]!;
      const candidate = value < background
        ? (background - value) / Math.max(1, background)
        : (value - background) / Math.max(1, 255 - background);
      factor = Math.max(factor, candidate);
    }
    const divisor = 1 - blend + blend * factor;
    const inputAlpha = source.rgba[offset + 3]!;
    const outputAlpha = Math.round(inputAlpha * divisor);
    if (outputAlpha !== inputAlpha) alphaChangedPixels += 1;
    rgba[offset + 3] = outputAlpha;

    if (outputAlpha === 0) {
      rgba[offset] = 0;
      rgba[offset + 1] = 0;
      rgba[offset + 2] = 0;
      continue;
    }
    if (outputAlpha < ESTIMATE_RGB_MIN_OUTPUT_ALPHA) {
      lowConfidenceScope[pixel] = 255;
      continue;
    }

    let changedRgb = false;
    for (let channel = 0; channel < 3; channel += 1) {
      const input = source.rgba[offset + channel]!;
      const background = backgroundRgb[channel]!;
      const raw = (
        input * (1 - blend)
        + (input - background * (1 - factor)) * blend
      ) / divisor;
      const clamped = Math.max(0, Math.min(255, raw));
      if (clamped !== raw) {
        clippedChannels += 1;
        clampMagnitude += Math.abs(raw - clamped);
        clippedScope[pixel] = 255;
      }
      const output = Math.round(clamped);
      rgba[offset + channel] = output;
      if (output !== input) changedRgb = true;
    }
    if (changedRgb) processedScope[pixel] = 255;
  }
  checkAbort(signal);

  const reason = processedPixels > 0 ? 'processed' : 'no-eligible-edge';
  const result = colorOutput(source, rgba, diagnostic(
    'edge-color', 'minimum-feasible-alpha', intent,
    processedPixels > 0 ? 'estimate' : 'not-run', reason,
    processedPixels, skippedHistoryPixels.value, alphaChangedPixels,
    clippedChannels, clampMagnitude, lowConfidenceScope, clippedScope,
  ));
  if (processedScope.some(value => value > 0)) {
    result.provenance = {
      description: { method: 'foreground-estimation', operatorVersion: EDGE_COLOR_OPERATOR_VERSION },
      processedScope,
    };
  }
  return result;
}

/** Runs the frozen legacy green/magenta edge suppression with protection as keepMask. */
export function chromaDespillV2(
  source: Raster,
  stage: Extract<CutoutStage, { id: 'chroma-edge-despill' }>,
  protection?: Uint8Array,
  signal?: AbortSignal,
): StageColorOutput {
  const count = validateRaster(source);
  const values = v.object(
    stage,
    'color.chromaDespill',
    ['id', 'enabled', 'color', 'boundaryRadius', 'luminanceLimit', 'strength'],
  );
  v.enumeration(values.id, 'color.chromaDespill.id', ['chroma-edge-despill'] as const);
  const enabled = v.bool(values.enabled, 'color.chromaDespill.enabled');
  const color = v.rgb(values.color, 'color.chromaDespill.color');
  const boundaryRadius = v.integer(values.boundaryRadius, 'color.chromaDespill.boundaryRadius', 1, 16);
  const luminanceLimit = v.integer(values.luminanceLimit, 'color.chromaDespill.luminanceLimit', 0, 255);
  const strength = v.number(values.strength, 'color.chromaDespill.strength', 0, 100, 1);
  validateCoverage(protection, count, 'color.chromaDespill.protection', true);
  checkAbort(signal);

  const emptyLowConfidence = new Uint8Array(count);
  const emptyClipped = new Uint8Array(count);
  if (!enabled || strength === 0) {
    return colorOutput(source, new Uint8ClampedArray(source.rgba), diagnostic(
      'chroma-edge-despill', 'chroma-suppression', 'explicit-pollution', 'not-run', 'neutral-parameter',
      0, 0, 0, 0, 0, emptyLowConfidence, emptyClipped,
    ));
  }

  const [red, green, blue] = color;
  const isMagenta = red >= green + 60 && blue >= green + 60;
  const isGreen = green >= Math.max(red, blue) + 60;
  if (!isMagenta && !isGreen) {
    return colorOutput(source, new Uint8ClampedArray(source.rgba), diagnostic(
      'chroma-edge-despill', 'chroma-suppression', 'explicit-pollution', 'not-run', 'unsupported-chroma',
      0, 0, 0, 0, 0, emptyLowConfidence, emptyClipped,
    ));
  }

  const legacyStage: Extract<CutoutStage, { id: 'chroma-edge-despill' }> = {
    id: 'chroma-edge-despill',
    enabled,
    color,
    boundaryRadius,
    luminanceLimit,
    strength,
  };
  const legacyInput = {
    source,
    stages: [legacyStage],
    ...(protection === undefined ? {} : { keepMask: protection }),
  };
  const output = applyCutoutStages(legacyInput);
  checkAbort(signal);
  let processedPixels = 0;
  for (let pixel = 0; pixel < count; pixel += 1) {
    if ((pixel & 65_535) === 0) checkAbort(signal);
    const offset = pixel * 4;
    if (source.rgba[offset] !== output.rgba[offset]
      || source.rgba[offset + 1] !== output.rgba[offset + 1]
      || source.rgba[offset + 2] !== output.rgba[offset + 2]) processedPixels += 1;
  }
  checkAbort(signal);
  return colorOutput(source, output.rgba, diagnostic(
    'chroma-edge-despill', 'chroma-suppression', 'explicit-pollution',
    processedPixels > 0 ? 'estimate' : 'not-run',
    processedPixels > 0 ? 'processed' : 'no-eligible-edge',
    processedPixels, 0, 0, 0, 0, emptyLowConfidence, emptyClipped,
  ));
}

/** Clears complete RGBA pixels whose Alpha is strictly below the threshold. */
export function lowAlphaCleanupV2(
  source: Raster,
  threshold: number,
  protection?: Uint8Array,
  signal?: AbortSignal,
): Raster {
  const count = validateRaster(source);
  const validatedThreshold = v.integer(threshold, 'color.lowAlphaCleanup.threshold', 0, 255);
  validateCoverage(protection, count, 'color.lowAlphaCleanup.protection', true);
  checkAbort(signal);
  const rgba = new Uint8ClampedArray(source.rgba);
  for (let pixel = 0; pixel < count; pixel += 1) {
    if ((pixel & 65_535) === 0) checkAbort(signal);
    const offset = pixel * 4;
    if ((protection?.[pixel] ?? 0) > 0 || source.rgba[offset + 3]! >= validatedThreshold) continue;
    rgba[offset] = 0;
    rgba[offset + 1] = 0;
    rgba[offset + 2] = 0;
    rgba[offset + 3] = 0;
  }
  checkAbort(signal);
  return { width: source.width, height: source.height, rgba };
}

function validateRaster(source: Raster): number {
  if (!source || typeof source !== 'object') v.invalid('BG_COLOR_RASTER_INVALID', 'color.source');
  const width = v.integer(source.width, 'color.source.width', 1, MAXIMUM_PIXELS);
  const height = v.integer(source.height, 'color.source.height', 1, MAXIMUM_PIXELS);
  const count = width * height;
  if (count > MAXIMUM_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'color.source');
  if (!(source.rgba instanceof Uint8ClampedArray) || source.rgba.length !== count * 4) {
    v.invalid('BG_COLOR_RASTER_INVALID', 'color.source.rgba');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'color.source.rgba');
  }
  return count;
}

function optionalCoverage(
  values: Record<string, unknown>,
  key: string,
  count: number,
  path: string,
): Uint8Array | undefined {
  if (!Object.prototype.hasOwnProperty.call(values, key)) return undefined;
  const value = values[key];
  validateCoverage(value, count, path, false);
  return value as Uint8Array;
}

function validateCoverage(
  value: unknown,
  count: number,
  path: string,
  optional: boolean,
): asserts value is Uint8Array | undefined {
  if (optional && value === undefined) return;
  if (!(value instanceof Uint8Array) || value.length !== count) v.invalid('BG_MASK_DIMENSIONS', path);
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', path);
  }
}

function colorOutput(
  source: Raster,
  rgba: Uint8ClampedArray,
  colorDiagnostic: ColorDiagnostic,
): StageColorOutput {
  return { raster: { width: source.width, height: source.height, rgba }, diagnostic: colorDiagnostic };
}

function diagnostic(
  stageId: string,
  method: ColorDiagnostic['method'],
  intent: ColorDiagnostic['intent'],
  confidence: ColorDiagnostic['confidence'],
  reason: ColorDiagnostic['reason'],
  processedPixels: number,
  skippedHistoryPixels: number,
  alphaChangedPixels: number,
  clippedChannels: number,
  clampMagnitude: number,
  lowConfidenceScope: Uint8Array,
  clippedScope: Uint8Array,
): ColorDiagnostic {
  return {
    stageId,
    method,
    intent,
    confidence,
    reason,
    processedPixels,
    skippedHistoryPixels,
    alphaChangedPixels,
    clippedChannels,
    clampMagnitude,
    lowConfidenceScope,
    clippedScope,
  };
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'color');
}
