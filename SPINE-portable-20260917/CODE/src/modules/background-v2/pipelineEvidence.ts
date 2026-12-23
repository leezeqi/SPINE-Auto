import type {PipelineResult} from './pipelineTypes.ts';
import {hashBytes} from './snapshots.ts';
import {inputHash} from './planCompiler.ts';
import * as v from './validationPrimitives.ts';

/** Integrity of the complete worker result, including evidence that is not part of final RGBA. */
export async function pipelineEvidenceHash(input:Omit<PipelineResult,'evidenceHash'>|PipelineResult):Promise<string>{
  const {evidenceHash:_,...rest}=input as PipelineResult,captured=structuredClone(rest);
  async function tree(value:unknown,seen=new Set<object>()):Promise<unknown>{
    if(!value||typeof value!=='object')return {kind:'scalar',value};
    if(ArrayBuffer.isView(value)){
      if(!(value instanceof Uint8Array)&&!(value instanceof Uint8ClampedArray))v.invalid('BG_EVIDENCE_BYTES_INVALID','pipeline.evidence');
      if(typeof SharedArrayBuffer!=='undefined'&&value.buffer instanceof SharedArrayBuffer)v.invalid('BG_SHARED_BYTES_REJECTED','pipeline.evidence');
      return {kind:'bytes',type:value.constructor.name,length:value.byteLength,sha256:await hashBytes(new Uint8Array(value.buffer,value.byteOffset,value.byteLength))};
    }
    if(seen.has(value))v.invalid('BG_EVIDENCE_CYCLE','pipeline.evidence');seen.add(value);
    if(Array.isArray(value)){if(Object.keys(value).length!==value.length||Object.keys(value).some((key,i)=>key!==String(i)))v.invalid('BG_EVIDENCE_ARRAY_INVALID','pipeline.evidence');}
    else if(Object.getPrototypeOf(value)!==Object.prototype)v.invalid('BG_EVIDENCE_OBJECT_INVALID','pipeline.evidence');
    const entries:Array<{key:string;value:unknown}>=[];
    for(const [key,child] of Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0))entries.push({key,value:await tree(child,seen)});
    seen.delete(value);return {kind:Array.isArray(value)?'array':'object',entries};
  }
  return inputHash({version:'pipeline-evidence-v2',result:await tree(captured)});
}
