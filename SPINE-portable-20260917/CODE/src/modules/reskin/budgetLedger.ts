// Persistent Atomic Quota Ledger (`BudgetReservation`) for paid model calls across single & batch reskin runs.
// Lifecycle: `reserved -> submitted -> consumed | released | unknown`.
// - Decoupled from downstream local cutout/matting/skeleton assembly failures: once upstream model output arrives,
//   the reservation transitions to `consumed` and is NEVER refunded even if `request.status` later becomes `'failed'`.
// - Backed by IndexedDB atomic readwrite transactions (registered by `storage.ts` or native `globalThis.indexedDB`)
//   with cross-tab Web Locks + serialized in-process mutex and automatic Node in-memory fallback.
// Pure TS module: zero bare npm imports so Node 24 smoke scripts execute directly without shims.

import type { BudgetReservation, BudgetReservationStatus } from './core/contracts.ts';

export type { BudgetReservation, BudgetReservationStatus };

export const BUDGET_CAP_EXCEEDED_CODE = 'RESKIN_BUDGET_CAP_EXCEEDED';

const LEDGER_LOCK_NAME = 'spine-reskin-budget-ledger:v1';
const NATIVE_IDB_NAME = 'spine-reskin-budget-ledger';
const NATIVE_IDB_STORE = 'reservations';

export interface BudgetLedgerBackend {
  /** Atomically reads all reservations, executes `mutator`, and writes back any modified/inserted rows in one transaction. */
  transact<T>(
    mutator: (
      all: BudgetReservation[],
      put: (row: BudgetReservation) => void,
    ) => T | Promise<T>,
  ): Promise<T>;
  clearAll?(): Promise<void>;
}

const memoryStore = new Map<string, BudgetReservation>();

const memoryBackend: BudgetLedgerBackend = {
  async transact<T>(
    mutator: (all: BudgetReservation[], put: (row: BudgetReservation) => void) => T | Promise<T>,
  ): Promise<T> {
    const snapshot = [...memoryStore.values()].map((r) => ({ ...r }));
    const staged: BudgetReservation[] = [];
    const result = await mutator(snapshot, (row) => {
      staged.push({ ...row });
    });
    for (const row of staged) {
      memoryStore.set(row.reservationId, row);
    }
    return result;
  },
  async clearAll(): Promise<void> {
    memoryStore.clear();
  },
};

let nativeIdbPromise: Promise<IDBDatabase> | null = null;

function openNativeIdb(): Promise<IDBDatabase> {
  if (nativeIdbPromise) return nativeIdbPromise;
  nativeIdbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(NATIVE_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(NATIVE_IDB_STORE)) {
        const store = db.createObjectStore(NATIVE_IDB_STORE, { keyPath: 'reservationId' });
        store.createIndex('runId', 'runId', { unique: false });
        store.createIndex('batchId', 'batchId', { unique: false });
        store.createIndex('operationId', 'operationId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      nativeIdbPromise = null;
      reject(req.error ?? new Error('BUDGET_IDB_OPEN_FAILED'));
    };
  });
  return nativeIdbPromise;
}

const nativeIndexedDbBackend: BudgetLedgerBackend = {
  async transact<T>(
    mutator: (all: BudgetReservation[], put: (row: BudgetReservation) => void) => T | Promise<T>,
  ): Promise<T> {
    const db = await openNativeIdb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(NATIVE_IDB_STORE, 'readwrite');
      const store = tx.objectStore(NATIVE_IDB_STORE);
      const getAllReq = store.getAll();
      let computedResult!: T;
      let mutatorErr: unknown = null;

      getAllReq.onsuccess = () => {
        const rows = (getAllReq.result as BudgetReservation[]) ?? [];
        const staged: BudgetReservation[] = [];
        try {
          const maybePromise = mutator(
            rows.map((r) => ({ ...r })),
            (row) => staged.push({ ...row }),
          );
          // Keep IDB transaction synchronous if mutator returns synchronously; resolve Promise microtask otherwise.
          if (maybePromise && typeof (maybePromise as Promise<T>).then === 'function') {
            (maybePromise as Promise<T>).then(
              (val) => {
                computedResult = val;
                for (const row of staged) store.put(row);
              },
              (err) => {
                mutatorErr = err;
                try { tx.abort(); } catch { /* ignore */ }
              },
            );
          } else {
            computedResult = maybePromise as T;
            for (const row of staged) store.put(row);
          }
        } catch (err) {
          mutatorErr = err;
          try { tx.abort(); } catch { /* ignore */ }
        }
      };
      getAllReq.onerror = () => {
        mutatorErr = getAllReq.error;
      };
      tx.oncomplete = () => resolve(computedResult);
      tx.onerror = () => reject(mutatorErr ?? tx.error ?? new Error('BUDGET_IDB_TX_FAILED'));
      tx.onabort = () => reject(mutatorErr ?? tx.error ?? new Error('BUDGET_IDB_TX_ABORTED'));
    });
  },
  async clearAll(): Promise<void> {
    const db = await openNativeIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(NATIVE_IDB_STORE, 'readwrite');
      tx.objectStore(NATIVE_IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('BUDGET_IDB_CLEAR_FAILED'));
    });
  },
};

