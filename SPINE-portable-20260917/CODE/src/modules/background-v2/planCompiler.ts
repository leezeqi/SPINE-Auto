import type {MaskRef, Snapshot, StageSetting} from './documentTypes.ts';
import type {ValidatedBackgroundDocument} from './documentValidation.ts';
import type {CompiledBackgroundPlan, PlannedStage, PipelineGroup, PipelineOperation, PreparedPipelineInput} from './pipelineTypes.ts';
import {compileCleanup} from './cleanupCompiler.ts';
import {requireLegacyReady} from './legacyExecution.ts';
import {classifyInput} from './inputClassification.ts';
import {hashBytes} from './snapshots.ts';
import {validateMaskRef} from './documentResources.ts';
import * as v from './validationPrimitives.ts';

export const BACKGROUND_PLAN_VERSION='background-plan-v2';
export function canonicalInput(value:unknown):string{
  if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
  if(typeof value==='number'){if(!Number.isFinite(value))v.invalid('BG_KEY_NON_FINITE','input-key');return JSON.stringify(value);}
  if(Array.isArray(value))return '['+value.map(canonicalInput).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.keys(value).filter(key=>(value as Record<string,unknown>)[key]!==undefined).sort().map(key=>JSON.stringify(key)+':'+canonicalInput((value as Record<string,unknown>)[key])).join(',')+'}';
  v.invalid('BG_KEY_VALUE_INVALID','input-key');
}
export const inputHash=(value:unknown)=>hashBytes(new TextEncoder().encode(canonicalInput(value)));
function freeze<T>(value:T):T{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;}
const snapshotIdentity=(s:Snapshot)=>({snapshotId:s.snapshotId,coordinateFrameId:s.coordinateFrameId,rootSourceKey:s.rootSourceKey,rgba:s.rgba,width:s.width,height:s.height,alphaSemantics:s.alphaSemantics,rgbSemantics:s.rgbSemantics,recoveryRecords:s.recoveryRecords});
const referencedSnapshots=(value:unknown)=>{const ids=new Set<string>();const visit=(item:unknown)=>{if(!item||typeof item!=='object')return;for(const [key,child] of Object.entries(item)){if((key==='snapshotId'||key.endsWith('SnapshotId'))&&typeof child==='string')ids.add(child);else visit(child);}};visit(value);return ids;};
type KeyPlan=Pick<CompiledBackgroundPlan,'version'|'documentId'|'sourceSnapshotId'|'baseSnapshotId'|'stages'|'snapshots'|'models'|'protection'>;
/** Called again inside the Worker; operation/parameter changes must never reuse a previous input key. */
export async function calculatePlanKeys(plan:KeyPlan):Promise<Pick<CompiledBackgroundPlan,'inputKey'|'keys'>>{
  const source=plan.snapshots.find(s=>s.snapshotId===plan.sourceSnapshotId),base=plan.snapshots.find(s=>s.snapshotId===plan.baseSnapshotId);
  if(!source||!base)v.invalid('BG_PLAN_SNAPSHOT_MISSING','plan.snapshots');
  const effective=(group:PipelineGroup)=>plan.stages.filter(s=>s.group===group&&s.enabled).map(s=>({instanceId:s.instanceId,implementation:s.implementation,operation:s.operation}));
  const identities=plan.snapshots.map(snapshotIdentity),models=Object.entries(plan.models).filter(([,model])=>model.enabled).map(([slot,model])=>({slot,model}));
  const coreReferences=referencedSnapshots([effective('core'),plan.protection,base.recoveryRecords,source.recoveryRecords]);
  const core=await inputHash({version:plan.version,source:snapshotIdentity(source),base:snapshotIdentity(base),models,stages:effective('core'),protection:plan.protection,snapshots:identities.filter(s=>coreReferences.has(s.snapshotId))});
  const repairReferences=referencedSnapshots(effective('repair'));
  const repair=await inputHash({coreKey:core,stages:effective('repair'),snapshots:identities.filter(s=>repairReferences.has(s.snapshotId))});
  const enhancement=await inputHash({repairKey:repair,stages:effective('enhancement'),finalize:effective('output')});
  const inputKey=await inputHash({documentId:plan.documentId,sourceSnapshotId:source.snapshotId,baseSnapshotId:base.snapshotId,enhancementKey:enhancement});
  return {inputKey,keys:{core,repair,enhancement}};
}

