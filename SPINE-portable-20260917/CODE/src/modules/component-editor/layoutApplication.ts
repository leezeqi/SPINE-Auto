import type { CutSource, KeepMask, MappedPart, PartBinding, Rect, SourceKey } from './cutSession.ts';
import type { ProjectPartRecord, ProjectRecord, ReadyImageRecord } from '../role-production-workbench/projectDb.ts';

export type LayoutOrigin =
  | { kind: 'manual'; layoutId: null; layoutVersion: null; pageId: null; layoutSourceImageId: string }
  | { kind: 'reference-board'; layoutId: string; layoutVersion: number; pageId: string; layoutSourceImageId: string };
export type LayoutApplicationRegion = { regionId: string; relativeRect: Rect; binding: PartBinding | null; referencePlacement?: MappedPart['referencePlacement'] };
export type LayoutApplicationDraft = {
  applicationId: string;
  editRevision: number;
  targetSource: SourceKey;
  origin: LayoutOrigin;
  regions: LayoutApplicationRegion[];
  selectedRegionIds: string[];
  mask: KeepMask;
};
export type LayoutApplicationRecord = Omit<LayoutApplicationDraft, 'mask'> & {
  projectId: string;
  targetImageId: string;
  version: number;
  maskBlobId: string;
  maskHash: string;
  contentHash: string;
  createdAt: number;
};
export type SavedLayoutCandidate =
  | { kind: 'reference-board'; layoutId: string; layoutVersion: number; pageId: string }
  | { kind: 'application'; applicationId: string; version: number };
export type ReferenceBoardPageCandidate = {
  origin: Extract<LayoutOrigin, { kind: 'reference-board' }>;
  source: SourceKey;
  createdAt: number;
  regionCount: number;
  label: string;
};
export type LayoutCutEditorState = {
  project: ProjectRecord;
  image: ReadyImageRecord;
  source: CutSource;
  applications: LayoutApplicationRecord[];
  layouts: ReferenceBoardPageCandidate[];
  projectParts: ProjectPartRecord[];
};
export type SaveLayoutApplicationOptions = { expectedProjectRevision: number; expectedVersion: number; signal?: AbortSignal };

/** A new manual origin is the actual original target; explicit reuse keeps that origin unchanged. */
export function createLayoutApplicationDraft(targetSource: SourceKey): LayoutApplicationDraft {
  const source = structuredClone(targetSource);
  return { applicationId: `layout-application-${crypto.randomUUID()}`, editRevision: 0, targetSource: source,
    origin: { kind: 'manual', layoutId: null, layoutVersion: null, pageId: null, layoutSourceImageId: source.imageId },
    regions: [], selectedRegionIds: [], mask: { source: { ...source }, kind: 'retention', data: new Uint8Array(source.width * source.height).fill(255) } };
}
