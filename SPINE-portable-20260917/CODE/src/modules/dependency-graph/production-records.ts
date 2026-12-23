import { workspaceHash, type WorkspaceRecordRef } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { buildDependencyGraph, propagateStale } from './graph.ts';
import type { DependencyEdgeV1, DependencyEntityType, DependencyGraphSnapshotV1, DependencyHeadChangeV1, DependencyNodeV1, DependencyRelation, StalePropagationResultV1 } from './contracts.ts';

type Stored = { node: DependencyNodeV1; ref: WorkspaceRecordRef | null; payload: Record<string, any>; inputs?: Input[] };
type Input = { entityType: string; revision: string; relation: DependencyRelation };
type UnresolvedInput = { nodeId: string; entityType: string; revision: string; reason: 'missing' | 'ambiguous' | 'mismatch' };
export type ProductionDependencyState = {
  graph: DependencyGraphSnapshotV1;
  stale: StalePropagationResultV1;
  unresolvedInputs: UnresolvedInput[];
  records: Array<{ nodeId: string; recordRef: WorkspaceRecordRef }>;
};
const REVISION_FIELDS: Record<string, string> = {
  TemplateProductionProfile: 'profileRevision', ProductionPlan: 'planRevision', CharacterIdentityMaster: 'revision', StyleLock: 'revision',
  ProviderSelectionSnapshot: 'selectionRevision',
  ImageExecutionRequest: 'requestRevision', ImageOutputReceipt: 'receiptRevision', ImageTaskResult: 'resultRevision', ProductionImage: 'revision',
  ImageLifecycleRevision: 'revision', ArtifactRetirementPlan: 'revision', ArtifactRetirementReceipt: 'revision',
  NormalizedProductionImage: 'revision', MaskRevision: 'revision', ComponentDetectionRevision: 'revision',
  SpatialRegistrationRevision: 'revision', ComponentMaskRevision: 'revision', ManualMaskEditDraft: 'revision', ComponentCropRevision: 'revision',
  PublishedComponentRevision: 'revision', ComponentRevision: 'revision', ComponentCoverageRevision: 'revision',
  ResultSummaryRevision: 'revision', RoleProductionExportSnapshot: 'revision',
  SpecialPartRevision: 'revision', SpecialAssetArtifactRevision: 'revision', WeaponRevision: 'revision',
  WeaponSegmentRevision: 'revision', WeaponDecisionRevision: 'revision', EffectRevision: 'revision',
  TemplateFrameCaptureRevision: 'revision', ProjectFrameCaptureRevision: 'revision',
  ComponentStructureIdentity: 'revision',
  GenerationFrameReferences: 'revision',
};
const RESULT_TYPES = ['PublishedComponentRevision', 'SpecialPartRevision', 'WeaponRevision', 'WeaponDecisionRevision', 'EffectRevision'];
const SOURCE_TYPES = ['TemplateFrameCaptureRevision', 'ProjectFrameCaptureRevision', 'ProductionImage', 'NormalizedProductionImage', 'ComponentMaskRevision', 'PublishedComponentRevision', 'SpecialAssetArtifactRevision'];

