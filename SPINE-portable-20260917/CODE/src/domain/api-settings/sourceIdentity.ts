import { IDRAW_PROVIDER_ID, IDRAW_PROVIDER_NAME, IDRAW_PROVIDER_PROFILE_ID } from './idrawImageCatalog.ts';
import { GEMINI_OFFICIAL_BASE_URL } from './providerEndpoint.ts';
import type { ImageOperationProfileId, ModelCategory, ProviderCardState, ProviderProfileId, ReasoningOperationProfileId } from './types.ts';

export type ChannelVisualKind = 'idraw' | 'official' | 'relay' | 'custom';

export interface SourceIdentityMeta {
  providerId: string;
  alias: string;
  kind: ChannelVisualKind;
  kindLabel: string;
  /** Non-reversible masked suffix (e.g. `sk-…7a9F`, `AIza…3kP1`, or logged-in domain user). Never holds full secrets. */
  credentialHint: string;
  hostHint: string;
  badgeText: string;
  fullTooltip: string;
}

export interface ProviderDriverPreset {
  readonly presetId: 'dmxapi' | 'gemini' | 'hajimi' | 'custom';
  readonly title: string;
  readonly subtitle: string;
  readonly kind: Exclude<ChannelVisualKind, 'idraw'>;
  readonly profileId: ProviderProfileId;
  readonly defaultAlias: string;
  readonly defaultBaseUrl: string;
  readonly keyPlaceholder: string;
  readonly keyHelp: string;
  readonly needsBaseUrlInput: boolean;
}

export const PROVIDER_DRIVER_PRESETS: readonly ProviderDriverPreset[] = Object.freeze([
  {
    presetId: 'dmxapi',
    title: 'DMXAPI 中转网关',
    subtitle: '聚合 GPT / Gemini / 即梦 / 万相等多模型',
    kind: 'relay',
    profileId: 'dmxapi',
    defaultAlias: 'DMXAPI 中转',
    defaultBaseUrl: 'https://www.dmxapi.cn/v1',
    keyPlaceholder: '粘贴 DMXAPI 令牌（sk-...）',
    keyHelp: '只需填 Key，保存后将自动拉取模型列表并启用推荐换皮模型。',
    needsBaseUrlInput: false,
  },
  {
    presetId: 'gemini',
    title: 'Gemini 官方直连',
    subtitle: 'Google AI Studio 官方或自建反代',
    kind: 'official',
    profileId: 'gemini',
    defaultAlias: 'Gemini 官方直连',
    defaultBaseUrl: GEMINI_OFFICIAL_BASE_URL,
    keyPlaceholder: '粘贴 Google AI Studio Key（AIza...）',
    keyHelp: '使用官方 x-goog-api-key 鉴权，保存后自动启用 Nano Banana 3 与 Gemini 视觉分析模型。',
    needsBaseUrlInput: false,
  },
  {
    presetId: 'hajimi',
    title: 'Hajimi 兼容中转',
    subtitle: '已接入生图白名单的兼容中转通道',
    kind: 'relay',
    profileId: 'openai-compatible',
    defaultAlias: 'Hajimi 中转',
    defaultBaseUrl: 'https://api.hajimi.chat/v1',
    keyPlaceholder: '粘贴中转站 API Key（sk-...）',
    keyHelp: '自动配置 https://api.hajimi.chat/v1 与 Bearer 鉴权。',
    needsBaseUrlInput: false,
  },
  {
    presetId: 'custom',
    title: '其他兼容接口 / 镜像',
    subtitle: '自定义网关地址与服务类型',
    kind: 'custom',
    profileId: 'dmxapi',
    defaultAlias: '自定义接口',
    defaultBaseUrl: '',
    keyPlaceholder: '粘贴该网关的 API Key',
    keyHelp: '支持 DMXAPI 企业镜像站或任意 OpenAI 兼容网关（可在下方高级参数切换协议类型）。',
    needsBaseUrlInput: true,
  },
]);

export interface CapabilitySlotSpec {
  readonly slotId: 'reskin_image' | 'vlm_analysis';
  readonly category: Extract<ModelCategory, 'image' | 'reasoning_multimodal'>;
  readonly title: string;
  readonly badge: string;
  readonly required: boolean;
  readonly summary: string;
  readonly recommendedOrder: readonly string[];
}

