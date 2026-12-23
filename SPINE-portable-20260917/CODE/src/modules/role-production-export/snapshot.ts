import { ComponentRequirementSelectionService } from '../component-revisions/requirement-selection.ts';
import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseResultSummaryRevision, type ResultSummaryRevision } from '../result-summary/contracts.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { exportContractError, parseRoleProductionExportSnapshot, type RoleProductionExportSnapshot } from './contracts.ts';

type ExportArtifact = RoleProductionExportSnapshot['artifacts'][number];
type ArtifactSource = { entityType: string; revisionId: string; payload: Record<string, unknown>; keyPrefix: string };

export class ExportSnapshotService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
  }

  freeze(input: {
    profile: TemplateProductionProfile;
    plan: ProductionPlan;
    summary: ResultSummaryRevision;
    selectedComponentIds?: string[];
    includeMasters?: boolean;
    includeFrameReferences?: boolean;
    provenanceRefs?: string[];
    now?: string;
  }) {
    const profile = parseTemplateProductionProfile(input.profile);
    const plan = parseProductionPlan(input.plan);
    const summary = parseResultSummaryRevision(input.summary);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile',
      entityId: templateProductionProfileEntityId(profile.templateId),
      scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    const planRecord = readCurrentProductionPlanRecord(this.kernel, plan);
    const summaryRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ResultSummaryRevision',
      entityId: summary.summaryId,
      scopeId: summary.draftId,
    });
    if (!profileRecord
      || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile)
      || canonicalJson(parseProductionPlan(planRecord.payload)) !== canonicalJson(plan)
      || !summaryRecord
      || canonicalJson(parseResultSummaryRevision(summaryRecord.payload)) !== canonicalJson(summary)
      || summary.inputHeads.profileRevision !== profile.profileRevision
      || summary.inputHeads.planRevision !== plan.planRevision) {
      throw exportContractError('EXPORT_FREEZE_INPUT_HEAD_STALE');
    }

    const selected = [...(input.selectedComponentIds ?? summary.entries.map((entry) => entry.componentId))].sort(compareUnicodeCodePoints);
    if (new Set(selected).size !== selected.length || selected.some((id) => !summary.entries.some((entry) => entry.componentId === id)) || selected.length < 1) {
      throw exportContractError('EXPORT_FREEZE_SELECTION_INVALID');
    }
    const results = summary.entries.filter((entry) => selected.includes(entry.componentId)).map((entry) => ({
      componentId: entry.componentId,
      requirement: entry.requirement,
      status: entry.status,
      entityType: entry.current.entityType,
      entityId: entry.current.entityId,
      revisionId: entry.current.revisionId,
      issueCodes: entry.issueCodes,
    }));
    const requirementRows = new ComponentRequirementSelectionService(this.kernel).list(plan.draftId)
      .filter((entry) => selected.includes(entry.requirement.componentId));
    const requirementResults = requirementRows.map(({ requirement, selection, current, status }) => ({
      requirementId: requirement.requirementId,
      componentId: requirement.componentId,
      viewKey: requirement.viewKey,
      stateKey: requirement.stateKey,
      status,
      selectionRevision: selection.revision,
      currentRevision: selection.currentRevision,
      pinnedRevision: selection.pinnedRevision,
      inputRevision: selection.inputRevision,
      inputPins: selection.inputPins,
      artifactSha256: current?.png?.sha256 ?? null,
      productionSource: current?.productionSource ?? null,
    }));
    const includeMasters = input.includeMasters ?? true;
    const componentArtifacts = results.flatMap((result) => result.status === 'available' && result.revisionId
      ? this.artifactsForCurrent(plan.draftId, result.componentId, result.entityType, result.entityId, result.revisionId, includeMasters)
      : []);
    const requirementArtifacts = requirementRows.flatMap((entry) => entry.status === 'available' && entry.current?.requirementBinding
      ? this.artifactsForRevision(plan.draftId, entry.requirement.componentId, 'PublishedComponentRevision', entry.current.requirementBinding.publishedRevision, includeMasters)
      : []);
    const artifacts = dedupeArtifacts([...componentArtifacts, ...requirementArtifacts]);
    const current = this.readCurrent(plan.draftId);
    const count = (status: string) => results.filter((entry) => entry.status === status).length;
    const counts = {
      available: count('available'), failed: count('failed'), skipped: count('skipped'),
      missing: count('missing'), stale: count('stale'), unknown: count('unknown'), total: results.length,
    };
    const base = {
      schemaVersion: 'role-production-export-snapshot-1' as const,
      snapshotId: snapshotId(plan.draftId),
      parentRevision: current?.revision ?? null,
      draftId: plan.draftId,
      inputHeads: {
        profileRevision: profile.profileRevision,
        planRevision: plan.planRevision,
        summaryRevision: summary.revision,
        coverageRevision: summary.inputHeads.coverageRevision,
      },
      selectedComponentIds: selected,
      results,
      ...(requirementResults.length ? { requirementResults } : {}),
      artifacts,
      framePresetRefs: (input.includeFrameReferences ?? true)
        ? profile.framePresets.map((entry) => ({ framePresetId: entry.framePresetId, renderHash: entry.renderHash })).sort((a, b) => compareUnicodeCodePoints(a.framePresetId, b.framePresetId))
        : [],
      provenanceRefs: [...new Set(input.provenanceRefs ?? [])].sort(compareUnicodeCodePoints),
      packageStatus: counts.available === counts.total
        && requirementResults.every((entry) => entry.status === 'available')
        ? 'complete' as const : 'partial' as const,
      counts,
      policy: {
        includeMasters,
        includeFrameReferences: input.includeFrameReferences ?? true,
        allowPartial: true as const,
        qualityCertification: false as const,
        sourceProjectFilesIncluded: false as const,
      },
      createdAt: validTime(input.now),
    };
    const frozenHash = workspaceHash(base);
    const snapshot = parseRoleProductionExportSnapshot({ ...base, frozenHash, revision: workspaceHash({ ...base, frozenHash }) });
    commitRoleProductionRecord(this.kernel, {
      commandId: `export-snapshot-${snapshot.revision.slice(7, 39)}`,
      entityType: 'RoleProductionExportSnapshot',
      entityId: snapshot.snapshotId,
      scopeId: snapshot.draftId,
      payload: snapshot,
      now: input.now,
    });
    return snapshot;
  }

  readCurrent(draftId: string) {
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'RoleProductionExportSnapshot',
      entityId: snapshotId(draftId),
      scopeId: draftId,
    });
    return record ? parseRoleProductionExportSnapshot(record.payload) : null;
  }

  artifactsFor(draftId: string, componentId: string, entityType: string | null, entityId: string | null, revisionId: string, includeMasters: boolean): ExportArtifact[] {
    return this.artifactsForCurrent(draftId, componentId, entityType, entityId, revisionId, includeMasters);
  }

  private artifactsForCurrent(draftId: string, componentId: string, entityType: string | null, entityId: string | null, revisionId: string, includeMasters: boolean): ExportArtifact[] {
    if (!entityType || !entityId) return [];
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: entityType as never, entityId, scopeId: draftId });
    if (!record) return [];
    const payload = record.payload as Record<string, unknown>;
    if (payload.revision !== revisionId) throw exportContractError('EXPORT_FREEZE_CURRENT_REVISION_DRIFT');
    return this.artifactsFromPayload(draftId, componentId, entityType, revisionId, payload, includeMasters);
  }

  private artifactsForRevision(draftId: string, componentId: string, entityType: string, revisionId: string, includeMasters: boolean): ExportArtifact[] {
    const workspace = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    const matches = (workspace.index?.recordRefs ?? [])
      .filter((ref) => ref.entityType === entityType)
      .map((ref) => this.kernel.readRecord(ref))
      .filter((record) => (record.payload as Record<string, unknown>).revision === revisionId);
    if (matches.length !== 1) throw exportContractError(matches.length ? 'EXPORT_FREEZE_REQUIREMENT_SOURCE_AMBIGUOUS' : 'EXPORT_FREEZE_REQUIREMENT_SOURCE_MISSING');
    return this.artifactsFromPayload(draftId, componentId, entityType, revisionId, matches[0].payload as Record<string, unknown>, includeMasters);
  }

  private artifactsFromPayload(draftId: string, componentId: string, entityType: string, revisionId: string, payload: Record<string, unknown>, includeMasters: boolean): ExportArtifact[] {
    const sources: ArtifactSource[] = entityType === 'SpecialPartRevision'
      ? [resolveRevisionSource(this.kernel, draftId, payload.resultRevisionRef)]
      : [{ entityType, revisionId, payload, keyPrefix: '' }];
    if (entityType === 'WeaponRevision' && Array.isArray(payload.segmentRevisionIds)) {
      const wanted = new Set(payload.segmentRevisionIds.map(String));
      const workspace = this.kernel.read('production', roleProductionAggregateId('production', draftId));
      for (const ref of workspace.index?.recordRefs ?? []) {
        if (ref.entityType !== 'WeaponSegmentRevision') continue;
        const segment = this.kernel.readRecord(ref).payload as Record<string, unknown>;
        if (typeof segment.revision === 'string' && wanted.has(segment.revision)) {
          sources.push({ entityType: 'WeaponSegmentRevision', revisionId: segment.revision, payload: segment, keyPrefix: `segments.${String(segment.ordinal ?? 0).padStart(3, '0')}` });
        }
      }
      if (sources.length - 1 !== wanted.size) throw exportContractError('EXPORT_FREEZE_WEAPON_SEGMENT_MISSING');
    }
    const itemId = entityType === 'WeaponRevision' ? String(payload.weaponId ?? componentId)
      : entityType === 'EffectRevision' ? String(payload.effectId ?? componentId) : componentId;
    const folder = entityType === 'WeaponRevision' ? 'weapons' : entityType === 'EffectRevision' ? 'effects' : 'components';
    const results: ExportArtifact[] = [];
    for (const source of sources) {
      const found: Array<{ keyPath: string; artifact: any }> = [];
      walkArtifacts(source.payload, source.keyPrefix, found);
      for (const entry of found.filter((item) => includeMasters || !item.keyPath.includes('master'))) {
        const extension = entry.artifact.mediaType === 'image/png' ? 'png' : 'json';
        const master = entry.keyPath.includes('master');
        results.push({
          relativePath: `${master ? 'masters' : folder}/${safeSegment(itemId)}/${safeSegment(entry.keyPath || 'artifact')}-${entry.artifact.sha256.slice(7, 19)}.${extension}`,
          componentId,
          sourceEntityType: source.entityType,
          sourceRevision: source.revisionId,
          artifact: entry.artifact,
        });
      }
    }
    if (entityType === 'SpecialPartRevision' && results.length === 0) throw exportContractError('EXPORT_FREEZE_SPECIAL_ARTIFACT_MISSING');
    return results;
  }
}

