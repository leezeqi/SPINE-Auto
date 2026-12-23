import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type WeaponSegmentRevision = {
  schemaVersion: 'weapon-segment-revision-1';
  segmentId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  weaponId: string;
  ordinal: number;
  componentIds: string[];
  sourceRevision: string;
  artifact: ArtifactPointer;
  placement: { offsetX: number; offsetY: number; anchorX: number; anchorY: number };
  maskSource: 'direct-complete' | 'component-segmentation' | 'template-registration';
  registrationRevision: string | null;
  evidenceRefs: string[];
  userActionId: string;
  createdAt: string;
};

export type WeaponRevision = {
  schemaVersion: 'weapon-revision-1';
  weaponRevisionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  inputHeads: { profileRevision: string; planRevision: string; taskId: string; identityRevision: string | null };
  weaponId: string;
  kind: 'complete' | 'shared-complete' | 'paired' | 'split-composite' | 'projectile' | 'mesh-deformed';
  pixelOwnerId: string;
  componentIds: string[];
  useIds: string[];
  relationIds: string[];
  requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
  master: { sourceRevision: string; artifact: ArtifactPointer; preserved: true };
  segmentRevisionIds: string[];
  assembly: { artifact: ArtifactPointer; width: number; height: number; rgbaHash: string; algorithm: 'ordered-source-over-v1'; technicalStatus: 'pass' };
  productionUnitCount: number;
  policy: { sharedPixelsProducedOnce: boolean; profileComponentOrderApplied: true; planarTemplateMaskAllowed: boolean; contentGateApplied: false };
  replacement: { previousRevision: string | null; replacedSegmentOrdinal: number | null; staleObjectRefs: string[] };
  acceptedByUserActionId: string;
  contentResponsibility: 'user';
  createdAt: string;
};

