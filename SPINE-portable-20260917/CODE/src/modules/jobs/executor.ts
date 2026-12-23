import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import type { ArtifactPointer } from '../contracts/domain.ts';
import { JobLockManager, type JobLockV1 } from './locks.ts';
import { RotatingJobLogger } from './logger.ts';
import { JobRepository, JobRepositoryError } from './repository.ts';

export const JOB_EXECUTION_LIMITS = { heartbeatIntervalMs: 5_000, localLeaseMs: 30_000, psdTimeoutMs: 120_000, previewExportTimeoutMs: 120_000, providerConnectTimeoutMs: 15_000, providerTotalTimeoutMs: 600_000, localMaxAttempts: 3, providerRetriesAfterIssued: 0 } as const;
export type JobHandlerContext = { signal: AbortSignal; heartbeat: (now?: string) => void; markProviderIssued: () => void; isCancellationRequested: () => boolean };

export class JobExecutor {
  readonly repository: JobRepository; readonly locks: JobLockManager; readonly logger: RotatingJobLogger;
  constructor(repository: JobRepository, locks: JobLockManager, logger: RotatingJobLogger) { this.repository = repository; this.locks = locks; this.logger = logger; }
  async execute(jobId: string, owner: string, handler: (context: JobHandlerContext) => Promise<{ outputArtifacts?: ArtifactPointer[] }>, nowValue?: string) {
    const initial = this.repository.read(jobId); const now = nowValue ?? new Date().toISOString();
    const acquired = this.locks.acquire({ claims: initial.execution.lockClaims, needsPsdSlot: initial.job.jobType === 'template-index', needsProviderSlot: initial.execution.executionKind === 'provider', owner, jobId, now });
    let simulatedCrash = false;
    try {
      let job = this.repository.lease(jobId, owner, now); if (job.state === 'failed') return job;
      job = this.repository.start(jobId, owner, now); this.log(job);
      const abort = new AbortController(); let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { reject(new JobRepositoryError('job timed out', 'job-timeout')); abort.abort(); }, initial.execution.timeoutMs); });
      const context: JobHandlerContext = { signal: abort.signal, heartbeat: (at) => { this.repository.heartbeat(jobId, owner, at); this.locks.renew(acquired, owner, at); }, markProviderIssued: () => { this.repository.markProviderIssued(jobId); }, isCancellationRequested: () => this.repository.read(jobId).execution.cancelRequested };
      try {
        const result = await Promise.race([handler(context), timeout]); clearTimeout(timer);
        const current = this.repository.read(jobId);
        job = current.execution.cancelRequested ? this.repository.transition(jobId, 'cancelled') : this.repository.transition(jobId, 'succeeded', { outputArtifacts: result?.outputArtifacts ?? [] });
      } catch (error) {
        clearTimeout(timer);
        if (error?.code === 'job-simulated-process-crash') { simulatedCrash = true; throw error; }
        const current = this.repository.read(jobId);
        if (current.execution.cancelRequested) job = this.repository.transition(jobId, 'cancelled');
        else if (current.execution.executionKind === 'provider' && current.execution.providerIssued && error?.providerOutcomeKnown !== true) job = this.repository.transition(jobId, 'unknown');
        else job = this.repository.transition(jobId, 'failed', { error: { code: error?.code === 'job-timeout' ? 'JOB_TIMEOUT' : 'JOB_HANDLER_FAILED', safeMessageZh: error?.code === 'job-timeout' ? '任务执行超时。' : '任务执行失败。' } });
      }
      this.log(job); return job;
    } finally { if (!simulatedCrash) this.locks.release(acquired, owner); }
  }
  private log(job) { this.logger.write({ jobId: job.jobId, draftId: job.draftId, componentId: job.componentId, state: job.state, errorCode: job.error?.code ?? null, at: job.updatedAt }); }
}

export function recoverWorkspaceJobs(input: { repository: JobRepository; locks: JobLockManager; now?: string; processExists?: (pid: number) => boolean }) {
  const now = input.now ?? new Date().toISOString(); const recovered = [];
  const draftCount = input.repository.drafts.listDrafts().length;
  for (const entry of input.repository.list()) {
    if (!entry.job.lease || Date.parse(entry.job.lease.expiresAt) > Date.parse(now)) continue;
    const next = input.repository.requeueExpired(entry.job.jobId, now); recovered.push({ jobId: next.jobId, state: next.state, attempt: next.attempt });
  }
  const lockRecovery = input.locks.recoverExpired(now, input.processExists);
  const report = { schemaVersion: 'workspace-job-recovery-report-1', reportId: randomUUID(), recoveredAt: now, validatedDrafts: draftCount, recoveredJobs: recovered, removedLocks: lockRecovery.removed, retainedLockCount: lockRecovery.retained.length };
  const filename = path.join(input.repository.root, 'recovery', `${report.reportId}.json`); const temporary = `${filename}.tmp`; fs.writeFileSync(temporary, `${canonicalJson(report)}\n`, { flag: 'wx' }); fs.renameSync(temporary, filename);
  return report;
}