export const CAPABILITY_SLOT_SPECS: readonly CapabilitySlotSpec[] = Object.freeze([
  {
    slotId: 'reskin_image',
    category: 'image',
    title: '角色换皮生图模型',
    badge: '必选',
    required: true,
    summary: '要求支持多参考图改图（≥4 张）与标准换皮画幅；不同配置下的同名模型可同时勾选并在工作台分组切换。',
    recommendedOrder: [
      'gemini-nano-banana-3',
      'gemini-nano-banana-3-ssvip',
      'gpt-image-2.6-sunburst',
      'gpt-image-2.6-sunburst-ssvip',
      'gpt-image-2.5-sunburst',
      'gpt-image-2.5-sunburst-ssvip',
      'gpt-image-2.5-flare',
      'doubao-seedream-5.0-lite',
      'doubao-seedream-5-5-261028',
      'gemini-3-pro-image',
      'gemini-3.1-flash-image',
      'wan2.7-image-pro',
      'gpt-image-2',
    ],
  },
  {
    slotId: 'vlm_analysis',
    category: 'reasoning_multimodal',
    title: 'AI 视觉审稿与拓扑分析（VLM）',
    badge: '可选增强',
    required: false,
    summary: '不配也能正常换皮；开启后用于生图前看图优化提示词、同姿势图质检与模板部件拓扑拆解。',
    recommendedOrder: [
      'gemini-3-flash',
      'gemini-3-flash-preview',
      'gemini-2.5-flash',
      'gemini-3.1-pro',
      'gpt-6.2-sol',
      'gpt-5.4',
      'gpt-5.2',
      'gpt-4.1',
      'gpt-4o',
      'claude-sonnet-4-6',
      'qwen-vl-max',
    ],
  },
]);

export interface CustomImageFamilyOption {
  readonly profileId: Extract<
    ImageOperationProfileId,
    | 'openai.images.edit.v1'
    | 'gemini.generate-content-image.v1beta'
    | 'dmx.seedream.responses-image.v1'
    | 'dmx.wan.responses-image.v1'
  >;
  readonly label: string;
  readonly summary: string;
}

export const CUSTOM_IMAGE_FAMILY_OPTIONS: readonly CustomImageFamilyOption[] = Object.freeze([
  {
    profileId: 'openai.images.edit.v1',
    label: 'OpenAI / GPT Image 多图编辑协议 (/v1/images/edits)',
    summary: '适用于 GPT Image 新型号或兼容 OpenAI Images Edit Multipart 的多参考图生图模型（支持透明底）。',
  },
  {
    profileId: 'gemini.generate-content-image.v1beta',
    label: 'Gemini 原生生图协议 (:generateContent)',
    summary: '适用于 Gemini / Nano Banana 系列新型号（支持官方直连与中转站多图参考）。',
  },
  {
    profileId: 'dmx.seedream.responses-image.v1',
    label: '即梦 Seedream / Responses 图像协议 (/v1/responses)',
    summary: '适用于豆包即梦 Seedream 5+ 系列新日期后缀型号。',
  },
  {
    profileId: 'dmx.wan.responses-image.v1',
    label: '通义万相 / DashScope Responses 图像协议 (/v1/responses)',
    summary: '适用于阿里万相 Wan Image 系列新型号。',
  },
]);

export function inferCustomImageFamilyProfile(
  remoteModelId: string,
  providerProfileId?: ProviderProfileId,
): CustomImageFamilyOption['profileId'] {
  const lower = remoteModelId.trim().toLowerCase();
  if (providerProfileId === 'gemini' || lower.includes('gemini') || lower.includes('banana')) {
    return 'gemini.generate-content-image.v1beta';
  }
  if (lower.includes('seedream') || lower.includes('doubao')) {
    return 'dmx.seedream.responses-image.v1';
  }
  if (lower.startsWith('wan')) {
    return 'dmx.wan.responses-image.v1';
  }
  return 'openai.images.edit.v1';
}