let customRegisteredBackend: BudgetLedgerBackend | null = null;

/** Allows `storage.ts` (Dexie `spine-reskin` database) or tests to plug in a persistent transactional backend. */
export function registerPersistentBudgetLedgerBackend(backend: BudgetLedgerBackend | null): void {
  customRegisteredBackend = backend;
}

function activeBackend(): BudgetLedgerBackend {
  if (customRegisteredBackend) return customRegisteredBackend;
  if (typeof indexedDB !== 'undefined' && indexedDB !== null) return nativeIndexedDbBackend;
  return memoryBackend;
}

// Serialized local FIFO queue + cross-tab Web Lock (`navigator.locks`) so concurrent `Promise.all` calls never race!
let localQueue: Promise<unknown> = Promise.resolve();

function withSerializedLedgerLock<T>(fn: () => Promise<T>): Promise<T> {
  const executeWithWebLock = async (): Promise<T> => {
    try {
      if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
        return await navigator.locks.request(LEDGER_LOCK_NAME, () => fn());
      }
    } catch {
      // Fall back to in-process FIFO serialization
    }
    return fn();
  };
  const next = localQueue.then(executeWithWebLock, executeWithWebLock);
  localQueue = next.then(() => undefined, () => undefined);
  return next;
}

export function normalizeAutoBudgetCap(cap: number | null | undefined): number | null {
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) return null;
  return Math.floor(cap);
}

/** True for statuses that actively hold a paid quota slot (`'released'` is the ONLY status that frees quota). */
export function isOccupyingBudgetStatus(status: BudgetReservationStatus): boolean {
  return status === 'reserved' || status === 'submitted' || status === 'consumed' || status === 'unknown';
}

function makeReservationId(runId: string, requestIndex: number): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `bres_${runId}_${requestIndex}_${rand}`;
}

function inSameScope(row: BudgetReservation, runId: string, batchId?: string): boolean {
  if (batchId) return row.batchId === batchId;
  return row.runId === runId;
}

export interface LegacyRequestForBudgetCount {
  uploaded?: boolean;
  status: string;
  operationId: string | null;
  kind?: string;
  group?: number;
}

function countUntrackedFromSnapshot(
  scopeRows: readonly BudgetReservation[],
  runId: string,
  recordRequests: readonly LegacyRequestForBudgetCount[] | undefined,
  excludeIndex?: number,
  activeWaveToExclude?: number,
): number {
  if (!recordRequests || recordRequests.length === 0) return 0;
  const trackedIndices = new Set<number>();
  const trackedOps = new Set<string>();
  for (const r of scopeRows) {
    if (!isOccupyingBudgetStatus(r.status)) continue;
    if (r.runId === runId) trackedIndices.add(r.requestIndex);
    if (r.operationId) trackedOps.add(r.operationId);
  }
  let untracked = 0;
  recordRequests.forEach((req, idx) => {
    if (idx === excludeIndex || req.uploaded) return;
    if (
      activeWaveToExclude !== undefined
      && req.group === activeWaveToExclude
      && (req.kind === 'sheet' || req.kind === 'weapon')
      && req.status !== 'received'
    ) {
      return;
    }
    const wasPaid = req.status === 'received' || req.status === 'sent' || (req.status === 'unknown' && Boolean(req.operationId));
    if (!wasPaid) return;
    if (trackedIndices.has(idx) || (req.operationId && trackedOps.has(req.operationId))) return;
    untracked += 1;
  });
  return untracked;
}

export type ReserveBudgetSlotInput = {
  runId: string;
  batchId?: string;
  requestIndex: number;
  operationId?: string | null;
  /** Hard request cap, or `null` / `undefined` when unrestricted (ledger row is still recorded atomically!). */
  cap?: number | null;
  /** Optional count of legacy already-paid requests in the run/batch that lack ledger rows (prevents undercounting). */
  untrackedPaidCount?: number;
  /** Optional record requests array evaluated inside the same atomic ledger transaction to avoid split-read races. */
  recordRequests?: readonly LegacyRequestForBudgetCount[];
};

