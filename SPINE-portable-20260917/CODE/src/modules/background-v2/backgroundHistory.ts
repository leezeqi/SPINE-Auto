import type {BackgroundDocumentV2} from './documentTypes.ts';
import type {DocumentResourceResolver} from './documentResources.ts';
import {validateBackgroundDocument} from './documentValidation.ts';
import {canonicalInput} from './planCompiler.ts';
import {captureHistoryResources,HistoryResourcePool,type HistoryResourceBundle} from './historyResources.ts';
import {createHistoryRenderer,validateHistoryVersion,type HistoryVersionState,type HistoryRendered,type HistoryCompute} from './historyRenderer.ts';
import * as v from './validationPrimitives.ts';
import type {DurableResourceToken} from './durableResources.ts';

export const BACKGROUND_HISTORY_PIXEL_BUDGET=32*1024*1024;
type Node={id:number;label:string;document:BackgroundDocumentV2;version:HistoryVersionState};
export type HistoryTicket={sessionId:string;documentId:string;epoch:number;nodeId:number;requestId:string};
export type HistoryGesture={sessionId:string;gestureId:number};
export type BackgroundHistoryState={document:BackgroundDocumentV2;version:HistoryVersionState;rendered:HistoryRendered|null;displayMatchesCurrent:boolean;status:'ready'|'view-only'|'pending'|'error';error:string|null;transitionError:string|null;ticket:HistoryTicket;undoCount:number;redoCount:number;pixelBytes:number;gestureActive:boolean;disposed:boolean};
export type HistoryEditOptions={resources?:HistoryResourceBundle;version?:HistoryVersionState;durableToken?:DurableResourceToken};
export type BackgroundHistoryOptions={pixelBudgetBytes?:number;compute?:HistoryCompute;onChange?:(state:BackgroundHistoryState)=>void};
const empty=():HistoryResourceBundle=>({blobs:[],pngs:[],sources:[]});
const defaultVersion=():HistoryVersionState=>({workingVersionId:null,parentVersionId:null,mode:'editing'});
const signature=(node:Node)=>canonicalInput({document:{...node.document,view:null},version:node.version});
let serial=0;