function dedupeArtifacts(values: ExportArtifact[]): ExportArtifact[] {
  const byPath = new Map<string, ExportArtifact>();
  for (const value of values.sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath))) {
    const existing = byPath.get(value.relativePath);
    if (existing && existing.artifact.sha256 !== value.artifact.sha256) throw exportContractError('EXPORT_FREEZE_ARTIFACT_PATH_COLLISION');
    byPath.set(value.relativePath, value);
  }
  return [...byPath.values()];
}

function resolveRevisionSource(kernel: WorkspaceKernel, draftId: string, value: unknown): ArtifactSource {
  if (typeof value !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(value)) throw exportContractError('EXPORT_FREEZE_SPECIAL_RESULT_MISSING');
  const root = kernel.read('production', roleProductionAggregateId('production', draftId)).root;
  const matches: ArtifactSource[] = [];
  for (const owner of root.ownerHeads) {
    const snapshot = kernel.read(owner.owner, owner.aggregateId);
    for (const ref of snapshot.index?.recordRefs ?? []) {
      const payload = kernel.readRecord(ref).payload as Record<string, unknown>;
      if (payload.revision === value) matches.push({ entityType: ref.entityType, revisionId: value, payload, keyPrefix: 'strategy-result' });
    }
  }
  if (matches.length !== 1) throw exportContractError(matches.length ? 'EXPORT_FREEZE_SPECIAL_RESULT_AMBIGUOUS' : 'EXPORT_FREEZE_SPECIAL_RESULT_MISSING');
  return matches[0];
}

function walkArtifacts(value: unknown, keyPath: string, out: Array<{ keyPath: string; artifact: any }>) {
  if (!value || typeof value !== 'object') return;
  if (!Array.isArray(value)) {
    const item = value as Record<string, unknown>;
    if (typeof item.artifactRef === 'string' && typeof item.sha256 === 'string' && typeof item.mediaType === 'string' && typeof item.byteLength === 'number') {
      out.push({ keyPath, artifact: item });
      return;
    }
    for (const [key, entry] of Object.entries(item)) walkArtifacts(entry, keyPath ? `${keyPath}.${key}` : key, out);
  } else {
    value.forEach((entry, index) => walkArtifacts(entry, `${keyPath}[${index}]`, out));
  }
}

function snapshotId(draftId: string) {
  return `export-snapshot-${workspaceHash(draftId).slice(7, 47)}`;
}

function safeSegment(value: string) {
  return value.normalize('NFC').replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 80) || 'item';
}

function validTime(value?: string) {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw exportContractError('EXPORT_TIME_INVALID');
  return new Date(time).toISOString();
}
