import {
  DEFAULT_IDRAW_ENABLED_MODEL_IDS,
  IDRAW_IMAGE_MODELS,
  IDRAW_OU_OPTIONS,
  type IdrawModelFamily,
  type IdrawOuValue,
} from '../../domain/api-settings/idrawImageCatalog';
import { ensureWorkspaceNodeSession } from '../sessionBootstrap';

export interface IdrawModelSummary {
  remoteModelId: string;
  displayName: string;
  shortName: string;
  family: IdrawModelFamily;
  payloadKey: string;
  action?: number;
  maxReferenceCount: number;
  maxPromptChars?: number;
  resolutions: string[];
  qualities: string[];
  supportsAlpha?: boolean | null;
  upstreamModelId?: string;
  description?: string;
  supportsLayerDecomposition?: boolean;
  supportsHd?: boolean;
  supportsEditMode?: boolean;
  ready: boolean;
  enabled: boolean;
  disabledOnServer?: boolean;
  isNew?: boolean;
  source?: 'builtin' | 'pulled';
  pendingNote?: string;
}

export interface IdrawPullSummary {
  pulledCount: number;
  readyCount: number;
  newCount: number;
  removedCount: number;
}

export interface IdrawAccountStatus {
  loggedIn: boolean;
  account: string;
  name: string;
  ou: string;
  expireIn: number;
  models: IdrawModelSummary[];
  enabledModelIds: string[];
  pulledAt: string | null;
  appRelease: string;
  newlyDiscoveredIds: string[];
  removedModelIds: string[];
}

export const IDRAW_CHANGED_EVENT = 'spine:idraw-changed';

const DEFAULT_ENABLED_SET = new Set(DEFAULT_IDRAW_ENABLED_MODEL_IDS);

const FALLBACK_MODELS: IdrawModelSummary[] = IDRAW_IMAGE_MODELS.map((model) => ({
  remoteModelId: model.remoteModelId,
  displayName: model.displayName,
  shortName: model.shortName,
  family: model.family,
  payloadKey: model.payloadKey,
  action: model.action,
  maxReferenceCount: model.maxReferenceCount,
  ...(model.maxPromptChars ? { maxPromptChars: model.maxPromptChars } : {}),
  resolutions: [...model.resolutions],
  qualities: [...model.qualities],
  supportsAlpha: model.supportsAlpha,
  ...(model.upstreamModelId ? { upstreamModelId: model.upstreamModelId } : {}),
  ...(model.description ? { description: model.description } : {}),
  ...(model.supportsLayerDecomposition ? { supportsLayerDecomposition: true } : {}),
  ...(model.supportsHd ? { supportsHd: true } : {}),
  ...(model.supportsEditMode ? { supportsEditMode: true } : {}),
  ready: model.ready,
  enabled: DEFAULT_ENABLED_SET.has(model.remoteModelId),
  ...(model.disabledOnServer ? { disabledOnServer: true } : {}),
  ...(model.source ? { source: model.source } : {}),
  ...(model.pendingNote ? { pendingNote: model.pendingNote } : {}),
}));

export const IDRAW_OU_CHOICES = IDRAW_OU_OPTIONS;

function parseStatus(payload: unknown): IdrawAccountStatus {
  const source = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const enabledModelIds = Array.isArray(source.enabledModelIds)
    ? source.enabledModelIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : [...DEFAULT_IDRAW_ENABLED_MODEL_IDS];
  const enabledSet = new Set(enabledModelIds);
  const rawModels = Array.isArray(source.models) ? (source.models as IdrawModelSummary[]) : FALLBACK_MODELS;
  const models: IdrawModelSummary[] = rawModels.map((m) => ({
    ...m,
    enabled: typeof m.enabled === 'boolean' ? m.enabled : enabledSet.has(m.remoteModelId),
  }));
  return {
    loggedIn: source.loggedIn === true,
    account: typeof source.account === 'string' ? source.account : '',
    name: typeof source.name === 'string' ? source.name : '',
    ou: typeof source.ou === 'string' ? source.ou : '',
    expireIn: Number.isFinite(Number(source.expireIn)) ? Number(source.expireIn) : 0,
    models,
    enabledModelIds,
    pulledAt: typeof source.pulledAt === 'string' ? source.pulledAt : null,
    appRelease: typeof source.appRelease === 'string' ? source.appRelease : '',
    newlyDiscoveredIds: Array.isArray(source.newlyDiscoveredIds)
      ? source.newlyDiscoveredIds.filter((x): x is string => typeof x === 'string')
      : [],
    removedModelIds: Array.isArray(source.removedModelIds)
      ? source.removedModelIds.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

export function notifyIdrawChanged(status?: IdrawAccountStatus) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(IDRAW_CHANGED_EVENT, { detail: status ?? null }));
}

