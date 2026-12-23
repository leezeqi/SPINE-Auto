import Dexie from 'dexie';
import {projectDb,type ImageBlobRecord} from './projectDb.ts';
import {ProjectRepositoryError} from './projectRepository.ts';
import {requireWritableWorkflow,safeWorkflowMetadata} from './workflowRepository.ts';
import {validateCutoutDraftMetadata,type CutoutDocument,type CutoutDraftMetadata,type CutoutWorkingVersion} from './cutoutWorkspaceRepository.ts';
import {resolveStoredSource,workingVersionSource} from './sourceResolver.ts';
import type {SourceKey} from '../image-processing/workSource.ts';
import {saveWorkflowAutoState,type WorkflowAutoState} from './workflowAutoStateRepository.ts';
import type {BackgroundSaveInput,BackgroundSaveAction,BackgroundStoredPayload,StoredBackgroundV2,BackgroundOperationReceipt} from '../background-v2/backgroundStorageTypes.ts';
import {captureBackgroundInput,prepareBackgroundStorage,validateBackgroundPayload} from '../background-v2/backgroundStorage.ts';
import {unpackStoredByteTree} from '../background-v2/storedContribution.ts';
import {canonicalInput,inputHash} from '../background-v2/planCompiler.ts';
import {hashBytes,hashRgba} from '../background-v2/snapshots.ts';
import {decodeBrowserRgbaPng} from '../image-processing/browserPngCodec.ts';
import {registerVerifiedRepositoryResources} from '../background-v2/durableResources.ts';
import * as v from '../background-v2/validationPrimitives.ts';

