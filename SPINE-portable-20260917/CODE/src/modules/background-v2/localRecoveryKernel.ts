import type {Raster,RGB} from '../cutout-processing/types.ts';
import {squaredDistanceToAlphaZero} from './exactDistance.ts';
import {linearToSrgbByte,srgbByteToLinear} from './linearUnmix.ts';
import * as v from './validationPrimitives.ts';

export const LOCAL_RECOVERY_VERSION='restore-unmix-v2';

export type PreparedLocalOperation={
  operationIds:string[];
  scope:Uint8Array;
  alpha:Raster;
  backgroundRgb:RGB;
  strengthPct:number;
  boundaryRadius:number;
  alphaFloor:26;
};

export type PreparedLocalStroke={
  strokeId:string;
  source:Raster;
  coverage:Uint8Array;
  historyScope:Uint8Array;
  operations:PreparedLocalOperation[];
};

type OperationStats={
  effectivePixels:number;
  correctedPixels:number;
  lowConfidencePixels:number;
  historyPixels:number;
  clippedChannels:number;
  clampMagnitude:number;
};

type OperationResult={
  operationIds:string[];
  effectiveMask:Uint8Array;
  /** Scope byte where the applied float RGB candidate differs from source C. */
  correctedMask:Uint8Array;
  lowConfidenceMask:Uint8Array;
  historyMask:Uint8Array;
  clippedMask:Uint8Array;
  stats:OperationStats;
};

type LocalRecoveryResult={
  raster:Raster;
  strokes:Array<{strokeId:string;operations:OperationResult[]}>;
};

type InternalOperation={
  input:PreparedLocalOperation;
  backgroundLinear:readonly [number,number,number];
  result:OperationResult;
};

type InternalStroke={
  input:PreparedLocalStroke;
  operations:InternalOperation[];
  minimumRadius:Uint8Array|null;
};

const linear=Float64Array.from({length:256},(_,byte)=>srgbByteToLinear(byte));

function abort(signal?:AbortSignal):void{
  if(signal?.aborted)v.invalid('BG_PIPELINE_ABORTED','localRecovery');
}

