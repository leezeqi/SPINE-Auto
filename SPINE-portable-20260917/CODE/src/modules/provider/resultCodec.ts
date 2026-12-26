import { createHash } from 'node:crypto';
import { canonicalJson } from '../contracts/canonical.ts';
import { assertSafeReceivedImageBytes } from '../image-generation/outputSafety.ts';
import { detectProductionImageMediaType } from '../image-processing/normalizedImageService.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng, hashBytes } from '../image-processing/pngCodec.ts';
import type { DmxResultCodecId } from './dmxImageContract.ts';

export const PROVIDER_RESULT_MAX_BYTES = 64 * 1024 * 1024;
export type DmxResultPayload = { source: 'b64_json' | 'https-url' | 'data-url'; value: string; mediaType: string | null };
export type ProviderPngNormalizer = (sourceBytes: Uint8Array) => Uint8Array | Promise<Uint8Array>;
export type ProviderFailureEvidence = {
  sanitizedResponseBytes: Uint8Array;
  candidateArtifacts: Array<{ ordinal: number; bytes: Uint8Array; mediaType: 'application/octet-stream'; sha256: string; byteLength: number }>;
};
export type DecodedProviderOutput = { outputIndex: number; rawBytes: Uint8Array; rawHash: string; outputBytes: Uint8Array; outputHash: string; width: number; height: number; source: DmxResultPayload['source']; byteLength: number };
export type ReceivedProviderOutput = { outputIndex: number; rawBytes: Uint8Array; rawHash: string; mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'application/octet-stream'; normalizedPngBytes: Uint8Array | null; errorCode: string | null };
export type ProviderOutputReceivedHandler = (output: ReceivedProviderOutput) => void | Promise<void>;
export type DecodedProviderResult = {
  outputs: DecodedProviderOutput[];
  receivedOutputs: ReceivedProviderOutput[];
  acquisitionFailures: Array<{ outputIndex: number; errorCode: string }>;
  outputBytes: Uint8Array;
  outputHash: string;
  width: number;
  height: number;
  source: DmxResultPayload['source'];
  remoteRequestId: string | null;
  sanitizedResponse: { schemaVersion: 'dmxapi-sanitized-response-2'; itemCount: number; outputs: Array<{ outputIndex: number; source: DmxResultPayload['source']; outputHash: string; byteLength: number }>; acquisitionFailures: Array<{ outputIndex: number; errorCode: string }> };
  sanitizedResponseHash: string;
};

type ResultExtractor = (value: unknown) => DmxResultPayload[];
const RESULT_CODECS: Readonly<Record<DmxResultCodecId, ResultExtractor>> = Object.freeze({
  'images-data': extractImagesData,
  'responses-output-content': extractResponsesOutput,
  'seedream-lite-sync': extractResponsesOutput,
  'seedream-lite-sse': extractSeedreamLiteSse,
  'gemini-parts': extractGeminiParts,
  'qwen-legacy': extractQwenLegacy,
  'qwen3-choices': extractQwen3Choices,
  'chat-images': extractChatImages,
});

export function hasDmxResultCodec(codecId: string): codecId is DmxResultCodecId { return Object.hasOwn(RESULT_CODECS, codecId); }

export function extractDmxResultPayloads(codecId: DmxResultCodecId, value: unknown) {
  const extractor = RESULT_CODECS[codecId];
  if (!extractor) throw new ProviderResultCodecError('result codec is not registered', 'provider-result-codec-unavailable');
  const payloads = extractor(value);
  if (!payloads.length) throw new ProviderResultCodecError('provider result contains no supported image', 'provider-result-empty');
  return payloads;
}

