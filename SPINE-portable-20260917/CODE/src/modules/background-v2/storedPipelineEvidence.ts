import type {BackgroundDocumentV2} from './documentTypes.ts';
import type {CompiledBackgroundPlan,PipelineResult,StageTrace} from './pipelineTypes.ts';
import {pipelineEvidenceHash} from './pipelineEvidence.ts';
import {hashBytes} from './snapshots.ts';
import {validateCoverage} from './recoveryArtifacts.ts';
import * as v from './validationPrimitives.ts';

/** Verify evidence structure as well as its digest; no pixel algorithm or model is rerun. */
export async function validateStoredPipelineEvidence(document:BackgroundDocumentV2,result:PipelineResult,plan:CompiledBackgroundPlan|null){
  v.hash(result.evidenceHash,'storage.pipeline.evidenceHash');
  if(await pipelineEvidenceHash(result)!==result.evidenceHash)v.invalid('BG_STORAGE_EVIDENCE_HASH','storage.pipeline');
  const count=result.raster.width*result.raster.height,base=document.snapshots.find(s=>s.snapshotId===result.baseSnapshotId);
  if(!base)v.invalid('BG_STORAGE_RESULT_SOURCE','storage.pipeline.baseSnapshotId');
  const terminal:StageTrace[]=[],ids=new Set<string>();let previousHash=base.rgba.sha256,index=0;
  while(index<result.trace.length){
    const first=result.trace[index++]!;
    for(const row of [first]){v.object(row,'storage.trace',['instanceId','group','implementation','status','reason'],['inputHash','outputHash']);v.text(row.instanceId,'storage.trace.instanceId');v.text(row.implementation,'storage.trace.implementation');v.enumeration(row.group,'storage.trace.group',['core','repair','enhancement','output']);}
    if(ids.has(first.instanceId))v.invalid('BG_STORAGE_TRACE_DUPLICATE','storage.trace');ids.add(first.instanceId);
    const stage=plan?.stages[terminal.length];
    if(plan&&(!stage||stage.instanceId!==first.instanceId||stage.group!==first.group||stage.implementation!==first.implementation||stage.enabled===(first.status==='skipped')))v.invalid('BG_STORAGE_TRACE_PLAN','storage.trace');
    if(first.status==='skipped'){
      if(first.inputHash!==undefined||first.outputHash!==undefined||typeof first.reason!=='string')v.invalid('BG_STORAGE_TRACE_SKIPPED','storage.trace');
      terminal.push(first);continue;
    }
    let end=first;
    if(first.status==='started'){
      end=result.trace[index++]!;
      if(!end||end.instanceId!==first.instanceId||end.group!==first.group||end.implementation!==first.implementation||end.status!=='finished'||end.inputHash!==first.inputHash||first.outputHash!==undefined||first.reason!==null||end.reason!==null)v.invalid('BG_STORAGE_TRACE_FINISH','storage.trace');
    }else if(first.status!=='cached'||first.reason!=='group-cache')v.invalid('BG_STORAGE_TRACE_STATUS','storage.trace');
    v.hash(end.inputHash,'storage.trace.inputHash');v.hash(end.outputHash,'storage.trace.outputHash');
    if(end.inputHash!==previousHash)v.invalid('BG_STORAGE_TRACE_HASH_CHAIN','storage.trace');previousHash=end.outputHash!;terminal.push(end);
  }
  if(plan&&terminal.length!==plan.stages.length||terminal.at(-1)?.implementation!=='transparent-rgb-zero-v2'||terminal.at(-1)?.status==='skipped'||previousHash!==result.rgbaSha256)v.invalid('BG_STORAGE_TRACE_INCOMPLETE','storage.trace');
  const active=terminal.filter(s=>s.status!=='skipped'),byId=new Map(active.map(s=>[s.instanceId,s]));
  const colorStages=active.filter(s=>['edge-color-recovery-v2','ordinary-edge-color-v2','ordinary-chroma-despill-v2'].includes(s.implementation));
  if(result.diagnostics.length!==colorStages.length)v.invalid('BG_STORAGE_DIAGNOSTICS_INCOMPLETE','storage.diagnostics');
  const artifactIds=new Set<string>();
  for(const [i,diag] of result.diagnostics.entries()){
    const stage=colorStages[i]!;
    v.object(diag,'storage.diagnostic',['stageId','method','intent','confidence','reason','processedPixels','skippedHistoryPixels','alphaChangedPixels','clippedChannels','clampMagnitude','lowConfidenceScope','clippedScope','artifactRecordId']);
    if(diag.stageId!==stage.instanceId)v.invalid('BG_STORAGE_DIAGNOSTIC_STAGE','storage.diagnostic');
    for(const key of ['processedPixels','skippedHistoryPixels','alphaChangedPixels'] as const)v.integer(diag[key],'storage.diagnostic.'+key,0,count);
    validateCoverage(diag.lowConfidenceScope,count,'storage.diagnostic.lowConfidenceScope');validateCoverage(diag.clippedScope,count,'storage.diagnostic.clippedScope');
    if(diag.artifactRecordId===null)continue;
    v.text(diag.artifactRecordId,'storage.diagnostic.artifactRecordId');
    if(artifactIds.has(diag.artifactRecordId)||diag.method==='chroma-suppression')v.invalid('BG_STORAGE_ARTIFACT_INDEX','storage.diagnostic');artifactIds.add(diag.artifactRecordId);
    const artifact=result.artifacts.find(a=>a.record.recordId===diag.artifactRecordId);
    if(!artifact||artifact.record.inputHash!==stage.inputHash||artifact.record.outputHash!==stage.outputHash)v.invalid('BG_STORAGE_ARTIFACT_INDEX','storage.artifacts');
  }
  if(result.artifacts.length!==artifactIds.size||result.artifacts.some(a=>!artifactIds.has(a.record.recordId)))v.invalid('BG_STORAGE_ARTIFACT_INDEX','storage.artifacts');
  const seedStages=active.filter(s=>s.implementation==='seed-clear-v2');
  if(result.seedResults.length!==seedStages.length)v.invalid('BG_STORAGE_SEEDS_INCOMPLETE','storage.seedResults');
  for(const [i,seed] of result.seedResults.entries()){
    const stage=seedStages[i]!;
    if(stage.instanceId!=='seed/'+seed.seedId||!document.repairs.seeds.some(s=>s.id===seed.seedId&&s.sourceSnapshotId===seed.sourceSnapshotId))v.invalid('BG_STORAGE_SEED_STAGE','storage.seedResults');
    validateCoverage(seed.mask,count,'storage.seed.mask');if(await hashBytes(seed.mask)!==seed.maskHash)v.invalid('BG_STORAGE_SEED_MASK','storage.seedResults');
    let selected=0;for(const x of seed.mask){if(x!==0&&x!==255)v.invalid('BG_STORAGE_SEED_MASK','storage.seedResults');if(x)selected++;}
    if(seed.selectedPixels!==selected)v.invalid('BG_STORAGE_SEED_COUNTS','storage.seedResults');v.integer(seed.removedPixels,'storage.seed.removedPixels',0,selected);
  }
  const noiseStages=active.filter(s=>['candidate-islands-v2','ordinary-candidate-islands-v2'].includes(s.implementation));
  if(result.noiseResults.length!==noiseStages.length)v.invalid('BG_STORAGE_NOISE_INCOMPLETE','storage.noiseResults');
  for(const [i,noise] of result.noiseResults.entries()){
    const stage=noiseStages[i]!;
    if(noise.stageId!==stage.instanceId||noise.inputHash!==stage.inputHash||noise.outputHash!==stage.outputHash)v.invalid('BG_STORAGE_NOISE_STAGE','storage.noiseResults');
    for(const key of ['candidate','deleted','retained','reason'] as const){const mask=noise[`${key}Mask`];validateCoverage(mask,count,'storage.noise.'+key);if(await hashBytes(mask)!==noise.maskHashes[key])v.invalid('BG_STORAGE_NOISE_MASK','storage.noiseResults');}
  }
  const paletteStages=active.filter(s=>s.implementation==='background-2/palette-limit-v2');
  if(result.paletteResults.length!==paletteStages.length)v.invalid('BG_STORAGE_PALETTE_INCOMPLETE','storage.paletteResults');
  for(const [i,palette] of result.paletteResults.entries()){
    const stage=paletteStages[i]!;
    if(palette.stageId!==stage.instanceId||palette.inputHash!==stage.inputHash||palette.outputHash!==stage.outputHash)v.invalid('BG_STORAGE_PALETTE_STAGE','storage.paletteResults');
  }
  const recovery=active.find(s=>s.implementation==='restore-unmix-v2'),contribution=result.contributionReplay;
  if(!!recovery!==!!contribution)v.invalid('BG_STORAGE_CONTRIBUTION_BINDING','storage.contribution');
  if(contribution&&(contribution.output.metadata.rgba.sha256!==recovery!.outputHash||contribution.base.metadata.rgba.sha256!==byId.get('restore-strokes')?.inputHash))v.invalid('BG_STORAGE_CONTRIBUTION_BINDING','storage.contribution');
}
