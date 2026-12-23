import type {Raster,RGB} from '../cutout-processing/types.ts';
import {encodeBrowserRgbaPng} from '../image-processing/browserPngCodec.ts';
import type {MaskRef,RecoveryRecord,Snapshot} from './documentTypes.ts';
import {hashBytes,hashRgba} from './snapshots.ts';
import {inputHash} from './planCompiler.ts';
import * as v from './validationPrimitives.ts';

export type RecoveryDescription=
  | {method:'foreground-estimation';operatorVersion:string}
  | {method:'known-background-unmix';operatorVersion:string;backgroundRgb:RGB;alphaSnapshotId:string;colorSpace:'linear-srgb'};
export type RecoveryArtifactSnapshot={metadata:Snapshot;raster:Raster;png:Uint8Array};
export type RecoveryArtifact={
  record:RecoveryRecord;
  snapshots:[RecoveryArtifactSnapshot,RecoveryArtifactSnapshot];
  mask:{ref:MaskRef;bytes:Uint8Array};
};
export type ColorDiagnostic={
  stageId:string;
  method:'minimum-feasible-alpha'|'bound-linear-unmix'|'chroma-suppression';
  intent:'automatic'|'explicit-pollution'|'explicit-binding';
  confidence:'estimate'|'known-composite-with-quantization'|'not-run';
  reason:'processed'|'already-foreground'|'no-eligible-edge'|'neutral-parameter'|'unsupported-chroma';
  processedPixels:number;
  skippedHistoryPixels:number;
  alphaChangedPixels:number;
  clippedChannels:number;
  clampMagnitude:number;
  lowConfidenceScope:Uint8Array;
  clippedScope:Uint8Array;
};
export type StageColorOutput={raster:Raster;provenance?:{description:RecoveryDescription;processedScope:Uint8Array};diagnostic:ColorDiagnostic};

