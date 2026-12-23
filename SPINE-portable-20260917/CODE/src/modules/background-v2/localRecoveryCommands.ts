import type {RGB} from '../cutout-processing/types.ts';
import type {BackgroundDocumentV2,LocalRecovery,MaskRef,Scope} from './documentTypes.ts';
import type {ValidatedBackgroundDocument} from './documentValidation.ts';
import type {RepairEdit} from './repairCommands.ts';
import {validateScopeShape} from './documentResources.ts';
import {canonicalInput,inputHash} from './planCompiler.ts';
import {hashBytes} from './snapshots.ts';
import * as v from './validationPrimitives.ts';

type Assignment={restoreStrokeId:string;matteBindingId:string;backgroundRgb:RGB};
export type LocalRecoveryRequest={idPrefix:string;undoGroupId:string;assignments:Assignment[];scope:Scope;strengthPct:number;boundaryRadius:number;replaceGroup?:boolean};
export type PreparedLocalRecoveryEdit={edit:RepairEdit;masks:Array<{ref:MaskRef;bytes:Uint8Array}>;groups:Array<{id:string;restoreStrokeIds:string[];matteBindingId:string;requestedPixels:number;effectiveScopePixels:number;trustClippedPixels:number}>};
const state=(doc:BackgroundDocumentV2)=>structuredClone({restoreStrokes:doc.repairs.restoreStrokes,localRecoveries:doc.repairs.localRecoveries,protection:doc.repairs.protection});
const edit=(doc:BackgroundDocumentV2,after:RepairEdit['after']):RepairEdit=>({kind:'repair-edit-v2',documentId:doc.documentId,sourceSnapshotId:doc.sourceSnapshotId,before:state(doc),after:structuredClone(after)});
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','localRecovery.command');};