export function subscribeIdrawChanged(listener: (status: IdrawAccountStatus | null) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<IdrawAccountStatus | null>).detail ?? null;
    listener(detail);
  };
  window.addEventListener(IDRAW_CHANGED_EVENT, handler);
  return () => window.removeEventListener(IDRAW_CHANGED_EVENT, handler);
}

export async function fetchIdrawStatus(signal?: AbortSignal): Promise<IdrawAccountStatus | null> {
  try {
    const ready = await ensureWorkspaceNodeSession(signal);
    if (!ready) return null;
    const response = await fetch('/api/idraw/status', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    if (!payload || payload.schemaVersion !== 'idraw-status-1') return null;
    return parseStatus(payload);
  } catch {
    return null;
  }
}

export async function loginIdraw(input: {
  account: string;
  password: string;
  ou: IdrawOuValue;
}): Promise<{ ok: true; status: IdrawAccountStatus } | { ok: false; code: string; message: string }> {
  try {
    const ready = await ensureWorkspaceNodeSession();
    if (!ready) {
      return { ok: false, code: 'WORKSPACE_SESSION_UNAVAILABLE', message: '本地服务尚未连接，请稍后重试。' };
    }
    const response = await fetch('/api/idraw/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        account: input.account.trim(),
        password: input.password,
        ou: input.ou,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      const code = typeof payload?.error?.code === 'string' ? payload.error.code : `HTTP_${response.status}`;
      const message = typeof payload?.error?.message === 'string' && payload.error.message.trim()
        ? payload.error.message.trim()
        : '小绘登录失败，请检查域账号和密码。';
      return { ok: false, code, message };
    }
    const status = parseStatus(payload);
    notifyIdrawChanged(status);
    return { ok: true, status };
  } catch {
    return { ok: false, code: 'NETWORK_ERROR', message: '连不上本地服务，请稍后再试。' };
  }
}

export async function logoutIdraw(): Promise<{ ok: true; status: IdrawAccountStatus } | { ok: false; message: string }> {
  try {
    const ready = await ensureWorkspaceNodeSession();
    if (!ready) return { ok: false, message: '本地服务尚未连接。' };
    const response = await fetch('/api/idraw/logout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, message: payload?.error?.message || '退出小绘登录失败。' };
    }
    const status = parseStatus(payload);
    notifyIdrawChanged(status);
    return { ok: true, status };
  } catch {
    return { ok: false, message: '连不上本地服务。' };
  }
}

export async function pullIdrawModels(): Promise<
  | { ok: true; status: IdrawAccountStatus; pullSummary: IdrawPullSummary }
  | { ok: false; code: string; message: string }
> {
  try {
    const ready = await ensureWorkspaceNodeSession();
    if (!ready) {
      return { ok: false, code: 'WORKSPACE_SESSION_UNAVAILABLE', message: '本地服务尚未连接，请稍后重试。' };
    }
    const response = await fetch('/api/idraw/models/pull', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      const code = typeof payload?.error?.code === 'string' ? payload.error.code : `HTTP_${response.status}`;
      const message = typeof payload?.error?.message === 'string' && payload.error.message.trim()
        ? payload.error.message.trim()
        : '拉取小绘最新模型失败，请确认可访问公司内网。';
      return { ok: false, code, message };
    }
    const status = parseStatus(payload);
    const rawSum = payload?.pullSummary ?? {};
    const pullSummary: IdrawPullSummary = {
      pulledCount: Number(rawSum.pulledCount ?? status.models.length) || 0,
      readyCount: Number(rawSum.readyCount ?? status.models.filter((m) => m.ready && !m.disabledOnServer).length) || 0,
      newCount: Number(rawSum.newCount ?? status.newlyDiscoveredIds.length) || 0,
      removedCount: Number(rawSum.removedCount ?? status.removedModelIds.length) || 0,
    };
    notifyIdrawChanged(status);
    return { ok: true, status, pullSummary };
  } catch {
    return { ok: false, code: 'NETWORK_ERROR', message: '连不上本地服务，请稍后再试。' };
  }
}

export async function saveIdrawEnabledModels(
  enabledModelIds: string[],
): Promise<{ ok: true; status: IdrawAccountStatus } | { ok: false; message: string }> {
  try {
    const ready = await ensureWorkspaceNodeSession();
    if (!ready) return { ok: false, message: '本地服务尚未连接。' };
    const response = await fetch('/api/idraw/models/enabled', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ enabledModelIds }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, message: payload?.error?.message || '保存小绘启用模型失败。' };
    }
    const status = parseStatus(payload);
    notifyIdrawChanged(status);
    return { ok: true, status };
  } catch {
    return { ok: false, message: '连不上本地服务。' };
  }
}
