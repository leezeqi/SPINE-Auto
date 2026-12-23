import {
  array,
  bool,
  enumeration,
  integer,
  invalid,
  number,
  object,
  rgb,
} from './validationPrimitives.ts';

type ImageContext = { width:number; height:number };
type RecordValue = Record<string,unknown>;

const PRESETS = ['standard','fine-line-protection','custom'] as const;
const LEGACY_STAGE_IDS = [
  'chroma-edge-despill','edge-sharpen','edge-color-to-alpha','alpha-overlay','low-alpha-cleanup',
  'island-cleanup','layered-edge-erosion','inner-stroke','residual-to-black','residual-desaturate',
  'semi-transparent-to-black','semi-transparent-solidify','line-alpha-cutoff','line-sharpen','color-quantize',
] as const;
const SOFT_KEYS = [
  'backgroundColor','samples','tolerance','antiAlias','chromaKey','feather','edgeShrink',
  'gaussianSigma','boundaryBand','channel','minThreshold','maxThreshold','invert',
] as const;
const HUAJING_KEYS = [
  'backgroundColor','backgroundTolerance','contourProtection','contourColor','contourTolerance',
  'outerOffset','groupingCloseIterations','minimumArea','interiorBackgroundColor','interiorTolerance',
  'interiorProcessing','interiorContourProtection','interiorContourColor','interiorContourTolerance',
  'interiorOffset','interiorOffsetScope','spatialSoftness',
] as const;
const FRAMERONIN_REQUIRED_KEYS = [
  'tolerance','smoothing','despill','despillStrength','erosion','edgeContrast','connectedTolerance',
  'interiorTolerance','largeRegionArea','largeRegionBonus',
] as const;

function context(value:ImageContext,path:string):ImageContext{
  const source=object(value,`${path}.$context`,['width','height']);
  const width=integer(source.width,`${path}.$context.width`,1,16_000_000);
  const height=integer(source.height,`${path}.$context.height`,1,16_000_000);
  if(width*height>16_000_000)invalid('BG_NUMBER_RANGE',`${path}.$context.width`);
  return {width,height};
}

function point(value:unknown,source:ImageContext,path:string,integerCoordinates:boolean,inside:boolean):void{
  const record=object(value,path,['x','y']);
  const coordinate=(input:unknown,coordinatePath:string,maximum:number):number=>{
    if(integerCoordinates)return integer(input,coordinatePath,inside?0:Number.MIN_SAFE_INTEGER,inside?maximum-1:Number.MAX_SAFE_INTEGER);
    const result=number(input,coordinatePath,-Number.MAX_VALUE,Number.MAX_VALUE);
    if(inside&&(result<0||Math.floor(result)>=maximum))invalid('BG_NUMBER_RANGE',coordinatePath);
    return result;
  };
  coordinate(record.x,`${path}.x`,source.width);
  coordinate(record.y,`${path}.y`,source.height);
}

function sample(value:unknown,source:ImageContext,path:string):void{
  const record=object(value,path,['x','y','color']);
  point({x:record.x,y:record.y},source,path,true,true);
  rgb(record.color,`${path}.color`);
}

function samples(value:unknown,source:ImageContext,path:string,minimum:number,maximum:number):void{
  array(value,path,minimum,maximum).forEach((entry,index)=>sample(entry,source,`${path}[${index}]`));
}

function optionalRgb(record:RecordValue,key:string,path:string):void{
  if(record[key]!==undefined)rgb(record[key],`${path}.${key}`);
}

function optionalPoint(record:RecordValue,key:string,source:ImageContext,path:string):void{
  if(record[key]!==undefined)point(record[key],source,`${path}.${key}`,true,true);
}

