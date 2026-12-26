// Local history of one-click reskin runs, kept apart from the six-step workflow database.
import Dexie, { type EntityTable } from 'dexie';
import {
  getBudgetReservationById,
  listBudgetReservations,
  registerPersistentBudgetLedgerBackend,
  upsertBudgetReservation,
  type BudgetReservation,
} from './budgetLedger.ts';
import type { ReskinRunRecord } from './core/contracts.ts';
import { normalizeRun, type StoredReskinRunRecord } from './core/revisions.ts';

export type { BudgetReservation, BudgetReservationStatus, ReskinRunRecord, ReskinRunStatus } from './core/contracts.ts';

type BlobRecord = { key: string; runId: string; blob: Blob };

class ReskinDatabase extends Dexie {
  runs!: EntityTable<StoredReskinRunRecord, 'runId'>;
  blobs!: EntityTable<BlobRecord, 'key'>;
  reservations!: EntityTable<BudgetReservation, 'reservationId'>;
  constructor() {
    super('spine-reskin');
    this.version(1).stores({ runs: '&runId, createdAt, status', blobs: '&key, runId' });
    this.version(2).stores({
      runs: '&runId, createdAt, status',
      blobs: '&key, runId',
      reservations: '&reservationId, runId, batchId, operationId, status',
    });
  }
}

const hasIndexedDb = typeof indexedDB !== 'undefined' && indexedDB !== null;
const db = hasIndexedDb ? new ReskinDatabase() : null;

const fallbackRuns = new Map<string, StoredReskinRunRecord>();
const fallbackBlobs = new Map<string, BlobRecord>();

if (db) {
  registerPersistentBudgetLedgerBackend({
    async transact<T>(
      mutator: (all: BudgetReservation[], put: (row: BudgetReservation) => void) => T | Promise<T>,
    ): Promise<T> {
      return db.transaction('rw', db.reservations, async () => {
        const rows = await db.reservations.toArray();
        const staged: BudgetReservation[] = [];
        const result = await mutator(rows, (row) => {
          staged.push(structuredClone(row));
        });
        if (staged.length > 0) {
          await db.reservations.bulkPut(staged);
        }
        return result;
      });
    },
    async clearAll(): Promise<void> {
      await db.reservations.clear();
    },
  });
}

/** `sheet` and `result` are indexed by request index; first-generation sheets are requests 0…sheetCount-1. */
export const blobKey = {
  reference: (runId: string) => `${runId}:reference`,
  /** Small 96x96 thumbnail of the character picture for the sidebar task list. */
  referenceThumb: (runId: string) => `${runId}:reference-thumb`,
  /** The weapon picture the user gave, when the template's weapon can take a new shape. */
  weaponReference: (runId: string) => `${runId}:weapon-reference`,
  /** Explicit mount/phantom/companion reference picture uploaded by the user, keyed by companion `assetId`. */
  companionReference: (runId: string, assetId: string) => `${runId}:companion-reference:${assetId}`,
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

export async function saveRun(record: ReskinRunRecord): Promise<void> {
  if (!db) {
    fallbackRuns.set(record.runId, structuredClone(record));
    return;
  }
  await db.runs.put(structuredClone(record));
}
/** Stores (or, with null, deletes) pictures together with the record that describes them: all of it or nothing. */
export async function saveRunWith(record: ReskinRunRecord, blobs: Array<[key: string, blob: Blob | null]>): Promise<void> {
  if (!db) {
    for (const [key, blob] of blobs) {
      if (blob) fallbackBlobs.set(key, { key, runId: key.slice(0, key.indexOf(':')), blob });
      else fallbackBlobs.delete(key);
    }
    fallbackRuns.set(record.runId, structuredClone(record));
    return;
  }
  await db.transaction('rw', db.runs, db.blobs, async () => {
    for (const [key, blob] of blobs) { if (blob) await db.blobs.put({ key, runId: key.slice(0, key.indexOf(':')), blob }); else await db.blobs.delete(key); }
    await db.runs.put(structuredClone(record));
  });
}
export async function getRun(runId: string): Promise<ReskinRunRecord | undefined> {
  const stored = db ? await db.runs.get(runId) : fallbackRuns.get(runId);
  return stored ? normalizeRun(structuredClone(stored)) : undefined;
}
export async function listRuns(): Promise<ReskinRunRecord[]> {
  if (!db) {
    return [...fallbackRuns.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .map((r) => normalizeRun(structuredClone(r)));
  }
  return (await db.runs.orderBy('createdAt').reverse().toArray()).map(normalizeRun);
}
export async function deleteRun(runId: string): Promise<void> {
  if (!db) {
    fallbackRuns.delete(runId);
    for (const [k, row] of fallbackBlobs) {
      if (row.runId === runId) fallbackBlobs.delete(k);
    }
    return;
  }
  await db.transaction('rw', db.runs, db.blobs, async () => { await db.blobs.where('runId').equals(runId).delete(); await db.runs.delete(runId); });
}
export async function putBlob(key: string, blob: Blob): Promise<void> {
  const runId = key.slice(0, key.indexOf(':'));
  if (!db) {
    fallbackBlobs.set(key, { key, runId, blob });
    return;
  }
  await db.blobs.put({ key, runId, blob });
}
export async function getBlob(key: string): Promise<Blob | undefined> {
  if (!db) return fallbackBlobs.get(key)?.blob;
  return (await db.blobs.get(key))?.blob;
}
export async function deleteBlob(key: string): Promise<void> {
  if (!db) {
    fallbackBlobs.delete(key);
    return;
  }
  await db.blobs.delete(key);
}
export async function listBlobKeys(runId: string): Promise<string[]> {
  if (!db) {
    return [...fallbackBlobs.values()].filter((b) => b.runId === runId).map((b) => b.key);
  }
  return (await db.blobs.where('runId').equals(runId).primaryKeys()) as string[];
}
/** Loads small sidebar thumbnails in bulk, falling back to full reference blobs for older runs without a cached thumb. */
export async function getRunThumbnails(runIds: string[]): Promise<Record<string, Blob>> {
  if (!runIds.length) return {};
  if (!db) {
    const out: Record<string, Blob> = {};
    for (const id of runIds) {
      const b = fallbackBlobs.get(blobKey.referenceThumb(id))?.blob ?? fallbackBlobs.get(blobKey.reference(id))?.blob;
      if (b) out[id] = b;
    }
    return out;
  }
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

export async function saveBudgetReservation(reservation: BudgetReservation): Promise<void> {
  await upsertBudgetReservation(structuredClone(reservation));
}

export async function getBudgetReservation(reservationId: string): Promise<BudgetReservation | undefined> {
  const found = await getBudgetReservationById(reservationId);
  return found ? structuredClone(found) : undefined;
}

export async function listStoredBudgetReservations(runId?: string): Promise<BudgetReservation[]> {
  const rows = await listBudgetReservations(runId ? { runId } : undefined);
  return rows.map((r) => structuredClone(r));
}
