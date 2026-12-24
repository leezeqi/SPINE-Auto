import type {
  CutoutEngineId,
  CutoutRecipe,
  CutoutStage,
  BuiltInRecipePresetId,
  EngineDescriptor,
  ParameterSpec,
  RasterSize,
  RecipePresetDescriptor,
  StagePresetId,
} from './types.ts';

export const ENGINE_DESCRIPTORS: readonly EngineDescriptor[] = Object.freeze([
  {
    id: 'foreground-unmix', label: '全域色键与前景还原',
    description: '按全图色差去除背景，再反算软边前景颜色；适合均匀白底或纯色底，会处理全图同色高光。',
    modes: [{ value: 'global-unmix', label: '全域前景还原' }],
  },
  {
    id: 'linear-chroma', label: '多色键与线性净色',
    description: '匹配多个背景色，生成透明过渡并在亮度线性空间还原边缘颜色；第一个取样色用于净色。',
    modes: [{ value: 'multi-color', label: '多色背景' }],
  },
  {
    id: 'linear-luma', label: '亮度遮罩与线性净色',
    description: '按亮度提取暗线或亮色特效，再处理边缘混色；白色材质需要保护。',
    modes: [{ value: 'luminance', label: '亮度去底' }],
  },
  {
    id: 'soft-channel-matte',
    label: '柔边与通道抠图',
    description: '连通或全图色键后依次执行边界柔化、高斯平滑、色幕精修、收边和羽化；也可按图像通道范围生成透明度。',
    modes: [{ value: 'connected', label: '边缘与采样点连通' }, { value: 'global', label: '全图柔边色键' }, { value: 'channel', label: '颜色通道遮罩' }],
  },
  {
    id: 'framekit-chroma',
    label: '多点色键抠图',
    description: '按采样点连通区域或全图色差生成透明度，并依次执行抑色、边缘收缩和边缘净色。',
    modes: [{ value: 'connected', label: '采样点连通' }, { value: 'global', label: '全图' }],
  },
  {
    id: 'timesheet-chroma',
    label: '全图色键抠图',
    description: '使用邻域平均取样、连续透明过渡和受色差窗口限制的抑色处理全图。',
    modes: [{ value: 'enhanced', label: '增强' }, { value: 'classic', label: '经典' }],
  },
  {
    id: 'huajing-region-matte',
    label: '轮廓保护抠图',
    description: '区分外部、局部和严格封闭色区，并保留轮廓保护、内扣、轮廓偏移与归组阶段。',
    modes: [
      { value: 'external-background', label: '外部背景' },
      { value: 'local-color-region', label: '局部同色区' },
      { value: 'strict-enclosed', label: '严格封闭区' },
    ],
  },
  {
    id: 'frameronin-image-matte',
    label: '色键与差分抠图',
    description: '提供单色背景、白色背景、双背景差分及三种区域色键方式。',
    modes: [
      { value: 'chroma', label: '单色背景' },
      { value: 'white-erode', label: '白色背景' },
      { value: 'double-background', label: '双背景差分' },
      { value: 'region-connected', label: '连通区域' },
      { value: 'region-dual-threshold', label: '内外双容差' },
      { value: 'region-adaptive', label: '大区域自适应' },
    ],
  },
]);

export const RECIPE_PRESET_DESCRIPTORS: readonly RecipePresetDescriptor[] = Object.freeze([
  {
    id: 'standard',
    label: '标准预设',
    description: '保留所选算法分支已核实的参考初值和处理顺序；取样点仍由当前图片决定。',
  },
  {
    id: 'fine-line-protection',
    label: '细线保护',
    description: '用于多点连通色键：保留标准容差与净色，关闭一像素空间收缩；外部背景和封闭同色区需要分别取样。',
    engineId: 'framekit-chroma',
    mode: 'connected',
    requiresAdditionalSamples: true,
  },
]);

