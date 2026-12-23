import {BackgroundHistory,type HistoryGesture} from '../background-v2/backgroundHistory.ts';
import {classifyInput} from '../background-v2/inputClassification.ts';
import {canonicalInput} from '../background-v2/planCompiler.ts';
import * as v from '../background-v2/validationPrimitives.ts';
import {validateBackgroundDocument} from '../background-v2/documentValidation.ts';
import {captureHistoryResources} from '../background-v2/historyResources.ts';
import {addPointClear,applySeedListEdit} from '../background-v2/seedCommands.ts';
import {commitBackgroundDocument,commitBackgroundBakedReturn} from '../role-production-workbench/backgroundPersistenceRepository.ts';
import {prepareBakedBranchReturn} from './manualReturnOperations.ts';
import {applyManualProtectionReturn,assertReturnBinding,assertReturnRequirements,manualProtectionMaskRef,returnRequirementFields} from '../background-v2/manualReturn.ts';
import type {ManualReturnBase,ManualReturnPayload,ManualReturnResult} from '../background-v2/manualReturn.ts';
import type {BackgroundSaveInput,BackgroundSaveAction} from '../background-v2/backgroundStorageTypes.ts';
import type {BackgroundCommitOptions} from '../role-production-workbench/backgroundPersistenceRepository.ts';
import type {BackgroundDocumentV2} from '../background-v2/documentTypes.ts';
import type {WorkerLike} from '../background-v2/previewSession.ts';
import type {PixelPoint,RGB} from '../cutout-processing/types.ts';
import {createWorkspaceCompute} from './workerCompute.ts';
import {loadWorkspaceSource,type WorkspaceSource} from './source.ts';
import type {BackgroundWorkspaceSession,DocumentMutation,WorkspaceSnapshot} from './contracts.ts';
import {clearProtection,setRestoreStrokeEnabled} from '../background-v2/repairCommands.ts';
import {setLocalRecoveryGroupEnabled,removeLocalRecoveryGroup,removeRestoreStrokeAndDependencies} from '../background-v2/localRecoveryCommands.ts';
import {preparedRepair,prepareWorkspaceStroke,prepareWorkspaceRecovery,explainRepairFailure,type WorkspacePreparedRepair} from './repairOperations.ts';
import {prepareProfessionalScope,prepareSecondSource,PROFESSIONAL_SCOPE_LABELS} from './professionalOperations.ts';
import {importBoardReference} from '../role-production-workbench/referenceBoardRepository.ts';
import {loadSourcePixels} from '../role-production-workbench/sourceResolver.ts';
import {decodeBrowserRgbaPng} from '../image-processing/browserPngCodec.ts';
import type {SourceKey} from '../image-processing/workSource.ts';
import type {ValidatedBackgroundDocument} from '../background-v2/documentValidation.ts';

