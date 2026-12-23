import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import {
  parseRoleProductionTaskRunV1,
  parseRoleProductionTaskSpec,
  type QuarantinedTaskResultV1,
  type RoleProductionTaskRunEventV1,
  type RoleProductionTaskRunV1,
  type RoleProductionTaskSpec,
} from './taskRunContracts.ts';
import { roleProductionTaskIdempotencyKey, roleProductionTaskScopeKey } from '../role-production/identifiers.ts';

type CreateResult = { taskRun: RoleProductionTaskRunV1; idempotent: boolean; revisionHash: string };
type IdempotencyPointer = {
  schemaVersion: 'role-production-task-idempotency-1';
  taskRunId: string;
  createdEventId: string;
  specHash: string;
  spec: RoleProductionTaskSpec;
  createdAt: string;
};
type CurrentPointer = {
  schemaVersion: 'role-production-task-current-1';
  taskRunId: string;
  revisionHash: string;
};

export class TaskRunError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'TaskRunError';
    this.code = code;
  }
}

/**
 * Role-production TaskRuns live below the existing jobs root. This is the v3
 * repository adapter, not a second product queue; Workspace adoption can pin
 * its immutable revision hashes without changing the execution contract.
 */
export class RoleProductionTaskRunRepository {
  readonly jobsRoot: string;
  readonly root: string;

  constructor(jobsRoot: string) {
    this.jobsRoot = safeRoot(jobsRoot);
    this.root = path.join(this.jobsRoot, 'role-production-task-runs');
    for (const directory of ['', 'runs', 'catalog', 'idempotency']) {
      fs.mkdirSync(path.join(this.root, directory), { recursive: true });
    }
  }

  create(specValue: RoleProductionTaskSpec, nowValue?: string): CreateResult {
    const spec = parseRoleProductionTaskSpec(specValue);
    const now = validTime(nowValue);
    const specHash = sha256Canonical(spec);
    const idempotencyPath = path.join(this.root, 'idempotency', `${sha256Text(spec.idempotencyKey)}.json`);
    let pointer: IdempotencyPointer;
    if (fs.existsSync(idempotencyPath)) {
      pointer = parseIdempotencyPointer(readJson(idempotencyPath));
      if (pointer.specHash !== specHash || canonicalJson(pointer.spec) !== canonicalJson(spec)) {
        throw new TaskRunError('TASKRUN_IDEMPOTENCY_CONFLICT', 'idempotency key was reused with different task inputs');
      }
      if (!fs.existsSync(this.currentPath(pointer.taskRunId))) this.initialize(pointer);
      const current = this.read(pointer.taskRunId);
      return { ...current, idempotent: true };
    }
    const candidate: IdempotencyPointer = {
      schemaVersion: 'role-production-task-idempotency-1',
      taskRunId: randomUUID(),
      createdEventId: randomUUID(),
      specHash,
      spec,
      createdAt: now,
    };
    const reserved = writeNewAtomic(idempotencyPath, candidate, parseIdempotencyPointer);
    pointer = parseIdempotencyPointer(readJson(idempotencyPath));
    if (pointer.specHash !== specHash || canonicalJson(pointer.spec) !== canonicalJson(spec)) {
      throw new TaskRunError('TASKRUN_IDEMPOTENCY_CONFLICT', 'idempotency key was concurrently reserved with different task inputs');
    }
    this.initialize(pointer);
    const current = this.read(pointer.taskRunId);
    return { ...current, idempotent: !reserved };
  }

  read(taskRunId: string): { taskRun: RoleProductionTaskRunV1; revisionHash: string } {
    const parsedId = taskRunIdValue(taskRunId);
    const pointer = parseCurrentPointer(readJson(this.currentPath(parsedId)));
    if (pointer.taskRunId !== parsedId) throw new TaskRunError('TASKRUN_POINTER_ID_MISMATCH', 'current pointer taskRunId does not match path');
    const revisionPath = this.revisionPath(parsedId, pointer.revisionHash);
    const bytes = fs.readFileSync(revisionPath);
    if (sha256Bytes(bytes) !== pointer.revisionHash) throw new TaskRunError('TASKRUN_REVISION_HASH_MISMATCH', 'task run revision bytes do not match pointer hash');
    const taskRun = parseRoleProductionTaskRunV1(JSON.parse(bytes.toString('utf8')));
    if (taskRun.taskRunId !== parsedId) throw new TaskRunError('TASKRUN_REVISION_ID_MISMATCH', 'task run revision belongs to another run');
    return { taskRun, revisionHash: pointer.revisionHash };
  }

  list(): Array<{ taskRun: RoleProductionTaskRunV1; revisionHash: string }> {
    return fs.readdirSync(path.join(this.root, 'catalog'))
      .filter((entry) => entry.endsWith('.json'))
      .sort()
      .map((entry) => this.read(entry.slice(0, -5)));
  }

