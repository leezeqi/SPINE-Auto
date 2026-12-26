#!/usr/bin/env node
// Every drawing model DMXAPI documents (https://doc.dmxapi.cn, 绘图模型) is sent the request its page
// describes, and its documented answer is understood. Runs the Host's own adapter against a fake DMXAPI;
// nothing leaves this machine.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCallableEndpoint } from '../src/domain/api-settings/providerEndpoint.ts';
import { DMX_IMAGE_BINDINGS, DMX_IMAGE_EXACT_MODELS, DMX_IMAGE_MANIFEST_REVISION, reskinModelIssue, resolveDmxImageBinding } from '../src/domain/api-settings/dmxImageBindingManifest.ts';
import { canonicalJson } from '../src/modules/contracts/canonical.ts';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { createDmxHostImageAdapter, resolveDmxWorkflowBackground } from '../src/modules/provider/dmxHostImageAdapter.ts';
import { dmxapiProfileForBinding } from '../src/modules/provider/profiles.ts';
import { codeRoot } from './reskin-test-lib.mjs';

const KEY = 'sk-test';
const PNG = encodeStrictRgbaPng({ width: 4, height: 4, alphaMode: 'straight', rgba: new Uint8Array(64).fill(255) });
const B64 = Buffer.from(PNG).toString('base64');
const DATA_URL = `data:image/png;base64,${B64}`;
const sha = (value) => `sha256-${crypto.createHash('sha256').update(value).digest('hex')}`;

// The answers, as the pages show them.
const answers = {
  b64: () => ({ created: 1, data: [{ b64_json: B64 }] }),
  url: () => ({ created: 1, data: [{ url: 'https://files.test/out.png' }] }),
  // Tencent's storage is answered with http:// addresses.
  httpUrl: () => ({ created: 1, data: [{ url: 'http://files.test/out.png?sign=a%2Fb' }] }),
  message: () => ({ output: [{ type: 'message', content: [{ type: 'image', text: 'https://files.test/out.png?Expires=1' }] }] }),
  // A thinking model may return the drafts it thought with; only the final picture counts.
  gemini: () => ({ candidates: [{ content: { parts: [{ thought: true, inlineData: { mimeType: 'image/png', data: 'AAAA' } }, { text: '好了' }, { inlineData: { mimeType: 'image/png', data: B64 } }] } }] }),
  qwenLegacy: () => ({ extra: { output: { results: [{ url: 'https://files.test/out.png' }] } } }),
  chat: () => ({ choices: [{ message: { images: [{ image_url: { url: 'https://files.test/out.png' } }] } }] }),
};

/** Sends one request the way the Host does and returns what the fake DMXAPI received. */
async function send(model, operation, { size = '1536x1024', references = operation === 'image-edit' ? 4 : 0, answer = 'url', prompt = 'redraw it', baseUrl = 'https://www.dmxapi.cn/v1', profileId = 'dmxapi' } = {}) {
  const binding = resolveDmxImageBinding(model, operation);
  assert.ok(binding, `${model} has no ${operation} binding`);
  const endpoint = buildCallableEndpoint(baseUrl, binding.path.replace('{model}', model), profileId);
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (init.method === 'GET') { calls.push({ download: String(url) }); return new Response(PNG, { headers: { 'content-type': 'image/png' } }); }
    const headers = new Headers(init.headers);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ url: String(url), headers, body });
    return new Response(JSON.stringify(answers[answer]()), { headers: { 'content-type': 'application/json; charset=utf-8' } });
  };
  const adapter = createDmxHostImageAdapter({ binding, profile: dmxapiProfileForBinding(binding, { providerId: 'p', endpoint }), providerProfileId: profileId, credential: KEY, fetchImpl, resolveArtifact: () => ({ bytes: PNG, mediaType: 'image/png' }) });
  const background = resolveDmxWorkflowBackground(binding, 'solid');
  const result = await adapter.execute({ request: {
    schemaVersion: 'image-execution-request-1', requestId: 'r', draftId: 'd', source: 'provider', operation, prompt, promptHash: sha(prompt), size,
    ...(background ? { background } : {}), referenceArtifactRefs: Array.from({ length: references }, (_, index) => `workflow-ref:${index}`),
  } });
  assert.equal(result.mediaType, 'image/png');
  assert.ok(result.bytes.length > 0, `${model} returned no picture`);
  assert.equal(calls.filter((call) => call.url).length, 1, 'exactly one paid request');
  return { ...calls.find((call) => call.url), downloads: calls.filter((call) => call.download).map((call) => call.download) };
}
const auth = { bearer: `Bearer ${KEY}`, raw: KEY };
const form = (body) => { assert.ok(body instanceof FormData, 'a multipart body'); return { images: body.getAll('image').length, fields: Object.fromEntries([...body.entries()].filter(([name]) => name !== 'image')) }; };
const four = Array(4).fill(DATA_URL);

