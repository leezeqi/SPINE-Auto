import type { ImageQuality, ImageResolution } from './imageDetail.ts';

export const IDRAW_PROVIDER_ID = 'idraw-personal' as const;
export const IDRAW_PROVIDER_PROFILE_ID = 'idraw' as const;
export const IDRAW_PROVIDER_NAME = '小绘（个人额度）' as const;
export const IDRAW_MANIFEST_REVISION = 'idraw-catalog-v1' as const;
export const IDRAW_DEFAULT_MODEL_ID = 'idraw-gpt-image-2.5-sunburst' as const;
export const IDRAW_REQUEST_CODEC_ID = 'idraw-schedule-v1' as const;
export const IDRAW_RESULT_CODEC_ID = 'idraw-task-poll-v1' as const;

export type IdrawOuValue = '' | 'sanguosha' | 'fengqu' | 'waibao';

export const IDRAW_OU_OPTIONS: ReadonlyArray<{ value: IdrawOuValue; label: string }> = Object.freeze([
  { value: '', label: '公司域账号' },
  { value: 'sanguosha', label: '三国杀' },
  { value: 'fengqu', label: '凤趣' },
  { value: 'waibao', label: '外包' },
]);

export type IdrawModelFamily = 'gpt' | 'gemini' | 'qwen';
export type IdrawProductOperation = 'text-to-image' | 'image-edit';

export interface IdrawImageModelSpec {
  readonly remoteModelId: string;
  readonly displayName: string;
  readonly shortName: string;
  readonly family: IdrawModelFamily;
  readonly endpointPath: string;
  readonly payloadKey: string;
  readonly action: number;
  readonly textOnlyAction?: number;
  readonly operations: readonly IdrawProductOperation[];
  readonly maxReferenceCount: number;
  readonly supportedSizes: readonly string[];
  readonly supportsAlpha: boolean | null;
  readonly resolutions: readonly ImageResolution[];
  readonly qualities: readonly ImageQuality[];
  /** True only when live-tested against idrawweb.dobest.com; unverified slots stay listed for visibility without exposing broken actions. */
  readonly ready: boolean;
  readonly pendingNote?: string;
}

const SPINE_SIZES = ['1024x1024', '1024x1536', '1536x1024'] as const;
const GPT_SIZES = ['auto', ...SPINE_SIZES] as const;
const GPT_25_QUALITIES: readonly ImageQuality[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];

export const IDRAW_IMAGE_MODELS: readonly IdrawImageModelSpec[] = Object.freeze([
  {
    remoteModelId: 'idraw-gpt-image-2.5-sunburst',
    displayName: 'GPT Image 2.5 Sunburst',
    shortName: '2.5 Sunburst',
    family: 'gpt',
    endpointPath: '/front/api/schedule/v1/gpt/photo/add',
    payloadKey: 'gpt_image_25_sunburst',
    action: 2,
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    supportedSizes: GPT_SIZES,
    supportsAlpha: true,
    resolutions: ['1K', '2K', '4K'],
    qualities: GPT_25_QUALITIES,
    ready: true,
  },
  {
    remoteModelId: 'idraw-gpt-image-2.5-flare',
    displayName: 'GPT Image 2.5 Flare',
    shortName: '2.5 Flare',
    family: 'gpt',
    endpointPath: '/front/api/schedule/v1/gpt/photo/add',
    payloadKey: 'gpt_image_25_flare',
    action: 1,
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    supportedSizes: GPT_SIZES,
    supportsAlpha: true,
    resolutions: ['1K', '2K', '4K'],
    qualities: GPT_25_QUALITIES,
    ready: true,
  },
  {
    remoteModelId: 'idraw-banana-pro',
    displayName: 'Nano Banana Pro',
    shortName: 'Nano Banana Pro',
    family: 'gemini',
    endpointPath: '/front/api/schedule/v1/gemini/photo/add',
    payloadKey: 'banana_pro',
    action: 1,
    textOnlyAction: 0,
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    supportedSizes: SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    qualities: [],
    ready: true,
  },
  {
    remoteModelId: 'idraw-qwen-image-3.0',
    displayName: 'Qwen-Image-3.0',
    shortName: 'Qwen-Image-3.0',
    family: 'qwen',
    endpointPath: '/front/api/schedule/v1/qwen/photo/add',
    payloadKey: 'qwen_image3',
    action: 1,
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    supportedSizes: SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    qualities: [],
    ready: false,
    pendingNote: '待实测 /front/api/schedule/v1/qwen/photo/desc 确认 action、字段与参考图上限后启用',
  },
  {
    remoteModelId: 'idraw-qwen-image-3.0-pro',
    displayName: 'Qwen-Image-3.0 Pro',
    shortName: 'Qwen-Image-3.0 Pro',
    family: 'qwen',
    endpointPath: '/front/api/schedule/v1/qwen/photo/add',
    payloadKey: 'qwen_image3pro',
    action: 1,
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    supportedSizes: SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    qualities: [],
    ready: false,
    pendingNote: '待实测 /front/api/schedule/v1/qwen/photo/desc 确认 action、字段与参考图上限后启用',
  },
]);

const MODEL_BY_ID = new Map(IDRAW_IMAGE_MODELS.map((model) => [model.remoteModelId, model]));

export function findIdrawImageModel(remoteModelId: string): IdrawImageModelSpec | null {
  return MODEL_BY_ID.get(String(remoteModelId ?? '').trim()) ?? null;
}

export function isIdrawRemoteModelId(remoteModelId: string): boolean {
  return MODEL_BY_ID.has(String(remoteModelId ?? '').trim());
}

export function readyIdrawImageModels(operation?: IdrawProductOperation): readonly IdrawImageModelSpec[] {
  return IDRAW_IMAGE_MODELS.filter((model) => model.ready && (!operation || model.operations.includes(operation)));
}

export function idrawBindingIdFor(remoteModelId: string, operation: IdrawProductOperation): string {
  return `idraw-${remoteModelId}-${operation}`;
}

export function idrawOperationProfileIdFor(family: IdrawModelFamily): string {
  return `idraw.${family}.photo-add.v1`;
}

export function idrawLocalModelIdFor(remoteModelId: string): string {
  return `model.image.idraw.${remoteModelId}`;
}

export function idrawReskinModelIssue(remoteModelId: string): string | null {
  const model = findIdrawImageModel(remoteModelId);
  if (!model) return null;
  if (!model.ready) return model.pendingNote ?? '小绘该型号尚未完成参数实测';
  if (!model.operations.includes('image-edit')) return '只能文字生图，不能照参考图改图';
  if (model.maxReferenceCount < 4) return `最多收 ${model.maxReferenceCount} 张参考图，换皮需要 4 张`;
  if (SPINE_SIZES.some((size) => !model.supportedSizes.includes(size))) return '改图时不能指定出图尺寸';
  return null;
}
