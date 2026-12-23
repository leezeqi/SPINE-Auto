import { canonicalJson } from '../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { arrayOf, exactKeys, hash, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type GenerationFrameReferences = {
  schemaVersion: 'generation-frame-references-1'; bundleId: string; revision: string;
  projectId: string; templateId: string; profileRevision: string; sourceCaptureRevision: string; sourceColorSha256: string;
  character: { artifact: ArtifactPointer; captureHash: string };
  weapons: Array<{ objectId: string; weaponId: string; name: string; componentIds: string[]; missingComponentIds: string[]; artifact: ArtifactPointer | null; captureHash: string | null }>;
  evidence: ArtifactPointer;
};
export function generationReferencesId(projectId: string, sourceCaptureRevision: string): string { return `generation-references-${workspaceHash([projectId, sourceCaptureRevision]).slice(7, 47)}`; }
export function parseGenerationFrameReferences(value: unknown, path = '$'): GenerationFrameReferences {
  const source = record(value, path); schema(source, 'generation-frame-references-1', path);
  exactKeys(source, ['schemaVersion', 'bundleId', 'revision', 'projectId', 'templateId', 'profileRevision', 'sourceCaptureRevision', 'sourceColorSha256', 'character', 'weapons', 'evidence'], path);
  const character = record(source.character, `${path}.character`); exactKeys(character, ['artifact', 'captureHash'], `${path}.character`);
  const parsed: GenerationFrameReferences = {
    schemaVersion: 'generation-frame-references-1', bundleId: text(source.bundleId, `${path}.bundleId`), revision: hash(source.revision, `${path}.revision`),
    projectId: text(source.projectId, `${path}.projectId`), templateId: text(source.templateId, `${path}.templateId`), profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    sourceCaptureRevision: hash(source.sourceCaptureRevision, `${path}.sourceCaptureRevision`), sourceColorSha256: hash(source.sourceColorSha256, `${path}.sourceColorSha256`),
    character: { artifact: artifact(character.artifact, `${path}.character.artifact`, 'image/png'), captureHash: hash(character.captureHash, `${path}.character.captureHash`) },
    weapons: arrayOf(source.weapons, `${path}.weapons`, (entry, p) => {
      const row = record(entry, p); exactKeys(row, ['objectId', 'weaponId', 'name', 'componentIds', 'missingComponentIds', 'artifact', 'captureHash'], p);
      const componentIds = strings(row.componentIds, `${p}.componentIds`), missingComponentIds = strings(row.missingComponentIds, `${p}.missingComponentIds`);
      if (!componentIds.length || missingComponentIds.some((id) => !componentIds.includes(id)) || (missingComponentIds.length > 0) !== (row.artifact === null) || (row.artifact === null) !== (row.captureHash === null)) throw new Error('GENERATION_REFERENCE_COMPLETENESS_INVALID');
      return { objectId: text(row.objectId, `${p}.objectId`), weaponId: text(row.weaponId, `${p}.weaponId`), name: text(row.name, `${p}.name`), componentIds, missingComponentIds,
        artifact: row.artifact === null ? null : artifact(row.artifact, `${p}.artifact`, 'image/png'), captureHash: row.captureHash === null ? null : hash(row.captureHash, `${p}.captureHash`) };
    }),
    evidence: artifact(source.evidence, `${path}.evidence`, 'application/json'),
  };
  if (parsed.bundleId !== generationReferencesId(parsed.projectId, parsed.sourceCaptureRevision) || new Set(parsed.weapons.map((entry) => entry.objectId)).size !== parsed.weapons.length) throw new Error('GENERATION_REFERENCE_ID_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw new Error('GENERATION_REFERENCE_REVISION_INVALID');
  return parsed;
}
function artifact(value: unknown, path: string, mediaType: string): ArtifactPointer {
  const parsed = parseArtifactPointer(value, path);
  if (parsed.artifactRef !== `cas:${parsed.sha256}` || parsed.mediaType !== mediaType || !parsed.byteLength) throw new Error('GENERATION_REFERENCE_ARTIFACT_INVALID');
  return parsed;
}
function strings(value: unknown, path: string): string[] {
  const items = arrayOf(value, path, text); if (canonicalJson(items) !== canonicalJson([...new Set(items)].sort())) throw new Error('GENERATION_REFERENCE_IDS_INVALID'); return items;
}
