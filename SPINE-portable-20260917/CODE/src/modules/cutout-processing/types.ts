import type { SoftMatteParameters } from './softMatte.ts';
import type { ReferenceAiGifParameters, ReferenceSpriteChromaParameters, ReferenceSpriteLumaParameters } from './referenceRoutes.ts';

export const CUTOUT_PROCESSING_POLICY = Object.freeze({
  algorithmVersion: '1.0.0',
  maximumPixels: 16_000_000,
  maximumConnectedSamples: 5,
});

export type Raster = {
  width: number;
  height: number;
  /** Straight (unpremultiplied) RGBA. */
  rgba: Uint8ClampedArray;
};

export type RGB = readonly [number, number, number];
export type PixelPoint = { x: number; y: number };
export type ColorSample = PixelPoint & { color: RGB };
export type Mask = Uint8Array | Uint8ClampedArray;

export type CutoutEngineId =
  | 'framekit-chroma'
  | 'timesheet-chroma'
  | 'huajing-region-matte'
  | 'frameronin-image-matte'
  | 'soft-channel-matte'
  | 'foreground-unmix'
  | 'linear-chroma'
  | 'linear-luma';

export type BuiltInRecipePresetId = 'standard' | 'fine-line-protection';
export type RecipePresetId = BuiltInRecipePresetId | 'custom';

export type FrameKitParameters = {
  samples: ColorSample[];
  tolerance: number;
  colorTransition: number;
  smoothstep: boolean;
  despill: boolean;
  edgeTrim: number;
  edgeClean: 'off' | 'light' | 'strong' | 'extra';
};

export type TimesheetParameters = {
  sample: PixelPoint;
  backgroundColor?: RGB;
  tolerance: number;
  colorTransition: number;
  smoothing: boolean;
  despill: boolean;
  despillStrength: number;
  despillColorWindow: number;
  sampleRadius: number;
};

export type HuajingParameters = {
  backgroundColor: RGB;
  backgroundTolerance: number;
  contourProtection: boolean;
  contourColor: RGB;
  contourTolerance: number;
  outerOffset: number;
  groupingCloseIterations: number;
  minimumArea: number;
  interiorBackgroundColor: RGB;
  interiorTolerance: number;
  interiorProcessing: boolean;
  interiorContourProtection: boolean;
  interiorContourColor: RGB;
  interiorContourTolerance: number;
  interiorOffset: number;
  interiorOffsetScope: 'hole-boundary' | 'whole-foreground';
  spatialSoftness: number;
};

export type FrameRoninParameters = {
  sample?: PixelPoint;
  backgroundColor?: RGB;
  tolerance: number;
  smoothing: number;
  despill: boolean;
  despillStrength: number;
  erosion: number;
  edgeContrast: number;
  connectedTolerance: number;
  interiorTolerance: number;
  largeRegionArea: number;
  largeRegionBonus: number;
};

export type CutoutRecipe =
  | { engineId: 'foreground-unmix'; mode: 'global-unmix'; preset: RecipePresetId; parameters: ReferenceAiGifParameters; stages: CutoutStage[] }
  | { engineId: 'linear-chroma'; mode: 'multi-color'; preset: RecipePresetId; parameters: ReferenceSpriteChromaParameters; stages: CutoutStage[] }
  | { engineId: 'linear-luma'; mode: 'luminance'; preset: RecipePresetId; parameters: ReferenceSpriteLumaParameters; stages: CutoutStage[] }
  | { engineId: 'soft-channel-matte'; mode: 'connected' | 'global' | 'channel'; preset: RecipePresetId; parameters: SoftMatteParameters; stages: CutoutStage[] }
  | { engineId: 'framekit-chroma'; mode: 'connected' | 'global'; preset: RecipePresetId; parameters: FrameKitParameters; stages: CutoutStage[] }
  | { engineId: 'timesheet-chroma'; mode: 'enhanced' | 'classic'; preset: RecipePresetId; parameters: TimesheetParameters; stages: CutoutStage[] }
  | { engineId: 'huajing-region-matte'; mode: 'external-background' | 'local-color-region' | 'strict-enclosed'; preset: RecipePresetId; parameters: HuajingParameters; stages: CutoutStage[] }
  | { engineId: 'frameronin-image-matte'; mode: 'chroma' | 'white-erode' | 'double-background' | 'region-connected' | 'region-dual-threshold' | 'region-adaptive'; preset: RecipePresetId; parameters: FrameRoninParameters; stages: CutoutStage[] };

