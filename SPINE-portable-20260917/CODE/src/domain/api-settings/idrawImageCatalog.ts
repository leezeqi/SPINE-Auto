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

export type IdrawModelFamily = 'gpt' | 'gemini' | 'jimeng' | 'qwen' | 'youchuan' | 'unknown';
export type IdrawProductOperation = 'text-to-image' | 'image-edit';

export const IDRAW_FAMILY_LABELS: Readonly<Record<IdrawModelFamily, string>> = Object.freeze({
  gpt: 'GPT 绘画',
  gemini: 'Gemini 绘画',
  jimeng: '即梦绘画',
  qwen: 'Qwen 绘画',
  youchuan: '悠船绘画',
  unknown: '新发现系列',
});

export const IDRAW_FAMILY_ORDER: readonly IdrawModelFamily[] = Object.freeze([
  'gpt',
  'gemini',
  'jimeng',
  'qwen',
  'youchuan',
  'unknown',
]);

export const DEFAULT_IDRAW_ENABLED_MODEL_IDS: readonly string[] = Object.freeze([
  'idraw-gpt-image-2.5-sunburst',
  'idraw-gpt-image-2.5-flare',
  'idraw-banana-pro',
]);

export interface IdrawBackgroundValues {
  readonly transparent: string;
  readonly opaque: string;
  readonly auto?: string;
}

export interface IdrawSchemaFieldHints {
  readonly sizeMode?: 'adaptive-ratio' | 'resolution-aspect' | 'youchuan';
  readonly hasModelField?: boolean;
  readonly modelDefault?: string;
  readonly hasNField?: boolean;
  readonly hasOptimizePrompt?: boolean;
  readonly hasWatermark?: boolean;
  readonly hasEnableThinking?: boolean;
  readonly hasThinking?: boolean;
}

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
  /** Max prompt characters enforced by Xiaohui backend schema (`prompt.max_len`). */
  readonly maxPromptChars?: number;
  readonly supportedSizes: readonly string[];
  readonly supportsAlpha: boolean | null;
  readonly resolutions: readonly ImageResolution[];
  readonly qualities: readonly ImageQuality[];
  /** Raw upstream model ID from Xiaohui schema or note (e.g. doubao-seedream-5-5-261028). */
  readonly upstreamModelId?: string;
  /** Short model description from Xiaohui catalog. */
  readonly description?: string;
  /** Wire values accepted by the model's background field (e.g. transparent/opaque or 透明/不透明). */
  readonly backgroundValues?: IdrawBackgroundValues;
  readonly supportsLayerDecomposition?: boolean;
  readonly supportsHd?: boolean;
  readonly supportsEditMode?: boolean;
  readonly resolutionWireValues?: readonly string[];
  readonly qualityWireValues?: readonly string[];
  readonly schemaFieldHints?: IdrawSchemaFieldHints;
  /** True when callable by the current iDraw adapter and not disabled on server. */
  readonly ready: boolean;
  /** True when Xiaohui marks the model disabled/deprecated in its live catalog. */
  readonly disabledOnServer?: boolean;
  /** True when newly discovered on the latest pull. */
  readonly isNew?: boolean;
  readonly source?: 'builtin' | 'pulled';
  readonly pendingNote?: string;
}

export const IDRAW_SPINE_SIZES = ['1024x1024', '1024x1536', '1536x1024'] as const;
export const IDRAW_GPT_SIZES = ['auto', ...IDRAW_SPINE_SIZES] as const;
const GPT_25_QUALITIES: readonly ImageQuality[] = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'];
const GPT_2_QUALITIES: readonly ImageQuality[] = ['auto', 'low', 'medium', 'high'];

