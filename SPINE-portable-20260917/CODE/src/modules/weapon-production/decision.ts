import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseComponentCoverageRevision, type ComponentCoverageRevision } from '../component-revisions/contracts.ts';
import { arrayOf, enumeration, exactKeys, hash, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentProductionPlanRecord } from '../production-planner/repository.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { weaponContractError } from './contracts.ts';

export type WeaponDecisionRevision = {
  schemaVersion: 'weapon-decision-revision-1';
  decisionRevisionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  inputHeads: { profileRevision: string; planRevision: string; taskId: string };
  weaponId: string;
  kind: TemplateProductionProfile['weaponProfiles'][number]['kind'];
  componentIds: string[];
  requirement: TemplateProductionProfile['weaponProfiles'][number]['requirement'];
  status: 'failed' | 'skipped';
  issueCodes: string[];
  userActionId: string | null;
  staleObjectRefs: string[];
  createdAt: string;
};

type Context = {
  profile: TemplateProductionProfile;
  plan: ProductionPlan;
  weapon: TemplateProductionProfile['weaponProfiles'][number];
  task: ProductionPlan['tasks'][number];
};

export class WeaponDecisionService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  recordFailure(input: { profile: TemplateProductionProfile; plan: ProductionPlan; weaponId: string; issueCode: string; now?: string }): { revision: WeaponDecisionRevision; coverage: ComponentCoverageRevision } {
    if (!input.issueCode) throw weaponContractError('WEAPON_FAILURE_ISSUE_REQUIRED');
    return this.commit(this.context(input.profile, input.plan, input.weaponId), 'failed', [input.issueCode], null, input.now);
  }

  skip(input: { profile: TemplateProductionProfile; plan: ProductionPlan; weaponId: string; userActionId: string; now?: string }): { revision: WeaponDecisionRevision; coverage: ComponentCoverageRevision } {
    if (!input.userActionId) throw weaponContractError('WEAPON_USER_ACTION_REQUIRED');
    return this.commit(this.context(input.profile, input.plan, input.weaponId), 'skipped', [], input.userActionId, input.now);
  }

  readCurrent(draftId: string, weaponId: string): WeaponDecisionRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'WeaponDecisionRevision', entityId: decisionEntityId(draftId, weaponId), scopeId: draftId });
    return record ? parseWeaponDecisionRevision(record.payload) : null;
  }

  listHistory(draftId: string, weaponId: string): WeaponDecisionRevision[] {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', draftId));
    return (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'WeaponDecisionRevision').map((entry) => parseWeaponDecisionRevision(this.kernel.readRecord(entry).payload)).filter((entry) => entry.weaponId === weaponId).sort((left, right) => compareUnicodeCodePoints(left.createdAt, right.createdAt));
  }

  private context(profileInput: TemplateProductionProfile, planInput: ProductionPlan, weaponId: string): Context {
    const profile = parseTemplateProductionProfile(profileInput); const plan = parseProductionPlan(planInput);
    const profileRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateProductionProfile', entityId: templateProductionProfileEntityId(profile.templateId), scopeId: templateProductionProfileScopeId(profile.templateId) });
    readCurrentProductionPlanRecord(this.kernel, plan);
    if (!profileRecord || canonicalJson(parseTemplateProductionProfile(profileRecord.payload)) !== canonicalJson(profile) || plan.profileRevision !== profile.profileRevision || plan.templateId !== profile.templateId) throw weaponContractError('WEAPON_INPUT_HEAD_STALE');
    const weapon = profile.weaponProfiles.find((entry) => entry.weaponId === weaponId); if (!weapon) throw weaponContractError('WEAPON_PROFILE_UNKNOWN');
    const taskIds = [...new Set(plan.componentOwners.filter((entry) => weapon.componentIds.includes(entry.componentId)).map((entry) => entry.taskId))];
    const task = taskIds.length === 1 ? plan.tasks.find((entry) => entry.task.taskId === taskIds[0]) : null;
    if (!task || task.task.kind !== 'weapon' || canonicalJson(task.targetComponentIds) !== canonicalJson(weapon.componentIds)) throw weaponContractError('WEAPON_PLAN_BINDING_INVALID');
    return { profile, plan, weapon, task };
  }

  private commit(context: Context, status: WeaponDecisionRevision['status'], issueCodes: string[], userActionId: string | null, now?: string) {
    const current = this.readCurrent(context.plan.draftId, context.weapon.weaponId);
    const staleObjectRefs = current ? [`export-snapshot:${context.plan.draftId}`, `result-summary:${context.plan.draftId}`, `weapon-assembly:${context.plan.draftId}:${context.weapon.weaponId}`].sort(compareUnicodeCodePoints) : [];
    const core = {
      schemaVersion: 'weapon-decision-revision-1' as const, decisionRevisionId: decisionEntityId(context.plan.draftId, context.weapon.weaponId), parentRevision: current?.revision ?? null,
      draftId: context.plan.draftId, inputHeads: { profileRevision: context.profile.profileRevision, planRevision: context.plan.planRevision, taskId: context.task.task.taskId },
      weaponId: context.weapon.weaponId, kind: context.weapon.kind, componentIds: context.weapon.componentIds, requirement: context.weapon.requirement,
      status, issueCodes: [...new Set(issueCodes)].sort(compareUnicodeCodePoints), userActionId, staleObjectRefs, createdAt: validTime(now),
    };
    const revision = parseWeaponDecisionRevision({ ...core, revision: workspaceHash(core) });
    const coverage = buildCoverage(this.kernel, context.profile, revision, now);
    commitRoleProductionRecords(this.kernel, { commandId: `weapon-decision-${revision.revision.slice(7, 39)}`, scopeId: revision.draftId, records: [{ entityType: 'WeaponDecisionRevision', entityId: revision.decisionRevisionId, payload: revision }, { entityType: 'ComponentCoverageRevision', entityId: coverage.coverageId, payload: coverage }], now });
    return { revision, coverage };
  }
}