export type BackgroundCommitOptions={
  action:BackgroundSaveAction;operationId:string;parentWorkingVersionId:string|null;
  expectedDocumentRevision:number;expectedProjectRevision:number;
};
export type BackgroundAdoptOptions={
  operationId:string;expectedDocumentRevision:number;expectedProjectRevision:number;
  splitState?:{state:WorkflowAutoState;expectedRevision:number};
};
/** F12 baked return: the parent recipe stays as an immutable version, the branch starts from the new RGBA. */
export type BackgroundBakedReturnOptions={
  operationId:string;expectedDocumentRevision:number;expectedProjectRevision:number;parentWorkingVersionId:string|null;
  branchDocumentId:string;newSnapshotId:string;newSourceKey:SourceKey;newSourceImageId:string;
};
const equal=(a:unknown,b:unknown)=>canonicalInput(a)===canonicalInput(b);
function invalid(message:string):never{throw new ProjectRepositoryError('invalid-input',message);}
function conflict(message:string):never{throw new ProjectRepositoryError('revision-conflict',message);}
function storage(message:string):never{throw new ProjectRepositoryError('storage-failure',message);}
async function requireDocument(documentId:string){
  const doc=await projectDb.cutoutDocuments.get(documentId);if(!doc)throw new ProjectRepositoryError('not-found','背景工作稿不存在。');
  if(doc.sourceImageId!==doc.sourceKey.imageId||doc.sourcePixelHash!==doc.sourceKey.pixelHash)storage('背景工作稿的根图身份损坏。');return doc;
}
function optionsShape(options:BackgroundCommitOptions|BackgroundAdoptOptions){
  v.text(options.operationId,'storage.operationId');if(options.operationId.length>200)invalid('操作 ID 超过预算。');
  v.integer(options.expectedDocumentRevision,'storage.expectedDocumentRevision',0);v.integer(options.expectedProjectRevision,'storage.expectedProjectRevision',0);
}
const envelopeHash=({manifestHash:_,...value}:StoredBackgroundV2)=>inputHash(value);
function metadata(envelope:StoredBackgroundV2):CutoutDraftMetadata {
  const value=safeWorkflowMetadata({stage:'background' as const,selectedEngineId:'background-v2',engineParameters:{},editorPresetId:null,splitMethodId:null,recipe:{},manualEdits:[],viewState:structuredClone(envelope.document.view),backgroundV2:envelope});
  validateCutoutDraftMetadata(value);return value;
}
function record(blobId:string,imageId:string,role:ImageBlobRecord['role'],bytes:Uint8Array):ImageBlobRecord {
  const blob=new Blob([new Uint8Array(bytes)],{type:role==='background-resource'?'application/octet-stream':'image/png'});
  return {blobId,imageId,role,blob,byteLength:blob.size,createdAt:Date.now()};
}
async function putImmutable(item:ImageBlobRecord){
  const prior=await projectDb.imageBlobs.get(item.blobId);
  if(!prior){await projectDb.imageBlobs.add(item);return;}
  if(prior.imageId!==item.imageId||prior.role!==item.role||prior.byteLength!==item.byteLength||!(prior.blob instanceof Blob)||prior.blob.size!==prior.byteLength)storage('已有不可变背景资源损坏，未覆盖。');
  const same=await Dexie.waitFor((async()=>await hashBytes(new Uint8Array(await prior.blob.arrayBuffer()))===await hashBytes(new Uint8Array(await item.blob.arrayBuffer())))());
  if(!same)storage('已有不可变背景资源损坏，未覆盖。');
}
async function verifyDbSource(projectId:string,key:SourceKey){
  const resolved=await resolveStoredSource(projectId,key);
  return Dexie.waitFor((async()=>{const raster=decodeBrowserRgbaPng(new Uint8Array(await resolved.blob.blob.arrayBuffer()));if(raster.width!==key.width||raster.height!==key.height||await hashRgba(raster)!==key.pixelHash)storage('实际来源 PNG 与冻结像素身份不一致。');return raster;})());
}
async function verifySources(doc:CutoutDocument,payload:BackgroundStoredPayload){
  await verifyDbSource(doc.projectId,doc.sourceKey);
  const source=payload.resources.sources;
  for(const item of source){
    const actual=await verifyDbSource(doc.projectId,item.key);
    if(actual.rgba.length!==item.raster.rgba.length||actual.rgba.some((b,i)=>b!==item.raster.rgba[i]))storage('背景处理引用的实际来源像素不一致。');
  }
}
async function readEnvelope(doc:CutoutDocument,envelope:StoredBackgroundV2,rgbaBlobId:string,pixelHash:string){
  v.object(envelope,'storage.envelope',['version','document','payload','resources','resultPngBlobId','resultPngSha256','manifestHash']);
  v.enumeration(envelope.version,'storage.envelope.version',['stored-background-v2']);
  if(envelope.document.documentId!==doc.documentId||envelope.resultPngBlobId!==rgbaBlobId||await Dexie.waitFor(envelopeHash(envelope))!==envelope.manifestHash)storage('背景文档清单或结果引用损坏。');
  const refs=envelope.payload.blobRefs,map=new Map<string,Uint8Array>();
  if(envelope.resources.length!==refs.length)storage('背景资源闭包缺失或含多余项。');
  for(const ref of refs){
    const matches=envelope.resources.filter(r=>r.logicalBlobId===ref.blobId);
    if(matches.length!==1)storage('背景资源引用重复或缺失。');const link=matches[0]!;
    if(link.sha256!==ref.sha256||link.byteLength!==ref.byteLength||link.blobId!==`bg-resource:${doc.documentId}:${ref.sha256.slice(7)}`)storage('背景资源归属或哈希不匹配。');
    const blob=await projectDb.imageBlobs.get(link.blobId);
    if(!blob||blob.imageId!==doc.sourceImageId||blob.role!=='background-resource'||!(blob.blob instanceof Blob)||blob.blob.size!==link.byteLength||blob.byteLength!==link.byteLength)storage('背景遮罩或像素资源缺失。');
    map.set(ref.blobId,new Uint8Array(await Dexie.waitFor(blob.blob.arrayBuffer())));
  }
  const payload=await Dexie.waitFor(unpackStoredByteTree(envelope.payload,id=>map.get(id))) as BackgroundStoredPayload;
  v.object(payload,'storage.payload',['resources','pipeline']);
  const verified=await Dexie.waitFor(validateBackgroundPayload(envelope.document,payload,'load'));
  const source=envelope.document.snapshots.find(s=>s.snapshotId===envelope.document.sourceSnapshotId)!;
  if(source.rootSourceKey.imageId!==doc.sourceImageId||source.width!==doc.sourceKey.width||source.height!==doc.sourceKey.height)storage('背景文档不属于当前完整原图。');
  await verifySources(doc,payload);
  const png=await projectDb.imageBlobs.get(rgbaBlobId);
  if(!png||png.imageId!==doc.sourceImageId||!['cutout-rgba','cutout-checkpoint'].includes(png.role)||!(png.blob instanceof Blob)||png.byteLength!==png.blob.size)storage('背景结果 PNG 缺失。');
  const bytes=new Uint8Array(await Dexie.waitFor(png.blob.arrayBuffer())),raster=decodeBrowserRgbaPng(bytes);
  if(await Dexie.waitFor(hashBytes(bytes))!==envelope.resultPngSha256||await Dexie.waitFor(hashRgba(raster))!==pixelHash||pixelHash!==payload.pipeline.rgbaSha256)storage('背景结果 PNG 与保存像素不一致。');
  return {envelope:structuredClone(envelope),payload, ...verified};
}

