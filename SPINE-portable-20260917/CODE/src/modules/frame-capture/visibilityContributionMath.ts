export const VISIBILITY_CONTRIBUTION_ALGORITHM = 'normal-source-over-contribution-1';
export const RENDERED_VISIBILITY_VERSION = 'rendered-visibility-2';

export type ContributionBlendMode = 'normal' | 'add' | 'multiply' | 'screen' | 'unsupported';
export type AlphaLayer = { blendMode: ContributionBlendMode; alpha: Uint8Array | Uint8ClampedArray };
export type VisibilityContribution = {
  algorithmVersion: typeof VISIBILITY_CONTRIBUTION_ALGORITHM;
  status: 'measured' | 'unknown' | 'invalid';
  visibleRatio: number | null;
  sourceAlphaSum: number;
  contributionAlphaSum: number | null;
  reasonCode: 'UNSUPPORTED_TARGET_BLEND_MODE' | 'UNSUPPORTED_OVERLAPPING_BLEND_MODE' | 'EMPTY_TARGET_ALPHA' | null;
};

export function measureNormalSourceOverContribution(input: { target: AlphaLayer; above: AlphaLayer[] }): VisibilityContribution {
  const length = input.target.alpha.length;
  if (!length || input.above.some((entry) => entry.alpha.length !== length)) throw new Error('VISIBILITY_ALPHA_DIMENSIONS_MISMATCH');
  const sourceAlphaSum = sumNormalizedAlpha(input.target.alpha);
  if (sourceAlphaSum === 0) return result('invalid', null, sourceAlphaSum, null, 'EMPTY_TARGET_ALPHA');
  if (input.target.blendMode !== 'normal') return result('unknown', null, sourceAlphaSum, null, 'UNSUPPORTED_TARGET_BLEND_MODE');
  for (const layer of input.above) {
    if (layer.blendMode === 'normal') continue;
    if (overlaps(input.target.alpha, layer.alpha)) return result('unknown', null, sourceAlphaSum, null, 'UNSUPPORTED_OVERLAPPING_BLEND_MODE');
  }
  let contributionAlphaSum = 0;
  for (let pixel = 0; pixel < length; pixel += 1) {
    const targetAlpha = input.target.alpha[pixel]! / 255;
    if (targetAlpha === 0) continue;
    let transmittance = 1;
    for (const layer of input.above) if (layer.blendMode === 'normal') transmittance *= 1 - layer.alpha[pixel]! / 255;
    contributionAlphaSum += targetAlpha * transmittance;
  }
  return result('measured', quantize(contributionAlphaSum / sourceAlphaSum), sourceAlphaSum, quantize(contributionAlphaSum), null);
}

/** Same source-over rule for a complete bottom-to-top stack, sharing the upper-layer product. */
export function measureNormalSourceOverContributions(layers: AlphaLayer[]): VisibilityContribution[] {
  if (!layers.length) return [];
  const length = layers[0]!.alpha.length;
  if (!length || layers.some((entry) => entry.alpha.length !== length)) throw new Error('VISIBILITY_ALPHA_DIMENSIONS_MISMATCH');
  const transmittance = new Float64Array(length).fill(1);
  const unsupportedAbove = new Uint8Array(length);
  const contributions: VisibilityContribution[] = new Array(layers.length);
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index]!;
    let sourceAlphaSum = 0, contributionAlphaSum = 0, unsupportedOverlap = false;
    for (let pixel = 0; pixel < length; pixel += 1) {
      const alpha = layer.alpha[pixel]! / 255;
      sourceAlphaSum += alpha;
      if (alpha === 0) continue;
      contributionAlphaSum += alpha * transmittance[pixel]!;
      if (unsupportedAbove[pixel]) unsupportedOverlap = true;
      if (layer.blendMode === 'normal') transmittance[pixel] = transmittance[pixel]! * (1 - alpha);
      else unsupportedAbove[pixel] = 1;
    }
    contributions[index] = sourceAlphaSum === 0 ? result('invalid', null, sourceAlphaSum, null, 'EMPTY_TARGET_ALPHA')
      : layer.blendMode !== 'normal' ? result('unknown', null, sourceAlphaSum, null, 'UNSUPPORTED_TARGET_BLEND_MODE')
      : unsupportedOverlap ? result('unknown', null, sourceAlphaSum, null, 'UNSUPPORTED_OVERLAPPING_BLEND_MODE')
      : result('measured', quantize(contributionAlphaSum / sourceAlphaSum), sourceAlphaSum, quantize(contributionAlphaSum), null);
  }
  return contributions;
}

function result(status: VisibilityContribution['status'], visibleRatio: number | null, sourceAlphaSum: number, contributionAlphaSum: number | null, reasonCode: VisibilityContribution['reasonCode']): VisibilityContribution {
  return { algorithmVersion: VISIBILITY_CONTRIBUTION_ALGORITHM, status, visibleRatio, sourceAlphaSum: quantize(sourceAlphaSum), contributionAlphaSum, reasonCode };
}
function sumNormalizedAlpha(alpha: Uint8Array | Uint8ClampedArray): number { let sum = 0; for (const value of alpha) sum += value / 255; return sum; }
function overlaps(left: Uint8Array | Uint8ClampedArray, right: Uint8Array | Uint8ClampedArray): boolean { for (let index = 0; index < left.length; index += 1) if (left[index]! > 0 && right[index]! > 0) return true; return false; }
function quantize(value: number): number { return Math.round(value * 1_000_000_000) / 1_000_000_000; }