export type ReserveBudgetSlotResult =
  | { ok: true; reservation: BudgetReservation; reused: boolean; occupiedCount: number }
  | { ok: false; errorCode: typeof BUDGET_CAP_EXCEEDED_CODE; occupiedCount: number; cap: number };

/**
 * Atomically checks and reserves 1 quota slot BEFORE `deps.prepare` / `deps.start`:
 * - Always writes a persistent `BudgetReservation` row even when `cap` is `null` / `undefined`.
 * - If an occupying reservation already exists for `operationId` (re-polling / tab reconnect), reuses it with 0 extra charge.
 * - If `cap !== null` and `occupiedCount + 1 > cap`, rejects immediately with `RESKIN_BUDGET_CAP_EXCEEDED`.
 */
export async function reserveBudgetSlot(input: ReserveBudgetSlotInput): Promise<ReserveBudgetSlotResult> {
  const normalizedCap = normalizeAutoBudgetCap(input.cap);
  return withSerializedLedgerLock(() =>
    activeBackend().transact<ReserveBudgetSlotResult>((all, put) => {
      const opId = input.operationId?.trim() || null;
      const scopeRows = all.filter((r) => inSameScope(r, input.runId, input.batchId));
      if (opId) {
        const byOp = all.find((r) => r.operationId === opId && isOccupyingBudgetStatus(r.status));
        if (byOp) {
          const occupied = scopeRows.filter((r) => isOccupyingBudgetStatus(r.status)).length;
          return { ok: true, reservation: byOp, reused: true, occupiedCount: occupied };
        }
      }

      const scopeOccupying = scopeRows.filter((r) => isOccupyingBudgetStatus(r.status));

      // Reuse an in-flight `reserved` or `submitted` slot on the exact same `(runId, requestIndex)` when no new attempt is distinct.
      const inFlightSameReq = scopeOccupying.find(
        (r) => r.runId === input.runId
          && r.requestIndex === input.requestIndex
          && (r.status === 'reserved' || (opId !== null && r.operationId === opId)),
      );
      if (inFlightSameReq) {
        return { ok: true, reservation: inFlightSameReq, reused: true, occupiedCount: scopeOccupying.length };
      }

      const inlineUntracked = countUntrackedFromSnapshot(scopeRows, input.runId, input.recordRequests, input.requestIndex);
      const untracked = Math.max(0, input.untrackedPaidCount ?? 0, inlineUntracked);
      const occupiedCount = scopeOccupying.length + untracked;
      if (normalizedCap !== null && occupiedCount + 1 > normalizedCap) {
        return {
          ok: false,
          errorCode: BUDGET_CAP_EXCEEDED_CODE,
          occupiedCount,
          cap: normalizedCap,
        };
      }

      const now = new Date().toISOString();
      const created: BudgetReservation = {
        reservationId: makeReservationId(input.runId, input.requestIndex),
        runId: input.runId,
        ...(input.batchId ? { batchId: input.batchId } : {}),
        requestIndex: input.requestIndex,
        operationId: opId,
        status: opId ? 'submitted' : 'reserved',
        updatedAt: now,
      };
      put(created);
      return { ok: true, reservation: created, reused: false, occupiedCount: occupiedCount + 1 };
    }),
  );
}

/**
 * Transitions a `reserved` slot to `submitted` once `operationId` is persisted.
 * Deduplicates automatically if an occupying reservation already carries the same `operationId`.
 */
export async function markBudgetReservationSubmitted(
  reservationId: string,
  operationId: string,
): Promise<BudgetReservation | undefined> {
  const cleanOp = operationId.trim();
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const duplicate = cleanOp
        ? all.find((r) => r.reservationId !== reservationId && r.operationId === cleanOp && isOccupyingBudgetStatus(r.status))
        : undefined;
      const target = all.find((r) => r.reservationId === reservationId);
      const now = new Date().toISOString();

      if (duplicate) {
        if (target && target.status === 'reserved') {
          put({ ...target, status: 'released', updatedAt: now });
        }
        return duplicate;
      }
      if (!target) return undefined;
      const nextStatus: BudgetReservationStatus = target.status === 'consumed' ? 'consumed' : 'submitted';
      const updated: BudgetReservation = {
        ...target,
        operationId: cleanOp || target.operationId,
        status: nextStatus,
        updatedAt: now,
      };
      put(updated);
      return updated;
    }),
  );
}

