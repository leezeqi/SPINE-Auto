// The team's uploaded templates: checks, keeps and serves them. Everything lives in one folder outside CODE\, so
// updating the program never touches it. What a template's parts are is part of its version: changing it adds a
// version, and runs begun on an older one go on with that one — also after the template was deleted.
//
//   <root>/custom-…/template.json     name, code, current version
//                  /files/export/*    the uploaded files under their own names
//                  /versions/*.json   the full description of each version
//                  /thumbs/*.png
//   <root>/_回收站/custom-…            deleted ones, can be brought back
//   <root>/_上传中/custom-…            not saved yet, cleared after a day
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { laneOfKind } from '../../src/modules/reskin/core/classify.ts';
import { PART_KINDS } from '../../src/modules/reskin/core/partKinds.ts';
import { sanitizeSlotLabel } from '../../src/modules/reskin/core/slotLabels.ts';
import {
  applyTemplateDnaOverrides,
  buildTemplateDna,
  TEMPLATE_DNA_ALGORITHM_REVISION,
} from '../../src/modules/reskin/core/templateDna.ts';
import { analyzeWeaponTarget } from '../../src/modules/reskin/core/weaponSkeleton.ts';
import { readSkel } from '../../src/modules/reskin/skel/codec.ts';

export const TEMPLATE_LIBRARY_API = '/api/template-library/';
export const TEMPLATE_LIBRARY_MAX_BODY_BYTES = 48 * 1024 * 1024;
const TRASH = '_回收站', DRAFTS = '_上传中';
const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000, INSPECT_TIMEOUT_MS = 60_000, MAX_FILES = 40, MAX_INSPECTORS = 2;
const INSPECTOR = path.resolve(import.meta.dirname, '..', 'host', 'template-inspector.mjs');
const ID = /^custom-[0-9a-f]{12}$/u, VERSION = /^sha256-[0-9a-f]{64}$/u;