// A read projection over existing records, not a second revision store. Each edge
// below names a contract field. Parent/history links are deliberately not inputs:
// replacing a mask must not invalidate the replacement through its own parent.
export function readProductionDependencyState(kernel: WorkspaceKernel, scope: { draftId: string; templateId: string }): ProductionDependencyState {
  const production = kernel.read('production', roleProductionAggregateId('production', scope.draftId));
  const key = `${scope.draftId}\0${scope.templateId}`;
  const snapshots = [production,
    kernel.read('template', roleProductionAggregateId('template', templateProductionProfileScopeId(scope.templateId))),
    kernel.read('delivery', roleProductionAggregateId('delivery', scope.draftId)),
  ];
  const root = workspaceHash(snapshots.map((snapshot) => snapshot.current.workspaceRootSha256));
  const cached = cache.get(kernel)?.get(key);
  if (cached?.root === root) return cached.state;
  const records = new Map<string, Stored>();
  for (const snapshot of snapshots) {
    const heads = new Map((snapshot.index?.currentRecordHeads ?? []).map((ref) => [`${ref.entityType}\0${ref.entityId}`, ref]));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      // Selection/pin revisions are not mask inputs. Derive only the immutable
      // requirement input revision from existing selection history.
      const requirementInput = ref.entityType === 'ComponentRequirementSelection';
      const field = requirementInput ? 'inputRevision' : REVISION_FIELDS[ref.entityType], head = heads.get(`${ref.entityType}\0${ref.entityId}`);
      if (!field || !head) continue;
      const payload = kernel.readRecord(ref).payload;
      const revision = payload[field];
      if (typeof revision !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(revision)) continue;
      const objectRef = `${ref.entityType}:${workspaceHash([snapshot.index!.owner, snapshot.index!.aggregateId, ref.entityId]).slice(7)}`;
      const nodeId = workspaceHash({ objectRef, revision });
      const current = head.revisionId === ref.revisionId;
      const previous = records.get(nodeId);
      if (!previous || current) records.set(nodeId, { node: { nodeId, objectRef, revisionId: revision, entityType: requirementInput ? 'ComponentRequirementInput' : ref.entityType as DependencyEntityType, current: current || previous?.node.current || false }, ref, payload });
    }
  }
  const generationByPlanTask = materializeGenerationTaskInputs(kernel, production, records, scope.draftId);
  const byRevision = new Map<string, Stored[]>();
  for (const entry of records.values()) {
    const key = `${entry.node.entityType}\0${entry.node.revisionId}`;
    byRevision.set(key, [...(byRevision.get(key) ?? []), entry]);
  }
  const edges = new Map<string, DependencyEdgeV1>();
  const unresolvedInputs: UnresolvedInput[] = [];
  for (const entry of records.values()) {
    for (const input of recordInputs(entry)) {
      const types = input.entityType === 'ComponentResult' ? RESULT_TYPES : input.entityType === 'SourceRevision' ? SOURCE_TYPES : [input.entityType];
      const matches = types.flatMap((type) => byRevision.get(`${type}\0${input.revision}`) ?? []);
      if (matches.length !== 1) { unresolvedInputs.push({ nodeId: entry.node.nodeId, entityType: input.entityType, revision: input.revision, reason: matches.length ? 'ambiguous' : 'missing' }); continue; }
      const from = matches[0].node;
      const edge = { fromNodeId: from.nodeId, toNodeId: entry.node.nodeId, relation: input.relation };
      const edgeId = workspaceHash(edge);
      edges.set(edgeId, { ...edge, edgeId });
    }
  }
  for (const entry of records.values()) {
    if (entry.node.entityType !== 'ImageExecutionRequest') continue;
    const generationNodeId = generationByPlanTask.get(`${entry.payload.planRevision}\0${entry.payload.taskId}`);
    const generation = generationNodeId ? records.get(generationNodeId) : null;
    if (!generation) {
      unresolvedInputs.push({ nodeId: entry.node.nodeId, entityType: 'GenerationTaskInput', revision: entry.payload.planRevision, reason: 'missing' });
      continue;
    }
    const references = byRevision.get(`GenerationFrameReferences\0${generation.payload.generationReferencesRevision}`) ?? [];
    if (!requestMatchesGenerationInput(entry.payload, generation.payload, references.length === 1 ? references[0].payload : null)) {
      unresolvedInputs.push({ nodeId: entry.node.nodeId, entityType: 'GenerationTaskInput', revision: generation.node.revisionId, reason: 'mismatch' });
      continue;
    }
    const edge = { fromNodeId: generation.node.nodeId, toNodeId: entry.node.nodeId, relation: 'plan-input' as const };
    const edgeId = workspaceHash(edge);
    edges.set(edgeId, { ...edge, edgeId });
  }
  const graph = buildDependencyGraph([...records.values()].map((entry) => entry.node), [...edges.values()]);
  const heads = new Map(graph.nodes.filter((node) => node.current).map((node) => [node.objectRef, node]));
  const changes: DependencyHeadChangeV1[] = graph.nodes.filter((node) => !node.current).map((node) => ({ objectRef: node.objectRef, fromRevisionId: node.revisionId, toRevisionId: heads.get(node.objectRef)!.revisionId, changeKind: 'record-head' }));
  const state = { graph, stale: propagateStale(graph, changes, true), unresolvedInputs: unresolvedInputs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en')), records: [...records.values()].filter((entry): entry is Stored & { ref: WorkspaceRecordRef } => entry.ref !== null).map(({ node, ref }) => ({ nodeId: node.nodeId, recordRef: ref })).sort((a, b) => a.nodeId.localeCompare(b.nodeId, 'en')) };
  freezeState(state);
  let entries = cache.get(kernel); if (!entries) { entries = new Map(); cache.set(kernel, entries); }
  entries.set(key, { root, state });
  return state;
}