async function expectJson(model, operation, options, { path: pathname, authorization, body }) {
  const request = await send(model, operation, options);
  assert.equal(request.url, `https://www.dmxapi.cn${pathname}`, model);
  assert.equal(request.headers.get('content-type'), 'application/json', model);
  assert.equal(request.headers.get('authorization'), authorization ?? null, model);
  assert.deepEqual(request.body, body, `${model} ${operation}`);
  return request;
}
async function expectForm(model, options, { path: pathname, authorization, images = 4, fields }) {
  const request = await send(model, 'image-edit', options);
  assert.equal(request.url, `https://www.dmxapi.cn${pathname}`, model);
  assert.equal(request.headers.get('authorization'), authorization, model);
  assert.equal(request.headers.has('content-type'), false, 'the boundary is added when the form is sent');
  assert.deepEqual(form(request.body), { images, fields }, model);
}

const GPT_2 = [
  'gpt-image-2', 'gpt-image-2-ssvip', 'gpt-image-2-03',
  'gpt-image-2.5-sunburst', 'gpt-image-2.5-sunburst-cdx', 'gpt-image-2.5-sunburst-ssvip',
  'gpt-image-2.5-flare', 'gpt-image-2.5-flare-cdx', 'gpt-image-2.5-flare-ssvip',
  'gpt-image-2.6-sunburst', 'gpt-image-2.6-sunburst-ssvip', 'gpt-image-2.6-sunburst-cdx',
  'gpt-image-2.6-flare', 'gpt-image-2.6-flare-ssvip', 'gpt-image-2.6-flare-cdx',
];
const SEEDREAM_4 = ['doubao-seedream-4-5-251128', 'doubao-seedream-4-0-250828', 'doubao-seedream-4-0-20260415'];
const GEMINI = [
  'gemini-nano-banana-3', 'gemini-nano-banana-3-ssvip',
  'gemini-nano-banana-2.1', 'gemini-nano-banana-2.1-ssvip',
  'gemini-3.1-flash-image', 'gemini-3.1-flash-image-ssvip',
  'gemini-3.1-flash-lite-image', 'gemini-3.1-flash-lite-image-ssvip',
  'gemini-3-pro-image', 'gemini-3-pro-image-ssvip',
  'gemini-2.5-flash-image',
];
const WAND = ['wand-vega-image-lite', 'wand-vega-image-flash', 'wand-vega-image-pro', 'wand-vega-image-1.5-pro'];
const MINIMAX = ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'];
const QWEN_21 = ['qwen-image-2.1-pro', 'qwen-image-2.1-turbo'];
const MAI = ['MAI-Image-2.7', 'MAI-Image-2.7-Flash'];

/** The models one-click reskin can use. */
const RESKIN = [
  'gpt-image-1.5', ...GPT_2, ...GEMINI, 'doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-5.0-lite', ...SEEDREAM_4,
  ...MINIMAX, 'wan2.7-image', 'wan2.7-image-pro', 'hy-image-v3.5-preview', ...WAND, ...QWEN_21, 'agnes-image-2.5-flash',
];

const dashscope = (model, references, prompt, parameters) => ({ model, input: { messages: [{ role: 'user', content: [...references.map((image) => ({ image })), { text: prompt }] }] }, parameters });

