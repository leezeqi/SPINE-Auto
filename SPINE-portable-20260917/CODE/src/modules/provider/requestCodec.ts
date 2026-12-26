import { imageDetailOptions, imagePixels } from '../../domain/api-settings/imageDetail.ts';
import type { GenerationRequestEvidence, ProviderOperationProfile } from './contracts.ts';
import type { DmxImageBinding, DmxRequestCodecId } from './dmxImageContract.ts';

export type ProviderArtifactResolver = (artifactRef: string) => { bytes: Uint8Array; mediaType: string };
export type DmxRequestCodecOptions = { endpoint?: string; providerProfileId?: string };
export type EncodedDmxImageRequest = { body: string | FormData; contentType: 'application/json' | 'multipart/form-data'; accept: 'application/json' | 'text/event-stream' };
export type DmxRequestCodec = (binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver, options?: DmxRequestCodecOptions) => EncodedDmxImageRequest;

const REQUEST_CODECS: Readonly<Record<DmxRequestCodecId, DmxRequestCodec>> = Object.freeze({
  'openai-images-json': encodeOpenAiImagesJson,
  'openai-images-multipart': encodeOpenAiImagesMultipart,
  'responses-image': encodeResponsesImage,
  'gemini-generate-content': encodeGeminiGenerateContent,
  'qwen3-responses': encodeQwen3Responses,
  'chat-image': encodeChatImage,
});

export function hasDmxRequestCodec(codecId: string): codecId is DmxRequestCodecId { return Object.hasOwn(REQUEST_CODECS, codecId); }

export function encodeDmxImageRequest(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver, options?: DmxRequestCodecOptions): EncodedDmxImageRequest {
  const codec = REQUEST_CODECS[binding.requestCodecId];
  if (!codec) throw new ProviderRequestCodecError('request codec is not registered', 'provider-request-codec-unavailable');
  assertBindingEvidence(binding, evidence);
  return codec(binding, evidence, resolveArtifact, options);
}

export function encodeDmxTextRequest(profile: ProviderOperationProfile, evidence: GenerationRequestEvidence) {
  assertLegacyProfile(profile, evidence, 'text-to-image', 'dmxapi-images-json-v1');
  if (evidence.references.length || evidence.mask) throw new ProviderRequestCodecError('text request cannot contain image or mask', 'provider-text-request-fields-invalid');
  return { model: profile.remoteModelId, prompt: evidence.sentPrompt, n: 1 as const, size: evidence.technicalParameters.size, quality: evidence.technicalParameters.quality, output_format: 'png' as const };
}

export function encodeDmxEditRequest(profile: ProviderOperationProfile, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver) {
  assertLegacyProfile(profile, evidence, 'image-edit', 'dmxapi-images-multipart-v1');
  return multipartBody(profile.remoteModelId, evidence, resolveArtifact, profile.limits.maxReferenceCount, profile.limits.supportedInputFormats);
}

