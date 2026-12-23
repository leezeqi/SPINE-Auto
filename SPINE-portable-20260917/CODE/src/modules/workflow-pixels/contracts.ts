import type { PartBinding, Rect, SourceKey } from '../component-editor/cutSession.ts';

export const WORKFLOW_PIXELS_POLICY = Object.freeze({
  algorithmId: 'workflow-pixels-v1',
  algorithmVersion: '1.0.0',
  maximumPixels: 16_000_000,
  foregroundConnectivity: 8,
  backgroundConnectivity: 4,
  previewPersists: false,
});

export type PixelSource = {
  sourceKey: SourceKey;
  rgba: Uint8Array | Uint8ClampedArray;
};

export type ConnectedForeground =
  | { kind: 'alpha' }
  | { kind: 'boundary-color'; color: [number, number, number]; tolerance: number }
  | {
    kind: 'color-regions';
    color: [number, number, number];
    tolerance: number;
    regionMode: 'enclosed' | 'all' | 'boundary';
    minimumEnclosedArea: number;
    edgeSoftness: number;
    removePoints: Array<{ x: number; y: number }>;
    keepPoints: Array<{ x: number; y: number }>;
  }
  | { kind: 'keep-mask'; mask: Uint8Array };

export type ConnectedPreviewOptions = {
  foreground: ConnectedForeground;
  minimumArea?: number;
  connectivity?: 4 | 8;
  /** A source pixel belongs to a component only when alpha is strictly greater. */
  alphaThreshold?: number;
};

export type GridInsets = { left: number; top: number; right: number; bottom: number };
export type GridGap = { x: number; y: number };

export type GridPreviewOptions = {
  rows: number;
  columns: number;
  scope?: Rect;
  margin?: number | GridInsets;
  gap?: number | GridGap;
};

export type RectsPreviewOptions = { rects: Rect[] };

type PreviewRequestBase = PixelSource & { requestId: string };

export type PixelPreviewRequest = PreviewRequestBase & (
  | { mode: 'connected'; connected: ConnectedPreviewOptions }
  | { mode: 'grid'; grid: GridPreviewOptions }
  | { mode: 'rects'; rects: RectsPreviewOptions }
);

export type PixelCandidateKind = 'connected-region' | 'grid-cell' | 'position-rect' | 'merged-region';

/** Candidate mask is local to rect and is never an entire-source allocation. */
export type PixelCandidate = {
  id: string;
  sourceKey: SourceKey;
  kind: PixelCandidateKind;
  rect: Rect;
  mask: { width: number; height: number; data: Uint8Array };
  pixelCount: number;
};

export type PixelPreviewResult = {
  requestId: string;
  sourceKey: SourceKey;
  algorithmId: typeof WORKFLOW_PIXELS_POLICY.algorithmId;
  algorithmVersion: typeof WORKFLOW_PIXELS_POLICY.algorithmVersion;
  persisted: false;
  candidates: PixelCandidate[];
  filteredOut: { candidateCount: number; pixelCount: number };
};

export type PixelCrop = {
  candidateId: string;
  sourceKey: SourceKey;
  rect: Rect;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
};

export type PixelCandidateAdoption = {
  draftId: string;
  editRevision: number;
  binding?: PartBinding | null;
};

export function workflowPixelsError(code: string, message = code): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}
