import type {ColorAdjustments,StageSetting} from './documentTypes.ts';
import {validateStage} from './recipeValidation.ts';
import * as v from './validationPrimitives.ts';

export type ColorAdjustmentKey=Exclude<keyof ColorAdjustments,'id'|'enabled'>;
export type ColorAdjustmentControl={key:ColorAdjustmentKey;label:string;minimum:number;maximum:number;step:number;unit:'percent'|'degrees'|'ratio';neutral:0;referenceDefault:number;description:string};
const controls:ColorAdjustmentControl[]=[
 {key:'brightness',label:'亮度',minimum:-100,maximum:100,step:1,unit:'percent',neutral:0,referenceDefault:50,description:'调整 RGB 明亮程度，保留透明度；−100 为黑，0 为原值。'},
 {key:'contrast',label:'对比度',minimum:-100,maximum:100,step:1,unit:'percent',neutral:0,referenceDefault:40,description:'围绕中灰调整 RGB 差异，保留透明度；−100 变为中灰。'},
 {key:'saturation',label:'饱和度',minimum:-100,maximum:100,step:1,unit:'percent',neutral:0,referenceDefault:-50,description:'按颜色矩阵调整饱和度，保留透明度；−100 为灰度。'},
 {key:'hue',label:'色相',minimum:0,maximum:360,step:1,unit:'degrees',neutral:0,referenceDefault:90,description:'旋转颜色矩阵，保留透明度；0° 与 360° 等效。'},
 {key:'vibrance',label:'自然饱和度',minimum:-1,maximum:1,step:.01,unit:'ratio',neutral:0,referenceDefault:.5,description:'按最大通道与平均值的差异调整颜色，保留透明度。'},
];
/** Five controls share the typed color-adjustments group; resetting one preserves the rest. */
export function colorAdjustmentControls():ColorAdjustmentControl[]{return structuredClone(controls);}
export function createColorAdjustmentSetting(enabled=false):StageSetting & {stage:ColorAdjustments}{
 v.bool(enabled,'colorAdjustments.enabled');
 return {implementation:'background-2',algorithmVersion:'color-adjustments-v2',stage:{id:'color-adjustments',enabled,brightness:0,contrast:0,saturation:0,hue:0,vibrance:0}};
}
export function setColorAdjustmentValue(stage:ColorAdjustments,key:ColorAdjustmentKey,value:number):ColorAdjustments{
 if(!controls.some(control=>control.key===key))v.invalid('BG_COLOR_CONTROL_UNKNOWN','colorAdjustments.key');
 validateStage(stage,{width:1,height:1});
 const next={...stage,[key]:value};validateStage(next,{width:1,height:1});return next;
}
export function resetColorAdjustment(stage:ColorAdjustments,key:ColorAdjustmentKey):ColorAdjustments{return setColorAdjustmentValue(stage,key,0);}
