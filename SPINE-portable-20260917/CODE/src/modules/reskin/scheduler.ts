// Concurrency control for parallel reskin execution:
// 1. RequestConcurrencyPool bounds in-flight AI image requests (default 10, configurable 1..20) with 429 cooldown.
// 2. LocalComputeMutex serializes CPU/WebGL-heavy local stages so network waits run in parallel while local frames stay smooth.
// 3. BatchStatusPoller coalesces concurrent Host status polls into one /requests/batch-status round-trip per tick.

import type { WorkflowGenerationReceipt } from '../workflow-generation/contracts';
import type { WorkflowBatchStatusEntry } from '../workflow-generation/service';

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 20;
export const DEFAULT_CONCURRENCY = 10;
const CONCURRENCY_STORAGE_KEY = 'spine-reskin-max-concurrency-v2';

export class QueueCancelledError extends Error {
  constructor() {
    super('RESKIN_QUEUE_CANCELLED');
    this.name = 'QueueCancelledError';
  }
}

export function clampConcurrency(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONCURRENCY;
  return Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.round(value)));
}

function readStoredConcurrency(): number {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_CONCURRENCY;
    const raw = window.localStorage.getItem(CONCURRENCY_STORAGE_KEY);
    if (!raw) return DEFAULT_CONCURRENCY;
    return clampConcurrency(Number(raw));
  } catch {
    return DEFAULT_CONCURRENCY;
  }
}

function writeStoredConcurrency(limit: number): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CONCURRENCY_STORAGE_KEY, String(limit));
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export type PoolSnapshot = {
  maxConcurrency: number;
  activeCount: number;
  queuedCount: number;
  cooldownUntil: number;
};

type QueueWaiter = {
  key?: string;
  isCancelled?: () => boolean;
  resolve: (release: () => void) => void;
  reject: (reason: unknown) => void;
};

export class RequestConcurrencyPool {
  #limit: number;
  #active = 0;
  #queue: QueueWaiter[] = [];
  #cooldownUntil = 0;
  #cooldownTimer: ReturnType<typeof setTimeout> | null = null;
  #listeners = new Set<() => void>();
  #persist: boolean;
  #snapshot: PoolSnapshot;

  constructor(initialLimit?: number, persist = true) {
    this.#persist = persist;
    this.#limit = clampConcurrency(initialLimit ?? (persist ? readStoredConcurrency() : DEFAULT_CONCURRENCY));
    this.#snapshot = this.#computeSnapshot();
  }