/**
 * Ensures an occupying `submitted` (or `consumed`) reservation exists when resuming/re-polling an already-sent `operationId`,
 * reusing any existing reservation for that `operationId` without double counting.
 */
export async function ensureOperationBudgetReservation(input: {
  runId: string;
  batchId?: string;
  requestIndex: number;
  operationId: string;
}): Promise<BudgetReservation> {
  const cleanOp = input.operationId.trim();
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const existing = all.find((r) => r.operationId === cleanOp && isOccupyingBudgetStatus(r.status))
        ?? all.find(
          (r) => r.runId === input.runId
            && r.requestIndex === input.requestIndex
            && r.operationId === null
            && isOccupyingBudgetStatus(r.status),
        );
      const now = new Date().toISOString();
      if (existing) {
        if (existing.operationId !== cleanOp) {
          const patched: BudgetReservation = {
            ...existing,
            operationId: cleanOp,
            status: existing.status === 'consumed' ? 'consumed' : 'submitted',
            updatedAt: now,
          };
          put(patched);
          return patched;
        }
        return existing;
      }
      const created: BudgetReservation = {
        reservationId: makeReservationId(input.runId, input.requestIndex),
        runId: input.runId,
        ...(input.batchId ? { batchId: input.batchId } : {}),
        requestIndex: input.requestIndex,
        operationId: cleanOp,
        status: 'submitted',
        updatedAt: now,
      };
      put(created);
      return created;
    }),
  );
}

/**
 * Transitions a reservation to `consumed` the instant upstream model output arrives.
 * Terminal state: a `consumed` reservation can NEVER be released or refunded, even if downstream local cutout fails!
 */
export async function markBudgetReservationConsumed(selector: {
  reservationId?: string | null;
  operationId?: string | null;
  runId?: string;
  requestIndex?: number;
}): Promise<BudgetReservation | undefined> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const cleanOp = selector.operationId?.trim() || null;
      const target = (selector.reservationId ? all.find((r) => r.reservationId === selector.reservationId) : undefined)
        ?? (cleanOp ? all.find((r) => r.operationId === cleanOp && isOccupyingBudgetStatus(r.status)) : undefined)
        ?? (
          selector.runId !== undefined && selector.requestIndex !== undefined
            ? [...all]
                .reverse()
                .find((r) => r.runId === selector.runId && r.requestIndex === selector.requestIndex && isOccupyingBudgetStatus(r.status))
            : undefined
        );
      if (!target) return undefined;
      if (target.status === 'consumed' && (!cleanOp || target.operationId === cleanOp)) return target;
      const updated: BudgetReservation = {
        ...target,
        ...(cleanOp ? { operationId: cleanOp } : {}),
        status: 'consumed',
        updatedAt: new Date().toISOString(),
      };
      put(updated);
      return updated;
    }),
  );
}

/**
 * Marks an in-flight reservation as `'unknown'` when network polling times out or loses connection
 * (continues occupying quota until verified). Never downgrades `'consumed'`.
 */
export async function markBudgetReservationUnknown(selector: {
  reservationId?: string | null;
  operationId?: string | null;
}): Promise<BudgetReservation | undefined> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const cleanOp = selector.operationId?.trim() || null;
      const target = (selector.reservationId ? all.find((r) => r.reservationId === selector.reservationId) : undefined)
        ?? (cleanOp ? all.find((r) => r.operationId === cleanOp && isOccupyingBudgetStatus(r.status)) : undefined);
      if (!target || target.status === 'consumed' || target.status === 'released') return target;
      const updated: BudgetReservation = {
        ...target,
        status: 'unknown',
        updatedAt: new Date().toISOString(),
      };
      put(updated);
      return updated;
    }),
  );
}

/**
 * Releases a `reserved` or unconsumed `submitted` slot when `deps.prepare`/`deps.start` fails with a known error
 * or upstream reports `failed` / `cancelled` with zero generated outputs.
 * Strictly refuses to release `consumed` or `unknown` upstream operations!
 */
export async function releaseBudgetReservation(
  reservationId: string,
  options: { allowBeforeStartSubmitted?: boolean; allowUnconsumedSubmitted?: boolean } = {},
): Promise<BudgetReservation | undefined> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const target = all.find((r) => r.reservationId === reservationId);
      if (!target) return undefined;
      if (target.status === 'consumed' || target.status === 'unknown') {
        // NEVER refund consumed or unknown upstream operations!
        return target;
      }
      if (
        target.status === 'submitted'
        && !options.allowBeforeStartSubmitted
        && !options.allowUnconsumedSubmitted
      ) {
        return target;
      }
      if (target.status === 'released') return target;
      const updated: BudgetReservation = {
        ...target,
        status: 'released',
        updatedAt: new Date().toISOString(),
      };
      put(updated);
      return updated;
    }),
  );
}

