import type {Raster} from '../cutout-processing/types.ts';
import {encodeBrowserRgbaPng,decodeBrowserRgbaPng} from '../image-processing/browserPngCodec.ts';
import type {MaskRef,RecoveryRecord,Snapshot,Scope} from './documentTypes.ts';
import type {PipelineHandlerContext} from './pipelineExecutor.ts';
import type {PipelineOperation} from './pipelineTypes.ts';
import type {RecoveryArtifactSnapshot} from './recoveryArtifacts.ts';
import {validateCoverage} from './recoveryArtifacts.ts';
import {sourceKeyIdentity,validateScopeShape} from './documentResources.ts';
import {canonicalInput,inputHash,collectMaskRefs} from './planCompiler.ts';
import {hashBytes,hashRgba} from './snapshots.ts';
import {replayLocalRecoveryContributions,type PreparedLocalStroke} from './localRecoveryKernel.ts';
import * as v from './validationPrimitives.ts';

type RecoveryOperation=Extract<PipelineOperation,{kind:'restore-recovery'}>;
type HashedMask={bytes:Uint8Array;sha256:string};
type KernelResult=ReturnType<typeof replayLocalRecoveryContributions>;
type KernelDiagnostic=KernelResult['strokes'][number]['operations'][number];
type Diagnostic=Omit<KernelDiagnostic,'effectiveMask'|'correctedMask'|'lowConfidenceMask'|'historyMask'|'clippedMask'>&{
 scope:HashedMask;effectiveMask:HashedMask;correctedMask:HashedMask;lowConfidenceMask:HashedMask;historyMask:HashedMask;clippedMask:HashedMask;
 confidence:'known-composite-with-quantization'|'estimate'|'not-run';reason:'bound-recovery'|'already-foreground';
};
export type ContributionReplayArtifact={
 version:'contribution-replay-v2';repairKey:string;manifestHash:string;
 base:RecoveryArtifactSnapshot;output:RecoveryArtifactSnapshot;
 baseSourceMetadata:Snapshot;/** Ancestry only; these are not claims about all final mixed pixels. */baseRecoveryRecords:RecoveryRecord[];
 sources:Array<{metadata:Snapshot;raster:Raster}>;masks:Array<{ref:MaskRef;bytes:Uint8Array}>;
 operation:RecoveryOperation;
 baseRemainingContributionMask:HashedMask;
 strokes:Array<{strokeId:string;sourceSnapshotId:string;sourceMode:'known-composite-with-quantization'|'estimate'|'already-foreground';coverage:HashedMask;historyScope:HashedMask;remainingContributionMask:HashedMask;operations:Diagnostic[]}>;
};
export type StageContributionOutput={raster:Raster;contributionReplay:ContributionReplayArtifact};
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','contributionReplay');};
const copyRaster=(r:Raster):Raster=>({width:r.width,height:r.height,rgba:new Uint8ClampedArray(r.rgba)});
const hashed=async(bytes:Uint8Array):Promise<HashedMask>=>({bytes:new Uint8Array(bytes),sha256:await hashBytes(bytes)});

