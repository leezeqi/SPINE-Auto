import { exactKeys, hash, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type ProjectMetadataV1 = {
  schemaVersion: 'project-metadata-1';
  metadataId: string;
  revision: string;
  parentRevision: string | null;
  projectId: string;
  displayName: string;
  createdAt: string;
  deletedAt?: string | null;
};

export function parseProjectMetadataV1(value: unknown, path = '$'): ProjectMetadataV1 {
  const source = record(value, path);
  schema(source, 'project-metadata-1', path);
  exactKeys(source, ['schemaVersion', 'metadataId', 'revision', 'parentRevision', 'projectId', 'displayName', 'createdAt', ...('deletedAt' in source ? ['deletedAt'] : [])], path);
  const parsed: ProjectMetadataV1 = {
    schemaVersion: 'project-metadata-1',
    metadataId: text(source.metadataId, `${path}.metadataId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    projectId: text(source.projectId, `${path}.projectId`),
    displayName: text(source.displayName, `${path}.displayName`),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
    ...('deletedAt' in source ? { deletedAt: source.deletedAt === null ? null : isoUtc(source.deletedAt, `${path}.deletedAt`) } : {}),
  };
  if (parsed.metadataId !== projectMetadataEntityId(parsed.projectId) || parsed.displayName.trim() !== parsed.displayName || parsed.displayName.length > 80) throw projectMetadataError('PROJECT_DISPLAY_NAME_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw projectMetadataError('PROJECT_METADATA_REVISION_INVALID');
  return parsed;
}

export function projectMetadataEntityId(projectId: string) {
  return `project-metadata-${workspaceHash(projectId).slice(7, 47)}`;
}

export function projectMetadataError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