function materializeGenerationTaskInputs(
  kernel: WorkspaceKernel,
  production: ReturnType<WorkspaceKernel['read']>,
  records: Map<string, Stored>,
  draftId: string,
): Map<string, string> {
  const draftRef = production.index?.currentRecordHeads.find((ref) => ref.entityType === 'ProductionDraft' && ref.entityId === draftId);
  const activePlanRecordRevision = draftRef ? kernel.readRecord(draftRef).payload.planHead?.revisionId ?? null : null;
  const planTasks = new Map<string, string>();
  const objectRefs = new Set<string>();
  const currentObjectRefs = new Set<string>();
  const plans = [...records.values()].filter((entry) => entry.node.entityType === 'ProductionPlan' && entry.ref !== null);
  for (const planRecord of plans) {
    const plan = planRecord.payload;
    if (!Array.isArray(plan.frameInputs)) continue;
    const active = planRecord.ref!.revisionId === activePlanRecordRevision;
    for (const planned of plan.tasks ?? []) {
      if (planned?.task?.kind !== 'image-generation' || !planned.imageTaskSpec) continue;
      const framePresetIds = (planned.task.inputRefs ?? []).filter((value: unknown): value is string => typeof value === 'string' && value.startsWith('frame-color-alpha:')).map((value: string) => value.slice('frame-color-alpha:'.length));
      const weapon = planned.imageTaskSpec.outputScope?.kind === 'full-weapon' ? plan.weaponImageInputs?.find((entry: Record<string, any>) => entry.revision === planned.imageTaskSpec.outputScope.referenceRevision) : null;
      if (!weapon && framePresetIds.length !== 1) continue;
      const frame = plan.frameInputs.find((entry: Record<string, any>) => entry.framePresetId === framePresetIds[0]);
      if (!weapon && (!frame?.capture?.revision || !frame.capture.ownerKind)) continue;
      const generationContext = plan.generationContext ?? { execution: planned.imageTaskSpec.execution, providerSelectionRevision: null };
      const objectRef = `GenerationTaskInput:${workspaceHash([draftId, planned.task.scope.nodeSemanticKey]).slice(7)}`;
      const core = {
        schemaVersion: 'generation-task-input-1',
        algorithmVersion: 'generation-task-input-dependency-1',
        draftId,
        nodeSemanticKey: planned.task.scope.nodeSemanticKey,
        profileRevision: plan.profileRevision,
        identityRevision: plan.identityRevision,
        styleLockRevision: plan.styleLockRevision ?? null,
        ...(weapon ? { weaponImageInput: weapon } : { framePresetId: frame.framePresetId, frameCaptureRevision: frame.capture.revision, ...(frame.generationReferences ? { generationReferencesRevision: frame.generationReferences.revision } : {}) }),
        generationBackground: plan.generationBackground ?? 'auto',
        generationContext,
        task: {
          kind: planned.task.kind,
          inputRefs: planned.task.inputRefs,
          outputRefs: planned.task.outputRefs,
          capability: planned.task.capability,
          feeClass: planned.task.feeClass,
          strategyChain: planned.task.strategyChain,
          fallback: planned.task.fallback,
          status: planned.task.status,
          targetComponentIds: planned.targetComponentIds,
          requirementIds: planned.requirementIds ?? [],
          identityDependent: planned.identityDependent,
          imageTaskSpec: planned.imageTaskSpec,
          promptOverlay: planned.promptOverlay,
          failurePolicy: planned.failurePolicy,
        },
      };
      const revisionId = workspaceHash(core);
      const nodeId = workspaceHash({ objectRef, revision: revisionId });
      const inputs: Input[] = [
        { entityType: 'TemplateProductionProfile', revision: plan.profileRevision, relation: 'profile-input' },
        ...(plan.identityRevision ? [{ entityType: 'CharacterIdentityMaster', revision: plan.identityRevision, relation: 'identity-input' as const }] : []),
        ...(plan.styleLockRevision ? [{ entityType: 'StyleLock', revision: plan.styleLockRevision, relation: 'plan-input' as const }] : []),
        ...(!weapon ? [{ entityType: frame.capture.ownerKind === 'template' ? 'TemplateFrameCaptureRevision' : 'ProjectFrameCaptureRevision', revision: frame.capture.revision, relation: 'image-input' as const }] : []),
        ...(!weapon && frame.generationReferences ? [{ entityType: 'GenerationFrameReferences', revision: frame.generationReferences.revision, relation: 'image-input' as const }] : []),
        ...(generationContext.providerSelectionRevision ? [{ entityType: 'ProviderSelectionSnapshot', revision: generationContext.providerSelectionRevision, relation: 'provider-input' as const }] : []),
      ];
      const previous = records.get(nodeId);
      records.set(nodeId, { node: { nodeId, objectRef, revisionId, entityType: 'GenerationTaskInput', current: active || previous?.node.current || false }, ref: null, payload: core, inputs });
      planTasks.set(`${plan.planRevision}\0${planned.task.taskId}`, nodeId);
      objectRefs.add(objectRef);
      if (active) currentObjectRefs.add(objectRef);
    }
  }
  for (const objectRef of objectRefs) {
    if (currentObjectRefs.has(objectRef)) continue;
    const revisionId = workspaceHash({ schemaVersion: 'generation-task-input-absent-1', objectRef, activePlanRecordRevision });
    const nodeId = workspaceHash({ objectRef, revision: revisionId });
    records.set(nodeId, { node: { nodeId, objectRef, revisionId, entityType: 'GenerationTaskInput', current: true }, ref: null, payload: { schemaVersion: 'generation-task-input-absent-1' }, inputs: [] });
  }
  return planTasks;
}

