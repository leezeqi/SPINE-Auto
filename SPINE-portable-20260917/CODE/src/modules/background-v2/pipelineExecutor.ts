import {applyCutoutStages} from '../cutout-processing/stages.ts';
import {processSoftMatte} from '../cutout-processing/softMatte.ts';
import {colorAdjustmentsV2} from './colorAdjustments.ts';
import {runLegacyProfessional,validateLegacyProfessional,requireLegacyReady} from './legacyExecution.ts';
import type {CutoutStage, Raster} from '../cutout-processing/types.ts';
import {sourceKeyIdentity,validateBlobRef,validateMaskRef,validateSourceKey,validateScopeShape} from './documentResources.ts';
import type {MaskRef,Scope,Snapshot,RecoveryRecord} from './documentTypes.ts';
import {validateModelConfig} from './modelValidation.ts';
import {calculatePlanKeys,collectMaskRefs,canonicalInput,inputHash as planInputHash} from './planCompiler.ts';
import type {
  PipelineOperation,
  PipelineResult,
  PipelineColorDiagnostic,
  PlannedStage,
  PreparedPipelineInput,
  StageTrace,
} from './pipelineTypes.ts';
import {hashBytes,hashRgba} from './snapshots.ts';
import {pipelineEvidenceHash} from './pipelineEvidence.ts';
import * as v from './validationPrimitives.ts';
import {supportShrinkV2} from './exactDistance.ts';
import {boundaryAntiAlias,gaussianAlphaV2,featherAlphaV2,layeredErosionV2} from './boundaryKernels.ts';
import {createRecoveryArtifact,recoveryArtifactBytes,colorDiagnosticBytes,validateCoverage,type RecoveryArtifact,type ColorDiagnostic,type StageColorOutput} from './recoveryArtifacts.ts';
import {edgeColorEstimate,chromaDespillV2,lowAlphaCleanupV2} from './colorStages.ts';
import {computeSeedMask,applySeedMask} from './seedClear.ts';
import {captureSeedResult,seedResultBytes,type SeedClearResult,type StageSeedOutput,type SeedClearReason} from './seedResults.ts';

import {candidateIslandsV2,lineAlphaCutoffV2} from './noiseCleanup.ts';
import {captureNoiseResult,noiseResultBytes,type NoiseCleanupResult,type StageNoiseOutput} from './noiseResults.ts';

import {replayRestoreContributions} from './restoreComposition.ts';
import {runBoundLocalRecovery,contributionReplayBytes,contributionManifestHash,type ContributionReplayArtifact,type StageContributionOutput} from './contributionReplay.ts';
import {runRetainedOrdinaryEnhancement,ordinaryStageDefinition} from './ordinaryStages.ts';
import {paletteLimitV2} from './paletteLimit.ts';
import {capturePaletteResult,countVisibleRgbColors,type PaletteResult,type StagePaletteOutput} from './paletteResults.ts';

const GROUPS=['core','repair','enhancement','output'] as const;
const OPERATION_KINDS=[
  'base-segmentation','professional-recipe','seed-clear','anti-alias','gaussian','support-shrink',
  'feather','special-stage','edge-color','low-alpha','candidate-islands','protection',
  'restore-strokes','restore-recovery','finalize',
] as const;
const CACHE_GROUPS=['core','repair','enhancement'] as const;
const DEFAULT_CACHE_BYTES=192*1024*1024;

export type PipelineHandlerContext={
  readonly source:Raster;
  readonly base:Raster;
  readonly beforeRestore:Raster|null;
  readonly signal?:AbortSignal;
  readonly protection:Uint8Array|null;
  readonly recoveredScope:Uint8Array;
  readonly baseMetadata:Snapshot;
  readonly coreRecoveryRecords:RecoveryRecord[];
  readonly repairKey:string;
  metadata(snapshotId:string):Snapshot;
  scope(scope:Scope):Uint8Array;
  snapshot(snapshotId:string):Raster;
  mask(ref:MaskRef):Uint8Array;
  secondary(key:Parameters<typeof sourceKeyIdentity>[0]):Raster;
};

export type PipelineHandler=(
  context:PipelineHandlerContext,
  operation:PipelineOperation,
  currentRaster:Raster,
)=>Raster|StageColorOutput|StageSeedOutput|StageNoiseOutput|StageContributionOutput|StagePaletteOutput|Promise<Raster|StageColorOutput|StageSeedOutput|StageNoiseOutput|StageContributionOutput|StagePaletteOutput>;

export type PipelineRegistryEntry={
  implementation:string;
  kind:PipelineOperation['kind'];
  handler:PipelineHandler;
};

let registrySequence=0;

export class PipelineRegistry{
  readonly cacheVersion:string;
  readonly entries:readonly PipelineRegistryEntry[];
  readonly #handlers:ReadonlyMap<string,PipelineHandler>;
  constructor(entries:readonly PipelineRegistryEntry[]){
    if(!Array.isArray(entries))v.invalid('BG_REGISTRY_INVALID','registry.entries');
    const captured:PipelineRegistryEntry[]=[],handlers=new Map<string,PipelineHandler>();
    entries.forEach((entry,index)=>{
      const path=`registry.entries[${index}]`;
      if(!entry||typeof entry!=='object')v.invalid('BG_REGISTRY_INVALID',path);
      const implementation=v.text(entry.implementation,`${path}.implementation`);
      const kind=v.enumeration(entry.kind,`${path}.kind`,OPERATION_KINDS);
      if(typeof entry.handler!=='function')v.invalid('BG_REGISTRY_INVALID',`${path}.handler`);
      const key=handlerKey(implementation,kind);
      if(handlers.has(key))v.invalid('BG_REGISTRY_DUPLICATE',path);
      handlers.set(key,entry.handler);
      captured.push(Object.freeze({implementation,kind,handler:entry.handler}));
    });
    this.cacheVersion=`pipeline-registry-${++registrySequence}`;
    this.entries=Object.freeze(captured);
    this.#handlers=handlers;
    Object.freeze(this);
  }
  resolve(implementation:string,kind:PipelineOperation['kind']):PipelineHandler|undefined{
    return this.#handlers.get(handlerKey(implementation,kind));
  }
}

type CachedStageHash={instanceId:string;inputHash:string;outputHash:string};
type CachedGroup={
  raster:Raster;
  beforeRestore:Raster|null;
  stages:CachedStageHash[];
  artifacts:RecoveryArtifact[];
  diagnostics:PipelineColorDiagnostic[];
  seedResults:SeedClearResult[];
  noiseResults:NoiseCleanupResult[];
  contributionReplay:ContributionReplayArtifact|null;
  paletteResults:PaletteResult[];
  bytes:number;
};

