import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const MAX_PROVIDER_REQUEST_BYTES = 512 * 1024 * 1024;
const TUN_FAKE_IP_BLOCK = [ipBytes('198.18.0.0'), 15];
const ALLOWED_TUN_FAKE_IP_HOSTS = new Set(['generativelanguage.googleapis.com']);
const WINDOWS_PROXY_CACHE_TTL_MS = 10_000;
let cachedWindowsProxy = { expiresAt: 0, value: null };
const IPV4_BLOCKS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([address, prefix]) => [ipBytes(address), prefix]);
const IPV6_BLOCKS = [
  ['::', 128], ['::1', 128], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001:2::', 48], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
].map(([address, prefix]) => [ipBytes(address), prefix]);

export class ProviderNetworkGuardError extends Error {
  constructor(safeCode) {
    super(safeCode);
    this.name = 'ProviderNetworkGuardError';
    this.safeCode = safeCode;
    this.statusCode = 400;
  }
}

export async function resolvePinnedProviderTarget(resource, options = {}) {
  const endpoint = resource instanceof URL ? new URL(resource) : new URL(String(resource));
  const allowLocalFixture = options.allowLocalFixture === true;
  const hostname = endpoint.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  const localFixture = allowLocalFixture && ['localhost', '127.0.0.1', '::1'].includes(hostname);
  if (endpoint.username || endpoint.password || endpoint.hash || (endpoint.protocol !== 'https:' && !(localFixture && endpoint.protocol === 'http:'))) {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNSUPPORTED');
  }
  if (!localFixture && (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal'))) {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_PRIVATE');
  }
  const ipKind = net.isIP(hostname);
  if (ipKind) {
    if (!localFixture && isPrivateProviderAddress(hostname)) {
      throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_PRIVATE');
    }
    return Object.freeze({ endpoint, address: hostname, family: ipKind, localFixture, proxyUrl: null });
  }
  // When an explicit HTTP/HTTPS proxy (env var or Windows System Proxy) is active for a public
  // HTTPS domain, tunnel TLS end-to-end via HTTP CONNECT (the proxy performs remote DNS so
  // users behind corporate or regional proxies can reach official endpoints like Google Gemini).
  if (!localFixture && endpoint.protocol === 'https:' && options.disableProxy !== true && !options.lookup) {
    const proxyUrl = await resolveHttpsProxyForHost(hostname);
    if (proxyUrl) {
      return Object.freeze({ endpoint, address: null, family: null, localFixture: false, proxyUrl });
    }
  }
  let addresses;
  try {
    addresses = await (options.lookup ?? dns.lookup)(hostname, { all: true, verbatim: true });
  } catch {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNRESOLVED');
  }
  const allowTunFakeIp = !localFixture && endpoint.protocol === 'https:' && ALLOWED_TUN_FAKE_IP_HOSTS.has(hostname);
  if (!Array.isArray(addresses) || addresses.length === 0 || (!localFixture && addresses.some(({ address }) => isPrivateProviderAddress(address) && !(allowTunFakeIp && isTunFakeIpAddress(address))))) {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_PRIVATE');
  }
  const normalized = addresses.map(({ address, family }) => ({ address: String(address), family: Number(family) || net.isIP(String(address)) }));
  const pinned = normalized.find((entry) => entry.family === 4) ?? normalized[0];
  if (!pinned || ![4, 6].includes(pinned.family)) throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNRESOLVED');
  return Object.freeze({ endpoint, address: pinned.address, family: pinned.family, localFixture, proxyUrl: null });
}

