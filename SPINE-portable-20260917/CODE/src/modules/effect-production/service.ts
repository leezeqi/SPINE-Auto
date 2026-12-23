import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseComponentCoverageRevision, type ComponentCoverageRevision } from '../component-revisions/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { effectError, parseEffectRevision, parseEffectSequenceManifest, type EffectRevision } from './contracts.ts';

export type EffectFrameInput = { sourceRef: string; sourceRevision: string; pngBytes: Uint8Array; durationMs: number };
type Context = { profile: TemplateProductionProfile; plan: ProductionPlan; rule: TemplateProductionProfile['effectRules'][number]; task: ProductionPlan['tasks'][number] | null };

export class EffectProductionService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  produce(input: { profile: TemplateProductionProfile; plan: ProductionPlan; effectId: string; frames: EffectFrameInput[]; decision?: { kind: 'automatic' | 'import' | 'replace'; userActionId: string | null; provenanceRefs: string[] }; now?: string }): { revision: EffectRevision; coverage: ComponentCoverageRevision | null } {
    const context = this.context(input.profile, input.plan, input.effectId);
    const current = this.readCurrent(context.plan.draftId, context.rule.effectId);
    const decision = input.decision ?? { kind: 'automatic' as const, userActionId: null, provenanceRefs: [] };
    if (decision.kind === 'automatic' ? decision.userActionId !== null : !decision.userActionId) throw effectError('EFFECT_DECISION_INPUT_INVALID');
    if (context.rule.outputKind === 'none') {
      if (input.frames.length || decision.kind !== 'automatic') throw effectError('EFFECT_NONE_INPUT_FORBIDDEN');
      return this.commit(context, current, { status: 'not-required', issueCodes: [], staticArtifact: null, sequenceManifest: null, manifestArtifact: null, sourceRevisions: [], frames: [], manifestBytes: null, decision: { kind: 'profile-none', userActionId: null, provenanceRefs: [] } }, input.now);
    }
    const issues = validateInputs(context.rule, input.frames);
    if (issues.length) return this.commit(context, current, { status: 'failed', issueCodes: issues, staticArtifact: null, sequenceManifest: null, manifestArtifact: null, sourceRevisions: [], frames: [], manifestBytes: null, decision }, input.now);
    const decoded = input.frames.map((frame) => decodeFrame(frame));
    const canvas = { width: decoded[0].width, height: decoded[0].height, alphaMode: 'straight' as const };
    const canvasIssues = decoded.some((entry) => entry.width !== canvas.width || entry.height !== canvas.height) ? ['EFFECT_CANVAS_MISMATCH'] : [];
    if (canvasIssues.length) return this.commit(context, current, { status: 'failed', issueCodes: canvasIssues, staticArtifact: null, sequenceManifest: null, manifestArtifact: null, sourceRevisions: [], frames: [], manifestBytes: null, decision }, input.now);
    const pointer = (frame: EffectFrameInput) => ({ artifactRef: `cas:${hashBytes(frame.pngBytes)}`, sha256: hashBytes(frame.pngBytes), mediaType: 'image/png', byteLength: frame.pngBytes.byteLength });
    if (context.rule.outputKind === 'static') return this.commit(context, current, { status: 'available', issueCodes: [], staticArtifact: pointer(input.frames[0]), sequenceManifest: null, manifestArtifact: null, sourceRevisions: input.frames.map((entry) => entry.sourceRevision), frames: input.frames, manifestBytes: null, decision }, input.now);
    const exclusions = new Map(context.rule.sequenceExclusions.map((entry) => [entry.ordinal, entry]));
    let sourceIndex = 0;
    const sequenceFrames = Array.from({ length: context.rule.orderedSourceRefs.length + context.rule.sequenceExclusions.length }, (_, ordinal) => {
      const exclusion = exclusions.get(ordinal);
      if (exclusion) return { ordinal, state: 'excluded' as const, sourceRef: exclusion.sourceRef, durationMs: 0 as const, reasonCode: exclusion.reasonCode };
      const frame = input.frames[sourceIndex]; const metadata = decoded[sourceIndex]; sourceIndex += 1;
      return { ordinal, state: 'available' as const, sourceRef: frame.sourceRef, durationMs: frame.durationMs, artifact: pointer(frame), rgbaHash: metadata.rgbaHash };
    });
    const manifest = parseEffectSequenceManifest({ schemaVersion: 'effect-sequence-manifest-1', runtimeFamilyRef: context.rule.runtimeFamilyRef, canvas, frames: sequenceFrames, playableFrameCount: input.frames.length, totalDurationMs: input.frames.reduce((sum, entry) => sum + entry.durationMs, 0) });
    const manifestBytes = new TextEncoder().encode(`${canonicalJson(manifest)}\n`);
    const manifestArtifact = { artifactRef: `cas:${hashBytes(manifestBytes)}`, sha256: hashBytes(manifestBytes), mediaType: 'application/json', byteLength: manifestBytes.byteLength };
    return this.commit(context, current, { status: 'available', issueCodes: [], staticArtifact: null, sequenceManifest: manifest, manifestArtifact, sourceRevisions: input.frames.map((entry) => entry.sourceRevision), frames: input.frames, manifestBytes, decision }, input.now);
  }

  skip(input: { profile: TemplateProductionProfile; plan: ProductionPlan; effectId: string; userActionId: string; now?: string }): { revision: EffectRevision; coverage: ComponentCoverageRevision | null } {
    if (!input.userActionId) throw effectError('EFFECT_USER_ACTION_REQUIRED');
    const context = this.context(input.profile, input.plan, input.effectId);
    if (context.rule.outputKind === 'none') throw effectError('EFFECT_NONE_SKIP_FORBIDDEN');
    const current = this.readCurrent(context.plan.draftId, context.rule.effectId);
    return this.commit(context, current, { status: 'skipped', issueCodes: [], staticArtifact: null, sequenceManifest: null, manifestArtifact: null, sourceRevisions: [], frames: [], manifestBytes: null, decision: { kind: 'skip', userActionId: input.userActionId, provenanceRefs: current ? [`effect:${current.revision}`] : [] } }, input.now);
  }

  readCurrent(draftId: string, effectId: string): EffectRevision | null { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'EffectRevision', entityId: entityId(draftId, effectId), scopeId: draftId }); return record ? parseEffectRevision(record.payload) : null; }
  listHistory(draftId: string, effectId: string): EffectRevision[] { const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId)); return (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'EffectRevision').map((entry) => parseEffectRevision(this.kernel.readRecord(entry).payload)).filter((entry) => entry.effectId === effectId).sort((a, b) => compareUnicodeCodePoints(a.createdAt, b.createdAt)); }

  private context(profileInput: TemplateProductionProfile, planInput: ProductionPlan, effectId: string): Context {
    const profile = parseTemplateProductionProfile(profileInput), plan = parseProductionPlan(planInput);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) });
    readCurrentProductionPlanRecord(this.kernel, plan);
    if (!profileRecord || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile) || plan.profileRevision !== profile.profileRevision || plan.templateId !== profile.templateId) throw effectError('EFFECT_INPUT_HEAD_STALE');
    const rule = profile.effectRules.find((entry) => entry.effectId === effectId); if (!rule) throw effectError('EFFECT_RULE_UNKNOWN');
    const ownerTaskIds = [...new Set(plan.componentOwners.filter((entry) => rule.componentIds.includes(entry.componentId)).map((entry) => entry.taskId))];
    const task = ownerTaskIds.length === 1 ? plan.tasks.find((entry) => entry.task.taskId === ownerTaskIds[0]) ?? null : null;
    if (rule.outputKind === 'none') { if (task || rule.componentIds.length) throw effectError('EFFECT_NONE_PLAN_BINDING_INVALID'); }
    else if (!task || task.task.kind !== 'effect' || canonicalJson(task.targetComponentIds) !== canonicalJson(rule.componentIds) || canonicalJson(task.task.strategyChain) !== canonicalJson(rule.strategyChain)) throw effectError('EFFECT_PLAN_BINDING_INVALID');
    return { profile, plan, rule, task };
  }

  private commit(context: Context, current: EffectRevision | null, state: { status: EffectRevision['status']; issueCodes: string[]; staticArtifact: EffectRevision['staticArtifact']; sequenceManifest: EffectRevision['sequenceManifest']; manifestArtifact: EffectRevision['manifestArtifact']; sourceRevisions: string[]; frames: EffectFrameInput[]; manifestBytes: Uint8Array | null; decision: EffectRevision['userDecision'] }, now?: string) {
    const staleObjectRefs = current ? [`effect-summary:${context.plan.draftId}:${context.rule.effectId}`, `export-snapshot:${context.plan.draftId}`, `result-summary:${context.plan.draftId}`].sort(compareUnicodeCodePoints) : [];
    const core = { schemaVersion: 'effect-revision-1' as const, effectRevisionId: entityId(context.plan.draftId, context.rule.effectId), parentRevision: current?.revision ?? null, draftId: context.plan.draftId, inputHeads: { profileRevision: context.profile.profileRevision, planRevision: context.plan.planRevision, taskId: context.task?.task.taskId ?? null }, effectId: context.rule.effectId, outputKind: context.rule.outputKind, componentIds: context.rule.componentIds, framePresetIds: context.rule.framePresetIds, runtimeFamilyRef: context.rule.runtimeFamilyRef, requirement: context.rule.requirement, status: state.status, issueCodes: [...new Set(state.issueCodes)].sort(compareUnicodeCodePoints), staticArtifact: state.staticArtifact, sequenceManifest: state.sequenceManifest, manifestArtifact: state.manifestArtifact, sourceRevisions: state.sourceRevisions, userDecision: { ...state.decision, provenanceRefs: [...new Set(state.decision.provenanceRefs)].sort(compareUnicodeCodePoints) }, coverage: { status: state.status, componentIds: context.rule.componentIds, blocksWorkflow: false as const }, replacement: { previousRevision: current?.revision ?? null, staleObjectRefs }, policy: { profileSourcesOnly: true as const, glowRegionAutoPromoted: false as const, contentGateApplied: false as const }, contentResponsibility: 'user' as const, createdAt: validTime(now) };
    const revision = parseEffectRevision({ ...core, revision: workspaceHash(core) });
    const coverage = context.rule.componentIds.length ? buildCoverage(this.kernel, context.profile, revision, now) : null;
    const records = [{ entityType: 'EffectRevision' as const, entityId: revision.effectRevisionId, payload: revision }, ...(coverage ? [{ entityType: 'ComponentCoverageRevision' as const, entityId: coverage.coverageId, payload: coverage }] : [])];
    const artifacts = state.frames.map((entry) => ({ bytes: entry.pngBytes, mediaType: 'image/png' })); if (state.manifestBytes) artifacts.push({ bytes: state.manifestBytes, mediaType: 'application/json' });
    commitRoleProductionRecords(this.kernel, { commandId: `effect-${revision.revision.slice(7, 39)}`, scopeId: revision.draftId, records, artifacts, now });
    return { revision, coverage };
  }
}