function encodeOpenAiImagesJson(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver): EncodedDmxImageRequest {
  const references = referenceDataUrls(binding, evidence, resolveArtifact);
  let body: Record<string, unknown>;
  const model = binding.exactRemoteModelId; const prompt = evidence.sentPrompt; const size = pixelSize(binding, evidence);
  if (model.startsWith('agnes-image-')) {
    // 2.1 asks for base64 inside extra_body; 2.5 documents no such field and answers with a URL.
    const extra: Record<string, unknown> = { ...(model === 'agnes-image-2.1-flash' ? { response_format: 'b64_json' } : {}), ...(references.length ? { image: references } : {}) };
    body = { model, prompt, size: sizeTier(evidence), ratio: aspectRatio(evidence.technicalParameters.size), ...(Object.keys(extra).length ? { extra_body: extra } : {}) };
  } else if (model === 'doubao-seedream-5-5-261028') {
    body = { model, prompt, size, output_format: 'png', background: evidence.technicalParameters.background ?? 'opaque', response_format: 'b64_json', watermark: false };
    if (references.length) body.image = references.length === 1 ? references[0] : references;
  } else if (model.startsWith('MAI-Image-')) {
    const [width, height] = size.split('x').map(Number);
    body = { model, prompt, width, height };
  } else if (model.startsWith('MiniMax-')) {
    // Editing always enhances the prompt; only text-to-image can turn it off.
    body = { model, prompt, n: 1, size, output_format: 'png', response_format: 'b64_json', aigc_watermark: false, ...(references.length ? { images: references.map((image_url) => ({ image_url })) } : { disable_prompt_enhanced: true }) };
  } else if (model === 'hy-image-v3.5-preview') {
    // References are shrunk to 1024×1024 pixels by default, which loses a parts sheet's detail.
    body = { model, prompt, size, use_search_tool: { value: false }, ...(references.length ? { images: references, resize_max_pixels: 2048 * 2048 } : {}) };
  } else if (model.startsWith('wand-vega-image-')) {
    body = { model, prompt, size, ...(references.length ? { input: [{ content: references.map((image_url) => ({ type: 'input_image', image_url })) }] } : {}) };
  } else if (model.startsWith('qwen-image-2.1-')) {
    body = { model, prompt, n: 1, size, prompt_extend: false, watermark: false };
    if (references.length) body.image = references.length === 1 ? references[0] : references;
  } else if (binding.exactRemoteModelId.startsWith('doubao-seedream-4-')) {
    body = { model: binding.exactRemoteModelId, prompt: evidence.sentPrompt, size: evidence.technicalParameters.resolution ? size : seedream4Size(binding.exactRemoteModelId, evidence.technicalParameters.size), response_format: 'b64_json', watermark: false, stream: false };
    if (references.length) body.image = references.length === 1 ? references[0] : references;
  } else if (binding.exactRemoteModelId === 'qwen-image') {
    body = { model: binding.exactRemoteModelId, prompt: evidence.sentPrompt, size: qwenTextSize(evidence.technicalParameters.size), n: 1, response_format: 'url' };
  } else if (binding.exactRemoteModelId === 'dall-e-3') {
    body = { model: binding.exactRemoteModelId, prompt: evidence.sentPrompt, n: 1, size: dallESize(evidence.technicalParameters.size), quality: evidence.technicalParameters.quality === 'high' ? 'hd' : 'standard', response_format: 'b64_json' };
  } else {
    body = { model: binding.exactRemoteModelId, prompt: evidence.sentPrompt, n: 1, size, quality: evidence.technicalParameters.quality, output_format: 'png' };
    if (binding.supportsAlpha === true && evidence.technicalParameters.background) body.background = evidence.technicalParameters.background;
  }
  return jsonRequest(body);
}

function encodeOpenAiImagesMultipart(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver): EncodedDmxImageRequest {
  if (binding.exactRemoteModelId === 'qwen-image-edit') return { body: qwenLegacyEditBody(binding, evidence, resolveArtifact), contentType: 'multipart/form-data', accept: 'application/json' };
  if (binding.exactRemoteModelId.startsWith('MAI-Image-')) return { body: maiEditBody(binding, evidence, resolveArtifact), contentType: 'multipart/form-data', accept: 'application/json' };
  return { body: multipartBody(binding.exactRemoteModelId, evidence, resolveArtifact, binding.maxReferenceCount, ['image/png', 'image/jpeg', 'image/webp'], binding.supportsAlpha === true ? evidence.technicalParameters.background : undefined, pixelSize(binding, evidence)), contentType: 'multipart/form-data', accept: 'application/json' };
}

