// Normative BackgroundDocumentV2 from the approved 1.2 contract; validation lives in documentValidation.ts.
import type { SourceKey } from '../image-processing/workSource.ts';
import type { CutoutRecipe, CutoutStage, RGB, PixelPoint } from '../cutout-processing/types.ts';
import type { U2NetParameters, IsnetGeneralParameters, BiRefNetParameters, CorridorKeyParameters, EsrSmoothingParameters } from '../cutout-models/contracts.ts';
import type { ManualCommand } from '../cutout-workspace/manualRecipe.ts';

export type BlobRef = { blobId: string; sha256: string; byteLength: number };
export type MaskRef = BlobRef & { format: 'u8-coverage'; width: number; height: number; snapshotId: string };
export type Scope = { kind: 'whole-image'; snapshotId: string } | { kind: 'mask'; mask: MaskRef };
export type RgbSemantics = 'foreground' | 'composited-known-background' | 'unknown';
export type Snapshot = {
  snapshotId: string; coordinateFrameId: string; rootSourceKey: SourceKey; rgba: BlobRef; pngSha256: string;
  width: number; height: number; pixelFormat: 'straight-alpha-rgba8';
  alphaSemantics: 'authored' | 'composited-on-known-background' | 'unknown';
  rgbSemantics: RgbSemantics; recoveryRecords: RecoveryRecord[];
};
export type RecoveryRecord = {
  recordId: string; operatorVersion: string; scope: Scope; scopeHash: string;
  inputSnapshotId: string; outputSnapshotId: string; inputHash: string; outputHash: string;
} & ({ method: 'known-background-unmix'; backgroundRgb: RGB; alphaSnapshotId: string; colorSpace: 'linear-srgb' | 'srgb-legacy' }
  | { method: 'foreground-estimation' | 'model-rgba' });
export type MatteBinding = { bindingId: string; compositeSnapshotId: string; alphaSnapshotId: string;
  coordinateFrameId: string; scope: Scope; colorSpace: 'linear-srgb';
  origin: 'known-composite' | 'model-estimate' | 'manual-approved'; generatorVersion: string };
export type AutoValue<T> = { mode: 'auto' } | { mode: 'manual'; value: T };
export type CleanupOverrides = {
  tolerance: AutoValue<number>; antiAlias: AutoValue<boolean>; gaussianSigma: AutoValue<number>;
  boundaryBand: AutoValue<number>; edgeShrink: AutoValue<number>; feather: AutoValue<number>;
  edgeColorStrength: AutoValue<number>; edgeColorRadius: AutoValue<number>;
  lowAlphaThreshold: AutoValue<number>; islandArea: AutoValue<number | 'reference-by-image-size'>;
  islandAlphaThreshold: AutoValue<number>;
};
export type ColorAdjustments = { id: 'color-adjustments'; enabled: boolean; brightness: number; contrast: number; saturation: number; hue: number; vibrance: number };
export type StageSetting = { implementation: 'legacy-1' | 'background-2'; algorithmVersion: string; stage: CutoutStage | ColorAdjustments };
export type PointClear = { id: string; sourceSnapshotId: string; point: PixelPoint; sampledRgb: RGB;
  tolerancePct: number; scope: Scope; implementation: 'seed-clear-v2'; enabled: boolean };
export type RestoreStroke = { id: string; sourceSnapshotId: string; points: PixelPoint[];
  radius: number; hardness: number; opacity: number; scope: Scope;
  coverage: MaskRef; brushVersion: string; enabled: boolean };
export type LocalRecovery = { id: string; undoGroupId: string; restoreStrokeIds: string[]; enabled: boolean; scope: Scope;
  matteBindingId: string;
  compositeSnapshotId: string; alphaSnapshotId: string; backgroundRgb: RGB;
  colorSpace: 'linear-srgb'; strengthPct: number; boundaryRadius: number;
  alphaFloor: 26; implementation: 'restore-unmix-v2' };
export type ForegroundConfig =
  | { modelId: 'isnet-anime' | 'isnet-general'; parameters: IsnetGeneralParameters }
  | { modelId: 'u2netp' | 'frameronin-u2net'; parameters: U2NetParameters }
  | { modelId: 'svl-birefnet-hr'; parameters: BiRefNetParameters & { rgbRecovery: 'preserve-source' | 'known-background' } }
  | { modelId: 'svl-corridor-key'; parameters: CorridorKeyParameters };
export type ModelStamp = { enabled: boolean; mode: 'auto' | 'manual'; modelVersion: string;
  adapterVersion: string; resourceFingerprint: string | null };
export type LegacyModelConfig =
  | { modelId: 'isnet-anime' | 'isnet-general'; parameters: IsnetGeneralParameters }
  | { modelId: 'u2netp' | 'frameronin-u2net'; parameters: U2NetParameters }
  | { modelId: 'svl-birefnet-hr'; parameters: BiRefNetParameters }
  | { modelId: 'svl-corridor-key'; parameters: CorridorKeyParameters }
  | { modelId: 'svl-esr-smoothing'; parameters: EsrSmoothingParameters };
export type ProfessionalRecipe = { algorithmVersion: string;
  legacyEdgeBackgroundColor?: RGB;
  secondSourceKey: SourceKey | null; roi: Scope | null; keep: MaskRef | null; remove: MaskRef | null;
  legacyStages: CutoutStage[]; legacyModels: (ModelStamp & LegacyModelConfig)[]; legacyManual: ManualCommand[] }
  & ({ execution?: { kind: 'algorithm' }; recipe: CutoutRecipe }
    | { execution: { kind: 'stages-only'; backgroundColors: RGB[] }; recipe: null });
export type BackgroundDocumentV2 = {
  schemaVersion: 'spine-background-document-2'; planVersion: '1.2'; documentId: string; revision: number;
  sourceSnapshotId: string; baseSnapshotId: string; snapshots: Snapshot[]; matteBindings: MatteBinding[];
  cleanup: { scheme: 'standard' | 'detail' | 'strong'; strength: number;
    overrides: CleanupOverrides; specialStages: StageSetting[]; algorithmVersion: string;
    background: { mode: 'auto'; resolvedRgb: RGB | null; confidence: 'trusted' | 'uncertain' }
      | { mode: 'picked'; rgb: RGB; sourceSnapshotId: string; point: PixelPoint | null } };
  enhancements: { stages: StageSetting[] };
  models: { foreground: ModelStamp & ForegroundConfig;
    preSmoothing: ModelStamp & { modelId: 'svl-esr-smoothing'; parameters: EsrSmoothingParameters } };
  professional: { active: boolean; config: ProfessionalRecipe | null };
  repairs: { seeds: PointClear[]; restoreStrokes: RestoreStroke[]; localRecoveries: LocalRecovery[];
    protection: { mask: MaskRef; sourceSnapshotId: string } | null;
    brush: { sourceSnapshotId: string; radius: number; hardness: number; opacity: number };
    seedTolerancePct: number; pauseShrink: boolean };
  result: { rgba: BlobRef; width: number; height: number; inputKey: string; generation: number;
    sourceSnapshotId: string; baseSnapshotId: string } | null;
  view: { mode: 'result' | 'original' | 'compare' | 'alpha'; background: 'checker' | 'black' | 'white' | RGB;
    zoom: number; pan: PixelPoint; checkPoint: PixelPoint | null };
};