function requestMatchesGenerationInput(request: Record<string, any>, generation: Record<string, any>, references: Record<string, any> | null): boolean {
  const spec = generation.task?.imageTaskSpec;
  if (request.source !== 'local-import' && (generation.generationReferencesRevision || generation.weaponImageInput)) {
    const weapon = generation.weaponImageInput;
    const artifact = weapon?.referenceArtifact ?? references?.character.artifact;
    const revision = weapon?.revision ?? references?.revision;
    const roles = weapon ? ['weapon-structure', 'weapon-structure-style'] : ['pose-structure', 'pose-structure-style'];
    const binding = request.referenceBindings?.find((entry: Record<string, any>) => roles.includes(entry.role));
    if (!artifact || request.schemaVersion !== 'image-execution-request-2' || !binding
      || binding.sha256 !== artifact.sha256 || binding.artifactRef !== artifact.artifactRef || binding.sourceRevision !== revision
      || !request.referenceArtifactRefs?.includes(artifact.artifactRef)) return false;
  }
  return Boolean(spec)
    && request.source === generation.generationContext.execution
    && request.selectionRevision === generation.generationContext.providerSelectionRevision
    && request.imageTaskSpecHash === workspaceHash(spec)
    && request.operation === (request.source === 'local-import' ? null : spec.operation)
    && request.size === spec.size
    && request.outputFormat === spec.outputFormat;
}

const cache = new WeakMap<WorkspaceKernel, Map<string, { root: string; state: ProductionDependencyState }>>();

function freezeState(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeState(child);
  Object.freeze(value);
}

export function isProductionRecordStale(kernel: WorkspaceKernel, scope: { draftId: string; templateId: string }, entityType: string, revision: string): boolean {
  return readProductionDependencyState(kernel, scope).stale.stale.some((entry) => entry.entityType === entityType && entry.revisionId === revision);
}

