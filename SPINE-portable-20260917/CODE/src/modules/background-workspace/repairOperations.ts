import type {ValidatedBackgroundDocument} from '../background-v2/documentValidation.ts';
import type {BackgroundDocumentV2,MaskRef,Scope} from '../background-v2/documentTypes.ts';
import type {HistoryResourceBundle} from '../background-v2/historyResources.ts';
import {DocumentResources,type DocumentResourceResolver} from '../background-v2/documentResources.ts';
import {applyRepairEdit,prepareRestoreStroke,prepareProtectionMask,type RepairEdit} from '../background-v2/repairCommands.ts';
import {prepareLocalRecoveries} from '../background-v2/localRecoveryCommands.ts';
import {hashBytes} from '../background-v2/snapshots.ts';
import {canonicalInput} from '../background-v2/planCompiler.ts';
import * as v from '../background-v2/validationPrimitives.ts';
import type {WorkspaceStrokeRequest,WorkspaceRecoveryRequest} from './repairContracts.ts';

export type WorkspacePreparedRepair={document:BackgroundDocumentV2;resources:HistoryResourceBundle};
export function preparedRepair(document:BackgroundDocumentV2,edit:RepairEdit,blobs:HistoryResourceBundle['blobs']=[]):WorkspacePreparedRepair {
 return {document:applyRepairEdit(document,edit),resources:{blobs,pngs:[],sources:[]}};
}

/** All mutable inputs are captured by the caller before they enter the session queue. */
export async function prepareWorkspaceStroke(validated:ValidatedBackgroundDocument,request:WorkspaceStrokeRequest):Promise<WorkspacePreparedRepair> {
 v.object(request,'workspace.stroke',['kind','points','brush'],['operation']);
 const kind=v.enumeration(request.kind,'workspace.stroke.kind',['restore','protect']);
 v.object(request.brush,'workspace.stroke.brush',['sourceSnapshotId','radius','hardness','opacity']);
 if(kind==='restore'&&request.operation!==undefined)v.invalid('BG_WORKSPACE_PROTECTION_OPERATION','workspace.stroke.operation');
 const {sourceSnapshotId,radius,hardness,opacity}=request.brush;
 const result=kind==='restore'
  ?await prepareRestoreStroke(validated,{id:'restore:'+crypto.randomUUID(),points:request.points,sourceSnapshotId,radius,hardness,opacity})
  :await prepareProtectionMask(validated,{sourceSnapshotId,operation:request.operation??'add',selection:{kind:'brush',points:request.points,radius,hardness,opacity}});
 return preparedRepair(validated.document,result.edit,[result.mask]);
}

