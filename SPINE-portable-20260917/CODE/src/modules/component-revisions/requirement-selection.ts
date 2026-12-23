import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { isProductionRecordStale } from '../dependency-graph/production-records.ts';
import { parseComponentRevision, type ComponentRevision } from '../role-production/contracts/production.ts';
import { parseComponentViewRequirement, type ComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { commitRoleProductionRecord, commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parsePublishedComponentRevision, publicationError } from './contracts.ts';
import { parseComponentRequirementInputPins, parseComponentRequirementSelection, requirementInputRevision, requirementSelectionId, type ComponentRequirementInputPins, type ComponentRequirementSelection } from './requirement-selection-contracts.ts';
import { readProducedComponentSource, type ProducedComponentInput } from './production-source.ts';
import type { ProducedComponentSource } from './production-source-contracts.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import type { RequirementPlanInput } from '../production-planner/requirement-inputs.ts';
import type { ExactFrameInput } from '../role-production/contracts/frame-input.ts';
import { ComponentStructureService } from '../template-profiles/componentStructureService.ts';

type Candidate = ComponentRevision & { requirementBinding: NonNullable<ComponentRevision['requirementBinding']> };
type SelectionCommand = { draftId: string; requirementId: string; expectedSelectionRevision: string };
export type RepairAdoptionDecision = 'auto-adopt' | 'keep-as-candidate' | 'keep-user-pin';

export function repairAdoptionDecision(input: { fact: 'none' | 'missing' | 'empty' | 'truncated'; decision: 'clear' | 'suspected' | 'unknown' | 'not-applicable'; userPinned: boolean; hasReadableCurrent: boolean; userRequestedReplace: boolean }): RepairAdoptionDecision {
  if (input.userPinned) return 'keep-user-pin';
  if (input.decision === 'suspected' || input.decision === 'unknown' || input.decision === 'not-applicable') return 'keep-as-candidate';
  if (['missing', 'empty'].includes(input.fact) && !input.hasReadableCurrent) return 'auto-adopt';
  if (input.fact === 'truncated' && input.hasReadableCurrent && input.userRequestedReplace) return 'auto-adopt';
  return 'keep-as-candidate';
}

// Uses existing Workspace history and published crop evidence. It does not discover
// views or certify a legacy result's frame, visibility, background or style.
export class ComponentRequirementSelectionService {
  readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  planInputs(input: { draftId: string; profileRevision: string; identityRevision: string | null; styleLockRevision?: string | null; generationBackground: ComponentRequirementInputPins['generationBackground']; generationContextRevision?: string; frameInputs: ExactFrameInput[]; previousPlan: ProductionPlan | null }): RequirementPlanInput[] {
    return this.list(input.draftId).map(({ requirement, selection }) => {
      const oldCapture = selection.inputPins.frameCaptureRevision;
      const oldPreset = input.previousPlan?.frameInputs?.find((entry) => entry.capture.revision === oldCapture)?.framePresetId;
      const frame = input.frameInputs.find((entry) => entry.capture.revision === oldCapture) ?? input.frameInputs.find((entry) => entry.framePresetId === oldPreset);
      const { generationContextRevision: _oldContext, ...previousPins } = selection.inputPins;
      const inputPins = { ...previousPins, profileRevision: input.profileRevision, identityRevision: input.identityRevision, ...(input.styleLockRevision !== undefined ? { styleLockRevision: input.styleLockRevision } : {}), generationBackground: input.generationBackground, frameCaptureRevision: frame?.capture.revision ?? oldCapture, ...(input.generationContextRevision ? { generationContextRevision: input.generationContextRevision } : {}) };
      return { requirement, inputPins, inputRevision: requirementInputRevision(requirement, inputPins) };
    });
  }

  planSelectionUpdates(plan: ProductionPlan): ComponentRequirementSelection[] {
    if (plan.schemaVersion !== 'production-plan-4') return [];
    return this.prepareInputUpdates(plan.draftId, plan.requirementInputs!);
  }

  prepareInputUpdates(draftId: string, inputs: RequirementPlanInput[]): ComponentRequirementSelection[] {
    return inputs.flatMap((input) => {
      const current = this.selection(draftId, input.requirement.requirementId);
      if (!current) throw publicationError('COMPONENT_REQUIREMENT_CONTEXT_MISSING');
      if (current.inputRevision === input.inputRevision) return [];
      const next = selectionWith(current, input);
      return [selectionWith(current, { ...input, currentRevision: this.choose(next, this.history(draftId, input.requirement.requirementId)) })];
    });
  }

  synchronizePlan(planValue: ProductionPlan, profile: TemplateProductionProfile, previousPlanValue: ProductionPlan | null): void {
    const plan = parseProductionPlan(planValue);
    if (plan.schemaVersion === 'production-plan-2') return;
    const previous = previousPlanValue ? parseProductionPlan(previousPlanValue) : null;
    if (plan.profileRevision !== profile.profileRevision || plan.templateId !== profile.templateId
      || (previous && previous.draftId !== plan.draftId)) throw publicationError('COMPONENT_REQUIREMENT_PLAN_SCOPE_MISMATCH');
    for (const row of this.list(plan.draftId)) {
      const oldCapture = row.selection.inputPins.frameCaptureRevision;
      const sameCapture = plan.frameInputs!.find((entry) => entry.capture.revision === oldCapture);
      const oldPreset = previous?.frameInputs?.find((entry) => entry.capture.revision === oldCapture)?.framePresetId;
      const replacement = sameCapture ?? (oldPreset ? plan.frameInputs!.find((entry) => entry.framePresetId === oldPreset) : null);
      const { generationContextRevision: _oldContext, ...previousPins } = row.selection.inputPins;
      this.configure({ draftId: plan.draftId, profile, requirement: row.requirement, expectedSelectionRevision: row.selection.revision,
        inputPins: { ...previousPins, profileRevision: plan.profileRevision, identityRevision: plan.identityRevision, ...(plan.styleLockRevision !== undefined ? { styleLockRevision: plan.styleLockRevision } : {}), frameCaptureRevision: replacement?.capture.revision ?? null, generationBackground: plan.generationBackground ?? 'auto', ...(plan.generationContext ? { generationContextRevision: workspaceHash(plan.generationContext) } : {}) } });
    }
  }

  configure(input: { draftId: string; profile: TemplateProductionProfile; requirement: ComponentViewRequirement; inputPins: ComponentRequirementInputPins; expectedSelectionRevision: string | null }): ComponentRequirementSelection {
    const profile = parseTemplateProductionProfile(input.profile);
    const requirement = parseComponentViewRequirement(input.requirement);
    const inputPins = parseComponentRequirementInputPins(input.inputPins);
    const current = this.selection(input.draftId, requirement.requirementId);
    if ((current?.revision ?? null) !== input.expectedSelectionRevision) throw publicationError('COMPONENT_REQUIREMENT_HEAD_CONFLICT');
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) });
    const component = profile.deliveryComponents.find((entry) => entry.componentId === requirement.componentId);
    if (!profileRecord || canonicalJson(profileRecord.payload) !== canonicalJson(profile)
      || requirement.templateId !== profile.templateId || inputPins.profileRevision !== profile.profileRevision
      || !component || requirement.pixelOwnerKey !== component.pixelOwnerId
      || requirement.attachmentUseRefs.some((ref) => !component.useIds.includes(ref))) throw publicationError('COMPONENT_REQUIREMENT_AUTHORITY_INVALID');
    if (inputPins.componentStructureRevision) new ComponentStructureService(this.kernel).requireCurrent(profile, requirement, inputPins.componentStructureRevision);
    const inputRevision = requirementInputRevision(requirement, inputPins);
    if (current?.inputRevision === inputRevision) return current;
    const definition = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentViewRequirement', entityId: requirement.requirementId, scopeId: templateProductionProfileScopeId(profile.templateId) });
    if (definition?.payload.revision !== requirement.revision) commitRoleProductionRecord(this.kernel, {
      commandId: `component-view-${requirement.revision.slice(7, 47)}`, entityType: 'ComponentViewRequirement', entityId: requirement.requirementId,
      scopeId: templateProductionProfileScopeId(profile.templateId), payload: requirement,
    });
    const next = {
      schemaVersion: 'component-requirement-selection-1', selectionId: requirementSelectionId(input.draftId, requirement.requirementId),
      parentRevision: current?.revision ?? null, draftId: input.draftId, requirement, inputPins, inputRevision,
      currentRevision: current?.currentRevision ?? null, pinnedRevision: current?.pinnedRevision ?? null,
    } as const;
    const selection = parseComponentRequirementSelection({ ...next, revision: workspaceHash(next) });
    return this.commitSelection({ ...next, currentRevision: this.choose(selection, this.history(input.draftId, requirement.requirementId)) });
  }

  registerCandidate(input: { draftId: string; requirementId: string; selectionRevision: string; publishedRevision: string; order: Candidate['requirementBinding']['order'] }): Candidate {
    return this.register(input, null);
  }

  registerProductionCandidates(input: ProducedComponentInput & { order?: Candidate['requirementBinding']['order'] }): Candidate[] {
    const rows = this.list(input.draftId);
    if (!rows.length) return [];
    const published = this.records(input.draftId).find((entry) => entry.entityType === 'PublishedComponentRevision' && entry.payload.revision === input.publishedRevision);
    if (!published) throw publicationError('COMPONENT_REQUIREMENT_PUBLICATION_MISSING');
    const planRecord = this.records(input.draftId).find((entry) => entry.entityType === 'ProductionPlan' && entry.payload.planRevision === input.planRevision);
    const plan = planRecord ? parseProductionPlan(planRecord.payload) : null;
    const frozen = plan?.schemaVersion === 'production-plan-4';
    const declared = rows.filter((entry) => entry.requirement.componentId === published.payload.componentId && (!frozen || plan.requirementOwners!.some((owner) => owner.requirementId === entry.requirement.requirementId && owner.taskId === input.publishTaskId)));
    if (!declared.length) return [];
    const proof = readProducedComponentSource(this.kernel, input);
    const candidates: Candidate[] = [];
    for (const row of declared.filter((entry) => entry.requirement.componentId === proof.componentId)) {
      const contexts = this.selectionHistory(input.draftId, row.requirement.requirementId);
      const fixed = frozen ? plan.requirementInputs!.find((entry) => entry.requirement.requirementId === row.requirement.requirementId)! : null;
      if (fixed && canonicalJson(fixed.inputPins) !== canonicalJson(proof.inputPins)) throw publicationError('COMPONENT_REQUIREMENT_PRODUCTION_PINS_MISMATCH');
      const matches = (entry: ComponentRequirementSelection) => canonicalJson(entry.inputPins) === canonicalJson(proof.inputPins) && (!fixed || entry.inputRevision === fixed.inputRevision);
      const context = matches(row.selection) ? row.selection : contexts.find(matches);
      if (!context) { if (fixed) throw publicationError('COMPONENT_REQUIREMENT_CONTEXT_MISSING'); continue; }
      const existing = this.history(input.draftId, row.requirement.requirementId).find((entry) => entry.productionSource?.revision === proof.revision && entry.requirementBinding.inputRevision === context.inputRevision);
      const order = existing?.requirementBinding.order ?? input.order;
      if (!order) throw publicationError('COMPONENT_REQUIREMENT_PRODUCTION_ORDER_REQUIRED');
      candidates.push(this.register({ ...input, requirementId: row.requirement.requirementId, selectionRevision: context.revision, order }, proof));
    }
    return candidates;
  }

  private register(input: { draftId: string; requirementId: string; selectionRevision: string; publishedRevision: string; order: Candidate['requirementBinding']['order'] }, proof: ProducedComponentSource | null): Candidate {
    const context = this.selectionHistory(input.draftId, input.requirementId).find((entry) => entry.revision === input.selectionRevision);
    const active = this.selection(input.draftId, input.requirementId);
    if (!context || !active) throw publicationError('COMPONENT_REQUIREMENT_CONTEXT_MISSING');
    const records = this.records(input.draftId);
    const publishedRecord = records.find((entry) => entry.entityType === 'PublishedComponentRevision' && entry.payload.revision === input.publishedRevision);
    const projectionRecord = records.find((entry) => entry.entityType === 'ComponentRevision' && entry.payload.schemaVersion === 'component-revision-v3-1' && entry.payload.revision === input.publishedRevision);
    if (!publishedRecord || !projectionRecord) throw publicationError('COMPONENT_REQUIREMENT_PUBLICATION_MISSING');
    const published = parsePublishedComponentRevision(publishedRecord.payload);
    const projection = parseComponentRevision(projectionRecord.payload);
    const requirement = context.requirement;
    if (published.draftId !== input.draftId || published.componentId !== requirement.componentId
      || published.pixelOwnerId !== requirement.pixelOwnerKey || requirement.attachmentUseRefs.some((ref) => !published.useIds.includes(ref))
      || published.sourceHeads.profileRevision !== context.inputPins.profileRevision
      || projection.png?.sha256 !== published.outputArtifact.sha256 || projection.componentId !== published.componentId
      || projection.sourceRevisionId !== published.sourceHeads.cropRevision || projection.sourceTaskId !== published.taskId
      || projection.technicalStatus !== 'available' || projection.sha256 !== published.outputArtifact.sha256
      || canonicalJson(projection.geometry) !== canonicalJson({ x: published.geometry.visibleX, y: published.geometry.visibleY, width: published.geometry.visibleWidth, height: published.geometry.visibleHeight, anchorX: published.geometry.anchorX, anchorY: published.geometry.anchorY })) throw publicationError('COMPONENT_REQUIREMENT_PUBLICATION_MISMATCH');
    this.kernel.readPinnedArtifact(published.outputArtifact);
    if (proof && (proof.publishedRevision !== published.revision || canonicalJson(proof.inputPins) !== canonicalJson(context.inputPins))) throw publicationError('COMPONENT_REQUIREMENT_PRODUCTION_PINS_MISMATCH');
    const history = this.history(input.draftId, input.requirementId).filter((entry) => entry.requirementBinding.publishedRevision === published.revision);
    if (history.some((entry) => entry.requirementBinding.inputRevision !== context.inputRevision)) throw publicationError('COMPONENT_REQUIREMENT_SOURCE_REBIND_FORBIDDEN');
    const previous = history.filter((entry) => (entry.productionSource?.revision ?? null) === (proof?.revision ?? null));
    if (previous.length) {
      const selected = this.choose(active, this.history(input.draftId, input.requirementId));
      if (selected !== active.currentRevision) this.save(selectionWith(active, { currentRevision: selected, pinnedRevision: null }));
      return previous[0];
    }
    const { revision: _revision, ...sourceCore } = projection;
    const core = {
      ...sourceCore, schemaVersion: proof ? 'component-revision-v3-3' as const : 'component-revision-v3-2' as const, userSelection: 'unselected' as const,
      ...(proof ? { productionSource: proof } : {}),
      requirementBinding: {
        requirementId: requirement.requirementId, requirementRevision: requirement.revision,
        viewKey: requirement.viewKey, stateKey: requirement.stateKey, inputRevision: context.inputRevision,
        publishedRevision: published.revision, sourceBindingStatus: proof ? 'frame-linked' as const : 'legacy-unverified' as const, order: input.order,
      },
    };
    const candidate = parseComponentRevision({ ...core, revision: workspaceHash(core) }) as Candidate;
    const candidates = [...this.history(input.draftId, input.requirementId), candidate];
    const selected = this.choose(active, candidates);
    const selection = selected !== active.currentRevision ? selectionWith(active, { currentRevision: selected, pinnedRevision: null }) : null;
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const selectionHead = snapshot.index?.currentRecordHeads.find((ref) => ref.entityType === 'ComponentRequirementSelection' && ref.entityId === active.selectionId);
    if (!selectionHead || this.kernel.readRecord(selectionHead).payload.revision !== active.revision) throw publicationError('COMPONENT_REQUIREMENT_HEAD_CONFLICT');
    commitRoleProductionRecords(this.kernel, {
      commandId: `requirement-candidate-${candidate.revision.slice(7, 47)}`, scopeId: input.draftId,
      expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null,
      records: [
        { entityType: 'ComponentRevision', entityId: `requirement-candidate-${candidate.revision.slice(7)}`, payload: candidate },
        ...(selection ? [{ entityType: 'ComponentRequirementSelection', entityId: selection.selectionId, payload: selection }] : []),
      ],
    });
    return candidate;
  }

  pin(input: SelectionCommand & { revision: string }): ComponentRequirementSelection {
    const current = this.expected(input);
    const candidate = this.history(input.draftId, input.requirementId).find((entry) => entry.revision === input.revision);
    if (!candidate || !this.matchesInputs(current, candidate) || !this.readable(candidate)) throw publicationError('COMPONENT_REQUIREMENT_PIN_INVALID');
    if (current.pinnedRevision === candidate.revision) return current;
    return this.save(selectionWith(current, { currentRevision: candidate.revision, pinnedRevision: candidate.revision }));
  }

  unpin(input: SelectionCommand): ComponentRequirementSelection {
    const current = this.expected(input);
    if (current.pinnedRevision === null) return current;
    const selected = this.choose({ ...current, pinnedRevision: null }, this.history(input.draftId, input.requirementId));
    return this.save(selectionWith(current, { currentRevision: selected, pinnedRevision: null }));
  }

  read(draftId: string, requirementId: string) {
    const selection = this.selection(draftId, requirementId);
    if (!selection) throw publicationError('COMPONENT_REQUIREMENT_SELECTION_MISSING');
    return this.selectionResult(selection, this.history(draftId, requirementId));
  }

  private selectionResult(selection: ComponentRequirementSelection, candidates: Candidate[]) {
    const current = candidates.find((entry) => entry.revision === selection.currentRevision) ?? null;
    const status = selection.currentRevision === null ? 'missing' : !current || !this.readable(current) ? 'failed' : !this.fresh(selection, current) ? 'stale' : 'available';
    return { requirement: selection.requirement, selection, current, status, sourceBindingStatus: current?.requirementBinding.sourceBindingStatus ?? 'unverified' };
  }

  list(draftId: string) {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    const selections = (snapshot.index?.currentRecordHeads ?? []).filter((entry) => entry.entityType === 'ComponentRequirementSelection')
      .map((ref) => parseComponentRequirementSelection(this.kernel.readRecord(ref).payload))
      .sort((a, b) => compareUnicodeCodePoints(a.requirement.requirementId, b.requirement.requirementId));
    if (!selections.length) return [];
    const candidates = new Map<string, Candidate[]>();
    for (const record of this.records(draftId)) {
      if (record.entityType !== 'ComponentRevision' || !['component-revision-v3-2', 'component-revision-v3-3'].includes(String(record.payload.schemaVersion))) continue;
      const candidate = parseComponentRevision(record.payload) as Candidate;
      const requirementId = candidate.requirementBinding.requirementId;
      const history = candidates.get(requirementId) ?? [];
      history.push(candidate);
      candidates.set(requirementId, history);
    }
    return selections.map((selection) => this.selectionResult(selection, (candidates.get(selection.requirement.requirementId) ?? []).sort(compareCandidates)));
  }

  project(draftId: string) {
    const rows = this.list(draftId);
    return {
      status: rows.length ? 'explicit-data-only' as const : 'not-declared' as const,
      counts: { total: rows.length, available: rows.filter((row) => row.status === 'available').length, missing: rows.filter((row) => row.status === 'missing').length, stale: rows.filter((row) => row.status === 'stale').length, failed: rows.filter((row) => row.status === 'failed').length },
      entries: rows.map(({ requirement, selection, current, status, sourceBindingStatus }) => ({
        requirementId: requirement.requirementId, componentId: requirement.componentId,
        viewKey: requirement.viewKey, stateKey: requirement.stateKey, sourceStatus: requirement.sourceStatus,
        selectionRevision: selection.revision, currentRevision: selection.currentRevision, pinnedRevision: selection.pinnedRevision,
        artifactSha256: current?.png?.sha256 ?? null, status, sourceBindingStatus,
        productionSource: current?.productionSource ? { revision: current.productionSource.revision, captureRevision: current.productionSource.inputPins.frameCaptureRevision, imageTaskId: current.productionSource.imageTaskId, normalizedImageRevision: current.productionSource.normalizedImageRevision, componentMaskRevision: current.productionSource.componentMaskRevision, imageSource: current.productionSource.imageSource, styleLockStatus: current.productionSource.styleLockStatus } : null,
      })),
    };
  }

  history(draftId: string, requirementId: string): Candidate[] {
    return this.records(draftId).filter((entry) => entry.entityType === 'ComponentRevision' && ['component-revision-v3-2', 'component-revision-v3-3'].includes(String(entry.payload.schemaVersion)))
      .map((entry) => parseComponentRevision(entry.payload) as Candidate)
      .filter((entry) => entry.requirementBinding.requirementId === requirementId).sort(compareCandidates);
  }

  private fresh(selection: ComponentRequirementSelection, candidate: Candidate): boolean {
    return !isProductionRecordStale(this.kernel, { draftId: selection.draftId, templateId: selection.requirement.templateId }, 'ComponentRequirementInput', selection.inputRevision)
      && !isProductionRecordStale(this.kernel, { draftId: selection.draftId, templateId: selection.requirement.templateId }, 'PublishedComponentRevision', candidate.requirementBinding.publishedRevision)
      && this.matchesInputs(selection, candidate);
  }

  private matchesInputs(selection: ComponentRequirementSelection, candidate: Candidate): boolean {
    return candidate.requirementBinding.requirementId === selection.requirement.requirementId
      && candidate.requirementBinding.requirementRevision === selection.requirement.revision
      && candidate.requirementBinding.inputRevision === selection.inputRevision;
  }

  private readable(candidate: Candidate): boolean {
    if (!candidate.png || candidate.technicalStatus !== 'available') return false;
    try { this.kernel.readPinnedArtifact(candidate.png); return true; } catch { return false; }
  }

  private choose(selection: ComponentRequirementSelection, candidates: Candidate[]): string | null {
    const current = candidates.find((entry) => entry.revision === selection.currentRevision);
    if (current && this.fresh(selection, current) && this.readable(current)) return current.revision;
    // A pin cannot silently fall back when its artifact is unreadable.
    if (selection.pinnedRevision) return selection.currentRevision;
    return candidates.filter((entry) => this.fresh(selection, entry) && this.readable(entry)).sort(compareCandidates)[0]?.revision ?? selection.currentRevision;
  }

  private expected(input: SelectionCommand): ComponentRequirementSelection {
    const current = this.selection(input.draftId, input.requirementId);
    if (!current || current.revision !== input.expectedSelectionRevision) throw publicationError('COMPONENT_REQUIREMENT_HEAD_CONFLICT');
    return current;
  }

  private selection(draftId: string, requirementId: string): ComponentRequirementSelection | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentRequirementSelection', entityId: requirementSelectionId(draftId, requirementId), scopeId: draftId });
    return record ? parseComponentRequirementSelection(record.payload) : null;
  }

  private selectionHistory(draftId: string, requirementId: string): ComponentRequirementSelection[] {
    return this.records(draftId).filter((entry) => entry.entityType === 'ComponentRequirementSelection' && entry.entityId === requirementSelectionId(draftId, requirementId)).map((entry) => parseComponentRequirementSelection(entry.payload));
  }

  private records(draftId: string) {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? []).filter((ref) => ['ProductionPlan', 'ComponentRequirementSelection', 'PublishedComponentRevision', 'ComponentRevision'].includes(ref.entityType)).map((ref) => this.kernel.readRecord(ref));
  }

  private commitSelection(core: Omit<ComponentRequirementSelection, 'revision'>): ComponentRequirementSelection {
    return this.save(parseComponentRequirementSelection({ ...core, revision: workspaceHash(core) }));
  }

  private save(selection: ComponentRequirementSelection): ComponentRequirementSelection {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', selection.draftId));
    const head = snapshot.index?.currentRecordHeads.find((ref) => ref.entityType === 'ComponentRequirementSelection' && ref.entityId === selection.selectionId);
    if ((head ? this.kernel.readRecord(head).payload.revision : null) !== selection.parentRevision) throw publicationError('COMPONENT_REQUIREMENT_HEAD_CONFLICT');
    commitRoleProductionRecord(this.kernel, { commandId: `requirement-selection-${selection.revision.slice(7, 47)}`, scopeId: selection.draftId, entityType: 'ComponentRequirementSelection', entityId: selection.selectionId, payload: selection, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null });
    return selection;
  }
}

function selectionWith(current: ComponentRequirementSelection, change: Partial<Pick<ComponentRequirementSelection, 'requirement' | 'inputPins' | 'inputRevision' | 'currentRevision' | 'pinnedRevision'>>): ComponentRequirementSelection {
  const { revision, ...core } = current;
  const next = { ...core, parentRevision: revision, ...change };
  return parseComponentRequirementSelection({ ...next, revision: workspaceHash(next) });
}

function compareCandidates(a: Candidate, b: Candidate): number {
  const left = a.requirementBinding.order, right = b.requirementBinding.order;
  return left.strategyOrdinal - right.strategyOrdinal || left.taskOrdinal - right.taskOrdinal || left.attemptOrdinal - right.attemptOrdinal || compareUnicodeCodePoints(a.revision, b.revision);
}
