import {
  AUDIO_OPERATION_PROFILE_LABELS,
  REASONING_OPERATION_PROFILE_LABELS,
  VIDEO_OPERATION_PROFILE_LABELS,
  modelListContractForId,
} from './defaults';
import type {
  ApiSettingsState,
  ModelCategory,
  ModelFunctionTag,
  ModelListContractId,
  ProviderProfileId,
  ProviderTransportPolicy,
} from './types';
import { isLocalHost } from './networkTargetPolicy';

export const SANITIZED_API_SETTINGS_SCHEMA = 'gifcreate.api-settings.sanitized' as const;
export const SANITIZED_API_SETTINGS_VERSION = 2 as const;
export const SANITIZED_API_SETTINGS_MAX_BYTES = 2 * 1024 * 1024;
export const SANITIZED_API_SETTINGS_MAX_PROVIDERS = 100;
export const SANITIZED_API_SETTINGS_MAX_BINDINGS = 10_000;

export interface SanitizedProviderRecord {
  id: string;
  profileId: ProviderProfileId;
  name: string;
  baseUrl: string;
  enabled: boolean;
  transportPolicy: ProviderTransportPolicy;
  modelListContractId: ModelListContractId;
  modelsUrl?: string;
}

export interface SanitizedModelBindingRecord {
  id: string;
  providerId: string;
  remoteModelId: string;
  displayName: string;
  category: ModelCategory;
  functionTags: ModelFunctionTag[];
  /** The selected operation purpose. Optional for backward-compatible v2 files. */
  operationTag?: ModelFunctionTag;
  operationProfileId?: string;
}

export interface SanitizedApiSettingsExport {
  schema: typeof SANITIZED_API_SETTINGS_SCHEMA;
  version: typeof SANITIZED_API_SETTINGS_VERSION;
  exportedAt: string;
  defaultProviderId: string | null;
  providers: SanitizedProviderRecord[];
  modelBindings: SanitizedModelBindingRecord[];
}

export interface SanitizedImportPreview {
  added: number;
  replaced: number;
  disabled: number;
  dropped: number;
  remappedProviderIds: Array<{ from: string; to: string }>;
  needsKeyCount: number;
  staleBindingCount: number;
  providers: SanitizedProviderRecord[];
  modelBindings: SanitizedModelBindingRecord[];
}

export interface ApiSettingsMutationPlan {
  nextSanitizedState: SanitizedApiSettingsExport;
  providerIdMap: Record<string, string>;
  vaultPlan: Array<{ type: 'preserve' | 'new-provider-no-key'; providerId: string }>;
  evidenceInvalidations: string[];
}

export interface ImportPreviewOptions {
  /** Provider IDs already occupied by the current Store or its local Vault. */
  occupiedProviderIds?: Iterable<string>;
}

const PROFILE_IDS: readonly ProviderProfileId[] = [
  'dmxapi',
  'openai-compatible',
  'gemini',
  'custom',
];
const CONTRACT_IDS: readonly ModelListContractId[] = [
  'dmx-model-list-v1',
  'openai-model-list-v1',
  'gemini-model-list-v1',
  'custom-model-list-v1',
];
const CATEGORIES: readonly ModelCategory[] = [
  'reasoning_multimodal',
  'image',
  'video',
  'audio',
];
const FUNCTION_TAGS: readonly ModelFunctionTag[] = [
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
];