export async function decodeDmxResultByCodec(codecId: DmxResultCodecId, value: unknown, options: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number; maxOutputs?: number; normalizePng?: ProviderPngNormalizer; onOutputReceived?: ProviderOutputReceivedHandler } = {}): Promise<DecodedProviderResult> {
  const payloads = extractDmxResultPayloads(codecId, value);
  const maxOutputs = options.maxOutputs ?? 15;
  if (payloads.length > maxOutputs) throw new ProviderResultCodecError('provider result output count exceeds budget', 'provider-result-output-count-invalid');
  const maxBytes = options.maxBytes ?? PROVIDER_RESULT_MAX_BYTES;
  const outputs: DecodedProviderOutput[] = [];
  const receivedOutputs: ReceivedProviderOutput[] = [];
  const acquisitionFailures: Array<{ outputIndex: number; errorCode: string; error: unknown }> = [];
  const candidates: FailureCandidate[] = [];
  const requestId = remoteRequestId(value);
  let total = 0;
  for (const [ordinal, payload] of payloads.entries()) {
    let sourceBytes: Uint8Array;
    try { sourceBytes = await payloadBytes(payload, options.fetchImpl ?? fetch, options.timeoutMs ?? 120_000, maxBytes - total); }
    catch (error) { acquisitionFailures.push({ outputIndex: ordinal, errorCode: safeAcquisitionIssueCode(error), error }); continue; }
    total += sourceBytes.byteLength;
    if (sourceBytes.byteLength < 1 || total > maxBytes) throw new ProviderResultCodecError('result image byte size is invalid', 'provider-result-byte-size-invalid');
    assertSafeReceivedImageBytes(sourceBytes);
    candidates.push({ ordinal, payload, sourceBytes: new Uint8Array(sourceBytes) });
    const received = { outputIndex: ordinal, rawBytes: new Uint8Array(sourceBytes), rawHash: hashBytes(sourceBytes), mediaType: detectedMediaTypeOrOctetStream(sourceBytes), normalizedPngBytes: null, errorCode: null } satisfies ReceivedProviderOutput;
    await options.onOutputReceived?.(received);
    let bytes: Uint8Array;
    let decoded;
    try { ({ bytes, decoded } = await normalizeProviderPng(sourceBytes, options.normalizePng)); }
    catch (error) { receivedOutputs.push({ ...received, errorCode: safeDecoderIssueCode(error) }); continue; }
    outputs.push({ outputIndex: ordinal, rawBytes: new Uint8Array(sourceBytes), rawHash: hashBytes(sourceBytes), outputBytes: bytes, outputHash: hashBytes(bytes), width: decoded.width, height: decoded.height, source: payload.source, byteLength: bytes.byteLength });
    receivedOutputs.push({ ...received, normalizedPngBytes: bytes });
  }
  if (!outputs.length && !candidates.length && acquisitionFailures.length) throw acquisitionFailures[0]!.error;
  if (!outputs.length) throw providerPngFailure(new Error('all provider image outputs failed to decode'), candidates, requestId);
  const primary = outputs[0];
  const publicAcquisitionFailures = acquisitionFailures.map(({ outputIndex, errorCode }) => ({ outputIndex, errorCode }));
  const sanitizedResponse = { schemaVersion: 'dmxapi-sanitized-response-2' as const, itemCount: payloads.length, outputs: outputs.map((entry) => ({ outputIndex: entry.outputIndex, source: entry.source, outputHash: entry.outputHash, byteLength: entry.byteLength })), acquisitionFailures: publicAcquisitionFailures };
  const sanitizedResponseHash = `sha256-${createHash('sha256').update(canonicalJson(sanitizedResponse)).digest('hex')}`;
  return { outputs, receivedOutputs, acquisitionFailures: publicAcquisitionFailures, outputBytes: primary.outputBytes, outputHash: primary.outputHash, width: primary.width, height: primary.height, source: primary.source, remoteRequestId: requestId, sanitizedResponse, sanitizedResponseHash };
}

export function decodeDmxImageResult(value: unknown, options: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number; maxOutputs?: number; normalizePng?: ProviderPngNormalizer; onOutputReceived?: ProviderOutputReceivedHandler } = {}) {
  return decodeDmxResultByCodec('images-data', value, options);
}

function detectedMediaTypeOrOctetStream(bytes: Uint8Array): ReceivedProviderOutput['mediaType'] {
  try { return detectProductionImageMediaType(bytes); } catch { return 'application/octet-stream'; }
}

type FailureCandidate = { ordinal: number; payload: DmxResultPayload; sourceBytes: Uint8Array };

async function normalizeProviderPng(sourceBytes: Uint8Array, normalizer?: ProviderPngNormalizer) {
  let normalized: Uint8Array;
  if (normalizer) {
    const value = await normalizer(new Uint8Array(sourceBytes));
    if (!(value instanceof Uint8Array)) throw Object.assign(new Error('provider PNG normalizer returned invalid bytes'), { code: 'provider-png-normalizer-output-invalid' });
    normalized = new Uint8Array(value);
  } else {
    const decodedSource = decodeStrictRgbaPng(sourceBytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: false });
    normalized = encodeStrictRgbaPng({ width: decodedSource.width, height: decodedSource.height, alphaMode: 'straight', rgba: decodedSource.rgba });
  }
  const decoded = decodeStrictRgbaPng(normalized, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true });
  const bytes = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
  return { bytes, decoded: decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true }) };
}

