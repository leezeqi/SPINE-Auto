import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import type { ArtifactPointer } from '../contracts/domain.ts';
import { DraftRepository } from '../skin-drafts/repository.ts';
import { parseWorkspaceJobV1, type WorkspaceJobState, type WorkspaceJobV1 } from './contracts.ts';

export type JobExecutionKind = 'local' | 'provider';
export type JobExecutionMetadataV1 = { schemaVersion: 'workspace-job-execution-1'; jobId: string; executionKind: JobExecutionKind; providerIssued: boolean; cancelRequested: boolean; lockClaims: string[]; timeoutMs: number };

export class JobRepositoryError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }

export class JobRepository {
  readonly root: string;
  readonly drafts: DraftRepository;
  constructor(root: string, drafts: DraftRepository) {
    this.root = safeRoot(root); this.drafts = drafts;
    for (const directory of ['', 'global', 'catalog', 'idempotency', 'locks', 'logs', 'recovery']) fs.mkdirSync(path.join(this.root, directory), { recursive: true });
  }

  create(input: { jobType: WorkspaceJobV1['jobType']; draftId?: string | null; componentId?: string | null; idempotencyKey: string; inputHashes: string[]; executionKind: JobExecutionKind; lockClaims?: string[]; timeoutMs: number; now?: string }): { job: WorkspaceJobV1; execution: JobExecutionMetadataV1; idempotent: boolean } {
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
    const existingPointer = this.readIdempotency(idempotencyKey);
    if (existingPointer) {
      const existing = this.read(existingPointer.jobId);
      const same = canonicalJson({ jobType: existing.job.jobType, draftId: existing.job.draftId, componentId: existing.job.componentId, inputHashes: existing.job.inputHashes, executionKind: existing.execution.executionKind, lockClaims: existing.execution.lockClaims, timeoutMs: existing.execution.timeoutMs }) === canonicalJson({ jobType: input.jobType, draftId: input.draftId ?? null, componentId: input.componentId ?? null, inputHashes: input.inputHashes, executionKind: input.executionKind, lockClaims: input.lockClaims ?? [], timeoutMs: input.timeoutMs });
      if (!same) throw new JobRepositoryError('idempotency key was reused for different inputs', 'job-idempotency-conflict');
      return { ...existing, idempotent: true };
    }
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1) throw new JobRepositoryError('job timeout invalid', 'job-timeout-invalid');
    const now = validTime(input.now); const jobId = randomUUID(); const draftId = input.draftId ?? null;
    if (draftId) this.drafts.loadDraft(draftId);
    const maxAttempts = input.executionKind === 'provider' ? 1 : 3;
    const job = parseWorkspaceJobV1({ schemaVersion: 'workspace-job-1', jobId, jobType: input.jobType, draftId, componentId: input.componentId ?? null, idempotencyKey, inputHashes: input.inputHashes, state: 'queued', lease: null, attempt: 0, maxAttempts, outputArtifacts: [], error: null, createdAt: now, updatedAt: now });
    const execution = parseJobExecutionMetadata({ schemaVersion: 'workspace-job-execution-1', jobId, executionKind: input.executionKind, providerIssued: false, cancelRequested: false, lockClaims: input.lockClaims ?? [], timeoutMs: input.timeoutMs });
    const root = this.jobRoot(jobId, draftId); fs.mkdirSync(root, { recursive: false });
    writeAtomic(path.join(root, 'job.json'), job, parseWorkspaceJobV1);
    writeAtomic(path.join(root, 'execution.json'), execution, parseJobExecutionMetadata);
    writeAtomic(path.join(this.root, 'catalog', `${jobId}.json`), { schemaVersion: 'workspace-job-pointer-1', jobId, draftId }, parseJobPointer);
    writeAtomic(path.join(this.root, 'idempotency', `${hashText(idempotencyKey)}.json`), { schemaVersion: 'workspace-job-idempotency-1', idempotencyKey, jobId }, parseIdempotency);
    if (draftId) this.drafts.updateDraft(draftId, (draft) => { if (!draft.jobRefs.includes(`job:${jobId}`)) draft.jobRefs.push(`job:${jobId}`); draft.updatedAt = now; }, {}, 'workspace-job-created');
    return { job, execution, idempotent: false };
  }

  read(jobId: string): { job: WorkspaceJobV1; execution: JobExecutionMetadataV1 } {
    const pointer = this.readPointer(jobId); const root = this.jobRoot(jobId, pointer.draftId);
    let job;
    try { job = parseWorkspaceJobV1(JSON.parse(fs.readFileSync(path.join(root, 'job.json'), 'utf8'))); }
    catch { job = parseWorkspaceJobV1(JSON.parse(fs.readFileSync(path.join(root, 'job.previous.json'), 'utf8'))); writeAtomic(path.join(root, 'job.json'), job, parseWorkspaceJobV1); }
    const execution = parseJobExecutionMetadata(JSON.parse(fs.readFileSync(path.join(root, 'execution.json'), 'utf8')));
    return { job, execution };
  }

  list(): Array<{ job: WorkspaceJobV1; execution: JobExecutionMetadataV1 }> { return fs.readdirSync(path.join(this.root, 'catalog')).filter((name) => name.endsWith('.json')).sort().map((name) => this.read(name.slice(0, -5))); }

  lease(jobId: string, owner: string, nowValue?: string): WorkspaceJobV1 {
    const { job } = this.read(jobId); const now = validTime(nowValue);
    if (job.state !== 'queued') throw new JobRepositoryError('only queued jobs may be leased', 'job-transition-invalid');
    if (job.attempt >= job.maxAttempts) return this.transition(jobId, 'failed', { now, error: { code: 'JOB_ATTEMPTS_EXHAUSTED', safeMessageZh: '任务已达到最大尝试次数。' } });
    return this.updateJob(jobId, { ...job, state: 'leased', lease: { owner: parseOwner(owner), heartbeatAt: now, expiresAt: plusMs(now, 30_000) }, attempt: job.attempt + 1, updatedAt: now });
  }
  start(jobId: string, owner: string, now?: string): WorkspaceJobV1 { const { job } = this.read(jobId); assertLeaseOwner(job, owner); if (job.state !== 'leased') throw new JobRepositoryError('only leased jobs may start', 'job-transition-invalid'); return this.updateJob(jobId, { ...job, state: 'running', updatedAt: validTime(now), lease: { ...job.lease!, heartbeatAt: validTime(now), expiresAt: plusMs(validTime(now), 30_000) } }); }
  heartbeat(jobId: string, owner: string, now?: string): WorkspaceJobV1 { const { job } = this.read(jobId); assertLeaseOwner(job, owner); if (!['leased', 'running'].includes(job.state)) throw new JobRepositoryError('heartbeat requires active lease', 'job-heartbeat-state-invalid'); const at = validTime(now); return this.updateJob(jobId, { ...job, updatedAt: at, lease: { ...job.lease!, heartbeatAt: at, expiresAt: plusMs(at, 30_000) } }); }
  markProviderIssued(jobId: string): JobExecutionMetadataV1 { const current = this.read(jobId); if (current.execution.executionKind !== 'provider' || current.job.state !== 'running') throw new JobRepositoryError('provider-issued requires a running provider job', 'job-provider-issued-state-invalid'); return this.updateExecution(jobId, { ...current.execution, providerIssued: true }); }
  requestCancel(jobId: string, now?: string): WorkspaceJobV1 { const current = this.read(jobId); if (['succeeded', 'failed', 'cancelled', 'unknown'].includes(current.job.state)) return current.job; this.updateExecution(jobId, { ...current.execution, cancelRequested: true }); if (current.job.state === 'queued') return this.transition(jobId, 'cancelled', { now: validTime(now) }); return current.job; }
  transition(jobId: string, target: WorkspaceJobState, input: { now?: string; outputArtifacts?: ArtifactPointer[]; error?: { code: string; safeMessageZh: string } | null } = {}): WorkspaceJobV1 {
    const { job } = this.read(jobId); const allowed: Record<WorkspaceJobState, WorkspaceJobState[]> = { queued: ['cancelled', 'failed'], leased: ['running', 'queued', 'failed', 'cancelled'], running: ['succeeded', 'failed', 'cancelled', 'unknown', 'queued'], succeeded: [], failed: [], cancelled: [], unknown: [] };
    if (!allowed[job.state].includes(target)) throw new JobRepositoryError(`invalid transition ${job.state}->${target}`, 'job-transition-invalid');
    const error = target === 'failed' ? input.error ?? { code: 'JOB_FAILED', safeMessageZh: '任务执行失败。' } : null;
    return this.updateJob(jobId, { ...job, state: target, lease: null, outputArtifacts: target === 'succeeded' ? input.outputArtifacts ?? [] : [], error, updatedAt: validTime(input.now) });
  }
  requeueExpired(jobId: string, now?: string) { const current = this.read(jobId); const at = validTime(now); if (!current.job.lease || Date.parse(current.job.lease.expiresAt) > Date.parse(at)) return current.job; if (current.execution.executionKind === 'provider' && current.execution.providerIssued) return this.transition(jobId, 'unknown', { now: at }); if (current.job.attempt >= current.job.maxAttempts) return this.transition(jobId, 'failed', { now: at, error: { code: 'JOB_ATTEMPTS_EXHAUSTED', safeMessageZh: '任务已达到最大尝试次数。' } }); return this.transition(jobId, 'queued', { now: at }); }

  private updateJob(jobId: string, next: WorkspaceJobV1) { const parsed = parseWorkspaceJobV1(next); const pointer = this.readPointer(jobId); const root = this.jobRoot(jobId, pointer.draftId); const target = path.join(root, 'job.json'); if (fs.existsSync(target)) writeAtomic(path.join(root, 'job.previous.json'), JSON.parse(fs.readFileSync(target, 'utf8')), parseWorkspaceJobV1); writeAtomic(target, parsed, parseWorkspaceJobV1); return parsed; }
  private updateExecution(jobId: string, next: JobExecutionMetadataV1) { const parsed = parseJobExecutionMetadata(next); const pointer = this.readPointer(jobId); writeAtomic(path.join(this.jobRoot(jobId, pointer.draftId), 'execution.json'), parsed, parseJobExecutionMetadata); return parsed; }
  private readPointer(jobId: string) { if (!isUuid(jobId)) throw new JobRepositoryError('job id invalid', 'job-id-invalid'); return parseJobPointer(JSON.parse(fs.readFileSync(path.join(this.root, 'catalog', `${jobId}.json`), 'utf8'))); }
  private readIdempotency(key: string): { jobId: string } | null { const filename = path.join(this.root, 'idempotency', `${hashText(key)}.json`); return fs.existsSync(filename) ? parseIdempotency(JSON.parse(fs.readFileSync(filename, 'utf8'))) : null; }
  private jobRoot(jobId: string, draftId: string | null) { const parent = draftId ? path.join(this.drafts.root, draftId, 'jobs') : path.join(this.root, 'global'); const target = path.resolve(parent, jobId); const relative = path.relative(path.resolve(parent), target); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new JobRepositoryError('job path boundary rejected', 'job-path-boundary'); return target; }
}

