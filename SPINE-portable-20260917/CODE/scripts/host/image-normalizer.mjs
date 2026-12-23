import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function normalizeImportedImage(projectRoot, sourceBytes, mediaType, purpose = 'rgba') {
  const bytes = Buffer.from(sourceBytes); if (bytes.length < 1 || bytes.length > 32 * 1024 * 1024) throw safe('DRAFT_MASTER_IMAGE_SIZE_INVALID');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw safe('DRAFT_MASTER_MEDIA_TYPE_UNSUPPORTED');
  const python = path.resolve(projectRoot, '.toolchain', 'python', 'python.exe'); const script = path.resolve(projectRoot, 'scripts', 'image-normalize.py'); if (!fs.existsSync(python) || !fs.existsSync(script)) throw safe('DRAFT_MASTER_NORMALIZER_UNAVAILABLE', 500);
  if (!['rgba', 'mask-alpha'].includes(purpose)) throw safe('DRAFT_MASTER_NORMALIZE_PURPOSE_INVALID');
  const result = spawnSync(python, [script, mediaType, purpose], { input: bytes, windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, encoding: null });
  if (result.error?.code === 'ETIMEDOUT') throw safe('DRAFT_MASTER_NORMALIZE_TIMEOUT', 408); if (result.status !== 0 || !result.stdout?.length) { const error = safe('DRAFT_MASTER_IMAGE_INVALID'); const detailCode = result.stderr?.toString('utf8').trim(); if (/^[A-Z][A-Z0-9_]{2,80}$/u.test(detailCode ?? '')) error.detailCode = detailCode; throw error; } return Buffer.from(result.stdout);
}

export function detectSupportedImageMediaType(sourceBytes) {
  const bytes = Buffer.from(sourceBytes);
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  throw safe('PROVIDER_RESULT_MEDIA_TYPE_UNSUPPORTED');
}

export function normalizeProviderImage(projectRoot, sourceBytes) {
  return normalizeImportedImage(projectRoot, sourceBytes, detectSupportedImageMediaType(sourceBytes), 'rgba');
}
function safe(code, statusCode = 400) { return Object.assign(new Error(code), { safeCode: code, statusCode }); }