/** Read-only, full closure verification. No model calls, migration writes or fallback source. */
export async function loadBackgroundDocument(documentId:string,workingVersionId:string|null=null){
  const loaded=await projectDb.transaction('r',projectDb.tables,async()=>{
    const document=await requireDocument(documentId),project=await requireWritableWorkflow(document.projectId);
    const workingVersion=workingVersionId?await projectDb.cutoutWorkingVersions.get(workingVersionId):null;
    if(workingVersionId&&(!workingVersion||workingVersion.documentId!==documentId||workingVersion.projectId!==document.projectId))storage('指定背景版本缺失或跨项目。');
    if(workingVersion)await resolveStoredSource(document.projectId,workingVersionSource(workingVersion));
    const envelope=workingVersion?workingVersion.metadata.backgroundV2:document.backgroundV2;
    const blobId=workingVersion?.rgbaBlobId??document.draftRgbaBlobId,pixelHash=workingVersion?.pixelHash??document.draftPixelHash;
    if(!envelope||!blobId||!pixelHash)storage('当前工作稿没有完整新版背景保存结果。');
    return {document,project,workingVersion:workingVersion??null,...await readEnvelope(document,envelope,blobId,pixelHash)};
  });
  const durableToken=await registerVerifiedRepositoryResources(loaded.envelope.document,loaded.payload.resources);
  return {...loaded,durableToken};
}

async function findOperation(projectId:string,operationId:string){
  const documents=await projectDb.cutoutDocuments.where('projectId').equals(projectId).toArray();
  for(const doc of documents){const receipt=doc.backgroundOperations?.find(r=>r.operationId===operationId);if(receipt)return {document:doc,receipt};}
  return null;
}
function assertRetry(doc:CutoutDocument,projectRevision:number,receipt:BackgroundOperationReceipt,operationHash:string){
  if(receipt.operationHash!==operationHash)throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已用于不同动作或内容。');
  if(doc.revision!==receipt.documentRevision||projectRevision!==receipt.projectRevision||doc.backgroundV2?.manifestHash!==receipt.manifestHash)conflict('已有后续修改，旧操作重试不会覆盖当前工作稿。');
}