export function getDefaultRecipe(
  engineId: CutoutEngineId,
  mode: CutoutRecipe['mode'],
  context: RasterSize = { width: 1, height: 1 },
): CutoutRecipe {
  const point = { x: Math.max(0, Math.min(context.width - 1, 0)), y: Math.max(0, Math.min(context.height - 1, 0)) };
  if (engineId === 'foreground-unmix') {
    assertMode(mode, ['global-unmix'], engineId);
    return { engineId, mode, preset: 'standard', parameters: { backgroundColor: [255, 255, 255], tolerance: 48, softness: 24 }, stages: [] };
  }
  if (engineId === 'linear-chroma') {
    assertMode(mode, ['multi-color'], engineId);
    return { engineId, mode, preset: 'standard', parameters: { backgroundColors: [[255, 255, 255]], threshold: 40, softness: 60, haloPixels: 0 }, stages: [] };
  }
  if (engineId === 'linear-luma') {
    assertMode(mode, ['luminance'], engineId);
    return { engineId, mode, preset: 'standard', parameters: { backgroundColor: [255, 255, 255], blackPoint: 0, whitePoint: 255, gamma: 1, strength: 1, polarity: 'auto', haloPixels: 0 }, stages: [] };
  }
  if (engineId === 'soft-channel-matte') {
    assertMode(mode, ['connected', 'global', 'channel'], engineId);
    return { engineId, mode, preset: 'standard', parameters: { backgroundColor: [255, 255, 255], samples: [], tolerance: 10, antiAlias: true, chromaKey: true, feather: 0, edgeShrink: 0, gaussianSigma: .8, boundaryBand: 2.5, channel: 'luminance', minThreshold: 0, maxThreshold: 255, invert: false }, stages: [] };
  }
  if (engineId === 'framekit-chroma') {
    assertMode(mode, ['connected', 'global'], engineId);
    return {
      engineId,
      mode,
      preset: 'standard',
      parameters: {
        samples: [{ ...point, color: [255, 255, 255] }],
        tolerance: 28,
        colorTransition: 14,
        smoothstep: true,
        despill: true,
        edgeTrim: 1,
        edgeClean: 'light',
      },
      stages: [],
    };
  }
  if (engineId === 'timesheet-chroma') {
    assertMode(mode, ['enhanced', 'classic'], engineId);
    return {
      engineId,
      mode,
      preset: 'standard',
      parameters: {
        sample: point,
        tolerance: 28,
        colorTransition: 14,
        smoothing: true,
        despill: true,
        despillStrength: 50,
        despillColorWindow: 22,
        sampleRadius: 6,
      },
      stages: [],
    };
  }
  if (engineId === 'huajing-region-matte') {
    assertMode(mode, ['external-background', 'local-color-region', 'strict-enclosed'], engineId);
    return {
      engineId,
      mode,
      preset: 'standard',
      parameters: {
        backgroundColor: [255, 255, 255],
        backgroundTolerance: 75,
        contourProtection: true,
        contourColor: [0, 0, 0],
        contourTolerance: 60,
        outerOffset: -1,
        groupingCloseIterations: 1,
        minimumArea: 100,
        interiorBackgroundColor: [255, 255, 255],
        interiorTolerance: 125,
        interiorProcessing: true,
        interiorContourProtection: true,
        interiorContourColor: [0, 0, 0],
        interiorContourTolerance: 100,
        interiorOffset: -1,
        interiorOffsetScope: 'whole-foreground',
        spatialSoftness: 0,
      },
      stages: [],
    };
  }
  assertMode(mode, ['chroma', 'white-erode', 'double-background', 'region-connected', 'region-dual-threshold', 'region-adaptive'], engineId);
  const doubleBackground = mode === 'double-background';
  return {
    engineId,
    mode,
    preset: 'standard',
    parameters: {
      sample: point,
      backgroundColor: mode === 'white-erode' || doubleBackground ? undefined : [0, 255, 0],
      tolerance: doubleBackground ? 70 : 35,
      smoothing: 34,
      despill: true,
      despillStrength: 75,
      erosion: 77,
      edgeContrast: doubleBackground ? 53 : 50,
      connectedTolerance: 80,
      interiorTolerance: 5,
      largeRegionArea: 20,
      largeRegionBonus: 40,
    },
    stages: [],
  };
}

