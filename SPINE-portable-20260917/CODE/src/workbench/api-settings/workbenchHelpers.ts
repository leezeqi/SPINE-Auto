import {
  FUNCTION_TAG_LABELS,
  GEMINI_OFFICIAL_BASE_URL,
  VIDEO_OPERATION_PROFILE_LABELS,
  cloneModelListContract,
  defaultVideoOperationProfileForFunctionTag,
  findModelCapabilityProfile,
  inferFunctionTagsForRemoteModel,
  isPlaceholderModelListBaseUrl,
  missingModelListContractInputs,
  modelListContractForProviderProfile,
  providerVerificationFingerprint,
  remoteModelOptionSearchText,
  reskinModelIssue,
  type ApiSettingsLoadDiagnostic,
  type ApiSettingsState,
  type AudioOperationProfileId,
  type ModelCapability,
  type ModelCategory,
  type ModelFunctionTag,
  type ModelInvocationAuthStrategy,
  type ModelListContract,
  type ProviderCardState,
  type ProviderProfileId,
  type ProviderRequestErrorCode,
  type ReasoningOperationProfileId,
  type RemoteModelOption,
  type ToolModelRecord,
  type VideoOperationProfileId,
} from '../../domain/api-settings';

export type SupportedModelCategory = Extract<ModelCategory, 'reasoning_multimodal' | 'image'>;

export interface ApiSettingsWorkbenchProps {
  initialCategory?: SupportedModelCategory;
  onSettingsChanged: () => void;
}

export interface ProviderDialogDraft {
  name: string;
  baseUrl: string;
  apiKeyDraft: string;
  profileId: ProviderProfileId;
  modelListPath: string;
  modelsUrl: string;
  modelListUser: string;
}

export interface AddModelDraft {
  providerId: string;
  search: string;
  remoteModelId: string;
  functionTag: ModelFunctionTag;
  modelName: string;
  featureNote: string;
  operationProfileId?: ReasoningOperationProfileId;
  videoOperationProfileId?: VideoOperationProfileId;
  audioOperationProfileId?: AudioOperationProfileId;
  authStrategy?: ModelInvocationAuthStrategy;
  reasoningProviderProfileId?: ProviderProfileId;
}

export interface RemoteModelProviderGroup {
  provider: ProviderCardState;
  options: RemoteModelOption[];
}

export interface ModelConnectionUiState {
  status: 'testing' | 'connected' | 'failed';
  message: string;
  providerFingerprint?: string;
  configRevision?: number;
  remoteModelId?: string;
}

export interface ProviderConnectionUiState {
  status: 'testing' | 'passed' | 'failed' | 'cancelled';
  message: string;
}

export type VisibleModelState = {
  key: 'active' | 'review' | 'pending' | 'disabled';
  label: '生效' | '待确认协议' | '未适配' | '未生效' | '停用';
};

export function visibleModelState(
  provider: ProviderCardState | undefined,
  model: ToolModelRecord,
): VisibleModelState {
  // An image model's protocol cannot be confirmed by hand: the app either knows how to call it or not.
  if (model.requiresProtocolReview) return { key: 'review', label: model.category === 'image' ? '未适配' : '待确认协议' };
  if (!provider?.enabled) return { key: 'disabled', label: '停用' };
  if (model.enabled && model.activeForTools) return { key: 'active', label: '生效' };
  return { key: 'pending', label: '未生效' };
}

/** Whether one-click reskin can use an image model, in words; '' for other kinds of models. */
export function reskinNote(category: ModelCategory, remoteModelId: string) {
  if (category !== 'image' || !remoteModelId.trim()) return '';
  const issue = reskinModelIssue(remoteModelId);
  return issue === null ? '可换皮' : `不能换皮：${issue}`;
}

export type ApiToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ApiToast {
  id: number;
  message: string;
  tone: ApiToastTone;
  /** Provider-scoped feedback is rendered inside that card instead of a global viewport toast. */
  providerId?: string;
}

export interface ModelGroupConnectionUiState {
  status: 'testing' | 'complete';
  successCount: number;
  failureCount: number;
  message: string;
  connectionIdentity: string;
}

export const CATEGORY_ORDER: SupportedModelCategory[] = ['image', 'reasoning_multimodal'];
export const SUPPORTED_CATEGORY_SET = new Set<ModelCategory>(CATEGORY_ORDER);

