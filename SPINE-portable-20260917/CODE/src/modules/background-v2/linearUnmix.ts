import type {RGB} from '../cutout-processing/types.ts';
import * as v from './validationPrimitives.ts';

export const KNOWN_BACKGROUND_UNMIX_VERSION='known-background-unmix-v2' as const;
export const ALPHA_FLOOR=26 as const;

export type LinearRgb=readonly [number,number,number];
export type LinearUnmixResult={
  linearRgb:[number,number,number];
  clippedChannels:number;
  clampMagnitude:number;
  lowConfidence:boolean;
};

function validateLinearRgb(value:unknown,path:string):[number,number,number]{
  const channels=v.array(value,path,3,3);
  return [
    v.number(channels[0],`${path}[0]`,0,1),
    v.number(channels[1],`${path}[1]`,0,1),
    v.number(channels[2],`${path}[2]`,0,1),
  ];
}

/** Decode one integer sRGB byte to linear sRGB. */
export function srgbByteToLinear(value:number):number{
  const channel=v.integer(value,'unmix.srgbByte',0,255)/255;
  return channel<=0.04045?channel/12.92:Math.pow((channel+0.055)/1.055,2.4);
}

/** Encode one finite linear-sRGB channel. Callers must explicitly clamp first. */
export function linearToSrgbByte(value:number):number{
  const channel=v.number(value,'unmix.linearChannel',0,1);
  const encoded=channel<=0.0031308?channel*12.92:1.055*Math.pow(channel,1/2.4)-0.055;
  return Math.round(encoded*255);
}

/**
 * Solve C=aF+(1-a)B in linear sRGB. Values below the product Alpha floor are
 * returned unchanged because division there is intentionally disabled. This
 * primitive only reports numeric clipping; provenance and matte trust belong
 * to the caller.
 */
export function unmixLinearValues(compositeLinear:LinearRgb,alpha:number,backgroundLinear:LinearRgb):LinearUnmixResult{
  const composite=validateLinearRgb(compositeLinear,'unmix.compositeLinear');
  const background=validateLinearRgb(backgroundLinear,'unmix.backgroundLinear');
  const validatedAlpha=v.number(alpha,'unmix.alpha',0,1);
  if(validatedAlpha<ALPHA_FLOOR/255){
    return {linearRgb:[...composite],clippedChannels:0,clampMagnitude:0,lowConfidence:true};
  }

  const linearRgb:[number,number,number]=[0,0,0];
  let clippedChannels=0,clampMagnitude=0;
  for(let channel=0;channel<3;channel++){
    const raw=(composite[channel]!-(1-validatedAlpha)*background[channel]!)/validatedAlpha;
    const clamped=Math.max(0,Math.min(1,raw));
    linearRgb[channel]=clamped;
    if(clamped!==raw){clippedChannels++;clampMagnitude+=Math.abs(raw-clamped);}
  }
  return {linearRgb,clippedChannels,clampMagnitude,lowConfidence:false};
}

/** Decode RGB bytes and solve the known-background equation in linear sRGB. */
export function unmixLinearRgb(composite:RGB,alphaByte:number,background:RGB):LinearUnmixResult{
  const compositeBytes=v.rgb(composite,'unmix.composite');
  const backgroundBytes=v.rgb(background,'unmix.background');
  const alpha=v.integer(alphaByte,'unmix.alphaByte',0,255);
  return unmixLinearValues(
    compositeBytes.map(srgbByteToLinear) as [number,number,number],
    alpha/255,
    backgroundBytes.map(srgbByteToLinear) as [number,number,number],
  );
}
