import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { type WorkspaceCrashPoint, type WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { hashBytes, stableWorkspaceId, workspaceHash } from '../workspace-kernel/contracts.ts';
import { frameCaptureValidationEntityId, templateProductionProfileEntityId, templateProductionProfileScopeId } from '../role-production/identifiers.ts';
import { commitRoleProductionRecord, commitRoleProductionRecords, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import {
  RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID,
  RUNTIME_PROFILE_BUNDLE_SCOPE_ID,
  RuntimeProfileBundleError,
  parseBundleInstallReceipt,
  parseRuntimeProfileBundle,
  parseRuntimeProfileBundleCurrentPin,
  type BundleInstallReceiptV1,
  type RuntimeProfileBundleCurrentPinV1,
  type RuntimeProfileBundleV1,
} from './contracts.ts';
import { type CompiledRuntimeProfileBundle } from './compiler.ts';

export type InstalledRuntimeProfileBundle = {
  bundle: RuntimeProfileBundleV1;
  receipt: BundleInstallReceiptV1;
  pin: RuntimeProfileBundleCurrentPinV1;
  profiles: TemplateProductionProfile[];
};

export function installRuntimeProfileBundle(kernel: WorkspaceKernel, compiled: CompiledRuntimeProfileBundle, options: { now: string; crashPoint?: WorkspaceCrashPoint }): InstalledRuntimeProfileBundle & { replayed: boolean; workspaceCommits: 0 | 1 } {
  const bundle = parseRuntimeProfileBundle(compiled.bundle);
  validateArtifacts(bundle, compiled);
  validateFinalizationCurrent(kernel, bundle, compiled);
  const currentRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'RuntimeProfileBundleCurrentPin', entityId: RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID, scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID });
  if (currentRecord) {
    const current = parseRuntimeProfileBundleCurrentPin(currentRecord.payload);
    if (current.bundleRevision === bundle.bundleRevision) return { ...readCurrentRuntimeProfileBundle(kernel), replayed: true, workspaceCommits: 0 };
  }
  const installCommandId = `bundle-install-${bundle.bundleRevision.slice('sha256-'.length)}`;
  const receiptId = stableWorkspaceId('bundle-install-receipt', [bundle.bundleRevision]);
  const receiptPreimage = {
    schemaVersion: 'bundle-install-receipt-1' as const,
    receiptId,
    bundleId: bundle.bundleId,
    bundleRevision: bundle.bundleRevision,
    bundleKind: bundle.bundleKind,
    installCommandId,
    installedAt: options.now,
    profileArtifactRefs: [...bundle.templates.map((entry) => entry.profileArtifact)].sort((left, right) => compareUnicodeCodePoints(left.artifactRef, right.artifactRef)),
    evidenceArtifactRefs: bundle.finalizationArtifacts ?? [],
    verification: { templateCount: 16 as const, readyProfileCount: 16 as const, artifactCount: 16 + (bundle.finalizationArtifacts?.length ?? 0), currentOwner: 'workspace-template-aggregate' as const, realOrExternalProviderRequests: 0 as const },
  };
  const receipt = parseBundleInstallReceipt({ ...receiptPreimage, receiptRevision: workspaceHash(receiptPreimage) });
  const pinPreimage = { schemaVersion: 'runtime-profile-bundle-current-1' as const, pinId: RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID, bundleId: bundle.bundleId, bundleRevision: bundle.bundleRevision, receiptId: receipt.receiptId, receiptRevision: receipt.receiptRevision, pinnedAt: options.now };
  const pin = parseRuntimeProfileBundleCurrentPin({ ...pinPreimage, pinRevision: workspaceHash(pinPreimage) });
  const result = commitRoleProductionRecords(kernel, {
    commandId: installCommandId,
    scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID,
    records: [
      ...(compiled.finalizationRecords ?? []),
      { entityType: 'RuntimeProfileBundle', entityId: bundle.bundleId, payload: bundle },
      { entityType: 'BundleInstallReceipt', entityId: receipt.receiptId, payload: receipt },
      { entityType: 'RuntimeProfileBundleCurrentPin', entityId: pin.pinId, payload: pin },
    ],
    artifacts: [
      ...compiled.profileArtifacts.map((entry) => ({ bytes: entry.bytes, mediaType: entry.mediaType })),
      ...(compiled.finalizationArtifacts ?? []),
    ],
    crashPoint: options.crashPoint,
    now: options.now,
  });
  return { ...readCurrentRuntimeProfileBundle(kernel), replayed: result.replayed, workspaceCommits: result.actualCounts.workspaceCommits };
}