export function inferChannelVisualKind(
  profileId?: ProviderProfileId | typeof IDRAW_PROVIDER_PROFILE_ID | string,
  baseUrl = '',
): ChannelVisualKind {
  if (profileId === IDRAW_PROVIDER_PROFILE_ID) return 'idraw';
  if (profileId === 'gemini') return 'official';
  const host = extractCleanHost(baseUrl);
  if (host === 'generativelanguage.googleapis.com') return 'official';
  if (profileId === 'dmxapi' || host.endsWith('dmxapi.cn') || host === 'api.hajimi.chat') return 'relay';
  return 'custom';
}

export function channelKindLabel(kind: ChannelVisualKind): string {
  switch (kind) {
    case 'idraw':
      return '小绘个人';
    case 'official':
      return '官方直连';
    case 'relay':
      return '中转网关';
    case 'custom':
      return '兼容网关';
  }
}

export function extractCleanHost(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    return trimmed.replace(/^https?:\/\//iu, '').split('/')[0] ?? '';
  }
}

/** Masks an API key into a short non-sensitive visual fingerprint (e.g. `sk-…7a9F` or `AIza…3kP1`). */
export function maskCredentialFingerprint(rawSecret: string): string {
  const trimmed = rawSecret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '已配Key';
  const prefixLen = trimmed.startsWith('AIza') ? 4 : trimmed.startsWith('sk-') ? 3 : 3;
  return `${trimmed.slice(0, prefixLen)}…${trimmed.slice(-4)}`;
}

export function suggestDistinctProviderName(
  baseAlias: string,
  existingProviders: ReadonlyArray<Pick<ProviderCardState, 'id' | 'name'>>,
  editingProviderId = '',
): string {
  const trimmed = baseAlias.trim() || '新接口配置';
  const taken = new Set(
    existingProviders
      .filter((p) => p.id !== editingProviderId)
      .map((p) => p.name.trim().toLowerCase()),
  );
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  let index = 2;
  while (taken.has(`${trimmed} ${index}`.toLowerCase())) {
    index += 1;
  }
  return `${trimmed} ${index}`;
}

export function resolveSourceIdentity(input: {
  providerId: string;
  providerName?: string;
  providerProfileId?: string;
  baseUrl?: string;
  fingerprints?: Readonly<Record<string, string>>;
  idrawAccountLabel?: string;
}): SourceIdentityMeta {
  const isIdraw =
    input.providerId === IDRAW_PROVIDER_ID || input.providerProfileId === IDRAW_PROVIDER_PROFILE_ID;
  const kind = isIdraw
    ? 'idraw'
    : inferChannelVisualKind(input.providerProfileId, input.baseUrl ?? '');
  const kindLabel = channelKindLabel(kind);
  const alias = (input.providerName ?? (isIdraw ? IDRAW_PROVIDER_NAME : input.providerId)).trim() || input.providerId;
  const credentialHint = isIdraw
    ? (input.idrawAccountLabel ?? '').trim()
    : (input.fingerprints?.[input.providerId] ?? '').trim();
  const hostHint = isIdraw ? 'idrawweb.dobest.com' : extractCleanHost(input.baseUrl ?? '');
  const badgeText = alias;
  const tooltipParts = [
    `配置通道：${alias}（${kindLabel}）`,
    credentialHint ? `凭据标识：${credentialHint}` : '',
    hostHint ? `服务域名：${hostHint}` : '',
  ].filter(Boolean);
  return {
    providerId: input.providerId,
    alias,
    kind,
    kindLabel,
    credentialHint,
    hostHint,
    badgeText,
    fullTooltip: tooltipParts.join(' | '),
  };
}

export interface GroupedSourceChoices<T> {
  source: SourceIdentityMeta;
  groupLabel: string;
  items: Array<{
    choice: T;
    modelLabel: string;
    channelLabel: string;
    optionLabel: string;
  }>;
}

/**
 * Groups model choices by their configuration channel, keeping labels strictly
 * limited to two pieces of information: the model name and its channel name.
 */
export function groupModelChoicesBySource<
  T extends {
    providerId: string;
    providerName?: string;
    providerProfileId?: string;
    modelName?: string;
    label?: string;
    remoteModelId: string;
  },
