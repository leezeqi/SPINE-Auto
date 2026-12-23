// Standalone local HTTP server for AI Spine Motion Studio on 127.0.0.1:5180.
// Completely isolated from SPINE-portable-20260917 (reads built-in template assets read-only only).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildResponsesPayload,
  extractResponsesText,
  looksLikeSchemaRejection,
  normalizeResponsesEndpoint,
  parseJsonFromModelText,
} from '../core/ai/client.ts';
import {
  appendAuditLog,
  deleteMotion,
  ensureDirs,
  listMotions,
  readConfig,
  readRigProfile,
  resolveDataDir,
  safeId,
  sanitizeConfigForClient,
  saveMotion,
  writeConfig,
  writeRigProfile,
} from './config-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(STUDIO_ROOT, 'dist');
// Read-only mount of built-in templates from the sibling reskin pack.
const READONLY_BACKUP_ROOT = path.resolve(STUDIO_ROOT, '..', 'SPINE-portable-20260917', 'assets', 'backup');
const HOST = '127.0.0.1';
const PORT = Number(process.env.MOTION_STUDIO_PORT || 5180);
const DATA_DIR = resolveDataDir();
ensureDirs(DATA_DIR);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.bytes': 'application/octet-stream',
  '.skel': 'application/octet-stream',
  '.wasm': 'application/wasm',
};

