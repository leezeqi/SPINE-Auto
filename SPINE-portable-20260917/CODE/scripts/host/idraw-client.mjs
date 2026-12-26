import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import {
  findIdrawImageModel,
  IDRAW_OU_OPTIONS,
} from '../../src/domain/api-settings/idrawImageCatalog.ts';
import { canonicalJson } from '../../src/modules/contracts/canonical.ts';
import { createIdrawCredentialStore } from './idraw-credentials.mjs';

export const IDRAW_BASE_URL = 'https://idrawweb.dobest.com';

const VALID_OU_VALUES = new Set(IDRAW_OU_OPTIONS.map((item) => item.value));
const QUALITY_MAP = {
  auto: 'low',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'ultra',
  max: 'extreme',
};
const TLS_CERT_ERROR_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);

export class IdrawClientError extends Error {
  constructor(code, message, { statusCode = 502, outcomeKnown = true } = {}) {
    super(message || code);
    this.name = 'IdrawClientError';
    this.code = code;
    this.safeCode = code;
    this.statusCode = statusCode;
    this.outcomeKnown = outcomeKnown;
  }
}

export function createIdrawClient(options = {}) {
  const baseUrl = String(options.baseUrl ?? IDRAW_BASE_URL).replace(/\/+$/u, '');
  const credentials = options.credentials ?? createIdrawCredentialStore({ projectRoot: options.projectRoot, configPath: options.configPath });
  const requestRaw = options.requestRaw ?? defaultRawRequest;
  const pollIntervalMs = Number(options.pollIntervalMs ?? 5_000);
  const pollTimeoutMs = Number(options.pollTimeoutMs ?? 540_000);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const log = typeof options.log === 'function' ? options.log : () => {};

  let pendingRelogin = null;

  async function apiJson(apiPath, { method = 'GET', body = null, form = null, token = null, timeoutMs = 60_000, signal } = {}) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = token; // iDraw contract: bare token without "Bearer " prefix.
    let payload = null;
    if (form) {
      payload = form.body;
      headers['Content-Type'] = form.contentType;
    } else if (body !== null) {
      payload = Buffer.from(JSON.stringify(body), 'utf8');
      headers['Content-Type'] = 'application/json';
    }
    const url = `${baseUrl}${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
    const response = await requestWithTlsFallback(requestRaw, { url, method, headers, body: payload, timeoutMs, signal, log });
    let parsed;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch {
      throw new IdrawClientError('PROVIDER_IDRAW_BAD_RESPONSE', '小绘接口返回了无法解析的内容。', { statusCode: 502, outcomeKnown: true });
    }
    return { statusCode: response.statusCode, payload: parsed };
  }

  async function login({ account, password, ou = '' }, { signal } = {}) {
    const normalizedAccount = String(account ?? '').trim().replace(/@dobest\.com$/iu, '');
    const normalizedPassword = String(password ?? '');
    const normalizedOu = String(ou ?? '').trim();
    if (!normalizedAccount || !normalizedPassword) {
      throw new IdrawClientError('PROVIDER_IDRAW_LOGIN_FIELDS', '请填写小绘的域账号和密码。', { statusCode: 400, outcomeKnown: true });
    }
    if (!VALID_OU_VALUES.has(normalizedOu)) {
      throw new IdrawClientError('PROVIDER_IDRAW_LOGIN_OU_INVALID', '小绘组织类型无效。', { statusCode: 400, outcomeKnown: true });
    }
    const { payload } = await apiJson('/front/api/auth/v1/accessor/login', {
      method: 'POST',
      body: { account: normalizedAccount, password: normalizedPassword, ou: normalizedOu },
      timeoutMs: 30_000,
      signal,
    });
    if (payload?.code !== 0) {
      const reason = typeof payload?.message === 'string' && payload.message.trim() ? payload.message.trim() : '账号或密码不对';
      throw new IdrawClientError('PROVIDER_IDRAW_LOGIN_REJECTED', `小绘登录失败：${reason}`, { statusCode: 401, outcomeKnown: true });
    }
    const data = payload?.data ?? {};
    const token = typeof data.token === 'string' ? data.token.trim() : '';
    if (!token) {
      throw new IdrawClientError('PROVIDER_IDRAW_LOGIN_NO_TOKEN', '小绘登录成功但没有返回令牌。', { statusCode: 502, outcomeKnown: true });
    }
    const saved = credentials.save({
      token,
      expire_in: Number(data.expire_in ?? 0) || 0,
      account: normalizedAccount,
      password: normalizedPassword,
      ou: normalizedOu,
      name: typeof data.name === 'string' ? data.name.trim() : '',
      saved_at: now(),
    });
    return {
      loggedIn: true,
      account: saved.account,
      name: saved.name,
      ou: saved.ou,
      expireIn: saved.expire_in,
    };
  }

  function logout() {
    credentials.clear();
    return credentials.status();
  }

  function getStatus() {
    return credentials.status();
  }

  async function getValidToken({ forceRefresh = false, signal } = {}) {
    const cfg = credentials.load();
    if (!cfg || !cfg.token) {
      throw new IdrawClientError('PROVIDER_IDRAW_NOT_LOGGED_IN', '小绘还没登录，请先在接口设置或左下角登录小绘账号。', { statusCode: 401, outcomeKnown: true });
    }
    if (!forceRefresh && !isTokenExpired(cfg, now())) {
      return cfg.token;
    }
    if (!cfg.account || !cfg.password) {
      throw new IdrawClientError('PROVIDER_IDRAW_EXPIRED', '小绘登录已过期，请重新登录。', { statusCode: 401, outcomeKnown: true });
    }
    if (!pendingRelogin) {
      pendingRelogin = login({ account: cfg.account, password: cfg.password, ou: cfg.ou }, { signal })
        .then(() => {
          const refreshed = credentials.load();
          if (!refreshed?.token) {
            throw new IdrawClientError('PROVIDER_IDRAW_EXPIRED', '小绘自动续登失败，请重新登录。', { statusCode: 401, outcomeKnown: true });
          }
          return refreshed.token;
        })
        .finally(() => {
          pendingRelogin = null;
        });
    }
    return pendingRelogin;
  }

  async function callWithAuthRetry(fn, { signal } = {}) {
    let token = await getValidToken({ forceRefresh: false, signal });
    let result = await fn(token);
    if (isAuthFailure(result)) {
      log({ event: 'idraw-token-retry' });
      token = await getValidToken({ forceRefresh: true, signal });
      result = await fn(token);
    }
    return result;
  }

  async function uploadReference(bytes, filename, mediaType, { signal } = {}) {
    const form = buildMultipart(
      [['with_md5', 'true']],
      [['files', filename || 'reference.png', mediaType || 'image/png', Buffer.from(bytes)]],
    );
    const { payload } = await callWithAuthRetry(
      (token) => apiJson('/upload/v1/image', { method: 'POST', form, token, timeoutMs: 120_000, signal }),
      { signal },
    );
    const urls = Array.isArray(payload?.data?.urls) ? payload.data.urls : [];
    if (payload?.code !== 0 || !urls[0]) {
      throw new IdrawClientError('PROVIDER_IDRAW_UPLOAD_FAILED', '参考图上传到小绘失败。', { statusCode: 502, outcomeKnown: true });
    }
    const rawUrl = String(urls[0]);
    return /^https?:\/\//iu.test(rawUrl) ? rawUrl : `${baseUrl}${rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`}`;
  }

  async function submitTask(modelSpec, action, fields, { signal, markProviderIssued } = {}) {
    const body = {
      image_group_id: 0,
      space_id: 0,
      skip_prompt_check: false,
      action,
      Payload: { [modelSpec.payloadKey]: fields },
    };
    markProviderIssued?.();
    const { payload } = await callWithAuthRetry(
      (token) => apiJson(modelSpec.endpointPath, { method: 'POST', body, token, timeoutMs: 60_000, signal }),
      { signal },
    );
    if (payload?.code !== 0) {
      const reason = typeof payload?.message === 'string' && payload.message.trim() ? payload.message.trim() : '未知原因';
      throw new IdrawClientError('PROVIDER_IDRAW_ADD_REJECTED', `小绘拒绝了这个生成任务：${reason}`, { statusCode: 502, outcomeKnown: true });
    }
    const taskId = payload?.data?.task_id;
    if (taskId === undefined || taskId === null || String(taskId).trim() === '') {
      throw new IdrawClientError('PROVIDER_IDRAW_ADD_NO_TASK', '小绘受理了任务但没有返回任务号。', { statusCode: 502, outcomeKnown: true });
    }
    return String(taskId);
  }

  async function pollTask(taskId, { signal } = {}) {
    const deadline = now() + pollTimeoutMs;
    while (now() < deadline) {
      await sleep(pollIntervalMs, signal);
      if (signal?.aborted) {
        throw new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘生成任务已取消。', { statusCode: 499, outcomeKnown: false });
      }
      const { payload } = await callWithAuthRetry(
        (token) => apiJson('/front/api/schedule/v1/task/list?count=20', { method: 'GET', token, timeoutMs: 30_000, signal }),
        { signal },
      );
      if (payload?.code !== 0) continue;
      const list = Array.isArray(payload?.data?.list) ? payload.data.list : [];
      for (const task of list) {
        if (String(task?.task_id) !== String(taskId)) continue;
        const images = Array.isArray(task?.images) ? task.images : [];
        if (images.length > 0 && images[0]?.url) {
          const url = String(images[0].url);
          return /^https?:\/\//iu.test(url) ? url : `${baseUrl}${url.startsWith('/') ? url : `/${url}`}`;
        }
        if (task?.status === 3 || task?.error || task?.err_msg) {
          throw new IdrawClientError('PROVIDER_IDRAW_TASK_FAILED', '小绘生成失败。', { statusCode: 502, outcomeKnown: true });
        }
      }
    }
    throw new IdrawClientError('PROVIDER_IDRAW_TIMEOUT', '小绘生成超时，可到小绘网页查看任务状态。', { statusCode: 504, outcomeKnown: false });
  }

  async function downloadImage(url, { signal } = {}) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new IdrawClientError('PROVIDER_IDRAW_DOWNLOAD_FAILED', '小绘成图地址无效。', { statusCode: 502, outcomeKnown: true });
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      throw new IdrawClientError('PROVIDER_IDRAW_DOWNLOAD_FAILED', '小绘成图协议不支持。', { statusCode: 502, outcomeKnown: true });
    }
    const response = await requestWithTlsFallback(requestRaw, {
      url: parsed.toString(),
      method: 'GET',
      headers: {},
      body: null,
      timeoutMs: 120_000,
      signal,
      log,
      maxBytes: 48 * 1024 * 1024,
    });
    if (response.statusCode < 200 || response.statusCode >= 300 || !response.body.length) {
      throw new IdrawClientError('PROVIDER_IDRAW_DOWNLOAD_FAILED', `从小绘下载成图失败（HTTP ${response.statusCode}）。`, { statusCode: 502, outcomeKnown: true });
    }
    return response.body;
  }

  /** Diagnostic helper so a colleague with an iDraw account can inspect unverified family schemas (e.g. qwen). */
  async function fetchModelDesc({ family, action }, { signal } = {}) {
    const endpointByFamily = {
      gpt: '/front/api/schedule/v1/gpt/photo/desc',
      gemini: '/front/api/schedule/v2/gemini/photo/desc',
      qwen: '/front/api/schedule/v1/qwen/photo/desc',
    };
    const endpoint = endpointByFamily[String(family ?? '').trim().toLowerCase()];
    if (!endpoint) {
      throw new IdrawClientError('PROVIDER_IDRAW_DESC_FAMILY_INVALID', '不支持的小绘型号家族。', { statusCode: 400, outcomeKnown: true });
    }
    const query = action !== undefined && action !== null && String(action).trim() !== ''
      ? `?action=${encodeURIComponent(String(action).trim())}`
      : '';
    const { payload } = await callWithAuthRetry(
      (token) => apiJson(`${endpoint}${query}`, { method: 'GET', token, timeoutMs: 30_000, signal }),
      { signal },
    );
    return payload;
  }

  function createHostImageAdapter({
    remoteModelId,
    resolveArtifact,
    normalizePng,
    detail = { quality: 'auto' },
    markProviderIssued,
  }) {
    const modelSpec = findIdrawImageModel(remoteModelId);
    if (!modelSpec || !modelSpec.ready) {
      throw new IdrawClientError('PROVIDER_IDRAW_MODEL_UNSUPPORTED', `小绘暂不支持该型号：${remoteModelId}`, { statusCode: 400, outcomeKnown: true });
    }
    return {
      async execute({ request, signal, onOutputReceived }) {
        if (request.source !== 'provider') {
          throw new IdrawClientError('PROVIDER_IDRAW_REQUEST_INVALID', '无效的生成请求来源。', { statusCode: 400, outcomeKnown: true });
        }
        const refUrls = [];
        for (let index = 0; index < request.referenceArtifactRefs.length; index += 1) {
          if (signal?.aborted) {
            throw new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘生成任务已取消。', { statusCode: 499, outcomeKnown: true });
          }
          const artifact = resolveArtifact(request.referenceArtifactRefs[index]);
          const ext = artifact.mediaType === 'image/jpeg' ? 'jpg' : artifact.mediaType === 'image/webp' ? 'webp' : 'png';
          const uploadedUrl = await uploadReference(artifact.bytes, `reference-${index + 1}.${ext}`, artifact.mediaType, { signal });
          refUrls.push(uploadedUrl);
        }
        if (signal?.aborted) {
          throw new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘生成任务已取消。', { statusCode: 499, outcomeKnown: true });
        }
        const { action, fields } = buildIdrawTaskPayload(modelSpec, {
          prompt: request.prompt,
          refUrls,
          size: request.size,
          resolution: detail?.resolution,
          quality: detail?.quality ?? 'auto',
          background: request.background,
        });
        const taskId = await submitTask(modelSpec, action, fields, { signal, markProviderIssued });
        const resultUrl = await pollTask(taskId, { signal });
        const rawBytes = await downloadImage(resultUrl, { signal });
        const pngBytes = normalizePng ? Buffer.from(normalizePng(rawBytes)) : Buffer.from(rawBytes);
        onOutputReceived?.({ outputIndex: 0, bytes: pngBytes, mediaType: 'image/png' });
        const sanitizedResponse = {
          schemaVersion: 'idraw-provider-response-1',
          provider: 'idraw',
          modelKey: modelSpec.payloadKey,
          remoteModelId: modelSpec.remoteModelId,
          taskId,
          itemCount: 1,
        };
        return {
          bytes: pngBytes,
          mediaType: 'image/png',
          additionalOutputs: [],
          receivedOutputs: [{ outputIndex: 0, bytes: rawBytes, mediaType: 'image/png', inspectionPngBytes: pngBytes }],
          adapterId: `idraw:${modelSpec.remoteModelId}`,
          remoteRequestId: taskId,
          sanitizedResponseBytes: new TextEncoder().encode(`${canonicalJson(sanitizedResponse)}\n`),
        };
      },
    };
  }

  return {
    baseUrl,
    credentials,
    login,
    logout,
    getStatus,
    getValidToken,
    uploadReference,
    submitTask,
    pollTask,
    downloadImage,
    fetchModelDesc,
    createHostImageAdapter,
  };
}

