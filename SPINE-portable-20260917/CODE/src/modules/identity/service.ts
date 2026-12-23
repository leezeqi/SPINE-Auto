import path from 'node:path';
import { workspaceHash, hashBytes } from '../workspace-kernel/contracts.ts';
import { verifyNormalizedImport, type SupportedImportMediaType } from '../image-processing/normalizeImport.ts';
import { parseCharacterIdentityMaster, type CharacterIdentityMaster } from '../role-production/contracts/production.ts';
import { parseIdentitySpec, type IdentityReference, type IdentitySpec, type ReferenceResponsibility } from './contracts.ts';
import { IdentityRepository } from './repository.ts';

export type IdentityResolution = { spec: IdentitySpec; master: CharacterIdentityMaster; dependencyChange: { objectRef: string; fromRevisionId: string; toRevisionId: string; changeKind: 'identity-master' } | null };

export class IdentityService {
  constructor(privateRepository: IdentityRepository) { this.repository = privateRepository; }
  private readonly repository: IdentityRepository;

  createPromptOnlyAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution {
    const specCore = { schemaVersion: 'identity-spec-1' as const, identitySpecId: `${input.draftId}-identity-spec`, draftId: input.draftId, prompt: input.prompt, negativePrompt: input.negativePrompt, sourceMode: 'prompt-only' as const, references: [] };
    const spec = parseIdentitySpec({ ...specCore, revision: workspaceHash(specCore) });
    const masterCore = { schemaVersion: 'character-identity-master-1' as const, identityId: `${input.draftId}-identity`, prompt: spec.prompt, negativePrompt: spec.negativePrompt, referenceResponsibility: 'prompt-only' as const, originalArtifact: null, normalizedArtifact: null, selectedContent: [], dependencyHash: workspaceHash({ specRevision: spec.revision, original: null, normalized: null }), status: 'unknown' as const };
    const master = parseCharacterIdentityMaster({ ...masterCore, revision: workspaceHash(masterCore) });
    this.repository.commitPromptOnly({ commandId: input.commandId, draftId: input.draftId, spec, master, now: input.now });
    return { spec, master, dependencyChange: null };
  }

  replacePromptOnlyAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution {
    return this.replaceResolvedAtomic({ ...input, sourceMode: 'prompt-only', status: 'unknown', responsibility: 'prompt-only', references: [], originalArtifact: null, normalizedArtifact: null, artifacts: [] });
  }

  skipAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution {
    return this.replaceResolvedAtomic({ ...input, sourceMode: 'skip', status: 'skipped', responsibility: 'skipped', references: [], originalArtifact: null, normalizedArtifact: null, artifacts: [] });
  }

  importImageAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; sourceBytes: Uint8Array; mediaType: SupportedImportMediaType; normalizedPngBytes: Uint8Array; sourceLabel: string; responsibilities: ReferenceResponsibility[]; now?: string }): IdentityResolution {
    const prepared = prepareReference(input, 'local-import');
    return this.replaceResolvedAtomic({ ...input, sourceMode: 'local-import', status: 'available', responsibility: 'user-reference', references: [prepared.reference], originalArtifact: prepared.original, normalizedArtifact: prepared.normalized, artifacts: prepared.artifacts });
  }

  updateTextAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution {
    const specRecord = this.repository.readSpec(input.draftId); const masterRecord = this.repository.readMaster(input.draftId);
    if (!specRecord || !masterRecord) throw Object.assign(new Error('IDENTITY_CURRENT_MISSING'), { code: 'IDENTITY_CURRENT_MISSING' });
    const spec = parseIdentitySpec(specRecord.payload); const master = parseCharacterIdentityMaster(masterRecord.payload);
    return this.replaceResolvedAtomic({ ...input, sourceMode: spec.sourceMode, status: master.status === 'failed' ? 'unknown' : master.status, responsibility: master.referenceResponsibility, references: spec.references, originalArtifact: master.originalArtifact, normalizedArtifact: master.normalizedArtifact, artifacts: [] });
  }

  createPromptOnly(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution { const spec = this.begin({ ...input, sourceMode: 'prompt-only', references: [], artifacts: [] }); return this.resolve({ commandId: `${input.commandId}-resolve`, draftId: input.draftId, spec, status: 'unknown', responsibility: 'prompt-only', originalArtifact: null, normalizedArtifact: null, now: input.now }); }
  skip(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; now?: string }): IdentityResolution { const spec = this.begin({ ...input, sourceMode: 'skip', references: [], artifacts: [] }); return this.resolve({ commandId: `${input.commandId}-resolve`, draftId: input.draftId, spec, status: 'skipped', responsibility: 'skipped', originalArtifact: null, normalizedArtifact: null, now: input.now }); }
  terminal(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; status: 'failed' | 'unknown'; now?: string }): IdentityResolution { const spec = this.begin({ ...input, sourceMode: 'prompt-only', references: [], artifacts: [] }); return this.resolve({ commandId: `${input.commandId}-resolve`, draftId: input.draftId, spec, status: input.status, responsibility: 'prompt-only', originalArtifact: null, normalizedArtifact: null, now: input.now }); }

  importImage(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; sourceMode: 'local-import' | 'mock-generated'; sourceBytes: Uint8Array; mediaType: SupportedImportMediaType; normalizedPngBytes: Uint8Array; sourceLabel: string; responsibilities: ReferenceResponsibility[]; now?: string }): IdentityResolution {
    const prepared = prepareReference(input, input.sourceMode);
    const previous = this.repository.readMaster(input.draftId); const spec = this.begin({ ...input, references: [prepared.reference], artifacts: prepared.artifacts }); const result = this.resolve({ commandId: `${input.commandId}-resolve`, draftId: input.draftId, spec, status: 'available', responsibility: input.sourceMode === 'local-import' ? 'user-reference' : 'generated-reference', originalArtifact: prepared.original, normalizedArtifact: prepared.normalized, now: input.now });
    if (!previous) return result; const oldMaster = parseCharacterIdentityMaster(previous.payload); return { ...result, dependencyChange: { objectRef: `identity:${input.draftId}`, fromRevisionId: oldMaster.revision, toRevisionId: result.master.revision, changeKind: 'identity-master' } };
  }

  separateConstraints(spec: IdentitySpec, promptPolicy: { poseConstraints: string[]; compositionConstraints: string[]; canvasWidth: number; canvasHeight: number }) { return { identityAppearancePrompt: spec.prompt, identityNegativePrompt: spec.negativePrompt, templatePoseConstraints: [...promptPolicy.poseConstraints], templateCompositionConstraints: [...promptPolicy.compositionConstraints], canvas: { width: promptPolicy.canvasWidth, height: promptPolicy.canvasHeight }, conflictResolution: 'product-policy' as const, runtimeLlmGuessing: false }; }
  resolveReferenceOwnership(spec: IdentitySpec) { return ['identity', 'material', 'pose', 'style', 'weapon'].map((responsibility) => { const candidates = spec.references.filter((reference) => reference.responsibilities.includes(responsibility as ReferenceResponsibility)).map((reference) => reference.referenceId).sort(); return { responsibility, ownerReferenceId: candidates[0] ?? null, shadowedReferenceIds: candidates.slice(1) }; }); }

  private begin(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; sourceMode: IdentitySpec['sourceMode']; references: IdentityReference[]; artifacts: Array<{ bytes: Uint8Array; mediaType: string }>; now?: string }): IdentitySpec {
    const core = { schemaVersion: 'identity-spec-1' as const, identitySpecId: `${input.draftId}-identity-spec`, draftId: input.draftId, prompt: input.prompt, negativePrompt: input.negativePrompt, sourceMode: input.sourceMode, references: input.references };
    const spec = parseIdentitySpec({ ...core, revision: workspaceHash(core) }); this.repository.commitSpec({ commandId: input.commandId, draftId: input.draftId, spec, artifacts: input.artifacts, now: input.now }); return spec;
  }

  private resolve(input: { commandId: string; draftId: string; spec: IdentitySpec; status: 'available' | 'failed' | 'skipped' | 'unknown'; responsibility: CharacterIdentityMaster['referenceResponsibility']; originalArtifact: CharacterIdentityMaster['originalArtifact']; normalizedArtifact: CharacterIdentityMaster['normalizedArtifact']; now?: string }): IdentityResolution {
    const core = { schemaVersion: 'character-identity-master-1' as const, identityId: `${input.draftId}-identity`, prompt: input.spec.prompt, negativePrompt: input.spec.negativePrompt, referenceResponsibility: input.responsibility, originalArtifact: input.originalArtifact, normalizedArtifact: input.normalizedArtifact, selectedContent: [...new Set(input.spec.references.flatMap((entry) => entry.responsibilities))].sort(), dependencyHash: workspaceHash({ specRevision: input.spec.revision, original: input.originalArtifact?.sha256 ?? null, normalized: input.normalizedArtifact?.sha256 ?? null }), status: input.status };
    const master = parseCharacterIdentityMaster({ ...core, revision: workspaceHash(core) }); this.repository.commitMaster({ commandId: input.commandId, draftId: input.draftId, master, now: input.now }); return { spec: input.spec, master, dependencyChange: null };
  }

  private replaceResolvedAtomic(input: { commandId: string; draftId: string; prompt: string; negativePrompt: string; sourceMode: IdentitySpec['sourceMode']; status: 'available'|'skipped'|'unknown'; responsibility: CharacterIdentityMaster['referenceResponsibility']; references: IdentityReference[]; originalArtifact: CharacterIdentityMaster['originalArtifact']; normalizedArtifact: CharacterIdentityMaster['normalizedArtifact']; artifacts: Array<{ bytes: Uint8Array; mediaType: string }>; now?: string }): IdentityResolution {
    const previous = this.repository.readMaster(input.draftId);
    const specCore = { schemaVersion: 'identity-spec-1' as const, identitySpecId: `${input.draftId}-identity-spec`, draftId: input.draftId, prompt: input.prompt, negativePrompt: input.negativePrompt, sourceMode: input.sourceMode, references: input.references };
    const spec = parseIdentitySpec({ ...specCore, revision: workspaceHash(specCore) });
    const masterCore = { schemaVersion: 'character-identity-master-1' as const, identityId: `${input.draftId}-identity`, prompt: spec.prompt, negativePrompt: spec.negativePrompt, referenceResponsibility: input.responsibility, originalArtifact: input.originalArtifact, normalizedArtifact: input.normalizedArtifact, selectedContent: [...new Set(spec.references.flatMap((entry) => entry.responsibilities))].sort(), dependencyHash: workspaceHash({ specRevision: spec.revision, original: input.originalArtifact?.sha256 ?? null, normalized: input.normalizedArtifact?.sha256 ?? null }), status: input.status };
    const master = parseCharacterIdentityMaster({ ...masterCore, revision: workspaceHash(masterCore) });
    this.repository.commitResolvedAtomic({ commandId: input.commandId, draftId: input.draftId, spec, master, artifacts: input.artifacts, now: input.now });
    if (!previous) return { spec, master, dependencyChange: null };
    const oldMaster = parseCharacterIdentityMaster(previous.payload);
    return { spec, master, dependencyChange: oldMaster.revision === master.revision ? null : { objectRef: `identity:${input.draftId}`, fromRevisionId: oldMaster.revision, toRevisionId: master.revision, changeKind: 'identity-master' } };
  }
}

