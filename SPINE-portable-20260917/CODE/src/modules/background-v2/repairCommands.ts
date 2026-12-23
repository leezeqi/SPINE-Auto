import type {PixelPoint} from '../cutout-processing/types.ts';
import type {BackgroundDocumentV2,MaskRef,RestoreStroke,Scope} from './documentTypes.ts';
import type {ValidatedBackgroundDocument} from './documentValidation.ts';
import {validateScopeShape} from './documentResources.ts';
import {buildBrushCoverage,BRUSH_COVERAGE_VERSION} from './brushCoverage.ts';
import {canonicalInput,inputHash} from './planCompiler.ts';
import {hashBytes} from './snapshots.ts';
import * as v from './validationPrimitives.ts';

type RepairState=Pick<BackgroundDocumentV2['repairs'],'restoreStrokes'|'localRecoveries'|'protection'>;
export type RepairEdit={kind:'repair-edit-v2';documentId:string;sourceSnapshotId:string;before:RepairState;after:RepairState};
export type PreparedRepairEdit={edit:RepairEdit;mask:{ref:MaskRef;bytes:Uint8Array}};
export type NewRestoreStroke={id:string;points:PixelPoint[];sourceSnapshotId?:string;radius?:number;hardness?:number;opacity?:number;scope?:Scope;brushVersion?:string};
export type ProtectionSelection={kind:'brush';points:PixelPoint[];radius?:number;hardness?:number;opacity?:number}|Scope;
const state=(doc:BackgroundDocumentV2):RepairState=>structuredClone({restoreStrokes:doc.repairs.restoreStrokes,localRecoveries:doc.repairs.localRecoveries,protection:doc.repairs.protection});
const command=(doc:BackgroundDocumentV2,after:RepairState):RepairEdit=>({kind:'repair-edit-v2',documentId:doc.documentId,sourceSnapshotId:doc.sourceSnapshotId,before:state(doc),after:structuredClone(after)});
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','repair.command');};

async function maskArtifact(sourceSnapshotId:string,width:number,height:number,bytes:Uint8Array,identity:unknown):Promise<PreparedRepairEdit['mask']>{
 const captured=bytes.slice(),sha256=await hashBytes(captured),stamp=await inputHash({sourceSnapshotId,width,height,sha256,identity});
 return {ref:{blobId:'bg-repair-mask-'+stamp.slice(7),sha256,byteLength:captured.length,format:'u8-coverage',width,height,snapshotId:sourceSnapshotId},bytes:captured};
}

/** The returned mask must be stored together with the edit; B14 owns the transaction. */
export async function prepareRestoreStroke(validated:ValidatedBackgroundDocument,request:NewRestoreStroke,signal?:AbortSignal):Promise<PreparedRepairEdit>{
 const doc=structuredClone(validated.document),captured=structuredClone(request),fields=v.object(captured,'repair.stroke',['id','points'],['sourceSnapshotId','radius','hardness','opacity','scope','brushVersion']);
 const id=v.text(fields.id,'repair.stroke.id');if(doc.repairs.restoreStrokes.some(s=>s.id===id))v.invalid('BG_DUPLICATE_ID','repair.stroke.id');
 const version=fields.brushVersion??BRUSH_COVERAGE_VERSION;if(version!==BRUSH_COVERAGE_VERSION)v.invalid('BG_BRUSH_VERSION_UNAVAILABLE','repair.stroke.brushVersion');
 const sourceSnapshotId=v.text(fields.sourceSnapshotId??doc.repairs.brush.sourceSnapshotId,'repair.stroke.sourceSnapshotId'),resources=validated.resources;
 resources.assertSameFrame([doc.sourceSnapshotId,sourceSnapshotId],'repair.stroke.sourceSnapshotId');const metadata=resources.snapshot(sourceSnapshotId);
 const scope=structuredClone(fields.scope??{kind:'whole-image',snapshotId:sourceSnapshotId}) as Scope;validateScopeShape(scope,'repair.stroke.scope');
 const radius=fields.radius??doc.repairs.brush.radius,hardness=fields.hardness??doc.repairs.brush.hardness,opacity=fields.opacity??doc.repairs.brush.opacity;
 abort(signal);const resolved=await resources.scope(scope,'repair.stroke.scope',sourceSnapshotId);abort(signal);
 const coverage=buildBrushCoverage(metadata.width,metadata.height,{points:captured.points,radius:radius as number,hardness:hardness as number,opacity:opacity as number},resolved.coverage,signal);
 const mask=await maskArtifact(sourceSnapshotId,metadata.width,metadata.height,coverage,{id,points:captured.points,radius,hardness,opacity,scope,version,sourceHash:metadata.rgba.sha256});abort(signal);
 const stroke:RestoreStroke={id,sourceSnapshotId,points:structuredClone(captured.points),radius:radius as number,hardness:hardness as number,opacity:opacity as number,scope,coverage:structuredClone(mask.ref),brushVersion:version,enabled:true};
 const after=state(doc);after.restoreStrokes.push(stroke);return {edit:command(doc,after),mask};
}

