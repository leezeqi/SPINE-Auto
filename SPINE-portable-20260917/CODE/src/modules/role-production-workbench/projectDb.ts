import Dexie, { type EntityTable, type Table } from 'dexie';
import type { FrameCaptureResult, FramePoseSnapshot } from '../frame-capture/contracts.ts';
import type { SlicePlanDraft, SliceOutputPart } from '../image-generation/slicePlanContracts.ts';
import type { ExportManifestRecord, ReferenceBoardRecord } from './referenceBoardRepository.ts';
import type { BoardItem, BoardRegion, BoardSource } from '../image-generation/referenceBoardContracts.ts';
import type { LayoutApplicationRecord } from '../component-editor/layoutApplication.ts';
import type { WorkflowCollection, WorkflowGenerationSnapshot, WorkflowReceiptRecord, WorkflowState, WorkflowViewRecord } from './workflowContracts.ts';
import type { StoredWorkflowAutoState } from './workflowAutoStateRepository.ts';
import type { CutoutDocument, CutoutWorkingVersion, CutoutSplitState } from './cutoutWorkspaceRepository.ts';

import type { PreparedWorkingImage, SourceKey } from '../image-processing/workSource.ts';
import type {
  Anchor,
  CutSnapshot,
  Matrix,
  PartBinding,
  Rect,
} from '../component-editor/cutSession.ts';

export const PROJECT_DB_NAME = 'spine-local-projects';

export type ProjectMode = 'new-character' | 'template';