export function getRecipePreset(
  engineId: CutoutEngineId,
  mode: CutoutRecipe['mode'],
  presetId: BuiltInRecipePresetId,
  context: RasterSize = { width: 1, height: 1 },
): CutoutRecipe {
  const recipe = getDefaultRecipe(engineId, mode, context);
  if (presetId === 'standard') return recipe;
  if (recipe.engineId !== 'framekit-chroma' || recipe.mode !== 'connected') {
    throw Object.assign(new Error('The fine-line protection preset is only available for connected multi-point chroma keying.'), { code: 'CUTOUT_PRESET_MODE_INVALID' });
  }
  recipe.preset = 'fine-line-protection';
  recipe.parameters.edgeTrim = 0;
  return recipe;
}

export function getParameterSpecs(engineId: CutoutEngineId, mode: CutoutRecipe['mode']): readonly ParameterSpec[] {
  void getDefaultRecipe(engineId, mode);
  if (engineId === 'foreground-unmix') return [
    spec('backgroundColor', '背景颜色', 'color', '在画布取色或选择要移除的底色。'),
    numberSpec('tolerance', '颜色容差', 0, 255, 1, 'color-distance', '全图最大通道距离的删除阈值。'),
    numberSpec('softness', '颜色软过渡', 1, 255, 1, 'color-distance', '同步透明度和前景颜色还原；参考初值24。'),
  ];
  if (engineId === 'linear-chroma') return [
    spec('backgroundColors', '背景取样色', 'colors', '最多5色；第一个颜色用于前景颜色还原。'),
    numberSpec('threshold', '颜色容差', 0, 442, 1, 'color-distance', '匹配任一背景色的欧氏色差阈值。'),
    numberSpec('softness', '颜色软过渡', 0, 442, 1, 'color-distance', '先生成软透明度，再执行线性空间前景颜色还原。'),
    numberSpec('haloPixels', '边缘收缩', 0, 20, 1, 'source-px', '对透明度做最小值滤波；较大值会削细线。'),
  ];
  if (engineId === 'linear-luma') return [
    selectSpec('polarity', '背景明暗', [['auto', '自动判断'], ['bright', '亮底保留暗线'], ['dark', '暗底保留亮部']], '决定亮度遮罩的方向。'),
    spec('backgroundColor', '背景颜色', 'color', '用于残留抑制与边缘前景还原。'),
    numberSpec('blackPoint', '黑场', 0, 254, 1, undefined, '亮度区间下限，必须小于白场。'),
    numberSpec('whitePoint', '白场', 1, 255, 1, undefined, '亮度区间上限，必须大于黑场。'),
    numberSpec('gamma', '中间调', .05, 10, .05, undefined, '调整亮度到透明度的非线性映射。'),
    numberSpec('strength', '遮罩强度', .01, 2, .01, undefined, '缩放亮度遮罩。'),
    numberSpec('haloPixels', '边缘收缩', 0, 20, 1, 'source-px', '透明度最小值滤波。'),
  ];
  if (engineId === 'soft-channel-matte') return [
    ...(mode === 'channel' ? [
      selectSpec('channel', '遮罩通道', [['red', '红'], ['green', '绿'], ['blue', '蓝'], ['luminance', '亮度'], ['saturation', '饱和度']], '从实际通道值生成透明度。'),
      numberSpec('minThreshold', '通道下限', 0, 255, 1, undefined, '保留区间下限，必须不大于上限。'),
      numberSpec('maxThreshold', '通道上限', 0, 255, 1, undefined, '保留区间上限，区间外通过软边转透明。'),
      spec('invert', '反转通道遮罩', 'boolean', '反转计算出的通道保留比例，仍与源透明度合成一次。'),
    ] : [
      spec('backgroundColor', '背景颜色', 'color', '用于边缘连通或全图的主背景色。'),
      spec('samples', '补充采样点', 'samples', '从当前源图读取实际点色，用于清除封闭同色背景；最多五点。'),
      numberSpec('tolerance', '背景容差', 0, 100, 1, 'percent', '映射为RGB最大色差的百分比。'),
      spec('antiAlias', '边界柔化与平滑', 'boolean', '执行空间和色差柔化，再执行高斯Alpha平滑。'),
      numberSpec('gaussianSigma', '平滑半径', 0, 3, .1, 'source-px', '开启平滑时有效；0跳过高斯阶段。'),
      numberSpec('boundaryBand', '边界处理范围', 1, 8, .5, 'source-px', '柔化与色幕精修作用的空间范围。'),
      spec('chromaKey', '色幕边缘精修', 'boolean', '识别主导色通道并清理边缘残色，中性白灰底不执行抑色。'),
    ]),
    numberSpec('edgeShrink', '收边距离', 0, 20, .5, 'source-px', '按距离变换向内削减透明度。'),
    numberSpec('feather', '边缘羽化', 0, 20, .5, 'source-px', '从透明边界向内做余弦透明度过渡。'),
  ];
  if (engineId === 'framekit-chroma') return [
    spec('samples', mode === 'connected' ? '连通采样点' : '背景取色', 'samples', '源图坐标与实际取样颜色；连通方式最多五点。'),
    numberSpec('tolerance', '容差', 0, 255, 1, 'color-distance', '原始 RGB 欧氏色差硬阈值。'),
    numberSpec('colorTransition', '颜色软过渡', 0, 30, 1, 'color-distance', '按容差倍数扩展颜色过渡，不是空间像素。'),
    spec('smoothstep', 'S 形过渡', 'boolean', '开启时以 smoothstep 计算软带透明度。'),
    spec('despill', '抑色', 'boolean', '降低取样背景色的主导通道。'),
    numberSpec('edgeTrim', '边缘收缩', 0, 5, 1, 'source-px', '按透明邻域和背景色差硬收边。'),
    selectSpec('edgeClean', '边缘净色', [['off', '关闭'], ['light', '轻'], ['strong', '强'], ['extra', '更强']], '只修改紧邻透明区的边缘 RGB。'),
  ];
  if (engineId === 'timesheet-chroma') return [
    spec('sample', '取样点', 'point', '以源图坐标为中心做邻域平均；透明像素不参与平均。'),
    numberSpec('sampleRadius', '取样半径', 0, 16, 1, 'source-px', '源图上的方形邻域半径。'),
    numberSpec('tolerance', '容差', 0, 120, 1, 'color-distance', '归一化 RGB 色差硬阈值。'),
    numberSpec('colorTransition', '颜色软过渡', 0, 60, 1, 'color-distance', '归一化 RGB 色差过渡宽度。'),
    spec('smoothing', '平滑过渡', 'boolean', '关闭时颜色软过渡不生效。'),
    spec('despill', '抑色', 'boolean', '降低背景色主导通道。'),
    numberSpec('despillStrength', '抑色强度', 0, 100, 1, 'percent', '边缘处的最大通道抑制比例。'),
    numberSpec('despillColorWindow', '抑色色差窗', 0, 255, 1, 'color-distance', '限制抑色作用的颜色距离，不是空间半径。'),
  ];
  if (engineId === 'huajing-region-matte') return huajingSpecs;
  return frameRoninSpecs(mode);
}