const REASONING_PROFILE_IDS = new Set(Object.keys(REASONING_OPERATION_PROFILE_LABELS));
// `dmx.video.generate.v1` is the explicit, blocked fallback operation used
// for indexed video models that do not yet have a registered submit contract.
// It has no user-facing label (and therefore is not a key in
// VIDEO_OPERATION_PROFILE_LABELS), but it is still a valid persisted
// ModelOperationProfileId.  Keep it in the sanitized schema allow-list so a
// harmless export/import round-trip does not fail or silently drop the
// operation identity for those models.
const VIDEO_PROFILE_IDS = new Set([
  ...Object.keys(VIDEO_OPERATION_PROFILE_LABELS),
  'dmx.video.generate.v1',
]);
const AUDIO_PROFILE_IDS = new Set([
  ...Object.keys(AUDIO_OPERATION_PROFILE_LABELS),
  'dmx.music.generate.v1',
]);
const IMAGE_PROFILE_IDS = new Set([
  'openai.images.generate.v1',
  'openai.images.edit.v1',
  'dmx.responses-image.v1',
  'dmx.seedream.images-generate.v1',
  'dmx.seedream.responses-image.v1',
  'dmx.wan.responses-image.v1',
  'dmx.qwen.images-generate.v1',
  'dmx.qwen.images-edit.v1',
  'dmx.qwen.responses-image.v1',
  'dmx.z-image.responses-image.v1',
  'gemini.generate-content-image.v1beta',
  'dmx.chat-image.v1',
  'dmx.mai.images-generate.v1',
  'dmx.mai.images-edit.v1',
  'dmx.ark.images-generate.v3',
  'dmx.images-json.generate.v1',
  'dmx.images-json.edit.v1',
  'dmx.images-json.reference.v1',
]);
const KNOWN_OPERATION_PROFILE_IDS = new Set([
  ...REASONING_PROFILE_IDS,
  ...VIDEO_PROFILE_IDS,
  ...AUDIO_PROFILE_IDS,
  ...IMAGE_PROFILE_IDS,
]);

export function createSanitizedExport(
  state: ApiSettingsState,
  exportedAt = new Date().toISOString(),
): SanitizedApiSettingsExport {
  const providers = state.providers.map((provider) => {
    const contract = provider.modelListContract;
    const contractId = contract.contractId ?? contractIdForProfile(provider.profileId);
    if (contractId !== contractIdForProfile(provider.profileId)) {
      throw new Error('Provider Profile 与模型列表合同不匹配，不能导出。');
    }
    const transportPolicy = contract.transportPolicy ?? 'https-only';
    const baseUrl = validateProviderUrl(provider.baseUrl, transportPolicy);
    const modelsUrl = contract.modelsUrl?.trim()
      ? validateModelsUrl(contract.modelsUrl, baseUrl)
      : undefined;
    return {
      id: provider.id,
      profileId: provider.profileId,
      name: provider.name,
      baseUrl,
      enabled: provider.enabled,
      transportPolicy,
      modelListContractId: contractId,
      ...(modelsUrl ? { modelsUrl } : {}),
    } satisfies SanitizedProviderRecord;
  });
  const modelBindings = state.models.map((model) => ({
    id: model.id,
    providerId: model.providerId,
    remoteModelId: model.remoteModelId,
    // `modelName` is the canonical user-editable value.  Prefer it when a
    // legacy record has a stale `displayName`, otherwise a sanitized export
    // would silently undo a rename on import.
    displayName: model.modelName || model.displayName || model.remoteModelId,
    category: model.category,
    functionTags: [...model.functionTags],
    ...(model.operationTag ? { operationTag: model.operationTag } : {}),
    ...(model.operation?.profileId ? { operationProfileId: model.operation.profileId } : {}),
  } satisfies SanitizedModelBindingRecord));
  const result: SanitizedApiSettingsExport = {
    schema: SANITIZED_API_SETTINGS_SCHEMA,
    version: SANITIZED_API_SETTINGS_VERSION,
    exportedAt,
    defaultProviderId: state.defaultProviderId ?? state.providers.find((item) => item.isDefault)?.id ?? null,
    providers,
    modelBindings,
  };
  assertNoSensitiveFields(result);
  return result;
}