function providerPngFailure(error: unknown, candidates: FailureCandidate[], requestId: string | null) {
  const errorCode = 'provider-result-png-invalid';
  const decoderIssueCode = safeDecoderIssueCode(error);
  const candidateArtifacts = candidates.map((candidate) => {
    const bytes = new Uint8Array(candidate.sourceBytes);
    return { ordinal: candidate.ordinal, bytes, mediaType: 'application/octet-stream' as const, sha256: hashBytes(bytes), byteLength: bytes.byteLength };
  });
  const manifest = {
    schemaVersion: 'dmxapi-failure-evidence-1' as const,
    errorCode,
    remoteRequestId: requestId,
    decoderIssueCode,
    candidates: candidates.map((candidate, index) => ({
      ordinal: candidate.ordinal,
      source: candidate.payload.source,
      declaredMediaType: candidate.payload.mediaType,
      sourceArtifact: {
        artifactRef: `cas:${candidateArtifacts[index].sha256}`,
        sha256: candidateArtifacts[index].sha256,
        mediaType: candidateArtifacts[index].mediaType,
        byteLength: candidateArtifacts[index].byteLength,
      },
    })),
  };
  const evidence: ProviderFailureEvidence = {
    sanitizedResponseBytes: new TextEncoder().encode(`${canonicalJson(manifest)}\n`),
    candidateArtifacts,
  };
  return new ProviderResultCodecError('result is not a valid supported PNG', errorCode, evidence);
}

function safeDecoderIssueCode(error: unknown) {
  const source = error && typeof error === 'object' ? error as Record<string, unknown> : null;
  for (const value of [source?.detailCode, source?.safeCode, source?.code]) if (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{2,120}$/u.test(value)) return value;
  return 'provider-png-normalization-failed';
}

function extractImagesData(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  if (!Array.isArray(source.data)) throw new ProviderResultCodecError('images result data is invalid', 'provider-result-schema-invalid');
  return source.data.flatMap((entry, index) => payloadFromKnownObject(entry, `provider-result-item-${index}`));
}

function extractResponsesOutput(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  // DMX's Responses gateway also preserves native DashScope choices on some routes.
  if (isRecord(source.output) && Array.isArray(source.output.choices)) return extractQwen3Choices(source);
  if (!Array.isArray(source.output)) throw new ProviderResultCodecError('responses output is invalid', 'provider-result-schema-invalid');
  const payloads: DmxResultPayload[] = [];
  for (const output of source.output) {
    const item = object(output, 'provider-result-item-invalid');
    if (Array.isArray(item.content)) for (const content of item.content) payloads.push(...payloadFromContent(content));
    else payloads.push(...payloadFromContent(item));
  }
  return payloads;
}

function extractSeedreamLiteSse(value: unknown) {
  if (typeof value !== 'string') throw new ProviderResultCodecError('SSE result must be text', 'provider-result-sse-invalid');
  if (Buffer.byteLength(value, 'utf8') > Math.ceil(PROVIDER_RESULT_MAX_BYTES * 4 / 3) + 4 * 1024 * 1024) throw new ProviderResultCodecError('SSE result exceeds budget', 'provider-result-sse-invalid');
  const payloads: DmxResultPayload[] = [];
  for (const line of value.split(/\r?\n/u)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    let event: unknown;
    try { event = JSON.parse(data); } catch { throw new ProviderResultCodecError('SSE data JSON is invalid', 'provider-result-sse-invalid'); }
    const record = object(event, 'provider-result-sse-invalid');
    if (typeof record.delta === 'string') payloads.push(...payloadsFromText(record.delta));
  }
  return payloads;
}

function extractGeminiParts(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  if (!Array.isArray(source.candidates)) throw new ProviderResultCodecError('Gemini candidates are invalid', 'provider-result-schema-invalid');
  const payloads: DmxResultPayload[] = [];
  for (const candidate of source.candidates) {
    const candidateRecord = object(candidate, 'provider-result-item-invalid');
    if (candidateRecord.content === undefined || candidateRecord.content === null) continue;
    const content = object(candidateRecord.content, 'provider-result-item-invalid');
    if (!Array.isArray(content.parts)) continue;
    for (const rawPart of content.parts) {
      const part = object(rawPart, 'provider-result-item-invalid');
      // Drafts from the model's thinking, not the result.
      if (part.thought === true) continue;
      const inline = part.inlineData ?? part.inline_data;
      if (inline !== undefined) {
        const data = object(inline, 'provider-result-item-invalid');
        if (typeof data.data !== 'string' || typeof (data.mimeType ?? data.mime_type) !== 'string') throw new ProviderResultCodecError('Gemini inline data is invalid', 'provider-result-item-invalid');
        payloads.push({ source: 'b64_json', value: data.data, mediaType: String(data.mimeType ?? data.mime_type) });
      }
      if (typeof part.text === 'string') payloads.push(...payloadsFromText(part.text));
    }
  }
  return payloads;
}

