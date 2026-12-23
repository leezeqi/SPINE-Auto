import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, enumeration, exactKeys, finite, hash, nullableText, record, schema, text } from '../contracts/validation.ts';
import { candidateManifestEntityId } from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type CandidateManifestEntryV1 = {
  candidateId: string;
  framePresetId: string;
  captureSpecHash: string;
  targetComponentIds: string[];
  scoreInput: {
    coverageCount: number;
    alphaPixelCount: number;
    occlusionScore: number;
    tieBreak: string;
  };
  screeningEvidenceRef: string;
  validationRevision: string | null;
  noAbReason: 'runtime-manual-isolation' | 'source-fallback' | 'resource-unavailable' | null;
  decision: 'selected' | 'excluded' | 'manual-only';
};

export type CandidateManifestV1 = {
  schemaVersion: 'candidate-manifest-1';
  manifestId: string;
  revision: string;
  templateId: string;
  assetFingerprint: string;
  profileRevision: string;
  profileContentHash: string;
  compilerVersion: string;
  compilerFingerprint: string;
  candidates: CandidateManifestEntryV1[];
  status: 'draft' | 'final';
};

export function parseCandidateManifestV1(value: unknown, path = '$'): CandidateManifestV1 {
  const source = record(value, path);
  schema(source, 'candidate-manifest-1', path);
  exactKeys(source, ['schemaVersion','manifestId','revision','templateId','assetFingerprint','profileRevision','profileContentHash','compilerVersion','compilerFingerprint','candidates','status'], path);
  const candidates = arrayOf(source.candidates, `${path}.candidates`, parseCandidate);
  if (candidates.length < 1 || new Set(candidates.map((entry) => entry.candidateId)).size !== candidates.length) {
    throw candidateError('CANDIDATE_MANIFEST_CANDIDATES_INVALID');
  }
  const sorted = [...candidates].sort((left, right) => compareUnicodeCodePoints(left.candidateId, right.candidateId));
  if (candidates.some((entry, index) => entry.candidateId !== sorted[index].candidateId)) {
    throw candidateError('CANDIDATE_MANIFEST_ORDER_INVALID');
  }
  const parsed: CandidateManifestV1 = {
    schemaVersion: 'candidate-manifest-1',
    manifestId: text(source.manifestId, `${path}.manifestId`),
    revision: hash(source.revision, `${path}.revision`),
    templateId: text(source.templateId, `${path}.templateId`),
    assetFingerprint: hash(source.assetFingerprint, `${path}.assetFingerprint`),
    profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    profileContentHash: hash(source.profileContentHash, `${path}.profileContentHash`),
    compilerVersion: text(source.compilerVersion, `${path}.compilerVersion`),
    compilerFingerprint: hash(source.compilerFingerprint, `${path}.compilerFingerprint`),
    candidates,
    status: enumeration(source.status, ['draft','final'] as const, `${path}.status`),
  };
  if (parsed.manifestId !== candidateManifestEntityId(parsed.templateId)) {
    throw candidateError('CANDIDATE_MANIFEST_ENTITY_ID_INVALID');
  }
  if (parsed.status === 'final' && parsed.candidates.some((entry) => !isClosedFinalCandidate(entry))) {
    throw candidateError('CANDIDATE_MANIFEST_EVIDENCE_INCOMPLETE');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw candidateError('CANDIDATE_MANIFEST_REVISION_INVALID');
  return parsed;
}

function parseCandidate(value: unknown, path: string): CandidateManifestEntryV1 {
  const source = record(value, path);
  exactKeys(source, ['candidateId','framePresetId','captureSpecHash','targetComponentIds','scoreInput','screeningEvidenceRef','validationRevision','noAbReason','decision'], path);
  const score = record(source.scoreInput, `${path}.scoreInput`);
  exactKeys(score, ['coverageCount','alphaPixelCount','occlusionScore','tieBreak'], `${path}.scoreInput`);
  const targetComponentIds = arrayOf(source.targetComponentIds, `${path}.targetComponentIds`, (entry, entryPath) => text(entry, entryPath));
  const sortedTargets = [...targetComponentIds].sort(compareUnicodeCodePoints);
  if (new Set(targetComponentIds).size !== targetComponentIds.length || targetComponentIds.some((entry, index) => entry !== sortedTargets[index])) {
    throw candidateError('CANDIDATE_MANIFEST_TARGETS_INVALID');
  }
  const validationRevision = source.validationRevision === null ? null : hash(source.validationRevision, `${path}.validationRevision`);
  const noAbReason = source.noAbReason === null ? null : enumeration(source.noAbReason, ['runtime-manual-isolation','source-fallback','resource-unavailable'] as const, `${path}.noAbReason`);
  return {
    candidateId: text(source.candidateId, `${path}.candidateId`),
    framePresetId: text(source.framePresetId, `${path}.framePresetId`),
    captureSpecHash: hash(source.captureSpecHash, `${path}.captureSpecHash`),
    targetComponentIds,
    scoreInput: {
      coverageCount: nonNegativeInteger(score.coverageCount, `${path}.scoreInput.coverageCount`),
      alphaPixelCount: nonNegativeInteger(score.alphaPixelCount, `${path}.scoreInput.alphaPixelCount`),
      occlusionScore: finite(score.occlusionScore, `${path}.scoreInput.occlusionScore`),
      tieBreak: text(score.tieBreak, `${path}.scoreInput.tieBreak`),
    },
    screeningEvidenceRef: text(source.screeningEvidenceRef, `${path}.screeningEvidenceRef`),
    validationRevision,
    noAbReason,
    decision: enumeration(source.decision, ['selected','excluded','manual-only'] as const, `${path}.decision`),
  };
}

function isClosedFinalCandidate(entry: CandidateManifestEntryV1): boolean {
  if (!entry.screeningEvidenceRef.startsWith('cas:sha256-')) return false;
  if (entry.noAbReason === 'resource-unavailable') return entry.decision === 'excluded' && entry.validationRevision === null;
  if (entry.decision === 'selected') return entry.validationRevision !== null && entry.noAbReason === null;
  if (entry.decision === 'manual-only') return entry.validationRevision === null && entry.noAbReason !== null;
  return entry.validationRevision === null && entry.noAbReason !== null;
}

function nonNegativeInteger(value: unknown, path: string): number {
  const parsed = finite(value, path);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw candidateError(`CANDIDATE_MANIFEST_SCORE_INVALID:${path}`);
  return parsed;
}

function candidateError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
