import type { CutoutWorkerResponse, ProcessCutoutInput, ProcessCutoutResult } from './types.ts';

export type CutoutProcessingOperation = {
  requestId: string;
  promise: Promise<ProcessCutoutResult>;
  cancel(): void;
};

export type CutoutProcessingClient = {
  process(input: ProcessCutoutInput): CutoutProcessingOperation;
  cancel(requestId?: string): void;
  dispose(): void;
};

export function createCutoutProcessingClient(
  workerFactory: () => Worker = () => new Worker(new URL('./cutout.worker.ts', import.meta.url), { type: 'module' }),
): CutoutProcessingClient {
  let sequence = 0;
  const pending = new Map<string, { worker: Worker; resolve(value: ProcessCutoutResult): void; reject(error: Error): void }>();

  const rejectOperation = (requestId: string, code: string, message: string) => {
    const operation = pending.get(requestId);
    if (!operation) return;
    pending.delete(requestId);
    operation.worker.terminate();
    operation.reject(Object.assign(new Error(message), { code }));
  };

  return {
    process(input) {
      const requestId = `cutout-${Date.now().toString(36)}-${(++sequence).toString(36)}`;
      const operationWorker = workerFactory();
      const promise = new Promise<ProcessCutoutResult>((resolve, reject) => {
        pending.set(requestId, { worker: operationWorker, resolve, reject });
        operationWorker.onmessage = (event: MessageEvent<CutoutWorkerResponse>) => {
          const response = event.data;
          if (response.requestId !== requestId || !pending.has(requestId)) return;
          pending.delete(requestId);
          operationWorker.terminate();
          if (response.ok) resolve(response.result);
          else reject(Object.assign(new Error(response.error.message), { code: response.error.code }));
        };
        operationWorker.onerror = () => rejectOperation(requestId, 'CUTOUT_WORKER_FAILED', 'The cutout worker stopped unexpectedly.');
        // Do not transfer input buffers: processCutout promises that the caller's source remains usable.
        try {
          operationWorker.postMessage({ type: 'process', requestId, input });
        } catch (error) {
          pending.delete(requestId);
          operationWorker.terminate();
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      return { requestId, promise, cancel: () => this.cancel(requestId) };
    },
    cancel(requestId) {
      // A synchronous pixel loop cannot receive a queued cancel message. Termination is immediate and deterministic.
      if (requestId) rejectOperation(requestId, 'CUTOUT_CANCELLED', 'Cutout processing was cancelled.');
      else for (const pendingId of [...pending.keys()]) rejectOperation(pendingId, 'CUTOUT_CANCELLED', 'Cutout processing was cancelled.');
    },
    dispose() {
      for (const pendingId of [...pending.keys()]) rejectOperation(pendingId, 'CUTOUT_CLIENT_DISPOSED', 'The cutout processing client was disposed.');
    },
  };
}
