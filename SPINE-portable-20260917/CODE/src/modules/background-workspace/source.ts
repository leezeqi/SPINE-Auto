import {openCutoutDocument,loadSourcePixels,type CutoutDocument} from '../role-production-workbench/cutoutWorkspaceRepository.ts';
import {loadBackgroundDocument} from '../role-production-workbench/backgroundPersistenceRepository.ts';
import {SnapshotStore} from '../background-v2/snapshots.ts';
import {classifyInput} from '../background-v2/inputClassification.ts';
import {CLEANUP_OVERRIDE_KEYS} from '../background-v2/cleanupCompiler.ts';
import {sourceKeyIdentity,type DocumentResourceResolver} from '../background-v2/documentResources.ts';
import {CUTOUT_MODEL_REGISTRY} from '../cutout-models/registry.ts';
import type {BackgroundDocumentV2,Snapshot} from '../background-v2/documentTypes.ts';
import type {PipelineResult} from '../background-v2/pipelineTypes.ts';
import type {Raster} from '../cutout-processing/types.ts';

/** Do not reinterpret an old draft as a new default configuration. */
export function hasLegacyBackgroundWork(doc:CutoutDocument):boolean {
 return !doc.backgroundV2&&(doc.revision>0||doc.stage!=='background'||doc.selectedEngineId!==null||doc.editorPresetId!==null||doc.splitMethodId!==null||doc.draftRgbaBlobId!==null||doc.adoptedWorkingVersionId!==null||Object.keys(doc.recipe).length>0||Object.keys(doc.engineParameters).length>0||doc.manualEdits.length>0);
}
function model(id:'isnet-anime'|'svl-esr-smoothing') {
 const row=CUTOUT_MODEL_REGISTRY.find(item=>item.id===id)!;
 return {enabled:false,mode:'manual' as const,modelId:row.id,parameters:structuredClone(row.defaultParameters),modelVersion:row.modelVersion,adapterVersion:row.adapterVersion,resourceFingerprint:null};
}
export async function loadWorkspaceSource(projectId:string,imageId:string) {
 const opened=await openCutoutDocument(projectId,imageId);
 if(hasLegacyBackgroundWork(opened.document))return {kind:'legacy' as const};
 const pixels=await loadSourcePixels(projectId,opened.document.sourceKey);
 const source:Raster={width:pixels.sourceKey.width,height:pixels.sourceKey.height,rgba:new Uint8ClampedArray(pixels.rgba)};
 if(opened.document.backgroundV2){
  const loaded=await loadBackgroundDocument(opened.document.documentId);
  return {kind:'ready' as const,record:loaded.document,projectRevision:loaded.project.revision,source,document:loaded.envelope.document,resolver:loaded.resolver,
   savedPipeline:loaded.payload.pipeline,viewOnly:loaded.validated.unavailableImplementations.length>0};
 }
 const store=new SnapshotStore(),snapshotId=opened.document.documentId+':source',classification=classifyInput(source);
 const metadata=await store.createSource({snapshotId,coordinateFrameId:opened.document.documentId+':frame',rootSourceKey:opened.document.sourceKey,raster:source,
  semantics:{alphaSemantics:classification.preserveSourceAlpha?'authored':'unknown',rgbSemantics:classification.preserveSourceAlpha?'foreground':'unknown'}});
 const document:BackgroundDocumentV2={schemaVersion:'spine-background-document-2',planVersion:'1.2',documentId:opened.document.documentId,revision:0,
  sourceSnapshotId:snapshotId,baseSnapshotId:snapshotId,snapshots:[structuredClone(metadata) as Snapshot],matteBindings:[],
  cleanup:{scheme:'standard',strength:50,overrides:Object.fromEntries(CLEANUP_OVERRIDE_KEYS.map(key=>[key,{mode:'auto'}])) as BackgroundDocumentV2['cleanup']['overrides'],specialStages:[],algorithmVersion:'background-pipeline-v2',background:{mode:'auto',resolvedRgb:classification.background.rgb,confidence:classification.background.confidence==='trusted'?'trusted':'uncertain'}},
  enhancements:{stages:[]},models:{foreground:model('isnet-anime') as BackgroundDocumentV2['models']['foreground'],preSmoothing:model('svl-esr-smoothing') as BackgroundDocumentV2['models']['preSmoothing']},professional:{active:false,config:null},
  repairs:{seeds:[],restoreStrokes:[],localRecoveries:[],protection:null,brush:{sourceSnapshotId:snapshotId,radius:8,hardness:1,opacity:1},seedTolerancePct:10,pauseShrink:false},result:null,
  view:{mode:'result',background:'checker',zoom:1,pan:{x:0,y:0},checkPoint:null}};
 const resolver:DocumentResourceResolver={readBlob:id=>id===metadata.rgba.blobId?new Uint8Array(source.rgba):undefined,
  readPng:id=>id===snapshotId?store.readPng(snapshotId):undefined,
  readSource:key=>sourceKeyIdentity(key)===sourceKeyIdentity(opened.document.sourceKey)?structuredClone(source):undefined};
 return {kind:'ready' as const,record:opened.document,projectRevision:opened.project.revision,source,document,resolver,savedPipeline:null as PipelineResult|null,viewOnly:false};
}
export type WorkspaceSource=Extract<Awaited<ReturnType<typeof loadWorkspaceSource>>,{kind:'ready'}>;