function validateParameters(engineId:string,mode:string,value:unknown,source:ImageContext,path:string):void{
  if(engineId==='foreground-unmix'){
    const p=object(value,path,['backgroundColor','tolerance','softness']);
    rgb(p.backgroundColor,`${path}.backgroundColor`);
    integer(p.tolerance,`${path}.tolerance`,0,255);
    integer(p.softness,`${path}.softness`,1,255);
    return;
  }
  if(engineId==='linear-chroma'){
    const p=object(value,path,['backgroundColors','threshold','softness','haloPixels']);
    array(p.backgroundColors,`${path}.backgroundColors`,1,5).forEach((entry,index)=>rgb(entry,`${path}.backgroundColors[${index}]`));
    integer(p.threshold,`${path}.threshold`,0,442);
    integer(p.softness,`${path}.softness`,0,442);
    integer(p.haloPixels,`${path}.haloPixels`,0,20);
    return;
  }
  if(engineId==='linear-luma'){
    const p=object(value,path,['backgroundColor','blackPoint','whitePoint','gamma','strength','polarity','haloPixels']);
    rgb(p.backgroundColor,`${path}.backgroundColor`);
    const blackPoint=integer(p.blackPoint,`${path}.blackPoint`,0,254);
    integer(p.whitePoint,`${path}.whitePoint`,blackPoint+1,255);
    number(p.gamma,`${path}.gamma`,.05,10);
    number(p.strength,`${path}.strength`,0,2);
    enumeration(p.polarity,`${path}.polarity`,['bright','dark','auto']);
    integer(p.haloPixels,`${path}.haloPixels`,0,20);
    return;
  }
  if(engineId==='soft-channel-matte'){
    const p=object(value,path,SOFT_KEYS);
    rgb(p.backgroundColor,`${path}.backgroundColor`);
    samples(p.samples,source,`${path}.samples`,0,5);
    number(p.tolerance,`${path}.tolerance`,0,100);
    bool(p.antiAlias,`${path}.antiAlias`);
    bool(p.chromaKey,`${path}.chromaKey`);
    number(p.feather,`${path}.feather`,0,20);
    number(p.edgeShrink,`${path}.edgeShrink`,0,20);
    number(p.gaussianSigma,`${path}.gaussianSigma`,0,3);
    number(p.boundaryBand,`${path}.boundaryBand`,1,8);
    enumeration(p.channel,`${path}.channel`,['red','green','blue','luminance','saturation']);
    const minimum=integer(p.minThreshold,`${path}.minThreshold`,0,255);
    integer(p.maxThreshold,`${path}.maxThreshold`,minimum,255);
    bool(p.invert,`${path}.invert`);
    return;
  }
  if(engineId==='framekit-chroma'){
    const p=object(value,path,['samples','tolerance','colorTransition','smoothstep','despill','edgeTrim','edgeClean']);
    samples(p.samples,source,`${path}.samples`,1,mode==='global'?1:5);
    number(p.tolerance,`${path}.tolerance`,0,255);
    number(p.colorTransition,`${path}.colorTransition`,0,30);
    bool(p.smoothstep,`${path}.smoothstep`);
    bool(p.despill,`${path}.despill`);
    integer(p.edgeTrim,`${path}.edgeTrim`,0,5);
    enumeration(p.edgeClean,`${path}.edgeClean`,['off','light','strong','extra']);
    return;
  }
  if(engineId==='timesheet-chroma'){
    const p=object(value,path,[
      'sample','tolerance','colorTransition','smoothing','despill','despillStrength','despillColorWindow','sampleRadius',
    ],['backgroundColor']);
    point(p.sample,source,`${path}.sample`,true,true);
    optionalRgb(p,'backgroundColor',path);
    number(p.tolerance,`${path}.tolerance`,0,120);
    number(p.colorTransition,`${path}.colorTransition`,0,60);
    bool(p.smoothing,`${path}.smoothing`);
    bool(p.despill,`${path}.despill`);
    number(p.despillStrength,`${path}.despillStrength`,0,100);
    number(p.despillColorWindow,`${path}.despillColorWindow`,0,255);
    integer(p.sampleRadius,`${path}.sampleRadius`,0,16);
    return;
  }
  if(engineId==='huajing-region-matte'){
    const p=object(value,path,HUAJING_KEYS);
    rgb(p.backgroundColor,`${path}.backgroundColor`);
    number(p.backgroundTolerance,`${path}.backgroundTolerance`,0,255);
    bool(p.contourProtection,`${path}.contourProtection`);
    rgb(p.contourColor,`${path}.contourColor`);
    number(p.contourTolerance,`${path}.contourTolerance`,0,255);
    integer(p.outerOffset,`${path}.outerOffset`,-5,10);
    integer(p.groupingCloseIterations,`${path}.groupingCloseIterations`,0,5);
    integer(p.minimumArea,`${path}.minimumArea`,0,16_000_000);
    rgb(p.interiorBackgroundColor,`${path}.interiorBackgroundColor`);
    number(p.interiorTolerance,`${path}.interiorTolerance`,0,255);
    bool(p.interiorProcessing,`${path}.interiorProcessing`);
    bool(p.interiorContourProtection,`${path}.interiorContourProtection`);
    rgb(p.interiorContourColor,`${path}.interiorContourColor`);
    number(p.interiorContourTolerance,`${path}.interiorContourTolerance`,0,255);
    integer(p.interiorOffset,`${path}.interiorOffset`,-5,10);
    enumeration(p.interiorOffsetScope,`${path}.interiorOffsetScope`,['hole-boundary','whole-foreground']);
    integer(p.spatialSoftness,`${path}.spatialSoftness`,0,8);
    return;
  }
  const p=object(value,path,FRAMERONIN_REQUIRED_KEYS,['sample','backgroundColor']);
  optionalPoint(p,'sample',source,path);
  optionalRgb(p,'backgroundColor',path);
  number(p.tolerance,`${path}.tolerance`,0,100);
  number(p.smoothing,`${path}.smoothing`,0,100);
  bool(p.despill,`${path}.despill`);
  number(p.despillStrength,`${path}.despillStrength`,0,100);
  number(p.erosion,`${path}.erosion`,0,100);
  number(p.edgeContrast,`${path}.edgeContrast`,0,100);
  number(p.connectedTolerance,`${path}.connectedTolerance`,0,255);
  number(p.interiorTolerance,`${path}.interiorTolerance`,0,255);
  integer(p.largeRegionArea,`${path}.largeRegionArea`,0,16_000_000);
  number(p.largeRegionBonus,`${path}.largeRegionBonus`,0,255);
}