/** Configuration nodes replay from pinned sources; derived RGBA is never duplicated per slider tick. */
export class BackgroundHistory {
 readonly #sessionId='background-history-'+(++serial)+'-'+globalThis.crypto.randomUUID();
 readonly #documentId:string;readonly #budget:number;readonly #render:ReturnType<typeof createHistoryRenderer>;readonly #onChange:BackgroundHistoryOptions['onChange'];
 #nodes:Node[];#cursor=0;#pool:HistoryResourcePool;#viewSourceId:string;#view:BackgroundDocumentV2['view'];#epoch=0;#nextNode=1;#nextGesture=1;#viewGeneration=0;
 #gesture:{token:HistoryGesture;node:Node;pool:HistoryResourcePool}|null=null;
 #controller:AbortController|null=null;#pending:Promise<void>|null=null;#disposed=false;
 #rendered:HistoryRendered|null=null;#renderedSignature:string|null=null;#status:BackgroundHistoryState['status']='pending';#error:string|null=null;#transitionError:string|null=null;
 private constructor(doc:BackgroundDocumentV2,version:HistoryVersionState,pool:HistoryResourcePool,options:BackgroundHistoryOptions){
  this.#documentId=doc.documentId;this.#budget=v.integer(options.pixelBudgetBytes??BACKGROUND_HISTORY_PIXEL_BUDGET,'history.pixelBudgetBytes',0,BACKGROUND_HISTORY_PIXEL_BUDGET);
  this.#nodes=[{id:0,label:'initial',document:structuredClone(doc),version:structuredClone(version)}];this.#pool=pool;this.#viewSourceId=doc.sourceSnapshotId;this.#view=structuredClone(doc.view);this.#render=createHistoryRenderer(options.compute);this.#onChange=options.onChange;
 }
 static async create(document:BackgroundDocumentV2,resolver:DocumentResourceResolver,options:BackgroundHistoryOptions={},version:HistoryVersionState=defaultVersion()):Promise<BackgroundHistory>{
  const doc=structuredClone(document),capturedVersion=structuredClone(version);validateHistoryVersion(capturedVersion);if(capturedVersion.mode==='editing')doc.result=null;
  const validated=await validateBackgroundDocument(doc,resolver,{purpose:'view'}),pool=await HistoryResourcePool.create(await captureHistoryResources(validated,resolver));
  const history=new BackgroundHistory(doc,capturedVersion,pool,options);history.#schedule();await history.whenIdle();return history;
 }
 #node():Node{return this.#gesture?.node??this.#nodes[this.#cursor]!;}
 #livePool():HistoryResourcePool{return this.#gesture?.pool??this.#pool;}
 #check():void{if(this.#disposed)v.invalid('BG_HISTORY_DISPOSED','history');}
 #invalidate():number{this.#check();this.#controller?.abort();this.#controller=null;this.#epoch++;this.#transitionError=null;return this.#epoch;}
 #isCurrent(epoch:number):boolean{return !this.#disposed&&this.#epoch===epoch;}
 #assertCurrent(epoch:number):void{if(!this.#isCurrent(epoch))v.invalid('BG_HISTORY_STALE','history.epoch');}
 #notify():void{if(!this.#onChange)return;try{this.#onChange(this.getState());}catch{/* Observer errors do not roll back committed state. */}}
 ticket():HistoryTicket{const n=this.#node();return {sessionId:this.#sessionId,documentId:this.#documentId,epoch:this.#epoch,nodeId:n.id,requestId:this.#sessionId+':'+this.#epoch};}
 getState():BackgroundHistoryState{
  const node=this.#node(),doc=structuredClone(node.document);doc.view=structuredClone(this.#view);
  return {document:doc,version:structuredClone(node.version),rendered:structuredClone(this.#rendered),displayMatchesCurrent:this.#renderedSignature===signature(node),status:this.#status,error:this.#error,transitionError:this.#transitionError,ticket:this.ticket(),undoCount:this.#cursor,redoCount:this.#nodes.length-this.#cursor-1,pixelBytes:this.#livePool().pixelBytes,gestureActive:this.#gesture!==null,disposed:this.#disposed};
 }
 /** Owned resource copies remain available even if the original external resolver changes. */
 resolver():DocumentResourceResolver{this.#check();return this.#livePool().resolver();}
 async whenIdle():Promise<BackgroundHistoryState>{while(this.#pending){const pending=this.#pending;await pending;if(this.#pending===pending)break;}return this.getState();}
 #syncView():void{const sourceId=this.#node().document.sourceSnapshotId;if(sourceId!==this.#viewSourceId){this.#view={...this.#view,checkPoint:null};this.#viewSourceId=sourceId;this.#viewGeneration++;}}
 #schedule(transitionError:string|null=null):void{
  this.#syncView();const epoch=this.#invalidate(),node=structuredClone(this.#node()),pool=this.#livePool(),controller=new AbortController();this.#controller=controller;this.#status='pending';this.#error=null;this.#transitionError=transitionError;
  const work=(async()=>{try{const result=await this.#render(node.document,node.version,pool.resolver(),controller.signal);if(!this.#isCurrent(epoch))return;this.#rendered=result;this.#renderedSignature=signature(node);this.#status=node.version.mode==='viewing'?'view-only':'ready';this.#error=null;}catch(error){if(!this.#isCurrent(epoch))return;this.#status='error';this.#error=code(error);}finally{if(this.#isCurrent(epoch)){this.#controller=null;this.#notify();}}})();
  this.#pending=work;void work.finally(()=>{if(this.#pending===work)this.#pending=null;});this.#notify();
 }
 async #candidate(document:BackgroundDocumentV2,version:HistoryVersionState,pool:HistoryResourcePool,resources:HistoryResourceBundle,retained:Node[],id:number,label:string,durableToken?:DurableResourceToken):Promise<{node:Node;pool:HistoryResourcePool}>{
  const doc=structuredClone(document),ver=structuredClone(version);validateHistoryVersion(ver);if(doc.documentId!==this.#documentId)v.invalid('BG_HISTORY_DOCUMENT_MISMATCH','history.documentId');
  if(ver.mode==='editing')doc.result=null;
  const next=await pool.with(resources,[...retained.map(n=>n.document),doc],this.#budget,durableToken);
  const accepted=await validateBackgroundDocument(doc,next.resolver(),{purpose:'view'});
  return {node:{id,label,document:structuredClone(accepted.document),version:ver},pool:next};
 }
 /** Legal user drafts commit independently of rendering; failed recomputation keeps their values. */
 async edit(label:string,document:BackgroundDocumentV2,options:HistoryEditOptions={}):Promise<BackgroundHistoryState>{
  this.#check();if(this.#gesture)v.invalid('BG_HISTORY_GESTURE_ACTIVE','history.edit');v.text(label,'history.label');
  const doc=structuredClone(document),resources=structuredClone(options.resources??empty()),version=structuredClone(options.version??{...this.#node().version,mode:'editing' as const}),durableToken=options.durableToken,epoch=this.#invalidate(),retained=this.#nodes.slice(0,this.#cursor+1);
  try{const prepared=await this.#candidate(doc,version,this.#pool,resources,retained,this.#nextNode,label,durableToken);this.#assertCurrent(epoch);
   if(signature(prepared.node)===signature(this.#node())){
    // Pin registration is not a user operation and must keep the redo closure.
    if(durableToken){const pinned=await this.#pool.with(resources,this.#nodes.map(n=>n.document),this.#budget,durableToken);this.#assertCurrent(epoch);this.#pool=pinned;}
    this.#assertCurrent(epoch);this.#schedule();return this.getState();}
   this.#nodes=[...retained,prepared.node];this.#cursor++;this.#nextNode++;this.#pool=prepared.pool;this.#schedule();return this.getState();
  }catch(error){if(this.#isCurrent(epoch)){this.#schedule(code(error));}throw error;}
 }
 beginGesture(label:string):HistoryGesture{
  this.#check();if(this.#node().version.mode==='viewing')v.invalid('BG_HISTORY_VIEW_ONLY','history.gesture');v.text(label,'history.label');if(this.#gesture)v.invalid('BG_HISTORY_GESTURE_ACTIVE','history.gesture');this.#invalidate();
  const token={sessionId:this.#sessionId,gestureId:this.#nextGesture++};this.#gesture={token,node:{...structuredClone(this.#node()),label},pool:this.#pool};this.#schedule();return {...token};
 }
 #checkGesture(token:HistoryGesture):void{this.#check();if(!this.#gesture||canonicalInput(token)!==canonicalInput(this.#gesture.token))v.invalid('BG_HISTORY_GESTURE_STALE','history.gesture');}
 async updateGesture(token:HistoryGesture,document:BackgroundDocumentV2,resources:HistoryResourceBundle=empty(),durableToken?:DurableResourceToken):Promise<BackgroundHistoryState>{
  this.#checkGesture(token);const doc=structuredClone(document),assets=structuredClone(resources),gesture=this.#gesture!,epoch=this.#invalidate();
  try{const prepared=await this.#candidate(doc,gesture.node.version,gesture.pool,assets,this.#nodes,gesture.node.id,gesture.node.label,durableToken);this.#assertCurrent(epoch);this.#checkGesture(token);this.#gesture={token:{...token},...prepared};this.#schedule();return this.getState();}
  catch(error){if(this.#isCurrent(epoch))this.#schedule(code(error));throw error;}
 }
 async commitGesture(token:HistoryGesture):Promise<BackgroundHistoryState>{
  this.#checkGesture(token);const gesture=this.#gesture!,epoch=this.#invalidate(),retained=this.#nodes.slice(0,this.#cursor+1),changed=signature(gesture.node)!==signature(this.#nodes[this.#cursor]!);
  try{const pool=await gesture.pool.with(empty(),changed?[...retained.map(n=>n.document),gesture.node.document]:this.#nodes.map(n=>n.document),this.#budget);this.#assertCurrent(epoch);this.#checkGesture(token);
   if(changed){this.#nodes=[...retained,{...gesture.node,id:this.#nextNode++}];this.#cursor++;}
   this.#pool=pool;
   this.#gesture=null;this.#schedule();return this.getState();
  }catch(error){if(this.#isCurrent(epoch))this.#schedule(code(error));throw error;}
 }
 cancelGesture():void{this.#check();if(!this.#gesture)return;this.#invalidate();this.#gesture=null;this.#schedule();}
 async #travel(direction:-1|1):Promise<BackgroundHistoryState>{
  this.#check();if(this.#gesture){this.cancelGesture();return this.whenIdle();}const destination=this.#cursor+direction;if(destination<0||destination>=this.#nodes.length)return this.getState();
  const node=structuredClone(this.#nodes[destination]!),epoch=this.#invalidate(),controller=new AbortController(),previousStatus=this.#status;this.#controller=controller;this.#transitionError=null;
  // The public cursor, parameters and last valid pixels stay together until the target is ready.
  const work=(async()=>{try{const rendered=await this.#render(node.document,node.version,this.#pool.resolver(),controller.signal);this.#assertCurrent(epoch);this.#cursor=destination;this.#syncView();this.#rendered=rendered;this.#renderedSignature=signature(node);this.#status=node.version.mode==='viewing'?'view-only':'ready';this.#error=null;this.#controller=null;this.#notify();}
   catch(error){if(this.#isCurrent(epoch)){this.#status=previousStatus;this.#transitionError=code(error);this.#controller=null;if(previousStatus==='pending')this.#schedule(code(error));else this.#notify();}throw error;}})();
  const pending=work.catch(()=>{});this.#pending=pending;this.#status='pending';this.#notify();try{await work;return this.getState();}finally{if(this.#pending===pending)this.#pending=null;}
 }
 undo():Promise<BackgroundHistoryState>{return this.#travel(-1);}
 redo():Promise<BackgroundHistoryState>{return this.#travel(1);}
 refresh():void{this.#schedule();}
 /** A completed advanced model request updates its originating node, never adds a user operation. */
 async settleModelBase(ticket:HistoryTicket,document:BackgroundDocumentV2,resources:HistoryResourceBundle=empty(),durableToken?:DurableResourceToken):Promise<BackgroundHistoryState>{
  this.#check();if(canonicalInput(ticket)!==canonicalInput(this.ticket())||this.#gesture)v.invalid('BG_HISTORY_STALE','history.modelTicket');
  const doc=structuredClone(document),current=this.#node();if(current.version.mode==='viewing')v.invalid('BG_HISTORY_VIEW_ONLY','history.model');
  for(const key of ['snapshots','matteBindings'] as const)if(!Array.isArray(doc[key])||canonicalInput(doc[key].slice(0,current.document[key].length))!==canonicalInput(current.document[key]))v.invalid('BG_HISTORY_MODEL_SCOPE','history.model.'+key);
  const invariant=(d:BackgroundDocumentV2)=>({...d,baseSnapshotId:null,snapshots:null,matteBindings:null,result:null,view:null});
  if(canonicalInput(invariant(doc))!==canonicalInput(invariant(current.document)))v.invalid('BG_HISTORY_MODEL_SCOPE','history.model');
  const assets=structuredClone(resources),epoch=this.#invalidate();
  try{const prepared=await this.#candidate(doc,current.version,this.#pool,assets,this.#nodes.filter((_,i)=>i!==this.#cursor),current.id,current.label,durableToken);this.#assertCurrent(epoch);this.#nodes=this.#nodes.map((n,i)=>i===this.#cursor?prepared.node:n);this.#pool=prepared.pool;this.#schedule();return this.getState();}
  catch(error){if(this.#isCurrent(epoch))this.#schedule(code(error));throw error;}
 }
 async setView(view:BackgroundDocumentV2['view']):Promise<void>{
  this.#check();const candidate=structuredClone(this.#node().document);candidate.view=structuredClone(view);const epoch=this.#epoch,viewGeneration=++this.#viewGeneration;
  await validateBackgroundDocument(candidate,this.#livePool().resolver(),{purpose:'view'});this.#assertCurrent(epoch);if(viewGeneration!==this.#viewGeneration)v.invalid('BG_HISTORY_STALE','history.view');this.#view=candidate.view;this.#notify();
 }
 dispose():void{if(this.#disposed)return;this.#controller?.abort();this.#epoch++;this.#disposed=true;this.#controller=null;this.#gesture=null;this.#pending=null;this.#notify();}
}
function code(error:unknown):string{return error&&typeof error==='object'&&'code'in error&&typeof error.code==='string'?error.code:'BG_HISTORY_RENDER_FAILED';}
export function historyShortcut(event:{key:string;ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean;altKey?:boolean;tagName?:string;inputType?:string;isContentEditable?:boolean}):'undo'|'redo'|null{
 const tag=event.tagName?.toLowerCase();if(event.isContentEditable||tag==='textarea'||tag==='select'||tag==='input'&&!['range','checkbox','radio','button','submit','reset','color'].includes(event.inputType??'text'))return null;
 if(!(event.ctrlKey||event.metaKey)||event.altKey)return null;const key=event.key.toLowerCase();if(key==='z')return event.shiftKey?'redo':'undo';return key==='y'?'redo':null;
}