export interface ProjectRecord {
  lifecycle?: ImageLifecycle;
  trashedAt?: number | null;
  workflow?: WorkflowState;
  projectId: string;
  name: string;
  mode: ProjectMode;
  templateId: string | null;
  templateVersion: string | null;
  /** Absent on pre-template projects; never inferred from a newer catalog. */
  runtimeSetId?: string | null;
  selectedFrameIds?: string[];
  selectedSlicePlan?: { planId: string; version: number };
  selectedExportManifest?: { manifestId: string; version: number };
  selectedReferenceBoards?: { slice?: { layoutId: string; version: number }; export?: { layoutId: string; version: number } };
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export type ImageKind =
  | 'source-frame'
  | 'uploaded-reference'
  | 'layout-reference'
  | 'character'
  | 'three-view'
  | 'character-slice'
  | 'export-components'
  | 'weapon-reference'
  | 'weapon'
  | 'whole-image-version'
  | 'component-output';
export type ImageLifecycle = 'active' | 'trashed';
export type WorkingImageConversion = PreparedWorkingImage['conversion'];
export type WorkingImageNormalization = PreparedWorkingImage['normalization'];

export interface FrameSourceDetails {
  kind: 'frame';
  templateId: string;
  templateVersion: string;
  runtimeSetId: string;
  capture: Omit<FrameCaptureResult, 'color' | 'alpha' | 'slotId'> & {
    color: Omit<FrameCaptureResult['color'], 'bytes'>;
    alpha: Omit<FrameCaptureResult['alpha'], 'bytes'>;
    slotId: null;
  };
  snapshot: FramePoseSnapshot;
}

interface ImageRecordBase {
  sourceWorkingVersionId?: string | null;
  resultCollection?: WorkflowCollection;
  displayName?: string;
  generationSnapshot?: WorkflowGenerationSnapshot;
  historicalExecution?: boolean;
  imageId: string;
  projectId: string;
  fileName: string;
  mime: string;
  kind: ImageKind;
  lifecycle: ImageLifecycle;
  trashedAt: number | null;
  originalBlobId: string;
  fileHash: string;
  originalWidth: number;
  originalHeight: number;
  parentImageId: string | null;
  sourceImageId: string | null;
  rootImageId: string;
  generationId: string | null;
  sourceFrameId: string | null;
  sourceDetails?: FrameSourceDetails;
  layoutReference?: { layoutId: string; version: number; pageId: string; boardSource: BoardSource; items: BoardItem[]; regions: BoardRegion[] };
  characterVersionId: string | null;
  templateId: string | null;
  templateVersion: string | null;
  cutOperationId: string | null;
  cutOperationHash: string | null;
  cutDraftId: string | null;
  cutMaskBlobId: string | null;
  cutGeometryMaskBlobId: string | null;
  cutBaselineMaskBlobId: string | null;
  cutOutput?: {
    source: SourceKey;
    cropMode: CutSnapshot['cropMode'];
    cropRect: Rect;
    sourceToOutputMatrix: Matrix;
    padding: CutSnapshot['padding'];
    anchors: Array<Anchor & { outputPoint: { x: number; y: number } }>;
    mappedPart: CutSnapshot['mappedPart'];
    binding: PartBinding | null;
  } | null;
  planId?: string | null;
  layoutId?: string | null;
  sourceExportPageId?: string | null;
  createdAt: number;
}

export interface ReadyImageRecord extends ImageRecordBase {
  workingStatus: 'ready';
  blobId: string;
  source: SourceKey;
  pixelHash: string;
  width: number;
  height: number;
  thumbnailBlobId: string;
  conversion: WorkingImageConversion;
  normalization: WorkingImageNormalization;
}

export interface NeedsCopyImageRecord extends ImageRecordBase {
  workingStatus: 'needs-copy';
  blobId: null;
  source: null;
  pixelHash: null;
  width: null;
  height: null;
  thumbnailBlobId: null;
  conversion: null;
  normalization: null;
}

export type ImageRecord = ReadyImageRecord | NeedsCopyImageRecord;

export type ImageBlobRole = 'original' | 'working' | 'thumbnail' | 'retention-mask' | 'selection-geometry' | 'cut-baseline' | 'cutout-rgba' | 'cutout-checkpoint' | 'background-resource';

export interface ImageBlobRecord {
  blobId: string;
  imageId: string;
  role: ImageBlobRole;
  blob: Blob;
  byteLength: number;
  createdAt: number;
}

export interface ProjectPartRecord {
  projectId: string;
  projectPartId: string;
  sequence: number;
  partName: string;
  state: string | null;
  original: PartBinding['original'];
  sliceLogicalKey?: string;
  createdAt: number;
  updatedAt: number;
}

export interface SlicePlanRecord extends SlicePlanDraft {
  projectId: string;
  version: number;
  outputParts: SliceOutputPart[];
  ruleText: string;
  contentHash: string;
  createdAt: number;
}

export interface CutDraftRecord {
  sourceWorkingVersionId?: string | null;
  draftId: string;
  projectId: string;
  sourceImageId: string;
  source: SourceKey;
  binding: PartBinding | null;
  projectPartId: string | null;
  cropMode: CutSnapshot['cropMode'];
  cropRect: Rect | null;
  editRevision: number;
  maskBlobId: string;
  geometryMaskBlobId: string | null;
  baselineMaskBlobId: string;
  mappedPart: CutSnapshot['mappedPart'];
  contentReview: CutSnapshot['contentReview'];
  anchors: Anchor[];
  restoreRotation: CutSnapshot['restoreRotation'];
  padding: CutSnapshot['padding'];
  operationId: string;
  operationHash: string;
  lastOutputKind: 'whole-image' | 'component' | null;
  lastOutputEditRevision: number | null;
  lastWholeImageEditRevision: number | null;
  lastComponentEditRevision: number | null;
  updatedAt: number;
}

export interface ComponentRecord {
  sourceWorkingVersionId?: string | null;
  source?: SourceKey;
  componentId: string;
  projectId: string;
  projectPartId: string;
  sourceImageId: string;
  imageId: string;
  draftId: string;
  binding: PartBinding;
  maskBlobId: string;
  geometryMaskBlobId: string | null;
  baselineMaskBlobId: string;
  editRevision: number;
  cropMode: CutSnapshot['cropMode'];
  cropRect: Rect;
  mappedPart: CutSnapshot['mappedPart'];
  contentReview: CutSnapshot['contentReview'];
  padding: CutSnapshot['padding'];
  sourceToOutputMatrix: Matrix;
  anchors: Array<Anchor & { outputPoint: { x: number; y: number } }>;
  operationId: string;
  operationHash: string;
  bindingAllocated: boolean;
  createdAt: number;
}

export interface ExportSelectionRecord {
  projectId: string;
  candidateId: string;
  kind: 'component' | 'image';
  imageId: string;
  componentId: string | null;
  pixelHash: string | null;
  editRevision: number | null;
  selectedAt: number;
  exportBaseName: string | null;
}

export class ProjectDatabase extends Dexie {
  projects!: EntityTable<ProjectRecord, 'projectId'>;
  imageBlobs!: EntityTable<ImageBlobRecord, 'blobId'>;
  images!: EntityTable<ImageRecord, 'imageId'>;
  projectParts!: Table<ProjectPartRecord, [string, string]>;
  cutDrafts!: EntityTable<CutDraftRecord, 'draftId'>;
  components!: EntityTable<ComponentRecord, 'componentId'>;
  selections!: Table<ExportSelectionRecord, [string, string]>;
  slicePlans!: Table<SlicePlanRecord, [string, string, number]>;
  exportManifests!: Table<ExportManifestRecord, [string, string, number]>;
  referenceBoards!: Table<ReferenceBoardRecord, [string, string, number]>;
  layoutApplications!: Table<LayoutApplicationRecord, [string, string, number]>;
  workflowReceipts!: Table<WorkflowReceiptRecord, [string, string, number]>;
  workflowViews!: EntityTable<WorkflowViewRecord, 'viewId'>;
  workflowAutoStates!: Table<StoredWorkflowAutoState, [string, string]>;
  cutoutDocuments!: EntityTable<CutoutDocument, 'documentId'>;
  cutoutWorkingVersions!: EntityTable<CutoutWorkingVersion, 'workingVersionId'>;
  cutoutSplitStates!: Table<CutoutSplitState, [string, string, string]>;

