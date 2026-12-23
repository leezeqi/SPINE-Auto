import type { ImageKind, ImageRecord, ProjectRecord } from './projectDb.ts';
import type { SourceKey } from '../image-processing/workSource.ts';

export type WorkflowStep = 1 | 2 | 3 | 4 | 5 | 6;
export type WorkflowCollection = 'character-skins' | 'export' | 'components';
export type WorkflowImageSort = 'created-desc' | 'created-asc' | 'name-asc' | 'name-desc';
export type WorkflowOutputKind = 'character' | 'character-slice' | 'weapon' | 'export-components';
export interface WorkflowState {
  step: WorkflowStep;
  description: string;
  generationConfig: Record<string, unknown>;
  orderedFrameIds: string[];
  coreImageId: string | null;
  focusedImageId: string | null;
  forms: Record<string, unknown> & { splitSourceRef?: SourceKey };
}
export interface WorkflowGenerationSnapshot {
  outputKind: WorkflowOutputKind;
  coreImageId?: string | null;
  parentImageId?: string | null;
  sourceFrameId?: string | null;
  templateId?: string | null;
  templateVersion?: string | null;
  requestSnapshot: Record<string, unknown>;
}
export interface WorkflowReceiptRecord {
  projectId: string;
  generationId: string;
  outputIndex: number;
  imageId: string;
  fingerprint: string;
  createdAt: number;
}
export interface WorkflowViewRecord {
  viewId: string;
  selectedImageIds: string[];
  query: Record<string, unknown>;
  revision: number;
  updatedAt: number;
}
export type WorkflowRecord = ProjectRecord & { lifecycle: 'active' | 'trashed'; trashedAt: number | null; workflow: WorkflowState };
export interface WorkflowCard {
  project: WorkflowRecord;
  resultCount: number;
  counts: Record<WorkflowCollection, number>;
  thumbnails: ImageRecord[];
}
export interface WorkflowImageQuery {
  projectId?: string;
  collection?: WorkflowCollection | 'all';
  kind?: ImageKind | 'all';
  lifecycle?: 'active' | 'trashed' | 'all';
  search?: string;
  fromDate?: number;
  toDate?: number;
  sort?: WorkflowImageSort;
  cursor?: WorkflowImageCursor | null;
  limit?: number;
  selectedImageIds?: string[];
}
export interface WorkflowImageCursor {
  imageId: string;
  sort?: WorkflowImageSort;
  sortValue?: string | number;
  /** Compatibility with persisted cursors created before sort options existed. */
  createdAt?: number;
}
export type WorkflowCollectionCounts = Record<WorkflowCollection | 'all', number>;
export interface WorkflowGalleryOwner {
  projectId: string;
  name: string;
  lifecycle: 'active' | 'trashed';
}
export interface WorkflowGalleryItem {
  image: ImageRecord;
  owner: WorkflowGalleryOwner | null;
  readable: boolean;
}
export interface WorkflowImagePage {
  /** Kept for repository callers that only need the stored image rows. */
  images: ImageRecord[];
  items: WorkflowGalleryItem[];
  nextCursor: WorkflowImageCursor | null;
  total: number;
  counts: WorkflowCollectionCounts;
}