export const CATEGORY_TONE: Record<ModelCategory, string> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  reasoning_multimodal: 'reasoning',
};

export const REMOTE_CATEGORY_CONTEXT_LABELS: Record<ModelCategory, string> = {
  image: '图像类',
  video: '视频类',
  audio: '音频类',
  reasoning_multimodal: '推理类',
};

export const FUNCTION_TAG_CATEGORY: Record<ModelFunctionTag, ModelCategory> = {
  text_to_image: 'image',
  image_edit: 'image',
  image_fusion: 'image',
  image_variation: 'image',
  text_to_video: 'video',
  image_to_video: 'video',
  first_last_frame_video: 'video',
  subject_control_video: 'video',
  multi_shot_image_video: 'video',
  reference_to_video: 'video',
  video_edit: 'video',
  video_extend: 'video',
  storyboard_grid_video: 'video',
  multi_subject_reference_video: 'video',
  music_generation: 'audio',
  lyric_generation: 'audio',
  reasoning: 'reasoning_multimodal',
};

export const FUNCTION_TAGS_BY_CATEGORY: Record<ModelCategory, ModelFunctionTag[]> = {
  image: ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'],
  video: [
    'text_to_video',
    'image_to_video',
    'first_last_frame_video',
    'subject_control_video',
    'multi_shot_image_video',
    'reference_to_video',
    'video_edit',
    'video_extend',
    'storyboard_grid_video',
    'multi_subject_reference_video',
  ],
  audio: ['music_generation', 'lyric_generation'],
  reasoning_multimodal: ['reasoning'],
};

export const FUNCTION_TAG_CAPABILITIES: Record<ModelFunctionTag, ModelCapability[]> = {
  text_to_image: ['text_to_image', 'transparent'],
  image_edit: ['image_edit'],
  image_fusion: ['multi_image', 'image_to_image'],
  image_variation: ['image_to_image'],
  text_to_video: ['text_to_video'],
  image_to_video: ['image_to_video'],
  first_last_frame_video: ['first_last_frame_video', 'image_to_video'],
  subject_control_video: ['subject_control_video', 'image_to_video'],
  multi_shot_image_video: ['multi_shot_image_video', 'image_to_video'],
  reference_to_video: ['reference_to_video'],
  video_edit: ['video_edit'],
  video_extend: ['video_extend'],
  storyboard_grid_video: ['storyboard_grid_video'],
  multi_subject_reference_video: ['multi_subject_reference_video'],
  music_generation: ['music_generation', 'instrumental_music'],
  lyric_generation: ['lyric_generation'],
  reasoning: ['text_reasoning', 'prompt_optimize', 'structured_json'],
};

export const EMPTY_DRAFT_BY_CATEGORY: Record<ModelCategory, AddModelDraft> = {
  image: createEmptyAddModelDraft('image'),
  video: createEmptyAddModelDraft('video'),
  audio: createEmptyAddModelDraft('audio'),
  reasoning_multimodal: createEmptyAddModelDraft('reasoning_multimodal'),
};

export function providerModelCountState(provider: ProviderCardState, isPulling = false) {
  const count = provider.remoteModelCount;
  const hasIndexedModels = count > 0;
  const isFailed =
    provider.modelIndexState === 'failed' ||
    provider.modelIndexState === 'stale' ||
    provider.modelIndexStatus === 'failed';

  if (!provider.enabled) {
    return {
      className: 'is-muted',
      label: hasIndexedModels ? '历史索引' : '已停用',
      title: hasIndexedModels
        ? `中转站已停用，保留 ${count} 个历史模型索引`
        : '中转站已停用，暂无模型索引',
    };
  }

  if (
    isPulling ||
    provider.modelIndexState === 'syncing' ||
    provider.modelIndexStatus === 'loading'
  ) {
    return {
      className: 'is-loading',
      label: '拉取中',
      title: '正在拉取模型索引',
    };
  }

  if (isFailed) {
    return {
      className: hasIndexedModels ? 'is-stale' : 'is-failed',
      label: hasIndexedModels ? '上次索引' : '拉取失败',
      title: hasIndexedModels
        ? `拉取失败，保留 ${count} 个模型索引`
        : providerFailureSummary(provider.probeMessage),
    };
  }

  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      className: 'is-warning',
      label: hasIndexedModels ? '历史索引' : '待补全',
      title: hasIndexedModels
        ? `配置待补全，保留 ${count} 个历史模型索引`
        : '配置待补全，暂无模型索引',
    };
  }

  if (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready') {
    return {
      className: hasIndexedModels ? 'is-ready' : 'is-idle',
      label: hasIndexedModels ? '模型' : '空索引',
      title: hasIndexedModels
        ? `当前已建立 ${count} 个模型索引`
        : '模型索引已更新，但没有解析到模型',
    };
  }

  if (hasIndexedModels) {
    return {
      className: 'is-stale',
      label: '历史索引',
      title: `配置已变化或尚未复核，保留 ${count} 个历史模型索引`,
    };
  }

  return {
    className: 'is-idle',
    label: '未拉取',
    title: '等待拉取模型索引',
  };
}

