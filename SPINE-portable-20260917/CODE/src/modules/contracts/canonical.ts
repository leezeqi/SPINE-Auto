import { fail, hash, type JsonRecord } from './validation.ts';

const encoder = new TextEncoder();

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('canonical-number-invalid', '$', 'non-finite numbers are forbidden');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value !== 'object' || value === undefined) fail('canonical-value-invalid', '$', 'unsupported JSON value');
  const source = value as JsonRecord;
  return `{${Object.keys(source).sort(compareUnicodeCodePoints).map((key) => {
    if (source[key] === undefined) fail('canonical-undefined-invalid', `$.${key}`, 'undefined is forbidden');
    return `${JSON.stringify(key)}:${canonicalJson(source[key])}`;
  }).join(',')}}`;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return `sha256-${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
export function requireHash(value: unknown): string { return hash(value, '$'); }
export async function hashCanonical(value: unknown): Promise<string> {
  return sha256Bytes(encoder.encode(canonicalJson(value)));
}
export async function stableTaggedId(tag: string, ...parts: Array<string | number>): Promise<string> {
  if (!tag || parts.some((part) => String(part).includes('\0'))) fail('stable-id-input-invalid', '$', 'tag and parts must be non-empty and contain no NUL');
  return sha256Bytes(encoder.encode([tag, ...parts.map(String)].join('\0')));
}
export function normalizeRelativePath(value: string): string {
  const normalized = value.normalize('NFKC').replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/');
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || parts.some((part) => !part || part === '.' || part === '..')) {
    fail('relative-path-invalid', '$', 'path must be a contained normalized relative path');
  }
  return parts.join('/');
}
export function compareUnicodeCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, (char) => char.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right, (char) => char.codePointAt(0) ?? 0);
  const length = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < length; index += 1) {
    if (leftPoints[index] !== rightPoints[index]) return leftPoints[index]! - rightPoints[index]!;
  }
  return leftPoints.length - rightPoints.length;
}
