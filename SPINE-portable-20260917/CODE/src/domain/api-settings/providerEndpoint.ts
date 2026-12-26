import type { ModelListContract, ProviderProfileId } from './types.ts';

export function buildCallableEndpoint(
  baseUrl: string,
  operationPath: string,
  profileId?: ProviderProfileId,
) {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = normalizeOperationPath(operationPath);
  if (!normalizedBase) return normalizedPath;

  const baseUrlObject = tryParseUrl(normalizedBase);
  if (!baseUrlObject) return `${normalizedBase}${normalizedPath}`;

  if (hasExplicitOperationVersion(normalizedPath)) {
    return buildExplicitVersionEndpoint(baseUrlObject, normalizedPath);
  }

  const versionedBase = operationVersionRoot(baseUrlObject);
  if (versionedBase) return `${versionedBase}${stripVersionPrefix(normalizedPath)}`;

  const defaultVersion = defaultOperationVersion(profileId);
  return `${normalizedBase}${defaultVersion}${normalizedPath}`;
}

/**
 * Paths to try for the model list, in order. Image requests to an OpenAI-compatible relay already
 * default to /v1 (see buildCallableEndpoint); the model list must too, because relays such as DMXAPI
 * answer a bare /models with their web page. Official Gemini endpoints default to /v1beta.
 * The bare path stays as the fallback.
 */
export function modelListPathCandidates(
  baseUrl: string,
  contract: Pick<ModelListContract, 'contractId' | 'path' | 'modelsUrl'>,
) {
  const path = normalizeOperationPath(contract.path.trim() || '/models');
  if (contract.modelsUrl?.trim() || hasExplicitOperationVersion(path)) return [path];
  if (contract.contractId !== 'openai-model-list-v1' && contract.contractId !== 'gemini-model-list-v1') return [path];
  const base = tryParseUrl(baseUrl.trim());
  if (!base || operationVersionRoot(base)) return [path];
  const prefix = contract.contractId === 'gemini-model-list-v1' ? '/v1beta' : '/v1';
  return [`${prefix}${path}`, path];
}

export const GEMINI_OFFICIAL_BASE_URL = 'https://generativelanguage.googleapis.com';

/**
 * DMXAPI-compatible relays the owner explicitly allowed, matched by exact host name.
 * api.hajimi.chat: added 2026-12-01 at the user's request (their gpt-image-2 relay).
 */
const ALLOWED_DMX_COMPATIBLE_HOSTS = new Set(['api.hajimi.chat']);

export function supportsDmxImageExecution(
  profileId: ProviderProfileId,
  baseUrl: string,
) {
  if (profileId === 'dmxapi') return true;
  if (profileId !== 'openai-compatible') return false;
  try {
    const url = new URL(baseUrl.trim());
    const hostname = url.hostname.toLowerCase();
    return url.protocol === 'https:'
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && (hostname === 'dmxapi.cn' || hostname.endsWith('.dmxapi.cn') || ALLOWED_DMX_COMPATIBLE_HOSTS.has(hostname));
  } catch {
    return false;
  }
}

export function supportsGeminiImageExecution(
  profileId: ProviderProfileId,
  baseUrl: string,
) {
  if (profileId !== 'gemini') return false;
  try {
    const url = new URL(baseUrl.trim());
    return url.protocol === 'https:'
      && Boolean(url.hostname)
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

export function supportsProviderImageExecution(
  profileId: ProviderProfileId,
  baseUrl: string,
  requestCodecId?: string,
) {
  if (supportsDmxImageExecution(profileId, baseUrl)) return true;
  if (supportsGeminiImageExecution(profileId, baseUrl)) {
    return requestCodecId === undefined || requestCodecId === 'gemini-generate-content';
  }
  return false;
}

function normalizeOperationPath(path: string) {
  const trimmed = path.trim() || '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function tryParseUrl(value: string) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function operationVersionRoot(url: URL) {
  const match = url.pathname.replace(/\/+$/, '').match(/^(.*?\/v\d+(?:beta)?)(?:\/.*)?$/i);
  if (!match) return '';
  const next = new URL(url.toString());
  next.pathname = match[1] || '/';
  next.search = '';
  next.hash = '';
  return next.toString().replace(/\/+$/, '');
}

/** DMXAPI also has addresses beside /v1: /api/v3/… (Seedream 5.5) and /mai/v1/… (MAI-Image). */
function hasExplicitOperationVersion(path: string) {
  return /^(?:\/[a-z]+)?\/v\d+(?:beta)?(?:\/|$)/i.test(path);
}

function buildExplicitVersionEndpoint(baseUrl: URL, operationPath: string) {
  const next = new URL(baseUrl.toString());
  const basePath = next.pathname.replace(/\/+$/, '');
  const versionMatch = basePath.match(/^(.*?)(?:\/v\d+(?:beta)?)(?:\/.*)?$/i);
  const prefix = versionMatch?.[1] ?? basePath;
  next.pathname = `${prefix}${operationPath}`.replace(/\/{2,}/g, '/');
  next.search = '';
  next.hash = '';
  return next.toString().replace(/\/+$/, '');
}

function stripVersionPrefix(path: string) {
  const match = path.match(/^\/v\d+(?:beta)?(\/.*)$/i);
  return match?.[1] ?? path;
}

function defaultOperationVersion(profileId?: ProviderProfileId) {
  if (profileId === 'dmxapi' || profileId === 'openai-compatible') return '/v1';
  if (profileId === 'gemini') return '/v1beta';
  return '';
}
