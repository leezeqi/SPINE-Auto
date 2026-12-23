import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseComponentCoverageRevision, type ComponentCoverageRevision } from '../component-revisions/contracts.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseSpatialRegistrationRevision, type SpatialRegistrationRevision } from '../spatial-registration/contracts.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { renderWeaponAssembly } from './assembly.ts';
import { parseWeaponRevision, parseWeaponSegmentRevision, weaponContractError, type WeaponRevision, type WeaponSegmentRevision } from './contracts.ts';

export type WeaponSegmentInput = {
  componentIds: string[];
  pngBytes: Uint8Array;
  sourceRevision: string;
  offsetX: number;
  offsetY: number;
  anchorX: number;
  anchorY: number;
  maskSource: WeaponSegmentRevision['maskSource'];
  registration?: SpatialRegistrationRevision | null;
  evidenceRefs: string[];
};

type WeaponContext = {
  profile: TemplateProductionProfile;
  plan: ProductionPlan;
  weapon: TemplateProductionProfile['weaponProfiles'][number];
  task: ProductionPlan['tasks'][number];
  useIds: string[];
};

export class WeaponProductionService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  create(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    weaponId: string;
    masterPngBytes: Uint8Array;
    masterSourceRevision: string;
    segments: WeaponSegmentInput[];
    userActionId: string;
    now?: string;
  }): WeaponRevision {
    if (!input.userActionId || !/^sha256-[a-f0-9]{64}$/u.test(input.masterSourceRevision)) throw weaponContractError('WEAPON_CREATE_INPUT_INVALID');
    const context = this.context(input.profile, input.plan, input.weaponId);
    if (this.readCurrent(context.plan.draftId, input.weaponId)) throw weaponContractError('WEAPON_CURRENT_EXISTS');
    assertSegmentsAreNotAllIdentical(input.segments.map((entry) => entry.pngBytes));
    const segments = this.buildSegments(context, input.segments, input.userActionId, input.now);
    const assembly = renderWeaponAssembly({
      masterPngBytes: input.masterPngBytes,
      segments: input.segments.map((entry, ordinal) => ({ pngBytes: entry.pngBytes, ordinal, offsetX: entry.offsetX, offsetY: entry.offsetY })),
    });
    return this.commitWeapon(context, {
      current: null,
      masterPngBytes: input.masterPngBytes,
      masterSourceRevision: input.masterSourceRevision,
      segments,
      segmentBytes: input.segments.map((entry) => entry.pngBytes),
      assembly,
      replacedSegmentOrdinal: null,
      userActionId: input.userActionId,
      now: input.now,
    });
  }

  replaceSegment(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    weaponId: string;
    ordinal: number;
    segment: WeaponSegmentInput;
    expectedCurrentRevision: string;
    userActionId: string;
    now?: string;
  }): WeaponRevision {
    if (!input.userActionId) throw weaponContractError('WEAPON_USER_ACTION_REQUIRED');
    const context = this.context(input.profile, input.plan, input.weaponId);
    const current = this.readCurrent(context.plan.draftId, input.weaponId);
    if (!current || current.revision !== input.expectedCurrentRevision) throw weaponContractError('WEAPON_HEAD_CONFLICT');
    if (!Number.isInteger(input.ordinal) || input.ordinal < 0 || input.ordinal >= current.segmentRevisionIds.length) throw weaponContractError('WEAPON_SEGMENT_ORDINAL_INVALID');
    const previousSegments = current.segmentRevisionIds.map((revision) => this.findSegment(current.draftId, current.weaponId, revision));
    const expectedComponents = previousSegments[input.ordinal].componentIds;
    if (canonicalJson([...input.segment.componentIds].sort(compareUnicodeCodePoints)) !== canonicalJson(expectedComponents)) {
      throw weaponContractError('WEAPON_SEGMENT_COMPONENT_MISMATCH');
    }
    const replacement = this.buildSegment(context, input.segment, input.ordinal, input.userActionId, input.now);
    const segments = previousSegments.map((entry, ordinal) => ordinal === input.ordinal ? replacement : entry);
    const segmentBytes = segments.map((entry, ordinal) => ordinal === input.ordinal
      ? input.segment.pngBytes
      : this.kernel.readPinnedArtifact(entry.artifact));
    assertSegmentsAreNotAllIdentical(segmentBytes);
    const masterPngBytes = this.kernel.readPinnedArtifact(current.master.artifact);
    const assembly = renderWeaponAssembly({
      masterPngBytes,
      segments: segments.map((entry, ordinal) => ({
        pngBytes: segmentBytes[ordinal], ordinal, offsetX: entry.placement.offsetX, offsetY: entry.placement.offsetY,
      })),
    });
    return this.commitWeapon(context, {
      current,
      masterPngBytes,
      masterSourceRevision: current.master.sourceRevision,
      segments,
      segmentBytes,
      assembly,
      replacedSegmentOrdinal: input.ordinal,
      userActionId: input.userActionId,
      now: input.now,
    });
  }

  readCurrent(draftId: string, weaponId: string): WeaponRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'WeaponRevision', entityId: weaponEntityId(draftId, weaponId), scopeId: draftId,
    });
    return record ? parseWeaponRevision(record.payload) : null;
  }

  listHistory(draftId: string, weaponId: string): WeaponRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? [])
      .filter((entry) => entry.entityType === 'WeaponRevision')
      .map((entry) => parseWeaponRevision(this.kernel.readRecord(entry).payload))
      .filter((entry) => entry.weaponId === weaponId)
      .sort((left, right) => compareUnicodeCodePoints(left.createdAt, right.createdAt));
  }

  private context(profileInput: TemplateProductionProfile, planInput: ProductionPlan, weaponId: string): WeaponContext {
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
      throw weaponContractError('WEAPON_INPUT_HEAD_STALE');
    }
    const weapon = profile.weaponProfiles.find((entry) => entry.weaponId === weaponId);
    if (!weapon) throw weaponContractError('WEAPON_PROFILE_UNKNOWN');
    if (profile.weaponProfiles.filter((entry) => entry.pixelOwnerId === weapon.pixelOwnerId).length !== 1) throw weaponContractError('WEAPON_PIXEL_OWNER_DUPLICATE');
    const owners = plan.componentOwners.filter((entry) => weapon.componentIds.includes(entry.componentId));
    const taskIds = [...new Set(owners.map((entry) => entry.taskId))];
    const task = taskIds.length === 1 ? plan.tasks.find((entry) => entry.task.taskId === taskIds[0]) : null;
    if (!task || task.task.kind !== 'weapon' || canonicalJson(task.targetComponentIds) !== canonicalJson(weapon.componentIds) || canonicalJson(task.task.strategyChain) !== canonicalJson(weapon.strategyChain)) {
      throw weaponContractError('WEAPON_PLAN_BINDING_INVALID');
    }
    const useIds = [...new Set(weapon.componentIds.flatMap((componentId) => profile.deliveryComponents.find((entry) => entry.componentId === componentId)?.useIds ?? []))].sort(compareUnicodeCodePoints);
    if (weapon.kind === 'projectile' && weapon.relationIds.length === 0) throw weaponContractError('WEAPON_PROJECTILE_RELATION_REQUIRED');
    return { profile, plan, weapon, task, useIds };
  }

  private buildSegments(context: WeaponContext, inputs: WeaponSegmentInput[], userActionId: string, now?: string): WeaponSegmentRevision[] {
    if (!Array.isArray(inputs) || inputs.length < 1) throw weaponContractError('WEAPON_SEGMENTS_REQUIRED');
    const canonicalComponents = context.weapon.componentIds;
    const covered = inputs.flatMap((entry) => entry.componentIds).sort(compareUnicodeCodePoints);
    if (new Set(covered).size !== covered.length || canonicalJson(covered) !== canonicalJson(canonicalComponents)) throw weaponContractError('WEAPON_SEGMENT_COVERAGE_INVALID');
    if ((context.weapon.kind === 'complete' || context.weapon.kind === 'shared-complete') && inputs.length !== 1) throw weaponContractError('WEAPON_COMPLETE_UNIT_COUNT_INVALID');
    if (context.weapon.kind === 'split-composite' && (inputs.length !== canonicalComponents.length || inputs.some((entry, index) => canonicalJson(entry.componentIds) !== canonicalJson([canonicalComponents[index]])))) {
      throw weaponContractError('WEAPON_SPLIT_ORDER_INVALID');
    }
    return inputs.map((entry, ordinal) => this.buildSegment(context, entry, ordinal, userActionId, now));
  }

  private buildSegment(context: WeaponContext, input: WeaponSegmentInput, ordinal: number, userActionId: string, now?: string): WeaponSegmentRevision {
    if (!/^sha256-[a-f0-9]{64}$/u.test(input.sourceRevision) || !userActionId) throw weaponContractError('WEAPON_SEGMENT_SOURCE_INVALID');
    const componentIds = [...input.componentIds].sort(compareUnicodeCodePoints);
    if (componentIds.some((entry) => !context.weapon.componentIds.includes(entry))) throw weaponContractError('WEAPON_SEGMENT_COMPONENT_UNKNOWN');
    let registrationRevision: string | null = null;
    if (input.maskSource === 'template-registration') {
      if (context.weapon.kind === 'mesh-deformed') throw weaponContractError('WEAPON_MESH_TEMPLATE_MASK_FORBIDDEN');
      if (!input.registration) throw weaponContractError('WEAPON_SEGMENT_REGISTRATION_REQUIRED');
      const registration = parseSpatialRegistrationRevision(input.registration);
      const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'SpatialRegistrationRevision', entityId: registration.registrationId, scopeId: registration.draftId });
      if (!record || canonicalJson(parseSpatialRegistrationRevision(record.payload)) !== canonicalJson(registration) || registration.decision !== 'usable' || !registration.maskReuseAllowed || !componentIds.includes(registration.componentId)) {
        throw weaponContractError('WEAPON_SEGMENT_REGISTRATION_INVALID');
      }
      registrationRevision = registration.revision;
    } else if (input.registration) {
      throw weaponContractError('WEAPON_SEGMENT_REGISTRATION_UNEXPECTED');
    }
    const sha256 = hashBytes(input.pngBytes);
    const artifact = { artifactRef: `cas:${sha256}`, sha256, mediaType: 'image/png', byteLength: input.pngBytes.byteLength };
    const current = this.readCurrentSegment(context.plan.draftId, context.weapon.weaponId, ordinal);
    const core = {
      schemaVersion: 'weapon-segment-revision-1' as const,
      segmentId: segmentEntityId(context.plan.draftId, context.weapon.weaponId, ordinal),
      parentRevision: current?.revision ?? null,
      draftId: context.plan.draftId,
      weaponId: context.weapon.weaponId,
      ordinal,
      componentIds,
      sourceRevision: input.sourceRevision,
      artifact,
      placement: { offsetX: input.offsetX, offsetY: input.offsetY, anchorX: input.anchorX, anchorY: input.anchorY },
      maskSource: input.maskSource,
      registrationRevision,
      evidenceRefs: [...new Set(input.evidenceRefs)].sort(compareUnicodeCodePoints),
      userActionId,
      createdAt: validTime(now),
    };
    return parseWeaponSegmentRevision({ ...core, revision: workspaceHash(core) });
  }

  private commitWeapon(context: WeaponContext, input: {
    current: WeaponRevision | null;
    masterPngBytes: Uint8Array;
    masterSourceRevision: string;
    segments: WeaponSegmentRevision[];
    segmentBytes: Uint8Array[];
    assembly: ReturnType<typeof renderWeaponAssembly>;
    replacedSegmentOrdinal: number | null;
    userActionId: string;
    now?: string;
  }): WeaponRevision {
    const masterSha = hashBytes(input.masterPngBytes);
    const assemblySha = hashBytes(input.assembly.pngBytes);
    const pointer = (sha256: string, bytes: Uint8Array) => ({ artifactRef: `cas:${sha256}`, sha256, mediaType: 'image/png', byteLength: bytes.byteLength });
    const staleObjectRefs = input.current ? [
      `export-snapshot:${context.plan.draftId}`,
      `result-summary:${context.plan.draftId}`,
      `weapon-assembly:${context.plan.draftId}:${context.weapon.weaponId}`,
    ].sort(compareUnicodeCodePoints) : [];
    const core = {
      schemaVersion: 'weapon-revision-1' as const,
      weaponRevisionId: weaponEntityId(context.plan.draftId, context.weapon.weaponId),
      parentRevision: input.current?.revision ?? null,
      draftId: context.plan.draftId,
      inputHeads: {
        profileRevision: context.profile.profileRevision,
        planRevision: context.plan.planRevision,
        taskId: context.task.task.taskId,
        identityRevision: context.plan.identityRevision,
      },
      weaponId: context.weapon.weaponId,
      kind: context.weapon.kind,
      pixelOwnerId: context.weapon.pixelOwnerId,
      componentIds: context.weapon.componentIds,
      useIds: context.useIds,
      relationIds: context.weapon.relationIds,
      requirement: context.weapon.requirement,
      master: { sourceRevision: input.masterSourceRevision, artifact: pointer(masterSha, input.masterPngBytes), preserved: true as const },
      segmentRevisionIds: input.segments.map((entry) => entry.revision),
      assembly: {
        artifact: pointer(assemblySha, input.assembly.pngBytes),
        width: input.assembly.width,
        height: input.assembly.height,
        rgbaHash: input.assembly.rgbaHash,
        algorithm: input.assembly.algorithm,
        technicalStatus: 'pass' as const,
      },
      productionUnitCount: input.segments.length,
      policy: {
        sharedPixelsProducedOnce: context.weapon.kind === 'shared-complete',
        profileComponentOrderApplied: true as const,
        planarTemplateMaskAllowed: context.weapon.kind !== 'mesh-deformed',
        contentGateApplied: false as const,
      },
      replacement: {
        previousRevision: input.current?.revision ?? null,
        replacedSegmentOrdinal: input.replacedSegmentOrdinal,
        staleObjectRefs,
      },
      acceptedByUserActionId: input.userActionId,
      contentResponsibility: 'user' as const,
      createdAt: validTime(input.now),
    };
    const weapon = parseWeaponRevision({ ...core, revision: workspaceHash(core) });
    const coverage = buildCoverage(this.kernel, context.profile, weapon, input.now);
    const changedSegments = input.segments.filter((segment) => !input.current || !input.current.segmentRevisionIds.includes(segment.revision));
    const records = [
      ...changedSegments.map((segment) => ({ entityType: 'WeaponSegmentRevision' as const, entityId: segment.segmentId, payload: segment })),
      { entityType: 'WeaponRevision' as const, entityId: weapon.weaponRevisionId, payload: weapon },
      { entityType: 'ComponentCoverageRevision' as const, entityId: coverage.coverageId, payload: coverage },
    ];
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', weapon.draftId));
    const existing = new Set(snapshot.index?.artifactRefs.map((entry) => entry.sha256) ?? []);
    const artifacts: Array<{ bytes: Uint8Array; mediaType: string }> = [];
    const add = (bytes: Uint8Array) => { const sha = hashBytes(bytes); if (!existing.has(sha)) { existing.add(sha); artifacts.push({ bytes, mediaType: 'image/png' }); } };
    add(input.masterPngBytes);
    changedSegments.forEach((segment) => add(input.segmentBytes[input.segments.findIndex((entry) => entry.revision === segment.revision)]));
    add(input.assembly.pngBytes);
    commitRoleProductionRecords(this.kernel, {
      commandId: `weapon-revision-${weapon.revision.slice(7, 39)}`,
      scopeId: weapon.draftId,
      records,
      artifacts,
      now: input.now,
    });
    return weapon;
  }

  private readCurrentSegment(draftId: string, weaponId: string, ordinal: number): WeaponSegmentRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'WeaponSegmentRevision', entityId: segmentEntityId(draftId, weaponId, ordinal), scopeId: draftId,
    });
    return record ? parseWeaponSegmentRevision(record.payload) : null;
  }

  private findSegment(draftId: string, weaponId: string, revision: string): WeaponSegmentRevision {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== 'WeaponSegmentRevision') continue;
      const value = parseWeaponSegmentRevision(this.kernel.readRecord(ref).payload);
      if (value.weaponId === weaponId && value.revision === revision) return value;
    }
    throw weaponContractError('WEAPON_SEGMENT_REVISION_MISSING');
  }
}

