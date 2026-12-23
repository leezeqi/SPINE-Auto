import type {BackgroundDocumentV2,PointClear,Scope} from './documentTypes.ts';
import type {PixelPoint,RGB} from '../cutout-processing/types.ts';
import type {ValidatedBackgroundDocument} from './documentValidation.ts';
import {validateScopeShape} from './documentResources.ts';
import {canonicalInput} from './planCompiler.ts';
import * as v from './validationPrimitives.ts';

export type SeedListEdit={kind:'seed-list-edit-v2';before:PointClear[];after:PointClear[]};
export type AddPointClearRequest={id:string;point:PixelPoint;sourceSnapshotId?:string;scope?:Scope;tolerancePct?:number};

/** Reversible seed-list command. B13 stores this as one item in its unified history. */
export async function addPointClear(validated:ValidatedBackgroundDocument,request:AddPointClearRequest):Promise<SeedListEdit>{
 const doc=structuredClone(validated.document),captured=structuredClone(request),before=captureSeeds(doc.repairs.seeds);
 const fields=v.object(captured,'seed.add',['id','point'],['sourceSnapshotId','scope','tolerancePct']);
 const id=v.text(fields.id,'seed.add.id');
 if(before.length>=5)v.invalid('BG_SEED_LIMIT','seed.add');
 if(before.some(s=>s.id===id))v.invalid('BG_DUPLICATE_ID','seed.add.id');
 const sourceSnapshotId=fields.sourceSnapshotId===undefined?(doc.models.foreground.enabled||doc.models.preSmoothing.enabled?doc.baseSnapshotId:doc.sourceSnapshotId):v.text(fields.sourceSnapshotId,'seed.add.sourceSnapshotId');
 const resources=validated.resources,metadata=resources.snapshot(sourceSnapshotId,'seed.add.sourceSnapshotId');
 resources.assertSameFrame([doc.sourceSnapshotId,sourceSnapshotId],'seed.add.sourceSnapshotId');
 const point=readPoint(fields.point,metadata.width,metadata.height,'seed.add.point');
 const tolerancePct=v.integer(fields.tolerancePct??doc.repairs.seedTolerancePct,'seed.add.tolerancePct',0,100);
 const scope=fields.scope===undefined?{kind:'whole-image' as const,snapshotId:sourceSnapshotId}:structuredClone(fields.scope) as Scope;
 validateScopeShape(scope,'seed.add.scope');
 const [source]=await Promise.all([resources.raster(sourceSnapshotId,'seed.add.source'),resources.scope(scope,'seed.add.scope',sourceSnapshotId)]);
 const offset=(point.y*source.width+point.x)*4,sampledRgb:RGB=[source.rgba[offset]!,source.rgba[offset+1]!,source.rgba[offset+2]!];
 const seed:PointClear={id,sourceSnapshotId,point,sampledRgb,tolerancePct,scope,implementation:'seed-clear-v2',enabled:true};
 return {kind:'seed-list-edit-v2',before,after:[...structuredClone(before),seed]};
}

export function changePointClear(seeds:PointClear[],id:string,changes:{tolerancePct?:number;enabled?:boolean}):SeedListEdit{
 const before=captureSeeds(seeds),fields=v.object(changes,'seed.change',[],['tolerancePct','enabled']),at=before.findIndex(seed=>seed.id===id);
 if(at<0)v.invalid('BG_SEED_MISSING','seed.change.id');
 const after=structuredClone(before),target=after[at]!;
 if('tolerancePct'in fields)target.tolerancePct=v.integer(fields.tolerancePct,'seed.change.tolerancePct',0,100);
 if('enabled'in fields)target.enabled=v.bool(fields.enabled,'seed.change.enabled');
 return {kind:'seed-list-edit-v2',before,after};
}
export function removePointClear(seeds:PointClear[],id:string):SeedListEdit{
 const before=captureSeeds(seeds);if(!before.some(seed=>seed.id===id))v.invalid('BG_SEED_MISSING','seed.remove.id');
 return {kind:'seed-list-edit-v2',before,after:structuredClone(before.filter(seed=>seed.id!==id))};
}
export function applySeedListEdit(doc:BackgroundDocumentV2,edit:SeedListEdit,direction:'redo'|'undo'='redo'):BackgroundDocumentV2{
 const fields=v.object(edit,'seed.edit',['kind','before','after']);v.enumeration(fields.kind,'seed.edit.kind',['seed-list-edit-v2']);
 v.enumeration(direction,'seed.edit.direction',['redo','undo']);
 const before=captureSeeds(edit.before),after=captureSeeds(edit.after),expected=direction==='redo'?before:after,next=direction==='redo'?after:before;
 if(canonicalInput(captureSeeds(doc.repairs.seeds))!==canonicalInput(expected))v.invalid('BG_SEED_EDIT_CONFLICT','seed.edit');
 const output=structuredClone(doc);output.repairs.seeds=structuredClone(next);output.result=null;return output;
}
function captureSeeds(value:PointClear[]):PointClear[]{
 const rows=v.array(value,'seed.list',0,5),ids=new Set<string>();
 for(const [i,row] of rows.entries()){
  const path=`seed.list[${i}]`,s=v.object(row,path,['id','sourceSnapshotId','point','sampledRgb','tolerancePct','scope','implementation','enabled']);
  const id=v.text(s.id,path+'.id');if(ids.has(id))v.invalid('BG_DUPLICATE_ID',path+'.id');ids.add(id);
  v.text(s.sourceSnapshotId,path+'.sourceSnapshotId');readPoint(s.point,16_000_000,16_000_000,path+'.point');v.rgb(s.sampledRgb,path+'.sampledRgb');
  v.integer(s.tolerancePct,path+'.tolerancePct',0,100);validateScopeShape(s.scope,path+'.scope');v.enumeration(s.implementation,path+'.implementation',['seed-clear-v2']);v.bool(s.enabled,path+'.enabled');
 }
 return structuredClone(value);
}
function readPoint(value:unknown,width:number,height:number,path:string):PixelPoint{
 const point=v.object(value,path,['x','y']);return {x:v.integer(point.x,path+'.x',0,width-1),y:v.integer(point.y,path+'.y',0,height-1)};
}
