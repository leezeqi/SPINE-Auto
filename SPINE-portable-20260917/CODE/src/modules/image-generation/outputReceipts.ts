import { canonicalJson } from '../contracts/canonical.ts';
import { assertSafeReceivedImageBytes } from './outputSafety.ts';
import type { ArtifactPointer } from '../contracts/domain.ts';
import { verifyNormalizedImport, type SupportedImportMediaType } from '../image-processing/normalizeImport.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { assertNoCredentialMaterial, hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { imageError, parseImageOutputReceipt, parseImageTaskResult, withImageRevision, type ImageExecutionRequest, type ImageOutputReceipt, type ImageTaskResult } from './contracts.ts';

export type ReceivedImageOutput = { outputIndex: number; bytes: Uint8Array; mediaType: SupportedImportMediaType | 'application/octet-stream'; inspectionPngBytes?: Uint8Array; errorCode?: string | null };
export type ReceiptedImageAdapterOutput = { bytes: Uint8Array; mediaType: SupportedImportMediaType; additionalOutputs?: Array<{ bytes: Uint8Array; mediaType: SupportedImportMediaType | 'application/octet-stream'; inspectionPngBytes?: Uint8Array; outputIndex?: number; errorCode?: string | null }>; receivedOutputs?: ReceivedImageOutput[]; adapterId: string; remoteRequestId: string | null; sanitizedResponseBytes: Uint8Array | null; inspectionPngBytes?: Uint8Array };

export function persistReceivedImageOutput(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; taskRunId: string; attemptId: string; candidate: ReceivedImageOutput; now?: string }): ImageOutputReceipt {
  if (!Number.isSafeInteger(input.candidate.outputIndex) || input.candidate.outputIndex < 0 || !(input.candidate.bytes instanceof Uint8Array) || input.candidate.bytes.byteLength < 1) throw imageError('IMAGE_OUTPUT_ORDINAL_INVALID');
  return commitReceivedReceipt(kernel, { request: input.request, resultId: resultIdFor(input.taskRunId, input.attemptId), taskRunId: input.taskRunId, attemptId: input.attemptId, candidate: input.candidate, receivedAt: validTime(input.now) });
}

export function persistReceiptedImageResult(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; taskRunId: string; attemptId: string; output: ReceiptedImageAdapterOutput; now?: string; crashAfterReceiptIndex?: number }): ImageTaskResult {
  const request = input.request;
  const resultId = `image-result-${workspaceHash([input.taskRunId, input.attemptId]).slice(7, 47)}`;
  const receivedAt = validTime(input.now);
  const candidates = receivedOutputs(input.output);
  const receipts: ImageOutputReceipt[] = [];
  for (const [index, candidate] of candidates.entries()) { receipts.push(commitReceipt(kernel, { request, resultId, taskRunId: input.taskRunId, attemptId: input.attemptId, candidate, receivedAt, derived: request.source === 'local-import' && candidate.outputIndex > 0, parentRevision: request.source === 'local-import' && candidate.outputIndex > 0 ? receipts[0]?.receiptRevision ?? null : null })); if (input.crashAfterReceiptIndex === index) throw Object.assign(imageError('IMAGE_RECEIPT_SIMULATED_CRASH'), { receiptsPersisted: true, outcomeKnown: true }); }
  const decoded = receipts.filter((entry) => entry.state === 'decoded');
  const primary = decoded[0] ?? null;
  const additional = decoded.slice(1);
  const responseBytes = input.output.sanitizedResponseBytes === null ? null : safeResponse(input.output.sanitizedResponseBytes);
  const responseArtifact = responseBytes ? artifact(responseBytes, 'application/json') : null;
  const core = {
    schemaVersion: 'image-task-result-2' as const, resultId, draftId: request.draftId, planRevision: request.planRevision, taskId: request.taskId,
    taskRunId: input.taskRunId, attemptId: input.attemptId, requestRevision: request.requestRevision, status: primary ? 'succeeded' as const : 'failed' as const,
    source: request.source, rawArtifact: primary?.rawArtifact ?? null, additionalRawArtifacts: additional.map((entry) => entry.rawArtifact), responseArtifact,
    responseMetadata: { adapterId: input.output.adapterId, remoteRequestId: input.output.remoteRequestId, providerAdapterIssued: request.source === 'provider' },
    technical: primary ? { signatureValid: true, decoded: true, width: primary.width, height: primary.height, pixelHash: primary.pixelHash } : { signatureValid: false, decoded: false, width: null, height: null, pixelHash: null },
    errorCode: primary ? null : 'IMAGE_OUTPUTS_INVALID', receivedAt,
    outputReceiptRefs: receipts.map((entry) => ({ outputIndex: entry.outputIndex, receiptRevision: entry.receiptRevision, state: entry.state })), primaryOutputIndex: primary?.outputIndex ?? null,
  };
  const result = parseImageTaskResult(withImageRevision(core, 'resultRevision'));
  const artifacts = [responseBytes ? { bytes: responseBytes, mediaType: 'application/json' } : null].filter((entry): entry is { bytes: Uint8Array; mediaType: string } => Boolean(entry));
  commitResultIfChanged(kernel, result, artifacts);
  return result;
}