/** One atomic F14 transaction, with three explicit user actions. No implicit adoption on save. */
export async function commitBackgroundDocument(documentId:string,input:BackgroundSaveInput,options:BackgroundCommitOptions){
  const captured=captureBackgroundInput({input,options});options=captured.options;optionsShape(options);
  v.object(options,'storage.commit.options',['action','operationId','parentWorkingVersionId','expectedDocumentRevision','expectedProjectRevision']);
  v.enumeration(options.action,'storage.action',['draft','version','adopt']);
  if(options.parentWorkingVersionId!==null)v.text(options.parentWorkingVersionId,'storage.parentWorkingVersionId');
  if(captured.input.document.documentId!==documentId)invalid('背景配置与保存工作稿 ID 不一致。');
  const prepared=await prepareBackgroundStorage(captured.input);
  const before=await requireDocument(documentId),source=prepared.document.snapshots.find(s=>s.snapshotId===prepared.document.sourceSnapshotId)!;
  if(source.rootSourceKey.imageId!==before.sourceImageId||source.width!==before.sourceKey.width||source.height!==before.sourceKey.height)invalid('背景配置的来源不属于当前完整原图。');
  const resourceRecords=prepared.packed.blobs.map(b=>record(`bg-resource:${documentId}:${b.ref.sha256.slice(7)}`,before.sourceImageId,'background-resource',b.bytes));
  const pngId=`bg-png:${documentId}:${options.action==='draft'?'checkpoint':'version'}:${prepared.pngSha256.slice(7)}`;
  const envelope:StoredBackgroundV2={version:'stored-background-v2',document:prepared.document,payload:prepared.packed.stored,
    resources:prepared.packed.blobs.map((b,i)=>({logicalBlobId:b.ref.blobId,blobId:resourceRecords[i]!.blobId,sha256:b.ref.sha256,byteLength:b.ref.byteLength})),
    resultPngBlobId:pngId,resultPngSha256:prepared.pngSha256,manifestHash:''};
  envelope.manifestHash=await envelopeHash(envelope);
  const md=metadata(envelope),operationHash=await inputHash({documentId,options,manifestHash:envelope.manifestHash});
  const versionId=options.action==='draft'?null:`bg-version:${documentId}:${(await inputHash({operationId:options.operationId})).slice(7)}`;
  return projectDb.transaction('rw',projectDb.tables,async()=>{
    const doc=await requireDocument(documentId),project=await requireWritableWorkflow(doc.projectId);
    const retry=await findOperation(doc.projectId,options.operationId);
    if(retry){
      if(retry.document.documentId!==documentId)throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被同项目其他工作稿使用。');
      assertRetry(doc,project.revision,retry.receipt,operationHash);
      const workingVersion=retry.receipt.workingVersionId?await projectDb.cutoutWorkingVersions.get(retry.receipt.workingVersionId):null;
      if(retry.receipt.workingVersionId&&!workingVersion)storage('重试引用的不可变版本缺失。');
      if(workingVersion){
        if(workingVersion.documentId!==documentId||workingVersion.projectId!==doc.projectId||workingVersion.operationId!==options.operationId||workingVersion.operationHash!==operationHash||workingVersion.parentWorkingVersionId!==options.parentWorkingVersionId||!workingVersion.metadata.backgroundV2||workingVersion.metadata.backgroundV2.manifestHash!==doc.backgroundV2?.manifestHash)storage('重试引用的不可变版本身份损坏。');
        await resolveStoredSource(doc.projectId,workingVersionSource(workingVersion));
        await readEnvelope(doc,workingVersion.metadata.backgroundV2,workingVersion.rgbaBlobId,workingVersion.pixelHash);
      }
      if(options.action==='adopt'&&(!workingVersion||doc.adoptedWorkingVersionId!==workingVersion.workingVersionId||!equal(project.workflow.forms.splitSourceRef,workingVersionSource(workingVersion))))conflict('后续采用已改变拆分源。');
      await readEnvelope(doc,doc.backgroundV2!,doc.draftRgbaBlobId!,doc.draftPixelHash!);
      return {document:doc,project,workingVersion:workingVersion??null,idempotent:true};
    }
    if(await projectDb.cutoutWorkingVersions.where('[projectId+operationId]').equals([doc.projectId,options.operationId]).first())throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被旧工作版本使用。');
    if(doc.revision!==options.expectedDocumentRevision||project.revision!==options.expectedProjectRevision)conflict('工作稿或工作流版本冲突，整笔保存未提交。');
    if(!equal(doc.sourceKey,before.sourceKey)||doc.sourceImageId!==before.sourceImageId)conflict('工作稿来源已经改变。');
    await verifySources(doc,prepared.payload);
    if(options.parentWorkingVersionId){
      const parent=await projectDb.cutoutWorkingVersions.get(options.parentWorkingVersionId);
      if(!parent||parent.documentId!==documentId||parent.projectId!==doc.projectId)invalid('父工作版本缺失或不属于当前工作稿。');
      await verifyDbSource(doc.projectId,workingVersionSource(parent));
    }
    const now=Date.now(),workingVersion:CutoutWorkingVersion|null=versionId?{workingVersionId:versionId,documentId,projectId:doc.projectId,sourceImageId:doc.sourceImageId,sourceKey:structuredClone(doc.sourceKey),parentWorkingVersionId:options.parentWorkingVersionId,rgbaBlobId:pngId,pixelHash:prepared.payload.pipeline.rgbaSha256,width:source.width,height:source.height,metadata:md,operationId:options.operationId,operationHash,createdAt:now}:null;
    const adopted=options.action==='adopt',projectAfter=adopted?{...project,revision:project.revision+1,updatedAt:Math.max(now,project.updatedAt+1),workflow:{...project.workflow,forms:{...project.workflow.forms,splitSourceRef:workingVersionSource(workingVersion!),splitSourceImageId:doc.sourceImageId}}}:project;
    const receipt:BackgroundOperationReceipt={operationId:options.operationId,operationHash,action:options.action,documentRevision:doc.revision+1,projectRevision:projectAfter.revision,workingVersionId:versionId,manifestHash:envelope.manifestHash};
    const updated:CutoutDocument={...doc,...md,revision:doc.revision+1,updatedAt:Math.max(now,doc.updatedAt+1),draftRgbaBlobId:pngId,draftPixelHash:prepared.payload.pipeline.rgbaSha256,adoptedWorkingVersionId:adopted?versionId:doc.adoptedWorkingVersionId,backgroundOperations:[...(doc.backgroundOperations??[]),receipt]};
    for(const r of resourceRecords)await putImmutable(r);
    await putImmutable(record(pngId,doc.sourceImageId,options.action==='draft'?'cutout-checkpoint':'cutout-rgba',prepared.png));
    if(workingVersion)await projectDb.cutoutWorkingVersions.add(workingVersion);
    await projectDb.cutoutDocuments.put(updated);
    if(adopted)await projectDb.projects.put(projectAfter);
    return {document:updated,project:projectAfter,workingVersion,idempotent:false};
  });
}

