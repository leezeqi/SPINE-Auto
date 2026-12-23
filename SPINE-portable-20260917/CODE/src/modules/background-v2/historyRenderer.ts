import type {BackgroundDocumentV2} from './documentTypes.ts';
import type {DocumentResourceResolver} from './documentResources.ts';
import type {PreparedPipelineInput,PipelineResult} from './pipelineTypes.ts';
import type {Raster} from '../cutout-processing/types.ts';
import {validateBackgroundDocument} from './documentValidation.ts';
import {compileBackgroundPlan,preparePipelineInput} from './planCompiler.ts';
import {runBackgroundPipeline,PipelineCache} from './pipelineExecutor.ts';
import {hashRgba} from './snapshots.ts';
import * as v from './validationPrimitives.ts';

export type HistoryVersionState={workingVersionId:string|null;parentVersionId:string|null;mode:'editing'|'viewing'};
export type HistoryRendered={raster:Raster;rgbaSha256:string;inputKey:string;sourceSnapshotId:string;baseSnapshotId:string;unavailableImplementations:string[];pipeline:PipelineResult|null};
export type HistoryCompute=(input:PreparedPipelineInput,signal:AbortSignal)=>Promise<PipelineResult>;
export function validateHistoryVersion(value:HistoryVersionState):void{
 const p=v.object(value,'history.version',['workingVersionId','parentVersionId','mode']);
 for(const key of ['workingVersionId','parentVersionId'])if(p[key]!==null)v.text(p[key],'history.version.'+key);
 v.enumeration(p.mode,'history.version.mode',['editing','viewing']);
}
export function createHistoryRenderer(compute?:HistoryCompute){
 const cache=new PipelineCache();
 return async(document:BackgroundDocumentV2,version:HistoryVersionState,resolver:DocumentResourceResolver,signal:AbortSignal):Promise<HistoryRendered>=>{
  const abort=()=>{if(signal.aborted)v.invalid('BG_PIPELINE_ABORTED','history.render');};abort();
  const doc=structuredClone(document);validateHistoryVersion(version);
  if(version.mode==='editing')doc.result=null;
  const accepted=await validateBackgroundDocument(doc,resolver,{purpose:version.mode==='viewing'?'view':'recompute'});abort();
  if(version.mode==='viewing'){
   if(!doc.result)v.invalid('BG_HISTORY_SAVED_RESULT_REQUIRED','history.result');
   const bytes=await accepted.resources.blob(doc.result.rgba,'history.result');abort();
   return {raster:{width:doc.result.width,height:doc.result.height,rgba:new Uint8ClampedArray(bytes)},rgbaSha256:doc.result.rgba.sha256,inputKey:doc.result.inputKey,sourceSnapshotId:doc.sourceSnapshotId,baseSnapshotId:doc.baseSnapshotId,unavailableImplementations:[...accepted.unavailableImplementations],pipeline:null};
  }
  const plan=await compileBackgroundPlan(accepted),input=await preparePipelineInput(plan,accepted);abort();
  const result=structuredClone(await (compute?compute(input,signal):runBackgroundPipeline(input,{cache,signal})));abort();
  const raster=result?.raster;
  if(!raster||raster.width!==plan.width||raster.height!==plan.height||!(raster.rgba instanceof Uint8ClampedArray)||raster.rgba.length!==plan.width*plan.height*4)v.invalid('BG_HISTORY_RESULT_DIMENSIONS','history.result');
  if(typeof SharedArrayBuffer!=='undefined'&&raster.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','history.result');
  if(result.inputKey!==plan.inputKey||result.sourceSnapshotId!==plan.sourceSnapshotId||result.baseSnapshotId!==plan.baseSnapshotId)v.invalid('BG_HISTORY_RESULT_BINDING','history.result');
  if(await hashRgba(raster)!==result.rgbaSha256)v.invalid('BG_HISTORY_RESULT_HASH','history.result');abort();
  return {raster,rgbaSha256:result.rgbaSha256,inputKey:plan.inputKey,sourceSnapshotId:plan.sourceSnapshotId,baseSnapshotId:plan.baseSnapshotId,unavailableImplementations:[],pipeline:result};
 };
}
