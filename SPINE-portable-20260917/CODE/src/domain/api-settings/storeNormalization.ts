import {
  API_SETTINGS_SCHEMA_VERSION,
  CAPABILITY_LABELS,
  FUNCTION_TAG_LABELS,
  MODEL_CATEGORY_LABELS,
  VIDEO_OPERATION_PROFILE_LABELS,
  audioOperationForProfile,
  audioOperationProfilesForModel,
  defaultAudioOperationProfileForModel,
  modelListContractForId,
  modelListContractForProviderProfile,
  modelListContractIdForProviderProfile,
  modelOperationForFunctionTag,
  reasoningAuthStrategiesForProfile,
  requiresProtocolReviewForOperation,
  videoOperationProfilesForFunctionTag,
} from './defaults';
import type { SecretVaultErrorCode } from './providerSecretVault';
import {
  classifyRemoteModelName,
  inferFunctionTagsForRemoteModel,
} from './remoteModelClassification';
import { findModelCapabilityProfile } from './modelCapabilityRegistry';
import { isCustomReskinImageProfileId } from './dmxImageBindingManifest';
import { reasoningModelProtocolForRemoteModel } from './reasoningModelProtocolRegistry';
import { buildCallableEndpoint } from './providerEndpoint.ts';
import { isPlaceholderModelListBaseUrl } from './providerProbe';
import type { SanitizedApiSettingsExport } from './apiSettingsImportExport';
import type {
  ApiSettingsLoadDiagnosticCode,
  ApiSettingsPersistedStateV2,
  ApiSettingsState,
  AudioOperationProfileId,
  CallableModelConfig,
  ManualModelInput,
  ModelCategory,
  ModelFunctionTag,
  ModelListContract,
  ModelListContractId,
  ModelOperationEndpoint,
  ModelTaskOperationEndpoint,
  ModelTaskOperationSet,
  ModelVerificationState,
  ProviderCardState,
  ProviderModelIndex,
  ProviderProfileId,
  RemoteModelCandidate,
  RemoteModelOption,
  ToolModelRecord,
} from './types';

export type ApiSettingsRecoveryFailureCode =
  | 'confirmation_required'
  | 'storage_denied'
  | 'migration_failed'
  | 'rollback_failed'
  | 'corrupted';

export const MODEL_VERIFICATION_PROGRESS: readonly ModelVerificationState[] = [
  'documented',
  'indexed',
  'fixture_verified',
];

export function remoteModelOptionSearchText(model: RemoteModelOption) {
  const tagText = model.inferredTags
    .flatMap((tag) => [tag, FUNCTION_TAG_LABELS[tag]])
    .filter(Boolean)
    .join(' ');
  const capabilityText = model.inferredCapabilities
    .flatMap((capability) => [capability, CAPABILITY_LABELS[capability]])
    .filter(Boolean)
    .join(' ');
  return [
    model.remoteModelId,
    model.displayName,
    model.inferredCategory,
    MODEL_CATEGORY_LABELS[model.inferredCategory],
    tagText,
    capabilityText,
  ]
    .join(' ')
    .toLowerCase();
}

export function normalizeBaseUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed;
}

export { buildCallableEndpoint } from './providerEndpoint.ts';

export function buildCallableTaskEndpoints(
  provider: ProviderCardState,
  task: ModelTaskOperationSet,
): NonNullable<CallableModelConfig['taskEndpoints']> {
  const endpoint = (operation: ModelTaskOperationEndpoint) =>
    buildCallableEndpoint(provider.baseUrl, operation.path, provider.profileId);
  return {
    query: endpoint(task.query),
    ...(task.result ? { result: endpoint(task.result) } : {}),
    ...(task.download ? { download: endpoint(task.download) } : {}),
    ...(task.cancel ? { cancel: endpoint(task.cancel) } : {}),
    ...(task.uploads?.length ? { uploads: task.uploads.map(endpoint) } : {}),
  };
}

export function normalizeState(value: unknown): ApiSettingsState {
  if (!isRecord(value)) throw new Error('Invalid API settings root');
  if (value.providers !== undefined && !Array.isArray(value.providers)) {
    throw new Error('Invalid API settings providers');
  }
  const rawProviders = Array.isArray(value.providers) ? value.providers : [];
  const rawProviderIds = new Set<string>();
  for (const rawProvider of rawProviders) {
    if (!isRecord(rawProvider) || typeof rawProvider.id !== 'string' || !rawProvider.id.trim()) {
      throw new Error('Invalid API settings provider');
    }
    const providerId = rawProvider.id.trim();
    if (rawProviderIds.has(providerId)) throw new Error('Duplicate API settings provider id');
    rawProviderIds.add(providerId);
  }
  const legacyHeaderProviderIds = new Set(
    rawProviders
      .filter(isRecord)
      .filter((provider) => providerHasLegacyDmxModelListHeader(provider.modelListContract))
      .map((provider) => String(provider.id ?? ''))
      .filter(Boolean),
  );
  const providers = rawProviders.map(normalizeProvider);
  const providersById = new Map(providers.map((provider) => [provider.id, provider]));
  const normalizedState: ApiSettingsState = {
    schemaVersion: API_SETTINGS_SCHEMA_VERSION,
    providers,
    defaultProviderId: typeof value.defaultProviderId === 'string' ? value.defaultProviderId : null,
    pendingModels: Array.isArray(value.pendingModels)
      ? value.pendingModels
          .map((candidate) => normalizeRemoteModelCandidate(candidate))
          .filter(isRemoteModelCandidate)
      : [],
    modelIndexes: Array.isArray(value.modelIndexes)
      ? value.modelIndexes.map(normalizeModelIndex)
      : [],
    models: Array.isArray(value.models)
      ? value.models
          .map((model) => normalizeModel(model, providersById.get(model.providerId)?.profileId))
          .filter(isModelRecord)
      : [],
    stateRevision:
      Number.isInteger(value.stateRevision) && Number(value.stateRevision) >= 0
        ? Number(value.stateRevision)
        : 0,
    secretPresenceByProvider: {},
    modelConnectionStates: {},
  };
  const providerIds = new Set(providers.map((provider) => provider.id));
  if (normalizedState.modelIndexes.some((index) => !providerIds.has(index.providerId))) {
    throw new Error('Dangling API settings model index provider');
  }
  if (normalizedState.pendingModels.some((candidate) => !providerIds.has(candidate.providerId))) {
    throw new Error('Dangling API settings pending model provider');
  }
  if (normalizedState.models.some((model) => !providerIds.has(model.providerId))) {
    throw new Error('Dangling API settings model provider');
  }
  if (
    new Set(normalizedState.modelIndexes.map((index) => index.providerId)).size !==
    normalizedState.modelIndexes.length
  ) {
    throw new Error('Duplicate API settings model index');
  }
  if (
    new Set(normalizedState.models.map((model) => model.id)).size !== normalizedState.models.length
  ) {
    throw new Error('Duplicate API settings model id');
  }
  const next = invalidatePlaceholderProviderState(
    invalidateProviderConnectionState(
      normalizedState,
      legacyHeaderProviderIds,
      'DMXAPI 模型列表请求头已迁移，请重新拉取模型索引。',
    ),
  );
  const defaultProviderId = defaultProviderIdFromState(next);
  return {
    ...next,
    defaultProviderId,
    providers: next.providers.map((provider) => ({
      ...provider,
      isDefault: provider.id === defaultProviderId,
    })),
  };
}