function artifact(bytes: Uint8Array, mediaType: string) { const sha256 = hashBytes(bytes); return { artifactRef: `cas:${sha256}`, sha256, mediaType, byteLength: bytes.byteLength }; }
function prepareReference(input: { sourceBytes: Uint8Array; mediaType: SupportedImportMediaType; normalizedPngBytes: Uint8Array; sourceLabel: string; responsibilities: ReferenceResponsibility[] }, sourceMode: 'local-import'|'mock-generated') { assertSourceSignature(input.sourceBytes, input.mediaType); const verified = verifyNormalizedImport(input.sourceBytes, input.mediaType, input.normalizedPngBytes); const original = artifact(input.sourceBytes, input.mediaType); const normalized = artifact(verified.pngBytes, 'image/png'); const reference: IdentityReference = { referenceId: `reference-${verified.evidence.rgbaHash.slice('sha256-'.length, 'sha256-'.length + 24)}`, responsibilities: [...input.responsibilities].sort(), originalArtifact: original, normalizedArtifact: normalized, provenance: { kind: sourceMode === 'local-import' ? 'user-local' : 'mock-generated', sourceLabel: safeLabel(input.sourceLabel) }, normalization: { width: verified.evidence.width, height: verified.evidence.height, rgbaHash: verified.evidence.rgbaHash, alphaMode: 'straight', alignment: { x: 0, y: 0, scale: 1 } } }; const artifacts = original.sha256 === normalized.sha256 ? [{ bytes: verified.pngBytes, mediaType: 'image/png' }] : [{ bytes: input.sourceBytes, mediaType: input.mediaType }, { bytes: verified.pngBytes, mediaType: 'image/png' }]; return { reference, original, normalized, artifacts }; }
function safeLabel(value: string) { const label = path.basename(value).replace(/[\u0000-\u001f]/gu, '').slice(0, 160); if (!label) throw Object.assign(new Error('IDENTITY_SOURCE_LABEL_INVALID'), { code: 'IDENTITY_SOURCE_LABEL_INVALID' }); return label; }
function assertSourceSignature(bytes: Uint8Array, mediaType: SupportedImportMediaType) { const ascii = (start: number, length: number) => String.fromCharCode(...bytes.slice(start, start + length)); const png = bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value); const jpeg = bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9; const webp = bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP'; if ((mediaType === 'image/png' && !png) || (mediaType === 'image/jpeg' && !jpeg) || (mediaType === 'image/webp' && !webp)) throw Object.assign(new Error('IDENTITY_SOURCE_SIGNATURE_INVALID'), { code: 'IDENTITY_SOURCE_SIGNATURE_INVALID' }); }
