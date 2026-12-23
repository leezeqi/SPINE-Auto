import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseComponentCoverageRevision, type ComponentCoverageRevision } from '../component-revisions/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parseSpecialPartRevision, specialPartError, type SpecialPartRevision } from './contracts.ts';
import { parseSpecialAssetArtifactRevision, type SpecialAssetArtifactRevision } from './artifact.ts';

type StrategyResult =
  | { outcome: 'available'; resultRevisionRef: string; evidenceRefs: string[]; stagedArtifact?: { revision: SpecialAssetArtifactRevision; bytes: Uint8Array } }
  | { outcome: 'failed'; errorCode: string; evidenceRefs: string[] };

type SpecialContext = {
  profile: TemplateProductionProfile;
  plan: ProductionPlan;
  rule: TemplateProductionProfile['specialPartRules']['rules'][number];
  component: TemplateProductionProfile['deliveryComponents'][number];
  task: ProductionPlan['tasks'][number];
  frames: TemplateProductionProfile['framePresets'];
  strategyClass: SpecialPartRevision['strategyClass'];
};

export class SpecialPartProductionService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  execute(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    ruleId: string;
    handler: (input: {
      componentId: string;
      ruleId: string;
      framePresetIds: string[];
      strategyClass: SpecialPartRevision['strategyClass'];
      step: SpecialPartRevision['strategyChain'][number];
    }) => StrategyResult;
    now?: string;
  }): { revision: SpecialPartRevision; coverage: ComponentCoverageRevision } {
    const context = this.context(input.profile, input.plan, input.ruleId);
    const attempts: SpecialPartRevision['attempts'] = [];
    let resultRevisionRef: string | null = null;
    let stagedArtifact: { revision: SpecialAssetArtifactRevision; bytes: Uint8Array } | null = null;
    for (const step of context.rule.strategyChain) {
      let result: StrategyResult;
      try {
        result = input.handler({
          componentId: context.component.componentId,
          ruleId: context.rule.ruleId,
          framePresetIds: context.rule.framePresetIds,
          strategyClass: context.strategyClass,
          step,
        });
      } catch (error) {
        result = { outcome: 'failed', errorCode: errorCode(error), evidenceRefs: [] };
      }
      if (result.outcome === 'available') {
        if (!/^sha256-[a-f0-9]{64}$/u.test(result.resultRevisionRef)) throw specialPartError('SPECIAL_PART_RESULT_REVISION_INVALID');
        resultRevisionRef = result.resultRevisionRef;
        if (result.stagedArtifact) {
          const artifact = parseSpecialAssetArtifactRevision(result.stagedArtifact.revision);
          if (artifact.revision !== resultRevisionRef || artifact.draftId !== context.plan.draftId || artifact.componentId !== context.component.componentId) throw specialPartError('SPECIAL_PART_STAGED_ARTIFACT_INVALID');
          stagedArtifact = { revision: artifact, bytes: result.stagedArtifact.bytes };
        }
        attempts.push({
          strategyId: step.strategyId,
          ordinal: step.ordinal,
          outcome: 'available',
          resultRevisionRef,
          errorCode: null,
          evidenceRefs: sorted(result.evidenceRefs),
        });
        break;
      }
      if (!result.errorCode) throw specialPartError('SPECIAL_PART_ATTEMPT_ERROR_REQUIRED');
      attempts.push({
        strategyId: step.strategyId,
        ordinal: step.ordinal,
        outcome: 'failed',
        resultRevisionRef: null,
        errorCode: result.errorCode,
        evidenceRefs: sorted(result.evidenceRefs),
      });
    }
    const status: SpecialPartRevision['status'] = resultRevisionRef
      ? 'available'
      : (context.component.requirement === 'expected' || context.component.requirement === 'conditional') ? 'needs-attention' : 'failed';
    return this.commitState(context, {
      attempts,
      status,
      resultRevisionRef,
      userOverride: { kind: 'none', userActionId: null, provenanceRefs: [] },
    }, input.now, stagedArtifact);
  }

  override(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    componentId: string;
    kind: 'import' | 'select' | 'edit';
    resultRevisionRef: string;
    userActionId: string;
    provenanceRefs: string[];
    stagedArtifact?: { revision: SpecialAssetArtifactRevision; bytes: Uint8Array };
    now?: string;
  }): { revision: SpecialPartRevision; coverage: ComponentCoverageRevision } {
    if (!input.userActionId || !/^sha256-[a-f0-9]{64}$/u.test(input.resultRevisionRef)) throw specialPartError('SPECIAL_PART_OVERRIDE_INVALID');
    const current = this.readCurrent(input.plan.draftId, input.componentId);
    if (!current) throw specialPartError('SPECIAL_PART_CURRENT_MISSING');
    const context = this.context(input.profile, input.plan, current.inputHeads.ruleId);
    if (context.component.componentId !== input.componentId) throw specialPartError('SPECIAL_PART_COMPONENT_MISMATCH');
    const stagedArtifact = input.stagedArtifact
      ? { revision: parseSpecialAssetArtifactRevision(input.stagedArtifact.revision), bytes: input.stagedArtifact.bytes }
      : null;
    if (stagedArtifact && (stagedArtifact.revision.revision !== input.resultRevisionRef || stagedArtifact.revision.draftId !== context.plan.draftId || stagedArtifact.revision.componentId !== input.componentId)) throw specialPartError('SPECIAL_PART_STAGED_ARTIFACT_INVALID');
    return this.commitState(context, {
      attempts: current.attempts,
      status: 'available',
      resultRevisionRef: input.resultRevisionRef,
      userOverride: { kind: input.kind, userActionId: input.userActionId, provenanceRefs: sorted(input.provenanceRefs) },
    }, input.now, stagedArtifact);
  }

  skip(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    componentId: string;
    userActionId: string;
    now?: string;
  }): { revision: SpecialPartRevision; coverage: ComponentCoverageRevision } {
    if (!input.userActionId) throw specialPartError('SPECIAL_PART_USER_ACTION_REQUIRED');
    const current = this.readCurrent(input.plan.draftId, input.componentId);
    if (!current) throw specialPartError('SPECIAL_PART_CURRENT_MISSING');
    const context = this.context(input.profile, input.plan, current.inputHeads.ruleId);
    return this.commitState(context, {
      attempts: current.attempts,
      status: 'skipped',
      resultRevisionRef: null,
      userOverride: { kind: 'skip', userActionId: input.userActionId, provenanceRefs: [`special-part:${current.revision}`] },
    }, input.now);
  }

  readCurrent(draftId: string, componentId: string): SpecialPartRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'SpecialPartRevision', entityId: specialEntityId(draftId, componentId), scopeId: draftId,
    });
    return record ? parseSpecialPartRevision(record.payload) : null;
  }

  private context(profileInput: TemplateProductionProfile, planInput: ProductionPlan, ruleId: string): SpecialContext {
    const profile = parseTemplateProductionProfile(profileInput);
    const plan = parseProductionPlan(planInput);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    readCurrentProductionPlanRecord(this.kernel, plan);
    if (
      !profileRecord || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile)
      || plan.profileRevision !== profile.profileRevision || plan.templateId !== profile.templateId
    ) {
      throw specialPartError('SPECIAL_PART_INPUT_HEAD_STALE');
    }
    const rule = profile.specialPartRules.rules.find((entry) => entry.ruleId === ruleId);
    if (!rule) throw specialPartError('SPECIAL_PART_RULE_UNKNOWN');
    const component = profile.deliveryComponents.find((entry) => entry.componentId === rule.componentId);
    const owner = plan.componentOwners.find((entry) => entry.componentId === rule.componentId);
    const task = owner ? plan.tasks.find((entry) => entry.task.taskId === owner.taskId) : null;
    if (
      !component || !task || task.task.kind !== 'special-part'
      || !task.targetComponentIds.includes(component.componentId)
      || canonicalJson(task.task.strategyChain) !== canonicalJson(rule.strategyChain)
    ) {
      throw specialPartError('SPECIAL_PART_PLAN_BINDING_INVALID');
    }
    const frames = rule.framePresetIds.map((framePresetId) => profile.framePresets.find((entry) => entry.framePresetId === framePresetId));
    if (frames.some((entry) => !entry)) throw specialPartError('SPECIAL_PART_FRAME_BINDING_INVALID');
    return {
      profile,
      plan,
      rule,
      component,
      task,
      frames: frames as TemplateProductionProfile['framePresets'],
      strategyClass: classify(component, frames as TemplateProductionProfile['framePresets']),
    };
  }

  private commitState(
    context: SpecialContext,
    state: Pick<SpecialPartRevision, 'attempts' | 'status' | 'resultRevisionRef' | 'userOverride'>,
    now?: string,
    stagedArtifact: { revision: SpecialAssetArtifactRevision; bytes: Uint8Array } | null = null,
  ): { revision: SpecialPartRevision; coverage: ComponentCoverageRevision } {
    const current = this.readCurrent(context.plan.draftId, context.component.componentId);
    const previousStatus = coverageStatus(current?.status ?? null);
    const currentStatus = coverageStatus(state.status);
    const core = {
      schemaVersion: 'special-part-revision-1' as const,
      specialPartId: specialEntityId(context.plan.draftId, context.component.componentId),
      parentRevision: current?.revision ?? null,
      draftId: context.plan.draftId,
      componentId: context.component.componentId,
      pixelOwnerId: context.component.pixelOwnerId,
      requirement: context.component.requirement,
      inputHeads: {
        profileRevision: context.profile.profileRevision,
        planRevision: context.plan.planRevision,
        taskId: context.task.task.taskId,
        ruleId: context.rule.ruleId,
      },
      frameBindings: context.frames.map((frame) => ({
        framePresetId: frame.framePresetId, renderHash: frame.renderHash, visibility: frame.visibility,
      })).sort((left, right) => compareUnicodeCodePoints(left.framePresetId, right.framePresetId)),
      strategyClass: context.strategyClass,
      componentPolicy: componentPolicy(context.profile, context.component),
      strategyChain: context.rule.strategyChain,
      attempts: state.attempts,
      status: state.status,
      resultRevisionRef: state.resultRevisionRef,
      userOverride: state.userOverride,
      coverageDelta: { previousStatus, currentStatus, blocksWorkflow: false as const },
      technical: { contentGateApplied: false as const, blocksProgress: false as const },
      createdAt: validTime(now),
    };
    const revision = parseSpecialPartRevision({ ...core, revision: workspaceHash(core) });
    if (current && sameSpecial(current, revision)) {
      const coverage = readCoverage(this.kernel, context.plan.draftId);
      if (!coverage) throw specialPartError('SPECIAL_PART_COVERAGE_MISSING');
      return { revision: current, coverage };
    }
    const coverage = buildCoverage(this.kernel, context.profile, revision, now);
    commitRoleProductionRecords(this.kernel, {
      commandId: `special-part-${revision.revision.slice(7, 39)}`,
      scopeId: revision.draftId,
      records: [
        ...(stagedArtifact ? [{ entityType: 'SpecialAssetArtifactRevision' as const, entityId: stagedArtifact.revision.artifactRevisionId, payload: stagedArtifact.revision }] : []),
        { entityType: 'SpecialPartRevision', entityId: revision.specialPartId, payload: revision },
        { entityType: 'ComponentCoverageRevision', entityId: coverage.coverageId, payload: coverage },
      ],
      artifacts: stagedArtifact ? [{ bytes: stagedArtifact.bytes, mediaType: 'image/png' }] : undefined,
      now,
    });
    return { revision, coverage };
  }
}

