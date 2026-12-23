import {processCutout} from '../cutout-processing/index.ts';
import {applyCutoutStages} from '../cutout-processing/stages.ts';
import type {Raster,CutoutRecipe,CutoutStage,RGB} from '../cutout-processing/types.ts';
import {replayManual} from '../cutout-workspace/manualRecipe.ts';
import type {ProfessionalRecipe} from './documentTypes.ts';
import type {PipelineHandlerContext} from './pipelineExecutor.ts';
import {validateRecipe,validateStage,validateManualCommands} from './recipeValidation.ts';
import {validateModelConfig} from './modelValidation.ts';
import {validateSourceKey,validateScopeShape,validateMaskRef} from './documentResources.ts';
import * as v from './validationPrimitives.ts';

export const LEGACY_PROFESSIONAL_VERSION='1.0.0';
/** Only the old workspace's branch fields; source/masks/model stamps stay with the caller. */
export function importLegacyWorkspaceBranch(input:{algorithm:CutoutRecipe|null;extraStages:CutoutStage[];edgeBackgroundColor?:RGB},size:{width:number;height:number}):
 {legacyStages:CutoutStage[];legacyEdgeBackgroundColor?:RGB} & ({execution:{kind:'algorithm'};recipe:CutoutRecipe}|{execution:{kind:'stages-only';backgroundColors:RGB[]};recipe:null}){
 const p=v.object(input,'legacyWorkspace',['algorithm','extraStages'],['edgeBackgroundColor']);
 if(p.algorithm!==null)validateRecipe(p.algorithm,size,'legacyWorkspace.algorithm');
 for(const [i,s] of v.array(p.extraStages,'legacyWorkspace.extraStages').entries()){validateStage(s,size,'legacyWorkspace.extraStages['+i+']');if((s as {id:string}).id==='color-adjustments')v.invalid('BG_LEGACY_STAGE_REQUIRED','legacyWorkspace.extraStages['+i+']');}
 if(p.edgeBackgroundColor!==undefined)v.rgb(p.edgeBackgroundColor,'legacyWorkspace.edgeBackgroundColor');
 const copy=structuredClone(input);
 const retained=copy.edgeBackgroundColor===undefined?{}:{legacyEdgeBackgroundColor:structuredClone(copy.edgeBackgroundColor)};
 return copy.algorithm?{...retained,execution:{kind:'algorithm'},recipe:copy.algorithm,legacyStages:copy.extraStages}:{...retained,execution:{kind:'stages-only',backgroundColors:[copy.edgeBackgroundColor??[255,255,255]]},recipe:null,legacyStages:copy.extraStages};
}
/** Validate both retained arrays; selecting a branch never rewrites their flags. */
export function validateLegacyProfessional(value:unknown,size:{width:number;height:number},path='professional'):ProfessionalRecipe{
 const p=v.object(value,path,['algorithmVersion','recipe','secondSourceKey','roi','keep','remove','legacyStages','legacyModels','legacyManual'],['execution','legacyEdgeBackgroundColor']);
 if(p.legacyEdgeBackgroundColor!==undefined)v.rgb(p.legacyEdgeBackgroundColor,path+'.legacyEdgeBackgroundColor');
 v.text(p.algorithmVersion,path+'.algorithmVersion');
 let stagesOnly=false;
 if(p.execution!==undefined){const discriminator=v.object(p.execution,path+'.execution',['kind'],['backgroundColors']);
  const kind=v.enumeration(discriminator.kind,path+'.execution.kind',['algorithm','stages-only']);stagesOnly=kind==='stages-only';
  if(stagesOnly){const e=v.object(p.execution,path+'.execution',['kind','backgroundColors']);v.array(e.backgroundColors,path+'.execution.backgroundColors').forEach((c,i)=>v.rgb(c,path+'.execution.backgroundColors['+i+']'));}
  else v.object(p.execution,path+'.execution',['kind']);
 }
 if(stagesOnly){if(p.recipe!==null)v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH',path+'.recipe');}
 else validateRecipe(p.recipe,size,path+'.recipe');
 for(const [i,s] of v.array(p.legacyStages,path+'.legacyStages').entries()){validateStage(s,size,path+'.legacyStages['+i+']');if((s as {id:string}).id==='color-adjustments')v.invalid('BG_LEGACY_STAGE_REQUIRED',path+'.legacyStages['+i+']');}
 for(const [i,m] of v.array(p.legacyModels,path+'.legacyModels').entries())validateModelConfig(m,{legacy:true},path+'.legacyModels['+i+']');
 validateManualCommands(p.legacyManual,size,path+'.legacyManual');
 if(p.secondSourceKey!==null){validateSourceKey(p.secondSourceKey,path+'.secondSourceKey');if(p.secondSourceKey.width!==size.width||p.secondSourceKey.height!==size.height)v.invalid('BG_SECOND_SOURCE_DIMENSIONS',path+'.secondSourceKey');}
 if(p.roi!==null)validateScopeShape(p.roi,path+'.roi');
 for(const key of ['keep','remove'])if(p[key]!==null)validateMaskRef(p[key],path+'.'+key);
 if(!stagesOnly){const mode=(p.recipe as {mode:string}).mode;if(mode==='double-background'&&p.secondSourceKey===null)v.invalid('BG_SECOND_SOURCE_REQUIRED',path+'.secondSourceKey');if(mode==='local-color-region'&&p.roi===null)v.invalid('BG_PROFESSIONAL_ROI_REQUIRED',path+'.roi');}
 return value as ProfessionalRecipe;
}
export function requireLegacyReady(config:ProfessionalRecipe):void{
 if(config.algorithmVersion!==LEGACY_PROFESSIONAL_VERSION)v.invalid('BG_IMPLEMENTATION_UNAVAILABLE','professional.algorithmVersion');
 if(config.legacyModels.some(model=>model.enabled))v.invalid('BG_LEGACY_MODEL_PREPARATION_REQUIRED','professional.legacyModels');
 if(config.execution?.kind==='stages-only'&&!config.execution.backgroundColors.length&&config.legacyStages.some(s=>s.enabled&&(s.id==='residual-to-black'||s.id==='residual-desaturate')))v.invalid('BG_BACKGROUND_COLOR_REQUIRED','professional.execution.backgroundColors');
}
export type LegacyOrderRow={key:string;kind:'algorithm'|'stage'|'protection'|'manual';status:'active'|'disabled'|'inactive-branch';label:string};
export function describeLegacyOrder(config:ProfessionalRecipe):LegacyOrderRow[]{
 const stagesOnly=config.execution?.kind==='stages-only',rows:LegacyOrderRow[]=[];
 if(config.recipe){rows.push({key:'algorithm',kind:'algorithm',status:'active',label:config.recipe.engineId+'/'+config.recipe.mode});config.recipe.stages.forEach((s,i)=>rows.push({key:'recipe.stages/'+i,kind:'stage',status:s.enabled?'active':'disabled',label:s.id}));}
 config.legacyStages.forEach((s,i)=>rows.push({key:'legacyStages/'+i,kind:'stage',status:!stagesOnly?'inactive-branch':s.enabled?'active':'disabled',label:s.id}));
 if(config.keep)rows.push({key:'original-protection',kind:'protection',status:'active',label:'original-source-rgba'});
 config.legacyManual.forEach((c,i)=>rows.push({key:'legacyManual/'+i,kind:'manual',status:'active',label:c.kind}));return rows;
}
function checkedRaster(r:Raster,path:string):void{
 if(!r||!Number.isSafeInteger(r.width)||!Number.isSafeInteger(r.height)||r.width<1||r.height<1||r.width*r.height>16_000_000||!(r.rgba instanceof Uint8ClampedArray)||r.rgba.length!==r.width*r.height*4)v.invalid('BG_PIPELINE_RASTER_INVALID',path);
 if(typeof SharedArrayBuffer!=='undefined'&&r.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED',path);
}
/** Reproduce the old worker's branch -> original keep -> original-based manual order. */
export function runLegacyProfessional(context:PipelineHandlerContext,config:ProfessionalRecipe,current:Raster):Raster{
 const abort=()=>{if(context.signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','professional');};abort();checkedRaster(current,'professional.current');
 const captured=structuredClone(validateLegacyProfessional(config,{width:current.width,height:current.height}));requireLegacyReady(captured);
 const source=context.source;checkedRaster(source,'professional.source');if(source.width!==current.width||source.height!==current.height)v.invalid('BG_PIPELINE_RASTER_DIMENSIONS','professional.source');
 const keepMask=captured.keep?context.scope({kind:'mask',mask:captured.keep}):undefined,removeMask=captured.remove?context.scope({kind:'mask',mask:captured.remove}):undefined,roiMask=captured.roi?context.scope(captured.roi):undefined;
 const masks={keepMask,removeMask,roiMask};
 const processed=captured.recipe?processCutout({source:current,recipe:captured.recipe,...masks,...(captured.secondSourceKey?{secondary:context.secondary(captured.secondSourceKey)}:{})}):applyCutoutStages({source:current,stages:captured.legacyStages,backgroundColors:captured.execution?.kind==='stages-only'?captured.execution.backgroundColors:[],...masks});abort();
 for(let p=0;p<source.width*source.height;p++){if((p&65535)===0)abort();if(keepMask?.[p])processed.rgba.set(source.rgba.subarray(p*4,p*4+4),p*4);}
 const rgba=replayManual(processed.rgba,source.rgba,source.width,source.height,captured.legacyManual);abort();
 return {width:source.width,height:source.height,rgba:new Uint8ClampedArray(rgba)};
}