function validateInputs(rule: TemplateProductionProfile['effectRules'][number], frames: EffectFrameInput[]): string[] {
  if (!Array.isArray(frames)) return ['EFFECT_FRAME_LIST_INVALID'];
  const refs = frames.map((entry) => entry.sourceRef), issues: string[] = [];
  if (new Set(refs).size !== refs.length) issues.push('EFFECT_FRAME_DUPLICATE');
  if (frames.length > 1 && new Set(frames.map((entry) => hashBytes(entry.pngBytes))).size === 1) issues.push('EFFECT_FRAME_ARTIFACTS_ALL_IDENTICAL');
  if (frames.length > 1 && new Set(frames.map((entry) => entry.sourceRevision)).size !== frames.length) issues.push('EFFECT_SOURCE_REVISION_DUPLICATE');
  if (frames.length < rule.orderedSourceRefs.length) issues.push('EFFECT_FRAME_MISSING');
  if (frames.length > rule.orderedSourceRefs.length) issues.push('EFFECT_SOURCE_NOT_PROFILED');
  if (frames.length === rule.orderedSourceRefs.length && canonicalJson(refs) !== canonicalJson(rule.orderedSourceRefs)) issues.push('EFFECT_FRAME_ORDER_INVALID');
  if (frames.some((entry) => !/^sha256-[a-f0-9]{64}$/u.test(entry.sourceRevision) || !Number.isSafeInteger(entry.durationMs) || entry.durationMs < 1)) issues.push('EFFECT_FRAME_METADATA_INVALID');
  return [...new Set(issues)].sort(compareUnicodeCodePoints);
}
function decodeFrame(frame: EffectFrameInput) { try { return decodeStrictRgbaPng(frame.pngBytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true }); } catch { throw effectError('EFFECT_FRAME_PNG_INVALID'); } }
function buildCoverage(kernel: WorkspaceKernel, profile: TemplateProductionProfile, revision: EffectRevision, now?: string): ComponentCoverageRevision { const entity = `component-coverage-${workspaceHash(revision.draftId).slice(7, 47)}`; const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ComponentCoverageRevision', entityId: entity, scopeId: revision.draftId }); const current = record ? parseComponentCoverageRevision(record.payload) : null; const existing = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry])); const status = revision.status === 'not-required' ? 'missing' : revision.status; const entries = profile.deliveryComponents.map((component) => revision.componentIds.includes(component.componentId) ? { componentId: component.componentId, requirement: component.requirement, status, revisionId: revision.revision } : existing.get(component.componentId) ?? { componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null }).sort((a, b) => compareUnicodeCodePoints(a.componentId, b.componentId)); const core = { schemaVersion: 'component-coverage-revision-1' as const, coverageId: entity, parentRevision: current?.revision ?? null, draftId: revision.draftId, profileRevision: profile.profileRevision, triggerComponentRevision: revision.revision, entries, counts: { available: entries.filter((e) => e.status === 'available').length, failed: entries.filter((e) => e.status === 'failed').length, skipped: entries.filter((e) => e.status === 'skipped').length, missing: entries.filter((e) => e.status === 'missing').length, stale: entries.filter((e) => e.status === 'stale').length }, staleObjectRefs: revision.replacement.staleObjectRefs, createdAt: validTime(now) }; return parseComponentCoverageRevision({ ...core, revision: workspaceHash(core) }); }
function entityId(draftId: string, effectId: string) { return `effect-${workspaceHash([draftId, effectId]).slice(7, 47)}`; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw effectError('EFFECT_TIME_INVALID'); return new Date(time).toISOString(); }
