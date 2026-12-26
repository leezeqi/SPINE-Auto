import CryptoJS from 'crypto-js';
import {
  API_SECRET_INSTALL_STORAGE_KEY,
  API_SECRET_STORAGE_KEY,
  API_SECRET_V3_STORAGE_KEY,
  API_SETTINGS_MAX_KEY_LENGTH,
} from './defaults';

export type SecretVaultErrorCode =
  | 'not_found'
  | 'invalid_input'
  | 'storage_denied'
  | 'crypto_unavailable'
  | 'corrupted'
  | 'migration_failed'
  | 'unsupported_version'
  | 'rollback_failed';

export type SecretVaultResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: SecretVaultErrorCode; message: string };

export interface SecretVaultInspection {
  version: 3 | 0;
  algorithm: 'aes-256-cbc+hmac-sha256' | 'none';
  providerIds: string[];
  status: 'empty' | 'ok' | 'error';
  errorCode?: SecretVaultErrorCode;
}

export interface ProviderSecretVault {
  /** Compatibility projection used by existing synchronous callers. */
  hasSecret(providerId: string): boolean;
  saveSecret(providerId: string, apiKey: string): void;
  readSecret(providerId: string): string | undefined;
  clearSecret(providerId: string): void;

  inspect(): SecretVaultInspection;
  /** Read stored IDs without migrating or rewriting the Vault. */
  listProviderIdsResult(): SecretVaultResult<string[]>;
  hasSecretResult(providerId: string): SecretVaultResult<boolean>;
  saveSecretResult(providerId: string, apiKey: string): SecretVaultResult<void>;
  readSecretResult(providerId: string): SecretVaultResult<string | undefined>;
  clearSecretResult(providerId: string): SecretVaultResult<void>;
  createSnapshot(): SecretVaultSnapshot;
  restore(snapshot: SecretVaultSnapshot): SecretVaultResult<void>;
}

/** Opaque in-memory snapshot; JSON.stringify intentionally reveals no fields. */
export class SecretVaultSnapshot {
  readonly #values: Readonly<Record<string, string | null>>;

  constructor(values: Record<string, string | null>) {
    this.#values = Object.freeze({ ...values });
  }

  read(key: string) {
    return this.#values[key] ?? null;
  }

  keys() {
    return Object.keys(this.#values);
  }
}

interface VaultEntry {
  salt: string;
  iv: string;
  ciphertext: string;
  mac: string;
  updatedAt: string;
}

interface VaultRecord {
  version: 3;
  algorithm: 'aes-256-cbc+hmac-sha256';
  entries: Record<string, VaultEntry>;
}

interface InstallRecord {
  version: 1;
  material: string;
}

const LEGACY_CRYPTOJS_PREFIX = 'gct:v2:';
const LEGACY_BASE64_PREFIX = 'gct:v1:';
const LEGACY_CRYPTOJS_KEY = 'GifCreateTools.ApiSettings.SecretVault.v2';
const INSTALL_VERSION = 1 as const;
const VAULT_VERSION = 3 as const;
const ALGORITHM = 'aes-256-cbc+hmac-sha256' as const;

export class BrowserProviderSecretVault implements ProviderSecretVault {
  private readonly storage: Storage;

  constructor(storage: Storage = window.localStorage) {
    this.storage = storage;
  }

  hasSecret(providerId: string): boolean {
    const result = this.readSecretResult(providerId);
    return result.ok && Boolean(result.value);
  }

  saveSecret(providerId: string, apiKey: string): void {
    const result = this.saveSecretResult(providerId, apiKey);
    if (!result.ok) throw new Error(result.message);
  }

  readSecret(providerId: string): string | undefined {
    const result = this.readSecretResult(providerId);
    return result.ok ? result.value : undefined;
  }

  clearSecret(providerId: string): void {
    const result = this.clearSecretResult(providerId);
    if (!result.ok) throw new Error(result.message);
  }

