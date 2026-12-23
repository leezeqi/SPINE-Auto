import type { PlannedTask, ProductionPlan } from '../production-planner/contracts.ts';
import { PRODUCTION_TASK_KINDS, type ProductionTaskKind } from '../role-production/contracts/production.ts';
import { roleProductionTaskIdempotencyKey, roleProductionTaskScopeKey } from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { RoleProductionExecutionKind, RoleProductionTaskKind, RoleProductionTaskSpec } from './taskRunContracts.ts';

export type ProductionTaskKindMapping =
  | { status: 'mapped'; taskRunKind: RoleProductionTaskKind }
  | { status: 'stable-unavailable'; taskRunKind: null; reasonCode: string };

export const PRODUCTION_TASK_KIND_MAPPING: Readonly<Record<ProductionTaskKind, ProductionTaskKindMapping>> = Object.freeze({
  identity: { status: 'stable-unavailable', taskRunKind: null, reasonCode: 'TASKRUN_IDENTITY_MANAGED_BY_IDENTITY_SERVICE' },
  'frame-capture': { status: 'mapped', taskRunKind: 'lock-frame' },
  'image-generation': { status: 'mapped', taskRunKind: 'generate-image' },
  normalize: { status: 'mapped', taskRunKind: 'normalize-image' },
  'background-removal': { status: 'mapped', taskRunKind: 'remove-background' },
  detection: { status: 'mapped', taskRunKind: 'detect-components' },
  registration: { status: 'mapped', taskRunKind: 'register-image' },
  segmentation: { status: 'mapped', taskRunKind: 'segment-image' },
  crop: { status: 'mapped', taskRunKind: 'crop-component' },
  publish: { status: 'mapped', taskRunKind: 'publish-component' },
  'special-part': { status: 'mapped', taskRunKind: 'special-asset' },
  weapon: { status: 'mapped', taskRunKind: 'weapon-asset' },
  effect: { status: 'mapped', taskRunKind: 'effect-asset' },
  export: { status: 'mapped', taskRunKind: 'export-delivery' },
});

export function assertProductionTaskKindMappingComplete(): void {
  const mappedKinds = Object.keys(PRODUCTION_TASK_KIND_MAPPING).sort();
  const productionKinds = [...PRODUCTION_TASK_KINDS].sort();
  if (JSON.stringify(mappedKinds) !== JSON.stringify(productionKinds)) throw mappingError('PRODUCTION_TASK_KIND_MAPPING_INCOMPLETE');
  const taskRunKinds = Object.values(PRODUCTION_TASK_KIND_MAPPING)
    .filter((entry): entry is Extract<ProductionTaskKindMapping, { status: 'mapped' }> => entry.status === 'mapped')
    .map((entry) => entry.taskRunKind);
  if (new Set(taskRunKinds).size !== taskRunKinds.length) throw mappingError('PRODUCTION_TASK_KIND_MAPPING_NOT_UNIQUE');
}

export function productionTaskRunSpec(plan: ProductionPlan, planned: PlannedTask): RoleProductionTaskSpec {
  const mapping = PRODUCTION_TASK_KIND_MAPPING[planned.task.kind];
  if (mapping.status !== 'mapped') throw mappingError(mapping.reasonCode);
  const scope = {
    kind: 'production' as const,
    production: {
      projectId: planned.task.scope.projectId,
      draftId: planned.task.scope.draftId,
      planBasisRevision: planned.task.scope.planBasisRevision,
      nodeSemanticKey: planned.task.scope.nodeSemanticKey,
    },
  };
  const executionKind: RoleProductionExecutionKind = planned.imageTaskSpec?.execution === 'provider' ? 'provider' : 'local';
  return {
    taskId: planned.task.taskId,
    scope,
    scopeKey: roleProductionTaskScopeKey(scope),
    taskKind: mapping.taskRunKind,
    executionKind,
    idempotencyKey: roleProductionTaskIdempotencyKey(scope),
    inputHash: workspaceHash({ planRevision: plan.planRevision, task: planned.task, imageTaskSpec: planned.imageTaskSpec }),
    timeoutMs: executionKind === 'provider' ? 600_000 : 120_000,
    maxAttempts: 3,
  };
}

function mappingError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