function encodeResponsesImage(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver): EncodedDmxImageRequest {
  const references = referenceDataUrls(binding, evidence, resolveArtifact);
  if (binding.exactRemoteModelId.startsWith('doubao-seedream-5') || (binding.bindingId.startsWith('dmx-custom-') && binding.apiOperationProfileId === 'dmx.seedream.responses-image.v1')) {
    const body: Record<string, unknown> = { model: binding.exactRemoteModelId, input: evidence.sentPrompt, size: binding.exactRemoteModelId === 'doubao-seedream-5.0-lite' && !evidence.technicalParameters.resolution ? seedreamRecommendedSize(evidence.technicalParameters.size, '2K') : pixelSize(binding, evidence), output_format: 'png', response_format: 'b64_json', watermark: false, stream: false };
    if (references.length) body.image = references.length === 1 ? references[0] : references;
    if (binding.exactRemoteModelId === 'doubao-seedream-5-0-flash-260915') body.background = evidence.technicalParameters.background ?? 'opaque';
    if (binding.exactRemoteModelId === 'doubao-seedream-5.0-lite') body.sequential_image_generation = 'disabled';
    return jsonRequest(body);
  }
  if (binding.exactRemoteModelId.startsWith('wan') || (binding.bindingId.startsWith('dmx-custom-') && binding.apiOperationProfileId === 'dmx.wan.responses-image.v1')) {
    const size = binding.exactRemoteModelId === 'wan2.6-t2i' ? wan26TextSize(evidence.technicalParameters.size) : starSize(pixelSize(binding, evidence));
    // Only wan2.6 rewrites prompts; a rewritten layout prompt no longer says what the parts sheet needs.
    return jsonRequest({ model: binding.exactRemoteModelId, input: messageInput(references, evidence.sentPrompt), parameters: { n: 1, size, watermark: false, stream: false, ...(binding.exactRemoteModelId.startsWith('wan2.6-') ? { prompt_extend: false } : {}) } });
  }
  if (binding.exactRemoteModelId.startsWith('qwen-image')) {
    const size = binding.productOperation === 'text-to-image' && !binding.exactRemoteModelId.startsWith('qwen-image-2.0') ? qwenTextSize(evidence.technicalParameters.size) : starSize(evidence.technicalParameters.size);
    const parameters = { n: 1, size, prompt_extend: false, watermark: false }; const { messages } = messageInput(references, evidence.sentPrompt);
    // The 2.0 pages put parameters inside input, the other Qwen pages beside it.
    return jsonRequest(binding.exactRemoteModelId.startsWith('qwen-image-2.0') ? { model: binding.exactRemoteModelId, input: { messages, parameters } } : { model: binding.exactRemoteModelId, input: { messages }, parameters });
  }
  if (binding.exactRemoteModelId === 'z-image-turbo') return jsonRequest({ model: binding.exactRemoteModelId, input: messageInput([], evidence.sentPrompt), parameters: { size: starSize(evidence.technicalParameters.size), prompt_extend: false, watermark: false } });
  throw new ProviderRequestCodecError('responses request variant is unsupported', 'provider-request-variant-unsupported');
}

function usesOfficialGeminiDeveloperApi(options?: DmxRequestCodecOptions): boolean {
  if (options?.providerProfileId === 'gemini') return true;
  if (!options?.endpoint) return false;
  try {
    return new URL(options.endpoint).hostname.toLowerCase() === 'generativelanguage.googleapis.com';
  } catch {
    return false;
  }
}

function encodeGeminiGenerateContent(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver, options?: DmxRequestCodecOptions): EncodedDmxImageRequest {
  const parts: Array<Record<string, unknown>> = referencePayloads(binding, evidence, resolveArtifact).map((entry) => ({ inlineData: { mimeType: entry.mediaType, data: entry.base64 } }));
  parts.push({ text: evidence.sentPrompt });
  const generationConfig: Record<string, unknown> = { responseModalities: ['IMAGE'] };
  const isNanoBanana3 = binding.exactRemoteModelId.startsWith('gemini-nano-banana-3');
  const officialGemini = usesOfficialGeminiDeveloperApi(options);
  // 2.5 has no size tiers, and 3.1 Lite only 1K.
  // Official Gemini Developer API v1beta generateContent ImageConfig only accepts aspectRatio and imageSize
  // (background and imageOutputOptions are Vertex-only and return HTTP 400 INVALID_ARGUMENT on generativelanguage.googleapis.com),
  // whereas DMXAPI's Vertex-backed endpoint uses them for Nano Banana 3 PNG/alpha output.
  generationConfig.imageConfig = {
    aspectRatio: aspectRatio(evidence.technicalParameters.size),
    ...(binding.exactRemoteModelId.startsWith('gemini-2.5-') ? {} : { imageSize: binding.exactRemoteModelId.startsWith('gemini-3.1-flash-lite-image') ? '1K' : sizeTier(evidence) }),
    ...(!officialGemini && binding.supportsAlpha === true && evidence.technicalParameters.background ? { background: evidence.technicalParameters.background === 'transparent' ? 'TRANSPARENT' : 'OPAQUE' } : {}),
    ...(!officialGemini && isNanoBanana3 ? { imageOutputOptions: { mimeType: 'image/png' } } : {}),
  };
  return jsonRequest({ contents: [{ role: 'user', parts }], generationConfig });
}

function encodeQwen3Responses(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver): EncodedDmxImageRequest {
  const references = referenceDataUrls(binding, evidence, resolveArtifact);
  return jsonRequest({ model: binding.exactRemoteModelId, input: { messages: messageInput(references, evidence.sentPrompt).messages }, parameters: { n: 1, size: starSize(evidence.technicalParameters.size), prompt_extend: false, watermark: false } });
}

function encodeChatImage(binding: DmxImageBinding, evidence: GenerationRequestEvidence): EncodedDmxImageRequest {
  return jsonRequest({ model: binding.exactRemoteModelId, messages: [{ role: 'user', content: evidence.sentPrompt }], stream: false });
}