  queue(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      if (run.state === 'queued') return run;
      assertState(run, ['planned'], 'TASKRUN_QUEUE_STATE_INVALID');
      const at = validTime(nowValue);
      return appendEvent({ ...run, state: 'queued', updatedAt: at }, 'queued', at);
    });
  }

  lease(taskRunId: string, ownerValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['queued'], 'TASKRUN_LEASE_STATE_INVALID');
      if (run.control !== 'active') throw new TaskRunError('TASKRUN_PAUSED', 'paused task cannot be leased');
      if (run.lease) throw new TaskRunError('TASKRUN_ALREADY_LEASED', 'task already has a lease');
      if (run.attempts.length >= run.maxAttempts) throw new TaskRunError('TASKRUN_ATTEMPTS_EXHAUSTED', 'task has no attempts remaining');
      const at = validTime(nowValue);
      const attemptId = randomUUID();
      const attempt = { attemptId, ordinal: run.attempts.length + 1, createdAt: at };
      const next = {
        ...run,
        currentAttemptId: attemptId,
        attempts: [...run.attempts, attempt],
        lease: { attemptId, owner: safeOwner(ownerValue), heartbeatAt: at, expiresAt: plusMs(at, 30_000) },
        updatedAt: at,
      };
      return appendEvent(next, 'leased', at, attemptId);
    });
  }

  start(taskRunId: string, attemptIdValue: string, ownerValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['queued'], 'TASKRUN_START_STATE_INVALID');
      const attemptId = taskRunIdValue(attemptIdValue);
      assertLease(run, attemptId, ownerValue);
      const at = validTime(nowValue);
      const next = {
        ...run,
        state: 'running' as const,
        lease: { ...run.lease!, heartbeatAt: at, expiresAt: plusMs(at, 30_000) },
        updatedAt: at,
      };
      return appendEvent(next, 'started', at, attemptId);
    });
  }

  heartbeat(taskRunId: string, attemptIdValue: string, ownerValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['queued', 'running', 'cancel-requested'], 'TASKRUN_HEARTBEAT_STATE_INVALID');
      const attemptId = taskRunIdValue(attemptIdValue);
      assertLease(run, attemptId, ownerValue);
      const at = validTime(nowValue);
      return appendEvent({
        ...run,
        lease: { ...run.lease!, heartbeatAt: at, expiresAt: plusMs(at, 30_000) },
        updatedAt: at,
      }, 'heartbeat', at, attemptId);
    });
  }

  markProviderIssued(taskRunId: string, attemptIdValue: string, feeBatchRevisionValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['running'], 'TASKRUN_PROVIDER_ISSUE_STATE_INVALID');
      if (run.executionKind !== 'provider') throw new TaskRunError('TASKRUN_PROVIDER_ISSUE_LOCAL_INVALID', 'local task cannot issue provider request');
      const attemptId = assertCurrentAttempt(run, attemptIdValue);
      const feeBatchRevision = resultHash(feeBatchRevisionValue);
      const issued = providerIssueEvent(run, attemptId);
      if (issued) {
        if (issued.code !== feeBatchRevision) throw new TaskRunError('TASKRUN_PROVIDER_AUTHORIZATION_MISMATCH', 'attempt was issued with another fee batch revision');
        return run;
      }
      if (providerWasIssuedForFeeBatch(run, feeBatchRevision)) throw new TaskRunError('TASKRUN_PROVIDER_AUTHORIZATION_CONSUMED', 'fee batch revision already issued a provider request');
      const priorProviderIssued = run.events.some((event) => event.type === 'provider-issued');
      const retryAuthorization = [...run.events].reverse().find((event) => event.type === 'retry-requested');
      if (priorProviderIssued && retryAuthorization?.code !== feeBatchRevision) {
        throw new TaskRunError('TASKRUN_PROVIDER_RETRY_AUTHORIZATION_MISMATCH', 'provider retry attempt is not bound to this fee batch revision');
      }
      const at = validTime(nowValue);
      return appendEvent({ ...run, updatedAt: at }, 'provider-issued', at, attemptId, feeBatchRevision);
    });
  }

  requestPause(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['queued', 'running'], 'TASKRUN_PAUSE_STATE_INVALID');
      if (run.control !== 'active') return run;
      const at = validTime(nowValue);
      if (run.state === 'queued') {
        const next = { ...run, control: 'paused' as const, currentAttemptId: null, lease: null, updatedAt: at };
        return appendEvent(next, 'paused', at, run.currentAttemptId);
      }
      return appendEvent({ ...run, control: 'pause-requested' as const, updatedAt: at }, 'pause-requested', at, run.currentAttemptId);
    });
  }

  acknowledgePause(taskRunId: string, attemptIdValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['running'], 'TASKRUN_PAUSE_ACK_STATE_INVALID');
      const attemptId = assertCurrentAttempt(run, attemptIdValue);
      if (run.control !== 'pause-requested') throw new TaskRunError('TASKRUN_PAUSE_NOT_REQUESTED', 'pause was not requested');
      if (run.executionKind === 'provider') throw new TaskRunError('TASKRUN_PROVIDER_PAUSE_UNSUPPORTED', 'provider attempts cannot be claimed as paused');
      const at = validTime(nowValue);
      return appendEvent({
        ...run,
        state: 'queued' as const,
        control: 'paused' as const,
        currentAttemptId: null,
        lease: null,
        updatedAt: at,
      }, 'paused', at, attemptId);
    });
  }

  resume(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['queued'], 'TASKRUN_RESUME_STATE_INVALID');
      if (run.control !== 'paused') throw new TaskRunError('TASKRUN_NOT_PAUSED', 'task is not paused');
      const at = validTime(nowValue);
      return appendEvent({ ...run, control: 'active' as const, updatedAt: at }, 'resumed', at);
    });
  }

  requestCancel(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      if (['cancelled', 'succeeded', 'failed', 'unknown'].includes(run.state)) return run;
      const at = validTime(nowValue);
      if (['planned', 'queued'].includes(run.state)) {
        const attemptId = run.currentAttemptId;
        return appendEvent({
          ...run,
          state: 'cancelled' as const,
          control: 'active' as const,
          currentAttemptId: null,
          lease: null,
          updatedAt: at,
        }, 'cancelled', at, attemptId, 'TASKRUN_CANCELLED_BEFORE_EXECUTION');
      }
      assertState(run, ['running'], 'TASKRUN_CANCEL_STATE_INVALID');
      return appendEvent({ ...run, state: 'cancel-requested' as const, control: 'active' as const, updatedAt: at }, 'cancel-requested', at, run.currentAttemptId);
    });
  }

  acknowledgeCancellation(taskRunId: string, outcome: 'cancelled' | 'unknown', nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['cancel-requested'], 'TASKRUN_CANCEL_ACK_STATE_INVALID');
      const at = validTime(nowValue);
      const type = outcome === 'cancelled' ? 'cancelled' : 'unknown';
      return appendEvent({ ...run, state: outcome, lease: null, updatedAt: at }, type, at, run.currentAttemptId,
        outcome === 'unknown' ? 'TASKRUN_PROVIDER_CANCEL_OUTCOME_UNKNOWN' : 'TASKRUN_CANCEL_CONFIRMED');
    });
  }

  recordSuccess(taskRunId: string, attemptIdValue: string, resultRefValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      const attemptId = existingAttempt(run, attemptIdValue);
      const resultRef = resultHash(resultRefValue);
      const at = validTime(nowValue);
      if (run.quarantinedResults.some((entry) => entry.attemptId === attemptId && entry.resultRef === resultRef)) return run;
      if (run.state === 'cancel-requested' && run.currentAttemptId === attemptId) {
        const quarantined = quarantine(run, attemptId, resultRef, at, 'TASKRUN_CANCELLED_RESULT');
        const outcome = run.executionKind === 'provider' && providerWasIssued(run, attemptId) ? 'unknown' as const : 'cancelled' as const;
        return appendEvent({ ...quarantined, state: outcome, lease: null, updatedAt: at }, outcome, at, attemptId, 'TASKRUN_RESULT_AFTER_CANCEL', resultRef);
      }
      if (run.state !== 'running' || run.currentAttemptId !== attemptId) {
        const quarantined = quarantine(run, attemptId, resultRef, at, 'TASKRUN_LATE_ATTEMPT');
        return appendEvent({ ...quarantined, updatedAt: at }, 'late-result-quarantined', at, attemptId, 'TASKRUN_LATE_ATTEMPT', resultRef);
      }
      if (run.pinnedResultRef) {
        const quarantined = quarantine(run, attemptId, resultRef, at, 'TASKRUN_RESULT_PINNED');
        return appendEvent({ ...quarantined, state: 'succeeded' as const, lease: null, updatedAt: at }, 'succeeded', at, attemptId, 'TASKRUN_RESULT_PINNED', resultRef);
      }
      return appendEvent({ ...run, state: 'succeeded' as const, lease: null, currentResultRef: resultRef, updatedAt: at }, 'succeeded', at, attemptId, null, resultRef);
    });
  }

  recordFailure(taskRunId: string, attemptIdValue: string, input: { outcomeKnown: boolean; errorCode: string; now?: string }): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      const attemptId = existingAttempt(run, attemptIdValue);
      const at = validTime(input.now);
      if (run.currentAttemptId !== attemptId || !['running', 'cancel-requested'].includes(run.state)) {
        return appendEvent({ ...run, updatedAt: at }, 'failed', at, attemptId, 'TASKRUN_STALE_ATTEMPT_FAILURE');
      }
      if (run.state === 'cancel-requested' && (run.executionKind === 'local' || input.outcomeKnown)) {
        return appendEvent({ ...run, state: 'cancelled' as const, lease: null, updatedAt: at }, 'cancelled', at, attemptId, 'TASKRUN_CANCEL_CONFIRMED');
      }
      const unknown = run.executionKind === 'provider' && providerWasIssued(run, attemptId) && !input.outcomeKnown;
      return appendEvent({ ...run, state: unknown ? 'unknown' as const : 'failed' as const, lease: null, updatedAt: at },
        unknown ? 'unknown' : 'failed', at, attemptId, safeCode(input.errorCode));
    });
  }

  retry(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['failed', 'unknown'], 'TASKRUN_RETRY_STATE_INVALID');
      if (roleProductionTaskRunProviderReauthorizationRequired(run)) {
        throw new TaskRunError('TASKRUN_PROVIDER_RETRY_AUTHORIZATION_REQUIRED', 'provider-issued task requires a new fee authorization before retry');
      }
      const repairAttempt = exhaustedKnownSystemFailureBeforeProvider(run);
      if (!roleProductionTaskRunRetryAvailable(run)) throw new TaskRunError('TASKRUN_ATTEMPTS_EXHAUSTED', 'task has no attempts remaining');
      const at = validTime(nowValue);
      return appendEvent({ ...run, maxAttempts: repairAttempt ? run.maxAttempts + 1 : run.maxAttempts, state: 'queued' as const, control: 'active' as const, currentAttemptId: null, lease: null, updatedAt: at },
        'retry-requested', at, run.currentAttemptId, repairAttempt ? 'TASKRUN_SYSTEM_REPAIR_ATTEMPT_GRANTED' : null);
    });
  }

  retryWithProviderAuthorization(taskRunId: string, feeBatchRevisionValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      assertState(run, ['failed', 'unknown'], 'TASKRUN_RETRY_STATE_INVALID');
      if (!roleProductionTaskRunProviderReauthorizationRequired(run)) {
        throw new TaskRunError('TASKRUN_PROVIDER_RETRY_AUTHORIZATION_NOT_REQUIRED', 'task has no provider-issued attempt requiring authorization');
      }
      const feeBatchRevision = resultHash(feeBatchRevisionValue);
      if (providerWasIssuedForFeeBatch(run, feeBatchRevision)) {
        throw new TaskRunError('TASKRUN_PROVIDER_AUTHORIZATION_CONSUMED', 'fee batch revision already issued a provider request');
      }
      const at = validTime(nowValue);
      const maxAttempts = run.attempts.length >= run.maxAttempts ? run.maxAttempts + 1 : run.maxAttempts;
      return appendEvent({ ...run, maxAttempts, state: 'queued' as const, control: 'active' as const, currentAttemptId: null, lease: null, updatedAt: at },
        'retry-requested', at, run.currentAttemptId, feeBatchRevision);
    });
  }

  beginLocalImageAdoption(taskRunId: string, sourceRevision: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      resultHash(sourceRevision);
      if (run.taskKind !== 'generate-image' || run.lease || ['running', 'cancel-requested'].includes(run.state)) throw new TaskRunError('TASKRUN_IMAGE_ADOPTION_BUSY', 'image task cannot adopt while running');
      if (run.pinnedResultRef) throw new TaskRunError('TASKRUN_RESULT_PINNED', 'unpin explicitly before replacing this image');
      const at = validTime(nowValue), attemptId = randomUUID();
      // A local adoption is never queued for a Provider worker, including after restart.
      return appendEvent({ ...run, state: 'running', control: 'active', currentAttemptId: attemptId,
        attempts: [...run.attempts, { attemptId, ordinal: run.attempts.length + 1, createdAt: at }],
        maxAttempts: Math.max(run.maxAttempts, run.attempts.length + 1),
        lease: { attemptId, owner: 'local-image-adoption', heartbeatAt: at, expiresAt: plusMs(at, 30_000) }, updatedAt: at,
      }, 'started', at, attemptId, sourceRevision);
    });
  }

  regenerateImage(taskRunId: string, feeBatchRevision: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      resultHash(feeBatchRevision);
      if (run.taskKind !== 'generate-image' || run.executionKind !== 'provider' || !['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state) || run.lease) throw new TaskRunError('TASKRUN_IMAGE_REGENERATION_INVALID', 'only an idle Provider image can be explicitly regenerated');
      if (run.pinnedResultRef) throw new TaskRunError('TASKRUN_RESULT_PINNED', 'unpin explicitly before regenerating this image');
      if (providerWasIssuedForFeeBatch(run, feeBatchRevision)) throw new TaskRunError('TASKRUN_PROVIDER_AUTHORIZATION_CONSUMED', 'fee batch already issued');
      const at = validTime(nowValue);
      return appendEvent({ ...run, state: 'queued', control: 'active', currentAttemptId: null, lease: null,
        maxAttempts: Math.max(run.maxAttempts, run.attempts.length + 1), updatedAt: at,
      }, 'retry-requested', at, null, feeBatchRevision);
    });
  }

  requeueLocalForInput(taskRunId: string, inputRevision: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      resultHash(inputRevision);
      if (run.executionKind !== 'local' || run.lease || ['running', 'cancel-requested'].includes(run.state)) throw new TaskRunError('TASKRUN_LOCAL_INPUT_CHANGE_BUSY', 'only idle local processing can be requeued');
      if (['planned', 'queued'].includes(run.state) || run.events.some(e => e.type === 'retry-requested' && e.code === inputRevision)) return run;
      const at = validTime(nowValue);
      return appendEvent({ ...run, state: 'queued', control: 'active', currentAttemptId: null, lease: null,
        maxAttempts: Math.max(run.maxAttempts, run.attempts.length + 1), updatedAt: at,
      }, 'retry-requested', at, null, inputRevision);
    });
  }

  createUserRecovery(input: { previousTaskRunId: string; repairRevision: string; userActionId: string; inputHash: string; now?: string }): CreateResult {
    const previous = this.read(input.previousTaskRunId).taskRun;
    if (previous.executionKind !== 'local' || previous.state !== 'failed' || previous.attempts.length !== previous.maxAttempts) {
      throw new TaskRunError('TASKRUN_USER_RECOVERY_SOURCE_INVALID', 'user recovery requires an exhausted local task run');
    }
    const repairRevision = resultHash(input.repairRevision);
    const inputHash = resultHash(input.inputHash);
    if (inputHash === previous.inputHash) throw new TaskRunError('TASKRUN_USER_RECOVERY_INPUT_UNCHANGED', 'user recovery must pin a changed input revision');
    const userAction = safeOwner(input.userActionId);
    if (previous.scope.kind !== 'production') throw new TaskRunError('TASKRUN_USER_RECOVERY_SCOPE_INVALID', 'only production task runs can create a user recovery run');
    const scope = {
      kind: 'production' as const,
      production: {
        ...previous.scope.production,
        nodeSemanticKey: `repair:${repairRevision.slice(7, 23)}:${sha256Text(previous.taskRunId).slice(0, 12)}:${sha256Text(userAction).slice(0, 12)}:${previous.taskKind}`,
      },
    };
    return this.create({
      taskId: `${previous.taskId}-repair-${repairRevision.slice(7, 19)}`,
      scope,
      scopeKey: roleProductionTaskScopeKey(scope),
      taskKind: previous.taskKind,
      executionKind: 'local',
      idempotencyKey: roleProductionTaskIdempotencyKey(scope),
      inputHash,
      timeoutMs: previous.timeoutMs,
      maxAttempts: 1,
    }, input.now ?? previous.updatedAt);
  }

  reconcileUnknown(taskRunId: string, attemptIdValue: string, input: { outcome: 'succeeded' | 'failed' | 'unknown'; resultRef?: string; now?: string }): RoleProductionTaskRunV1 {
    if (input.outcome === 'succeeded' && !input.resultRef) throw new TaskRunError('TASKRUN_RECONCILE_RESULT_REQUIRED', 'successful reconciliation requires a result ref');
    return this.update(taskRunId, (run) => {
      const attemptId = existingAttempt(run, attemptIdValue);
      const at = validTime(input.now);
      if (run.state !== 'unknown' || run.currentAttemptId !== attemptId) {
        if (input.outcome === 'succeeded') {
          const resultRef = resultHash(input.resultRef);
          if (run.quarantinedResults.some((entry) => entry.attemptId === attemptId && entry.resultRef === resultRef)) return run;
          const quarantined = quarantine(run, attemptId, resultRef, at, 'TASKRUN_LATE_ATTEMPT');
          return appendEvent({ ...quarantined, updatedAt: at }, 'late-result-quarantined', at, attemptId, 'TASKRUN_LATE_RECONCILIATION', resultRef);
        }
        if (input.outcome === 'unknown') return run;
        return appendEvent({ ...run, updatedAt: at }, 'failed', at, attemptId, 'TASKRUN_LATE_RECONCILIATION');
      }
      if (input.outcome === 'unknown') return appendEvent({ ...run, updatedAt: at }, 'unknown', at, attemptId, 'TASKRUN_OUTCOME_STILL_UNKNOWN');
      if (input.outcome === 'succeeded') {
        const resultRef = resultHash(input.resultRef);
        if (run.pinnedResultRef) {
          const quarantined = quarantine(run, attemptId, resultRef, at, 'TASKRUN_RESULT_PINNED');
          return appendEvent({ ...quarantined, state: 'succeeded' as const, updatedAt: at }, 'succeeded', at, attemptId, 'TASKRUN_RESULT_PINNED', resultRef);
        }
        return appendEvent({ ...run, state: 'succeeded' as const, currentResultRef: resultRef, updatedAt: at }, 'succeeded', at, attemptId, 'TASKRUN_RECONCILED_SUCCEEDED', resultRef);
      }
      return appendEvent({ ...run, state: 'failed' as const, updatedAt: at }, 'failed', at, attemptId, 'TASKRUN_RECONCILED_FAILED');
    });
  }

  pinResult(taskRunId: string, resultRefValue: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      const resultRef = resultHash(resultRefValue);
      const known = run.currentResultRef === resultRef
        || run.quarantinedResults.some((entry) => entry.resultRef === resultRef)
        || run.events.some((event) => event.resultRef === resultRef && event.type === 'succeeded');
      if (!known) throw new TaskRunError('TASKRUN_PIN_RESULT_UNKNOWN', 'only a recorded task result can be pinned');
      if (run.pinnedResultRef === resultRef) return run;
      const at = validTime(nowValue);
      return appendEvent({ ...run, pinnedResultRef: resultRef, currentResultRef: resultRef, updatedAt: at }, 'result-pinned', at, null, null, resultRef);
    });
  }

  unpinResult(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      if (!run.pinnedResultRef) return run;
      const at = validTime(nowValue);
      return appendEvent({ ...run, pinnedResultRef: null, updatedAt: at }, 'result-unpinned', at);
    });
  }

  recoverExpired(taskRunId: string, nowValue?: string): RoleProductionTaskRunV1 {
    return this.update(taskRunId, (run) => {
      const at = validTime(nowValue);
      if (!run.lease || Date.parse(run.lease.expiresAt) > Date.parse(at)) return run;
      const attemptId = run.lease.attemptId;
      if (run.lease.owner === 'local-image-adoption') {
        return appendEvent({ ...run, state: 'failed' as const, control: 'active' as const, lease: null, updatedAt: at }, 'failed', at, attemptId, 'TASKRUN_LOCAL_ADOPTION_INTERRUPTED');
      }
      if (run.executionKind === 'provider' && providerWasIssued(run, attemptId)) {
        return appendEvent({ ...run, state: 'unknown' as const, control: 'active' as const, lease: null, updatedAt: at }, 'unknown', at, attemptId, 'TASKRUN_PROVIDER_LEASE_EXPIRED');
      }
      if (run.state === 'cancel-requested') {
        return appendEvent({ ...run, state: 'cancelled' as const, control: 'active' as const, lease: null, updatedAt: at }, 'cancelled', at, attemptId, 'TASKRUN_CANCEL_CONFIRMED');
      }
      if (run.attempts.length >= run.maxAttempts) {
        return appendEvent({ ...run, state: 'failed' as const, control: 'active' as const, lease: null, updatedAt: at }, 'failed', at, attemptId, 'TASKRUN_ATTEMPTS_EXHAUSTED');
      }
      return appendEvent({ ...run, state: 'queued' as const, control: 'active' as const, currentAttemptId: null, lease: null, updatedAt: at }, 'retry-requested', at, attemptId, 'TASKRUN_LOCAL_LEASE_EXPIRED');
    });
  }

  private initialize(pointer: IdempotencyPointer) {
    const initial: RoleProductionTaskRunV1 = parseRoleProductionTaskRunV1({
      schemaVersion: 'role-production-task-run-2',
      taskRunId: pointer.taskRunId,
      ...pointer.spec,
      state: 'planned',
      control: 'active',
      currentAttemptId: null,
      attempts: [],
      lease: null,
      currentResultRef: null,
      pinnedResultRef: null,
      quarantinedResults: [],
      events: [{ sequence: 1, eventId: pointer.createdEventId, type: 'created', attemptId: null, at: pointer.createdAt, code: null, resultRef: null }],
      createdAt: pointer.createdAt,
      updatedAt: pointer.createdAt,
    });
    const revisionHash = this.writeRevision(initial);
    writeReplaceAtomic(this.currentPath(pointer.taskRunId), {
      schemaVersion: 'role-production-task-current-1', taskRunId: pointer.taskRunId, revisionHash,
    }, parseCurrentPointer);
  }

  private update(taskRunId: string, change: (current: RoleProductionTaskRunV1) => RoleProductionTaskRunV1): RoleProductionTaskRunV1 {
    const runId = taskRunIdValue(taskRunId);
    const lockPath = path.join(this.root, 'runs', runId, 'mutation.lock');
    let lock: number;
    try {
      lock = fs.openSync(lockPath, 'wx');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new TaskRunError('TASKRUN_CONCURRENT_UPDATE', 'another task run command is in progress');
      throw error;
    }
    try {
      const current = this.read(runId);
      const next = parseRoleProductionTaskRunV1(change(current.taskRun));
      if (canonicalJson(next) === canonicalJson(current.taskRun)) return current.taskRun;
      const revisionHash = this.writeRevision(next);
      writeReplaceAtomic(this.currentPath(next.taskRunId), {
        schemaVersion: 'role-production-task-current-1', taskRunId: next.taskRunId, revisionHash,
      }, parseCurrentPointer);
      return next;
    } finally {
      fs.closeSync(lock);
      fs.unlinkSync(lockPath);
    }
  }

  private writeRevision(taskRun: RoleProductionTaskRunV1): string {
    const bytes = Buffer.from(`${canonicalJson(taskRun)}\n`, 'utf8');
    const revisionHash = sha256Bytes(bytes);
    const filename = this.revisionPath(taskRun.taskRunId, revisionHash);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    if (!fs.existsSync(filename)) writeNewBytesAtomic(filename, bytes);
    writeReplaceAtomic(path.join(this.root, 'catalog', `${taskRun.taskRunId}.json`), {
      schemaVersion: 'role-production-task-current-1', taskRunId: taskRun.taskRunId, revisionHash,
    }, parseCurrentPointer);
    return revisionHash;
  }

  private currentPath(taskRunId: string): string {
    return path.join(this.root, 'runs', taskRunIdValue(taskRunId), 'current.json');
  }

  private revisionPath(taskRunId: string, revisionHash: string): string {
    const runId = taskRunIdValue(taskRunId);
    const hash = resultHash(revisionHash);
    return path.join(this.root, 'runs', runId, 'revisions', `${hash}.json`);
  }
}