/** Replaces byte arrays by their real hashes so both metadata and payloads are bound. */
async function manifestValue(value:unknown,signal?:AbortSignal,seen=new WeakSet<object>()):Promise<unknown>{
 abort(signal);
 if(!value||typeof value!=='object')return value;
 if(ArrayBuffer.isView(value)){
  if(typeof SharedArrayBuffer!=='undefined'&&value.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','contributionReplay');
  if(!(value instanceof Uint8Array)&&!(value instanceof Uint8ClampedArray))v.invalid('BG_REPLAY_BYTES_INVALID','contributionReplay');
  return {byteType:value.constructor.name,byteLength:value.byteLength,sha256:await hashBytes(new Uint8Array(value.buffer,value.byteOffset,value.byteLength))};
 }
 if(seen.has(value))v.invalid('BG_REPLAY_CYCLE','contributionReplay');seen.add(value);
 const out:unknown[]|Record<string,unknown>=Array.isArray(value)?[]:{};
 for(const [key,child] of Object.entries(value))(out as Record<string,unknown>)[key]=await manifestValue(child,signal,seen);
 seen.delete(value);return out;
}
export async function contributionManifestHash(artifact:Omit<ContributionReplayArtifact,'manifestHash'>|ContributionReplayArtifact,signal?:AbortSignal):Promise<string>{
 const {manifestHash:_,...rest}=artifact as ContributionReplayArtifact;
 return inputHash(await manifestValue(rest,signal));
}
export function contributionReplayBytes(artifact:ContributionReplayArtifact):number{
 let bytes=0;const metadata=JSON.stringify(artifact,(_key,value:unknown)=>{if(ArrayBuffer.isView(value)){bytes+=value.byteLength;return {bytes:value.byteLength};}return value;});
 return bytes+new TextEncoder().encode(metadata).byteLength;
}

/** The handler owns an execution package; no storage writes and no mutation of old history. */
export async function runBoundLocalRecovery(context:PipelineHandlerContext,operation:PipelineOperation):Promise<StageContributionOutput>{
 if(operation.kind!=='restore-recovery')v.invalid('BG_KERNEL_OPERATION_MISMATCH','localRecovery.operation');
 const signal=context.signal;abort(signal);const op=structuredClone(operation),base=context.beforeRestore;
 if(!base)v.invalid('BG_RESTORE_BASE_MISSING','localRecovery');
 const count=base.width*base.height,baseMeta=context.baseMetadata,baseRecords=structuredClone(context.coreRecoveryRecords);
 const sources=new Map<string,{metadata:Snapshot;raster:Raster}>(),masks=new Map<string,{ref:MaskRef;bytes:Uint8Array}>();
 const metadata=(id:string):Snapshot=>{
  const found=sources.get(id);if(found)return found.metadata;
  const meta=context.metadata(id);
  if(meta.width!==base.width||meta.height!==base.height||meta.coordinateFrameId!==baseMeta.coordinateFrameId||sourceKeyIdentity(meta.rootSourceKey)!==sourceKeyIdentity(baseMeta.rootSourceKey))v.invalid('BG_COORDINATE_OR_SOURCE_MISMATCH','localRecovery.source');
  const raster=context.snapshot(id);sources.set(id,{metadata:structuredClone(meta),raster});return meta;
 };
 const scope=(value:Scope):Uint8Array=>{
  validateScopeShape(value,'localRecovery.scope');metadata(value.kind==='whole-image'?value.snapshotId:value.mask.snapshotId);
  const bytes=context.scope(value);validateCoverage(bytes,count,'localRecovery.scope');
  if(value.kind==='mask'){
   const old=masks.get(value.mask.blobId);if(old&&canonicalInput(old.ref)!==canonicalInput(value.mask))v.invalid('BG_BLOB_REFERENCE_CONFLICT','localRecovery.scope');
   masks.set(value.mask.blobId,{ref:structuredClone(value.mask),bytes:new Uint8Array(bytes)});
  }return bytes;
 };
 const recordScope=async(record:RecoveryRecord):Promise<Uint8Array>=>{
  const before=metadata(record.inputSnapshotId),after=metadata(record.outputSnapshotId),bytes=scope(record.scope);
  if(before.rgba.sha256!==record.inputHash||after.rgba.sha256!==record.outputHash||await hashBytes(bytes)!==record.scopeHash)v.invalid('BG_RECOVERY_RECORD_HASH','localRecovery.history');
  if(record.method==='known-background-unmix')metadata(record.alphaSnapshotId);return bytes;
 };
 const strokeIds=new Set<string>(),recoveryIds=new Set<string>(),bindingIds=new Set<string>();
 for(const binding of op.bindings){v.text(binding.bindingId,'localRecovery.binding.id');if(bindingIds.has(binding.bindingId))v.invalid('BG_DUPLICATE_ID','localRecovery.binding');bindingIds.add(binding.bindingId);}
 for(const stroke of op.strokes){v.text(stroke.id,'localRecovery.stroke.id');if(strokeIds.has(stroke.id))v.invalid('BG_DUPLICATE_ID','localRecovery.stroke');strokeIds.add(stroke.id);}
 for(const row of op.recoveries){
  v.text(row.id,'localRecovery.id');v.text(row.undoGroupId,'localRecovery.undoGroupId');v.bool(row.enabled,'localRecovery.enabled');
  if(recoveryIds.has(row.id))v.invalid('BG_DUPLICATE_ID','localRecovery.id');recoveryIds.add(row.id);
  v.enumeration(row.implementation,'localRecovery.implementation',['restore-unmix-v2']);v.enumeration(row.colorSpace,'localRecovery.colorSpace',['linear-srgb']);
  v.rgb(row.backgroundRgb,'localRecovery.backgroundRgb');v.integer(row.strengthPct,'localRecovery.strengthPct',0,100);v.integer(row.boundaryRadius,'localRecovery.boundaryRadius',1,16);v.integer(row.alphaFloor,'localRecovery.alphaFloor',26,26);
  const ids=v.array(row.restoreStrokeIds,'localRecovery.restoreStrokeIds',1);if(new Set(ids).size!==ids.length)v.invalid('BG_DUPLICATE_ID','localRecovery.restoreStrokeIds');
  for(const id of ids){const stroke=op.strokes.find(s=>s.id===id);if(!stroke)v.invalid('BG_RECOVERY_STROKE_MISSING','localRecovery');if(stroke.sourceSnapshotId!==row.compositeSnapshotId)v.invalid('BG_RECOVERY_MIXED_SOURCES','localRecovery');}
  const binding=op.bindings.find(b=>b.bindingId===row.matteBindingId);if(!binding)v.invalid('BG_MATTE_BINDING_MISSING','localRecovery');
  if(binding.compositeSnapshotId!==row.compositeSnapshotId||binding.alphaSnapshotId!==row.alphaSnapshotId||binding.colorSpace!==row.colorSpace)v.invalid('BG_LOCAL_RECOVERY_BINDING','localRecovery');
  const c=metadata(row.compositeSnapshotId),alpha=metadata(row.alphaSnapshotId);
  if(alpha.alphaSemantics!=='authored')v.invalid('BG_MATTE_ALPHA_SEMANTICS','localRecovery');
  v.enumeration(binding.origin,'localRecovery.origin',['known-composite','model-estimate','manual-approved']);v.text(binding.generatorVersion,'localRecovery.generatorVersion');
  if(binding.coordinateFrameId!==c.coordinateFrameId)v.invalid('BG_COORDINATE_OR_SOURCE_MISMATCH','localRecovery');
  if(binding.origin==='known-composite'&&c.rgbSemantics!=='composited-known-background')v.invalid('BG_MATTE_COMPOSITE_PROVENANCE','localRecovery');
  const selected=scope(row.scope),trusted=scope(binding.scope);if(selected.some((n,p)=>n>trusted[p]!))v.invalid('BG_RECOVERY_OUTSIDE_MATTE_SCOPE','localRecovery');
 }
 const prepared:PreparedLocalStroke[]=[],actualHistories:Uint8Array[]=[],configurations:Array<Array<{confidence:Diagnostic['confidence'];reason:Diagnostic['reason']}>>=[];
 for(const stroke of op.strokes.filter(s=>s.enabled)){
  abort(signal);const sourceMeta=metadata(stroke.sourceSnapshotId),source=sources.get(stroke.sourceSnapshotId)!.raster,strokeScope=scope(stroke.scope),coverage=scope({kind:'mask',mask:stroke.coverage});
  if(stroke.coverage.snapshotId!==stroke.sourceSnapshotId||coverage.some((n,p)=>n>strokeScope[p]!))v.invalid('BG_STROKE_OUTSIDE_SCOPE','localRecovery');
  const history=new Uint8Array(count);for(const record of sourceMeta.recoveryRecords){const region=await recordScope(record);for(let p=0;p<count;p++)history[p]=Math.max(history[p]!,region[p]!);}
  actualHistories.push(history);const foreground=sourceMeta.rgbSemantics==='foreground',operations:PreparedLocalStroke['operations']=[],config:typeof configurations[number]=[];let priorKey:string|null=null,runIndex=-1,lastAppliedRun=-2;
  for(const row of op.recoveries.filter(r=>r.enabled)){
   const binding=op.bindings.find(b=>b.bindingId===row.matteBindingId)!,selected=scope(row.scope),alphaMeta=metadata(row.alphaSnapshotId);
   const key=canonicalInput({binding,composite:metadata(row.compositeSnapshotId).rgba,alpha:alphaMeta.rgba,backgroundRgb:row.backgroundRgb,colorSpace:row.colorSpace,strengthPct:row.strengthPct,boundaryRadius:row.boundaryRadius,alphaFloor:row.alphaFloor,implementation:row.implementation});
   if(key!==priorKey)runIndex++;priorKey=key;
   // Preserve barriers in the original operation list, even when the middle
   // operation addresses only a different stroke.
   if(!row.restoreStrokeIds.includes(stroke.id))continue;
   if(lastAppliedRun===runIndex){const last=operations.at(-1)!;last.operationIds.push(row.id);for(let p=0;p<count;p++)last.scope[p]=Math.max(last.scope[p]!,selected[p]!);}
   else{
    operations.push({operationIds:[row.id],scope:selected,alpha:sources.get(row.alphaSnapshotId)!.raster,backgroundRgb:[...row.backgroundRgb],strengthPct:row.strengthPct,boundaryRadius:row.boundaryRadius,alphaFloor:26});
    config.push({confidence:foreground?'not-run':binding.origin==='known-composite'?'known-composite-with-quantization':'estimate',reason:foreground?'already-foreground':'bound-recovery'});
   }lastAppliedRun=runIndex;
  }
  configurations.push(config);prepared.push({strokeId:stroke.id,source,coverage,historyScope:foreground?new Uint8Array(count).fill(255):history,operations});
 }
 const result=replayLocalRecoveryContributions(base,prepared,signal);
 // Retain ancestry closure without rewriting records, including core-stage records.
 metadata(baseMeta.snapshotId);for(const record of baseRecords)await recordScope(record);
 const visited=new Set<string>();while([...sources.keys()].some(id=>!visited.has(id))){for(const [id,item] of [...sources])if(!visited.has(id)){visited.add(id);for(const record of item.metadata.recoveryRecords)await recordScope(record);}}
 for(const ref of collectMaskRefs(op))scope({kind:'mask',mask:ref});
 const surviving:Uint8Array[]=prepared.map(()=>new Uint8Array(count)),baseSurviving=new Uint8Array(count);
 for(let p=0;p<count;p++){
  if((p&65535)===0)abort(signal);let blocked=false;
  for(let i=prepared.length-1;i>=0;i--){const s=prepared[i]!;if(!blocked&&s.coverage[p]!>0&&s.source.rgba[p*4+3]!>0)surviving[i]![p]=255;if(s.coverage[p]===255)blocked=true;}
  if(!blocked&&base.rgba[p*4+3]!>0)baseSurviving[p]=255;
 }
 const strokes:ContributionReplayArtifact['strokes']=[];
 for(const [i,stroke] of prepared.entries()){
  const sourceSnapshotId=op.strokes.find(s=>s.id===stroke.strokeId)!.sourceSnapshotId,sourceMeta=metadata(sourceSnapshotId),operations:Diagnostic[]=[];
  for(const [j,d] of result.strokes[i]!.operations.entries())operations.push({operationIds:[...d.operationIds],stats:{...d.stats},scope:await hashed(stroke.operations[j]!.scope),effectiveMask:await hashed(d.effectiveMask),correctedMask:await hashed(d.correctedMask),lowConfidenceMask:await hashed(d.lowConfidenceMask),historyMask:await hashed(sourceMeta.rgbSemantics==='foreground'?new Uint8Array(count):d.historyMask),clippedMask:await hashed(d.clippedMask),...configurations[i]![j]!});
  // A foreground skip is not a synthetic history hit.
  if(sourceMeta.rgbSemantics==='foreground')for(const d of operations)d.stats.historyPixels=0;
  strokes.push({strokeId:stroke.strokeId,sourceSnapshotId,sourceMode:sourceMeta.rgbSemantics==='foreground'?'already-foreground':configurations[i]!.length>0&&configurations[i]!.every(c=>c.confidence==='known-composite-with-quantization')?'known-composite-with-quantization':'estimate',coverage:await hashed(stroke.coverage),historyScope:await hashed(actualHistories[i]!),remainingContributionMask:await hashed(surviving[i]!),operations});
 }
 const repairKey=context.repairKey;v.hash(repairKey,'localRecovery.repairKey');
 const snapshot=async(role:'base'|'output',image:Raster):Promise<RecoveryArtifactSnapshot>=>{
  const rgba=copyRaster(image),rgbaHash=await hashRgba(rgba),png=encodeBrowserRgbaPng(rgba),pngSha256=await hashBytes(png),snapshotId='bg-contribution-'+role+'-'+(await inputHash({repairKey,rgbaHash,role,baseMeta,baseRecords})).slice(7);
  const original=context.base;let alphaSemantics=baseMeta.alphaSemantics;for(let i=3;i<rgba.rgba.length;i+=4)if(rgba.rgba[i]!==original.rgba[i]){alphaSemantics='authored';break;}
  return {metadata:{snapshotId,coordinateFrameId:baseMeta.coordinateFrameId,rootSourceKey:structuredClone(baseMeta.rootSourceKey),rgba:{blobId:snapshotId+'-rgba',sha256:rgbaHash,byteLength:rgba.rgba.length},pngSha256,width:rgba.width,height:rgba.height,pixelFormat:'straight-alpha-rgba8',alphaSemantics,rgbSemantics:'unknown',recoveryRecords:[]},raster:rgba,png};
 };
 const artifact:ContributionReplayArtifact={version:'contribution-replay-v2',repairKey,manifestHash:'',base:await snapshot('base',base),output:await snapshot('output',result.raster),baseSourceMetadata:structuredClone(baseMeta),baseRecoveryRecords:baseRecords,sources:[...sources.values()].map(s=>structuredClone(s)),masks:[...masks.values()].map(m=>structuredClone(m)),operation:op,baseRemainingContributionMask:await hashed(baseSurviving),strokes};
 artifact.manifestHash=await contributionManifestHash(artifact,signal);abort(signal);return {raster:copyRaster(result.raster),contributionReplay:artifact};
}

/** Verifies and replays the package without a document, model, database or live pipeline. */
export async function replayContributionArtifact(input:ContributionReplayArtifact,signal?:AbortSignal):Promise<Raster>{
 abort(signal);if(!input||input.version!=='contribution-replay-v2')v.invalid('BG_IMPLEMENTATION_UNAVAILABLE','contributionReplay.version');
 // Capture before the first await; hashing the capture also rejects shared buffers.
 const artifact=structuredClone(input);if(await contributionManifestHash(artifact,signal)!==artifact.manifestHash)v.invalid('BG_REPLAY_MANIFEST_MISMATCH','contributionReplay');
 const sourceMap=new Map<string,{metadata:Snapshot;raster:Raster}>(),maskMap=new Map<string,{ref:MaskRef;bytes:Uint8Array}>();
 for(const item of artifact.sources){if(sourceMap.has(item.metadata.snapshotId))v.invalid('BG_DUPLICATE_SNAPSHOT','contributionReplay');if(await hashRgba(item.raster)!==item.metadata.rgba.sha256)v.invalid('BG_SNAPSHOT_HASH_MISMATCH','contributionReplay');sourceMap.set(item.metadata.snapshotId,item);}
 for(const item of artifact.masks){validateCoverage(item.bytes,artifact.base.raster.width*artifact.base.raster.height,'contributionReplay.mask');if(maskMap.has(item.ref.blobId))v.invalid('BG_DUPLICATE_ID','contributionReplay');if(await hashBytes(item.bytes)!==item.ref.sha256)v.invalid('BG_MASK_HASH_MISMATCH','contributionReplay');maskMap.set(item.ref.blobId,item);}
 for(const item of [artifact.base,artifact.output]){
  if(await hashRgba(item.raster)!==item.metadata.rgba.sha256||await hashBytes(item.png)!==item.metadata.pngSha256)v.invalid('BG_SNAPSHOT_HASH_MISMATCH','contributionReplay');
  const decoded=decodeBrowserRgbaPng(item.png);if(await hashRgba(decoded)!==item.metadata.rgba.sha256)v.invalid('BG_REPLAY_PNG_MISMATCH','contributionReplay');
 }
 const metadata=(id:string)=>{const found=sourceMap.get(id);if(!found)v.invalid('BG_SNAPSHOT_MISSING','contributionReplay');return structuredClone(found.metadata);};
 const snapshot=(id:string)=>{metadata(id);return copyRaster(sourceMap.get(id)!.raster);};
 const mask=(ref:MaskRef)=>{const found=maskMap.get(ref.blobId);if(!found||canonicalInput(found.ref)!==canonicalInput(ref))v.invalid('BG_MASK_MISSING','contributionReplay');return new Uint8Array(found.bytes);};
 if(canonicalInput(metadata(artifact.baseSourceMetadata.snapshotId))!==canonicalInput(artifact.baseSourceMetadata))v.invalid('BG_REPLAY_SOURCE_MISMATCH','contributionReplay');
 const ctx:PipelineHandlerContext={source:snapshot(artifact.baseSourceMetadata.snapshotId),base:snapshot(artifact.baseSourceMetadata.snapshotId),beforeRestore:copyRaster(artifact.base.raster),baseMetadata:structuredClone(artifact.baseSourceMetadata),coreRecoveryRecords:structuredClone(artifact.baseRecoveryRecords),repairKey:artifact.repairKey,signal,protection:null,recoveredScope:new Uint8Array(artifact.base.raster.width*artifact.base.raster.height),metadata,snapshot,mask,scope:(scope:Scope)=>{validateScopeShape(scope,'contributionReplay.scope');metadata(scope.kind==='whole-image'?scope.snapshotId:scope.mask.snapshotId);return scope.kind==='whole-image'?new Uint8Array(artifact.base.raster.width*artifact.base.raster.height).fill(255):mask(scope.mask);},secondary:()=>v.invalid('BG_SOURCE_UNEXPECTED','contributionReplay')};
 const rebuilt=await runBoundLocalRecovery(ctx,artifact.operation);if(rebuilt.contributionReplay.manifestHash!==artifact.manifestHash)v.invalid('BG_REPLAY_RESULT_MISMATCH','contributionReplay');abort(signal);return rebuilt.raster;
}
