import {
  arrayOf,
  bool,
  enumeration,
  exactKeys,
  hash,
  integer,
  isoUtc,
  nullable,
  nullableText,
  record,
  schema,
  text,
  uuidV4,
} from '../contracts/validation.ts';
import { roleProductionTaskIdempotencyKey, roleProductionTaskScopeKey, type RoleProductionTaskIdentityScope } from '../role-production/identifiers.ts';

export const ROLE_PRODUCTION_TASK_KINDS = [
  'lock-frame',
  'generate-image',
  'normalize-image',
  'remove-background',
  'detect-components',
  'register-image',
  'segment-image',
  'crop-component',
  'publish-component',
  'special-asset',
  'weapon-asset',
  'effect-asset',
  'export-delivery',
] as const;

export type RoleProductionTaskKind = typeof ROLE_PRODUCTION_TASK_KINDS[number];
export type RoleProductionTaskRunState =
  | 'planned'
  | 'queued'
  | 'running'
  | 'cancel-requested'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'cancelled';
export type RoleProductionTaskControl = 'active' | 'pause-requested' | 'paused';
export type RoleProductionExecutionKind = 'local' | 'provider';

export const TASK_RUN_EVENT_TYPES = [
  'created',
  'queued',
  'leased',
  'started',
  'heartbeat',
  'provider-issued',
  'pause-requested',
  'paused',
  'resumed',
  'cancel-requested',
  'cancelled',
  'succeeded',
  'failed',
  'unknown',
  'retry-requested',
  'late-result-quarantined',
  'result-pinned',
  'result-unpinned',
] as const;

export type TaskRunEventType = typeof TASK_RUN_EVENT_TYPES[number];
export type RoleProductionTaskAttemptV1 = {
  attemptId: string;
  ordinal: number;
  createdAt: string;
};
export type RoleProductionTaskLeaseV1 = {
  attemptId: string;
  owner: string;
  heartbeatAt: string;
  expiresAt: string;
};
export type RoleProductionTaskRunEventV1 = {
  sequence: number;
  eventId: string;
  type: TaskRunEventType;
  attemptId: string | null;
  at: string;
  code: string | null;
  resultRef: string | null;
};
export type QuarantinedTaskResultV1 = {
  attemptId: string;
  resultRef: string;
  receivedAt: string;
  reasonCode: 'TASKRUN_LATE_ATTEMPT' | 'TASKRUN_CANCELLED_RESULT' | 'TASKRUN_RESULT_PINNED';
};
export type RoleProductionTaskRunV2 = {
  schemaVersion: 'role-production-task-run-2';
  taskRunId: string;
  taskId: string;
  scope: RoleProductionTaskIdentityScope;
  scopeKey: string;
  taskKind: RoleProductionTaskKind;
  executionKind: RoleProductionExecutionKind;
  idempotencyKey: string;
  inputHash: string;
  state: RoleProductionTaskRunState;
  control: RoleProductionTaskControl;
  currentAttemptId: string | null;
  attempts: RoleProductionTaskAttemptV1[];
  lease: RoleProductionTaskLeaseV1 | null;
  timeoutMs: number;
  maxAttempts: number;
  currentResultRef: string | null;
  pinnedResultRef: string | null;
  quarantinedResults: QuarantinedTaskResultV1[];
  events: RoleProductionTaskRunEventV1[];
  createdAt: string;
  updatedAt: string;
};

export type RoleProductionTaskRunV1 = RoleProductionTaskRunV2;
export type RoleProductionTaskSpec = Pick<RoleProductionTaskRunV2,
  'taskId' | 'scope' | 'scopeKey' | 'taskKind' | 'executionKind' | 'idempotencyKey' | 'inputHash' | 'timeoutMs' | 'maxAttempts'>;

const TASK_RUN_STATES = ['planned', 'queued', 'running', 'cancel-requested', 'succeeded', 'failed', 'unknown', 'cancelled'] as const;
const TASK_RUN_CONTROLS = ['active', 'pause-requested', 'paused'] as const;
const EXECUTION_KINDS = ['local', 'provider'] as const;
const TERMINAL_STATES = new Set<RoleProductionTaskRunState>(['succeeded', 'failed', 'unknown', 'cancelled']);