function appendEvent(
  run: RoleProductionTaskRunV1,
  type: RoleProductionTaskRunEventV1['type'],
  at: string,
  attemptId: string | null = null,
  code: string | null = null,
  resultRef: string | null = null,
): RoleProductionTaskRunV1 {
  return {
    ...run,
    events: [...run.events, { sequence: run.events.length + 1, eventId: randomUUID(), type, attemptId, at, code, resultRef }],
  };
}

function quarantine(
  run: RoleProductionTaskRunV1,
  attemptId: string,
  resultRef: string,
  receivedAt: string,
  reasonCode: QuarantinedTaskResultV1['reasonCode'],
): RoleProductionTaskRunV1 {
  return {
    ...run,
    quarantinedResults: [...run.quarantinedResults, { attemptId, resultRef, receivedAt, reasonCode }],
  };
}

function parseIdempotencyPointer(value: unknown): IdempotencyPointer {
  const source = value as Record<string, unknown>;
  const keys = ['schemaVersion', 'taskRunId', 'createdEventId', 'specHash', 'spec', 'createdAt'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0')) {
    throw new TaskRunError('TASKRUN_IDEMPOTENCY_POINTER_INVALID', 'idempotency pointer shape is invalid');
  }
  if (source.schemaVersion !== 'role-production-task-idempotency-1') throw new TaskRunError('TASKRUN_IDEMPOTENCY_POINTER_INVALID', 'idempotency pointer schema is invalid');
  return {
    schemaVersion: 'role-production-task-idempotency-1',
    taskRunId: taskRunIdValue(source.taskRunId),
    createdEventId: taskRunIdValue(source.createdEventId),
    specHash: resultHash(source.specHash),
    spec: parseRoleProductionTaskSpec(source.spec),
    createdAt: validTime(source.createdAt),
  };
}

