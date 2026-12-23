import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseProductionDraft } from '../role-production/contracts/production.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { classifyComponentMeasurements, COMPONENT_DIAGNOSTIC_ALGORITHM, type ComponentDiagnosticMeasurements } from './classifier.ts';
import { componentDiagnosticId, diagnosticError, parseComponentDiagnosticRevision, type ComponentDiagnosticRevision } from './contracts.ts';

type EvaluateInput = {
  draftId: string;
  requirementId: string;
  requirementRevision: string;
  resultRevision: string | null;
  styleLockRevision: string | null;
  measurements: ComponentDiagnosticMeasurements;
  evidenceRefs: string[];
  now?: string;
};

export class ComponentDiagnosticService {
  readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  evaluate(input: EvaluateInput): ComponentDiagnosticRevision {
    this.requireProject(input.draftId);
    let classification = classifyComponentMeasurements(input.measurements);
    if (input.styleLockRevision === null && classification.reasonCode.startsWith('STYLE_')) classification = { ...classification, decision: 'unknown', reasonCode: 'STYLE_LOCK_MISSING', recommendation: 'inform' };
    if (!input.measurements.resultPresent !== (input.resultRevision === null)) throw diagnosticError('COMPONENT_DIAGNOSTIC_RESULT_PRESENCE_MISMATCH');
    const diagnosticId = componentDiagnosticId(input);
    const current = this.read(input.draftId, diagnosticId);
    const core = {
      schemaVersion: 'component-diagnostic-revision-1' as const,
      diagnosticId,
      draftId: input.draftId,
      requirementId: input.requirementId,
      parentRevision: current?.revision ?? null,
      inputPins: { requirementRevision: input.requirementRevision, resultRevision: input.resultRevision, styleLockRevision: input.styleLockRevision },
      algorithm: { algorithmId: COMPONENT_DIAGNOSTIC_ALGORITHM.algorithmId, version: COMPONENT_DIAGNOSTIC_ALGORITHM.version },
      ...classification,
      evidenceRefs: [...new Set(input.evidenceRefs)].sort(compareUnicodeCodePoints),
      blocking: false as const,
      userCorrection: null,
      createdAt: validTime(input.now),
    };
    const next = parseComponentDiagnosticRevision({ ...core, revision: workspaceHash(core) });
    if (current && sameEvaluation(current, next)) return current;
    this.commit(next, current?.revision ?? null);
    return next;
  }

  correct(input: { draftId: string; diagnosticId: string; expectedRevision: string; eventId: string; kind: 'false-positive' | 'missed-defect'; correctedDecision: ComponentDiagnosticRevision['decision']; reasonCode: string; now?: string }): ComponentDiagnosticRevision {
    const current = this.read(input.draftId, input.diagnosticId);
    if (!current || current.revision !== input.expectedRevision) throw diagnosticError('COMPONENT_DIAGNOSTIC_HEAD_CONFLICT');
    const { revision, ...previous } = current;
    const core = { ...previous, parentRevision: revision, userCorrection: { eventId: input.eventId, kind: input.kind, correctedDecision: input.correctedDecision, reasonCode: input.reasonCode, createdAt: validTime(input.now) }, createdAt: validTime(input.now) };
    const next = parseComponentDiagnosticRevision({ ...core, revision: workspaceHash(core) });
    this.commit(next, current.revision);
    return next;
  }

  read(draftId: string, diagnosticId: string): ComponentDiagnosticRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentDiagnosticRevision', entityId: diagnosticId, scopeId: draftId });
    return record ? parseComponentDiagnosticRevision(record.payload) : null;
  }

  list(draftId: string): ComponentDiagnosticRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.currentRecordHeads ?? []).filter((entry) => entry.entityType === 'ComponentDiagnosticRevision')
      .map((entry) => parseComponentDiagnosticRevision(this.kernel.readRecord(entry).payload))
      .sort((left, right) => compareUnicodeCodePoints(left.requirementId, right.requirementId));
  }

  history(draftId: string, diagnosticId: string): ComponentDiagnosticRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'ComponentDiagnosticRevision' && entry.entityId === diagnosticId)
      .map((entry) => parseComponentDiagnosticRevision(this.kernel.readRecord(entry).payload));
  }

  projectAdvisories(draftId: string) {
    return this.list(draftId).filter((entry) => entry.fact !== 'none' || ['suspected', 'unknown'].includes(entry.decision)).map((entry) => ({
      advisoryId: `diagnostic-${entry.revision.slice(7, 31)}`,
      objectRef: entry.requirementId,
      reasonCode: entry.reasonCode,
    })).sort((left, right) => compareUnicodeCodePoints(left.advisoryId, right.advisoryId));
  }

  isStale(value: ComponentDiagnosticRevision, input: { requirementRevision: string; resultRevision: string | null; styleLockRevision: string | null; algorithmVersion?: string }): boolean {
    return value.inputPins.requirementRevision !== input.requirementRevision
      || value.inputPins.resultRevision !== input.resultRevision
      || value.inputPins.styleLockRevision !== input.styleLockRevision
      || value.algorithm.version !== (input.algorithmVersion ?? COMPONENT_DIAGNOSTIC_ALGORITHM.version);
  }

  private requireProject(draftId: string) {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: draftId, scopeId: draftId });
    if (!record || parseProductionDraft(record.payload).draftId !== draftId) throw diagnosticError('COMPONENT_DIAGNOSTIC_PROJECT_MISSING');
  }

  private commit(value: ComponentDiagnosticRevision, expectedRevision: string | null) {
    const current = this.read(value.draftId, value.diagnosticId);
    if ((current?.revision ?? null) !== expectedRevision) throw diagnosticError('COMPONENT_DIAGNOSTIC_HEAD_CONFLICT');
    commitRoleProductionRecord(this.kernel, { commandId: `component-diagnostic-${value.revision.slice(7, 39)}`, entityType: 'ComponentDiagnosticRevision', entityId: value.diagnosticId, scopeId: value.draftId, payload: value });
  }
}

function sameEvaluation(left: ComponentDiagnosticRevision, right: ComponentDiagnosticRevision): boolean {
  return JSON.stringify({ ...left, revision: null, parentRevision: null, createdAt: null, userCorrection: null })
    === JSON.stringify({ ...right, revision: null, parentRevision: null, createdAt: null, userCorrection: null });
}

function validTime(value?: string) {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw diagnosticError('COMPONENT_DIAGNOSTIC_TIME_INVALID');
  return new Date(time).toISOString();
}
