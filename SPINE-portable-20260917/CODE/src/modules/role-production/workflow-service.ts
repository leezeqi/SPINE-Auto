import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { parseResultSummaryRevision } from '../result-summary/contracts.ts';
import { parseRoleProductionExportRecord } from '../role-production-export/contracts.ts';
import { exportRecordId } from '../role-production-export/directory-writer.ts';
import { readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import type { RoleProductionTaskRunV1 } from '../jobs/taskRunContracts.ts';
import type { RoleProductionTaskRunRepository } from '../jobs/taskRunRepository.ts';
import { assertWorkflowTransition, type WorkflowTransitionId } from './contracts/transitions.ts';
import { parseProductionDraft, type ProductionDraft, type ProductionTaskKind } from './contracts/production.ts';
import { productionPlanEntityId } from './identifiers.ts';
import { WorkspaceProductionProjectRepository } from './project-repository.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';

const TERMINAL = new Set(['succeeded', 'failed', 'unknown', 'cancelled']);
const NORMAL_KINDS = new Set<ProductionTaskKind>(['normalize', 'background-removal', 'detection', 'registration', 'segmentation', 'crop', 'publish']);
const SPECIAL_KINDS = new Set<ProductionTaskKind>(['special-part', 'weapon', 'effect']);

export class RoleProductionWorkflowService {
  private readonly kernel: WorkspaceKernel;
  private readonly taskRuns: RoleProductionTaskRunRepository;
  private readonly projects: WorkspaceProductionProjectRepository;

  constructor(input: { kernel: WorkspaceKernel; taskRuns: RoleProductionTaskRunRepository }) {
    this.kernel = input.kernel;
    this.taskRuns = input.taskRuns;
    this.projects = new WorkspaceProductionProjectRepository(input.kernel);
  }

  advance(input: {
    commandId: string;
    projectId: string;
    transitionId: Extract<WorkflowTransitionId, 'WFT-04' | 'WFT-05' | 'WFT-06' | 'WFT-07' | 'WFT-08' | 'WFT-09'>;
    now?: string;
  }): ProductionDraft {
    const stored = this.projects.read(input.projectId);
    if (!stored) throw workflowError('WORKFLOW_PROJECT_NOT_FOUND');
    const plan = this.readPlan(stored.draft);
    const target = targetFor(input.transitionId);
    assertWorkflowTransition(input.transitionId, stored.draft.currentStage, target);
    this.verifyGuard(input.transitionId, stored.draft, plan);
    const draft = parseProductionDraft({
      ...stored.draft,
      currentStage: target,
      status: target === 'exported' ? 'exported' : 'active',
      workspaceRevision: stored.snapshot.current.workspaceRootSha256,
    });
    return this.projects.commitDraft({ commandId: input.commandId, draft, now: input.now }).draft;
  }

  private readPlan(draft: ProductionDraft): ProductionPlan {
    if (!draft.planHead || draft.planHead.entityId !== productionPlanEntityId(draft.draftId)) throw workflowError('WORKFLOW_PLAN_HEAD_MISSING');
    const record = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'ProductionPlan', entityId: draft.planHead.entityId, scopeId: draft.draftId,
    });
    if (!record || record.revisionId !== draft.planHead.revisionId || record.sha256 !== draft.planHead.sha256) throw workflowError('WORKFLOW_PLAN_HEAD_STALE');
    const plan = parseProductionPlan(record.payload);
    if (plan.projectId !== draft.draftId || plan.draftId !== draft.draftId || plan.profileRevision !== draft.profileRevision) throw workflowError('WORKFLOW_PLAN_SCOPE_INVALID');
    return plan;
  }

  private verifyGuard(transitionId: string, draft: ProductionDraft, plan: ProductionPlan): void {
    if (transitionId === 'WFT-04') {
      if (plan.status !== 'ready' || plan.tasks.some((entry) => entry.task.status === 'planned' && entry.task.dependencyIds.some((id) => !plan.tasks.some((candidate) => candidate.task.taskId === id)))) {
        throw workflowError('WORKFLOW_PLAN_NOT_READY');
      }
      return;
    }
    if (transitionId === 'WFT-05') return this.assertTaskKindsTerminal(plan, new Set<ProductionTaskKind>(['image-generation']));
    if (transitionId === 'WFT-06') return this.assertTaskKindsTerminal(plan, NORMAL_KINDS);
    if (transitionId === 'WFT-07') return this.assertTaskKindsTerminal(plan, SPECIAL_KINDS);
    if (transitionId === 'WFT-08') {
      const summary = current(this.kernel, draft.draftId, 'ResultSummaryRevision');
      if (!summary) throw workflowError('WORKFLOW_SUMMARY_MISSING');
      const parsed = parseResultSummaryRevision(summary.payload);
      if (parsed.draftId !== draft.draftId || parsed.inputHeads.planRevision !== plan.planRevision || parsed.inputHeads.profileRevision !== draft.profileRevision) throw workflowError('WORKFLOW_SUMMARY_STALE');
      return;
    }
    if (transitionId === 'WFT-09') {
      const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RoleProductionExportRecord', entityId: exportRecordId(draft.draftId), scopeId: draft.draftId });
      if (!record) throw workflowError('WORKFLOW_EXPORT_RECORD_MISSING');
      const parsed = parseRoleProductionExportRecord(record.payload);
      if (parsed.packageStatus !== 'complete' || parsed.validation !== 'passed' || !parsed.zipSha256 || !parsed.zipByteLength) throw workflowError('WORKFLOW_EXPORT_NOT_COMPLETE');
    }
  }

  private assertTaskKindsTerminal(plan: ProductionPlan, kinds: Set<ProductionTaskKind>): void {
    const planned = plan.tasks.filter((entry) => entry.task.status === 'planned' && kinds.has(entry.task.kind));
    const runs = new Map(this.taskRuns.list()
      .map((entry) => entry.taskRun)
      .filter((run) => run.scope.kind === 'production'
        && run.scope.production.projectId === plan.projectId
        && run.scope.production.draftId === plan.draftId
        && run.scope.production.planBasisRevision === plan.planBasisRevision)
      .map((run) => [run.taskId, run]));
    for (const entry of planned) {
      const run = runs.get(entry.task.taskId);
      if (!run || !TERMINAL.has(run.state) || (run.state !== 'cancelled' && run.attempts.length < 1)) {
        throw workflowError('WORKFLOW_TASKS_NOT_TERMINAL');
      }
    }
  }
}

function current(kernel: WorkspaceKernel, draftId: string, entityType: 'ResultSummaryRevision') {
  const project = kernel.read('production', `production:${draftId}`);
  const ref = project.index?.currentRecordHeads.find((entry) => entry.entityType === entityType) ?? null;
  return ref ? kernel.readRecord(ref) : null;
}

function targetFor(id: string): ProductionDraft['currentStage'] {
  return ({
    'WFT-04': 'producing',
    'WFT-05': 'processing',
    'WFT-06': 'special-processing',
    'WFT-07': 'result-summarizing',
    'WFT-08': 'export-preparable',
    'WFT-09': 'exported',
  } as Record<string, ProductionDraft['currentStage']>)[id] ?? 'blocked';
}

function workflowError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
