import { useEffect, useState } from 'react';
import { readImageBlob } from './projectRepository';

export type ImageBlobUrlLease = {
  url: Promise<string>;
  release(): void;
};

export type ImageBlobUrlPool = {
  acquire(blobId: string): ImageBlobUrlLease;
};

type BlobReader = (blobId: string) => Promise<Blob>;
type ObjectUrlApi = {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
};
type Entry = {
  references: number;
  promise: Promise<string>;
  objectUrl?: string;
};

export function createImageBlobUrlPool(reader: BlobReader, urlApi: ObjectUrlApi): ImageBlobUrlPool {
  const entries = new Map<string, Entry>();

  return {
    acquire(blobId: string): ImageBlobUrlLease {
      let entry = entries.get(blobId);
      if (!entry) {
        entry = { references: 0, promise: Promise.resolve('') };
        const current = entry;
        current.promise = Promise.resolve()
          .then(() => reader(blobId))
          .then(blob => {
            const objectUrl = urlApi.createObjectURL(blob);
            if (entries.get(blobId) !== current || current.references === 0) {
              urlApi.revokeObjectURL(objectUrl);
            } else {
              current.objectUrl = objectUrl;
            }
            return objectUrl;
          })
          .catch(reason => {
            if (entries.get(blobId) === current) entries.delete(blobId);
            throw reason;
          });
        entry = current;
        entries.set(blobId, entry);
      }
      entry.references += 1;
      const acquired = entry;
      let released = false;
      return {
        url: acquired.promise,
        release(): void {
          if (released) return;
          released = true;
          acquired.references -= 1;
          if (acquired.references !== 0) return;
          if (entries.get(blobId) === acquired) entries.delete(blobId);
          if (acquired.objectUrl) {
            urlApi.revokeObjectURL(acquired.objectUrl);
            acquired.objectUrl = undefined;
          }
        },
      };
    },
  };
}

const defaultPool = createImageBlobUrlPool(readImageBlob, {
  createObjectURL: blob => URL.createObjectURL(blob),
  revokeObjectURL: url => URL.revokeObjectURL(url),
});

export function acquireImageBlobUrl(blobId: string): ImageBlobUrlLease {
  return defaultPool.acquire(blobId);
}

export function useImageBlobUrl(blobId: string | null | undefined): { url?: string; error?: string } {
  const [state, setState] = useState<{ blobId?: string; url?: string; error?: string }>({});

  useEffect(() => {
    setState(blobId ? { blobId } : {});
    if (!blobId) return;
    let active = true;
    const lease = acquireImageBlobUrl(blobId);
    void lease.url.then(
      url => { if (active) setState({ blobId, url }); },
      reason => { if (active) setState({ blobId, error: errorMessage(reason) }); },
    );
    return () => {
      active = false;
      lease.release();
    };
  }, [blobId]);

  return state.blobId === blobId ? { url: state.url, error: state.error } : {};
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error && reason.message ? reason.message : String(reason || '读取图片失败。');
}
