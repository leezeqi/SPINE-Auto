import {
  assembleBrowserZip,
  BrowserPackageError,
  planBrowserZip,
  type BrowserZipBlobEntry,
} from './browserZip';
import type { BrowserPackageWorkerRequest, BrowserPackageWorkerResponse } from './browserPackageWorker';

export { BrowserPackageError } from './browserZip';

export const MAX_EXPORT_BYTES = 128 * 1024 * 1024;

export type BrowserPackageEntry = {
  relativePath: string;
  blob: Blob;
  expectedImage?: { width: number; height: number; pixelHash: string };
};

export type BrowserPackageProgress = { completed: number; total: number; processedBytes: number };

export function estimateBrowserPackage(
  entries: Array<{ relativePath: string; byteLength: number }>,
  budgetBytes = MAX_EXPORT_BYTES,
): number {
  return planBrowserZip(entries, budgetBytes).byteLength;
}

export async function buildBrowserPackage(
  entries: BrowserPackageEntry[],
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: BrowserPackageProgress) => void;
    budgetBytes?: number;
  },
): Promise<{ blob: Blob; byteLength: number; entries: string[] }> {
  if (!Array.isArray(entries)) throw new BrowserPackageError('invalid-input', '导出项必须是数组。');
  const budgetBytes = options?.budgetBytes ?? MAX_EXPORT_BYTES;
  const plan = planBrowserZip(entries.map((entry, index) => {
    if (!entry || !(entry.blob instanceof Blob)) {
      throw new BrowserPackageError('invalid-blob', `导出项 ${index + 1} 的文件数据无效。`, { entryIndex: index });
    }
    return { ...entry, byteLength: entry.blob.size };
  }), budgetBytes);
  for (let index = 0; index < plan.entries.length; index += 1) validateExpectedImage(plan.entries[index]!, index);
  if (options?.signal?.aborted) throw abortError();

  const crc32s = await inspectInWorker(plan.entries, options?.signal, options?.onProgress);
  if (options?.signal?.aborted) throw abortError();
  const zipEntries: BrowserZipBlobEntry[] = plan.entries.map((entry, index) => ({
    relativePath: entry.relativePath,
    blob: entry.blob,
    crc32: crc32s[index]!,
  }));
  return assembleBrowserZip(zipEntries, budgetBytes);
}

function inspectInWorker(
  entries: BrowserPackageEntry[],
  signal?: AbortSignal,
  onProgress?: (progress: BrowserPackageProgress) => void,
): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const operationId = crypto.randomUUID();
    const totalBytes = entries.reduce((total, entry) => total + entry.blob.size, 0);
    let worker: Worker;
    try { worker = new Worker(new URL('./browserPackageWorker.ts', import.meta.url), { type: 'module' }); }
    catch { reject(new BrowserPackageError('worker-start-failed', '无法启动导出校验 Worker。')); return; }
    let settled = false;
    let lastCompleted = 0;
    let lastProcessedBytes = 0;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      worker.terminate();
      action();
    };
    const abort = () => finish(() => reject(abortError()));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onerror = event => { event.preventDefault(); finish(() => reject(new BrowserPackageError('worker-failed', '导出校验 Worker 运行失败。'))); };
    worker.onmessageerror = () => finish(() => reject(new BrowserPackageError('worker-result-invalid', '导出校验 Worker 返回了无效结果。')));
    worker.onmessage = (event: MessageEvent<unknown>) => {
      if (settled || signal?.aborted) { abort(); return; }
      const response = event.data;
      if (!isWorkerResponse(response) || response.operationId !== operationId) {
        finish(() => reject(new BrowserPackageError('worker-result-invalid', '导出校验 Worker 返回了无效结果。')));
        return;
      }
      if (response.kind === 'progress') {
        if (response.total !== entries.length || response.completed !== lastCompleted + 1
          || response.processedBytes < lastProcessedBytes
          || response.processedBytes > totalBytes) {
          finish(() => reject(new BrowserPackageError('worker-result-invalid', '导出校验 Worker 进度无效。')));
          return;
        }
        lastCompleted = response.completed;
        lastProcessedBytes = response.processedBytes;
        try { onProgress?.({ completed: response.completed, total: response.total, processedBytes: response.processedBytes }); }
        catch { finish(() => reject(new BrowserPackageError('progress-callback-failed', '导出进度处理失败。'))); }
        return;
      }
      if (response.kind === 'error') {
        finish(() => reject(workerError(response, entries)));
        return;
      }
      if (lastCompleted !== entries.length || lastProcessedBytes !== totalBytes || response.crc32s.length !== entries.length
        || response.crc32s.some(value => !Number.isInteger(value) || value < 0 || value > 0xffff_ffff)) {
        finish(() => reject(new BrowserPackageError('worker-result-invalid', '导出校验 Worker 返回的 CRC 无效。')));
        return;
      }
      finish(() => resolve(response.crc32s));
    };
    const request: BrowserPackageWorkerRequest = {
      kind: 'inspect-package', operationId,
      entries: entries.map(entry => ({ blob: entry.blob, expectedImage: entry.expectedImage })),
    };
    try { worker.postMessage(request); }
    catch { finish(() => reject(new BrowserPackageError('worker-request-failed', '无法向导出校验 Worker 发送数据。'))); }
  });
}