export function parseWeaponDecisionRevision(value: unknown, path = '$'): WeaponDecisionRevision {
  const source = record(value, path); schema(source, 'weapon-decision-revision-1', path);
  exactKeys(source, ['schemaVersion', 'decisionRevisionId', 'revision', 'parentRevision', 'draftId', 'inputHeads', 'weaponId', 'kind', 'componentIds', 'requirement', 'status', 'issueCodes', 'userActionId', 'staleObjectRefs', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['profileRevision', 'planRevision', 'taskId'], `${path}.inputHeads`);
  const sorted = (entry: unknown, entryPath: string) => { const values = arrayOf(entry, entryPath, (item, itemPath) => text(item, itemPath)); if (values.join('\0') !== [...new Set(values)].sort(compareUnicodeCodePoints).join('\0')) throw weaponContractError('WEAPON_DECISION_STRING_ORDER_INVALID'); return values; };
  const parsed: WeaponDecisionRevision = {
    schemaVersion: 'weapon-decision-revision-1', decisionRevisionId: text(source.decisionRevisionId, `${path}.decisionRevisionId`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), draftId: text(source.draftId, `${path}.draftId`),
    inputHeads: { profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`), planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`), taskId: text(heads.taskId, `${path}.inputHeads.taskId`) },
    weaponId: text(source.weaponId, `${path}.weaponId`), kind: enumeration(source.kind, ['complete', 'shared-complete', 'paired', 'split-composite', 'projectile', 'mesh-deformed'] as const, `${path}.kind`), componentIds: sorted(source.componentIds, `${path}.componentIds`), requirement: enumeration(source.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${path}.requirement`),
    status: enumeration(source.status, ['failed', 'skipped'] as const, `${path}.status`), issueCodes: sorted(source.issueCodes, `${path}.issueCodes`), userActionId: source.userActionId === null ? null : text(source.userActionId, `${path}.userActionId`), staleObjectRefs: sorted(source.staleObjectRefs, `${path}.staleObjectRefs`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.decisionRevisionId !== decisionEntityId(parsed.draftId, parsed.weaponId) || (parsed.status === 'failed' ? parsed.issueCodes.length < 1 || parsed.userActionId !== null : parsed.issueCodes.length > 0 || parsed.userActionId === null) || (parsed.parentRevision === null) !== (parsed.staleObjectRefs.length === 0)) throw weaponContractError('WEAPON_DECISION_STATE_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw weaponContractError('WEAPON_DECISION_HASH_INVALID'); return parsed;
}

function buildCoverage(kernel: WorkspaceKernel, profile: TemplateProductionProfile, decision: WeaponDecisionRevision, now?: string): ComponentCoverageRevision {
  const coverageId = `component-coverage-${workspaceHash(decision.draftId).slice(7, 47)}`; const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ComponentCoverageRevision', entityId: coverageId, scopeId: decision.draftId }); const current = record ? parseComponentCoverageRevision(record.payload) : null;
  const existing = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry]));
  const entries = profile.deliveryComponents.map((component) => decision.componentIds.includes(component.componentId) ? { componentId: component.componentId, requirement: component.requirement, status: decision.status, revisionId: decision.revision } : existing.get(component.componentId) ?? { componentId: component.componentId, requirement: component.requirement, status: 'missing' as const, revisionId: null }).sort((left, right) => compareUnicodeCodePoints(left.componentId, right.componentId));
  const core = { schemaVersion: 'component-coverage-revision-1' as const, coverageId, parentRevision: current?.revision ?? null, draftId: decision.draftId, profileRevision: profile.profileRevision, triggerComponentRevision: decision.revision, entries, counts: { available: entries.filter((entry) => entry.status === 'available').length, failed: entries.filter((entry) => entry.status === 'failed').length, skipped: entries.filter((entry) => entry.status === 'skipped').length, missing: entries.filter((entry) => entry.status === 'missing').length, stale: entries.filter((entry) => entry.status === 'stale').length }, staleObjectRefs: decision.staleObjectRefs, createdAt: validTime(now) };
  return parseComponentCoverageRevision({ ...core, revision: workspaceHash(core) });
}

function decisionEntityId(draftId: string, weaponId: string) { return `weapon-decision-${workspaceHash([draftId, weaponId]).slice(7, 47)}`; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw weaponContractError('WEAPON_TIME_INVALID'); return new Date(time).toISOString(); }