export function providerHealthStatus(
  provider: ProviderCardState,
  providerModels: ToolModelRecord[],
  connectionTest?: ProviderConnectionUiState,
  isTestingConnection = false,
) {
  if (!provider.enabled) {
    return {
      label: '已停用',
      title: '中转站已停用',
      className: 'is-status-disabled',
      badgeClass: 'is-disabled',
    };
  }

  const effectiveConnectionState =
    connectionTest?.status === 'failed'
      ? 'failed'
      : connectionTest?.status === 'passed'
        ? 'passed'
        : connectionTest?.status === 'cancelled'
          ? 'cancelled'
          : provider.connectionState;
  if (
    isTestingConnection ||
    connectionTest?.status === 'testing' ||
    effectiveConnectionState === 'running'
  ) {
    return {
      label: '正在测速',
      title: '正在测试中转站连接',
      className: 'is-loading',
      badgeClass: 'is-loading',
    };
  }

  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
    return {
      label: '地址不可用',
      title: '当前仍是示例地址，无法建立连接',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (effectiveConnectionState === 'failed') {
    const detail = sanitizeProbeMessage(
      connectionTest?.message || provider.probeMessage || '',
    ).trim();
    return {
      label: '连接失败',
      title: detail ? `连接失败：${detail}` : '中转站连接失败，请重试测速',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (effectiveConnectionState === 'passed') {
    const usableCount = providerModels.filter(
      (model) => model.enabled && model.activeForTools && !model.requiresProtocolReview,
    ).length;
    const totalCount = providerModels.length;
    const indexUnavailable =
      provider.modelIndexState === 'stale' ||
      provider.modelIndexState === 'failed' ||
      provider.modelIndexStatus === 'failed';
    const majorityUsable = totalCount > 0 && usableCount > totalCount / 2;
    const remoteIndexUsable =
      totalCount === 0 &&
      provider.remoteModelCount > 0 &&
      !indexUnavailable &&
      (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready');
    if (majorityUsable || remoteIndexUsable) {
      return {
        label:
          totalCount > 0
            ? `已连通，${usableCount}/${totalCount} 个模型可用`
            : '已连通，模型索引可用',
        title:
          totalCount > 0
            ? `连接正常；${totalCount} 个已配置模型中有 ${usableCount} 个可供能力模块选择`
            : `连接正常；远端模型索引包含 ${provider.remoteModelCount} 个模型，可继续配置能力模块`,
        className: 'is-ready',
        badgeClass: 'is-ready',
      };
    }
    return {
      label: '已连通，模型大多不可用',
      title:
        totalCount > 0
          ? `连接正常；${totalCount} 个已配置模型可供能力模块选择`
          : '连接正常；还没有把远端模型加入四类能力模块',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  if (effectiveConnectionState === 'stale' || effectiveConnectionState === 'cancelled') {
    return {
      label: '需要重新测速',
      title: '连接结果已过期，请重新测速',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  if (provider.modelIndexState === 'failed' || provider.modelIndexStatus === 'failed') {
    return {
      label: '连接失败',
      title: '模型列表服务不可达；请重新测速确认连接后重试',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      label: '配置未完成',
      title: '请先补全 API Key 和模型列表配置，再测速',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  return {
    label: '尚未测速',
    title: '尚未确认中转站连接，请点击测速',
    className: 'is-warning',
    badgeClass: 'is-warning',
  };
}

export function providerStatus(provider: ProviderCardState) {
  if (!provider.enabled) {
    return {
      label: '已停用',
      className: 'is-status-disabled',
      badgeClass: 'is-disabled',
    };
  }
  if (provider.modelIndexState === 'syncing' || provider.modelIndexStatus === 'loading') {
    return {
      label: '拉取中',
      className: 'is-loading',
      badgeClass: 'is-loading',
    };
  }
  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      label: '待补全',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }
  if (
    provider.modelIndexState === 'failed' ||
    provider.modelIndexState === 'stale' ||
    provider.modelIndexStatus === 'failed'
  ) {
    return {
      label: modelIndexLabel(provider),
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }
  if (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready') {
    return {
      label: modelIndexLabel(provider),
      className: 'is-ready',
      badgeClass: 'is-ready',
    };
  }
  return {
    label: '未拉取',
    className: 'is-idle',
    badgeClass: 'is-idle',
  };
}

export function providerPullBlockReason(provider: ProviderCardState | undefined, isPulling = false) {
  if (!provider) return '先新增中转站';
  if (isPulling) return '正在拉取模型';
  if (!provider.enabled) return '中转站已停用';
  if (!provider.apiKeyStored) return '先保存 API Key';
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实中转站地址后再拉取模型';
  if (!provider.modelListContract?.path?.trim()) return '请重新保存服务类型';
  const missingInputs = missingModelListContractInputs(provider.modelListContract);
  if (missingInputs.length) return `先填写${missingInputs.join('、')}`;
  return '';
}

export function providerFailureSummary(message?: string) {
  const sanitized = sanitizeProbeMessage(message ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!sanitized) return '模型列表读取失败';
  const detail = sanitized.replace(/^模型列表读取失败[：:]?/, '').trim();
  if (!detail) return '模型列表读取失败';
  const firstCause = detail.split(' / ')[0]?.split('（')[0]?.trim() || detail;
  return `模型列表读取失败：${clipText(firstCause, 52)}`;
}

export function providerIndexFailureToast(
  provider: ProviderCardState,
  retainedCount: number,
  detail?: string,
  errorCode?: ProviderRequestErrorCode,
) {
  const summary = retainedCount > 0 ? `拉取失败，保留 ${retainedCount} 个索引` : '模型列表读取失败';
  const recovery = providerModelListRecovery(errorCode, provider);
  const diagnostic = errorCode ? ` [${errorCode}]` : '';
  const requestPath = provider.lastRequestError?.path?.trim()
    || provider.modelListContract.modelsUrl?.trim()
    || provider.modelListContract.path?.trim();
  const requestHint = requestPath ? `；请求 ${clipText(requestPath, 44)}` : '';
  const safeDetail = sanitizeProbeMessage(detail ?? '').trim();
  if (!safeDetail || safeDetail === '模型列表读取失败。') {
    return `${summary}${diagnostic}${requestHint}；${recovery}。`;
  }
  return `${summary}${diagnostic}${requestHint}；${recovery}（${clipText(safeDetail, 54)}）。`;
}

export function providerModelListRecovery(
  errorCode: ProviderRequestErrorCode | undefined,
  provider: ProviderCardState,
) {
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实地址后重拉';
  switch (errorCode) {
    case 'AUTH_FAILED':
      return '服务返回 401，请重新保存有效 Key';
    case 'FORBIDDEN':
      return provider.profileId === 'dmxapi'
        ? '服务返回 403，请在 DMXAPI 后台检查这个 Key 的额度和分组'
        : provider.profileId === 'gemini'
          ? '服务返回 403，请在 Google AI Studio 检查 API Key 权限或计费状态'
          : '服务返回 403，请核对 Key 与模型列表权限';
    case 'RATE_LIMITED':
      return '服务正在限流，请稍后重拉';
    case 'TIMEOUT':
      return '请求超时，请检查中转站可用性后重拉';
    case 'BROWSER_NETWORK_BLOCKED':
      return provider.profileId === 'gemini'
        ? '未收到 Google API 响应，请检查本机网络或系统代理设置后重试'
        : '浏览器未收到响应，请检查中转站 CORS、证书或本机网络';
    case 'WORKSPACE_SESSION_UNAVAILABLE':
      return '先通过页面顶部的恢复入口重新连接工作台，再重试；无需重填 Key';
    case 'INVALID_JSON':
      return '服务返回的不是 JSON，请检查模型列表路径';
    case 'INVALID_RESPONSE_SHAPE':
      return '服务响应结构不兼容，请确认服务类型和模型列表接口';
    case 'UNSAFE_TARGET':
    case 'INVALID_BASE_URL':
      return '地址不合法或不在安全请求范围内，请修正后重拉';
    case 'RESPONSE_TOO_LARGE':
    case 'RESPONSE_STREAM_UNAVAILABLE':
      return '模型列表响应不可读取，请检查中转站响应';
    case 'STORAGE_DENIED':
      return '浏览器存储不可用，请恢复本地存储权限';
    case 'CONCURRENT_MODIFICATION':
      return '配置已被其他操作更新，请刷新后重拉';
    case 'ABORTED':
      return '请求已取消，请重试';
    case 'REQUEST_TOO_LARGE':
    case 'HTTP_ERROR':
    default:
      return provider.profileId === 'dmxapi'
        ? `检查地址（${DMXAPI_BASE_URL}）和 Key 后重拉`
        : provider.profileId === 'gemini'
          ? `检查官方地址（${GEMINI_OFFICIAL_BASE_URL}）、Key 与代理网络后重拉`
          : '检查地址、Key 与模型列表权限后重拉';
  }
}

export function sanitizeProbeMessage(message: string) {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .replace(/(api[_-]?key|key|token)=([^&\s]+)/gi, '$1=***')
    .replace(/secret[-_ ]?key/gi, '***');
}

export function safeUiErrorMessage(error: unknown, fallback: string) {
  const message = sanitizeProbeMessage(error instanceof Error ? error.message : '').trim();
  return message || fallback;
}

export function clipText(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

export function modelConnectionBlockReason(provider: ProviderCardState | undefined, hasSecret: boolean) {
  if (!provider) return '找不到模型所属中转站。';
  if (!provider.enabled) return '先启用模型所属中转站。';
  if (!hasSecret) return '先保存中转站 API Key。';
  return '';
}

/** https://doc.dmxapi.cn/baseurl.html; a new relay starts as DMXAPI, so only the key is left to fill in. */
export const DMXAPI_BASE_URL = 'https://www.dmxapi.cn/v1';
export const DMXAPI_DEFAULT_NAME = 'DMXAPI 默认配置';
export const GEMINI_OFFICIAL_DEFAULT_NAME = 'Gemini 官方 API';
export { GEMINI_OFFICIAL_BASE_URL };

export function createProviderDraft(
  provider?: ProviderCardState,
  initialProfileId?: ProviderProfileId,
): ProviderDialogDraft {
  const profileId =
    provider?.profileId ??
    initialProfileId ??
    inferProviderProfileFromContract(provider?.modelListContract);
  const contract = provider?.modelListContract ?? modelListContractForProviderProfile(profileId);
  const defaultName =
    profileId === 'gemini'
      ? GEMINI_OFFICIAL_DEFAULT_NAME
      : profileId === 'dmxapi'
        ? DMXAPI_DEFAULT_NAME
        : '';
  const defaultBaseUrl =
    profileId === 'gemini'
      ? GEMINI_OFFICIAL_BASE_URL
      : profileId === 'dmxapi'
        ? DMXAPI_BASE_URL
        : '';
  return {
    name: provider?.name ?? defaultName,
    baseUrl: provider?.baseUrl ?? defaultBaseUrl,
    apiKeyDraft: '',
    profileId,
    modelListPath: contract.path || '/models',
    modelsUrl: contract.modelsUrl ?? '',
    modelListUser:
      provider?.modelListAccountId ??
      contract.headers.find((header) => isDmxModelListUserHeader(header.name))?.value ??
      '',
  };
}

export function createModelListContract(draft: ProviderDialogDraft): ModelListContract {
  const source = modelListContractForProviderProfile(draft.profileId);
  return {
    ...cloneModelListContract(source),
    path: normalizeDraftModelListPath(draft.modelListPath || source.path),
    modelsUrl: normalizeDraftModelListUrl(draft.modelsUrl),
    headers: source.headers.map((header) =>
      isDmxModelListUserHeader(header.name)
        ? { ...header, value: draft.modelListUser.trim() }
        : { ...header },
    ),
  };
}

export function normalizeDraftModelListUrl(modelsUrl: string) {
  return modelsUrl.trim() || undefined;
}

export function normalizeDraftModelListPath(path: string) {
  const trimmed = path.trim() || '/models';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function inferProviderProfileFromContract(contract?: ModelListContract): ProviderProfileId {
  if (!contract) return 'dmxapi';
  if (contract.headers.some((header) => isDmxModelListUserHeader(header.name))) return 'dmxapi';
  if (contract.headers.some((header) => header.name.toLowerCase() === 'x-goog-api-key'))
    return 'gemini';
  if (contract.authStrategy === 'bearer') return 'openai-compatible';
  return 'custom';
}

export function isDmxModelListUserHeader(name: string) {
  const normalized = name.trim().toLowerCase();
  return normalized === 'dmx-api-user' || normalized === 'rix-api-user';
}

export function createEmptyAddModelDraft(category: ModelCategory): AddModelDraft {
  const functionTag = defaultFunctionTagForCategory(category);
  return {
    providerId: '',
    search: '',
    remoteModelId: '',
    functionTag,
    modelName: '',
    featureNote: '',
    videoOperationProfileId: undefined,
    audioOperationProfileId: undefined,
  };
}

export function addModelBlockReason(
  draft: AddModelDraft,
  providerId: string,
  duplicateModel?: ToolModelRecord,
  provider?: ProviderCardState,
  unfilteredRemoteCount = 0,
  selectedRemote?: RemoteModelOption,
) {
  if (!providerId) return '先新增 API 配置';
  if (!provider) return '先选择有效 API 配置';
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实中转站地址后再添加模型';
  if (!provider.enabled) return '中转站已停用，启用后再添加模型';
  if (!draft.remoteModelId.trim()) {
    return unfilteredRemoteCount > 0 ? '先从可用模型列表选择模型 ID' : '先拉取模型并加入可用列表';
  }
  if (!selectedRemote) {
    return '请先在可用模型列表中加入并选择模型';
  }
  if (duplicateModel) return `${FUNCTION_TAG_LABELS[draft.functionTag]}已添加`;
  if (
    FUNCTION_TAG_CATEGORY[draft.functionTag] === 'reasoning_multimodal' &&
    !draft.operationProfileId
  ) {
    return '协议待确认：请选择并确认调用协议';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'reasoning_multimodal' && !draft.authStrategy) {
    return '先选择推理鉴权方式';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'video' && !draft.videoOperationProfileId) {
    return '当前视频用途还没有已注册调用协议';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'audio' && !draft.audioOperationProfileId) {
    return '当前音乐用途还没有已注册调用协议';
  }
  if (!draft.modelName.trim()) return '先填写模型名称';
  return '';
}

export function addModelFlowHint(unfilteredRemoteCount: number, hasSelectedRemote: boolean) {
  if (hasSelectedRemote) return '已从可用模型列表带出；这里只能添加列表内模型。';
  if (unfilteredRemoteCount > 0) return '先在可用模型列表中加入模型，再从这里选择。';
  return '先拉取模型，再在可用模型列表中加入要使用的模型。';
}

export function modelIdCorrectionHint(unfilteredRemoteCount: number, hasSelectedRemote: boolean) {
  if (hasSelectedRemote) return '来自可用模型列表；移出列表后不能添加。';
  if (unfilteredRemoteCount > 0) return '请先在可用模型列表中加入并选择模型。';
  return '模型 ID 来自可用模型列表。';
}

export function isSameProviderOperation(
  model: ToolModelRecord,
  providerId: string,
  remoteModelId: string,
  category: ModelCategory,
  functionTag: ModelFunctionTag,
  operationProfileId?: ReasoningOperationProfileId,
  videoOperationProfileId?: VideoOperationProfileId,
  audioOperationProfileId?: AudioOperationProfileId,
) {
  const isSameBinding =
    model.providerId === providerId &&
    model.category === category &&
    model.operationTag === functionTag &&
    model.remoteModelId.trim().toLowerCase() === remoteModelId.trim().toLowerCase();
  if (!isSameBinding) return false;
  if (category === 'reasoning_multimodal') {
    return model.operation.profileId === operationProfileId;
  }
  if (category === 'video') return model.operation.profileId === videoOperationProfileId;
  if (category === 'audio') return model.operation.profileId === audioOperationProfileId;
  return true;
}

export function chooseFunctionTag(
  category: ModelCategory,
  current: ModelFunctionTag,
  remote?: RemoteModelOption,
  remoteModelId = '',
) {
  const selectable = selectableFunctionTagsForModel(category, remote, remoteModelId);
  if (selectable.includes(current)) return current;
  return selectable[0] ?? defaultFunctionTagForCategory(category);
}

export function chooseFunctionTagForBinding(
  category: ModelCategory,
  current: ModelFunctionTag,
  remote: RemoteModelOption | undefined,
  remoteModelId: string,
  providerId: string,
  models: ToolModelRecord[],
  operationProfileId?: ReasoningOperationProfileId,
  videoOperationProfileId?: VideoOperationProfileId,
  audioOperationProfileId?: AudioOperationProfileId,
) {
  const selectable = selectableFunctionTagsForModel(category, remote, remoteModelId);
  const usedTags = new Set(
    models
      .filter((model) =>
        isSameProviderOperation(
          model,
          providerId,
          remoteModelId,
          category,
          model.operationTag,
          operationProfileId,
          videoOperationProfileId,
          audioOperationProfileId,
        ),
      )
      .map((model) => model.operationTag),
  );
  if (selectable.includes(current) && !usedTags.has(current)) return current;
  return (
    selectable.find((functionTag) => !usedTags.has(functionTag)) ??
    chooseFunctionTag(category, current, remote, remoteModelId)
  );
}

export function selectableFunctionTagsForDraft(
  category: ModelCategory,
  draft: AddModelDraft,
  remote?: RemoteModelOption,
) {
  return selectableFunctionTagsForModel(category, remote, draft.remoteModelId);
}

export function selectableFunctionTagsForModel(
  category: ModelCategory,
  remote?: RemoteModelOption,
  remoteModelId = '',
) {
  const categoryAllowed = FUNCTION_TAGS_BY_CATEGORY[category];
  const identityTags = remoteModelId.trim()
    ? inferFunctionTagsForRemoteModel(remoteModelId, category)
    : [];
  const inferredTags = [...(remote?.inferredTags ?? []), ...identityTags];
  const filtered = inferredTags.filter((tag) => categoryAllowed.includes(tag));
  if (remoteModelId.trim() && (category === 'image' || category === 'audio')) {
    return uniqueFunctionTags(filtered);
  }
  const fallback = defaultFunctionTagForCategory(category);
  const next = filtered.length ? filtered : [fallback];
  return uniqueFunctionTags(next.filter((tag) => categoryAllowed.includes(tag)));
}

export function defaultFunctionTagForCategory(category: ModelCategory): ModelFunctionTag {
  return FUNCTION_TAGS_BY_CATEGORY[category][0] ?? 'reasoning';
}

export function uniqueFunctionTags(tags: ModelFunctionTag[]) {
  return Array.from(new Set(tags));
}

export function uniqueValues<T>(values: T[]) {
  return Array.from(new Set(values));
}

export function recommendedModelName(remote: RemoteModelOption, functionTag: ModelFunctionTag) {
  if (
    remote.remoteModelId === 'wan2.7-i2v-2026-04-25' ||
    remote.remoteModelId === 'wan2.7-r2v-2026-06-12'
  ) {
    const profileId = defaultVideoOperationProfileForFunctionTag(functionTag, remote.remoteModelId);
    const profileLabel = profileId ? VIDEO_OPERATION_PROFILE_LABELS[profileId] : undefined;
    if (profileLabel) return profileLabel.replace(/^DMXAPI\s+/, '');
  }
  return remote.displayName || remote.remoteModelId;
}

export function createRemoteSelectionValue(providerId: string, remoteModelId: string) {
  return `${providerId}::${remoteModelId}`;
}

export function parseRemoteSelectionValue(value: string) {
  const separatorIndex = value.indexOf('::');
  if (separatorIndex < 1) return null;
  const providerId = value.slice(0, separatorIndex);
  const remoteModelId = value.slice(separatorIndex + 2);
  if (!providerId || !remoteModelId) return null;
  return { providerId, remoteModelId };
}

export function emptyGroupedRemoteOptionLabel(
  providers: ProviderCardState[],
  unfilteredRemoteCount: number,
  search: string,
) {
  if (!providers.length) return '先新增 API 配置';
  if (search.trim() && unfilteredRemoteCount > 0) return '没有匹配模型';
  if (providers.some((provider) => provider.modelIndexStatus === 'failed')) {
    return '拉取失败，请先重试或检查可用列表';
  }
  if (!providers.some((provider) => provider.modelIndexStatus === 'ready')) {
    return '先拉取模型索引';
  }
  return '当前类别暂无模型';
}

export function defaultProviderId(state: ApiSettingsState) {
  return state.providers.find((provider) => provider.isDefault)?.id ?? state.providers[0]?.id ?? '';
}

export function providerName(state: ApiSettingsState, providerId: string) {
  return state.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

export function modelStoredName(model: ToolModelRecord) {
  const name = model.modelName || model.displayName || model.remoteModelId;
  return name.trim() || model.remoteModelId;
}

export function modelDisplayName(model: ToolModelRecord) {
  const name = modelStoredName(model);
  const profileDisplayName = findModelCapabilityProfile(model.remoteModelId)?.displayName;
  return (
    stripGeneratedFunctionSuffix(
      name,
      model.functionTags,
      [model.remoteModelId, profileDisplayName].filter(
        (value): value is string => Boolean(value),
      ),
    ) || model.remoteModelId
  );
}

export function stripGeneratedFunctionSuffix(
  name: string,
  functionTags: ModelFunctionTag[],
  generatedBases: string[],
) {
  const trimmed = name.trim();
  const hasCanonicalPrefix = generatedBases.some((base) => {
    const normalizedBase = base.trim();
    return (
      normalizedBase.length > 0 &&
      (trimmed === normalizedBase || trimmed.startsWith(`${normalizedBase} `))
    );
  });
  if (!hasCanonicalPrefix) return trimmed;
  const tagLabels = functionTags
    .map((tag) => FUNCTION_TAG_LABELS[tag])
    .sort((a, b) => b.length - a.length);
  for (const label of tagLabels) {
    const suffix = ` ${label}`;
    if (trimmed.endsWith(suffix)) return trimmed.slice(0, -suffix.length).trim();
  }
  return trimmed;
}

export function sumIndexedModels(state: ApiSettingsState) {
  return state.modelIndexes.reduce(
    (sum, index) =>
      sum + index.models.filter((model) => isSupportedModelCategory(model.inferredCategory)).length,
    0,
  );
}

export function isSupportedModelCategory(category: ModelCategory): category is SupportedModelCategory {
  return SUPPORTED_CATEGORY_SET.has(category);
}

export function isRemoteModelInIndex(
  state: ApiSettingsState,
  model: Pick<ToolModelRecord, 'providerId' | 'remoteModelId'>,
) {
  const index = state.modelIndexes.find((item) => item.providerId === model.providerId);
  return !index || index.models.some((item) => item.remoteModelId === model.remoteModelId);
}

export function loadDiagnosticReason(diagnostic: ApiSettingsLoadDiagnostic) {
  if (diagnostic.code === 'settings-migration-not-persisted') {
    return '配置已读取，但更新保存失败；请重试读取或重新保存配置。';
  }
  if (diagnostic.code === 'vault_mismatch') {
    return '发现未关联当前中转站的本地 Key；请检查并清理不再使用的配置。';
  }
  return diagnostic.reason;
}

export function filterRemoteModels(models: RemoteModelOption[], search = '') {
  const query = search.trim().toLowerCase();
  if (!query) return models;
  return models.filter((model) => remoteModelOptionSearchText(model).includes(query));
}

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function modelIndexLabel(provider: ProviderCardState) {
  if (provider.modelIndexStatus === 'loading') return '拉取中';
  if (provider.modelIndexStatus === 'failed') return '失败';
  if (provider.modelIndexStatus === 'ready') return '';
  return '未拉取';
}

export function modelGroupConnectionIdentity(state: ApiSettingsState, category: ModelCategory) {
  return state.models
    .filter((model) => model.category === category)
    .map((model) => {
      const provider = state.providers.find((item) => item.id === model.providerId);
      return [
        model.id,
        model.remoteModelId,
        provider
          ? `${providerVerificationFingerprint(provider)}@${provider.configRevision ?? 0}`
          : 'provider-missing',
      ].join(':');
    })
    .sort()
    .join('|');
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function readImportFileText(file: File) {
  if (typeof file.text === 'function') return file.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('配置文件读取失败。'));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsText(file);
  });
}

export async function saveSessionCredential(providerId: string, credential: string) {
  return mutateSessionCredential('PUT', { providerId, credential });
}

export async function clearSessionCredential(providerId: string) {
  return mutateSessionCredential('DELETE', { providerId });
}

export async function mutateSessionCredential(method: 'PUT' | 'DELETE', body: Record<string, string>) {
  const response = await fetch('/api/session/provider-credential', {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(parsed?.error?.code ?? `HTTP_${response.status}`);
  window.dispatchEvent(new CustomEvent('spine:provider-credentials-changed'));
  return parsed;
}