export function parseRoleProductionTaskRunV2(value: unknown): RoleProductionTaskRunV2 {
  const source = record(value, '$');
  schema(source, 'role-production-task-run-2', '$');
  exactKeys(source, [
    'schemaVersion', 'taskRunId', 'taskId', 'scope', 'scopeKey', 'taskKind', 'executionKind', 'idempotencyKey', 'inputHash',
    'state', 'control', 'currentAttemptId', 'attempts', 'lease', 'timeoutMs', 'maxAttempts',
    'currentResultRef', 'pinnedResultRef', 'quarantinedResults', 'events', 'createdAt', 'updatedAt',
  ], '$');
  const state = enumeration(source.state, TASK_RUN_STATES, '$.state');
  const control = enumeration(source.control, TASK_RUN_CONTROLS, '$.control');
  const attempts = arrayOf(source.attempts, '$.attempts', parseAttempt);
  const attemptIds = new Set(attempts.map((attempt) => attempt.attemptId));
  if (attemptIds.size !== attempts.length) throw contractFailure('TASKRUN_ATTEMPT_DUPLICATE');
  attempts.forEach((attempt, index) => {
    if (attempt.ordinal !== index + 1) throw contractFailure('TASKRUN_ATTEMPT_ORDER_INVALID');
  });
  const maxAttempts = integer(source.maxAttempts, '$.maxAttempts', 1);
  if (attempts.length > maxAttempts) throw contractFailure('TASKRUN_ATTEMPTS_EXHAUSTED');
  const currentAttemptId = nullable(source.currentAttemptId, '$.currentAttemptId', uuidV4);
  if (currentAttemptId && !attemptIds.has(currentAttemptId)) throw contractFailure('TASKRUN_CURRENT_ATTEMPT_UNKNOWN');
  const lease = source.lease === null ? null : parseLease(source.lease, '$.lease');
  if (lease && (lease.attemptId !== currentAttemptId || !attemptIds.has(lease.attemptId))) throw contractFailure('TASKRUN_LEASE_ATTEMPT_MISMATCH');
  if (lease && !['queued', 'running', 'cancel-requested'].includes(state)) throw contractFailure('TASKRUN_LEASE_STATE_INVALID');
  if (TERMINAL_STATES.has(state) && lease) throw contractFailure('TASKRUN_TERMINAL_LEASE_INVALID');
  if (['running', 'cancel-requested'].includes(state) && !currentAttemptId) throw contractFailure('TASKRUN_ACTIVE_ATTEMPT_REQUIRED');
  if (control !== 'active' && !['queued', 'running'].includes(state)) throw contractFailure('TASKRUN_CONTROL_STATE_INVALID');
  const currentResultRef = nullable(source.currentResultRef, '$.currentResultRef', hash);
  const pinnedResultRef = nullable(source.pinnedResultRef, '$.pinnedResultRef', hash);
  if (state === 'succeeded' && !currentResultRef) throw contractFailure('TASKRUN_SUCCEEDED_RESULT_REQUIRED');
  if (pinnedResultRef && currentResultRef !== pinnedResultRef) throw contractFailure('TASKRUN_PIN_CURRENT_MISMATCH');
  const quarantinedResults = arrayOf(source.quarantinedResults, '$.quarantinedResults', parseQuarantinedResult);
  for (const entry of quarantinedResults) if (!attemptIds.has(entry.attemptId)) throw contractFailure('TASKRUN_QUARANTINE_ATTEMPT_UNKNOWN');
  if (new Set(quarantinedResults.map((entry) => `${entry.attemptId}\0${entry.resultRef}`)).size !== quarantinedResults.length) {
    throw contractFailure('TASKRUN_QUARANTINE_DUPLICATE');
  }
  const events = arrayOf(source.events, '$.events', parseEvent);
  const eventIds = new Set<string>();
  events.forEach((event, index) => {
    if (event.sequence !== index + 1) throw contractFailure('TASKRUN_EVENT_ORDER_INVALID');
    if (eventIds.has(event.eventId)) throw contractFailure('TASKRUN_EVENT_DUPLICATE');
    eventIds.add(event.eventId);
    if (event.attemptId && !attemptIds.has(event.attemptId)) throw contractFailure('TASKRUN_EVENT_ATTEMPT_UNKNOWN');
  });
  if (events[0]?.type !== 'created') throw contractFailure('TASKRUN_CREATED_EVENT_REQUIRED');
  const executionKind = enumeration(source.executionKind, EXECUTION_KINDS, '$.executionKind');
  if (executionKind === 'local' && events.some((event) => event.type === 'provider-issued')) throw contractFailure('TASKRUN_LOCAL_PROVIDER_EVENT_INVALID');
  const scope = parseTaskScope(source.scope, '$.scope');
  const scopeKey = hash(source.scopeKey, '$.scopeKey');
  if (scopeKey !== roleProductionTaskScopeKey(scope)) throw contractFailure('TASKRUN_SCOPE_KEY_INVALID');
  const idempotencyKey = safeIdempotencyKey(source.idempotencyKey, '$.idempotencyKey');
  if (idempotencyKey !== roleProductionTaskIdempotencyKey(scope)) throw contractFailure('TASKRUN_IDEMPOTENCY_SCOPE_INVALID');
  return {
    schemaVersion: 'role-production-task-run-2',
    taskRunId: uuidV4(source.taskRunId, '$.taskRunId'),
    taskId: safeToken(source.taskId, '$.taskId'),
    scope,
    scopeKey,
    taskKind: enumeration(source.taskKind, ROLE_PRODUCTION_TASK_KINDS, '$.taskKind'),
    executionKind,
    idempotencyKey,
    inputHash: hash(source.inputHash, '$.inputHash'),
    state,
    control,
    currentAttemptId,
    attempts,
    lease,
    timeoutMs: integer(source.timeoutMs, '$.timeoutMs', 1),
    maxAttempts,
    currentResultRef,
    pinnedResultRef,
    quarantinedResults,
    events,
    createdAt: isoUtc(source.createdAt, '$.createdAt'),
    updatedAt: isoUtc(source.updatedAt, '$.updatedAt'),
  };
}