function parseCurrentPointer(value: unknown): CurrentPointer {
  const source = value as Record<string, unknown>;
  const keys = ['schemaVersion', 'taskRunId', 'revisionHash'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0')) {
    throw new TaskRunError('TASKRUN_CURRENT_POINTER_INVALID', 'current pointer shape is invalid');
  }
  if (source.schemaVersion !== 'role-production-task-current-1') throw new TaskRunError('TASKRUN_CURRENT_POINTER_INVALID', 'current pointer schema is invalid');
  return {
    schemaVersion: 'role-production-task-current-1',
    taskRunId: taskRunIdValue(source.taskRunId),
    revisionHash: resultHash(source.revisionHash),
  };
}

function assertState(run: RoleProductionTaskRunV1, allowed: RoleProductionTaskRunV1['state'][], code: string) {
  if (!allowed.includes(run.state)) throw new TaskRunError(code, `task state ${run.state} is not allowed`);
}

function assertLease(run: RoleProductionTaskRunV1, attemptId: string, owner: string) {
  if (!run.lease || run.lease.attemptId !== attemptId || run.lease.owner !== safeOwner(owner)) {
    throw new TaskRunError('TASKRUN_LEASE_OWNER_MISMATCH', 'task lease owner or attempt does not match');
  }
}

