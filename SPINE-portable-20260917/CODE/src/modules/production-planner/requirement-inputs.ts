import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { exactKeys, hash, record } from '../contracts/validation.ts';
import { parseComponentViewRequirement, type ComponentViewRequirement } from '../role-production/contracts/component-view-requirement.ts';
import { parseComponentRequirementInputPins, requirementInputRevision, type ComponentRequirementInputPins } from '../component-revisions/requirement-selection-contracts.ts';
import type { ProductionPlan } from './contracts.ts';
import { resolvePlanFrameInput } from './frame-inputs.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type RequirementPlanInput = { requirement: ComponentViewRequirement; inputPins: ComponentRequirementInputPins; inputRevision: string };

export function parseRequirementPlanInput(value: unknown, path = '$'): RequirementPlanInput {
  const source = record(value, path);
  exactKeys(source, ['requirement', 'inputPins', 'inputRevision'], path);
  const parsed = { requirement: parseComponentViewRequirement(source.requirement, `${path}.requirement`), inputPins: parseComponentRequirementInputPins(source.inputPins, `${path}.inputPins`), inputRevision: hash(source.inputRevision, `${path}.inputRevision`) };
  if (parsed.inputRevision !== requirementInputRevision(parsed.requirement, parsed.inputPins)) throw requirementPlanError('PLAN_REQUIREMENT_INPUT_INVALID');
  return parsed;
}

// Validation is derived from frozen task ancestors, never a mutable selection.
export function validatePlanRequirements(plan: ProductionPlan): void {
  const inputs = plan.requirementInputs!, owners = plan.requirementOwners!;
  if (canonicalJson(inputs.map((entry) => entry.requirement.requirementId)) !== canonicalJson(owners.map((entry) => entry.requirementId))) throw requirementPlanError('PLAN_REQUIREMENT_OWNER_SET_MISMATCH');
  const expected = new Map(plan.tasks.map((entry) => [entry.task.taskId, new Set<string>()]));
  for (const reference of plan.weaponImageInputs ?? []) {
    const image = plan.tasks.find((entry) => entry.imageTaskSpec?.outputScope?.kind === 'full-weapon' && entry.imageTaskSpec.outputScope.referenceRevision === reference.revision)!;
    const visit = (taskId: string) => {
      const ids = expected.get(taskId)!;
      if (reference.requirementIds.every((id) => ids.has(id))) return;
      reference.requirementIds.forEach((id) => ids.add(id));
      plan.tasks.filter((entry) => entry.task.dependencyIds.includes(taskId)).forEach((entry) => visit(entry.task.taskId));
    };
    visit(image.task.taskId);
  }
  for (const input of inputs) {
    const { requirement, inputPins } = input;
    if (plan.styleLockRevision !== undefined && inputPins.styleLockRevision !== plan.styleLockRevision) throw requirementPlanError('PLAN_REQUIREMENT_STYLE_MISMATCH');
    if (inputPins.generationContextRevision !== (plan.generationContext ? workspaceHash(plan.generationContext) : undefined)) throw requirementPlanError('PLAN_REQUIREMENT_GENERATION_CONTEXT_MISMATCH');
    if (requirement.templateId !== plan.templateId || inputPins.profileRevision !== plan.profileRevision || inputPins.identityRevision !== plan.identityRevision || inputPins.generationBackground !== (plan.generationBackground ?? 'auto')) throw requirementPlanError('PLAN_REQUIREMENT_SCOPE_MISMATCH');
    const owner = owners.find((entry) => entry.requirementId === requirement.requirementId)!;
    const matches = plan.tasks.filter((entry) => entry.task.kind === 'publish' && entry.task.status !== 'skipped' && entry.targetComponentIds.includes(requirement.componentId)
      && resolvePlanFrameInput(plan, entry.task.taskId)?.capture.revision === inputPins.frameCaptureRevision);
    if (requirement.sourceStatus !== 'observable') {
      if (owner.taskId !== null) throw requirementPlanError('PLAN_REQUIREMENT_UNOBSERVABLE_OWNER');
      continue;
    }
    if (owner.taskId === null) {
      if (matches.length) throw requirementPlanError('PLAN_REQUIREMENT_OWNER_MISSING');
      continue;
    }
    if (matches.length !== 1 || matches[0].task.taskId !== owner.taskId) throw requirementPlanError('PLAN_REQUIREMENT_OWNER_INVALID');
    const visit = (taskId: string) => {
      const ids = expected.get(taskId)!;
      if (ids.has(requirement.requirementId)) return;
      ids.add(requirement.requirementId);
      plan.tasks.find((entry) => entry.task.taskId === taskId)!.task.dependencyIds.forEach(visit);
    };
    visit(owner.taskId);
  }
  for (const task of plan.tasks) {
    const ids = [...expected.get(task.task.taskId)!].sort(compareUnicodeCodePoints);
    if (canonicalJson(task.requirementIds) !== canonicalJson(ids)) throw requirementPlanError('PLAN_TASK_REQUIREMENT_MISMATCH');
    const refs = ids.map((id) => `requirement:${inputs.find((entry) => entry.requirement.requirementId === id)!.inputRevision}`).sort(compareUnicodeCodePoints);
    if (canonicalJson(task.task.inputRefs.filter((ref) => ref.startsWith('requirement:'))) !== canonicalJson(refs)) throw requirementPlanError('PLAN_TASK_REQUIREMENT_PIN_MISMATCH');
  }
}

function requirementPlanError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
