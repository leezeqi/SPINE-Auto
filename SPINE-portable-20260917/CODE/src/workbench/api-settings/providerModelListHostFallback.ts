import {
  fetchProviderModelList,
  type ProviderModelListClientInput,
  type ProviderModelListResult,
} from '../../domain/api-settings';
import { inspectWorkspaceNodeSession } from '../sessionBootstrap';

/**
 * Keep GifCreateTools-compatible browser direct access as the first choice.
 * The desktop Host is used only when the browser cannot observe a response
 * (normally CORS/certificate policy). The API key is synchronized into the
 * process-scoped session and is never included in the proxy request payload.
 */
export async function fetchProviderModelListWithHostFallback(
  input: ProviderModelListClientInput,
): Promise<ProviderModelListResult> {
  const direct = await fetchProviderModelList(input);
  if (direct.ok || direct.error.code !== 'BROWSER_NETWORK_BLOCKED') {
    return direct;
  }
  if (input.signal?.aborted || !input.apiKey?.trim()) return direct;
  const session = await inspectWorkspaceNodeSession(input.signal);
  const sessionMissing = (): ProviderModelListResult => ({
    ok: false,
    error: { ...direct.error, code: 'WORKSPACE_SESSION_UNAVAILABLE', message: '浏览器直连未收到响应，本地工作台会话也未建立。请先恢复工作台连接，再重试；现有 Key 和模型索引仍保留。' },
  });
  if (session === 'missing') return sessionMissing();
  if (session !== 'established') return direct;

  try {
    const credentialResponse = await fetch('/api/session/provider-credential', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      // The Host binds the key to this address and refuses to send it anywhere else.
      body: JSON.stringify({ providerId: input.providerId, credential: input.apiKey, endpointOrigin: new URL(input.baseUrl).origin }),
      signal: input.signal,
    });
    if (!credentialResponse.ok) {
      const failure = await credentialResponse.json().catch(() => undefined);
      return credentialResponse.status === 401 && failure?.error?.code === 'SESSION_REQUIRED' ? sessionMissing() : direct;
    }

    const response = await fetch('/api/provider/model-list', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: input.providerId,
        baseUrl: input.baseUrl,
        profileId: input.profileId ?? 'custom',
        modelListContract: input.modelListContract,
        configRevision: input.configRevision ?? 0,
      }),
      signal: input.signal,
    });
    const payload = await response.json().catch(() => undefined);
    if (response.status === 401 && payload?.error?.code === 'SESSION_REQUIRED') return sessionMissing();
    if (!response.ok || !isProviderModelListResult(payload?.result, input.providerId)) return direct;
    window.dispatchEvent(new CustomEvent('spine:provider-credentials-changed'));
    return payload.result;
  } catch {
    return direct;
  }
}

function isProviderModelListResult(value: unknown, providerId: string): value is ProviderModelListResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  if (result.ok === true) {
    const body = result.value as Record<string, unknown> | undefined;
    return body?.providerId === providerId && Array.isArray(body.models) && Array.isArray(body.warnings);
  }
  if (result.ok === false) {
    const error = result.error as Record<string, unknown> | undefined;
    return error?.providerId === providerId && typeof error.code === 'string' && typeof error.message === 'string';
  }
  return false;
}
