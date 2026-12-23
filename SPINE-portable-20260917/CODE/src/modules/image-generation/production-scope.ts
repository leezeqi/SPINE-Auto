import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';

export function productionImageScope(planValue: ProductionPlan, taskId: string) {
  const plan = parseProductionPlan(planValue);
  const task = plan.tasks.find((entry) => entry.task.taskId === taskId && entry.task.kind === 'image-generation');
  if (!task?.imageTaskSpec) throw Object.assign(new Error('IMAGE_PLAN_TASK_INVALID'), { code: 'IMAGE_PLAN_TASK_INVALID' });
  if (task.imageTaskSpec.schemaVersion === 'image-task-spec-1') return { schemaVersion: 'production-image-1' as const };
  return { schemaVersion: 'production-image-2' as const, outputScope: task.imageTaskSpec.outputScope!, generationBackground: plan.generationBackground ?? 'auto' };
}
