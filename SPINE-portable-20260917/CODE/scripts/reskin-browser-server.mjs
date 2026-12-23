// Test server for the browser side of one-click reskin: Vite serving the app's source, the prebuilt
// template assets, and the real generation-host module answering /api/local-workflow-generation with a
// fake provider that repaints locally — no network request or paid generation ever happens.
// Used by reskin-browser-harness.mjs; the checks themselves run in the page /reskin-checks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fakeRepaintSheet } from '../src/modules/reskin/core/fakeRepaint.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { imageDetailOptions } from '../src/domain/api-settings/imageDetail.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import { createTemplateAssetMiddleware } from './rebuild/build-template-assets.mjs';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { createTemplateLibraryHost, TEMPLATE_LIBRARY_API } from './host-modules/templateLibraryHost.mjs';
import { codeRoot } from './reskin-test-lib.mjs';

const modules = path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules');
const capabilities = { maxReferenceCount: 4, supportedSizes: ['1024x1024', '1536x1024', '1024x1536'], supportsAlpha: true, maxBatchCount: 1, ...imageDetailOptions('gpt-image-2') };
/** What the page is told it can draw with: 'new' by a Host that knows 画质, 'old' by one from before. */
const modelChoice = (remoteModelId, which) => {
  const { resolutions, qualities, ...plain } = { ...capabilities, ...imageDetailOptions(remoteModelId) };
  return {
    id: `p:${remoteModelId}`, label: `${remoteModelId} · 测试`, providerId: 'p', providerProfileId: 'dmxapi', providerName: '测试', modelName: remoteModelId, localModelId: `m-${remoteModelId}`, remoteModelId, providerConfigRevision: 1,
    manifestRevision: 'mr', operationProfileId: 'op', bindingId: 'b', requestCodecId: 'rc', resultCodecId: 'rr', credentialConfigured: true, verificationState: 'fixture_verified', capabilities: which === 'new' ? { ...plain, resolutions, qualities } : plain,
  };
};

/**
 * The fake provider: decodes reference 1 and repaints it the way the offline mode does. A weapon canvas
 * holds only the faint grip guide, so for a weapon request it draws a solid stick wherever the guide is.
 */
function fakeProviderOutput(request, firstReference) {
  const decoded = decodeStrictRgbaPng(new Uint8Array(firstReference), { alphaMode: 'straight' });
  const image = { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };
  if (request.outputKind === 'reskin-weapon') {
    const background = [1, 3, 5].map((i) => parseInt(request.parameters.backgroundColor.slice(i, i + 2), 16));
    for (let i = 0; i < image.rgba.length; i += 4) {
      if (Math.max(...[0, 1, 2].map((c) => Math.abs(image.rgba[i + c] - background[c]))) > 8) image.rgba.set([90, 50, 30, 255], i);
    }
    return drawnAt(request, image);
  }
  return drawnAt(request, fakeRepaintSheet(image, request.parameters.backgroundColor));
}

/** As many pixels as were asked for. */
function drawnAt(request, image) {
  const by = { '2K': 1.625, '4K': 2.28125 }[request.parameters.resolution] ?? 1;
  const repainted = resizeRgba(image, image.width * by, image.height * by);
  return encodeStrictRgbaPng({ width: repainted.width, height: repainted.height, alphaMode: 'straight', rgba: repainted.rgba });
}

const CHECKS_PAGE = `<!doctype html><meta charset="utf-8"><title>reskin checks</title>
<style>body{font:13px/1.5 ui-monospace,Consolas,monospace;margin:12px}iframe{width:1440px;height:900px;border:1px solid #999}</style>
<pre id="out">running…</pre><div id="frame"></div>
<script type="module">
const out = document.getElementById('out');
const lines = [];
const print = (line) => { lines.push(line); out.textContent = lines.join('\\n'); };
try {
  const { runReskinChecks } = await import('/scripts/browser-checks/reskinChecks.mjs');
  const only = new URLSearchParams(location.search).get('only');
  const result = await runReskinChecks({ print, only: only ? only.split(',') : null, frameHost: document.getElementById('frame') });
  print(\`DONE \${result.passed.length} passed, \${result.failed.length} failed\`);
} catch (error) { print('HARNESS ERROR ' + (error?.stack ?? error)); }
</script>`;