export function getDefaultStages(presetId: StagePresetId, context: RasterSize = { width: 1, height: 1 }): CutoutStage[] {
  void context;
  switch (presetId) {
    case '透明度增强与散点清理': return [
      { id: 'alpha-overlay', enabled: true, passes: 4 },
      { id: 'low-alpha-cleanup', enabled: true, threshold: 51 },
      { id: 'island-cleanup', enabled: true, minimumArea: 'reference-by-image-size', alphaThreshold: 51, connectivity: 8 },
    ];
    case '逐层收缩': return [{ id: 'layered-edge-erosion', enabled: true, iterations: 43, boundaryThreshold: 10, decrement: 22, dimRgb: true }];
    case '内描边': return [{ id: 'inner-stroke', enabled: true, width: 1, color: [0, 0, 0], transparentThreshold: 5 }];
    case '背景残色转黑': return [{ id: 'residual-to-black', enabled: true, colorDistance: 42, dominantDistance: 24, boundaryRadius: 2, alphaMin: 1 }];
    case '背景残色去色': return [{ id: 'residual-desaturate', enabled: true, colorDistance: 42, dominantDistance: 24, boundaryRadius: 2, alphaMin: 1 }];
    case '半透明转黑': return [{ id: 'semi-transparent-to-black', enabled: true, alphaMin: 1, alphaMax: 254 }];
    case '半透明实化': return [{ id: 'semi-transparent-solidify', enabled: true, alphaMin: 1, alphaMax: 254 }];
    case '线条清理': return [
      { id: 'line-alpha-cutoff', enabled: true, threshold: 8 },
      { id: 'line-sharpen', enabled: true, amount: 80 },
      { id: 'color-quantize', enabled: true, colors: 128 },
    ];
  }
}