const fail = (status, code, detail = '') => { throw Object.assign(new Error(code), { libraryStatus: status, code, detail }); };
const readJson = (filename) => JSON.parse(fs.readFileSync(filename, 'utf8'));
function writeJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 1)}\n`, { flag: 'wx' });
  fs.renameSync(temporary, filename);
}
/** Windows refuses to move a folder while something (a virus scanner, mostly) has a file of it open: tried again for two seconds. */
async function moveFolder(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      if (attempt >= 20) fail(503, 'TEMPLATE_FOLDER_BUSY');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const isFolder = (target) => { const stat = fs.lstatSync(target, { throwIfNoEntry: false }); return Boolean(stat?.isDirectory()) && !stat.isSymbolicLink(); };
const assetUrl = (templateId, version, relativePath) => `/template-assets/${encodeURIComponent(templateId)}/${version}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
/** "205张让" → code 205, name 张让, as the page shows shipped templates. */
const splitKey = (key) => { const match = /^(\d+)(.+)$/u.exec(key); return match ? { code: match[1], name: match[2] } : { code: '', name: key }; };
const sameLabel = (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && a.code.toLowerCase() === b.code.toLowerCase();
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COMPANION_POLICIES = new Set(['redesign', 'harmonize', 'hide']);
const COMPANION_KINDS = new Set(['phantom_avatar', 'mount', 'pet_bird', 'floating_construct', 'pure_creature']);
const PRIMARY_POSTURES = new Set(['grounded_normal', 'floating_airborne', 'mounted_straddle', 'pure_creature']);
const WEAPON_RELATIONS = new Set(['single', 'independent', 'composite', 'state_swap', 'mirrored', 'articulated', 'chain']);
const WEAPON_STRATEGIES = new Set(['rigid_free_reshape', 'mesh_preserving_repaint', 'repeating_chain_tile', 'keep_original']);
const ANIMATION_SAMPLING_MODES = new Set(['setup_pose', 'before_key', 'at_key', 'after_key', 'continuous', 'animation_end']);
const DNA_OWNER_KINDS = new Set(['primary', 'companion', 'weapon', 'effect']);
const ALLOWED_COMPANION_OVERRIDE_KEYS = new Set(['kind', 'defaultPolicy', 'referenceSample', 'label']);
const ALLOWED_OWNER_OVERRIDE_KEYS = new Set(['owner', 'companionKind', 'companionAssetId', 'label']);

function sanitizeReferenceSample(sample, allowedAnimations = null) {
  if (!sample || typeof sample !== 'object' || Array.isArray(sample)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  const anim = typeof sample.animation === 'string' ? sample.animation.trim() : '';
  if (!anim || anim.length > 120) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  if (allowedAnimations && !allowedAnimations.has(anim)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  const hasSource = sample.sourceTimeSeconds !== undefined;
  const hasTime = sample.timeSeconds !== undefined;
  if (!hasSource && !hasTime) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  if (hasSource && (typeof sample.sourceTimeSeconds !== 'number' || !Number.isFinite(sample.sourceTimeSeconds) || sample.sourceTimeSeconds < 0 || sample.sourceTimeSeconds > 120)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  if (hasTime && (typeof sample.timeSeconds !== 'number' || !Number.isFinite(sample.timeSeconds) || sample.timeSeconds < 0 || sample.timeSeconds > 120)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  if (sample.samplingMode !== undefined && !ANIMATION_SAMPLING_MODES.has(sample.samplingMode)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  const rawSec = hasSource ? sample.sourceTimeSeconds : sample.timeSeconds;
  const cleanSec = Math.round(rawSec * 1_000_000) / 1_000_000;
  return {
    animation: anim,
    sourceTimeSeconds: cleanSec,
    timeSeconds: cleanSec,
    samplingMode: sample.samplingMode ?? 'continuous',
  };
}

function sanitizeOwnerOverrideMap(rawMap, allowedKeys = null) {
  if (typeof rawMap !== 'object' || Array.isArray(rawMap) || rawMap === null) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  const out = {};
  for (const [rawKey, rawEntry] of Object.entries(rawMap)) {
    const key = rawKey.trim();
    if (!key || key.length > 160) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    if (allowedKeys && !allowedKeys.has(rawKey) && !allowedKeys.has(key)) {
      fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    if (typeof rawEntry === 'string') {
      if (!DNA_OWNER_KINDS.has(rawEntry)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      out[allowedKeys?.has(rawKey) ? rawKey : key] = rawEntry === 'companion'
        ? { owner: 'companion', companionKind: 'mount' }
        : { owner: rawEntry };
      continue;
    }
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    for (const k of Object.keys(rawEntry)) {
      if (!ALLOWED_OWNER_OVERRIDE_KEYS.has(k)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    if (!DNA_OWNER_KINDS.has(rawEntry.owner)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    const clean = { owner: rawEntry.owner };
    if (rawEntry.companionKind !== undefined) {
      if (!COMPANION_KINDS.has(rawEntry.companionKind)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (rawEntry.owner === 'companion') clean.companionKind = rawEntry.companionKind;
    }
    if (rawEntry.companionAssetId !== undefined) {
      if (typeof rawEntry.companionAssetId !== 'string' || rawEntry.companionAssetId.length > 120) {
        fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      const trimmedId = rawEntry.companionAssetId.trim();
      if (trimmedId && rawEntry.owner === 'companion') clean.companionAssetId = trimmedId;
    }
    if (rawEntry.label !== undefined) {
      if (typeof rawEntry.label !== 'string' || rawEntry.label.length > 80) {
        fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      const trimmedLabel = rawEntry.label.trim();
      if (trimmedLabel) clean.label = trimmedLabel;
    }
    out[allowedKeys?.has(rawKey) ? rawKey : key] = clean;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizePlainJsonValue(value, depth = 0) {
  if (depth > 8) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 512) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    return value.map((item) => {
      if (item === undefined) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      return normalizePlainJsonValue(item, depth + 1);
    });
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    const keys = Object.keys(value).sort();
    if (keys.length > 512) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    const out = {};
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      const child = value[key];
      if (child === undefined) continue;
      out[key] = normalizePlainJsonValue(child, depth + 1);
    }
    return out;
  }
  fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
}

function sanitizeTemplateDnaOverrides(raw, runtime = null) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  const normalized = normalizePlainJsonValue(raw, 0);
  const allowedAnimations = runtime && Array.isArray(runtime.animations)
    ? new Set(runtime.animations.map((a) => a.name))
    : null;
  const allowedRegions = runtime && Array.isArray(runtime.parts)
    ? new Set(runtime.parts.map((p) => p.regionName))
    : null;

  if (normalized.primaryPosture !== undefined && !PRIMARY_POSTURES.has(normalized.primaryPosture)) {
    fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  }
  if (normalized.primaryReferenceSample !== undefined) {
    normalized.primaryReferenceSample = sanitizeReferenceSample(normalized.primaryReferenceSample, allowedAnimations);
  }
  if (normalized.companionOverrides !== undefined) {
    if (typeof normalized.companionOverrides !== 'object' || Array.isArray(normalized.companionOverrides) || normalized.companionOverrides === null) {
      fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    for (const [k, entry] of Object.entries(normalized.companionOverrides)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      for (const ek of Object.keys(entry)) {
        if (!ALLOWED_COMPANION_OVERRIDE_KEYS.has(ek)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      if (entry.kind !== undefined && !COMPANION_KINDS.has(entry.kind)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (entry.defaultPolicy !== undefined && !COMPANION_POLICIES.has(entry.defaultPolicy)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (entry.label !== undefined) {
        if (typeof entry.label !== 'string' || entry.label.length > 80) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
        const cleanLabel = entry.label.trim();
        if (cleanLabel) entry.label = cleanLabel;
        else delete entry.label;
      }
      if (entry.referenceSample !== undefined) {
        entry.referenceSample = sanitizeReferenceSample(entry.referenceSample, allowedAnimations);
      }
      if (Object.keys(entry).length === 0) delete normalized.companionOverrides[k];
    }
    if (Object.keys(normalized.companionOverrides).length === 0) delete normalized.companionOverrides;
  }
  if (normalized.boneSubtreeOverrides !== undefined) {
    const cleanBoneMap = sanitizeOwnerOverrideMap(normalized.boneSubtreeOverrides, null);
    if (cleanBoneMap) normalized.boneSubtreeOverrides = cleanBoneMap;
    else delete normalized.boneSubtreeOverrides;
  }
  if (normalized.regionOwnerOverrides !== undefined) {
    const cleanRegionMap = sanitizeOwnerOverrideMap(normalized.regionOwnerOverrides, allowedRegions);
    if (cleanRegionMap) normalized.regionOwnerOverrides = cleanRegionMap;
    else delete normalized.regionOwnerOverrides;
  }
  if (normalized.forcedSkipRegions !== undefined) {
    if (!Array.isArray(normalized.forcedSkipRegions)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    const uniqueSkip = [];
    const seenSkip = new Set();
    for (const item of normalized.forcedSkipRegions) {
      if (typeof item !== 'string' || !item.trim() || item.length > 160) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (allowedRegions && !allowedRegions.has(item)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (!seenSkip.has(item)) {
        seenSkip.add(item);
        uniqueSkip.push(item);
      }
    }
    if (uniqueSkip.length > 0) normalized.forcedSkipRegions = uniqueSkip.sort();
    else delete normalized.forcedSkipRegions;
  }
  if (normalized.weaponGroupOverrides !== undefined) {
    if (typeof normalized.weaponGroupOverrides !== 'object' || Array.isArray(normalized.weaponGroupOverrides) || normalized.weaponGroupOverrides === null) {
      fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    for (const [k, entry] of Object.entries(normalized.weaponGroupOverrides)) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (entry.relation !== undefined && !WEAPON_RELATIONS.has(entry.relation)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (entry.enforceSharedGeometry !== undefined && typeof entry.enforceSharedGeometry !== 'boolean') fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      if (entry.unitStrategies !== undefined) {
        if (!entry.unitStrategies || typeof entry.unitStrategies !== 'object' || Array.isArray(entry.unitStrategies)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
        for (const st of Object.values(entry.unitStrategies)) {
          if (!WEAPON_STRATEGIES.has(st)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
        }
        if (Object.keys(entry.unitStrategies).length === 0) delete entry.unitStrategies;
      }
      if (Object.keys(entry).length === 0) delete normalized.weaponGroupOverrides[k];
    }
    if (Object.keys(normalized.weaponGroupOverrides).length === 0) delete normalized.weaponGroupOverrides;
  }
  if (normalized.companionPolicies !== undefined) {
    if (typeof normalized.companionPolicies !== 'object' || Array.isArray(normalized.companionPolicies) || normalized.companionPolicies === null) {
      fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    for (const val of Object.values(normalized.companionPolicies)) {
      if (!COMPANION_POLICIES.has(val)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
    }
    if (Object.keys(normalized.companionPolicies).length === 0) delete normalized.companionPolicies;
  }
  for (const field of ['weaponUnitStrategies', 'weaponGroupStrategies']) {
    if (normalized[field] !== undefined) {
      if (typeof normalized[field] !== 'object' || Array.isArray(normalized[field]) || normalized[field] === null) {
        fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      for (const val of Object.values(normalized[field])) {
        if (!WEAPON_STRATEGIES.has(val)) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      if (Object.keys(normalized[field]).length === 0) delete normalized[field];
    }
  }
  for (const boolMapField of ['sharedLrSplits', 'sharedLrSplitEnabled']) {
    if (normalized[boolMapField] !== undefined) {
      if (typeof normalized[boolMapField] !== 'object' || Array.isArray(normalized[boolMapField]) || normalized[boolMapField] === null) {
        fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      for (const val of Object.values(normalized[boolMapField])) {
        if (typeof val !== 'boolean') fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
      }
      if (Object.keys(normalized[boolMapField]).length === 0) delete normalized[boolMapField];
    }
  }
  if (JSON.stringify(normalized).length > 65536) fail(400, 'TEMPLATE_DNA_OVERRIDES_INVALID');
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

const WEAPON_REJECT_REASONS = new Set([
  'no-weapon',
  'multi-part',
  'not-rigid-grip',
  'deforming-mesh',
  'linked-mesh',
  'roundtrip-mismatch',
]);

function isCompleteWeaponResult(weapon) {
  if (!weapon || typeof weapon !== 'object' || typeof weapon.ok !== 'boolean') return false;
  if (weapon.ok) {
    const target = weapon.target;
    return Boolean(
      target
      && typeof target === 'object'
      && typeof target.regionName === 'string'
      && Array.isArray(target.uses),
    );
  }
  return typeof weapon.reason === 'string' && WEAPON_REJECT_REASONS.has(weapon.reason);
}

function isCompleteTemplateDna(dna) {
  return Boolean(
    dna
    && typeof dna === 'object'
    && dna.schemaVersion === '2.3'
    && dna.algorithmRevision === TEMPLATE_DNA_ALGORITHM_REVISION
    && dna.primaryEntity
    && typeof dna.primaryEntity === 'object'
    && Array.isArray(dna.companions)
    && Array.isArray(dna.weaponGroups)
    && Array.isArray(dna.sharedLrPairs)
    && Array.isArray(dna.effectRegions)
    && Array.isArray(dna.contactConstraints)
    && typeof dna.primaryEntity?.activation?.referenceFrame?.sampleTime?.cacheKeyToken === 'string'
    && dna.visibility
    && typeof dna.visibility === 'object',
  );
}

/** At most `limit` of the tasks handed to it run at a time, in the order they came. */
function inTurn(limit) {
  const waiting = [];
  let running = 0;
  const next = () => { if (running < limit && waiting.length) { running += 1; waiting.shift()(); } };
  return async (task) => {
    await new Promise((resolve) => { waiting.push(resolve); next(); });
    try { return await task(); } finally { running -= 1; next(); }
  };
}
/** However many upload at once, the computer everybody works on keeps some of its strength. */
const inspecting = inTurn(MAX_INSPECTORS);

function runInspector(nodePath, args) {
  return inspecting(() => new Promise((resolve, reject) => {
    const child = spawn(nodePath, ['--max-old-space-size=2048', '--no-warnings', INSPECTOR, ...args], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    const timer = setTimeout(() => child.kill(), INSPECT_TIMEOUT_MS);
    child.stderr.on('data', (chunk) => { if (errors.length < 4000) errors += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(errors || `inspector ended with ${code}`)); });
  }));
}

export function createTemplateLibraryHost({ root, builtinCatalogFile, nodePath = process.execPath, now = () => new Date(), log = () => {} }) {
  const base = path.resolve(root);
  const homeOf = (templateId) => path.join(base, templateId), trashOf = (templateId) => path.join(base, TRASH, templateId), draftOf = (templateId) => path.join(base, DRAFTS, templateId);
  const checkedId = (value) => (typeof value === 'string' && ID.test(value) ? value : fail(404, 'TEMPLATE_NOT_FOUND'));
  /** A template's folder, wherever it is; runs keep using one that was deleted. */
  const placeOf = (templateId) => [homeOf(templateId), trashOf(templateId)].find((place) => isFolder(place)) ?? null;
  const foldersIn = (folder) => (isFolder(folder) ? fs.readdirSync(folder).filter((name) => ID.test(name) && isFolder(path.join(folder, name))) : []);

  function readEntry(place) {
    const entry = readJson(path.join(place, 'template.json'));
    if (entry.schemaVersion !== 1 || !ID.test(entry.templateId) || entry.templateId !== path.basename(place) || !VERSION.test(entry.version) || typeof entry.name !== 'string' || typeof entry.code !== 'string' || (entry.hidden !== undefined && typeof entry.hidden !== 'boolean')) throw new Error('TEMPLATE_ENTRY_INVALID');
    return entry;
  }
  const entryCache = new Map();
  const loggedUnreadable = new Map();
  function logUnreadableOnce(templateId, sig, code) {
    if (loggedUnreadable.get(templateId) === sig) return;
    loggedUnreadable.set(templateId, sig);
    log({ event: 'template-unreadable', templateId, code });
  }
  function readEntryWithStat(place) {
    const metaFile = path.join(place, 'template.json');
    const stat = fs.lstatSync(metaFile);
    if (!stat.isFile()) throw new Error('TEMPLATE_ENTRY_INVALID');
    const cached = entryCache.get(place);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { entry: cached.entry, mtimeMs: stat.mtimeMs, size: stat.size };
    }
    const entry = readEntry(place);
    entryCache.set(place, { mtimeMs: stat.mtimeMs, size: stat.size, entry });
    return { entry, mtimeMs: stat.mtimeMs, size: stat.size };
  }

  const weaponCache = new Map();
  const dnaCache = new Map();
  const versionCache = new Map();
  const VERSION_CACHE_LIMIT = 512;
  let indexCache = null;
  let catalogCache = null;

  function makeJsonPayload(jsonValue, etag) {
    let jsonBytes = null;
    let gzipBytes = null;
    const getJsonBytes = () => {
      if (!jsonBytes) jsonBytes = Buffer.from(JSON.stringify(jsonValue), 'utf8');
      return jsonBytes;
    };
    const getGzipBytes = () => {
      if (!gzipBytes) gzipBytes = zlib.gzipSync(getJsonBytes(), { level: 1 });
      return gzipBytes;
    };
    return { status: 200, json: jsonValue, etag, getJsonBytes, getGzipBytes };
  }

  /** One version as the page reads it, under the template's present name, with synchronized 4-gate `custom.weapon` and `custom.templateDna`. */
  function readVersionPayload(place, entry, version) {
    const versionFile = path.join(place, 'versions', `${version}.json`);
    const verStat = fs.lstatSync(versionFile);
    if (!verStat.isFile()) throw new Error('TEMPLATE_VERSION_MISSING');
    const vKey = `${entry.templateId}:${version}:${entry.name}:${entry.code}:${entry.createdAt}:${entry.updatedAt}:${entry.hidden ? '1' : '0'}:${verStat.mtimeMs}:${verStat.size}`;
    const cached = versionCache.get(vKey);
    if (cached) {
      versionCache.delete(vKey);
      versionCache.set(vKey, cached);
      return cached;
    }

    const template = readJson(versionFile);
    const cleanOverrides = template.custom?.templateDnaOverrides !== undefined
      ? sanitizeTemplateDnaOverrides(template.custom.templateDnaOverrides)
      : undefined;
    const templateKey = `${entry.code}${entry.name}`;
    const skelRel = template.runtimeSets?.[0]?.skeletonPath?.split('/');
    const skelFile = skelRel ? path.join(place, 'files', ...skelRel) : null;
    let skelBytes = null;
    const loadSkelBytes = () => {
      if (!skelBytes && skelFile && fs.existsSync(skelFile)) {
        skelBytes = new Uint8Array(fs.readFileSync(skelFile));
      }
      return skelBytes;
    };

    const cacheKey = `${entry.templateId}:${version}`;
    let weapon = weaponCache.get(cacheKey);
    if (!weapon) {
      if (isCompleteWeaponResult(template.custom?.weapon)) {
        weapon = template.custom.weapon;
      } else {
        const bytes = loadSkelBytes();
        weapon = bytes
          ? analyzeWeaponTarget(template, bytes)
          : template.custom?.weapon;
      }
      if (weapon) weaponCache.set(cacheKey, weapon);
    }

    const dnaCacheKey = `${entry.templateId}:${version}:${JSON.stringify(template.custom?.templateDnaOverrides ?? null)}`;
    let baseDna = dnaCache.get(dnaCacheKey);
    if (!baseDna) {
      if (isCompleteTemplateDna(template.custom?.templateDna)) {
        baseDna = cleanOverrides && !template.custom.templateDna.overrides
          ? applyTemplateDnaOverrides(template.custom.templateDna, cleanOverrides)
          : template.custom.templateDna;
      } else {
        const bytes = loadSkelBytes();
        if (bytes) {
          baseDna = buildTemplateDna(
            {
              ...template,
              templateId: entry.templateId,
              templateKey,
              version,
              custom: { ...template.custom, name: entry.name, code: entry.code },
            },
            readSkel(bytes),
            {
              rigProfile: template.custom?.rigProfile,
              idleAnimation: template.custom?.idleAnimation,
              idleReferenceTime: template.custom?.idleReferenceTime,
              overrides: cleanOverrides ?? null,
            },
          );
        }
      }
      if (baseDna) dnaCache.set(dnaCacheKey, baseDna);
    }
    const templateDna = baseDna
      ? (baseDna.templateKey === templateKey && baseDna.templateId === entry.templateId && baseDna.templateVersion === version
        ? baseDna
        : { ...baseDna, templateId: entry.templateId, templateKey, templateVersion: version })
      : undefined;

    const result = {
      ...template,
      templateKey,
      custom: {
        ...template.custom,
        ...(weapon ? { weapon } : {}),
        ...(templateDna ? { templateDna } : {}),
        ...(cleanOverrides ? { templateDnaOverrides: cleanOverrides } : {}),
        name: entry.name,
        code: entry.code,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        ...(entry.hidden ? { hidden: true } : {}),
      },
    };
    const etag = `"tlv-${crypto.createHash('sha256').update(vKey).digest('hex').slice(0, 16)}"`;
    const payload = makeJsonPayload(result, etag);
    versionCache.set(vKey, payload);
    if (versionCache.size > VERSION_CACHE_LIMIT) {
      const oldestKey = versionCache.keys().next().value;
      if (oldestKey !== undefined) versionCache.delete(oldestKey);
    }
    return payload;
  }
  function readVersion(place, entry, version) {
    return readVersionPayload(place, entry, version).json;
  }
  /** Every readable entry of a folder; a broken one is left out and reported, never the reason the others are gone. */
  function entriesIn(folder) {
    return foldersIn(folder).sort().flatMap((name) => {
      const place = path.join(folder, name);
      try {
        const { entry, mtimeMs, size } = readEntryWithStat(place);
        loggedUnreadable.delete(name);
        return [{ place, entry, mtimeMs, size }];
      } catch (error) {
        logUnreadableOnce(name, `entry:${error?.code ?? error?.message}`, error?.message);
        return [];
      }
    });
  }
  function scanLibraryState() {
    const activeRaw = entriesIn(base);
    const active = [];
    const fpParts = ['A'];
    for (const item of activeRaw) {
      if (item.entry.hidden === true) continue;
      const verFile = path.join(item.place, 'versions', `${item.entry.version}.json`);
      const verStat = fs.lstatSync(verFile, { throwIfNoEntry: false });
      if (!verStat?.isFile()) {
        logUnreadableOnce(item.entry.templateId, `ver-missing:${item.entry.version}`, 'TEMPLATE_VERSION_MISSING');
        continue;
      }
      active.push({ ...item, verMtimeMs: verStat.mtimeMs, verSize: verStat.size });
      fpParts.push(`${item.entry.templateId}:${item.mtimeMs}:${item.size}:${verStat.mtimeMs}:${verStat.size}`);
    }
    const trash = entriesIn(path.join(base, TRASH));
    fpParts.push('T');
    for (const item of trash) {
      fpParts.push(`${item.entry.templateId}:${item.mtimeMs}:${item.size}`);
    }
    const fingerprint = crypto.createHash('sha256').update(fpParts.join('|')).digest('hex').slice(0, 20);
    return { active, trash, fingerprint };
  }
  function invalidateCaches() {
    indexCache = null;
    catalogCache = null;
  }
  function indexPayload() {
    const state = scanLibraryState();
    if (indexCache && indexCache.fingerprint === state.fingerprint) return indexCache.payload;
    const templates = state.active.map(({ entry }) => ({
      templateId: entry.templateId,
      templateKey: `${entry.code}${entry.name}`,
      version: entry.version,
      name: entry.name,
      code: entry.code,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    })).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const deleted = state.trash.map(({ entry }) => ({
      templateId: entry.templateId,
      name: entry.name,
      code: entry.code,
      deletedAt: entry.deletedAt ?? entry.updatedAt,
    })).sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
    const payload = makeJsonPayload({ schemaVersion: 1, templates, deleted }, `"tli-${state.fingerprint}"`);
    indexCache = { fingerprint: state.fingerprint, payload };
    return payload;
  }
  function catalogPayload() {
    const state = scanLibraryState();
    if (catalogCache && catalogCache.fingerprint === state.fingerprint) return catalogCache.payload;
    const templates = state.active.flatMap(({ place, entry }) => {
      try { return [readVersion(place, entry, entry.version)]; }
      catch (error) {
        logUnreadableOnce(entry.templateId, `ver-read:${entry.version}:${error?.message}`, error?.message);
        return [];
      }
    }).sort((a, b) => (a.custom.createdAt < b.custom.createdAt ? 1 : -1));
    const deleted = state.trash.map(({ entry }) => ({
      templateId: entry.templateId,
      name: entry.name,
      code: entry.code,
      deletedAt: entry.deletedAt ?? entry.updatedAt,
    })).sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
    const payload = makeJsonPayload({ schemaVersion: 1, templates, deleted }, `"tlc-${state.fingerprint}"`);
    catalogCache = { fingerprint: state.fingerprint, payload };
    return payload;
  }

  function checkLabel(body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '', code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!name || [...name].length > 20 || /[<>:"/\\|?*\u0000-\u001f]/u.test(name) || /\.$/u.test(name)) fail(400, 'TEMPLATE_LABEL_NAME');
    if (!/^[A-Za-z0-9]{0,12}$/u.test(code)) fail(400, 'TEMPLATE_LABEL_CODE');
    return { name, code };
  }
  function checkUnique(label, exceptId = null) {
    const shipped = readJson(builtinCatalogFile).templates.map((template) => splitKey(template.templateKey));
    const uploaded = entriesIn(base).filter(({ entry }) => entry.hidden !== true && entry.templateId !== exceptId).map(({ entry }) => entry);
    if ([...shipped, ...uploaded].some((other) => sameLabel(other, label))) fail(409, 'TEMPLATE_LABEL_TAKEN');
  }
  /** What the uploader says about the parts, checked against the parts there are. */
  function checkRules(body, runtime) {
    const { kinds, idleAnimation, idleReferenceTime, faces, labels, rigProfile, templateDnaOverrides } = body, regions = runtime.parts.map((part) => part.regionName);
    const listed = kinds && typeof kinds === 'object' && !Array.isArray(kinds) ? Object.keys(kinds) : [];
    if (listed.length !== regions.length || regions.some((name) => !Object.hasOwn(kinds, name) || !PART_KINDS.includes(kinds[name]))) fail(400, 'TEMPLATE_KINDS_INVALID');
    if (!regions.some((name) => laneOfKind(kinds[name]) === 'character')) fail(400, 'TEMPLATE_KINDS_NOTHING_TO_DRAW');
    // Two names for one picture: what is drawn on one is seen on the other.
    for (const { regionName, region } of runtime.parts) {
      const twin = runtime.parts.find((other) => other.region.x === region.x && other.region.y === region.y && other.region.packedWidth === region.packedWidth && other.region.packedHeight === region.packedHeight && laneOfKind(kinds[other.regionName]) !== laneOfKind(kinds[regionName]));
      if (twin) fail(400, 'TEMPLATE_KINDS_SHARED', `${regionName}、${twin.regionName}`);
    }
    if (!runtime.animations.some((animation) => animation.name === idleAnimation)) fail(400, 'TEMPLATE_IDLE_INVALID');
    let cleanRefTime;
    if (idleReferenceTime !== undefined) {
      if (typeof idleReferenceTime !== 'number' || !Number.isFinite(idleReferenceTime) || idleReferenceTime < 0 || idleReferenceTime > 120) fail(400, 'TEMPLATE_IDLE_INVALID');
      if (idleReferenceTime > 0) cleanRefTime = Math.round(idleReferenceTime * 1000) / 1000;
    }
    if (faces !== 'right' && faces !== 'left' && faces !== 'other') fail(400, 'TEMPLATE_FACES_INVALID');
    let cleanLabels;
    if (labels !== undefined) {
      if (!labels || typeof labels !== 'object' || Array.isArray(labels)) fail(400, 'TEMPLATE_LABELS_INVALID');
      const regionSet = new Set(regions), entries = [];
      for (const [key, value] of Object.entries(labels)) {
        if (!regionSet.has(key) || typeof value !== 'string') fail(400, 'TEMPLATE_LABELS_INVALID');
        const cleaned = sanitizeSlotLabel(value);
        if (value.trim() && !cleaned) fail(400, 'TEMPLATE_LABELS_INVALID');
        if (cleaned) entries.push([key, cleaned]);
      }
      if (entries.length) cleanLabels = Object.fromEntries(entries);
    }
    let cleanRigProfile;
    if (rigProfile !== undefined && rigProfile !== null) {
      if (
        typeof rigProfile !== 'object'
        || Array.isArray(rigProfile)
        || rigProfile.schemaVersion !== 1
        || !['humanoid', 'mounted_composite', 'quadruped_creature'].includes(rigProfile.archetype)
        || !['right', 'left', 'front'].includes(rigProfile.facing)
        || typeof rigProfile.idleAnimation !== 'string'
        || typeof rigProfile.idleReferenceTime !== 'number'
        || !Number.isFinite(rigProfile.idleReferenceTime)
        || typeof rigProfile.coreBones !== 'object'
        || typeof rigProfile.anchors !== 'object'
        || !Array.isArray(rigProfile.softChains)
        || typeof rigProfile.partRoles !== 'object'
      ) fail(400, 'TEMPLATE_RIG_PROFILE_INVALID');
      cleanRigProfile = {
        ...rigProfile,
        idleAnimation,
        idleReferenceTime: cleanRefTime ?? 0,
        facing: faces === 'other' ? 'front' : faces,
      };
    }
    const cleanDnaOverrides = sanitizeTemplateDnaOverrides(templateDnaOverrides, runtime);
    return {
      kinds: Object.fromEntries(regions.map((name) => [name, kinds[name]])),
      idleAnimation,
      ...(cleanRefTime !== undefined ? { idleReferenceTime: cleanRefTime } : {}),
      faces,
      ...(cleanLabels ? { labels: cleanLabels } : {}),
      ...(cleanRigProfile ? { rigProfile: cleanRigProfile } : {}),
      ...(cleanDnaOverrides ? { templateDnaOverrides: cleanDnaOverrides } : {}),
    };
  }

  /**
   * Describes one version and puts its picture beside it. `source` is a description of the same files. Nothing
   * points to the new version before template.json does.
   */
  async function addVersion(place, templateId, source, selfCheck, rules) {
    const sortedLabels = rules.labels ? Object.entries(rules.labels).sort(([a], [b]) => (a < b ? -1 : 1)) : undefined;
    const fingerprint = {
      files: source.files.map((file) => [file.relativePath, file.sha256]),
      kinds: Object.entries(rules.kinds).sort(([a], [b]) => (a < b ? -1 : 1)),
      idleAnimation: rules.idleAnimation,
      ...(rules.idleReferenceTime ? { idleReferenceTime: rules.idleReferenceTime } : {}),
      faces: rules.faces,
      ...(sortedLabels ? { labels: sortedLabels } : {}),
      ...(rules.rigProfile ? { rigProfile: rules.rigProfile } : {}),
      ...(rules.templateDnaOverrides ? { templateDnaOverrides: rules.templateDnaOverrides } : {}),
    };
    const version = `sha256-${crypto.createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex')}`, filename = path.join(place, 'versions', `${version}.json`), thumb = path.join(place, 'thumbs', `${version}.png`);
    if (fs.existsSync(filename) && fs.existsSync(thumb)) return version;
    const template = {
      ...source, templateId, version, files: source.files.map((file) => ({ ...file, url: assetUrl(templateId, version, file.relativePath) })),
      custom: { name: '', code: '', createdAt: '', updatedAt: '', ...rules, selfCheck, weapon: { ok: false, reason: 'no-weapon' } },
    };
    const skelBytes = new Uint8Array(fs.readFileSync(path.join(place, 'files', ...template.runtimeSets[0].skeletonPath.split('/'))));
    template.custom.weapon = analyzeWeaponTarget(template, skelBytes);
    template.custom.templateDna = buildTemplateDna(template, readSkel(skelBytes), {
      rigProfile: template.custom.rigProfile,
      idleAnimation: template.custom.idleAnimation,
      idleReferenceTime: template.custom.idleReferenceTime,
      overrides: template.custom.templateDnaOverrides ?? null,
    });
    writeJson(filename, template);
    fs.mkdirSync(path.dirname(thumb), { recursive: true });
    const temporary = `${thumb}.${crypto.randomUUID()}.tmp`;
    // Without a picture the card shows the name alone; that is no reason to lose the upload.
    try { await runInspector(nodePath, ['thumb', path.join(place, 'files'), filename, temporary]); fs.renameSync(temporary, thumb); }
    catch (error) { fs.rmSync(temporary, { force: true }); log({ event: 'template-thumb-failed', templateId, code: error?.message?.slice(0, 300) }); }
    return version;
  }

  function clearOldDrafts() {
    for (const name of foldersIn(path.join(base, DRAFTS))) {
      const place = draftOf(name);
      // One that something has open is cleared another time; it must not stop the upload at hand.
      try { if (now().getTime() - fs.statSync(place).mtimeMs > DRAFT_LIFETIME_MS) fs.rmSync(place, { recursive: true, force: true }); }
      catch (error) { log({ event: 'template-draft-kept', templateId: name, code: error?.code }); }
    }
  }

  async function createDraft(body) {
    const files = Array.isArray(body.files) ? body.files : [];
    if (!files.length) fail(400, 'TEMPLATE_SKELETON_MISSING');
    if (files.length > MAX_FILES || files.some((file) => typeof file?.path !== 'string' || !file.path || file.path.length > 400 || typeof file.base64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/u.test(file.base64))) fail(400, 'TEMPLATE_UPLOAD_INVALID');
    clearOldDrafts();
    const templateId = `custom-${crypto.randomBytes(6).toString('hex')}`, place = draftOf(templateId);
    fs.mkdirSync(path.join(place, 'incoming'), { recursive: true });
    try {
      // Stored under numbers: an uploaded path is only ever compared, never used as one.
      files.forEach((file, index) => fs.writeFileSync(path.join(place, 'incoming', `${index}.bin`), Buffer.from(file.base64, 'base64')));
      writeJson(path.join(place, 'incoming.json'), { templateId, files: files.map((file, index) => ({ path: file.path, file: `${index}.bin` })) });
      try { await runInspector(nodePath, ['inspect', place]); }
      catch (error) { log({ event: 'template-inspect-failed', code: error?.message?.slice(0, 300) }); fail(422, 'TEMPLATE_RUNTIME_FAILED'); }
      const inspected = readJson(path.join(place, 'inspected.json'));
      if (!inspected.ok) fail(422, inspected.code, inspected.detail);
      fs.rmSync(path.join(place, 'incoming'), { recursive: true, force: true });
      const template = { ...inspected.template, version: 'draft', files: inspected.template.files.map((file) => ({ ...file, url: assetUrl(templateId, 'draft', file.relativePath) })) };
      const stamp = now().toISOString();
      const guessedFaces = ['right', 'left', 'other'].includes(inspected.guess?.faces) ? inspected.guess.faces : 'other';
      template.custom = { name: '', code: '', createdAt: stamp, updatedAt: stamp, ...inspected.guess, faces: guessedFaces, selfCheck: inspected.selfCheck, weapon: { ok: false, reason: 'no-weapon' } };
      writeJson(path.join(place, 'draft.json'), template);
      return template;
    } catch (error) { fs.rmSync(place, { recursive: true, force: true }); throw error; }
  }

  const draftTemplate = (templateId) => { try { return readJson(path.join(draftOf(templateId), 'draft.json')); } catch { return fail(404, 'TEMPLATE_DRAFT_GONE'); } };

  async function save(body) {
    const templateId = checkedId(body.templateId), draft = draftTemplate(templateId), label = checkLabel(body), rules = checkRules(body, draft.runtimeSets[0]);
    checkUnique(label);
    const place = draftOf(templateId), version = await addVersion(place, templateId, draft, draft.custom.selfCheck, rules);
    const stamp = now().toISOString();
    writeJson(path.join(place, 'template.json'), { schemaVersion: 1, templateId, ...label, version, createdAt: stamp, updatedAt: stamp });
    // Until it is moved it stays a draft: when Windows will not move it now, saving again goes on from here.
    await moveFolder(place, homeOf(templateId));
    invalidateCaches();
    for (const name of ['incoming.json', 'inspected.json', 'draft.json']) try { fs.rmSync(path.join(homeOf(templateId), name), { force: true }); } catch { /* nobody looks at them */ }
    return readVersion(homeOf(templateId), readEntry(homeOf(templateId)), version);
  }

  function entryForChange(body) {
    const templateId = checkedId(body.templateId), place = homeOf(templateId);
    if (!isFolder(place)) fail(404, 'TEMPLATE_NOT_FOUND');
    let entry;
    try { entry = readEntry(place); } catch { return fail(409, 'TEMPLATE_UNREADABLE'); }
    if (body.expectedUpdatedAt !== entry.updatedAt) fail(409, 'TEMPLATE_CHANGED_BY_OTHER');
    return { templateId, place, entry };
  }
  /** Later than the last change, also within the same millisecond: it is what tells two changes apart. */
  const stampAfter = (previous) => { const time = now().getTime(), last = Date.parse(previous); return new Date(time > last ? time : last + 1).toISOString(); };

  async function update(body) {
    const { templateId, place, entry } = entryForChange(body), label = checkLabel(body), current = readVersion(place, entry, entry.version), rules = checkRules(body, current.runtimeSets[0]);
    checkUnique(label, templateId);
    const version = await addVersion(place, templateId, current, current.custom.selfCheck, rules);
    const next = { ...entry, ...label, version, updatedAt: stampAfter(entry.updatedAt) };
    writeJson(path.join(place, 'template.json'), next);
    entryCache.delete(place);
    invalidateCaches();
    return readVersion(place, next, version);
  }

  async function remove(body) {
    const { templateId, place, entry } = entryForChange(body);
    fs.mkdirSync(path.join(base, TRASH), { recursive: true });
    await moveFolder(place, trashOf(templateId));
    writeJson(path.join(trashOf(templateId), 'template.json'), { ...entry, deletedAt: stampAfter(entry.updatedAt) });
    entryCache.delete(place);
    entryCache.delete(trashOf(templateId));
    invalidateCaches();
    return { templateId };
  }

  async function restore(body) {
    const templateId = checkedId(body.templateId), place = trashOf(templateId);
    if (!isFolder(place) || isFolder(homeOf(templateId))) fail(404, 'TEMPLATE_NOT_FOUND');
    const { deletedAt, ...entry } = readEntry(place);
    checkUnique(entry);
    await moveFolder(place, homeOf(templateId));
    writeJson(path.join(homeOf(templateId), 'template.json'), { ...entry, updatedAt: stampAfter(deletedAt ?? entry.updatedAt) });
    entryCache.delete(place);
    entryCache.delete(homeOf(templateId));
    invalidateCaches();
    return readVersion(homeOf(templateId), readEntry(homeOf(templateId)), entry.version);
  }

  function discard(body) {
    fs.rmSync(draftOf(checkedId(body.templateId)), { recursive: true, force: true });
    return {};
  }

  // Changes of the library happen one after the other, from the check to the last file: of two people saving the same
  // name or changing the same template, the second finds what the first did.
  const oneByOne = inTurn(1), queued = (action) => (body) => oneByOne(() => action(body));
  const actions = { drafts: createDraft, save: queued(save), update: queued(update), delete: queued(remove), restore: queued(restore), discard: queued(discard) };

  /** The file behind an asset address; only what the version's description lists, and its picture. */
  function assetFile(templateId, version, relativePath) {
    const draft = version === 'draft', place = draft ? draftOf(templateId) : placeOf(templateId);
    if (!place || (!draft && !VERSION.test(version))) return null;
    if (!draft && relativePath === 'thumb.png') return path.join(place, 'thumbs', `${version}.png`);
    const description = readJson(path.join(place, ...(draft ? ['draft.json'] : ['versions', `${version}.json`])));
    return description.files.some((file) => file.relativePath === relativePath) ? path.join(place, 'files', ...relativePath.split('/')) : null;
  }

  return {
    /** The paths this module answers; everything else is the caller's. */
    handles: (pathname) => pathname.startsWith('/template-library/') || /^\/template-assets\/custom-/u.test(pathname),
    /** Reads, like the shipped template files. Returns { status, json } or { status, bytes, contentType, immutable }; the files are not kept open, so their folder can be moved. */
    serve(pathname) {
      const missing = { status: 404, json: { error: { code: 'TEMPLATE_NOT_FOUND' } } };
      try {
        const parts = pathname.slice(1).split('/').map(decodeURIComponent);
        if (parts.some((part) => !part || part === '.' || part === '..' || /[\\/\0]/u.test(part))) return missing;
        if (pathname === '/template-library/index.json') return indexPayload();
        if (pathname === '/template-library/catalog.json') return catalogPayload();
        if (parts[0] === 'template-library' && parts[1] === 'current' && parts.length === 3 && parts[2].endsWith('.json')) {
          const templateId = parts[2].slice(0, -5);
          const place = ID.test(templateId) && isFolder(homeOf(templateId)) ? homeOf(templateId) : null;
          if (!place) return missing;
          const { entry } = readEntryWithStat(place);
          return readVersionPayload(place, entry, entry.version);
        }
        if (parts[0] === 'template-library' && parts[1] === 'versions' && parts.length === 4 && parts[3].endsWith('.json')) {
          const [, , templateId, file] = parts, version = file.slice(0, -5), place = ID.test(templateId) && VERSION.test(version) ? placeOf(templateId) : null;
          if (!place) return missing;
          const { entry } = readEntryWithStat(place);
          return readVersionPayload(place, entry, version);
        }
        if (parts[0] !== 'template-assets' || !ID.test(parts[1] ?? '') || parts.length < 4) return missing;
        const relativePath = parts.slice(3).join('/'), filename = assetFile(parts[1], parts[2], relativePath), stat = filename && fs.lstatSync(filename, { throwIfNoEntry: false });
        if (!stat?.isFile()) return missing;
        return { status: 200, bytes: fs.readFileSync(filename), contentType: /\.png$/iu.test(filename) ? 'image/png' : 'application/octet-stream', immutable: parts[2] !== 'draft' };
      } catch { return missing; }
    },
    async dispatch({ method, pathname, body }) {
      const name = pathname.slice(TEMPLATE_LIBRARY_API.length), action = Object.hasOwn(actions, name) ? actions[name] : null;
      if (method !== 'POST' || !action) return { status: 404, body: { error: { code: 'TEMPLATE_ROUTE_NOT_FOUND' } } };
      try { return { status: 200, body: { result: await action(body && typeof body === 'object' ? body : {}) } }; }
      catch (error) {
        if (error?.libraryStatus) return { status: error.libraryStatus, body: { error: { code: error.code, detail: error.detail } } };
        log({ event: 'template-library-failed', code: error?.message?.slice(0, 300) });
        return { status: 500, body: { error: { code: error?.code === 'ENOSPC' ? 'TEMPLATE_DISK_FULL' : 'TEMPLATE_LIBRARY_FAILED' } } };
      }
    },
  };
}