function sendJson(res, status, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.byteLength,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

function readJsonBody(req, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isAllowedLocalHost(req) {
  const host = String(req.headers.host ?? '');
  return host === `${HOST}:${PORT}` || host === `localhost:${PORT}` || host === HOST || host === 'localhost';
}

function isInside(base, target) {
  const resolvedBase = path.resolve(base);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep);
}

function parseAtlasPages(atlasText) {
  const pages = [];
  let expectPage = true;
  for (const raw of atlasText.split(/\r\n|\r|\n/u)) {
    const line = raw.trim();
    if (!line) {
      expectPage = true;
      continue;
    }
    if (expectPage && !line.includes(':')) {
      pages.push(line);
      expectPage = false;
    }
  }
  return pages;
}

function inspectTemplateExportDir(exportDir, id, source) {
  if (!fs.existsSync(exportDir)) return null;
  const files = fs.readdirSync(exportDir);
  const skelFile = files.find((f) => /\.skel(?:\.bytes)?$/iu.test(f));
  const atlasFile = files.find((f) => /\.atlas(?:\.txt)?$/iu.test(f));
  if (!skelFile || !atlasFile) return null;
  const atlasText = fs.readFileSync(path.join(exportDir, atlasFile), 'utf8');
  const pages = parseAtlasPages(atlasText).filter((p) => fs.existsSync(path.join(exportDir, p)));
  if (!pages.length) return null;
  return {
    id,
    name: id,
    source, // 'builtin-readonly' | 'custom'
    recommended: id === '205张让',
    skelFile,
    atlasFile,
    pages,
    exportDir,
    hasConfirmedProfile: Boolean(readRigProfile(DATA_DIR, id)?.confirmedByUser),
  };
}

function listAllTemplates() {
  const list = [];
  if (fs.existsSync(READONLY_BACKUP_ROOT)) {
    for (const entry of fs.readdirSync(READONLY_BACKUP_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const item = inspectTemplateExportDir(path.join(READONLY_BACKUP_ROOT, entry.name, 'export'), entry.name, 'builtin-readonly');
      if (item) list.push(item);
    }
  }
  const customRoot = path.join(DATA_DIR, 'templates');
  if (fs.existsSync(customRoot)) {
    for (const entry of fs.readdirSync(customRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const item = inspectTemplateExportDir(path.join(customRoot, entry.name), entry.name, 'custom');
      if (item) list.push(item);
    }
  }
  return list
    .sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0) || a.id.localeCompare(b.id, 'zh-CN'));
}

function findTemplate(id) {
  return listAllTemplates().find((t) => t.id === id) ?? null;
}

async function callOpenAiResponses({ endpoint, apiKey, payload, signal, timeoutMs = 180000 }) {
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

// 1x1 valid PNGs (red & blue) for multi-image connectivity self-test.
const TINY_RED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_BLUE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwAEfQHzp57T7AAAAABJRU5ErkJggg==';

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'motion-studio',
      version: '0.1.0',
      port: PORT,
      dataDir: DATA_DIR,
      readonlyBackupFound: fs.existsSync(READONLY_BACKUP_ROOT),
      distReady: fs.existsSync(path.join(DIST_DIR, 'index.html')),
    });
  }

  if (method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, sanitizeConfigForClient(readConfig(DATA_DIR)));
  }

  if (method === 'PUT' && pathname === '/api/config') {
    const body = await readJsonBody(req);
    const patch = {};
    if (typeof body.baseUrl === 'string') patch.baseUrl = body.baseUrl.trim();
    if (typeof body.model === 'string' && body.model.trim()) patch.model = body.model.trim();
    if (typeof body.defaultMaxReviewRounds === 'number') {
      patch.defaultMaxReviewRounds = Math.max(0, Math.min(4, Math.round(body.defaultMaxReviewRounds)));
    }
    if (['auto', 'json_schema', 'json_object'].includes(body.preferredSchemaMode)) {
      patch.preferredSchemaMode = body.preferredSchemaMode;
    }
    if (body.clearApiKey === true) patch.apiKey = '';
    else if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim();

    if (patch.baseUrl !== undefined) normalizeResponsesEndpoint(patch.baseUrl);
    const saved = writeConfig(DATA_DIR, patch);
    return sendJson(res, 200, sanitizeConfigForClient(saved));
  }

  if (method === 'POST' && pathname === '/api/ai/probe') {
    const body = await readJsonBody(req);
    const cfg = readConfig(DATA_DIR);
    const apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : cfg.apiKey;
    const baseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : cfg.baseUrl;
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : cfg.model;
    if (!apiKey) return sendJson(res, 400, { ok: false, error: '尚未填写 API Key' });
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
      return sendJson(res, 502, {
        ok: false,
        status: r.status,
        latencyMs: r.latencyMs,
        endpoint,
        error: r.json?.error?.message || r.rawText.slice(0, 400) || `HTTP ${r.status}`,
      });
    }
    try {
      const text = extractResponsesText(r.json);
      const parsed = parseJsonFromModelText(text);
      return sendJson(res, 200, {
        ok: true,
        endpoint,
        model,
        schemaMode,
        latencyMs: r.latencyMs,
        multiImageOk: true,
        parsed,
      });
    } catch (err) {
      return sendJson(res, 502, {
        ok: false,
        endpoint,
        schemaMode,
        latencyMs: r.latencyMs,
        error: err instanceof Error ? err.message : String(err),
        rawPreview: r.rawText.slice(0, 300),
      });
    }
  }

  if (method === 'POST' && pathname === '/api/ai/responses') {
    const body = await readJsonBody(req);
    const cfg = readConfig(DATA_DIR);
    if (!cfg.apiKey) return sendJson(res, 400, { ok: false, error: '请先在「API 设置」中配置中转站 API Key' });
    const endpoint = normalizeResponsesEndpoint(cfg.baseUrl);
    const model = cfg.model;
    const abortCtrl = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) abortCtrl.abort(new Error('CLIENT_CANCELLED'));
    });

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
      signal: abortCtrl.signal,
    });
    if (!r.ok && reqSpec.useSchema && looksLikeSchemaRejection(r.status, r.rawText)) {
      schemaMode = 'json_object';
      r = await callOpenAiResponses({
        endpoint,
        apiKey: cfg.apiKey,
        payload: buildResponsesPayload({ ...reqSpec, useSchema: false }),
        signal: abortCtrl.signal,
      });
    }

    appendAuditLog(DATA_DIR, {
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
      return sendJson(res, r.status === 401 || r.status === 403 ? r.status : 502, {
        ok: false,
        status: r.status,
        latencyMs: r.latencyMs,
        error: r.json?.error?.message || r.rawText.slice(0, 500) || `HTTP ${r.status}`,
      });
    }

    try {
      const text = extractResponsesText(r.json);
      const parsed = parseJsonFromModelText(text);
      return sendJson(res, 200, {
        ok: true,
        model,
        schemaMode,
        latencyMs: r.latencyMs,
        usage: r.json?.usage ?? null,
        parsed,
        rawText: text,
      });
    } catch (err) {
      return sendJson(res, 502, {
        ok: false,
        schemaMode,
        latencyMs: r.latencyMs,
        error: `解析模型 JSON 失败：${err instanceof Error ? err.message : String(err)}`,
        rawText: r.rawText.slice(0, 1200),
      });
    }
  }

  if (method === 'GET' && pathname === '/api/templates') {
    const templates = listAllTemplates().map(({ exportDir: _, ...rest }) => rest);
    return sendJson(res, 200, { templates });
  }

  if (method === 'POST' && pathname === '/api/templates/upload') {
    const body = await readJsonBody(req, 80 * 1024 * 1024);
    const id = safeId(body.id || body.name || `custom_${Date.now()}`);
    const skelName = String(body.skelName || `${id}.skel.bytes`).replace(/[^a-zA-Z0-9._-]/gu, '_');
    const atlasName = String(body.atlasName || `${id}.atlas.txt`).replace(/[^a-zA-Z0-9._-]/gu, '_');
    if (typeof body.skelBase64 !== 'string' || typeof body.atlasText !== 'string' || !Array.isArray(body.pages) || !body.pages.length) {
      return sendJson(res, 400, { ok: false, error: '请同时上传 .skel、.atlas 和至少一张贴图 .png' });
    }
    const targetDir = path.join(DATA_DIR, 'templates', id);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, skelName), Buffer.from(body.skelBase64, 'base64'));
    fs.writeFileSync(path.join(targetDir, atlasName), body.atlasText, 'utf8');
    for (const page of body.pages) {
      const safePage = path.basename(String(page.name ?? ''));
      if (!safePage || !/\.(?:png|jpg|jpeg)$/iu.test(safePage)) continue;
      fs.writeFileSync(path.join(targetDir, safePage), Buffer.from(String(page.base64 ?? ''), 'base64'));
    }
    const created = inspectTemplateExportDir(targetDir, id, 'custom');
    if (!created) return sendJson(res, 400, { ok: false, error: '上传的文件无法识别为有效的 Spine 模板' });
    const { exportDir: _, ...publicItem } = created;
    return sendJson(res, 200, { ok: true, template: publicItem });
  }

  const tplFileMatch = /^\/api\/templates\/([^/]+)\/file\/(skel|atlas|page)$/u.exec(pathname);
  if (method === 'GET' && tplFileMatch) {
    const id = decodeURIComponent(tplFileMatch[1]);
    const kind = tplFileMatch[2];
    const tpl = findTemplate(id);
    if (!tpl) return sendJson(res, 404, { ok: false, error: '模板不存在' });
    let fileName = kind === 'skel' ? tpl.skelFile : kind === 'atlas' ? tpl.atlasFile : (url.searchParams.get('name') ?? '');
    fileName = path.basename(fileName);
    const fullPath = path.join(tpl.exportDir, fileName);
    if (!fileName || !isInside(tpl.exportDir, fullPath) || !fs.existsSync(fullPath)) {
      return sendJson(res, 404, { ok: false, error: '资源文件不存在' });
    }
    const ext = path.extname(fullPath).toLowerCase();
    const data = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': kind === 'atlas' ? 'text/plain; charset=utf-8' : (MIME[ext] || 'application/octet-stream'),
      'Content-Length': data.byteLength,
      'Cache-Control': 'no-cache',
    });
    res.end(data);
    return;
  }

  const rigMatch = /^\/api\/rig-profiles\/([^/]+)$/u.exec(pathname);
  if (rigMatch) {
    const id = decodeURIComponent(rigMatch[1]);
    if (method === 'GET') return sendJson(res, 200, { profile: readRigProfile(DATA_DIR, id) });
    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const saved = writeRigProfile(DATA_DIR, id, body.profile ?? body);
      return sendJson(res, 200, { ok: true, profile: saved });
    }
  }

  const motionsListMatch = /^\/api\/motions\/([^/]+)$/u.exec(pathname);
  if (motionsListMatch) {
    const id = decodeURIComponent(motionsListMatch[1]);
    if (method === 'GET') return sendJson(res, 200, { motions: listMotions(DATA_DIR, id) });
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const saved = saveMotion(DATA_DIR, id, body);
      return sendJson(res, 200, { ok: true, motion: saved });
    }
  }

  const motionDelMatch = /^\/api\/motions\/([^/]+)\/([^/]+)$/u.exec(pathname);
  if (method === 'DELETE' && motionDelMatch) {
    const tplId = decodeURIComponent(motionDelMatch[1]);
    const motionId = decodeURIComponent(motionDelMatch[2]);
    return sendJson(res, 200, { ok: deleteMotion(DATA_DIR, tplId, motionId) });
  }

  return sendJson(res, 404, { ok: false, error: `UNKNOWN_ENDPOINT:${method} ${pathname}` });
}

function serveStatic(res, pathname) {
  if (!fs.existsSync(DIST_DIR)) {
    const msg = '前端尚未构建，请先运行 build。';
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(msg);
    return;
  }
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/u, '');
  let fullPath = path.join(DIST_DIR, rel);
  if (!isInside(DIST_DIR, fullPath) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    fullPath = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(fullPath).toLowerCase();
  const data = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.byteLength,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAllowedLocalHost(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden host');
      return;
    }
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith('/api/')) {
      if (['POST', 'PUT', 'DELETE'].includes(req.method || '')) {
        const origin = String(req.headers.origin ?? '');
        if (origin && origin !== `http://${HOST}:${PORT}` && origin !== `http://localhost:${PORT}`) {
          return sendJson(res, 403, { ok: false, error: 'FORBIDDEN_ORIGIN' });
        }
      }
      await handleApi(req, res, url);
      return;
    }
    serveStatic(res, url.pathname);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`[motion-studio] listening at http://${HOST}:${PORT} (data: ${DATA_DIR})\n`);
});
