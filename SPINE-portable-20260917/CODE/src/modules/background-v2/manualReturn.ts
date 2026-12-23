// F12 dual-path return: a protection-only mask update, or a baked-RGBA new branch.
// F12_RETURN_POLICIES in uiContract.ts is the contract; this module only implements it.
import type { BackgroundDocumentV2, MaskRef, Snapshot } from './documentTypes.ts';
import type { InputClassification } from './inputClassification.ts';
import { CLEANUP_OVERRIDE_KEYS } from './cleanupCompiler.ts';
import { F12_RETURN_POLICIES } from './uiContract.ts';
import { canonicalInput, inputHash } from './planCompiler.ts';
import { hashBytes, hashRgba } from './snapshots.ts';
import * as v from './validationPrimitives.ts';

export type ManualReturnPath = 'protection' | 'baked';
export type ManualReturnProtection = {
  path: 'protection'; documentId: string; sourceSnapshotId: string; coordinateFrameId: string; expectedRevision: number;
  /** Weighted protection coverage over the bound source snapshot, 0–255 per pixel. */
  coverage: Uint8Array; width: number; height: number;
};
export type ManualReturnBaked = {
  path: 'baked'; documentId: string; parentVersionId: string | null; sourceSnapshotId: string; coordinateFrameId: string;
  expectedRevision: number; newSnapshotId: string; rgba: Uint8ClampedArray; width: number; height: number;
};
export type ManualReturnPayload = ManualReturnProtection | ManualReturnBaked;
/** Everything the F12 editor needs to reopen the persisted working draft. */
export type ManualReturnBase = {
  documentId: string; sourceSnapshotId: string; coordinateFrameId: string; revision: number;
  width: number; height: number; rgba: Uint8ClampedArray; protection: Uint8Array | null;
};
export type ManualReturnResult = { path: 'protection' } | { path: 'baked'; documentId: string; imageId: string };

const equalBytes = (a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) => {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false;
  return true;
};

/** RGBA unchanged only establishes a protection scope; any pixel change must return as a baked branch. */
export function classifyManualReturn(before: Uint8Array | Uint8ClampedArray, after: Uint8Array | Uint8ClampedArray): ManualReturnPath {
  return equalBytes(before, after) ? 'protection' : 'baked';
}

export function returnRequirementFields(payload: ManualReturnPayload, refs: { mask?: MaskRef; rgbaSha256?: string }): Record<string, unknown> {
  const shared = { documentId: payload.documentId, sourceSnapshotId: payload.sourceSnapshotId, coordinateFrameId: payload.coordinateFrameId, expectedRevision: payload.expectedRevision };
  return payload.path === 'protection'
    ? { ...shared, maskRef: refs.mask?.sha256 }
    : { ...shared, parentVersionId: payload.parentVersionId, rgbaRef: refs.rgbaSha256, newSnapshotId: payload.newSnapshotId };
}

/**
 * The policy's own `requires` list decides which fields a return payload must carry. An explicit
 * null is a legal value (the parent's current state is frozen in the same transaction); a missing
 * field is not.
 */
export function assertReturnRequirements(path: ManualReturnPath, fields: Record<string, unknown>): void {
  for (const name of F12_RETURN_POLICIES[path].requires) {
    const value = fields[name];
    if (value === undefined || value === '') v.invalid('BG_RETURN_MISSING_FIELD', `manualReturn.${path}.${name}`);
  }
}

export async function manualProtectionMaskRef(sourceSnapshotId: string, width: number, height: number, coverage: Uint8Array): Promise<MaskRef> {
  const bytes = new Uint8Array(coverage);
  if (bytes.byteLength !== width * height) v.invalid('BG_RETURN_MASK_DIMENSIONS', 'manualReturn.protection.coverage');
  const sha256 = await hashBytes(bytes), stamp = await inputHash({ sourceSnapshotId, width, height, sha256, identity: 'manual-editor-return' });
  return { blobId: 'bg-repair-mask-' + stamp.slice(7), sha256, byteLength: bytes.byteLength, format: 'u8-coverage', width, height, snapshotId: sourceSnapshotId };
}

/** A stale return binding never silently overwrites the live document; both sides are retained. */
export function assertReturnBinding(document: BackgroundDocumentV2, snapshot: Snapshot, payload: ManualReturnPayload): void {
  if (payload.documentId !== document.documentId) v.invalid('BG_RETURN_FOREIGN_DOCUMENT', 'manualReturn.documentId');
  if (payload.sourceSnapshotId !== document.sourceSnapshotId) v.invalid('BG_RETURN_STALE_SOURCE', 'manualReturn.sourceSnapshotId');
  if (payload.coordinateFrameId !== snapshot.coordinateFrameId) v.invalid('BG_RETURN_COORDINATE_FRAME', 'manualReturn.coordinateFrameId');
  if (payload.width !== snapshot.width || payload.height !== snapshot.height) v.invalid('BG_RETURN_DIMENSIONS', 'manualReturn.dimensions');
}

/** Everything the protection policy promises to preserve, projected for a byte comparison. */
export function preservedProtectionProjection(document: BackgroundDocumentV2): Record<string, unknown> {
  return {
    source: document.sourceSnapshotId, base: document.baseSnapshotId, cleanup: document.cleanup,
    enhancements: document.enhancements, models: document.models,
    seeds: document.repairs.seeds, restoreStrokes: document.repairs.restoreStrokes, localRecoveries: document.repairs.localRecoveries,
  };
}