function assertCurrentAttempt(run: RoleProductionTaskRunV1, attemptIdValue: string): string {
  const attemptId = existingAttempt(run, attemptIdValue);
  if (run.currentAttemptId !== attemptId) throw new TaskRunError('TASKRUN_ATTEMPT_NOT_CURRENT', 'attempt is not current');
  return attemptId;
}

function existingAttempt(run: RoleProductionTaskRunV1, attemptIdValue: string): string {
  const attemptId = taskRunIdValue(attemptIdValue);
  if (!run.attempts.some((attempt) => attempt.attemptId === attemptId)) throw new TaskRunError('TASKRUN_ATTEMPT_UNKNOWN', 'attempt does not belong to task run');
  return attemptId;
}

function providerWasIssued(run: RoleProductionTaskRunV1, attemptId: string): boolean {
  return Boolean(providerIssueEvent(run, attemptId));
}

function providerIssueEvent(run: RoleProductionTaskRunV1, attemptId: string): RoleProductionTaskRunEventV1 | undefined {
  return run.events.find((event) => event.type === 'provider-issued' && event.attemptId === attemptId);
}

function providerWasIssuedForFeeBatch(run: RoleProductionTaskRunV1, feeBatchRevision: string): boolean {
  return run.events.some((event) => event.type === 'provider-issued' && event.code === feeBatchRevision);
}

