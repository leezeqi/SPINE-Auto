import { TextDecoder } from 'node:util';
import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseTemplateProductionProfile, type TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { hashBytes, stableWorkspaceId, workspaceHash } from '../workspace-kernel/contracts.ts';
import {
  RUNTIME_PROFILE_TEMPLATE_IDS,
  RuntimeProfileBundleError,
  artifactRef,
  parseRuntimeProfileBundle,
  type RuntimeProfileBundleV1,
} from './contracts.ts';

type FoundationGateProfile = {
  templateId: string;
  profileRevision: string;
  assetFingerprint: string;
  psdStatus: 'present' | 'absent';
  profileRef: string;
  fileSha256: string;
};

export type RuntimeProfileSourceArtifact = { templateId: string; bytes: Uint8Array; mediaType: 'application/json' };
export type RuntimeProfileEvidenceArtifact = { bytes: Uint8Array; mediaType: 'application/json' | 'image/png' };
export type RuntimeProfileFinalizationRecord = {
  entityType: 'TemplateAnalysisManifest' | 'CandidateManifest' | 'FrameCaptureIndex' | 'ProfileFrameBindingRevision';
  entityId: string;
  payload: unknown;
};
export type CompiledRuntimeProfileBundle = {
  bundle: RuntimeProfileBundleV1;
  profileArtifacts: RuntimeProfileSourceArtifact[];
  profiles: TemplateProductionProfile[];
  finalizationArtifacts?: RuntimeProfileEvidenceArtifact[];
  finalizationRecords?: RuntimeProfileFinalizationRecord[];
};

export function compileFoundationRuntimeProfileBundle(input: { foundationGate: unknown; profileArtifacts: RuntimeProfileSourceArtifact[] }): CompiledRuntimeProfileBundle {
  const gate = parseFoundationGate(input.foundationGate);
  if (input.profileArtifacts.length !== 16) fail('BUNDLE_PROFILE_SET_INVALID', String(input.profileArtifacts.length));
  const sources = [...input.profileArtifacts].sort((left, right) => compareUnicodeCodePoints(left.templateId, right.templateId));
  assertTemplateIds(sources.map((entry) => entry.templateId));
  const profiles: TemplateProductionProfile[] = [];
  const templates: RuntimeProfileBundleV1['templates'] = [];
  for (const source of sources) {
    if (source.mediaType !== 'application/json') fail('BUNDLE_PROFILE_ARTIFACT_INVALID', source.templateId);
    const gateProfile = gate.profiles.find((entry) => entry.templateId === source.templateId);
    if (!gateProfile) fail('BUNDLE_PROFILE_SET_INVALID', source.templateId);
    const actualFileSha256 = hashBytes(source.bytes);
    if (actualFileSha256 !== gateProfile.fileSha256) fail('BUNDLE_PROFILE_FILE_HASH_MISMATCH', source.templateId);
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes)); }
    catch { fail('BUNDLE_PROFILE_FILE_INVALID', source.templateId); }
    const profile = parseTemplateProductionProfile(raw);
    const { profileRevision, ...profilePreimage } = profile;
    if (profileRevision !== workspaceHash(profilePreimage)) fail('BUNDLE_PROFILE_REVISION_MISMATCH', source.templateId);
    if (profile.status !== 'ready') fail('BUNDLE_PROFILE_NOT_READY', source.templateId);
    if (profile.templateId !== gateProfile.templateId || profile.profileRevision !== gateProfile.profileRevision || profile.assetFingerprint.fingerprint !== gateProfile.assetFingerprint || profile.assetFingerprint.psdStatus !== gateProfile.psdStatus) fail('BUNDLE_PROFILE_GATE_MISMATCH', source.templateId);
    profiles.push(profile);
    templates.push({ templateId: profile.templateId, profileRevision: profile.profileRevision, assetFingerprint: profile.assetFingerprint.fingerprint, profileArtifact: artifactRef(source.bytes, source.mediaType) });
  }
  const bundleId = stableWorkspaceId('runtime-profile-bundle', [gate.gateRevision, 'foundation']);
  const preimage = {
    schemaVersion: 'runtime-profile-bundle-1' as const,
    bundleId,
    bundleKind: 'foundation' as const,
    status: 'ready' as const,
    compilerVersion: 'runtime-profile-bundle-compiler-1' as const,
    runtimeAlgorithmVersion: gate.inputs.runtimeEvidenceRevision,
    foundationGateRevision: gate.gateRevision,
    inputFingerprints: {
      sourceDocumentSha256: gate.inputs.sourceDocumentSha256,
      assetRootFingerprint: gate.inputs.assetRootFingerprint,
      runtimeEvidenceRevision: gate.inputs.runtimeEvidenceRevision,
      adapterSha256: gate.inputs.adapterFingerprint.sha256,
      adapterFileCount: gate.inputs.adapterFingerprint.fileCount,
      compilerSha256: gate.inputs.compilerFingerprint.sha256,
      compilerFileCount: gate.inputs.compilerFingerprint.fileCount,
      profileSetFingerprint: gate.inputs.profileSetFingerprint,
      feasibilityTechnicalFingerprint: gate.inputs.feasibilityTechnicalFingerprint,
      protectedApiTreeSha256: gate.inputs.protectedApiTreeSha256,
    },
    templates,
    finalization: null,
    finalizationArtifacts: null,
  };
  const bundle = parseRuntimeProfileBundle({ ...preimage, bundleRevision: workspaceHash(preimage) });
  return { bundle, profileArtifacts: sources.map((entry) => ({ ...entry, bytes: Buffer.from(entry.bytes) })), profiles };
}

