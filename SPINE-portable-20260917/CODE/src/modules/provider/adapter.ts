import type { GenerationRequestEvidence, ProviderOperationProfile } from './contracts.ts';
import { DMX_IMAGE_BINDINGS, type DmxImageBinding } from './dmxImageContract.ts';
import { encodeDmxImageRequest, hasDmxRequestCodec, type ProviderArtifactResolver } from './requestCodec.ts';
import { decodeDmxResultByCodec, hasDmxResultCodec, PROVIDER_RESULT_MAX_BYTES, type ProviderOutputReceivedHandler, type ProviderPngNormalizer } from './resultCodec.ts';

const PROVIDER_ERROR_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
const PROVIDER_SUCCESS_RESPONSE_MAX_BYTES = Math.ceil(PROVIDER_RESULT_MAX_BYTES * 4 / 3) + 4 * 1024 * 1024;

export class DmxApiImagesAdapter {
  private readonly fetchImpl: typeof fetch;
  private readonly normalizePng?: ProviderPngNormalizer;
  constructor(fetchImpl: typeof fetch = fetch, normalizePng?: ProviderPngNormalizer) { this.fetchImpl = fetchImpl; this.normalizePng = normalizePng; }

  async execute(input: { profile: ProviderOperationProfile; evidence: GenerationRequestEvidence; credential: string; resolveArtifact: ProviderArtifactResolver; providerProfileId?: string; signal?: AbortSignal; onOutputReceived?: ProviderOutputReceivedHandler }) {
    const binding = bindingForProfile(input.profile);
    assertProfileMatchesBinding(input.profile, binding);
    if (!hasDmxRequestCodec(binding.requestCodecId) || !hasDmxResultCodec(binding.resultCodecId)) throw new ProviderAdapterError('binding codec is unavailable', 'provider-binding-codec-unavailable');
    const encoded = encodeDmxImageRequest(binding, input.evidence, input.resolveArtifact, { endpoint: input.profile.endpoint, providerProfileId: input.providerProfileId });
    const credential = validateCredential(input.credential);
    const headers = authHeaders(binding, credential, encoded.accept);
    if (encoded.contentType === 'application/json') headers['Content-Type'] = 'application/json';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 600_000);
    const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
    let responseReceived = false;
    let remoteRequestId: string | null = null;
    let responseDiagnostics: ProviderResponseDiagnostics | undefined;
    let phase = 'request-send';
    try {
      const response = await this.fetchImpl(input.profile.endpoint, { method: 'POST', headers, body: encoded.body, redirect: 'error', signal });
      responseReceived = true;
      phase = 'response-read';
      const type = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      const text = await readBoundedResponseText(response, response.ok ? PROVIDER_SUCCESS_RESPONSE_MAX_BYTES : PROVIDER_ERROR_RESPONSE_MAX_BYTES);
      responseDiagnostics = describeProviderResponse(response.status, type, null);
      if (!response.ok) {
        try { responseDiagnostics = describeProviderResponse(response.status, type, JSON.parse(text)); } catch {}
        const diagnostics = providerFailureDiagnostics(response.status, text);
        throw Object.assign(new ProviderAdapterError('provider returned a non-success status', diagnostics.code), { remoteRequestId: diagnostics.remoteRequestId });
      }
      let payload: unknown;
      phase = 'response-parse';
      let resultCodecId = binding.resultCodecId;
      if (type === 'text/event-stream') {
        if (!binding.transportVariants.includes('sse')) throw new ProviderAdapterError('provider returned an unsupported stream', 'provider-http-content-type-invalid');
        payload = text;
        if (binding.exactRemoteModelId === 'doubao-seedream-5.0-lite') resultCodecId = 'seedream-lite-sse';
      } else {
        if (type !== 'application/json') throw new ProviderAdapterError('provider response is not JSON', 'provider-http-content-type-invalid');
        try { payload = JSON.parse(text); } catch { throw new ProviderAdapterError('provider response JSON is invalid', 'provider-http-json-invalid'); }
      }
      responseDiagnostics = describeProviderResponse(response.status, type, payload);
      remoteRequestId = providerRemoteRequestId(payload);
      phase = 'result-decode';
      return await decodeDmxResultByCodec(resultCodecId, payload, { fetchImpl: this.fetchImpl, normalizePng: this.normalizePng, onOutputReceived: input.onOutputReceived });
    } catch (error) {
      // Native transport/stream errors (and non-Error throws) lack a durable product code.
      // Keep owned codes/evidence; replace unknown details with a fixed phase code only.
      const ownedCode = error?.code ?? error?.safeCode;
      if (typeof ownedCode !== 'string' || !/^(?:provider-|PROVIDER_|TASKRUN_)[A-Za-z0-9_-]+$/u.test(ownedCode)) error = new ProviderAdapterError('provider stage failed', `provider-${phase}-failed`);
      if (responseReceived) throw Object.assign(error instanceof Error ? error : new Error('provider-response-invalid'), { outcomeKnown: true, remoteRequestId: typeof error?.remoteRequestId === 'string' ? error.remoteRequestId : remoteRequestId, responseDiagnostics });
      throw error;
    } finally { clearTimeout(timer); }
  }
}