function exhaustedKnownSystemFailureBeforeProvider(run: RoleProductionTaskRunV1): boolean {
  if (run.attempts.length !== run.maxAttempts || !run.currentAttemptId) return false;
  if (providerWasIssued(run, run.currentAttemptId)) return false;
  const failure = [...run.events].reverse().find((event) => event.type === 'failed' && event.attemptId === run.currentAttemptId);
  return (run.maxAttempts === 3 && failure?.code === 'COMMAND_ID_INPUT_MISMATCH')
    || (run.maxAttempts === 4 && failure?.code === 'PROVIDER_CONTEXT_INVALID');
}

export function roleProductionTaskRunRetryAvailable(run: RoleProductionTaskRunV1): boolean {
  return ['failed', 'unknown'].includes(run.state)
    && !roleProductionTaskRunProviderReauthorizationRequired(run)
    && (run.attempts.length < run.maxAttempts || exhaustedKnownSystemFailureBeforeProvider(run));
}

export function roleProductionTaskRunRecoveryActions(run: RoleProductionTaskRunV1): string[] {
  if (!['failed', 'unknown'].includes(run.state)) return [];
  const shared = ['change-prompt-or-reference', 'import-or-replace', 'use-current-result', 'switch-route', 'skip'];
  return roleProductionTaskRunProviderReauthorizationRequired(run) ? ['retry-with-one-new-provider-request', ...shared] : shared;
}

