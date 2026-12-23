import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { TEMPLATE_PROFILE_GROUPS } from '../template-profiles/definitions.ts';
import { hashBytes, stableWorkspaceId, workspaceHash, type WorkspaceArtifactRef } from '../workspace-kernel/contracts.ts';

export const RUNTIME_PROFILE_TEMPLATE_IDS = Object.freeze(
  Object.values(TEMPLATE_PROFILE_GROUPS).flat().sort(compareUnicodeCodePoints),
);

export const RUNTIME_PROFILE_BUNDLE_SCOPE_ID = 'runtime-profile-bundles';
export const RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID = 'runtime-profile-bundle-current';

export type RuntimeProfileBundleTemplateV1 = {
  templateId: string;
  profileRevision: string;
  assetFingerprint: string;
  profileArtifact: WorkspaceArtifactRef;
};

export type RuntimeProfileBundleV1 = {
  schemaVersion: 'runtime-profile-bundle-1';
  bundleId: string;
  bundleRevision: string;
  bundleKind: 'foundation' | 'final';
  status: 'ready';
  compilerVersion: 'runtime-profile-bundle-compiler-1';
  runtimeAlgorithmVersion: string;
  foundationGateRevision: string;
  inputFingerprints: {
    sourceDocumentSha256: string;
    assetRootFingerprint: string;
    runtimeEvidenceRevision: string;
    adapterSha256: string;
    adapterFileCount: number;
    compilerSha256: string;
    compilerFileCount: number;
    profileSetFingerprint: string;
    feasibilityTechnicalFingerprint: string;
    protectedApiTreeSha256: string;
  };
  templates: RuntimeProfileBundleTemplateV1[];
  finalization: null | Array<{
    templateId: string;
    analysisManifestRevision: string;
    candidateManifestRevision: string;
    frameCaptureIndexRevision: string;
    profileFrameBindingRevision: string;
  }>;
  finalizationArtifacts: null | WorkspaceArtifactRef[];
};

export type BundleInstallReceiptV1 = {
  schemaVersion: 'bundle-install-receipt-1';
  receiptId: string;
  receiptRevision: string;
  bundleId: string;
  bundleRevision: string;
  bundleKind: 'foundation' | 'final';
  installCommandId: string;
  installedAt: string;
  profileArtifactRefs: WorkspaceArtifactRef[];
  evidenceArtifactRefs: WorkspaceArtifactRef[];
  verification: {
    templateCount: 16;
    readyProfileCount: 16;
    artifactCount: number;
    currentOwner: 'workspace-template-aggregate';
    realOrExternalProviderRequests: 0;
  };
};

export type RuntimeProfileBundleCurrentPinV1 = {
  schemaVersion: 'runtime-profile-bundle-current-1';
  pinId: typeof RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID;
  pinRevision: string;
  bundleId: string;
  bundleRevision: string;
  receiptId: string;
  receiptRevision: string;
  pinnedAt: string;
};

export class RuntimeProfileBundleError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'RuntimeProfileBundleError';
    this.code = code;
  }
}

