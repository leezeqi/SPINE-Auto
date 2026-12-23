import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { isProductionRecordStale } from '../dependency-graph/production-records.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseComponentCropRevision, type ComponentCropRevision } from '../component-crop/contracts.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseComponentRevision, type ComponentRevision } from '../role-production/contracts/production.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import {
  parseComponentCoverageRevision,
  parsePublishedComponentRevision,
  publicationError,
  type ComponentCoverageRevision,
  type PublishedComponentRevision,
} from './contracts.ts';

export class ComponentPublicationService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  publish(input: {
    profile: TemplateProductionProfile;
    crop: ComponentCropRevision;
    componentId: string;
    userActionId: string;
    requirementView?: boolean;
    now?: string;
  }): { component: PublishedComponentRevision; coverage: ComponentCoverageRevision; staleObjectRefs: string[] } {
    if (!input.userActionId) throw publicationError('COMPONENT_PUBLICATION_USER_ACTION_REQUIRED');
    const profile = parseTemplateProductionProfile(input.profile);
    const crop = parseComponentCropRevision(input.crop);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile',
      entityId: templateProductionProfileEntityId(profile.templateId),
      scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    const cropRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentCropRevision', entityId: crop.cropId, scopeId: crop.draftId,
    });
    if (
      !profileRecord
      || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile)
      || !cropRecord
      || canonicalJson(parseComponentCropRevision(cropRecord.payload)) !== canonicalJson(crop)
      || crop.decision.status !== 'accepted'
      || crop.inputHeads.profileRevision !== profile.profileRevision
    ) {
      throw publicationError('COMPONENT_PUBLICATION_INPUT_HEAD_STALE');
    }
    const component = profile.deliveryComponents.find((entry) => entry.componentId === input.componentId);
    if (
      !component
      || crop.componentId !== component.componentId
      || crop.pixelOwnerId !== component.pixelOwnerId
      || profile.deliveryComponents.filter((entry) => entry.pixelOwnerId === component.pixelOwnerId).length !== 1
    ) {
      throw publicationError('COMPONENT_PUBLICATION_AUTHORITY_INVALID');
    }
    if (input.requirementView !== true && (component.lane !== 'character' || isSpecialized(profile, component.componentId))) {
      throw publicationError('COMPONENT_PUBLICATION_NOT_ORDINARY');
    }

    const current = this.readCurrent(crop.draftId, component.componentId);
    if (current?.sourceHeads.cropRevision === crop.revision) {
      const coverage = this.readCoverage(crop.draftId);
      if (!coverage) throw publicationError('COMPONENT_COVERAGE_CURRENT_MISSING');
      return { component: current, coverage, staleObjectRefs: current.replacement.staleObjectRefs };
    }
    const pngBytes = this.kernel.readPinnedArtifact(crop.outputArtifact);
    const checks = validatePublishedComponentPng(pngBytes, crop);
    checks.push({ checkId: 'SOURCE_CLOSURE', status: 'pass', evidenceValue: crop.revision });
    checks.sort((left, right) => compareUnicodeCodePoints(left.checkId, right.checkId));
    const staleObjectRefs = current ? downstreamStaleRefs(crop.draftId, component.componentId) : [];
    const core = {
      schemaVersion: 'published-component-revision-1' as const,
      publicationId: publicationEntityId(crop.draftId, component.componentId),
      parentRevision: current?.revision ?? null,
      draftId: crop.draftId,
      planRevision: crop.planRevision,
      taskId: crop.taskId,
      componentId: component.componentId,
      pixelOwnerId: component.pixelOwnerId,
      useIds: [...component.useIds],
      requirement: component.requirement,
      sourceHeads: {
        profileRevision: profile.profileRevision,
        normalizedImageRevision: crop.inputHeads.normalizedImageRevision,
        componentMaskRevision: crop.inputHeads.componentMaskRevision,
        cropRevision: crop.revision,
      },
      outputArtifact: crop.outputArtifact,
      geometry: {
        canvasWidth: crop.canvas.width,
        canvasHeight: crop.canvas.height,
        visibleX: crop.output.visibleBounds.x,
        visibleY: crop.output.visibleBounds.y,
        visibleWidth: crop.output.visibleBounds.width,
        visibleHeight: crop.output.visibleBounds.height,
        anchorX: crop.anchor.x,
        anchorY: crop.anchor.y,
        coordinateSpace: crop.geometryPolicy.coordinateSpace,
        attachmentBindingApplied: false as const,
      },
      technicalChecks: checks,
      acceptedByUserActionId: input.userActionId,
      replacement: { previousRevision: current?.revision ?? null, staleObjectRefs },
      contentResponsibility: 'user' as const,
      technical: { contentGateApplied: false as const, blocksProgress: false as const },
      createdAt: validTime(input.now),
    };
    const published = parsePublishedComponentRevision({ ...core, revision: workspaceHash(core) });
    const coverage = this.buildCoverage(profile, published, staleObjectRefs, input.now);
    const projection = legacyProjection(published, crop, profile);
    commitRoleProductionRecords(this.kernel, {
      commandId: `publish-component-${published.revision.slice(7, 39)}`,
      scopeId: crop.draftId,
      records: [
        { entityType: 'PublishedComponentRevision', entityId: published.publicationId, payload: published },
        { entityType: 'ComponentRevision', entityId: component.componentId, payload: projection },
        { entityType: 'ComponentCoverageRevision', entityId: coverage.coverageId, payload: coverage },
      ],
      now: input.now,
    });
    return { component: published, coverage, staleObjectRefs };
  }

  readCurrent(draftId: string, componentId: string): PublishedComponentRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'PublishedComponentRevision', entityId: publicationEntityId(draftId, componentId), scopeId: draftId,
    });
    return record ? parsePublishedComponentRevision(record.payload) : null;
  }

  readCoverage(draftId: string): ComponentCoverageRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ComponentCoverageRevision', entityId: coverageEntityId(draftId), scopeId: draftId,
    });
    return record ? parseComponentCoverageRevision(record.payload) : null;
  }

  listHistory(draftId: string, componentId: string): PublishedComponentRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? [])
      .filter((entry) => entry.entityType === 'PublishedComponentRevision')
      .map((entry) => parsePublishedComponentRevision(this.kernel.readRecord(entry).payload))
      .filter((entry) => entry.componentId === componentId)
      .sort((left, right) => compareUnicodeCodePoints(left.createdAt, right.createdAt));
  }

  private buildCoverage(
    profile: TemplateProductionProfile,
    published: PublishedComponentRevision,
    staleObjectRefs: string[],
    now?: string,
  ): ComponentCoverageRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', published.draftId));
    const current = this.readCoverage(published.draftId);
    const entriesByComponent = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry]));
    for (const ref of snapshot.index?.currentRecordHeads ?? []) {
      if (ref.entityType !== 'PublishedComponentRevision') continue;
      const value = parsePublishedComponentRevision(this.kernel.readRecord(ref).payload);
      if (value.sourceHeads.profileRevision === profile.profileRevision) {
        const component = profile.deliveryComponents.find((entry) => entry.componentId === value.componentId);
        if (component) entriesByComponent.set(value.componentId, { componentId: value.componentId, requirement: component.requirement, status: isProductionRecordStale(this.kernel, { draftId: published.draftId, templateId: profile.templateId }, 'PublishedComponentRevision', value.revision) ? 'stale' : 'available', revisionId: value.revision });
      }
    }
    const publishedProfileComponent = profile.deliveryComponents.find((entry) => entry.componentId === published.componentId)!;
    entriesByComponent.set(published.componentId, { componentId: published.componentId, requirement: publishedProfileComponent.requirement, status: 'available', revisionId: published.revision });
    const entries = profile.deliveryComponents.map((component) => entriesByComponent.get(component.componentId) ?? ({
      componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null,
    })).sort((left, right) => compareUnicodeCodePoints(left.componentId, right.componentId));
    const core = {
      schemaVersion: 'component-coverage-revision-1' as const,
      coverageId: coverageEntityId(published.draftId),
      parentRevision: current?.revision ?? null,
      draftId: published.draftId,
      profileRevision: profile.profileRevision,
      triggerComponentRevision: published.revision,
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
}

