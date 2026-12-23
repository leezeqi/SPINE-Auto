import {createBackgroundWorkerEndpoint} from './workerEndpoint.ts';

const workerSelf=globalThis as unknown as {postMessage(message:unknown):void;onmessage:((event:{data:unknown})=>void)|null};
const endpoint=createBackgroundWorkerEndpoint(message=>workerSelf.postMessage(message));
workerSelf.onmessage=event=>{void endpoint(event.data);};