export function isTokenExpired(cfg, nowMs) {
  const raw = Number(cfg?.expire_in ?? 0);
  if (!Number.isFinite(raw) || raw <= 0) return false;
  let expiresAtMs;
  if (raw > 1e12) {
    expiresAtMs = raw; // Already Unix ms
  } else if (raw > 1e9) {
    expiresAtMs = raw * 1000; // Unix seconds (matches 3D tool / iDraw login contract)
  } else if (Number(cfg?.saved_at ?? 0) > 1e12) {
    expiresAtMs = Number(cfg.saved_at) + raw * 1000; // Relative TTL in seconds
  } else {
    return false;
  }
  return expiresAtMs < nowMs + 60_000;
}

export function buildIdrawTaskPayload(modelSpec, { prompt, refUrls, size, resolution, quality, background }) {
  const ratio = ratioOfSize(size);
  if (modelSpec.family === 'gpt') {
    const fields = {
      prompt,
      images: refUrls,
      adaptive: adaptiveOf(resolution, size),
      quality: QUALITY_MAP[String(quality ?? 'auto').toLowerCase()] ?? 'low',
      ratio,
    };
    if (modelSpec.supportsAlpha === true && (background === 'transparent' || background === 'opaque')) {
      fields.background = background;
    }
    return { action: modelSpec.action, fields };
  }
  if (modelSpec.family === 'gemini') {
    const action = refUrls.length > 0 ? modelSpec.action : (modelSpec.textOnlyAction ?? 0);
    return {
      action,
      fields: {
        prompt,
        images: refUrls,
        resolution: String(resolution || '1K').toUpperCase(),
        aspect_ratio: ratio,
      },
    };
  }
  return {
    action: modelSpec.action,
    fields: {
      prompt,
      images: refUrls,
      ratio,
    },
  };
}