export function readCurrentRuntimeProfileBundle(kernel: WorkspaceKernel): InstalledRuntimeProfileBundle {
  const pinRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'RuntimeProfileBundleCurrentPin', entityId: RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID, scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID });
  if (!pinRecord) fail('BUNDLE_CURRENT_MISSING', 'current pin');
  const pin = parseRuntimeProfileBundleCurrentPin(pinRecord.payload);
  const bundleRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'RuntimeProfileBundle', entityId: pin.bundleId, scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID });
  const receiptRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'BundleInstallReceipt', entityId: pin.receiptId, scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID });
  if (!bundleRecord || !receiptRecord) fail('BUNDLE_CURRENT_BROKEN', pin.bundleId);
  const bundle = parseRuntimeProfileBundle(bundleRecord.payload);
  const receipt = parseBundleInstallReceipt(receiptRecord.payload);
  if (bundle.bundleRevision !== pin.bundleRevision || receipt.bundleRevision !== pin.bundleRevision || receipt.receiptRevision !== pin.receiptRevision || receipt.bundleId !== bundle.bundleId) fail('BUNDLE_CURRENT_BROKEN', pin.bundleRevision);
  const profiles = bundle.templates.map((entry) => {
    const bytes = kernel.readPinnedArtifact(entry.profileArtifact);
    if (hashBytes(bytes) !== entry.profileArtifact.sha256 || bytes.length !== entry.profileArtifact.byteLength) fail('BUNDLE_PROFILE_ARTIFACT_DRIFT', entry.templateId);
    let value: unknown;
    try { value = JSON.parse(bytes.toString('utf8')); } catch { fail('BUNDLE_PROFILE_FILE_INVALID', entry.templateId); }
    const profile = parseTemplateProductionProfile(value);
    const { profileRevision, ...preimage } = profile;
    if (profileRevision !== workspaceHash(preimage) || profileRevision !== entry.profileRevision || profile.assetFingerprint.fingerprint !== entry.assetFingerprint || profile.status !== 'ready') fail('BUNDLE_PROFILE_CURRENT_INVALID', entry.templateId);
    return profile;
  });
  for (const ref of bundle.finalizationArtifacts ?? []) {
    const bytes = kernel.readPinnedArtifact(ref);
    if (hashBytes(bytes) !== ref.sha256 || bytes.byteLength !== ref.byteLength) fail('BUNDLE_FINALIZATION_ARTIFACT_DRIFT', ref.artifactRef);
  }
  return { bundle, receipt, pin, profiles };
}

export function installCurrentRuntimeProfileProjections(kernel: WorkspaceKernel, options: { now: string }): {
  bundleRevision: string;
  profiles: 16;
  workspaceCommits: number;
  replayedProfiles: number;
} {
  const current = readCurrentRuntimeProfileBundle(kernel);
  if (current.bundle.bundleKind !== 'final') fail('BUNDLE_FINAL_PROFILE_PROJECTION_REQUIRED', current.bundle.bundleRevision);
  let workspaceCommits = 0;
  let replayedProfiles = 0;
  for (const profile of current.profiles) {
    const entityId = templateProductionProfileEntityId(profile.templateId);
    const scopeId = templateProductionProfileScopeId(profile.templateId);
    const existing = readCurrentRoleProductionRecord(kernel, { entityType: 'TemplateProductionProfile', entityId, scopeId });
    if (existing && parseTemplateProductionProfile(existing.payload).profileRevision === profile.profileRevision) {
      replayedProfiles += 1;
      continue;
    }
    const result = commitRoleProductionRecord(kernel, {
      commandId: `bundle-profile-${current.bundle.bundleRevision.slice(7, 23)}-${workspaceHash(profile.templateId).slice(7, 23)}`,
      entityType: 'TemplateProductionProfile',
      entityId,
      scopeId,
      payload: profile,
      now: options.now,
    });
    workspaceCommits += result.actualCounts.workspaceCommits;
  }
  return { bundleRevision: current.bundle.bundleRevision, profiles: 16, workspaceCommits, replayedProfiles };
}

