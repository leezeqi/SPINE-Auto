import type {Raster} from '../cutout-processing/types.ts';
import type {candidateIslandsV2} from './noiseCleanup.ts';
import {validateCoverage} from './recoveryArtifacts.ts';
import {hashBytes,hashRgba} from './snapshots.ts';
import * as v from './validationPrimitives.ts';

export type NoiseDescription=Omit<ReturnType<typeof candidateIslandsV2>,'raster'>;
export type StageNoiseOutput={raster:Raster;noise:NoiseDescription};
export type NoiseCleanupResult=NoiseDescription&{
 stageId:string;inputHash:string;outputHash:string;
 maskHashes:{candidate:string;deleted:string;retained:string;reason:string};
};

/** Freeze actual stage masks and reject diagnostics that contradict the pixels. */
export async function captureNoiseResult(value:NoiseDescription,stageId:string,before:Raster,after:Raster):Promise<NoiseCleanupResult>{
 const data=v.object(value,'pipeline.noise',['candidateMask','deletedMask','retainedMask','reasonMask','stats','reason']);
 v.text(stageId,'pipeline.noise.stageId');
 v.enumeration(data.reason,'pipeline.noise.reason',['processed','neutral-parameter','background-unconfirmed','no-candidates']);
 const count=before.width*before.height;
 if(!Number.isSafeInteger(before.width)||!Number.isSafeInteger(before.height)||before.width<1||before.height<1||count>16_000_000||after.width!==before.width||after.height!==before.height||!(before.rgba instanceof Uint8ClampedArray)||!(after.rgba instanceof Uint8ClampedArray)||before.rgba.length!==count*4||after.rgba.length!==count*4)v.invalid('BG_NOISE_PIXELS_INVALID','pipeline.noise');
 if(typeof SharedArrayBuffer!=='undefined'&&(before.rgba.buffer instanceof SharedArrayBuffer||after.rgba.buffer instanceof SharedArrayBuffer))v.invalid('BG_SHARED_BYTES_REJECTED','pipeline.noise');
 for(const key of ['candidateMask','deletedMask','retainedMask','reasonMask'] as const)validateCoverage(value[key],count,'pipeline.noise.'+key);
 const stats=v.object(data.stats,'pipeline.noise.stats',['components','candidateComponents','deletedPixels','retainedCandidatePixels','minimumArea']);
 for(const key of ['components','candidateComponents','deletedPixels','retainedCandidatePixels'])v.integer(stats[key],'pipeline.noise.stats.'+key,0,count);
 v.integer(stats.minimumArea,'pipeline.noise.stats.minimumArea',0,Math.max(count,20));
 if(value.stats.candidateComponents>value.stats.components)v.invalid('BG_NOISE_STATS_INVALID','pipeline.noise.stats');
 const captured=structuredClone(value),input=structuredClone(before),output=structuredClone(after);
 let deletedPixels=0,retainedCandidatePixels=0;
 for(let p=0;p<count;p++){
  const candidate=captured.candidateMask[p]!,deleted=captured.deletedMask[p]!,retained=captured.retainedMask[p]!,reason=captured.reasonMask[p]!;
  if([candidate,deleted,retained].some(n=>n!==0&&n!==255)||candidate!==deleted+retained||reason>6||(!candidate&&reason!==0)||(deleted&&reason!==1)||(retained&&(reason<2||reason>6)))v.invalid('BG_NOISE_MASK_INCONSISTENT','pipeline.noise');
  if(candidate&&input.rgba[p*4+3]===0)v.invalid('BG_NOISE_MASK_INCONSISTENT','pipeline.noise');
  if(deleted)deletedPixels++;if(retained)retainedCandidatePixels++;
  for(let c=0;c<4;c++)if(output.rgba[p*4+c]!== (deleted?0:input.rgba[p*4+c]))v.invalid('BG_NOISE_PIXELS_INCONSISTENT','pipeline.noise');
 }
 if(deletedPixels!==captured.stats.deletedPixels||retainedCandidatePixels!==captured.stats.retainedCandidatePixels)v.invalid('BG_NOISE_STATS_INVALID','pipeline.noise.stats');
 if((captured.stats.candidateComponents===0)!==(deletedPixels+retainedCandidatePixels===0)||(captured.reason==='no-candidates'&&captured.stats.candidateComponents!==0)||(captured.reason==='background-unconfirmed'&&deletedPixels!==0)||(captured.reason==='neutral-parameter'&&(captured.stats.minimumArea!==0||captured.stats.components!==0)))v.invalid('BG_NOISE_STATS_INVALID','pipeline.noise.stats');
 const [inputHash,outputHash,candidate,deleted,retained,reason]=await Promise.all([hashRgba(input),hashRgba(output),hashBytes(captured.candidateMask),hashBytes(captured.deletedMask),hashBytes(captured.retainedMask),hashBytes(captured.reasonMask)]);
 return {...captured,stageId,inputHash,outputHash,maskHashes:{candidate,deleted,retained,reason}};
}
export function noiseResultBytes(result:NoiseCleanupResult):number{
 return result.candidateMask.byteLength+result.deletedMask.byteLength+result.retainedMask.byteLength+result.reasonMask.byteLength+new TextEncoder().encode(JSON.stringify({...result,candidateMask:undefined,deletedMask:undefined,retainedMask:undefined,reasonMask:undefined})).byteLength;
}
