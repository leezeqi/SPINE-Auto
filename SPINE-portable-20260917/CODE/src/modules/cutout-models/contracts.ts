export type CutoutModelId =
  | 'isnet-general'
  | 'isnet-anime'
  | 'u2netp'
  | 'frameronin-u2net'
  | 'svl-birefnet-hr'
  | 'svl-corridor-key'
  | 'svl-esr-smoothing';

export type CutoutResourceState =
  | 'not-installed'
  | 'installing'
  | 'verification-failed'
  | 'runtime-unavailable'
  | 'awaiting-inference-verification'
  | 'ready'
  | 'runtime-failed';

export type CutoutDeviceRequest = 'auto' | 'cpu' | 'cuda';
export type CutoutActualDevice = 'cpu' | 'cuda' | 'vulkan' | null;

export type CutoutResourceCheck = {
  id: string;
  kind: 'dependency-lock' | 'python-package' | 'model-file' | 'source-file' | 'executable' | 'probe';
  state: 'passed' | 'missing' | 'mismatch' | 'failed' | 'not-run';
  expectedVersion?: string;
  actualVersion?: string | null;
  expectedSha256?: string;
  actualSha256?: string | null;
  byteLength?: number;
  detail?: string;
};

export type CutoutModelStatus = {
  schemaVersion: 'cutout-model-status-1';
  modelId: CutoutModelId;
  displayName: string;
  modelName: string;
  modelVersion: string;
  adapterVersion: string;
  state: CutoutResourceState;
  actualDevice: CutoutActualDevice;
  supportedDevices: readonly ('cpu' | 'cuda' | 'vulkan')[];
  installedBytes: number;
  expectedBytes: number;
  checks: CutoutResourceCheck[];
  message: string;
  lastVerifiedAt: string | null;
};

export type U2NetParameters = {
  device: CutoutDeviceRequest;
  alphaMatting: boolean;
  foregroundThreshold: number;
  backgroundThreshold: number;
  trimapErodeRadius: number;
};

export type IsnetGeneralParameters = {
  device: CutoutDeviceRequest;
};

export type BiRefNetParameters = {
  device: CutoutDeviceRequest;
  inferenceSize: 'auto' | number;
  backgroundRgb: readonly [number, number, number];
  shrinkRadius: number;
};

export type CorridorKeyParameters = {
  device: CutoutDeviceRequest;
  screen: 'green' | 'blue';
  coarseMask: 'chroma' | 'birefnet';
  backgroundRgb: readonly [number, number, number];
  coarseThreshold: number;
  coarseSoftness: number;
  inferenceSize: 'auto' | number;
  colorSpace: 'srgb' | 'linear';
  despillStrength: number;
  refinerScale: number;
  despeckleEnabled: boolean;
  despeckleSize: number;
  garbageMatteEnabled: boolean;
  garbageMattePixels: number;
};

export type EsrSmoothingParameters = {
  device: 'auto' | 'vulkan';
};

export type CutoutModelParameters =
  | IsnetGeneralParameters
  | U2NetParameters
  | BiRefNetParameters
  | CorridorKeyParameters
  | EsrSmoothingParameters;

export type CutoutRaster = {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
};

export type CutoutInferenceRequest = {
  schemaVersion: 'cutout-inference-request-1';
  requestId: string;
  modelId: CutoutModelId;
  source: {
    sourceKey: string;
    mediaType: 'image/png';
    bytesBase64: string;
    sha256: `sha256-${string}`;
  };
  parameters: CutoutModelParameters;
};

export type CutoutInferenceResult = {
  schemaVersion: 'cutout-inference-result-1';
  requestId: string;
  modelId: CutoutModelId;
  sourceKey: string;
  sourceSha256: `sha256-${string}`;
  output: {
    mediaType: 'image/png';
    bytesBase64: string;
    sha256: `sha256-${string}`;
    width: number;
    height: number;
    pixelFormat: 'straight-alpha-rgba8';
  };
  execution: {
    modelName: string;
    modelVersion: string;
    adapterVersion: string;
    actualDevice: Exclude<CutoutActualDevice, null>;
    stages: readonly string[];
    durationMs: number;
  };
};

export type CutoutModelsResponse = {
  schemaVersion: 'cutout-model-list-1';
  models: CutoutModelStatus[];
  singleTask: true;
  implicitDownloads: false;
  implicitFallbacks: false;
};

export type CutoutApiError = {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
};