export function getStageParameterSpecs(stageId: CutoutStage['id']): readonly ParameterSpec[] {
  const common: Record<CutoutStage['id'], readonly ParameterSpec[]> = {
    'chroma-edge-despill': [spec('color', '原色幕颜色', 'color', '适用于绿色或紫色幕；中性白色、灰色不会触发。'), numberSpec('boundaryRadius', '抑色范围', 1, 16, 1, 'source-px', '仅处理接近透明区的可见像素，包含不透明轮廓。'), numberSpec('luminanceLimit', '亮度上限', 0, 255, 1, undefined, '超过此亮度不处理，保护明亮皮肤和高光。'), numberSpec('strength', '抑色强度', 0, 100, 1, 'percent', '降低超出的绿或紫通道，保留Alpha。')],
    'edge-sharpen': [numberSpec('factor', '锐化系数', 0, 10, .1, undefined, '使用RGB卷积增强对比，保留Alpha；可结合选区限定处理范围，0不锐化。')],
    'edge-color-to-alpha': [spec('color', '混入的背景色', 'color', '将混入边缘的背景色转换为透明度，同时重建RGB；白底素材用白色。'), numberSpec('boundaryRadius', '边缘范围', 1, 16, 1, 'source-px', '只处理靠近现有透明区的像素，内部高光不受影响。'), numberSpec('strength', '去污染强度', 0, 100, 1, 'percent', '0保留输入，100使用颜色转透明结果；保持柔和边缘，不写入实色描边。')],
    'alpha-overlay': [numberSpec('passes', '叠加次数', 1, 8, 1, 'passes', '每次从冻结输入重算，标准值为 4 次。')],
    'low-alpha-cleanup': [numberSpec('threshold', 'Alpha 阈值', 0, 255, 1, 'alpha', '严格低于阈值的像素清为透明。')],
    'island-cleanup': [numberSpec('alphaThreshold', '前景 Alpha 阈值', 0, 255, 1, 'alpha', '达到阈值的八连通像素参与面积判断。'), numberSpec('minimumArea', '最小面积', 0, 16000000, 1, 'px²', '小于该源像素面积的独立区域清除；标准预设按图像尺寸取 12/16/20。')],
    'layered-edge-erosion': [numberSpec('iterations', '收缩遍数', 0, 56, 1, 'passes', '每遍只削当前透明边界一层。'), numberSpec('boundaryThreshold', '背景 Alpha 门槛', 0, 255, 1, 'alpha', '邻域不高于此值时视为透明边界。'), numberSpec('decrement', '单遍 Alpha 减量', 1, 255, 1, 'alpha', '标准值 22。'), spec('dimRgb', '同步压暗 RGB', 'boolean', '开启时保留参考预设的 RGB 同比压暗行为。')],
    'inner-stroke': [numberSpec('width', '描边宽度', 0, 20, 1, 'source-px', '从透明边界向前景内部传播。'), spec('color', '描边颜色', 'color', '写入描边区的 RGB。'), numberSpec('transparentThreshold', '透明门槛', 0, 255, 1, 'alpha', '不高于此值的像素作为透明边界种子。')],
    'residual-to-black': residueSpecs,
    'residual-desaturate': residueSpecs,
    'semi-transparent-to-black': alphaRangeSpecs,
    'semi-transparent-solidify': alphaRangeSpecs,
    'line-alpha-cutoff': [numberSpec('threshold', '透明清理', 0, 80, 1, 'alpha', 'Alpha 不高于该值时设为 0。')],
    'line-sharpen': [numberSpec('amount', '线条锐化', 0, 300, 5, 'percent', '对 RGBA 做半径 1 的非原位反锐化。')],
    'color-quantize': [numberSpec('colors', '最大颜色数', 2, 256, 1, undefined, '对可见 RGB 做确定性中位切分量化，保留真实 Alpha。')],
  };
  return common[stageId];
}

