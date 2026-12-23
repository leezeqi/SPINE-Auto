import type { Matrix, OriginalPartBinding, Rect } from '../component-editor/cutSession.ts';
import type { SourceKey } from '../image-processing/workSource.ts';

export type BoardZone = 'head' | 'torso' | 'arm' | 'leg' | 'outer';
export type BoardSide = 'center' | 'left' | 'right';
export type BoardSource = { kind: 'slice'; planId: string; version: number } | { kind: 'export'; manifestId: string; version: number };
export type BoardItem = {
  entryId: string; projectPartId: string; partName: string;
  original: OriginalPartBinding | null;
  zone: BoardZone; side: BoardSide; structurePath: string | null;
  reference: { source: SourceKey } | null;
};
/** A new placeholder needs pageId and rect. Existing regions keep their identity when rebound. */
export type BoardRegionOverride = {
  regionId: string; pageId?: string; rect?: Rect; entryId?: string | null; removed?: boolean;
};
export type BoardDraft = {
  layoutId: string; source: BoardSource; items: BoardItem[];
  mode: 'body-expanded' | 'spaced-grid' | 'list-only';
  width: number; height: number; view: 'front' | 'back';
  margin: number; gap: number; padding: number; rows: number; columns: number;
  paginationEnabled: boolean; selectedPageIds: string[];
  regionOverrides: BoardRegionOverride[];
};
export type BoardRegion = {
  regionId: string; pageId: string;
  /** Current binding; null means a placeholder, which later cutting skips. */
  entryId: string | null;
  rect: Rect; relativeRect: Rect;
  /** Integer available inner frame after padding, not a stretched source-image rectangle. */
  imageRect: Rect;
  reference: { source: SourceKey } | null;
  sourceToLayoutMatrix: Matrix | null;
};
export type BoardPage = {
  pageId: string; pageIndex: number;
  /** Complete pagination plan, including pages not currently arranged or selected. */
  entryIds: string[]; regionIds: string[]; arranged: boolean;
};
export type BoardIssue = { code: 'invalid-input' | 'invalid-geometry' | 'unknown-binding'; message: string; regionId?: string; entryId?: string };
export type BoardCompilation = {
  algorithmVersion: 'reference-board-1'; width: number; height: number;
  mappingAvailable: boolean; pages: BoardPage[]; regions: BoardRegion[];
  pageCount: number; selectedPageIds: string[];
  unarranged: string[];
  duplicateBindings: Array<{ projectPartId: string; regionIds: string[] }>;
  issues: BoardIssue[];
};
/** Caller freezes these PNG blobs before rendering. The renderer validates dimensions and RGBA hash. */
export type FrozenBoardReference = { source: SourceKey; png: Blob };
export type RenderedBoardPage = {
  pageId: string; png: Blob; width: number; height: number; pixelHash: string; fileHash: string; byteLength: number;
};
