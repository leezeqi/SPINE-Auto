import type { RoleProductionTaskKind, RoleProductionTaskRunV1 } from './taskRunContracts.ts';
import { RoleProductionTaskRunRepository, TaskRunError } from './taskRunRepository.ts';

export type RoleProductionTaskHandlerContext = {
  taskRunId: string;
  attemptId: string;
  signal: AbortSignal;
  heartbeat: (now?: string) => RoleProductionTaskRunV1;
  markProviderIssued: (feeBatchRevision: string, now?: string) => RoleProductionTaskRunV1;
  isPauseRequested: () => boolean;
  isCancellationRequested: () => boolean;
  checkpointPause: (now?: string) => never;
};

export type RoleProductionTaskHandler = (
  context: RoleProductionTaskHandlerContext,
  taskRun: RoleProductionTaskRunV1,
) => Promise<{ resultRef: string }>;

export type RoleProductionTaskResultVerifier = (
  resultRef: string,
  taskRun: RoleProductionTaskRunV1,
) => boolean | Promise<boolean>;

export type RoleProductionTaskHandlerRegistration =
  | { availability: 'available'; handler: RoleProductionTaskHandler; verifyResult: RoleProductionTaskResultVerifier | null }
  | { availability: 'unavailable'; code: string };

export class RoleProductionTaskHandlerRegistry {
  private readonly registrations = new Map<RoleProductionTaskKind, RoleProductionTaskHandlerRegistration>();

  register(taskKind: RoleProductionTaskKind, handler: RoleProductionTaskHandler, options: { verifyResult?: RoleProductionTaskResultVerifier } = {}): this {
    if (this.registrations.has(taskKind)) throw new TaskRunError('TASKRUN_HANDLER_DUPLICATE', `handler already registered for ${taskKind}`);
    this.registrations.set(taskKind, { availability: 'available', handler, verifyResult: options.verifyResult ?? null });
    return this;
  }

  registerUnavailable(taskKind: RoleProductionTaskKind, code: string): this {
    if (this.registrations.has(taskKind)) throw new TaskRunError('TASKRUN_HANDLER_DUPLICATE', `handler already registered for ${taskKind}`);
    if (!/^[A-Z][A-Z0-9_]{2,120}$/u.test(code)) throw new TaskRunError('TASKRUN_UNAVAILABLE_CODE_INVALID', code);
    this.registrations.set(taskKind, { availability: 'unavailable', code });
    return this;
  }

  get(taskKind: RoleProductionTaskKind): RoleProductionTaskHandler {
    const registration = this.resolve(taskKind);
    if (registration.availability === 'unavailable') throw new TaskRunError(registration.code, `handler unavailable for ${taskKind}`);
    return registration.handler;
  }

  resolve(taskKind: RoleProductionTaskKind): RoleProductionTaskHandlerRegistration {
    const registration = this.registrations.get(taskKind);
    if (!registration) throw new TaskRunError('TASKRUN_HANDLER_MISSING', `no handler registered for ${taskKind}`);
    return registration;
  }

  listKinds(): RoleProductionTaskKind[] {
    return [...this.registrations.keys()].sort();
  }
}

export class RoleProductionTaskRunExecutor {
  readonly repository: RoleProductionTaskRunRepository;
  readonly handlers: RoleProductionTaskHandlerRegistry;

  constructor(repository: RoleProductionTaskRunRepository, handlers: RoleProductionTaskHandlerRegistry) {
    this.repository = repository;
    this.handlers = handlers;
  }

  async execute(taskRunId: string, owner: string, nowValue?: string): Promise<RoleProductionTaskRunV1> {
    let current = this.repository.read(taskRunId).taskRun;
    if (['succeeded', 'failed', 'unknown', 'cancelled'].includes(current.state)) return current;
    if (current.state === 'planned') current = this.repository.queue(taskRunId, nowValue);
    if (current.state !== 'queued') throw new TaskRunError('TASKRUN_EXECUTE_STATE_INVALID', `cannot execute task in ${current.state}`);
    if (current.control !== 'active') throw new TaskRunError('TASKRUN_PAUSED', 'paused task cannot execute');
    const registration = this.handlers.resolve(current.taskKind);
    if (registration.availability === 'unavailable') throw new TaskRunError(registration.code, `handler unavailable for ${current.taskKind}`);
    const handler = registration.handler;
    current = this.repository.lease(taskRunId, owner, nowValue);
    const attemptId = current.currentAttemptId!;
    current = this.repository.start(taskRunId, attemptId, owner, nowValue);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new TaskRunError('TASKRUN_TIMEOUT', 'task handler timed out'));
      }, current.timeoutMs);
    });
    const context: RoleProductionTaskHandlerContext = {
      taskRunId,
      attemptId,
      signal: abort.signal,
      heartbeat: (at) => this.repository.heartbeat(taskRunId, attemptId, owner, at),
      markProviderIssued: (feeBatchRevision, at) => this.repository.markProviderIssued(taskRunId, attemptId, feeBatchRevision, at),
      isPauseRequested: () => this.repository.read(taskRunId).taskRun.control === 'pause-requested',
      isCancellationRequested: () => this.repository.read(taskRunId).taskRun.state === 'cancel-requested',
      checkpointPause: (at) => {
        this.repository.acknowledgePause(taskRunId, attemptId, at);
        throw new TaskRunError('TASKRUN_HANDLER_PAUSED', 'handler checkpointed a requested pause');
      },
    };
    try {
      const result = await Promise.race([handler(context, current), timeout]);
      if (timer) clearTimeout(timer);
      if (registration.verifyResult && !await registration.verifyResult(result.resultRef, current)) {
        throw new TaskRunError('TASKRUN_RESULT_EVIDENCE_MISSING', 'handler result is not present in the formal Workspace record set');
      }
      return this.repository.recordSuccess(taskRunId, attemptId, result.resultRef);
    } catch (error) {
      if (timer) clearTimeout(timer);
      const currentAfterError = this.repository.read(taskRunId).taskRun;
      if ((error as { code?: string }).code === 'TASKRUN_HANDLER_PAUSED') return currentAfterError;
      if (currentAfterError.state === 'cancel-requested') {
        const providerIssued = currentAfterError.events.some((event) => event.type === 'provider-issued' && event.attemptId === attemptId);
        return this.repository.acknowledgeCancellation(taskRunId, providerIssued ? 'unknown' : 'cancelled');
      }
      const errorCode = normalizeErrorCode((error as { code?: string }).code);
      const outcomeKnown = (error as { outcomeKnown?: boolean }).outcomeKnown === true || currentAfterError.executionKind === 'local';
      return this.repository.recordFailure(taskRunId, attemptId, { outcomeKnown, errorCode });
    }
  }
}

function normalizeErrorCode(value: string | undefined): string {
  if (value && /^[A-Z][A-Z0-9_]{2,120}$/u.test(value)) return value;
  return 'TASKRUN_HANDLER_FAILED';
}