function validateExpectedImage(entry: BrowserPackageEntry, index: number): void {
  const expected = entry.expectedImage;
  if (!expected) return;
  if (!Number.isSafeInteger(expected.width) || expected.width < 1
    || !Number.isSafeInteger(expected.height) || expected.height < 1
    || !/^sha256-[0-9a-f]{64}$/u.test(expected.pixelHash)) {
    throw new BrowserPackageError('invalid-image-expectation', `导出项 ${index + 1}（${entry.relativePath}）的图片校验信息无效。`, {
      entryIndex: index, entryPath: entry.relativePath,
    });
  }
}

function workerError(response: Extract<BrowserPackageWorkerResponse, { kind: 'error' }>, entries: BrowserPackageEntry[]): BrowserPackageError {
  const messages: Record<typeof response.code, string> = {
    'request-invalid': 'Worker 请求无效',
    'blob-read-failed': '文件读取失败',
    'png-invalid': 'PNG 格式或像素数据无效',
    'png-dimensions-mismatch': 'PNG 尺寸与已保存记录不一致',
    'png-pixel-hash-mismatch': 'PNG 像素哈希与已保存记录不一致',
  };
  const index = response.entryIndex;
  const entry = index === null ? undefined : entries[index];
  if (!entry || index === null) return new BrowserPackageError(response.code, `导出校验失败：${messages[response.code]}。`);
  return new BrowserPackageError(response.code, `导出项 ${index + 1}（${entry.relativePath}）校验失败：${messages[response.code]}。`, {
    entryIndex: index, entryPath: entry.relativePath,
  });
}

function isWorkerResponse(value: unknown): value is BrowserPackageWorkerResponse {
  if (!value || typeof value !== 'object') return false;
  const response = value as Partial<BrowserPackageWorkerResponse>;
  if (typeof response.operationId !== 'string' || !['progress', 'result', 'error'].includes(response.kind ?? '')) return false;
  if (response.kind === 'progress') return Number.isSafeInteger(response.completed) && Number.isSafeInteger(response.total) && Number.isSafeInteger(response.processedBytes);
  if (response.kind === 'result') return Array.isArray(response.crc32s);
  const error = response as Partial<Extract<BrowserPackageWorkerResponse, { kind: 'error' }>>;
  return (error.entryIndex === null || Number.isSafeInteger(error.entryIndex))
    && ['request-invalid', 'blob-read-failed', 'png-invalid', 'png-dimensions-mismatch', 'png-pixel-hash-mismatch'].includes(error.code ?? '');
}

function abortError(): DOMException {
  return new DOMException('导出已取消。', 'AbortError');
}