/**
 * F12 baked return. The parent document keeps its original recipe as an immutable version; the returned
 * RGBA becomes a new branch document whose source and base are the new snapshot, with no old operation.
 */
export async function commitBackgroundBakedReturn(parentDocumentId:string,input:BackgroundSaveInput,options:BackgroundBakedReturnOptions){
 const captured=captureBackgroundInput({input,options});options=captured.options;optionsShape(options);
 v.object(options,'storage.return.options',['operationId','expectedDocumentRevision','expectedProjectRevision','parentWorkingVersionId','branchDocumentId','newSnapshotId','newSourceKey','newSourceImageId']);
 if(options.parentWorkingVersionId!==null)v.text(options.parentWorkingVersionId,'storage.return.parentWorkingVersionId');
 v.text(options.branchDocumentId,'storage.return.branchDocumentId');v.text(options.newSnapshotId,'storage.return.newSnapshotId');
 v.text(options.newSourceImageId,'storage.return.newSourceImageId');
 v.object(options.newSourceKey,'storage.return.newSourceKey',['imageId','pixelHash','width','height'],['kind']);
 if(options.newSourceKey.kind!==undefined&&options.newSourceKey.kind!=='image')invalid('烘焙分支来源必须是项目图像。');
 if(options.newSourceKey.imageId!==options.newSourceImageId)invalid('烘焙分支来源与返回图像不一致。');
 const document=captured.input.document;
 if(document.documentId!==options.branchDocumentId)invalid('烘焙分支配置与分支工作稿 ID 不一致。');
 if(document.sourceSnapshotId!==options.newSnapshotId||document.baseSnapshotId!==options.newSnapshotId)invalid('烘焙分支必须把返回的新快照同时作为源和基底。');
 const prepared=await prepareBackgroundStorage(captured.input);
 const branchSnapshot=prepared.document.snapshots.find(s=>s.snapshotId===prepared.document.sourceSnapshotId)!;
 if(branchSnapshot.rootSourceKey.imageId!==options.newSourceImageId||branchSnapshot.width!==options.newSourceKey.width||branchSnapshot.height!==options.newSourceKey.height)invalid('烘焙分支的来源不属于返回的新图像。');
 const branchResourceRecords=prepared.packed.blobs.map(b=>record(`bg-resource:${options.branchDocumentId}:${b.ref.sha256.slice(7)}`,options.newSourceImageId,'background-resource',b.bytes));
 const branchPngId=`bg-png:${options.branchDocumentId}:version:${prepared.pngSha256.slice(7)}`;
 const branchEnvelope:StoredBackgroundV2={version:'stored-background-v2',document:prepared.document,payload:prepared.packed.stored,
  resources:prepared.packed.blobs.map((b,i)=>({logicalBlobId:b.ref.blobId,blobId:branchResourceRecords[i]!.blobId,sha256:b.ref.sha256,byteLength:b.ref.byteLength})),
  resultPngBlobId:branchPngId,resultPngSha256:prepared.pngSha256,manifestHash:''};
 branchEnvelope.manifestHash=await envelopeHash(branchEnvelope);
 const operationHash=await inputHash({documentId:parentDocumentId,action:'return-baked',options,manifestHash:branchEnvelope.manifestHash});
 return projectDb.transaction('rw',projectDb.tables,async()=>{
  const parent=await requireDocument(parentDocumentId),project=await requireWritableWorkflow(parent.projectId);
  const retry=await findOperation(parent.projectId,options.operationId);
  if(retry){
   if(retry.document.documentId!==parentDocumentId)throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被同项目其他工作稿使用。');
   assertRetry(parent,project.revision,retry.receipt,operationHash);
   const branch=await projectDb.cutoutDocuments.get(options.branchDocumentId);
   if(!branch||branch.projectId!==parent.projectId)storage('烘焙分支重试时分支工作稿缺失。');
   const parentVersion=retry.receipt.workingVersionId?await projectDb.cutoutWorkingVersions.get(retry.receipt.workingVersionId):null;
   await readEnvelope(parent,parent.backgroundV2!,parent.draftRgbaBlobId!,parent.draftPixelHash!);
   return {parent:{document:parent},branch:{document:branch},parentVersion:parentVersion??null,project,idempotent:true};
  }
  if(parent.revision!==options.expectedDocumentRevision||project.revision!==options.expectedProjectRevision)conflict('返回时工作稿或工作流版本冲突，整笔未提交。');
  if(!parent.backgroundV2||!parent.draftRgbaBlobId||!parent.draftPixelHash)storage('父工作稿没有可保留的完整保存结果。');
  if(await projectDb.cutoutWorkingVersions.where('[projectId+operationId]').equals([parent.projectId,options.operationId]).first())throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被旧工作版本使用。');
  if(await projectDb.cutoutDocuments.get(options.branchDocumentId))conflict('烘焙分支工作稿已经存在。');
  const parentEnvelope=parent.backgroundV2;
  // Revalidate the frozen parent result before it becomes the immutable parent version.
  await readEnvelope(parent,parentEnvelope,parent.draftRgbaBlobId,parent.draftPixelHash);
  if(options.parentWorkingVersionId){
   const prior=await projectDb.cutoutWorkingVersions.get(options.parentWorkingVersionId);
   if(!prior||prior.documentId!==parentDocumentId||prior.projectId!==parent.projectId)invalid('父工作版本缺失或不属于当前工作稿。');
   await verifyDbSource(parent.projectId,workingVersionSource(prior));
  }
  const parentSnapshot=parentEnvelope.document.snapshots.find(s=>s.snapshotId===parentEnvelope.document.sourceSnapshotId)!;
  const now=Date.now(),parentMetadata=metadata(parentEnvelope);
  const parentVersionId=`bg-version:${parentDocumentId}:${(await inputHash({operationId:options.operationId,kind:'f12-parent-freeze'})).slice(7)}`;
  const parentVersion:CutoutWorkingVersion={workingVersionId:parentVersionId,documentId:parentDocumentId,projectId:parent.projectId,sourceImageId:parent.sourceImageId,
   sourceKey:structuredClone(parent.sourceKey),parentWorkingVersionId:options.parentWorkingVersionId,rgbaBlobId:parent.draftRgbaBlobId,pixelHash:parent.draftPixelHash,
   width:parentSnapshot.width,height:parentSnapshot.height,metadata:parentMetadata,operationId:options.operationId,operationHash,createdAt:now};
  const parentUpdated:CutoutDocument={...parent,...parentMetadata,revision:parent.revision+1,updatedAt:Math.max(now,parent.updatedAt+1),
   backgroundOperations:[...(parent.backgroundOperations??[]),{operationId:options.operationId,operationHash,action:'return-baked',documentRevision:parent.revision+1,projectRevision:project.revision,workingVersionId:parentVersionId,manifestHash:parentEnvelope.manifestHash}]};
  const branchDocument:CutoutDocument={...metadata(branchEnvelope),documentId:options.branchDocumentId,projectId:parent.projectId,sourceImageId:options.newSourceImageId,
   sourcePixelHash:options.newSourceKey.pixelHash,sourceKey:structuredClone(options.newSourceKey) as CutoutDocument['sourceKey'],revision:1,adoptedWorkingVersionId:null,
   draftRgbaBlobId:branchPngId,draftPixelHash:prepared.payload.pipeline.rgbaSha256,createdAt:now,updatedAt:now,
   backgroundOperations:[{operationId:options.operationId+':branch',operationHash,action:'return-baked',documentRevision:1,projectRevision:project.revision,workingVersionId:null,manifestHash:branchEnvelope.manifestHash}]};
  await verifySources(branchDocument,prepared.payload);
  for(const row of branchResourceRecords)await putImmutable(row);
  await putImmutable(record(branchPngId,options.newSourceImageId,'cutout-rgba',prepared.png));
  await projectDb.cutoutWorkingVersions.add(parentVersion);
  await projectDb.cutoutDocuments.add(branchDocument);
  await projectDb.cutoutDocuments.put(parentUpdated);
  return {parent:{document:parentUpdated},branch:{document:branchDocument},parentVersion,project,idempotent:false};
 });
}

