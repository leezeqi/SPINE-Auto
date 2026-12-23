import { canonicalJson } from '../contracts/canonical.ts';
import { parseVerifiedMaskRevision } from '../background-removal/contracts.ts';
import { parseComponentDetectionRevision } from '../component-detection/contracts.ts';
import { parseComponentMaskRevision, type ComponentMaskRevision } from '../component-segmentation/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseNormalizedProductionImage, type NormalizedProductionImage } from '../image-processing/normalizedProductionImage.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { cropContractError, parseComponentCropRevision, type ComponentCropRevision } from './contracts.ts';
import { renderComponentCrop, type CropEditCommand, type CropRenderResult } from './renderer.ts';

type CropContext = {
  profile: TemplateProductionProfile;
  normalized: NormalizedProductionImage;
  mask: ComponentMaskRevision;
  component: TemplateProductionProfile['deliveryComponents'][number];
};

export class ComponentCropService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  create(input: {
    profile: TemplateProductionProfile;
    normalizedImage: NormalizedProductionImage;
    componentMask: ComponentMaskRevision;
    componentId: string;
    commands?: CropEditCommand[];
    now?: string;
  }): ComponentCropRevision {
    const context = this.context(input.profile, input.normalizedImage, input.componentMask, input.componentId);
    return this.renderAndCommit(context, input.commands ?? [], input.now);
  }

  edit(input: {
    profile: TemplateProductionProfile;
    normalizedImage: NormalizedProductionImage;
    componentMask: ComponentMaskRevision;
    componentId: string;
    baseRevision: string;
    commands: CropEditCommand[];
    expectedCurrentRevision: string;
    now?: string;
  }): ComponentCropRevision {
    const context = this.context(input.profile, input.normalizedImage, input.componentMask, input.componentId);
    const current = this.readCurrent(context.normalized.draftId, context.normalized.taskId, input.componentId);
    if (!current || current.revision !== input.expectedCurrentRevision) throw cropContractError('COMPONENT_CROP_HEAD_CONFLICT');
    const base = this.findRevision(context.normalized.draftId, context.normalized.taskId, input.componentId, input.baseRevision);
    const expectedHeads = inputHeads(context);
    if (canonicalJson(base.inputHeads) !== canonicalJson(expectedHeads) || base.pixelOwnerId !== context.component.pixelOwnerId) {
      throw cropContractError('COMPONENT_CROP_EDIT_BASE_STALE');
    }
    return this.renderAndCommit(context, input.commands, input.now);
  }

  preview(input: {
    profile: TemplateProductionProfile;
    normalizedImage: NormalizedProductionImage;
    componentMask: ComponentMaskRevision;
    componentId: string;
    commands: CropEditCommand[];
  }): CropRenderResult {
    const context = this.context(input.profile, input.normalizedImage, input.componentMask, input.componentId);
    return this.render(context, input.commands);
  }

  accept(draftId: string, taskId: string, componentId: string, userActionId: string, now?: string): ComponentCropRevision {
    if (!userActionId) throw cropContractError('COMPONENT_CROP_USER_ACTION_REQUIRED');
    const current = this.readCurrent(draftId, taskId, componentId);
    if (!current) throw cropContractError('COMPONENT_CROP_CURRENT_MISSING');
    if (current.decision.status === 'accepted' && current.decision.userActionId === userActionId) return current;
    const core = {
      ...current,
      parentRevision: current.revision,
      decision: { status: 'accepted' as const, userActionId },
      createdAt: validTime(now),
    };
    delete (core as Partial<ComponentCropRevision>).revision;
    return this.commit(parseComponentCropRevision({ ...core, revision: workspaceHash(core) }), null, now);
  }

  readCurrent(draftId: string, taskId: string, componentId: string): ComponentCropRevision | null {
    const entityId = cropEntityId(draftId, taskId, componentId);
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentCropRevision', entityId, scopeId: draftId,
    });
    return record ? parseComponentCropRevision(record.payload) : null;
  }

  private context(
    profileInput: TemplateProductionProfile,
    normalizedInput: NormalizedProductionImage,
    maskInput: ComponentMaskRevision,
    componentId: string,
  ): CropContext {
    const profile = parseTemplateProductionProfile(profileInput);
    const normalized = parseNormalizedProductionImage(normalizedInput);
    const mask = parseComponentMaskRevision(maskInput);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile',
      entityId: templateProductionProfileEntityId(profile.templateId),
      scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    const normalizedRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'NormalizedProductionImage', entityId: normalized.normalizedImageId, scopeId: normalized.draftId,
    });
    const maskRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentMaskRevision', entityId: mask.segmentationId, scopeId: mask.draftId,
    });
    if (
      !profileRecord
      || parseTemplateProductionProfile(profileRecord.payload).profileRevision !== profile.profileRevision
      || !normalizedRecord
      || canonicalJson(parseNormalizedProductionImage(normalizedRecord.payload)) !== canonicalJson(normalized)
      || !maskRecord
      || canonicalJson(parseComponentMaskRevision(maskRecord.payload)) !== canonicalJson(mask)
      || normalized.draftId !== mask.draftId
      || normalized.taskId !== mask.taskId
      || normalized.planRevision !== mask.planRevision
      || profile.profileRevision !== mask.inputHeads.profileRevision
    ) {
      throw cropContractError('COMPONENT_CROP_INPUT_HEAD_STALE');
    }
    if (!mask.inputHeads.foregroundMaskRevision || !mask.inputHeads.detectionRevision) throw cropContractError('COMPONENT_CROP_MANUAL_SOURCE_REQUIRES_TARGET');
    const foreground = this.findInputRevision(mask.draftId, 'MaskRevision', mask.inputHeads.foregroundMaskRevision, parseVerifiedMaskRevision);
    const detection = this.findInputRevision(mask.draftId, 'ComponentDetectionRevision', mask.inputHeads.detectionRevision, parseComponentDetectionRevision);
    if (
      foreground.taskId !== normalized.taskId
      || foreground.inputHead.normalizedImageRevision !== normalized.revision
      || detection.taskId !== normalized.taskId
      || detection.inputHeads.normalizedImageRevision !== normalized.revision
      || detection.inputHeads.profileRevision !== profile.profileRevision
    ) {
      throw cropContractError('COMPONENT_CROP_INPUT_HEAD_STALE');
    }
    const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
    if (!component || mask.componentId !== componentId || mask.pixelOwnerId !== component.pixelOwnerId) {
      throw cropContractError('COMPONENT_CROP_COMPONENT_AUTHORITY_INVALID');
    }
    return { profile, normalized, mask, component };
  }

  private render(context: CropContext, commands: CropEditCommand[]): CropRenderResult {
    return renderComponentCrop({
      sourcePngBytes: this.kernel.readPinnedArtifact(context.normalized.normalizedArtifact),
      maskPngBytes: this.kernel.readPinnedArtifact(context.mask.maskArtifact),
      geometryPolicy: context.component.geometryPolicy,
      commands,
    });
  }

  private renderAndCommit(context: CropContext, commands: CropEditCommand[], now?: string): ComponentCropRevision {
    const output = this.render(context, commands);
    const current = this.readCurrent(context.normalized.draftId, context.normalized.taskId, context.component.componentId);
    const sha256 = hashBytes(output.pngBytes);
    const core = {
      schemaVersion: 'component-crop-revision-1' as const,
      cropId: cropEntityId(context.normalized.draftId, context.normalized.taskId, context.component.componentId),
      parentRevision: current?.revision ?? null,
      draftId: context.normalized.draftId,
      planRevision: context.normalized.planRevision,
      taskId: context.normalized.taskId,
      componentId: context.component.componentId,
      pixelOwnerId: context.component.pixelOwnerId,
      inputHeads: inputHeads(context),
      geometryPolicy: {
        canvasWidth: context.component.geometryPolicy.canvasWidth,
        canvasHeight: context.component.geometryPolicy.canvasHeight,
        padding: context.component.geometryPolicy.padding,
        allowTouchingEdge: context.component.geometryPolicy.allowTouchingEdge,
        coordinateSpace: context.component.geometryPolicy.coordinateSpace,
      },
      sourceBounds: output.sourceBounds,
      paddedSourceBounds: output.paddedSourceBounds,
      canvas: {
        width: output.width,
        height: output.height,
        coordinateUnits: 'source-pixel' as const,
        devicePixelRatioIndependent: true as const,
      },
      anchor: output.anchor,
      forward: output.forward,
      inverse: output.inverse,
      commands,
      outputArtifact: { artifactRef: `cas:${sha256}`, sha256, mediaType: 'image/png', byteLength: output.pngBytes.byteLength },
      output: {
        visibleBounds: output.visibleBounds,
        rgbaHash: output.rgbaHash,
        alphaHash: output.alphaHash,
        ...output.stats,
      },
      renderer: {
        id: 'component-crop-renderer-v1' as const,
        version: '1.0.0' as const,
        commandHash: workspaceHash(commands),
        sourceEvidenceRefs: [
          'assets/project/moonrailgun-image-master/app/lib/image-cropper.ts#sha256-c46a9d17acafbaa4268cf677f150a566663491ccdf302727bc327b2cf07fb690',
        ],
        previewAndExportSame: true as const,
      },
      decision: { status: 'pending' as const, userActionId: null },
      technical: { contentGateApplied: false as const, blocksProgress: false as const },
      createdAt: validTime(now),
    };
    const value = parseComponentCropRevision({ ...core, revision: workspaceHash(core) });
    if (current && sameCrop(current, value)) return current;
    return this.commit(value, output.pngBytes, now);
  }

  private commit(value: ComponentCropRevision, bytes: Uint8Array | null, now?: string): ComponentCropRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', value.draftId));
    const artifacts = bytes && !snapshot.index?.artifactRefs.some((entry) => entry.sha256 === value.outputArtifact.sha256)
      ? [{ bytes, mediaType: 'image/png' }]
      : [];
    commitRoleProductionRecord(this.kernel, {
      commandId: `component-crop-${value.revision.slice(7, 39)}`,
      entityType: 'ComponentCropRevision', entityId: value.cropId, scopeId: value.draftId, payload: value, artifacts, now,
    });
    return value;
  }

  private findInputRevision<T>(draftId: string, entityType: 'MaskRevision' | 'ComponentDetectionRevision', revision: string, parser: (value: unknown) => T): T {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== entityType) continue;
      const value = parser(this.kernel.readRecord(ref).payload) as T & { revision?: string };
      if (value.revision === revision) return value;
    }
    throw cropContractError('COMPONENT_CROP_INPUT_REVISION_MISSING');
  }

  private findRevision(draftId: string, taskId: string, componentId: string, revision: string): ComponentCropRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== 'ComponentCropRevision') continue;
      const value = parseComponentCropRevision(this.kernel.readRecord(ref).payload);
      if (value.taskId === taskId && value.componentId === componentId && value.revision === revision) return value;
    }
    throw cropContractError('COMPONENT_CROP_REVISION_NOT_FOUND');
  }
}

function inputHeads(context: CropContext): ComponentCropRevision['inputHeads'] {
  return {
    profileRevision: context.profile.profileRevision,
    normalizedImageRevision: context.normalized.revision,
    componentMaskRevision: context.mask.revision,
  };
}

function cropEntityId(draftId: string, taskId: string, componentId: string): string {
  return `component-crop-${workspaceHash([draftId, taskId, componentId]).slice(7, 47)}`;
}

function sameCrop(a: ComponentCropRevision, b: ComponentCropRevision): boolean {
  const clean = (value: ComponentCropRevision) => {
    const { revision, parentRevision, createdAt, ...rest } = value;
    return rest;
  };
  return canonicalJson(clean(a)) === canonicalJson(clean(b));
}

function validTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw cropContractError('COMPONENT_CROP_TIME_INVALID');
  return new Date(time).toISOString();
}