/** Preserve the old effective scope when editing a group; never replace it with the entire image. */
export async function prepareWorkspaceRecovery(validated:ValidatedBackgroundDocument,request:WorkspaceRecoveryRequest,resolver:DocumentResourceResolver):Promise<WorkspacePreparedRepair> {
 v.object(request,'workspace.recovery',['assignments','strengthPct','boundaryRadius'],['scope','replaceUndoGroupId','replaceRecoveryId']);
 const document=validated.document,groupId=request.replaceUndoGroupId;
 if(request.replaceRecoveryId!==undefined){
  v.text(request.replaceRecoveryId,'workspace.recovery.replaceRecoveryId');
  if(groupId!==undefined)v.invalid('BG_RECOVERY_EDIT_TARGET','workspace.recovery');
  const index=document.repairs.localRecoveries.findIndex(row=>row.id===request.replaceRecoveryId),old=document.repairs.localRecoveries[index];
  if(!old)v.invalid('BG_RECOVERY_ROW_MISSING','workspace.recovery.replaceRecoveryId');
  v.array(request.assignments,'workspace.recovery.assignments',1);
  if(request.scope===undefined&&request.assignments.some(item=>!old.restoreStrokeIds.includes(item.restoreStrokeId)))v.invalid('BG_RECOVERY_SCOPE_REQUIRED','workspace.recovery.scope');
  const scratch=structuredClone(document);scratch.repairs.localRecoveries.splice(index,1);
  const replacement=await prepareWorkspaceRecovery({...validated,document:scratch},{assignments:request.assignments,strengthPct:request.strengthPct,boundaryRadius:request.boundaryRadius,scope:request.scope??old.scope},resolver);
  const rows=replacement.document.repairs.localRecoveries.slice(scratch.repairs.localRecoveries.length).map((row,i)=>({...row,id:i===0?old.id:row.id,undoGroupId:old.undoGroupId,enabled:old.enabled}));
  // An untouched form must retain the complete original record and add no history node.
  const oldAssignments=old.restoreStrokeIds.map(restoreStrokeId=>({restoreStrokeId,matteBindingId:old.matteBindingId,backgroundRgb:old.backgroundRgb}));
  if(request.scope===undefined&&request.strengthPct===old.strengthPct&&request.boundaryRadius===old.boundaryRadius&&canonicalInput(request.assignments)===canonicalInput(oldAssignments))return {document:structuredClone(document),resources:{blobs:[],pngs:[],sources:[]}};
  const next=structuredClone(document);next.repairs.localRecoveries.splice(index,1,...rows);next.result=null;
  return {document:next,resources:replacement.resources};
 }
 if(groupId!==undefined)v.text(groupId,'workspace.recovery.replaceUndoGroupId');
 const previous=groupId===undefined?[]:document.repairs.localRecoveries.filter(row=>row.undoGroupId===groupId);
 if(groupId!==undefined&&!previous.length)v.invalid('BG_RECOVERY_GROUP_MISSING','workspace.recovery.replaceUndoGroupId');
 if(request.scope===undefined&&previous.length){
  const seen=new Set<string>();
  v.array(request.assignments,'workspace.recovery.assignments',1);
  for(const assignment of request.assignments){
   v.object(assignment,'workspace.recovery.assignment',['restoreStrokeId','matteBindingId','backgroundRgb']);
   v.text(assignment.restoreStrokeId,'workspace.recovery.assignment.restoreStrokeId');
   if(seen.has(assignment.restoreStrokeId))v.invalid('BG_DUPLICATE_ID','workspace.recovery.assignment.restoreStrokeId');seen.add(assignment.restoreStrokeId);
   if(!previous.some(row=>row.restoreStrokeIds.includes(assignment.restoreStrokeId)))v.invalid('BG_RECOVERY_SCOPE_REQUIRED','workspace.recovery.scope');
  }
  const indices=document.repairs.localRecoveries.flatMap((row,index)=>row.undoGroupId===groupId?[index]:[]);
  if(indices.at(-1)!-indices[0]!+1!==indices.length)v.invalid('BG_RECOVERY_GROUP_NONCONTIGUOUS','workspace.recovery.replaceUndoGroupId');
  const scratch=structuredClone(document);scratch.repairs.localRecoveries=scratch.repairs.localRecoveries.filter(row=>row.undoGroupId!==groupId);
  const replacements:BackgroundDocumentV2['repairs']['localRecoveries']=[],blobs:HistoryResourceBundle['blobs']=[];
  // Saved rows may have different weighted scopes under the same matte binding.
  // Keep each scope separate; a union could enlarge another row's RGB correction.
  for(const [index,old]of previous.entries()){
   const assignments=request.assignments.filter(item=>old.restoreStrokeIds.includes(item.restoreStrokeId));if(!assignments.length)continue;
   const id='recovery:'+crypto.randomUUID()+':'+index;
   const result=await prepareLocalRecoveries({...validated,document:scratch},{idPrefix:id,undoGroupId:id,assignments,scope:old.scope,strengthPct:request.strengthPct,boundaryRadius:request.boundaryRadius});
   replacements.push(...result.edit.after.localRecoveries.filter(row=>row.undoGroupId===id).map(row=>({...row,undoGroupId:groupId!,enabled:old.enabled})));blobs.push(...result.masks);
  }
  const next=structuredClone(document);next.repairs.localRecoveries.splice(indices[0]!,indices.length,...replacements);next.result=null;
  return {document:next,resources:{blobs,pngs:[],sources:[]}};
 }
 let scope:Scope={kind:'whole-image',snapshotId:document.sourceSnapshotId},accepted=validated;
 const withCoverage=async(coverage:Uint8Array)=>{
  const source=validated.resources.snapshot(document.sourceSnapshotId),sha256=await hashBytes(coverage);
  const ref:MaskRef={blobId:'bg-workspace-group-scope-'+sha256.slice(7),sha256,byteLength:coverage.length,format:'u8-coverage',width:source.width,height:source.height,snapshotId:document.sourceSnapshotId};
  accepted={...validated,resources:new DocumentResources(document.snapshots,{...resolver,readBlob:id=>id===ref.blobId?coverage:resolver.readBlob(id)})};
  scope={kind:'mask',mask:ref};
 };
 if(request.scope==='selected-strokes'||request.scope===undefined&&!previous.length){
  const source=validated.resources.snapshot(document.sourceSnapshotId),coverage=new Uint8Array(source.width*source.height);
  v.array(request.assignments,'workspace.recovery.assignments',1);
  for(const assignment of request.assignments){
   v.object(assignment,'workspace.recovery.assignment',['restoreStrokeId','matteBindingId','backgroundRgb']);
   const stroke=document.repairs.restoreStrokes.find(row=>row.id===assignment.restoreStrokeId);
   if(!stroke)v.invalid('BG_RECOVERY_STROKE_MISSING','workspace.recovery.assignments');
   const bytes=await validated.resources.mask(stroke.coverage,'workspace.recovery.strokeScope',stroke.sourceSnapshotId);
   // Brush opacity belongs to composition, not to the independent RGB correction weight.
   for(let p=0;p<coverage.length;p++)if(bytes[p])coverage[p]=255;
  }
  await withCoverage(coverage);
 }else if(request.scope!==undefined)scope=request.scope;
 const id='recovery:'+crypto.randomUUID();
 const result=await prepareLocalRecoveries(accepted,{idPrefix:id,undoGroupId:groupId??id,assignments:request.assignments,scope,strengthPct:request.strengthPct,boundaryRadius:request.boundaryRadius,replaceGroup:groupId!==undefined});
 return preparedRepair(document,result.edit,result.masks);
}