export class PipelineCache{
  readonly maxBytes:number;
  #bytes=0;
  readonly #entries=new Map<string,CachedGroup>();
  constructor(options:number|{maxBytes?:number}={}){
    const requested=typeof options==='number'?options:options.maxBytes??DEFAULT_CACHE_BYTES;
    this.maxBytes=v.integer(requested,'cache.maxBytes',1,Number.MAX_SAFE_INTEGER);
  }
  get size():number{return this.#entries.size;}
  get byteLength():number{return this.#bytes;}
  read(registry:PipelineRegistry,group:typeof CACHE_GROUPS[number],key:string):CachedGroup|undefined{
    const identity=cacheKey(registry,group,key),found=this.#entries.get(identity);
    if(!found)return undefined;
    this.#entries.delete(identity);this.#entries.set(identity,found);
    return cloneCached(found);
  }
  publish(registry:PipelineRegistry,group:typeof CACHE_GROUPS[number],key:string,value:Omit<CachedGroup,'bytes'>):void{
    raster(value.raster,'cache.raster');if(value.beforeRestore)raster(value.beforeRestore,'cache.beforeRestore',value.raster.width,value.raster.height);
    const identity=cacheKey(registry,group,key),captured=cloneCached({...value,bytes:0});
    captured.bytes=cachedBytes(captured);
    const old=this.#entries.get(identity);if(old){this.#entries.delete(identity);this.#bytes-=old.bytes;}
    if(captured.bytes>this.maxBytes)return;
    while(this.#bytes+captured.bytes>this.maxBytes&&this.#entries.size){
      const first=this.#entries.entries().next().value as [string,CachedGroup]|undefined;
      if(!first)break;this.#entries.delete(first[0]);this.#bytes-=first[1].bytes;
    }
    this.#entries.set(identity,captured);this.#bytes+=captured.bytes;
  }
  clear():void{this.#entries.clear();this.#bytes=0;}
}

type Resources={
  snapshots:Map<string,Raster>;
  masks:Map<string,{ref:MaskRef;bytes:Uint8Array}>;
  secondary:Map<string,Raster>;
};

const cloneRaster=(raster:Raster):Raster=>({width:raster.width,height:raster.height,rgba:new Uint8ClampedArray(raster.rgba)});
const handlerKey=(implementation:string,kind:string)=>`${implementation}\0${kind}`;
const cacheKey=(registry:PipelineRegistry,group:string,key:string)=>`${registry.cacheVersion}\0${group}\0${key}`;
const cachedBytes=(entry:CachedGroup)=>entry.raster.rgba.byteLength+(entry.beforeRestore?.rgba.byteLength??0)+entry.stages.reduce((sum,row)=>sum+2*(row.instanceId.length+row.inputHash.length+row.outputHash.length),0)+entry.artifacts.reduce((sum,item)=>sum+recoveryArtifactBytes(item),0)+entry.diagnostics.reduce((sum,item)=>sum+colorDiagnosticBytes(item),0)+entry.seedResults.reduce((sum,item)=>sum+seedResultBytes(item),0)+entry.noiseResults.reduce((sum,item)=>sum+noiseResultBytes(item),0)+(entry.contributionReplay?contributionReplayBytes(entry.contributionReplay):0)+new TextEncoder().encode(JSON.stringify(entry.paletteResults)).byteLength;
const cloneCached=(entry:CachedGroup):CachedGroup=>({
  raster:cloneRaster(entry.raster),
  beforeRestore:entry.beforeRestore?cloneRaster(entry.beforeRestore):null,
  stages:entry.stages.map(row=>({...row})),
  artifacts:structuredClone(entry.artifacts),
  diagnostics:structuredClone(entry.diagnostics),
  seedResults:structuredClone(entry.seedResults),
  noiseResults:structuredClone(entry.noiseResults),
  contributionReplay:structuredClone(entry.contributionReplay),
  paletteResults:structuredClone(entry.paletteResults??[]),
  bytes:entry.bytes,
});

function hasSharedBytes(value:unknown,seen=new WeakSet<object>()):boolean{
  if(typeof SharedArrayBuffer==='undefined'||!value||typeof value!=='object')return false;
  if(value instanceof SharedArrayBuffer)return true;
  if(ArrayBuffer.isView(value))return value.buffer instanceof SharedArrayBuffer;
  if(value instanceof ArrayBuffer||seen.has(value))return false;
  seen.add(value);
  return Object.values(value).some(child=>hasSharedBytes(child,seen));
}

function abort(signal:AbortSignal|undefined):void{
  if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','pipeline');
}

function raster(value:unknown,path:string,width?:number,height?:number):Raster{
  if(!value||typeof value!=='object')v.invalid('BG_PIPELINE_RASTER_INVALID',path);
  const item=value as Partial<Raster>;
  if(!Number.isSafeInteger(item.width)||!Number.isSafeInteger(item.height)||item.width!<1||item.height!<1||item.width!*item.height!>16_000_000||!(item.rgba instanceof Uint8ClampedArray)||item.rgba.length!==item.width!*item.height!*4)
    v.invalid('BG_PIPELINE_RASTER_INVALID',path);
  if(hasSharedBytes(item.rgba))v.invalid('BG_SHARED_BYTES_REJECTED',`${path}.rgba`);
  if((width!==undefined&&item.width!==width)||(height!==undefined&&item.height!==height))v.invalid('BG_PIPELINE_RASTER_DIMENSIONS',path);
  return item as Raster;
}

function plainOperation(value:unknown,path:string):PipelineOperation{
  if(!value||typeof value!=='object'||Array.isArray(value))v.invalid('BG_OBJECT_INVALID',path);
  const kind=v.enumeration((value as {kind?:unknown}).kind,`${path}.kind`,OPERATION_KINDS);
  return value as PipelineOperation&{kind:typeof kind};
}

function validatePlan(input:PreparedPipelineInput):void{
  if(!input||typeof input!=='object'||Array.isArray(input))v.invalid('BG_PIPELINE_INPUT_INVALID','pipeline.input');
  const plan=input.plan;
  if(!plan||typeof plan!=='object'||Array.isArray(plan))v.invalid('BG_PIPELINE_INPUT_INVALID','pipeline.plan');
  if(plan.version!=='background-plan-v2')v.invalid('BG_IMPLEMENTATION_UNAVAILABLE','pipeline.plan.version');
  v.text(plan.documentId,'pipeline.plan.documentId');v.text(plan.sourceSnapshotId,'pipeline.plan.sourceSnapshotId');v.text(plan.baseSnapshotId,'pipeline.plan.baseSnapshotId');
  const width=v.integer(plan.width,'pipeline.plan.width',1,16_000_000),height=v.integer(plan.height,'pipeline.plan.height',1,16_000_000);
  if(width*height>16_000_000)v.invalid('BG_PIXEL_BUDGET','pipeline.plan');
  v.hash(plan.inputKey,'pipeline.plan.inputKey');v.hash(plan.keys?.core,'pipeline.plan.keys.core');v.hash(plan.keys?.repair,'pipeline.plan.keys.repair');v.hash(plan.keys?.enhancement,'pipeline.plan.keys.enhancement');
  const unavailable=v.array(plan.unavailableImplementations,'pipeline.plan.unavailableImplementations');
  unavailable.forEach((value,index)=>v.text(value,`pipeline.plan.unavailableImplementations[${index}]`));
  if(!plan.models||typeof plan.models!=='object')v.invalid('BG_OBJECT_INVALID','pipeline.plan.models');
  validateModelConfig(plan.models.foreground,{legacy:false,slot:'foreground'},'pipeline.plan.models.foreground');
  validateModelConfig(plan.models.preSmoothing,{legacy:false,slot:'preSmoothing'},'pipeline.plan.models.preSmoothing');
  const snapshots=v.array(plan.snapshots,'pipeline.plan.snapshots',1),snapshotIds=new Set<string>();
  snapshots.forEach((value,index)=>{
    const path=`pipeline.plan.snapshots[${index}]`,snapshot=value as typeof plan.snapshots[number];
    if(!snapshot||typeof snapshot!=='object')v.invalid('BG_OBJECT_INVALID',path);
    v.text(snapshot.snapshotId,`${path}.snapshotId`);if(snapshotIds.has(snapshot.snapshotId))v.invalid('BG_DUPLICATE_SNAPSHOT',`${path}.snapshotId`);snapshotIds.add(snapshot.snapshotId);
    v.text(snapshot.coordinateFrameId,`${path}.coordinateFrameId`);validateSourceKey(snapshot.rootSourceKey,`${path}.rootSourceKey`);validateBlobRef(snapshot.rgba,`${path}.rgba`);
    const sw=v.integer(snapshot.width,`${path}.width`,1,16_000_000),sh=v.integer(snapshot.height,`${path}.height`,1,16_000_000);if(sw*sh>16_000_000)v.invalid('BG_PIXEL_BUDGET',path);if(snapshot.rgba.byteLength!==sw*sh*4)v.invalid('BG_SNAPSHOT_RGBA_LENGTH',`${path}.rgba.byteLength`);
  });
  if(!snapshotIds.has(plan.sourceSnapshotId)||!snapshotIds.has(plan.baseSnapshotId))v.invalid('BG_PLAN_SNAPSHOT_MISSING','pipeline.plan.snapshots');
  const stages=v.array(plan.stages,'pipeline.plan.stages'),instanceIds=new Set<string>();let priorGroup=-1;
  stages.forEach((value,index)=>{
    const path=`pipeline.plan.stages[${index}]`,stage=value as PlannedStage;
    if(!stage||typeof stage!=='object')v.invalid('BG_OBJECT_INVALID',path);
    v.text(stage.instanceId,`${path}.instanceId`);if(instanceIds.has(stage.instanceId))v.invalid('BG_PLAN_DUPLICATE_STAGE',`${path}.instanceId`);instanceIds.add(stage.instanceId);
    const group=v.enumeration(stage.group,`${path}.group`,GROUPS),at=GROUPS.indexOf(group);if(at<priorGroup)v.invalid('BG_PIPELINE_GROUP_ORDER',`${path}.group`);priorGroup=at;
    v.text(stage.implementation,`${path}.implementation`);v.bool(stage.enabled,`${path}.enabled`);plainOperation(stage.operation,`${path}.operation`);
    if(stage.enabled&&stage.implementation==='legacy-recipe/1.0.0'&&stage.operation.kind==='professional-recipe'){
      validateLegacyProfessional(stage.operation.config,{width,height},`${path}.operation.config`);requireLegacyReady(stage.operation.config);
    }
    if(stage.enabled){if(stage.skipReason!==null)v.invalid('BG_PIPELINE_STAGE_STATE',`${path}.skipReason`);}
    else v.text(stage.skipReason,`${path}.skipReason`);
  });
  const finalStages=plan.stages.filter(stage=>stage.operation.kind==='finalize');
  if(finalStages.length!==1||plan.stages.at(-1)!==finalStages[0]||!finalStages[0]?.enabled||finalStages[0].group!=='output'||finalStages[0].implementation!=='transparent-rgb-zero-v2')
    v.invalid('BG_PIPELINE_FINALIZE_REQUIRED','pipeline.plan.stages');
  v.array(input.snapshots,'pipeline.snapshots');v.array(input.masks,'pipeline.masks');v.array(input.secondary,'pipeline.secondary');
}

function validateActiveOperation(stage:PlannedStage,path:string):void{
  const operation=stage.operation;
  if((operation.kind==='base-segmentation'||operation.kind==='anti-alias'||operation.kind==='edge-color'||operation.kind==='candidate-islands')&&operation.backgroundRgb===null)
    v.invalid('BG_OPERATION_INPUT_MISSING',`${path}.operation.backgroundRgb`);
  if(stage.implementation==='legacy-1/1.0.0'&&operation.kind==='special-stage'){
    const setting=operation.setting;
    if(setting.implementation!=='legacy-1'||setting.algorithmVersion!=='1.0.0'||setting.stage.id==='color-adjustments')v.invalid('BG_KERNEL_UNAVAILABLE',`${path}.implementation`);
  }
  if(stage.implementation==='ordinary-low-alpha-v2'&&operation.kind==='special-stage'&&operation.setting.stage.id!=='low-alpha-cleanup')
    v.invalid('BG_KERNEL_UNAVAILABLE',`${path}.implementation`);
}

async function verifyKeys(plan:PreparedPipelineInput['plan']):Promise<void>{
  const calculated=await calculatePlanKeys(plan);
  for(const group of CACHE_GROUPS)if(calculated.keys[group]!==plan.keys[group])v.invalid('BG_PLAN_KEY_MISMATCH',`pipeline.plan.keys.${group}`);
  if(calculated.inputKey!==plan.inputKey)v.invalid('BG_PLAN_KEY_MISMATCH','pipeline.plan.inputKey');
}

async function verifyResources(input:PreparedPipelineInput):Promise<Resources>{
  const plan=input.plan,snapshots=new Map<string,Raster>(),inputSnapshots=new Map<string,Raster>();
  for(const [index,value] of input.snapshots.entries()){
    const path=`pipeline.snapshots[${index}]`;
    if(!value||typeof value!=='object')v.invalid('BG_OBJECT_INVALID',path);
    v.text(value.snapshotId,`${path}.snapshotId`);if(inputSnapshots.has(value.snapshotId))v.invalid('BG_DUPLICATE_SNAPSHOT',`${path}.snapshotId`);
    inputSnapshots.set(value.snapshotId,raster(value.raster,`${path}.raster`));
  }
  for(const [index,metadata] of plan.snapshots.entries()){
    const path=`pipeline.plan.snapshots[${index}]`,provided=inputSnapshots.get(metadata.snapshotId);
    if(!provided)v.invalid('BG_SNAPSHOT_MISSING',`${path}.snapshotId`);
    raster(provided,`pipeline.snapshots.${metadata.snapshotId}.raster`,metadata.width,metadata.height);
    const actual=await hashRgba(provided);if(actual!==metadata.rgba.sha256)v.invalid('BG_SNAPSHOT_HASH_MISMATCH',`pipeline.snapshots.${metadata.snapshotId}.raster.rgba`);
    snapshots.set(metadata.snapshotId,cloneRaster(provided));
  }
  for(const id of inputSnapshots.keys())if(!snapshots.has(id))v.invalid('BG_SNAPSHOT_UNEXPECTED',`pipeline.snapshots.${id}`);
  const sourceMeta=plan.snapshots.find(snapshot=>snapshot.snapshotId===plan.sourceSnapshotId)!,source=snapshots.get(plan.sourceSnapshotId)!,base=snapshots.get(plan.baseSnapshotId)!;
  raster(source,'pipeline.source',plan.width,plan.height);raster(base,'pipeline.base',plan.width,plan.height);
  if(await hashRgba(source)!==sourceMeta.rootSourceKey.pixelHash)v.invalid('BG_SOURCE_HASH_MISMATCH','pipeline.source');

  const refs=collectMaskRefs(plan),providedMasks=new Map<string,Uint8Array>();
  for(const [index,value] of input.masks.entries()){
    const path=`pipeline.masks[${index}]`;
    if(!value||typeof value!=='object'||!(value.bytes instanceof Uint8Array))v.invalid('BG_MASK_MISSING',path);
    if(hasSharedBytes(value.bytes))v.invalid('BG_SHARED_BYTES_REJECTED',`${path}.bytes`);
    v.text(value.blobId,`${path}.blobId`);if(providedMasks.has(value.blobId))v.invalid('BG_BLOB_REFERENCE_CONFLICT',`${path}.blobId`);
    providedMasks.set(value.blobId,new Uint8Array(value.bytes));
  }
  const masks=new Map<string,{ref:MaskRef;bytes:Uint8Array}>();
  for(const [index,ref] of refs.entries()){
    const path=`pipeline.maskRefs[${index}]`;validateMaskRef(ref,path);const bytes=providedMasks.get(ref.blobId);if(!bytes)v.invalid('BG_MASK_MISSING',path);
    const owner=plan.snapshots.find(snapshot=>snapshot.snapshotId===ref.snapshotId);if(!owner)v.invalid('BG_SNAPSHOT_MISSING',`${path}.snapshotId`);
    if(owner.width!==ref.width||owner.height!==ref.height||bytes.length!==ref.byteLength)v.invalid('BG_MASK_DIMENSIONS',path);
    if(await hashBytes(bytes)!==ref.sha256)v.invalid('BG_MASK_HASH_MISMATCH',path);
    masks.set(ref.blobId,{ref:structuredClone(ref),bytes:new Uint8Array(bytes)});
  }
  for(const id of providedMasks.keys())if(!masks.has(id))v.invalid('BG_MASK_UNEXPECTED',`pipeline.masks.${id}`);

  const requiredSecondary=new Map<string,Parameters<typeof sourceKeyIdentity>[0]>();
  for(const stage of plan.stages)if(stage.enabled&&stage.operation.kind==='professional-recipe'&&stage.operation.config.secondSourceKey){
    const key=stage.operation.config.secondSourceKey;validateSourceKey(key,'pipeline.secondaryKey');requiredSecondary.set(sourceKeyIdentity(key),key);
  }
  const secondary=new Map<string,Raster>();
  for(const [index,value] of input.secondary.entries()){
    const path=`pipeline.secondary[${index}]`;if(!value||typeof value!=='object')v.invalid('BG_SOURCE_MISSING',path);validateSourceKey(value.key,`${path}.key`);
    const identity=sourceKeyIdentity(value.key);if(secondary.has(identity))v.invalid('BG_SOURCE_CONFLICT',`${path}.key`);
    const expected=requiredSecondary.get(identity);if(!expected)v.invalid('BG_SOURCE_UNEXPECTED',`${path}.key`);
    const provided=raster(value.raster,`${path}.raster`,expected.width,expected.height);if(await hashRgba(provided)!==expected.pixelHash)v.invalid('BG_SOURCE_HASH_MISMATCH',`${path}.raster`);
    secondary.set(identity,cloneRaster(provided));
  }
  for(const identity of requiredSecondary.keys())if(!secondary.has(identity))v.invalid('BG_SOURCE_MISSING','pipeline.secondary');
  return {snapshots,masks,secondary};
}

function handlerContext(resources:Resources,plan:PreparedPipelineInput['plan'],beforeRestore:()=>Raster|null,signal:AbortSignal|undefined,artifacts:readonly RecoveryArtifact[]):PipelineHandlerContext{
  const metadata=(id:string)=>{const found=plan.snapshots.find(s=>s.snapshotId===id)??artifacts.flatMap(a=>a.snapshots).find(s=>s.metadata.snapshotId===id)?.metadata;if(!found)v.invalid('BG_SNAPSHOT_MISSING','handler.metadata');return structuredClone(found);};
  const readSnapshot=(id:string)=>{const found=resources.snapshots.get(id)??artifacts.flatMap(a=>a.snapshots).find(s=>s.metadata.snapshotId===id)?.raster;if(!found)v.invalid('BG_SNAPSHOT_MISSING',`handler.snapshot.${id}`);return cloneRaster(found);};
  const readMask=(ref:MaskRef)=>{validateMaskRef(ref,'handler.mask');const found=resources.masks.get(ref.blobId)??artifacts.map(a=>a.mask).find(m=>m.ref.blobId===ref.blobId);if(!found||found.ref.sha256!==ref.sha256||found.ref.byteLength!==ref.byteLength)v.invalid('BG_MASK_MISSING','handler.mask');return new Uint8Array(found.bytes);};
  const scope=(value:Scope)=>{
    validateScopeShape(value,'handler.scope');const owner=metadata(value.kind==='whole-image'?value.snapshotId:value.mask.snapshotId),base=metadata(plan.baseSnapshotId);
    if(owner.coordinateFrameId!==base.coordinateFrameId||sourceKeyIdentity(owner.rootSourceKey)!==sourceKeyIdentity(base.rootSourceKey)||owner.width!==plan.width||owner.height!==plan.height)v.invalid('BG_COORDINATE_OR_SOURCE_MISMATCH','handler.scope');
    return value.kind==='whole-image'?new Uint8Array(plan.width*plan.height).fill(255):readMask(value.mask);
  };
  return Object.freeze({
    get source(){return readSnapshot(plan.sourceSnapshotId);},
    get base(){return readSnapshot(plan.baseSnapshotId);},
    get beforeRestore(){const found=beforeRestore();return found?cloneRaster(found):null;},
    signal,
    metadata,
    scope,
    get baseMetadata(){return metadata(plan.baseSnapshotId);},
    get coreRecoveryRecords(){return structuredClone([...metadata(plan.baseSnapshotId).recoveryRecords,...artifacts.map(a=>a.record)]);},
    get repairKey(){return plan.keys.repair;},
    get protection(){return plan.protection?readMask(plan.protection.mask):null;},
    get recoveredScope(){const out=new Uint8Array(plan.width*plan.height);for(const record of [...metadata(plan.baseSnapshotId).recoveryRecords,...artifacts.map(a=>a.record)]){const selected=scope(record.scope);for(let p=0;p<out.length;p++)out[p]=Math.max(out[p]!,selected[p]!);}return out;},
    snapshot:readSnapshot,
    mask:readMask,
    secondary:(key:Parameters<typeof sourceKeyIdentity>[0])=>{validateSourceKey(key,'handler.secondary');const found=resources.secondary.get(sourceKeyIdentity(key));if(!found)v.invalid('BG_SOURCE_MISSING','handler.secondary');return cloneRaster(found);},
  });
}

function emit(trace:StageTrace[],onTrace:((value:StageTrace)=>void)|undefined,value:StageTrace):void{
  const captured=Object.freeze({...value});trace.push(captured);onTrace?.(Object.freeze({...captured}));
}

function clearTransparentRgb(value:Raster):Raster{
  const result=cloneRaster(value);
  for(let offset=0;offset<result.rgba.length;offset+=4)if(result.rgba[offset+3]===0){result.rgba[offset]=0;result.rgba[offset+1]=0;result.rgba[offset+2]=0;}
  return result;
}
function derivedAlphaSemantics(value:Raster,base:Raster,baseSemantics:Snapshot['alphaSemantics']):Snapshot['alphaSemantics']{
  // Preserving (or returning exactly to) the base Alpha cannot promote its
  // provenance. Only an actual Alpha difference establishes derived coverage.
  for(let i=3;i<value.rgba.length;i+=4)if(value.rgba[i]!==base.rgba[i])return 'authored';
  return baseSemantics;
}
function captureColorDiagnostic(value:ColorDiagnostic,stageId:string,count:number):ColorDiagnostic{
  const data=v.object(value,'pipeline.diagnostic',['stageId','method','intent','confidence','reason','processedPixels','skippedHistoryPixels','alphaChangedPixels','clippedChannels','clampMagnitude','lowConfidenceScope','clippedScope']);
  v.enumeration(data.method,'pipeline.diagnostic.method',['minimum-feasible-alpha','bound-linear-unmix','chroma-suppression']);
  v.enumeration(data.intent,'pipeline.diagnostic.intent',['automatic','explicit-pollution','explicit-binding']);
  v.enumeration(data.confidence,'pipeline.diagnostic.confidence',['estimate','known-composite-with-quantization','not-run']);
  v.enumeration(data.reason,'pipeline.diagnostic.reason',['processed','already-foreground','no-eligible-edge','neutral-parameter','unsupported-chroma']);
  for(const key of ['processedPixels','skippedHistoryPixels','alphaChangedPixels'])v.integer(data[key],'pipeline.diagnostic.'+key,0,count);
  v.integer(data.clippedChannels,'pipeline.diagnostic.clippedChannels',0,count*3);v.number(data.clampMagnitude,'pipeline.diagnostic.clampMagnitude',0,Number.MAX_SAFE_INTEGER);
  validateCoverage(value.lowConfidenceScope,count,'pipeline.diagnostic.lowConfidenceScope');validateCoverage(value.clippedScope,count,'pipeline.diagnostic.clippedScope');
  return {...structuredClone(value),stageId};
}

const baseSegmentation:PipelineHandler=(_context,operation,current)=>{
  if(operation.kind!=='base-segmentation'||operation.backgroundRgb===null)v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return processSoftMatte(current,'connected',{
    backgroundColor:operation.backgroundRgb,samples:[],tolerance:operation.tolerancePct,
    antiAlias:false,chromaKey:false,feather:0,edgeShrink:0,gaussianSigma:0,boundaryBand:1,
    channel:'luminance',minThreshold:0,maxThreshold:255,invert:false,
  });
};
const legacyStage:PipelineHandler=(_context,operation,current)=>{
  if(operation.kind!=='special-stage'||operation.setting.implementation!=='legacy-1'||operation.setting.algorithmVersion!=='1.0.0'||operation.setting.stage.id==='color-adjustments')
    v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  if(ordinaryStageDefinition(operation.setting.stage.id).section==='enhancement')return runRetainedOrdinaryEnhancement(current,operation.setting,operation.backgroundRgb??null,_context.signal);
  return applyCutoutStages({source:current,stages:[operation.setting.stage as CutoutStage]});
};
const lowAlpha:PipelineHandler=(context,operation,current)=>{
  if(operation.kind!=='low-alpha')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return lowAlphaCleanupV2(current,operation.threshold,context.protection??undefined,context.signal);
};
const ordinaryLowAlpha:PipelineHandler=(context,operation,current)=>{
  if(operation.kind!=='special-stage'||operation.setting.stage.id!=='low-alpha-cleanup')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return lowAlphaCleanupV2(current,operation.setting.stage.threshold,context.protection??undefined,context.signal);
};
const finalize:PipelineHandler=(_context,operation,current)=>{
  if(operation.kind!=='finalize')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return clearTransparentRgb(current);
};
const boundary:PipelineHandler=(context,operation,current)=>{
  switch(operation.kind){
    case 'anti-alias':
      if(operation.backgroundRgb===null)v.invalid('BG_OPERATION_INPUT_MISSING','pipeline.operation.backgroundRgb');
      return boundaryAntiAlias(current,{backgroundRgb:operation.backgroundRgb,tolerancePct:operation.tolerancePct,boundaryBand:operation.boundaryBand},context.signal);
    case 'gaussian':return gaussianAlphaV2(current,operation.sigma,context.signal);
    case 'support-shrink':return supportShrinkV2(current,operation.radius,context.signal);
    case 'feather':return featherAlphaV2(current,operation.radius,context.signal);
    case 'special-stage':
      if(operation.setting.stage.id==='layered-edge-erosion')return layeredErosionV2(current,operation.setting.stage,context.signal);
  }
  v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
};
const edgeColor:PipelineHandler=(context,operation,current)=>{
  let backgroundRgb:Parameters<typeof edgeColorEstimate>[1]['backgroundRgb'],strengthPct:number,boundaryRadius:number,intent:'automatic'|'explicit-pollution';
  if(operation.kind==='edge-color'){
    if(operation.backgroundRgb===null)v.invalid('BG_OPERATION_INPUT_MISSING','pipeline.operation.backgroundRgb');
    ({backgroundRgb,strengthPct,boundaryRadius,intent}=operation);
  }else if(operation.kind==='special-stage'&&operation.setting.stage.id==='edge-color-to-alpha'){
    backgroundRgb=operation.setting.stage.color;strengthPct=operation.setting.stage.strength;boundaryRadius=operation.setting.stage.boundaryRadius;intent='explicit-pollution';
  }else v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return edgeColorEstimate(current,{backgroundRgb,strengthPct,boundaryRadius,intent,sourceRgbSemantics:context.baseMetadata.rgbSemantics,...(context.protection?{protection:context.protection}:{}),recoveredScope:context.recoveredScope},context.signal);
};
const chroma:PipelineHandler=(context,operation,current)=>{
  if(operation.kind!=='special-stage'||operation.setting.stage.id!=='chroma-edge-despill')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  return chromaDespillV2(current,operation.setting.stage,context.protection??undefined,context.signal);
};
const seedClear:PipelineHandler=(context,operation,current)=>{
  if(operation.kind!=='seed-clear')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
  const command=operation.command,source=context.snapshot(command.sourceSnapshotId);
  context.scope({kind:'whole-image',snapshotId:command.sourceSnapshotId});
  const scope=context.scope(command.scope),protection=context.protection;
  const mask=computeSeedMask(source,{point:command.point,sampledRgb:command.sampledRgb,tolerancePct:command.tolerancePct,enabled:command.enabled},scope,protection??undefined,context.signal);
  const output=applySeedMask(current,mask,context.signal),p=command.point.y*source.width+command.point.x;
  let reason:SeedClearReason=!command.enabled?'disabled':protection&&protection[p]!>0?'protected':source.rgba[p*4+3]===0?'source-transparent':scope[p]===0?'outside-scope':'already-clear';
  for(let i=0;i<mask.length;i++)if(mask[i]&&current.rgba[i*4+3]!>0){reason='cleared';break;}
  return {raster:output,seed:{seedId:command.id,sourceSnapshotId:command.sourceSnapshotId,mask,reason}};
};

const noiseCleanup:PipelineHandler=(context,operation,current)=>{
 let minimumArea:number|'reference-by-image-size',alphaThreshold:number,backgroundRgb,tolerancePct;
 if(operation.kind==='candidate-islands')({minimumArea,alphaThreshold,backgroundRgb,tolerancePct}=operation);
 else if(operation.kind==='special-stage'&&operation.setting.stage.id==='island-cleanup'){
  ({minimumArea,alphaThreshold}=operation.setting.stage);backgroundRgb=operation.backgroundRgb;tolerancePct=operation.tolerancePct;
 }else v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
 if(backgroundRgb===undefined||tolerancePct===undefined)v.invalid('BG_OPERATION_INPUT_MISSING','pipeline.operation');
 const protection=context.protection,result=candidateIslandsV2(current,{minimumArea,alphaThreshold,backgroundRgb,tolerancePct,...(protection?{protection}:{})},context.signal);
 const {raster:output,...noise}=result;return {raster:output,noise};
};
const lineCutoff:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='special-stage'||operation.setting.stage.id!=='line-alpha-cutoff')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
 return lineAlphaCutoffV2(current,operation.setting.stage.threshold,context.protection??undefined,context.signal);
};

const restore:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='restore-strokes')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
 const sources=new Map<string,Raster>();
 const contributions=operation.strokes.filter(s=>s.enabled).map(stroke=>{
  context.scope({kind:'whole-image',snapshotId:stroke.sourceSnapshotId});
  const scope=context.scope(stroke.scope),coverage=context.mask(stroke.coverage);
  if(stroke.coverage.snapshotId!==stroke.sourceSnapshotId||coverage.some((n,p)=>n>scope[p]!))v.invalid('BG_STROKE_OUTSIDE_SCOPE','pipeline.operation.strokes');
  if(!sources.has(stroke.sourceSnapshotId))sources.set(stroke.sourceSnapshotId,context.snapshot(stroke.sourceSnapshotId));
  return {source:sources.get(stroke.sourceSnapshotId)!,coverage};
 });
 return replayRestoreContributions(current,contributions,context.signal);
};
const protectionCompose:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='protection')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.operation');
 const {protection}=operation;context.scope({kind:'whole-image',snapshotId:protection.sourceSnapshotId});
 if(protection.mask.snapshotId!==protection.sourceSnapshotId)v.invalid('BG_PROTECTION_SOURCE','pipeline.operation');
 return replayRestoreContributions(current,[{source:context.snapshot(protection.sourceSnapshotId),coverage:context.mask(protection.mask)}],context.signal);
};
const palette:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='special-stage'||operation.setting.implementation!=='background-2'||operation.setting.algorithmVersion!=='palette-limit-v2'||operation.setting.stage.id!=='color-quantize')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.palette');
 const result=paletteLimitV2(current,operation.setting.stage.colors,context.signal);return {raster:result.raster,paletteStats:result.stats};
};
const colorAdjustments:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='special-stage'||operation.setting.implementation!=='background-2'||operation.setting.algorithmVersion!=='color-adjustments-v2'||operation.setting.stage.id!=='color-adjustments')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.colorAdjustments');
 return colorAdjustmentsV2(current,operation.setting.stage,context.signal);
};
const professional:PipelineHandler=(context,operation,current)=>{
 if(operation.kind!=='professional-recipe')v.invalid('BG_KERNEL_OPERATION_MISMATCH','pipeline.professional');
 return runLegacyProfessional(context,operation.config,current);
};