export function parseSanitizedImport(value: unknown): SanitizedApiSettingsExport {
  if (!isRecord(value)) throw new Error('导入文件根结构无效。');
  assertExactKeys(value, ['schema', 'version', 'exportedAt', 'defaultProviderId', 'providers', 'modelBindings']);
  if (value.schema !== SANITIZED_API_SETTINGS_SCHEMA || value.version !== SANITIZED_API_SETTINGS_VERSION) {
    throw new Error('导入文件版本不受支持。');
  }
  if (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))) {
    throw new Error('导出时间无效。');
  }
  const encodedBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  if (encodedBytes > SANITIZED_API_SETTINGS_MAX_BYTES) throw new Error('导入文件超过 2 MiB 限制。');
  if (value.defaultProviderId !== null && typeof value.defaultProviderId !== 'string') {
    throw new Error('默认 Provider 引用无效。');
  }
  if (!Array.isArray(value.providers) || value.providers.length > SANITIZED_API_SETTINGS_MAX_PROVIDERS) {
    throw new Error('Provider 数量超过限制。');
  }
  if (!Array.isArray(value.modelBindings) || value.modelBindings.length > SANITIZED_API_SETTINGS_MAX_BINDINGS) {
    throw new Error('模型绑定数量超过限制。');
  }
  const providers = value.providers.map(parseProvider);
  const providerIds = new Set<string>();
  for (const provider of providers) {
    if (providerIds.has(provider.id)) throw new Error('导入文件包含重复 Provider ID。');
    providerIds.add(provider.id);
  }
  if (value.defaultProviderId !== null && !providerIds.has(value.defaultProviderId)) {
    throw new Error('默认 Provider 引用不存在。');
  }
  const modelBindings = value.modelBindings.map(parseBinding);
  const bindingIds = new Set<string>();
  for (const binding of modelBindings) {
    if (bindingIds.has(binding.id)) throw new Error('导入文件包含重复模型绑定 ID。');
    bindingIds.add(binding.id);
    if (!providerIds.has(binding.providerId)) throw new Error('模型绑定引用了不存在的 Provider。');
  }
  const result = {
    schema: SANITIZED_API_SETTINGS_SCHEMA,
    version: SANITIZED_API_SETTINGS_VERSION,
    exportedAt: value.exportedAt,
    defaultProviderId: value.defaultProviderId,
    providers,
    modelBindings,
  } satisfies SanitizedApiSettingsExport;
  assertNoSensitiveFields(result);
  return result;
}

export function createImportPreview(
  value: unknown,
  currentState?: Pick<ApiSettingsState, 'providers' | 'models'>,
  options: ImportPreviewOptions = {},
): SanitizedImportPreview {
  const parsed = parseSanitizedImport(value);
  const occupied = new Set([
    ...(currentState?.providers ?? []).map((provider) => provider.id),
    ...(options.occupiedProviderIds ?? []),
  ]);
  const providerIdMap: Record<string, string> = {};
  const remappedProviderIds: Array<{ from: string; to: string }> = [];
  const providers = parsed.providers.map((provider) => {
    let nextId = provider.id;
    let suffix = 2;
    while (occupied.has(nextId)) nextId = `${provider.id}-import-${suffix++}`;
    occupied.add(nextId);
    providerIdMap[provider.id] = nextId;
    if (nextId !== provider.id) remappedProviderIds.push({ from: provider.id, to: nextId });
    return { ...provider, id: nextId, enabled: false };
  });
  const modelBindings = parsed.modelBindings.map((binding) => ({
    ...binding,
    providerId: providerIdMap[binding.providerId] ?? binding.providerId,
  }));
  const existingIds = new Set((currentState?.models ?? []).map((model) => model.id));
  const dropped = modelBindings.filter((binding) => existingIds.has(binding.id)).length;
  const importedProviderIds = new Set(providers.map((provider) => provider.id));
  const staleBindingCount = modelBindings.filter((binding) => !importedProviderIds.has(binding.providerId)).length;
  return {
    added: providers.length,
    replaced: 0,
    disabled: providers.length,
    dropped,
    remappedProviderIds,
    needsKeyCount: providers.length,
    staleBindingCount,
    providers,
    modelBindings: modelBindings.filter((binding) => !existingIds.has(binding.id)),
  };
}