function parseFoundationGate(value: unknown): { schemaVersion: 'workflow-foundation-gate-1'; gateId: 'workflow-foundation'; status: 'ready'; inputs: any; profiles: FoundationGateProfile[]; gateRevision: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('BUNDLE_FOUNDATION_GATE_INVALID', 'not object');
  const source = value as Record<string, any>;
  if (source.schemaVersion !== 'workflow-foundation-gate-1' || source.gateId !== 'workflow-foundation' || source.status !== 'ready' || !Array.isArray(source.profiles) || source.profiles.length !== 16 || typeof source.inputs !== 'object') fail('BUNDLE_FOUNDATION_GATE_INVALID', 'shape/status');
  const { gateRevision, ...preimage } = source;
  if (!isSha(gateRevision) || workspaceHash(preimage) !== gateRevision) fail('BUNDLE_FOUNDATION_GATE_INVALID', 'revision');
  const requiredHashes = ['sourceDocumentSha256','assetRootFingerprint','runtimeEvidenceRevision','profileSetFingerprint','feasibilityTechnicalFingerprint','protectedApiTreeSha256'];
  if (requiredHashes.some((key) => !isSha(source.inputs[key])) || !isFingerprint(source.inputs.adapterFingerprint) || !isFingerprint(source.inputs.compilerFingerprint)) fail('BUNDLE_FOUNDATION_GATE_INVALID', 'inputs');
  const profiles = source.profiles.map((entry: any) => {
    if (!entry || typeof entry !== 'object' || !RUNTIME_PROFILE_TEMPLATE_IDS.includes(entry.templateId) || !isSha(entry.profileRevision) || !isSha(entry.assetFingerprint) || !isSha(entry.fileSha256) || !['present','absent'].includes(entry.psdStatus) || typeof entry.profileRef !== 'string') fail('BUNDLE_FOUNDATION_GATE_INVALID', 'profile');
    return { templateId: entry.templateId, profileRevision: entry.profileRevision, assetFingerprint: entry.assetFingerprint, psdStatus: entry.psdStatus, profileRef: entry.profileRef, fileSha256: entry.fileSha256 } as FoundationGateProfile;
  });
  assertTemplateIds(profiles.map((entry) => entry.templateId));
  return { schemaVersion: 'workflow-foundation-gate-1', gateId: 'workflow-foundation', status: 'ready', inputs: source.inputs, profiles, gateRevision };
}

function assertTemplateIds(values: string[]): void {
  const sorted = [...values].sort(compareUnicodeCodePoints);
  if (new Set(values).size !== 16 || canonicalJson(sorted) !== canonicalJson(RUNTIME_PROFILE_TEMPLATE_IDS)) fail('BUNDLE_PROFILE_SET_INVALID', values.join(','));
}
function isSha(value: unknown): value is string { return typeof value === 'string' && /^sha256-[a-f0-9]{64}$/u.test(value); }
function isFingerprint(value: unknown): value is { sha256: string; fileCount: number } { return Boolean(value && typeof value === 'object' && isSha((value as any).sha256) && Number.isSafeInteger((value as any).fileCount) && (value as any).fileCount > 0); }
function fail(code: string, detail: string): never { throw new RuntimeProfileBundleError(code, detail); }
