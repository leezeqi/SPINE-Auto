import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec';

const CRC_CHUNK_BYTES = 1024 * 1024;
const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < CRC_TABLE.length; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[index] = value >>> 0;
}

export type BrowserPackageWorkerEntry = {
  blob: Blob;
  expectedImage?: { width: number; height: number; pixelHash: string };
};

export type BrowserPackageWorkerRequest = {
  kind: 'inspect-package';
  operationId: string;
  entries: BrowserPackageWorkerEntry[];
};

export type BrowserPackageWorkerResponse = {
  kind: 'progress';
  operationId: string;
  completed: number;
  total: number;
  processedBytes: number;
} | {
  kind: 'result';
  operationId: string;
  crc32s: number[];
} | {
  kind: 'error';
  operationId: string;
  entryIndex: number | null;
  code: 'request-invalid' | 'blob-read-failed' | 'png-invalid' | 'png-dimensions-mismatch' | 'png-pixel-hash-mismatch';
};

interface WorkerScope {
  onmessage: ((event: MessageEvent<BrowserPackageWorkerRequest>) => void) | null;
  postMessage(message: BrowserPackageWorkerResponse): void;
}

const scope = globalThis as unknown as WorkerScope;
scope.onmessage = event => { void inspect(event.data); };

async function inspect(request: BrowserPackageWorkerRequest): Promise<void> {
  const operationId = typeof request?.operationId === 'string' ? request.operationId : '';
  if (request?.kind !== 'inspect-package' || !operationId || !Array.isArray(request.entries)) {
    scope.postMessage({ kind: 'error', operationId, entryIndex: null, code: 'request-invalid' });
    return;
  }
  const crc32s: number[] = [];
  let processedBytes = 0;
  for (let index = 0; index < request.entries.length; index += 1) {
    const entry = request.entries[index];
    if (!entry || !(entry.blob instanceof Blob)) {
      scope.postMessage({ kind: 'error', operationId, entryIndex: index, code: 'request-invalid' });
      return;
    }
    try {
      let crc = 0xffff_ffff;
      let imageBytes: Uint8Array | undefined;
      if (entry.expectedImage) {
        imageBytes = new Uint8Array(await entry.blob.arrayBuffer());
        for (let offset = 0; offset < imageBytes.length; offset += CRC_CHUNK_BYTES) {
          crc = updateCrc32(crc, imageBytes.subarray(offset, Math.min(imageBytes.length, offset + CRC_CHUNK_BYTES)));
        }
      } else {
        for (let offset = 0; offset < entry.blob.size; offset += CRC_CHUNK_BYTES) {
          const chunk = new Uint8Array(await entry.blob.slice(offset, Math.min(entry.blob.size, offset + CRC_CHUNK_BYTES)).arrayBuffer());
          crc = updateCrc32(crc, chunk);
        }
      }
      crc32s.push((crc ^ 0xffff_ffff) >>> 0);
      if (entry.expectedImage) {
        let decoded: ReturnType<typeof decodeBrowserRgbaPng>;
        try { decoded = decodeBrowserRgbaPng(imageBytes!); }
        catch { scope.postMessage({ kind: 'error', operationId, entryIndex: index, code: 'png-invalid' }); return; }
        if (decoded.width !== entry.expectedImage.width || decoded.height !== entry.expectedImage.height) {
          scope.postMessage({ kind: 'error', operationId, entryIndex: index, code: 'png-dimensions-mismatch' });
          return;
        }
        const pixelHash = await sha256(decoded.rgba);
        if (pixelHash !== entry.expectedImage.pixelHash) {
          scope.postMessage({ kind: 'error', operationId, entryIndex: index, code: 'png-pixel-hash-mismatch' });
          return;
        }
        imageBytes = undefined;
      }
    } catch {
      scope.postMessage({ kind: 'error', operationId, entryIndex: index, code: 'blob-read-failed' });
      return;
    }
    processedBytes += entry.blob.size;
    scope.postMessage({ kind: 'progress', operationId, completed: index + 1, total: request.entries.length, processedBytes });
  }
  scope.postMessage({ kind: 'result', operationId, crc32s });
}

function updateCrc32(value: number, bytes: Uint8Array): number {
  let crc = value;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return crc >>> 0;
}

async function sha256(bytes: Uint8Array | Uint8ClampedArray): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as unknown as BufferSource));
  return `sha256-${Array.from(digest, value => value.toString(16).padStart(2, '0')).join('')}`;
}