const huajingSpecs: readonly ParameterSpec[] = [
  spec('backgroundColor', '背景取色', 'color', '背景区域的实际 RGB。'),
  numberSpec('backgroundTolerance', '背景色距', 0, 255, 1, 'color-distance', '背景候选的原始 RGB 欧氏距离。'),
  spec('contourProtection', '外轮廓保护', 'boolean', '在删除与形态学后优先恢复匹配的轮廓像素。'),
  spec('contourColor', '外轮廓颜色', 'color', '用于自动保护的外轮廓 RGB。'),
  numberSpec('contourTolerance', '外轮廓容差', 0, 255, 1, 'color-distance', '外轮廓保护色差。'),
  numberSpec('outerOffset', '外轮廓扩缩', -5, 10, 1, 'source-px', '正值扩展前景，负值收缩前景。'),
  numberSpec('groupingCloseIterations', '归组闭运算', 0, 5, 1, 'passes', '只用于组件归组和面积判断，不写入新增像素。'),
  numberSpec('minimumArea', '最小区域面积', 0, 16000000, 1, 'px²', '按归组后的八连通区域过滤。'),
  spec('interiorProcessing', '内部背景清理', 'boolean', '使用完整图域连通判断删除严格封闭背景。'),
  spec('interiorBackgroundColor', '内部背景色', 'color', '内部清理的实际 RGB。'),
  numberSpec('interiorTolerance', '内部背景色距', 0, 255, 1, 'color-distance', '内部背景候选色差。'),
  spec('interiorContourProtection', '内部轮廓保护', 'boolean', '保护匹配的孔边轮廓。'),
  spec('interiorContourColor', '内部轮廓颜色', 'color', '内部轮廓保护 RGB。'),
  numberSpec('interiorContourTolerance', '内部轮廓容差', 0, 255, 1, 'color-distance', '内部轮廓保护色差。'),
  numberSpec('interiorOffset', '内部轮廓扩缩', -5, 10, 1, 'source-px', '正值扩展前景，负值扩展透明孔。'),
  selectSpec('interiorOffsetScope', '内部扩缩范围', [['hole-boundary', '只作用孔边'], ['whole-foreground', '整个剩余前景']], '明确区分修正版孔边作用域与参考兼容作用域。'),
  numberSpec('spatialSoftness', '空间软边', 0, 8, 1, 'source-px', '从透明边界向内生成真实空间 Alpha 过渡。'),
];

const residueSpecs: readonly ParameterSpec[] = [
  numberSpec('colorDistance', '残色色差', 0, 255, 1, 'color-distance', '判断中性色明度或彩色幕布强度。'),
  numberSpec('dominantDistance', '主色差', 0, 255, 1, 'color-distance', '区分中性色与彩色背景。'),
  numberSpec('boundaryRadius', '边界范围', 1, 16, 1, 'source-px', '只处理透明边界外扩范围内的半透明像素。'),
  numberSpec('alphaMin', '最低 Alpha', 0, 255, 1, 'alpha', '低于该值的像素不处理。'),
];