>(
  choices: readonly T[],
  options?: {
    providersById?: ReadonlyMap<string, Pick<ProviderCardState, 'name' | 'profileId' | 'baseUrl'>>;
    fingerprints?: Readonly<Record<string, string>>;
    idrawAccountLabel?: string;
  },
): GroupedSourceChoices<T>[] {
  const sourceByProviderId = new Map<string, SourceIdentityMeta>();
  const aliasCounts = new Map<string, number>();

  for (const choice of choices) {
    if (sourceByProviderId.has(choice.providerId)) continue;
    const providerCard = options?.providersById?.get(choice.providerId);
    const source = resolveSourceIdentity({
      providerId: choice.providerId,
      providerName: providerCard?.name ?? choice.providerName,
      providerProfileId: providerCard?.profileId ?? choice.providerProfileId,
      baseUrl: providerCard?.baseUrl,
      fingerprints: options?.fingerprints,
      idrawAccountLabel: options?.idrawAccountLabel,
    });
    sourceByProviderId.set(choice.providerId, source);
    const key = source.alias.trim().toLowerCase();
    aliasCounts.set(key, (aliasCounts.get(key) ?? 0) + 1);
  }

  const groups = new Map<string, GroupedSourceChoices<T>>();
  for (const choice of choices) {
    const source = sourceByProviderId.get(choice.providerId)!;
    const hasDuplicateAlias = (aliasCounts.get(source.alias.trim().toLowerCase()) ?? 0) > 1;
    const channelLabel =
      hasDuplicateAlias && source.credentialHint
        ? `${source.alias} (${source.credentialHint})`
        : source.alias;

    let group = groups.get(choice.providerId);
    if (!group) {
      group = {
        source,
        groupLabel: channelLabel,
        items: [],
      };
      groups.set(choice.providerId, group);
    }
    const cleanModelName =
      choice.modelName?.trim() ||
      (choice.label ? choice.label.split(' · ')[0]?.trim() : '') ||
      choice.remoteModelId;
    group.items.push({
      choice,
      modelLabel: cleanModelName,
      channelLabel,
      optionLabel: `${cleanModelName} · ${channelLabel}`,
    });
  }
  return [...groups.values()];
}

export function looksLikeVisionReasoningCandidate(remoteModelId: string): boolean {
  const id = remoteModelId.trim().toLowerCase();
  if (!id) return false;
  // Filter out pure embedding / tts / whisper / moderation / rerank / pure image-gen endpoints
  if (/(?:embedding|rerank|whisper|tts|moderation| transcribe|dall-e|gpt-image|seedream|wan2\.[67]-image|nano-banana|flux|midjourney|recraft|z-image|music-|lyric)/iu.test(id)) {
    return false;
  }
  return /(?:gemini-(?:2|3|4)|gpt-(?:4o|4\.1|5|6)|claude-(?:3|4|opus|sonnet)|qwen(?:-vl|2\.5-vl|3|3\.[57])|doubao-(?:seed|1-5-vision)|pixtral|grok-(?:2-vision|3|4)|glm-4v|internvl|kimi)/iu.test(id);
}

export function pickRecommendedRemoteModelsForSlot(
  slotId: CapabilitySlotSpec['slotId'],
  indexedRemoteIds: readonly string[],
  maxCount = 1,
): string[] {
  const spec = CAPABILITY_SLOT_SPECS.find((s) => s.slotId === slotId);
  if (!spec || !indexedRemoteIds.length) return [];
  const availableLowerMap = new Map<string, string>();
  for (const id of indexedRemoteIds) {
    const trimmed = id.trim();
    if (trimmed && !availableLowerMap.has(trimmed.toLowerCase())) {
      availableLowerMap.set(trimmed.toLowerCase(), trimmed);
    }
  }
  const picked: string[] = [];
  for (const candidate of spec.recommendedOrder) {
    const hit = availableLowerMap.get(candidate.toLowerCase());
    if (hit && !picked.includes(hit)) {
      picked.push(hit);
      if (picked.length >= maxCount) return picked;
    }
  }
  return picked;
}

export function isLikelySameReasoningFamily(
  remoteModelId: string,
  profileId: ReasoningOperationProfileId,
): boolean {
  const id = remoteModelId.trim().toLowerCase();
  if (profileId === 'gemini.generate-content.v1beta') return id.includes('gemini') || id.includes('gemma');
  if (profileId === 'anthropic.messages.v1') return id.includes('claude');
  return true;
}
