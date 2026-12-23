import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { ProductionPlan } from './contracts.ts';
import type { TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import type { ImageOutputScope } from './image-output-scope.ts';

// Frozen inside ProductionPlan, with its image bytes in the existing Workspace
// CAS. This is a user-declared complete reference, not a generated weapon.
export type WeaponImageInput = {
  schemaVersion: 'weapon-image-input-1'; revision: string; draftId: string;
  profileRevision: string; weaponId: string; requirementIds: string[];
  referenceArtifact: ArtifactPointer; sourceLabel: string; userActionId: string;
};

export function parseWeaponImageInput(value: unknown, path = '$'): WeaponImageInput {
  const source = record(value, path);
  schema(source, 'weapon-image-input-1', path);
  exactKeys(source, ['schemaVersion', 'revision', 'draftId', 'profileRevision', 'weaponId', 'requirementIds', 'referenceArtifact', 'sourceLabel', 'userActionId'], path);
  const requirementIds = arrayOf(source.requirementIds, `${path}.requirementIds`, text);
  if (!requirementIds.length || new Set(requirementIds).size !== requirementIds.length || canonicalJson(requirementIds) !== canonicalJson([...requirementIds].sort(compareUnicodeCodePoints))) throw weaponInputError('PLAN_WEAPON_REQUIREMENTS_INVALID');
  const referenceArtifact = parseArtifactPointer(source.referenceArtifact, `${path}.referenceArtifact`);
  if (referenceArtifact.artifactRef !== `cas:${referenceArtifact.sha256}` || !['image/png', 'image/jpeg', 'image/webp'].includes(referenceArtifact.mediaType)) throw weaponInputError('PLAN_WEAPON_REFERENCE_INVALID');
  const core = { schemaVersion: 'weapon-image-input-1' as const, draftId: text(source.draftId, `${path}.draftId`), profileRevision: hash(source.profileRevision, `${path}.profileRevision`), weaponId: text(source.weaponId, `${path}.weaponId`), requirementIds, referenceArtifact, sourceLabel: text(source.sourceLabel, `${path}.sourceLabel`), userActionId: text(source.userActionId, `${path}.userActionId`) };
  const revision = hash(source.revision, `${path}.revision`);
  if (revision !== workspaceHash(core)) throw weaponInputError('PLAN_WEAPON_INPUT_REVISION_INVALID');
  return { ...core, revision };
}

export function weaponImageOutputScope(input: WeaponImageInput): ImageOutputScope {
  return { kind: 'full-weapon', weaponId: input.weaponId, referenceArtifact: input.referenceArtifact, referenceRevision: input.revision, userActionId: input.userActionId };
}

export function validateWeaponImageInputs(plan: ProductionPlan, profile?: TemplateProductionProfile): void {
  const inputs = plan.weaponImageInputs ?? [];
  const imageTasks = plan.tasks.filter((entry) => entry.imageTaskSpec?.outputScope?.kind === 'full-weapon');
  if (inputs.length !== imageTasks.length) throw weaponInputError('PLAN_WEAPON_TASK_SET_MISMATCH');
  for (const input of inputs) {
    if (plan.schemaVersion !== 'production-plan-4' || input.draftId !== plan.draftId || input.profileRevision !== plan.profileRevision) throw weaponInputError('PLAN_WEAPON_INPUT_SCOPE_MISMATCH');
    const targets = input.requirementIds.map((id) => plan.requirementInputs?.find((entry) => entry.requirement.requirementId === id)?.requirement.componentId);
    if (targets.some((id) => !id)) throw weaponInputError('PLAN_WEAPON_REQUIREMENT_UNKNOWN');
    if (profile && !profile.weaponProfiles.some((weapon) => weapon.weaponId === input.weaponId && targets.every((id) => weapon.componentIds.includes(id!)))) throw weaponInputError('PLAN_WEAPON_COMPONENT_MISMATCH');
    const tasks = imageTasks.filter((entry) => entry.imageTaskSpec!.outputScope!.kind === 'full-weapon' && entry.imageTaskSpec!.outputScope!.referenceRevision === input.revision);
    if (tasks.length !== 1 || canonicalJson(tasks[0].imageTaskSpec!.outputScope) !== canonicalJson(weaponImageOutputScope(input))) throw weaponInputError('PLAN_WEAPON_TASK_SCOPE_MISMATCH');
    const task = tasks[0];
    if (task.task.dependencyIds.length || task.task.inputRefs.some((ref) => ref.startsWith('frame-color-alpha:')) || !task.task.inputRefs.includes(`weapon-reference:${input.revision}`)
      || canonicalJson(task.targetComponentIds) !== canonicalJson([...new Set(targets)].sort(compareUnicodeCodePoints))
      || task.imageTaskSpec!.operation !== 'image-edit' || task.imageTaskSpec!.referenceCount < 1) throw weaponInputError('PLAN_WEAPON_TASK_INPUT_MISMATCH');
  }
}

function weaponInputError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