function ratioOfSize(size) {
  const text = String(size ?? '').trim().toLowerCase();
  if (!text || text === 'auto' || text === '1024x1024') return '1:1';
  const match = /^(\d+)x(\d+)$/u.exec(text);
  if (!match) return '1:1';
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (w > h) return '3:2';
  if (h > w) return '2:3';
  return '1:1';
}

function adaptiveOf(resolution, size) {
  const res = String(resolution ?? '').trim().toUpperCase();
  if (res === '4K') return '4k';
  if (res === '2K') return '2k';
  if (res === '1K') return '1k';
  const match = /^(\d+)x(\d+)$/iu.exec(String(size ?? '').trim());
  if (!match) return 'auto';
  const pixels = Number(match[1]) * Number(match[2]);
  if (pixels >= 7_000_000) return '4k';
  if (pixels >= 2_500_000) return '2k';
  return '1k';
}

function isAuthFailure(result) {
  if (!result) return false;
  if (result.statusCode === 401) return true;
  const code = result.payload?.code;
  const msg = String(result.payload?.message ?? '');
  if (code === 401 || code === 10001 || code === 40100) return true;
  return Boolean(code && code !== 0 && /(?:token|auth|登录|过期|未授权|unauthorized|expired)/iu.test(msg));
}

function buildMultipart(fields, files) {
  const boundary = `----spineidraw${crypto.randomBytes(12).toString('hex')}`;
  const chunks = [];
  for (const [name, value] of fields) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'));
  }
  for (const [name, filename, contentType, blob] of files) {
    const safeName = String(filename || 'reference.png').replace(/["\\\r\n]/gu, '_');
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      'utf8',
    ));
    chunks.push(Buffer.from(blob));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function requestWithTlsFallback(requestRaw, options) {
  try {
    return await requestRaw({ ...options, rejectUnauthorized: true });
  } catch (error) {
    if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
      throw new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘请求已取消。', { statusCode: 499, outcomeKnown: false });
    }
    if (TLS_CERT_ERROR_CODES.has(error?.code) && String(options.url).startsWith('https://')) {
      options.log?.({ event: 'idraw-tls-verify-fallback', code: error.code });
      try {
        return await requestRaw({ ...options, rejectUnauthorized: false });
      } catch (retryError) {
        if (retryError?.name === 'AbortError' || retryError?.code === 'ABORT_ERR') {
          throw new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘请求已取消。', { statusCode: 499, outcomeKnown: false });
        }
        throw new IdrawClientError('PROVIDER_IDRAW_UNREACHABLE', '连不上小绘服务（idrawweb.dobest.com）。', { statusCode: 502, outcomeKnown: false });
      }
    }
    throw new IdrawClientError('PROVIDER_IDRAW_UNREACHABLE', '连不上小绘服务（idrawweb.dobest.com）。', { statusCode: 502, outcomeKnown: false });
  }
}

function defaultRawRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 60_000, signal, rejectUnauthorized = true, maxBytes = 8 * 1024 * 1024 }) {
  const endpoint = new URL(url);
  const transport = endpoint.protocol === 'https:' ? https : http;
  const reqHeaders = { 'Accept-Encoding': 'gzip, deflate, br', ...headers };
  if (body) reqHeaders['Content-Length'] = String(Buffer.byteLength(body));

  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const req = transport.request(
      {
        protocol: endpoint.protocol,
        hostname: endpoint.hostname,
        port: endpoint.port || undefined,
        path: `${endpoint.pathname}${endpoint.search}`,
        method,
        headers: reqHeaders,
        agent: false,
        ...(endpoint.protocol === 'https:' ? { rejectUnauthorized } : {}),
      },
      (res) => {
        let stream = res;
        const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
        if (encoding === 'gzip') stream = res.pipe(createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(createInflate());
        else if (encoding === 'br') stream = res.pipe(createBrotliDecompress());

        const chunks = [];
        let total = 0;
        stream.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            finish(reject, new Error('IDRAW_RESPONSE_TOO_LARGE'));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () => finish(resolve, { statusCode: res.statusCode ?? 502, headers: res.headers, body: Buffer.concat(chunks) }));
        stream.on('error', (err) => finish(reject, err));
      },
    );
    const onAbort = () => {
      req.destroy();
      finish(reject, new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      req.destroy();
      finish(reject, new Error('IDRAW_REQUEST_TIMEOUT'));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => finish(reject, err));
    if (body) req.end(body);
    else req.end();
  });
}

function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘生成任务已取消。', { statusCode: 499, outcomeKnown: false }));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new IdrawClientError('PROVIDER_IDRAW_CANCELLED', '小绘生成任务已取消。', { statusCode: 499, outcomeKnown: false }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
