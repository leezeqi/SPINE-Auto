import type {Raster} from '../cutout-processing/types.ts';
import {validateCoverage} from './recoveryArtifacts.ts';
import {hashBytes} from './snapshots.ts';
import * as v from './validationPrimitives.ts';

export type SeedClearReason='cleared'|'already-clear'|'disabled'|'source-transparent'|'outside-scope'|'protected';
export type SeedClearResult={seedId:string;sourceSnapshotId:string;mask:Uint8Array;maskHash:string;selectedPixels:number;removedPixels:number;reason:SeedClearReason};
export type StageSeedOutput={raster:Raster;seed:{seedId:string;sourceSnapshotId:string;mask:Uint8Array;reason:SeedClearReason}};

export async function captureSeedResult(value:StageSeedOutput['seed'],before:Raster,after:Raster):Promise<SeedClearResult>{
 const data=v.object(value,'pipeline.seed',['seedId','sourceSnapshotId','mask','reason']);
 v.text(data.seedId,'pipeline.seed.seedId');v.text(data.sourceSnapshotId,'pipeline.seed.sourceSnapshotId');
 v.enumeration(data.reason,'pipeline.seed.reason',['cleared','already-clear','disabled','source-transparent','outside-scope','protected']);
 validateCoverage(value.mask,before.width*before.height,'pipeline.seed.mask');
 const captured=structuredClone(value);let selectedPixels=0,removedPixels=0;
 for(let p=0;p<captured.mask.length;p++){
  const selected=captured.mask[p]!;if(selected!==0&&selected!==255)v.invalid('BG_SEED_MASK_BINARY','pipeline.seed.mask');
  if(selected){selectedPixels++;if(before.rgba[p*4+3]!>0&&after.rgba[p*4+3]===0)removedPixels++;}
 }
 return {...captured,maskHash:await hashBytes(captured.mask),selectedPixels,removedPixels};
}
export function seedResultBytes(result:SeedClearResult):number{
 return result.mask.byteLength+new TextEncoder().encode(JSON.stringify({...result,mask:undefined})).byteLength;
}