export function createMutationPlan(
  value: unknown,
  currentState?: Pick<ApiSettingsState, 'providers' | 'models'>,
  options: ImportPreviewOptions = {},
): ApiSettingsMutationPlan {
  const preview = createImportPreview(value, currentState, options);
  const providerIdMap = Object.fromEntries(
    preview.providers.map((provider) => {
      const original = preview.remappedProviderIds.find((item) => item.to === provider.id)?.from ?? provider.id;
      return [original, provider.id];
    }),
  );
  const nextSanitizedState: SanitizedApiSettingsExport = {
    schema: SANITIZED_API_SETTINGS_SCHEMA,
    version: SANITIZED_API_SETTINGS_VERSION,
    exportedAt: new Date().toISOString(),
    defaultProviderId: null,
    providers: preview.providers,
    modelBindings: preview.modelBindings,
  };
  return {
    nextSanitizedState,
    providerIdMap,
    vaultPlan: preview.providers.map((provider) => ({ type: 'new-provider-no-key', providerId: provider.id })),
    evidenceInvalidations: preview.providers.map((provider) => provider.id),
  };
}

export function assertNoSensitiveFields(value: unknown) {
  const hit = findSensitiveField(value);
  if (hit) throw new Error(`导入/导出包含敏感字段：${hit}。`);
}