export function recoverReceiptedImageResult(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; taskRunId: string; attemptId: string }): ImageTaskResult | null {
  const resultId = resultIdFor(input.taskRunId, input.attemptId);
  const snapshot = kernel.read('production', roleProductionAggregateId('production', input.request.draftId));
  let receipts = (snapshot.index?.currentRecordHeads ?? []).filter((ref) => ref.entityType === 'ImageOutputReceipt').map((ref) => parseImageOutputReceipt(kernel.readRecord(ref).payload)).filter((receipt) => receipt.resultId === resultId && receipt.taskRunId === input.taskRunId && receipt.attemptId === input.attemptId).sort((left, right) => left.outputIndex - right.outputIndex);
  if (!receipts.length) return null;
  receipts = receipts.map((receipt) => receipt.state !== 'received' ? receipt : commitReceipt(kernel, { request: input.request, resultId, taskRunId: input.taskRunId, attemptId: input.attemptId, candidate: { outputIndex: receipt.outputIndex, bytes: kernel.readPinnedArtifact(receipt.rawArtifact), mediaType: receipt.declaredMediaType }, receivedAt: receipt.receivedAt, derived: receipt.role === 'derived-normalized', parentRevision: receipt.receiptRevision }));
  const decoded = receipts.filter((entry) => entry.state === 'decoded'), primary = decoded[0] ?? null;
  const core = { schemaVersion: 'image-task-result-2' as const, resultId, draftId: input.request.draftId, planRevision: input.request.planRevision, taskId: input.request.taskId, taskRunId: input.taskRunId, attemptId: input.attemptId, requestRevision: input.request.requestRevision, status: primary ? 'succeeded' as const : 'failed' as const, source: input.request.source, rawArtifact: primary?.rawArtifact ?? null, additionalRawArtifacts: decoded.slice(1).map((entry) => entry.rawArtifact), responseArtifact: null, responseMetadata: { adapterId: 'receipt-recovery-v1', remoteRequestId: null, providerAdapterIssued: input.request.source === 'provider' }, technical: primary ? { signatureValid: true, decoded: true, width: primary.width, height: primary.height, pixelHash: primary.pixelHash } : { signatureValid: false, decoded: false, width: null, height: null, pixelHash: null }, errorCode: primary ? null : 'IMAGE_OUTPUTS_INVALID', receivedAt: receipts.map((entry) => entry.receivedAt).sort().at(-1)!, outputReceiptRefs: receipts.map((entry) => ({ outputIndex: entry.outputIndex, receiptRevision: entry.receiptRevision, state: entry.state })), primaryOutputIndex: primary?.outputIndex ?? null };
  const result = parseImageTaskResult(withImageRevision(core, 'resultRevision')); commitResultIfChanged(kernel, result, []); return result;
}

