import type {Raster} from '../cutout-processing/types.ts';
import * as v from './validationPrimitives.ts';

function checkAbort(signal?:AbortSignal):void{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','boundary');}

function validateInput(source:Raster):number{
  if(!source||typeof source!=='object')v.invalid('BG_BOUNDARY_RASTER_INVALID','boundary.source');
  const width=v.integer(source.width,'boundary.source.width',1,16_000_000),height=v.integer(source.height,'boundary.source.height',1,16_000_000);
  if(width*height>16_000_000)v.invalid('BG_PIXEL_BUDGET','boundary.source');
  if(!(source.rgba instanceof Uint8ClampedArray)||source.rgba.length!==width*height*4)v.invalid('BG_BOUNDARY_RASTER_INVALID','boundary.source.rgba');
  if(typeof SharedArrayBuffer!=='undefined'&&source.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','boundary.source.rgba');
  return width*height;
}

/** Exact squared Euclidean distance to Alpha=0 centres. No image-sized object lists.
 * First find nearest zero along the longer axis; then take the lower envelope of
 * squared-distance parabolas along the shorter axis (Felzenszwalb/Huttenlocher,
 * Distance Transforms of Sampled Functions, 2012, Algorithm 1).
 * https://cs.brown.edu/people/pfelzens/papers/dt-final.pdf
 * Scratch lines are <=4000
 * elements under the 16M pixel limit, including a one-row or one-column image.
 */
export function squaredDistanceToAlphaZero(source:Raster,options:{outsideTransparent?:boolean;signal?:AbortSignal}={}):Float64Array{
  const count=validateInput(source),outside=options.outsideTransparent??false,signal=options.signal;
  v.bool(outside,'boundary.outsideTransparent');checkAbort(signal);
  const {width,height,rgba}=source,horizontal=width>=height;
  const longLength=horizontal?width:height,shortLength=horizontal?height:width;
  const longStep=horizontal?1:width,shortStep=horizontal?width:1;
  const squared=new Float64Array(count);
  for(let line=0;line<shortLength;line++){
    checkAbort(signal);const base=line*shortStep;
    let nearest=outside?0:Infinity;
    for(let q=0;q<longLength;q++){
      if((q&65535)===0)checkAbort(signal);
      const pixel=base+q*longStep;nearest=rgba[pixel*4+3]===0?0:nearest+1;squared[pixel]=nearest*nearest;
    }
    nearest=outside?0:Infinity;
    for(let q=longLength-1;q>=0;q--){
      if((q&65535)===0)checkAbort(signal);
      const pixel=base+q*longStep;nearest=rgba[pixel*4+3]===0?0:nearest+1;squared[pixel]=Math.min(squared[pixel]!,nearest*nearest);
    }
  }
  const costs=new Float64Array(shortLength),vertices=new Int32Array(shortLength),breaks=new Float64Array(shortLength+1);
  for(let line=0;line<longLength;line++){
    if((line&255)===0)checkAbort(signal);const base=line*longStep;
    for(let q=0;q<shortLength;q++)costs[q]=squared[base+q*shortStep]!;
    let last=-1;
    for(let q=0;q<shortLength;q++){
      if(!Number.isFinite(costs[q]))continue;
      let crossing=-Infinity;
      while(last>=0){
        const p=vertices[last]!;
        crossing=(costs[q]!+q*q-costs[p]!-p*p)/(2*(q-p));
        if(crossing>breaks[last]!)break;
        last--;
      }
      last++;vertices[last]=q;breaks[last]=last===0?-Infinity:crossing;breaks[last+1]=Infinity;
    }
    let active=0;
    for(let q=0;q<shortLength;q++){
      let value=Infinity;
      if(last>=0){
        while(active<last&&breaks[active+1]!<q)active++;
        const at=vertices[active]!,delta=q-at;value=delta*delta+costs[at]!;
      }
      if(outside){const border=Math.min(q+1,shortLength-q);value=Math.min(value,border*border);}
      squared[base+q*shortStep]=value;
    }
  }
  checkAbort(signal);return squared;
}

/** support-shrink-v2: r=0 bypass; otherwise A'=round(A*clamp(D-r,0,1)). */
export function supportShrinkV2(source:Raster,radius:number,signal?:AbortSignal):Raster{
  const count=validateInput(source);v.number(radius,'boundary.radius',0,20,.5);checkAbort(signal);
  const rgba=new Uint8ClampedArray(source.rgba);
  if(radius>0){
    const squared=squaredDistanceToAlphaZero(source,{outsideTransparent:true,signal});
    for(let pixel=0;pixel<count;pixel++){
      if((pixel&65535)===0)checkAbort(signal);
      const offset=pixel*4+3;rgba[offset]=Math.round(source.rgba[offset]!*Math.max(0,Math.min(1,Math.sqrt(squared[pixel]!)-radius)));
    }
  }
  checkAbort(signal);return {width:source.width,height:source.height,rgba};
}
