import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';

export const JOB_LOCK_LIMITS = { psdWorkers: 1, providerWorkers: 2 } as const;
export type JobLockV1 = { schemaVersion: 'workspace-job-lock-1'; claim: string; owner: string; jobId: string; processId: number; createdAt: string; expiresAt: string };

export class JobLockError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }

export class JobLockManager {
  readonly root: string;
  readonly providerConcurrency: number;
  constructor(root: string, providerConcurrency = JOB_LOCK_LIMITS.providerWorkers) {
    this.root = path.resolve(root); fs.mkdirSync(this.root, { recursive: true });
    if (!Number.isInteger(providerConcurrency) || providerConcurrency < 1 || providerConcurrency > JOB_LOCK_LIMITS.providerWorkers) throw new JobLockError('provider concurrency must remain within trusted limit 1..2', 'job-provider-concurrency-invalid');
    this.providerConcurrency = providerConcurrency;
  }

  acquire(input: { claims: string[]; needsPsdSlot?: boolean; needsProviderSlot?: boolean; owner: string; jobId: string; now?: string; processId?: number }): JobLockV1[] {
    const claims = [...new Set(input.claims.map(validateClaim))];
    if (input.needsPsdSlot) claims.push('worker-permit:psd:0');
    if (input.needsProviderSlot) {
      const available = Array.from({ length: this.providerConcurrency }, (_, index) => `worker-permit:provider:${index}`).find((claim) => !fs.existsSync(this.filename(claim)));
      if (!available) throw new JobLockError('provider worker permits are full', 'job-lock-conflict');
      claims.push(available);
    }
    const created = []; const now = validTime(input.now); const processId = input.processId ?? process.pid;
    try {
      for (const claim of claims.sort()) {
        const lock = parseLock({ schemaVersion: 'workspace-job-lock-1', claim, owner: validateOwner(input.owner), jobId: validateUuid(input.jobId), processId, createdAt: now, expiresAt: new Date(Date.parse(now) + 30_000).toISOString() });
        const handle = fs.openSync(this.filename(claim), 'wx');
        try { fs.writeFileSync(handle, `${canonicalJson(lock)}\n`, 'utf8'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
        created.push(lock);
      }
      return created;
    } catch (error) {
      for (const lock of created) this.release([lock], input.owner);
      if (error?.code === 'EEXIST') throw new JobLockError('job lock is already held', 'job-lock-conflict');
      throw error;
    }
  }

  renew(locks: JobLockV1[], owner: string, nowValue?: string) { const now = validTime(nowValue); return locks.map((lock) => { const current = parseLock(JSON.parse(fs.readFileSync(this.filename(lock.claim), 'utf8'))); if (current.owner !== validateOwner(owner) || current.jobId !== lock.jobId) throw new JobLockError('lock ownership changed', 'job-lock-owner-mismatch'); const next = { ...current, expiresAt: new Date(Date.parse(now) + 30_000).toISOString() }; writeReplace(this.filename(lock.claim), next); return next; }); }
  release(locks: JobLockV1[], owner: string) { for (const lock of locks) { const filename = this.filename(lock.claim); if (!fs.existsSync(filename)) continue; const current = parseLock(JSON.parse(fs.readFileSync(filename, 'utf8'))); if (current.owner !== validateOwner(owner) || current.jobId !== lock.jobId) throw new JobLockError('lock ownership changed', 'job-lock-owner-mismatch'); fs.rmSync(filename); } }
  recoverExpired(nowValue?: string, processExists: (pid: number) => boolean = defaultProcessExists) { const now = Date.parse(validTime(nowValue)); const removed = []; const retained = []; for (const name of fs.readdirSync(this.root).filter((entry) => entry.endsWith('.lock')).sort()) { const filename = path.join(this.root, name); let lock; try { lock = parseLock(JSON.parse(fs.readFileSync(filename, 'utf8'))); } catch { retained.push({ claim: null, reason: 'invalid-lock' }); continue; } if (Date.parse(lock.expiresAt) <= now && !processExists(lock.processId)) { fs.rmSync(filename); removed.push(lock.claim); } else retained.push({ claim: lock.claim, reason: Date.parse(lock.expiresAt) > now ? 'not-expired' : 'owner-process-alive' }); } return { removed, retained }; }
  writeFixtureLock(lock: JobLockV1) { const parsed = parseLock(lock); writeReplace(this.filename(parsed.claim), parsed); }
  private filename(claim: string) { return path.join(this.root, `${createHash('sha256').update(validateClaim(claim)).digest('hex')}.lock`); }
}

function parseLock(value: unknown): JobLockV1 { const source = value as Record<string, unknown>; const keys = ['schemaVersion', 'claim', 'owner', 'jobId', 'processId', 'createdAt', 'expiresAt']; if (!source || typeof source !== 'object' || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'workspace-job-lock-1' || !Number.isSafeInteger(source.processId) || Number(source.processId) < 1) throw new JobLockError('lock schema invalid', 'job-lock-schema-invalid'); return { schemaVersion: 'workspace-job-lock-1', claim: validateClaim(source.claim), owner: validateOwner(source.owner), jobId: validateUuid(source.jobId), processId: Number(source.processId), createdAt: validTime(String(source.createdAt)), expiresAt: validTime(String(source.expiresAt)) }; }
function validateClaim(value: unknown) { if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9:._-]{2,179}$/u.test(value)) throw new JobLockError('lock claim invalid', 'job-lock-claim-invalid'); return value; }
function validateOwner(value: unknown) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{2,120}$/u.test(value)) throw new JobLockError('lock owner invalid', 'job-lock-owner-invalid'); return value; }
function validateUuid(value: unknown) { const parsed = String(value); if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(parsed)) throw new JobLockError('lock job id invalid', 'job-lock-job-id-invalid'); return parsed; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)) || !time.endsWith('Z')) throw new JobLockError('lock time invalid', 'job-lock-time-invalid'); return time; }
function writeReplace(filename: string, value: unknown) { const temporary = `${filename}.${process.pid}.tmp`; fs.writeFileSync(temporary, `${canonicalJson(value)}\n`, { flag: 'wx' }); fs.renameSync(temporary, filename); }
function defaultProcessExists(processId: number) { try { process.kill(processId, 0); return true; } catch (error) { return error?.code === 'EPERM'; } }
