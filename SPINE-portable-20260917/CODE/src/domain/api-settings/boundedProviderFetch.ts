import {
  API_SETTINGS_MAX_REQUEST_BYTES,
  API_SETTINGS_MAX_RESPONSE_BYTES,
  API_SETTINGS_REQUEST_TIMEOUT_MS,
} from './defaults';
import type { ProviderRequestError, ProviderRequestErrorCode } from './types';

export interface BoundedProviderFetchInput {
  providerId: string;
  configRevision?: number;
  url: string;
  /** Non-secret pagination query params (only `pageSize` and `pageToken` are accepted). */
  queryParams?: Record<string, string>;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string | Uint8Array | ArrayBuffer;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
}

export interface BoundedProviderFetchSuccess {
  ok: true;
  status: number;
  url: string;
  responseText: string;
  receivedAt: string;
  response: Response;
}

export interface BoundedProviderFetchFailure {
  ok: false;
  error: ProviderRequestError;
}

export type BoundedProviderFetchResult =
  | BoundedProviderFetchSuccess
  | BoundedProviderFetchFailure;

export const DEFAULT_BOUNDED_PROVIDER_FETCH_LIMITS = Object.freeze({
  timeoutMs: API_SETTINGS_REQUEST_TIMEOUT_MS,
  maxRequestBytes: API_SETTINGS_MAX_REQUEST_BYTES,
  maxResponseBytes: API_SETTINGS_MAX_RESPONSE_BYTES,
});

export async function boundedProviderFetch(
  input: BoundedProviderFetchInput,
  fetchImpl: typeof fetch = fetch,
): Promise<BoundedProviderFetchResult> {
  // Cancellation is a user/runtime decision and must win before any other
  // request preparation.  In particular, a pre-cancelled signal must never
  // reach an injected fetch implementation (or make us spend time encoding a
  // potentially large body).
  if (input.signal?.aborted) {
    return { ok: false, error: createError('ABORTED', '请求已取消。', input) };
  }

  const urlResult = validateTargetUrl(input.url, input.queryParams);
  if (!urlResult.ok) return { ok: false, error: createError(urlResult.code, urlResult.message, input) };

  const method = input.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    return {
      ok: false,
      error: createError('UNSAFE_TARGET', '请求方法不受支持。', input, urlResult.url),
    };
  }
  const requestBytes = bodyBytes(input.body);
  const maxRequestBytes = normalizeLimit(
    input.maxRequestBytes,
    DEFAULT_BOUNDED_PROVIDER_FETCH_LIMITS.maxRequestBytes,
  );
  if (requestBytes > maxRequestBytes) {
    return {
      ok: false,
      error: createError('REQUEST_TOO_LARGE', '请求体超过允许大小。', input, urlResult.url),
    };
  }
  if (input.signal?.aborted) {
    return {
      ok: false,
      error: createError('ABORTED', '请求已取消。', input, urlResult.url),
    };
  }

  const timeoutMs = normalizeLimit(
    input.timeoutMs,
    DEFAULT_BOUNDED_PROVIDER_FETCH_LIMITS.timeoutMs,
  );
  const maxResponseBytes = normalizeLimit(
    input.maxResponseBytes,
    DEFAULT_BOUNDED_PROVIDER_FETCH_LIMITS.maxResponseBytes,
  );
  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = Boolean(input.signal?.aborted);
  const abortFromCaller = () => {
    callerAborted = true;
    controller.abort();
  };
  if (input.signal) {
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener('abort', abortFromCaller, { once: true });
  }
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  // Check once more after installing the forwarding listener.  This closes
  // the small hand-off window where a caller can abort between the initial
  // check and listener registration, while still guaranteeing that fetchImpl
  // is not called for an already-cancelled operation.
  if (input.signal?.aborted) {
    callerAborted = true;
    controller.abort();
    clearTimeout(timeout);
    input.signal.removeEventListener('abort', abortFromCaller);
    return { ok: false, error: createError('ABORTED', '请求已取消。', input, urlResult.url) };
  }

  try {
    let response: Response;
    try {
      response = await fetchImpl(urlResult.url, {
        method,
        headers: input.headers,
        body: input.body as BodyInit | undefined,
        signal: controller.signal,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    } catch (error) {
      if (timedOut) {
        return {
          ok: false,
          error: createError('TIMEOUT', timeoutLimitMessage(timeoutMs), input, urlResult.url),
        };
      }
      if (callerAborted || input.signal?.aborted) {
        return { ok: false, error: createError('ABORTED', '请求已取消。', input, urlResult.url) };
      }
      return {
        ok: false,
        error: createError(
          'BROWSER_NETWORK_BLOCKED',
          sanitizeNetworkMessage(error),
          input,
          urlResult.url,
        ),
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        error: createHttpError(response.status, input, urlResult.url),
      };
    }

    const declaredLength = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
      return {
        ok: false,
        error: createError('RESPONSE_TOO_LARGE', '响应体超过允许大小。', input, urlResult.url),
      };
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      return {
        ok: false,
        error: createError(
          'RESPONSE_STREAM_UNAVAILABLE',
          '浏览器未提供可读取的响应流。',
          input,
          urlResult.url,
        ),
      };
    }

    const text = await readBoundedResponse(response.body, maxResponseBytes, controller);
    return {
      ok: true,
      status: response.status,
      url: sanitizeUrl(urlResult.url),
      responseText: text,
      receivedAt: new Date().toISOString(),
      response,
    };
  } catch (error) {
    if (timedOut) {
      return {
        ok: false,
        error: createError('TIMEOUT', timeoutLimitMessage(timeoutMs), input, urlResult.url),
      };
    }
    if (callerAborted || input.signal?.aborted) {
      return { ok: false, error: createError('ABORTED', '请求已取消。', input, urlResult.url) };
    }
    if (error instanceof BoundedResponseError) {
      return { ok: false, error: createError(error.code, error.message, input, urlResult.url) };
    }
    return {
      ok: false,
      error: createError('BROWSER_NETWORK_BLOCKED', sanitizeNetworkMessage(error), input, urlResult.url),
    };
  } finally {
    clearTimeout(timeout);
    input.signal?.removeEventListener('abort', abortFromCaller);
  }
}