export function parseRuntimeProfileBundle(value: unknown): RuntimeProfileBundleV1 {
  const source = object(value, 'BUNDLE_SCHEMA_INVALID');
  exactKeys(source, ['schemaVersion','bundleId','bundleRevision','bundleKind','status','compilerVersion','runtimeAlgorithmVersion','foundationGateRevision','inputFingerprints','templates','finalization','finalizationArtifacts'], 'BUNDLE_SCHEMA_INVALID');
  if (source.schemaVersion !== 'runtime-profile-bundle-1' || source.status !== 'ready' || source.compilerVersion !== 'runtime-profile-bundle-compiler-1') {
    fail('BUNDLE_SCHEMA_INVALID', 'schema/status/compiler');
  }
  const bundleKind = enumeration(source.bundleKind, ['foundation','final'] as const, 'BUNDLE_KIND_INVALID');
  const fingerprints = parseInputFingerprints(source.inputFingerprints);
  if (!Array.isArray(source.templates)) fail('BUNDLE_PROFILE_SET_INVALID', 'templates must be an array');
  const templates = source.templates.map(parseTemplateEntry);
  assertExactTemplateSet(templates.map((entry) => entry.templateId));
  const sortedTemplates = [...templates].sort((left, right) => compareUnicodeCodePoints(left.templateId, right.templateId));
  if (canonicalJson(templates) !== canonicalJson(sortedTemplates)) fail('BUNDLE_PROFILE_SET_INVALID', 'templates are not canonical');
  const finalization = parseFinalization(source.finalization, bundleKind);
  const finalizationArtifacts = parseFinalizationArtifacts(source.finalizationArtifacts, bundleKind);
  const parsed: RuntimeProfileBundleV1 = {
    schemaVersion: 'runtime-profile-bundle-1',
    bundleId: identifier(source.bundleId, 'BUNDLE_ID_INVALID'),
    bundleRevision: sha(source.bundleRevision, 'BUNDLE_REVISION_INVALID'),
    bundleKind,
    status: 'ready',
    compilerVersion: 'runtime-profile-bundle-compiler-1',
    runtimeAlgorithmVersion: identifier(source.runtimeAlgorithmVersion, 'BUNDLE_RUNTIME_VERSION_INVALID'),
    foundationGateRevision: sha(source.foundationGateRevision, 'BUNDLE_GATE_REVISION_INVALID'),
    inputFingerprints: fingerprints,
    templates,
    finalization,
    finalizationArtifacts,
  };
  if (parsed.bundleId !== stableWorkspaceId('runtime-profile-bundle', [parsed.foundationGateRevision, parsed.bundleKind])) fail('BUNDLE_ID_INVALID', parsed.bundleId);
  const { bundleRevision, ...preimage } = parsed;
  if (bundleRevision !== workspaceHash(preimage)) fail('BUNDLE_REVISION_INVALID', bundleRevision);
  if (canonicalJson(parsed).includes('outputs/analysis')) fail('BUNDLE_RUNTIME_OWNER_INVALID', 'analysis path leaked into runtime bundle');
  return structuredClone(parsed);
}