function buildCoverage(kernel: WorkspaceKernel, profile: TemplateProductionProfile, weapon: WeaponRevision, now?: string): ComponentCoverageRevision {
  const coverageId = `component-coverage-${workspaceHash(weapon.draftId).slice(7, 47)}`;
  const record = readCurrentRoleProductionRecord(kernel, {
    entityType: 'ComponentCoverageRevision', entityId: coverageId, scopeId: weapon.draftId,
  });
  const current = record ? parseComponentCoverageRevision(record.payload) : null;
  const existing = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry]));
  const entries = profile.deliveryComponents.map((component) => weapon.componentIds.includes(component.componentId)
    ? { componentId: component.componentId, requirement: component.requirement, status: 'available' as const, revisionId: weapon.revision }
    : existing.get(component.componentId) ?? { componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null })
    .sort((left, right) => compareUnicodeCodePoints(left.componentId, right.componentId));
  const core = {
    schemaVersion: 'component-coverage-revision-1' as const,
    coverageId,
    parentRevision: current?.revision ?? null,
    draftId: weapon.draftId,
    profileRevision: profile.profileRevision,
    triggerComponentRevision: weapon.revision,
    entries,
    counts: {
      available: entries.filter((entry) => entry.status === 'available').length,
      failed: entries.filter((entry) => entry.status === 'failed').length,
      skipped: entries.filter((entry) => entry.status === 'skipped').length,
      missing: entries.filter((entry) => entry.status === 'missing').length,
      stale: entries.filter((entry) => entry.status === 'stale').length,
    },
    staleObjectRefs: weapon.replacement.staleObjectRefs,
    createdAt: validTime(now),
  };
  return parseComponentCoverageRevision({ ...core, revision: workspaceHash(core) });
}

function weaponEntityId(draftId: string, weaponId: string): string { return `weapon-${workspaceHash([draftId, weaponId]).slice(7, 47)}`; }
function segmentEntityId(draftId: string, weaponId: string, ordinal: number): string { return `weapon-segment-${workspaceHash([draftId, weaponId, ordinal]).slice(7, 47)}`; }
function validTime(value?: string): string { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw weaponContractError('WEAPON_TIME_INVALID'); return new Date(time).toISOString(); }
function assertSegmentsAreNotAllIdentical(segments: Uint8Array[]): void {
  if (segments.length > 1 && new Set(segments.map((entry) => hashBytes(entry))).size === 1) throw weaponContractError('WEAPON_SEGMENT_ARTIFACTS_ALL_IDENTICAL');
}