/** Adopt a previously saved immutable result; optional split scene joins the same transaction. */
export async function adoptSavedBackgroundVersion(documentId:string,workingVersionId:string,options:BackgroundAdoptOptions){
  options=captureBackgroundInput(options);optionsShape(options);
  v.object(options,'storage.adopt.options',['operationId','expectedDocumentRevision','expectedProjectRevision'],['splitState']);
  if(options.splitState)v.integer(options.splitState.expectedRevision,'storage.splitState.expectedRevision',0);
  const operationHash=await inputHash({documentId,workingVersionId,options});
  return projectDb.transaction('rw',projectDb.tables,async()=>{
    const doc=await requireDocument(documentId),project=await requireWritableWorkflow(doc.projectId),version=await projectDb.cutoutWorkingVersions.get(workingVersionId);
    if(!version||version.documentId!==documentId||version.projectId!==doc.projectId||!version.metadata.backgroundV2)invalid('指定新版背景版本缺失或跨项目。');
    await resolveStoredSource(doc.projectId,workingVersionSource(version));
    await readEnvelope(doc,version.metadata.backgroundV2,version.rgbaBlobId,version.pixelHash);
    const retry=await findOperation(doc.projectId,options.operationId);
    if(retry){
      if(retry.document.documentId!==documentId)throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被其他工作稿使用。');
      assertRetry(doc,project.revision,retry.receipt,operationHash);
      if(doc.adoptedWorkingVersionId!==workingVersionId||!equal(project.workflow.forms.splitSourceRef,workingVersionSource(version)))conflict('旧采用重试不能改变当前拆分源。');
      if(options.splitState){const state=await projectDb.cutoutSplitStates.get([doc.projectId,documentId,workingVersionId]);if(state?.revision!==options.splitState.expectedRevision+1)conflict('拆分现场已更新，旧采用重试不能覆盖。');}
      return {document:doc,project,workingVersion:version,idempotent:true};
    }
    if(doc.revision!==options.expectedDocumentRevision||project.revision!==options.expectedProjectRevision)conflict('采用时工作稿或工作流版本冲突。');
    if(await projectDb.cutoutWorkingVersions.where('[projectId+operationId]').equals([doc.projectId,options.operationId]).first())throw new ProjectRepositoryError('idempotency-conflict','操作 ID 已被其他版本使用。');
    const sourceKey=workingVersionSource(version);
    if(options.splitState&&!equal(options.splitState.state.sourceKey,sourceKey))invalid('拆分现场必须绑定要采用的精确版本。');
    const projectAfter={...project,revision:project.revision+1,updatedAt:Math.max(Date.now(),project.updatedAt+1),workflow:{...project.workflow,forms:{...project.workflow.forms,splitSourceRef:sourceKey,splitSourceImageId:doc.sourceImageId}}};
    const receipt:BackgroundOperationReceipt={operationId:options.operationId,operationHash,action:'adopt-existing',documentRevision:doc.revision+1,projectRevision:projectAfter.revision,workingVersionId,manifestHash:version.metadata.backgroundV2.manifestHash};
    const updated:CutoutDocument={...doc,...version.metadata,revision:doc.revision+1,updatedAt:Math.max(Date.now(),doc.updatedAt+1),adoptedWorkingVersionId:workingVersionId,draftRgbaBlobId:version.rgbaBlobId,draftPixelHash:version.pixelHash,backgroundOperations:[...(doc.backgroundOperations??[]),receipt]};
    await projectDb.cutoutDocuments.put(updated);
    if(options.splitState)await saveWorkflowAutoState(doc.projectId,options.splitState.state,options.splitState.expectedRevision);
    await projectDb.projects.put(projectAfter);
    return {document:updated,project:projectAfter,workingVersion:version,idempotent:false};
  });
}
