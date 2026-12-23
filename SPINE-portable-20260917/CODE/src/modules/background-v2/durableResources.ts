import type {BackgroundDocumentV2} from './documentTypes.ts';
import {validateBackgroundDocument} from './documentValidation.ts';
import {sourceKeyIdentity} from './documentResources.ts';
import {HistoryResourcePool,collectHistoryResourceRefs,type HistoryResourceBundle} from './historyResources.ts';
import {hashBytes} from './snapshots.ts';
import {canonicalInput} from './planCompiler.ts';
import * as v from './validationPrimitives.ts';

declare const durableBrand:unique symbol;
/** Process-local proof, never JSON or a caller-supplied durable flag. */
export type DurableResourceToken=Readonly<{[durableBrand]:true}>;
export type DurableResourceIdentities={documentId:string;blobs:Map<string,string>;pngs:Map<string,string>;sources:Map<string,string>;snapshots:Map<string,string>};
const proofs=new WeakMap<object,DurableResourceIdentities>();
const empty=():HistoryResourceBundle=>({blobs:[],pngs:[],sources:[]});
export const durableBlobIdentity=(hash:string,length:number)=>canonicalInput({hash,length});
function exactIdentity(value:unknown):string{
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return `[${value.map(exactIdentity).join(',')}]`;
 const record=value as Record<string,unknown>;
 return `{${Object.keys(record).sort().map(key=>`${JSON.stringify(key)}:${exactIdentity(record[key])}`).join(',')}}`;
}

/** Internal repository bridge. Call only after a successful durable read/commit.
 * This validates content and owns the proof; it does not authenticate arbitrary
 * JavaScript callers or substitute for the repository's DB/CAS transaction.
 */
export async function registerVerifiedRepositoryResources(document:BackgroundDocumentV2,bundle:HistoryResourceBundle):Promise<DurableResourceToken>{
 const doc=structuredClone(document);
 // create() captures the entire bundle synchronously before its first await.
 const initial=await HistoryResourcePool.create(bundle);
 const pool=await initial.with(empty(),[doc],Number.MAX_SAFE_INTEGER);
 await validateBackgroundDocument(doc,pool.resolver(),{purpose:'view'});
 const refs=collectHistoryResourceRefs(doc),resolver=pool.resolver();
 const proof:DurableResourceIdentities={documentId:doc.documentId,blobs:new Map(),pngs:new Map(),sources:new Map(),snapshots:new Map()};
 for(const ref of refs.blobs)proof.blobs.set(ref.blobId,durableBlobIdentity(ref.sha256,ref.byteLength));
 for(const snapshot of doc.snapshots){
  const png=await resolver.readPng(snapshot.snapshotId);if(!png)v.invalid('BG_HISTORY_RESOURCE_MISSING','durable.png');
  proof.pngs.set(snapshot.snapshotId,durableBlobIdentity(await hashBytes(png),png.byteLength));
  proof.snapshots.set(snapshot.snapshotId,exactIdentity(snapshot));
 }
 for(const key of refs.sources)proof.sources.set(sourceKeyIdentity(key),exactIdentity(key));
 const token=Object.freeze(Object.create(null)) as DurableResourceToken;proofs.set(token,proof);return token;
}

/** Internal consumer returns copies; a caller cannot alter the registered proof. */
export function readVerifiedDurableResources(token:DurableResourceToken):DurableResourceIdentities{
 const proof=token&&typeof token==='object'?proofs.get(token):undefined;
 if(!proof)v.invalid('BG_DURABLE_TOKEN_INVALID','history.durableToken');
 return {documentId:proof.documentId,blobs:new Map(proof.blobs),pngs:new Map(proof.pngs),sources:new Map(proof.sources),snapshots:new Map(proof.snapshots)};
}