/** Plan construction never invokes a model. A model scheduler must supply an already valid base. */
export async function compileBackgroundPlan(validated:ValidatedBackgroundDocument):Promise<CompiledBackgroundPlan>{
  const doc=structuredClone(validated.document),unavailable=[...validated.unavailableImplementations];
  const resources=validated.resources;
  const source=resources.snapshot(doc.sourceSnapshotId),hasModel=doc.models.foreground.enabled||doc.models.preSmoothing.enabled;
  // Turning both model slots off returns to S0 even if a retained document still references its old base.
  const base=resources.snapshot(hasModel?doc.baseSnapshotId:doc.sourceSnapshotId);
  const input=await resources.raster(base.snapshotId),classification=classifyInput(input,{pickedRgb:doc.cleanup.background.mode==='picked'?doc.cleanup.background.rgb:null});
  const cleanup=compileCleanup(doc.cleanup,input.width,input.height),values=cleanup.values;
  const professional=doc.professional.active,core=cleanup.coreEnabled&&!professional;
  if(professional&&doc.professional.config)requireLegacyReady(doc.professional.config);
  const color=classification.background.rgb,transparent=classification.route==='transparent';
  const normalBoundary=core&&classification.allowInitialSegmentation;
  const stages:PlannedStage[]=[];
  const add=(instanceId:string,group:PipelineGroup,implementation:string,operation:PipelineOperation,enabled:boolean,reason:string)=>stages.push({instanceId,group,implementation,operation,enabled,skipReason:enabled?null:reason});
  const reason=!cleanup.coreEnabled?'strength-zero':professional?'professional-route':transparent?'preserve-alpha-default':'background-unconfirmed';
  const specials=new Map(doc.cleanup.specialStages.map(setting=>[setting.stage.id,setting]));
  const special=(id:StageSetting['stage']['id'])=>specials.get(id);
  const manual=(key:keyof typeof values)=>doc.cleanup.overrides[key].mode==='manual';
  if(professional&&doc.professional.config)add('professional','core','legacy-recipe/'+doc.professional.config.algorithmVersion,{kind:'professional-recipe',config:doc.professional.config},true,'');
  add('base-segmentation','core','soft-connected-segmentation-v2',{kind:'base-segmentation',backgroundRgb:color,tolerancePct:values.tolerance},normalBoundary,reason);
  for(const seed of doc.repairs.seeds)add('seed/'+seed.id,'core','seed-clear-v2',{kind:'seed-clear',command:seed},seed.enabled,'disabled');
  add('anti-alias','core','boundary-aa-v2',{kind:'anti-alias',backgroundRgb:color,tolerancePct:values.tolerance,boundaryBand:values.boundaryBand},core&&color!==null&&values.antiAlias&&(normalBoundary||manual('antiAlias')),values.antiAlias?reason:'disabled');
  add('gaussian','core','gaussian-alpha-v2',{kind:'gaussian',sigma:values.gaussianSigma},core&&values.gaussianSigma>0&&(normalBoundary||manual('gaussianSigma')),values.gaussianSigma===0?'neutral-parameter':reason);
  const layered=special('layered-edge-erosion'),replacedShrink=layered?.stage.enabled===true;
  add('support-shrink','core','support-shrink-v2',{kind:'support-shrink',radius:values.edgeShrink},core&&!doc.repairs.pauseShrink&&!replacedShrink&&values.edgeShrink>0&&(normalBoundary||manual('edgeShrink')),doc.repairs.pauseShrink?'pause-shrink':replacedShrink?'replaced-by-layered-erosion':values.edgeShrink===0?'neutral-parameter':reason);
  add('feather','core','feather-alpha-v2',{kind:'feather',radius:values.feather},core&&values.feather>0&&(normalBoundary||manual('feather')),values.feather===0?'neutral-parameter':reason);
  if(layered)add('layered-edge-erosion','core','ordinary-layered-erosion-v2',{kind:'special-stage',setting:layered},core&&layered.stage.enabled&&!doc.repairs.pauseShrink,doc.repairs.pauseShrink?'pause-shrink':!layered.stage.enabled?'disabled':reason);
  const edge=special('edge-color-to-alpha');
  if(edge)add('edge-color','core','ordinary-edge-color-v2',{kind:'special-stage',setting:edge},core&&edge.stage.enabled,edge.stage.enabled?reason:'disabled');
  else add('edge-color','core','edge-color-recovery-v2',{kind:'edge-color',backgroundRgb:color,strengthPct:values.edgeColorStrength,boundaryRadius:values.edgeColorRadius,intent:doc.cleanup.background.mode==='picked'?'explicit-pollution':'automatic'},core&&color!==null&&values.edgeColorStrength>0,values.edgeColorStrength===0?'neutral-parameter':reason);
  const despill=special('chroma-edge-despill');if(despill)add('chroma-despill','core','ordinary-chroma-despill-v2',{kind:'special-stage',setting:despill},core&&despill.stage.enabled,despill.stage.enabled?reason:'disabled');
  const low=special('low-alpha-cleanup');
  if(low)add('low-alpha','core','ordinary-low-alpha-v2',{kind:'special-stage',setting:low},core&&low.stage.enabled,low.stage.enabled?reason:'disabled');
  else add('low-alpha','core','low-alpha-v2',{kind:'low-alpha',threshold:values.lowAlphaThreshold},core&&values.lowAlphaThreshold>0,values.lowAlphaThreshold===0?'neutral-parameter':reason);
  const line=special('line-alpha-cutoff');if(line)add('line-alpha-cutoff','core','ordinary-line-cutoff-v2',{kind:'special-stage',setting:line},core&&line.stage.enabled,line.stage.enabled?reason:'disabled');
  const island=special('island-cleanup');
  if(island)add('islands','core','ordinary-candidate-islands-v2',{kind:'special-stage',setting:island,backgroundRgb:color,tolerancePct:values.tolerance},core&&island.stage.enabled&&color!==null,!island.stage.enabled?'disabled':color===null?'background-unconfirmed':reason);
  else add('islands','core','candidate-islands-v2',{kind:'candidate-islands',minimumArea:values.islandArea,alphaThreshold:values.islandAlphaThreshold,backgroundRgb:color,tolerancePct:values.tolerance},core&&color!==null&&values.islandArea>0,values.islandArea===0?'neutral-parameter':color===null?'background-unconfirmed':reason);
  if(doc.repairs.protection)add('protection','repair','protection-compose-v2',{kind:'protection',protection:doc.repairs.protection},true,'');
  const strokes=doc.repairs.restoreStrokes.filter(stroke=>stroke.enabled),ids=new Set(strokes.map(s=>s.id));
  const recoveries=doc.repairs.localRecoveries.filter(r=>r.enabled).map(r=>({...r,restoreStrokeIds:r.restoreStrokeIds.filter(id=>ids.has(id))})).filter(r=>r.restoreStrokeIds.length>0);
  add('restore-strokes','repair','restore-premultiplied-v2',{kind:'restore-strokes',strokes},strokes.length>0,'no-active-strokes');
  add('restore-recovery','repair','restore-unmix-v2',{kind:'restore-recovery',strokes,recoveries,bindings:doc.matteBindings.filter(b=>recoveries.some(r=>r.matteBindingId===b.bindingId))},recoveries.length>0,'no-active-contributions');
  for(const setting of doc.enhancements.stages){
    const requiresBackground=setting.stage.id==='residual-to-black'||setting.stage.id==='residual-desaturate';
    add('enhancement/'+setting.stage.id,'enhancement',setting.implementation+'/'+setting.algorithmVersion,{kind:'special-stage',setting,...(requiresBackground?{backgroundRgb:color}:{})},setting.stage.enabled&&(!requiresBackground||color!==null),!setting.stage.enabled?'disabled':'background-unconfirmed');
  }
  add('finalize','output','transparent-rgb-zero-v2',{kind:'finalize'},true,'');
  if(new Set(stages.map(s=>s.instanceId)).size!==stages.length)v.invalid('BG_PLAN_DUPLICATE_STAGE','plan.stages');
  const plan:Omit<CompiledBackgroundPlan,'inputKey'|'keys'>={version:BACKGROUND_PLAN_VERSION,documentId:doc.documentId,sourceSnapshotId:source.snapshotId,baseSnapshotId:base.snapshotId,width:input.width,height:input.height,classification,cleanup,stages,snapshots:doc.snapshots,protection:doc.repairs.protection,models:doc.models,unavailableImplementations:unavailable};
  return freeze({...plan,...await calculatePlanKeys(plan)});
}