const tests = {
  'gpt-image: Images API, one image field per reference, opaque background': async () => {
    const fields = { prompt: 'redraw it', n: '1', size: '1536x1024', quality: 'auto', output_format: 'png', background: 'opaque' };
    for (const model of GPT_2) {
      await expectForm(model, { answer: 'b64' }, { path: '/v1/images/edits', authorization: auth.bearer, fields: { model, ...fields } });
      await expectJson(model, 'text-to-image', { answer: 'b64' }, { path: '/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', n: 1, size: '1536x1024', quality: 'auto', output_format: 'png', background: 'opaque' } });
    }
    await expectForm('gpt-image-1.5', { answer: 'b64' }, { path: '/v1/images/edits', authorization: auth.raw, fields: { model: 'gpt-image-1.5', ...fields } });
  },
  'MAI-Image: its own /mai/v1 address; editing takes no size': async () => {
    for (const model of MAI) {
      await expectForm(model, { size: '1024x1024', answer: 'b64' }, { path: '/mai/v1/images/edits', authorization: auth.bearer, fields: { model, prompt: 'redraw it' } });
      await expectJson(model, 'text-to-image', { answer: 'b64' }, { path: '/mai/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', width: 1536, height: 1024 } });
      await assert.rejects(send(model, 'image-edit', { answer: 'b64' }), { code: 'provider-request-size-unsupported' });
    }
  },
  'Gemini: native format, aspect ratio for every size, drafts skipped': async () => {
    for (const model of GEMINI) {
      const request = await send(model, 'image-edit', { answer: 'gemini' });
      assert.equal(request.url, `https://www.dmxapi.cn/v1beta/models/${model}:generateContent`);
      assert.equal(request.headers.get('x-goog-api-key'), KEY);
      assert.equal(request.headers.has('authorization'), false);
      const image = { inlineData: { mimeType: 'image/png', data: B64 } };
      const imageConfig = model === 'gemini-2.5-flash-image'
        ? { aspectRatio: '3:2' }
        : {
            aspectRatio: '3:2',
            imageSize: model.startsWith('gemini-3.1-flash-lite-image') ? '1K' : '2K',
            ...(model.startsWith('gemini-nano-banana-3') ? { background: 'OPAQUE', imageOutputOptions: { mimeType: 'image/png' } } : {}),
          };
      assert.deepEqual(request.body, { contents: [{ role: 'user', parts: [image, image, image, image, { text: 'redraw it' }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig } }, model);
    }
  },
  'Gemini official API omits Vertex-only imageConfig fields on bare, /v1beta, and proxy URLs': async () => {
    const image = { inlineData: { mimeType: 'image/png', data: B64 } };
    for (const model of ['gemini-nano-banana-3', 'gemini-nano-banana-2.1', 'gemini-3-pro-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image']) {
      for (const baseUrl of ['https://generativelanguage.googleapis.com', 'https://generativelanguage.googleapis.com/v1beta', 'https://gemini-proxy.example.com']) {
        const request = await send(model, 'image-edit', { answer: 'gemini', baseUrl, profileId: 'gemini' });
        const expectedHost = new URL(baseUrl).origin;
        assert.equal(request.url, `${expectedHost}/v1beta/models/${model}:generateContent`);
        assert.equal(request.headers.get('x-goog-api-key'), KEY);
        assert.equal(request.headers.has('authorization'), false);
        const expectedImageConfig = model === 'gemini-2.5-flash-image'
          ? { aspectRatio: '3:2' }
          : { aspectRatio: '3:2', imageSize: model.startsWith('gemini-3.1-flash-lite-image') ? '1K' : '2K' };
        assert.deepEqual(request.body, {
          contents: [{ role: 'user', parts: [image, image, image, image, { text: 'redraw it' }] }],
          generationConfig: { responseModalities: ['IMAGE'], imageConfig: expectedImageConfig },
        }, `${model} @ ${baseUrl}`);
        assert.equal(Object.hasOwn(request.body.generationConfig.imageConfig, 'background'), false, `${model} must omit background on official Gemini API`);
        assert.equal(Object.hasOwn(request.body.generationConfig.imageConfig, 'imageOutputOptions'), false, `${model} must omit imageOutputOptions on official Gemini API`);
      }
    }
  },
  'Gemini RPC errors and empty safety candidates report specific safe codes': async () => {
    const binding = resolveDmxImageBinding('gemini-nano-banana-3', 'image-edit');
    const endpoint = buildCallableEndpoint('https://generativelanguage.googleapis.com', binding.path.replace('{model}', 'gemini-nano-banana-3'), 'gemini');
    const runWithResponse = (status, payload) => {
      const adapter = createDmxHostImageAdapter({
        binding,
        profile: dmxapiProfileForBinding(binding, { providerId: 'gemini-api', endpoint }),
        providerProfileId: 'gemini',
        credential: KEY,
        resolveArtifact: () => ({ bytes: PNG, mediaType: 'image/png' }),
        fetchImpl: async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }),
      });
      return adapter.execute({ request: { schemaVersion: 'image-execution-request-1', requestId: 'r', draftId: 'd', source: 'provider', operation: 'image-edit', prompt: 'redraw it', promptHash: sha('redraw it'), size: '1024x1024', background: 'opaque', referenceArtifactRefs: ['workflow-ref:0'] } });
    };
    await assert.rejects(
      runWithResponse(400, { error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } }),
      { code: 'provider-http-400-api-key-invalid' },
    );
    await assert.rejects(
      runWithResponse(400, { error: { code: 400, message: 'User location is not supported.', status: 'FAILED_PRECONDITION' } }),
      { code: 'provider-http-400-failed-precondition' },
    );
    await assert.rejects(
      runWithResponse(400, { error: { code: 400, message: 'Invalid JSON payload.', status: 'INVALID_ARGUMENT' } }),
      { code: 'provider-http-400-invalid-argument' },
    );
    await assert.rejects(
      runWithResponse(200, { candidates: [{ finishReason: 'IMAGE_SAFETY' }] }),
      { code: 'provider-result-empty' },
    );
  },
  'Seedream 5.5: /api/v3 address': async () => {
    const model = 'doubao-seedream-5-5-261028';
    const body = { model, prompt: 'redraw it', size: '1536x1024', output_format: 'png', background: 'opaque', response_format: 'b64_json', watermark: false };
    for (const baseUrl of ['https://www.dmxapi.cn/v1', 'https://www.dmxapi.cn', 'https://www.dmxapi.cn/v1/']) {
      await expectJson(model, 'image-edit', { answer: 'b64', baseUrl }, { path: '/api/v3/images/generations', authorization: auth.raw, body: { ...body, image: four } });
    }
    await expectJson(model, 'text-to-image', { answer: 'b64' }, { path: '/api/v3/images/generations', authorization: auth.raw, body });
  },
  'Seedream 5.0: Responses address, answered like the Images API': async () => {
    const body = (model, extra = {}) => ({ model, input: 'redraw it', size: '1536x1024', output_format: 'png', response_format: 'b64_json', watermark: false, stream: false, ...extra, image: four });
    await expectJson('doubao-seedream-5-0-pro-260628', 'image-edit', { answer: 'b64' }, { path: '/v1/responses', authorization: auth.raw, body: body('doubao-seedream-5-0-pro-260628') });
    await expectJson('doubao-seedream-5-0-flash-260915', 'image-edit', { answer: 'b64' }, { path: '/v1/responses', authorization: auth.raw, body: body('doubao-seedream-5-0-flash-260915', { background: 'opaque' }) });
    await expectJson('doubao-seedream-5.0-lite', 'image-edit', { answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: { ...body('doubao-seedream-5.0-lite'), size: '2496x1664', sequential_image_generation: 'disabled' } });
  },
  'Seedream 4: only the documented fields': async () => {
    for (const model of SEEDREAM_4) {
      const size = model.includes('-4-5-') ? '2496x1664' : '1248x832';
      await expectJson(model, 'image-edit', { answer: 'b64' }, { path: '/v1/images/generations', authorization: auth.raw, body: { model, prompt: 'redraw it', size, response_format: 'b64_json', watermark: false, stream: false, image: four } });
    }
  },
  'MiniMax: JSON edits with an images list': async () => {
    const shared = { prompt: 'redraw it', n: 1, size: '1536x1024', output_format: 'png', response_format: 'b64_json', aigc_watermark: false };
    for (const model of MINIMAX) {
      await expectJson(model, 'image-edit', { answer: 'b64' }, { path: '/v1/images/edits', authorization: auth.raw, body: { model, ...shared, images: four.map((image_url) => ({ image_url })) } });
      await expectJson(model, 'text-to-image', { answer: 'b64' }, { path: '/v1/images/generations', authorization: auth.raw, body: { model, ...shared, disable_prompt_enhanced: true } });
    }
  },
  'Hunyuan: references as a list, kept at full detail, http answer fetched over https': async () => {
    const model = 'hy-image-v3.5-preview';
    const request = await expectJson(model, 'image-edit', { answer: 'httpUrl' }, { path: '/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', size: '1536x1024', use_search_tool: { value: false }, images: four, resize_max_pixels: 4194304 } });
    assert.deepEqual(request.downloads, ['https://files.test/out.png?sign=a%2Fb']);
    await expectJson(model, 'text-to-image', {}, { path: '/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', size: '1536x1024', use_search_tool: { value: false } } });
  },
  'WAND: references as input_image pieces': async () => {
    for (const model of WAND) {
      await expectJson(model, 'image-edit', { answer: 'httpUrl' }, { path: '/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', size: '1536x1024', input: [{ content: four.map((image_url) => ({ type: 'input_image', image_url })) }] } });
      await expectJson(model, 'text-to-image', {}, { path: '/v1/images/generations', authorization: auth.bearer, body: { model, prompt: 'redraw it', size: '1536x1024' } });
    }
  },
  'Qwen 2.1: JSON edits; a single picture is sent as a string': async () => {
    for (const model of QWEN_21) {
      const body = { model, prompt: 'redraw it', n: 1, size: '1536x1024', prompt_extend: false, watermark: false };
      await expectJson(model, 'image-edit', {}, { path: '/v1/images/edits', authorization: auth.raw, body: { ...body, image: four } });
      await expectJson(model, 'image-edit', { references: 1 }, { path: '/v1/images/edits', authorization: auth.raw, body: { ...body, image: DATA_URL } });
      await expectJson(model, 'text-to-image', {}, { path: '/v1/images/generations', authorization: auth.raw, body });
    }
  },
  'Agnes: references inside extra_body': async () => {
    await expectJson('agnes-image-2.5-flash', 'image-edit', {}, { path: '/v1/images/generations', authorization: auth.raw, body: { model: 'agnes-image-2.5-flash', prompt: 'redraw it', size: '2K', ratio: '3:2', extra_body: { image: four } } });
    await expectJson('agnes-image-2.5-flash', 'text-to-image', {}, { path: '/v1/images/generations', authorization: auth.raw, body: { model: 'agnes-image-2.5-flash', prompt: 'redraw it', size: '2K', ratio: '3:2' } });
    await expectJson('agnes-image-2.1-flash', 'image-edit', { references: 1, answer: 'b64' }, { path: '/v1/images/generations', authorization: auth.raw, body: { model: 'agnes-image-2.1-flash', prompt: 'redraw it', size: '2K', ratio: '3:2', extra_body: { response_format: 'b64_json', image: [DATA_URL] } } });
  },
  'Wan: DashScope messages; the prompt is not rewritten': async () => {
    for (const model of ['wan2.7-image', 'wan2.7-image-pro']) {
      await expectJson(model, 'image-edit', { answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope(model, four, 'redraw it', { n: 1, size: '1536*1024', watermark: false, stream: false }) });
    }
    await expectJson('wan2.6-image', 'image-edit', { answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope('wan2.6-image', four, 'redraw it', { n: 1, size: '1536*1024', watermark: false, stream: false, prompt_extend: false }) });
    // wan2.6-t2i accepts 1280*1280 to 1440*1440 pixels.
    for (const [size, sent] of [['1024x1024', '1280*1280'], ['1536x1024', '1584*1056'], ['1024x1536', '1056*1584']]) {
      await expectJson('wan2.6-t2i', 'text-to-image', { size, answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope('wan2.6-t2i', [], 'redraw it', { n: 1, size: sent, watermark: false, stream: false, prompt_extend: false }) });
    }
  },
  'Qwen on the Responses address: parameters where each page puts them, sizes it accepts': async () => {
    const parameters = (size) => ({ n: 1, size, prompt_extend: false, watermark: false });
    for (const model of ['qwen-image-edit-plus-20260226', 'qwen-image-edit-max-2026-01-16']) {
      await expectJson(model, 'image-edit', { references: 3, answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope(model, four.slice(1), 'redraw it', parameters('1536*1024')) });
    }
    for (const model of ['qwen-image-2.0', 'qwen-image-2.0-pro']) {
      const request = await send(model, 'image-edit', { references: 3, answer: 'message' });
      assert.deepEqual(request.body.input.parameters, parameters('1536*1024'), model);
      assert.equal(Object.hasOwn(request.body, 'parameters'), false);
    }
    for (const [size, sent] of [['1024x1024', '1328*1328'], ['1536x1024', '1472*1104'], ['1024x1536', '1104*1472']]) {
      for (const model of ['qwen-image-max', 'qwen-image-plus-2026-01-09']) await expectJson(model, 'text-to-image', { size, answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope(model, [], 'redraw it', parameters(sent)) });
      const legacy = await send('qwen-image', 'text-to-image', { size, answer: 'qwenLegacy' });
      assert.equal(legacy.body.size, sent);
    }
    for (const model of ['qwen-image-3.0', 'qwen-image-3.0-pro']) {
      await expectJson(model, 'image-edit', { references: 3, answer: 'message' }, { path: '/v1/responses', authorization: auth.raw, body: dashscope(model, four.slice(1), 'redraw it', parameters('1536*1024')) });
    }
  },
  'a prompt the model would cut off is refused before anything is sent': async () => {
    await assert.rejects(send('qwen-image-2.0', 'image-edit', { references: 1, prompt: 'x'.repeat(801), answer: 'message' }), { code: 'provider-request-prompt-too-long' });
    await send('qwen-image-2.0', 'image-edit', { references: 1, prompt: 'x'.repeat(800), answer: 'message' });
    await assert.rejects(send('wan2.7-image', 'image-edit', { prompt: 'x'.repeat(5001), answer: 'message' }), { code: 'provider-request-prompt-too-long' });
  },
  'one-click reskin offers exactly the models that can do it, and says why for the others': async () => {
    const usable = DMX_IMAGE_EXACT_MODELS.map((model) => model.exactRemoteModelId).filter((id) => reskinModelIssue(id) === null);
    assert.deepEqual([...usable].sort(), [...RESKIN].sort());
    assert.match(reskinModelIssue('qwen-image-3.0-pro'), /3 张参考图/u);
    assert.match(reskinModelIssue('qwen-image-edit-plus-20260226'), /参考图|800/u);
    assert.match(reskinModelIssue('wan2.6-image'), /2000/u);
    assert.match(reskinModelIssue('MAI-Image-2.7'), /尺寸/u);
    assert.match(reskinModelIssue('z-image-turbo'), /文字生图/u);
    assert.match(reskinModelIssue('recraft-v4.1-pro-vector'), /矢量/u);
    assert.match(reskinModelIssue('some-model-nobody-knows'), /没有适配/u);
    // Every reskin canvas goes through on every usable model.
    const answerOf = (model) => GEMINI.includes(model) ? 'gemini' : model.startsWith('wan2') || model === 'doubao-seedream-5.0-lite' ? 'message' : 'b64';
    for (const model of RESKIN) for (const size of ['1536x1024', '1024x1536', '1024x1024']) await send(model, 'image-edit', { size, prompt: 'x'.repeat(4000), answer: answerOf(model) });
  },
  'the settings page can enable every adapted model': async () => {
    const { build } = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', 'esbuild', 'lib', 'main.js')).href);
    const bundle = await build({
      stdin: { contents: "export { imageOperationForModel, requiresProtocolReviewForOperation } from './defaults'; export { findModelCapabilityProfile } from './modelCapabilityRegistry'; export { DEFAULT_MODEL_ADAPTER_SUPPORT_REGISTRY as adapters } from './modelAdapterSupportRegistry'; export { buildCallableEndpoint } from './providerEndpoint'; export { createSanitizedExport } from './apiSettingsImportExport';", resolveDir: path.join(codeRoot, 'src', 'domain', 'api-settings'), loader: 'ts' },
      bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'silent',
    });
    const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
    for (const { exactRemoteModelId: model } of DMX_IMAGE_EXACT_MODELS) {
      const profile = api.findModelCapabilityProfile(model);
      assert.equal(profile?.category, 'image', model);
      for (const [tag, operation] of [['text_to_image', 'text-to-image'], ['image_edit', 'image-edit']]) {
        const binding = resolveDmxImageBinding(model, operation);
        if (!binding || !profile.functionTags.includes(tag)) continue;
        const record = api.imageOperationForModel(tag, { remoteModelId: model });
        assert.equal(api.requiresProtocolReviewForOperation(record), false, `${model} ${tag} still needs a protocol review`);
        assert.equal(record.profileId, binding.apiOperationProfileId, `${model} ${tag}`);
        assert.equal(api.buildCallableEndpoint('https://www.dmxapi.cn/v1', record.path, 'dmxapi'), `https://www.dmxapi.cn${binding.path.replace('{model}', model)}`, `${model} ${tag}`);
      }
      // A model is saved with its first purpose; that one must be enabled.
      const tag = profile.functionTags[0];
      if (!tag) continue;
      const operation = api.imageOperationForModel(tag, { remoteModelId: model });
      if (DMX_IMAGE_BINDINGS.some((binding) => binding.exactRemoteModelId === model && binding.productOperation)) assert.ok(api.adapters.find({ category: 'image', operationTag: tag, operation }), `${model} cannot be enabled`);
    }
  },
  'the manifest revision follows its contents': async () => {
    assert.equal(DMX_IMAGE_MANIFEST_REVISION, sha(canonicalJson(DMX_IMAGE_BINDINGS)), 'set DMX_IMAGE_MANIFEST_REVISION to the actual value');
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log(`PASS ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n  ${error.message}`); }
}
if (failed) process.exit(1);
console.log('all tests passed');
