/**
 * Returns whether a hostname is a loopback host that is safe to use with the
 * explicit `allow-local-http` test/development policy.
 *
 * A prefix check such as `hostname.startsWith('127.')` is unsafe: it also
 * accepts attacker-controlled DNS names like `127.evil.example`. Only the
 * exact localhost names and valid IPv4 addresses in 127/8 are accepted.
 */
export function isLocalHost(hostname: string) {
  if (hostname === 'localhost' || hostname === '::1') return true;
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts[0] !== '127') return false;
  return parts.slice(1).every((part) => {
    if (!/^\d+$/.test(part)) return false;
    const value = Number(part);
    return value >= 0 && value <= 255;
  });
}