  inspect(): SecretVaultInspection {
    try {
      const rawV3 = this.safeGet(API_SECRET_V3_STORAGE_KEY);
      const record = this.loadOrMigrate();
      const ids = Object.keys(record.entries).sort();
      if (rawV3 || ids.length) {
        const material = this.readInstallMaterial();
        for (const providerId of ids) decryptEntry(providerId, record.entries[providerId]!, material);
      }
      return {
        version: ids.length ? VAULT_VERSION : 0,
        algorithm: ids.length ? ALGORITHM : 'none',
        providerIds: ids,
        status: ids.length ? 'ok' : 'empty',
      };
    } catch (error) {
      const failure = asVaultFailure(error);
      return {
        version: 0,
        algorithm: 'none',
        providerIds: [],
        status: 'error',
        errorCode: failure.code,
      };
    }
  }

  listProviderIdsResult(): SecretVaultResult<string[]> {
    try {
      const rawV3 = this.safeGet(API_SECRET_V3_STORAGE_KEY);
      if (rawV3) {
        const record = parseVaultRecord(rawV3);
        const material = this.readInstallMaterial();
        for (const [providerId, entry] of Object.entries(record.entries)) {
          decryptEntry(providerId, entry, material);
        }
        return { ok: true, value: Object.keys(record.entries).sort() };
      }
      const legacyRaw = this.safeGet(API_SECRET_STORAGE_KEY);
      if (!legacyRaw) return { ok: true, value: [] };
      const legacy = parseLegacyMap(legacyRaw);
      for (const [providerId, encoded] of Object.entries(legacy)) {
        const validProvider = validateProviderId(providerId);
        const normalized = validProvider.ok ? normalizeSecret(decodeLegacySecret(encoded)) : validProvider;
        if (!validProvider.ok || !normalized.ok) {
          throw vaultError('migration_failed', '旧 API Key 数据无法安全校验。');
        }
      }
      return { ok: true, value: Object.keys(legacy).sort() };
    } catch (error) {
      return asVaultFailure(error);
    }
  }

  hasSecretResult(providerId: string): SecretVaultResult<boolean> {
    const validated = validateProviderId(providerId);
    if (!validated.ok) return validated;
    const read = this.readSecretResult(validated.value);
    if (!read.ok) return read as SecretVaultResult<boolean>;
    return { ok: true, value: Boolean(read.value) };
  }

  saveSecretResult(providerId: string, apiKey: string): SecretVaultResult<void> {
    const validProvider = validateProviderId(providerId);
    if (!validProvider.ok) return validProvider;
    const normalized = normalizeSecret(apiKey);
    if (!normalized.ok) return normalized;

    let snapshot: SecretVaultSnapshot | undefined;
    try {
      snapshot = this.createSnapshot();
      const hadV3Record = Boolean(this.safeGet(API_SECRET_V3_STORAGE_KEY));
      const current = this.loadOrMigrate();
      const material = this.readOrCreateInstallMaterial(hadV3Record);
      const updatedAt = new Date().toISOString();
      const entry = encryptEntry(validProvider.value, normalized.value, material, updatedAt);
      this.writeRecord({
        version: VAULT_VERSION,
        algorithm: ALGORITHM,
        entries: { ...current.entries, [validProvider.value]: entry },
      });
      const readback = this.readSecretResult(validProvider.value);
      if (!readback.ok || readback.value !== normalized.value) {
        const restored = this.restore(snapshot);
        if (!restored.ok) return restored;
        return failure('corrupted', 'API Key 写入后校验失败，旧数据未被安全确认。');
      }
      return { ok: true, value: undefined };
    } catch (error) {
      if (snapshot) {
        const restored = this.restore(snapshot);
        if (!restored.ok) return restored;
      }
      return asVaultFailure(error);
    }
  }

  readSecretResult(providerId: string): SecretVaultResult<string | undefined> {
    const validProvider = validateProviderId(providerId);
    if (!validProvider.ok) return validProvider;
    try {
      const record = this.loadOrMigrate();
      const entry = record.entries[validProvider.value];
      if (!entry) return { ok: true, value: undefined };
      const material = this.readInstallMaterial();
      return { ok: true, value: decryptEntry(validProvider.value, entry, material) };
    } catch (error) {
      return asVaultFailure(error);
    }
  }