export function parseRoleProductionTaskSpec(value: unknown): RoleProductionTaskSpec {
  const source = record(value, '$');
  exactKeys(source, ['taskId', 'scope', 'scopeKey', 'taskKind', 'executionKind', 'idempotencyKey', 'inputHash', 'timeoutMs', 'maxAttempts'], '$');
  const scope = parseTaskScope(source.scope, '$.scope');
  const scopeKey = hash(source.scopeKey, '$.scopeKey');
  if (scopeKey !== roleProductionTaskScopeKey(scope)) throw contractFailure('TASKRUN_SCOPE_KEY_INVALID');
  const idempotencyKey = safeIdempotencyKey(source.idempotencyKey, '$.idempotencyKey');
  if (idempotencyKey !== roleProductionTaskIdempotencyKey(scope)) throw contractFailure('TASKRUN_IDEMPOTENCY_SCOPE_INVALID');
  return {
    taskId: safeToken(source.taskId, '$.taskId'),
    scope,
    scopeKey,
    taskKind: enumeration(source.taskKind, ROLE_PRODUCTION_TASK_KINDS, '$.taskKind'),
    executionKind: enumeration(source.executionKind, EXECUTION_KINDS, '$.executionKind'),
    idempotencyKey,
    inputHash: hash(source.inputHash, '$.inputHash'),
    timeoutMs: integer(source.timeoutMs, '$.timeoutMs', 1),
    maxAttempts: integer(source.maxAttempts, '$.maxAttempts', 1),
  };
}

export const parseRoleProductionTaskRunV1 = parseRoleProductionTaskRunV2;

