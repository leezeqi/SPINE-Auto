import {
  buildResponsesPayload,
  extractResponsesText,
  looksLikeSchemaRejection,
  normalizeResponsesEndpoint,
  parseJsonFromModelText,
} from '../core/ai/client.ts';
import { appendAuditLog } from './config-store.mjs';

// 1x1 valid PNGs (red & blue) for multi-image connectivity self-test.
const TINY_RED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_BLUE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwAEfQHzp57T7AAAAABJRU5ErkJggg==';

export async function callOpenAiResponses({ endpoint, apiKey, payload, signal, timeoutMs = 180000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('AI_REQUEST_TIMEOUT')), timeoutMs);
  const onParentAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onParentAbort, { once: true });
  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await response.text();
    const latencyMs = Date.now() - startedAt;
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep raw text */ }
    return { ok: response.ok, status: response.status, json, rawText: text, latencyMs };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

export async function probeAiEndpoint({ body, cfg }) {
  const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : cfg.apiKey;
  const baseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : cfg.baseUrl;
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : cfg.model;
  if (!apiKey) return { status: 400, payload: { ok: false, error: '尚未填写 API Key' } };
  const endpoint = normalizeResponsesEndpoint(baseUrl);
  const probeSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['ok', 'colors'],
    properties: {
      ok: { type: 'boolean' },
      colors: { type: 'array', items: { type: 'string' } },
    },
  };
  const reqSpec = {
    model,
    instructions: '只输出 JSON，识别这两张 1x1 纯色图片的颜色。',
    prompt: '请输出 {"ok": true, "colors": ["图1颜色", "图2颜色"]}',
    images: [
      { dataUrl: TINY_RED_PNG, detail: 'low' },
      { dataUrl: TINY_BLUE_PNG, detail: 'low' },
    ],
    schemaName: 'probe_multi_image',
    jsonSchema: probeSchema,
    maxOutputTokens: 200,
    useSchema: true,
  };
  let schemaMode = 'json_schema';
  let r = await callOpenAiResponses({ endpoint, apiKey, payload: buildResponsesPayload(reqSpec), timeoutMs: 45000 });
  if (!r.ok && looksLikeSchemaRejection(r.status, r.rawText)) {
    schemaMode = 'json_object';
    r = await callOpenAiResponses({
      endpoint,
      apiKey,
      payload: buildResponsesPayload({ ...reqSpec, useSchema: false }),
      timeoutMs: 45000,
    });
  }
  if (!r.ok) {
    return {
      status: 502,
      payload: {
        ok: false,
        status: r.status,
        latencyMs: r.latencyMs,
        endpoint,
        error: r.json?.error?.message || r.rawText.slice(0, 400) || `HTTP ${r.status}`,
      },
    };
  }
  try {
    const text = extractResponsesText(r.json);
    const parsed = parseJsonFromModelText(text);
    return {
      status: 200,
      payload: {
        ok: true,
        endpoint,
        model,
        schemaMode,
        latencyMs: r.latencyMs,
        multiImageOk: true,
        parsed,
      },
    };
  } catch (err) {
    return {
      status: 502,
      payload: {
        ok: false,
        endpoint,
        schemaMode,
        latencyMs: r.latencyMs,
        error: err instanceof Error ? err.message : String(err),
        rawPreview: r.rawText.slice(0, 300),
      },
    };
  }
}

export async function proxyAiResponses({ body, cfg, dataDir, signal }) {
  if (!cfg.apiKey) {
    return { status: 400, payload: { ok: false, error: '请先在「API 设置」中配置中转站 API Key' } };
  }
  const endpoint = normalizeResponsesEndpoint(cfg.baseUrl);
  const model = cfg.model;

  const reqSpec = {
    model,
    instructions: String(body.instructions ?? ''),
    prompt: String(body.prompt ?? ''),
    images: Array.isArray(body.images)
      ? body.images
        .filter((i) => i && typeof i.dataUrl === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/iu.test(i.dataUrl))
        .slice(0, 8)
        .map((i) => ({ dataUrl: i.dataUrl, detail: ['low', 'high', 'auto'].includes(i.detail) ? i.detail : 'high' }))
      : [],
    schemaName: String(body.schemaName ?? 'motion_payload').replace(/[^a-zA-Z0-9_-]/gu, '_').slice(0, 48),
    jsonSchema: body.jsonSchema && typeof body.jsonSchema === 'object' ? body.jsonSchema : { type: 'object' },
    maxOutputTokens: Math.max(500, Math.min(32000, Number(body.maxOutputTokens ?? 12000))),
    useSchema: cfg.preferredSchemaMode !== 'json_object',
  };

  let schemaMode = reqSpec.useSchema ? 'json_schema' : 'json_object';
  let r = await callOpenAiResponses({
    endpoint,
    apiKey: cfg.apiKey,
    payload: buildResponsesPayload(reqSpec),
    signal,
  });
  if (!r.ok && reqSpec.useSchema && looksLikeSchemaRejection(r.status, r.rawText)) {
    schemaMode = 'json_object';
    r = await callOpenAiResponses({
      endpoint,
      apiKey: cfg.apiKey,
      payload: buildResponsesPayload({ ...reqSpec, useSchema: false }),
      signal,
    });
  }

  appendAuditLog(dataDir, {
    endpoint,
    model,
    schemaName: reqSpec.schemaName,
    schemaMode,
    imageCount: reqSpec.images.length,
    status: r.status,
    ok: r.ok,
    latencyMs: r.latencyMs,
    usage: r.json?.usage ?? null,
  });

  if (!r.ok) {
    return {
      status: r.status === 401 || r.status === 403 ? r.status : 502,
      payload: {
        ok: false,
        status: r.status,
        latencyMs: r.latencyMs,
        error: r.json?.error?.message || r.rawText.slice(0, 500) || `HTTP ${r.status}`,
      },
    };
  }

  try {
    const text = extractResponsesText(r.json);
    const parsed = parseJsonFromModelText(text);
    return {
      status: 200,
      payload: {
        ok: true,
        model,
        schemaMode,
        latencyMs: r.latencyMs,
        usage: r.json?.usage ?? null,
        parsed,
        rawText: text,
      },
    };
  } catch (err) {
    return {
      status: 502,
      payload: {
        ok: false,
        schemaMode,
        latencyMs: r.latencyMs,
        error: `解析模型 JSON 失败：${err instanceof Error ? err.message : String(err)}`,
        rawText: r.rawText.slice(0, 1200),
      },
    };
  }
}