export function validateRecipe(value:unknown,image:ImageContext,path='recipe'):void{
  const source=context(image,path);
  const recipe=object(value,path,['engineId','mode','preset','parameters','stages']);
  const engineId=enumeration(recipe.engineId,`${path}.engineId`,[
    'foreground-unmix','linear-chroma','linear-luma','soft-channel-matte','framekit-chroma',
    'timesheet-chroma','huajing-region-matte','frameronin-image-matte',
  ]);
  const modes:Record<typeof engineId,readonly string[]>={
    'foreground-unmix':['global-unmix'],
    'linear-chroma':['multi-color'],
    'linear-luma':['luminance'],
    'soft-channel-matte':['connected','global','channel'],
    'framekit-chroma':['connected','global'],
    'timesheet-chroma':['enhanced','classic'],
    'huajing-region-matte':['external-background','local-color-region','strict-enclosed'],
    'frameronin-image-matte':['chroma','white-erode','double-background','region-connected','region-dual-threshold','region-adaptive'],
  };
  const mode=enumeration(recipe.mode,`${path}.mode`,modes[engineId]);
  const preset=enumeration(recipe.preset,`${path}.preset`,PRESETS);
  if(preset==='fine-line-protection'&&(engineId!=='framekit-chroma'||mode!=='connected'))invalid('BG_ENUM_INVALID',`${path}.preset`);
  validateParameters(engineId,mode,recipe.parameters,source,`${path}.parameters`);
  array(recipe.stages,`${path}.stages`).forEach((stage,index)=>{
    const stagePath=`${path}.stages[${index}]`;
    const record=object(stage,stagePath,['id'],Object.keys(stage&&typeof stage==='object'&&!Array.isArray(stage)?stage:{}));
    enumeration(record.id,`${stagePath}.id`,LEGACY_STAGE_IDS);
    validateStage(stage,source,stagePath);
  });
}

function commonStage(value:unknown,path:string,required:readonly string[]):RecordValue{
  return object(value,path,['id','enabled',...required]);
}