const explanations:Record<string,string>={
 BG_PROTECTION_BINDING_CONFLICT:'现有保护范围与当前画笔来源不同。请选择原保护来源，或使用“替换保护”重新建立范围。',
 BG_MATTE_BINDING_MISSING:'所选恢复笔迹缺少可信透明度依据，恢复结果已保留。点选底色不能替代透明度依据。',
 BG_RECOVERY_MIXED_SOURCES:'透明度依据与恢复笔迹的来源不匹配，请为每条笔迹选择对应来源的依据。',
 BG_RECOVERY_STROKE_MISSING:'所选恢复笔迹已不存在，请重新选择笔迹。',
 BG_STROKE_MISSING:'这条恢复笔迹已不存在，请重新选择。',
 BG_RECOVERY_GROUP_MISSING:'这组净化操作已不存在，请重新选择。',
 BG_RECOVERY_ROW_MISSING:'这条净化操作已不存在，请重新选择。',
 BG_RECOVERY_EDIT_TARGET:'一次只能修改一条净化操作或一个净化组，请重新选择。',
 BG_RECOVERY_SCOPE_REQUIRED:'新增笔迹没有原净化范围，请明确选择“所选笔迹范围”或现有保护范围。',
 BG_HISTORY_BUDGET_EXCEEDED:'本次修补超过 32 MiB 像素历史预算，操作未提交，已有历史已保留。',
 BG_NUMBER_RANGE:'参数超出允许范围，请检查半径、硬度、力度或坐标。',
 BG_NUMBER_STEP:'参数不符合允许步长，请使用控件规定的步长。',
 BG_DUPLICATE_ID:'恢复笔迹不能重复选择，请检查所选列表。',
};
export function explainRepairFailure(cause:unknown):unknown {
 const code=cause&&typeof cause==='object'&&'code'in cause?String(cause.code):'';
 return explanations[code]?Object.assign(new Error(explanations[code]),{code}):cause;
}