function extractQwenLegacy(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  const extra = object(source.extra, 'provider-result-schema-invalid');
  const output = object(extra.output, 'provider-result-schema-invalid');
  if (!Array.isArray(output.results)) throw new ProviderResultCodecError('Qwen legacy results are invalid', 'provider-result-schema-invalid');
  return output.results.flatMap((entry, index) => payloadFromKnownObject(entry, `provider-result-item-${index}`));
}

function extractQwen3Choices(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  // The same /v1/responses endpoint can return the gateway's message envelope.
  if (Array.isArray(source.output)) return extractResponsesOutput(source);
  const output = object(source.output, 'provider-result-schema-invalid');
  if (!Array.isArray(output.choices)) throw new ProviderResultCodecError('Qwen choices are invalid', 'provider-result-schema-invalid');
  const payloads: DmxResultPayload[] = [];
  for (const rawChoice of output.choices) {
    const choice = object(rawChoice, 'provider-result-item-invalid');
    const message = object(choice.message, 'provider-result-item-invalid');
    if (!Array.isArray(message.content)) continue;
    for (const content of message.content) payloads.push(...payloadFromContent(content));
  }
  return payloads;
}

function extractChatImages(value: unknown) {
  const source = object(value, 'provider-result-schema-invalid');
  if (!Array.isArray(source.choices)) throw new ProviderResultCodecError('chat choices are invalid', 'provider-result-schema-invalid');
  const payloads: DmxResultPayload[] = [];
  for (const rawChoice of source.choices) {
    const message = object(object(rawChoice, 'provider-result-item-invalid').message, 'provider-result-item-invalid');
    if (!Array.isArray(message.images)) continue;
    for (const image of message.images) payloads.push(...payloadFromContent(image));
  }
  return payloads;
}

function payloadFromContent(value: unknown): DmxResultPayload[] {
  const item = object(value, 'provider-result-item-invalid');
  if (typeof item.text === 'string' && item.text.trim()) {
    const images = payloadsFromText(item.text);
    if (images.length) return images;
  }
  if (typeof item.image === 'string' && item.image.trim()) return [payloadFromString(item.image)];
  const imageUrl = item.image_url ?? item.imageUrl;
  if (typeof imageUrl === 'string' && imageUrl.trim()) return [payloadFromString(imageUrl)];
  if (isRecord(imageUrl) && typeof imageUrl.url === 'string' && imageUrl.url.trim()) return [payloadFromString(imageUrl.url)];
  return payloadFromKnownObject(item, 'provider-result-item-invalid');
}

function payloadFromKnownObject(value: unknown, code: string): DmxResultPayload[] {
  const item = object(value, code);
  const candidates: DmxResultPayload[] = [];
  // Empty alternate fields are part of the documented Images response (e.g. Agnes).
  if (typeof item.b64_json === 'string' && item.b64_json.trim()) return [{ source: 'b64_json', value: item.b64_json, mediaType: 'image/png' }];
  if (typeof item.url === 'string' && item.url.trim()) return [payloadFromString(item.url)];
  if (typeof item.image === 'string' && item.image.trim()) return [payloadFromString(item.image)];
  const imageUrl = item.image_url ?? item.imageUrl;
  if (typeof imageUrl === 'string' && imageUrl.trim()) candidates.push(payloadFromString(imageUrl));
  else if (isRecord(imageUrl) && typeof imageUrl.url === 'string' && imageUrl.url.trim()) candidates.push(payloadFromString(imageUrl.url));
  return candidates;
}

function payloadsFromText(text: string) {
  const payloads: DmxResultPayload[] = [];
  const dataPattern = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/giu;
  for (const match of text.match(dataPattern) ?? []) payloads.push(payloadFromString(match));
  const markdownPattern = /!\[[^\]]*\]\((https:\/\/[^)\s]+)\)/gu;
  for (const match of text.matchAll(markdownPattern)) payloads.push(payloadFromString(match[1]));
  if (/^https:\/\/\S+$/u.test(text.trim())) payloads.push(payloadFromString(text.trim()));
  return payloads;
}