export function persistFailureReceipts(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; taskRunId: string; attemptId: string; error: unknown; status: 'failed' | 'unknown'; errorCode: string; providerIssued: boolean; now?: string }): ImageTaskResult {
  const recovered = recoverReceiptedImageResult(kernel, input);
  if (recovered) return recovered;
  const evidence = input.error && typeof input.error === 'object' ? (input.error as { failureEvidence?: { candidateArtifacts?: Array<{ ordinal: number; bytes: Uint8Array; mediaType: 'application/octet-stream' }>; sanitizedResponseBytes?: Uint8Array } }).failureEvidence : null;
  if (evidence?.candidateArtifacts?.length) {
    const output: ReceiptedImageAdapterOutput = { bytes: new Uint8Array([0]), mediaType: 'image/png', receivedOutputs: evidence.candidateArtifacts.map((entry) => ({ outputIndex: entry.ordinal, bytes: entry.bytes, mediaType: entry.mediaType, errorCode: 'IMAGE_OUTPUT_DECODE_INVALID' })), adapterId: input.request.source === 'provider' ? 'dmxapi-host-adapter' : 'local-image-adapter', remoteRequestId: typeof (input.error as { remoteRequestId?: unknown })?.remoteRequestId === 'string' ? String((input.error as { remoteRequestId: string }).remoteRequestId) : null, sanitizedResponseBytes: evidence.sanitizedResponseBytes ?? null };
    return persistReceiptedImageResult(kernel, { request: input.request, taskRunId: input.taskRunId, attemptId: input.attemptId, output, now: input.now });
  }
  const core = { schemaVersion: 'image-task-result-2' as const, resultId: `image-result-${workspaceHash([input.taskRunId, input.attemptId]).slice(7, 47)}`, draftId: input.request.draftId, planRevision: input.request.planRevision, taskId: input.request.taskId, taskRunId: input.taskRunId, attemptId: input.attemptId, requestRevision: input.request.requestRevision, status: input.status, source: input.request.source, rawArtifact: null, additionalRawArtifacts: [], responseArtifact: null, responseMetadata: { adapterId: input.request.source === 'provider' ? 'host-provider-adapter' : 'local-image-adapter', remoteRequestId: null, providerAdapterIssued: input.providerIssued }, technical: { signatureValid: false, decoded: false, width: null, height: null, pixelHash: null }, errorCode: safeCode(input.errorCode), receivedAt: validTime(input.now), outputReceiptRefs: [], primaryOutputIndex: null };
  const result = parseImageTaskResult(withImageRevision(core, 'resultRevision')); commitResultIfChanged(kernel, result, []); return result;
}

