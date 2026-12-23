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
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log(`PASS ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n  ${error.message}`); }
}
if (failed) process.exit(1);
console.log('all tests passed');