export function invalidateProviderConnectionState(
  state: ApiSettingsState,
  providerIds: Set<string>,
  message: string,
): ApiSettingsState {
  if (!providerIds.size) return state;
  return {
    ...state,
    providers: ensureProviderDefault(
      state.providers.map((provider) =>
        providerIds.has(provider.id)
          ? {
              ...provider,
              modelIndexStatus: 'idle',
              modelIndexState: 'stale',
              modelIndexUpdatedAt: undefined,
              remoteModelCount: 0,
              pendingModelCount: 0,
              probeStatus: 'idle',
              probeMessage: message,
            }
          : provider,
      ),
    ),
    pendingModels: state.pendingModels.filter(
      (candidate) => !providerIds.has(candidate.providerId),
    ),
    modelIndexes: state.modelIndexes.filter((index) => !providerIds.has(index.providerId)),
    models: state.models.map((model) =>
      providerIds.has(model.providerId)
        ? { ...model, enabled: false, activeForTools: false }
        : model,
    ),
  };
}

export function invalidatePlaceholderProviderState(state: ApiSettingsState): ApiSettingsState {
  const placeholderProviderIds = new Set(
    state.providers
      .filter((provider) => isPlaceholderModelListBaseUrl(provider.baseUrl))
      .map((provider) => provider.id),
  );

  if (!placeholderProviderIds.size) return state;

  return {
    ...state,
    providers: ensureProviderDefault(
      state.providers.map((provider) =>
        placeholderProviderIds.has(provider.id)
          ? {
              ...provider,
              modelIndexStatus: 'failed',
              modelIndexState: 'failed',
              modelIndexUpdatedAt: undefined,
              remoteModelCount: 0,
              pendingModelCount: 0,
              probeStatus: 'fail',
              probeMessage: '当前是示例中转站地址，换成真实中转站地址后再拉取模型。',
            }
          : provider,
      ),
    ),
    pendingModels: state.pendingModels.filter(
      (candidate) => !placeholderProviderIds.has(candidate.providerId),
    ),
    modelIndexes: state.modelIndexes.filter(
      (index) => !placeholderProviderIds.has(index.providerId),
    ),
    models: state.models.filter((model) => !placeholderProviderIds.has(model.providerId)),
  };
}

export function normalizeProvider(value: unknown): ProviderCardState {
  const provider = isRecord(value) ? value : {};
  const rawContract = isRecord(provider.modelListContract)
    ? (provider.modelListContract as unknown as ModelListContract)
    : undefined;
  const rawContractId = isModelListContractId(provider.modelListContractId)
    ? provider.modelListContractId
    : rawContract?.contractId;
  const inferredProfile = rawContract
    ? inferProviderProfileId(rawContract)
    : rawContractId
      ? profileIdForModelListContractId(rawContractId)
      : 'dmxapi';
  const profileId = isProviderProfileId(provider.profileId) ? provider.profileId : inferredProfile;
  const contractId = rawContractId ?? modelListContractIdForProviderProfile(profileId);
  const builtInContract = modelListContractForId(contractId);
  const contractProfileMismatch = contractId !== modelListContractIdForProviderProfile(profileId);
  const legacyContractUnsafe = Boolean(
    contractProfileMismatch ||
    (rawContract && !isSafeLegacyModelListContract(rawContract, builtInContract)),
  );
  const modelListAccountId = normalizeControlledText(
    provider.modelListAccountId ?? extractModelListAccountId(rawContract),
    512,
  );
  const modelListPath = normalizeControlledPath(provider.modelListPath ?? rawContract?.path);
  const requestedModelsUrl = normalizeControlledUrlValue(
    provider.modelsUrl ?? rawContract?.modelsUrl,
  );
  const modelsUrl =
    requestedModelsUrl && isSameOriginModelsUrl(String(provider.baseUrl ?? ''), requestedModelsUrl)
      ? requestedModelsUrl
      : undefined;
  const unsafeModelsUrl = Boolean(requestedModelsUrl && !modelsUrl);
  const contract = normalizeModelListContract(
    {
      ...builtInContract,
      path: modelListPath || builtInContract.path,
      modelsUrl,
      transportPolicy:
        provider.transportPolicy === 'allow-local-http' ||
        rawContract?.transportPolicy === 'allow-local-http'
          ? 'allow-local-http'
          : 'https-only',
      headers: applyModelListAccountId(builtInContract.headers, modelListAccountId),
    },
    profileId,
  );
  const configRevision =
    Number.isInteger(provider.configRevision) && Number(provider.configRevision) >= 0
      ? Number(provider.configRevision)
      : 0;
  return {
    id: String(provider.id ?? ''),
    profileId,
    name: String(provider.name ?? ''),
    baseUrl: String(provider.baseUrl ?? ''),
    enabled: provider.enabled !== false && !legacyContractUnsafe && !unsafeModelsUrl,
    isDefault: provider.isDefault === true,
    apiKeyStored: provider.apiKeyStored === true,
    secretPresence: 'unknown',
    connectionState: isProviderConnectionState(provider.connectionState)
      ? provider.connectionState
      : provider.probeStatus === 'pass'
        ? 'passed'
        : provider.probeStatus === 'fail'
          ? 'failed'
          : 'idle',
    modelIndexState: isProviderModelIndexState(provider.modelIndexState)
      ? provider.modelIndexState
      : modelIndexStateFromLegacy(
          provider.modelIndexStatus === 'loading' ||
            provider.modelIndexStatus === 'ready' ||
            provider.modelIndexStatus === 'failed'
            ? provider.modelIndexStatus
            : 'idle',
        ),
    configRevision,
    lastRequestError: isProviderRequestError(provider.lastRequestError)
      ? provider.lastRequestError
      : undefined,
    modelListAccountId,
    manualReviewRequired:
      legacyContractUnsafe || unsafeModelsUrl || provider.manualReviewRequired === true,
    modelListContract: contract,
    modelIndexStatus:
      provider.modelIndexStatus === 'loading' ||
      provider.modelIndexStatus === 'ready' ||
      provider.modelIndexStatus === 'failed'
        ? provider.modelIndexStatus
        : 'idle',
    modelIndexUpdatedAt:
      typeof provider.modelIndexUpdatedAt === 'string' ? provider.modelIndexUpdatedAt : undefined,
    remoteModelCount: Number(provider.remoteModelCount) || 0,
    pendingModelCount: Number(provider.pendingModelCount) || 0,
    probeStatus:
      provider.probeStatus === 'pass' || provider.probeStatus === 'fail'
        ? provider.probeStatus
        : 'idle',
    probeMessage:
      legacyContractUnsafe || unsafeModelsUrl
        ? '模型列表合同或地址未通过安全校验，已停用；请重新选择服务类型并检查地址后保存。'
        : typeof provider.probeMessage === 'string'
          ? provider.probeMessage
          : undefined,
  };
}

