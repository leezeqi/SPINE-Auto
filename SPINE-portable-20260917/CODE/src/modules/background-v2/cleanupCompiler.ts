import type { AutoValue, BackgroundDocumentV2 } from './documentTypes.ts';
import { bool, enumeration, integer, invalid, number, object } from './validationPrimitives.ts';

type Cleanup = BackgroundDocumentV2['cleanup'];
type Scheme = Cleanup['scheme'];

export const CLEANUP_OVERRIDE_KEYS = [
  'tolerance',
  'antiAlias',
  'gaussianSigma',
  'boundaryBand',
  'edgeShrink',
  'feather',
  'edgeColorStrength',
  'edgeColorRadius',
  'lowAlphaThreshold',
  'islandArea',
  'islandAlphaThreshold',
] as const;

export type CleanupKey = typeof CLEANUP_OVERRIDE_KEYS[number];

export type CleanupValues = {
  tolerance: number;
  antiAlias: boolean;
  gaussianSigma: number;
  boundaryBand: number;
  edgeShrink: number;
  feather: number;
  edgeColorStrength: number;
  edgeColorRadius: number;
  lowAlphaThreshold: number;
  islandArea: number;
  islandAlphaThreshold: number;
};

export type CleanupCompilation = {
  version: 'three-scheme-compiler-v2';
  coreEnabled: boolean;
  values: CleanupValues;
  automaticValues: CleanupValues;
  modes: Record<CleanupKey, 'auto' | 'manual'>;
};

type InterpolatedKey =
  | 'tolerance'
  | 'gaussianSigma'
  | 'edgeShrink'
  | 'edgeColorStrength'
  | 'edgeColorRadius'
  | 'lowAlphaThreshold';

type Anchors = readonly [atOne: number, atFifty: number, atHundred: number];

const SCHEME_ANCHORS: Record<Scheme, Record<InterpolatedKey, Anchors>> = {
  standard: {
    tolerance: [6, 10, 18],
    gaussianSigma: [.4, .8, 1],
    edgeShrink: [0, 0, 0],
    edgeColorStrength: [20, 50, 85],
    edgeColorRadius: [1, 1, 2],
    lowAlphaThreshold: [0, 4, 8],
  },
  detail: {
    tolerance: [3, 6, 10],
    gaussianSigma: [.2, .4, .6],
    edgeShrink: [0, 0, 0],
    edgeColorStrength: [0, 20, 40],
    edgeColorRadius: [1, 1, 1],
    lowAlphaThreshold: [0, 0, 0],
  },
  strong: {
    tolerance: [10, 14, 22],
    gaussianSigma: [.6, .8, 1],
    edgeShrink: [0, .5, 1],
    edgeColorStrength: [45, 75, 100],
    edgeColorRadius: [1, 1, 2],
    lowAlphaThreshold: [4, 12, 24],
  },
};

const STEPS: Record<InterpolatedKey, number> = {
  tolerance: 1,
  gaussianSigma: .1,
  edgeShrink: .5,
  edgeColorStrength: 1,
  edgeColorRadius: 1,
  lowAlphaThreshold: 1,
};

const MANUAL_RANGES: Partial<Record<CleanupKey, readonly [minimum: number, maximum: number, step: number]>> = {
  tolerance: [0, 100, 1],
  gaussianSigma: [0, 3, .1],
  boundaryBand: [1, 8, .5],
  edgeShrink: [0, 20, .5],
  feather: [0, 20, .5],
  edgeColorStrength: [0, 100, 1],
  edgeColorRadius: [1, 16, 1],
  lowAlphaThreshold: [0, 255, 1],
  islandAlphaThreshold: [0, 255, 1],
};

function legalStep(value: number, step: number): number {
  const rounded = Math.round(value / step) * step;
  if (Object.is(rounded, -0)) return 0;
  return Number(rounded.toFixed(10));
}

function interpolate(strength: number, anchors: Anchors, step: number): number {
  const effectiveStrength = Math.max(1, strength);
  const raw = effectiveStrength <= 50
    ? anchors[0] + (anchors[1] - anchors[0]) * (effectiveStrength - 1) / 49
    : anchors[1] + (anchors[2] - anchors[1]) * (effectiveStrength - 50) / 50;
  return legalStep(raw, step);
}

function islandBaseline(pixels: number): number {
  return pixels <= 800_000 ? 12 : pixels <= 2_000_000 ? 16 : 20;
}

