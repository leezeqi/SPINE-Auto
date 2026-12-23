import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { isProductionRecordStale } from '../dependency-graph/production-records.ts';
import { parseComponentCoverageRevision, type ComponentCoverageRevision } from '../component-revisions/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parseResultSummaryRevision, resultSummaryError, type ResultSummaryRevision } from './contracts.ts';
import { ComponentDiagnosticService } from '../result-diagnostics/service.ts';
import { runAutomaticComponentDiagnostics } from '../result-diagnostics/runner.ts';

const REQUIREMENTS = ['expected', 'optional', 'conditional', 'diagnostic-only'] as const;
export class ResultSummaryProjector {
  readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }
  project(input: { profile: TemplateProductionProfile; plan: ProductionPlan; advisories?: Array<{ advisoryId: string; objectRef: string; reasonCode: string }>; now?: string }): ResultSummaryRevision {
    const profile = parseTemplateProductionProfile(input.profile), plan = parseProductionPlan(input.plan);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) });
    readCurrentProductionPlanRecord(this.kernel, plan);
    if (!profileRecord || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile) || plan.profileRevision !== profile.profileRevision) throw resultSummaryError('RESULT_SUMMARY_INPUT_HEAD_STALE');
    const coverageRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentCoverageRevision', entityId: `component-coverage-${workspaceHash(plan.draftId).slice(7, 47)}`, scopeId: plan.draftId });
    const coverage = coverageRecord ? parseComponentCoverageRevision(coverageRecord.payload) : null;
    if (coverage && coverage.profileRevision !== profile.profileRevision) throw resultSummaryError('RESULT_SUMMARY_COVERAGE_PROFILE_STALE');
    const revisions = currentRevisionCatalog(this.kernel, plan.draftId);
    const coverageById = new Map((coverage?.entries ?? []).map((entry) => [entry.componentId, entry]));
    const entries = profile.deliveryComponents.map((component) => {
      const fact = coverageById.get(component.componentId) ?? { componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null };
      if (fact.requirement !== component.requirement) throw resultSummaryError('RESULT_SUMMARY_REQUIREMENT_DRIFT');
      const current = fact.revisionId ? revisions.get(fact.revisionId) ?? null : null;
      const dependencyStale = current && isProductionRecordStale(this.kernel, { draftId: plan.draftId, templateId: profile.templateId }, current.entityType, current.revisionId);
      const status = dependencyStale ? 'stale' as const : fact.revisionId && !current && !['stale', 'missing'].includes(fact.status) ? 'unknown' as const : fact.status;
      const sourceType = current?.entityType ?? null;
      const issueCodes = status === 'available' ? [] : [...new Set([...(current?.issueCodes ?? []), reasonFor(status)])].sort(compareUnicodeCodePoints);
      return { componentId: component.componentId, requirement: component.requirement, status, profileSource: { templateId: profile.templateId, profileRevision: profile.profileRevision }, current: { entityType: sourceType, entityId: current?.entityId ?? null, revisionId: current?.revisionId ?? fact.revisionId, inputHeadRevisions: current?.inputHeads ?? [] }, strategyTrace: current?.strategyTrace ?? [], issueCodes, actions: actionsFor(status, component.lane, component.componentId), blocking: false as const };
    }).sort((a, b) => compareUnicodeCodePoints(a.componentId, b.componentId));
    const count = (items: typeof entries) => ({ available: items.filter((e) => e.status === 'available').length, failed: items.filter((e) => e.status === 'failed').length, skipped: items.filter((e) => e.status === 'skipped').length, missing: items.filter((e) => e.status === 'missing').length, stale: items.filter((e) => e.status === 'stale').length, unknown: items.filter((e) => e.status === 'unknown').length, total: items.length });
    runAutomaticComponentDiagnostics({ kernel: this.kernel, draftId: plan.draftId, now: input.now });
    const projectedDiagnostics = new ComponentDiagnosticService(this.kernel).projectAdvisories(plan.draftId);
    const advisoryById = new Map([...projectedDiagnostics, ...(input.advisories ?? [])].map((entry) => [entry.advisoryId, entry]));
    const current = this.readCurrent(plan.draftId); const core = { schemaVersion: 'result-summary-revision-1' as const, summaryId: summaryEntityId(plan.draftId), parentRevision: current?.revision ?? null, draftId: plan.draftId, inputHeads: { profileRevision: profile.profileRevision, planRevision: plan.planRevision, coverageRevision: coverage?.revision ?? null }, entries, groups: REQUIREMENTS.map((requirement) => ({ requirement, counts: count(entries.filter((entry) => entry.requirement === requirement)) })), totals: count(entries), advisories: [...advisoryById.values()].map((entry) => ({ ...entry, blocking: false as const, userOwnsDecision: true as const })).sort((a, b) => compareUnicodeCodePoints(a.advisoryId, b.advisoryId)), technical: { consistencyChecksPassed: true as const, contentGateApplied: false as const, blocksContinue: false as const, blocksExport: false as const }, nextAction: 'continue-to-export' as const, createdAt: validTime(input.now) };
    const summary = parseResultSummaryRevision({ ...core, revision: workspaceHash(core) });
    commitRoleProductionRecord(this.kernel, { commandId: `result-summary-${summary.revision.slice(7, 39)}`, entityType: 'ResultSummaryRevision', entityId: summary.summaryId, scopeId: summary.draftId, payload: summary, now: input.now }); return summary;
  }
  readCurrent(draftId: string) { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ResultSummaryRevision', entityId: summaryEntityId(draftId), scopeId: draftId }); return record ? parseResultSummaryRevision(record.payload) : null; }
}