export async function startReskinBrowserServer({ port }) {
  const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rskb-'));
  const providerCalls = [];
  const generationHost = createLocalWorkflowGenerationHost({
    root: hostRoot, templateRoot: hostRoot,
    validateSelection: async () => capabilities,
    executeProvider: async (_session, input) => {
      providerCalls.push({ outputKind: input.request.outputKind, references: input.request.references.map((ref) => ref.roles[0]), parameters: input.request.parameters });
      input.markProviderIssued();
      const first = await input.resolveArtifact(input.request.references[0].artifactRef);
      return { bytes: fakeProviderOutput(input.request, first.bytes) };
    },
  });
  const templateLibrary = createTemplateLibraryHost({ root: path.join(hostRoot, 'templates'), builtinCatalogFile: path.join(codeRoot, 'dist', 'template-assets', 'catalog.json'), log: (entry) => console.error(entry) });
  /** What the page meets before the workbench was restarted: every unknown address answers with the page itself. */
  let withoutLibrary = false;
  let models = 'none';
  const { createServer } = await import(pathToFileURL(path.join(modules, 'vite', 'dist', 'node', 'index.js')).href);
  const react = (await import(pathToFileURL(path.join(modules, '@vitejs', 'plugin-react', 'dist', 'index.js')).href)).default;
  const alias = {
    '@pixi-spine/all-3.8': path.join(modules, '@pixi-spine', 'all-3.8'), 'pixi.js': path.join(modules, 'pixi.js'),
    'react-dom': path.join(modules, 'react-dom'), react: path.join(modules, 'react'), 'lucide-react': path.join(modules, 'lucide-react'),
    'crypto-js': path.join(codeRoot, 'src', 'vendor', 'crypto-js.browser.js'), dexie: path.join(modules, 'dexie', 'dist', 'dexie.mjs'), fflate: path.join(modules, 'fflate', 'esm', 'browser.js'),
  };
  const readBody = (request) => new Promise((resolve, reject) => { const chunks = []; request.on('data', (chunk) => chunks.push(chunk)); request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); request.on('error', reject); });
  const templateAssets = createTemplateAssetMiddleware(path.join(codeRoot, 'dist', 'template-assets'));
  const middleware = { name: 'reskin-checks-middleware', configureServer({ middlewares }) {
    middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const json = (status, body) => { response.statusCode = status; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      if (url.pathname === '/reskin-smoke/without-library') { withoutLibrary = url.searchParams.get('on') === '1'; return json(200, { withoutLibrary }); }
      const api = url.pathname.startsWith(TEMPLATE_LIBRARY_API);
      if (!api && !templateLibrary.handles(url.pathname)) return next();
      if (withoutLibrary) { if (api) return json(404, { error: { code: 'API_NOT_FOUND' } }); response.setHeader('Content-Type', 'text/html'); return response.end('<!doctype html><title>workbench</title>'); }
      if (api) { const result = await templateLibrary.dispatch({ method: request.method, pathname: url.pathname, body: JSON.parse(await readBody(request)) }); return json(result.status, result.body); }
      const served = templateLibrary.serve(url.pathname);
      if (served.json) return json(served.status, served.json);
      response.statusCode = served.status; response.setHeader('Content-Type', served.contentType); return response.end(served.bytes);
    });
    middlewares.use((request, response, next) => { void templateAssets(request, response, next).catch(next); });
    middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const json = (status, body) => { response.statusCode = status; response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(body)); };
      if (url.pathname === '/api/session/provider-credentials') return json(200, { schemaVersion: 'provider-credential-status-list-1', credentials: [] });
      if (url.pathname === '/reskin-smoke/models') { models = url.searchParams.get('which') ?? 'none'; return json(200, { models }); }
      if (models !== 'none' && url.pathname === '/api/session/provider-configs') return json(200, { schemaVersion: 'provider-config-projection-1', synchronized: true, providerCount: 1, providers: [{}] });
      if (models !== 'none' && url.pathname === '/api/provider/model-choices') return json(200, { schemaVersion: 'provider-model-choices-1', operation: url.searchParams.get('operation'), choices: ['gpt-image-2.6-sunburst', 'wan2.7-image'].map((id) => modelChoice(id, models)), unavailable: [] });
      if (url.pathname === '/reskin-smoke/provider-calls') return json(200, providerCalls);
      if (url.pathname === '/reskin-smoke') { response.setHeader('Content-Type', 'text/html'); return response.end('<!doctype html><title>reskin smoke</title><div id="root"></div>'); }
      if (url.pathname === '/reskin-checks') { response.setHeader('Content-Type', 'text/html; charset=utf-8'); return response.end(CHECKS_PAGE); }
      if (!url.pathname.startsWith('/api/local-workflow-generation')) return next();
      if (url.pathname.includes('/requests/slow-')) await new Promise((resolve) => setTimeout(resolve, 8000)); // lets a check watch the page while a resume is still waiting
      const body = request.method === 'POST' ? JSON.parse(await readBody(request)) : null;
      const result = await generationHost.dispatch({ method: request.method, pathname: url.pathname, body, searchParams: url.searchParams, sessionHash: 'smoke-session' });
      if (result.binary) { response.statusCode = result.status; response.setHeader('Content-Type', result.binary.mediaType); return response.end(result.binary.bytes); }
      return json(result.status, result.body);
    });
  } };
  const server = await createServer({
    root: codeRoot, configFile: false, logLevel: 'error', cacheDir: path.join(hostRoot, 'vite-cache'), plugins: [react(), middleware],
    resolve: { alias }, server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
    // React ships CommonJS; pre-bundle it so the page modules can import it as ESM.
    optimizeDeps: { noDiscovery: true, include: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', 'pixi.js', '@pixi-spine/all-3.8'] },
  });
  await server.listen();
  return { base: `http://127.0.0.1:${server.httpServer.address().port}`, providerCalls, close: () => server.close() };
}