function buildCoverage(kernel: WorkspaceKernel, profile: TemplateProductionProfile, revision: SpecialPartRevision, now?: string): ComponentCoverageRevision {
  const current = readCoverage(kernel, revision.draftId);
  const byComponent = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry]));
  const entries = profile.deliveryComponents.map((component) => {
    if (component.componentId === revision.componentId) {
      return { componentId: component.componentId, requirement: component.requirement, status: coverageStatus(revision.status), revisionId: revision.revision };
    }
    return byComponent.get(component.componentId) ?? {
      componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null,
    };
  }).sort((left, right) => compareUnicodeCodePoints(left.componentId, right.componentId));
  const staleObjectRefs = revision.parentRevision ? [
    `export-snapshot:${revision.draftId}`,
    `result-summary:${revision.draftId}`,
    `special-summary:${revision.draftId}:${revision.componentId}`,
  ].sort(compareUnicodeCodePoints) : [];
  const core = {
    schemaVersion: 'component-coverage-revision-1' as const,
    coverageId: `component-coverage-${workspaceHash(revision.draftId).slice(7, 47)}`,
    parentRevision: current?.revision ?? null,
    draftId: revision.draftId,
    profileRevision: profile.profileRevision,
    triggerComponentRevision: revision.revision,
    entries,
    counts: {
      available: entries.filter((entry) => entry.status === 'available').length,
      failed: entries.filter((entry) => entry.status === 'failed').length,
      skipped: entries.filter((entry) => entry.status === 'skipped').length,
      missing: entries.filter((entry) => entry.status === 'missing').length,
      stale: entries.filter((entry) => entry.status === 'stale').length,
    },
    staleObjectRefs,
    createdAt: validTime(now),
  };
  return parseComponentCoverageRevision({ ...core, revision: workspaceHash(core) });
}

