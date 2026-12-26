type WorkspaceBootstrapResult = 'absent' | 'established' | 'failed';
let sessionBootstrap: Promise<WorkspaceBootstrapResult> | undefined;

export function bootstrapWorkspaceSession(): Promise<WorkspaceBootstrapResult> {
  // All routes share the same one-time exchange, including requests that start
  // while the lazy workflow page is mounting.
  return sessionBootstrap ??= exchangeWorkspaceSession();
}

async function establishLoopbackSession(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch('/api/session/bootstrap', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'loopback' }),
      signal,
    });
    if (response.ok) {
      sessionStorage.setItem('spine.workspaceNodeSession', 'established');
      return true;
    }
  } catch {
    // Host may be unreachable; caller distinguishes missing vs unavailable.
  }
  return false;
}

async function exchangeWorkspaceSession(): Promise<WorkspaceBootstrapResult> {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = fragment.get('bootstrap');
  if (token) {
    window.history.replaceState(null, document.title, `${window.location.pathname}${window.location.search}`);
    try {
      const response = await fetch('/api/session/bootstrap', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (response.ok) {
        sessionStorage.setItem('spine.workspaceNodeSession', 'established');
        return 'established';
      }
    } catch {
      // Fall through to loopback same-origin establishment.
    } finally {
      fragment.delete('bootstrap');
    }
  }
  // Bare URLs (e.g. opened from the central art hub or a new tab) and stale one-time links
  // establish or reuse a same-origin loopback HttpOnly session automatically.
  if (await establishLoopbackSession()) return 'established';
  try { sessionStorage.removeItem('spine.workspaceNodeSession'); } catch {}
  return token ? 'failed' : 'absent';
}

/**
 * Validate the HttpOnly Host session instead of trusting the tab-local hint.
 * A direct visit to /api-settings can have a valid cookie without the hint,
 * while a Host restart can leave the hint behind after the cookie expires.
 */
export async function ensureWorkspaceNodeSession(signal?: AbortSignal) {
  return (await inspectWorkspaceNodeSession(signal)) === 'established';
}

/** Distinguish an explicit session rejection from a missing/unreachable Host. */
export async function inspectWorkspaceNodeSession(signal?: AbortSignal): Promise<'established' | 'missing' | 'unavailable'> {
  await sessionBootstrap?.catch(() => 'failed');
  const probe = async () => {
    const response = await fetch('/api/session/provider-credentials', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal,
    });
    const payload = await response.json().catch(() => undefined);
    const established = Boolean(
      response.ok &&
      payload?.schemaVersion === 'provider-credential-status-list-1' &&
      Array.isArray(payload.credentials),
    );
    return { response, payload, established };
  };
  try {
    let result = await probe();
    if (!result.established && result.response.status === 401 && result.payload?.error?.code === 'SESSION_REQUIRED') {
      if (await establishLoopbackSession(signal)) {
        result = await probe();
      }
    }
    if (result.established) sessionStorage.setItem('spine.workspaceNodeSession', 'established');
    else sessionStorage.removeItem('spine.workspaceNodeSession');
    if (result.established) return 'established';
    if (result.response.status === 401 && result.payload?.error?.code === 'SESSION_REQUIRED') return 'missing';
    return 'unavailable';
  } catch {
    try { sessionStorage.removeItem('spine.workspaceNodeSession'); } catch {}
    return 'unavailable';
  }
}

export function hasWorkspaceNodeSession() {
  try {
    return sessionStorage.getItem('spine.workspaceNodeSession') === 'established';
  } catch {
    return false;
  }
}