function assertBindingEvidence(binding: DmxImageBinding, evidence: GenerationRequestEvidence) {
  if (evidence.operationProfileId !== binding.bindingId) throw new ProviderRequestCodecError('request evidence binding is stale', 'provider-request-binding-mismatch');
  if (!binding.supportedSizes.includes(evidence.technicalParameters.size)) throw new ProviderRequestCodecError('request size is unsupported', 'provider-request-size-unsupported');
  if (evidence.technicalParameters.outputFormat !== 'png' || evidence.technicalParameters.referenceStrength !== null) throw new ProviderRequestCodecError('request output parameters are unsupported', 'provider-request-evidence-mismatch');
  if (binding.maxPromptCharacters !== null && [...evidence.sentPrompt].length > binding.maxPromptCharacters) throw new ProviderRequestCodecError('the model would cut off this prompt', 'provider-request-prompt-too-long');
  const { resolution, quality } = evidence.technicalParameters, options = imageDetailOptions(binding.exactRemoteModelId);
  if ((resolution && !options.resolutions.includes(resolution)) || (quality !== 'auto' && !options.qualities.includes(quality))) throw new ProviderRequestCodecError('the model has no such resolution or quality', 'provider-request-detail-unsupported');
  const background = evidence.technicalParameters.background;
  if (background !== undefined && background !== 'transparent' && background !== 'opaque') throw new ProviderRequestCodecError('request background is invalid', 'provider-request-background-invalid');
  if (background === 'transparent' && binding.supportsAlpha !== true) throw new ProviderRequestCodecError('transparent background is unsupported', 'provider-request-background-unsupported');
  const refs = uniqueReferenceIds(evidence);
  if (binding.productOperation === 'text-to-image' && (refs.length || evidence.mask)) throw new ProviderRequestCodecError('text request cannot contain references', 'provider-text-request-fields-invalid');
  if (binding.productOperation === 'image-edit' && (refs.length < 1 || refs.length > binding.maxReferenceCount)) throw new ProviderRequestCodecError('edit request reference count is invalid', 'provider-edit-reference-count-invalid');
  if (evidence.mask?.usage === 'provider-mask') throw new ProviderRequestCodecError('provider masks are not enabled by the DMX binding', 'provider-mask-capability-mismatch');
}

function assertLegacyProfile(profile: ProviderOperationProfile, evidence: GenerationRequestEvidence, operation: ProviderOperationProfile['operation'], codecId: string) {
  if (profile.operation !== operation || profile.requestCodecId !== codecId || profile.resultCodecId !== 'dmxapi-images-result-v1' || !profile.remoteModelId.trim()) throw new ProviderRequestCodecError('operation profile does not match the image codec', 'provider-request-profile-mismatch');
  if (evidence.operationProfileId !== profile.profileId || !profile.limits.supportedSizes.includes(evidence.technicalParameters.size) || evidence.technicalParameters.outputFormat !== 'png' || evidence.technicalParameters.referenceStrength !== null) throw new ProviderRequestCodecError('request evidence does not match profile limits', 'provider-request-evidence-mismatch');
  if (evidence.mask?.usage === 'provider-mask' || profile.limits.supportsMask) throw new ProviderRequestCodecError('image codec forbids provider masks', 'provider-mask-capability-mismatch');
}

function multipartBody(remoteModelId: string, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver, maxReferenceCount: number, supportedInputFormats: readonly string[], background?: 'transparent' | 'opaque', size: string = evidence.technicalParameters.size) {
  const requestRefs = uniqueReferenceIds(evidence);
  if (requestRefs.length < 1 || requestRefs.length > maxReferenceCount) throw new ProviderRequestCodecError('edit request reference count is invalid', 'provider-edit-reference-count-invalid');
  const form = new FormData();
  form.append('model', remoteModelId); form.append('prompt', evidence.sentPrompt); form.append('n', '1'); form.append('size', size); form.append('quality', evidence.technicalParameters.quality); form.append('output_format', 'png');
  if (background) form.append('background', background);
  requestRefs.forEach((artifactRef, index) => {
    const resolved = resolveArtifact(artifactRef);
    if (!supportedInputFormats.includes(resolved.mediaType)) throw new ProviderRequestCodecError('edit request image media type is invalid', 'provider-edit-image-media-type-invalid');
    if (resolved.bytes.byteLength < 1 || resolved.bytes.byteLength > 30 * 1024 * 1024) throw new ProviderRequestCodecError('edit request image size is invalid', 'provider-edit-image-byte-size-invalid');
    form.append('image', new Blob([new Uint8Array(resolved.bytes)], { type: resolved.mediaType }), `reference-${String(index + 1).padStart(2, '0')}.${extension(resolved.mediaType)}`);
  });
  return form;
}