const alphaRangeSpecs: readonly ParameterSpec[] = [
  numberSpec('alphaMin', '最低 Alpha', 0, 255, 1, 'alpha', '包含下界。'),
  numberSpec('alphaMax', '最高 Alpha', 0, 255, 1, 'alpha', '包含上界。'),
];

function frameRoninSpecs(mode: CutoutRecipe['mode']): readonly ParameterSpec[] {
  if (mode === 'double-background') return [
    numberSpec('tolerance', '差分容差', 50, 100, 1, 'percent', '控制白底与黑底差分到 Alpha 的比例。'),
    numberSpec('edgeContrast', '边缘对比', 50, 100, 1, 'percent', '控制差分 Alpha 的 gamma 曲线。'),
  ];
  if (mode === 'white-erode') return [
    numberSpec('tolerance', '白底容差', 5, 100, 1, 'percent', '映射到白色程度阈值 0.57–0.95。'),
    numberSpec('smoothing', '边缘平滑', 5, 100, 1, 'percent', '映射到白色程度 smoothstep 软带。'),
    numberSpec('erosion', '最小值收缩', 0, 100, 1, 'percent', '映射为最多 5 遍 3×3 Alpha 最小值。'),
  ];
  if (mode === 'chroma') return [
    spec('sample', '取样点', 'point', '源图坐标；可用明确背景颜色覆盖。'),
    spec('backgroundColor', '背景颜色', 'color', '单色背景 RGB。'),
    numberSpec('tolerance', '容差', 5, 100, 1, 'color-distance', '原始 RGB 欧氏色差硬阈值。'),
    numberSpec('smoothing', '边缘平滑', 5, 100, 1, 'percent', '映射为 56–170 的 RGB 色差软带。'),
    spec('despill', '抑色', 'boolean', '去饱和并抑制绿或蓝主通道。'),
    numberSpec('despillStrength', '抑色强度', 5, 100, 1, 'percent', '单色背景边缘抑色强度。'),
    numberSpec('erosion', '最小值收缩', 0, 100, 1, 'percent', '映射为最多 5 遍 3×3 Alpha 最小值。'),
  ];
  return [
    spec('sample', '连通起点', 'point', '源图坐标，替代固定左上角取样。'),
    spec('backgroundColor', '背景颜色', 'color', '区域色键 RGB。'),
    numberSpec('connectedTolerance', '外部连通容差', 0, 255, 1, 'color-distance', '四连通背景区域的原始 RGB 色差。'),
    ...(mode === 'region-connected' ? [] : [
      numberSpec('interiorTolerance', '非连通容差', 0, 255, 1, 'color-distance', '非连通区域的基础色差。'),
      numberSpec('smoothing', '颜色软过渡', 0, 100, 1, 'color-distance', '非空间 RGB 色差过渡。'),
    ]),
    ...(mode === 'region-adaptive' ? [
      numberSpec('largeRegionArea', '大区域面积', 0, 16000000, 1, 'px²', '严格大于该面积时使用附加容差。'),
      numberSpec('largeRegionBonus', '大区域附加容差', 0, 255, 1, 'color-distance', '仅大区域增加的色差。'),
    ] : []),
  ];
}

function spec(key: string, label: string, kind: ParameterSpec['kind'], description: string): ParameterSpec {
  return { key, label, kind, description };
}

function numberSpec(
  key: string,
  label: string,
  minimum: number,
  maximum: number,
  step: number,
  unit: ParameterSpec['unit'],
  description: string,
): ParameterSpec {
  return { key, label, kind: 'number', minimum, maximum, step, ...(unit ? { unit } : {}), description };
}

function selectSpec(key: string, label: string, options: Array<[string, string]>, description: string): ParameterSpec {
  return { key, label, kind: 'select', options: options.map(([value, optionLabel]) => ({ value, label: optionLabel })), description };
}

function assertMode<T extends string>(mode: string, allowed: readonly T[], engineId: CutoutEngineId): asserts mode is T {
  if (!allowed.includes(mode as T)) throw Object.assign(new Error(`${mode} is not a mode of ${engineId}.`), { code: 'CUTOUT_MODE_INVALID' });
}