function recordInputs({ node, payload: p, inputs: explicitInputs }: Stored): Input[] {
  if (explicitInputs) return explicitInputs;
  const inputs: Input[] = [];
  const add = (entityType: string, revision: unknown, relation: DependencyRelation = 'task-output') => { if (typeof revision === 'string' && /^sha256-[a-f0-9]{64}$/u.test(revision)) inputs.push({ entityType, revision, relation }); };
  const profile = (revision: unknown) => add('TemplateProductionProfile', revision);
  switch (node.entityType) {
    case 'ProductionPlan':
      profile(p.profileRevision); add('CharacterIdentityMaster', p.identityRevision);
      for (const entry of p.requirementInputs ?? []) add('ComponentStructureIdentity', entry.inputPins?.componentStructureRevision, 'component-input');
      break;
    case 'ComponentStructureIdentity': profile(p.profileRevision); break;
    case 'GenerationFrameReferences': profile(p.profileRevision); add('SourceRevision', p.sourceCaptureRevision, 'image-input'); break;
    case 'ComponentRequirementInput': add('ComponentStructureIdentity', p.inputPins?.componentStructureRevision, 'component-input'); break;
    // Whole-frame generation inputs will be connected separately by exact task
    // responsibility; a global Plan edge would invalidate unrelated frame images.
    case 'ImageOutputReceipt': add('ImageExecutionRequest', p.requestRevision); add('ImageOutputReceipt', p.parentRevision, 'image-input'); break;
    case 'ArtifactRetirementReceipt': add('ArtifactRetirementPlan', p.planRevision, 'plan-input'); break;
    case 'ImageTaskResult': add('ImageExecutionRequest', p.requestRevision); for (const ref of p.outputReceiptRefs ?? []) add('ImageOutputReceipt', ref.receiptRevision, 'image-input'); break;
    case 'ProductionImage': add('ImageTaskResult', p.resultRevision); break;
    case 'NormalizedProductionImage': add('ProductionImage', p.inputHead.productionImageRevision); break;
    case 'MaskRevision': add('NormalizedProductionImage', p.inputHead.normalizedImageRevision); break;
    case 'ComponentDetectionRevision': profile(p.inputHeads.profileRevision); add('NormalizedProductionImage', p.inputHeads.normalizedImageRevision); add('MaskRevision', p.inputHeads.maskRevision); break;
    case 'SpatialRegistrationRevision': profile(p.inputHeads.profileRevision); add('ComponentDetectionRevision', p.inputHeads.detectionRevision); break;
    case 'ManualMaskEditDraft': add('NormalizedProductionImage', p.normalizedImageRevision, 'image-input'); add('ComponentRequirementInput', p.requirementInputRevision, 'component-input'); break;
    case 'ComponentMaskRevision': profile(p.inputHeads.profileRevision); add('ComponentDetectionRevision', p.inputHeads.detectionRevision); add('MaskRevision', p.inputHeads.foregroundMaskRevision); add('SpatialRegistrationRevision', p.inputHeads.registrationRevision); add('NormalizedProductionImage', p.manualSource?.normalizedImageRevision); add('ComponentRequirementInput', p.manualSource?.requirementInputRevision); add('ManualMaskEditDraft', p.editHistory?.schemaVersion === 'mask-snapshots-1' ? p.editHistory.draftRevision : null, 'mask-input'); break;
    case 'ComponentCropRevision': profile(p.inputHeads.profileRevision); add('NormalizedProductionImage', p.inputHeads.normalizedImageRevision); add('ComponentMaskRevision', p.inputHeads.componentMaskRevision); break;
    case 'PublishedComponentRevision': profile(p.sourceHeads.profileRevision); add('NormalizedProductionImage', p.sourceHeads.normalizedImageRevision); add('ComponentMaskRevision', p.sourceHeads.componentMaskRevision); add('ComponentCropRevision', p.sourceHeads.cropRevision); break;
    case 'ComponentRevision':
      if (p.requirementBinding) add('PublishedComponentRevision', p.requirementBinding.publishedRevision, 'artifact-source');
      for (const ref of p.dependencies ?? []) if (REVISION_FIELDS[ref.entityType]) add(ref.entityType, ref.revisionId);
      break;
    case 'ComponentCoverageRevision':
      profile(p.profileRevision);
      for (const entry of p.entries) add('ComponentResult', entry.revisionId, entry.status === 'stale' ? 'observed-input' : 'task-output');
      break;
    case 'ResultSummaryRevision':
      profile(p.inputHeads.profileRevision); add('ProductionPlan', p.inputHeads.planRevision); add('ComponentCoverageRevision', p.inputHeads.coverageRevision, 'observed-input');
      for (const entry of p.entries) if (entry.current.entityType) add(entry.current.entityType, entry.current.revisionId, entry.status === 'stale' ? 'observed-input' : 'task-output');
      break;
    case 'RoleProductionExportSnapshot':
      profile(p.inputHeads.profileRevision); add('ProductionPlan', p.inputHeads.planRevision); add('ComponentCoverageRevision', p.inputHeads.coverageRevision, 'observed-input'); add('ResultSummaryRevision', p.inputHeads.summaryRevision);
      for (const entry of p.results) if (entry.entityType) add(entry.entityType, entry.revisionId, entry.status === 'stale' ? 'observed-input' : 'task-output');
      break;
    case 'SpecialPartRevision': profile(p.inputHeads.profileRevision); add('SourceRevision', p.resultRevisionRef); break;
    case 'SpecialAssetArtifactRevision': profile(p.inputHeads.profileRevision); if (p.sourceKind !== 'user-import') add('SourceRevision', p.inputHeads.sourceRevision); break;
    case 'WeaponRevision':
      profile(p.inputHeads.profileRevision); add('CharacterIdentityMaster', p.inputHeads.identityRevision);
      for (const revision of p.segmentRevisionIds) add('WeaponSegmentRevision', revision);
      break;
    case 'WeaponSegmentRevision': add('SpatialRegistrationRevision', p.registrationRevision); add('SourceRevision', p.sourceRevision); break;
    case 'WeaponDecisionRevision': profile(p.inputHeads.profileRevision); break;
    case 'EffectRevision':
      profile(p.inputHeads.profileRevision);
      if (!['import', 'replace'].includes(p.userDecision.kind)) for (const revision of p.sourceRevisions) add('SourceRevision', revision);
      break;
  }
  return [...new Map(inputs.map((input) => [`${input.entityType}\0${input.revision}\0${input.relation}`, input])).values()];
}