export function normalizeModel(
  model: ToolModelRecord,
  providerProfileId?: ProviderProfileId,
): ToolModelRecord | null {
  if (!model || !model.id || !model.remoteModelId) return null;
  const persistedModelName =
    model.modelName || model.displayName || model.chineseName || model.remoteModelId;
  const classified = classifyRemoteModelName(model.remoteModelId);
  const inferredCapabilities =
    classified.category === model.category ? classified.capabilities : [];
  const functionTags = displayFunctionTagsForModel(
    model.remoteModelId,
    model.category,
    Array.isArray(model.functionTags) && model.functionTags.length
      ? model.functionTags
      : defaultFunctionTagsForModel(model.category),
  );
  const operationTag = normalizeOperationTag(model, functionTags);
  const modelName = normalizeGeneratedWan27ModelName(
    model.remoteModelId,
    operationTag,
    persistedModelName,
  );
  const persistedAudioProfile = isAudioOperationProfileId(model.operation?.profileId)
    ? model.operation.profileId
    : undefined;
  const allowedAudioProfiles =
    model.category === 'audio'
      ? audioOperationProfilesForModel(operationTag, model.remoteModelId)
      : [];
  const audioOperationProfileId =
    persistedAudioProfile && allowedAudioProfiles.includes(persistedAudioProfile)
      ? persistedAudioProfile
      : defaultAudioOperationProfileForModel(operationTag, model.remoteModelId);
  const persistedImageProfile =
    model.category === 'image' && isCustomReskinImageProfileId(model.operation?.profileId)
      ? model.operation.profileId
      : undefined;
  const fallbackOperation = modelOperationForFunctionTag(operationTag, {
    providerProfileId,
    remoteModelId: model.remoteModelId,
    imageOperationProfileId: persistedImageProfile,
    audioOperationProfileId,
  });
  const persistedOperation = model.operation ?? fallbackOperation;
  const unregisteredImageContract =
    model.category === 'image' && requiresProtocolReviewForOperation(fallbackOperation);
  const staleImageContract =
    model.category === 'image' &&
    !unregisteredImageContract &&
    !requiresProtocolReviewForOperation(fallbackOperation) &&
    operationContractMismatch(persistedOperation, fallbackOperation);
  const unresolvedLegacyImageContract =
    staleImageContract && requiresProtocolReviewForOperation(persistedOperation);
  const unsafeLegacyReasoningContract =
    model.category === 'reasoning_multimodal' &&
    (!model.operation || !isReasoningOperation(model.operation));
  const legacyAudioContract =
    model.category === 'audio' &&
    (!model.operation || model.operation.profileId === 'dmx.music.generate.v1');
  const unregisteredAudioContract = model.category === 'audio' && !audioOperationProfileId;
  const staleAudioContract =
    model.category === 'audio' &&
    !legacyAudioContract &&
    !unregisteredAudioContract &&
    audioOperationContractMismatch(persistedOperation, fallbackOperation);
  const operation =
    unsafeLegacyReasoningContract ||
    staleImageContract ||
    unregisteredImageContract ||
    legacyAudioContract ||
    staleAudioContract ||
    unregisteredAudioContract
      ? fallbackOperation
      : persistedOperation;
  const requiresProtocolReview =
    (model.requiresProtocolReview === true && model.category !== 'image') ||
    unsafeLegacyReasoningContract ||
    unregisteredImageContract ||
    (staleImageContract && !unresolvedLegacyImageContract) ||
    staleAudioContract ||
    unregisteredAudioContract ||
    requiresProtocolReviewForOperation(operation);
  const featureNote = '';
  return {
    id: model.id,
    providerId: model.providerId,
    remoteModelId: model.remoteModelId,
    displayName: modelName,
    modelName,
    featureNote,
    category: model.category,
    capabilities:
      model.category === 'image' || model.category === 'audio'
        ? inferredCapabilities
        : Array.from(
            new Set([
              ...(Array.isArray(model.capabilities) ? model.capabilities : []),
              ...inferredCapabilities,
            ]),
          ),
    functionTags,
    operationTag,
    description: featureNote,
    enabled: model.enabled === true && !requiresProtocolReview,
    activeForTools: model.activeForTools === true && !requiresProtocolReview,
    requiresProtocolReview,
    operation: {
      profileId: operation.profileId ?? fallbackOperation.profileId,
      executionMode: operation.executionMode ?? fallbackOperation.executionMode,
      method: 'POST',
      path: operation.path,
      authStrategy: operation.authStrategy ?? 'bearer',
      contentType: operation.contentType ?? 'application/json',
      requestBodyType: operation.requestBodyType ?? 'openai_images_json',
      responseType: operation.responseType ?? 'image_url_or_b64',
      requestDefaults: operation.requestDefaults,
      task: operation.task ? normalizeTaskOperationSet(operation.task) : undefined,
    },
    createdAt: model.createdAt || new Date().toISOString(),
  };
}

export function normalizeTaskOperationSet(value: unknown): ModelTaskOperationSet | undefined {
  if (!isRecord(value)) return undefined;
  const query = normalizeTaskOperationEndpoint(value.query ?? value.poll);
  if (!query) return undefined;
  const result = normalizeTaskOperationEndpoint(value.result);
  const download = normalizeTaskOperationEndpoint(value.download);
  const cancel = normalizeTaskOperationEndpoint(value.cancel);
  const uploads = Array.isArray(value.uploads)
    ? value.uploads.map(normalizeTaskOperationEndpoint).filter(isTaskOperationEndpoint)
    : [];
  return {
    query,
    ...(result ? { result } : {}),
    ...(download ? { download } : {}),
    ...(cancel ? { cancel } : {}),
    ...(uploads.length ? { uploads } : {}),
  };
}

