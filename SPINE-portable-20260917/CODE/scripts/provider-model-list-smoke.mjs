#!/usr/bin/env node
// Pulling the model list from DMXAPI must work with nothing but the address and the key
// (https://doc.dmxapi.cn/model-list.html), whichever service type and address form the user picks.
// A fake DMXAPI answers here: /v1/models is JSON, every other path is the site's own web page with HTTP 200.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { modelListPathCandidates } from '../src/domain/api-settings/providerEndpoint.ts';
import { codeRoot } from './reskin-test-lib.mjs';

const { build } = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', 'esbuild', 'lib', 'main.js')).href);
const bundle = await build({
  stdin: {
    contents: "export { fetchProviderModelList } from './providerModelListClient'; export { missingModelListContractInputs } from './providerProbe'; export { modelListContractForProviderProfile } from './defaults';",
    resolveDir: path.join(codeRoot, 'src', 'domain', 'api-settings'), loader: 'ts',
  },
  bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
});
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const webPage = () => new Response('<!doctype html><title>DMX API</title>', { status: 200, headers: { 'content-type': 'text/html' } });

function relay(answers, otherwise = webPage) {
  const calls = [];
  return { calls, fetch: async (url, init) => {
    const { pathname } = new URL(url);
    calls.push({ pathname, headers: new Headers(init.headers) });
    return (answers[pathname] ?? otherwise)();
  } };
}
const pull = (profileId, baseUrl, server) => api.fetchProviderModelList({
  providerId: 'p1', baseUrl, profileId, apiKey: 'sk-test', configRevision: 1,
  modelListContract: api.modelListContractForProviderProfile(profileId), fetchImpl: server.fetch,
});
const models = () => json(200, { data: [{ id: 'gpt-image-2-ssvip' }, { id: 'gpt-image-2' }] });