export function validatePublishedComponentPng(bytes: Uint8Array, crop: ComponentCropRevision) {
  let decoded;
  try {
    decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true });
  } catch {
    throw publicationError('COMPONENT_PUBLICATION_PNG_INVALID');
  }
  if (hashBytes(bytes) !== crop.outputArtifact.sha256 || bytes.byteLength !== crop.outputArtifact.byteLength) {
    throw publicationError('COMPONENT_PUBLICATION_HASH_MISMATCH');
  }
  if (decoded.width !== crop.canvas.width || decoded.height !== crop.canvas.height) {
    throw publicationError('COMPONENT_PUBLICATION_CANVAS_MISMATCH');
  }
  if (decoded.rgbaHash !== crop.output.rgbaHash) throw publicationError('COMPONENT_PUBLICATION_METADATA_MISMATCH');
  return [
    { checkId: 'ARTIFACT_HASH', status: 'pass' as const, evidenceValue: crop.outputArtifact.sha256 },
    { checkId: 'CANVAS_MATCH', status: 'pass' as const, evidenceValue: `${decoded.width}x${decoded.height}` },
    { checkId: 'METADATA_MATCH', status: 'pass' as const, evidenceValue: decoded.rgbaHash },
    { checkId: 'PNG_DECODE', status: 'pass' as const, evidenceValue: 'rgba8-straight' },
  ];
}

