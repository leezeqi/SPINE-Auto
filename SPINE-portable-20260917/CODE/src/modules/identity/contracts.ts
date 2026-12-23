import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { arrayOf, enumeration, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export const REFERENCE_RESPONSIBILITIES = ['identity', 'material', 'pose', 'style', 'weapon'] as const;
export type ReferenceResponsibility = typeof REFERENCE_RESPONSIBILITIES[number];

export type IdentityReference = {
  referenceId: string;
  responsibilities: ReferenceResponsibility[];
  originalArtifact: ArtifactPointer;
  normalizedArtifact: ArtifactPointer;
  provenance: { kind: 'user-local' | 'mock-generated'; sourceLabel: string };
  normalization: { width: number; height: number; rgbaHash: string; alphaMode: 'straight'; alignment: { x: number; y: number; scale: number } };
};

export type IdentitySpec = {
  schemaVersion: 'identity-spec-1';
  identitySpecId: string;
  draftId: string;
  revision: string;
  prompt: string;
  negativePrompt: string;
  sourceMode: 'prompt-only' | 'local-import' | 'mock-generated' | 'skip';
  references: IdentityReference[];
};

export function parseIdentitySpec(value: unknown, path = '$'): IdentitySpec {
  const source = record(value, path); schema(source, 'identity-spec-1', path);
  exactKeys(source, ['schemaVersion', 'identitySpecId', 'draftId', 'revision', 'prompt', 'negativePrompt', 'sourceMode', 'references'], path);
  const references = arrayOf(source.references, `${path}.references`, parseReference);
  const sorted = [...references].sort((left, right) => compareUnicodeCodePoints(left.referenceId, right.referenceId));
  if (canonicalJson(references) !== canonicalJson(sorted) || new Set(references.map((entry) => entry.referenceId)).size !== references.length) throw identityError('IDENTITY_REFERENCE_ORDER_INVALID');
  const sourceMode = enumeration(source.sourceMode, ['prompt-only', 'local-import', 'mock-generated', 'skip'] as const, `${path}.sourceMode`);
  if ((sourceMode === 'local-import' || sourceMode === 'mock-generated') !== (references.length > 0)) throw identityError('IDENTITY_REFERENCE_MODE_INVALID');
  const parsed = { schemaVersion: 'identity-spec-1' as const, identitySpecId: text(source.identitySpecId, `${path}.identitySpecId`), draftId: text(source.draftId, `${path}.draftId`), revision: hash(source.revision, `${path}.revision`), prompt: text(source.prompt, `${path}.prompt`, true), negativePrompt: text(source.negativePrompt, `${path}.negativePrompt`, true), sourceMode, references };
  const { revision: _revision, ...core } = parsed;
  if (parsed.revision !== workspaceHash(core)) throw identityError('IDENTITY_SPEC_REVISION_INVALID');
  return parsed;
}

function parseReference(value: unknown, path: string): IdentityReference {
  const source = record(value, path); exactKeys(source, ['referenceId', 'responsibilities', 'originalArtifact', 'normalizedArtifact', 'provenance', 'normalization'], path);
  const responsibilities = arrayOf(source.responsibilities, `${path}.responsibilities`, (entry, entryPath) => enumeration(entry, REFERENCE_RESPONSIBILITIES, entryPath));
  const sortedResponsibilities = [...responsibilities].sort(compareUnicodeCodePoints);
  if (canonicalJson(responsibilities) !== canonicalJson(sortedResponsibilities) || new Set(responsibilities).size !== responsibilities.length || responsibilities.length < 1) throw identityError('IDENTITY_RESPONSIBILITY_ORDER_INVALID');
  const provenance = record(source.provenance, `${path}.provenance`); exactKeys(provenance, ['kind', 'sourceLabel'], `${path}.provenance`);
  const normalization = record(source.normalization, `${path}.normalization`); exactKeys(normalization, ['width', 'height', 'rgbaHash', 'alphaMode', 'alignment'], `${path}.normalization`);
  const alignment = record(normalization.alignment, `${path}.normalization.alignment`); exactKeys(alignment, ['x', 'y', 'scale'], `${path}.normalization.alignment`);
  const width = positiveInteger(normalization.width, 'IDENTITY_WIDTH_INVALID'); const height = positiveInteger(normalization.height, 'IDENTITY_HEIGHT_INVALID');
  const x = finite(alignment.x, 'IDENTITY_ALIGNMENT_INVALID'); const y = finite(alignment.y, 'IDENTITY_ALIGNMENT_INVALID'); const scale = finite(alignment.scale, 'IDENTITY_ALIGNMENT_INVALID');
  if (scale <= 0) throw identityError('IDENTITY_ALIGNMENT_INVALID');
  return { referenceId: text(source.referenceId, `${path}.referenceId`), responsibilities, originalArtifact: parseArtifactPointer(source.originalArtifact, `${path}.originalArtifact`), normalizedArtifact: parseArtifactPointer(source.normalizedArtifact, `${path}.normalizedArtifact`), provenance: { kind: enumeration(provenance.kind, ['user-local', 'mock-generated'] as const, `${path}.provenance.kind`), sourceLabel: text(provenance.sourceLabel, `${path}.provenance.sourceLabel`) }, normalization: { width, height, rgbaHash: hash(normalization.rgbaHash, `${path}.normalization.rgbaHash`), alphaMode: enumeration(normalization.alphaMode, ['straight'] as const, `${path}.normalization.alphaMode`), alignment: { x, y, scale } } };
}

function positiveInteger(value: unknown, code: string): number { if (!Number.isSafeInteger(value) || Number(value) < 1) throw identityError(code); return Number(value); }
function finite(value: unknown, code: string): number { if (typeof value !== 'number' || !Number.isFinite(value)) throw identityError(code); return value; }
function identityError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
