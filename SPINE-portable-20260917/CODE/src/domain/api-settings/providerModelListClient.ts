import {
  DEFAULT_PROVIDER_TRANSPORT_POLICY,
  modelListContractForId,
  modelListContractIdForProviderProfile,
} from './defaults';
import { boundedProviderFetch } from './boundedProviderFetch';
import type {
  ModelListContract,
  ProviderCardState,
  ProviderHeaderTemplate,
  ProviderProfileId,
  ProviderRequestError,
} from './types';
import { isLocalHost } from './networkTargetPolicy';
import { modelListPathCandidates } from './providerEndpoint';

export interface ProviderModelListClientInput {
  providerId: string;
  baseUrl: string;
  profileId?: ProviderProfileId;
  modelListContract: ModelListContract;
  apiKey?: string;
  configRevision?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ProviderModelListItem {
  remoteModelId: string;
  displayName?: string;
}

export interface ProviderModelListSuccess {
  ok: true;
  value: {
    providerId: string;
    configRevision: number;
    requestedUrl: string;
    models: ProviderModelListItem[];
    warnings: string[];
    receivedAt: string;
    latencyMs: number;
  };
}

export interface ProviderModelListFailure {
  ok: false;
  error: ProviderRequestError;
}

export type ProviderModelListResult = ProviderModelListSuccess | ProviderModelListFailure;

export class ProviderModelListClient {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  fetch(input: Omit<ProviderModelListClientInput, 'fetchImpl'>): Promise<ProviderModelListResult> {
    return fetchProviderModelList({ ...input, fetchImpl: this.fetchImpl });
  }
}

export async function fetchProviderModelList(
  input: ProviderModelListClientInput,
): Promise<ProviderModelListResult> {
  // A cancelled operation must be observable as cancellation and must not
  // enter URL/header preparation or invoke an injected fetch implementation.
  // This is intentionally checked before the API-key and contract guards so a
  // superseded UI request cannot surface a misleading validation error.
  if (input.signal?.aborted) {
    return { ok: false, error: requestError('ABORTED', '请求已取消。', input) };
  }

  const providerId = input.providerId.trim();
  const configRevision = input.configRevision ?? 0;
  const base = validateBaseUrl(input.baseUrl, input.modelListContract.transportPolicy);
  if (!base.ok) return { ok: false, error: requestError(base.code, base.message, input) };
  const contract = normalizeContract(input.modelListContract, input.profileId);
  const missing = missingContractInputs(contract);
  if (missing.length) {
    return {
      ok: false,
      error: requestError('INVALID_RESPONSE_SHAPE', `模型列表合同缺少${missing.join('、')}。`, input, base.url),
    };
  }
  if (!input.apiKey?.trim() && contract.authStrategy !== 'none') {
    return { ok: false, error: requestError('AUTH_FAILED', 'API Key 还没有保存。', input, base.url) };
  }

  let urls: string[];
  try {
    urls = candidateUrls(base.url, contract);
  } catch (error) {
    return {
      ok: false,
      error: requestError(
        'UNSAFE_TARGET',
        error instanceof Error ? error.message : '模型列表地址不安全。',
        input,
        base.url,
      ),
    };
  }
  const headersResult = buildControlledHeaders(contract.headers, input.apiKey?.trim() ?? '');
  if (!headersResult.ok) return { ok: false, error: requestError('UNSAFE_TARGET', headersResult.message, input, base.url) };
  const startedAt = Date.now();
  let lastFailure: ProviderModelListFailure | undefined;

  for (const url of urls) {
    const isGeminiModelList = contract.contractId === 'gemini-model-list-v1';
    const maxPages = isGeminiModelList ? 5 : 1;
    const seenPageTokens = new Set<string>();
    const mergedModels = new Map<string, ProviderModelListItem>();
    const mergedWarnings: string[] = [];
    let pageToken = '';
    let pageCount = 0;
    let receivedAt = '';
    let candidateFailed = false;
    let tryNextCandidate = false;

    while (pageCount < maxPages) {
      pageCount += 1;
      const queryParams = isGeminiModelList
        ? { pageSize: '1000', ...(pageToken ? { pageToken } : {}) }
        : undefined;
      const bounded = await boundedProviderFetch(
        {
          providerId,
          configRevision,
          url,
          ...(queryParams ? { queryParams } : {}),
          method: contract.method,
          headers: headersResult.headers,
          signal: input.signal,
          timeoutMs: input.timeoutMs,
        },
        input.fetchImpl ?? fetch,
      );
      if (!bounded.ok) {
        lastFailure = { ok: false, error: bounded.error };
        if (pageCount === 1 && (bounded.error.status === 404 || bounded.error.status === 405)) {
          tryNextCandidate = true;
          candidateFailed = true;
          break;
        }
        return lastFailure;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(bounded.responseText);
      } catch {
        // A relay answers an unknown path with its web page and HTTP 200; try the next path.
        lastFailure = {
          ok: false,
          error: requestError('INVALID_JSON', 'Provider 返回的内容不是合法 JSON。', input, url),
        };
        tryNextCandidate = pageCount === 1;
        candidateFailed = true;
        break;
      }
      const parsed = parseModelList(payload, contract.responseShape);
      if (!parsed.ok) return { ok: false, error: requestError('INVALID_RESPONSE_SHAPE', parsed.message, input, url) };
      receivedAt = bounded.receivedAt;
      for (const item of parsed.models) {
        if (!mergedModels.has(item.remoteModelId)) mergedModels.set(item.remoteModelId, item);
      }
      mergedWarnings.push(...parsed.warnings);
      const nextToken =
        isGeminiModelList && isRecord(payload) && typeof payload.nextPageToken === 'string'
          ? payload.nextPageToken.trim()
          : '';
      if (!nextToken || seenPageTokens.has(nextToken)) break;
      seenPageTokens.add(nextToken);
      pageToken = nextToken;
    }

    if (candidateFailed) {
      if (tryNextCandidate) continue;
      return lastFailure ?? {
        ok: false,
        error: requestError('HTTP_ERROR', '模型列表读取失败。', input, base.url),
      };
    }

    const models = Array.from(mergedModels.values()).sort((left, right) =>
      left.remoteModelId.localeCompare(right.remoteModelId),
    );
    return {
      ok: true,
      value: {
        providerId,
        configRevision,
        requestedUrl: sanitizeUrl(url),
        models,
        warnings: mergedWarnings,
        receivedAt: receivedAt || new Date().toISOString(),
        latencyMs: Math.max(0, Date.now() - startedAt),
      },
    };
  }

  return (
    lastFailure ?? {
      ok: false,
      error: requestError('HTTP_ERROR', '模型列表读取失败。', input, base.url),
    }
  );
}

/** Compatibility helper used by the existing ProviderCard shape. */
export function providerModelListInputFromCard(
  provider: Pick<ProviderCardState, 'id' | 'baseUrl' | 'modelListContract'> &
    Partial<Pick<ProviderCardState, 'profileId' | 'configRevision'>>,
  apiKey?: string,
  signal?: AbortSignal,
): ProviderModelListClientInput {
  return {
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    profileId: provider.profileId,
    modelListContract: provider.modelListContract,
    apiKey,
    configRevision: provider.configRevision ?? 0,
    signal,
  };
}

function normalizeContract(contract: ModelListContract, profileId?: ProviderProfileId): ModelListContract {
  const contractId =
    contract.contractId ?? (profileId ? modelListContractIdForProviderProfile(profileId) : 'custom-model-list-v1');
  const defaults = modelListContractForId(contractId);
  const accountId = extractDmxAccountId(contract);
  return {
    ...defaults,
    contractId,
    path: normalizeControlledPath(contract.path) ?? defaults.path,
    modelsUrl: normalizeControlledUrl(contract.modelsUrl),
    transportPolicy: contract.transportPolicy ?? DEFAULT_PROVIDER_TRANSPORT_POLICY,
    headers: defaults.headers.map((header) =>
      isDmxAccountHeader(header.name) ? { ...header, value: accountId ?? '' } : { ...header },
    ),
  };
}

function extractDmxAccountId(contract: ModelListContract) {
  if (!Array.isArray(contract.headers)) return undefined;
  const header = contract.headers.find((item) => isDmxAccountHeader(String(item.name ?? '')));
  const value = typeof header?.value === 'string' ? header.value.trim() : '';
  return value && value.length <= 512 && !/[\r\n]/.test(value) ? value : undefined;
}

function isDmxAccountHeader(name: string) {
  const normalized = name.trim().toLowerCase();
  return normalized === 'dmx-api-user' || normalized === 'rix-api-user';
}

function normalizeControlledPath(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.startsWith('/') && !normalized.includes('?') && !normalized.includes('#')
    ? normalized
    : undefined;
}

function normalizeControlledUrl(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const normalized = value.trim();
  if (normalized.startsWith('/')) {
    return normalized.includes('?') || normalized.includes('#') ? undefined : normalized;
  }
  try {
    const url = new URL(normalized);
    if (url.username || url.password || url.search || url.hash || !['http:', 'https:'].includes(url.protocol)) return undefined;
    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function validateBaseUrl(value: string, policy = DEFAULT_PROVIDER_TRANSPORT_POLICY) {
  try {
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) {
      return { ok: false as const, code: 'INVALID_BASE_URL' as const, message: '中转站地址无效。' };
    }
    if (url.username || url.password || url.search || url.hash) {
      return {
        ok: false as const,
        code: 'INVALID_BASE_URL' as const,
        message: '中转站地址不能包含用户信息、查询参数或片段。',
      };
    }
    if (url.protocol === 'http:' && policy !== 'allow-local-http') {
      return { ok: false as const, code: 'UNSAFE_TARGET' as const, message: '默认只允许 HTTPS 地址。' };
    }
    if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
      return { ok: false as const, code: 'UNSAFE_TARGET' as const, message: 'HTTP 只允许明确的本地地址。' };
    }
    return { ok: true as const, url: url.toString().replace(/\/$/, '') };
  } catch {
    return { ok: false as const, code: 'INVALID_BASE_URL' as const, message: '中转站地址格式无效。' };
  }
}

function candidateUrls(baseUrl: string, contract: ModelListContract) {
  const base = new URL(baseUrl);
  const explicit = contract.modelsUrl?.trim();
  if (explicit) {
    const url = new URL(explicit, base);
    if (url.origin !== base.origin || url.username || url.password || url.search || url.hash) {
      throw new Error('模型列表地址必须与中转站同源且不能包含敏感 URL 字段。');
    }
    return [url.toString().replace(/\/$/, '')];
  }
  const path = normalizePath(contract.path);
  const candidates = modelListPathCandidates(baseUrl, contract).map((candidate) =>
    buildModelListPathUrl(base, candidate).toString().replace(/\/$/, ''),
  );
  const versionRoot = base.pathname.match(/^(.*\/v\d+(?:beta)?)(?:\/.*)?$/i)?.[1];
  if (versionRoot && !path.startsWith('/v')) {
    candidates.push(new URL(`${versionRoot}/${path.replace(/^\/+/, '')}`, base.origin).toString().replace(/\/$/, ''));
  }
  if (contract.contractId === 'dmx-model-list-v1' && !/^\/v\d+/i.test(path)) {
    const root = new URL(base.origin);
    candidates.push(new URL(path, root).toString().replace(/\/$/, ''));
  }
  return Array.from(new Set(candidates));
}

function buildModelListPathUrl(base: URL, path: string) {
  const basePath = base.pathname.replace(/\/+$/, '');
  const baseVersion = basePath.match(/^(.*?)(\/v\d+(?:beta)?)(?:\/.*)?$/i);
  const pathVersion = path.match(/^(\/v\d+(?:beta)?)(\/.*)?$/i);
  const pathname = pathVersion
    ? baseVersion
      ? `${baseVersion[1]}${path}`
      : `${basePath}${path}`
    : baseVersion
      ? `${baseVersion[1]}${baseVersion[2]}${path}`
      : `${basePath}${path}`;
  const target = new URL(base.toString());
  target.pathname = pathname.replace(/\/{2,}/g, '/') || '/';
  target.search = '';
  target.hash = '';
  return target;
}

function buildControlledHeaders(headers: ProviderHeaderTemplate[], apiKey: string) {
  const output: Record<string, string> = {};
  for (const header of headers) {
    const name = header.name.trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /^(cookie|set-cookie|proxy-authorization)$/i.test(name)) {
      return { ok: false as const, message: '模型列表合同包含不允许的请求头。' };
    }
    let value = '';
    if (header.valueSource === 'api-key') value = apiKey;
    else if (header.valueSource === 'bearer-api-key') value = apiKey ? `Bearer ${apiKey}` : '';
    else if (header.valueSource === 'static' || header.valueSource === 'user-input') value = header.value ?? '';
    if (/[\r\n]/.test(value)) return { ok: false as const, message: '请求头不能包含换行。' };
    if (value) output[name] = value;
  }
  return { ok: true as const, headers: output };
}