function qwenLegacyEditBody(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver) {
  const form = multipartBody(binding.exactRemoteModelId, evidence, resolveArtifact, binding.maxReferenceCount, ['image/png', 'image/jpeg', 'image/webp']);
  for (const key of ['n', 'quality', 'output_format']) form.delete(key);
  return form;
}

function maiEditBody(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver) {
  const form = multipartBody(binding.exactRemoteModelId, evidence, resolveArtifact, binding.maxReferenceCount, ['image/png', 'image/jpeg']);
  for (const key of ['n', 'size', 'quality', 'output_format']) form.delete(key);
  return form;
}

function referencePayloads(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver) {
  return uniqueReferenceIds(evidence).map((artifactRef) => {
    const resolved = resolveArtifact(artifactRef);
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(resolved.mediaType)) throw new ProviderRequestCodecError('reference media type is invalid', 'provider-edit-image-media-type-invalid');
    if (resolved.bytes.byteLength < 1 || resolved.bytes.byteLength > 30 * 1024 * 1024) throw new ProviderRequestCodecError('reference byte size is invalid', 'provider-edit-image-byte-size-invalid');
    if (binding.maxReferenceCount < 1) throw new ProviderRequestCodecError('binding forbids references', 'provider-edit-reference-count-invalid');
    return { mediaType: resolved.mediaType, base64: Buffer.from(resolved.bytes).toString('base64') };
  });
}

function referenceDataUrls(binding: DmxImageBinding, evidence: GenerationRequestEvidence, resolveArtifact: ProviderArtifactResolver) {
  return referencePayloads(binding, evidence, resolveArtifact).map((entry) => `data:${entry.mediaType};base64,${entry.base64}`);
}

function uniqueReferenceIds(evidence: GenerationRequestEvidence) { return [...new Set(evidence.references.map((entry) => entry.requestArtifactRef))]; }
function messageInput(references: readonly string[], prompt: string) { return { messages: [{ role: 'user', content: [...references.map((image) => ({ image })), { text: prompt }] }] }; }
function jsonRequest(value: unknown): EncodedDmxImageRequest { return { body: JSON.stringify(value), contentType: 'application/json', accept: 'application/json' }; }
function starSize(value: string) { return value.replace('x', '*'); }
/** qwen-image, -max and -plus accept five fixed sizes; these are the nearest. */
function qwenTextSize(value: string) { return value === '1536x1024' ? '1472*1104' : value === '1024x1536' ? '1104*1472' : '1328*1328'; }
/** wan2.6-t2i accepts 1280×1280 to 1440×1440 pixels in total. */
function wan26TextSize(value: string) { return value === '1536x1024' ? '1584*1056' : value === '1024x1536' ? '1056*1584' : '1280*1280'; }
function dallESize(value: string) { return value === '1536x1024' ? '1792x1024' : value === '1024x1536' ? '1024x1792' : '1024x1024'; }
/** Width and height as asked for: the chosen resolution of the picture's shape, or the shape itself. */
function pixelSize(binding: DmxImageBinding, evidence: GenerationRequestEvidence): string {
  const { size, resolution } = evidence.technicalParameters;
  return resolution ? imagePixels(binding.exactRemoteModelId, size, resolution) : size;
}
function sizeTier(evidence: GenerationRequestEvidence) { return evidence.technicalParameters.resolution ?? (evidence.technicalParameters.size === '1024x1024' ? '1K' : '2K'); }
function seedream4Size(modelId: string, value: string) { return seedreamRecommendedSize(value, modelId.includes('-4-5-') ? '2K' : '1K'); }
function seedreamRecommendedSize(value: string, tier: '1K' | '2K') {
  if (tier === '1K') return value === '1536x1024' ? '1248x832' : value === '1024x1536' ? '832x1248' : '1024x1024';
  return value === '1536x1024' ? '2496x1664' : value === '1024x1536' ? '1664x2496' : '2048x2048';
}
function aspectRatio(value: string) { return value === '1536x1024' ? '3:2' : value === '1024x1536' ? '2:3' : '1:1'; }
function extension(mediaType: string) { return mediaType === 'image/jpeg' ? 'jpg' : mediaType.slice('image/'.length); }
export class ProviderRequestCodecError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