function payloadFromString(value: string): DmxResultPayload {
  if (value.startsWith('data:')) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/iu.exec(value);
    if (!match) throw new ProviderResultCodecError('image data URL is invalid', 'provider-result-data-url-invalid');
    return { source: 'data-url', value: match[2], mediaType: match[1].toLowerCase() };
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new ProviderResultCodecError('result URL is invalid', 'provider-result-url-invalid'); }
  // Tencent's models answer with http:// storage addresses; the same file is served over https, and nothing is fetched in the clear.
  if (url.protocol === 'http:' && !url.port) url.protocol = 'https:';
  if (url.protocol !== 'https:' || url.username || url.password || isLocalHostname(url.hostname)) throw new ProviderResultCodecError('result URL must be a public HTTPS URL', 'provider-result-url-invalid');
  return { source: 'https-url', value: url.toString(), mediaType: null };
}

async function payloadBytes(payload: DmxResultPayload, fetchImpl: typeof fetch, timeoutMs: number, maxBytes: number) {
  if (payload.source === 'https-url') return download(new URL(payload.value), fetchImpl, timeoutMs, maxBytes);
  assertSupportedResultMediaType(payload.mediaType);
  if (payload.value.length > Math.ceil(maxBytes / 3) * 4) throw new ProviderResultCodecError('result image exceeds budget', 'provider-result-byte-size-invalid');
  if (!validBase64(payload.value)) throw new ProviderResultCodecError('base64 payload is invalid', 'provider-result-base64-invalid');
  return new Uint8Array(Buffer.from(payload.value, 'base64'));
}

async function download(url: URL, fetchImpl: typeof fetch, timeoutMs: number, maxBytes: number) {
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  let phase = 'request';
  try {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: controller.signal, headers: { Accept: 'image/png, image/jpeg, image/webp' } });
    phase = 'read';
    if (!response.ok) throw new ProviderResultCodecError('result download failed', 'provider-result-download-status-invalid');
    const type = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    assertSupportedResultMediaType(type);
    const length = Number(response.headers.get('content-length') ?? 0);
    if (length > maxBytes) throw new ProviderResultCodecError('result content length exceeds budget', 'provider-result-byte-size-invalid');
    if (!response.body) throw new ProviderResultCodecError('result response body is missing', 'provider-result-download-body-missing');
    const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
    while (true) { const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > maxBytes) { await reader.cancel(); throw new ProviderResultCodecError('result stream exceeds budget', 'provider-result-byte-size-invalid'); } chunks.push(part.value); }
    const bytes = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; } return bytes;
  } catch (error) {
    const ownedCode = error?.code ?? error?.safeCode;
    if (typeof ownedCode === 'string' && /^(?:provider-|PROVIDER_|TASKRUN_)[A-Za-z0-9_-]+$/u.test(ownedCode)) throw error;
    throw new ProviderResultCodecError('result download stage failed', `provider-result-download-${phase}-failed`);
  } finally { clearTimeout(timer); }
}

function remoteRequestId(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  for (const key of ['request_id', 'id']) if (typeof source[key] === 'string' && source[key].length <= 256) return source[key];
  return null;
}
function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function assertSupportedResultMediaType(value: string | null) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(String(value).toLowerCase())) throw new ProviderResultCodecError('result media type is unsupported', 'provider-result-content-type-invalid');
}
function safeAcquisitionIssueCode(error: unknown) { const value = error && typeof error === 'object' ? (error as { code?: unknown; safeCode?: unknown }) : null; const raw = typeof value?.code === 'string' ? value.code : typeof value?.safeCode === 'string' ? value.safeCode : 'provider-result-acquisition-failed'; return raw.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 120) || 'provider-result-acquisition-failed'; }
function validBase64(value: string) {
  if (value.length % 4 !== 0) return false;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  for (let index = 0; index < value.length - padding; index += 1) {
    const char = value.charCodeAt(index);
    if (!((char >= 65 && char <= 90) || (char >= 97 && char <= 122) || (char >= 48 && char <= 57) || char === 43 || char === 47)) return false;
  }
  return true;
}
function object(value: unknown, code: string) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ProviderResultCodecError('provider result object is invalid', code); return value as Record<string, unknown>; }
function isLocalHostname(value: string) { const host = value.toLowerCase().replace(/\.$/u, ''); return host === 'localhost' || host === '::1' || /^127\./u.test(host) || /^10\./u.test(host) || /^192\.168\./u.test(host) || /^169\.254\./u.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host); }
export class ProviderResultCodecError extends Error {
  readonly code: string;
  declare readonly failureEvidence?: ProviderFailureEvidence;
  constructor(message: string, code: string, failureEvidence?: ProviderFailureEvidence) {
    super(message);
    this.code = code;
    if (failureEvidence) Object.defineProperty(this, 'failureEvidence', { value: failureEvidence, enumerable: false, configurable: false, writable: false });
  }
}