  #computeSnapshot(): PoolSnapshot {
    return {
      maxConcurrency: this.#limit,
      activeCount: this.#active,
      queuedCount: this.#queue.length,
      cooldownUntil: this.#cooldownUntil,
    };
  }

  #notify(): void {
    this.#snapshot = this.#computeSnapshot();
    for (const listener of this.#listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  getSnapshot(): PoolSnapshot {
    return this.#snapshot;
  }

  get maxConcurrency(): number {
    return this.#limit;
  }

  setMaxConcurrency(limit: number): void {
    const next = clampConcurrency(limit);
    if (next === this.#limit) return;
    this.#limit = next;
    if (this.#persist) writeStoredConcurrency(next);
    this.#pump();
    this.#notify();
  }

  /** Temporarily pauses dispatching new queued requests (e.g. after upstream HTTP 429). */
  triggerCooldown(ms = 10_000): void {
    const until = Date.now() + Math.max(0, ms);
    if (until <= this.#cooldownUntil) return;
    this.#cooldownUntil = until;
    if (this.#cooldownTimer) clearTimeout(this.#cooldownTimer);
    this.#cooldownTimer = setTimeout(() => {
      this.#cooldownTimer = null;
      if (Date.now() >= this.#cooldownUntil) this.#cooldownUntil = 0;
      this.#pump();
      this.#notify();
    }, Math.max(10, until - Date.now()));
    this.#notify();
  }

  /** Immediately rejects any queued waiters associated with `key` (e.g. when cancelling or deleting a queued run). */
  cancelQueued(key: string): number {
    if (!this.#queue.length) return 0;
    const kept: QueueWaiter[] = [];
    let cancelled = 0;
    for (const waiter of this.#queue) {
      if (waiter.key === key) {
        cancelled += 1;
        waiter.reject(new QueueCancelledError());
      } else {
        kept.push(waiter);
      }
    }
    if (cancelled > 0) {
      this.#queue = kept;
      this.#notify();
    }
    return cancelled;
  }

  #makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active = Math.max(0, this.#active - 1);
      this.#pump();
      this.#notify();
    };
  }

  #pump(): void {
    const now = Date.now();
    if (this.#cooldownUntil > now) return;
    if (this.#cooldownUntil > 0 && now >= this.#cooldownUntil) this.#cooldownUntil = 0;
    while (this.#active < this.#limit && this.#queue.length > 0) {
      const waiter = this.#queue.shift()!;
      if (waiter.isCancelled?.()) {
        waiter.reject(new QueueCancelledError());
        continue;
      }
      this.#active += 1;
      waiter.resolve(this.#makeRelease());
    }
  }

  /**
   * Acquires one concurrency slot. Only invokes `onQueued` when the caller actually has to wait
   * (all slots busy or cooldown active), keeping single-task progress stages clean.
   */
  acquire(options: { key?: string; isCancelled?: () => boolean; onQueued?: () => void } = {}): Promise<() => void> {
    if (options.isCancelled?.()) return Promise.reject(new QueueCancelledError());
    const now = Date.now();
    if (this.#cooldownUntil <= now && this.#active < this.#limit && this.#queue.length === 0) {
      this.#active += 1;
      this.#notify();
      return Promise.resolve(this.#makeRelease());
    }
    options.onQueued?.();
    return new Promise<() => void>((resolve, reject) => {
      this.#queue.push({ key: options.key, isCancelled: options.isCancelled, resolve, reject });
      this.#notify();
    });
  }
}

/** FIFO async mutex for serializing local WebGL / heavy pixel processing without blocking network I/O. */
export class LocalComputeMutex {
  #tail: Promise<void> = Promise.resolve();
  #pending = 0;

  get pending(): number {
    return this.#pending;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    this.#pending += 1;
    let release!: () => void;
    const prev = this.#tail;
    this.#tail = new Promise<void>((resolve) => { release = resolve; });
    await prev;
    try {
      return await task();
    } finally {
      this.#pending = Math.max(0, this.#pending - 1);
      release();
    }
  }
}

type BatchPollWaiter = {
  operationId: string;
  projectId: string;
  resolve: (receipt: WorkflowGenerationReceipt) => void;
  reject: (reason: unknown) => void;
};

/**
 * Coalesces concurrent status polls across parallel runs into a single batch-status call.
 * Automatically falls back to individual GETs if the running Host does not expose /batch-status yet.
 */
export class BatchStatusPoller {
  #waiters: BatchPollWaiter[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #batchUnavailable = false;
  #windowMs: number;
  #batchFetch: (items: Array<{ operationId: string; projectId: string }>) => Promise<WorkflowBatchStatusEntry[]>;
  #singleFetch: (operationId: string, projectId: string) => Promise<WorkflowGenerationReceipt>;

  constructor(options: {
    windowMs?: number;
    batchFetch: (items: Array<{ operationId: string; projectId: string }>) => Promise<WorkflowBatchStatusEntry[]>;
    singleFetch: (operationId: string, projectId: string) => Promise<WorkflowGenerationReceipt>;
  }) {
    this.#windowMs = options.windowMs ?? 80;
    this.#batchFetch = options.batchFetch;
    this.#singleFetch = options.singleFetch;
  }

  poll(operationId: string, projectId: string): Promise<WorkflowGenerationReceipt> {
    if (this.#batchUnavailable) return this.#singleFetch(operationId, projectId);
    return new Promise<WorkflowGenerationReceipt>((resolve, reject) => {
      this.#waiters.push({ operationId, projectId, resolve, reject });
      if (!this.#timer) {
        this.#timer = setTimeout(() => {
          this.#timer = null;
          void this.#flush();
        }, this.#windowMs);
      }
    });
  }

  async #flush(): Promise<void> {
    const batch = this.#waiters.splice(0, 50);
    if (this.#waiters.length > 0 && !this.#timer) {
      this.#timer = setTimeout(() => {
        this.#timer = null;
        void this.#flush();
      }, 0);
    }
    if (!batch.length) return;

    // Deduplicate identical (operationId, projectId) pairs within one flush window.
    const grouped = new Map<string, { operationId: string; projectId: string; waiters: BatchPollWaiter[] }>();
    for (const waiter of batch) {
      const key = `${waiter.projectId}\0${waiter.operationId}`;
      const existing = grouped.get(key);
      if (existing) existing.waiters.push(waiter);
      else grouped.set(key, { operationId: waiter.operationId, projectId: waiter.projectId, waiters: [waiter] });
    }
    const items = [...grouped.values()].map(({ operationId, projectId }) => ({ operationId, projectId }));

    try {
      const entries = await this.#batchFetch(items);
      const byKey = new Map<string, WorkflowBatchStatusEntry>();
      for (const entry of entries) byKey.set(`${entry.projectId}\0${entry.operationId}`, entry);
      for (const [key, group] of grouped) {
        const entry = byKey.get(key);
        if (!entry || entry.notFound || !entry.receipt) {
          const err = Object.assign(new Error('WORKFLOW_REQUEST_NOT_FOUND'), { code: 'WORKFLOW_REQUEST_NOT_FOUND', statusCode: 404, outcomeKnown: true });
          for (const waiter of group.waiters) waiter.reject(err);
        } else {
          for (const waiter of group.waiters) waiter.resolve(entry.receipt);
        }
      }
    } catch (error) {
      const code = (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') ? error.code : '';
      const status = (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number') ? error.statusCode : 0;
      if (code === 'WORKFLOW_ROUTE_NOT_FOUND' || status === 404) {
        this.#batchUnavailable = true;
        await Promise.all([...grouped.values()].map(async (group) => {
          try {
            const receipt = await this.#singleFetch(group.operationId, group.projectId);
            for (const waiter of group.waiters) waiter.resolve(receipt);
          } catch (singleError) {
            for (const waiter of group.waiters) waiter.reject(singleError);
          }
        }));
        return;
      }
      for (const group of grouped.values()) {
        for (const waiter of group.waiters) waiter.reject(error);
      }
    }
  }
}

/** Shared singletons used by the browser reskin workbench. */
export const requestConcurrencyPool = new RequestConcurrencyPool();
export const webglComputeMutex = new LocalComputeMutex();
export const heavyComputeMutex = new LocalComputeMutex();
