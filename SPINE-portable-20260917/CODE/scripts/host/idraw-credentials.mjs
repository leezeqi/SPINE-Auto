import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_IDRAW_CONFIG_PATH = path.join(os.homedir(), '.idraw-gpt.json');
export const IDRAW_CREDENTIAL_FORMAT = 'windows-dpapi-v1';

/**
 * Shared ~/.idraw-gpt.json credential store (format: windows-dpapi-v1),
 * byte-compatible with the 3D role tool and the workbench relay shim.
 */
export function createIdrawCredentialStore(options = {}) {
  const projectRoot = options.projectRoot ?? DEFAULT_PROJECT_ROOT;
  const configPath = options.configPath ?? DEFAULT_IDRAW_CONFIG_PATH;
  const dpapi = options.dpapi ?? ((mode, bytes) => runWindowsDpapi(projectRoot, mode, bytes));

  function load() {
    if (!fs.existsSync(configPath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      if (raw.format === IDRAW_CREDENTIAL_FORMAT) {
        if (typeof raw.ciphertext !== 'string' || !raw.ciphertext) return null;
        const plain = dpapi('unprotect', Buffer.from(raw.ciphertext, 'base64'));
        const decoded = JSON.parse(Buffer.from(plain).toString('utf8'));
        return normalizeRecord(decoded);
      }
      // Legacy plaintext record (from older 3D tool builds): read-only; upgraded to DPAPI on next save.
      if (!('format' in raw)) return normalizeRecord(raw);
      return null;
    } catch {
      return null;
    }
  }

  function save(record) {
    const normalized = normalizeRecord(record);
    if (!normalized || !normalized.token) throw Object.assign(new Error('PROVIDER_IDRAW_CREDENTIAL_INVALID'), { code: 'PROVIDER_IDRAW_CREDENTIAL_INVALID', statusCode: 400 });
    const plainBytes = Buffer.from(JSON.stringify(normalized), 'utf8');
    const cipherBytes = Buffer.from(dpapi('protect', plainBytes));
    const envelope = JSON.stringify({
      format: IDRAW_CREDENTIAL_FORMAT,
      ciphertext: cipherBytes.toString('base64'),
    });
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    const tmp = `${configPath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, envelope, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, configPath);
    return normalized;
  }

  function clear() {
    try {
      if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    } catch {
      // Best-effort clear.
    }
  }

  function status() {
    const cfg = load();
    if (!cfg || !cfg.token) {
      return {
        loggedIn: false,
        account: '',
        name: '',
        ou: '',
        expireIn: 0,
      };
    }
    return {
      loggedIn: true,
      account: cfg.account,
      name: cfg.name,
      ou: cfg.ou,
      expireIn: cfg.expire_in,
    };
  }

  return { configPath, load, save, clear, status };
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const token = typeof raw.token === 'string' ? raw.token.trim() : '';
  const expireIn = Number(raw.expire_in ?? 0);
  const savedAt = Number(raw.saved_at ?? 0);
  return {
    token,
    expire_in: Number.isFinite(expireIn) ? expireIn : 0,
    account: typeof raw.account === 'string' ? raw.account.trim() : '',
    password: typeof raw.password === 'string' ? raw.password : '',
    ou: typeof raw.ou === 'string' ? raw.ou.trim() : '',
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    ...(Number.isFinite(savedAt) && savedAt > 0 ? { saved_at: savedAt } : {}),
  };
}

function runWindowsDpapi(projectRoot, mode, bytes) {
  const python = path.resolve(projectRoot, '.toolchain', 'python', 'python.exe');
  const script = path.resolve(projectRoot, 'scripts', 'host', 'idraw-dpapi.py');
  if (!fs.existsSync(python) || !fs.existsSync(script)) {
    throw Object.assign(new Error('PROVIDER_IDRAW_DPAPI_UNAVAILABLE'), { code: 'PROVIDER_IDRAW_DPAPI_UNAVAILABLE', statusCode: 500 });
  }
  const result = spawnSync(python, [script, mode], {
    input: Buffer.from(bytes),
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
    encoding: null,
  });
  if (result.status !== 0 || !result.stdout) {
    throw Object.assign(new Error('PROVIDER_IDRAW_DPAPI_FAILED'), { code: 'PROVIDER_IDRAW_DPAPI_FAILED', statusCode: 500 });
  }
  return Buffer.from(result.stdout);
}