export function normalizeTaskOperationEndpoint(
  value: unknown,
): ModelTaskOperationEndpoint | undefined {
  if (
    !isRecord(value) ||
    (value.method !== 'GET' && value.method !== 'POST') ||
    typeof value.path !== 'string' ||
    typeof value.authStrategy !== 'string' ||
    (value.contentType !== 'application/json' && value.contentType !== 'multipart/form-data') ||
    typeof value.requestBodyType !== 'string' ||
    typeof value.responseType !== 'string'
  ) {
    return undefined;
  }
  return {
    method: value.method,
    path: value.path,
    authStrategy: value.authStrategy as ModelTaskOperationEndpoint['authStrategy'],
    contentType: value.contentType,
    requestBodyType: value.requestBodyType as ModelTaskOperationEndpoint['requestBodyType'],
    responseType: value.responseType as ModelTaskOperationEndpoint['responseType'],
  };
}

export function isTaskOperationEndpoint(
  value: ModelTaskOperationEndpoint | undefined,
): value is ModelTaskOperationEndpoint {
  return value !== undefined;
}

export function isModelRecord(model: ToolModelRecord | null): model is ToolModelRecord {
  return model !== null;
}

export function defaultFunctionTagsForModel(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image') return ['text_to_image'];
  if (category === 'video') return ['text_to_video'];
  if (category === 'audio') return ['music_generation'];
  return ['reasoning'];
}

export function upsertModel(models: ToolModelRecord[], model: ToolModelRecord) {
  return models.some((item) => item.id === model.id)
    ? models.map((item) => (item.id === model.id ? model : item))
    : [...models, model];
}

export function upsertModelIndex(indexes: ProviderModelIndex[], modelIndex: ProviderModelIndex) {
  return indexes.some((item) => item.providerId === modelIndex.providerId)
    ? indexes.map((item) => (item.providerId === modelIndex.providerId ? modelIndex : item))
    : [...indexes, modelIndex];
}

export function ensureProviderDefault(providers: ProviderCardState[]) {
  if (!providers.length) return providers;
  if (providers.some((provider) => provider.isDefault)) return providers;
  return providers.map((provider, index) => ({
    ...provider,
    isDefault: index === 0,
  }));
}

export function createProviderModelIndex(
  providerId: string,
  remoteModelIds: string[],
  now = new Date(),
  configRevision = 0,
): ProviderModelIndex {
  return {
    providerId,
    updatedAt: now.toISOString(),
    status: 'ready',
    configRevision,
    models: Array.from(new Set(remoteModelIds.map((value) => value.trim()).filter(Boolean))).map(
      (remoteModelId) => {
        const classified = classifyRemoteModelName(remoteModelId);
        return {
          id: remoteModelOptionId(providerId, remoteModelId),
          providerId,
          remoteModelId,
          displayName: recommendedRemoteDisplayName(remoteModelId),
          inferredCategory: classified.category,
          inferredTags: tagsForModelIdentity(remoteModelId, classified.category),
          inferredCapabilities: classified.capabilities,
        };
      },
    ),
  };
}

export function normalizeModelIndex(modelIndex: ProviderModelIndex): ProviderModelIndex {
  return {
    providerId: modelIndex.providerId,
    updatedAt: modelIndex.updatedAt || new Date().toISOString(),
    status: modelIndex.status ?? 'ready',
    configRevision: Number.isInteger(modelIndex.configRevision) ? modelIndex.configRevision : 0,
    models: Array.isArray(modelIndex.models)
      ? modelIndex.models
          .map((option) => normalizeRemoteModelOption(option, modelIndex.providerId))
          .filter(isRemoteModelOption)
      : [],
  };
}

export function normalizeRemoteModelOption(
  option: unknown,
  providerId: string,
): RemoteModelOption | null {
  if (!isRecord(option)) return null;
  if (
    typeof option.providerId === 'string' &&
    option.providerId.trim() &&
    option.providerId.trim() !== providerId
  ) {
    return null;
  }
  const remoteModelId = normalizeRemoteModelId(option.remoteModelId);
  if (!remoteModelId) return null;
  const classified = classifyRemoteModelName(remoteModelId);
  return {
    id: remoteModelOptionId(providerId, remoteModelId),
    providerId,
    remoteModelId,
    displayName:
      typeof option.displayName === 'string' && option.displayName.trim()
        ? option.displayName.trim()
        : recommendedRemoteDisplayName(remoteModelId),
    inferredCategory: classified.category,
    inferredTags: displayFunctionTagsForModel(
      remoteModelId,
      classified.category,
      Array.isArray(option.inferredTags) && option.inferredTags.length
        ? option.inferredTags.filter(isModelFunctionTag)
        : tagsForCategory(classified.category),
    ),
    inferredCapabilities: classified.capabilities,
  };
}

export function normalizeRemoteModelCandidate(value: unknown): RemoteModelCandidate | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const providerId = typeof value.providerId === 'string' ? value.providerId.trim() : '';
  const remoteModelId = normalizeRemoteModelId(value.remoteModelId);
  if (!id || !providerId || !remoteModelId) return null;
  const suggestedCategory = isModelCategory(value.suggestedCategory)
    ? value.suggestedCategory
    : classifyRemoteModelName(remoteModelId).category;
  const status = isRemoteModelCandidateStatus(value.status) ? value.status : 'pending';
  const now = new Date().toISOString();
  return {
    id,
    providerId,
    remoteModelId,
    displayName:
      typeof value.displayName === 'string' && value.displayName.trim()
        ? value.displayName.trim()
        : recommendedRemoteDisplayName(remoteModelId),
    status,
    ...(typeof value.availableForBinding === 'boolean'
      ? { availableForBinding: value.availableForBinding }
      : {}),
    suggestedCategory,
    suggestedCapabilities: Array.isArray(value.suggestedCapabilities)
      ? value.suggestedCapabilities.filter(isModelCapability)
      : classifyRemoteModelName(remoteModelId).capabilities,
    firstSeenAt: typeof value.firstSeenAt === 'string' ? value.firstSeenAt : now,
    lastSeenAt: typeof value.lastSeenAt === 'string' ? value.lastSeenAt : now,
  };
}

export function isRemoteModelCandidate(
  candidate: RemoteModelCandidate | null,
): candidate is RemoteModelCandidate {
  return candidate !== null;
}