  clearSecretResult(providerId: string): SecretVaultResult<void> {
    const validProvider = validateProviderId(providerId);
    if (!validProvider.ok) return validProvider;
    let snapshot: SecretVaultSnapshot | undefined;
    try {
      snapshot = this.createSnapshot();
      const hadV3Record = Boolean(this.safeGet(API_SECRET_V3_STORAGE_KEY));
      const current = this.loadOrMigrate();
      if (hadV3Record) this.readInstallMaterial();
      if (!current.entries[validProvider.value]) return { ok: true, value: undefined };
      const entries = { ...current.entries };
      delete entries[validProvider.value];
      this.writeRecord({ version: VAULT_VERSION, algorithm: ALGORITHM, entries });
      const readback = this.loadOrMigrate().entries[validProvider.value];
      if (readback) {
        const restored = this.restore(snapshot);
        if (!restored.ok) return restored;
        return failure('corrupted', 'API Key 清除后仍可读取，已阻断后续操作。');
      }
      return { ok: true, value: undefined };
    } catch (error) {
      if (snapshot) {
        const restored = this.restore(snapshot);
        if (!restored.ok) return restored;
      }
      return asVaultFailure(error);
    }
  }

  createSnapshot(): SecretVaultSnapshot {
    const keys = [API_SECRET_INSTALL_STORAGE_KEY, API_SECRET_V3_STORAGE_KEY, API_SECRET_STORAGE_KEY];
    const values: Record<string, string | null> = {};
    for (const key of keys) values[key] = this.safeGet(key);
    return new SecretVaultSnapshot(values);
  }

  restore(snapshot: SecretVaultSnapshot): SecretVaultResult<void> {
    try {
      for (const key of snapshot.keys()) {
        const value = snapshot.read(key);
        if (value === null) this.storage.removeItem(key);
        else this.storage.setItem(key, value);
      }
      for (const key of snapshot.keys()) {
        if (this.storage.getItem(key) !== snapshot.read(key)) {
          return failure('rollback_failed', 'API Key Vault 回滚回读失败，请停止保存并重新加载页面。');
        }
      }
      return { ok: true, value: undefined };
    } catch {
      return failure('rollback_failed', 'API Key Vault 回滚失败，请停止保存并重新加载页面。');
    }
  }

  private loadOrMigrate(): VaultRecord {
    const raw = this.safeGet(API_SECRET_V3_STORAGE_KEY);
    if (raw) return parseVaultRecord(raw);

    const legacyRaw = this.safeGet(API_SECRET_STORAGE_KEY);
    if (!legacyRaw) return emptyRecord();
    const legacy = parseLegacyMap(legacyRaw);
    const migrationSnapshot = this.createSnapshot();
    try {
      const entries: Record<string, VaultEntry> = {};
      // Legacy entries are not yet part of a v3 record, so a first migration
      // may create the per-install wrapping material.  The "existing entries"
      // guard is reserved for v3 records: if those exist and material vanished,
      // reading must fail closed instead of silently generating a new key.
      const material = this.readOrCreateInstallMaterial(false);
      for (const [providerId, encoded] of Object.entries(legacy)) {
        const value = decodeLegacySecret(encoded);
        const validProvider = validateProviderId(providerId);
        const normalized = normalizeSecret(value);
        if (!validProvider.ok || !normalized.ok) {
          throw vaultError('migration_failed', '旧 API Key 数据无法安全迁移。');
        }
        entries[validProvider.value] = encryptEntry(
          validProvider.value,
          normalized.value,
          material,
          new Date().toISOString(),
        );
      }
      const migrated = { version: VAULT_VERSION, algorithm: ALGORITHM, entries } satisfies VaultRecord;
      this.writeRecord(migrated);
      // Read the actual persisted record back before deleting the only legacy
      // copy.  A storage adapter may accept a write and still return a
      // truncated/transformed value; fail closed while the old record remains.
      const persisted = parseVaultRecord(this.safeGet(API_SECRET_V3_STORAGE_KEY) ?? '');
      const persistedMaterial = this.readInstallMaterial();
      for (const providerId of Object.keys(persisted.entries)) {
        const check = decryptEntry(providerId, persisted.entries[providerId]!, persistedMaterial);
        if (!check) throw new Error('readback');
      }
      this.storage.removeItem(API_SECRET_STORAGE_KEY);
      return persisted;
    } catch (error) {
      const restored = this.restore(migrationSnapshot);
      if (!restored.ok) throw vaultError('rollback_failed', restored.message);
      if (isVaultFailure(error) && error.code === 'migration_failed') throw error;
      throw vaultError('migration_failed', '旧 API Key 迁移回读失败。');
    }
  }

