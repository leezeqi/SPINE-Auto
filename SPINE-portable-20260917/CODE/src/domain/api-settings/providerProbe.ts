import { fetchProviderModelList } from './providerModelListClient';
import type {
  ModelListContract,
  ProviderCardState,
  ProviderHeaderTemplate,
  ProviderRequestErrorCode,
} from './types';

export interface ProviderProbeResult {
  status: ProviderCardState['probeStatus'];
  message: string;
  remoteModelIds: string[];
  requestErrorCode?: ProviderRequestErrorCode;
}

export interface ProviderConnectionProbeResult {
  status: 'passed' | 'failed' | 'cancelled';
  providerId: string;
  modelCount: number;
  latencyMs: number;
  checkedAt: string;
  message: string;
  errorCode?: ProviderRequestErrorCode;
}

export async function runProviderConnectionProbe(
  provider: Pick<ProviderCardState, 'id' | 'baseUrl' | 'modelListContract'> &
    Partial<Pick<ProviderCardState, 'profileId' | 'configRevision'>>,
  apiKey: string | undefined,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
): Promise<ProviderConnectionProbeResult> {
  const startedAt = Date.now();
  const result = await modelListFetcher({
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    profileId: provider.profileId,
    modelListContract: provider.modelListContract,
    apiKey,
    configRevision: provider.configRevision ?? 0,
    signal,
    fetchImpl,
  });
  const checkedAt = new Date().toISOString();
  if (!result.ok) {
    return {
      status: result.error.code === 'ABORTED' ? 'cancelled' : 'failed',
      providerId: provider.id,
      modelCount: 0,
      latencyMs: Math.max(0, Date.now() - startedAt),
      checkedAt,
      message: result.error.message,
      errorCode: result.error.code,
    };
  }
  return {
    status: 'passed',
    providerId: provider.id,
    modelCount: result.value.models.length,
    latencyMs: result.value.latencyMs,
    checkedAt,
    message: result.value.models.length
      ? `连接成功，Provider 返回 ${result.value.models.length} 个模型。`
      : '连接成功，Provider 返回 0 个模型。',
  };
}

/**
 * Compatibility façade for older callers.  The business path is now the
 * bounded browser-direct model-list client; this function deliberately has
 * no proxy fallback or implicit second transport.
 */
export async function runProviderProbe(
  provider: Pick<ProviderCardState, 'baseUrl' | 'apiKeyStored' | 'modelListContract'> &
    Partial<Pick<ProviderCardState, 'profileId' | 'id' | 'configRevision'>>,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
): Promise<ProviderProbeResult> {
  if (!provider.baseUrl.trim()) {
    return { status: 'fail', message: '先填写中转站地址。', remoteModelIds: [] };
  }
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
    return {
      status: 'fail',
      message: '当前是示例中转站地址，换成真实中转站地址后再拉取模型。',
      remoteModelIds: [],
    };
  }
  // The compatibility façade receives the one-shot key explicitly.  The
  // formal Store/UI path obtains it from Vault and never trusts this runtime
  // boolean as persisted credential state.
  if (!apiKey) {
    return { status: 'fail', message: 'API Key 还没有保存。', remoteModelIds: [] };
  }

  const result = await modelListFetcher({
    providerId: provider.id ?? 'provider',
    baseUrl: provider.baseUrl,
    profileId: provider.profileId,
    modelListContract: provider.modelListContract,
    apiKey,
    configRevision: provider.configRevision ?? 0,
    signal,
    fetchImpl,
  });
  if (!result.ok) {
    return {
      status: 'fail',
      message: result.error.message,
      remoteModelIds: [],
      requestErrorCode: result.error.code,
    };
  }
  const count = result.value.models.length;
  return {
    status: 'pass',
    message: count ? `已读取 ${count} 个远端模型。` : '地址和认证可用，但没有解析到模型列表。',
    remoteModelIds: result.value.models.map((model) => model.remoteModelId),
  };
}

export function extractModelIds(
  payload: unknown,
  responseShape: ModelListContract['responseShape'] = 'openai-model-list',
): string[] {
  const data = extractModelArray(payload, responseShape);
  return Array.from(
    new Set(
      data
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (!isRecord(item)) return '';
          if (typeof item.id === 'string' && item.id.trim()) return item.id.trim();
          if (typeof item.model === 'string' && item.model.trim()) return item.model.trim();
          if (typeof item.name === 'string' && item.name.trim()) {
            return item.name.trim().replace(/^models\//u, '');
          }
          return '';
        })
        .filter(Boolean),
    ),
  );
}

export function buildModelListHeaders(contract: ModelListContract, apiKey: string) {
  const entries = contract.headers
    .map((header) => [header.name.trim(), resolveHeaderValue(header, apiKey)] as const)
    .filter((entry): entry is readonly [string, string] => Boolean(entry[0] && entry[1]));
  return Object.fromEntries(entries);
}

/** The DMXAPI account id is optional: https://doc.dmxapi.cn/model-list.html asks for the key only. */
export function missingModelListContractInputs(contract: ModelListContract) {
  return contract.headers
    .filter((header) => header.valueSource === 'user-input' && !isDmxAccountHeader(header.name) && !String(header.value ?? '').trim())
    .map((header) => header.name.trim() || '请求信息');
}