export function parseJobExecutionMetadata(value: unknown): JobExecutionMetadataV1 { const source = value as Record<string, unknown>; const keys = ['schemaVersion', 'jobId', 'executionKind', 'providerIssued', 'cancelRequested', 'lockClaims', 'timeoutMs']; if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'workspace-job-execution-1' || !isUuid(String(source.jobId)) || !['local', 'provider'].includes(String(source.executionKind)) || typeof source.providerIssued !== 'boolean' || typeof source.cancelRequested !== 'boolean' || !Array.isArray(source.lockClaims) || !source.lockClaims.every((entry) => typeof entry === 'string' && /^[a-z0-9:._-]{3,180}$/u.test(entry)) || !Number.isSafeInteger(source.timeoutMs) || Number(source.timeoutMs) < 1) throw new JobRepositoryError('job execution schema invalid', 'job-execution-schema-invalid'); return source as JobExecutionMetadataV1; }
function parseJobPointer(value: unknown) { const source = value as Record<string, unknown>; if (!source || Object.keys(source).sort().join('\0') !== ['draftId', 'jobId', 'schemaVersion'].sort().join('\0') || source.schemaVersion !== 'workspace-job-pointer-1' || !isUuid(String(source.jobId)) || (source.draftId !== null && !isUuid(String(source.draftId)))) throw new JobRepositoryError('job pointer invalid', 'job-pointer-invalid'); return { jobId: String(source.jobId), draftId: source.draftId === null ? null : String(source.draftId) }; }
function parseIdempotency(value: unknown) { const source = value as Record<string, unknown>; if (!source || Object.keys(source).sort().join('\0') !== ['idempotencyKey', 'jobId', 'schemaVersion'].sort().join('\0') || source.schemaVersion !== 'workspace-job-idempotency-1' || !isUuid(String(source.jobId)) || parseIdempotencyKey(source.idempotencyKey) !== source.idempotencyKey) throw new JobRepositoryError('job idempotency record invalid', 'job-idempotency-record-invalid'); return { idempotencyKey: String(source.idempotencyKey), jobId: String(source.jobId) }; }
function parseIdempotencyKey(value: unknown) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._\/-]{2,255}$/u.test(value)) throw new JobRepositoryError('idempotency key invalid', 'job-idempotency-key-invalid'); return value; }
function assertLeaseOwner(job: WorkspaceJobV1, owner: string) { if (!job.lease || job.lease.owner !== parseOwner(owner)) throw new JobRepositoryError('job lease owner mismatch', 'job-lease-owner-mismatch'); }
function parseOwner(value: unknown) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._-]{2,120}$/u.test(value)) throw new JobRepositoryError('job owner invalid', 'job-owner-invalid'); return value; }
function writeAtomic(filename: string, value: unknown, parse: (value: unknown) => unknown) { const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`; const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8'); const handle = fs.openSync(temporary, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } const reloaded = JSON.parse(fs.readFileSync(temporary, 'utf8')); parse(reloaded); fs.renameSync(temporary, filename); }
function plusMs(time: string, milliseconds: number) { return new Date(Date.parse(time) + milliseconds).toISOString(); }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(time)) throw new JobRepositoryError('job time invalid', 'job-time-invalid'); return time; }
function hashText(value: string) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function isUuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function safeRoot(value: string) { const root = path.resolve(value); if (root === path.parse(root).root) throw new JobRepositoryError('job root too broad', 'job-root-invalid'); return root; }
