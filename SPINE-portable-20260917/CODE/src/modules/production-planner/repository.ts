import { canonicalJson } from '../contracts/canonical.ts';
import { parseDeliveryScopeOverlay, parseProductionDraft } from '../role-production/contracts/production.ts';
import { productionPlanEntityId, projectFrameSelectionEntityId } from '../role-production/identifiers.ts';
import { createWorkspaceRecord, recordRef } from '../workspace-records/records.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import type { WorkspaceRecordV2 } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parseProductionPlan, type ProductionPlan } from './contracts.ts';
import { parseComponentRequirementSelection, requirementSelectionId, type ComponentRequirementSelection } from '../component-revisions/requirement-selection-contracts.ts';
import { assertWorkflowTransition } from '../role-production/contracts/transitions.ts';
import { parseFeeBatch, parseGenerationPreflightRecord, parseProviderSelectionSnapshot, type FeeBatch, type GenerationPreflightRecord, type ProviderSelectionSnapshot } from '../generation-preflight/contracts.ts';
import { createFeeBatch, runGenerationPreflight } from '../generation-preflight/service.ts';
import { parseStyleLock, styleLockId } from '../style-lock/contracts.ts';
import { parseProjectFrameSelectionRevisionV1 } from '../frame-capture/persistenceContracts.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';
import { parseTemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { validateWeaponImageInputs } from './weapon-image-inputs.ts';

type PlanGenerationRecords = { selection: ProviderSelectionSnapshot | null; preflight: GenerationPreflightRecord; feeBatch: FeeBatch | null };

export class ProductionPlanRepository {
  private readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  commit(commandId: string, planValue: ProductionPlan, now?: string, requirementSelections: ComponentRequirementSelection[] = [], generation?: PlanGenerationRecords, artifacts: Array<{ bytes: Uint8Array; mediaType: string }> = []) {
    const plan = parseProductionPlan(planValue);
    const draftRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: plan.draftId, scopeId: plan.draftId });
    if (!draftRecord) throw planRepositoryError('PLAN_DRAFT_NOT_FOUND');
    const draft = parseProductionDraft(draftRecord.payload);
    if (draft.identityMasterHead === null || draft.status === 'cancelled') throw planRepositoryError('PLAN_DRAFT_STAGE_INVALID');
    if (!['identity-resolved', 'plan-ready'].includes(draft.currentStage)) assertWorkflowTransition('WFT-12', draft.currentStage, 'plan-ready');
    if (plan.projectId !== draft.draftId) throw planRepositoryError('PLAN_PROJECT_SCOPE_MISMATCH');
    const master = readCurrentRoleProductionRecord(this.kernel, { entityType: 'CharacterIdentityMaster', entityId: draft.identityMasterHead.entityId, scopeId: draft.draftId });
    if (draft.profileRevision !== plan.profileRevision || draft.templateId !== plan.templateId || !master || master.revisionId !== draft.identityMasterHead.revisionId || master.payload.revision !== plan.identityRevision) throw planRepositoryError('PLAN_INPUT_HEAD_STALE');
    const styleRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'StyleLock', entityId: styleLockId(plan.draftId), scopeId: plan.draftId });
    const style = styleRecord ? parseStyleLock(styleRecord.payload) : null;
    if ((plan.styleLockRevision ?? null) !== (style?.revision ?? null) || (style && (style.draftId !== plan.draftId || style.profileRevision !== plan.profileRevision))) throw planRepositoryError('PLAN_STYLE_HEAD_STALE');
    const frameRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProjectFrameSelectionRevision', entityId: projectFrameSelectionEntityId(plan.draftId), scopeId: plan.draftId });
    const frame = frameRecord ? parseProjectFrameSelectionRevisionV1(frameRecord.payload) : null;
    if ((plan.frameSelectionRevision ?? null) !== (frame?.revision ?? null)
      || (frame && (frame.draftId !== plan.draftId || frame.projectId !== plan.projectId || frame.profileRevision !== plan.profileRevision))
      || (plan.frameInputs && (!frame || canonicalJson(plan.frameInputs.map((entry) => ({ framePresetId: entry.framePresetId, captureRevision: entry.capture.revision }))) !== canonicalJson(frame.entries.map(({ framePresetId, captureRevision }) => ({ framePresetId, captureRevision })))))) throw planRepositoryError('PLAN_FRAME_HEAD_STALE');
    const overlayRecord = draft.overlayHead ? readCurrentRoleProductionRecord(this.kernel, { entityType: 'DeliveryScopeOverlay', entityId: draft.overlayHead.entityId, scopeId: draft.draftId }) : null;
    const overlay = overlayRecord ? parseDeliveryScopeOverlay(overlayRecord.payload) : null;
    if ((plan.overlayRevision ?? null) !== (overlay?.overlayRevision ?? null) || (draft.overlayHead && (!overlayRecord || overlayRecord.revisionId !== draft.overlayHead.revisionId))) throw planRepositoryError('PLAN_OVERLAY_HEAD_STALE');
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', plan.draftId));
    if (plan.weaponImageInputs?.length) {
      const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(plan.templateId), scopeId: templateProductionProfileScopeId(plan.templateId) });
      if (!profileRecord) throw planRepositoryError('PLAN_WEAPON_PROFILE_MISSING');
      validateWeaponImageInputs(plan, parseTemplateProductionProfile(profileRecord.payload));
      for (const input of plan.weaponImageInputs) {
        const supplied = artifacts.find((entry) => hashBytes(entry.bytes) === input.referenceArtifact.sha256);
        const bytes = supplied?.bytes ?? this.kernel.readPinnedArtifact(input.referenceArtifact);
        if (bytes.byteLength !== input.referenceArtifact.byteLength || (supplied && supplied.mediaType !== input.referenceArtifact.mediaType)) throw planRepositoryError('PLAN_WEAPON_REFERENCE_INVALID');
      }
    }
    if (requirementSelections.length && plan.schemaVersion !== 'production-plan-4') throw planRepositoryError('PLAN_REQUIREMENT_SCHEMA_REQUIRED');
    const selections = requirementSelections.map((entry) => parseComponentRequirementSelection(entry));
    if (new Set(selections.map((entry) => entry.selectionId)).size !== selections.length) throw planRepositoryError('PLAN_REQUIREMENT_SELECTION_DUPLICATE');
    for (const selection of selections) {
      const head = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'ComponentRequirementSelection' && entry.entityId === selection.selectionId);
      const previous = head ? parseComponentRequirementSelection(this.kernel.readRecord(head).payload) : null;
      if (selection.draftId !== plan.draftId || !previous || previous.revision !== selection.parentRevision || selection.pinnedRevision !== previous.pinnedRevision || !plan.requirementInputs!.some((entry) => entry.inputRevision === selection.inputRevision)) throw planRepositoryError('PLAN_REQUIREMENT_SELECTION_STALE');
    }
    for (const input of plan.requirementInputs ?? []) {
      const entityId = requirementSelectionId(plan.draftId, input.requirement.requirementId);
      const head = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'ComponentRequirementSelection' && entry.entityId === entityId);
      const selection = selections.find((entry) => entry.selectionId === entityId) ?? (head ? parseComponentRequirementSelection(this.kernel.readRecord(head).payload) : null);
      if (!selection || canonicalJson({ requirement: selection.requirement, inputPins: selection.inputPins, inputRevision: selection.inputRevision }) !== canonicalJson(input)) throw planRepositoryError('PLAN_REQUIREMENT_SELECTION_STALE');
    }
    const entityId = productionPlanEntityId(plan.draftId);
    const current = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'ProductionPlan' && entry.entityId === entityId) ?? null;
    const preview = createWorkspaceRecord({ owner: 'production', entityType: 'ProductionPlan', entityId, parentRevisionId: current?.revisionId ?? null, payload: plan });
    const ref = recordRef(preview);
    const planHead = { entityType: ref.entityType, entityId: ref.entityId, revisionId: ref.revisionId, sha256: ref.sha256 };
    const nextDraft = parseProductionDraft({ ...draft, currentStage: 'plan-ready', status: 'active', planHead, workspaceRevision: snapshot.current.workspaceRootSha256 });
    const generationRecords = generation ? checkedGenerationRecords(plan, generation) : [];
    return commitRoleProductionRecords(this.kernel, {
      commandId,
      scopeId: plan.draftId,
      expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null,
      records: [
        { entityType: 'ProductionDraft', entityId: plan.draftId, payload: nextDraft },
        { entityType: 'ProductionPlan', entityId, payload: plan },
        ...selections.map((selection) => ({ entityType: 'ComponentRequirementSelection', entityId: selection.selectionId, payload: selection })),
        ...generationRecords,
      ],
      now,
      artifacts,
    });
  }
}

