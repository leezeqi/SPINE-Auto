import type {CutoutStage,Raster,RGB} from '../cutout-processing/types.ts';
import {getStageParameterSpecs} from '../cutout-processing/presets.ts';
import {applyCutoutStages} from '../cutout-processing/stages.ts';
import type {StageSetting} from './documentTypes.ts';
import {validateStage} from './recipeValidation.ts';
import * as v from './validationPrimitives.ts';

const definitions:Record<CutoutStage['id'],{section:'cleanup'|'enhancement';alphaEffect:'preserve'|'delete'|'estimate'|'sharpen'|'increase';label:string;stage:CutoutStage}>={
 'edge-color-to-alpha':{section:'cleanup',alphaEffect:'estimate',label:'边缘净色',stage:{id:'edge-color-to-alpha',enabled:false,color:[255,255,255],boundaryRadius:1,strength:50}},
 'chroma-edge-despill':{section:'cleanup',alphaEffect:'preserve',label:'色幕边缘抑色',stage:{id:'chroma-edge-despill',enabled:false,color:[0,255,0],boundaryRadius:2,luminanceLimit:90,strength:100}},
 'low-alpha-cleanup':{section:'cleanup',alphaEffect:'delete',label:'低透明噪点',stage:{id:'low-alpha-cleanup',enabled:false,threshold:4}},
 'island-cleanup':{section:'cleanup',alphaEffect:'delete',label:'散点清理',stage:{id:'island-cleanup',enabled:false,minimumArea:10,alphaThreshold:0,connectivity:8}},
 'layered-edge-erosion':{section:'cleanup',alphaEffect:'delete',label:'逐层收边',stage:{id:'layered-edge-erosion',enabled:false,iterations:1,boundaryThreshold:240,decrement:32,dimRgb:true}},
 'line-alpha-cutoff':{section:'cleanup',alphaEffect:'delete',label:'线条低 Alpha 截断',stage:{id:'line-alpha-cutoff',enabled:false,threshold:8}},
 'residual-desaturate':{section:'enhancement',alphaEffect:'preserve',label:'残色去饱和',stage:{id:'residual-desaturate',enabled:false,colorDistance:60,dominantDistance:20,boundaryRadius:1,alphaMin:1}},
 'line-sharpen':{section:'enhancement',alphaEffect:'sharpen',label:'线条锐化（含透明度）',stage:{id:'line-sharpen',enabled:false,amount:80}},
 'edge-sharpen':{section:'enhancement',alphaEffect:'preserve',label:'颜色锐化（保留透明度）',stage:{id:'edge-sharpen',enabled:false,factor:.5}},
 'color-quantize':{section:'enhancement',alphaEffect:'preserve',label:'色彩整理',stage:{id:'color-quantize',enabled:false,colors:128}},
 'residual-to-black':{section:'enhancement',alphaEffect:'preserve',label:'残色转黑',stage:{id:'residual-to-black',enabled:false,colorDistance:60,dominantDistance:20,boundaryRadius:1,alphaMin:1}},
 'semi-transparent-to-black':{section:'enhancement',alphaEffect:'preserve',label:'半透明转黑',stage:{id:'semi-transparent-to-black',enabled:false,alphaMin:1,alphaMax:254}},
 'alpha-overlay':{section:'enhancement',alphaEffect:'increase',label:'提高不透明度',stage:{id:'alpha-overlay',enabled:false,passes:2}},
 'semi-transparent-solidify':{section:'enhancement',alphaEffect:'increase',label:'半透明实化',stage:{id:'semi-transparent-solidify',enabled:false,alphaMin:1,alphaMax:254}},
 'inner-stroke':{section:'enhancement',alphaEffect:'increase',label:'内描边',stage:{id:'inner-stroke',enabled:false,width:1,color:[32,32,32],transparentThreshold:5}},
};
export const ORDINARY_STAGE_IDS=Object.freeze(Object.keys(definitions) as CutoutStage['id'][]);
export function ordinaryStageDefinition(id:CutoutStage['id']){
 const d=definitions[id];if(!d)v.invalid('BG_STAGE_ID','ordinary.stage');
 const controls=structuredClone(getStageParameterSpecs(id));
 // Keep the algorithm's full accepted cutoff range, separate from the old UI's 0..80.
 if(id==='line-alpha-cutoff')for(const c of controls)if(c.key==='threshold')c.maximum=255;
 if(id==='alpha-overlay')controls[0]!.description='叠加冻结输入的透明度；普通初值为 2 次，1 次旁路，不会找回已经丢失的像素。';
 if(id==='color-quantize')controls[0]!.description='量化阶段的可见 RGB 色数上限；256 也执行，保留所有 Alpha。后续转黑与描边可能增加最终色数。';
 if(id==='island-cleanup')for(const c of controls)c.description=c.key==='minimumArea'?'先看完整可见八连通区域，再筛小面积低 Alpha 背景候选；高 Alpha 和保护区域保留。':'候选内达到此阈值的像素才可删除；不以该阈值切断原连通区域。';
 return {...structuredClone(d),controls};
}
/** Product defaults are distinct from the frozen reference defaults and all start disabled. */
export function createOrdinaryStageSetting(id:CutoutStage['id'],enabled=false):StageSetting{
 v.bool(enabled,'ordinary.enabled');const stage=ordinaryStageDefinition(id).stage;stage.enabled=enabled;
 return {implementation:id==='color-quantize'?'background-2':'legacy-1',algorithmVersion:id==='color-quantize'?'palette-limit-v2':'1.0.0',stage};
}
export function runRetainedOrdinaryEnhancement(source:Raster,setting:StageSetting,backgroundRgb:RGB|null=null,signal?:AbortSignal):Raster{
 const abort=()=>{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','ordinary.enhancement');};abort();
 v.integer(source.width,'ordinary.width',1,16_000_000);v.integer(source.height,'ordinary.height',1,16_000_000);
 if(source.width*source.height>16_000_000)v.invalid('BG_PIXEL_BUDGET','ordinary.source');
 if(!(source.rgba instanceof Uint8ClampedArray)||source.rgba.length!==source.width*source.height*4)v.invalid('BG_PIPELINE_RASTER_INVALID','ordinary.source');
 if(typeof SharedArrayBuffer!=='undefined'&&source.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','ordinary.source');
 if(setting.implementation!=='legacy-1'||setting.algorithmVersion!=='1.0.0'||setting.stage.id==='color-adjustments'||!definitions[setting.stage.id]||definitions[setting.stage.id].section!=='enhancement')v.invalid('BG_KERNEL_OPERATION_MISMATCH','ordinary.setting');
 validateStage(setting.stage,{width:source.width,height:source.height});if(backgroundRgb!==null)v.rgb(backgroundRgb,'ordinary.backgroundRgb');
 if(setting.stage.enabled&&(setting.stage.id==='residual-to-black'||setting.stage.id==='residual-desaturate')&&backgroundRgb===null)v.invalid('BG_BACKGROUND_COLOR_REQUIRED','ordinary.enhancement');
 const result=applyCutoutStages({source,stages:[setting.stage],...(backgroundRgb?{backgroundColors:[backgroundRgb]}:{})});abort();
 return {width:result.width,height:result.height,rgba:result.rgba};
}