export function findSensitiveField(value: unknown, path = '$'): string | null {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const hit = findSensitiveField(value[index], `${path}[${index}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const [key, entry] of Object.entries(value)) {
    if (isSensitiveKey(key)) return `${path}.${key}`;
    const hit = findSensitiveField(entry, `${path}.${key}`);
    if (hit) return hit;
  }
  return null;
}

function parseProvider(value: unknown): SanitizedProviderRecord {
  if (!isRecord(value)) throw new Error('导入 Provider 结构无效。');
  assertExactKeys(value, ['id', 'profileId', 'name', 'baseUrl', 'enabled', 'transportPolicy', 'modelListContractId', 'modelsUrl']);
  const id = boundedString(value.id, 200, 'Provider ID');
  const profileId = enumValue(value.profileId, PROFILE_IDS, 'Provider Profile');
  const name = boundedString(value.name, 120, 'Provider 名称');
  const transportPolicy = enumValue(value.transportPolicy, ['https-only', 'allow-local-http'] as const, '网络策略');
  const baseUrl = validateProviderUrl(value.baseUrl, transportPolicy);
  const modelListContractId = enumValue(value.modelListContractId, CONTRACT_IDS, '模型列表合同');
  const expectedContractId = contractIdForProfile(profileId);
  if (modelListContractId !== expectedContractId) {
    throw new Error('Provider Profile 与模型列表合同不匹配。');
  }
  const modelsUrl = value.modelsUrl === undefined ? undefined : validateModelsUrl(value.modelsUrl, baseUrl);
  // Force validation of the referenced built-in contract, even though the
  // actual contract is rebuilt by the Store/Registry after import.
  modelListContractForId(modelListContractId);
  return {
    id,
    profileId,
    name,
    baseUrl,
    enabled: value.enabled === true,
    transportPolicy,
    modelListContractId,
    ...(modelsUrl ? { modelsUrl } : {}),
  };
}

function parseBinding(value: unknown): SanitizedModelBindingRecord {
  if (!isRecord(value)) throw new Error('导入模型绑定结构无效。');
  assertExactKeys(value, [
    'id',
    'providerId',
    'remoteModelId',
    'displayName',
    'category',
    'functionTags',
    'operationTag',
    'operationProfileId',
  ]);
  const category = enumValue(value.category, CATEGORIES, '模型类别');
  const functionTags = Array.isArray(value.functionTags)
    ? value.functionTags.map((tag) => enumValue(tag, FUNCTION_TAGS, '模型用途'))
    : (() => { throw new Error('模型用途列表无效。'); })();
  if (!functionTags.length || functionTags.some((tag) => !functionTagAllowedForCategory(tag, category))) {
    throw new Error('模型类别与用途标签不匹配。');
  }
  const operationTag =
    value.operationTag === undefined
      ? undefined
      : enumValue(value.operationTag, FUNCTION_TAGS, '主调用用途');
  if (operationTag && !functionTagAllowedForCategory(operationTag, category)) {
    throw new Error('主调用用途与模型类别不匹配。');
  }
  const operationProfileId =
    value.operationProfileId === undefined
      ? undefined
      : boundedString(value.operationProfileId, 200, '调用协议');
  if (operationProfileId && !KNOWN_OPERATION_PROFILE_IDS.has(operationProfileId)) {
    throw new Error('调用协议不受支持。');
  }
  if (
    operationProfileId &&
    ((category === 'reasoning_multimodal' && !REASONING_PROFILE_IDS.has(operationProfileId)) ||
      (category === 'video' && !VIDEO_PROFILE_IDS.has(operationProfileId)) ||
      (category === 'audio' && !AUDIO_PROFILE_IDS.has(operationProfileId)) ||
      (category === 'image' && !IMAGE_PROFILE_IDS.has(operationProfileId)))
  ) {
    throw new Error('模型类别与调用协议不匹配。');
  }
  return {
    id: boundedString(value.id, 512, '模型绑定 ID'),
    providerId: boundedString(value.providerId, 200, '模型 Provider ID'),
    remoteModelId: boundedString(value.remoteModelId, 512, '远端模型 ID'),
    displayName: boundedString(value.displayName, 120, '模型名称'),
    category,
    functionTags,
    ...(operationTag === undefined ? {} : { operationTag }),
    ...(operationProfileId === undefined ? {} : { operationProfileId }),
  };
}

export function validateProviderUrl(value: unknown, transportPolicy: ProviderTransportPolicy = 'https-only') {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Provider 地址无效。');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Provider 地址格式无效。'); }
  if (url.username || url.password || url.search || url.hash) throw new Error('Provider 地址不能包含用户信息、查询参数或片段。');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && transportPolicy === 'allow-local-http' && isLocalHost(url.hostname))) {
    throw new Error('Provider 地址只允许 HTTPS，或明确的本地 HTTP。');
  }
  return url.toString().replace(/\/$/, '');
}

export function validateModelsUrl(value: unknown, baseUrl: string) {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('模型列表地址无效。');
  const base = new URL(baseUrl);
  let url: URL;
  try { url = new URL(value, base); } catch { throw new Error('模型列表地址格式无效。'); }
  if (url.origin !== base.origin || url.username || url.password || url.search || url.hash) {
    throw new Error('模型列表地址必须与 Provider 同源且不能包含敏感 URL 字段。');
  }
  return url.toString().replace(/\/$/, '');
}

function functionTagAllowedForCategory(tag: ModelFunctionTag, category: ModelCategory) {
  if (category === 'image') {
    return ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'].includes(tag);
  }
  if (category === 'video') {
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
    ].includes(tag);
  }
  if (category === 'audio') return ['music_generation', 'lyric_generation'].includes(tag);
  return tag === 'reasoning';
}

function boundedString(value: unknown, max: number, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\r\n]/.test(value)) {
    throw new Error(`${label}无效。`);
  }
  return value.trim();
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new Error(`${label}不受支持。`);
  return value as T;
}

function contractIdForProfile(profileId: ProviderProfileId): ModelListContractId {
  if (profileId === 'dmxapi') return 'dmx-model-list-v1';
  if (profileId === 'openai-compatible') return 'openai-model-list-v1';
  if (profileId === 'gemini') return 'gemini-model-list-v1';
  return 'custom-model-list-v1';
}

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).filter((key) => !allowedSet.has(key));
  if (unknown.length) throw new Error(`导入文件包含未知字段：${unknown[0]}。`);
}

function isSensitiveKey(key: string) {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return ['apikey', 'token', 'authorization', 'cookie', 'secret', 'username', 'password'].some(
    (part) => normalized.includes(part),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
