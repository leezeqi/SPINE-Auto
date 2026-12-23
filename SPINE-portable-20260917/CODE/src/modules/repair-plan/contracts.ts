import { arrayOf, assertUnique, enumeration, exactKeys, hash, integer, record, schema, text } from '../contracts/validation.ts';
import { parseComponentRequirementInputPins, type ComponentRequirementInputPins } from '../component-revisions/requirement-selection-contracts.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type RepairTarget = { requirementId: string; inputPins: ComponentRequirementInputPins };
export type RepairAction = { actionId: string; kind: 'recapture' | 'reprocess' | 'alternate-frame' | 'regenerate-frame' | 'user-edit'; targetRequirementIds: string[]; frameCaptureRevision: string | null };
export type RepairImageTask = { imageTaskId: string; frameCaptureRevision: string; targetRequirementIds: string[]; outputKind: 'full-character-frame' };
export type RepairPlan = {
  schemaVersion: 'repair-plan-1'; repairPlanId: string; draftId: string; revision: string; parentRevision: string | null;
  diagnosticRefs: string[]; targetRequirementIds: string[]; inputPins: RepairTarget[]; actions: RepairAction[];
  localAttemptKeys: string[]; imageTasks: RepairImageTask[]; requestDelta: number | null;
  state: 'planned' | 'local-running' | 'awaiting-generation' | 'running' | 'rechecked' | 'resolved' | 'unresolved' | 'dismissed' | 'superseded';
  stopReason: string | null;
};

function ids(value: unknown, path: string): string[] { const parsed = arrayOf(value, path, text); assertUnique(parsed, path); if (!parsed.length) throw new Error('REPAIR_TARGETS_REQUIRED'); return parsed; }

export function repairPlanId(input: Pick<RepairPlan, 'draftId' | 'diagnosticRefs' | 'inputPins' | 'actions' | 'imageTasks' | 'requestDelta'>): string {
  return `repair-plan-${workspaceHash({ draftId: input.draftId, diagnosticRefs: input.diagnosticRefs, inputPins: input.inputPins, actions: input.actions, imageTasks: input.imageTasks, requestDelta: input.requestDelta }).slice(7, 47)}`;
}

