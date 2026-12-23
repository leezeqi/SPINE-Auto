export type PreviewTicket = Readonly<{
  requestId: string;
  generation: number;
  inputKey: string;
}>;

export type WorkerLike = {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type PreviewSessionState = Readonly<{
  disposed: boolean;
  generation: number;
  latest: PreviewTicket | null;
  pending: PreviewTicket | null;
  active: PreviewTicket | null;
  idle: boolean;
}>;

export type PreviewSession<P> = {
  submit(input: { inputKey: string; payload: P }): PreviewTicket;
  cancel(): void;
  dispose(): void;
  getState(): PreviewSessionState;
};

export type PreviewSessionOptions<R> = {
  createWorker: () => WorkerLike;
  debounceMs?: number;
  onResult: (result: R, ticket: PreviewTicket) => void;
  onError: (code: string, ticket: PreviewTicket) => void;
  onProgress?: (stageId: string, status: 'started' | 'finished', ticket: PreviewTicket) => void;
  onInvalidate?: (ticket: PreviewTicket) => void;
};

export type PreviewSessionErrorCode =
  | 'PREVIEW_OPTIONS_INVALID'
  | 'PREVIEW_INPUT_INVALID'
  | 'PREVIEW_PAYLOAD_NOT_CLONEABLE'
  | 'PREVIEW_SESSION_DISPOSED';

export class PreviewSessionError extends Error {
  readonly code: PreviewSessionErrorCode;

  constructor(code: PreviewSessionErrorCode, message: string) {
    super(message);
    this.name = 'PreviewSessionError';
    this.code = code;
  }
}

type PendingRun<P> = {
  ticket: PreviewTicket;
  payload: P;
};

type ActiveRun = {
  worker: WorkerLike;
  ticket: PreviewTicket;
  progressMessages: Set<string>;
};

type TimerHandle = ReturnType<typeof globalThis.setTimeout>;

let nextSessionId = 0;

export function createPreviewSession<P, R>(options: PreviewSessionOptions<R>): PreviewSession<P> {
  validateOptions(options);

  const createWorker = options.createWorker;
  const onResult = options.onResult;
  const onError = options.onError;
  const onProgress = options.onProgress;
  const onInvalidate = options.onInvalidate;
  const debounceMs = options.debounceMs ?? 160;
  const sessionId = ++nextSessionId;
  let generation = 0;
  let disposed = false;
  let latest: PreviewTicket | null = null;
  let pending: PendingRun<P> | null = null;
  let timer: { handle: TimerHandle; ticket: PreviewTicket } | null = null;
  let active: ActiveRun | null = null;
  let idle: WorkerLike | null = null;

  const session: PreviewSession<P> = {
    submit(input) {
      if (disposed) {
        throw new PreviewSessionError('PREVIEW_SESSION_DISPOSED', 'The preview session has been disposed.');
      }

      let inputKey: string;
      let submittedPayload: P;
      try {
        if (!isRecord(input) || !Object.hasOwn(input, 'payload') || !isNonEmptyString(input.inputKey)) {
          throw new PreviewSessionError(
            'PREVIEW_INPUT_INVALID',
            'Preview input must contain a non-empty inputKey and a payload.',
          );
        }
        inputKey = input.inputKey;
        submittedPayload = input.payload as P;
      } catch (error) {
        invalidateCurrent();
        if (error instanceof PreviewSessionError) throw error;
        throw new PreviewSessionError('PREVIEW_INPUT_INVALID', 'Preview input could not be read safely.');
      }

      let ownedPayload: P;
      try {
        ownedPayload = clonePayload(submittedPayload);
      } catch (error) {
        invalidateCurrent();
        throw error;
      }
      const previous = latest;
      const nextGeneration = generation + 1;
      const ticket = freezeTicket({
        requestId: `preview-${sessionId.toString(36)}-${nextGeneration.toString(36)}`,
        generation: nextGeneration,
        inputKey,
      });

      generation = nextGeneration;
      latest = ticket;
      pending = { ticket, payload: ownedPayload };
      clearTimer();
      releaseActive();

      if (previous !== null) safeCallback(() => onInvalidate?.(copyTicket(previous)));
      if (isCurrent(ticket)) armTimer(ticket);
      return copyTicket(ticket);
    },

    cancel() {
      if (disposed) return;
      invalidateCurrent();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      const invalidated = latest;
      latest = null;
      pending = null;
      clearTimer();
      releaseActive();
      releaseIdle();
      if (invalidated !== null) safeCallback(() => onInvalidate?.(copyTicket(invalidated)));
    },

    getState() {
      return Object.freeze({
        disposed,
        generation,
        latest: latest === null ? null : copyTicket(latest),
        pending: pending === null ? null : copyTicket(pending.ticket),
        active: active === null ? null : copyTicket(active.ticket),
        idle: idle !== null,
      });
    },
  };

  return session;

  function armTimer(ticket: PreviewTicket): void {
    const handle = globalThis.setTimeout(() => startPending(ticket), debounceMs);
    timer = { handle, ticket };
  }

  function startPending(ticket: PreviewTicket): void {
    if (timer !== null && sameTicket(timer.ticket, ticket)) timer = null;
    if (disposed || !isCurrent(ticket) || pending === null || !sameTicket(pending.ticket, ticket)) return;

    const run = pending;
    pending = null;
    let worker: WorkerLike;
    try {
      if (idle !== null) { worker = idle; idle = null; }
      else worker = createWorker();
    } catch {
      reportStartError('WORKER_CREATE_FAILED', ticket);
      return;
    }

    let workerIsValid = false;
    try {
      workerIsValid = isWorkerLike(worker);
    } catch {
      // Invalid accessor/proxy shapes use the same fixed contract error as other invalid workers.
    }
    if (!workerIsValid) {
      bestEffortTerminate(worker);
      reportStartError('WORKER_CREATE_INVALID', ticket);
      return;
    }
    if (disposed || !isCurrent(ticket)) {
      bestEffortRelease(worker);
      return;
    }

    const runState: ActiveRun = { worker, ticket, progressMessages: new Set<string>() };
    const onmessage = (event: { data: unknown }): void => receiveWorkerMessage(runState, event?.data);
    const onerror = (_event: unknown): void => receiveNativeError(runState);

    try {
      worker.onmessage = onmessage;
      worker.onerror = onerror;
    } catch {
      bestEffortRelease(worker);
      reportStartError('WORKER_HANDLER_SETUP_FAILED', ticket);
      return;
    }

    if (disposed || !isCurrent(ticket)) {
      bestEffortRelease(worker);
      return;
    }
    active = runState;

    try {
      worker.postMessage({
        kind: 'run',
        requestId: ticket.requestId,
        generation: ticket.generation,
        inputKey: ticket.inputKey,
        payload: run.payload,
      });
    } catch {
      if (active === runState && isCurrent(ticket)) {
        releaseActive(runState);
        safeCallback(() => onError('WORKER_POST_FAILED', copyTicket(ticket)));
      }
    }
  }

  function receiveWorkerMessage(run: ActiveRun, data: unknown): void {
    try {
      receiveWorkerMessageSafely(run, data);
    } catch {
      // Malformed accessors/proxies are ignored like any other invalid protocol message.
    }
  }

  function receiveWorkerMessageSafely(run: ActiveRun, data: unknown): void {
    if (disposed || active !== run || !isCurrent(run.ticket) || !messageMatchesTicket(data, run.ticket)) return;

    if (data.kind === 'progress') {
      if (!isNonEmptyString(data.stageId) || (data.status !== 'started' && data.status !== 'finished')) return;
      const stageId = data.stageId;
      const status = data.status;
      const progressKey = `${stageId}\u0000${status}`;
      if (run.progressMessages.has(progressKey)) return;
      run.progressMessages.add(progressKey);
      safeCallback(() => onProgress?.(stageId, status, copyTicket(run.ticket)));
      return;
    }

    if (data.kind === 'result') {
      if (!Object.hasOwn(data, 'result')) return;
      const result = data.result as R;
      parkActive(run);
      safeCallback(() => onResult(result, copyTicket(run.ticket)));
      return;
    }

    if (data.kind === 'error' && isNonEmptyString(data.code)) {
      const code = data.code;
      releaseActive(run);
      safeCallback(() => onError(code, copyTicket(run.ticket)));
    }
  }

  function receiveNativeError(run: ActiveRun): void {
    if (disposed || active !== run || !isCurrent(run.ticket)) return;
    releaseActive(run);
    safeCallback(() => onError('WORKER_RUNTIME_ERROR', copyTicket(run.ticket)));
  }

  function reportStartError(code: string, ticket: PreviewTicket): void {
    if (disposed || !isCurrent(ticket)) return;
    safeCallback(() => onError(code, copyTicket(ticket)));
  }

  function isCurrent(ticket: PreviewTicket): boolean {
    return !disposed && latest !== null && sameTicket(latest, ticket);
  }

  function clearTimer(): void {
    if (timer === null) return;
    globalThis.clearTimeout(timer.handle);
    timer = null;
  }

  function invalidateCurrent(): void {
    const invalidated = latest;
    latest = null;
    pending = null;
    clearTimer();
    releaseActive();
    releaseIdle();
    if (invalidated !== null) safeCallback(() => onInvalidate?.(copyTicket(invalidated)));
  }

  function releaseActive(expected?: ActiveRun): void {
    const run = active;
    if (run === null || (expected !== undefined && run !== expected)) return;
    active = null;
    bestEffortRelease(run.worker);
  }

  function parkActive(run: ActiveRun): void {
    if (active !== run) return;
    active = null;
    try {
      run.worker.onmessage = null;
      run.worker.onerror = () => { if (idle === run.worker) releaseIdle(); };
      idle = run.worker;
    } catch { bestEffortRelease(run.worker); }
  }

  function releaseIdle(): void {
    const worker = idle;
    idle = null;
    if (worker !== null) bestEffortRelease(worker);
  }
}

function validateOptions<R>(options: PreviewSessionOptions<R>): void {
  if (
    !isRecord(options)
    || typeof options.createWorker !== 'function'
    || typeof options.onResult !== 'function'
    || typeof options.onError !== 'function'
    || (options.onProgress !== undefined && typeof options.onProgress !== 'function')
    || (options.onInvalidate !== undefined && typeof options.onInvalidate !== 'function')
    || (options.debounceMs !== undefined
      && (!Number.isFinite(options.debounceMs) || options.debounceMs < 0))
  ) {
    throw new PreviewSessionError(
      'PREVIEW_OPTIONS_INVALID',
      'Preview session callbacks must be functions and debounceMs must be a finite non-negative number.',
    );
  }
}

function clonePayload<T>(payload: T): T {
  try {
    const clone = structuredClone(payload);
    if (containsSharedMemory(clone)) throw new Error('Shared memory is not an immutable preview input.');
    return clone;
  } catch {
    throw new PreviewSessionError(
      'PREVIEW_PAYLOAD_NOT_CLONEABLE',
      'Preview payload must be synchronously cloneable and must not contain shared memory.',
    );
  }
}

function containsSharedMemory(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return true;
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);

  if (ArrayBuffer.isView(value)) {
    return typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer;
  }
  if (value instanceof Map) {
    for (const [key, entry] of value) {
      if (containsSharedMemory(key, seen) || containsSharedMemory(entry, seen)) return true;
    }
    return false;
  }
  if (value instanceof Set) {
    for (const entry of value) if (containsSharedMemory(entry, seen)) return true;
    return false;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (containsSharedMemory((value as Record<PropertyKey, unknown>)[key], seen)) return true;
  }
  return false;
}