function normalizeLimit(value: number | undefined, fallback: number) {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), fallback);
}

function timeoutLimitMessage(timeoutMs: number) {
  if (timeoutMs % 1000 === 0) return `请求超过 ${timeoutMs / 1000} 秒限制。`;
  return `请求超过 ${timeoutMs} 毫秒限制。`;
}

class BoundedResponseError extends Error {
  constructor(readonly code: 'RESPONSE_TOO_LARGE' | 'RESPONSE_STREAM_UNAVAILABLE' | 'INVALID_JSON', message: string) {
    super(message);
  }
}

async function readBoundedResponse(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  controller: AbortController,
) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const chunk = next.value;
      total += chunk.byteLength;
      if (total > maxBytes) {
        controller.abort();
        throw new BoundedResponseError('RESPONSE_TOO_LARGE', '响应体超过允许大小。');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BoundedResponseError('INVALID_JSON', '响应不是合法 UTF-8 文本。');
  }
}

function bodyBytes(body: BoundedProviderFetchInput['body']) {
  if (body === undefined) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).byteLength;
  if (body instanceof Uint8Array) return body.byteLength;
  return body.byteLength;
}

const ALLOWED_PAGINATION_QUERY_KEYS = new Set(['pageSize', 'pageToken']);

function validateTargetUrl(value: string, queryParams?: Record<string, string>) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return { ok: false as const, code: 'UNSAFE_TARGET' as const, message: '只允许 HTTP/HTTPS 地址。' };
    }
    if (url.username || url.password || url.search || url.hash || !url.hostname) {
      return {
        ok: false as const,
        code: 'INVALID_BASE_URL' as const,
        message: '地址不能包含用户信息、查询参数或片段。',
      };
    }
    const base = url.toString().replace(/\/$/, '');
    if (!queryParams || !Object.keys(queryParams).length) {
      return { ok: true as const, url: base };
    }
    const requestUrl = new URL(base);
    for (const [key, paramValue] of Object.entries(queryParams)) {
      if (!ALLOWED_PAGINATION_QUERY_KEYS.has(key) || typeof paramValue !== 'string' || !paramValue || paramValue.length > 2048 || /[\r\n]/u.test(paramValue)) {
        return { ok: false as const, code: 'UNSAFE_TARGET' as const, message: '请求包含不允许的查询参数。' };
      }
      requestUrl.searchParams.set(key, paramValue);
    }
    return { ok: true as const, url: requestUrl.toString() };
  } catch {
    return { ok: false as const, code: 'INVALID_BASE_URL' as const, message: '地址格式无效。' };
  }
}

function createHttpError(
  status: number,
  input: BoundedProviderFetchInput,
  url: string,
): ProviderRequestError {
  const code = status === 401 ? 'AUTH_FAILED' : status === 403 ? 'FORBIDDEN' : status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR';
  const message = status === 401
    ? '认证失败，请检查 API Key。'
    : status === 403
      ? '请求被 Provider 拒绝，请检查权限。'
      : status === 429
        ? 'Provider 当前限流，请稍后手动重试。'
        : `Provider 返回 HTTP ${status}。`;
  return createError(code, message, input, url, status);
}

function createError(
  code: ProviderRequestErrorCode,
  message: string,
  input: BoundedProviderFetchInput,
  url = input.url,
  status?: number,
): ProviderRequestError {
  const safeUrl = sanitizeUrl(url);
  const parsed = safeUrl ? new URL(safeUrl) : undefined;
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

function sanitizeMessage(value: string) {
  return value
    .replace(/Bearer\s+[^\s"'，。；、/）)]+/gi, '认证信息已隐藏')
    .replace(/(?:api[_-]?key|token|authorization|cookie|set-cookie|proxy-authorization|secret)[=:]\s*[^\s&]+/gi, '认证信息已隐藏')
    .slice(0, 240);
}

function sanitizeNetworkMessage(error: unknown) {
  return error instanceof Error && error.message ? sanitizeMessage(error.message) : '浏览器未收到 Provider 响应。';
}