// Only fixed categories leave the adapter: never persist upstream text, URLs or headers.
export type ProviderResponseDiagnostics = {
  httpStatus: number;
  contentType: 'json' | 'sse' | 'html' | 'other';
  envelope: 'images-data' | 'responses-output' | 'dashscope-choices' | 'gemini-candidates' | 'legacy-extra' | 'error' | 'other';
};
function describeProviderResponse(httpStatus: number, contentType: string, payload: unknown): ProviderResponseDiagnostics {
  const value = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const output = value.output && typeof value.output === 'object' ? value.output as Record<string, unknown> : {};
  return {
    httpStatus,
    contentType: contentType === 'application/json' ? 'json' : contentType === 'text/event-stream' ? 'sse' : contentType === 'text/html' ? 'html' : 'other',
    envelope: value.error ? 'error' : Array.isArray(value.data) ? 'images-data' : Array.isArray(value.output) ? 'responses-output' : Array.isArray(output.choices) ? 'dashscope-choices' : Array.isArray(value.candidates) ? 'gemini-candidates' : value.extra && typeof value.extra === 'object' ? 'legacy-extra' : 'other',
  };
}

function bindingForProfile(profile: ProviderOperationProfile) {
  const binding = DMX_IMAGE_BINDINGS.find((entry) => entry.bindingId === profile.profileId);
  if (!binding) throw new ProviderAdapterError('provider profile has no exact DMX binding', 'provider-binding-unknown');
  if (binding.disposition !== 'product-target') throw new ProviderAdapterError('provider binding is not eligible for product execution', binding.disposition === 'blocking-conflict' ? 'provider-binding-conflict' : 'provider-binding-not-product-target');
  return binding;
}

function assertProfileMatchesBinding(profile: ProviderOperationProfile, binding: DmxImageBinding) {
  const endpoint = new URL(profile.endpoint);
  const expectedPath = binding.path.replace('{model}', binding.exactRemoteModelId);
  if (!profile.enabled || profile.remoteModelId !== binding.exactRemoteModelId || profile.operation !== binding.productOperation || profile.requestCodecId !== binding.requestCodecId || profile.resultCodecId !== binding.resultCodecId || profile.authStrategy !== binding.authStrategy || !endpoint.pathname.endsWith(expectedPath) || endpoint.search || endpoint.hash) throw new ProviderAdapterError('provider profile does not match exact binding', 'provider-profile-binding-mismatch');
}

function authHeaders(binding: DmxImageBinding, credential: string, accept: string) {
  const headers: Record<string, string> = { Accept: accept };
  if (binding.authStrategy === 'bearer') headers.Authorization = `Bearer ${credential}`;
  else if (binding.authStrategy === 'raw-authorization') headers.Authorization = credential;
  else headers['x-goog-api-key'] = credential;
  return headers;
}

function validateCredential(value: string) { if (typeof value !== 'string' || value.length < 1 || Buffer.byteLength(value, 'utf8') > 8192 || /[\r\n]/u.test(value)) throw new ProviderAdapterError('credential is invalid', 'provider-credential-invalid'); return value; }
function providerFailureDiagnostics(status: number, text: string) {
  let payload: unknown = null;
  try { payload = JSON.parse(text); } catch {}
  const source = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
  const nested = source?.error && typeof source.error === 'object' && !Array.isArray(source.error) ? source.error as Record<string, unknown> : null;
  const errorInfoReason = Array.isArray(nested?.details)
    ? nested.details
      .map((entry) => (entry && typeof entry === 'object' && !Array.isArray(entry) ? (entry as Record<string, unknown>).reason : undefined))
      .find((value): value is string => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/u.test(value))
    : undefined;
  const detail = [nested?.code, nested?.type, errorInfoReason, nested?.status, source?.code, source?.type, source?.status].find((value) => typeof value === 'string') as string | undefined;
  const token = detail?.trim().toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
  return { code: token ? `provider-http-${status}-${token}` : `provider-http-status-${status}`, remoteRequestId: providerRemoteRequestId(payload) };
}
function providerRemoteRequestId(value: unknown) { if (!value || typeof value !== 'object' || Array.isArray(value)) return null; const source = value as Record<string, unknown>; for (const key of ['request_id', 'id']) if (typeof source[key] === 'string' && source[key].length <= 256) return source[key]; return null; }
async function readBoundedResponseText(response: Response, maxBytes: number) {
  const declaredLength = Number(response.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) throw new ProviderAdapterError('provider response exceeds budget', 'provider-http-response-too-large');
  if (!response.body) return '';
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) { await reader.cancel(); throw new ProviderAdapterError('provider response exceeds budget', 'provider-http-response-too-large'); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new ProviderAdapterError('provider response text is invalid', 'provider-http-text-invalid'); }
}
export class ProviderAdapterError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