export function createPinnedLookup(pinned) {
  const address = String(pinned.address);
  const family = Number(pinned.family);
  if (![4, 6].includes(family) || net.isIP(address) !== family) throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNRESOLVED');
  return (_hostname, lookupOptions, callback) => {
    const options = typeof lookupOptions === 'object' && lookupOptions !== null ? lookupOptions : {};
    if (options.all === true) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
}

export function createGuardedProviderFetch(options = {}) {
  const guardOptions = { allowLocalFixture: options.allowLocalFixture === true, lookup: options.lookup };
  const requestImpl = options.requestImpl ?? executePinnedRequest;
  const onProviderIssued = typeof options.onProviderIssued === 'function' ? options.onProviderIssued : null;
  return async (resource, init = {}) => {
    const endpoint = resource instanceof Request ? new URL(resource.url) : new URL(String(resource));
    if (resource instanceof Request && (resource.body !== null || resource.method !== 'GET')) {
      throw new ProviderNetworkGuardError('PROVIDER_REQUEST_OBJECT_UNSUPPORTED');
    }
    const pinned = await resolvePinnedProviderTarget(endpoint, guardOptions);
    const headers = new Headers(init.headers ?? (resource instanceof Request ? resource.headers : undefined));
    for (const name of ['connection', 'content-length', 'host', 'transfer-encoding', 'upgrade']) headers.delete(name);
    const body = await serializeRequestBody(init.body, headers);
    onProviderIssued?.();
    if (pinned.proxyUrl && requestImpl === executePinnedRequest) {
      try {
        return await executeProxiedHttpsRequest({ endpoint, proxyUrl: pinned.proxyUrl, init, headers, body });
      } catch (proxyError) {
        if (!proxyError?.proxyConnectFailed) throw proxyError;
        // If a stale system proxy port is unreachable, fall back to a pinned direct request.
        const directPinned = await resolvePinnedProviderTarget(endpoint, { ...guardOptions, disableProxy: true });
        return requestImpl({ endpoint, pinned: directPinned, init, headers, body });
      }
    }
    return requestImpl({ endpoint, pinned, init, headers, body });
  };
}

function isTunFakeIpAddress(address) {
  const bytes = ipBytes(String(address).toLowerCase().split('%')[0]);
  return Boolean(bytes && bytes.length === 4 && subnetContains(bytes, TUN_FAKE_IP_BLOCK[0], TUN_FAKE_IP_BLOCK[1]));
}

async function resolveHttpsProxyForHost(hostname) {
  const envProxy = (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '').trim();
  if (envProxy) {
    if (matchesBypassRules(hostname, process.env.NO_PROXY || process.env.no_proxy || '')) return null;
    return parseProxyUrl(envProxy);
  }
  if (process.platform === 'win32') {
    const winProxy = await readWindowsSystemProxy();
    if (!winProxy || !winProxy.proxyUrl) return null;
    if (matchesBypassRules(hostname, winProxy.override)) return null;
    return winProxy.proxyUrl;
  }
  return null;
}

function parseProxyUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const normalized = /^https?:\/\//iu.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' || !parsed.hostname) return null;
    return parsed;
  } catch {
    return null;
  }
}

function matchesBypassRules(hostname, rawRules) {
  const host = hostname.toLowerCase();
  const entries = String(rawRules ?? '')
    .split(/[;,]+/u)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  for (const rule of entries) {
    if (rule === '*') return true;
    if (rule === '<local>') {
      if (!host.includes('.')) return true;
      continue;
    }
    const clean = rule.replace(/:\d+$/u, '');
    if (!clean) continue;
    if (clean.startsWith('*.')) {
      const suffix = clean.slice(1);
      if (host.endsWith(suffix) || host === suffix.slice(1)) return true;
    } else if (clean.startsWith('.')) {
      if (host.endsWith(clean) || host === clean.slice(1)) return true;
    } else if (host === clean || host.endsWith(`.${clean}`)) {
      return true;
    }
  }
  return false;
}