function checkedGenerationRecords(plan: ProductionPlan, value: PlanGenerationRecords) {
  const selection = value.selection ? parseProviderSelectionSnapshot(value.selection) : null;
  const preflight = parseGenerationPreflightRecord(value.preflight);
  const fee = value.feeBatch ? parseFeeBatch(value.feeBatch) : null;
  if (canonicalJson(preflight) !== canonicalJson(runGenerationPreflight({ draftId: plan.draftId, plan, selection }))
    || (plan.generationContext && plan.generationContext.providerSelectionRevision !== (selection?.selectionRevision ?? null))) throw planRepositoryError('PLAN_PREFLIGHT_INPUT_MISMATCH');
  const expectedFee = selection && preflight.status === 'ready' && preflight.summary.providerTasks > 0 ? createFeeBatch({ draftId: plan.draftId, plan, preflight, selection }) : null;
  if (canonicalJson(fee) !== canonicalJson(expectedFee)) throw planRepositoryError('PLAN_FEE_INPUT_MISMATCH');
  return [
    ...(selection ? [{ entityType: 'ProviderSelectionSnapshot', entityId: `${plan.draftId}-provider-selection`, payload: selection }] : []),
    { entityType: 'GenerationPreflightRecord', entityId: `${plan.draftId}-generation-preflight`, payload: preflight },
    ...(fee ? [{ entityType: 'FeeBatch', entityId: `${plan.draftId}-fee-batch`, payload: fee }] : []),
  ];
}

export function readCurrentProductionPlanRecord(kernel: WorkspaceKernel, planValue: ProductionPlan): WorkspaceRecordV2 {
  const plan = parseProductionPlan(planValue);
  const entityId = productionPlanEntityId(plan.draftId);
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ProductionPlan', entityId, scopeId: plan.draftId });
  if (!record) {
    const legacyIds = [...new Set([`${plan.draftId}-plan`, plan.planId])].filter((legacyId) => legacyId !== entityId);
    if (legacyIds.some((legacyId) => readCurrentRoleProductionRecord(kernel, { entityType: 'ProductionPlan', entityId: legacyId, scopeId: plan.draftId }))) {
      throw planRepositoryError('PLAN_ENTITY_ID_LEGACY_MISMATCH');
    }
    throw planRepositoryError('PLAN_CURRENT_RECORD_NOT_FOUND');
  }
  if (canonicalJson(parseProductionPlan(record.payload)) !== canonicalJson(plan)) throw planRepositoryError('PLAN_CURRENT_HEAD_STALE');
  return record;
}

function planRepositoryError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