  private readOrCreateInstallMaterial(hasExistingEntries: boolean): string {
    const raw = this.safeGet(API_SECRET_INSTALL_STORAGE_KEY);
    if (raw) {
      const parsed = parseInstallRecord(raw);
      if (!parsed.material) throw vaultError('corrupted', 'API Key Vault 安装材料为空。');
      return parsed.material;
    }
    if (hasExistingEntries) {
      throw vaultError('corrupted', 'API Key Vault 安装材料缺失，已阻断读取。');
    }
    const material = randomBase64(32);
    this.safeSet(
      API_SECRET_INSTALL_STORAGE_KEY,
      JSON.stringify({ version: INSTALL_VERSION, material } satisfies InstallRecord),
    );
    const readback = this.safeGet(API_SECRET_INSTALL_STORAGE_KEY);
    if (!readback) throw vaultError('storage_denied', 'API Key Vault 安装材料写入后无法回读。');
    const persisted = parseInstallRecord(readback);
    if (persisted.material !== material) throw vaultError('corrupted', 'API Key Vault 安装材料回读不一致。');
    return persisted.material;
  }

  private readInstallMaterial(): string {
    const raw = this.safeGet(API_SECRET_INSTALL_STORAGE_KEY);
    if (!raw) throw vaultError('corrupted', 'API Key Vault 安装材料缺失，已阻断读取。');
    return parseInstallRecord(raw).material;
  }

  private writeRecord(record: VaultRecord) {
    this.safeSet(API_SECRET_V3_STORAGE_KEY, JSON.stringify(record));
  }

  private safeGet(key: string) {
    try {
      return this.storage.getItem(key);
    } catch {
      throw vaultError('storage_denied', '浏览器存储不可用，无法访问本地 API Key。');
    }
  }

  private safeSet(key: string, value: string) {
    try {
      this.storage.setItem(key, value);
    } catch {
      throw vaultError('storage_denied', '浏览器存储不可用，无法保存本地 API Key。');
    }
  }
}

function emptyRecord(): VaultRecord {
  return { version: VAULT_VERSION, algorithm: ALGORITHM, entries: {} };
}

function parseVaultRecord(raw: string): VaultRecord {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw vaultError('corrupted', 'API Key Vault 数据损坏。');
  }
  if (!isRecord(value)) throw vaultError('corrupted', 'API Key Vault 根结构无效。');
  if (value.version !== VAULT_VERSION || value.algorithm !== ALGORITHM) {
    throw vaultError('unsupported_version', 'API Key Vault 版本不受支持。');
  }
  if (!isRecord(value.entries)) throw vaultError('corrupted', 'API Key Vault 条目结构无效。');
  const entries: Record<string, VaultEntry> = {};
  for (const [providerId, rawEntry] of Object.entries(value.entries)) {
    const validProvider = validateProviderId(providerId);
    if (!validProvider.ok || !isVaultEntry(rawEntry)) {
      throw vaultError('corrupted', 'API Key Vault 条目损坏。');
    }
    entries[providerId] = rawEntry;
  }
  return { version: VAULT_VERSION, algorithm: ALGORITHM, entries };
}

function parseInstallRecord(raw: string): InstallRecord {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw vaultError('corrupted', 'API Key Vault 安装材料损坏。');
  }
  if (!isRecord(value) || value.version !== INSTALL_VERSION || typeof value.material !== 'string') {
    throw vaultError('unsupported_version', 'API Key Vault 安装材料版本不受支持。');
  }
  if (!decodeBytes(value.material, 32)) {
    throw vaultError('corrupted', 'API Key Vault 安装材料长度无效。');
  }
  return { version: INSTALL_VERSION, material: value.material };
}