function readCoverage(kernel: WorkspaceKernel, draftId: string): ComponentCoverageRevision | null {
  const entityId = `component-coverage-${workspaceHash(draftId).slice(7, 47)}`;
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ComponentCoverageRevision', entityId, scopeId: draftId });
  return record ? parseComponentCoverageRevision(record.payload) : null;
}

function classify(component: TemplateProductionProfile['deliveryComponents'][number], frames: TemplateProductionProfile['framePresets']): SpecialPartRevision['strategyClass'] {
  if (frames.some((entry) => entry.visibility === 'source-fallback')) return 'source-fallback';
  if (frames.some((entry) => entry.visibility === 'isolated')) return 'runtime-isolation';
  if (component.occlusionPolicy.visibility === 'partial') return 'occlusion-specific';
  return 'pose-specific';
}

function componentPolicy(profile: TemplateProductionProfile, component: TemplateProductionProfile['deliveryComponents'][number]): SpecialPartRevision['componentPolicy'] {
  const mountCharacterLane = component.lane === 'character' && component.semanticTags.some((entry) => entry === 'mount' || entry.startsWith('mount-'));
  const dynamicMesh = component.semanticTags.some((entry) => entry === 'dynamic-mesh' || entry === 'mesh')
    || profile.weaponProfiles.some((entry) => entry.kind === 'mesh-deformed' && entry.componentIds.includes(component.componentId));
  return { lane: component.lane, mountCharacterLane, dynamicMesh, planarMaskAllowed: !dynamicMesh };
}

