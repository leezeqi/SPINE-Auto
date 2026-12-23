import { ContractError } from '../../contracts/validation.ts';
import type { ProductionStage } from './base.ts';

export type WorkflowTransitionId =
  | 'WFT-01' | 'WFT-02' | 'WFT-03' | 'WFT-04' | 'WFT-05' | 'WFT-06'
  | 'WFT-07' | 'WFT-08' | 'WFT-09' | 'WFT-10' | 'WFT-11' | 'WFT-12';

export type WorkflowTransition = {
  id: WorkflowTransitionId;
  from: readonly ProductionStage[];
  event: string;
  guard: string;
  atomicAction: string;
  to: readonly ProductionStage[];
  boundary: string;
};

const MAIN_STAGES = ['created', 'identity-processing', 'identity-resolved', 'plan-ready', 'producing', 'processing', 'special-processing', 'result-summarizing', 'export-preparable', 'exported'] as const satisfies readonly ProductionStage[];
const ACTIVE_STAGES = MAIN_STAGES.slice(0, -1);

export const WORKFLOW_TRANSITIONS: readonly WorkflowTransition[] = Object.freeze([
  transition('WFT-01', ['created'], 'identity-command-submitted', 'draft and profile pin committed', 'save character text and validate optional references; no independent master generation', ['identity-processing'], 'profile not ready blocks only new production; readable history remains exportable'),
  transition('WFT-02', ['identity-processing'], 'identity-task-terminal', 'character text saved and optional references terminal or absent; prompt-only input is valid', 'save identity revision and actual optional reference state', ['identity-resolved'], 'reference failure blocks only operations depending on that image, not character text'),
  transition('WFT-03', ['identity-resolved'], 'plan-compiled', 'character input revision readable with reference responsibilities and gaps recorded', 'freeze identity, style lock, and prompt inputs; compile overlay, frame presets, and DAG', ['plan-ready'], 'optional identity image is not required; missing references affect only dependent tasks'),
  transition('WFT-04', ['plan-ready'], 'production-started', 'DAG closed and capability and fee state calculated', 'submit local tasks and only authorized paid tasks', ['producing'], 'fee wait pauses only paid tasks'),
  transition('WFT-05', ['producing'], 'image-tasks-terminal', 'all image tasks terminal', 'select current production image and create processing tasks', ['processing'], 'unknown is not automatically retried and no successful image still continues'),
  transition('WFT-06', ['processing'], 'normal-processing-terminal', 'all normal tasks terminal or absent', 'retain full image in ProductionImage, never as a component; select only actual component revisions', ['special-processing'], 'no candidate or processing failure remains local; do not wait for a user mask'),
  transition('WFT-07', ['special-processing'], 'special-tasks-terminal', 'all special, weapon, and effect tasks terminal or absent', 'freeze task facts, selections, missing items, and attention notices', ['result-summarizing'], 'exhausted strategies record failure and continue'),
  transition('WFT-08', ['result-summarizing'], 'summary-saved', 'summary can be recomputed from current facts', 'save result summary and create or reuse RepairPlan for bounded local checks and frame search', ['export-preparable'], 'failed, missing, stale, and attention do not block export; no hidden paid generation'),
  transition('WFT-09', ['export-preparable'], 'export-requested', 'target path passes safety checks', 'freeze snapshot, write, reread, verify, and receipt', ['exported', 'export-preparable'], 'only export technical failures block this attempt'),
  transition('WFT-10', ACTIVE_STAGES, 'activity-control', 'pause, cancel, or resume guard satisfied', 'persist real job and attempt state and reproject', [...ACTIVE_STAGES, 'paused', 'cancelled'], 'sent provider work cannot be disguised as uncharged cancellation'),
  transition('WFT-11', ['identity-processing', 'identity-resolved', 'plan-ready', 'producing', 'processing', 'special-processing', 'result-summarizing'], 'partial-export-requested', 'workspace can be frozen', 'recompute summary and enter partial export', ['export-preparable'], 'coverage and content checks are not prerequisites'),
  transition('WFT-12', [...MAIN_STAGES, 'paused', 'blocked'], 'upstream-head-changed', 'profile, identity, overlay, plan, or result input changed', 'mark explicit dependency closure stale and create revisions', MAIN_STAGES.slice(0, -1), 'history remains and stale revisions may be explicitly exported'),
]);