function parseLegacyMap(raw: string): Record<string, string> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw vaultError('migration_failed', '旧 API Key 数据无法解析。');
  }
  if (!isRecord(value)) throw vaultError('migration_failed', '旧 API Key 数据结构无效。');
  const entries = Object.entries(value);
  if (entries.some(([, item]) => typeof item !== 'string')) {
    throw vaultError('migration_failed', '旧 API Key 数据包含无效条目。');
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function decodeLegacySecret(value: string) {
  if (value.startsWith(LEGACY_BASE64_PREFIX)) {
    const decoded = decodeUtf8(value.slice(LEGACY_BASE64_PREFIX.length));
    if (!decoded) throw vaultError('migration_failed', '旧 Base64 API Key 无法解码。');
    return decoded;
  }
  if (value.startsWith(LEGACY_CRYPTOJS_PREFIX)) {
    try {
      const decoded = CryptoJS.AES.decrypt(value.slice(LEGACY_CRYPTOJS_PREFIX.length), LEGACY_CRYPTOJS_KEY).toString(
        CryptoJS.enc.Utf8,
      );
      if (!decoded) throw new Error('empty');
      return decoded;
    } catch {
      throw vaultError('migration_failed', '旧加密 API Key 无法解密。');
    }
  }
  return value;
}

function encryptEntry(providerId: string, secret: string, material: string, updatedAt: string): VaultEntry {
  const salt = randomBase64(16);
  const iv = randomBase64(16);
  const encryptionKey = deriveKey(material, providerId, salt, 'enc');
  const macKey = deriveKey(material, providerId, salt, 'mac');
  const ivWordArray = CryptoJS.enc.Base64.parse(iv);
  const encrypted = CryptoJS.AES.encrypt(secret, encryptionKey, {
    iv: ivWordArray,
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  });
  const ciphertext = CryptoJS.enc.Base64.stringify(encrypted.ciphertext);
  const mac = CryptoJS.enc.Base64.stringify(
    CryptoJS.HmacSHA256(macPayload(providerId, salt, iv, ciphertext, updatedAt), macKey),
  );
  return { salt, iv, ciphertext, mac, updatedAt };
}

function decryptEntry(providerId: string, entry: VaultEntry, material: string): string {
  const salt = decodeBytes(entry.salt, 16);
  const iv = decodeBytes(entry.iv, 16);
  const ciphertext = decodeBytes(entry.ciphertext);
  const expectedMac = decodeBytes(entry.mac, 32);
  if (!salt || !iv || !ciphertext || !expectedMac || !isIsoDate(entry.updatedAt)) {
    throw vaultError('corrupted', 'API Key Vault 条目字段损坏。');
  }
  const macKey = deriveKey(material, providerId, entry.salt, 'mac');
  const actualMac = CryptoJS.HmacSHA256(
    macPayload(providerId, entry.salt, entry.iv, entry.ciphertext, entry.updatedAt),
    macKey,
  );
  if (!constantTimeEqual(actualMac, CryptoJS.enc.Base64.parse(entry.mac))) {
    throw vaultError('corrupted', 'API Key Vault 完整性校验失败。');
  }
  try {
    const decrypted = CryptoJS.AES.decrypt(entry.ciphertext, deriveKey(material, providerId, entry.salt, 'enc'), {
      iv: CryptoJS.enc.Base64.parse(entry.iv),
      mode: CryptoJS.mode.CBC,
      padding: CryptoJS.pad.Pkcs7,
    }).toString(CryptoJS.enc.Utf8);
    const normalized = normalizeSecret(decrypted);
    if (!normalized.ok) throw vaultError('corrupted', 'API Key Vault 明文校验失败。');
    return normalized.value;
  } catch (error) {
    if (isVaultFailure(error)) throw error;
    throw vaultError('corrupted', 'API Key Vault 解密失败。');
  }
}

function deriveKey(material: string, providerId: string, salt: string, purpose: 'enc' | 'mac') {
  const materialWordArray = CryptoJS.enc.Base64.parse(material);
  return CryptoJS.HmacSHA256(`gct.apiSecrets.v3|${purpose}|${providerId}|${salt}`, materialWordArray);
}

function macPayload(providerId: string, salt: string, iv: string, ciphertext: string, updatedAt: string) {
  return [
    String(VAULT_VERSION),
    providerId,
    salt,
    iv,
    ciphertext,
    updatedAt,
  ]
    .map((value) => `${value.length}:${value}`)
    .join('|');
}

function constantTimeEqual(left: CryptoJS.lib.WordArray, right: CryptoJS.lib.WordArray) {
  const leftBytes = wordArrayBytes(left);
  const rightBytes = wordArrayBytes(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let difference = leftBytes.length ^ rightBytes.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

function randomBase64(byteLength: number) {
  const source = globalThis.crypto;
  if (!source?.getRandomValues) throw vaultError('crypto_unavailable', '当前浏览器没有可用的安全随机源。');
  const bytes = new Uint8Array(byteLength);
  source.getRandomValues(bytes);
  return CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(bytesToHex(bytes)));
}

function decodeBytes(value: string, expectedLength?: number): Uint8Array | null {
  try {
    const wordArray = CryptoJS.enc.Base64.parse(value);
    const bytes = wordArrayBytes(wordArray);
    return expectedLength === undefined || bytes.length === expectedLength ? bytes : null;
  } catch {
    return null;
  }
}

function decodeUtf8(value: string): string | null {
  const bytes = decodeBytes(value);
  if (!bytes) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function wordArrayBytes(wordArray: CryptoJS.lib.WordArray) {
  const bytes = new Uint8Array(wordArray.sigBytes);
  for (let index = 0; index < wordArray.sigBytes; index += 1) {
    bytes[index] = (wordArray.words[index >>> 2]! >>> (24 - (index % 4) * 8)) & 0xff;
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeSecret(value: string): SecretVaultResult<string> {
  const normalized = value.trim();
  if (!normalized || normalized.length > API_SETTINGS_MAX_KEY_LENGTH || /[\r\n]/.test(normalized)) {
    return failure('invalid_input', 'API Key 不能为空、不能换行且长度不能超过 4096 个字符。');
  }
  return { ok: true, value: normalized };
}

function validateProviderId(value: string): SecretVaultResult<string> {
  const normalized = value.trim();
  if (!normalized || normalized.length > 200 || /[\r\n]/.test(normalized)) {
    return failure('invalid_input', 'Provider ID 无效。');
  }
  return { ok: true, value: normalized };
}

function isVaultEntry(value: unknown): value is VaultEntry {
  return (
    isRecord(value) &&
    typeof value.salt === 'string' &&
    typeof value.iv === 'string' &&
    typeof value.ciphertext === 'string' &&
    typeof value.mac === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

function isIsoDate(value: string) {
  return Number.isFinite(Date.parse(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function vaultError(code: SecretVaultErrorCode, message: string) {
  return Object.assign(new Error(message), { code });
}

function isVaultFailure(value: unknown): value is Error & { code: SecretVaultErrorCode } {
  return value instanceof Error && typeof (value as { code?: unknown }).code === 'string';
}

function failure<T>(code: SecretVaultErrorCode, message: string): SecretVaultResult<T> {
  return { ok: false, code, message };
}

function asVaultFailure(
  value: unknown,
): Extract<SecretVaultResult<never>, { ok: false }> {
  if (isVaultFailure(value)) return { ok: false, code: value.code, message: value.message };
  return { ok: false, code: 'corrupted', message: 'API Key Vault 操作失败，未读取任何明文。' };
}

/**
 * Reads local-only masked key fingerprints from BrowserProviderSecretVault for UI disambiguation.
 * Full secrets never leave this function; returns empty map if localStorage is inaccessible.
 */
export function readLocalProviderFingerprints(providerIds?: Iterable<string>): Record<string, string> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const vault = new BrowserProviderSecretVault(window.localStorage);
    const ids = providerIds
      ? [...providerIds]
      : (() => {
          const listed = vault.listProviderIdsResult();
          return listed.ok ? listed.value : [];
        })();
    const out: Record<string, string> = {};
    for (const id of ids) {
      if (!id || id === 'idraw-personal' || id === 'idraw') continue;
      const res = vault.readSecretResult(id);
      if (res.ok && res.value) {
        const trimmed = res.value.trim();
        if (!trimmed) continue;
        const masked =
          trimmed.length <= 8
            ? '已配Key'
            : `${trimmed.slice(0, trimmed.startsWith('AIza') ? 4 : 3)}…${trimmed.slice(-4)}`;
        if (masked) out[id] = masked;
      }
    }
    return out;
  } catch {
    return {};
  }
}