export function isRemoteModelCandidateStatus(
  value: unknown,
): value is RemoteModelCandidate['status'] {
  return value === 'pending' || value === 'classified' || value === 'ignored' || value === 'conflict';
}

export function isModelCategory(value: unknown): value is ModelCategory {
  return value === 'image' || value === 'video' || value === 'audio' || value === 'reasoning_multimodal';
}

export function isModelCapability(value: unknown): value is ToolModelRecord['capabilities'][number] {
  return typeof value === 'string' && value.length > 0;
}

export function normalizeRemoteModelId(value: unknown) {
  if (typeof value !== 'string') return '';
  const normalized = value.trim();
  if (!normalized || normalized.length > 512 || hasUnsafeRemoteModelIdCharacters(normalized)) {
    return '';
  }
  return normalized;
}

export function hasUnsafeRemoteModelIdCharacters(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

export function isRemoteModelOption(option: RemoteModelOption | null): option is RemoteModelOption {
  return option !== null;
}

export function tagsForCategory(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image') return ['text_to_image'];
  if (category === 'video') return ['text_to_video'];
  if (category === 'audio') return ['music_generation'];
  return ['reasoning'];
}

export function tagsForModelIdentity(
  remoteModelId: string,
  category: ModelCategory,
): ModelFunctionTag[] {
  return displayFunctionTagsForModel(remoteModelId, category, tagsForCategory(category));
}

export function displayFunctionTagsForModel(
  remoteModelId: string,
  category: ModelCategory,
  currentTags: ModelFunctionTag[],
): ModelFunctionTag[] {
  const allowed = new Set(tagsAllowedForCategory(category));
  const profile = findModelCapabilityProfile(remoteModelId);
  if (profile?.category === category) {
    return profile.functionTags.filter((tag) => allowed.has(tag));
  }
  if (category === 'image' || category === 'audio') return [];
  return Array.from(
    new Set([...currentTags, ...inferFunctionTagsForRemoteModel(remoteModelId, category)]),
  ).filter((tag) => allowed.has(tag));
}

export function tagsAllowedForCategory(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image')
    return ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'];
  if (category === 'video')
    return [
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
    ];
  if (category === 'audio') return ['music_generation', 'lyric_generation'];
  return ['reasoning'];
}

export function modelSupportsCallableFunctionTag(
  model: ToolModelRecord,
  functionTag: ModelFunctionTag,
) {
  return model.operationTag === functionTag;
}

export function normalizeOperationTag(
  model: ToolModelRecord,
  functionTags: ModelFunctionTag[],
): ModelFunctionTag {
  if (
    isModelFunctionTag(model.operationTag) &&
    (model.category === 'image' ||
      model.category === 'audio' ||
      functionTags.includes(model.operationTag))
  ) {
    return model.operationTag;
  }
  const boundTag = boundFunctionTagFromModelId(model.id);
  if (boundTag && functionTags.includes(boundTag)) return boundTag;
  return functionTags[0] ?? defaultFunctionTagForModelCategory(model.category);
}

export function defaultFunctionTagForModelCategory(category: ModelCategory): ModelFunctionTag {
  if (category === 'image') return 'text_to_image';
  if (category === 'video') return 'text_to_video';
  if (category === 'audio') return 'music_generation';
  return 'reasoning';
}

export function modelNameFromInput(input: ManualModelInput) {
  return (
    input.modelName?.trim() ||
    input.chineseName?.trim() ||
    input.displayName.trim() ||
    input.remoteModelId.trim()
  );
}

export function createAudioBindingRecord(
  option: RemoteModelOption,
  functionTag: Extract<ModelFunctionTag, 'music_generation' | 'lyric_generation'>,
  operationProfileId: AudioOperationProfileId,
  existing?: ToolModelRecord,
  now = new Date(),
): ToolModelRecord {
  const modelName =
    existing?.modelName || existing?.displayName || option.displayName || option.remoteModelId;
  return {
    id:
      existing?.id ??
      `model.audio.${functionTag}.${slug(operationProfileId)}.${option.providerId}.${identitySegment(option.remoteModelId)}`,
    providerId: option.providerId,
    remoteModelId: option.remoteModelId,
    displayName: modelName,
    modelName,
    featureNote: '',
    category: 'audio',
    capabilities: option.inferredCapabilities,
    functionTags: option.inferredTags.filter(isAudioFunctionTag),
    operationTag: functionTag,
    description: '',
    enabled: false,
    activeForTools: false,
    requiresProtocolReview: false,
    operation: audioOperationForProfile(operationProfileId),
    createdAt: existing?.createdAt || now.toISOString(),
  };
}

export function isAudioFunctionTag(
  value: ModelFunctionTag,
): value is Extract<ModelFunctionTag, 'music_generation' | 'lyric_generation'> {
  return value === 'music_generation' || value === 'lyric_generation';
}

export function isAudioOperationProfileId(value: unknown): value is AudioOperationProfileId {
  return [
    'dmx.music-2.0.generate.sync.v1',
    'dmx.music-2.0.generate.stream.v1',
    'dmx.music-2.5.generate.sync.v1',
    'dmx.music-2.5.generate.stream.v1',
    'dmx.music-2.6.generate.sync.v1',
    'dmx.lyrics.generate.v1',
  ].includes(String(value));
}

export function validateManualModelInput(
  state: ApiSettingsState,
  input: ManualModelInput,
  provider: ProviderCardState | undefined,
  modelId: string,
  remoteModelId: string,
  modelName: string,
) {
  if (!provider) throw new Error('先选择有效 API 配置');
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
    throw new Error('换成真实中转站地址后再添加模型');
  }
  if (!provider.enabled) throw new Error('中转站已停用，启用后再添加模型');
  if (!remoteModelId) throw new Error('先填写模型 ID');
  if (!modelName) throw new Error('先填写模型名称');
  if (input.category === 'reasoning_multimodal') {
    if (!input.operationProfileId) throw new Error('先选择推理调用协议');
    if (!input.authStrategy) throw new Error('先选择推理鉴权方式');
    const protocolResolution = reasoningModelProtocolForRemoteModel(remoteModelId);
    if (
      protocolResolution.status === 'registered' &&
      !protocolResolution.allowedProfileIds.includes(input.operationProfileId)
    ) {
      throw new Error('当前推理调用协议与精确模型登记不匹配');
    }
    if (!reasoningAuthStrategiesForProfile(input.operationProfileId).includes(input.authStrategy)) {
      throw new Error('当前鉴权方式与推理协议不匹配');
    }
  }
  if (input.category === 'video') {
    const allowedProfiles = videoOperationProfilesForFunctionTag(input.functionTag, remoteModelId);
    if (!allowedProfiles.length) throw new Error('当前视频用途还没有已注册调用协议');
    if (!input.videoOperationProfileId) throw new Error('先选择视频调用协议');
    if (!allowedProfiles.includes(input.videoOperationProfileId)) {
      throw new Error('当前视频调用协议与用途不匹配');
    }
  }
  if (input.category === 'audio') {
    const allowedProfiles = audioOperationProfilesForModel(input.functionTag, remoteModelId);
    if (!allowedProfiles.length) throw new Error('当前音频用途还没有已注册调用协议');
    if (!input.audioOperationProfileId) throw new Error('先选择音频调用协议');
    if (!allowedProfiles.includes(input.audioOperationProfileId)) {
      throw new Error('当前音频调用协议与用途不匹配');
    }
  }
  if (state.models.some((model) => model.id === modelId)) {
    throw new Error(`${FUNCTION_TAG_LABELS[input.functionTag]}已添加`);
  }
}

