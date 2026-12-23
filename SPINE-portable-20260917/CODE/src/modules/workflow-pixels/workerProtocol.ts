import type { PixelPreviewRequest, PixelPreviewResult } from './contracts.ts';

export type WorkflowPixelsWorkerRequest = {
  type: 'preview';
  request: PixelPreviewRequest;
};

export type WorkflowPixelsWorkerSuccess = {
  type: 'preview-result';
  requestId: string;
  result: PixelPreviewResult;
};

export type WorkflowPixelsWorkerFailure = {
  type: 'preview-error';
  requestId: string;
  error: { code: string; message: string };
};

export type WorkflowPixelsWorkerResponse = WorkflowPixelsWorkerSuccess | WorkflowPixelsWorkerFailure;

export function responseTransferList(response: WorkflowPixelsWorkerSuccess): Transferable[] {
  return response.result.candidates.map((candidate) => candidate.mask.data.buffer);
}
