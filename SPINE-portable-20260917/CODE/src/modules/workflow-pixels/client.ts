import { workflowPixelsError, type PixelPreviewRequest, type PixelPreviewResult } from './contracts.ts';
import type { WorkflowPixelsWorkerRequest, WorkflowPixelsWorkerResponse } from './workerProtocol.ts';

type PendingPreview = {
  resolve: (value: PixelPreviewResult) => void;
  reject: (reason: unknown) => void;
  removeAbortListener: () => void;
};

export type WorkflowPixelsWorkerFactory = () => Worker;

export class WorkflowPixelsClient {
  private readonly worker: Worker;
  private readonly pending = new Map<string, PendingPreview>();
  private latestRequestId: string | null = null;
  private closed = false;

  constructor(factory: WorkflowPixelsWorkerFactory = createWorkflowPixelsWorker) {
    this.worker = factory();
    this.worker.addEventListener('message', this.handleMessage);
    this.worker.addEventListener('error', this.handleWorkerError);
  }

  preview(request: PixelPreviewRequest, options: { signal?: AbortSignal } = {}): Promise<PixelPreviewResult> {
    if (this.closed) return Promise.reject(workflowPixelsError('WORKFLOW_PIXELS_CLIENT_CLOSED'));
    if (!request.requestId || this.pending.has(request.requestId)) {
      return Promise.reject(workflowPixelsError('WORKFLOW_PIXELS_REQUEST_ID_INVALID'));
    }
    if (options.signal?.aborted) return Promise.reject(abortError());
    this.latestRequestId = request.requestId;
    return new Promise<PixelPreviewResult>((resolve, reject) => {
      const abort = () => {
        const pending = this.pending.get(request.requestId);
        if (!pending) return;
        this.pending.delete(request.requestId);
        pending.removeAbortListener();
        reject(abortError());
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      this.pending.set(request.requestId, {
        resolve,
        reject,
        removeAbortListener: () => options.signal?.removeEventListener('abort', abort),
      });
      const message: WorkflowPixelsWorkerRequest = { type: 'preview', request };
      this.worker.postMessage(message);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.worker.removeEventListener('message', this.handleMessage);
    this.worker.removeEventListener('error', this.handleWorkerError);
    this.worker.terminate();
    const error = workflowPixelsError('WORKFLOW_PIXELS_CLIENT_CLOSED');
    for (const pending of this.pending.values()) {
      pending.removeAbortListener();
      pending.reject(error);
    }
    this.pending.clear();
  }

  /** React effect cleanup alias. */
  dispose(): void {
    this.close();
  }

  private readonly handleMessage = (event: MessageEvent<WorkflowPixelsWorkerResponse>): void => {
    const response = event.data;
    const pending = this.pending.get(response.requestId);
    if (!pending) return;
    this.pending.delete(response.requestId);
    pending.removeAbortListener();
    if (response.requestId !== this.latestRequestId) {
      pending.reject(workflowPixelsError('WORKFLOW_PIXELS_RESULT_STALE'));
      return;
    }
    if (response.type === 'preview-error') {
      pending.reject(workflowPixelsError(response.error.code, response.error.message));
      return;
    }
    if (response.result.requestId !== response.requestId || response.result.persisted !== false) {
      pending.reject(workflowPixelsError('WORKFLOW_PIXELS_WORKER_RESPONSE_INVALID'));
      return;
    }
    pending.resolve(response.result);
  };

  private readonly handleWorkerError = (event: ErrorEvent): void => {
    const error = workflowPixelsError('WORKFLOW_PIXELS_WORKER_FAILED', event.message || 'Pixel worker failed.');
    for (const pending of this.pending.values()) {
      pending.removeAbortListener();
      pending.reject(error);
    }
    this.pending.clear();
  };
}

export function createWorkflowPixelsWorker(): Worker {
  return new Worker(new URL('./workflowPixels.worker.ts', import.meta.url), { type: 'module', name: 'workflow-pixels' });
}

function abortError(): DOMException {
  return new DOMException('Pixel preview was cancelled.', 'AbortError');
}