export function recommendedRemoteDisplayName(remoteModelId: string) {
  return findModelCapabilityProfile(remoteModelId)?.displayName || remoteModelId;
}

export function normalizeGeneratedWan27ModelName(
  remoteModelId: string,
  operationTag: ModelFunctionTag,
  currentName: string,
) {
  const isLegacyI2vName =
    remoteModelId === 'wan2.7-i2v-2026-04-25' &&
    currentName.trim() === 'Wan 2.7 首帧生视频' &&
    operationTag !== 'image_to_video';
  const isLegacyR2vName =
    remoteModelId === 'wan2.7-r2v-2026-06-12' &&
    currentName.trim() === 'Wan 2.7 宫格故事板' &&
    operationTag === 'multi_subject_reference_video';
  if (!isLegacyI2vName && !isLegacyR2vName) {
    return currentName;
  }
  const [profileId] = videoOperationProfilesForFunctionTag(operationTag, remoteModelId);
  const profileLabel = profileId ? VIDEO_OPERATION_PROFILE_LABELS[profileId] : undefined;
  return profileLabel?.replace(/^DMXAPI\s+/, '') || currentName;
}

export function boundFunctionTagFromModelId(modelId: string): ModelFunctionTag | null {
  const [, , functionTag] = modelId.split('.');
  return isModelFunctionTag(functionTag) ? functionTag : null;
}

export function isModelFunctionTag(value: string | undefined): value is ModelFunctionTag {
  return Boolean(
    value &&
    [
      'text_to_image',
      'image_edit',
      'image_fusion',
      'image_variation',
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
      'music_generation',
      'lyric_generation',
      'reasoning',
    ].includes(value),
  );
}

export function normalizeModelListContract(
  contract?: ModelListContract,
  profileId?: ProviderProfileId,
): ModelListContract {
  const source = contract ?? modelListContractForProviderProfile(profileId ?? 'dmxapi');
  const contractId = isModelListContractId(source.contractId)
    ? source.contractId
    : modelListContractIdForProviderProfile(profileId ?? inferProviderProfileId(source));
  const fallback = modelListContractForId(contractId);
  const accountId = extractModelListAccountId(source);
  return {
    contractId,
    method: fallback.method,
    path: normalizeControlledPath(source.path) || fallback.path,
    modelsUrl: normalizeControlledUrlValue(source.modelsUrl),
    authStrategy: fallback.authStrategy,
    headers: applyModelListAccountId(fallback.headers, accountId),
    responseShape: fallback.responseShape,
    transportPolicy:
      source.transportPolicy === 'allow-local-http' ? 'allow-local-http' : 'https-only',
  };
}

export function extractModelListAccountId(contract?: ModelListContract): string | undefined {
  if (!contract || !Array.isArray(contract.headers)) return undefined;
  const header = contract.headers.find((item) => isDmxModelListUserHeader(String(item.name ?? '')));
  return normalizeControlledText(header?.value, 512);
}

export function applyModelListAccountId(
  headers: ModelListContract['headers'],
  accountId?: string,
) {
  return headers.map((header) =>
    isDmxModelListUserHeader(header.name) ? { ...header, value: accountId ?? '' } : { ...header },
  );
}

export function normalizeControlledText(value: unknown, maxLength: number) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || /[\r\n]/.test(normalized)) return undefined;
  return normalized;
}

export function normalizeControlledPath(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (
    !normalized ||
    !normalized.startsWith('/') ||
    normalized.includes('?') ||
    normalized.includes('#')
  ) {
    return undefined;
  }
  return normalized;
}

