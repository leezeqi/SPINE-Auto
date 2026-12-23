import type {Raster, RGB} from '../cutout-processing/types.ts';
import type {SourceKey} from '../image-processing/workSource.ts';
import type {InputClassification} from './inputClassification.ts';
import type {CleanupCompilation} from './cleanupCompiler.ts';
import type {BackgroundDocumentV2, LocalRecovery, MatteBinding, PointClear, RestoreStroke, Snapshot, StageSetting} from './documentTypes.ts';
import type {RecoveryArtifact,ColorDiagnostic} from './recoveryArtifacts.ts';
import type {SeedClearResult} from './seedResults.ts';
import type {NoiseCleanupResult} from './noiseResults.ts';
import type {ContributionReplayArtifact} from './contributionReplay.ts';
import type {PaletteResult} from './paletteResults.ts';

export type PipelineGroup = 'core' | 'repair' | 'enhancement' | 'output';
export type PipelineOperation =
  | {kind:'base-segmentation';backgroundRgb:RGB|null;tolerancePct:number}
  | {kind:'professional-recipe';config:NonNullable<BackgroundDocumentV2['professional']['config']>}
  | {kind:'seed-clear';command:PointClear}
  | {kind:'anti-alias';backgroundRgb:RGB|null;tolerancePct:number;boundaryBand:number}
  | {kind:'gaussian';sigma:number}
  | {kind:'support-shrink';radius:number}
  | {kind:'feather';radius:number}
  | {kind:'special-stage';setting:StageSetting;backgroundRgb?:RGB|null;tolerancePct?:number}
  | {kind:'edge-color';backgroundRgb:RGB|null;strengthPct:number;boundaryRadius:number;intent:'automatic'|'explicit-pollution'}
  | {kind:'low-alpha';threshold:number}
  | {kind:'candidate-islands';minimumArea:number;alphaThreshold:number;backgroundRgb:RGB|null;tolerancePct:number}
  | {kind:'protection';protection:NonNullable<BackgroundDocumentV2['repairs']['protection']>}
  | {kind:'restore-strokes';strokes:RestoreStroke[]}
  | {kind:'restore-recovery';strokes:RestoreStroke[];recoveries:LocalRecovery[];bindings:MatteBinding[]}
  | {kind:'finalize'};

export type PlannedStage = {
  instanceId:string;
  group:PipelineGroup;
  implementation:string;
  enabled:boolean;
  skipReason:string|null;
  operation:PipelineOperation;
};
export type CompiledBackgroundPlan = {
  version:'background-plan-v2';
  documentId:string;
  sourceSnapshotId:string;
  baseSnapshotId:string;
  width:number;
  height:number;
  inputKey:string;
  keys:{core:string;repair:string;enhancement:string};
  classification:InputClassification;
  cleanup:CleanupCompilation;
  stages:PlannedStage[];
  snapshots:Snapshot[];
  protection:BackgroundDocumentV2['repairs']['protection'];
  models:BackgroundDocumentV2['models'];
  unavailableImplementations:string[];
};
/** Worker payloads contain owned, verified byte copies, never storage handles or model clients. */
export type PreparedPipelineInput = {
  plan:CompiledBackgroundPlan;
  snapshots:Array<{snapshotId:string;raster:Raster}>;
  masks:Array<{blobId:string;bytes:Uint8Array}>;
  secondary:Array<{key:SourceKey;raster:Raster}>;
};
export type StageTrace = {
  instanceId:string;
  group:PipelineGroup;
  implementation:string;
  status:'started'|'finished'|'skipped'|'cached';
  reason:string|null;
  inputHash?:string;
  outputHash?:string;
};
export type PipelineResult = {
  evidenceHash:string;
  raster:Raster;
  inputKey:string;
  rgbaSha256:string;
  sourceSnapshotId:string;
  baseSnapshotId:string;
  trace:StageTrace[];
  artifacts:RecoveryArtifact[];
  diagnostics:PipelineColorDiagnostic[];
  seedResults:SeedClearResult[];
  noiseResults:NoiseCleanupResult[];
  contributionReplay:ContributionReplayArtifact|null;
  paletteResults:PaletteResult[];
  finalVisibleRgbColors:number|null;
};
export type PipelineColorDiagnostic=ColorDiagnostic & {artifactRecordId:string|null};
