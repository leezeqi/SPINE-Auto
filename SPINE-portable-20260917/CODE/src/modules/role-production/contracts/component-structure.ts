import { canonicalJson } from '../../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../../contracts/domain.ts';
import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../../contracts/validation.ts';
import { workspaceHash } from '../../workspace-kernel/contracts.ts';
import type { TemplateProductionProfile } from './profile.ts';
import type { ComponentViewRequirement } from './component-view-requirement.ts';

export type ComponentStructureIdentity = {
  schemaVersion: 'component-structure-identity-1';
  structureId: string;
  revision: string;
  parentRevision: string | null;
  templateId: string;
  profileRevision: string;
  componentId: string;
  pixelOwnerId: string;
  useIds: string[];
  status: 'proposal' | 'reviewed' | 'ambiguous';
  meaning: {
    part: string; includes: string[]; excludes: string[];
    side: 'left' | 'right' | 'center' | 'bilateral' | 'not-applicable' | 'unknown';
    depth: 'front' | 'back' | 'both' | 'not-applicable' | 'unknown';
    proximalAnchor: string | null; distalAnchor: string | null;
    adjacentComponentIds: string[];
    boundaryKind: 'visible' | 'structural-seam' | 'occluded' | 'mixed';
  };
  evidence: {
    componentImage: ArtifactPointer;
    frames: Array<{ captureRevision: string; useIds: string[]; fullFrame: ArtifactPointer; highlight: ArtifactPointer; context: ArtifactPointer }>;
  };
  review: { reviewer: string; reviewedAt: string; notes: string } | null;
};

export function componentStructureId(templateId: string, componentId: string): string {
  return `component-structure-${workspaceHash([templateId, componentId]).slice(7, 47)}`;
}

export function parseComponentStructureIdentity(value: unknown, path = '$'): ComponentStructureIdentity {
  const source = record(value, path); schema(source, 'component-structure-identity-1', path);
  exactKeys(source, ['schemaVersion', 'structureId', 'revision', 'parentRevision', 'templateId', 'profileRevision', 'componentId', 'pixelOwnerId', 'useIds', 'status', 'meaning', 'evidence', 'review'], path);
  const meaning = record(source.meaning, `${path}.meaning`);
  exactKeys(meaning, ['part', 'includes', 'excludes', 'side', 'depth', 'proximalAnchor', 'distalAnchor', 'adjacentComponentIds', 'boundaryKind'], `${path}.meaning`);
  const evidence = record(source.evidence, `${path}.evidence`);
  exactKeys(evidence, ['componentImage', 'frames'], `${path}.evidence`);
  const review = source.review === null ? null : record(source.review, `${path}.review`);
  if (review) exactKeys(review, ['reviewer', 'reviewedAt', 'notes'], `${path}.review`);
  const parsed: ComponentStructureIdentity = {
    schemaVersion: 'component-structure-identity-1', structureId: text(source.structureId, `${path}.structureId`),
    revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    templateId: text(source.templateId, `${path}.templateId`), profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    componentId: text(source.componentId, `${path}.componentId`), pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    useIds: strings(source.useIds, `${path}.useIds`), status: enumeration(source.status, ['proposal', 'reviewed', 'ambiguous'] as const, `${path}.status`),
    meaning: {
      part: text(meaning.part, `${path}.meaning.part`), includes: strings(meaning.includes, `${path}.meaning.includes`), excludes: strings(meaning.excludes, `${path}.meaning.excludes`),
      side: enumeration(meaning.side, ['left', 'right', 'center', 'bilateral', 'not-applicable', 'unknown'] as const, `${path}.meaning.side`),
      depth: enumeration(meaning.depth, ['front', 'back', 'both', 'not-applicable', 'unknown'] as const, `${path}.meaning.depth`),
      proximalAnchor: meaning.proximalAnchor === null ? null : text(meaning.proximalAnchor, `${path}.meaning.proximalAnchor`),
      distalAnchor: meaning.distalAnchor === null ? null : text(meaning.distalAnchor, `${path}.meaning.distalAnchor`),
      adjacentComponentIds: strings(meaning.adjacentComponentIds, `${path}.meaning.adjacentComponentIds`),
      boundaryKind: enumeration(meaning.boundaryKind, ['visible', 'structural-seam', 'occluded', 'mixed'] as const, `${path}.meaning.boundaryKind`),
    },
    evidence: {
      componentImage: artifact(evidence.componentImage, `${path}.evidence.componentImage`, 'image/png'),
      frames: arrayOf(evidence.frames, `${path}.evidence.frames`, (entry, p) => {
        const frame = record(entry, p); exactKeys(frame, ['captureRevision', 'useIds', 'fullFrame', 'highlight', 'context'], p);
        return { captureRevision: hash(frame.captureRevision, `${p}.captureRevision`), useIds: strings(frame.useIds, `${p}.useIds`),
          fullFrame: artifact(frame.fullFrame, `${p}.fullFrame`, 'image/png'), highlight: artifact(frame.highlight, `${p}.highlight`, 'image/png'), context: artifact(frame.context, `${p}.context`, 'application/json') };
      }),
    },
    review: review ? { reviewer: text(review.reviewer, `${path}.review.reviewer`), reviewedAt: isoUtc(review.reviewedAt, `${path}.review.reviewedAt`), notes: text(review.notes, `${path}.review.notes`) } : null,
  };
  if (parsed.structureId !== componentStructureId(parsed.templateId, parsed.componentId) || !parsed.useIds.length
    || !parsed.meaning.includes.length || parsed.meaning.includes.some((entry) => parsed.meaning.excludes.includes(entry))
    || parsed.meaning.adjacentComponentIds.includes(parsed.componentId)) throw new Error('COMPONENT_STRUCTURE_IDENTITY_INVALID');
  const frames = parsed.evidence.frames;
  if (frames.length !== new Set(frames.map((entry) => entry.captureRevision)).size
    || frames.some((entry) => !entry.useIds.length || entry.useIds.some((id) => !parsed.useIds.includes(id)) || entry.fullFrame.sha256 === entry.highlight.sha256)) throw new Error('COMPONENT_STRUCTURE_FRAME_EVIDENCE_INVALID');
  if (parsed.status === 'reviewed' && (!parsed.review || !frames.length || parsed.meaning.side === 'unknown' || parsed.meaning.depth === 'unknown')) throw new Error('COMPONENT_STRUCTURE_REVIEW_INCOMPLETE');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw new Error('COMPONENT_STRUCTURE_REVISION_INVALID');
  return parsed;
}