export function roleProductionTaskRunProviderReauthorizationRequired(run: RoleProductionTaskRunV1): boolean {
  return run.executionKind === 'provider'
    && ['failed', 'unknown'].includes(run.state)
    && Boolean(run.currentAttemptId && providerWasIssued(run, run.currentAttemptId));
}

function writeNewAtomic(filename: string, value: unknown, parse: (value: unknown) => unknown): boolean {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const handle = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  parse(JSON.parse(fs.readFileSync(temporary, 'utf8')));
  let created = false;
  try {
    fs.linkSync(temporary, filename);
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    fs.unlinkSync(temporary);
  }
  return created;
}

function writeReplaceAtomic(filename: string, value: unknown, parse: (value: unknown) => unknown) {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const handle = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  parse(JSON.parse(fs.readFileSync(temporary, 'utf8')));
  fs.renameSync(temporary, filename);
}

function writeNewBytesAtomic(filename: string, bytes: Buffer) {
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  const handle = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(handle, bytes);
    fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
  try {
    fs.linkSync(temporary, filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    fs.unlinkSync(temporary);
  }
}

function readJson(filename: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filename, 'utf8'));
  } catch (error) {
    throw new TaskRunError('TASKRUN_RECORD_UNREADABLE', `cannot read task run record: ${(error as Error).message}`);
  }
}

