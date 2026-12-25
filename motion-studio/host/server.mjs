// Standalone local HTTP server for AI Spine Motion Studio on 127.0.0.1:5180.
// Completely isolated from SPINE-portable-20260917 (reads built-in template assets read-only only).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeResponsesEndpoint } from '../core/ai/client.ts';
import {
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
import { createTemplatesStore } from './templates-store.mjs';
import { probeAiEndpoint, proxyAiResponses } from './ai-proxy.mjs';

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

const templatesStore = createTemplatesStore({
  dataDir: DATA_DIR,
  readonlyBackupRoot: READONLY_BACKUP_ROOT,
  readRigProfile,
  safeId,
  isInside,
});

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
    const result = await probeAiEndpoint({ body, cfg: readConfig(DATA_DIR) });
    return sendJson(res, result.status, result.payload);
  }

  if (method === 'POST' && pathname === '/api/ai/responses') {
    const body = await readJsonBody(req);
    const abortCtrl = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) abortCtrl.abort(new Error('CLIENT_CANCELLED'));
    });
    const result = await proxyAiResponses({
      body,
      cfg: readConfig(DATA_DIR),
      dataDir: DATA_DIR,
      signal: abortCtrl.signal,
    });
    return sendJson(res, result.status, result.payload);
  }

  if (method === 'GET' && pathname === '/api/templates') {
    const templates = templatesStore.listAllTemplates().map(({ exportDir: _, ...rest }) => rest);
    return sendJson(res, 200, { templates });
  }

  if (method === 'POST' && pathname === '/api/templates/upload') {
    const body = await readJsonBody(req, 80 * 1024 * 1024);
    const result = templatesStore.saveUploadedTemplate(body);
    return sendJson(res, result.status, result.payload);
  }

  const tplFileMatch = /^\/api\/templates\/([^/]+)\/file\/(skel|atlas|page)$/u.exec(pathname);
  if (method === 'GET' && tplFileMatch) {
    const resolved = templatesStore.resolveTemplateFile(
      decodeURIComponent(tplFileMatch[1]),
      tplFileMatch[2],
      url.searchParams.get('name') ?? '',
      MIME,
    );
    if (!resolved.ok) return sendJson(res, resolved.status, resolved.payload);
    res.writeHead(200, {
      'Content-Type': resolved.contentType,
      'Content-Length': resolved.data.byteLength,
      'Cache-Control': 'no-cache',
    });
    res.end(resolved.data);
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