export const DEFAULT_PIPELINE_REGISTRY=new PipelineRegistry([
  {implementation:'legacy-recipe/1.0.0',kind:'professional-recipe',handler:professional},
  {implementation:'soft-connected-segmentation-v2',kind:'base-segmentation',handler:baseSegmentation},
  {implementation:'legacy-1/1.0.0',kind:'special-stage',handler:legacyStage},
  {implementation:'low-alpha-v2',kind:'low-alpha',handler:lowAlpha},
  {implementation:'ordinary-low-alpha-v2',kind:'special-stage',handler:ordinaryLowAlpha},
  {implementation:'transparent-rgb-zero-v2',kind:'finalize',handler:finalize},
  {implementation:'boundary-aa-v2',kind:'anti-alias',handler:boundary},
  {implementation:'gaussian-alpha-v2',kind:'gaussian',handler:boundary},
  {implementation:'support-shrink-v2',kind:'support-shrink',handler:boundary},
  {implementation:'feather-alpha-v2',kind:'feather',handler:boundary},
  {implementation:'ordinary-layered-erosion-v2',kind:'special-stage',handler:boundary},
  {implementation:'edge-color-recovery-v2',kind:'edge-color',handler:edgeColor},
  {implementation:'ordinary-edge-color-v2',kind:'special-stage',handler:edgeColor},
  {implementation:'ordinary-chroma-despill-v2',kind:'special-stage',handler:chroma},
  {implementation:'seed-clear-v2',kind:'seed-clear',handler:seedClear},
  {implementation:'candidate-islands-v2',kind:'candidate-islands',handler:noiseCleanup},
  {implementation:'ordinary-candidate-islands-v2',kind:'special-stage',handler:noiseCleanup},
  {implementation:'ordinary-line-cutoff-v2',kind:'special-stage',handler:lineCutoff},
  {implementation:'protection-compose-v2',kind:'protection',handler:protectionCompose},
  {implementation:'restore-premultiplied-v2',kind:'restore-strokes',handler:restore},
  {implementation:'restore-unmix-v2',kind:'restore-recovery',handler:runBoundLocalRecovery},
  {implementation:'background-2/palette-limit-v2',kind:'special-stage',handler:palette},
  {implementation:'background-2/color-adjustments-v2',kind:'special-stage',handler:colorAdjustments},
]);
const DEFAULT_PIPELINE_CACHE=new PipelineCache();

