import {decodeBrowserRgbaPng,encodeBrowserRgbaPng} from '../image-processing/browserPngCodec.ts';
import type {BackgroundDocumentV2,Snapshot} from './documentTypes.ts';
import type {BackgroundSaveInput,BackgroundStoredPayload} from './backgroundStorageTypes.ts';
import {HistoryResourcePool,type HistoryResourceBundle} from './historyResources.ts';
import {validateBackgroundDocument} from './documentValidation.ts';
import {canonicalInput,compileBackgroundPlan} from './planCompiler.ts';
import {hashBytes,hashRgba} from './snapshots.ts';
import {sourceKeyIdentity} from './documentResources.ts';
import {replayContributionArtifact} from './contributionReplay.ts';
import {packStoredByteTree,unpackStoredByteTree} from './storedContribution.ts';
import {validateStoredPipelineEvidence} from './storedPipelineEvidence.ts';
import * as v from './validationPrimitives.ts';

/** Clone all caller state before any asynchronous hash/DB operation, rejecting shared memory. */
export function captureBackgroundInput<T>(value:T):T {
  const seen=new Set<object>();
  const visit=(x:unknown):void=>{
    if(!x||typeof x!=='object')return;
    if(ArrayBuffer.isView(x)){
      if(typeof SharedArrayBuffer!=='undefined'&&x.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','storage');
      if(!(x instanceof Uint8Array)&&!(x instanceof Uint8ClampedArray))v.invalid('BG_STORAGE_BYTES_INVALID','storage');
      return;
    }
    if(seen.has(x))v.invalid('BG_STORAGE_CYCLE','storage');seen.add(x);
    if(!Array.isArray(x)&&Object.getPrototypeOf(x)!==Object.prototype)v.invalid('BG_STORAGE_VALUE_INVALID','storage');
    for(const child of Object.values(x))visit(child);seen.delete(x);
  };visit(value);return structuredClone(value);
}
const equal=(a:unknown,b:unknown)=>canonicalInput(a)===canonicalInput(b);

/** Check the complete output closure without invoking a model or rerunning ordinary effects. */
export async function validateBackgroundPayload(document:BackgroundDocumentV2,payload:BackgroundStoredPayload,purpose:'save'|'load') {
  v.enumeration(purpose,'storage.purpose',['save','load']);
  ({document,payload}=captureBackgroundInput({document,payload}));
  v.object(payload,'storage.payload',['resources','pipeline']);
  const {resources,pipeline}=payload;
  const pool=await HistoryResourcePool.create(resources),resolver=pool.resolver();
  const validated=await validateBackgroundDocument(document,resolver,{purpose:purpose==='save'?'recompute':'view'});
  const source=document.snapshots.find(s=>s.snapshotId===document.sourceSnapshotId)!;
  const r= v.object(pipeline,'storage.pipeline',['raster','inputKey','rgbaSha256','sourceSnapshotId','baseSnapshotId','trace','artifacts','diagnostics','seedResults','noiseResults','contributionReplay','paletteResults','finalVisibleRgbColors','evidenceHash']);
  v.hash(r.inputKey,'storage.pipeline.inputKey');v.hash(r.rgbaSha256,'storage.pipeline.rgbaSha256');
  const raster=pipeline.raster;
  if(raster.width!==source.width||raster.height!==source.height||!(raster.rgba instanceof Uint8ClampedArray)||raster.rgba.length!==source.width*source.height*4)v.invalid('BG_STORAGE_RESULT_DIMENSIONS','storage.pipeline');
  if(await hashRgba(raster)!==pipeline.rgbaSha256)v.invalid('BG_STORAGE_RESULT_HASH','storage.pipeline');
  const effectiveBaseId=document.models.foreground.enabled||document.models.preSmoothing.enabled?document.baseSnapshotId:document.sourceSnapshotId;
  if(pipeline.sourceSnapshotId!==document.sourceSnapshotId||pipeline.baseSnapshotId!==effectiveBaseId)v.invalid('BG_STORAGE_RESULT_SOURCE','storage.pipeline');
  if(!document.result||document.result.inputKey!==pipeline.inputKey||document.result.rgba.sha256!==pipeline.rgbaSha256)v.invalid('BG_STORAGE_RESULT_BINDING','storage.document.result');
  for(const name of ['trace','artifacts','diagnostics','seedResults','noiseResults','paletteResults'] as const)v.array(pipeline[name],'storage.pipeline.'+name);
  if(pipeline.finalVisibleRgbColors!==null)v.integer(pipeline.finalVisibleRgbColors,'storage.pipeline.finalVisibleRgbColors',0,source.width*source.height);

  // Artifact snapshots are auxiliary evidence. They do not alter the editable plan or inputKey.
  const closure=structuredClone(document),extra:HistoryResourceBundle={blobs:[],pngs:[],sources:[]};
  const known=new Map(closure.snapshots.map(s=>[s.snapshotId,s]));
  const addSnapshot=(metadata:Snapshot,rgba:Uint8ClampedArray,png:Uint8Array)=>{
    const existing=known.get(metadata.snapshotId);
    if(existing&&!equal(existing,metadata))v.invalid('BG_STORAGE_SNAPSHOT_CONFLICT','storage.artifacts');
    if(!existing){known.set(metadata.snapshotId,metadata);closure.snapshots.push(structuredClone(metadata));}
    extra.blobs.push({ref:metadata.rgba,bytes:new Uint8Array(rgba)});extra.pngs.push({snapshotId:metadata.snapshotId,bytes:png});
  };
  for(const artifact of pipeline.artifacts){
    v.object(artifact,'storage.artifact',['record','snapshots','mask']);
    if(!Array.isArray(artifact.snapshots)||artifact.snapshots.length!==2)v.invalid('BG_STORAGE_ARTIFACT_PAIR','storage.artifact');
    for(const s of artifact.snapshots){
      v.object(s,'storage.artifact.snapshot',['metadata','raster','png']);
      v.object(s.raster,'storage.artifact.raster',['width','height','rgba']);
      if(s.raster.width!==s.metadata.width||s.raster.height!==s.metadata.height||!(s.raster.rgba instanceof Uint8ClampedArray)||s.raster.rgba.length!==s.metadata.width*s.metadata.height*4)v.invalid('BG_STORAGE_RESULT_DIMENSIONS','storage.artifact');
      addSnapshot(s.metadata,s.raster.rgba,s.png);
    }
    const [before,after]=artifact.snapshots;
    if(artifact.record.inputSnapshotId!==before.metadata.snapshotId||artifact.record.outputSnapshotId!==after.metadata.snapshotId||!after.metadata.recoveryRecords.some(r=>equal(r,artifact.record))||artifact.record.scope.kind!=='mask'||!equal(artifact.record.scope.mask,artifact.mask.ref))v.invalid('BG_STORAGE_RECOVERY_BINDING','storage.artifact');
    extra.blobs.push({ref:artifact.mask.ref,bytes:artifact.mask.bytes});
  }
  const contribution=pipeline.contributionReplay;
  if(contribution){
    await replayContributionArtifact(contribution);
    for(const s of [contribution.base,contribution.output])addSnapshot(s.metadata,s.raster.rgba,s.png);
    for(const s of contribution.sources){
      if(!known.has(s.metadata.snapshotId)||!equal(known.get(s.metadata.snapshotId),s.metadata)||await hashRgba(s.raster)!==s.metadata.rgba.sha256)v.invalid('BG_STORAGE_CONTRIBUTION_SOURCE','storage.contribution');
    }
    extra.blobs.push(...contribution.masks.map(m=>({ref:m.ref,bytes:m.bytes})));
  }
  // Creating a temporary pool has no Undo budget: these bytes are the saved necessary closure.
  const closurePool=await HistoryResourcePool.create({blobs:[...resources.blobs,...extra.blobs],pngs:[...resources.pngs,...extra.pngs],sources:resources.sources});
  await validateBackgroundDocument(closure,closurePool.resolver(),{purpose:'view'});
  // All artifact roots must be from the already validated document source closure.
  const roots=new Set(resources.sources.map(s=>sourceKeyIdentity(s.key)));
  if(closure.snapshots.some(s=>!roots.has(sourceKeyIdentity(s.rootSourceKey))))v.invalid('BG_STORAGE_ARTIFACT_ROOT','storage.artifacts');
  let plan=null;
  if(purpose==='save'||validated.unavailableImplementations.length===0){
    plan=await compileBackgroundPlan(validated);
    if(plan.inputKey!==pipeline.inputKey)v.invalid('BG_STORAGE_STALE_RESULT','storage.pipeline');
    const operation=plan.stages.find(s=>s.enabled&&s.operation.kind==='restore-recovery')?.operation;
    if(!!operation!==!!contribution||contribution&&(contribution.repairKey!==plan.keys.repair||!equal(operation,contribution.operation)))v.invalid('BG_STORAGE_CONTRIBUTION_BINDING','storage.contribution');
  }
  await validateStoredPipelineEvidence(document,pipeline,plan);
  return {validated,resolver};
}

export async function prepareBackgroundStorage(input:BackgroundSaveInput) {
  const captured=captureBackgroundInput(input);
  v.object(captured,'storage.input',['document','resources','pipeline','generation']);
  v.integer(captured.generation,'storage.generation',0);
  // The byte tree also rejects non-JSON holes, undefined values and hostile object keys.
  const capturedTree=await packStoredByteTree(captured);
  const byId=new Map(capturedTree.blobs.map(b=>[b.ref.blobId,b.bytes]));
  const owned=await unpackStoredByteTree(capturedTree.stored,id=>byId.get(id)) as BackgroundSaveInput;
  const {document,resources,pipeline}=owned;
  if(document.result&&(document.result.inputKey!==pipeline.inputKey||document.result.rgba.sha256!==pipeline.rgbaSha256))v.invalid('BG_STORAGE_STALE_RESULT','storage.document.result');
  const ref={blobId:'bg-result-'+pipeline.rgbaSha256.slice(7),sha256:pipeline.rgbaSha256,byteLength:pipeline.raster.rgba.byteLength};
  document.result={rgba:ref,width:pipeline.raster.width,height:pipeline.raster.height,inputKey:pipeline.inputKey,generation:owned.generation,sourceSnapshotId:document.sourceSnapshotId,baseSnapshotId:document.baseSnapshotId};
  resources.blobs.push({ref,bytes:new Uint8Array(pipeline.raster.rgba)});
  const payload={resources,pipeline};
  await validateBackgroundPayload(document,payload,'save');
  const packed=await packStoredByteTree(payload),png=encodeBrowserRgbaPng(pipeline.raster);
  // Verify the exact transport codec result before committing the PNG.
  if(await hashRgba(decodeBrowserRgbaPng(png))!==pipeline.rgbaSha256)v.invalid('BG_STORAGE_PNG_RESULT','storage');
  return {document,payload,packed,png,pngSha256:await hashBytes(png)};
}
