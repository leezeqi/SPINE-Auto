import { parseProductionDraft } from '../role-production/contracts/production.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { parseRepairPlan, repairPlanId, type RepairPlan, type RepairTarget } from './contracts.ts';

export class RepairPlanService {
  private readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  create(input: { draftId: string; diagnosticRefs: string[]; targets: RepairTarget[]; actions: RepairPlan['actions']; imageTasks: RepairPlan['imageTasks']; requestDelta: number | null }): RepairPlan {
    const project = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: input.draftId, scopeId: input.draftId });
    if (!project) throw new Error('REPAIR_PROJECT_MISSING');
    const draft = parseProductionDraft(project.payload);
    if (input.targets.some((entry) => entry.inputPins.profileRevision !== draft.profileRevision)) throw new Error('REPAIR_PROFILE_MISMATCH');
    const core = {
      schemaVersion: 'repair-plan-1' as const, draftId: input.draftId, diagnosticRefs: [...input.diagnosticRefs].sort(),
      inputPins: [...input.targets].sort((left, right) => left.requirementId < right.requirementId ? -1 : left.requirementId > right.requirementId ? 1 : 0),
      targetRequirementIds: input.targets.map((entry) => entry.requirementId).sort(), actions: input.actions,
      imageTasks: input.imageTasks, requestDelta: input.requestDelta, parentRevision: null, localAttemptKeys: [], state: 'planned' as const, stopReason: null,
    };
    const identified = { ...core, repairPlanId: repairPlanId(core) };
    const plan = parseRepairPlan({ ...identified, revision: workspaceHash(identified) });
    const current = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RepairPlan', entityId: plan.repairPlanId, scopeId: input.draftId });
    if (current) return parseRepairPlan(current.payload);
    commitRoleProductionRecord(this.kernel, { commandId: `repair-plan-${plan.revision}`, entityType: 'RepairPlan', entityId: plan.repairPlanId, scopeId: input.draftId, payload: plan });
    return plan;
  }

  list(draftId: string): RepairPlan[] {
    return (this.kernel.read('production', roleProductionAggregateId('production', draftId)).index?.currentRecordHeads ?? [])
      .filter((entry) => entry.entityType === 'RepairPlan').map((entry) => {
        const plan = parseRepairPlan(this.kernel.readRecord(entry).payload);
        if (plan.draftId !== draftId) throw new Error('REPAIR_PROJECT_MISMATCH');
        return plan;
      });
  }

  beginLocalAttempt(input: { draftId: string; repairPlanId: string; expectedRevision: string; actionId: string; strategyRevision: string }): { plan: RepairPlan; replayed: boolean } {
    const current = this.current(input.draftId, input.repairPlanId);
    if (!current) throw repairError('REPAIR_PLAN_MISSING');
    const action = current.actions.find((entry) => entry.actionId === input.actionId);
    if (!action || !['recapture', 'reprocess', 'alternate-frame'].includes(action.kind)) throw repairError('REPAIR_LOCAL_ACTION_INVALID');
    const keys = action.targetRequirementIds.map((requirementId) => {
      const target = current.inputPins.find((entry) => entry.requirementId === requirementId)!;
      const inputRevision = workspaceHash(target.inputPins);
      return `local:${requirementId}:${inputRevision}:${input.strategyRevision}`;
    });
    const existing = keys.filter((key) => current.localAttemptKeys.includes(key));
    if (existing.length === keys.length) return { plan: current, replayed: true };
    if (current.revision !== input.expectedRevision) throw repairError('REPAIR_PLAN_HEAD_CONFLICT');
    if (!['planned', 'rechecked'].includes(current.state)) throw repairError('REPAIR_LOCAL_STATE_INVALID');
    if (existing.length) throw repairError('REPAIR_LOCAL_ATTEMPT_PARTIAL_REPLAY');
    for (const key of keys) {
      const prefix = key.slice(0, key.lastIndexOf(':') + 1);
      if (current.localAttemptKeys.filter((entry) => entry.startsWith(prefix)).length >= 2) throw repairError('REPAIR_LOCAL_STRATEGY_LIMIT');
    }
    return { plan: this.save({ ...current, localAttemptKeys: [...current.localAttemptKeys, ...keys].sort(), state: 'local-running', stopReason: null }, current.revision), replayed: false };
  }

  finishLocalAttempt(input: { draftId: string; repairPlanId: string; expectedRevision: string }): RepairPlan {
    const current = this.expected(input);
    if (current.state !== 'local-running') throw repairError('REPAIR_LOCAL_STATE_INVALID');
    return this.save({ ...current, state: 'rechecked', stopReason: null }, current.revision);
  }

  awaitGeneration(input: { draftId: string; repairPlanId: string; expectedRevision: string }): RepairPlan {
    const current = this.expected(input);
    if (!['planned', 'rechecked'].includes(current.state) || !current.imageTasks.length || current.requestDelta !== current.imageTasks.length) throw repairError('REPAIR_GENERATION_PLAN_INVALID');
    return this.save({ ...current, state: 'awaiting-generation', stopReason: null }, current.revision);
  }

  beginGeneration(input: { draftId: string; repairPlanId: string; expectedRevision: string }): { plan: RepairPlan; tasksToIssue: RepairPlan['imageTasks']; replayed: boolean } {
    const current = this.current(input.draftId, input.repairPlanId);
    if (!current) throw repairError('REPAIR_PLAN_MISSING');
    if (current.revision !== input.expectedRevision) {
      if (current.state === 'running') return { plan: current, tasksToIssue: [], replayed: true };
      throw repairError('REPAIR_PLAN_HEAD_CONFLICT');
    }
    if (current.state === 'running') return { plan: current, tasksToIssue: [], replayed: true };
    if (current.state !== 'awaiting-generation') throw repairError('REPAIR_GENERATION_STATE_INVALID');
    const plan = this.save({ ...current, state: 'running', stopReason: null }, current.revision);
    return { plan, tasksToIssue: plan.imageTasks, replayed: false };
  }

  finishGeneration(input: { draftId: string; repairPlanId: string; expectedRevision: string }): RepairPlan {
    const current = this.expected(input);
    if (current.state !== 'running') throw repairError('REPAIR_GENERATION_STATE_INVALID');
    return this.save({ ...current, state: 'rechecked', stopReason: null }, current.revision);
  }

  settle(input: { draftId: string; repairPlanId: string; expectedRevision: string; outcome: 'resolved' | 'unresolved'; stopReason: string }): RepairPlan {
    const current = this.expected(input);
    const noAutomaticPath = current.state === 'planned' && current.imageTasks.length === 0 && current.actions.every((entry) => entry.kind === 'user-edit');
    if (current.state !== 'rechecked' && !noAutomaticPath) throw repairError('REPAIR_SETTLE_STATE_INVALID');
    if (noAutomaticPath && input.outcome !== 'unresolved') throw repairError('REPAIR_SETTLE_FALSE_RESOLUTION');
    return this.save({ ...current, state: input.outcome, stopReason: input.stopReason }, current.revision);
  }

  stop(input: { draftId: string; repairPlanId: string; expectedRevision: string; outcome: 'dismissed' | 'superseded'; stopReason: string }): RepairPlan {
    const current = this.expected(input);
    if (['resolved', 'unresolved', 'dismissed', 'superseded'].includes(current.state)) throw repairError('REPAIR_STOP_STATE_INVALID');
    return this.save({ ...current, state: input.outcome, stopReason: input.stopReason }, current.revision);
  }

  private current(draftId: string, repairPlanIdValue: string): RepairPlan | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RepairPlan', entityId: repairPlanIdValue, scopeId: draftId });
    return record ? parseRepairPlan(record.payload) : null;
  }

  private expected(input: { draftId: string; repairPlanId: string; expectedRevision: string }): RepairPlan {
    const current = this.current(input.draftId, input.repairPlanId);
    if (!current) throw repairError('REPAIR_PLAN_MISSING');
    if (current.revision !== input.expectedRevision) throw repairError('REPAIR_PLAN_HEAD_CONFLICT');
    return current;
  }

  private save(value: RepairPlan, parentRevision: string): RepairPlan {
    const { revision: ignored, ...previous } = value;
    const core = { ...previous, parentRevision };
    const next = parseRepairPlan({ ...core, revision: workspaceHash(core) });
    commitRoleProductionRecord(this.kernel, { commandId: `repair-plan-state-${next.revision.slice(7, 39)}`, entityType: 'RepairPlan', entityId: next.repairPlanId, scopeId: next.draftId, payload: next });
    return next;
  }
}

function repairError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