const failure=(code:string,text:string)=>Object.assign(new Error(text),{code});
const sameBytes=(a:Uint8Array|Uint8ClampedArray,b:Uint8Array|Uint8ClampedArray)=>{if(a.byteLength!==b.byteLength)return false;for(let index=0;index<a.byteLength;index+=1)if(a[index]!==b[index])return false;return true;};
const message=(error:unknown)=>error instanceof Error?error.message:String(error);
const signature=(doc:BackgroundDocumentV2)=>canonicalInput({...doc,view:null,result:null});
const identity=(doc:BackgroundDocumentV2)=>canonicalInput({schemaVersion:doc.schemaVersion,planVersion:doc.planVersion,documentId:doc.documentId,sourceSnapshotId:doc.sourceSnapshotId,baseSnapshotId:doc.baseSnapshotId,snapshots:doc.snapshots,matteBindings:doc.matteBindings,models:doc.models});
export type WorkspaceSessionOptions={createWorker?:()=>WorkerLike};
export async function openBackgroundWorkspace(projectId:string,imageId:string,options:WorkspaceSessionOptions={}) {
 const input=await loadWorkspaceSource(projectId,imageId);
 if(input.kind==='legacy')return input;
 return {kind:'ready' as const,session:await createBackgroundWorkspaceSession(input,options)};
}
/** Real B13 history and B14 storage; the source, model metadata and snapshot identities are fixed in C02. */
export async function createBackgroundWorkspaceSession(input:WorkspaceSource,options:WorkspaceSessionOptions={}):Promise<BackgroundWorkspaceSession> {
 const source=structuredClone(input.source),frozenIdentity=identity(input.document),initialClassification=classifyInput(source);
 let record=structuredClone(input.record),projectRevision=input.projectRevision,workerRuns=0,workerCreations=0,disposed=false,inactive=false,saving=false,error:string|null=null,savedVersions=0;
 let gesture:HistoryGesture|null=null,gestureIntent=false,history:BackgroundHistory;
 let lifecycle=0,pendingRepairWrites=0;
 const listeners=new Set<(state:WorkspaceSnapshot)=>void>();
 const emit=()=>{if(!history||disposed)return;for(const listener of listeners){try{listener(session.getState());}catch{/* Observers cannot cancel committed work. */}}};
 const runner=createWorkspaceCompute({...options,savedPipeline:input.savedPipeline,onRun:()=>{workerRuns++;},onCreate:()=>{workerCreations++;}});
 try{history=await BackgroundHistory.create(input.document,input.resolver,{compute:runner.compute,onChange:emit},
  {workingVersionId:null,parentVersionId:record.adoptedWorkingVersionId,mode:input.viewOnly?'viewing':'editing'});
 }catch(cause){runner.dispose();throw cause;}
 let savedSignature=input.savedPipeline?signature(history.getState().document):null;
 let queue=Promise.resolve();
 const active=()=>{if(disposed)throw failure('BG_WORKSPACE_DISPOSED','此图片已关闭，请重新打开。');if(inactive)throw failure('BG_WORKSPACE_INACTIVE','请先返回当前背景处理页面。');};
 const editable=()=>{active();if(input.viewOnly)throw failure('BG_WORKSPACE_VIEW_ONLY','此工作稿使用了不可用的处理版本，当前只能查看保存结果。');if(saving)throw failure('BG_WORKSPACE_SAVING','正在保存，请稍后再调整。');};
 const returnable=()=>{if(disposed)throw failure('BG_WORKSPACE_DISPOSED','此图片已关闭，请重新打开。');if(input.viewOnly)throw failure('BG_WORKSPACE_VIEW_ONLY','此工作稿使用了不可用的处理版本，当前只能查看保存结果。');};
 // The F12 editor returns while the automatic canvas is paused, so a return must not require an active page.
 const enqueue=(work:()=>Promise<unknown>,guard:()=>void=active):Promise<void>=>{
  const next=queue.then(async()=>{guard();await work();error=null;}).catch(cause=>{error=message(cause);emit();throw cause;}).then(()=>{emit();});
  queue=next.catch(()=>{});return next;
 };
 const assertIdentity=(doc:BackgroundDocumentV2)=>{if(identity(doc)!==frozenIdentity)throw failure('BG_WORKSPACE_SOURCE_IMMUTABLE','原图和处理来源不能通过普通清理控件修改。');};
 const edit=async(label:string,mutate:DocumentMutation)=>{
  if(gesture)throw failure('BG_HISTORY_GESTURE_ACTIVE','请先结束当前滑轨调整。');
  const doc=history.getState().document;mutate(doc);assertIdentity(doc);await history.edit(label,doc);
 };
 const checkedPoint=(value:PixelPoint)=>{
  if(!Number.isInteger(value.x)||!Number.isInteger(value.y)||value.x<0||value.y<0||value.x>=source.width||value.y>=source.height)throw failure('BG_WORKSPACE_POINT_RANGE','请在图片像素范围内点选。');
  return {...value};
 };
 let gestureBatch:DocumentMutation[]=[],drain:Promise<void>|null=null;
 let retry:{input:BackgroundSaveInput;options:BackgroundCommitOptions;signature:string}|null=null;
 const repair=(label:string,prepare:(validated:ValidatedBackgroundDocument)=>Promise<WorkspacePreparedRepair>|WorkspacePreparedRepair):Promise<void>=>{
  try{editable();if(gestureIntent)throw failure('BG_HISTORY_GESTURE_ACTIVE','请先结束当前滑轨调整。');}catch(cause){return Promise.reject(cause);}
  const capturedLifecycle=lifecycle;
  const check=()=>{active();if(capturedLifecycle!==lifecycle)throw failure('BG_WORKSPACE_REPAIR_CANCELLED','修补已取消，请重新操作。');};
  return enqueue(async()=>{
   check();if(gesture||gestureIntent)throw failure('BG_HISTORY_GESTURE_ACTIVE','请先结束当前滑轨调整。');pendingRepairWrites++;
   try{
    const validated=await validateBackgroundDocument(history.getState().document,history.resolver(),{purpose:'view'});check();
    const result=await prepare(validated);check();assertIdentity(result.document);
    await history.edit(label,result.document,{resources:result.resources});
   }catch(cause){throw explainRepairFailure(cause);}finally{pendingRepairWrites--;}
  });
 };
 const session:BackgroundWorkspaceSession={
  getState(){const current=history.getState();const bg=current.document.cleanup.background;return {history:current,source:structuredClone(source),classification:bg.mode==='picked'?classifyInput(source,{pickedRgb:bg.rgb}):structuredClone(initialClassification),workerRuns,workerCreations,dirty:savedSignature!==signature(current.document),saving,inactive,disposed,documentRevision:record.revision,projectRevision,savedVersions,error};},
  subscribe(listener){listeners.add(listener);listener(session.getState());return()=>listeners.delete(listener);},
  edit(label,mutate){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(()=>edit(label,mutate));},
  beginGesture(label){try{editable();if(gestureIntent)throw failure('BG_HISTORY_GESTURE_ACTIVE','已有滑轨正在调整。');gestureIntent=true;}catch(cause){return Promise.reject(cause);}
   return enqueue(async()=>{gesture=history.beginGesture(label);}).catch(cause=>{gestureIntent=false;throw cause;});},
  updateGesture(mutate){try{editable();if(!gestureIntent)throw failure('BG_HISTORY_GESTURE_STALE','滑轨调整已经结束。');}catch(cause){return Promise.reject(cause);}
   gestureBatch.push(mutate);
   if(!drain){const work=enqueue(async()=>{try{while(gestureBatch.length){if(!gesture)throw failure('BG_HISTORY_GESTURE_STALE','滑轨调整已经结束。');const batch=gestureBatch;gestureBatch=[];const doc=history.getState().document;for(const apply of batch)apply(doc);assertIdentity(doc);await history.updateGesture(gesture,doc);}}finally{drain=null;}});drain=work;void work.catch(()=>{if(drain===work){drain=null;gestureBatch=[];}});}
   return drain;
  },
  commitGesture(){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(async()=>{if(gesture){await history.commitGesture(gesture);gesture=null;}gestureIntent=false;});},
  cancelGesture(){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(async()=>{gestureBatch=[];if(gesture)history.cancelGesture();gesture=null;gestureIntent=false;});},
  undo(){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(async()=>{if(gesture){history.cancelGesture();gesture=null;gestureIntent=false;}else await history.undo();});},
  redo(){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(async()=>{if(gesture){history.cancelGesture();gesture=null;gestureIntent=false;}else await history.redo();});},
  setView(view){try{active();}catch(cause){return Promise.reject(cause);}const captured=structuredClone(view);return enqueue(()=>history.setView({...history.getState().document.view,...captured}));},
  drawProfessionalScope(which,request){
   const captured=structuredClone(request);
   return repair(`绘制专业${PROFESSIONAL_SCOPE_LABELS[which]}`,validated=>prepareProfessionalScope(validated,{which,points:captured.points,radius:captured.brush.radius,hardness:captured.brush.hardness,opacity:captured.brush.opacity,sourceSnapshotId:captured.brush.sourceSnapshotId}));
  },
  importSecondSource(request){
   const captured={projectId:v.text(request.projectId,'professional.import.projectId'),fileName:v.text(request.fileName,'professional.import.fileName'),bytes:new Uint8Array(request.bytes)};
   let registered:SourceKey|null=null;
   return repair('导入专业第二图',async validated=>{
    // Reject a wrong-size image before it is stored, so a failed import leaves no stray project image.
    const decoded=decodeBrowserRgbaPng(captured.bytes);
    const main=validated.resources.snapshot(validated.document.sourceSnapshotId);
    if(decoded.width!==main.width||decoded.height!==main.height)throw failure('BG_SECOND_SOURCE_DIMENSIONS','professional.import');
    // A durable second image must be a stored reference the project can resolve again on load.
    const imported=await importBoardReference(captured.projectId,new Blob([captured.bytes],{type:'image/png'}),captured.fileName,{expectedProjectRevision:projectRevision});
    const key=imported.image.source;
    if(!key)throw failure('BG_SECOND_SOURCE_DIMENSIONS','professional.import');
    // Resolve exactly the way the durable save will, so an unresolvable key never enters the document.
    const pixels=await loadSourcePixels(captured.projectId,key);
    const prepared=await prepareSecondSource(validated,{imageId:key.imageId,raster:{width:pixels.sourceKey.width,height:pixels.sourceKey.height,rgba:new Uint8ClampedArray(pixels.rgba)},key});
    registered=prepared.key;
    // Inside the queued work: a later queued save must never read a revision the import already moved.
    // savePreparedImage returns the post-write project record, so this is the current revision.
    projectRevision=imported.project.revision;
    return prepared;
   }).then(()=>{if(!registered)throw failure('BG_SECOND_SOURCE_DIMENSIONS','professional.import');return registered;});
  },
  pickBackground(point){let p:PixelPoint;try{editable();p=checkedPoint(point);if(source.rgba[(p.y*source.width+p.x)*4+3]===0)throw failure('BG_WORKSPACE_PICK_TRANSPARENT','透明像素没有可用背景色，请点选不透明的背景区域。');}catch(cause){return Promise.reject(cause);}
   const i=(p.y*source.width+p.x)*4,rgb:RGB=[source.rgba[i]!,source.rgba[i+1]!,source.rgba[i+2]!];return enqueue(()=>edit('点选背景色',doc=>{doc.cleanup.background={mode:'picked',rgb,sourceSnapshotId:doc.sourceSnapshotId,point:p};}));},
  resetBackground(){try{editable();}catch(cause){return Promise.reject(cause);}return enqueue(()=>edit('恢复自动识别背景色',doc=>{doc.cleanup.background={mode:'auto',resolvedRgb:initialClassification.background.rgb,confidence:initialClassification.background.confidence==='trusted'?'trusted':'uncertain'};}));},
  addSeed(point){let p:PixelPoint;try{editable();p=checkedPoint(point);}catch(cause){return Promise.reject(cause);}return enqueue(async()=>{
   if(gesture)throw failure('BG_HISTORY_GESTURE_ACTIVE','请先结束当前滑轨调整。');const validated=await validateBackgroundDocument(history.getState().document,history.resolver(),{purpose:'view'});
   const doc=validated.document,seedSourceId=doc.models.foreground.enabled||doc.models.preSmoothing.enabled?doc.baseSnapshotId:doc.sourceSnapshotId,seedSource=await validated.resources.raster(seedSourceId,'workspace.seed.source');
   if(seedSource.rgba[(p.y*seedSource.width+p.x)*4+3]===0)throw failure('BG_WORKSPACE_SEED_TRANSPARENT','此处的来源像素已经透明，请点选仍有颜色的残留。');
   const command=await addPointClear(validated,{id:'seed:'+crypto.randomUUID(),point:p});await history.edit('点除残留',applySeedListEdit(history.getState().document,command));
  });},
  stroke(request){const captured=structuredClone(request);return repair(request.kind==='protect'?'保护范围':'恢复误删',validated=>prepareWorkspaceStroke(validated,captured));},
  clearProtection(){return repair('清除保护范围',validated=>preparedRepair(validated.document,clearProtection(validated.document)));},
  setStrokeEnabled(id,enabled){return repair(enabled?'启用恢复笔迹':'停用恢复笔迹',validated=>preparedRepair(validated.document,setRestoreStrokeEnabled(validated.document,id,enabled)));},
  removeStroke(id){return repair('移除恢复笔迹及关联净化',validated=>preparedRepair(validated.document,removeRestoreStrokeAndDependencies(validated.document,id)));},
  recover(request){const captured=structuredClone(request);return repair(request.replaceUndoGroupId?'更新恢复区域净化':'净化恢复区域',validated=>prepareWorkspaceRecovery(validated,captured,history.resolver()));},
  setRecoveryEnabled(id,enabled){return repair(enabled?'启用恢复区域净化':'停用恢复区域净化',validated=>preparedRepair(validated.document,setLocalRecoveryGroupEnabled(validated.document,id,enabled)));},
  removeRecovery(id){return repair('移除恢复区域净化',validated=>preparedRepair(validated.document,removeLocalRecoveryGroup(validated.document,id)));},
  async readProtectionMask(){active();const generation=lifecycle,validated=await validateBackgroundDocument(history.getState().document,history.resolver(),{purpose:'view'}),protection=validated.document.repairs.protection;
   const bytes=protection?await validated.resources.mask(protection.mask,'workspace.protectionOverlay',protection.sourceSnapshotId):null;
   active();if(generation!==lifecycle)throw failure('BG_WORKSPACE_REPAIR_CANCELLED','保护范围读取已取消。');return bytes?.slice()??null;
  },
  async pickRecoveryBackground(sourceSnapshotId,point){active();const generation=lifecycle,p=checkedPoint(point),validated=await validateBackgroundDocument(history.getState().document,history.resolver(),{purpose:'view'});
   validated.resources.assertSameFrame([validated.document.sourceSnapshotId,sourceSnapshotId],'workspace.recoveryBackground');const raster=await validated.resources.raster(sourceSnapshotId,'workspace.recoveryBackground');active();if(generation!==lifecycle)throw failure('BG_WORKSPACE_REPAIR_CANCELLED','取色已取消。');
   const index=(p.y*raster.width+p.x)*4;if(!raster.rgba[index+3])throw failure('BG_WORKSPACE_PICK_TRANSPARENT','透明像素没有可用底色，请点选恢复来源中的不透明背景。');return [raster.rgba[index]!,raster.rgba[index+1]!,raster.rgba[index+2]!];
  },
  async whenIdle(){for(;;){const pending=queue;await pending;await history.whenIdle();if(queue===pending)return session.getState();}},
  async readManualReturnBase():Promise<ManualReturnBase>{
   returnable();
   const generation=lifecycle,validated=await validateBackgroundDocument(history.getState().document,history.resolver(),{purpose:'view'});
   const document=validated.document,snapshot=validated.resources.snapshot(document.sourceSnapshotId),current=history.getState();
   if(current.status!=='ready'||!current.rendered||!current.displayMatchesCurrent||current.rendered.rgbaSha256!==record.draftPixelHash)throw failure('BG_RETURN_NOT_SAVED','请先保存当前工作稿，再打开手工编辑。');
   const protection=document.repairs.protection?await validated.resources.mask(document.repairs.protection.mask,'workspace.manualReturn.protection',document.repairs.protection.sourceSnapshotId):null;
   returnable();
   if(generation!==lifecycle)throw failure('BG_WORKSPACE_REPAIR_CANCELLED','手工编辑读取已取消。');
   return {documentId:record.documentId,sourceSnapshotId:document.sourceSnapshotId,coordinateFrameId:snapshot.coordinateFrameId,revision:record.revision,
    width:snapshot.width,height:snapshot.height,rgba:new Uint8ClampedArray(current.rendered.raster.rgba),protection:protection?.slice()??null};
  },
  returnManualEdit(payload:ManualReturnPayload):Promise<ManualReturnResult>{
   let captured:ManualReturnPayload;
   try{
    returnable();if(saving)throw failure('BG_WORKSPACE_SAVING','正在保存，请稍后再返回。');if(gestureIntent)throw failure('BG_WORKSPACE_GESTURE_SAVE','请先结束滑轨调整再返回。');
    captured=structuredClone(payload);
    if(captured.path!=='protection'&&captured.path!=='baked')throw failure('BG_RETURN_PATH','返回方式无效。');
   }catch(cause){return Promise.reject(cause);}
   saving=true;emit();
   let outcome:ManualReturnResult|null=null;
   const work=enqueue(async()=>{
    await history.whenIdle();returnable();
    const current=history.getState();
    if(current.status!=='ready'||!current.rendered||!current.displayMatchesCurrent||current.rendered.rgbaSha256!==record.draftPixelHash)throw failure('BG_RETURN_NOT_SAVED','请先保存当前工作稿，再完成手工编辑。');
    if(captured.documentId!==record.documentId)throw failure('BG_RETURN_FOREIGN_DOCUMENT','返回件不属于当前背景工作稿；当前工作稿与返回件都已保留。');
    if(captured.expectedRevision!==record.revision)throw failure('BG_RETURN_STALE','返回件绑定的是旧版本；当前工作稿与返回件都已保留，请重新打开手工编辑。');
    const validated=await validateBackgroundDocument(current.document,history.resolver(),{purpose:'recompute'});
    const snapshot=validated.resources.snapshot(validated.document.sourceSnapshotId);
    assertReturnBinding(validated.document,snapshot,captured);
    if(captured.path==='baked'&&sameBytes(current.rendered.raster.rgba,captured.rgba))throw failure('BG_RETURN_NOT_BAKED','像素与已保存工作稿一致，只能返回保护范围。');
    if(captured.path==='protection'){
     const mask=await manualProtectionMaskRef(captured.sourceSnapshotId,snapshot.width,snapshot.height,captured.coverage);
     assertReturnRequirements('protection',returnRequirementFields(captured,{mask}));
     const document=applyManualProtectionReturn(validated.document,captured,mask);
     returnable();
     await history.edit('手工编辑返回保护范围',document,{resources:{blobs:[{ref:mask,bytes:new Uint8Array(captured.coverage)}],pngs:[],sources:[]}});
     outcome={path:'protection'};
     return;
    }
    const prepared=await prepareBakedBranchReturn({projectId:record.projectId,parent:validated.document,payload:captured,compute:runner.compute,expectedProjectRevision:projectRevision});    // The durable import already moved the project revision; a later queued save must not read a stale value.
    projectRevision=prepared.projectRevision;
    returnable();
    const branch=await commitBackgroundBakedReturn(record.documentId,prepared.storage,{operationId:'background-return:'+crypto.randomUUID(),
     expectedDocumentRevision:record.revision,expectedProjectRevision:prepared.projectRevision,parentWorkingVersionId:record.adoptedWorkingVersionId,
     branchDocumentId:prepared.branchDocumentId,newSnapshotId:prepared.newSnapshotId,newSourceKey:prepared.newSourceKey,newSourceImageId:prepared.newSourceImageId});
    record=branch.parent.document;projectRevision=branch.project.revision;
    if(branch.parentVersion&&!branch.idempotent)savedVersions++;
    outcome={path:'baked',documentId:prepared.branchDocumentId,imageId:prepared.newSourceImageId};
   },()=>returnable());
   return work.then(()=>{if(!outcome)throw failure('BG_RETURN_PATH','返回方式无效。');return outcome;}).finally(()=>{saving=false;emit();});
  },
  save(action:BackgroundSaveAction){
   try{editable();if(gestureIntent)throw failure('BG_WORKSPACE_GESTURE_SAVE','请先结束滑轨调整再保存。');if(!['draft','version','adopt'].includes(action))throw failure('BG_WORKSPACE_SAVE_ACTION','保存动作无效。');}catch(cause){return Promise.reject(cause);}
   saving=true;emit();
   const work=enqueue(async()=>{
    await history.whenIdle();active();const current=history.getState();
    if(current.status!=='ready'||!current.displayMatchesCurrent||!current.rendered?.pipeline)throw failure('BG_WORKSPACE_RESULT_STALE','当前结果尚未成功完成，请等待预览或修正错误后再保存。');
    const sig=signature(current.document);
    if(!retry||retry.signature!==sig||retry.options.action!==action||retry.options.expectedDocumentRevision!==record.revision||retry.options.expectedProjectRevision!==projectRevision){
     const validated=await validateBackgroundDocument(current.document,history.resolver(),{purpose:'recompute'});
     retry={signature:sig,input:{document:current.document,resources:await captureHistoryResources(validated,history.resolver()),pipeline:current.rendered.pipeline,generation:current.ticket.epoch},
      options:{action,operationId:'background-operation:'+crypto.randomUUID(),parentWorkingVersionId:record.adoptedWorkingVersionId,expectedDocumentRevision:record.revision,expectedProjectRevision:projectRevision}};
    }
    active();const committed=await commitBackgroundDocument(record.documentId,retry.input,retry.options);
    record=committed.document;projectRevision=committed.project.revision;savedSignature=sig;if(committed.workingVersion&&!committed.idempotent)savedVersions++;retry=null;
   });
   return work.finally(()=>{saving=false;emit();});
  },
  setInactive(value){inactive=value;if(value&&!disposed){lifecycle++;gestureBatch=[];if(gesture)history.cancelGesture();else if(pendingRepairWrites>0)history.refresh();gesture=null;gestureIntent=false;}emit();},
  dispose(){if(disposed)return;disposed=true;lifecycle++;history.dispose();runner.dispose();listeners.clear();gestureBatch=[];},
 };
 return session;
}