export function parseBundleInstallReceipt(value: unknown): BundleInstallReceiptV1 {
  const source = object(value, 'BUNDLE_RECEIPT_SCHEMA_INVALID');
  exactKeys(source, ['schemaVersion','receiptId','receiptRevision','bundleId','bundleRevision','bundleKind','installCommandId','installedAt','profileArtifactRefs','evidenceArtifactRefs','verification'], 'BUNDLE_RECEIPT_SCHEMA_INVALID');
  if (source.schemaVersion !== 'bundle-install-receipt-1') fail('BUNDLE_RECEIPT_SCHEMA_INVALID', 'schema');
  const refs = artifactRefs(source.profileArtifactRefs, 'BUNDLE_RECEIPT_ARTIFACTS_INVALID');
  if (refs.length !== 16) fail('BUNDLE_RECEIPT_ARTIFACTS_INVALID', String(refs.length));
  const evidenceRefs = artifactRefs(source.evidenceArtifactRefs, 'BUNDLE_RECEIPT_EVIDENCE_ARTIFACTS_INVALID', ['application/json','image/png']);
  const verification = object(source.verification, 'BUNDLE_RECEIPT_VERIFICATION_INVALID');
  exactKeys(verification, ['templateCount','readyProfileCount','artifactCount','currentOwner','realOrExternalProviderRequests'], 'BUNDLE_RECEIPT_VERIFICATION_INVALID');
  if (verification.templateCount !== 16 || verification.readyProfileCount !== 16 || verification.artifactCount !== refs.length + evidenceRefs.length || verification.currentOwner !== 'workspace-template-aggregate' || verification.realOrExternalProviderRequests !== 0) {
    fail('BUNDLE_RECEIPT_VERIFICATION_INVALID', canonicalJson(verification));
  }
  const parsed: BundleInstallReceiptV1 = {
    schemaVersion: 'bundle-install-receipt-1',
    receiptId: identifier(source.receiptId, 'BUNDLE_RECEIPT_ID_INVALID'),
    receiptRevision: sha(source.receiptRevision, 'BUNDLE_RECEIPT_REVISION_INVALID'),
    bundleId: identifier(source.bundleId, 'BUNDLE_ID_INVALID'),
    bundleRevision: sha(source.bundleRevision, 'BUNDLE_REVISION_INVALID'),
    bundleKind: enumeration(source.bundleKind, ['foundation','final'] as const, 'BUNDLE_KIND_INVALID'),
    installCommandId: identifier(source.installCommandId, 'BUNDLE_INSTALL_COMMAND_INVALID'),
    installedAt: isoUtc(source.installedAt, 'BUNDLE_RECEIPT_TIME_INVALID'),
    profileArtifactRefs: refs,
    evidenceArtifactRefs: evidenceRefs,
    verification: { templateCount: 16, readyProfileCount: 16, artifactCount: refs.length + evidenceRefs.length, currentOwner: 'workspace-template-aggregate', realOrExternalProviderRequests: 0 },
  };
  if (parsed.receiptId !== stableWorkspaceId('bundle-install-receipt', [parsed.bundleRevision])) fail('BUNDLE_RECEIPT_ID_INVALID', parsed.receiptId);
  const { receiptRevision, ...preimage } = parsed;
  if (receiptRevision !== workspaceHash(preimage)) fail('BUNDLE_RECEIPT_REVISION_INVALID', receiptRevision);
  return structuredClone(parsed);
}

export function parseRuntimeProfileBundleCurrentPin(value: unknown): RuntimeProfileBundleCurrentPinV1 {
  const source = object(value, 'BUNDLE_PIN_SCHEMA_INVALID');
  exactKeys(source, ['schemaVersion','pinId','pinRevision','bundleId','bundleRevision','receiptId','receiptRevision','pinnedAt'], 'BUNDLE_PIN_SCHEMA_INVALID');
  if (source.schemaVersion !== 'runtime-profile-bundle-current-1' || source.pinId !== RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID) fail('BUNDLE_PIN_SCHEMA_INVALID', 'schema/pinId');
  const parsed: RuntimeProfileBundleCurrentPinV1 = {
    schemaVersion: 'runtime-profile-bundle-current-1',
    pinId: RUNTIME_PROFILE_BUNDLE_CURRENT_ENTITY_ID,
    pinRevision: sha(source.pinRevision, 'BUNDLE_PIN_REVISION_INVALID'),
    bundleId: identifier(source.bundleId, 'BUNDLE_ID_INVALID'),
    bundleRevision: sha(source.bundleRevision, 'BUNDLE_REVISION_INVALID'),
    receiptId: identifier(source.receiptId, 'BUNDLE_RECEIPT_ID_INVALID'),
    receiptRevision: sha(source.receiptRevision, 'BUNDLE_RECEIPT_REVISION_INVALID'),
    pinnedAt: isoUtc(source.pinnedAt, 'BUNDLE_PIN_TIME_INVALID'),
  };
  const { pinRevision, ...preimage } = parsed;
  if (pinRevision !== workspaceHash(preimage)) fail('BUNDLE_PIN_REVISION_INVALID', pinRevision);
  return structuredClone(parsed);
}

export function artifactRef(bytes: Uint8Array, mediaType = 'application/json'): WorkspaceArtifactRef {
  const body = Buffer.from(bytes);
  if (body.length < 1 || mediaType !== 'application/json') fail('BUNDLE_PROFILE_ARTIFACT_INVALID', mediaType);
  const sha256 = hashBytes(body);
  return { artifactRef: `cas:${sha256}`, sha256, byteLength: body.length, mediaType };
}