export function applyManualProtectionReturn(document: BackgroundDocumentV2, payload: ManualReturnProtection, mask: MaskRef): BackgroundDocumentV2 {
  const preserved = preservedProtectionProjection(document);
  const next = structuredClone(document);
  next.repairs.protection = { mask: structuredClone(mask), sourceSnapshotId: payload.sourceSnapshotId };
  // The protection scope is part of the compiled plan, so the previous preview is no longer current.
  next.result = null;
  if (canonicalInput(preserved) !== canonicalInput(preservedProtectionProjection(next))) v.invalid('BG_RETURN_PRESERVE', 'manualReturn.protection');
  return next;
}

/** A baked return must be a complete, correctly sized RGBA buffer; the caller owns the change decision. */
export async function bakedRgbaHash(snapshot: Snapshot, width: number, height: number, rgba: Uint8ClampedArray): Promise<string> {
  if (width !== snapshot.width || height !== snapshot.height || rgba.length !== width * height * 4) v.invalid('BG_RETURN_DIMENSIONS', 'manualReturn.baked.rgba');
  return hashRgba({ width, height, rgba });
}

/** A baked branch starts from the new RGBA alone: no old seed, stroke, enhancement, model or recovery is replayed. */
export function buildBakedBranchDocument(input: {
  documentId: string; snapshot: Snapshot; parent: BackgroundDocumentV2; classification: InputClassification;
}): BackgroundDocumentV2 {
  const snapshot = structuredClone(input.snapshot), parent = input.parent;
  const overrides = Object.fromEntries(CLEANUP_OVERRIDE_KEYS.map(key => [key, { mode: 'auto' as const }])) as BackgroundDocumentV2['cleanup']['overrides'];
  return {
    schemaVersion: 'spine-background-document-2', planVersion: '1.2', documentId: input.documentId, revision: 0,
    sourceSnapshotId: snapshot.snapshotId, baseSnapshotId: snapshot.snapshotId, snapshots: [snapshot], matteBindings: [],
    cleanup: {
      scheme: 'standard', strength: 0, overrides, specialStages: [], algorithmVersion: parent.cleanup.algorithmVersion,
      background: {
        mode: 'auto', resolvedRgb: input.classification.background.rgb,
        confidence: input.classification.background.confidence === 'trusted' ? 'trusted' : 'uncertain',
      },
    },
    enhancements: { stages: [] },
    models: {
      foreground: { ...structuredClone(parent.models.foreground), enabled: false, mode: 'manual', resourceFingerprint: null },
      preSmoothing: { ...structuredClone(parent.models.preSmoothing), enabled: false, mode: 'manual', resourceFingerprint: null },
    },
    professional: { active: false, config: null },
    repairs: {
      seeds: [], restoreStrokes: [], localRecoveries: [], protection: null,
      brush: { ...structuredClone(parent.repairs.brush), sourceSnapshotId: snapshot.snapshotId },
      seedTolerancePct: parent.repairs.seedTolerancePct, pauseShrink: parent.repairs.pauseShrink,
    },
    result: null,
    view: structuredClone(parent.view),
  };
}

export function assertBakedBranchCleared(document: BackgroundDocumentV2): void {
  const initial = F12_RETURN_POLICIES.baked.initial;
  const source = document.snapshots.find(s => s.snapshotId === document.sourceSnapshotId);
  if (document.sourceSnapshotId !== document.baseSnapshotId || document.snapshots.length !== 1) v.invalid('BG_BRANCH_SOURCE', 'manualReturn.baked');
  if (document.cleanup.strength !== initial.strength || document.cleanup.specialStages.length !== initial.specialStages.length) v.invalid('BG_BRANCH_CLEANUP', 'manualReturn.baked');
  if (document.enhancements.stages.length !== initial.enhancements.length) v.invalid('BG_BRANCH_ENHANCEMENTS', 'manualReturn.baked');
  if (document.repairs.seeds.length !== initial.seeds.length || document.repairs.restoreStrokes.length !== initial.restoreStrokes.length
    || document.repairs.localRecoveries.length !== initial.localRecoveries.length || document.repairs.protection !== initial.protection) v.invalid('BG_BRANCH_REPAIRS', 'manualReturn.baked');
  if (document.professional.active !== initial.professionalActive || document.professional.config !== initial.professionalConfig) v.invalid('BG_BRANCH_PROFESSIONAL', 'manualReturn.baked');
  if (document.models.preSmoothing.enabled !== initial.esrEnabled || document.models.foreground.enabled !== initial.foregroundEnabled) v.invalid('BG_BRANCH_MODELS', 'manualReturn.baked');
  if (!source || source.rgbSemantics !== initial.rgbSemantics) v.invalid('BG_BRANCH_RGB_SEMANTICS', 'manualReturn.baked');
  if (document.matteBindings.length) v.invalid('BG_BRANCH_MATTE', 'manualReturn.baked');
  for (const snapshot of document.snapshots) if (snapshot.recoveryRecords.length) v.invalid('BG_BRANCH_RECOVERY_RECORDS', 'manualReturn.baked');
  if (document.repairs.brush.sourceSnapshotId !== document.sourceSnapshotId) v.invalid('BG_BRANCH_BRUSH_FRAME', 'manualReturn.baked');
}