function validateArtifacts(bundle: RuntimeProfileBundleV1, compiled: CompiledRuntimeProfileBundle): void {
  if (compiled.profileArtifacts.length !== 16) fail('BUNDLE_PROFILE_SET_INVALID', String(compiled.profileArtifacts.length));
  const byTemplate = new Map(compiled.profileArtifacts.map((entry) => [entry.templateId, entry]));
  if (byTemplate.size !== 16) fail('BUNDLE_PROFILE_SET_INVALID', 'duplicate source artifact');
  for (const template of bundle.templates) {
    const source = byTemplate.get(template.templateId);
    if (!source || source.mediaType !== 'application/json' || hashBytes(source.bytes) !== template.profileArtifact.sha256 || source.bytes.byteLength !== template.profileArtifact.byteLength) fail('BUNDLE_PROFILE_ARTIFACT_DRIFT', template.templateId);
  }
  const evidence = compiled.finalizationArtifacts ?? [];
  const expected = bundle.finalizationArtifacts ?? [];
  if (evidence.length !== expected.length) fail('BUNDLE_FINALIZATION_ARTIFACT_SET_INVALID', `${evidence.length}/${expected.length}`);
  const refs = evidence.map((entry) => ({ artifactRef: `cas:${hashBytes(entry.bytes)}`, sha256: hashBytes(entry.bytes), byteLength: entry.bytes.byteLength, mediaType: entry.mediaType })).sort((left, right) => compareUnicodeCodePoints(left.artifactRef, right.artifactRef));
  if (JSON.stringify(refs) !== JSON.stringify(expected)) fail('BUNDLE_FINALIZATION_ARTIFACT_SET_INVALID', bundle.bundleRevision);
}

function validateFinalizationCurrent(kernel: WorkspaceKernel, bundle: RuntimeProfileBundleV1, compiled: CompiledRuntimeProfileBundle): void {
  if (bundle.bundleKind === 'foundation') {
    if (compiled.finalizationRecords?.length || compiled.finalizationArtifacts?.length) fail('BUNDLE_FOUNDATION_FINALIZATION_INVALID', 'compiled evidence supplied');
    return;
  }
  if (!bundle.finalization || compiled.finalizationRecords?.length !== 64) fail('BUNDLE_FINALIZATION_RECORD_SET_INVALID', String(compiled.finalizationRecords?.length ?? 0));
  for (const row of bundle.finalization) {
    const candidate = compiled.finalizationRecords.find((entry) => entry.entityType === 'CandidateManifest' && (entry.payload as any)?.templateId === row.templateId)?.payload as any;
    const analysis = compiled.finalizationRecords.find((entry) => entry.entityType === 'TemplateAnalysisManifest' && (entry.payload as any)?.templateId === row.templateId)?.payload as any;
    const index = compiled.finalizationRecords.find((entry) => entry.entityType === 'FrameCaptureIndex' && (entry.payload as any)?.templateId === row.templateId)?.payload as any;
    const binding = compiled.finalizationRecords.find((entry) => entry.entityType === 'ProfileFrameBindingRevision' && (entry.payload as any)?.templateId === row.templateId)?.payload as any;
    if (!candidate || candidate.status !== 'final' || candidate.revision !== row.candidateManifestRevision || analysis?.status !== 'final' || analysis.revision !== row.analysisManifestRevision || index?.revision !== row.frameCaptureIndexRevision || binding?.revision !== row.profileFrameBindingRevision) fail('BUNDLE_FINALIZATION_RECORD_STALE', row.templateId);
    const profile = bundle.templates.find((entry) => entry.templateId === row.templateId);
    if (!profile || candidate.profileRevision !== profile.profileRevision || candidate.assetFingerprint !== profile.assetFingerprint || binding.profileRevision !== profile.profileRevision || binding.frameCaptureIndexRevision !== index.revision) fail('BUNDLE_FINALIZATION_PROFILE_STALE', row.templateId);
    for (const entry of index.entries) {
      const validation = readCurrentRoleProductionRecord(kernel, { entityType: 'FrameCaptureValidationRevision', entityId: frameCaptureValidationEntityId(row.templateId, entry.captureSpecHash), scopeId: templateProductionProfileScopeId(row.templateId) });
      if (!validation || (validation.payload as any)?.revision !== entry.validationRevision) fail('BUNDLE_FINALIZATION_VALIDATION_MISSING', `${row.templateId}:${entry.captureSpecHash}`);
    }
  }
}

function fail(code: string, detail: string): never { throw new RuntimeProfileBundleError(code, detail); }