  constructor(name = PROJECT_DB_NAME) {
    super(name);
    this.version(1).stores({
      projects: '&projectId, updatedAt, mode',
      imageBlobs: '&blobId',
      images: '&imageId, [projectId+lifecycle+createdAt+imageId], [projectId+lifecycle+kind+createdAt+imageId], parentImageId',
    });
    this.version(2).stores({
      projects: '&projectId, updatedAt, mode',
      imageBlobs: '&blobId',
      images: '&imageId, [projectId+lifecycle+createdAt+imageId], [projectId+lifecycle+kind+createdAt+imageId], parentImageId',
      projectParts: '[projectId+projectPartId], projectId, [projectId+sequence]',
      cutDrafts: '&draftId, sourceImageId, [projectId+sourceImageId], [projectId+projectPartId], operationId',
      components: '&componentId, sourceImageId, draftId, [projectId+sourceImageId], [projectId+projectPartId], operationId, imageId',
    }).upgrade(async (transaction) => {
      await transaction.table('images').toCollection().modify((image: Record<string, unknown>) => {
        image.sourceImageId ??= image.parentImageId ?? null;
        image.cutOperationId ??= null;
        image.cutOperationHash ??= null;
        image.cutDraftId ??= null;
        image.cutMaskBlobId ??= null;
        image.cutGeometryMaskBlobId ??= null;
        image.cutBaselineMaskBlobId ??= null;
      });
    });
    this.version(3).stores({
      projects: '&projectId, updatedAt, mode',
      imageBlobs: '&blobId',
      images: '&imageId, [projectId+lifecycle+createdAt+imageId], [projectId+lifecycle+kind+createdAt+imageId], [projectId+lifecycle+parentImageId+createdAt+imageId], [projectId+lifecycle+rootImageId+createdAt+imageId], [projectId+lifecycle+characterVersionId+createdAt+imageId], parentImageId',
      projectParts: '[projectId+projectPartId], projectId, [projectId+sequence]',
      cutDrafts: '&draftId, sourceImageId, [projectId+sourceImageId], [projectId+projectPartId], operationId',
      components: '&componentId, sourceImageId, draftId, [projectId+sourceImageId], [projectId+projectPartId], operationId, imageId',
    });
    this.version(4).stores({
      projects: '&projectId, updatedAt, mode',
      imageBlobs: '&blobId',
      images: '&imageId, [projectId+lifecycle+createdAt+imageId], [projectId+lifecycle+kind+createdAt+imageId], [projectId+lifecycle+parentImageId+createdAt+imageId], [projectId+lifecycle+rootImageId+createdAt+imageId], [projectId+lifecycle+characterVersionId+createdAt+imageId], parentImageId',
      projectParts: '[projectId+projectPartId], projectId, [projectId+sequence]',
      cutDrafts: '&draftId, sourceImageId, [projectId+sourceImageId], [projectId+projectPartId], operationId',
      components: '&componentId, sourceImageId, draftId, [projectId+sourceImageId], [projectId+projectPartId], operationId, imageId',
      selections: '[projectId+candidateId], projectId',
    });
    this.version(5).stores({
      slicePlans: '[projectId+planId+version], projectId, [projectId+planId]',
    });
    this.version(6).stores({
      exportManifests: '[projectId+manifestId+version], projectId, [projectId+manifestId]',
      referenceBoards: '[projectId+layoutId+version], projectId, [projectId+layoutId]',
    });
    this.version(7).stores({
      layoutApplications: '[projectId+applicationId+version], projectId, [projectId+targetImageId], [projectId+applicationId]',
    });
    this.version(8).stores({
      images: '&imageId, [projectId+lifecycle+createdAt+imageId], [projectId+lifecycle+kind+createdAt+imageId], [projectId+lifecycle+parentImageId+createdAt+imageId], [projectId+lifecycle+rootImageId+createdAt+imageId], [projectId+lifecycle+characterVersionId+createdAt+imageId], parentImageId, projectId, [lifecycle+createdAt+imageId]',
      workflowReceipts: '[projectId+generationId+outputIndex], projectId, imageId',
      workflowViews: '&viewId',
    });
    this.version(9).stores({ workflowAutoStates: '[projectId+imageId], projectId, [projectId+updatedAt]' });
    this.version(10).stores({
      cutoutDocuments: '&documentId, &[projectId+sourceImageId+sourcePixelHash], projectId, sourceImageId',
      cutoutWorkingVersions: '&workingVersionId, documentId, projectId, sourceImageId, &[projectId+operationId]',
      cutoutSplitStates: '[projectId+documentId+workingVersionId], projectId, workingVersionId',
    });
  }
}

/** The single production database. Future M04 tables extend this schema owner. */
export const projectDb = new ProjectDatabase();
