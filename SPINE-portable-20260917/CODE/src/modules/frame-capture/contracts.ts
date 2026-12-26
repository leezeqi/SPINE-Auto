import type { AnimationSampleBoundaryState, AnimationSamplingMode } from '../reskin/skel/sampleTime.ts';

export type FrameTimeInput =
  | { kind: 'microseconds'; value: number }
  | { kind: 'milliseconds'; value: number }
  | { kind: 'frame'; frameIndex: number; fps: number }
  | { kind: 'setup-pose' }
  | { kind: 'seconds'; value: number; samplingMode?: AnimationSamplingMode; clampToDuration?: boolean };

export type FrameCaptureFraming = 'full-skeleton' | 'visible-slots' | 'fixed-viewport';

export type FrameLocalBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
};

export type FrameCaptureSpec = {
  schemaVersion: 'frame-capture-spec-1';
  templateId: string;
  animationName: string;
  time: FrameTimeInput;
  loop: boolean;
  skinName: string | null;
  hiddenSlotIndices: number[];
  canvas: { width: number; height: number; padding: number };
  includeSlotIdMap: boolean;
  framing?: FrameCaptureFraming;
  fixedLocalBounds?: FrameLocalBounds;
};

export type NormalizedFrameCaptureSpec = Omit<FrameCaptureSpec, 'time' | 'hiddenSlotIndices'> & {
  requestedTimeMicros: number;
  effectiveTimeMicros: number;
  animationDurationMicros: number;
  hiddenSlotIndices: number[];
  effectiveTimeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
  boundaryState?: AnimationSampleBoundaryState;
};

export type CaptureArtifact = {
  mimeType: 'image/png';
  byteLength: number;
  sha256: string;
  bytes: Uint8Array;
};

export type QuantizedBoneTransform = {
  index: number;
  name: string;
  a: number;
  b: number;
  c: number;
  d: number;
  worldX: number;
  worldY: number;
};

export type CapturedSlot = {
  drawIndex: number;
  slotIndex: number;
  slotName: string;
  attachmentName: string | null;
  attachmentKind: string | null;
  visible: boolean;
  slotIdColor: [number, number, number] | null;
};

export type FrameCaptureResult = {
  schemaVersion: 'frame-capture-result-1';
  spec: NormalizedFrameCaptureSpec;
  color: CaptureArtifact;
  alpha: CaptureArtifact;
  slotId: CaptureArtifact | null;
  pixelEvidence: {
    rgbaSha256: string;
    alphaPixels: number;
    edgePixels: number;
    pixelBounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  };
  localBounds: { x: number; y: number; width: number; height: number; scale: number };
  bones: QuantizedBoneTransform[];
  drawOrder: CapturedSlot[];
  captureHash: string;
};

export type FramePoseSnapshot = {
  schemaVersion: 'frame-pose-snapshot-1';
  /** World-space rectangle covered by the full PNG, including padding. */
  captureRect: { x: number; y: number; width: number; height: number };
  /** Pixi x-right/y-down world coordinates to PNG pixels: [a,b,c,d,tx,ty]. */
  worldToImageMatrix: [number, number, number, number, number, number];
  activeAttachments: Array<{
    slotIndex: number; slotName: string; drawIndex: number; skinName: string;
    attachmentName: string; attachmentPath: string | null; attachmentKind: string;
    atlasRegionName: string | null; atlasPageName: string | null;
  }>;
  renderer: {
    pixiVersion: string; resolution: number; antialias: boolean; premultipliedAlpha: boolean;
    renderTextureResolution: 1; renderTextureMultisample: number; clear: true; coordinateSystem: 'pixi-y-down';
  };
};

export type FrameCaptureWithSnapshot = { capture: FrameCaptureResult; snapshot: FramePoseSnapshot };

export type FrameCaptureErrorCode =
  | 'FRAME_CAPTURE_SPEC_INVALID'
  | 'FRAME_CAPTURE_ANIMATION_NOT_FOUND'
  | 'FRAME_CAPTURE_SKIN_NOT_FOUND'
  | 'FRAME_CAPTURE_TIME_OUT_OF_RANGE'
  | 'FRAME_CAPTURE_BOUNDS_INVALID'
  | 'FRAME_CAPTURE_TRANSFORM_INVALID'
  | 'FRAME_CAPTURE_WEBGL_ERROR'
  | 'FRAME_CAPTURE_PNG_ENCODE_FAILED'
  | 'FRAME_CAPTURE_ARTIFACT_WRITE_FAILED';

export type FrameCaptureArtifactWriter = {
  commitCapture: (input: {
    captureHash: string;
    color: CaptureArtifact;
    alpha: CaptureArtifact;
    slotId: CaptureArtifact | null;
  }) => Promise<{ colorArtifactRef: string; alphaArtifactRef: string; slotIdArtifactRef: string | null }>;
};

export type PersistedFrameCaptureEvidence = {
  schemaVersion: 'persisted-frame-capture-evidence-1';
  captureHash: string;
  colorArtifactRef: string;
  alphaArtifactRef: string;
  slotIdArtifactRef: string | null;
  colorSha256: string;
  alphaSha256: string;
  slotIdSha256: string | null;
};

export class FrameCaptureError extends Error {
  readonly code: FrameCaptureErrorCode;
  readonly detail: string;

  constructor(code: FrameCaptureErrorCode, detail: string, cause?: unknown) {
    super(`${code}: ${detail}`, { cause });
    this.name = 'FrameCaptureError';
    this.code = code;
    this.detail = detail;
  }
}
