// A provider key held in the Host session is bound to the address (origin) it was
// supplied with; the model-list proxy refuses to send it anywhere else.

/** Returns the canonical origin of `value`, or null when it is not a bare https origin (http only for local fixtures). */
export function normalizeEndpointOrigin(value, allowHttp = false) {
  if (typeof value !== 'string' || value.length > 2048 || /[\r\n]/u.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return null;
  if (url.username || url.password) return null;
  return url.origin;
}

/** True only when `baseUrl` points at exactly the origin the key was bound to. */
export function modelListTargetAllowed(boundOrigin, baseUrl) {
  if (typeof boundOrigin !== 'string' || !boundOrigin) return false;
  try { return new URL(baseUrl).origin === boundOrigin; } catch { return false; }
}