export const IDRAW_IMAGE_MODELS: readonly IdrawImageModelSpec[] = Object.freeze([
  // ── GPT 绘画 ──
  {
    remoteModelId: 'idraw-gpt-image-2.5-sunburst',
    displayName: 'GPT Image 2.5 Sunburst',
    shortName: '2.5 Sunburst',
    family: 'gpt',
    endpointPath: '/front/api/schedule/v1/gpt/photo/add',
    payloadKey: 'gpt_image_25_sunburst',
    action: 2,
    upstreamModelId: 'gpt-image-2.5-sunburst',
    description: '质量优先基础模型：画质高于 GPT Image 2，支持精细编辑',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 4000,
    supportedSizes: IDRAW_GPT_SIZES,
    supportsAlpha: true,
    backgroundValues: { transparent: 'transparent', opaque: 'opaque' },
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['auto', '1k', '2k', '4k'],
    qualities: GPT_25_QUALITIES,
    qualityWireValues: ['low', 'medium', 'high', 'xhigh', 'max'],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'gpt-image-2.5-sunburst' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-gpt-image-2.5-flare',
    displayName: 'GPT Image 2.5 Flare',
    shortName: '2.5 Flare',
    family: 'gpt',
    endpointPath: '/front/api/schedule/v1/gpt/photo/add',
    payloadKey: 'gpt_image_25_flare',
    action: 1,
    upstreamModelId: 'gpt-image-2.5-flare',
    description: '速度优先小模型：出图更快，画质约等于 GPT Image 2',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 4000,
    supportedSizes: IDRAW_GPT_SIZES,
    supportsAlpha: true,
    backgroundValues: { transparent: 'transparent', opaque: 'opaque' },
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['auto', '1k', '2k', '4k'],
    qualities: GPT_25_QUALITIES,
    qualityWireValues: ['low', 'medium', 'high', 'xhigh', 'max'],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'gpt-image-2.5-flare' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-gpt-image-2',
    displayName: 'GPT Image 2',
    shortName: 'GPT Image 2',
    family: 'gpt',
    endpointPath: '/front/api/schedule/v1/gpt/photo/add',
    payloadKey: 'gpt_image_2',
    action: 0,
    upstreamModelId: 'gpt-image-2',
    description: '旗舰图像生成模型，画质更高更精细',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 4000,
    supportedSizes: IDRAW_GPT_SIZES,
    supportsAlpha: true,
    backgroundValues: { transparent: 'transparent', opaque: 'opaque', auto: 'auto' },
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['auto', '1k', '2k', '4k'],
    qualities: GPT_2_QUALITIES,
    qualityWireValues: ['low', 'medium', 'high'],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true },
    ready: true,
    source: 'builtin',
  },
  // ── Gemini 绘画 ──
  {
    remoteModelId: 'idraw-banana-pro',
    displayName: 'Nano Banana Pro',
    shortName: 'Nano Banana Pro',
    family: 'gemini',
    endpointPath: '/front/api/schedule/v1/gemini/photo/add',
    payloadKey: 'banana_pro',
    action: 1,
    upstreamModelId: 'gemini-3-pro-image-preview',
    description: '专为专业资产制作而设计，利用高级推理功能呈现高保真文本',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['1K', '2K', '4K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'resolution-aspect', hasThinking: true },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-banana-2',
    displayName: 'Nano Banana 2',
    shortName: 'Nano Banana 2',
    family: 'gemini',
    endpointPath: '/front/api/schedule/v1/gemini/photo/add',
    payloadKey: 'banana_2',
    action: 0,
    upstreamModelId: 'gemini-3.1-flash-image-preview',
    description: '高效版本，针对速度和高用量开发者使用情形进行了优化',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['1K', '2K', '4K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'resolution-aspect', hasThinking: true },
    ready: true,
    source: 'builtin',
  },
  // ── 即梦绘画 ──
  {
    remoteModelId: 'idraw-jimeng-5.5',
    displayName: '即梦 图片 5.5',
    shortName: '即梦 5.5',
    family: 'jimeng',
    endpointPath: '/front/api/schedule/v2/jimeng/photo/add',
    payloadKey: 'ark55_gen_img',
    action: 6,
    upstreamModelId: 'doubao-seedream-5-5-261028',
    description: '多轮编辑一致、原生透明素材、精细图片分层',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 10,
    maxPromptChars: 1000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: true,
    backgroundValues: { transparent: '透明', opaque: '不透明', auto: '自动' },
    supportsLayerDecomposition: true,
    resolutions: ['1K', '2K'],
    resolutionWireValues: ['1k', '1.5k', '2k'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'doubao-seedream-5-5-261028' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-jimeng-5.0-pro',
    displayName: '即梦 图片 5.0 Pro',
    shortName: '即梦 5.0 Pro',
    family: 'jimeng',
    endpointPath: '/front/api/schedule/v2/jimeng/photo/add',
    payloadKey: 'ark5_pro_gen_img',
    action: 5,
    upstreamModelId: 'doubao-seedream-5-0-pro-260628',
    description: '高精度专业版，仅生成单图',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 10,
    maxPromptChars: 1000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    resolutionWireValues: ['1k', '2k'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'doubao-seedream-5-0-pro-260628', hasOptimizePrompt: true },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-jimeng-4.0',
    displayName: '即梦 图片 4.0',
    shortName: '即梦 4.0',
    family: 'jimeng',
    endpointPath: '/front/api/schedule/v2/jimeng/photo/add',
    payloadKey: 'ark4_gen_img',
    action: 2,
    upstreamModelId: 'doubao-seedream-4-0-250828',
    description: '超强主体一致性，支持多参考图、组图生成',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 14,
    maxPromptChars: 1000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K', '4K'],
    resolutionWireValues: ['1k', '2k', '4k'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'doubao-seedream-4-0-250828', hasOptimizePrompt: true },
    ready: true,
    source: 'builtin',
  },
  // ── Qwen 绘画 ──
  {
    remoteModelId: 'idraw-qwen-image-3.0',
    displayName: 'Qwen-Image-3.0',
    shortName: 'Qwen-Image-3.0',
    family: 'qwen',
    endpointPath: '/front/api/schedule/v1/qwen/photo/add',
    payloadKey: 'qwen_image3',
    action: 0,
    upstreamModelId: 'qwen-image-3.0',
    description: '高质量文生图与自然语言编辑，灵活 1K/2K 输出（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    resolutionWireValues: ['1k', '2k'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'qwen-image-3.0', hasNField: true, hasWatermark: true, hasEnableThinking: true },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-qwen-image-3.0-pro',
    displayName: 'Qwen-Image-3.0 Pro',
    shortName: 'Qwen-Image-3.0 Pro',
    family: 'qwen',
    endpointPath: '/front/api/schedule/v1/qwen/photo/add',
    payloadKey: 'qwen_image3pro',
    action: 1,
    upstreamModelId: 'qwen-image-3.0-pro',
    description: 'Qwen 3.0 专业版，质量更高（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K', '2K'],
    resolutionWireValues: ['1k', '2k'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'adaptive-ratio', hasModelField: true, modelDefault: 'qwen-image-3.0-pro', hasNField: true, hasWatermark: true, hasEnableThinking: true },
    ready: true,
    source: 'builtin',
  },
  // ── 悠船绘画（Midjourney / Niji）──
  {
    remoteModelId: 'idraw-youchuan-v8.2',
    displayName: '悠船 Model V8.2',
    shortName: '悠船 V8.2',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'v8.2',
    action: 0,
    upstreamModelId: 'youchuan-v8.2',
    description: '原生 2K · 4档细节 · 指令编辑与文本渲染增强',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    maxPromptChars: 1024,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    supportsHd: true,
    supportsEditMode: true,
    resolutions: ['1K', '2K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-v8.1',
    displayName: '悠船 Model V8.1',
    shortName: '悠船 V8.1',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'v8.1',
    action: 0,
    upstreamModelId: 'youchuan-v8.1',
    description: '原生支持 2K 画质生成，速度提升，支持指令编辑',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    maxPromptChars: 1024,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    supportsHd: true,
    supportsEditMode: true,
    resolutions: ['1K', '2K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-v7',
    displayName: '悠船 Model V7.0',
    shortName: '悠船 V7.0',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'v7',
    action: 0,
    upstreamModelId: 'youchuan-v7',
    description: '高精度文图理解与丰富纹理（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-v6.1',
    displayName: '悠船 Model V6.1',
    shortName: '悠船 V6.1',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'v6.1',
    action: 0,
    upstreamModelId: 'youchuan-v6.1',
    description: '图像连贯性与文本准确性提升（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-v6',
    displayName: '悠船 Model V6',
    shortName: '悠船 V6',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'v6',
    action: 0,
    upstreamModelId: 'youchuan-v6',
    description: '经典长提示理解与图像混合（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-niji8',
    displayName: '悠船 Niji V8',
    shortName: '悠船 Niji V8',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'niji8',
    action: 0,
    upstreamModelId: 'youchuan-niji8',
    description: '新一代动漫创作模型，支持原生 2K、HD 生图与指令编辑',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 4,
    maxPromptChars: 1024,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    supportsHd: true,
    supportsEditMode: true,
    resolutions: ['1K', '2K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-niji7',
    displayName: '悠船 Niji V7',
    shortName: '悠船 Niji V7',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'niji7',
    action: 0,
    upstreamModelId: 'youchuan-niji7',
    description: '专业二次元动漫艺术创作（最多 2 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 2,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
  {
    remoteModelId: 'idraw-youchuan-niji6',
    displayName: '悠船 Niji V6',
    shortName: '悠船 Niji V6',
    family: 'youchuan',
    endpointPath: '/front/api/schedule/v1/yc/diffusion',
    payloadKey: 'niji6',
    action: 0,
    upstreamModelId: 'youchuan-niji6',
    description: '动漫插画风格与动态构图（最多 3 张参考图）',
    operations: ['text-to-image', 'image-edit'],
    maxReferenceCount: 3,
    maxPromptChars: 2000,
    supportedSizes: IDRAW_SPINE_SIZES,
    supportsAlpha: null,
    resolutions: ['1K'],
    qualities: [],
    schemaFieldHints: { sizeMode: 'youchuan' },
    ready: true,
    source: 'builtin',
  },
]);

const MODEL_BY_ID = new Map(IDRAW_IMAGE_MODELS.map((model) => [model.remoteModelId, model]));

const CANONICAL_KEY_TO_REMOTE_ID: Readonly<Record<string, string>> = Object.freeze({
  'gpt:gpt_image_25_sunburst': 'idraw-gpt-image-2.5-sunburst',
  'gpt:gpt_image_25_flare': 'idraw-gpt-image-2.5-flare',
  'gpt:gpt_image_2': 'idraw-gpt-image-2',
  'gemini:banana_pro': 'idraw-banana-pro',
  'gemini:banana_2': 'idraw-banana-2',
  'jimeng:ark55_gen_img': 'idraw-jimeng-5.5',
  'jimeng:ark5_pro_gen_img': 'idraw-jimeng-5.0-pro',
  'jimeng:ark4_gen_img': 'idraw-jimeng-4.0',
  'qwen:qwen_image3': 'idraw-qwen-image-3.0',
  'qwen:qwen_image3pro': 'idraw-qwen-image-3.0-pro',
  'youchuan:v8.2': 'idraw-youchuan-v8.2',
  'youchuan:v8.1': 'idraw-youchuan-v8.1',
  'youchuan:v7': 'idraw-youchuan-v7',
  'youchuan:v6.1': 'idraw-youchuan-v6.1',
  'youchuan:v6': 'idraw-youchuan-v6',
  'youchuan:niji8': 'idraw-youchuan-niji8',
  'youchuan:niji7': 'idraw-youchuan-niji7',
  'youchuan:niji6': 'idraw-youchuan-niji6',
});

export function canonicalIdrawRemoteModelId(family: IdrawModelFamily, keyOrAction: string | number): string {
  const raw = String(keyOrAction ?? '').trim();
  const mapped = CANONICAL_KEY_TO_REMOTE_ID[`${family}:${raw}`];
  if (mapped) return mapped;
  const slug = raw.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'model';
  return `idraw-${family}-${slug}`;
}

export function findIdrawImageModel(remoteModelId: string): IdrawImageModelSpec | null {
  return MODEL_BY_ID.get(String(remoteModelId ?? '').trim()) ?? null;
}

export function isIdrawRemoteModelId(remoteModelId: string): boolean {
  const clean = String(remoteModelId ?? '').trim();
  return MODEL_BY_ID.has(clean) || clean.startsWith('idraw-');
}

export function readyIdrawImageModels(operation?: IdrawProductOperation): readonly IdrawImageModelSpec[] {
  return IDRAW_IMAGE_MODELS.filter((model) => model.ready && !model.disabledOnServer && (!operation || model.operations.includes(operation)));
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

export function idrawReskinModelIssue(remoteModelId: string, overrideSpec?: IdrawImageModelSpec | null): string | null {
  const model = overrideSpec ?? findIdrawImageModel(remoteModelId);
  if (!model) return null;
  if (model.disabledOnServer) return '小绘已下架该模型';
  if (!model.ready) return model.pendingNote ?? '小绘该型号尚未完成协议适配';
  if (!model.operations.includes('image-edit')) return '只能文字生图，不能照参考图改图';
  if (model.maxReferenceCount < 4) return `最多收 ${model.maxReferenceCount} 张参考图，换皮需要 4 张`;
  if (IDRAW_SPINE_SIZES.some((size) => !model.supportedSizes.includes(size))) return '改图时不能指定出图尺寸';
  return null;
}
