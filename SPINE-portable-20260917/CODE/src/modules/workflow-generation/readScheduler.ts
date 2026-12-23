/** Shared read-only pacing. Mutation/Provider issue calls never enter a retry loop. */
export const WORKFLOW_POLL_MS = 4000;
const READ_SPACING_MS = 200, MAX_BACKOFF_MS = 60000;
let nextReadAt = 0, backoffUntil = 0, rateFailures = 0;
let turn: Promise<void> = Promise.resolve();
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
export async function workflowRead(fetchRead: () => Promise<Response>): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let release!: () => void;
    const previous = turn; turn = new Promise<void>(resolve => { release = resolve; });
    let response: Response;
    await previous;
    try {
      const delay = Math.max(nextReadAt, backoffUntil) - Date.now(); if (delay > 0) await wait(delay);
      nextReadAt = Date.now() + READ_SPACING_MS;
      response = await fetchRead();
      if (response.status === 429) {
        rateFailures++;
        const retry = response.headers.get('Retry-After'), seconds = retry ? Number(retry) : NaN;
        const hinted = retry ? Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retry) - Date.now() : 0;
        backoffUntil = Date.now() + Math.max(Math.min(MAX_BACKOFF_MS, WORKFLOW_POLL_MS * 2 ** Math.min(rateFailures - 1, 4)), Number.isFinite(hinted) ? Math.max(0, hinted) : 0);
      } else if (response.ok) { rateFailures = 0; backoffUntil = 0; }
    } finally { release(); }
    if (response.status !== 429 || attempt >= 4) return response;
    await response.body?.cancel();
  }
}
