import {
  arrayOf,
  bool,
  enumeration,
  exactKeys,
  finite,
  hash,
  isoUtc,
  record,
  schema,
  text,
} from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export const COMPONENT_DIAGNOSTIC_DECISIONS = ['clear', 'suspected', 'unknown', 'not-applicable'] as const;
export const COMPONENT_DIAGNOSTIC_FACTS = ['none', 'missing', 'empty', 'truncated'] as const;
export const COMPONENT_DIAGNOSTIC_RECOMMENDATIONS = ['inform', 'recommend-retry', 'recommend-edit'] as const;

export type ComponentDiagnosticObservation = {
  metricId: string;
  value: number | boolean | null;
  unit: string | null;
  direction: 'minimum' | 'maximum' | 'equal' | 'informational';
  threshold: { operator: 'lt' | 'lte' | 'gt' | 'gte'; value: number; sourceRef: string } | null;
};

export type ComponentDiagnosticRevision = {
  schemaVersion: 'component-diagnostic-revision-1';
  diagnosticId: string;
  draftId: string;
  requirementId: string;
  revision: string;
  parentRevision: string | null;
  inputPins: { requirementRevision: string; resultRevision: string | null; styleLockRevision: string | null };
  algorithm: { algorithmId: string; version: string };
  observations: ComponentDiagnosticObservation[];
  fact: typeof COMPONENT_DIAGNOSTIC_FACTS[number];
  decision: typeof COMPONENT_DIAGNOSTIC_DECISIONS[number];
  reasonCode: string;
  recommendation: typeof COMPONENT_DIAGNOSTIC_RECOMMENDATIONS[number];
  evidenceRefs: string[];
  applicabilityRule: string | null;
  blocking: false;
  userCorrection: null | {
    eventId: string;
    kind: 'false-positive' | 'missed-defect';
    correctedDecision: typeof COMPONENT_DIAGNOSTIC_DECISIONS[number];
    reasonCode: string;
    createdAt: string;
  };
  createdAt: string;
};

export function componentDiagnosticId(input: Pick<ComponentDiagnosticRevision, 'draftId' | 'requirementId'>): string {
  return `component-diagnostic-${workspaceHash({ draftId: input.draftId, requirementId: input.requirementId, check: 'component-quality' }).slice(7, 47)}`;
}

