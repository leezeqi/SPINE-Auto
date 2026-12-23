// Local history of one-click reskin runs, kept apart from the six-step workflow database.
import Dexie, { type EntityTable } from 'dexie';
import type { ReskinRunRecord } from './core/contracts.ts';
import { normalizeRun, type StoredReskinRunRecord } from './core/revisions.ts';

export type { ReskinRunRecord, ReskinRunStatus } from './core/contracts.ts';

type BlobRecord = { key: string; runId: string; blob: Blob };

class ReskinDatabase extends Dexie {
  runs!: EntityTable<StoredReskinRunRecord, 'runId'>;
  blobs!: EntityTable<BlobRecord, 'key'>;
  constructor() {
    super('spine-reskin');
    this.version(1).stores({ runs: '&runId, createdAt, status', blobs: '&key, runId' });
  }
}

const db = new ReskinDatabase();

/** `sheet` and `result` are indexed by request index; first-generation sheets are requests 0…sheetCount-1. */
export const blobKey = {
  reference: (runId: string) => `${runId}:reference`,
  /** Small 96x96 thumbnail of the character picture for the sidebar task list. */
  referenceThumb: (runId: string) => `${runId}:reference-thumb`,
  /** The weapon picture the user gave, when the template's weapon can take a new shape. */
  weaponReference: (runId: string) => `${runId}:weapon-reference`,
  guide: (runId: string) => `${runId}:guide`,
  /** The guide with the template weapon hidden, for weapon requests. */
  guideNoWeapon: (runId: string) => `${runId}:guide-no-weapon`,
  /** A part's original picture made wider after the approved pose image. */
  widened: (runId: string, regionName: string) => `${runId}:widened:${regionName}`,
  /** What the parts sheets show for a widened part or a head, at the pose image's own detail. */
  picture: (runId: string, regionName: string) => `${runId}:picture:${regionName}`,
  /** A pose image with its head turned, enlarged or moved onto the neck (by the index of its request). */
  poseHead: (runId: string, index: number) => `${runId}:pose-head:${index}`,
  sheet: (runId: string, index: number) => `${runId}:sheet:${index}`,
  result: (runId: string, index: number) => `${runId}:result:${index}`,
  /** Background-keyed transparent PNG of a standalone exploded free-parts sheet (by request index). */
  exploded: (runId: string, index: number) => `${runId}:exploded:${index}`,
  /** One part as cut from one request's result: a version the user can pick. */
  version: (runId: string, requestIndex: number, regionName: string) => `${runId}:version:${requestIndex}:${regionName}`,
  /** An uploaded part at the upload's own resolution, in its box's proportions (by the index of its request): for the sharp output. */
  upload: (runId: string, index: number) => `${runId}:upload:${index}`,
  page: (runId: string) => `${runId}:page`,
  /** Only while a new-shape weapon or a widened part is picked: the rewritten skeleton and atlas, and pages after the first. */
  skeleton: (runId: string) => `${runId}:skeleton`,
  atlas: (runId: string) => `${runId}:atlas`,
  pageAt: (runId: string, index: number) => `${runId}:page:${index}`,
  /** Legacy records only: the final part images. */
  part: (runId: string, regionName: string) => `${runId}:part:${regionName}`,
  /** Legacy records only: the manifest written when the run finished. */
  manifest: (runId: string) => `${runId}:manifest`,
};

export async function saveRun(record: ReskinRunRecord): Promise<void> { await db.runs.put(structuredClone(record)); }
/** Stores (or, with null, deletes) pictures together with the record that describes them: all of it or nothing. */
export async function saveRunWith(record: ReskinRunRecord, blobs: Array<[key: string, blob: Blob | null]>): Promise<void> {
  await db.transaction('rw', db.runs, db.blobs, async () => {
    for (const [key, blob] of blobs) { if (blob) await db.blobs.put({ key, runId: key.slice(0, key.indexOf(':')), blob }); else await db.blobs.delete(key); }
    await db.runs.put(structuredClone(record));
  });
}
export async function getRun(runId: string): Promise<ReskinRunRecord | undefined> {
  const stored = await db.runs.get(runId);
  return stored ? normalizeRun(stored) : undefined;
}
export async function listRuns(): Promise<ReskinRunRecord[]> { return (await db.runs.orderBy('createdAt').reverse().toArray()).map(normalizeRun); }
export async function deleteRun(runId: string): Promise<void> {
  await db.transaction('rw', db.runs, db.blobs, async () => { await db.blobs.where('runId').equals(runId).delete(); await db.runs.delete(runId); });
}
export async function putBlob(key: string, blob: Blob): Promise<void> { await db.blobs.put({ key, runId: key.slice(0, key.indexOf(':')), blob }); }
export async function getBlob(key: string): Promise<Blob | undefined> { return (await db.blobs.get(key))?.blob; }
export async function deleteBlob(key: string): Promise<void> { await db.blobs.delete(key); }
export async function listBlobKeys(runId: string): Promise<string[]> { return (await db.blobs.where('runId').equals(runId).primaryKeys()) as string[]; }
/** Loads small sidebar thumbnails in bulk, falling back to full reference blobs for older runs without a cached thumb. */
export async function getRunThumbnails(runIds: string[]): Promise<Record<string, Blob>> {
  if (!runIds.length) return {};
  const thumbKeys = runIds.map((runId) => blobKey.referenceThumb(runId));
  const thumbRows = await db.blobs.bulkGet(thumbKeys);
  const result: Record<string, Blob> = {};
  const missing: string[] = [];
  runIds.forEach((runId, index) => {
    const blob = thumbRows[index]?.blob;
    if (blob) result[runId] = blob;
    else missing.push(runId);
  });
  if (missing.length) {
    const fallbackRows = await db.blobs.bulkGet(missing.map((runId) => blobKey.reference(runId)));
    missing.forEach((runId, index) => {
      const blob = fallbackRows[index]?.blob;
      if (blob) result[runId] = blob;
    });
  }
  return result;
}