export async function runBackgroundPipeline(
  input:PreparedPipelineInput,
  options:{registry?:PipelineRegistry;cache?:PipelineCache;onTrace?:(trace:StageTrace)=>void;signal?:AbortSignal}={},
):Promise<PipelineResult>{
  const registry=options.registry??DEFAULT_PIPELINE_REGISTRY,cache=options.cache??DEFAULT_PIPELINE_CACHE,onTrace=options.onTrace,signal=options.signal;
  if(!(registry instanceof PipelineRegistry))v.invalid('BG_REGISTRY_INVALID','pipeline.options.registry');
  if(!(cache instanceof PipelineCache))v.invalid('BG_CACHE_INVALID','pipeline.options.cache');
  if(onTrace!==undefined&&typeof onTrace!=='function')v.invalid('BG_TRACE_CALLBACK_INVALID','pipeline.options.onTrace');
  if(hasSharedBytes(input))v.invalid('BG_SHARED_BYTES_REJECTED','pipeline.input');
  let submitted:PreparedPipelineInput;
  try{submitted=structuredClone(input);}catch{v.invalid('BG_PIPELINE_INPUT_NOT_CLONEABLE','pipeline.input');}
  if(hasSharedBytes(submitted))v.invalid('BG_SHARED_BYTES_REJECTED','pipeline.input');
  abort(signal);validatePlan(submitted);await verifyKeys(submitted.plan);abort(signal);
  if(submitted.plan.unavailableImplementations.length)v.invalid('BG_IMPLEMENTATION_UNAVAILABLE','pipeline.plan.unavailableImplementations');
  const handlers=new Map<string,PipelineHandler>();
  submitted.plan.stages.forEach((stage,index)=>{if(stage.enabled){const path=`pipeline.plan.stages[${index}]`;validateActiveOperation(stage,path);const handler=registry.resolve(stage.implementation,stage.operation.kind);if(!handler)v.invalid('BG_KERNEL_UNAVAILABLE',`${path}.implementation`);handlers.set(stage.instanceId,handler);}});
  const resources=await verifyResources(submitted);abort(signal);
  const trace:StageTrace[]=[],artifacts:RecoveryArtifact[]=[],diagnostics:PipelineColorDiagnostic[]=[],seedResults:SeedClearResult[]=[],noiseResults:NoiseCleanupResult[]=[];
  const paletteResults:PaletteResult[]=[];
  const pendingCaches:Array<{group:typeof CACHE_GROUPS[number];key:string;value:Omit<CachedGroup,'bytes'>}>=[];
  let current=cloneRaster(resources.snapshots.get(submitted.plan.baseSnapshotId)!);
  let beforeRestore:Raster|null=null;
  let contributionReplay:ContributionReplayArtifact|null=null;
  for(const group of GROUPS){
    const artifactStart=artifacts.length,diagnosticStart=diagnostics.length,seedStart=seedResults.length,noiseStart=noiseResults.length,paletteStart=paletteResults.length;
    const stages=submitted.plan.stages.filter(stage=>stage.group===group);if(!stages.length)continue;
    const cacheGroup=CACHE_GROUPS.includes(group as typeof CACHE_GROUPS[number])?group as typeof CACHE_GROUPS[number]:null;
    const groupKey=cacheGroup?submitted.plan.keys[cacheGroup]:null,cached=cacheGroup&&groupKey?cache.read(registry,cacheGroup,groupKey):undefined;
    if(cached){
      current=cloneRaster(cached.raster);if(cached.beforeRestore)beforeRestore=cloneRaster(cached.beforeRestore);
      artifacts.push(...structuredClone(cached.artifacts));diagnostics.push(...structuredClone(cached.diagnostics));
      seedResults.push(...structuredClone(cached.seedResults));noiseResults.push(...structuredClone(cached.noiseResults));
      if(cached.contributionReplay)contributionReplay=structuredClone(cached.contributionReplay);
      paletteResults.push(...structuredClone(cached.paletteResults));
      for(const stage of stages){
        if(!stage.enabled)emit(trace,onTrace,{instanceId:stage.instanceId,group,implementation:stage.implementation,status:'skipped',reason:stage.skipReason??'disabled'});
        else{const hashes=cached.stages.find(row=>row.instanceId===stage.instanceId);if(!hashes)v.invalid('BG_CACHE_INVALID','pipeline.cache');emit(trace,onTrace,{instanceId:stage.instanceId,group,implementation:stage.implementation,status:'cached',reason:'group-cache',inputHash:hashes.inputHash,outputHash:hashes.outputHash});}
      }
      continue;
    }
    const completed:CachedStageHash[]=[];
    for(const stage of stages){
      if(!stage.enabled){emit(trace,onTrace,{instanceId:stage.instanceId,group,implementation:stage.implementation,status:'skipped',reason:stage.skipReason??'disabled'});continue;}
      abort(signal);
      if(beforeRestore===null&&(stage.operation.kind==='restore-strokes'||stage.operation.kind==='restore-recovery'))beforeRestore=cloneRaster(current);
      const inputHash=await hashRgba(current);abort(signal);
      emit(trace,onTrace,{instanceId:stage.instanceId,group,implementation:stage.implementation,status:'started',reason:null,inputHash});
      const handler=handlers.get(stage.instanceId)!;
      let produced:Raster|StageColorOutput|StageSeedOutput|StageNoiseOutput|StageContributionOutput|StagePaletteOutput;
      try{produced=await handler(handlerContext(resources,submitted.plan,()=>beforeRestore,signal,artifacts),structuredClone(stage.operation),cloneRaster(current));}
      catch(error){if(signal?.aborted)abort(signal);if(error&&typeof error==='object'&&'code'in error&&(error as {code?:unknown}).code==='BG_PIPELINE_ABORTED')throw error;v.invalid('BG_KERNEL_FAILED',`pipeline.stage.${stage.instanceId}`);}
      if(hasSharedBytes(produced))v.invalid('BG_SHARED_BYTES_REJECTED',`pipeline.stage.${stage.instanceId}.output.rgba`);
      const captured=structuredClone(produced),wrapped=captured&&typeof captured==='object'&&'raster'in captured?captured:null,output=wrapped?wrapped.raster:captured as Raster;
      const colored=wrapped&&'diagnostic'in wrapped?wrapped as StageColorOutput:null,seeded=wrapped&&'seed'in wrapped?wrapped as StageSeedOutput:null,noisy=wrapped&&'noise'in wrapped?wrapped as StageNoiseOutput:null;
      abort(signal);raster(output,`pipeline.stage.${stage.instanceId}.output`,submitted.plan.width,submitted.plan.height);
      if(stage.implementation==='background-2/color-adjustments-v2'){
        for(let offset=3;offset<current.rgba.length;offset+=4){
          if((offset&262143)===3)abort(signal);
          if(current.rgba[offset]!==output.rgba[offset])v.invalid('BG_COLOR_ADJUSTMENT_ALPHA_CHANGED','pipeline.colorAdjustments');
        }
      }
      if(stage.operation.kind==='restore-recovery'&&(!wrapped||!('contributionReplay'in wrapped)))v.invalid('BG_REPLAY_RESULT_MISMATCH','pipeline.contributionReplay');
      if(stage.implementation==='background-2/palette-limit-v2'&&(!wrapped||!('paletteStats'in wrapped)))v.invalid('BG_PALETTE_STATS_MISMATCH','pipeline.palette');
      if(wrapped&&'paletteStats'in wrapped){
        const item=(wrapped as StagePaletteOutput).paletteStats;
        if(stage.implementation!=='background-2/palette-limit-v2'||stage.operation.kind!=='special-stage'||stage.operation.setting.stage.id!=='color-quantize'||item?.requestedColors!==stage.operation.setting.stage.colors)v.invalid('BG_PALETTE_STATS_MISMATCH','pipeline.palette');
        paletteResults.push(await capturePaletteResult(item,stage.instanceId,current,output,signal));abort(signal);
      }
      if(wrapped&&'contributionReplay'in wrapped){
        const item=(wrapped as StageContributionOutput).contributionReplay;
        if(stage.operation.kind!=='restore-recovery'||!item||item.version!=='contribution-replay-v2'||item.repairKey!==submitted.plan.keys.repair||canonicalInput(item.operation)!==canonicalInput(stage.operation)||!beforeRestore||item.base.metadata.rgba.sha256!==await hashRgba(beforeRestore)||item.output.metadata.rgba.sha256!==await hashRgba(output)||item.manifestHash!==await contributionManifestHash(item,signal))v.invalid('BG_REPLAY_RESULT_MISMATCH','pipeline.contributionReplay');
        // The built-in produces its package from this verified context. A custom
        // registry handler must additionally match a fresh execution on the
        // actual inputs, not merely a self-consistent package of its own choice.
        if(handler!==runBoundLocalRecovery){
          const expected=await runBoundLocalRecovery(handlerContext(resources,submitted.plan,()=>beforeRestore,signal,artifacts),structuredClone(stage.operation));
          if(expected.contributionReplay.manifestHash!==item.manifestHash)v.invalid('BG_REPLAY_RESULT_MISMATCH','pipeline.contributionReplay');
        }
        contributionReplay=structuredClone(item);abort(signal);
      }
      if(noisy){noiseResults.push(await captureNoiseResult(noisy.noise,stage.instanceId,current,output));abort(signal);}
      if(seeded){seedResults.push(await captureSeedResult(seeded.seed,current,output));abort(signal);}
      if(colored){
        const diagnostic:PipelineColorDiagnostic={...captureColorDiagnostic(colored.diagnostic,stage.instanceId,submitted.plan.width*submitted.plan.height),artifactRecordId:null};
        if(colored.provenance){
          validateCoverage(colored.provenance.processedScope,submitted.plan.width*submitted.plan.height,'pipeline.provenance.processedScope');
          const sourceMetadata=submitted.plan.snapshots.find(s=>s.snapshotId===submitted.plan.baseSnapshotId)!;
          const inheritedRecords=[...sourceMetadata.recoveryRecords,...artifacts.map(a=>a.record)];
          const stageKey=await planInputHash({instanceId:stage.instanceId,implementation:stage.implementation,operation:stage.operation,inputHash});abort(signal);
          const stableBase=resources.snapshots.get(submitted.plan.baseSnapshotId)!;
          const artifact=await createRecoveryArtifact({stageKey,sourceMetadata,inheritedRecords,before:current,after:output,processedScope:colored.provenance.processedScope,description:colored.provenance.description,beforeAlphaSemantics:derivedAlphaSemantics(current,stableBase,sourceMetadata.alphaSemantics),afterAlphaSemantics:derivedAlphaSemantics(output,stableBase,sourceMetadata.alphaSemantics),signal});
          artifacts.push(artifact);abort(signal);
          diagnostic.artifactRecordId=artifact.record.recordId;
        }
        diagnostics.push(diagnostic);
      }
      current=stage.operation.kind==='finalize'?clearTransparentRgb(output):cloneRaster(output);
      const outputHash=await hashRgba(current);abort(signal);
      emit(trace,onTrace,{instanceId:stage.instanceId,group,implementation:stage.implementation,status:'finished',reason:null,inputHash,outputHash});
      completed.push({instanceId:stage.instanceId,inputHash,outputHash});
    }
    if(cacheGroup&&groupKey)pendingCaches.push({group:cacheGroup,key:groupKey,value:{raster:cloneRaster(current),beforeRestore:cacheGroup==='repair'&&beforeRestore?cloneRaster(beforeRestore):null,stages:completed.map(row=>({...row})),artifacts:structuredClone(artifacts.slice(artifactStart)),diagnostics:structuredClone(diagnostics.slice(diagnosticStart)),seedResults:structuredClone(seedResults.slice(seedStart)),noiseResults:structuredClone(noiseResults.slice(noiseStart)),contributionReplay:cacheGroup==='repair'?structuredClone(contributionReplay):null,paletteResults:structuredClone(paletteResults.slice(paletteStart))}});
  }
  current=clearTransparentRgb(current);const rgbaSha256=await hashRgba(current);abort(signal);
  const finalVisibleRgbColors=paletteResults.length?countVisibleRgbColors(current,signal):null;abort(signal);
  const result={raster:cloneRaster(current),inputKey:submitted.plan.inputKey,rgbaSha256,sourceSnapshotId:submitted.plan.sourceSnapshotId,baseSnapshotId:submitted.plan.baseSnapshotId,trace:trace.map(row=>({...row})),artifacts:structuredClone(artifacts),diagnostics:structuredClone(diagnostics),seedResults:structuredClone(seedResults),noiseResults:structuredClone(noiseResults),contributionReplay:structuredClone(contributionReplay),paletteResults:structuredClone(paletteResults),finalVisibleRgbColors};
  const evidenceHash=await pipelineEvidenceHash(result);abort(signal);
  for(const pending of pendingCaches)cache.publish(registry,pending.group,pending.key,pending.value);
  return {...result,evidenceHash};
}
