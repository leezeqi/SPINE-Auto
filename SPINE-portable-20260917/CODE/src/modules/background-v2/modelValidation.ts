import {bool,enumeration,integer,invalid,number,object,rgb,text} from './validationPrimitives.ts';

const MODEL_IDS = [
  'isnet-general',
  'isnet-anime',
  'u2netp',
  'frameronin-u2net',
  'svl-birefnet-hr',
  'svl-corridor-key',
  'svl-esr-smoothing',
] as const;
type ModelId = typeof MODEL_IDS[number];

const FOREGROUND_MODEL_IDS:readonly ModelId[] = MODEL_IDS.filter(id=>id!=='svl-esr-smoothing');
const STAMP_KEYS = ['enabled','mode','modelVersion','adapterVersion','resourceFingerprint'] as const;

function device(value:unknown,path:string,allowed:readonly ('auto'|'cpu'|'cuda'|'vulkan')[]):void{
  enumeration(value,path,allowed);
}

function inferenceSize(value:unknown,path:string):void{
  if(value==='auto')return;
  const size=integer(value,path,256,2560);
  if(size%32!==0)invalid('BG_NUMBER_STEP',path);
}

function u2NetParameters(value:unknown,path:string):void{
  const parameters=object(value,path,['device','alphaMatting','foregroundThreshold','backgroundThreshold','trimapErodeRadius']);
  device(parameters.device,`${path}.device`,['auto','cpu','cuda']);
  bool(parameters.alphaMatting,`${path}.alphaMatting`);
  const foreground=integer(parameters.foregroundThreshold,`${path}.foregroundThreshold`,1,255);
  const background=integer(parameters.backgroundThreshold,`${path}.backgroundThreshold`,0,254);
  integer(parameters.trimapErodeRadius,`${path}.trimapErodeRadius`,0,20);
  if(foreground<=background)invalid('BG_MODEL_THRESHOLDS_INVALID',`${path}.foregroundThreshold`);
}

function biRefNetParameters(value:unknown,path:string,legacy:boolean):void{
  const keys=legacy
    ? ['device','inferenceSize','backgroundRgb','shrinkRadius'] as const
    : ['device','inferenceSize','backgroundRgb','shrinkRadius','rgbRecovery'] as const;
  const parameters=object(value,path,keys);
  device(parameters.device,`${path}.device`,['auto','cpu','cuda']);
  inferenceSize(parameters.inferenceSize,`${path}.inferenceSize`);
  rgb(parameters.backgroundRgb,`${path}.backgroundRgb`);
  integer(parameters.shrinkRadius,`${path}.shrinkRadius`,0,20);
  if(!legacy)enumeration(parameters.rgbRecovery,`${path}.rgbRecovery`,['preserve-source','known-background']);
}

function corridorParameters(value:unknown,path:string,legacy:boolean):void{
  const parameters=object(value,path,[
    'device','screen','coarseMask','backgroundRgb','coarseThreshold','coarseSoftness','inferenceSize',
    'colorSpace','despillStrength','refinerScale','despeckleEnabled','despeckleSize',
    'garbageMatteEnabled','garbageMattePixels',
  ]);
  // Host accepts a saved CPU request; adapter readiness later reports CORRIDOR_CUDA_REQUIRED.
  // Parameter validity must not claim that the current machine can execute the request.
  device(parameters.device,`${path}.device`,['auto','cpu','cuda']);
  enumeration(parameters.screen,`${path}.screen`,['green','blue']);
  enumeration(parameters.coarseMask,`${path}.coarseMask`,['chroma','birefnet']);
  rgb(parameters.backgroundRgb,`${path}.backgroundRgb`);
  integer(parameters.coarseThreshold,`${path}.coarseThreshold`,0,255);
  integer(parameters.coarseSoftness,`${path}.coarseSoftness`,1,255);
  inferenceSize(parameters.inferenceSize,`${path}.inferenceSize`);
  enumeration(parameters.colorSpace,`${path}.colorSpace`,legacy?['srgb','linear']:['srgb']);
  number(parameters.despillStrength,`${path}.despillStrength`,0,1,legacy?undefined:.05);
  number(parameters.refinerScale,`${path}.refinerScale`,0,3,legacy?undefined:.05);
  bool(parameters.despeckleEnabled,`${path}.despeckleEnabled`);
  integer(parameters.despeckleSize,`${path}.despeckleSize`,0,999999);
  bool(parameters.garbageMatteEnabled,`${path}.garbageMatteEnabled`);
  integer(parameters.garbageMattePixels,`${path}.garbageMattePixels`,1,500);
}

export function validateModelParameters(
  modelId:unknown,
  parameters:unknown,
  options:{legacy:boolean},
  path='parameters',
):void{
  const id=enumeration(modelId,path,MODEL_IDS);
  const legacy=bool(options.legacy,`${path}.$legacy`);
  if(id==='isnet-general'||id==='isnet-anime'){
    const record=object(parameters,path,['device']);
    device(record.device,`${path}.device`,['auto','cpu','cuda']);
    return;
  }
  if(id==='u2netp'||id==='frameronin-u2net'){
    u2NetParameters(parameters,path);
    return;
  }
  if(id==='svl-birefnet-hr'){
    biRefNetParameters(parameters,path,legacy);
    return;
  }
  if(id==='svl-corridor-key'){
    corridorParameters(parameters,path,legacy);
    return;
  }
  const record=object(parameters,path,['device']);
  device(record.device,`${path}.device`,['auto','vulkan']);
}

export function validateModelStamp(value:unknown,path='model'):void{
  const extraKeys=value&&typeof value==='object'&&!Array.isArray(value)?Object.keys(value):[];
  const stamp=object(value,path,STAMP_KEYS,extraKeys);
  bool(stamp.enabled,`${path}.enabled`);
  enumeration(stamp.mode,`${path}.mode`,['auto','manual']);
  text(stamp.modelVersion,`${path}.modelVersion`);
  text(stamp.adapterVersion,`${path}.adapterVersion`);
  if(stamp.resourceFingerprint!==null)text(stamp.resourceFingerprint,`${path}.resourceFingerprint`);
}

export function validateModelConfig(
  value:unknown,
  options:{legacy:boolean;slot?:'foreground'|'preSmoothing'},
  path='model',
):void{
  const config=object(value,path,[...STAMP_KEYS,'modelId','parameters']);
  validateModelStamp(config,path);
  const modelId=enumeration(config.modelId,`${path}.modelId`,MODEL_IDS);
  const legacy=bool(options.legacy,`${path}.$legacy`);
  if(!legacy&&options.slot==='foreground'&&!FOREGROUND_MODEL_IDS.includes(modelId))
    invalid('BG_MODEL_SLOT_INVALID',`${path}.modelId`);
  if(!legacy&&options.slot==='preSmoothing'&&modelId!=='svl-esr-smoothing')
    invalid('BG_MODEL_SLOT_INVALID',`${path}.modelId`);
  validateModelParameters(modelId,config.parameters,{legacy},`${path}.parameters`);
}