export function parseRepairPlan(value: unknown, path = '$'): RepairPlan {
  const source = record(value, path); schema(source, 'repair-plan-1', path);
  exactKeys(source, ['schemaVersion', 'repairPlanId', 'draftId', 'revision', 'parentRevision', 'diagnosticRefs', 'targetRequirementIds', 'inputPins', 'actions', 'localAttemptKeys', 'imageTasks', 'requestDelta', 'state', 'stopReason'], path);
  const parsed: RepairPlan = {
    schemaVersion: 'repair-plan-1', repairPlanId: text(source.repairPlanId, `${path}.repairPlanId`), draftId: text(source.draftId, `${path}.draftId`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    diagnosticRefs: arrayOf(source.diagnosticRefs, `${path}.diagnosticRefs`, hash), targetRequirementIds: ids(source.targetRequirementIds, `${path}.targetRequirementIds`),
    inputPins: arrayOf(source.inputPins, `${path}.inputPins`, (entry, entryPath) => { const item = record(entry, entryPath); exactKeys(item, ['requirementId', 'inputPins'], entryPath); return { requirementId: text(item.requirementId, `${entryPath}.requirementId`), inputPins: parseComponentRequirementInputPins(item.inputPins, `${entryPath}.inputPins`) }; }),
    actions: arrayOf(source.actions, `${path}.actions`, (entry, entryPath) => { const item = record(entry, entryPath); exactKeys(item, ['actionId', 'kind', 'targetRequirementIds', 'frameCaptureRevision'], entryPath); return { actionId: text(item.actionId, `${entryPath}.actionId`), kind: enumeration(item.kind, ['recapture', 'reprocess', 'alternate-frame', 'regenerate-frame', 'user-edit'] as const, `${entryPath}.kind`), targetRequirementIds: ids(item.targetRequirementIds, `${entryPath}.targetRequirementIds`), frameCaptureRevision: item.frameCaptureRevision === null ? null : hash(item.frameCaptureRevision, `${entryPath}.frameCaptureRevision`) }; }),
    localAttemptKeys: arrayOf(source.localAttemptKeys, `${path}.localAttemptKeys`, text),
    imageTasks: arrayOf(source.imageTasks, `${path}.imageTasks`, (entry, entryPath) => { const item = record(entry, entryPath); exactKeys(item, ['imageTaskId', 'frameCaptureRevision', 'targetRequirementIds', 'outputKind'], entryPath); return { imageTaskId: text(item.imageTaskId, `${entryPath}.imageTaskId`), frameCaptureRevision: hash(item.frameCaptureRevision, `${entryPath}.frameCaptureRevision`), targetRequirementIds: ids(item.targetRequirementIds, `${entryPath}.targetRequirementIds`), outputKind: enumeration(item.outputKind, ['full-character-frame'] as const, `${entryPath}.outputKind`) }; }),
    requestDelta: source.requestDelta === null ? null : integer(source.requestDelta, `${path}.requestDelta`, 0),
    state: enumeration(source.state, ['planned', 'local-running', 'awaiting-generation', 'running', 'rechecked', 'resolved', 'unresolved', 'dismissed', 'superseded'] as const, `${path}.state`), stopReason: source.stopReason === null ? null : text(source.stopReason, `${path}.stopReason`),
  };
  assertUnique(parsed.diagnosticRefs, `${path}.diagnosticRefs`); assertUnique(parsed.inputPins.map((entry) => entry.requirementId), `${path}.inputPins`); assertUnique(parsed.actions.map((entry) => entry.actionId), `${path}.actions`); assertUnique(parsed.localAttemptKeys, `${path}.localAttemptKeys`); assertUnique(parsed.imageTasks.map((entry) => entry.imageTaskId), `${path}.imageTasks`); assertUnique(parsed.imageTasks.map((entry) => entry.frameCaptureRevision), `${path}.imageTasks.frameCaptureRevision`);
  const targets = new Set(parsed.targetRequirementIds);
  if (!parsed.diagnosticRefs.length || !parsed.actions.length || parsed.inputPins.length !== targets.size || parsed.inputPins.some((entry) => !targets.has(entry.requirementId))
    || [...parsed.actions, ...parsed.imageTasks].some((entry) => entry.targetRequirementIds.some((id) => !targets.has(id)))) throw new Error('REPAIR_PLAN_TARGET_BINDING_INVALID');
  if (parsed.targetRequirementIds.some((id) => !parsed.actions.some((action) => action.targetRequirementIds.includes(id)))) throw new Error('REPAIR_TARGET_ACTION_MISSING');
  if (parsed.actions.some((action) => action.kind === 'regenerate-frame' && action.frameCaptureRevision === null)) throw new Error('REPAIR_GENERATION_FRAME_REQUIRED');
  for (const image of parsed.imageTasks) if (!image.targetRequirementIds.every((id) => parsed.actions.some((action) => action.kind === 'regenerate-frame' && action.frameCaptureRevision === image.frameCaptureRevision && action.targetRequirementIds.includes(id)))) throw new Error('REPAIR_IMAGE_OWNER_MISSING');
  if (parsed.requestDelta !== null && parsed.requestDelta !== parsed.imageTasks.length) throw new Error('REPAIR_REQUEST_DELTA_INVALID');
  if (parsed.requestDelta !== null && parsed.actions.some((action) => action.kind === 'regenerate-frame' && action.targetRequirementIds.some((id) => !parsed.imageTasks.some((image) => image.frameCaptureRevision === action.frameCaptureRevision && image.targetRequirementIds.includes(id))))) throw new Error('REPAIR_GENERATION_PLANNING_INCOMPLETE');
  if (['resolved', 'unresolved', 'dismissed', 'superseded'].includes(parsed.state) !== (parsed.stopReason !== null)) throw new Error('REPAIR_STOP_REASON_INVALID');
  if (parsed.state === 'planned' && (parsed.parentRevision !== null || parsed.localAttemptKeys.length)) throw new Error('REPAIR_PLANNED_EXECUTION_INVALID');
  if (['awaiting-generation', 'running'].includes(parsed.state) && (!parsed.imageTasks.length || parsed.requestDelta !== parsed.imageTasks.length)) throw new Error('REPAIR_GENERATION_STATE_INPUT_INVALID');
  if (parsed.repairPlanId !== repairPlanId(parsed)) throw new Error('REPAIR_PLAN_ID_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw new Error('REPAIR_PLAN_REVISION_INVALID');
  return parsed;
}
