import {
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
  maxReferenceCount: number;
  resolutions: string[];
  qualities: string[];
  ready: boolean;
  pendingNote?: string;
}

export interface IdrawAccountStatus {
  loggedIn: boolean;
  account: string;
  name: string;
  ou: string;
  expireIn: number;
  models: IdrawModelSummary[];
}

export const IDRAW_CHANGED_EVENT = 'spine:idraw-changed';

const FALLBACK_MODELS: IdrawModelSummary[] = IDRAW_IMAGE_MODELS.map((model) => ({
  remoteModelId: model.remoteModelId,
  displayName: model.displayName,
  shortName: model.shortName,
  family: model.family,
  payloadKey: model.payloadKey,
  maxReferenceCount: model.maxReferenceCount,
  resolutions: [...model.resolutions],
  qualities: [...model.qualities],
  ready: model.ready,
  ...(model.pendingNote ? { pendingNote: model.pendingNote } : {}),
}));

export const IDRAW_OU_CHOICES = IDRAW_OU_OPTIONS;

function parseStatus(payload: unknown): IdrawAccountStatus {
  const source = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const models = Array.isArray(source.models) ? (source.models as IdrawModelSummary[]) : FALLBACK_MODELS;
  return {
    loggedIn: source.loggedIn === true,
    account: typeof source.account === 'string' ? source.account : '',
    name: typeof source.name === 'string' ? source.name : '',
    ou: typeof source.ou === 'string' ? source.ou : '',
    expireIn: Number.isFinite(Number(source.expireIn)) ? Number(source.expireIn) : 0,
    models,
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