function automatic(scheme: Scheme, strength: number, pixels: number): CleanupValues {
  const anchors = SCHEME_ANCHORS[scheme];
  const effectiveStrength = Math.max(1, strength);
  const multiplier = effectiveStrength <= 50
    ? .5 + .5 * (effectiveStrength - 1) / 49
    : 1 + (effectiveStrength - 50) / 50;
  return {
    tolerance: interpolate(strength, anchors.tolerance, STEPS.tolerance),
    antiAlias: true,
    gaussianSigma: interpolate(strength, anchors.gaussianSigma, STEPS.gaussianSigma),
    boundaryBand: 2.5,
    edgeShrink: interpolate(strength, anchors.edgeShrink, STEPS.edgeShrink),
    feather: 0,
    edgeColorStrength: interpolate(strength, anchors.edgeColorStrength, STEPS.edgeColorStrength),
    edgeColorRadius: interpolate(strength, anchors.edgeColorRadius, STEPS.edgeColorRadius),
    lowAlphaThreshold: interpolate(strength, anchors.lowAlphaThreshold, STEPS.lowAlphaThreshold),
    islandArea: scheme === 'strong' ? Math.max(1, Math.round(islandBaseline(pixels) * multiplier)) : 0,
    islandAlphaThreshold: 0,
  };
}

function dimensions(width: number, height: number): number {
  const checkedWidth = integer(width, 'width', 1, 16_000_000);
  const checkedHeight = integer(height, 'height', 1, 16_000_000);
  const pixels = checkedWidth * checkedHeight;
  if (!Number.isSafeInteger(pixels) || pixels > 16_000_000) invalid('BG_NUMBER_RANGE', 'width');
  return pixels;
}

function manualValue(key: CleanupKey, value: unknown, pixels: number, baseline: number, path: string): number | boolean {
  if (key === 'antiAlias') return bool(value, path);
  if (key === 'islandArea') {
    if (value === 'reference-by-image-size') return baseline;
    return number(value, path, 0, pixels, 1);
  }
  const range = MANUAL_RANGES[key];
  if (!range) invalid('BG_ENUM_INVALID', path);
  return number(value, path, ...range);
}

export function compileCleanup(cleanup: Cleanup, width: number, height: number): CleanupCompilation {
  const pixels = dimensions(width, height);
  const source = object(cleanup, 'cleanup', ['scheme', 'strength', 'overrides'], ['specialStages', 'algorithmVersion', 'background']);
  const scheme = enumeration(source.scheme, 'cleanup.scheme', ['standard', 'detail', 'strong']);
  const strength = integer(source.strength, 'cleanup.strength', 0, 100);
  const overrides = object(source.overrides, 'cleanup.overrides', CLEANUP_OVERRIDE_KEYS);
  const automaticValues = automatic(scheme, strength, pixels);
  const values = { ...automaticValues } as Record<CleanupKey, number | boolean>;
  const modes = {} as Record<CleanupKey, 'auto' | 'manual'>;
  const baseline = islandBaseline(pixels);

  for (const key of CLEANUP_OVERRIDE_KEYS) {
    const path = `cleanup.overrides.${key}`;
    const raw = overrides[key];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('BG_AUTO_VALUE_INVALID', path);
    const rawMode = (raw as { mode?: unknown }).mode;
    const item = object(raw, path, rawMode === 'manual' ? ['mode', 'value'] : ['mode']);
    const mode = enumeration(item.mode, `${path}.mode`, ['auto', 'manual']);
    modes[key] = mode;
    if (mode === 'manual') values[key] = manualValue(key, item.value, pixels, baseline, `${path}.value`);
  }

  return {
    version: 'three-scheme-compiler-v2',
    coreEnabled: strength > 0,
    values: values as CleanupValues,
    automaticValues: { ...automaticValues },
    modes,
  };
}

export function setCleanupOverride<K extends CleanupKey>(
  cleanup: Cleanup,
  key: K,
  value: Cleanup['overrides'][K],
): Cleanup {
  enumeration(key, 'key', CLEANUP_OVERRIDE_KEYS);
  const copy = structuredClone(cleanup);
  (copy.overrides as unknown as Record<CleanupKey, unknown>)[key] = structuredClone(value);
  return copy;
}

export function resetCleanupOverrides(cleanup: Cleanup): Cleanup {
  const copy = structuredClone(cleanup);
  const overrides = copy.overrides as unknown as Record<CleanupKey, AutoValue<unknown>>;
  for (const key of CLEANUP_OVERRIDE_KEYS) overrides[key] = { mode: 'auto' };
  return copy;
}