/** Scope import or a continuous brush creates a source-bound, weighted protection mask. */
export async function prepareProtectionMask(validated:ValidatedBackgroundDocument,request:{selection:ProtectionSelection;sourceSnapshotId?:string;operation:'replace'|'add'|'subtract'|'intersect'},signal?:AbortSignal):Promise<PreparedRepairEdit>{
 const doc=structuredClone(validated.document),captured=structuredClone(request),fields=v.object(captured,'repair.protection',['selection','operation'],['sourceSnapshotId']);
 const operation=v.enumeration(fields.operation,'repair.protection.operation',['replace','add','subtract','intersect']),sourceSnapshotId=v.text(fields.sourceSnapshotId??doc.repairs.brush.sourceSnapshotId,'repair.protection.sourceSnapshotId'),resources=validated.resources;
 resources.assertSameFrame([doc.sourceSnapshotId,sourceSnapshotId],'repair.protection.sourceSnapshotId');const metadata=resources.snapshot(sourceSnapshotId),selection=captured.selection;
 const old=doc.repairs.protection;if(old&&operation!=='replace'&&old.sourceSnapshotId!==sourceSnapshotId)v.invalid('BG_PROTECTION_BINDING_CONFLICT','repair.protection.sourceSnapshotId');
 let next:Uint8Array;abort(signal);
 if(selection?.kind==='brush'){
  v.object(selection,'repair.protection.selection',['kind','points'],['radius','hardness','opacity']);
  next=buildBrushCoverage(metadata.width,metadata.height,{points:selection.points,radius:selection.radius??doc.repairs.brush.radius,hardness:selection.hardness??doc.repairs.brush.hardness,opacity:selection.opacity??doc.repairs.brush.opacity},undefined,signal);
 }else{validateScopeShape(selection,'repair.protection.selection');next=(await resources.scope(selection,'repair.protection.selection',sourceSnapshotId)).coverage;}
 abort(signal);
 if(operation!=='replace'){
  const previous=old?await resources.mask(old.mask,'repair.protection.previous',sourceSnapshotId):new Uint8Array(next.length);abort(signal);
  for(let p=0;p<next.length;p++){if((p&65535)===0)abort(signal);next[p]=operation==='add'?Math.max(previous[p]!,next[p]!):operation==='subtract'?Math.max(0,previous[p]!-next[p]!):Math.min(previous[p]!,next[p]!);}
 }
 const mask=await maskArtifact(sourceSnapshotId,metadata.width,metadata.height,next,{operation,selection,sourceHash:metadata.rgba.sha256});abort(signal);
 const after=state(doc);after.protection={mask:structuredClone(mask.ref),sourceSnapshotId};return {edit:command(doc,after),mask};
}

export function clearProtection(doc:BackgroundDocumentV2):RepairEdit{const after=state(doc);after.protection=null;return command(doc,after);}
export function setRestoreStrokeEnabled(doc:BackgroundDocumentV2,id:string,enabled:boolean):RepairEdit{
 v.bool(enabled,'repair.stroke.enabled');const after=state(doc),stroke=after.restoreStrokes.find(s=>s.id===id);if(!stroke)v.invalid('BG_STROKE_MISSING','repair.stroke.id');stroke.enabled=enabled;return command(doc,after);
}
/** B13 will retain these guarded before/after commands in the shared undo history. */
export function applyRepairEdit(doc:BackgroundDocumentV2,edit:RepairEdit,direction:'undo'|'redo'='redo'):BackgroundDocumentV2{
 const captured=structuredClone(edit);v.object(captured,'repair.edit',['kind','documentId','sourceSnapshotId','before','after']);v.enumeration(captured.kind,'repair.edit.kind',['repair-edit-v2']);v.enumeration(direction,'repair.edit.direction',['undo','redo']);
 for(const value of [captured.before,captured.after]){v.object(value,'repair.edit.state',['restoreStrokes','localRecoveries','protection']);v.array(value.restoreStrokes,'repair.edit.strokes');v.array(value.localRecoveries,'repair.edit.recoveries');}
 const expected=direction==='redo'?captured.before:captured.after,next=direction==='redo'?captured.after:captured.before;
 if(doc.documentId!==captured.documentId||doc.sourceSnapshotId!==captured.sourceSnapshotId||canonicalInput(state(doc))!==canonicalInput(expected))v.invalid('BG_REPAIR_EDIT_CONFLICT','repair.edit');
 const result=structuredClone(doc);Object.assign(result.repairs,structuredClone(next));result.result=null;return result;
}
