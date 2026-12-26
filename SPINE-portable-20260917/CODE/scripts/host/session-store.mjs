import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const sha256 = (value) => createHash('sha256').update(value).digest();

export class ProcessSessionStore {
  #bootstrapHash;
  #bootstrapConsumed = false;
  #sessions = new Map();
  #credentials = new Map();
  #credentialOrigins = new Map();
  #providerConfigs = new Map();
  #defaultProviderIds = new Map();
  #providerSelectionPins = new Map();
  #initialProviderConfig;

  constructor(bootstrapToken, initialProviderConfig = null) {
    if (typeof bootstrapToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(bootstrapToken)) {
      throw new Error('bootstrap token must be exactly 256 bits encoded as base64url');
    }
    this.#bootstrapHash = sha256(bootstrapToken);
    this.#initialProviderConfig = initialProviderConfig ? structuredClone(initialProviderConfig) : null;
  }

  #createSession() {
    if (this.#sessions.size >= 128) {
      const oldest = this.#sessions.keys().next().value;
      if (oldest) {
        this.#sessions.delete(oldest);
        this.#credentials.delete(oldest);
        this.#credentialOrigins.delete(oldest);
        this.#providerConfigs.delete(oldest);
        this.#defaultProviderIds.delete(oldest);
        this.#providerSelectionPins.delete(oldest);
      }
    }
    const cookieValue = randomBytes(32).toString('base64url');
    const sessionHash = sha256(cookieValue).toString('hex');
    this.#sessions.set(sessionHash, { createdAt: Date.now() });
    if (this.#initialProviderConfig) {
      const providers = new Map(this.#initialProviderConfig.providers.map((provider) => [validProviderId(provider.providerId), structuredClone(provider)]));
      this.#providerConfigs.set(sessionHash, providers);
      if (this.#initialProviderConfig.defaultProviderId !== null) this.#defaultProviderIds.set(sessionHash, validProviderId(this.#initialProviderConfig.defaultProviderId));
    }
    return { ok: true, cookieValue };
  }

  redeemBootstrapToken(candidate) {
    if (this.#bootstrapConsumed) return { ok: false, code: 'BOOTSTRAP_TOKEN_CONSUMED' };
    if (typeof candidate !== 'string') return { ok: false, code: 'BOOTSTRAP_TOKEN_INVALID' };
    const candidateHash = sha256(candidate);
    if (!timingSafeEqual(this.#bootstrapHash, candidateHash)) return { ok: false, code: 'BOOTSTRAP_TOKEN_INVALID' };
    this.#bootstrapConsumed = true;
    this.#bootstrapHash.fill(0);
    return this.#createSession();
  }

  issueLoopbackSession() {
    return this.#createSession();
  }

  resolveSession(cookieValue) {
    if (typeof cookieValue !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(cookieValue)) return null;
    const sessionHash = sha256(cookieValue).toString('hex');
    return this.#sessions.has(sessionHash) ? sessionHash : null;
  }

  /** `endpointOrigin` is the address the key was supplied for; null binds it to none. */
  setCredential(sessionHash, providerId, credential, endpointOrigin = null) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const normalizedProviderId = validProviderId(providerId);
    const values = this.#credentials.get(sessionHash) ?? new Map();
    values.set(normalizedProviderId, credential);
    this.#credentials.set(sessionHash, values);
    const origins = this.#credentialOrigins.get(sessionHash) ?? new Map();
    origins.set(normalizedProviderId, typeof endpointOrigin === 'string' ? endpointOrigin : null);
    this.#credentialOrigins.set(sessionHash, origins);
    this.invalidateProviderSelections(sessionHash);
    return { providerId: normalizedProviderId, configured: true, length: Buffer.byteLength(credential, 'utf8'), fingerprint: createHash('sha256').update(credential).digest('hex').slice(0, 12) };
  }

  clearCredential(sessionHash, providerId) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const normalizedProviderId = validProviderId(providerId);
    const values = this.#credentials.get(sessionHash);
    const value = values?.get(normalizedProviderId);
    if (typeof value === 'string') {
      const disposable = Buffer.from(value, 'utf8');
      disposable.fill(0);
    }
    values?.delete(normalizedProviderId);
    if (values?.size === 0) this.#credentials.delete(sessionHash);
    const origins = this.#credentialOrigins.get(sessionHash);
    origins?.delete(normalizedProviderId);
    if (origins?.size === 0) this.#credentialOrigins.delete(sessionHash);
    this.invalidateProviderSelections(sessionHash);
  }

  readCredentialEndpointOrigin(sessionHash, providerId) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    return this.#credentialOrigins.get(sessionHash)?.get(validProviderId(providerId)) ?? null;
  }

  credentialStatus(sessionHash, providerId) {
    const normalizedProviderId = validProviderId(providerId);
    const value = this.#credentials.get(sessionHash)?.get(normalizedProviderId);
    return { providerId: normalizedProviderId, configured: typeof value === 'string', length: typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : 0 };
  }

  credentialStatuses(sessionHash) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    return [...(this.#credentials.get(sessionHash)?.entries() ?? [])]
      .map(([providerId, value]) => ({ providerId, configured: true, length: Buffer.byteLength(value, 'utf8') }))
      .sort((left, right) => left.providerId.localeCompare(right.providerId));
  }

  readCredential(sessionHash, providerId) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const value = this.#credentials.get(sessionHash)?.get(validProviderId(providerId));
    return typeof value === 'string' ? value : null;
  }

  setProviderConfigs(sessionHash, providers, defaultProviderId = null) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    if (!Array.isArray(providers)) throw new Error('provider configs are invalid');
    const values = new Map(providers.map((provider) => [validProviderId(provider.providerId), structuredClone(provider)]));
    if (defaultProviderId !== null) {
      const normalizedDefaultProviderId = validProviderId(defaultProviderId);
      if (!values.has(normalizedDefaultProviderId)) throw new Error('default provider is invalid');
      this.#defaultProviderIds.set(sessionHash, normalizedDefaultProviderId);
    } else {
      this.#defaultProviderIds.delete(sessionHash);
    }
    this.#providerConfigs.set(sessionHash, values);
    return { providerCount: values.size, ...this.invalidateProviderSelections(sessionHash) };
  }