export function parseComponentDiagnosticRevision(value: unknown, path = '$'): ComponentDiagnosticRevision {
  const source = record(value, path);
  schema(source, 'component-diagnostic-revision-1', path);
  exactKeys(source, [
    'schemaVersion', 'diagnosticId', 'draftId', 'requirementId', 'revision', 'parentRevision', 'inputPins', 'algorithm',
    'observations', 'fact', 'decision', 'reasonCode', 'recommendation', 'evidenceRefs', 'applicabilityRule', 'blocking',
    'userCorrection', 'createdAt',
  ], path);
  const pins = record(source.inputPins, `${path}.inputPins`);
  exactKeys(pins, ['requirementRevision', 'resultRevision', 'styleLockRevision'], `${path}.inputPins`);
  const algorithm = record(source.algorithm, `${path}.algorithm`);
  exactKeys(algorithm, ['algorithmId', 'version'], `${path}.algorithm`);
  const observations = arrayOf(source.observations, `${path}.observations`, parseObservation);
  const evidenceRefs = arrayOf(source.evidenceRefs, `${path}.evidenceRefs`, (entry, entryPath) => text(entry, entryPath));
  if (!observations.length || !evidenceRefs.length || new Set(evidenceRefs).size !== evidenceRefs.length) throw diagnosticError('COMPONENT_DIAGNOSTIC_EVIDENCE_REQUIRED');
  if (new Set(observations.map((entry) => entry.metricId)).size !== observations.length) throw diagnosticError('COMPONENT_DIAGNOSTIC_METRIC_DUPLICATE');
  const userCorrection = source.userCorrection === null ? null : parseCorrection(source.userCorrection, `${path}.userCorrection`);
  const parsed: ComponentDiagnosticRevision = {
    schemaVersion: 'component-diagnostic-revision-1',
    diagnosticId: text(source.diagnosticId, `${path}.diagnosticId`),
    draftId: text(source.draftId, `${path}.draftId`),
    requirementId: text(source.requirementId, `${path}.requirementId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    inputPins: {
      requirementRevision: hash(pins.requirementRevision, `${path}.inputPins.requirementRevision`),
      resultRevision: pins.resultRevision === null ? null : hash(pins.resultRevision, `${path}.inputPins.resultRevision`),
      styleLockRevision: pins.styleLockRevision === null ? null : hash(pins.styleLockRevision, `${path}.inputPins.styleLockRevision`),
    },
    algorithm: { algorithmId: text(algorithm.algorithmId, `${path}.algorithm.algorithmId`), version: text(algorithm.version, `${path}.algorithm.version`) },
    observations,
    fact: enumeration(source.fact, COMPONENT_DIAGNOSTIC_FACTS, `${path}.fact`),
    decision: enumeration(source.decision, COMPONENT_DIAGNOSTIC_DECISIONS, `${path}.decision`),
    reasonCode: reasonCode(source.reasonCode, `${path}.reasonCode`),
    recommendation: enumeration(source.recommendation, COMPONENT_DIAGNOSTIC_RECOMMENDATIONS, `${path}.recommendation`),
    evidenceRefs,
    applicabilityRule: source.applicabilityRule === null ? null : text(source.applicabilityRule, `${path}.applicabilityRule`),
    blocking: false,
    userCorrection,
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (source.blocking !== false || parsed.decision === 'not-applicable' !== (parsed.applicabilityRule !== null)) throw diagnosticError('COMPONENT_DIAGNOSTIC_POLICY_INVALID');
  if (parsed.fact === 'missing' && parsed.inputPins.resultRevision !== null) throw diagnosticError('COMPONENT_DIAGNOSTIC_MISSING_RESULT_CONFLICT');
  if (['empty', 'truncated'].includes(parsed.fact) && parsed.inputPins.resultRevision === null) throw diagnosticError('COMPONENT_DIAGNOSTIC_RESULT_REQUIRED');
  if (parsed.fact !== 'none' && parsed.decision !== 'clear') throw diagnosticError('COMPONENT_DIAGNOSTIC_FACT_DECISION_CONFLICT');
  if (parsed.diagnosticId !== componentDiagnosticId(parsed)) throw diagnosticError('COMPONENT_DIAGNOSTIC_ID_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw diagnosticError('COMPONENT_DIAGNOSTIC_REVISION_INVALID');
  return parsed;
}

function parseObservation(value: unknown, path: string): ComponentDiagnosticObservation {
  const source = record(value, path);
  exactKeys(source, ['metricId', 'value', 'unit', 'direction', 'threshold'], path);
  const metricValue = source.value === null || typeof source.value === 'boolean' ? source.value : finite(source.value, `${path}.value`);
  const threshold = source.threshold === null ? null : parseThreshold(source.threshold, `${path}.threshold`);
  return {
    metricId: text(source.metricId, `${path}.metricId`),
    value: metricValue,
    unit: source.unit === null ? null : text(source.unit, `${path}.unit`),
    direction: enumeration(source.direction, ['minimum', 'maximum', 'equal', 'informational'] as const, `${path}.direction`),
    threshold,
  };
}

function parseThreshold(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['operator', 'value', 'sourceRef'], path);
  return {
    operator: enumeration(source.operator, ['lt', 'lte', 'gt', 'gte'] as const, `${path}.operator`),
    value: finite(source.value, `${path}.value`),
    sourceRef: text(source.sourceRef, `${path}.sourceRef`),
  };
}

function parseCorrection(value: unknown, path: string): NonNullable<ComponentDiagnosticRevision['userCorrection']> {
  const source = record(value, path);
  exactKeys(source, ['eventId', 'kind', 'correctedDecision', 'reasonCode', 'createdAt'], path);
  return {
    eventId: text(source.eventId, `${path}.eventId`),
    kind: enumeration(source.kind, ['false-positive', 'missed-defect'] as const, `${path}.kind`),
    correctedDecision: enumeration(source.correctedDecision, COMPONENT_DIAGNOSTIC_DECISIONS, `${path}.correctedDecision`),
    reasonCode: reasonCode(source.reasonCode, `${path}.reasonCode`),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
}

function reasonCode(value: unknown, path: string) {
  const parsed = text(value, path);
  if (!/^[A-Z][A-Z0-9_]{2,120}$/u.test(parsed)) throw diagnosticError(`COMPONENT_DIAGNOSTIC_REASON_INVALID:${path}`);
  return parsed;
}

export function diagnosticError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