export function assertComponentStructureBinding(value: ComponentStructureIdentity, profile: TemplateProductionProfile, requirement?: ComponentViewRequirement): void {
  const component = profile.deliveryComponents.find((entry) => entry.componentId === value.componentId);
  if (value.templateId !== profile.templateId || value.profileRevision !== profile.profileRevision || !component
    || value.pixelOwnerId !== component.pixelOwnerId || canonicalJson(value.useIds) !== canonicalJson(component.useIds)
    || value.meaning.adjacentComponentIds.some((id) => !profile.deliveryComponents.some((entry) => entry.componentId === id))) throw new Error('COMPONENT_STRUCTURE_PROFILE_MISMATCH');
  if (requirement && (requirement.templateId !== value.templateId || requirement.componentId !== value.componentId
    || requirement.pixelOwnerKey !== value.pixelOwnerId || !requirement.attachmentUseRefs.length
    || requirement.attachmentUseRefs.some((id) => !value.useIds.includes(id)))) throw new Error('COMPONENT_STRUCTURE_REQUIREMENT_MISMATCH');
}

export function componentStructureArtifacts(value: ComponentStructureIdentity): ArtifactPointer[] {
  return [value.evidence.componentImage, ...value.evidence.frames.flatMap((entry) => [entry.fullFrame, entry.highlight, entry.context])];
}

export function assertComponentStructureFrameContext(value: unknown, identity: ComponentStructureIdentity, frame: ComponentStructureIdentity['evidence']['frames'][number]): void {
  const source = record(value, '$context'); schema(source, 'component-structure-frame-context-1', '$context');
  exactKeys(source, ['schemaVersion', 'templateId', 'componentId', 'captureRevision', 'componentImageSha256', 'frameImageSha256', 'highlightSha256', 'uses'], '$context');
  if (source.templateId !== identity.templateId || source.componentId !== identity.componentId || source.captureRevision !== frame.captureRevision
    || source.componentImageSha256 !== identity.evidence.componentImage.sha256 || source.frameImageSha256 !== frame.fullFrame.sha256 || source.highlightSha256 !== frame.highlight.sha256) throw new Error('COMPONENT_STRUCTURE_CONTEXT_MISMATCH');
  const uses = arrayOf(source.uses, '$context.uses', (entry, p) => {
    const use = record(entry, p); exactKeys(use, ['useId', 'slotName', 'boneName', 'parentBoneNames', 'drawOrder'], p);
    text(use.slotName, `${p}.slotName`); text(use.boneName, `${p}.boneName`);
    arrayOf(use.parentBoneNames, `${p}.parentBoneNames`, text); integer(use.drawOrder, `${p}.drawOrder`, 0);
    return text(use.useId, `${p}.useId`);
  });
  if (canonicalJson(uses) !== canonicalJson(frame.useIds)) throw new Error('COMPONENT_STRUCTURE_CONTEXT_USES_MISMATCH');
}

function strings(value: unknown, path: string): string[] {
  const parsed = arrayOf(value, path, text);
  if (canonicalJson(parsed) !== canonicalJson([...new Set(parsed)].sort())) throw new Error('COMPONENT_STRUCTURE_STRING_ORDER_INVALID');
  return parsed;
}
function artifact(value: unknown, path: string, mediaType: string): ArtifactPointer {
  const parsed = parseArtifactPointer(value, path);
  if (parsed.mediaType !== mediaType || !parsed.byteLength || parsed.artifactRef !== `cas:${parsed.sha256}`) throw new Error('COMPONENT_STRUCTURE_ARTIFACT_INVALID');
  return parsed;
}