  defaultProviderId(sessionHash) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    return this.#defaultProviderIds.get(sessionHash) ?? null;
  }

  providerConfigs(sessionHash) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    return [...(this.#providerConfigs.get(sessionHash)?.values() ?? [])]
      .map((provider) => structuredClone(provider))
      .sort((left, right) => left.providerId.localeCompare(right.providerId));
  }

  readProviderConfig(sessionHash, providerId) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const provider = this.#providerConfigs.get(sessionHash)?.get(validProviderId(providerId));
    return provider ? structuredClone(provider) : null;
  }

  pinProviderSelection(sessionHash, evidenceRef, pin) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const normalizedEvidenceRef = validPinValue(evidenceRef, 'evidence ref');
    const normalizedPin = validProviderSelectionPin(pin);
    const values = this.#providerSelectionPins.get(sessionHash) ?? new Map();
    values.set(normalizedEvidenceRef, structuredClone(normalizedPin));
    this.#providerSelectionPins.set(sessionHash, values);
  }

  isProviderSelectionPinned(sessionHash, evidenceRef, profileId) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    return this.#providerSelectionPins.get(sessionHash)?.get(evidenceRef)?.profile?.profileId === profileId;
  }

  readProviderSelectionPin(sessionHash, evidenceRef) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const pin = this.#providerSelectionPins.get(sessionHash)?.get(validPinValue(evidenceRef, 'evidence ref'));
    return pin ? structuredClone(pin) : null;
  }

  invalidateProviderSelections(sessionHash) {
    if (!this.#sessions.has(sessionHash)) throw new Error('unknown session');
    const invalidated = this.#providerSelectionPins.get(sessionHash)?.size ?? 0;
    this.#providerSelectionPins.delete(sessionHash);
    return { invalidated };
  }
}

function validProviderId(value) {
  if (typeof value !== 'string') throw new Error('provider id is invalid');
  const normalized = value.trim();
  if (!normalized || normalized.length > 200 || /[\r\n]/u.test(normalized)) throw new Error('provider id is invalid');
  return normalized;
}

function validPinValue(value, field) {
  if (typeof value !== 'string') throw new Error(`${field} is invalid`);
  const normalized = value.trim();
  if (!normalized || normalized.length > 256 || /[\r\n]/u.test(normalized)) throw new Error(`${field} is invalid`);
  return normalized;
}

function validProviderSelectionPin(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !value.selection || !value.profile) throw new Error('provider selection pin is invalid');
  validPinValue(value.profile.profileId, 'profile id');
  validProviderId(value.selection.providerId);
  return value;
}

export function parseCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const segment of header.split(';')) {
    const separator = segment.indexOf('=');
    if (separator < 0) continue;
    if (segment.slice(0, separator).trim() === name) return segment.slice(separator + 1).trim();
  }
  return null;
}