/** Collect byte-bearing scope references rather than treating their hashes as the region. */
export function collectMaskRefs(value:unknown):MaskRef[]{
  const refs=new Map<string,MaskRef>();
  const visit=(item:unknown)=>{if(!item||typeof item!=='object')return;if('format'in item&&item.format==='u8-coverage'){validateMaskRef(item,'worker.mask');const prior=refs.get(item.blobId);if(prior&&(prior.sha256!==item.sha256||prior.byteLength!==item.byteLength))v.invalid('BG_BLOB_REFERENCE_CONFLICT','worker.mask');refs.set(item.blobId,item);return;}for(const child of Object.values(item))visit(child);};
  visit(value);return [...refs.values()];
}
export async function preparePipelineInput(plan:CompiledBackgroundPlan,validated:ValidatedBackgroundDocument):Promise<PreparedPipelineInput>{
  const frozenPlan=structuredClone(plan),resources=validated.resources;
  const snapshots:PreparedPipelineInput['snapshots']=[];for(const s of frozenPlan.snapshots)snapshots.push({snapshotId:s.snapshotId,raster:await resources.raster(s.snapshotId)});
  const masks:PreparedPipelineInput['masks']=[];for(const ref of collectMaskRefs(frozenPlan))masks.push({blobId:ref.blobId,bytes:await resources.mask(ref,'worker.mask')});
  const secondary:PreparedPipelineInput['secondary']=[];for(const stage of frozenPlan.stages)if(stage.enabled&&stage.operation.kind==='professional-recipe'&&stage.operation.config.secondSourceKey){const key=stage.operation.config.secondSourceKey;secondary.push({key,raster:await resources.source(key,'worker.secondary')});}
  return {plan:frozenPlan,snapshots,masks,secondary};
}