function commitReceivedReceipt(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; resultId: string; taskRunId: string; attemptId: string; candidate: ReceivedImageOutput; receivedAt: string }): ImageOutputReceipt {
  assertSafeReceivedImageBytes(input.candidate.bytes);
  const rawArtifact = artifact(input.candidate.bytes, input.candidate.mediaType);
  const receiptId = `image-output-${workspaceHash([input.resultId, input.candidate.outputIndex]).slice(7, 47)}`;
  const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ImageOutputReceipt', entityId: receiptId, scopeId: input.request.draftId });
  const previous = current ? parseImageOutputReceipt(current.payload) : null;
  if (previous?.rawSha256 === rawArtifact.sha256) return previous;
  const core = { schemaVersion: 'image-output-receipt-1' as const, receiptId, resultId: input.resultId, projectId: input.request.draftId, draftId: input.request.draftId, planRevision: input.request.planRevision, taskId: input.request.taskId, taskRunId: input.taskRunId, attemptId: input.attemptId, requestRevision: input.request.requestRevision, outputIndex: input.candidate.outputIndex, role: input.request.source === 'local-import' ? 'imported-image' as const : 'generated-image' as const, parentRevision: previous?.receiptRevision ?? null, state: 'received' as const, rawArtifact, normalizedArtifact: null, declaredMediaType: input.candidate.mediaType, detectedMediaType: null, width: null, height: null, rawSha256: rawArtifact.sha256, normalizedSha256: null, pixelHash: null, decoderVersion: null, errorCode: null, receivedAt: input.receivedAt, quarantined: previous?.quarantined === true || Boolean(previous) };
  const receipt = parseImageOutputReceipt({ ...core, receiptRevision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, { commandId: `image-output-received-${receipt.receiptRevision.slice(7, 39)}`, entityType: 'ImageOutputReceipt', entityId: receipt.receiptId, scopeId: input.request.draftId, payload: receipt, artifacts: [{ bytes: input.candidate.bytes, mediaType: input.candidate.mediaType }], now: input.receivedAt });
  return receipt;
}

function commitReceipt(kernel: WorkspaceKernel, input: { request: ImageExecutionRequest; resultId: string; taskRunId: string; attemptId: string; candidate: ReceivedImageOutput; receivedAt: string; derived: boolean; parentRevision: string | null }): ImageOutputReceipt {
  assertSafeReceivedImageBytes(input.candidate.bytes);
  if (input.candidate.inspectionPngBytes) assertSafeReceivedImageBytes(input.candidate.inspectionPngBytes);
  const rawArtifact = artifact(input.candidate.bytes, input.candidate.mediaType);
  let state: ImageOutputReceipt['state'] = 'decoded', detectedMediaType: ImageOutputReceipt['detectedMediaType'] = input.candidate.mediaType === 'application/octet-stream' ? null : input.candidate.mediaType;
  let width: number | null = null, height: number | null = null, pixelHash: string | null = null, errorCode: string | null = null, normalizedArtifact: ArtifactPointer | null = null;
  try {
    const inspected = inspect(input.candidate); width = inspected.width; height = inspected.height; pixelHash = inspected.pixelHash;
    if (input.candidate.inspectionPngBytes) normalizedArtifact = artifact(input.candidate.inspectionPngBytes, 'image/png');
  } catch {
    state = 'decode-failed'; detectedMediaType = null; errorCode = safeCode(input.candidate.errorCode ?? 'IMAGE_OUTPUT_DECODE_INVALID');
  }
  const receiptId = `image-output-${workspaceHash([input.resultId, input.candidate.outputIndex]).slice(7, 47)}`;
  const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ImageOutputReceipt', entityId: receiptId, scopeId: input.request.draftId });
  const previous = current ? parseImageOutputReceipt(current.payload) : null;
  if (previous && previous.rawSha256 === rawArtifact.sha256 && previous.state === state && previous.normalizedSha256 === (normalizedArtifact?.sha256 ?? null)) return previous;
  const parentRevision = previous?.receiptRevision ?? input.parentRevision;
  const conflict = Boolean(previous && previous.rawSha256 !== rawArtifact.sha256);
  const core = { schemaVersion: 'image-output-receipt-1' as const, receiptId, resultId: input.resultId, projectId: input.request.draftId, draftId: input.request.draftId, planRevision: input.request.planRevision, taskId: input.request.taskId, taskRunId: input.taskRunId, attemptId: input.attemptId, requestRevision: input.request.requestRevision, outputIndex: input.candidate.outputIndex, role: input.derived ? 'derived-normalized' as const : input.request.source === 'local-import' ? 'imported-image' as const : 'generated-image' as const, parentRevision, state, rawArtifact, normalizedArtifact, declaredMediaType: input.candidate.mediaType, detectedMediaType, width, height, rawSha256: rawArtifact.sha256, normalizedSha256: normalizedArtifact?.sha256 ?? null, pixelHash, decoderVersion: 'strict-image-receipt-1', errorCode, receivedAt: input.receivedAt, quarantined: previous?.quarantined === true || conflict || state === 'decode-failed' };
  const receipt = parseImageOutputReceipt({ ...core, receiptRevision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, { commandId: `image-output-${receipt.receiptRevision.slice(7, 39)}`, entityType: 'ImageOutputReceipt', entityId: receipt.receiptId, scopeId: input.request.draftId, payload: receipt, artifacts: [{ bytes: input.candidate.bytes, mediaType: input.candidate.mediaType }, ...(input.candidate.inspectionPngBytes ? [{ bytes: input.candidate.inspectionPngBytes, mediaType: 'image/png' }] : [])], now: input.receivedAt });
  return receipt;
}
function commitResultIfChanged(kernel: WorkspaceKernel, result: ImageTaskResult, artifacts: Array<{ bytes: Uint8Array; mediaType: string }>) { const current = readCurrentRoleProductionRecord(kernel, { entityType: 'ImageTaskResult', entityId: result.resultId, scopeId: result.draftId }); if (current && canonicalJson(current.payload) === canonicalJson(result)) return; commitRoleProductionRecord(kernel, { commandId: `image-result-${result.resultRevision.slice(7, 39)}`, entityType: 'ImageTaskResult', entityId: result.resultId, scopeId: result.draftId, payload: result, artifacts }); }
function receivedOutputs(output: ReceiptedImageAdapterOutput): ReceivedImageOutput[] { const values = output.receivedOutputs ?? [{ outputIndex: 0, bytes: output.bytes, mediaType: output.mediaType, inspectionPngBytes: output.inspectionPngBytes }, ...(output.additionalOutputs ?? []).map((entry, index) => ({ outputIndex: entry.outputIndex ?? index + 1, bytes: entry.bytes, mediaType: entry.mediaType, inspectionPngBytes: entry.inspectionPngBytes, errorCode: entry.errorCode }))]; if (!values.length || values.some((entry) => !Number.isSafeInteger(entry.outputIndex) || entry.outputIndex < 0) || new Set(values.map((entry) => entry.outputIndex)).size !== values.length) throw imageError('IMAGE_OUTPUT_ORDINAL_INVALID'); return [...values].sort((a, b) => a.outputIndex - b.outputIndex); }
function inspect(output: ReceivedImageOutput) { if (output.mediaType === 'image/png') return inspectPng(output.inspectionPngBytes ?? output.bytes); if (output.mediaType === 'application/octet-stream' || !output.inspectionPngBytes) throw imageError('IMAGE_OUTPUT_DECODE_INVALID'); const verified = verifyNormalizedImport(output.bytes, output.mediaType, output.inspectionPngBytes); return inspectPng(verified.pngBytes); }
function inspectPng(bytes: Uint8Array) { const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true }); return { width: decoded.width, height: decoded.height, pixelHash: decoded.rgbaHash }; }
function artifact(bytes: Uint8Array, mediaType: string): ArtifactPointer { const sha256 = hashBytes(bytes); return { artifactRef: `cas:${sha256}`, sha256, mediaType, byteLength: bytes.byteLength }; }
function safeResponse(bytes: Uint8Array) { if (bytes.byteLength < 1 || bytes.byteLength > 2 * 1024 * 1024) throw imageError('IMAGE_RESPONSE_SIZE_INVALID'); let value: unknown; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw imageError('IMAGE_RESPONSE_JSON_INVALID'); } assertNoCredentialMaterial(value); return new TextEncoder().encode(`${canonicalJson(value)}\n`); }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw imageError('IMAGE_TIME_INVALID'); return new Date(time).toISOString(); }
function safeCode(value: string) { return /^[A-Z][A-Z0-9_]{2,120}$/u.test(value) ? value : 'IMAGE_ADAPTER_FAILED'; }
function resultIdFor(taskRunId: string, attemptId: string) { return `image-result-${workspaceHash([taskRunId, attemptId]).slice(7, 47)}`; }