async function readWindowsSystemProxy() {
  const now = Date.now();
  if (now < cachedWindowsProxy.expiresAt) return cachedWindowsProxy.value;
  const value = await new Promise((resolve) => {
    const regExe = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\reg.exe`;
    execFile(
      regExe,
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { timeout: 1500, windowsHide: true },
      (error, stdout) => {
        if (error || typeof stdout !== 'string') return resolve(null);
        const enableMatch = stdout.match(/^\s*ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/imu);
        if (!enableMatch || Number.parseInt(enableMatch[1], 16) !== 1) return resolve(null);
        const serverMatch = stdout.match(/^\s*ProxyServer\s+REG_SZ\s+(.+)$/imu);
        if (!serverMatch) return resolve(null);
        const rawServer = serverMatch[1].trim();
        let selected = rawServer;
        if (rawServer.includes('=')) {
          const pairs = Object.fromEntries(
            rawServer.split(';').map((part) => {
              const idx = part.indexOf('=');
              return idx > 0 ? [part.slice(0, idx).trim().toLowerCase(), part.slice(idx + 1).trim()] : ['', ''];
            }),
          );
          selected = pairs.https || pairs.http || '';
        }
        const proxyUrl = parseProxyUrl(selected);
        if (!proxyUrl) return resolve(null);
        const overrideMatch = stdout.match(/^\s*ProxyOverride\s+REG_SZ\s+(.+)$/imu);
        resolve({ proxyUrl, override: overrideMatch ? overrideMatch[1].trim() : '' });
      },
    );
  });
  cachedWindowsProxy = { expiresAt: now + WINDOWS_PROXY_CACHE_TTL_MS, value };
  return value;
}

async function executeProxiedHttpsRequest({ endpoint, proxyUrl, init, headers, body }) {
  if (init.redirect !== undefined && init.redirect !== 'error' && init.redirect !== 'manual') {
    throw new ProviderNetworkGuardError('PROVIDER_REDIRECT_POLICY_INVALID');
  }
  const targetHost = endpoint.hostname.replace(/^\[|\]$/gu, '');
  const targetPort = endpoint.port ? Number(endpoint.port) : 443;
  const authority = `${targetHost}:${targetPort}`;
  const connectHeaders = { Host: authority };
  if (proxyUrl.username || proxyUrl.password) {
    const auth = Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`, 'utf8').toString('base64');
    connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
  }
  const tlsSocket = await new Promise((resolve, reject) => {
    if (init.signal?.aborted) return reject(abortError());
    const connectReq = http.request({
      host: proxyUrl.hostname.replace(/^\[|\]$/gu, ''),
      port: proxyUrl.port ? Number(proxyUrl.port) : 80,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      agent: false,
    });
    const onAbort = () => {
      connectReq.destroy(abortError());
    };
    init.signal?.addEventListener('abort', onAbort, { once: true });
    const cleanupAbort = () => init.signal?.removeEventListener('abort', onAbort);
    connectReq.once('error', (err) => {
      cleanupAbort();
      reject(Object.assign(err, { proxyConnectFailed: ['ECONNREFUSED', 'ENOENT', 'EHOSTUNREACH'].includes(err?.code) }));
    });
    connectReq.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        cleanupAbort();
        socket.destroy();
        reject(new Error(`PROXY_CONNECT_${res.statusCode ?? 502}`));
        return;
      }
      const upgraded = tls.connect({
        socket,
        servername: targetHost,
        rejectUnauthorized: true,
      });
      const onTlsAbort = () => upgraded.destroy(abortError());
      cleanupAbort();
      init.signal?.addEventListener('abort', onTlsAbort, { once: true });
      const cleanupTlsAbort = () => init.signal?.removeEventListener('abort', onTlsAbort);
      upgraded.once('error', (err) => {
        cleanupTlsAbort();
        reject(err);
      });
      upgraded.once('secureConnect', () => {
        cleanupTlsAbort();
        resolve(upgraded);
      });
    });
    connectReq.end();
  });

  const method = String(init.method ?? 'GET').toUpperCase();
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  const requestHeaders = Object.fromEntries(headers.entries());
  requestHeaders.host = endpoint.host;
  return new Promise((resolve, reject) => {
    if (init.signal?.aborted) {
      tlsSocket.destroy();
      return reject(abortError());
    }
    const request = https.request(
      {
        protocol: 'https:',
        hostname: targetHost,
        port: targetPort,
        path: `${endpoint.pathname}${endpoint.search}`,
        method,
        headers: requestHeaders,
        agent: false,
        createConnection: () => tlsSocket,
        ...(init.signal ? { signal: init.signal } : {}),
      },
      (incoming) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
          else if (value !== undefined) responseHeaders.set(name, String(value));
        }
        let responseBody = incoming;
        const contentEncoding = String(incoming.headers['content-encoding'] ?? '').trim().toLowerCase();
        if (contentEncoding === 'gzip') responseBody = incoming.pipe(createGunzip());
        else if (contentEncoding === 'deflate') responseBody = incoming.pipe(createInflate());
        else if (contentEncoding === 'br') responseBody = incoming.pipe(createBrotliDecompress());
        else if (contentEncoding && contentEncoding !== 'identity') {
          incoming.destroy();
          reject(new ProviderNetworkGuardError('PROVIDER_RESPONSE_ENCODING_UNSUPPORTED'));
          return;
        }
        if (contentEncoding && contentEncoding !== 'identity') {
          responseHeaders.delete('content-encoding');
          responseHeaders.delete('content-length');
        }
        resolve(new Response(Readable.toWeb(responseBody), { status: incoming.statusCode ?? 502, statusText: incoming.statusMessage ?? '', headers: responseHeaders }));
      },
    );
    request.once('error', (err) => {
      tlsSocket.destroy();
      reject(err);
    });
    if (body) request.end(body);
    else request.end();
  });
}