/** Stage-derived immutable byte payloads. B14 commits them; this function does no storage I/O. */
export async function createRecoveryArtifact(input:{
  stageKey:string;
  sourceMetadata:Snapshot;
  inheritedRecords?:RecoveryRecord[];
  before:Raster;
  after:Raster;
  processedScope:Uint8Array;
  description:RecoveryDescription;
  beforeAlphaSemantics?:Snapshot['alphaSemantics'];
  afterAlphaSemantics?:Snapshot['alphaSemantics'];
  signal?:AbortSignal;
}):Promise<RecoveryArtifact>{
  const signal=input.signal;abort(signal);
  const {before,after,processedScope}=input;
  validateRaster(before);validateRaster(after);
  if(before.width!==after.width||before.height!==after.height)v.invalid('BG_RECOVERY_DIMENSIONS','recovery');
  validateCoverage(processedScope,before.width*before.height,'recovery.processedScope');
  if(!processedScope.some(value=>value>0))v.invalid('BG_RECOVERY_SCOPE_EMPTY','recovery.processedScope');
  v.text(input.stageKey,'recovery.stageKey');v.text(input.description.operatorVersion,'recovery.operatorVersion');
  if(input.description.method==='known-background-unmix'){
    v.rgb(input.description.backgroundRgb,'recovery.backgroundRgb');v.text(input.description.alphaSnapshotId,'recovery.alphaSnapshotId');
    v.enumeration(input.description.colorSpace,'recovery.colorSpace',['linear-srgb']);
  }else v.enumeration(input.description.method,'recovery.method',['foreground-estimation']);
  const beforeAlphaSemantics=input.beforeAlphaSemantics??input.sourceMetadata.alphaSemantics,afterAlphaSemantics=input.afterAlphaSemantics??input.sourceMetadata.alphaSemantics;
  for(const value of [beforeAlphaSemantics,afterAlphaSemantics])v.enumeration(value,'recovery.alphaSemantics',['authored','composited-on-known-background','unknown']);
  const captured=structuredClone({stageKey:input.stageKey,sourceMetadata:input.sourceMetadata,inheritedRecords:input.inheritedRecords??input.sourceMetadata.recoveryRecords,before,after,processedScope,description:input.description,beforeAlphaSemantics,afterAlphaSemantics});
  const metadata=captured.sourceMetadata;
  if(metadata.width!==before.width||metadata.height!==before.height||metadata.rootSourceKey.width!==before.width||metadata.rootSourceKey.height!==before.height)v.invalid('BG_RECOVERY_DIMENSIONS','recovery.sourceMetadata');
  const inputPixelHash=await hashRgba(captured.before),outputPixelHash=await hashRgba(captured.after),scopeHash=await hashBytes(captured.processedScope);abort(signal);
  const stamp=(await inputHash({stageKey:captured.stageKey,sourceSnapshotId:metadata.snapshotId,coordinateFrameId:metadata.coordinateFrameId,rootSourceKey:metadata.rootSourceKey,inheritedRecords:captured.inheritedRecords,inputPixelHash,outputPixelHash,scopeHash,description:captured.description,beforeAlphaSemantics:captured.beforeAlphaSemantics,afterAlphaSemantics:captured.afterAlphaSemantics})).slice(7);
  const inputId='bg-color-input-'+stamp,outputId='bg-color-output-'+stamp;
  const mask:RecoveryArtifact['mask']={ref:{blobId:'bg-color-scope-'+stamp,sha256:scopeHash,byteLength:captured.processedScope.length,format:'u8-coverage',width:captured.before.width,height:captured.before.height,snapshotId:inputId},bytes:captured.processedScope};
  const record:RecoveryRecord={recordId:'bg-color-record-'+stamp,scope:{kind:'mask',mask:mask.ref},scopeHash,inputSnapshotId:inputId,outputSnapshotId:outputId,inputHash:inputPixelHash,outputHash:outputPixelHash,...captured.description};
  const records=structuredClone(captured.inheritedRecords);
  if(new Set(records.map(r=>r.recordId)).size!==records.length)v.invalid('BG_DUPLICATE_ID','recovery.inheritedRecords');
  if(records.some(r=>r.recordId===record.recordId))v.invalid('BG_IMMUTABLE_RECORD_REDEFINED','recovery.recordId');
  const snapshots:RecoveryArtifactSnapshot[]=[];
  for(const [snapshotId,raster,pixelHash,history,alphaSemantics] of [[inputId,captured.before,inputPixelHash,records,captured.beforeAlphaSemantics],[outputId,captured.after,outputPixelHash,[...records,record],captured.afterAlphaSemantics]] as const){
    abort(signal);const png=encodeBrowserRgbaPng(raster),pngSha256=await hashBytes(png);abort(signal);
    snapshots.push({metadata:{snapshotId,coordinateFrameId:metadata.coordinateFrameId,rootSourceKey:structuredClone(metadata.rootSourceKey),rgba:{blobId:snapshotId+'-rgba',sha256:pixelHash,byteLength:raster.rgba.length},pngSha256,width:raster.width,height:raster.height,pixelFormat:'straight-alpha-rgba8',alphaSemantics,rgbSemantics:'unknown',recoveryRecords:structuredClone([...history])},raster,png});
  }
  return {record,snapshots:snapshots as RecoveryArtifact['snapshots'],mask};
}

export function recoveryArtifactBytes(artifact:RecoveryArtifact):number{
  return artifact.mask.bytes.byteLength+artifact.snapshots.reduce((sum,item)=>sum+item.raster.rgba.byteLength+item.png.byteLength,0)+new TextEncoder().encode(JSON.stringify({record:artifact.record,metadata:artifact.snapshots.map(item=>item.metadata),mask:artifact.mask.ref})).byteLength;
}
export function colorDiagnosticBytes(diagnostic:ColorDiagnostic):number{
  return diagnostic.lowConfidenceScope.byteLength+diagnostic.clippedScope.byteLength+new TextEncoder().encode(JSON.stringify({...diagnostic,lowConfidenceScope:undefined,clippedScope:undefined})).byteLength;
}
export function validateCoverage(bytes:Uint8Array,count:number,path:string):void{
  if(!(bytes instanceof Uint8Array)||bytes.length!==count)v.invalid('BG_MASK_DIMENSIONS',path);
  if(typeof SharedArrayBuffer!=='undefined'&&bytes.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED',path);
}
function validateRaster(source:Raster):void{
  if(!source||typeof source!=='object')v.invalid('BG_RECOVERY_RASTER_INVALID','recovery.raster');
  v.integer(source.width,'recovery.width',1,16_000_000);v.integer(source.height,'recovery.height',1,16_000_000);
  if(source.width*source.height>16_000_000)v.invalid('BG_PIXEL_BUDGET','recovery.raster');
  if(!(source.rgba instanceof Uint8ClampedArray)||source.rgba.length!==source.width*source.height*4)v.invalid('BG_RECOVERY_RASTER_INVALID','recovery.raster');
  if(typeof SharedArrayBuffer!=='undefined'&&source.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','recovery.raster');
}
function abort(signal?:AbortSignal):void{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','recovery');}