function coverageStatus(status: SpecialPartRevision['status'] | null): 'missing' | 'available' | 'failed' | 'skipped' {
  if (status === null) return 'missing';
  if (status === 'available') return 'available';
  if (status === 'skipped') return 'skipped';
  return 'failed';
}

function sorted(values: string[]): string[] {
  if (!Array.isArray(values) || values.some((entry) => !entry)) throw specialPartError('SPECIAL_PART_EVIDENCE_INVALID');
  return [...new Set(values)].sort(compareUnicodeCodePoints);
}

function errorCode(error: unknown): string {
  const value = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SPECIAL_STRATEGY_HANDLER_FAILED';
  return value.slice(0, 120) || 'SPECIAL_STRATEGY_HANDLER_FAILED';
}

function sameSpecial(a: SpecialPartRevision, b: SpecialPartRevision): boolean {
  const clean = (value: SpecialPartRevision) => {
    const { revision, parentRevision, createdAt, coverageDelta, ...rest } = value;
    return rest;
  };
  return canonicalJson(clean(a)) === canonicalJson(clean(b));
}

function specialEntityId(draftId: string, componentId: string): string {
  return `special-part-${workspaceHash([draftId, componentId]).slice(7, 47)}`;
}

function validTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw specialPartError('SPECIAL_PART_TIME_INVALID');
  return new Date(time).toISOString();
}
