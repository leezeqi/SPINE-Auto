import type {
  CutoutInferenceRequest,
  CutoutInferenceResult,
  CutoutModelId,
  CutoutModelsResponse,
} from './contracts';

const API_ROOT = '/api/local-inference';
let modelListInFlight: Promise<CutoutModelsResponse> | null = null;

export class CutoutModelApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'CutoutModelApiError';
    this.code = code;
    this.status = status;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  if (!response.ok) {
    throw new CutoutModelApiError(payload?.error?.code ?? `HTTP_${response.status}`, payload?.error?.message ?? '本地模型请求失败。', response.status);
  }
  return payload as T;
}

async function post<T>(pathname: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_ROOT}${pathname}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  return parseResponse<T>(response);
}

export function listCutoutModels(signal?: AbortSignal): Promise<CutoutModelsResponse> {
  if (!modelListInFlight) {
    modelListInFlight = fetch(`${API_ROOT}/models`, { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(parseResponse<CutoutModelsResponse>)
      .finally(() => { modelListInFlight = null; });
  }
  return withAbortSignal(modelListInFlight, signal);
}

export async function verifyCutoutModel(modelId: CutoutModelId, device: 'auto' | 'cpu' | 'cuda' | 'vulkan' = 'auto', signal?: AbortSignal): Promise<CutoutModelsResponse> {
  const requestId = crypto.randomUUID();
  return cancellableResourcePost('/verify', { schemaVersion: 'cutout-model-verify-request-1', requestId, modelId, device }, requestId, signal);
}

export async function installCutoutModel(modelId: CutoutModelId, confirmed: true, signal?: AbortSignal): Promise<CutoutModelsResponse> {
  const requestId = crypto.randomUUID();
  return cancellableResourcePost('/install', { schemaVersion: 'cutout-model-install-request-1', requestId, modelId, confirmed }, requestId, signal);
}

export async function importCutoutModelAsset(input: { modelId: CutoutModelId; assetId: string; fileName: string; sha256: `sha256-${string}`; bytes: Blob | Uint8Array }, signal?: AbortSignal): Promise<CutoutModelsResponse> {
  const uploadId = crypto.randomUUID();
  const onAbort = () => { void cancelCutoutInference(uploadId).catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  const totalBytes = input.bytes instanceof Blob ? input.bytes.size : input.bytes.byteLength;
  const chunkBytes = 3 * 1024 * 1024;
  let result: CutoutModelsResponse | null = null;
  try {
    for (let offset = 0; offset < totalBytes; offset += chunkBytes) {
      const end = Math.min(totalBytes, offset + chunkBytes);
      const chunk = input.bytes instanceof Blob ? new Uint8Array(await input.bytes.slice(offset, end).arrayBuffer()) : input.bytes.subarray(offset, end);
      result = await post<CutoutModelsResponse>('/import', {
        schemaVersion: 'cutout-model-import-chunk-request-1', modelId: input.modelId, assetId: input.assetId, fileName: input.fileName,
        sha256: input.sha256, uploadId, offset, totalBytes, chunkBase64: bytesToBase64(chunk), complete: end === totalBytes,
      }, signal);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  if (!result) throw new CutoutModelApiError('ASSET_EMPTY', '导入资源为空。', 400);
  return result;
}

export async function runCutoutInference(request: CutoutInferenceRequest, signal?: AbortSignal): Promise<CutoutInferenceResult> {
  const onAbort = () => { void cancelCutoutInference(request.requestId).catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const sourceBytes = base64ToBytes(request.source.bytesBase64);
    const chunkBytes = 3 * 1024 * 1024;
    for (let offset = 0; offset < sourceBytes.length; offset += chunkBytes) {
      const end = Math.min(sourceBytes.length, offset + chunkBytes);
      await post('/infer-input', {
        schemaVersion: 'cutout-inference-input-chunk-request-1', requestId: request.requestId, sourceKey: request.source.sourceKey,
        sha256: request.source.sha256, offset, totalBytes: sourceBytes.length, chunkBase64: bytesToBase64(sourceBytes.subarray(offset, end)), complete: end === sourceBytes.length,
      }, signal);
    }
    return await post<CutoutInferenceResult>('/infer', { ...request, source: { sourceKey: request.source.sourceKey, mediaType: request.source.mediaType, sha256: request.source.sha256, uploadId: request.requestId } }, signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function cancelCutoutInference(requestId: string): Promise<{ schemaVersion: 'cutout-inference-cancel-result-1'; requestId: string; cancelled: boolean }> {
  return post('/cancel', { schemaVersion: 'cutout-inference-cancel-request-1', requestId });
}

async function cancellableResourcePost(pathname: '/install' | '/verify', body: unknown, requestId: string, signal?: AbortSignal): Promise<CutoutModelsResponse> {
  const onAbort = () => { void cancelCutoutInference(requestId).catch(() => undefined); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await post<CutoutModelsResponse>(pathname, body, signal);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function withAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) throw new CutoutModelApiError('SOURCE_BASE64_INVALID', '工作图 Base64 无效。', 400);
  const binary = atob(value); const output = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) output[index] = binary.charCodeAt(index);
  return output;
}