function isWorkerLike(value: unknown): value is WorkerLike {
  return isRecord(value)
    && typeof value.postMessage === 'function'
    && typeof value.terminate === 'function'
    && 'onmessage' in value
    && 'onerror' in value;
}

function messageMatchesTicket(value: unknown, ticket: PreviewTicket): value is Record<string, unknown> {
  return isRecord(value)
    && value.requestId === ticket.requestId
    && value.generation === ticket.generation
    && value.inputKey === ticket.inputKey;
}

function sameTicket(left: PreviewTicket, right: PreviewTicket): boolean {
  return left.requestId === right.requestId
    && left.generation === right.generation
    && left.inputKey === right.inputKey;
}

function freezeTicket(ticket: PreviewTicket): PreviewTicket {
  return Object.freeze({
    requestId: ticket.requestId,
    generation: ticket.generation,
    inputKey: ticket.inputKey,
  });
}

function copyTicket(ticket: PreviewTicket): PreviewTicket {
  return freezeTicket(ticket);
}

function bestEffortRelease(worker: WorkerLike): void {
  try {
    worker.onmessage = null;
  } catch {
    // A hostile WorkerLike cannot retain a callback that can still pass the active-run identity check.
  }
  try {
    worker.onerror = null;
  } catch {
    // See above.
  }
  bestEffortTerminate(worker);
}

function bestEffortTerminate(value: unknown): void {
  try {
    if (isRecord(value) && typeof value.terminate === 'function') value.terminate();
  } catch {
    // State is invalidated before cleanup, so a late callback cannot be accepted even if termination fails.
  }
}

function safeCallback(callback: () => void): void {
  try {
    callback();
  } catch {
    // Consumer callbacks cannot be allowed to corrupt scheduler state or escape timer/event handlers.
  }
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return value !== null && typeof value === 'object';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