export function buildModelListUrl(baseUrl: string, path: string) {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = path.trim().startsWith('/') ? path.trim() : `/${path.trim()}`;
  const baseVersion = normalizedBase.match(/(\/v\d+(?:beta)?)$/i)?.[1];
  const pathVersion = normalizedPath.match(/^(\/v\d+(?:beta)?)(\/.*)$/i);
  if (baseVersion && pathVersion?.[1]?.toLowerCase() === baseVersion.toLowerCase()) {
    return `${normalizedBase}${pathVersion[2]}`;
  }
  return `${normalizedBase}${normalizedPath}`;
}

/** Returns deterministic same-origin candidates; it never adds a proxy URL. */
export function buildModelListCandidateUrls(baseUrl: string, path: string, modelsUrl?: string) {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const strippedBase = normalizedBase.replace(/\/v\d+(?:beta)?$/i, '');
  const normalizedPath = normalizePath(path || '/models');
  const baseHasVersion = normalizedBase !== strippedBase;
  const candidates = [
    ...buildExplicitModelListUrls(normalizedBase, modelsUrl),
    ...deriveModelListUrlsFromOperationEndpoint(normalizedBase, normalizedPath),
    buildModelListUrl(normalizedBase, normalizedPath),
    baseHasVersion ? buildModelListUrl(strippedBase, normalizedPath) : '',
    normalizedPath === '/models' ? '' : buildModelListUrl(normalizedBase, '/models'),
    baseHasVersion && normalizedPath !== '/models' ? buildModelListUrl(strippedBase, '/models') : '',
    !baseHasVersion && normalizedPath !== '/v1/models'
      ? buildModelListUrl(normalizedBase, '/v1/models')
      : '',
    baseHasVersion && normalizedPath !== '/v1/models'
      ? buildModelListUrl(strippedBase, '/v1/models')
      : '',
  ];
  return Array.from(new Set(candidates.filter(Boolean)));
}

function buildExplicitModelListUrls(baseUrl: string, modelsUrl?: string) {
  const trimmed = modelsUrl?.trim();
  if (!trimmed) return [];
  try {
    return [new URL(trimmed).toString().replace(/\/+$/, '')];
  } catch {
    // Relative values are supported by the compatibility URL helper.
  }
  const normalizedPath = normalizePath(trimmed);
  try {
    const base = new URL(baseUrl);
    if (trimmed.startsWith('/')) return [buildModelListUrl(base.origin, normalizedPath)];
    const basePath = base.pathname.replace(/\/+$/, '');
    const versionMatch = basePath.match(/^(.*?)(\/v\d+(?:beta)?)(?:\/.+)?$/i);
    if (versionMatch) {
      const [, beforeVersion, version] = versionMatch;
      return [buildModelListUrl(cloneUrlWithPath(base, `${beforeVersion}${version}`), normalizedPath)];
    }
  } catch {
    // Fall through to normal base/path composition.
  }
  return [buildModelListUrl(baseUrl, normalizedPath)];
}

function deriveModelListUrlsFromOperationEndpoint(baseUrl: string, path: string) {
  try {
    const url = new URL(baseUrl);
    const trimmedPath = url.pathname.replace(/\/+$/, '');
    const match = trimmedPath.match(/^(.*?)(\/v\d+(?:beta)?)(\/.+)$/i);
    if (!match) return [];
    const [, rootBeforeVersion, versionSegment] = match;
    const versionedRoot = cloneUrlWithPath(url, `${rootBeforeVersion}${versionSegment}`);
    if (isVersionedPath(path)) {
      return [
        buildModelListUrl(cloneUrlWithPath(url, rootBeforeVersion || '/'), path),
        buildModelListUrl(versionedRoot, '/models'),
      ];
    }
    return [buildModelListUrl(versionedRoot, path)];
  } catch {
    return [];
  }
}

function cloneUrlWithPath(url: URL, path: string) {
  const next = new URL(url.toString());
  next.pathname = path || '/';
  next.search = '';
  next.hash = '';
  return next.toString().replace(/\/+$/, '');
}

function isVersionedPath(path: string) {
  return /^\/v\d+(?:beta)?\//i.test(path);
}

export function isPlaceholderModelListBaseUrl(baseUrl: string) {
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return (
      host === 'example.com' ||
      host.endsWith('.example.com') ||
      host.includes('.example.') ||
      host.endsWith('.example')
    );
  } catch {
    return /(^|\.)example(\.|$)/i.test(trimmed);
  }
}

function extractModelArray(payload: unknown, responseShape: ModelListContract['responseShape']): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  if (responseShape === 'array') return Array.isArray(payload.models) ? payload.models : [];
  return Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.models)
      ? payload.models
      : [];
}

function resolveHeaderValue(header: ProviderHeaderTemplate, apiKey: string) {
  if (header.valueSource === 'api-key') return apiKey;
  if (header.valueSource === 'bearer-api-key') return `Bearer ${apiKey}`;
  return header.value ?? '';
}

function normalizePath(path: string) {
  const trimmed = path.trim() || '/models';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function isDmxAccountHeader(name: string) {
  return ['dmx-api-user', 'rix-api-user'].includes(name.trim().toLowerCase());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
