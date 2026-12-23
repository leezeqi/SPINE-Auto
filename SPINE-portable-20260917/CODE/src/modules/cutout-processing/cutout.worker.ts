import { processCutout } from './index.ts';
import type { CutoutWorkerRequest, CutoutWorkerResponse } from './types.ts';

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<CutoutWorkerRequest>) => void) | null;
  postMessage(message: CutoutWorkerResponse, transfer?: Transferable[]): void;
};

workerScope.onmessage = (event) => {
  const request = event.data;
  if (!request || request.type !== 'process') return;
  try {
    const result = processCutout(request.input);
    workerScope.postMessage({ requestId: request.requestId, ok: true, result }, [result.rgba.buffer]);
  } catch (error) {
    const value = error instanceof Error ? error : new Error(String(error));
    const code = 'code' in value && typeof value.code === 'string' ? value.code : 'CUTOUT_PROCESSING_FAILED';
    workerScope.postMessage({ requestId: request.requestId, ok: false, error: { code, message: value.message } });
  }
};
