import type {Raster} from '../cutout-processing/types.ts';
import {srgbByteToLinear,linearToSrgbByte} from './linearUnmix.ts';
import {validateCoverage} from './recoveryArtifacts.ts';
import * as v from './validationPrimitives.ts';

export const RESTORE_COMPOSITION_VERSION='restore-premultiplied-v2';
export type RestoreContribution={source:Raster;coverage:Uint8Array};
const linear=Float64Array.from({length:256},(_,n)=>srgbByteToLinear(n));
function abort(signal?:AbortSignal){if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','restore');}
function raster(value:Raster,path:string):void{
 if(!value||!Number.isSafeInteger(value.width)||!Number.isSafeInteger(value.height)||value.width<1||value.height<1||value.width*value.height>16_000_000||!(value.rgba instanceof Uint8ClampedArray)||value.rgba.length!==value.width*value.height*4)v.invalid('BG_RESTORE_RASTER_INVALID',path);
 if(typeof SharedArrayBuffer!=='undefined'&&value.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED',path);
}

/** Coverage already contains opacity and scope. Never multiply either again. */
export function replayRestoreContributions(base:Raster,contributions:readonly RestoreContribution[],signal?:AbortSignal):Raster{
 raster(base,'restore.base');const count=base.width*base.height;
 if(!Array.isArray(contributions))v.invalid('BG_ARRAY_INVALID','restore.contributions');
 for(const [index,contribution] of contributions.entries()){
  v.object(contribution,'restore.contributions.'+index,['source','coverage']);raster(contribution.source,'restore.contributions.source');
  if(contribution.source.width!==base.width||contribution.source.height!==base.height)v.invalid('BG_RESTORE_DIMENSIONS','restore.contributions.source');
  validateCoverage(contribution.coverage,count,'restore.contributions.coverage');
 }
 abort(signal);const rgba=new Uint8ClampedArray(base.rgba);
 for(let p=0;p<count;p++){
  if((p&4095)===0)abort(signal);
  const i=p*4;let a=base.rgba[i+3]!/255,r=linear[base.rgba[i]!]!*a,g=linear[base.rgba[i+1]!]!*a,b=linear[base.rgba[i+2]!]!*a,changed=false;
  for(const {source,coverage} of contributions){
   const w=coverage[p]!/255;if(w===0)continue;changed=true;
   const sa=source.rgba[i+3]!/255,sourceWeight=w*sa,previousWeight=1-w;
   r=r*previousWeight+linear[source.rgba[i]!]!*sourceWeight;
   g=g*previousWeight+linear[source.rgba[i+1]!]!*sourceWeight;
   b=b*previousWeight+linear[source.rgba[i+2]!]!*sourceWeight;
   a=a*previousWeight+sourceWeight;
  }
  if(!changed)continue;
  const alpha=Math.round(a*255);rgba[i+3]=alpha;
  if(alpha===0){rgba[i]=0;rgba[i+1]=0;rgba[i+2]=0;}
  else{rgba[i]=linearToSrgbByte(r/a);rgba[i+1]=linearToSrgbByte(g/a);rgba[i+2]=linearToSrgbByte(b/a);}
 }
 abort(signal);return {width:base.width,height:base.height,rgba};
}