function validateRaster(value:Raster,path:string):number{
  if(!value||typeof value!=='object')v.invalid('BG_LOCAL_RECOVERY_RASTER_INVALID',path);
  const width=v.integer(value.width,`${path}.width`,1,16_000_000);
  const height=v.integer(value.height,`${path}.height`,1,16_000_000);
  const count=width*height;
  if(count>16_000_000)v.invalid('BG_PIXEL_BUDGET',path);
  if(!(value.rgba instanceof Uint8ClampedArray)||value.rgba.length!==count*4)v.invalid('BG_LOCAL_RECOVERY_RASTER_INVALID',`${path}.rgba`);
  if(typeof SharedArrayBuffer!=='undefined'&&value.rgba.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED',`${path}.rgba`);
  return count;
}

function validateMask(value:Uint8Array,count:number,path:string):void{
  if(!(value instanceof Uint8Array)||value.length!==count)v.invalid('BG_MASK_DIMENSIONS',path);
  if(typeof SharedArrayBuffer!=='undefined'&&value.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED',path);
}

function emptyOperationResult(operationIds:readonly string[],count:number):OperationResult{
  return {
    operationIds:[...operationIds],
    effectiveMask:new Uint8Array(count),
    correctedMask:new Uint8Array(count),
    lowConfidenceMask:new Uint8Array(count),
    historyMask:new Uint8Array(count),
    clippedMask:new Uint8Array(count),
    stats:{
      effectivePixels:0,
      correctedPixels:0,
      lowConfidencePixels:0,
      historyPixels:0,
      clippedChannels:0,
      clampMagnitude:0,
    },
  };
}

function validateInputs(base:Raster,strokes:PreparedLocalStroke[],signal?:AbortSignal):{count:number;strokes:InternalStroke[]}{
  const count=validateRaster(base,'localRecovery.base');
  const strokeValues=v.array(strokes,'localRecovery.strokes');
  const strokeIds=new Set<string>();
  const prepared:InternalStroke[]=[];
  for(let strokeIndex=0;strokeIndex<strokeValues.length;strokeIndex++){
    abort(signal);
    const stroke=strokeValues[strokeIndex] as PreparedLocalStroke;
    const path=`localRecovery.strokes[${strokeIndex}]`;
    v.object(stroke,path,['strokeId','source','coverage','historyScope','operations']);
    const strokeId=v.text(stroke.strokeId,`${path}.strokeId`);
    if(strokeIds.has(strokeId))v.invalid('BG_DUPLICATE_ID',`${path}.strokeId`);
    strokeIds.add(strokeId);
    validateRaster(stroke.source,`${path}.source`);
    if(stroke.source.width!==base.width||stroke.source.height!==base.height)v.invalid('BG_LOCAL_RECOVERY_DIMENSIONS',`${path}.source`);
    validateMask(stroke.coverage,count,`${path}.coverage`);
    validateMask(stroke.historyScope,count,`${path}.historyScope`);
    const operationValues=v.array(stroke.operations,`${path}.operations`);
    const operations:InternalOperation[]=[];
    for(let operationIndex=0;operationIndex<operationValues.length;operationIndex++){
      if((operationIndex&65535)===0)abort(signal);
      const operation=operationValues[operationIndex] as PreparedLocalOperation;
      const operationPath=`${path}.operations[${operationIndex}]`;
      v.object(operation,operationPath,['operationIds','scope','alpha','backgroundRgb','strengthPct','boundaryRadius','alphaFloor']);
      const operationIds=v.array(operation.operationIds,`${operationPath}.operationIds`,1).map((value,idIndex)=>v.text(value,`${operationPath}.operationIds[${idIndex}]`));
      validateMask(operation.scope,count,`${operationPath}.scope`);
      validateRaster(operation.alpha,`${operationPath}.alpha`);
      if(operation.alpha.width!==base.width||operation.alpha.height!==base.height)v.invalid('BG_LOCAL_RECOVERY_DIMENSIONS',`${operationPath}.alpha`);
      const background=v.rgb(operation.backgroundRgb,`${operationPath}.backgroundRgb`);
      v.integer(operation.strengthPct,`${operationPath}.strengthPct`,0,100);
      v.integer(operation.boundaryRadius,`${operationPath}.boundaryRadius`,1,16);
      v.integer(operation.alphaFloor,`${operationPath}.alphaFloor`,26,26);
      operations.push({
        input:operation,
        backgroundLinear:[linear[background[0]]!,linear[background[1]]!,linear[background[2]]!],
        result:emptyOperationResult(operationIds,count),
      });
    }
    prepared.push({input:stroke,operations,minimumRadius:null});
  }
  return {count,strokes:prepared};
}

/**
 * Encode exact distance membership for every supported integer radius in one
 * byte. 17 means "outside every supported radius". The temporary Float64
 * distance image is released before the next stroke is prepared.
 */
function minimumBoundaryRadius(source:PreparedLocalStroke,count:number,signal?:AbortSignal):Uint8Array{
  const alphaRgba=new Uint8ClampedArray(count*4);
  let anyCoverage=false;
  for(let pixel=0;pixel<count;pixel++){
    if((pixel&65535)===0)abort(signal);
    const coverage=source.coverage[pixel]!;
    alphaRgba[pixel*4+3]=coverage;
    anyCoverage=anyCoverage||coverage>0;
  }
  const minimum=new Uint8Array(count);
  if(!anyCoverage)return minimum;
  const squared=squaredDistanceToAlphaZero(
    {width:source.source.width,height:source.source.height,rgba:alphaRgba},
    {outsideTransparent:true,signal},
  );
  for(let pixel=0;pixel<count;pixel++){
    if((pixel&65535)===0)abort(signal);
    if(source.coverage[pixel]>0)minimum[pixel]=Math.min(17,Math.ceil(Math.sqrt(squared[pixel]!)));
  }
  abort(signal);
  return minimum;
}

/**
 * Replay restore-stroke contributions while replacing selected source RGB with
 * local known-background unmix candidates. Stroke Alpha and final coverage are
 * used exactly once by the premultiplied composition.
 */
export function replayLocalRecoveryContributions(base:Raster,strokes:PreparedLocalStroke[],signal?:AbortSignal):LocalRecoveryResult{
  abort(signal);
  const validated=validateInputs(base,strokes,signal);
  abort(signal);
  for(const stroke of validated.strokes){
    if(stroke.operations.length>0)stroke.minimumRadius=minimumBoundaryRadius(stroke.input,validated.count,signal);
  }

  const rgba=new Uint8ClampedArray(base.rgba);
  let workChecks=0;
  for(let pixel=0;pixel<validated.count;pixel++){
    if((pixel&65535)===0)abort(signal);
    const offset=pixel*4;
    let alpha=base.rgba[offset+3]!/255;
    let red=linear[base.rgba[offset]!]!*alpha;
    let green=linear[base.rgba[offset+1]!]!*alpha;
    let blue=linear[base.rgba[offset+2]!]!*alpha;
    let touched=false;

    for(const stroke of validated.strokes){
      if((workChecks++&65535)===0)abort(signal);
      const coverageByte=stroke.input.coverage[pixel]!;
      if(coverageByte===0)continue;
      touched=true;
      const source=stroke.input.source;
      let sourceRed=linear[source.rgba[offset]!]!;
      let sourceGreen=linear[source.rgba[offset+1]!]!;
      let sourceBlue=linear[source.rgba[offset+2]!]!;
      let selected:InternalOperation|undefined;

      for(let operationIndex=stroke.operations.length-1;operationIndex>=0;operationIndex--){
        if((workChecks++&65535)===0)abort(signal);
        const candidate=stroke.operations[operationIndex]!;
        if(candidate.input.scope[pixel]!>0&&stroke.minimumRadius![pixel]!<=candidate.input.boundaryRadius){
          selected=candidate;
          break;
        }
      }

      if(selected){
        const operation=selected.input;
        const result=selected.result;
        const scopeByte=operation.scope[pixel]!;
        result.effectiveMask[pixel]=scopeByte;
        result.stats.effectivePixels++;

        const alphaByte=operation.alpha.rgba[offset+3]!;
        const lowConfidence=alphaByte<operation.alphaFloor;
        const hasHistory=stroke.input.historyScope[pixel]!>0;
        if(lowConfidence){
          result.lowConfidenceMask[pixel]=scopeByte;
          result.stats.lowConfidencePixels++;
        }
        if(hasHistory){
          result.historyMask[pixel]=scopeByte;
          result.stats.historyPixels++;
        }

        if(operation.strengthPct>0&&!lowConfidence&&!hasHistory){
          const matteAlpha=alphaByte/255;
          const correctionWeight=(operation.strengthPct/100)*(scopeByte/255);
          let corrected=false;
          let clipped=false;
          const composite=[sourceRed,sourceGreen,sourceBlue] as [number,number,number];
          const clean:[number,number,number]=[0,0,0];
          for(let channel=0;channel<3;channel++){
            const raw=(composite[channel]!-(1-matteAlpha)*selected.backgroundLinear[channel]!)/matteAlpha;
            const clamped=Math.max(0,Math.min(1,raw));
            clean[channel]=composite[channel]!+(clamped-composite[channel]!)*correctionWeight;
            corrected=corrected||clean[channel]!==composite[channel];
            if(clamped!==raw){
              clipped=true;
              result.stats.clippedChannels++;
              result.stats.clampMagnitude+=Math.abs(raw-clamped);
            }
          }
          if(corrected){
            result.correctedMask[pixel]=scopeByte;
            result.stats.correctedPixels++;
          }
          if(clipped)result.clippedMask[pixel]=scopeByte;
          sourceRed=clean[0];sourceGreen=clean[1];sourceBlue=clean[2];
        }
      }

      const coverage=coverageByte/255;
      const sourceAlpha=source.rgba[offset+3]!/255;
      const previousWeight=1-coverage;
      const sourceWeight=coverage*sourceAlpha;
      red=red*previousWeight+sourceRed*sourceWeight;
      green=green*previousWeight+sourceGreen*sourceWeight;
      blue=blue*previousWeight+sourceBlue*sourceWeight;
      alpha=alpha*previousWeight+sourceWeight;
    }

    if(!touched)continue;
    const alphaByte=Math.round(alpha*255);
    rgba[offset+3]=alphaByte;
    if(alphaByte===0){
      rgba[offset]=0;rgba[offset+1]=0;rgba[offset+2]=0;
    }else{
      rgba[offset]=linearToSrgbByte(Math.max(0,Math.min(1,red/alpha)));
      rgba[offset+1]=linearToSrgbByte(Math.max(0,Math.min(1,green/alpha)));
      rgba[offset+2]=linearToSrgbByte(Math.max(0,Math.min(1,blue/alpha)));
    }
  }
  abort(signal);

  return {
    raster:{width:base.width,height:base.height,rgba},
    strokes:validated.strokes.map(stroke=>({
      strokeId:stroke.input.strokeId,
      operations:stroke.operations.map(operation=>operation.result),
    })),
  };
}