export function validateStage(value:unknown,image:ImageContext,path='stage'):void{
  const source=context(image,path);
  const discriminator=object(value,path,['id'],Object.keys(value&&typeof value==='object'&&!Array.isArray(value)?value:{}));
  const id=enumeration(discriminator.id,`${path}.id`,[...LEGACY_STAGE_IDS,'color-adjustments']);
  if(id==='chroma-edge-despill'){
    const stage=commonStage(value,path,['color','boundaryRadius','luminanceLimit','strength']);
    bool(stage.enabled,`${path}.enabled`); rgb(stage.color,`${path}.color`);
    integer(stage.boundaryRadius,`${path}.boundaryRadius`,1,16);
    integer(stage.luminanceLimit,`${path}.luminanceLimit`,0,255);
    integer(stage.strength,`${path}.strength`,0,100); return;
  }
  if(id==='edge-sharpen'){
    const stage=commonStage(value,path,['factor']); bool(stage.enabled,`${path}.enabled`);
    number(stage.factor,`${path}.factor`,0,10); return;
  }
  if(id==='edge-color-to-alpha'){
    const stage=commonStage(value,path,['color','boundaryRadius','strength']);
    bool(stage.enabled,`${path}.enabled`); rgb(stage.color,`${path}.color`);
    integer(stage.boundaryRadius,`${path}.boundaryRadius`,1,16);
    integer(stage.strength,`${path}.strength`,0,100); return;
  }
  if(id==='alpha-overlay'){
    const stage=commonStage(value,path,['passes']); bool(stage.enabled,`${path}.enabled`);
    integer(stage.passes,`${path}.passes`,1,8); return;
  }
  if(id==='low-alpha-cleanup'){
    const stage=commonStage(value,path,['threshold']); bool(stage.enabled,`${path}.enabled`);
    integer(stage.threshold,`${path}.threshold`,0,255); return;
  }
  if(id==='island-cleanup'){
    const stage=commonStage(value,path,['minimumArea','alphaThreshold','connectivity']);
    bool(stage.enabled,`${path}.enabled`);
    if(stage.minimumArea!=='reference-by-image-size')integer(stage.minimumArea,`${path}.minimumArea`,0,source.width*source.height);
    integer(stage.alphaThreshold,`${path}.alphaThreshold`,0,255);
    integer(stage.connectivity,`${path}.connectivity`,8,8); return;
  }
  if(id==='layered-edge-erosion'){
    const stage=commonStage(value,path,['iterations','boundaryThreshold','decrement','dimRgb']);
    bool(stage.enabled,`${path}.enabled`);
    integer(stage.iterations,`${path}.iterations`,0,56);
    integer(stage.boundaryThreshold,`${path}.boundaryThreshold`,0,255);
    integer(stage.decrement,`${path}.decrement`,1,255);
    bool(stage.dimRgb,`${path}.dimRgb`); return;
  }
  if(id==='inner-stroke'){
    const stage=commonStage(value,path,['width','color','transparentThreshold']);
    bool(stage.enabled,`${path}.enabled`); integer(stage.width,`${path}.width`,0,20);
    rgb(stage.color,`${path}.color`); integer(stage.transparentThreshold,`${path}.transparentThreshold`,0,255); return;
  }
  if(id==='residual-to-black'||id==='residual-desaturate'){
    const stage=commonStage(value,path,['colorDistance','dominantDistance','boundaryRadius','alphaMin']);
    bool(stage.enabled,`${path}.enabled`);
    integer(stage.colorDistance,`${path}.colorDistance`,0,255);
    integer(stage.dominantDistance,`${path}.dominantDistance`,0,255);
    integer(stage.boundaryRadius,`${path}.boundaryRadius`,1,16);
    integer(stage.alphaMin,`${path}.alphaMin`,0,255); return;
  }
  if(id==='semi-transparent-to-black'||id==='semi-transparent-solidify'){
    const stage=commonStage(value,path,['alphaMin','alphaMax']); bool(stage.enabled,`${path}.enabled`);
    const minimum=integer(stage.alphaMin,`${path}.alphaMin`,0,255);
    integer(stage.alphaMax,`${path}.alphaMax`,minimum,255); return;
  }
  if(id==='line-alpha-cutoff'){
    const stage=commonStage(value,path,['threshold']); bool(stage.enabled,`${path}.enabled`);
    integer(stage.threshold,`${path}.threshold`,0,255); return;
  }
  if(id==='line-sharpen'){
    const stage=commonStage(value,path,['amount']); bool(stage.enabled,`${path}.enabled`);
    integer(stage.amount,`${path}.amount`,0,300); return;
  }
  if(id==='color-quantize'){
    const stage=commonStage(value,path,['colors']); bool(stage.enabled,`${path}.enabled`);
    integer(stage.colors,`${path}.colors`,2,256); return;
  }
  const stage=commonStage(value,path,['brightness','contrast','saturation','hue','vibrance']);
  bool(stage.enabled,`${path}.enabled`);
  number(stage.brightness,`${path}.brightness`,-100,100,1);
  number(stage.contrast,`${path}.contrast`,-100,100,1);
  number(stage.saturation,`${path}.saturation`,-100,100,1);
  number(stage.hue,`${path}.hue`,0,360,1);
  number(stage.vibrance,`${path}.vibrance`,-1,1,.01);
}

