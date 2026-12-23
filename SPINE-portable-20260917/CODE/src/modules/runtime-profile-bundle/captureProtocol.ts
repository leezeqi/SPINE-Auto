import { stableWorkspaceId, hashBytes } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parseFrameCaptureValidationRevisionV1, parseTemplateCaptureRunReceiptV1, parseTemplateFrameCaptureRevisionV2 } from '../frame-capture/persistenceContracts.ts';
import { templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { RuntimeProfileBundleError } from './contracts.ts';
import type { TemplateCaptureInstallBatch } from './finalCompiler.ts';

type CapturePass = 'A' | 'B';
type ArtifactKind = 'alpha' | 'color' | 'slot-id';
type ActiveClaim = {
  key: string;
  leaseId: string;
  workerId: string;
  validationPass: CapturePass;
  batch: TemplateCaptureInstallBatch;
  expiresAt: string;
  uploads: Map<ArtifactKind, Uint8Array>;
};

export class TemplateCaptureHostProtocol {
  private readonly kernel: WorkspaceKernel;
  private readonly batches: Map<string, TemplateCaptureInstallBatch>;
  private readonly active = new Map<string, ActiveClaim>();
  private readonly leases = new Map<string, ActiveClaim>();
  private quarantined = 0;

  constructor(kernel: WorkspaceKernel, batches: TemplateCaptureInstallBatch[]) {
    this.kernel = kernel;
    this.batches = new Map();
    for (const batch of batches) {
      const key = batchKey(batch.templateId, batch.captureSpecHash);
      if (this.batches.has(key)) fail('CAPTURE_PROTOCOL_BATCH_DUPLICATE', key);
      this.batches.set(key, batch);
    }
  }

  claim(input: { templateId: string; captureSpecHash: string; validationPass: CapturePass; workerId: string; now: string; leaseMs?: number }) {
    const batch = this.batches.get(batchKey(input.templateId, input.captureSpecHash));
    if (!batch) fail('CAPTURE_PROTOCOL_BATCH_UNKNOWN', `${input.templateId}:${input.captureSpecHash}`);
    if (!input.workerId || !Number.isFinite(Date.parse(input.now))) fail('CAPTURE_PROTOCOL_CLAIM_INVALID', input.workerId);
    const run = input.validationPass === 'A' ? batch.runA : batch.runB;
    const aggregateScopeId = templateProductionProfileScopeId(batch.templateId);
    const currentReceipt = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateCaptureRunReceipt', entityId: run.receipt.receiptId, scopeId: aggregateScopeId });
    if (currentReceipt) {
      if (parseTemplateCaptureRunReceiptV1(currentReceipt.payload).revision !== run.receipt.revision) fail('CAPTURE_PROTOCOL_CURRENT_STALE', run.receipt.receiptId);
      return { status: 'already-completed' as const, attemptId: run.capture.attemptId, receiptRevision: run.receipt.revision, workspaceCommits: 0 as const };
    }
    const key = claimKey(batch, input.validationPass);
    const previous = this.active.get(key);
    if (previous && Date.parse(previous.expiresAt) > Date.parse(input.now)) fail('CAPTURE_PROTOCOL_LEASE_BUSY', key);
    if (previous) this.remove(previous);
    const leaseMs = input.leaseMs ?? 60_000;
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 10 * 60_000) fail('CAPTURE_PROTOCOL_CLAIM_INVALID', String(leaseMs));
    const leaseId = stableWorkspaceId('capture-lease', [batch.templateId, batch.captureSpecHash, input.validationPass, input.workerId, input.now, run.capture.attemptId]);
    const claim: ActiveClaim = { key, leaseId, workerId: input.workerId, validationPass: input.validationPass, batch, expiresAt: new Date(Date.parse(input.now) + leaseMs).toISOString(), uploads: new Map() };
    this.active.set(key, claim);
    this.leases.set(leaseId, claim);
    return { status: 'claimed' as const, leaseId, attemptId: run.capture.attemptId, expiresAt: claim.expiresAt, requiredArtifacts: ['alpha','color','slot-id'] as const };
  }

  upload(input: { leaseId: string; artifactKind: ArtifactKind; bytes: Uint8Array; sha256: string; now: string }) {
    const claim = this.requireActive(input.leaseId, input.now);
    const run = claim.validationPass === 'A' ? claim.batch.runA : claim.batch.runB;
    const ref = input.artifactKind === 'alpha' ? run.capture.artifacts.alpha : input.artifactKind === 'color' ? run.capture.artifacts.color : run.capture.artifacts.slotId;
    const bytes = Buffer.from(input.bytes);
    if (!ref || input.sha256 !== ref.sha256 || hashBytes(bytes) !== ref.sha256 || bytes.byteLength !== ref.byteLength) fail('CAPTURE_PROTOCOL_ARTIFACT_HASH_MISMATCH', input.artifactKind);
    const previous = claim.uploads.get(input.artifactKind);
    if (previous && !Buffer.from(previous).equals(bytes)) fail('CAPTURE_PROTOCOL_UPLOAD_CONFLICT', input.artifactKind);
    claim.uploads.set(input.artifactKind, bytes);
    return { status: 'uploaded' as const, artifactKind: input.artifactKind, sha256: ref.sha256, byteLength: ref.byteLength };
  }

  complete(input: { leaseId: string; now: string }) {
    const claim = this.leases.get(input.leaseId);
    if (!claim) fail('CAPTURE_PROTOCOL_LEASE_UNKNOWN', input.leaseId);
    if (Date.parse(claim.expiresAt) <= Date.parse(input.now)) {
      this.quarantined += 1;
      this.remove(claim);
      return { status: 'quarantined-late' as const, workspaceCommits: 0 as const, reason: 'lease-expired' as const };
    }
    if (claim.uploads.size !== 3) fail('CAPTURE_PROTOCOL_UPLOAD_INCOMPLETE', `${claim.uploads.size}/3`);
    const batch = claim.batch;
    const run = claim.validationPass === 'A' ? batch.runA : batch.runB;
    const aggregateScopeId = templateProductionProfileScopeId(batch.templateId);
    const artifacts = [...claim.uploads.values()].map((bytes) => ({ bytes, mediaType: 'image/png' }));
    if (claim.validationPass === 'B') {
      const currentA = readCurrentRoleProductionRecord(this.kernel, { entityType: 'TemplateFrameCaptureRevision', entityId: batch.runA.capture.captureRevisionId, scopeId: aggregateScopeId });
      if (!currentA || parseTemplateFrameCaptureRevisionV2(currentA.payload).revision !== batch.runA.capture.revision) fail('CAPTURE_PROTOCOL_RUN_A_REQUIRED', batch.captureSpecHash);
    }
    const records = claim.validationPass === 'A'
      ? [
        { entityType: 'TemplateFrameCaptureRevision' as const, entityId: run.capture.captureRevisionId, payload: run.capture },
        { entityType: 'TemplateCaptureRunReceipt' as const, entityId: run.receipt.receiptId, payload: run.receipt },
      ]
      : [
        { entityType: 'TemplateFrameCaptureRevision' as const, entityId: run.capture.captureRevisionId, payload: run.capture },
        { entityType: 'TemplateCaptureRunReceipt' as const, entityId: run.receipt.receiptId, payload: run.receipt },
        { entityType: 'FrameCaptureValidationRevision' as const, entityId: batch.runB.validation.validationId, payload: batch.runB.validation },
      ];
    const result = commitRoleProductionRecords(this.kernel, {
      commandId: `capture-${claim.validationPass.toLowerCase()}-${run.capture.revision.slice('sha256-'.length)}`,
      scopeId: aggregateScopeId,
      records,
      artifacts,
      now: input.now,
    });
    this.remove(claim);
    return { status: 'completed' as const, workspaceCommits: result.actualCounts.workspaceCommits, receiptRevision: run.receipt.revision };
  }

  status() { return { activeClaims: this.active.size, quarantinedLateResults: this.quarantined, realOrExternalProviderRequests: 0 as const }; }

  verifyCurrent(batch: TemplateCaptureInstallBatch) {
    const scopeId = templateProductionProfileScopeId(batch.templateId);
    const validation = readCurrentRoleProductionRecord(this.kernel, { entityType: 'FrameCaptureValidationRevision', entityId: batch.runB.validation.validationId, scopeId });
    return Boolean(validation && parseFrameCaptureValidationRevisionV1(validation.payload).revision === batch.runB.validation.revision);
  }

  private requireActive(leaseId: string, now: string) {
    const claim = this.leases.get(leaseId);
    if (!claim) fail('CAPTURE_PROTOCOL_LEASE_UNKNOWN', leaseId);
    if (!Number.isFinite(Date.parse(now)) || Date.parse(claim.expiresAt) <= Date.parse(now)) fail('CAPTURE_PROTOCOL_LEASE_EXPIRED', leaseId);
    return claim;
  }

  private remove(claim: ActiveClaim) {
    this.active.delete(claim.key);
    this.leases.delete(claim.leaseId);
  }
}

function batchKey(templateId: string, captureSpecHash: string) { return `${templateId}\0${captureSpecHash}`; }
function claimKey(batch: TemplateCaptureInstallBatch, validationPass: CapturePass) { return `${batchKey(batch.templateId, batch.captureSpecHash)}\0${validationPass}`; }
function fail(code: string, detail: string): never { throw new RuntimeProfileBundleError(code, detail); }