function taskRunIdValue(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new TaskRunError('TASKRUN_ID_INVALID', 'task run or attempt id must be UUID v4');
  }
  return value.toLowerCase();
}

function resultHash(value: unknown): string {
  if (typeof value !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(value)) throw new TaskRunError('TASKRUN_HASH_INVALID', 'expected lowercase sha256 hash');
  return value;
}

function safeOwner(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{2,120}$/u.test(value)) throw new TaskRunError('TASKRUN_OWNER_INVALID', 'worker owner is invalid');
  return value;
}

function safeCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]{2,120}$/u.test(value)) throw new TaskRunError('TASKRUN_ERROR_CODE_INVALID', 'task error code is invalid');
  return value;
}

function validTime(value?: unknown): string {
  const time = value ?? new Date().toISOString();
  if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(time) || Number.isNaN(Date.parse(time))) {
    throw new TaskRunError('TASKRUN_TIME_INVALID', 'expected UTC ISO timestamp');
  }
  return time;
}

function plusMs(time: string, milliseconds: number): string {
  return new Date(Date.parse(time) + milliseconds).toISOString();
}

function sha256Canonical(value: unknown): string {
  return `sha256-${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Bytes(value: Buffer): string {
  return `sha256-${createHash('sha256').update(value).digest('hex')}`;
}

function safeRoot(value: string): string {
  const root = path.resolve(value);
  if (root === path.parse(root).root) throw new TaskRunError('TASKRUN_ROOT_INVALID', 'jobs root is too broad');
  return root;
}
