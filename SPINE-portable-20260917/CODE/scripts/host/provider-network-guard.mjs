import { randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

const MAX_PROVIDER_REQUEST_BYTES = 512 * 1024 * 1024;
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
  if (!localFixture && (hostname === 'localhost' || hostname.endsWith('.localhost'))) {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_PRIVATE');
  }
  let addresses;
  try {
    addresses = net.isIP(hostname)
      ? [{ address: hostname, family: net.isIP(hostname) }]
      : await (options.lookup ?? dns.lookup)(hostname, { all: true, verbatim: true });
  } catch {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNRESOLVED');
  }
  if (!Array.isArray(addresses) || addresses.length === 0 || (!localFixture && addresses.some(({ address }) => isPrivateProviderAddress(address)))) {
    throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_PRIVATE');
  }
  const normalized = addresses.map(({ address, family }) => ({ address: String(address), family: Number(family) || net.isIP(String(address)) }));
  const pinned = normalized.find((entry) => entry.family === 4) ?? normalized[0];
  if (!pinned || ![4, 6].includes(pinned.family)) throw new ProviderNetworkGuardError('PROVIDER_SELECTION_ENDPOINT_UNRESOLVED');
  return Object.freeze({ endpoint, address: pinned.address, family: pinned.family, localFixture });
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
    return requestImpl({ endpoint, pinned, init, headers, body });
  };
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