/**
 * Atomically releases an unconsumed reservation matched by `reservationId`, `operationId`, or `(runId, requestIndex)`
 * when upstream definitively failed/cancelled with 0 generated outputs. Never touches `consumed` or `unknown` rows.
 */
export async function releaseBudgetReservationBySelector(selector: {
  reservationId?: string | null;
  operationId?: string | null;
  runId?: string;
  requestIndex?: number;
  allowSubmitted?: boolean;
}): Promise<BudgetReservation | undefined> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all, put) => {
      const cleanOp = selector.operationId?.trim() || null;
      const target = (selector.reservationId ? all.find((r) => r.reservationId === selector.reservationId) : undefined)
        ?? (cleanOp ? all.find((r) => r.operationId === cleanOp && isOccupyingBudgetStatus(r.status)) : undefined)
        ?? (
          selector.runId !== undefined && selector.requestIndex !== undefined
            ? [...all]
                .reverse()
                .find((r) => r.runId === selector.runId && r.requestIndex === selector.requestIndex && isOccupyingBudgetStatus(r.status))
            : undefined
        );
      if (!target) return undefined;
      if (target.status === 'consumed' || target.status === 'unknown' || target.status === 'released') {
        return target;
      }
      if (target.status === 'submitted' && !selector.allowSubmitted) {
        return target;
      }
      const updated: BudgetReservation = {
        ...target,
        status: 'released',
        updatedAt: new Date().toISOString(),
      };
      put(updated);
      return updated;
    }),
  );
}

export async function upsertBudgetReservation(reservation: BudgetReservation): Promise<void> {
  await withSerializedLedgerLock(() =>
    activeBackend().transact((_all, put) => {
      put({ ...reservation });
    }),
  );
}

export async function getBudgetReservationById(reservationId: string): Promise<BudgetReservation | undefined> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all) => {
      const found = all.find((r) => r.reservationId === reservationId);
      return found ? { ...found } : undefined;
    }),
  );
}

export interface BudgetScopeSummary {
  occupied: number;
  untrackedPaid: number;
  consumed: number;
  submitted: number;
  reserved: number;
  unknown: number;
  released: number;
  reservations: BudgetReservation[];
}

export async function getBudgetSummary(scope: {
  runId: string;
  batchId?: string;
  recordRequests?: readonly LegacyRequestForBudgetCount[];
  activeWaveToExclude?: number;
}): Promise<BudgetScopeSummary> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all) => {
      const reservations = all.filter((r) => inSameScope(r, scope.runId, scope.batchId));
      let consumed = 0;
      let submitted = 0;
      let reserved = 0;
      let unknown = 0;
      let released = 0;
      for (const r of reservations) {
        if (r.status === 'consumed') consumed += 1;
        else if (r.status === 'submitted') submitted += 1;
        else if (r.status === 'reserved') reserved += 1;
        else if (r.status === 'unknown') unknown += 1;
        else if (r.status === 'released') released += 1;
      }
      const untrackedPaid = countUntrackedFromSnapshot(
        reservations,
        scope.runId,
        scope.recordRequests,
        undefined,
        scope.activeWaveToExclude,
      );
      return {
        occupied: consumed + submitted + reserved + unknown + untrackedPaid,
        untrackedPaid,
        consumed,
        submitted,
        reserved,
        unknown,
        released,
        reservations,
      };
    }),
  );
}

export async function listBudgetReservations(filter?: { runId?: string; batchId?: string }): Promise<BudgetReservation[]> {
  return withSerializedLedgerLock(() =>
    activeBackend().transact((all) => {
      if (!filter) return all;
      return all.filter((r) => {
        if (filter.batchId && r.batchId !== filter.batchId) return false;
        if (filter.runId && r.runId !== filter.runId) return false;
        return true;
      });
    }),
  );
}

/** Clears the active ledger backend (used by isolated smoke tests). */
export async function clearBudgetLedgerForTests(): Promise<void> {
  await withSerializedLedgerLock(async () => {
    const backend = activeBackend();
    if (backend.clearAll) await backend.clearAll();
    memoryStore.clear();
  });
}