function legacyProjection(published: PublishedComponentRevision, crop: ComponentCropRevision, profile: TemplateProductionProfile): ComponentRevision {
  const dependencies = [
    { entityType: 'ComponentCropRevision', entityId: crop.cropId, revisionId: crop.revision, sha256: crop.outputArtifact.sha256 },
    { entityType: 'ComponentMaskRevision', entityId: `component-alpha-${workspaceHash([published.draftId, published.taskId, published.componentId]).slice(7, 47)}`, revisionId: published.sourceHeads.componentMaskRevision, sha256: published.sourceHeads.componentMaskRevision },
    { entityType: 'NormalizedProductionImage', entityId: `normalized-image-${workspaceHash([published.draftId, published.taskId]).slice(7, 47)}`, revisionId: published.sourceHeads.normalizedImageRevision, sha256: published.sourceHeads.normalizedImageRevision },
    { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), revisionId: published.sourceHeads.profileRevision, sha256: published.sourceHeads.profileRevision },
  ].sort((left, right) => compareUnicodeCodePoints([left.entityType, left.entityId, left.revisionId].join('\0'), [right.entityType, right.entityId, right.revisionId].join('\0')));
  return parseComponentRevision({
    schemaVersion: 'component-revision-v3-1',
    componentId: published.componentId,
    revision: published.revision,
    png: published.outputArtifact,
    mask: null,
    sourceTaskId: published.taskId,
    sourceRevisionId: published.sourceHeads.cropRevision,
    geometry: {
      x: published.geometry.visibleX,
      y: published.geometry.visibleY,
      width: published.geometry.visibleWidth,
      height: published.geometry.visibleHeight,
      anchorX: published.geometry.anchorX,
      anchorY: published.geometry.anchorY,
    },
    technicalStatus: 'available',
    userSelection: 'pinned',
    dependencies,
    sha256: published.outputArtifact.sha256,
  });
}

function isSpecialized(profile: TemplateProductionProfile, componentId: string): boolean {
  return profile.specialPartRules.rules.some((entry) => entry.componentId === componentId)
    || profile.weaponProfiles.some((entry) => entry.componentIds.includes(componentId))
    || profile.effectRules.some((entry) => entry.componentIds.includes(componentId));
}

function downstreamStaleRefs(draftId: string, componentId: string): string[] {
  return [
    `assembly-preview:${draftId}`,
    `export-snapshot:${draftId}`,
    `result-summary:${draftId}`,
    `component-summary:${draftId}:${componentId}`,
  ].sort(compareUnicodeCodePoints);
}

function publicationEntityId(draftId: string, componentId: string): string {
  return `published-component-${workspaceHash([draftId, componentId]).slice(7, 47)}`;
}

function coverageEntityId(draftId: string): string {
  return `component-coverage-${workspaceHash(draftId).slice(7, 47)}`;
}

function validTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw publicationError('COMPONENT_PUBLICATION_TIME_INVALID');
  return new Date(time).toISOString();
}
