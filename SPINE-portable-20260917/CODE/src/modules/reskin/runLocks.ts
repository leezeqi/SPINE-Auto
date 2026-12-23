// Cross-tab coordination for parallel reskin runs:
// - navigator.locks prevents two open tabs from mutating or resuming the same runId simultaneously.
// - BroadcastChannel notifies sibling tabs whenever runs are created, updated, or deleted.

const LOCK_PREFIX = 'spine-reskin-run:';
const CHANNEL_NAME = 'spine-reskin-sync-v1';

export type ReskinSyncEvent = {
  type: 'runs-changed';
  runId?: string;
  reason?: 'created' | 'updated' | 'deleted' | 'status';
  sender: string;
};

const TAB_ID = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `tab-${Math.random().toString(36).slice(2)}`;

function getLockManager(): LockManager | null {
  try {
    if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
      return navigator.locks;
    }
  } catch {
    // ignore restricted contexts
  }
  return null;
}

/**
 * Runs `fn` while holding an exclusive cross-tab Web Lock for `runId`.
 * Returns `{ acquired: false }` immediately if another tab is currently operating on the same run.
 */
export async function withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const locks = getLockManager();
  if (!locks) return { acquired: true, value: await fn() };
  return locks.request(`${LOCK_PREFIX}${runId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) return { acquired: false as const };
    return { acquired: true as const, value: await fn() };
  });
}

/** Non-blocking probe: returns true when another tab currently holds the exclusive lock for `runId`. */
export async function isRunLockedElsewhere(runId: string): Promise<boolean> {
  const locks = getLockManager();
  if (!locks) return false;
  return locks.request(`${LOCK_PREFIX}${runId}`, { ifAvailable: true }, (lock) => !lock);
}

let sharedChannel: BroadcastChannel | null = null;
function getChannel(): BroadcastChannel | null {
  if (sharedChannel) return sharedChannel;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
      return sharedChannel;
    }
  } catch {
    // ignore environments without BroadcastChannel
  }
  return null;
}

export function broadcastRunsChanged(runId?: string, reason?: ReskinSyncEvent['reason']): void {
  const channel = getChannel();
  if (!channel) return;
  const payload: ReskinSyncEvent = { type: 'runs-changed', runId, reason, sender: TAB_ID };
  try { channel.postMessage(payload); } catch { /* channel closed */ }
}

export function subscribeRunsChanged(listener: (event: ReskinSyncEvent) => void): () => void {
  const channel = getChannel();
  if (!channel) return () => {};
  const onMessage = (message: MessageEvent<ReskinSyncEvent>) => {
    const data = message.data;
    if (!data || data.type !== 'runs-changed' || data.sender === TAB_ID) return;
    listener(data);
  };
  channel.addEventListener('message', onMessage);
  return () => channel.removeEventListener('message', onMessage);
}