function selection(value:unknown,path:string):unknown[]{
  const shapes=array(value,path);
  shapes.forEach((entry,index)=>{
    const shapePath=`${path}[${index}]`;
    const shape=object(entry,shapePath,['points','operation']);
    enumeration(shape.operation,`${shapePath}.operation`,['replace','add','subtract','intersect']);
    array(shape.points,`${shapePath}.points`).forEach((entryPoint,pointIndex)=>
      point(entryPoint,{width:1,height:1},`${shapePath}.points[${pointIndex}]`,false,false));
  });
  return shapes;
}

function manualStroke(value:unknown,path:string):void{
  const stroke=object(value,path,['tool','points','radius','hardness','opacity','color']);
  enumeration(stroke.tool,`${path}.tool`,['erase','restore','paint']);
  array(stroke.points,`${path}.points`,1).forEach((entry,index)=>
    point(entry,{width:1,height:1},`${path}.points[${index}]`,false,false));
  number(stroke.radius,`${path}.radius`,.5,150);
  number(stroke.hardness,`${path}.hardness`,0,1);
  number(stroke.opacity,`${path}.opacity`,0,1);
  rgb(stroke.color,`${path}.color`);
}

function manualCommand(value:unknown,source:ImageContext,path:string):void{
  const discriminator=object(value,path,['kind'],Object.keys(value&&typeof value==='object'&&!Array.isArray(value)?value:{}));
  const kind=enumeration(discriminator.kind,`${path}.kind`,['stroke','color-alpha','color-erase','clear-color','move']);
  if(kind==='stroke'){
    const command=object(value,path,['kind','stroke','selection']);
    manualStroke(command.stroke,`${path}.stroke`); selection(command.selection,`${path}.selection`); return;
  }
  if(kind==='color-alpha'){
    const command=object(value,path,['kind','color','selection']);
    rgb(command.color,`${path}.color`); selection(command.selection,`${path}.selection`); return;
  }
  if(kind==='color-erase'){
    const command=object(value,path,['kind','point','tolerance','connected','selection']);
    point(command.point,source,`${path}.point`,false,false);
    number(command.tolerance,`${path}.tolerance`,0,442);
    bool(command.connected,`${path}.connected`); selection(command.selection,`${path}.selection`); return;
  }
  if(kind==='clear-color'){
    const command=object(value,path,['kind','options','selection']);
    const options=object(command.options,`${path}.options`,['color','tolerance','connected','softness'],['point']);
    rgb(options.color,`${path}.options.color`);
    number(options.tolerance,`${path}.options.tolerance`,0,442);
    const connected=bool(options.connected,`${path}.options.connected`);
    number(options.softness,`${path}.options.softness`,0,442);
    if(connected&&options.point===undefined)invalid('BG_FIELD_REQUIRED',`${path}.options.point`);
    if(options.point!==undefined)point(options.point,source,`${path}.options.point`,false,true);
    selection(command.selection,`${path}.selection`); return;
  }
  const command=object(value,path,['kind','dx','dy','selection']);
  number(command.dx,`${path}.dx`,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER);
  number(command.dy,`${path}.dy`,Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER);
  const shapes=selection(command.selection,`${path}.selection`);
  if(shapes.length===0)invalid('BG_ARRAY_INVALID',`${path}.selection`);
}

export function validateManualCommands(value:unknown,image:ImageContext,path='manualCommands'):void{
  const source=context(image,path);
  array(value,path).forEach((command,index)=>manualCommand(command,source,`${path}[${index}]`));
}