/** Explicit per-stroke bindings prevent a mixed source selection from guessing its matte. */
export async function prepareLocalRecoveries(validated:ValidatedBackgroundDocument,request:LocalRecoveryRequest,signal?:AbortSignal):Promise<PreparedLocalRecoveryEdit>{
 const doc=structuredClone(validated.document),captured=structuredClone(request),fields=v.object(captured,'localRecovery.request',['idPrefix','undoGroupId','assignments','scope','strengthPct','boundaryRadius'],['replaceGroup']);
 const idPrefix=v.text(fields.idPrefix,'localRecovery.idPrefix'),undoGroupId=v.text(fields.undoGroupId,'localRecovery.undoGroupId'),strengthPct=v.integer(fields.strengthPct,'localRecovery.strengthPct',0,100),boundaryRadius=v.integer(fields.boundaryRadius,'localRecovery.boundaryRadius',1,16);
 const replaceGroup=fields.replaceGroup===undefined?false:v.bool(fields.replaceGroup,'localRecovery.replaceGroup');validateScopeShape(fields.scope,'localRecovery.scope');
 const resources=validated.resources,assignments=v.array(fields.assignments,'localRecovery.assignments',1),selected=new Set<string>(),groups=new Map<string,{binding:BackgroundDocumentV2['matteBindings'][number];backgroundRgb:RGB;strokeIds:string[]}>();
 for(const [index,value] of assignments.entries()){
  const path='localRecovery.assignments.'+index,a=v.object(value,path,['restoreStrokeId','matteBindingId','backgroundRgb']),strokeId=v.text(a.restoreStrokeId,path+'.restoreStrokeId'),bindingId=v.text(a.matteBindingId,path+'.matteBindingId'),backgroundRgb=v.rgb(a.backgroundRgb,path+'.backgroundRgb') as RGB;
  if(selected.has(strokeId))v.invalid('BG_DUPLICATE_ID',path+'.restoreStrokeId');selected.add(strokeId);
  const stroke=doc.repairs.restoreStrokes.find(s=>s.id===strokeId);if(!stroke)v.invalid('BG_RECOVERY_STROKE_MISSING',path);
  const binding=doc.matteBindings.find(b=>b.bindingId===bindingId);if(!binding)v.invalid('BG_MATTE_BINDING_MISSING',path);
  if(binding.compositeSnapshotId!==stroke.sourceSnapshotId)v.invalid('BG_RECOVERY_MIXED_SOURCES',path);
  resources.assertSameFrame([doc.sourceSnapshotId,binding.compositeSnapshotId,binding.alphaSnapshotId],path);
  const composite=resources.snapshot(binding.compositeSnapshotId),alpha=resources.snapshot(binding.alphaSnapshotId);
  if(binding.coordinateFrameId!==composite.coordinateFrameId||binding.colorSpace!=='linear-srgb')v.invalid('BG_LOCAL_RECOVERY_BINDING',path);
  if(alpha.alphaSemantics!=='authored')v.invalid('BG_MATTE_ALPHA_SEMANTICS',path);
  if(binding.origin==='known-composite'&&composite.rgbSemantics!=='composited-known-background')v.invalid('BG_MATTE_COMPOSITE_PROVENANCE',path);
  const key=canonicalInput({binding,backgroundRgb});let group=groups.get(key);if(!group){group={binding:structuredClone(binding),backgroundRgb,strokeIds:[]};groups.set(key,group);}group.strokeIds.push(strokeId);
 }
 const prior=doc.repairs.localRecoveries,oldIndices=prior.flatMap((row,index)=>row.undoGroupId===undoGroupId?[index]:[]);
 if(replaceGroup&&oldIndices.length===0)v.invalid('BG_RECOVERY_GROUP_MISSING','localRecovery.undoGroupId');
 if(!replaceGroup&&oldIndices.length>0)v.invalid('BG_DUPLICATE_ID','localRecovery.undoGroupId');
 if(replaceGroup&&oldIndices.at(-1)!-oldIndices[0]!+1!==oldIndices.length)v.invalid('BG_RECOVERY_GROUP_NONCONTIGUOUS','localRecovery.undoGroupId');
 const next=replaceGroup?prior.filter(row=>row.undoGroupId!==undoGroupId):structuredClone(prior),existing=new Set(next.map(row=>row.id));
 const rows:LocalRecovery[]=[],masks:PreparedLocalRecoveryEdit['masks']=[],summaries:PreparedLocalRecoveryEdit['groups']=[];
 for(const [index,group] of [...groups.values()].entries()){
  abort(signal);const id=idPrefix+'/'+index;if(existing.has(id))v.invalid('BG_DUPLICATE_ID','localRecovery.id');existing.add(id);
  const sourceId=group.binding.compositeSnapshotId,metadata=resources.snapshot(sourceId),requested=await resources.scope(captured.scope,'localRecovery.request.scope',sourceId);abort(signal);
  const trusted=await resources.scope(group.binding.scope,'localRecovery.binding.scope',sourceId);abort(signal);
  const bytes=new Uint8Array(requested.coverage.length);let requestedPixels=0,effectiveScopePixels=0,trustClippedPixels=0;
  for(let p=0;p<bytes.length;p++){if((p&65535)===0)abort(signal);bytes[p]=Math.min(requested.coverage[p]!,trusted.coverage[p]!);if(requested.coverage[p])requestedPixels++;if(bytes[p])effectiveScopePixels++;if(bytes[p]!<requested.coverage[p]!)trustClippedPixels++;}
  const sha256=await hashBytes(bytes),stamp=await inputHash({id,undoGroupId,binding:group.binding,sha256,sourceHash:metadata.rgba.sha256});abort(signal);
  const ref:MaskRef={blobId:'bg-local-scope-'+stamp.slice(7),sha256,byteLength:bytes.length,format:'u8-coverage',width:metadata.width,height:metadata.height,snapshotId:sourceId};masks.push({ref:structuredClone(ref),bytes});
  rows.push({id,undoGroupId,restoreStrokeIds:[...group.strokeIds],enabled:true,scope:{kind:'mask',mask:ref},matteBindingId:group.binding.bindingId,compositeSnapshotId:sourceId,alphaSnapshotId:group.binding.alphaSnapshotId,backgroundRgb:[...group.backgroundRgb],colorSpace:'linear-srgb',strengthPct,boundaryRadius,alphaFloor:26,implementation:'restore-unmix-v2'});
  summaries.push({id,restoreStrokeIds:[...group.strokeIds],matteBindingId:group.binding.bindingId,requestedPixels,effectiveScopePixels,trustClippedPixels});
 }
 if(replaceGroup)next.splice(oldIndices[0]!,0,...rows);else next.push(...rows);
 const after=state(doc);after.localRecoveries=next;return {edit:edit(doc,after),masks,groups:summaries};
}

export function setLocalRecoveryGroupEnabled(doc:BackgroundDocumentV2,undoGroupId:string,enabled:boolean):RepairEdit{
 v.bool(enabled,'localRecovery.enabled');const after=state(doc),members=after.localRecoveries.filter(r=>r.undoGroupId===undoGroupId);if(!members.length)v.invalid('BG_RECOVERY_GROUP_MISSING','localRecovery.undoGroupId');for(const row of members)row.enabled=enabled;return edit(doc,after);
}
export function removeLocalRecoveryGroup(doc:BackgroundDocumentV2,undoGroupId:string):RepairEdit{
 const after=state(doc);if(!after.localRecoveries.some(r=>r.undoGroupId===undoGroupId))v.invalid('BG_RECOVERY_GROUP_MISSING','localRecovery.undoGroupId');after.localRecoveries=after.localRecoveries.filter(r=>r.undoGroupId!==undoGroupId);return edit(doc,after);
}
export function removeRestoreStrokeAndDependencies(doc:BackgroundDocumentV2,strokeId:string):RepairEdit{
 const after=state(doc);if(!after.restoreStrokes.some(s=>s.id===strokeId))v.invalid('BG_STROKE_MISSING','localRecovery.strokeId');
 after.restoreStrokes=after.restoreStrokes.filter(s=>s.id!==strokeId);after.localRecoveries=after.localRecoveries.map(r=>({...r,restoreStrokeIds:r.restoreStrokeIds.filter(id=>id!==strokeId)})).filter(r=>r.restoreStrokeIds.length>0);return edit(doc,after);
}
