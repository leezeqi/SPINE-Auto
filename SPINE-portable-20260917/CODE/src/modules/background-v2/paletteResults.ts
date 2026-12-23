import type {Raster} from '../cutout-processing/types.ts';
import {hashRgba} from './snapshots.ts';
import * as v from './validationPrimitives.ts';
export type PaletteStats={requestedColors:number;inputColors:number;outputColors:number;visiblePixels:number;alphaWeight:number};
export type PaletteResult=PaletteStats&{stageId:string;implementation:'palette-limit-v2';inputHash:string;outputHash:string};
export type StagePaletteOutput={raster:Raster;paletteStats:PaletteStats};
const abort=(signal?:AbortSignal)=>{if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','paletteResult');};
function validateRaster(r:Raster):void{
 if(!r||!Number.isSafeInteger(r.width)||!Number.isSafeInteger(r.height)||r.width<1||r.height<1||r.width*r.height>16_000_000||!(r.rgba instanceof Uint8ClampedArray)||r.rgba.length!==r.width*r.height*4)v.invalid('BG_PIPELINE_RASTER_INVALID','paletteResult');
 if(typeof SharedArrayBuffer!=='undefined'&&r.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','paletteResult');
}
/** Exact visible RGB count needs a 2 MiB bitset, not an unbounded JS Set. */
export function countVisibleRgbColors(raster:Raster,signal?:AbortSignal):number{
 abort(signal);validateRaster(raster);const bits=new Uint32Array(1<<19);let colors=0;
 for(let i=0;i<raster.rgba.length;i+=4){if((i&262143)===0)abort(signal);if(!raster.rgba[i+3])continue;const key=(raster.rgba[i]!<<16)|(raster.rgba[i+1]!<<8)|raster.rgba[i+2]!,slot=key>>>5,mask=1<<(key&31);if((bits[slot]!&mask)===0){bits[slot]=bits[slot]!|mask;colors++;}}
 abort(signal);return colors;
}
export async function capturePaletteResult(input:PaletteStats,stageId:string,before:Raster,after:Raster,signal?:AbortSignal):Promise<PaletteResult>{
 abort(signal);validateRaster(before);validateRaster(after);if(before.width!==after.width||before.height!==after.height)v.invalid('BG_PIPELINE_RASTER_DIMENSIONS','paletteResult');
 const data=structuredClone(input),n=before.width*before.height;v.object(data,'paletteResult.stats',['requestedColors','inputColors','outputColors','visiblePixels','alphaWeight']);
 v.integer(data.requestedColors,'paletteResult.requestedColors',2,256);v.integer(data.inputColors,'paletteResult.inputColors',0,n);v.integer(data.outputColors,'paletteResult.outputColors',0,data.requestedColors);v.integer(data.visiblePixels,'paletteResult.visiblePixels',0,n);v.integer(data.alphaWeight,'paletteResult.alphaWeight',0,n*255);
 let visiblePixels=0,alphaWeight=0;for(let i=3;i<before.rgba.length;i+=4){if((i&262143)===3)abort(signal);if(before.rgba[i]!==after.rgba[i])v.invalid('BG_PALETTE_ALPHA_CHANGED','paletteResult');if(before.rgba[i])visiblePixels++;alphaWeight+=before.rgba[i]!;}
 if(visiblePixels!==data.visiblePixels||alphaWeight!==data.alphaWeight||countVisibleRgbColors(before,signal)!==data.inputColors||countVisibleRgbColors(after,signal)!==data.outputColors)v.invalid('BG_PALETTE_STATS_MISMATCH','paletteResult');
 const frozenBefore={...before,rgba:new Uint8ClampedArray(before.rgba)},frozenAfter={...after,rgba:new Uint8ClampedArray(after.rgba)};
 const inputHash=await hashRgba(frozenBefore),outputHash=await hashRgba(frozenAfter);abort(signal);return {...data,stageId,implementation:'palette-limit-v2',inputHash,outputHash};
}
