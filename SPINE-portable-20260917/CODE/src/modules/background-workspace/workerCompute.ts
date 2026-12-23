import {createPreviewSession,type WorkerLike,type PreviewTicket} from '../background-v2/previewSession.ts';
import type {HistoryCompute} from '../background-v2/historyRenderer.ts';
import type {PreparedPipelineInput,PipelineResult} from '../background-v2/pipelineTypes.ts';

const failure=(code:string)=>Object.assign(new Error(code),{code});
/** A settled worker is reused; an aborted computation is terminated by the preview protocol. */
export function createWorkspaceCompute(options:{createWorker?:()=>WorkerLike;onRun?:()=>void;onCreate?:()=>void;savedPipeline?:PipelineResult|null}={}) {
 let pending:{ticket:PreviewTicket|null;finish:(error:Error|null,result?:PipelineResult)=>void}|null=null;
 const saved=options.savedPipeline?structuredClone(options.savedPipeline):null;
 const matches=(ticket:PreviewTicket)=>pending?.ticket?.requestId===ticket.requestId&&pending?.ticket?.generation===ticket.generation&&pending?.ticket?.inputKey===ticket.inputKey;
 const preview=createPreviewSession<PreparedPipelineInput,PipelineResult>({debounceMs:160,
  createWorker:()=>{options.onCreate?.();const worker=options.createWorker?.()??new Worker(new URL('../background-v2/background.worker.ts',import.meta.url),{type:'module'}) as WorkerLike;
   return {get onmessage(){return worker.onmessage;},set onmessage(value){worker.onmessage=value;},get onerror(){return worker.onerror;},set onerror(value){worker.onerror=value;},postMessage(message){if((message as {kind?:string})?.kind==='run')options.onRun?.();worker.postMessage(message);},terminate(){worker.terminate();}};
  },onResult:(result,ticket)=>{if(matches(ticket))pending!.finish(null,result);},onError:(code,ticket)=>{if(matches(ticket))pending!.finish(failure(code));}});
 const compute:HistoryCompute=(input,signal)=>{
  if(signal.aborted)return Promise.reject(failure('BG_PIPELINE_ABORTED'));
  if(saved?.inputKey===input.plan.inputKey)return Promise.resolve(structuredClone(saved));
  return new Promise((resolve,reject)=>{
   if(pending){preview.cancel();pending.finish(failure('BG_PIPELINE_ABORTED'));}
   let finished=false;
   const finish=(error:Error|null,result?:PipelineResult)=>{if(finished)return;finished=true;signal.removeEventListener('abort',abort);if(pending===run)pending=null;if(error)reject(error);else resolve(result!);};
   const run={ticket:null as PreviewTicket|null,finish};
   const abort=()=>{if(pending===run)preview.cancel();finish(failure('BG_PIPELINE_ABORTED'));};
   pending=run;signal.addEventListener('abort',abort,{once:true});
   try{run.ticket=preview.submit({inputKey:input.plan.inputKey,payload:input});}catch(error){finish(error as Error);}
  });
 };
 return {compute,dispose(){preview.dispose();pending?.finish(failure('BG_PIPELINE_ABORTED'));}};
}