export type CutoutStage =
  | { id: 'chroma-edge-despill'; enabled: boolean; color: RGB; boundaryRadius: number; luminanceLimit: number; strength: number }
  | { id: 'edge-sharpen'; enabled: boolean; factor: number }
  | { id: 'edge-color-to-alpha'; enabled: boolean; color: RGB; boundaryRadius: number; strength: number }
  | { id: 'alpha-overlay'; enabled: boolean; passes: number }
  | { id: 'low-alpha-cleanup'; enabled: boolean; threshold: number }
  | { id: 'island-cleanup'; enabled: boolean; minimumArea: number | 'reference-by-image-size'; alphaThreshold: number; connectivity: 8 }
  | { id: 'layered-edge-erosion'; enabled: boolean; iterations: number; boundaryThreshold: number; decrement: number; dimRgb: boolean }
  | { id: 'inner-stroke'; enabled: boolean; width: number; color: RGB; transparentThreshold: number }
  | { id: 'residual-to-black'; enabled: boolean; colorDistance: number; dominantDistance: number; boundaryRadius: number; alphaMin: number }
  | { id: 'residual-desaturate'; enabled: boolean; colorDistance: number; dominantDistance: number; boundaryRadius: number; alphaMin: number }
  | { id: 'semi-transparent-to-black'; enabled: boolean; alphaMin: number; alphaMax: number }
  | { id: 'semi-transparent-solidify'; enabled: boolean; alphaMin: number; alphaMax: number }
  | { id: 'line-alpha-cutoff'; enabled: boolean; threshold: number }
  | { id: 'line-sharpen'; enabled: boolean; amount: number }
  | { id: 'color-quantize'; enabled: boolean; colors: number };

export type ProcessCutoutInput = {
  source: Raster;
  secondary?: Raster;
  recipe: CutoutRecipe;
  /** Non-zero pixels have highest priority and retain at least source alpha. */
  keepMask?: Mask;
  /** Non-zero pixels request removal, unless protected by keepMask. */
  removeMask?: Mask;
  /** Limits local engines and optional enhancement stages to a source-sized region. */
  roiMask?: Mask;
};

export type CutoutDiagnostics = {
  engineId: CutoutEngineId;
  mode: CutoutRecipe['mode'];
  stagesApplied: CutoutStage['id'][];
  removedPixels: number;
  partiallyTransparentPixels: number;
  protectedPixels: number;
};

export type ProcessCutoutResult = Raster & { diagnostics: CutoutDiagnostics };

export type ApplyCutoutStagesInput = {
  source: Raster;
  stages: CutoutStage[];
  backgroundColors?: RGB[];
  keepMask?: Mask;
  removeMask?: Mask;
  roiMask?: Mask;
};

export type ParameterSpec = {
  key: string;
  label: string;
  kind: 'number' | 'boolean' | 'select' | 'color' | 'colors' | 'point' | 'samples';
  minimum?: number;
  maximum?: number;
  step?: number;
  unit?: 'source-px' | 'color-distance' | 'percent' | 'alpha' | 'passes' | 'px²';
  options?: ReadonlyArray<{ value: string; label: string }>;
  description: string;
};

export type EngineDescriptor = {
  id: CutoutEngineId;
  label: string;
  description: string;
  modes: ReadonlyArray<{ value: CutoutRecipe['mode']; label: string }>;
};

export type RecipePresetDescriptor = {
  id: BuiltInRecipePresetId;
  label: string;
  description: string;
  engineId?: CutoutEngineId;
  mode?: CutoutRecipe['mode'];
  requiresAdditionalSamples?: boolean;
};

export type CutoutAbortSignal = { readonly aborted: boolean };

export type CutoutWorkerRequest = {
  type: 'process';
  requestId: string;
  input: ProcessCutoutInput;
};

export type CutoutWorkerResponse =
  | { requestId: string; ok: true; result: ProcessCutoutResult }
  | { requestId: string; ok: false; error: { code: string; message: string } };

export type StagePresetId =
  | '透明度增强与散点清理'
  | '逐层收缩'
  | '内描边'
  | '背景残色转黑'
  | '背景残色去色'
  | '半透明转黑'
  | '半透明实化'
  | '线条清理';

export type RasterSize = { width: number; height: number };