function currentRevisionCatalog(kernel: WorkspaceKernel, draftId: string) { const snapshot = kernel.read('production', roleProductionAggregateId('production', draftId)); const result = new Map<string, { entityType: string; entityId: string; revisionId: string; inputHeads: string[]; strategyTrace: string[]; issueCodes: string[] }>(); for (const ref of snapshot.index?.currentRecordHeads ?? []) { const payload = kernel.readRecord(ref).payload as Record<string, unknown>; const revisionId = typeof payload.revision === 'string' && /^sha256-[a-f0-9]{64}$/u.test(payload.revision) ? payload.revision : null; if (!revisionId) continue; const heads = payload.inputHeads && typeof payload.inputHeads === 'object' ? Object.values(payload.inputHeads as Record<string, unknown>).filter((value): value is string => typeof value === 'string' && /^sha256-[a-f0-9]{64}$/u.test(value)).sort(compareUnicodeCodePoints) : []; const strategy = Array.isArray(payload.strategyChain) ? payload.strategyChain.map((entry) => String((entry as Record<string, unknown>).strategyId ?? '')).filter(Boolean).sort(compareUnicodeCodePoints) : payload.kind ? [String(payload.kind)] : payload.outputKind ? [String(payload.outputKind)] : []; const issues = Array.isArray(payload.issueCodes) ? payload.issueCodes.map(String).sort(compareUnicodeCodePoints) : []; result.set(revisionId, { entityType: ref.entityType, entityId: ref.entityId, revisionId, inputHeads: [...new Set(heads)], strategyTrace: [...new Set(strategy)], issueCodes: [...new Set(issues)] }); } return result; }
function actionsFor(status: ResultSummaryRevision['entries'][number]['status'], lane: string, componentId: string) { const targetStage = lane === 'character' ? 'processing-components' as const : 'processing-special' as const; const actionId = status === 'available' ? 'review-or-continue' : status === 'failed' ? 'retry-or-skip' : status === 'skipped' ? 'restore-or-continue' : status === 'missing' ? 'produce-or-continue' : status === 'stale' ? 'return-to-source-or-continue' : 'inspect-current-head'; return [{ actionId, targetStage: status === 'unknown' ? 'result-summarizing' as const : targetStage, targetRef: `${lane}:${componentId}` }]; }
function reasonFor(status: string) { return ({ failed: 'RESULT_FAILED', skipped: 'RESULT_SKIPPED', missing: 'RESULT_MISSING', stale: 'RESULT_STALE', unknown: 'RESULT_CURRENT_HEAD_UNKNOWN' } as Record<string, string>)[status] ?? 'RESULT_STATUS_UNKNOWN'; }
function summaryEntityId(draftId: string) { return `result-summary-${workspaceHash(draftId).slice(7, 47)}`; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw resultSummaryError('RESULT_SUMMARY_TIME_INVALID'); return new Date(time).toISOString(); }
