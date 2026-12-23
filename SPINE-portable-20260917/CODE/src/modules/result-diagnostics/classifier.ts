import type { ComponentDiagnosticObservation, ComponentDiagnosticRevision } from './contracts.ts';

export const COMPONENT_DIAGNOSTIC_ALGORITHM = Object.freeze({
  algorithmId: 'frame-guided-component-diagnostic',
  version: '1.0.0',
  thresholdSource: 'reskin-diagnostic-calibration-v1',
  minimumOpaquePixels: 1,
  minimumBoundaryConfidence: 0.55,
  maximumOwnerScoreForMismatch: 0.45,
  minimumCompetingOwnerScore: 0.65,
  maximumForeignConnectedShare: 0.3,
  maximumStructureDeviation: 0.25,
  minimumComparableStylePixels: 32,
  maximumLineWidthDeltaRatio: 0.35,
  maximumEdgeHardnessDeltaRatio: 0.35,
  maximumShadowLevelDelta: 1.5,
});

export type ComponentDiagnosticMeasurements = {
  resultPresent: boolean;
  opaquePixelCount: number;
  touchesCanvas: boolean;
  touchAllowed: boolean;
  sourceMarginPixels: number | null;
  boundaryConfidence: number | null;
  ownerScore: number | null;
  competingOwnerScore: number | null;
  connectedForeignShare: number | null;
  structureDeviation: number | null;
  comparableStyleAreaPixels: number;
  lineWidthDeltaRatio: number | null;
  edgeHardnessDeltaRatio: number | null;
  shadowLevelDelta: number | null;
  colorDeltaRatio: number | null;
};

type Classification = Pick<ComponentDiagnosticRevision, 'fact' | 'decision' | 'reasonCode' | 'recommendation' | 'applicabilityRule'> & {
  observations: ComponentDiagnosticObservation[];
};

export function classifyComponentMeasurements(input: ComponentDiagnosticMeasurements): Classification {
  validate(input);
  const observations = observationList(input);
  if (!input.resultPresent) return result('missing', 'clear', 'RESULT_MISSING', 'recommend-retry', observations);
  if (input.opaquePixelCount < COMPONENT_DIAGNOSTIC_ALGORITHM.minimumOpaquePixels) return result('empty', 'clear', 'RESULT_EMPTY', 'recommend-retry', observations);
  if (input.touchesCanvas && !input.touchAllowed && input.sourceMarginPixels !== null && input.sourceMarginPixels <= 0) return result('truncated', 'clear', 'RESULT_TRUNCATED', 'recommend-edit', observations);
  if (input.boundaryConfidence === null || input.boundaryConfidence < COMPONENT_DIAGNOSTIC_ALGORITHM.minimumBoundaryConfidence) return result('none', 'unknown', 'DIAGNOSTIC_BOUNDARY_AMBIGUOUS', 'inform', observations);
  if (input.ownerScore !== null && input.competingOwnerScore !== null
    && input.ownerScore <= COMPONENT_DIAGNOSTIC_ALGORITHM.maximumOwnerScoreForMismatch
    && input.competingOwnerScore >= COMPONENT_DIAGNOSTIC_ALGORITHM.minimumCompetingOwnerScore) return result('none', 'suspected', 'COMPONENT_OWNER_MISMATCH_SUSPECTED', 'recommend-retry', observations);
  if (input.connectedForeignShare !== null && input.connectedForeignShare > COMPONENT_DIAGNOSTIC_ALGORITHM.maximumForeignConnectedShare) return result('none', 'suspected', 'COMPONENT_ADHESION_SUSPECTED', 'recommend-edit', observations);
  if (input.structureDeviation !== null && input.structureDeviation > COMPONENT_DIAGNOSTIC_ALGORITHM.maximumStructureDeviation) return result('none', 'suspected', 'COMPONENT_STRUCTURE_ANOMALY_SUSPECTED', 'recommend-edit', observations);
  const hasStyleMetrics = [input.lineWidthDeltaRatio, input.edgeHardnessDeltaRatio, input.shadowLevelDelta].some((entry) => entry !== null);
  if (!hasStyleMetrics) return result('none', 'unknown', 'STYLE_METRICS_UNAVAILABLE', 'inform', observations);
  if (hasStyleMetrics && input.comparableStyleAreaPixels < COMPONENT_DIAGNOSTIC_ALGORITHM.minimumComparableStylePixels) return result('none', 'unknown', 'STYLE_COMPARABLE_AREA_INSUFFICIENT', 'inform', observations);
  if (input.lineWidthDeltaRatio !== null && input.lineWidthDeltaRatio > COMPONENT_DIAGNOSTIC_ALGORITHM.maximumLineWidthDeltaRatio) return result('none', 'suspected', 'STYLE_LINE_WIDTH_DRIFT_SUSPECTED', 'recommend-retry', observations);
  if (input.edgeHardnessDeltaRatio !== null && input.edgeHardnessDeltaRatio > COMPONENT_DIAGNOSTIC_ALGORITHM.maximumEdgeHardnessDeltaRatio) return result('none', 'suspected', 'STYLE_EDGE_HARDNESS_DRIFT_SUSPECTED', 'recommend-retry', observations);
  if (input.shadowLevelDelta !== null && input.shadowLevelDelta > COMPONENT_DIAGNOSTIC_ALGORITHM.maximumShadowLevelDelta) return result('none', 'suspected', 'STYLE_SHADOW_LEVEL_DRIFT_SUSPECTED', 'recommend-retry', observations);
  return result('none', 'clear', 'COMPONENT_DIAGNOSTIC_CLEAR', 'inform', observations);
}