export function isPrivateProviderAddress(address) {
  const normalized = String(address).toLowerCase().split('%')[0];
  const bytes = ipBytes(normalized);
  if (!bytes) return true;
  if (bytes.length === 4) return IPV4_BLOCKS.some(([block, prefix]) => subnetContains(bytes, block, prefix));
  if (subnetContains(bytes, ipBytes('::ffff:0:0'), 96)) return isPrivateProviderAddress([...bytes.slice(12)].join('.'));
  return IPV6_BLOCKS.some(([block, prefix]) => subnetContains(bytes, block, prefix));
}

export function buildPinnedRequestOptions(endpoint, pinned, init, headers) {
  const method = String(init.method ?? 'GET').toUpperCase();
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'gzip, deflate, br');
  const requestHeaders = Object.fromEntries(headers.entries());
  requestHeaders.host = endpoint.host;
  return {
    protocol: endpoint.protocol,
    hostname: endpoint.hostname.replace(/^\[|\]$/gu, ''),
    port: endpoint.port || undefined,
    path: `${endpoint.pathname}${endpoint.search}`,
    method,
    headers: requestHeaders,
    agent: false,
    lookup: createPinnedLookup(pinned),
    ...(endpoint.protocol === 'https:' ? { servername: endpoint.hostname.replace(/^\[|\]$/gu, '') } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  };
}

async function executePinnedRequest({ endpoint, pinned, init, headers, body }) {
  if (init.redirect !== undefined && init.redirect !== 'error' && init.redirect !== 'manual') {
    throw new ProviderNetworkGuardError('PROVIDER_REDIRECT_POLICY_INVALID');
  }
  const requestOptions = buildPinnedRequestOptions(endpoint, pinned, init, headers);
  const requestFactory = endpoint.protocol === 'https:' ? https.request : http.request;
  return new Promise((resolve, reject) => {
    if (init.signal?.aborted) return reject(abortError());
    const request = requestFactory(requestOptions, (incoming) => {
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
        else if (value !== undefined) responseHeaders.set(name, String(value));
      }
      let responseBody = incoming;
      const contentEncoding = String(incoming.headers['content-encoding'] ?? '').trim().toLowerCase();
      if (contentEncoding === 'gzip') responseBody = incoming.pipe(createGunzip());
      else if (contentEncoding === 'deflate') responseBody = incoming.pipe(createInflate());
      else if (contentEncoding === 'br') responseBody = incoming.pipe(createBrotliDecompress());
      else if (contentEncoding && contentEncoding !== 'identity') {
        incoming.destroy();
        reject(new ProviderNetworkGuardError('PROVIDER_RESPONSE_ENCODING_UNSUPPORTED'));
        return;
      }
      if (contentEncoding && contentEncoding !== 'identity') {
        responseHeaders.delete('content-encoding');
        responseHeaders.delete('content-length');
      }
      resolve(new Response(Readable.toWeb(responseBody), { status: incoming.statusCode ?? 502, statusText: incoming.statusMessage ?? '', headers: responseHeaders }));
    });
    request.once('error', reject);
    if (body) request.end(body);
    else request.end();
  });
}

