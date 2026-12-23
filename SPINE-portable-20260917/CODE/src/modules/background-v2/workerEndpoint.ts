import type {PreparedPipelineInput, PipelineResult} from './pipelineTypes.ts';
import type {PreviewTicket} from './previewSession.ts';
import {runBackgroundPipeline, PipelineCache, DEFAULT_PIPELINE_REGISTRY, type PipelineRegistry} from './pipelineExecutor.ts';
import * as v from './validationPrimitives.ts';

export type BackgroundWorkerResponse=
  | ({kind:'result';result:PipelineResult}&PreviewTicket)
  | ({kind:'error';code:string}&PreviewTicket)
  | ({kind:'progress';stageId:string;status:'started'|'finished'}&PreviewTicket);

/** Same endpoint is exercised in a real worker thread and used by the browser module Worker. */
export function createBackgroundWorkerEndpoint(send:(message:BackgroundWorkerResponse)=>void,registry?:PipelineRegistry){
  let epoch=0,controller:AbortController|null=null;
  const cache=new PipelineCache(),implementations=registry??DEFAULT_PIPELINE_REGISTRY;
  return async (message:unknown):Promise<void>=>{
    const current=++epoch;controller?.abort();const runController=new AbortController();controller=runController;
    let ticket:PreviewTicket|null=null;
    try{
      const request=v.object(message,'worker.request',['kind','requestId','generation','inputKey','payload']);
      v.enumeration(request.kind,'worker.request.kind',['run']);
      ticket=Object.freeze({requestId:v.text(request.requestId,'worker.request.requestId'),generation:v.integer(request.generation,'worker.request.generation',1),inputKey:v.hash(request.inputKey,'worker.request.inputKey')});
      const payload=structuredClone(request.payload) as PreparedPipelineInput;
      if(!payload||!payload.plan||payload.plan.inputKey!==ticket.inputKey)v.invalid('BG_WORKER_INPUT_KEY','worker.request.payload');
      const acceptedTicket=ticket;
      const result=await runBackgroundPipeline(payload,{registry:implementations,cache,signal:runController.signal,onTrace:trace=>{
        if(epoch===current&&!runController.signal.aborted&&(trace.status==='started'||trace.status==='finished'))send({kind:'progress',...acceptedTicket,stageId:trace.instanceId,status:trace.status});
      }});
      if(result.inputKey!==acceptedTicket.inputKey)v.invalid('BG_WORKER_RESULT_KEY','worker.result');
      if(epoch===current&&!runController.signal.aborted)send({kind:'result',...acceptedTicket,result});
    }catch(error){
      if(ticket&&epoch===current&&!runController.signal.aborted){const rawCode=(error as {code?:unknown})?.code;const code=typeof rawCode==='string'&&/^(?:BG_|CUTOUT_)[A-Z0-9_]+$/.test(rawCode)?rawCode:'BG_WORKER_FAILED';send({kind:'error',...ticket,code});}
    }finally{if(epoch===current)controller=null;}
  };
}