function missingContractInputs(contract: ModelListContract) {
  const missing: string[] = [];
  if (!contract.path.trim() && !contract.modelsUrl?.trim()) missing.push('模型列表地址');
  if (contract.headers.some((header) => header.valueSource === 'user-input' && !isDmxAccountHeader(header.name) && !header.value?.trim())) {
    missing.push('模型列表请求头');
  }
  return missing;
}

function parseModelList(payload: unknown, shape: ModelListContract['responseShape']) {
  let records: unknown[] | null = null;
  if (shape === 'openai-model-list') {
    records = isRecord(payload) && Array.isArray(payload.data) ? payload.data : null;
  } else if (shape === 'array') {
    records = Array.isArray(payload)
      ? payload
      : isRecord(payload) && Array.isArray(payload.models)
        ? payload.models
        : null;
  } else if (shape === 'custom') {
    records = isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : Array.isArray(payload)
        ? payload
        : null;
  }
  if (!records) return { ok: false as const, message: 'Provider 返回结构不符合模型列表合同。' };
  const warnings: string[] = [];
  const seen = new Set<string>();
  const models: ProviderModelListItem[] = [];
  for (const record of records) {
    let id = '';
    let displayName: string | undefined;
    if (typeof record === 'string') {
      id = record.trim();
    } else if (isRecord(record)) {
      if (typeof record.id === 'string' && record.id.trim()) {
        id = record.id.trim();
        displayName =
          typeof record.displayName === 'string' && record.displayName.trim()
            ? record.displayName.trim()
            : typeof record.name === 'string' && record.name.trim()
              ? record.name.trim()
              : undefined;
      } else if (shape === 'array' && typeof record.name === 'string' && record.name.trim()) {
        // Official Gemini `/v1beta/models` returns `{ name: "models/gemini-...", displayName: "..." }`.
        id = record.name.trim().replace(/^models\//u, '');
        displayName =
          typeof record.displayName === 'string' && record.displayName.trim()
            ? record.displayName.trim()
            : undefined;
      }
    }
    if (!id) {
      warnings.push('发现缺少精确模型 ID 的记录，已忽略。');
      continue;
    }
    if (!isSafeRemoteModelId(id)) {
      warnings.push('发现超长或包含控制字符的模型 ID，已忽略。');
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    models.push(displayName ? { remoteModelId: id, displayName } : { remoteModelId: id });
  }
  models.sort((left, right) => left.remoteModelId.localeCompare(right.remoteModelId));
  // An explicitly empty array is a valid response.  A non-empty array whose
  // records contain no usable exact IDs is instead a contract/shape failure;
  // treating it as an empty Provider would incorrectly clear a model index.
  if (records.length > 0 && models.length === 0) {
    return { ok: false as const, message: 'Provider 返回结构中没有有效模型 ID。' };
  }
  return { ok: true as const, models, warnings };
}

const MAX_REMOTE_MODEL_ID_LENGTH = 512;
const REMOTE_MODEL_ID_CONTROL_CHARACTER = /[\p{Cc}\p{Cs}\u2028\u2029]/u;

function isSafeRemoteModelId(value: string) {
  return value.length <= MAX_REMOTE_MODEL_ID_LENGTH && !REMOTE_MODEL_ID_CONTROL_CHARACTER.test(value);
}

function requestError(
  code: ProviderRequestError['code'],
  message: string,
  input: ProviderModelListClientInput,
  url = input.baseUrl,
  status?: number,
): ProviderRequestError {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  return {
    code,
    message: sanitizeMessage(message),
    providerId: input.providerId,
    configRevision: input.configRevision ?? 0,
    ...(status === undefined ? {} : { status }),
    ...(parsed ? { origin: parsed.origin, path: parsed.pathname } : {}),
    occurredAt: new Date().toISOString(),
  };
}

function sanitizeMessage(value: string) {
  return value
    .replace(/Bearer\s+[^\s"'，。；、/）)]+/gi, '认证信息已隐藏')
    .replace(/(?:api[_-]?key|token|authorization|cookie|set-cookie|proxy-authorization|secret)[=:]\s*[^\s&]+/gi, '认证信息已隐藏')
    .slice(0, 240);
}

function normalizePath(path: string) {
  const value = path.trim() || '/models';
  return value.startsWith('/') ? value : `/${value}`;
}

function sanitizeUrl(value: string) {
  try {
    const url = new URL(value);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