export function normalizeControlledUrlValue(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized || /[\r\n]/.test(normalized)) return undefined;
  if (normalized.startsWith('/')) {
    return normalized.includes('?') || normalized.includes('#') ? undefined : normalized;
  }
  try {
    const url = new URL(normalized);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

export function isSameOriginModelsUrl(baseUrl: string, modelsUrl: string) {
  if (modelsUrl.startsWith('/')) return true;
  try {
    return new URL(baseUrl).origin === new URL(modelsUrl).origin;
  } catch {
    return false;
  }
}

export function isSafeLegacyModelListContract(raw: ModelListContract, fallback: ModelListContract) {
  if (
    raw.method !== fallback.method ||
    raw.authStrategy !== fallback.authStrategy ||
    raw.responseShape !== fallback.responseShape ||
    !normalizeControlledPath(raw.path)
  ) {
    return false;
  }
  const rawHeaders = normalizeModelListHeaderTemplates(raw.headers);
  const expected = fallback.headers.map(
    (item) => `${normalizeModelListHeaderName(item.name).toLowerCase()}|${item.valueSource}`,
  );
  const actual = rawHeaders.map(
    (item) => `${normalizeModelListHeaderName(item.name).toLowerCase()}|${item.valueSource}`,
  );
  return (
    expected.length === actual.length && expected.every((item, index) => item === actual[index])
  );
}

export function normalizeModelListHeaderTemplates(headers: ModelListContract['headers']) {
  if (!Array.isArray(headers)) return [];
  return headers
    .map((header) => ({
      name: normalizeModelListHeaderName(String(header.name || '').trim()),
      valueSource: header.valueSource || 'static',
      value: header.value ?? '',
    }))
    .filter((header) => header.name);
}

export function providerConnectionFingerprint(
  provider: Pick<ProviderCardState, 'baseUrl' | 'profileId' | 'modelListContract'> &
    Partial<Pick<ProviderCardState, 'modelListAccountId'>>,
) {
  const contract = normalizeModelListContract(provider.modelListContract, provider.profileId);
  return JSON.stringify({
    baseUrl: normalizeBaseUrl(provider.baseUrl),
    profileId: provider.profileId,
    modelListAccountId: provider.modelListAccountId ?? extractModelListAccountId(contract) ?? '',
    modelListContract: {
      method: contract.method,
      path: contract.path,
      modelsUrl: contract.modelsUrl ?? '',
      authStrategy: contract.authStrategy,
      responseShape: contract.responseShape,
      headers: contract.headers.map((header) => ({
        name: header.name.trim().toLowerCase(),
        valueSource: header.valueSource,
        value:
          header.valueSource === 'api-key' || header.valueSource === 'bearer-api-key'
            ? ''
            : (header.value ?? ''),
      })),
    },
  });
}

export function inferProviderProfileId(contract?: ModelListContract): ProviderProfileId {
  if (!contract) return 'dmxapi';
  if (contract.headers.some((header) => isDmxModelListUserHeader(header.name))) {
    return 'dmxapi';
  }
  if (contract.headers.some((header) => header.name.toLowerCase() === 'x-goog-api-key')) {
    return 'gemini';
  }
  if (contract.authStrategy === 'bearer') return 'openai-compatible';
  return 'custom';
}

export function serializePersistedState(state: ApiSettingsState): ApiSettingsPersistedStateV2 {
  const providers = state.providers.map((provider) => {
    const contract = normalizeModelListContract(provider.modelListContract, provider.profileId);
    const contractId =
      contract.contractId ?? modelListContractIdForProviderProfile(provider.profileId);
    return {
      id: provider.id,
      profileId: provider.profileId,
      name: provider.name,
      baseUrl: provider.baseUrl,
      enabled: provider.enabled,
      transportPolicy: contract.transportPolicy ?? 'https-only',
      modelListContractId: contractId,
      modelListPath: contract.path,
      ...(contract.modelsUrl ? { modelsUrl: contract.modelsUrl } : {}),
      ...(provider.modelListAccountId
        ? { modelListAccountId: provider.modelListAccountId }
        : extractModelListAccountId(contract)
          ? { modelListAccountId: extractModelListAccountId(contract) }
          : {}),
      ...(provider.manualReviewRequired ? { manualReviewRequired: true } : {}),
      ...(provider.connectionState && provider.connectionState !== 'running'
        ? { connectionState: provider.connectionState }
        : {}),
      ...(provider.lastRequestError
        ? { lastRequestError: sanitizePersistedRequestError(provider.lastRequestError) }
        : {}),
      configRevision:
        Number.isInteger(provider.configRevision) && (provider.configRevision ?? 0) >= 0
          ? provider.configRevision!
          : 0,
    };
  });

  const indexes = state.modelIndexes.map((index) => ({
    providerId: index.providerId,
    updatedAt: index.updatedAt,
    status: index.status,
    configRevision: index.configRevision,
    models: index.models.map((model) => ({
      id: model.id,
      providerId: model.providerId,
      remoteModelId: model.remoteModelId,
      displayName: model.displayName,
      inferredCategory: model.inferredCategory,
      inferredTags: [...model.inferredTags],
      inferredCapabilities: [...model.inferredCapabilities],
    })),
  }));

  return {
    schemaVersion: API_SETTINGS_SCHEMA_VERSION,
    providers,
    defaultProviderId: defaultProviderIdFromProviders(providers, state.defaultProviderId),
    pendingModels: state.pendingModels.map((candidate) => ({ ...candidate })),
    modelIndexes: indexes,
    models: state.models.map((model) => clonePersistedModel(model)),
    stateRevision:
      Number.isInteger(state.stateRevision) && (state.stateRevision ?? 0) >= 0
        ? state.stateRevision!
        : 0,
  };
}

export function sanitizePersistedRequestError(
  error: NonNullable<ProviderCardState['lastRequestError']>,
) {
  return {
    code: error.code,
    message: error.message.slice(0, 240),
    providerId: error.providerId,
    configRevision: error.configRevision,
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.origin ? { origin: error.origin } : {}),
    ...(error.path ? { path: error.path } : {}),
    occurredAt: error.occurredAt,
  };
}

export function clonePersistedModel(model: ToolModelRecord): ToolModelRecord {
  return {
    ...model,
    capabilities: [...model.capabilities],
    functionTags: [...model.functionTags],
    operation: {
      ...model.operation,
      requestDefaults: model.operation.requestDefaults
        ? { ...model.operation.requestDefaults }
        : undefined,
      task: model.operation.task
        ? {
            ...model.operation.task,
            query: { ...model.operation.task.query },
            result: model.operation.task.result ? { ...model.operation.task.result } : undefined,
            download: model.operation.task.download
              ? { ...model.operation.task.download }
              : undefined,
            cancel: model.operation.task.cancel ? { ...model.operation.task.cancel } : undefined,
            uploads: model.operation.task.uploads
              ? model.operation.task.uploads.map((operation) => ({ ...operation }))
              : undefined,
          }
        : undefined,
    },
  };
}

export function defaultProviderIdFromState(
  state: Pick<ApiSettingsState, 'providers' | 'defaultProviderId'>,
) {
  return defaultProviderIdFromProviders(
    state.providers,
    state.defaultProviderId ?? state.providers.find((provider) => provider.isDefault)?.id,
  );
}

export function defaultProviderIdFromProviders(
  providers: Array<Pick<ProviderCardState, 'id' | 'enabled'> & { isDefault?: boolean }>,
  preferredId?: string | null,
) {
  const preferred = preferredId
    ? providers.find((provider) => provider.id === preferredId)
    : undefined;
  if (preferred?.enabled) return preferred.id;
  const marked = providers.find((provider) => provider.isDefault && provider.enabled);
  if (marked) return marked.id;
  return providers.find((provider) => provider.enabled)?.id ?? null;
}

export function modelIndexStateFromLegacy(
  status: ProviderCardState['modelIndexStatus'],
  index?: ProviderModelIndex,
): ProviderCardState['modelIndexState'] {
  if (index?.status) return index.status;
  if (status === 'loading') return 'syncing';
  if (status === 'ready') return 'ready';
  if (status === 'failed') return index?.models.length ? 'stale' : 'failed';
  return index?.models.length ? 'ready' : 'never';
}

export function legacyModelIndexStatus(
  state: ProviderCardState['modelIndexState'],
  fallback: ProviderCardState['modelIndexStatus'],
): ProviderCardState['modelIndexStatus'] {
  if (state === 'syncing') return 'loading';
  if (state === 'ready') return 'ready';
  if (state === 'failed' || state === 'cancelled' || state === 'stale') return 'failed';
  return fallback === 'ready' ? 'ready' : 'idle';
}

