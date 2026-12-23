// Isolated persistent store under %LOCALAPPDATA%\SPINE\motion-studio-v1.
// Never reads or writes the existing SPINE 换皮 workspace or browser storage.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function resolveDataDir() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'SPINE', 'motion-studio-v1');
}

export function ensureDirs(dataDir) {
  for (const sub of ['templates', 'rig-profiles', 'motions', 'logs']) {
    fs.mkdirSync(path.join(dataDir, sub), { recursive: true });
  }
}

export function safeId(raw) {
  const clean = String(raw ?? '').trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]/gu, '_').slice(0, 80);
  if (!clean || clean === '.' || clean === '..') throw new Error('INVALID_ID');
  return clean;
}

const DEFAULT_CONFIG = {
  baseUrl: 'https://www.dmxapi.cn/v1',
  model: 'gpt-6.3-astra',
  protocol: 'openai.responses.v1',
  apiKey: '',
  defaultMaxReviewRounds: 2,
  preferredSchemaMode: 'auto', // 'auto' | 'json_schema' | 'json_object'
};

export function readConfig(dataDir) {
  const cfgPath = path.join(dataDir, 'config.json');
  if (!fs.existsSync(cfgPath)) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      protocol: 'openai.responses.v1',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function writeConfig(dataDir, next) {
  const cfgPath = path.join(dataDir, 'config.json');
  fs.mkdirSync(dataDir, { recursive: true });
  const merged = { ...readConfig(dataDir), ...next, protocol: 'openai.responses.v1' };
  fs.writeFileSync(cfgPath, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export function sanitizeConfigForClient(cfg) {
  const key = String(cfg.apiKey ?? '');
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    protocol: cfg.protocol,
    defaultMaxReviewRounds: Math.max(0, Math.min(4, Number(cfg.defaultMaxReviewRounds ?? 2))),
    preferredSchemaMode: cfg.preferredSchemaMode || 'auto',
    hasApiKey: Boolean(key),
    apiKeyHint: key ? `****${key.slice(-4)}` : '',
  };
}

export function appendAuditLog(dataDir, entry) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const logPath = path.join(dataDir, 'logs', `ai-${day}.jsonl`);
    fs.appendFileSync(logPath, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`, 'utf8');
  } catch {
    // Non-fatal logging failure.
  }
}

export function readRigProfile(dataDir, templateId) {
  const filePath = path.join(dataDir, 'rig-profiles', `${safeId(templateId)}.json`);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function writeRigProfile(dataDir, templateId, profile) {
  const filePath = path.join(dataDir, 'rig-profiles', `${safeId(templateId)}.json`);
  fs.writeFileSync(filePath, JSON.stringify(profile, null, 2), 'utf8');
  return profile;
}

export function listMotions(dataDir, templateId) {
  const dir = path.join(dataDir, 'motions', safeId(templateId));
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      items.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
    } catch {
      // Skip corrupt entries.
    }
  }
  return items.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

export function saveMotion(dataDir, templateId, record) {
  const dir = path.join(dataDir, 'motions', safeId(templateId));
  fs.mkdirSync(dir, { recursive: true });
  const id = safeId(record.id || `${record.spec?.name || 'motion'}_${Date.now()}`);
  const payload = { ...record, id, updatedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

export function deleteMotion(dataDir, templateId, motionId) {
  const filePath = path.join(dataDir, 'motions', safeId(templateId), `${safeId(motionId)}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}