function result(fact: Classification['fact'], decision: Classification['decision'], reasonCode: string, recommendation: Classification['recommendation'], observations: ComponentDiagnosticObservation[]): Classification {
  return { fact, decision, reasonCode, recommendation, observations, applicabilityRule: null };
}

function observationList(input: ComponentDiagnosticMeasurements): ComponentDiagnosticObservation[] {
  const sourceRef = COMPONENT_DIAGNOSTIC_ALGORITHM.thresholdSource;
  return [
    metric('boundaryConfidence', input.boundaryConfidence, 'ratio', 'minimum', 'gte', COMPONENT_DIAGNOSTIC_ALGORITHM.minimumBoundaryConfidence, sourceRef),
    metric('colorDeltaRatio', input.colorDeltaRatio, 'ratio', 'informational', null, null, sourceRef),
    metric('comparableStyleAreaPixels', input.comparableStyleAreaPixels, 'px', 'minimum', 'gte', COMPONENT_DIAGNOSTIC_ALGORITHM.minimumComparableStylePixels, sourceRef),
    metric('competingOwnerScore', input.competingOwnerScore, 'ratio', 'maximum', 'lt', COMPONENT_DIAGNOSTIC_ALGORITHM.minimumCompetingOwnerScore, sourceRef),
    metric('connectedForeignShare', input.connectedForeignShare, 'ratio', 'maximum', 'lte', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumForeignConnectedShare, sourceRef),
    metric('edgeHardnessDeltaRatio', input.edgeHardnessDeltaRatio, 'ratio', 'maximum', 'lte', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumEdgeHardnessDeltaRatio, sourceRef),
    metric('lineWidthDeltaRatio', input.lineWidthDeltaRatio, 'ratio', 'maximum', 'lte', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumLineWidthDeltaRatio, sourceRef),
    metric('opaquePixelCount', input.opaquePixelCount, 'px', 'minimum', 'gte', COMPONENT_DIAGNOSTIC_ALGORITHM.minimumOpaquePixels, sourceRef),
    metric('ownerScore', input.ownerScore, 'ratio', 'minimum', 'gt', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumOwnerScoreForMismatch, sourceRef),
    metric('resultPresent', input.resultPresent, null, 'equal', null, null, sourceRef),
    metric('shadowLevelDelta', input.shadowLevelDelta, 'levels', 'maximum', 'lte', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumShadowLevelDelta, sourceRef),
    metric('sourceMarginPixels', input.sourceMarginPixels, 'px', 'minimum', 'gt', 0, sourceRef),
    metric('structureDeviation', input.structureDeviation, 'ratio', 'maximum', 'lte', COMPONENT_DIAGNOSTIC_ALGORITHM.maximumStructureDeviation, sourceRef),
    metric('touchAllowed', input.touchAllowed, null, 'informational', null, null, sourceRef),
    metric('touchesCanvas', input.touchesCanvas, null, 'informational', null, null, sourceRef),
  ];
}

function metric(metricId: string, value: number | boolean | null, unit: string | null, direction: ComponentDiagnosticObservation['direction'], operator: NonNullable<ComponentDiagnosticObservation['threshold']>['operator'] | null, threshold: number | null, sourceRef: string): ComponentDiagnosticObservation {
  return { metricId, value, unit, direction, threshold: operator === null || threshold === null ? null : { operator, value: threshold, sourceRef } };
}

function validate(input: ComponentDiagnosticMeasurements) {
  for (const [key, value] of Object.entries(input)) {
    if (value !== null && typeof value === 'number' && (!Number.isFinite(value) || value < 0)) throw Object.assign(new Error(`COMPONENT_DIAGNOSTIC_MEASUREMENT_INVALID:${key}`), { code: 'COMPONENT_DIAGNOSTIC_MEASUREMENT_INVALID' });
  }
  if (!Number.isSafeInteger(input.opaquePixelCount) || !Number.isSafeInteger(input.comparableStyleAreaPixels)) throw Object.assign(new Error('COMPONENT_DIAGNOSTIC_PIXEL_COUNT_INVALID'), { code: 'COMPONENT_DIAGNOSTIC_PIXEL_COUNT_INVALID' });
}
