import { canonicalJson } from '../contracts/canonical.ts';
import { parseVerifiedMaskRevision, type MaskRevision } from '../background-removal/contracts.ts';
import { parseComponentDetectionRevision, type ComponentDetectionRevision } from '../component-detection/contracts.ts';
import { ComponentRequirementSelectionService } from '../component-revisions/requirement-selection.ts';
import { parseProductionPlan } from '../production-planner/contracts.ts';
import { parseProductionImage } from '../image-generation/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseNormalizedProductionImage } from '../image-processing/normalizedProductionImage.ts';
import { parseTemplateProductionProfile, type DeliveryComponent, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseSpatialRegistrationRevision, type SpatialRegistrationRevision } from '../spatial-registration/contracts.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import {
  alphaMask,
  combineMasks,
  floodMask,
  importedMask,
  regionMask,
  replayEdits,
  warpTemplateMask,
  type EditCommand,
  type SemanticMaskOutput,
} from './algorithm.ts';
import { componentMaskError, parseComponentMaskRevision, type ComponentMaskRevision } from './contracts.ts';

type SegmentationContext = {
  profile: TemplateProductionProfile;
  profileRevision: string;
  detection: ComponentDetectionRevision;
  foreground: MaskRevision;
  component: DeliveryComponent;
  candidate: ComponentDetectionRevision['candidates'][number];
  registration: SpatialRegistrationRevision | null;
  registrationRevision: string | null;
};

type ComponentPolicyInput = {
  componentKind: 'planar' | 'dynamic-mesh';
  profileStrategy: 'planar' | 'profile-specialized';
};

