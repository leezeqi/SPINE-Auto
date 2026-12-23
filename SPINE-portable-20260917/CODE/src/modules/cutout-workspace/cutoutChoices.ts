import { ENGINE_DESCRIPTORS, getParameterSpecs } from '../cutout-processing';
import type { CutoutEngineId, CutoutRecipe, ParameterSpec } from '../cutout-processing/types';

type Choice = { value: string; engineId: CutoutEngineId; mode: CutoutRecipe['mode']; label: string; group: string; description: string };
const labels: Record<string, [string, string]> = {
  'foreground-unmix/global-unmix': ['全域色键与前景还原', '纯色背景'],
  'linear-chroma/multi-color': ['多色键与线性净色', '纯色背景'],
  'linear-luma/luminance': ['亮度遮罩与线性净色', '亮度与通道'],
  'timesheet-chroma/enhanced': ['全图平滑色键', '纯色背景'],
  'timesheet-chroma/classic': ['全图线性色键', '纯色背景'],
  'framekit-chroma/connected': ['多点连通去底', '区域去底'],
  'framekit-chroma/global': ['全图色键与边缘净色', '纯色背景'],
  'soft-channel-matte/connected': ['连通柔边去底', '区域去底'],
  'soft-channel-matte/global': ['全图柔边去底', '纯色背景'],
  'soft-channel-matte/channel': ['颜色通道遮罩', '亮度与通道'],
  'huajing-region-matte/external-background': ['外部背景与轮廓保护', '区域去底'],
  'huajing-region-matte/local-color-region': ['局部同色区去底', '区域去底'],
  'huajing-region-matte/strict-enclosed': ['封闭空白清理', '区域去底'],
  'frameronin-image-matte/chroma': ['单色背景软抠图', '纯色背景'],
  'frameronin-image-matte/white-erode': ['白底专用抠图', '亮度与通道'],
  'frameronin-image-matte/double-background': ['双背景差分还原', '双背景输入'],
  'frameronin-image-matte/region-connected': ['区域连通色键', '区域去底'],
  'frameronin-image-matte/region-dual-threshold': ['内外双容差色键', '区域去底'],
  'frameronin-image-matte/region-adaptive': ['大区域自适应色键', '区域去底'],
};

export const CUTOUT_CHOICES: readonly Choice[] = ENGINE_DESCRIPTORS.flatMap(engine => engine.modes.map((mode, index) => {
  const [label, group] = labels[`${engine.id}/${mode.value}`] ?? [mode.label, '其他算法'];
  return { value: index === 0 ? engine.id : `${engine.id}::${mode.value}`, engineId: engine.id, mode: mode.value, label, group, description: engine.description };
}));
export const CUTOUT_CHOICE_GROUPS = ['纯色背景', '区域去底', '亮度与通道', '双背景输入'];
export function choiceValue(engineId: string, recipe: CutoutRecipe | null): string {
  return recipe ? CUTOUT_CHOICES.find(value => value.engineId === recipe.engineId && value.mode === recipe.mode)?.value ?? engineId : engineId;
}
const commonKeys: Partial<Record<CutoutEngineId, string[]>> = {
  'framekit-chroma': ['samples', 'tolerance', 'colorTransition', 'edgeClean'],
  'timesheet-chroma': ['sample', 'tolerance', 'colorTransition', 'despillStrength'],
  'soft-channel-matte': ['backgroundColor', 'samples', 'tolerance', 'feather', 'channel', 'minThreshold', 'maxThreshold'],
  'huajing-region-matte': ['backgroundColor', 'backgroundTolerance', 'contourProtection', 'interiorTolerance'],
  'frameronin-image-matte': ['sample', 'backgroundColor', 'tolerance', 'smoothing', 'connectedTolerance'],
  'foreground-unmix': ['backgroundColor', 'tolerance', 'softness'],
  'linear-chroma': ['backgroundColors', 'threshold', 'softness', 'haloPixels'],
  'linear-luma': ['polarity', 'blackPoint', 'whitePoint', 'gamma'],
};
export function groupedParameters(recipe: CutoutRecipe): { common: readonly ParameterSpec[]; more: readonly ParameterSpec[] } {
  const specs = getParameterSpecs(recipe.engineId, recipe.mode);
  const keys = commonKeys[recipe.engineId] ?? [];
  return { common: specs.filter(spec => keys.includes(spec.key)), more: specs.filter(spec => !keys.includes(spec.key)) };
}
