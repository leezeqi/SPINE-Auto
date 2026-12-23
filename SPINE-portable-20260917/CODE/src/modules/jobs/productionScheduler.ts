import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseProductionPlan, type PlannedTask, type ProductionPlan } from '../production-planner/contracts.ts';
import { readCurrentRuntimeProfileBundle } from '../runtime-profile-bundle/installer.ts';
import { parseTemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { PRODUCTION_TASK_KIND_MAPPING, assertProductionTaskKindMappingComplete, productionTaskRunSpec } from './productionTaskMapping.ts';
import { RoleProductionTaskHandlerRegistry, RoleProductionTaskRunExecutor } from './taskRunExecutor.ts';
import type { RoleProductionTaskRunV1 } from './taskRunContracts.ts';
import { RoleProductionTaskRunRepository, TaskRunError } from './taskRunRepository.ts';

export type ProductionSchedulerPreflightRow = {
  productionTaskId: string;
  productionTaskKind: PlannedTask['task']['kind'];
  taskRunKind: RoleProductionTaskRunV1['taskKind'] | null;
  status: 'ready' | 'stable-unavailable' | 'skipped';
  reasonCode: string | null;
};

export class ProductionTaskScheduler {
  readonly kernel: WorkspaceKernel;
  readonly plan: ProductionPlan;
  readonly repository: RoleProductionTaskRunRepository;
  readonly handlers: RoleProductionTaskHandlerRegistry;
  private readonly taskRunIds = new Map<string, string>();

  constructor(input: {
    kernel: WorkspaceKernel;
    plan: ProductionPlan;
    repository: RoleProductionTaskRunRepository;
    handlers: RoleProductionTaskHandlerRegistry;
  }) {
    this.kernel = input.kernel;
    this.plan = parseProductionPlan(input.plan);
    this.repository = input.repository;
    this.handlers = input.handlers;
  }

  preflight(): ProductionSchedulerPreflightRow[] {
    assertProductionTaskKindMappingComplete();
    const current = readCurrentRuntimeProfileBundle(this.kernel);
    if (current.bundle.bundleKind !== 'final') throw schedulerError('PRODUCTION_SCHEDULER_FINAL_BUNDLE_REQUIRED');
    const profile = current.profiles.find((entry) => entry.templateId === this.plan.templateId);
    if (!profile || profile.profileRevision !== this.plan.profileRevision) throw schedulerError('PRODUCTION_SCHEDULER_PROFILE_NOT_CURRENT');
    const projected = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'TemplateProductionProfile',
      entityId: templateProductionProfileEntityId(profile.templateId),
      scopeId: templateProductionProfileScopeId(profile.templateId),
    });
    if (!projected || parseTemplateProductionProfile(projected.payload).profileRevision !== profile.profileRevision) {
      throw schedulerError('PRODUCTION_SCHEDULER_PROFILE_PROJECTION_MISSING');
    }
    const rows = this.plan.tasks.map((planned): ProductionSchedulerPreflightRow => {
      if (planned.task.status !== 'planned') {
        return { productionTaskId: planned.task.taskId, productionTaskKind: planned.task.kind, taskRunKind: null, status: 'skipped', reasonCode: null };
      }
      const mapping = PRODUCTION_TASK_KIND_MAPPING[planned.task.kind];
      if (mapping.status === 'stable-unavailable') {
        return { productionTaskId: planned.task.taskId, productionTaskKind: planned.task.kind, taskRunKind: null, status: 'stable-unavailable', reasonCode: mapping.reasonCode };
      }
      const registration = this.handlers.resolve(mapping.taskRunKind);
      if (registration.availability === 'unavailable') {
        return { productionTaskId: planned.task.taskId, productionTaskKind: planned.task.kind, taskRunKind: mapping.taskRunKind, status: 'stable-unavailable', reasonCode: registration.code };
      }
      if (!registration.verifyResult) throw schedulerError('PRODUCTION_SCHEDULER_WORKSPACE_VERIFIER_REQUIRED');
      return { productionTaskId: planned.task.taskId, productionTaskKind: planned.task.kind, taskRunKind: mapping.taskRunKind, status: 'ready', reasonCode: null };
    });
    const byTaskId = new Map(rows.map((entry) => [entry.productionTaskId, entry]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const planned of this.plan.tasks.filter((entry) => entry.task.status === 'planned')) {
        const row = byTaskId.get(planned.task.taskId)!;
        if (row.status !== 'ready') continue;
        const unavailableDependency = planned.task.dependencyIds
          .map((dependencyId) => byTaskId.get(dependencyId))
          .find((dependency) => !dependency || dependency.status !== 'ready');
        if (unavailableDependency !== undefined) {
          row.status = 'stable-unavailable';
          row.reasonCode = 'PRODUCTION_SCHEDULER_DEPENDENCY_UNAVAILABLE';
          changed = true;
        }
      }
    }
    return rows.sort((left, right) => compareUnicodeCodePoints(left.productionTaskId, right.productionTaskId));
  }

  createReadyTaskRuns(now?: string): RoleProductionTaskRunV1[] {
    const ready = new Set(this.preflight().filter((entry) => entry.status === 'ready').map((entry) => entry.productionTaskId));
    const created = this.plan.tasks
      .filter((entry) => ready.has(entry.task.taskId))
      .map((entry) => {
        const result = this.repository.create(productionTaskRunSpec(this.plan, entry), now);
        this.taskRunIds.set(entry.task.taskId, result.taskRun.taskRunId);
        return result.taskRun;
      });
    return created.sort((left, right) => compareUnicodeCodePoints(left.taskId, right.taskId));
  }

  async executeAll(owner: string, now?: string): Promise<RoleProductionTaskRunV1[]> {
    this.createReadyTaskRuns(now);
    const executor = new RoleProductionTaskRunExecutor(this.repository, this.handlers);
    let progress = true;
    while (progress) {
      progress = false;
      for (const planned of topologicalTasks(this.plan)) {
        const taskRunId = this.taskRunIds.get(planned.task.taskId);
        if (!taskRunId) continue;
        const current = this.repository.read(taskRunId).taskRun;
        if (current.state !== 'planned' && current.state !== 'queued') continue;
        const dependencies = planned.task.dependencyIds.map((dependencyId) => this.readTaskRun(dependencyId));
        if (dependencies.some((entry) => !entry || entry.state !== 'succeeded')) continue;
        await executor.execute(taskRunId, owner, now);
        progress = true;
      }
    }
    return [...this.taskRunIds.values()].map((taskRunId) => this.repository.read(taskRunId).taskRun)
      .sort((left, right) => compareUnicodeCodePoints(left.taskId, right.taskId));
  }

  async executeNext(owner: string, now?: string, targetTaskId?: string, allowedTaskKinds?: ReadonlySet<PlannedTask['task']['kind']>): Promise<{ executed: RoleProductionTaskRunV1 | null; runs: RoleProductionTaskRunV1[] }> {
    this.createReadyTaskRuns(now);
    const executor = new RoleProductionTaskRunExecutor(this.repository, this.handlers);
    for (const planned of topologicalTasks(this.plan)) {
      if (targetTaskId && planned.task.taskId !== targetTaskId) continue;
      if (allowedTaskKinds && !allowedTaskKinds.has(planned.task.kind)) continue;
      const taskRunId = this.taskRunIds.get(planned.task.taskId);
      if (!taskRunId) continue;
      let current = this.repository.read(taskRunId).taskRun;
      if (!['planned', 'queued'].includes(current.state) || current.control !== 'active') continue;
      const dependencies = planned.task.dependencyIds.map((dependencyId) => this.readTaskRun(dependencyId));
      if (dependencies.some((entry) => !entry || !['succeeded', 'failed', 'unknown', 'cancelled'].includes(entry.state))) continue;
      if (dependencies.some((entry) => entry?.state !== 'succeeded')) {
        if (current.state === 'planned') current = this.repository.queue(taskRunId, now);
        current = this.repository.lease(taskRunId, owner, now);
        current = this.repository.start(taskRunId, current.currentAttemptId!, owner, now);
        current = this.repository.recordFailure(taskRunId, current.currentAttemptId!, { outcomeKnown: true, errorCode: 'TASKRUN_DEPENDENCY_NOT_SUCCEEDED', now });
      } else {
        current = await executor.execute(taskRunId, owner, now);
      }
      return { executed: current, runs: this.currentRuns() };
    }
    return { executed: null, runs: this.currentRuns() };
  }

  currentRuns(): RoleProductionTaskRunV1[] {
    this.createReadyTaskRuns();
    return [...this.taskRunIds.values()].map((taskRunId) => this.repository.read(taskRunId).taskRun)
      .sort((left, right) => compareUnicodeCodePoints(left.taskId, right.taskId));
  }

  requestPause(productionTaskId: string, now?: string): RoleProductionTaskRunV1 {
    return this.repository.requestPause(this.requiredTaskRunId(productionTaskId), now);
  }

  resume(productionTaskId: string, now?: string): RoleProductionTaskRunV1 {
    return this.repository.resume(this.requiredTaskRunId(productionTaskId), now);
  }

  requestCancel(productionTaskId: string, now?: string): RoleProductionTaskRunV1 {
    return this.repository.requestCancel(this.requiredTaskRunId(productionTaskId), now);
  }

  retry(productionTaskId: string, now?: string): RoleProductionTaskRunV1 {
    return this.repository.retry(this.requiredTaskRunId(productionTaskId), now);
  }

  recordLateResult(productionTaskId: string, attemptId: string, resultRef: string, now?: string): RoleProductionTaskRunV1 {
    return this.repository.recordSuccess(this.requiredTaskRunId(productionTaskId), attemptId, resultRef, now);
  }

  readTaskRun(productionTaskId: string): RoleProductionTaskRunV1 | null {
    const taskRunId = this.taskRunIds.get(productionTaskId);
    return taskRunId ? this.repository.read(taskRunId).taskRun : null;
  }

  private requiredTaskRunId(productionTaskId: string): string {
    const taskRunId = this.taskRunIds.get(productionTaskId);
    if (!taskRunId) throw new TaskRunError('TASKRUN_NOT_CREATED', productionTaskId);
    return taskRunId;
  }
}

function topologicalTasks(plan: ProductionPlan): PlannedTask[] {
  const byId = new Map(plan.tasks.map((entry) => [entry.task.taskId, entry]));
  const ordered: PlannedTask[] = [];
  const visited = new Set<string>();
  const visit = (taskId: string) => {
    if (visited.has(taskId)) return;
    const task = byId.get(taskId);
    if (!task) throw schedulerError('PRODUCTION_SCHEDULER_DEPENDENCY_MISSING');
    for (const dependencyId of task.task.dependencyIds) visit(dependencyId);
    visited.add(taskId);
    ordered.push(task);
  };
  for (const task of plan.tasks) visit(task.task.taskId);
  return ordered;
}

function schedulerError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