export function parseWeaponSegmentRevision(value: unknown, path = '$'): WeaponSegmentRevision {
  const source = record(value, path);
  schema(source, 'weapon-segment-revision-1', path);
  exactKeys(source, ['schemaVersion', 'segmentId', 'revision', 'parentRevision', 'draftId', 'weaponId', 'ordinal', 'componentIds', 'sourceRevision', 'artifact', 'placement', 'maskSource', 'registrationRevision', 'evidenceRefs', 'userActionId', 'createdAt'], path);
  const artifact = pngArtifact(source.artifact, `${path}.artifact`);
  const placement = record(source.placement, `${path}.placement`);
  exactKeys(placement, ['offsetX', 'offsetY', 'anchorX', 'anchorY'], `${path}.placement`);
  const maskSource = enumeration(source.maskSource, ['direct-complete', 'component-segmentation', 'template-registration'] as const, `${path}.maskSource`);
  const registrationRevision = source.registrationRevision === null ? null : hash(source.registrationRevision, `${path}.registrationRevision`);
  if ((maskSource === 'template-registration') !== (registrationRevision !== null)) throw weaponContractError('WEAPON_SEGMENT_REGISTRATION_STATE_INVALID');
  const parsed: WeaponSegmentRevision = {
    schemaVersion: 'weapon-segment-revision-1',
    segmentId: text(source.segmentId, `${path}.segmentId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    weaponId: text(source.weaponId, `${path}.weaponId`),
    ordinal: integer(source.ordinal, `${path}.ordinal`, 0),
    componentIds: sortedStrings(source.componentIds, `${path}.componentIds`),
    sourceRevision: hash(source.sourceRevision, `${path}.sourceRevision`),
    artifact,
    placement: {
      offsetX: integer(placement.offsetX, `${path}.placement.offsetX`, 0),
      offsetY: integer(placement.offsetY, `${path}.placement.offsetY`, 0),
      anchorX: finite(placement.anchorX, `${path}.placement.anchorX`),
      anchorY: finite(placement.anchorY, `${path}.placement.anchorY`),
    },
    maskSource,
    registrationRevision,
    evidenceRefs: sortedStrings(source.evidenceRefs, `${path}.evidenceRefs`),
    userActionId: text(source.userActionId, `${path}.userActionId`),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.componentIds.length < 1) throw weaponContractError('WEAPON_SEGMENT_COMPONENT_REQUIRED');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw weaponContractError('WEAPON_SEGMENT_REVISION_INVALID');
  return parsed;
}

export function parseWeaponRevision(value: unknown, path = '$'): WeaponRevision {
  const source = record(value, path);
  schema(source, 'weapon-revision-1', path);
  exactKeys(source, ['schemaVersion', 'weaponRevisionId', 'revision', 'parentRevision', 'draftId', 'inputHeads', 'weaponId', 'kind', 'pixelOwnerId', 'componentIds', 'useIds', 'relationIds', 'requirement', 'master', 'segmentRevisionIds', 'assembly', 'productionUnitCount', 'policy', 'replacement', 'acceptedByUserActionId', 'contentResponsibility', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`);
  exactKeys(heads, ['profileRevision', 'planRevision', 'taskId', 'identityRevision'], `${path}.inputHeads`);
  const master = record(source.master, `${path}.master`);
  exactKeys(master, ['sourceRevision', 'artifact', 'preserved'], `${path}.master`);
  if (master.preserved !== true) throw weaponContractError('WEAPON_MASTER_PRESERVATION_REQUIRED');
  const assembly = record(source.assembly, `${path}.assembly`);
  exactKeys(assembly, ['artifact', 'width', 'height', 'rgbaHash', 'algorithm', 'technicalStatus'], `${path}.assembly`);
  const policy = record(source.policy, `${path}.policy`);
  exactKeys(policy, ['sharedPixelsProducedOnce', 'profileComponentOrderApplied', 'planarTemplateMaskAllowed', 'contentGateApplied'], `${path}.policy`);
  if (typeof policy.sharedPixelsProducedOnce !== 'boolean' || typeof policy.planarTemplateMaskAllowed !== 'boolean' || policy.profileComponentOrderApplied !== true || policy.contentGateApplied !== false) throw weaponContractError('WEAPON_POLICY_INVALID');
  const replacement = record(source.replacement, `${path}.replacement`);
  exactKeys(replacement, ['previousRevision', 'replacedSegmentOrdinal', 'staleObjectRefs'], `${path}.replacement`);
  const kind = enumeration(source.kind, ['complete', 'shared-complete', 'paired', 'split-composite', 'projectile', 'mesh-deformed'] as const, `${path}.kind`);
  const segmentRevisionIds = arrayOf(source.segmentRevisionIds, `${path}.segmentRevisionIds`, (entry, entryPath) => hash(entry, entryPath));
  if (segmentRevisionIds.length < 1 || new Set(segmentRevisionIds).size !== segmentRevisionIds.length) throw weaponContractError('WEAPON_SEGMENT_REVISIONS_INVALID');
  const parsed: WeaponRevision = {
    schemaVersion: 'weapon-revision-1',
    weaponRevisionId: text(source.weaponRevisionId, `${path}.weaponRevisionId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    inputHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`),
      planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`),
      taskId: text(heads.taskId, `${path}.inputHeads.taskId`),
      identityRevision: heads.identityRevision === null ? null : hash(heads.identityRevision, `${path}.inputHeads.identityRevision`),
    },
    weaponId: text(source.weaponId, `${path}.weaponId`),
    kind,
    pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    componentIds: sortedStrings(source.componentIds, `${path}.componentIds`),
    useIds: sortedStrings(source.useIds, `${path}.useIds`),
    relationIds: sortedStrings(source.relationIds, `${path}.relationIds`),
    requirement: enumeration(source.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${path}.requirement`),
    master: { sourceRevision: hash(master.sourceRevision, `${path}.master.sourceRevision`), artifact: pngArtifact(master.artifact, `${path}.master.artifact`), preserved: true },
    segmentRevisionIds,
    assembly: {
      artifact: pngArtifact(assembly.artifact, `${path}.assembly.artifact`),
      width: integer(assembly.width, `${path}.assembly.width`, 1),
      height: integer(assembly.height, `${path}.assembly.height`, 1),
      rgbaHash: hash(assembly.rgbaHash, `${path}.assembly.rgbaHash`),
      algorithm: enumeration(assembly.algorithm, ['ordered-source-over-v1'] as const, `${path}.assembly.algorithm`),
      technicalStatus: enumeration(assembly.technicalStatus, ['pass'] as const, `${path}.assembly.technicalStatus`),
    },
    productionUnitCount: integer(source.productionUnitCount, `${path}.productionUnitCount`, 1),
    policy: {
      sharedPixelsProducedOnce: policy.sharedPixelsProducedOnce,
      profileComponentOrderApplied: true,
      planarTemplateMaskAllowed: policy.planarTemplateMaskAllowed,
      contentGateApplied: false,
    },
    replacement: {
      previousRevision: replacement.previousRevision === null ? null : hash(replacement.previousRevision, `${path}.replacement.previousRevision`),
      replacedSegmentOrdinal: replacement.replacedSegmentOrdinal === null ? null : integer(replacement.replacedSegmentOrdinal, `${path}.replacement.replacedSegmentOrdinal`, 0),
      staleObjectRefs: sortedStrings(replacement.staleObjectRefs, `${path}.replacement.staleObjectRefs`),
    },
    acceptedByUserActionId: text(source.acceptedByUserActionId, `${path}.acceptedByUserActionId`),
    contentResponsibility: enumeration(source.contentResponsibility, ['user'] as const, `${path}.contentResponsibility`),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (
    parsed.componentIds.length < 1 || parsed.productionUnitCount !== parsed.segmentRevisionIds.length
    || (kind === 'shared-complete' && (!parsed.policy.sharedPixelsProducedOnce || parsed.productionUnitCount !== 1))
    || (kind === 'mesh-deformed' && parsed.policy.planarTemplateMaskAllowed)
    || (parsed.parentRevision === null) !== (parsed.replacement.previousRevision === null)
    || (parsed.parentRevision !== parsed.replacement.previousRevision)
    || (parsed.parentRevision === null && (parsed.replacement.replacedSegmentOrdinal !== null || parsed.replacement.staleObjectRefs.length !== 0))
  ) {
    throw weaponContractError('WEAPON_REVISION_STATE_INVALID');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw weaponContractError('WEAPON_REVISION_HASH_INVALID');
  return parsed;
}

function pngArtifact(value: unknown, path: string): ArtifactPointer {
  const artifact = parseArtifactPointer(value, path);
  if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') throw weaponContractError('WEAPON_ARTIFACT_INVALID');
  return artifact;
}

function sortedStrings(value: unknown, path: string): string[] {
  const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath));
  if (values.join('\0') !== [...new Set(values)].sort().join('\0')) throw weaponContractError('WEAPON_STRING_ORDER_INVALID');
  return values;
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw weaponContractError(`WEAPON_NUMBER_INVALID:${path}`);
  return value;
}

export function weaponContractError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