function parseTaskScope(value: unknown, path: string): RoleProductionTaskIdentityScope {
  const source = record(value, path);
  if (source.kind === 'production') {
    exactKeys(source, ['kind', 'production'], path);
    const production = record(source.production, `${path}.production`);
    exactKeys(production, ['projectId', 'draftId', 'planBasisRevision', 'nodeSemanticKey'], `${path}.production`);
    return { kind: 'production', production: {
      projectId: safeToken(production.projectId, `${path}.production.projectId`),
      draftId: safeToken(production.draftId, `${path}.production.draftId`),
      planBasisRevision: hash(production.planBasisRevision, `${path}.production.planBasisRevision`),
      nodeSemanticKey: safeScopeText(production.nodeSemanticKey, `${path}.production.nodeSemanticKey`),
    } };
  }
  if (source.kind === 'template-preparation') {
    exactKeys(source, ['kind', 'templatePreparation'], path);
    const preparation = record(source.templatePreparation, `${path}.templatePreparation`);
    exactKeys(preparation, ['templateId', 'captureSpecHash', 'validationPass', 'algorithmVersion'], `${path}.templatePreparation`);
    return { kind: 'template-preparation', templatePreparation: {
      templateId: safeScopeText(preparation.templateId, `${path}.templatePreparation.templateId`),
      captureSpecHash: hash(preparation.captureSpecHash, `${path}.templatePreparation.captureSpecHash`),
      validationPass: enumeration(preparation.validationPass, ['screening', 'A', 'B'] as const, `${path}.templatePreparation.validationPass`),
      algorithmVersion: safeToken(preparation.algorithmVersion, `${path}.templatePreparation.algorithmVersion`),
    } };
  }
  throw contractFailure('TASKRUN_SCOPE_KIND_INVALID');
}

function parseAttempt(value: unknown, path: string): RoleProductionTaskAttemptV1 {
  const source = record(value, path);
  exactKeys(source, ['attemptId', 'ordinal', 'createdAt'], path);
  return {
    attemptId: uuidV4(source.attemptId, `${path}.attemptId`),
    ordinal: integer(source.ordinal, `${path}.ordinal`, 1),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
}

function parseLease(value: unknown, path: string): RoleProductionTaskLeaseV1 {
  const source = record(value, path);
  exactKeys(source, ['attemptId', 'owner', 'heartbeatAt', 'expiresAt'], path);
  const heartbeatAt = isoUtc(source.heartbeatAt, `${path}.heartbeatAt`);
  const expiresAt = isoUtc(source.expiresAt, `${path}.expiresAt`);
  if (Date.parse(expiresAt) <= Date.parse(heartbeatAt)) throw contractFailure('TASKRUN_LEASE_EXPIRY_INVALID');
  return {
    attemptId: uuidV4(source.attemptId, `${path}.attemptId`),
    owner: safeToken(source.owner, `${path}.owner`),
    heartbeatAt,
    expiresAt,
  };
}

function parseEvent(value: unknown, path: string): RoleProductionTaskRunEventV1 {
  const source = record(value, path);
  exactKeys(source, ['sequence', 'eventId', 'type', 'attemptId', 'at', 'code', 'resultRef'], path);
  return {
    sequence: integer(source.sequence, `${path}.sequence`, 1),
    eventId: uuidV4(source.eventId, `${path}.eventId`),
    type: enumeration(source.type, TASK_RUN_EVENT_TYPES, `${path}.type`),
    attemptId: nullable(source.attemptId, `${path}.attemptId`, uuidV4),
    at: isoUtc(source.at, `${path}.at`),
    code: nullableText(source.code, `${path}.code`),
    resultRef: nullable(source.resultRef, `${path}.resultRef`, hash),
  };
}

function parseQuarantinedResult(value: unknown, path: string): QuarantinedTaskResultV1 {
  const source = record(value, path);
  exactKeys(source, ['attemptId', 'resultRef', 'receivedAt', 'reasonCode'], path);
  return {
    attemptId: uuidV4(source.attemptId, `${path}.attemptId`),
    resultRef: hash(source.resultRef, `${path}.resultRef`),
    receivedAt: isoUtc(source.receivedAt, `${path}.receivedAt`),
    reasonCode: enumeration(source.reasonCode, ['TASKRUN_LATE_ATTEMPT', 'TASKRUN_CANCELLED_RESULT', 'TASKRUN_RESULT_PINNED'] as const, `${path}.reasonCode`),
  };
}

function safeToken(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/-]{2,255}$/u.test(parsed)) throw contractFailure('TASKRUN_TOKEN_INVALID');
  return parsed;
}

function safeIdempotencyKey(value: unknown, path: string): string {
  return safeToken(value, path);
}

function safeScopeText(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (parsed.length > 255 || /[\\/\0]/u.test(parsed)) throw contractFailure('TASKRUN_SCOPE_VALUE_INVALID');
  return parsed;
}

function contractFailure(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