const tests = {
  'DMX API type needs no account id': async () => {
    assert.deepEqual(api.missingModelListContractInputs(api.modelListContractForProviderProfile('dmxapi')), []);
    for (const baseUrl of ['https://www.dmxapi.cn', 'https://www.dmxapi.cn/', 'https://www.dmxapi.cn/v1']) {
      const server = relay({ '/v1/models': models });
      const result = await pull('dmxapi', baseUrl, server);
      assert.equal(result.ok, true, `${baseUrl}: ${result.error?.message}`);
      assert.deepEqual(result.value.models.map((model) => model.remoteModelId), ['gpt-image-2', 'gpt-image-2-ssvip']);
      assert.deepEqual(server.calls.map((call) => call.pathname), ['/v1/models']);
      assert.equal(server.calls[0].headers.get('authorization'), 'sk-test');
      assert.equal(server.calls[0].headers.has('dmx-api-user'), false, 'an empty account id is not sent');
    }
  },
  'an account id that was filled in is still sent': async () => {
    const server = relay({ '/v1/models': models });
    const contract = api.modelListContractForProviderProfile('dmxapi');
    contract.headers.find((header) => header.name === 'Dmx-Api-User').value = '1234';
    const result = await api.fetchProviderModelList({ providerId: 'p1', baseUrl: 'https://www.dmxapi.cn', profileId: 'dmxapi', apiKey: 'sk-test', modelListContract: contract, fetchImpl: server.fetch });
    assert.equal(result.ok, true);
    assert.equal(server.calls[0].headers.get('dmx-api-user'), '1234');
  },
  'OpenAI-compatible type works without /v1 in the address': async () => {
    for (const baseUrl of ['https://www.dmxapi.cn', 'https://www.dmxapi.cn/v1']) {
      const server = relay({ '/v1/models': models });
      const result = await pull('openai-compatible', baseUrl, server);
      assert.equal(result.ok, true, `${baseUrl}: ${result.error?.message}`);
      assert.deepEqual(server.calls.map((call) => call.pathname), ['/v1/models']);
    }
  },
  'a relay that only serves /models still works': async () => {
    for (const otherwise of [webPage, () => json(404, {})]) {
      const server = relay({ '/models': models }, otherwise);
      const result = await pull('openai-compatible', 'https://relay.test', server);
      assert.equal(result.ok, true, result.error?.message);
      assert.deepEqual(server.calls.map((call) => call.pathname), ['/v1/models', '/models']);
    }
  },
  'a refused key is reported as such and not retried elsewhere': async () => {
    const server = relay({ '/v1/models': () => json(401, { error: { message: '无效的令牌' } }) });
    const result = await pull('openai-compatible', 'https://www.dmxapi.cn', server);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'AUTH_FAILED');
    assert.equal(server.calls.length, 1);
  },
  'a web page on every path is reported as not JSON': async () => {
    const result = await pull('openai-compatible', 'https://relay.test', relay({}));
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'INVALID_JSON');
  },
  'only the OpenAI-compatible type gets the default version': async () => {
    assert.deepEqual(modelListPathCandidates('https://a.test', { contractId: 'openai-model-list-v1', path: '/models' }), ['/v1/models', '/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test/openai', { contractId: 'openai-model-list-v1', path: '/models' }), ['/v1/models', '/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test/v1', { contractId: 'openai-model-list-v1', path: '/models' }), ['/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test', { contractId: 'openai-model-list-v1', path: '/v1/models' }), ['/v1/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test', { contractId: 'openai-model-list-v1', path: '/models', modelsUrl: '/list' }), ['/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test', { contractId: 'custom-model-list-v1', path: '/models' }), ['/models']);
    assert.deepEqual(modelListPathCandidates('https://a.test', { contractId: 'dmx-model-list-v1', path: '/v1/models' }), ['/v1/models']);
    assert.deepEqual(modelListPathCandidates('https://generativelanguage.googleapis.com', { contractId: 'gemini-model-list-v1', path: '/models' }), ['/v1beta/models', '/models']);
    assert.deepEqual(modelListPathCandidates('https://generativelanguage.googleapis.com/v1beta', { contractId: 'gemini-model-list-v1', path: '/models' }), ['/models']);
    assert.deepEqual(modelListPathCandidates('https://generativelanguage.googleapis.com', { contractId: 'gemini-model-list-v1', path: '/v1beta/models' }), ['/v1beta/models']);
  },
  'Gemini official model list strips models/ prefix, follows nextPageToken, and uses x-goog-api-key': async () => {
    for (const baseUrl of [
      'https://generativelanguage.googleapis.com',
      'https://generativelanguage.googleapis.com/',
      'https://generativelanguage.googleapis.com/v1beta',
    ]) {
      const calls = [];
      const fetchImpl = async (url, init) => {
        const parsed = new URL(url);
        calls.push({ pathname: parsed.pathname, search: parsed.search, headers: new Headers(init.headers) });
        if (parsed.pathname !== '/v1beta/models') return json(404, { error: { message: 'not found' } });
        if (!parsed.searchParams.get('pageToken')) {
          return json(200, {
            models: [
              { name: 'models/gemini-helium', displayName: 'Gemini Helium' },
              { name: 'models/gemini-nano-banana-3', displayName: 'Nano Banana 3' },
            ],
            nextPageToken: 'page-2-token',
          });
        }
        return json(200, {
          models: [
            { name: 'models/gemini-nano-banana-2.1', displayName: 'Nano Banana 2.1' },
            { name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon' },
          ],
        });
      };
      const result = await api.fetchProviderModelList({
        providerId: 'gemini-official',
        baseUrl,
        profileId: 'gemini',
        apiKey: 'AIza-test-key',
        configRevision: 1,
        modelListContract: api.modelListContractForProviderProfile('gemini'),
        fetchImpl,
      });
      assert.equal(result.ok, true, `${baseUrl}: ${result.error?.message}`);
      assert.deepEqual(
        result.value.models.map((item) => item.remoteModelId),
        ['gemini-4-neon', 'gemini-helium', 'gemini-nano-banana-2.1', 'gemini-nano-banana-3'],
      );
      assert.equal(result.value.requestedUrl, 'https://generativelanguage.googleapis.com/v1beta/models');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].headers.get('x-goog-api-key'), 'AIza-test-key');
      assert.equal(calls[0].headers.has('authorization'), false);
      assert.match(calls[0].search, /pageSize=1000/u);
      assert.match(calls[1].search, /pageToken=page-2-token/u);
    }
  },
  'Host projection supports Gemini official model list pagination, image choices, and VLM thought filtering': async () => {
    const { createProviderConfigProjectionHost } = await import('./host-modules/providerConfigProjectionHost.mjs');
    const { createVlmAnalysisHost } = await import('./host-modules/vlmAnalysisHost.mjs');
    const { ProcessSessionStore } = await import('./host/session-store.mjs');
    const { resolvePinnedProviderTarget } = await import('./host/provider-network-guard.mjs');
    const crypto = await import('node:crypto');

    const token = crypto.randomBytes(32).toString('base64url');
    const sessions = new ProcessSessionStore(token);
    const { cookieValue } = sessions.redeemBootstrapToken(token);
    const sessionHash = sessions.resolveSession(cookieValue);
    sessions.setProviderConfigs(sessionHash, [{
      providerId: 'gemini-official',
      profileId: 'gemini',
      name: 'Gemini 官方 API',
      baseUrl: 'https://generativelanguage.googleapis.com',
      enabled: true,
      configRevision: 1,
      models: [
        { localModelId: 'm-nb3', remoteModelId: 'gemini-nano-banana-3', displayName: 'Nano Banana 3', enabled: true, activeForTools: true, indexed: true, verificationState: 'fixture_verified', category: 'image', requiresProtocolReview: false },
        { localModelId: 'm-gpt2', remoteModelId: 'gpt-image-2', displayName: 'GPT Image 2', enabled: true, activeForTools: true, indexed: true, verificationState: 'fixture_verified', category: 'image', requiresProtocolReview: false },
        { localModelId: 'm-helium', remoteModelId: 'gemini-helium', displayName: 'Gemini Helium', enabled: true, activeForTools: true, indexed: true, verificationState: 'fixture_verified', category: 'reasoning_multimodal', requiresProtocolReview: false, operationProfileId: 'gemini.generate-content.v1beta', authStrategy: 'x-goog-api-key' },
      ],
    }], 'gemini-official');
    sessions.setCredential(sessionHash, 'gemini-official', 'AIza-host-test', 'https://generativelanguage.googleapis.com');

    const hostCalls = [];
    const host = createProviderConfigProjectionHost({
      sessions,
      providerCanaries: { ensurePending: () => ({ state: 'pending', updatedAt: new Date().toISOString() }) },
      getProjectionState: () => ({ status: 'saved', revision: 1 }),
      allowLocalProviderFixture: false,
      normalizeProviderPng: (bytes) => bytes,
      guardedProviderFetch: async (url, init) => {
        const parsed = new URL(url);
        hostCalls.push({ pathname: parsed.pathname, search: parsed.search, key: new Headers(init.headers).get('x-goog-api-key') });
        if (!parsed.searchParams.get('pageToken')) {
          return json(200, { models: [{ name: 'models/gemini-nano-banana-3', displayName: 'Nano Banana 3' }], nextPageToken: 'p2' });
        }
        return json(200, { models: [{ name: 'models/gemini-helium', displayName: 'Gemini Helium' }] });
      },
    });

    // 1. Host model list fallback paginates and strips `models/`
    const hostList = await host.fetchProviderModelListFromHost({
      providerId: 'gemini-official',
      baseUrl: 'https://generativelanguage.googleapis.com',
      profileId: 'gemini',
      configRevision: 1,
      modelListContract: api.modelListContractForProviderProfile('gemini'),
    }, 'AIza-host-test');
    assert.equal(hostList.ok, true, hostList.error?.message);
    assert.deepEqual(hostList.value.models.map((item) => item.remoteModelId), ['gemini-helium', 'gemini-nano-banana-3']);
    assert.equal(hostCalls.length, 2);
    assert.equal(hostCalls[0].key, 'AIza-host-test');

    // 2. Host image choices expose Gemini models on a `gemini` provider and reject non-Gemini models
    const catalog = host.projectProviderModelChoices(sessionHash, 'image-edit');
    assert.deepEqual(catalog.choices.map((item) => item.remoteModelId), ['gemini-nano-banana-3']);
    assert.equal(catalog.choices[0].providerProfileId, 'gemini');
    assert.equal(catalog.choices[0].capabilities.supportsAlpha, null);
    assert.equal(catalog.unavailable.some((item) => item.remoteModelId === 'gpt-image-2' && /Gemini/.test(item.reason)), true);

    // 3. Host VLM omits temperature on Gemini Helium and ignores `thought: true` parts
    let vlmSentBody = null;
    let vlmSentKey = '';
    const vlm = createVlmAnalysisHost({
      sessions,
      assertPublicProviderEndpoint: async () => {},
      fetchImpl: async (url, init) => {
        assert.equal(String(url), 'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent');
        vlmSentKey = new Headers(init.headers).get('x-goog-api-key');
        vlmSentBody = JSON.parse(init.body);
        return json(200, {
          candidates: [{
            content: {
              parts: [
                { thought: true, text: 'Let me think {not valid json}' },
                { text: JSON.stringify({ status: 'pass', summary: '画面完整', issues: [], visualGuidance: '' }) },
              ],
            },
          }],
        });
      },
    });
    const vlmResult = await vlm.analyze(sessionHash, {
      task: 'prompt-review-optimize',
      modelId: 'gemini-helium',
      images: [{ label: 'ref', pngBase64: Buffer.from([1, 2, 3]).toString('base64') }],
      context: { outputKind: 'reskin-pose', originalPrompt: 'test prompt' },
    });
    assert.equal(vlmResult.status, 200);
    assert.equal(vlmResult.body.ok, true, JSON.stringify(vlmResult.body));
    assert.equal(vlmResult.body.data.status, 'pass');
    assert.equal(vlmSentKey, 'AIza-host-test');
    assert.equal(vlmSentBody.generationConfig.temperature, undefined);
    assert.equal(vlmSentBody.generationConfig.responseMimeType, 'application/json');

    // 4. Network guard accepts TUN Fake-IP (198.18.0.0/15) only for official Gemini HTTPS host, while still blocking LAN IPs
    const tunPinned = await resolvePinnedProviderTarget('https://generativelanguage.googleapis.com/v1beta/models', {
      disableProxy: true,
      lookup: async () => [{ address: '198.18.0.42', family: 4 }],
    });
    assert.equal(tunPinned.address, '198.18.0.42');
    await assert.rejects(
      resolvePinnedProviderTarget('https://evil.example.com/v1/models', {
        disableProxy: true,
        lookup: async () => [{ address: '198.18.0.42', family: 4 }],
      }),
      { safeCode: 'PROVIDER_SELECTION_ENDPOINT_PRIVATE' },
    );
    await assert.rejects(
      resolvePinnedProviderTarget('https://generativelanguage.googleapis.com/v1beta/models', {
        disableProxy: true,
        lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
      { safeCode: 'PROVIDER_SELECTION_ENDPOINT_PRIVATE' },
    );
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log(`PASS ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n  ${error.message}`); }
}
if (failed) process.exit(1);
console.log('all tests passed');