async function serializeRequestBody(value, headers) {
  if (value === undefined || value === null) {
    headers.delete('content-length');
    return null;
  }
  let body;
  if (typeof value === 'string') body = Buffer.from(value, 'utf8');
  else if (Buffer.isBuffer(value)) body = value;
  else if (value instanceof Uint8Array) body = Buffer.from(value);
  else if (value instanceof ArrayBuffer) body = Buffer.from(value);
  else if (value instanceof URLSearchParams) {
    body = Buffer.from(value.toString(), 'utf8');
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
  } else if (value instanceof Blob) {
    body = Buffer.from(await value.arrayBuffer());
    if (value.type && !headers.has('content-type')) headers.set('content-type', value.type);
  } else if (value instanceof FormData) body = await serializeFormData(value, headers);
  else throw new ProviderNetworkGuardError('PROVIDER_REQUEST_BODY_UNSUPPORTED');
  if (body.byteLength > MAX_PROVIDER_REQUEST_BYTES) throw new ProviderNetworkGuardError('PROVIDER_REQUEST_BODY_TOO_LARGE');
  headers.set('content-length', String(body.byteLength));
  return body;
}

async function serializeFormData(form, headers) {
  const boundary = `spine-${randomBytes(18).toString('hex')}`;
  const chunks = [];
  for (const [name, value] of form.entries()) {
    const safeName = dispositionValue(name);
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"`, 'utf8'));
    if (typeof value === 'string') {
      chunks.push(Buffer.from(`\r\n\r\n${value}\r\n`, 'utf8'));
    } else {
      const filename = dispositionValue(typeof value.name === 'string' && value.name ? value.name : 'blob');
      const mediaType = /^[\w.+-]+\/[\w.+-]+$/u.test(value.type) ? value.type : 'application/octet-stream';
      chunks.push(Buffer.from(`; filename="${filename}"\r\nContent-Type: ${mediaType}\r\n\r\n`, 'utf8'));
      chunks.push(Buffer.from(await value.arrayBuffer()), Buffer.from('\r\n', 'utf8'));
    }
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  headers.set('content-type', `multipart/form-data; boundary=${boundary}`);
  return Buffer.concat(chunks);
}

function dispositionValue(value) {
  const text = String(value);
  if (/[\x00-\x1f\x7f]/u.test(text)) throw new ProviderNetworkGuardError('PROVIDER_REQUEST_BODY_UNSUPPORTED');
  return text.replace(/["\\]/gu, '_');
}

function ipBytes(address) {
  if (net.isIPv4(address)) return Uint8Array.from(address.split('.').map(Number));
  if (!net.isIPv6(address)) return null;
  let source = address;
  const dotted = source.match(/(?:^|:)(\d+\.\d+\.\d+\.\d+)$/u);
  if (dotted) {
    const octets = dotted[1].split('.').map(Number);
    source = source.slice(0, -dotted[1].length) + `${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = source.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
  const parts = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/iu.test(part))) return null;
  return Uint8Array.from(parts.flatMap((part) => { const value = Number.parseInt(part, 16); return [value >> 8, value & 255]; }));
}

function subnetContains(address, block, prefix) {
  if (!address || !block || address.length !== block.length) return false;
  const wholeBytes = Math.floor(prefix / 8);
  const remainingBits = prefix % 8;
  for (let index = 0; index < wholeBytes; index += 1) if (address[index] !== block[index]) return false;
  if (!remainingBits) return true;
  const mask = (0xff << (8 - remainingBits)) & 0xff;
  return (address[wholeBytes] & mask) === (block[wholeBytes] & mask);
}

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}
