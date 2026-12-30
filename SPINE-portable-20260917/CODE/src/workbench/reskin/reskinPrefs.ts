import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import {
  IMAGE_QUALITIES,
  IMAGE_RESOLUTIONS,
  type ImageDetail,
  type ImageQuality,
} from '../../domain/api-settings/imageDetail';
import type { PoseHead, ReskinWiden, SheetPlan } from '../../modules/reskin/core/contracts.ts';
import type { TemplatePartView } from '../../modules/template-index/staticTemplateContracts';
import {
  DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
  DEFAULT_UI_STYLE_PRESET_ID,
  normalizeReskinStylePresetId,
  type ReskinStylePresetId,
} from '../../modules/reskin/core/stylePresets.ts';
import type { ReskinRunRecord } from '../../modules/reskin/storage';
import { splitKey } from '../../modules/reskin/templateLibrary';
import type { RevisitStep } from './RunSteps';

export type SessionBootstrap = Promise<'absent' | 'established' | 'failed'>;

export type ViewUrls = {
  runId: string;
  sheets: Array<{
    original: string;
    templateOriginal: string;
    poseDecomposed: string;
    current: string;
    plan?: SheetPlan;
  }>;
  thumbs: Record<string, string>;
  design: string;
  pose: string;
  designs: Record<number, string>;
  poses: Record<number, string>;
  poseTemplate: string;
  multiViewPanels?: Array<{
    viewGroupId: string;
    view: TemplatePartView;
    label: string;
    guideUrl: string;
    poseUrl: string;
    requestIndex: number | null;
    isStandalone: boolean;
  }>;
};

export type OwnKind = 'design' | 'pose';
export type ComposerMode = 'single' | 'batch';
export const OWN_NAMES: Record<OwnKind, string> = { design: '三视图', pose: '同姿势图' };
export const EMPTY_EARLY_NOTES: Readonly<Record<OwnKind, string>> = { design: '', pose: '' };

export const LAST_TEMPLATE_KEY = 'spine-reskin-last-template';
export const LAST_MODEL_KEY = 'spine-reskin-last-model';
export const LAST_DETAIL_KEY = 'spine-reskin-last-detail';
export const LAST_AUTO_KEY = 'spine-reskin-last-auto';
export const LAST_STYLE_PRESET_KEY = 'spine-reskin-style-preset';
export const LAST_CUSTOM_STYLE_KEY = 'spine-reskin-custom-style-prompt';

export const WIDEN_TEXT: Record<Exclude<ReskinWiden['reason'], 'ok'>, string> = {
  'none-needed': '同姿势图里的衣服没有超出模板的轮廓，不用加宽。',
  'pose-mismatch': '同姿势图和模板对不上，这次衣服沿用模板的轮廓。',
  failed: '这次没能算出哪里要加宽，衣服沿用模板的轮廓。',
};

export const timeText = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const runNameOf = (run: ReskinRunRecord) => run.templateName ?? splitKey(run.templateId).name;
export const firstImage = (files: FileList | null | undefined) => [...(files ?? [])].find((file) => file.type.startsWith('image/')) ?? null;
export const REVISIT_NAMES: Record<RevisitStep, string> = { design: '三视图', pose: '同姿势图', sheets: '部件版' };
export const modelKeyOf = (model: HostGenerationModelChoice) => `${model.providerId}/${model.remoteModelId}`;
export const readLastModel = () => { try { return window.localStorage.getItem(LAST_MODEL_KEY) ?? ''; } catch { return ''; } };
export const QUALITY_TEXT: Record<ImageQuality, string> = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

export function readLastDetail(): ImageDetail {
  const fallback: ImageDetail = { resolution: '2K', quality: 'auto' };
  try {
    const { resolution, quality } = JSON.parse(window.localStorage.getItem(LAST_DETAIL_KEY) ?? '{}') as Partial<ImageDetail>;
    return {
      resolution: IMAGE_RESOLUTIONS.find((entry) => entry === resolution) ?? fallback.resolution,
      quality: IMAGE_QUALITIES.find((entry) => entry === quality) ?? fallback.quality,
    };
  } catch {
    return fallback;
  }
}

export const readLastTemplate = () => { try { return window.localStorage.getItem(LAST_TEMPLATE_KEY) ?? ''; } catch { return ''; } };
export const readLastAuto = () => { try { return window.localStorage.getItem(LAST_AUTO_KEY) === '1'; } catch { return false; } };

export const readLastStylePreset = (): ReskinStylePresetId => {
  try {
    return normalizeReskinStylePresetId(window.localStorage.getItem(LAST_STYLE_PRESET_KEY), DEFAULT_UI_STYLE_PRESET_ID);
  } catch {
    return DEFAULT_UI_STYLE_PRESET_ID;
  }
};

export const readLastCustomStylePrompt = (): string => {
  try {
    return window.localStorage.getItem(LAST_CUSTOM_STYLE_KEY) ?? DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT;
  } catch {
    return DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT;
  }
};

export function poseHeadText(head: PoseHead | null | undefined): string {
  if (head?.blocked) return '没能安全识别出完整的脸（可能有刀疤、遮挡、胡须或特殊肤色），已保留原图未改动。建议点「再画一次」。';
  if (head?.turn && head.changed) return '已按你的要求翻转头部（仅局部补救，若接缝或朝向不自然建议点「再画一次」）。';
  if (head?.turned && !head.turn) return '模型把头画反了，先翻了过来，看着可能有点歪。介意的话点「再画一次」。';
  if (head?.enlarged) return '模型把头画小了，已经放大到模板的大小，没有花请求。';
  return '当前显示模型原图（未自动改动头部）。朝向不对可点「头左右翻转」局部补救，或直接「再画一次」。';
}

export function earlyVersionLabel(list: Array<{ index: number; uploaded?: boolean }>, entry: { index: number; uploaded?: boolean }): string {
  if (entry.uploaded) {
    const uploaded = list.filter((item) => item.uploaded);
    return uploaded.length > 1 ? `我上传的 ${uploaded.indexOf(entry) + 1}` : '我上传的';
  }
  const drawn = list.filter((item) => !item.uploaded);
  return `第 ${drawn.indexOf(entry) + 1} 张`;
}

export function downloadBlobFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
