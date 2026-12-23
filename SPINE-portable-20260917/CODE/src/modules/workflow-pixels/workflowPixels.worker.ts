import { previewWorkflowPixels } from './engine.ts';
import { responseTransferList, type WorkflowPixelsWorkerRequest, type WorkflowPixelsWorkerResponse } from './workerProtocol.ts';

type WorkerScope = {
  onmessage: ((event: MessageEvent<WorkflowPixelsWorkerRequest>) => void) | null;
  postMessage(message: WorkflowPixelsWorkerResponse, transfer?: Transferable[]): void;
};

const workerScope = globalThis as unknown as WorkerScope;

workerScope.onmessage = (event) => {
  const requestId = event.data?.request?.requestId ?? '';
  try {
    if (event.data?.type !== 'preview') throw Object.assign(new Error('WORKFLOW_PIXELS_WORKER_REQUEST_INVALID'), { code: 'WORKFLOW_PIXELS_WORKER_REQUEST_INVALID' });
    const result = previewWorkflowPixels(event.data.request);
    const response = { type: 'preview-result', requestId, result } satisfies WorkflowPixelsWorkerResponse;
    workerScope.postMessage(response, responseTransferList(response));
  } catch (error) {
    const response: WorkflowPixelsWorkerResponse = {
      type: 'preview-error',
      requestId,
      error: {
        code: typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'WORKFLOW_PIXELS_WORKER_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
    workerScope.postMessage(response);
  }
};