function parseInputFingerprints(value: unknown): RuntimeProfileBundleV1['inputFingerprints'] {
  const source = object(value, 'BUNDLE_INPUT_FINGERPRINTS_INVALID');
  exactKeys(source, ['sourceDocumentSha256','assetRootFingerprint','runtimeEvidenceRevision','adapterSha256','adapterFileCount','compilerSha256','compilerFileCount','profileSetFingerprint','feasibilityTechnicalFingerprint','protectedApiTreeSha256'], 'BUNDLE_INPUT_FINGERPRINTS_INVALID');
  return {
    sourceDocumentSha256: sha(source.sourceDocumentSha256, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    assetRootFingerprint: sha(source.assetRootFingerprint, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    runtimeEvidenceRevision: sha(source.runtimeEvidenceRevision, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    adapterSha256: sha(source.adapterSha256, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    adapterFileCount: positiveInteger(source.adapterFileCount, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    compilerSha256: sha(source.compilerSha256, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    compilerFileCount: positiveInteger(source.compilerFileCount, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    profileSetFingerprint: sha(source.profileSetFingerprint, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    feasibilityTechnicalFingerprint: sha(source.feasibilityTechnicalFingerprint, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
    protectedApiTreeSha256: sha(source.protectedApiTreeSha256, 'BUNDLE_INPUT_FINGERPRINTS_INVALID'),
  };
}

function parseTemplateEntry(value: unknown): RuntimeProfileBundleTemplateV1 {
  const source = object(value, 'BUNDLE_PROFILE_ENTRY_INVALID');
  exactKeys(source, ['templateId','profileRevision','assetFingerprint','profileArtifact'], 'BUNDLE_PROFILE_ENTRY_INVALID');
  return { templateId: identifier(source.templateId, 'BUNDLE_PROFILE_ENTRY_INVALID'), profileRevision: sha(source.profileRevision, 'BUNDLE_PROFILE_ENTRY_INVALID'), assetFingerprint: sha(source.assetFingerprint, 'BUNDLE_PROFILE_ENTRY_INVALID'), profileArtifact: parseArtifactRef(source.profileArtifact, 'BUNDLE_PROFILE_ARTIFACT_INVALID') };
}

function parseFinalization(value: unknown, bundleKind: RuntimeProfileBundleV1['bundleKind']): RuntimeProfileBundleV1['finalization'] {
  if (bundleKind === 'foundation') {
    if (value !== null) fail('BUNDLE_FOUNDATION_FINALIZATION_INVALID', 'foundation must not claim final evidence');
    return null;
  }
  if (!Array.isArray(value)) fail('BUNDLE_FINALIZATION_REQUIRED', 'final bundle requires finalization');
  const rows = value.map((entry) => {
    const source = object(entry, 'BUNDLE_FINALIZATION_INVALID');
    exactKeys(source, ['templateId','analysisManifestRevision','candidateManifestRevision','frameCaptureIndexRevision','profileFrameBindingRevision'], 'BUNDLE_FINALIZATION_INVALID');
    return { templateId: identifier(source.templateId, 'BUNDLE_FINALIZATION_INVALID'), analysisManifestRevision: sha(source.analysisManifestRevision, 'BUNDLE_FINALIZATION_INVALID'), candidateManifestRevision: sha(source.candidateManifestRevision, 'BUNDLE_FINALIZATION_INVALID'), frameCaptureIndexRevision: sha(source.frameCaptureIndexRevision, 'BUNDLE_FINALIZATION_INVALID'), profileFrameBindingRevision: sha(source.profileFrameBindingRevision, 'BUNDLE_FINALIZATION_INVALID') };
  });
  assertExactTemplateSet(rows.map((entry) => entry.templateId));
  const sorted = [...rows].sort((left, right) => compareUnicodeCodePoints(left.templateId, right.templateId));
  if (canonicalJson(rows) !== canonicalJson(sorted)) fail('BUNDLE_FINALIZATION_INVALID', 'not canonical');
  return rows;
}

function parseFinalizationArtifacts(value: unknown, bundleKind: RuntimeProfileBundleV1['bundleKind']): RuntimeProfileBundleV1['finalizationArtifacts'] {
  if (bundleKind === 'foundation') {
    if (value !== null) fail('BUNDLE_FOUNDATION_ARTIFACTS_INVALID', 'foundation must not claim final evidence artifacts');
    return null;
  }
  const refs = artifactRefs(value, 'BUNDLE_FINALIZATION_ARTIFACTS_REQUIRED', ['application/json','image/png']);
  if (refs.length < 1) fail('BUNDLE_FINALIZATION_ARTIFACTS_REQUIRED', 'empty');
  return refs;
}

function artifactRefs(value: unknown, code: string, mediaTypes: string[] = ['application/json']): WorkspaceArtifactRef[] {
  if (!Array.isArray(value)) fail(code, 'not array');
  const refs = value.map((entry) => parseArtifactRef(entry, code, mediaTypes));
  const keys = refs.map((entry) => entry.artifactRef);
  if (new Set(keys).size !== keys.length || canonicalJson(refs) !== canonicalJson([...refs].sort((left, right) => compareUnicodeCodePoints(left.artifactRef, right.artifactRef)))) fail(code, 'not unique/canonical');
  return refs;
}

function parseArtifactRef(value: unknown, code: string, mediaTypes: string[] = ['application/json']): WorkspaceArtifactRef {
  const source = object(value, code);
  exactKeys(source, ['artifactRef','sha256','byteLength','mediaType'], code);
  const sha256 = sha(source.sha256, code);
  if (source.artifactRef !== `cas:${sha256}` || typeof source.mediaType !== 'string' || !mediaTypes.includes(source.mediaType)) fail(code, String(source.artifactRef));
  return { artifactRef: String(source.artifactRef), sha256: sha256 as WorkspaceArtifactRef['sha256'], byteLength: positiveInteger(source.byteLength, code), mediaType: source.mediaType };
}

function assertExactTemplateSet(values: string[]): void {
  const sorted = [...values].sort(compareUnicodeCodePoints);
  if (values.length !== 16 || new Set(values).size !== values.length || canonicalJson(sorted) !== canonicalJson(RUNTIME_PROFILE_TEMPLATE_IDS)) fail('BUNDLE_PROFILE_SET_INVALID', values.join(','));
}

function object(value: unknown, code: string): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) fail(code, 'not object'); return value as Record<string, unknown>; }
function exactKeys(value: Record<string, unknown>, keys: string[], code: string): void { if (canonicalJson(Object.keys(value).sort(compareUnicodeCodePoints)) !== canonicalJson([...keys].sort(compareUnicodeCodePoints))) fail(code, Object.keys(value).join(',')); }
function enumeration<const T extends readonly string[]>(value: unknown, allowed: T, code: string): T[number] { if (typeof value !== 'string' || !allowed.includes(value)) fail(code, String(value)); return value as T[number]; }
function identifier(value: unknown, code: string): string { if (typeof value !== 'string' || !/^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff:._/-]{1,254}$/u.test(value)) fail(code, String(value)); return value; }
function sha(value: unknown, code: string): string { if (typeof value !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(value)) fail(code, String(value)); return value; }
function positiveInteger(value: unknown, code: string): number { if (!Number.isSafeInteger(value) || Number(value) < 1) fail(code, String(value)); return Number(value); }
function isoUtc(value: unknown, code: string): string { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value) || Number.isNaN(Date.parse(value))) fail(code, String(value)); return value; }
function fail(code: string, detail: string): never { throw new RuntimeProfileBundleError(code, detail); }
