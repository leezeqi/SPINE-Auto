#!/usr/bin/env node
// 画质: what every reskin model can be asked for, and that exactly that is sent. Nothing leaves this machine.
import assert from 'node:assert/strict';
import { DMX_IMAGE_EXACT_MODELS, reskinModelIssue, resolveDmxImageBinding } from '../src/domain/api-settings/dmxImageBindingManifest.ts';
import { IMAGE_RESOLUTIONS, imageDetailOptions, imagePixels, nearestImageDetail } from '../src/domain/api-settings/imageDetail.ts';
import { buildCallableEndpoint } from '../src/domain/api-settings/providerEndpoint.ts';
import { encodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { createDmxHostImageAdapter } from '../src/modules/provider/dmxHostImageAdapter.ts';
import { dmxapiProfileForBinding } from '../src/modules/provider/profiles.ts';
import { runTests } from './reskin-test-lib.mjs';

const PNG = encodeStrictRgbaPng({ width: 4, height: 4, alphaMode: 'straight', rgba: new Uint8Array(64).fill(255) });
const RESKIN = DMX_IMAGE_EXACT_MODELS.map((model) => model.exactRemoteModelId).filter((id) => reskinModelIssue(id) === null);
const SHAPES = ['1536x1024', '1024x1536', '1024x1024'];

/** The body of the one request the Host's adapter sends. */
async function sent(model, size, detail) {
  const binding = resolveDmxImageBinding(model, 'image-edit');
  let body = null;
  const adapter = createDmxHostImageAdapter({
    binding, profile: dmxapiProfileForBinding(binding, { providerId: 'p', endpoint: buildCallableEndpoint('https://www.dmxapi.cn/v1', binding.path.replace('{model}', model), 'dmxapi') }), credential: 'sk-test',
    resolveArtifact: () => ({ bytes: PNG, mediaType: 'image/png' }), ...(detail ? { detail } : {}),
    fetchImpl: async (_url, init) => {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : Object.fromEntries([...init.body.entries()].filter(([name]) => name !== 'image'));
      throw Object.assign(new Error('stop'), { code: 'provider-stop' });
    },
  });
  await adapter.execute({ request: { schemaVersion: 'image-execution-request-1', requestId: 'r', draftId: 'd', source: 'provider', operation: 'image-edit', prompt: 'x', promptHash: 'h', size, referenceArtifactRefs: ['workflow-ref:0'] } })
    .catch((error) => { if (error.code !== 'provider-stop') throw error; });
  return body;
}
/** Whatever field says how large the picture is. */
const sizeSent = (body) => body.size ?? body.parameters?.size ?? body.generationConfig?.imageConfig?.imageSize ?? '';
const pixelsOf = (model, resolution) => SHAPES.map((shape) => imagePixels(model, shape, resolution).split('x').map(Number).reduce((a, b) => a * b, 1));

await runTests({
  everyReskinModelHasResolutions() {
    for (const model of RESKIN) assert.ok(imageDetailOptions(model).resolutions.length > 0, model);
    assert.deepEqual(imageDetailOptions('qwen-image-max'), { resolutions: [], qualities: [] });
  },
  picturesStayWithinWhatCanBeReceived() {
    for (const model of RESKIN) for (const resolution of imageDetailOptions(model).resolutions) for (const shape of SHAPES) {
      const [width, height] = imagePixels(model, shape, resolution).split('x').map(Number), [w, h] = shape.split('x').map(Number);
      assert.ok(width * height <= 16_000_000, `${model} ${resolution}: ${width}x${height}`);
      assert.ok(Math.abs(width / height / (w / h) - 1) <= 0.02, `${model} ${resolution} ${shape}: cut as it was laid out`);
    }
  },
  gptImageSizesFollowItsRules() {
    for (const model of RESKIN.filter((id) => id.startsWith('gpt-image-2'))) for (const resolution of IMAGE_RESOLUTIONS) for (const shape of SHAPES) {
      const [width, height] = imagePixels(model, shape, resolution).split('x').map(Number);
      assert.equal(width % 16, 0); assert.equal(height % 16, 0);
      assert.ok(Math.max(width, height) <= 3840 && width * height >= 655_360 && width * height <= 8_294_400, `${width}x${height}`);
    }
  },
  limitsOfTheOtherPages() {
    const within = (models, low, high) => { for (const model of models) for (const resolution of imageDetailOptions(model).resolutions) for (const count of pixelsOf(model, resolution)) assert.ok(count >= low && count <= high, `${model} ${resolution}: ${count}`); };
    within(['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915'], 921_600, 4_624_220);
    within(['doubao-seedream-5.0-lite', 'doubao-seedream-4-5-251128'], 3_686_400, 16_777_216);
    within(['doubao-seedream-4-0-250828', 'doubao-seedream-4-0-20260415'], 921_600, 16_777_216);
    within(['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed'], 655_360, 20_000_000);
    within(['wan2.7-image', 'wan2.7-image-pro', 'qwen-image-2.1-pro', 'qwen-image-2.1-turbo'], 768 * 768, 2048 * 2048);
  },
  async whatIsChosenIsSent() {
    for (const model of RESKIN) for (const resolution of imageDetailOptions(model).resolutions) for (const shape of SHAPES) {
      const body = await sent(model, shape, { resolution, quality: 'auto' });
      if (model === 'gemini-2.5-flash-image') assert.equal(body.generationConfig.imageConfig.imageSize, undefined);
      else if (model.startsWith('gemini-') || model.startsWith('agnes-')) assert.equal(sizeSent(body), resolution, `${model} ${shape}`);
      else assert.equal(String(sizeSent(body)).replace('*', 'x'), imagePixels(model, shape, resolution), `${model} ${shape}`);
    }
  },
  async qualityIsSentWhereTheModelHasIt() {
    for (const model of RESKIN) for (const quality of imageDetailOptions(model).qualities) assert.equal((await sent(model, '1536x1024', { quality })).quality, quality, model);
    for (const model of RESKIN.filter((id) => !id.startsWith('gpt-'))) assert.equal(Object.hasOwn(await sent(model, '1536x1024', { resolution: imageDetailOptions(model).resolutions[0], quality: 'auto' }), 'quality'), false, model);
    assert.deepEqual(imageDetailOptions('gpt-image-2').qualities, ['auto', 'low', 'medium', 'high']);
    assert.deepEqual(imageDetailOptions('gpt-image-2-03').qualities, ['auto', 'low', 'medium', 'high']);
    assert.deepEqual(imageDetailOptions('gpt-image-2-03').resolutions, ['1K', '2K', '4K']);
    assert.deepEqual(imageDetailOptions('gemini-3.1-flash-lite-image-ssvip').resolutions, ['1K']);
    assert.deepEqual(imageDetailOptions('gemini-nano-banana-3').resolutions, ['1K', '2K']);
    assert.equal(imagePixels('gemini-nano-banana-3', '1536x1024', '1K'), '1248x832');
    assert.equal(imagePixels('gemini-nano-banana-3', '1536x1024', '2K'), '2496x1664');
    assert.deepEqual(imageDetailOptions('gpt-image-2.6-sunburst').qualities, ['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
  },
  async withoutAChoiceTheRequestIsAsBefore() {
    assert.equal((await sent('gpt-image-2.6-sunburst', '1536x1024')).size, '1536x1024');
    assert.equal((await sent('gpt-image-2.6-sunburst', '1536x1024')).quality, 'auto');
    assert.equal((await sent('doubao-seedream-4-0-250828', '1536x1024')).size, '1248x832');
    assert.equal((await sent('gemini-3-pro-image', '1536x1024')).generationConfig.imageConfig.imageSize, '2K');
  },
  async whatTheModelCannotDoIsNotSent() {
    for (const detail of [{ resolution: '4K', quality: 'auto' }, { quality: 'high' }]) await assert.rejects(sent('wan2.7-image', '1536x1024', detail), { code: 'provider-request-detail-unsupported' });
    await assert.rejects(sent('gpt-image-2', '1536x1024', { quality: 'max' }), { code: 'provider-request-detail-unsupported' });
  },
  theLastChoiceFollowsToAnotherModel() {
    const at = (model, wanted) => nearestImageDetail(imageDetailOptions(model), wanted);
    assert.deepEqual(at('gpt-image-2', { resolution: '4K', quality: 'max' }), { resolution: '4K', quality: 'auto' });
    assert.deepEqual(at('wan2.7-image', { resolution: '4K', quality: 'high' }), { resolution: '2K', quality: 'auto' });
    assert.deepEqual(at('doubao-seedream-5.0-lite', { resolution: '1K', quality: 'auto' }), { resolution: '2K', quality: 'auto' });
    // A Host from before: nothing can be chosen, nothing is asked for.
    assert.deepEqual(nearestImageDetail({}, { resolution: '2K', quality: 'high' }), { quality: 'auto' });
  },
});