export function isReasoningOperation(operation: ModelOperationEndpoint) {
  return (
    [
      'openai_chat_completions_json',
      'openai_responses_reasoning_json',
      'gemini_reasoning_json',
      'anthropic_messages_json',
    ].includes(operation.requestBodyType) &&
    [
      'openai_chat_message',
      'openai_response_output_text',
      'gemini_text_parts',
      'anthropic_content_blocks',
    ].includes(operation.responseType)
  );
}

export function providerHasLegacyDmxModelListHeader(contract: unknown) {
  if (!isRecord(contract) || !Array.isArray(contract.headers)) return false;
  return contract.headers.some(
    (header) =>
      isRecord(header) &&
      String(header.name ?? '')
        .trim()
        .toLowerCase() === 'rix-api-user',
  );
}

export function normalizeModelListHeaderName(name: string) {
  return name.trim().toLowerCase() === 'rix-api-user' ? 'Dmx-Api-User' : name;
}

export function isDmxModelListUserHeader(name: string) {
  const normalized = name.trim().toLowerCase();
  return normalized === 'dmx-api-user' || normalized === 'rix-api-user';
}

export function operationContractMismatch(
  operation: ModelOperationEndpoint,
  fallbackOperation: ModelOperationEndpoint,
) {
  const operationProfileId = operation.profileId ?? fallbackOperation.profileId;
  return (
    operationProfileId !== fallbackOperation.profileId ||
    operation.path !== fallbackOperation.path ||
    operation.authStrategy !== fallbackOperation.authStrategy ||
    operation.requestBodyType !== fallbackOperation.requestBodyType ||
    operation.responseType !== fallbackOperation.responseType ||
    operation.contentType !== fallbackOperation.contentType
  );
}

export function audioOperationContractMismatch(
  operation: ModelOperationEndpoint,
  fallbackOperation: ModelOperationEndpoint,
) {
  return (
    operationContractMismatch(operation, fallbackOperation) ||
    operation.executionMode !== fallbackOperation.executionMode ||
    operation.method !== fallbackOperation.method ||
    operation.authStrategy !== fallbackOperation.authStrategy
  );
}

export function createProviderId(
  name: string,
  providers: ProviderCardState[],
  reservedProviderIds: Iterable<string> = [],
) {
  const base = slug(name) || 'provider';
  const reserved = new Set(reservedProviderIds);
  let next = base;
  let index = 2;
  while (providers.some((provider) => provider.id === next) || reserved.has(next)) {
    next = `${base}-${index++}`;
  }
  return next;
}

export function boundedProviderName(value: string) {
  const normalized = value.trim() || 'DMXAPI 中转站';
  if (normalized.length > 120 || /[\r\n]/.test(normalized)) {
    throw new Error('Provider 名称不能超过 120 个字符，且不能包含换行。');
  }
  return normalized;
}

export function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function identitySegment(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    encodeURIComponent(value.trim()).replace(/%/g, '_') ||
    'model'
  );
}

export function uniqueBindingId(baseId: string, remoteModelId: string, models: ToolModelRecord[]) {
  const conflict = models.find(
    (model) => model.id === baseId && model.remoteModelId !== remoteModelId,
  );
  if (!conflict) return baseId;
  let next = `${baseId}.${identityHash(remoteModelId)}`;
  let suffix = 2;
  while (models.some((model) => model.id === next && model.remoteModelId !== remoteModelId)) {
    next = `${baseId}.${identityHash(remoteModelId)}-${suffix++}`;
  }
  return next;
}

export function identityHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function remoteModelOptionId(providerId: string, remoteModelId: string) {
  return `remote.${providerId}.${encodeURIComponent(remoteModelId.trim())}`;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeLegacyImportEnvelope(value: unknown): SanitizedApiSettingsExport {
  if (
    !isRecord(value) ||
    value.schema !== 'gifcreate.api-settings.sanitized' ||
    value.version !== 2
  ) {
    throw new Error('只接受 Schema v2 脱敏 API 配置文件。');
  }
  return value as unknown as SanitizedApiSettingsExport;
}

export function isModelListContractId(value: unknown): value is ModelListContractId {
  return (
    value === 'dmx-model-list-v1' ||
    value === 'openai-model-list-v1' ||
    value === 'gemini-model-list-v1' ||
    value === 'custom-model-list-v1'
  );
}

export function profileIdForModelListContractId(value: ModelListContractId): ProviderProfileId {
  if (value === 'dmx-model-list-v1') return 'dmxapi';
  if (value === 'openai-model-list-v1') return 'openai-compatible';
  if (value === 'gemini-model-list-v1') return 'gemini';
  return 'custom';
}

export function isProviderProfileId(value: unknown): value is ProviderProfileId {
  return (
    value === 'dmxapi' || value === 'openai-compatible' || value === 'gemini' || value === 'custom'
  );
}

export function isProviderRequestError(
  value: unknown,
): value is NonNullable<ProviderCardState['lastRequestError']> {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    typeof value.providerId === 'string' &&
    Number.isInteger(value.configRevision) &&
    typeof value.occurredAt === 'string'
  );
}

export function diagnosticCodeForVaultError(
  code: SecretVaultErrorCode,
): Exclude<ApiSettingsRecoveryFailureCode, 'confirmation_required'> {
  if (code === 'storage_denied') return 'storage_denied';
  if (code === 'migration_failed') return 'migration_failed';
  if (code === 'rollback_failed') return 'rollback_failed';
  return 'corrupted';
}

export function recoveryCodeForDiagnostic(
  code: ApiSettingsLoadDiagnosticCode,
): Exclude<ApiSettingsRecoveryFailureCode, 'confirmation_required'> {
  if (code === 'storage-read-failed' || code === 'storage_denied') return 'storage_denied';
  if (code === 'settings-migration-failed' || code === 'migration_failed')
    return 'migration_failed';
  if (code === 'rollback_failed') return 'rollback_failed';
  return 'corrupted';
}

export function isProviderConnectionState(
  value: unknown,
): value is NonNullable<ProviderCardState['connectionState']> {
  return (
    value === 'idle' ||
    value === 'running' ||
    value === 'passed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'stale'
  );
}

export function isProviderModelIndexState(
  value: unknown,
): value is NonNullable<ProviderCardState['modelIndexState']> {
  return (
    value === 'never' ||
    value === 'syncing' ||
    value === 'ready' ||
    value === 'stale' ||
    value === 'failed' ||
    value === 'cancelled'
  );
}
