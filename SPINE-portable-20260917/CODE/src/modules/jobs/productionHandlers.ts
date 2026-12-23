import { ROLE_PRODUCTION_TASK_KINDS, type RoleProductionTaskKind } from './taskRunContracts.ts';
import {
  RoleProductionTaskHandlerRegistry,
  type RoleProductionTaskHandler,
  type RoleProductionTaskResultVerifier,
} from './taskRunExecutor.ts';

export type ProductionTaskHandlerBinding = {
  handler: RoleProductionTaskHandler;
  verifyResult: RoleProductionTaskResultVerifier;
};

export function createProductionTaskHandlerRegistry(
  bindings: Partial<Record<RoleProductionTaskKind, ProductionTaskHandlerBinding>>,
): RoleProductionTaskHandlerRegistry {
  const registry = new RoleProductionTaskHandlerRegistry();
  for (const taskRunKind of ROLE_PRODUCTION_TASK_KINDS) {
    const binding = bindings[taskRunKind];
    if (binding) {
      registry.register(taskRunKind, binding.handler, { verifyResult: binding.verifyResult });
    } else {
      registry.registerUnavailable(taskRunKind, unavailableCode(taskRunKind));
    }
  }
  return registry;
}

function unavailableCode(taskRunKind: RoleProductionTaskKind): string {
  return `TASKRUN_${taskRunKind.replaceAll('-', '_').toUpperCase()}_UNAVAILABLE`;
}