export class ComponentSegmentationService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  saveManualSource(input: {
    draftId: string; taskId: string; normalizedImageRevision: string; requirementId: string;
    expectedSelectionRevision: string; expectedMaskRevision: string | null; maskPngBytes: Uint8Array; userActionId: string; now?: string;
  }): ComponentMaskRevision {
    if (!input.userActionId) throw componentMaskError('SEGMENTATION_USER_ACTION_REQUIRED');
    const selection = new ComponentRequirementSelectionService(this.kernel).read(input.draftId, input.requirementId).selection;
    if (!selection || selection.revision !== input.expectedSelectionRevision) throw componentMaskError('SEGMENTATION_REQUIREMENT_HEAD_CONFLICT');
    const normalizedRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'NormalizedProductionImage', entityId: normalizedEntityId(input.draftId, input.taskId), scopeId: input.draftId });
    if (!normalizedRecord) throw componentMaskError('SEGMENTATION_NORMALIZED_IMAGE_MISSING');
    const normalized = parseNormalizedProductionImage(normalizedRecord.payload);
    if (normalized.draftId !== input.draftId || normalized.taskId !== input.taskId || normalized.revision !== input.normalizedImageRevision) throw componentMaskError('SEGMENTATION_NORMALIZED_IMAGE_STALE');
    const records = this.kernel.read('production', roleProductionAggregateId('production', input.draftId)).index?.recordRefs ?? [];
    const find = (entityType: string, revision: string, key = 'revision') => {
      for (const ref of records) { if (ref.entityType !== entityType) continue; const payload = this.kernel.readRecord(ref).payload; if (payload[key] === revision) return payload; }
      throw componentMaskError('SEGMENTATION_SOURCE_RECORD_MISSING');
    };
    const image = parseProductionImage(find('ProductionImage', normalized.inputHead.productionImageRevision));
    const plan = parseProductionPlan(find('ProductionPlan', normalized.planRevision, 'planRevision'));
    const target = plan.requirementInputs?.find((entry) => entry.requirement.requirementId === input.requirementId);
    const imageTask = plan.tasks.find((entry) => entry.task.taskId === input.taskId && entry.task.kind === 'image-generation');
    if (!target || !imageTask || target.inputRevision !== selection.inputRevision || plan.draftId !== input.draftId
      || image.draftId !== input.draftId || image.taskId !== input.taskId || image.planRevision !== plan.planRevision
      || canonicalJson(image.rawArtifact) !== canonicalJson(normalized.sourceArtifact)) throw componentMaskError('SEGMENTATION_MANUAL_SOURCE_SCOPE_MISMATCH');
    this.kernel.readPinnedArtifact(image.rawArtifact);
    this.kernel.readPinnedArtifact(normalized.normalizedArtifact);
    const output = importedMask(input.maskPngBytes, normalized.geometry.width, normalized.geometry.height);
    if (output.stats.opaque + output.stats.semitransparent === 0) throw componentMaskError('SEGMENTATION_MANUAL_MASK_EMPTY');
    const entityId = manualSegmentationId(input.draftId, input.taskId, input.requirementId);
    const current = this.readManualSource(input.draftId, input.taskId, input.requirementId);
    if ((current?.revision ?? null) !== input.expectedMaskRevision) throw componentMaskError('SEGMENTATION_HEAD_CONFLICT');
    const sha256 = hashBytes(output.pngBytes);
    const core = {
      schemaVersion: 'component-mask-revision-2' as const, segmentationId: entityId, parentRevision: current?.revision ?? null,
      draftId: input.draftId, planRevision: plan.planRevision, taskId: input.taskId,
      componentId: target.requirement.componentId, pixelOwnerId: target.requirement.pixelOwnerKey,
      manualSource: { productionImageRevision: image.revision, normalizedImageRevision: normalized.revision, normalizedArtifactSha256: normalized.normalizedArtifact.sha256, requirementId: input.requirementId, requirementRevision: target.requirement.revision, requirementInputRevision: target.inputRevision, userActionId: input.userActionId },
      inputHeads: { profileRevision: plan.profileRevision, detectionRevision: null, foregroundMaskRevision: null, registrationRevision: null },
      strategy: 'user-mask' as const, sourceActionId: input.userActionId,
      maskArtifact: { artifactRef: `cas:${sha256}`, sha256, mediaType: 'image/png', byteLength: output.pngBytes.byteLength },
      geometry: { width: output.width, height: output.height }, alphaStats: { ...output.stats, alphaHash: output.alphaHash },
      algorithm: { id: 'component-user-mask-v1', version: '1.0.0' as const, parametersHash: workspaceHash({ normalizedImageRevision: normalized.revision, requirementId: input.requirementId, userActionId: input.userActionId, maskSha256: sha256 }), sourceEvidenceRefs: [] },
      editHistory: emptyEdit(), decision: { status: 'pending' as const, userActionId: null }, technical: { contentGateApplied: false as const, blocksProgress: false as const }, createdAt: validTime(input.now),
    };
    return this.commitRecord(parseComponentMaskRevision({ ...core, revision: workspaceHash(core) }), output.pngBytes, input.now);
  }

  readManualSource(draftId: string, taskId: string, requirementId: string): ComponentMaskRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentMaskRevision', entityId: manualSegmentationId(draftId, taskId, requirementId), scopeId: draftId });
    return record ? parseComponentMaskRevision(record.payload) : null;
  }

  create(input: {
    profile: TemplateProductionProfile;
    detection: ComponentDetectionRevision;
    foregroundMask: MaskRevision;
    componentId: string;
    strategy: 'alpha' | 'region' | 'flood' | 'template-mask' | 'frame-guided';
    sourceScope: 'single-component' | 'whole-image';
    registration?: SpatialRegistrationRevision | null;
    templateMaskPngBytes?: Uint8Array;
    templateMaskBounds?: { x: number; y: number; width: number; height: number };
    systemMaskPngBytes?: Uint8Array;
    systemMaskEvidenceRefs?: string[];
    seed?: { x: number; y: number };
    tolerance?: number;
    componentKind: ComponentPolicyInput['componentKind'];
    profileStrategy: ComponentPolicyInput['profileStrategy'];
    now?: string;
  }): ComponentMaskRevision {
    const context = this.context(input.profile, input.detection, input.foregroundMask, input.componentId, input.registration ?? null);
    this.assertProfileMaskPermission(context.profile, input.componentId, input, false);
    if ((input.strategy === 'alpha') !== (input.sourceScope === 'single-component')) {
      throw componentMaskError('SEGMENTATION_SOURCE_SCOPE_INVALID');
    }

    const normalized = this.readCurrentNormalized(context);
    const foregroundBytes = this.kernel.readPinnedArtifact(context.foreground.maskArtifact);
    const imageBytes = this.kernel.readPinnedArtifact(normalized.normalizedArtifact);
    let output: SemanticMaskOutput;
    let parameters: unknown;
    let evidence: string[] = [];

    if (input.strategy === 'alpha') {
      output = alphaMask(foregroundBytes);
      parameters = { sourceScope: input.sourceScope };
    } else if (input.strategy === 'region') {
      output = regionMask(foregroundBytes, context.candidate.bounds);
      parameters = { candidateId: context.candidate.candidateId, sourceScope: input.sourceScope };
    } else if (input.strategy === 'flood') {
      if (!input.seed) throw componentMaskError('SEGMENTATION_FLOOD_SEED_REQUIRED');
      output = floodMask(imageBytes, foregroundBytes, context.candidate.bounds, input.seed, input.tolerance ?? 24);
      parameters = {
        candidateId: context.candidate.candidateId,
        seed: input.seed,
        sourceScope: input.sourceScope,
        tolerance: input.tolerance ?? 24,
      };
      evidence = [
        'assets/project/moonrailgun-image-master/app/lib/sprite-splitter.ts#sha256-95cfbf695be207bff0a87eaeaac3903af370c5bf4418754511a0c426aa5cf3f8',
      ];
    } else if (input.strategy === 'frame-guided') {
      if (!input.systemMaskPngBytes || !input.systemMaskEvidenceRefs?.length) throw componentMaskError('SEGMENTATION_FRAME_GUIDED_EVIDENCE_REQUIRED');
      output = importedMask(input.systemMaskPngBytes, normalized.geometry.width, normalized.geometry.height);
      parameters = {
        candidateId: context.candidate.candidateId,
        registrationRevision: context.registrationRevision,
        sourceScope: input.sourceScope,
        systemMaskHash: hashBytes(input.systemMaskPngBytes),
      };
      evidence = [...input.systemMaskEvidenceRefs];
    } else {
      const registration = context.registration;
      if (
        !registration
        || registration.decision !== 'usable'
        || !registration.maskReuseAllowed
        || registration.componentId !== input.componentId
        || !input.templateMaskPngBytes
        || !input.templateMaskBounds
      ) {
        throw componentMaskError('SEGMENTATION_TEMPLATE_MASK_REGISTRATION_REQUIRED');
      }
      output = warpTemplateMask(
        input.templateMaskPngBytes,
        input.templateMaskBounds,
        normalized.geometry.width,
        normalized.geometry.height,
        registration.forward!,
        foregroundBytes,
      );
      parameters = {
        registrationRevision: registration.revision,
        sourceScope: input.sourceScope,
        templateBounds: input.templateMaskBounds,
        templateMaskHash: hashBytes(input.templateMaskPngBytes),
      };
      evidence = [`registration:${registration.revision}`];
    }

    return this.commitOutput(context, input.strategy, output, parameters, evidence, null, emptyEdit(), input.now);
  }

  importUserMask(input: {
    profile: TemplateProductionProfile;
    detection: ComponentDetectionRevision;
    foregroundMask: MaskRevision;
    componentId: string;
    maskPngBytes: Uint8Array;
    userActionId: string;
    componentKind: ComponentPolicyInput['componentKind'];
    profileStrategy: ComponentPolicyInput['profileStrategy'];
    now?: string;
  }): ComponentMaskRevision {
    if (!input.userActionId) throw componentMaskError('SEGMENTATION_USER_ACTION_REQUIRED');
    const context = this.context(input.profile, input.detection, input.foregroundMask, input.componentId, null);
    this.assertProfileMaskPermission(context.profile, input.componentId, input, true);
    const base = alphaMask(this.kernel.readPinnedArtifact(context.foreground.maskArtifact));
    const output = importedMask(input.maskPngBytes, base.width, base.height);
    return this.commitOutput(
      context,
      'user-mask',
      output,
      { importedMaskHash: hashBytes(input.maskPngBytes), userActionId: input.userActionId },
      [],
      input.userActionId,
      emptyEdit(),
      input.now,
    );
  }

  combine(input: {
    profile: TemplateProductionProfile;
    detection: ComponentDetectionRevision;
    foregroundMask: MaskRevision;
    componentId: string;
    revisionIds: string[];
    operation: 'union' | 'intersect' | 'subtract';
    now?: string;
  }): ComponentMaskRevision {
    const context = this.context(input.profile, input.detection, input.foregroundMask, input.componentId, null);
    if (input.revisionIds.length < 2 || new Set(input.revisionIds).size !== input.revisionIds.length) {
      throw componentMaskError('SEGMENTATION_COMBINE_INPUT_INVALID');
    }
    const revisions = input.revisionIds.map((revision) => this.findRevision(context.detection.draftId, context.detection.taskId, input.componentId, revision));
    if (revisions.some((entry) => !sameInputHeads(entry.inputHeads, {
      profileRevision: context.profileRevision,
      detectionRevision: context.detection.revision,
      foregroundMaskRevision: context.foreground.revision,
      registrationRevision: null,
    }))) {
      throw componentMaskError('SEGMENTATION_COMBINE_INPUT_STALE');
    }
    const output = combineMasks(revisions.map((entry) => this.kernel.readPinnedArtifact(entry.maskArtifact)), input.operation);
    return this.commitOutput(
      context,
      'combined',
      output,
      { operation: input.operation, revisionIds: input.revisionIds },
      input.revisionIds.map((revision) => `component-mask:${revision}`),
      null,
      emptyEdit(),
      input.now,
    );
  }

  edit(input: {
    draftId: string;
    taskId: string;
    componentId: string;
    baseRevision: string;
    commands: EditCommand[];
    appliedCommandCount: number;
    expectedCurrentRevision: string;
    now?: string;
  }): ComponentMaskRevision {
    const current = this.readCurrent(input.draftId, input.taskId, input.componentId);
    if (!current || current.revision !== input.expectedCurrentRevision) {
      throw componentMaskError('SEGMENTATION_HEAD_CONFLICT');
    }
    const base = this.findRevision(input.draftId, input.taskId, input.componentId, input.baseRevision);
    if (!sameInputHeads(base.inputHeads, current.inputHeads) || base.pixelOwnerId !== current.pixelOwnerId) {
      throw componentMaskError('SEGMENTATION_EDIT_BASE_STALE');
    }
    const output = replayEdits(this.kernel.readPinnedArtifact(base.maskArtifact), input.commands, input.appliedCommandCount);
    const context: SegmentationContext = {
      profile: null as unknown as TemplateProductionProfile,
      profileRevision: current.inputHeads.profileRevision,
      detection: {
        draftId: current.draftId,
        planRevision: current.planRevision,
        taskId: current.taskId,
        revision: current.inputHeads.detectionRevision,
      } as ComponentDetectionRevision,
      foreground: { revision: current.inputHeads.foregroundMaskRevision } as MaskRevision,
      component: { componentId: current.componentId, pixelOwnerId: current.pixelOwnerId } as DeliveryComponent,
      candidate: null as unknown as ComponentDetectionRevision['candidates'][number],
      registration: null,
      registrationRevision: current.inputHeads.registrationRevision,
    };
    return this.commitOutput(
      context,
      'edited',
      output,
      { baseRevision: base.revision, commandCount: input.commands.length, appliedCommandCount: input.appliedCommandCount },
      [],
      null,
      { baseRevision: base.revision, commands: input.commands, appliedCommandCount: input.appliedCommandCount },
      input.now,
    );
  }

  accept(draftId: string, taskId: string, componentId: string, userActionId: string, now?: string): ComponentMaskRevision {
    if (!userActionId) throw componentMaskError('SEGMENTATION_USER_ACTION_REQUIRED');
    const current = this.readCurrent(draftId, taskId, componentId);
    if (!current) throw componentMaskError('SEGMENTATION_CURRENT_MISSING');
    if (current.decision.status === 'accepted' && current.decision.userActionId === userActionId) return current;
    const core = {
      ...current,
      parentRevision: current.revision,
      decision: { status: 'accepted' as const, userActionId },
      createdAt: validTime(now),
    };
    delete (core as Partial<ComponentMaskRevision>).revision;
    return this.commitRecord(parseComponentMaskRevision({ ...core, revision: workspaceHash(core) }), null, now);
  }

  readCurrent(draftId: string, taskId: string, componentId: string): ComponentMaskRevision | null {
    const entityId = segmentationId(draftId, taskId, componentId);
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentMaskRevision', entityId, scopeId: draftId,
    });
    return record ? parseComponentMaskRevision(record.payload) : null;
  }

  listHistory(draftId: string, taskId: string, componentId: string): ComponentMaskRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? [])
      .filter((entry) => entry.entityType === 'ComponentMaskRevision')
      .map((entry) => parseComponentMaskRevision(this.kernel.readRecord(entry).payload))
      .filter((entry) => entry.taskId === taskId && entry.componentId === componentId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt, 'en'));
  }

  private context(
    profileInput: TemplateProductionProfile,
    detectionInput: ComponentDetectionRevision,
    foregroundInput: MaskRevision,
    componentId: string,
    registrationInput: SpatialRegistrationRevision | null,
  ): SegmentationContext {
    const profile = parseTemplateProductionProfile(profileInput);
    const detection = parseComponentDetectionRevision(detectionInput);
    const foreground = parseVerifiedMaskRevision(foregroundInput);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile',
      entityId: templateProductionProfileEntityId(profile.templateId),
      scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    const detectionRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentDetectionRevision', entityId: detection.detectionId, scopeId: detection.draftId,
    });
    const foregroundRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'MaskRevision', entityId: foreground.maskId, scopeId: foreground.draftId,
    });
    if (
      !profileRecord
      || parseTemplateProductionProfile(profileRecord.payload).profileRevision !== profile.profileRevision
      || !detectionRecord
      || canonicalJson(parseComponentDetectionRevision(detectionRecord.payload)) !== canonicalJson(detection)
      || !foregroundRecord
      || canonicalJson(parseVerifiedMaskRevision(foregroundRecord.payload)) !== canonicalJson(foreground)
      || foreground.state !== 'ready'
      || foreground.inputHead.normalizedImageRevision !== detection.inputHeads.normalizedImageRevision
    ) {
      throw componentMaskError('SEGMENTATION_INPUT_HEAD_STALE');
    }

    const state = detection.componentStates.find((entry) => entry.componentId === componentId);
    const candidate = state?.selectedCandidateId
      ? detection.candidates.find((entry) => entry.candidateId === state.selectedCandidateId)
      : null;
    const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
    if (!state || !candidate || !component || state.pixelOwnerId !== component.pixelOwnerId) {
      throw componentMaskError('SEGMENTATION_SELECTED_CANDIDATE_REQUIRED');
    }

    let registration: SpatialRegistrationRevision | null = null;
    if (registrationInput) {
      registration = parseSpatialRegistrationRevision(registrationInput);
      const record = readCurrentRoleProductionRecord(this.kernel, {
        entityType: 'SpatialRegistrationRevision', entityId: registration.registrationId, scopeId: registration.draftId,
      });
      if (
        !record
        || canonicalJson(parseSpatialRegistrationRevision(record.payload)) !== canonicalJson(registration)
        || registration.inputHeads.detectionRevision !== detection.revision
        || registration.inputHeads.profileRevision !== profile.profileRevision
        || registration.taskId !== detection.taskId
        || registration.componentId !== componentId
      ) {
        throw componentMaskError('SEGMENTATION_REGISTRATION_STALE');
      }
    }

    return {
      profile,
      profileRevision: profile.profileRevision,
      detection,
      foreground,
      component,
      candidate,
      registration,
      registrationRevision: registration?.revision ?? null,
    };
  }

  private readCurrentNormalized(context: SegmentationContext) {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'NormalizedProductionImage',
      entityId: normalizedEntityId(context.detection.draftId, context.detection.taskId),
      scopeId: context.detection.draftId,
    });
    if (!record) throw componentMaskError('SEGMENTATION_NORMALIZED_IMAGE_MISSING');
    const normalized = parseNormalizedProductionImage(record.payload);
    if (
      normalized.revision !== context.foreground.inputHead.normalizedImageRevision
      || normalized.revision !== context.detection.inputHeads.normalizedImageRevision
      || normalized.planRevision !== context.detection.planRevision
      || normalized.taskId !== context.detection.taskId
      || normalized.normalizedArtifact.sha256 !== context.foreground.inputHead.normalizedArtifactSha256
    ) {
      throw componentMaskError('SEGMENTATION_NORMALIZED_IMAGE_STALE');
    }
    return normalized;
  }

  private assertProfileMaskPermission(
    profile: TemplateProductionProfile,
    componentId: string,
    input: ComponentPolicyInput,
    userSupplied: boolean,
  ): void {
    const isDynamicMesh = profile.weaponProfiles.some((entry) => entry.kind === 'mesh-deformed' && entry.componentIds.includes(componentId));
    if ((input.componentKind === 'dynamic-mesh') !== isDynamicMesh) {
      throw componentMaskError('SEGMENTATION_COMPONENT_KIND_MISMATCH');
    }
    if (!isDynamicMesh) {
      if (input.profileStrategy !== 'planar') throw componentMaskError('SEGMENTATION_PROFILE_STRATEGY_MISMATCH');
      return;
    }
    const rule = profile.specialPartRules.rules.find((entry) => entry.componentId === componentId);
    if (!userSupplied || input.profileStrategy !== 'profile-specialized' || rule?.maskPolicy !== 'manual') {
      throw componentMaskError('SEGMENTATION_DYNAMIC_MESH_STRATEGY_REQUIRED');
    }
  }

  private commitOutput(
    context: SegmentationContext,
    strategy: ComponentMaskRevision['strategy'],
    output: SemanticMaskOutput,
    parameters: unknown,
    evidence: string[],
    sourceActionId: string | null,
    editHistory: ComponentMaskRevision['editHistory'],
    now?: string,
  ): ComponentMaskRevision {
    const current = this.readCurrent(context.detection.draftId, context.detection.taskId, context.component.componentId);
    const sha256 = hashBytes(output.pngBytes);
    const artifact = {
      artifactRef: `cas:${sha256}`,
      sha256,
      mediaType: 'image/png',
      byteLength: output.pngBytes.byteLength,
    };
    const core = {
      schemaVersion: 'component-mask-revision-1' as const,
      segmentationId: segmentationId(context.detection.draftId, context.detection.taskId, context.component.componentId),
      parentRevision: current?.revision ?? null,
      draftId: context.detection.draftId,
      planRevision: context.detection.planRevision,
      taskId: context.detection.taskId,
      componentId: context.component.componentId,
      pixelOwnerId: context.component.pixelOwnerId,
      inputHeads: {
        profileRevision: context.profileRevision,
        detectionRevision: context.detection.revision,
        foregroundMaskRevision: context.foreground.revision,
        registrationRevision: context.registrationRevision,
      },
      strategy,
      sourceActionId,
      maskArtifact: artifact,
      geometry: { width: output.width, height: output.height },
      alphaStats: { ...output.stats, alphaHash: output.alphaHash },
      algorithm: {
        id: `component-${strategy}-v1`,
        version: '1.0.0' as const,
        parametersHash: workspaceHash(parameters),
        sourceEvidenceRefs: [...new Set(evidence)].sort(),
      },
      editHistory,
      decision: { status: 'pending' as const, userActionId: null },
      technical: { contentGateApplied: false as const, blocksProgress: false as const },
      createdAt: validTime(now),
    };
    const value = parseComponentMaskRevision({ ...core, revision: workspaceHash(core) });
    if (current && sameMask(current, value)) return current;
    return this.commitRecord(value, output.pngBytes, now);
  }

  private commitRecord(value: ComponentMaskRevision, bytes: Uint8Array | null, now?: string): ComponentMaskRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', value.draftId));
    const artifacts = bytes && !snapshot.index?.artifactRefs.some((entry) => entry.sha256 === value.maskArtifact.sha256)
      ? [{ bytes, mediaType: 'image/png' }]
      : [];
    commitRoleProductionRecord(this.kernel, {
      commandId: `component-alpha-${value.revision.slice(7, 39)}`,
      entityType: 'ComponentMaskRevision',
      entityId: value.segmentationId,
      scopeId: value.draftId,
      payload: value,
      artifacts,
      now,
    });
    return value;
  }

  private findRevision(draftId: string, taskId: string, componentId: string, revision: string): ComponentMaskRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== 'ComponentMaskRevision') continue;
      const value = parseComponentMaskRevision(this.kernel.readRecord(ref).payload);
      if (value.taskId === taskId && value.componentId === componentId && value.revision === revision) return value;
    }
    throw componentMaskError('SEGMENTATION_REVISION_NOT_FOUND');
  }
}

function emptyEdit(): ComponentMaskRevision['editHistory'] {
  return { baseRevision: null, commands: [], appliedCommandCount: 0 };
}

function normalizedEntityId(draftId: string, taskId: string): string {
  return `normalized-image-${workspaceHash([draftId, taskId]).slice(7, 47)}`;
}

function segmentationId(draftId: string, taskId: string, componentId: string): string {
  return `component-alpha-${workspaceHash([draftId, taskId, componentId]).slice(7, 47)}`;
}

function manualSegmentationId(draftId: string, taskId: string, requirementId: string): string {
  return `component-manual-alpha-${workspaceHash([draftId, taskId, requirementId]).slice(7, 47)}`;
}

function sameInputHeads(a: ComponentMaskRevision['inputHeads'], b: ComponentMaskRevision['inputHeads']): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function sameMask(a: ComponentMaskRevision, b: ComponentMaskRevision): boolean {
  const clean = (value: ComponentMaskRevision) => {
    const { revision, parentRevision, createdAt, ...rest } = value;
    return rest;
  };
  return canonicalJson(clean(a)) === canonicalJson(clean(b));
}

function validTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw componentMaskError('SEGMENTATION_TIME_INVALID');
  return new Date(time).toISOString();
}
