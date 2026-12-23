import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseFrameCaptureValidationRevisionV1 } from '../frame-capture/persistenceContracts.ts';
import { templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { TemplateCaptureHostProtocol } from './captureProtocol.ts';
import { RuntimeProfileBundleError } from './contracts.ts';
import type { CompiledFinalRuntimeProfileBundle } from './finalCompiler.ts';

export function installTemplateCaptureBatches(kernel: WorkspaceKernel, compiled: CompiledFinalRuntimeProfileBundle) {
  const batches = [...compiled.captureBatches].sort((left, right) => compareUnicodeCodePoints(`${left.templateId}\0${left.captureSpecHash}`, `${right.templateId}\0${right.captureSpecHash}`));
  const protocol = new TemplateCaptureHostProtocol(kernel, batches);
  let workspaceCommits = 0;
  let replayedFrames = 0;
  for (const [batchIndex, batch] of batches.entries()) {
    const aggregateScopeId = templateProductionProfileScopeId(batch.templateId);
    validateBatchArtifacts(batch);
    const currentValidation = readCurrentRoleProductionRecord(kernel, { entityType: 'FrameCaptureValidationRevision', entityId: batch.runB.validation.validationId, scopeId: aggregateScopeId });
    if (currentValidation) {
      const validation = parseFrameCaptureValidationRevisionV1(currentValidation.payload);
      if (validation.revision !== batch.runB.validation.revision) fail('BUNDLE_CAPTURE_VALIDATION_STALE', `${batch.templateId}:${batch.captureSpecHash}`);
      replayedFrames += 1;
      continue;
    }
    for (const [passIndex, validationPass] of ['A','B'].entries()) {
      const now = commitTime(batchIndex * 2 + passIndex);
      const claim = protocol.claim({ templateId: batch.templateId, captureSpecHash: batch.captureSpecHash, validationPass: validationPass as 'A' | 'B', workerId: 'template-finalization-worker', now });
      if (claim.status === 'already-completed') continue;
      const run = validationPass === 'A' ? batch.runA : batch.runB;
      const sourceByHash = new Map(batch.artifacts.map((entry) => [hashBytes(entry.bytes), entry.bytes]));
      for (const [artifactKind, ref] of [['alpha',run.capture.artifacts.alpha],['color',run.capture.artifacts.color],['slot-id',run.capture.artifacts.slotId]] as const) {
        if (!ref) fail('BUNDLE_CAPTURE_ARTIFACT_SET_INVALID', batch.captureSpecHash);
        const bytes = sourceByHash.get(ref.sha256);
        if (!bytes) fail('BUNDLE_CAPTURE_ARTIFACT_DRIFT', ref.sha256);
        protocol.upload({ leaseId: claim.leaseId, artifactKind, bytes, sha256: ref.sha256, now });
      }
      const completed = protocol.complete({ leaseId: claim.leaseId, now });
      if (completed.status !== 'completed') fail('CAPTURE_PROTOCOL_UNEXPECTED_QUARANTINE', batch.captureSpecHash);
      workspaceCommits += completed.workspaceCommits;
    }
  }
  return { frames: batches.length, workspaceCommits, replayedFrames, realOrExternalProviderRequests: 0 as const };
}

function commitTime(offsetSeconds: number): string {
  return new Date(Date.parse('2026-08-30T09:00:00.000Z') + offsetSeconds * 1_000).toISOString();
}

function validateBatchArtifacts(batch: CompiledFinalRuntimeProfileBundle['captureBatches'][number]) {
  const refs = [batch.runA.capture.artifacts.alpha, batch.runA.capture.artifacts.color, batch.runA.capture.artifacts.slotId];
  if (refs.some((entry) => !entry) || batch.artifacts.length !== 3) fail('BUNDLE_CAPTURE_ARTIFACT_SET_INVALID', batch.captureSpecHash);
  const bytesByHash = new Map(batch.artifacts.map((entry) => [hashBytes(entry.bytes), entry]));
  for (const ref of refs) {
    if (!ref) continue;
    const artifact = bytesByHash.get(ref.sha256);
    if (!artifact || artifact.mediaType !== ref.mediaType || artifact.bytes.byteLength !== ref.byteLength) fail('BUNDLE_CAPTURE_ARTIFACT_DRIFT', ref.sha256);
  }
}

function fail(code: string, detail: string): never {
  throw new RuntimeProfileBundleError(code, detail);
}