export type WorkflowDriftCaseId =
  | 'CASE-WFD-01-NO-QUALITY-BLOCK'
  | 'CASE-WFD-02-ALL-FAILED-PARTIAL-EXPORT'
  | 'CASE-WFD-03-AUTO-NO-CANDIDATE'
  | 'CASE-WFD-04-USER-PIN-LATE-RESULT'
  | 'CASE-WFD-05-FOUNDATION-GATE'
  | 'CASE-WFD-06-API-CONFIG-SCOPED-MIGRATION'
  | 'CASE-WFD-07-ROUTE-AND-PROVIDER-GATE-SCOPE'
  | 'CASE-WFD-08-EXHAUSTED-USER-RECOVERY'
  | 'CASE-WFD-09-UPSTREAM-REVISION-RECOVERY'
  | 'CASE-WFD-10-LOCAL-IMPORT-ENTRY'
  | 'CASE-WFD-11-PROMPT-INPUT-INTEGRITY'
  | 'CASE-WFD-12-PROVIDER-SYNC-SCOPE'
  | 'CASE-WFD-13-RUNTIME-INPUT-INDEPENDENCE';

export const WORKFLOW_DRIFT_CASES = Object.freeze([
  drift('CASE-WFD-01-NO-QUALITY-BLOCK', 'content diagnostics never alter technical terminal state, trigger paid retry, block projection, or block export'),
  drift('CASE-WFD-02-ALL-FAILED-PARTIAL-EXPORT', 'failed, skipped, or unknown tasks still permit truthful partial or empty export'),
  drift('CASE-WFD-03-AUTO-NO-CANDIDATE', 'automatic mode retains a readable full image or records missing without manual waits, loops, or runtime LLM guesses'),
  drift('CASE-WFD-04-USER-PIN-LATE-RESULT', 'user pin wins over duplicate, late, and newer results until explicitly removed'),
  drift('CASE-WFD-05-FOUNDATION-GATE', 'D4 through D6 cannot start without current D0 through D3 evidence and ready profiles'),
  drift('CASE-WFD-06-API-CONFIG-SCOPED-MIGRATION', 'API Settings owns the exact model binding manifest, Host owns endpoint construction, and configuration drift fails closed'),
  drift('CASE-WFD-07-ROUTE-AND-PROVIDER-GATE-SCOPE', 'default to an eligible exact Provider binding or local-import waiting for user input; test adapters require explicit selection; rejected Provider tasks do not block independent local work'),
  drift('CASE-WFD-08-EXHAUSTED-USER-RECOVERY', 'automatic attempt exhaustion preserves history and still exposes an explicit user recovery action without an external request'),
  drift('CASE-WFD-09-UPSTREAM-REVISION-RECOVERY', 'upstream changes create new revisions and stale dependency closure without reusing consumed fee authorization'),
  drift('CASE-WFD-10-LOCAL-IMPORT-ENTRY', 'prompt-only identity can enter per-task local import without Provider configuration or external requests'),
  drift('CASE-WFD-11-PROMPT-INPUT-INTEGRITY', 'the recorded request preserves current prompt, negative prompt, operation, size, and references without historical prompt injection'),
  drift('CASE-WFD-12-PROVIDER-SYNC-SCOPE', 'Provider synchronization failure blocks only Provider operations and preserves local project access and recovery'),
  drift('CASE-WFD-13-RUNTIME-INPUT-INDEPENDENCE', 'the Host starts from consistent frozen inputs without reading analysis outputs and rejects hash drift deterministically'),
] as const);

export function assertWorkflowTransition(id: WorkflowTransitionId, from: ProductionStage, to: ProductionStage): WorkflowTransition {
  const item = WORKFLOW_TRANSITIONS.find((entry) => entry.id === id);
  if (!item) throw new ContractError('workflow-transition-id-unknown', '$.transitionId', id);
  if (!item.from.includes(from) || !item.to.includes(to)) throw new ContractError('workflow-transition-invalid', '$.transition', [id, from, to].join(':'));
  return item;
}

function transition(id: WorkflowTransitionId, from: readonly ProductionStage[], event: string, guard: string, atomicAction: string, to: readonly ProductionStage[], boundary: string): WorkflowTransition {
  return Object.freeze({ id, from: Object.freeze([...from]), event, guard, atomicAction, to: Object.freeze([...to]), boundary });
}

function drift(id: WorkflowDriftCaseId, invariant: string) {
  return Object.freeze({ id, invariant });
}

const transitionIds = WORKFLOW_TRANSITIONS.map((entry) => entry.id);
const driftIds = WORKFLOW_DRIFT_CASES.map((entry) => entry.id);
if (new Set(transitionIds).size !== 12 || transitionIds.some((id, index) => id !== 'WFT-' + String(index + 1).padStart(2, '0'))) {
  throw new ContractError('workflow-transition-registry-invalid', '$.transitions', transitionIds.join(','));
}
if (new Set(driftIds).size !== 13 || driftIds.some((id, index) => !id.startsWith('CASE-WFD-' + String(index + 1).padStart(2, '0') + '-'))) {
  throw new ContractError('workflow-drift-registry-invalid', '$.driftCases', driftIds.join(','));
}
