import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  canonicalIdrawRemoteModelId,
  DEFAULT_IDRAW_ENABLED_MODEL_IDS,
  IDRAW_FAMILY_ORDER,
  IDRAW_GPT_SIZES,
  IDRAW_IMAGE_MODELS,
  IDRAW_SPINE_SIZES,
} from '../../src/domain/api-settings/idrawImageCatalog.ts';

export const IDRAW_CATALOG_CACHE_SCHEMA = 'idraw-catalog-cache-1';

const VALID_RESOLUTIONS = new Set(['1K', '2K', '4K']);
const VALID_QUALITIES = new Set(['auto', 'low', 'medium', 'high', 'xhigh', 'max']);

const KNOWN_FAMILY_CONFIG = {
  gpt: {
    storeHints: ['drawGptFlow'],
    menuKeys: ['drawGpt'],
    addPath: '/front/api/schedule/v1/gpt/photo/add',
    descPath: '/front/api/schedule/v1/gpt/photo/desc',
    displayPrefix: '',
    defaultSizes: IDRAW_GPT_SIZES,
  },
  gemini: {
    storeHints: ['drawGeminiFlow'],
    menuKeys: ['drawGemini'],
    addPath: '/front/api/schedule/v1/gemini/photo/add',
    descPath: '/front/api/schedule/v2/gemini/photo/desc',
    displayPrefix: '',
    defaultSizes: IDRAW_SPINE_SIZES,
  },
  jimeng: {
    storeHints: ['imageJiMengFlow'],
    menuKeys: ['drawJimeng'],
    addPath: '/front/api/schedule/v2/jimeng/photo/add',
    descPath: '/front/api/schedule/v2/jimeng/photo/desc',
    displayPrefix: '即梦 ',
    defaultSizes: IDRAW_SPINE_SIZES,
  },
  qwen: {
    storeHints: ['useDrawQwenFlowStore', 'drawQwenFlow'],
    menuKeys: ['drawQwen'],
    addPath: '/front/api/schedule/v1/qwen/photo/add',
    descPath: '/front/api/schedule/v1/qwen/photo/desc',
    displayPrefix: '',
    defaultSizes: IDRAW_SPINE_SIZES,
  },
};

/**
 * Persistent local store for Xiaohui's dynamically pulled model catalog
 * and the user's chosen enabled model IDs.
 */
export function createIdrawCatalogStore({ catalogPath = null } = {}) {
  let state = loadFromDisk(catalogPath);

  function getSnapshot() {
    const models = state.models.length ? state.models : cloneBuiltinModels();
    const enabledSet = new Set(state.enabledModelIds);
    return {
      pulledAt: state.pulledAt,
      appRelease: state.appRelease,
      models,
      enabledModelIds: models
        .filter((m) => m.ready && !m.disabledOnServer && enabledSet.has(m.remoteModelId))
        .map((m) => m.remoteModelId),
      newlyDiscoveredIds: [...state.newlyDiscoveredIds],
      removedModelIds: [...state.removedModelIds],
    };
  }

  function listModels() {
    const snap = getSnapshot();
    const enabledSet = new Set(snap.enabledModelIds);
    const newSet = new Set(snap.newlyDiscoveredIds);
    return snap.models.map((model) => ({
      ...model,
      enabled: enabledSet.has(model.remoteModelId),
      isNew: newSet.has(model.remoteModelId),
    }));
  }

  function findModel(remoteModelId) {
    const clean = String(remoteModelId ?? '').trim();
    if (!clean) return null;
    const snap = getSnapshot();
    return snap.models.find((model) => model.remoteModelId === clean) ?? null;
  }

  function isEnabled(remoteModelId) {
    const clean = String(remoteModelId ?? '').trim();
    return getSnapshot().enabledModelIds.includes(clean);
  }

  function listEnabledReadyModels(operation) {
    const snap = getSnapshot();
    const enabledSet = new Set(snap.enabledModelIds);
    return snap.models.filter((model) => (
      model.ready
      && !model.disabledOnServer
      && enabledSet.has(model.remoteModelId)
      && (!operation || model.operations.includes(operation))
    ));
  }

  function setEnabledModelIds(ids) {
    if (!Array.isArray(ids)) {
      throw Object.assign(new Error('启用模型列表格式不正确。'), {
        code: 'PROVIDER_IDRAW_MODELS_INVALID',
        statusCode: 400,
      });
    }
    const snap = getSnapshot();
    const validReadyIds = new Set(
      snap.models.filter((model) => model.ready && !model.disabledOnServer).map((model) => model.remoteModelId),
    );
    const cleaned = [];
    const seen = new Set();
    for (const raw of ids) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (!id || seen.has(id) || !validReadyIds.has(id)) continue;
      seen.add(id);
      cleaned.push(id);
    }
    state = {
      ...state,
      models: snap.models,
      enabledModelIds: cleaned,
    };
    saveToDisk(catalogPath, state);
    return getSnapshot();
  }

  function applyPulledModels({ models, appRelease = '', pulledAt = new Date().toISOString() }) {
    const normalized = sortModels(models.map(sanitizeModelSpec).filter(Boolean));
    if (!normalized.length) {
      throw Object.assign(new Error('未能从小绘解析到任何绘画模型。'), {
        code: 'PROVIDER_IDRAW_PULL_EMPTY',
        statusCode: 502,
      });
    }
    const prevIds = new Set((state.models.length ? state.models : IDRAW_IMAGE_MODELS).map((m) => m.remoteModelId));
    const nextIds = new Set(normalized.map((m) => m.remoteModelId));
    const newlyDiscoveredIds = normalized
      .filter((m) => !prevIds.has(m.remoteModelId) && !m.disabledOnServer)
      .map((m) => m.remoteModelId);
    const removedModelIds = [...prevIds].filter((id) => !nextIds.has(id));

    // Preserve user's enabled choices for models that remain available & ready.
    const nextReadyIds = new Set(
      normalized.filter((m) => m.ready && !m.disabledOnServer).map((m) => m.remoteModelId),
    );
    const preservedEnabled = state.enabledModelIds.filter((id) => nextReadyIds.has(id));
    const enabledModelIds = preservedEnabled.length
      ? preservedEnabled
      : DEFAULT_IDRAW_ENABLED_MODEL_IDS.filter((id) => nextReadyIds.has(id));

    state = {
      schemaVersion: IDRAW_CATALOG_CACHE_SCHEMA,
      pulledAt,
      appRelease: String(appRelease || ''),
      models: normalized,
      enabledModelIds,
      newlyDiscoveredIds,
      removedModelIds,
    };
    saveToDisk(catalogPath, state);
    return getSnapshot();
  }

  return {
    catalogPath,
    getSnapshot,
    listModels,
    findModel,
    isEnabled,
    listEnabledReadyModels,
    setEnabledModelIds,
    applyPulledModels,
  };
}

/**
 * Live discovery against https://idrawweb.dobest.com:
 * 1) Reads homepage HTML -> finds component-common-*.js (+ view-drawyouchuan-*.js).
 * 2) Parses active & disabled painting models across GPT, Gemini, Jimeng, Qwen, Youchuan,
 *    and detects any brand-new painting tabs added to Xiaohui's `gDraw` menu.
 * 3) Follows HTTP 302 on each model's live `/desc?action=<id>` endpoint (and probes
 *    `maxAction + 1` per family) to obtain real dynamic parameter schemas.
 */
export async function discoverIdrawModels({ baseUrl, fetchFollowing, log = () => {} }) {
  const origin = String(baseUrl || 'https://idrawweb.dobest.com').replace(/\/+$/u, '');
  const home = await fetchFollowing(`${origin}/`, { accept: 'text/html,application/xhtml+xml' });
  if (home.statusCode < 200 || home.statusCode >= 300 || !home.body.length) {
    throw Object.assign(new Error(`无法访问小绘主页（HTTP ${home.statusCode}）。`), {
      code: 'PROVIDER_IDRAW_PULL_UNREACHABLE',
      statusCode: 502,
    });
  }
  const homeHtml = home.body.toString('utf8');
  let commonScriptPath = extractAssetPath(homeHtml, /\/js\/component-common-[A-Za-z0-9_-]+\.js/u);
  let appRelease = '';

  const entryScriptPath = extractAssetPath(homeHtml, /\/js\/index-[A-Za-z0-9_-]+\.js/u);
  if (entryScriptPath) {
    try {
      const entryRes = await fetchFollowing(`${origin}${entryScriptPath}`, { accept: '*/*' });
      if (entryRes.statusCode >= 200 && entryRes.statusCode < 300) {
        const entryText = entryRes.body.toString('utf8');
        const relMatch = /release\s*:\s*["']([^"']+)["']/u.exec(entryText)
          || /APP_VERSION[^"']*["']([0-9]+\.[0-9]+\.[0-9]+[^"']*)["']/u.exec(entryText);
        if (relMatch) appRelease = relMatch[1].trim();
        if (!commonScriptPath) {
          const importedCommon = /["'](?:\.\/|\/js\/)(component-common-[A-Za-z0-9_-]+\.js)["']/u.exec(entryText);
          if (importedCommon) commonScriptPath = `/js/${importedCommon[1]}`;
        }
      }
    } catch {
      // Non-fatal: release metadata is informational.
    }
  }

  if (!commonScriptPath) {
    throw Object.assign(new Error('未能从小绘页面定位模型配置脚本。'), {
      code: 'PROVIDER_IDRAW_PULL_PARSE_FAILED',
      statusCode: 502,
    });
  }

  const commonRes = await fetchFollowing(`${origin}${commonScriptPath}`, { accept: '*/*' });
  if (commonRes.statusCode < 200 || commonRes.statusCode >= 300 || !commonRes.body.length) {
    throw Object.assign(new Error(`拉取小绘配置脚本失败（HTTP ${commonRes.statusCode}）。`), {
      code: 'PROVIDER_IDRAW_PULL_UNREACHABLE',
      statusCode: 502,
    });
  }
  const commonJs = commonRes.body.toString('utf8');

  const discovered = [];
  const discoveredByFamilyAction = new Map();

  // 1) Parse the 4 schedule-based painting families: gpt, gemini, jimeng, qwen
  for (const [family, cfg] of Object.entries(KNOWN_FAMILY_CONFIG)) {
    const parsedFlow = extractScheduleFamilyFromBundle(commonJs, family, cfg);
    const items = parsedFlow.items;
    const enumMap = parsedFlow.enumMap;
    const addPath = parsedFlow.addPath || cfg.addPath;
    const descPath = parsedFlow.descPath || cfg.descPath;

    let maxAction = -1;
    for (const item of items) {
      if (Number.isInteger(item.id) && item.id > maxAction) maxAction = item.id;
    }

    // Fetch live dynamic JSON schema (following 302) for each item + probe maxAction + 1
    const actionTargets = items.map((item) => ({ item, probed: false }));
    if (maxAction >= 0) {
      actionTargets.push({ item: { id: maxAction + 1, name: '', desc: '', note: '', disabled: false }, probed: true });
    }

    const schemaResults = await mapWithConcurrency(actionTargets, 6, async ({ item, probed }) => {
      const schema = await fetchDynamicSchemaJson(fetchFollowing, `${origin}${descPath}?action=${encodeURIComponent(String(item.id))}`);
      return { item, probed, schema };
    });

    for (const { item, probed, schema } of schemaResults) {
      if (probed && !schema) continue;
      const payloadKey = enumMap.get(item.id) || (schema ? inferPayloadKeyFromSchema(family, item.id, schema) : '');
      if (!payloadKey && probed) continue;
      const spec = buildScheduleModelSpec({
        family,
        cfg,
        addPath,
        item,
        payloadKey: payloadKey || `action_${item.id}`,
        schema,
        probed,
      });
      if (spec) {
        discovered.push(spec);
        discoveredByFamilyAction.set(`${family}:${item.id}`, spec);
      }
    }
  }

  // 2) Parse Youchuan (Midjourney / Niji) models from component-common + view-drawyouchuan
  const ycChunkMatch = /["'](?:\.\/|\/?js\/)(view-drawyouchuan-[A-Za-z0-9_-]+\.js)["']/u.exec(commonJs);
  let ycJs = '';
  if (ycChunkMatch) {
    try {
      const ycRes = await fetchFollowing(`${origin}/js/${ycChunkMatch[1]}`, { accept: '*/*' });
      if (ycRes.statusCode >= 200 && ycRes.statusCode < 300) ycJs = ycRes.body.toString('utf8');
    } catch {
      // Fall back to defaults for Youchuan capabilities.
    }
  }
  const ycModels = extractYouchuanModelsFromBundle(commonJs, ycJs);
  discovered.push(...ycModels);

  // 3) Detect any brand-new unknown painting tabs in Xiaohui's `gDraw` menu
  const knownMenuKeys = new Set(['drawGpt', 'drawGemini', 'drawJimeng', 'drawQwen', 'drawYouchuan', 'draw']);
  const menuTabs = extractDrawMenuTabs(commonJs);
  for (const tab of menuTabs) {
    if (!tab.key || knownMenuKeys.has(tab.key)) continue;
    discovered.push({
      remoteModelId: canonicalIdrawRemoteModelId('unknown', tab.key),
      displayName: `${tab.label || tab.key}（新系列）`,
      shortName: tab.label || tab.key,
      family: 'unknown',
      endpointPath: '',
      payloadKey: tab.key,
      action: 0,
      description: '小绘绘画菜单中新发现的独立系列，需补充提交协议后启用',
      operations: ['text-to-image', 'image-edit'],
      maxReferenceCount: 0,
      supportedSizes: [...IDRAW_SPINE_SIZES],
      supportsAlpha: null,
      resolutions: [],
      qualities: [],
      ready: false,
      disabledOnServer: false,
      source: 'pulled',
      pendingNote: `检测到小绘新上线绘画板块「${tab.label || tab.key}」（${tab.key}），暂未适配提交协议`,
    });
  }

  log({
    event: 'idraw-models-pulled',
    appRelease,
    count: discovered.length,
    readyCount: discovered.filter((m) => m.ready && !m.disabledOnServer).length,
  });

  return {
    appRelease,
    pulledAt: new Date().toISOString(),
    models: sortModels(discovered),
  };
}

async function fetchDynamicSchemaJson(fetchFollowing, url) {
  try {
    const res = await fetchFollowing(url, { accept: 'application/json' });
    if (res.statusCode < 200 || res.statusCode >= 300 || !res.body.length) return null;
    const parsed = JSON.parse(res.body.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    // Empty wrapper `{ code: 0, message: "", data: {} }` means no schema for that action.
    if ('code' in parsed && 'data' in parsed && (!parsed.data || Object.keys(parsed.data).length === 0)) {
      return null;
    }
    return {
      schemaUrl: res.finalUrl || url,
      schema: parsed,
    };
  } catch {
    return null;
  }
}

function buildScheduleModelSpec({ family, cfg, addPath, item, payloadKey, schema: schemaBundle, probed }) {
  const schema = schemaBundle?.schema ?? null;
  const noteUpstream = parseNoteUpstream(item.note);
  const schemaModelDefault = typeof schema?.model?.default === 'string' ? schema.model.default.trim() : '';
  const upstreamModelId = schemaModelDefault || noteUpstream || '';

  let rawName = String(item.name || '').trim();
  if (!rawName && upstreamModelId) rawName = upstreamModelId;
  if (!rawName && schemaBundle?.schemaUrl) {
    const m = /dynamic\.([A-Za-z0-9_]+)\.json/u.exec(schemaBundle.schemaUrl);
    rawName = m ? m[1].replace(/GenImgReq$|Req$/u, '') : `${family.toUpperCase()} #${item.id}`;
  }
  if (!rawName) return null;

  const displayName = cfg.displayPrefix && !rawName.startsWith(cfg.displayPrefix.trim())
    ? `${cfg.displayPrefix}${rawName}`
    : rawName;
  const shortName = displayName.replace(/^GPT Image\s+/u, '').replace(/^即梦\s*图片\s*/u, '即梦 ');

  const remoteModelId = canonicalIdrawRemoteModelId(family, payloadKey);
  const builtinFallback = IDRAW_IMAGE_MODELS.find((m) => m.remoteModelId === remoteModelId) ?? null;

  // Extract capabilities from live dynamic JSON schema (falling back cleanly to builtin if schema unreachable)
  const adaptiveOpts = Array.isArray(schema?.adaptive?.options) ? schema.adaptive.options : null;
  const resolutionOpts = Array.isArray(schema?.resolution?.options) ? schema.resolution.options : null;
  const qualityOpts = Array.isArray(schema?.quality?.options) ? schema.quality.options : null;
  const backgroundOpts = Array.isArray(schema?.background?.options) ? schema.background.options : null;

  const resolutionWireValues = adaptiveOpts
    ? adaptiveOpts.map((o) => String(typeof o === 'object' ? (o.value ?? o.name ?? '') : o)).filter(Boolean)
    : resolutionOpts
      ? resolutionOpts.map((o) => String(typeof o === 'object' ? (o.value ?? o.name ?? '') : o)).filter(Boolean)
      : builtinFallback?.resolutionWireValues
        ? [...builtinFallback.resolutionWireValues]
        : [];

  const resolutions = normalizeResolutions(resolutionWireValues, builtinFallback?.resolutions);

  const qualityWireValues = qualityOpts
    ? qualityOpts.map((o) => String(typeof o === 'object' ? (o.value ?? o.name ?? '') : o)).filter(Boolean)
    : builtinFallback?.qualityWireValues
      ? [...builtinFallback.qualityWireValues]
      : [];

  const qualities = normalizeQualities(qualityWireValues, builtinFallback?.qualities);

  let maxReferenceCount = builtinFallback?.maxReferenceCount ?? 4;
  if (schema?.images) {
    const rawMax = Number(schema.images.max_len ?? schema.images.max ?? schema.images.count);
    if (Number.isFinite(rawMax) && rawMax >= 0) maxReferenceCount = Math.floor(rawMax);
  } else if (schema && !('images' in schema)) {
    maxReferenceCount = 0;
  }

  let maxPromptChars = builtinFallback?.maxPromptChars;
  if (schema?.prompt) {
    const rawPromptMax = Number(schema.prompt.max_len ?? schema.prompt.max);
    if (Number.isFinite(rawPromptMax) && rawPromptMax > 0) maxPromptChars = Math.floor(rawPromptMax);
  }
  if (!maxPromptChars) {
    maxPromptChars = family === 'jimeng' ? 1000 : family === 'gpt' ? 4000 : 2000;
  }

  const backgroundInfo = extractBackgroundSupport(backgroundOpts, builtinFallback);
  const supportsLayerDecomposition = Boolean(schema?.layer_decomposition) || Boolean(builtinFallback?.supportsLayerDecomposition);

  const sizeMode = adaptiveOpts
    ? 'adaptive-ratio'
    : (resolutionOpts || schema?.aspect_ratio)
      ? 'resolution-aspect'
      : builtinFallback?.schemaFieldHints?.sizeMode ?? (family === 'gemini' ? 'resolution-aspect' : 'adaptive-ratio');

  const schemaFieldHints = {
    sizeMode,
    ...(schema?.model ? { hasModelField: true } : builtinFallback?.schemaFieldHints?.hasModelField ? { hasModelField: true } : {}),
    ...(schemaModelDefault ? { modelDefault: schemaModelDefault } : builtinFallback?.schemaFieldHints?.modelDefault ? { modelDefault: builtinFallback.schemaFieldHints.modelDefault } : {}),
    ...(schema?.n ? { hasNField: true } : builtinFallback?.schemaFieldHints?.hasNField ? { hasNField: true } : {}),
    ...(schema?.optimize_prompt ? { hasOptimizePrompt: true } : {}),
    ...(schema?.watermark ? { hasWatermark: true } : {}),
    ...(schema?.enable_thinking ? { hasEnableThinking: true } : {}),
    ...(schema?.thinking ? { hasThinking: true } : {}),
  };

  const disabledOnServer = Boolean(item.disabled);
  const operations = maxReferenceCount > 0 ? ['text-to-image', 'image-edit'] : ['text-to-image'];
  const hasRealPayloadKey = Boolean(payloadKey && !payloadKey.startsWith('action_'));
  const ready = !disabledOnServer && (!probed || hasRealPayloadKey);

  return {
    remoteModelId,
    displayName,
    shortName,
    family,
    endpointPath: addPath,
    payloadKey,
    action: item.id,
    ...(upstreamModelId ? { upstreamModelId } : {}),
    ...(item.desc ? { description: item.desc } : builtinFallback?.description ? { description: builtinFallback.description } : {}),
    operations,
    maxReferenceCount,
    ...(maxPromptChars ? { maxPromptChars } : {}),
    supportedSizes: [...cfg.defaultSizes],
    supportsAlpha: backgroundInfo.supportsAlpha,
    ...(backgroundInfo.backgroundValues ? { backgroundValues: backgroundInfo.backgroundValues } : {}),
    ...(supportsLayerDecomposition ? { supportsLayerDecomposition: true } : {}),
    resolutions,
    ...(resolutionWireValues.length ? { resolutionWireValues } : {}),
    qualities,
    ...(qualityWireValues.length ? { qualityWireValues } : {}),
    schemaFieldHints,
    ready,
    ...(disabledOnServer ? { disabledOnServer: true } : {}),
    source: 'pulled',
    ...(disabledOnServer
      ? { pendingNote: '该型号已在小绘服务端下架' }
      : !ready
        ? { pendingNote: '后端已探测到新 action，等待小绘前端同步 payloadKey' }
        : {}),
  };
}

function extractScheduleFamilyFromBundle(js, family, cfg) {
  let arrayName = '';
  for (const storeName of cfg.storeHints) {
    const idx = js.indexOf(`It("${storeName}"`);
    if (idx === -1) continue;
    const slice = js.slice(idx, idx + 450);
    const arrMatch = /\[\.\.\.([A-Za-z0-9_$]+)\]/u.exec(slice);
    if (arrMatch) {
      arrayName = arrMatch[1];
      break;
    }
  }

  let items = [];
  let enumMap = new Map();
  if (arrayName) {
    const arrDef = findConstArrayDefinition(js, arrayName);
    if (arrDef) {
      items = parseSimpleObjectArray(arrDef.text);
      // The action -> payloadKey TS enum is typically declared right before the flow array.
      const beforeSlice = js.slice(Math.max(0, arrDef.start - 900), arrDef.start);
      enumMap = parseNearestTsEnum(beforeSlice);
    }
  }

  // Fallback: locate endpoint URLs dynamically if present in bundle
  const addPath = findEndpointPath(js, family, 'add') || cfg.addPath;
  const descPath = findEndpointPath(js, family, 'desc') || cfg.descPath;

  return { items, enumMap, addPath, descPath };
}

function extractYouchuanModelsFromBundle(commonJs, ycJs) {
  // Locate Youchuan list via `export{ ... as dT }` or searching for `IMAGEYC-v`
  let arrayText = '';
  const posterIdx = commonJs.indexOf('/static/youchuan/IMAGEYC-');
  if (posterIdx !== -1) {
    // Walk backwards to the `[` starting the array declaration
    const startSearch = commonJs.lastIndexOf('=[{', posterIdx);
    if (startSearch !== -1) {
      arrayText = extractBalanced(commonJs, startSearch + 1, '[', ']');
    }
  }

  const parsedItems = arrayText ? parseSimpleObjectArray(arrayText) : [];
  if (!parsedItems.length) {
    return IDRAW_IMAGE_MODELS.filter((m) => m.family === 'youchuan').map((m) => ({ ...m, source: 'pulled' }));
  }

  // Detect which Youchuan versions support hd / edit_mode / custom max_len from view-drawyouchuan
  const ycCaps = parseYouchuanCapabilities(ycJs);

  return parsedItems
    .filter((item) => typeof item.id === 'string' && item.id.trim())
    .map((item) => {
      const versionKey = String(item.id).trim();
      const remoteModelId = canonicalIdrawRemoteModelId('youchuan', versionKey);
      const builtin = IDRAW_IMAGE_MODELS.find((m) => m.remoteModelId === remoteModelId) ?? null;
      const cap = ycCaps.get(versionKey) ?? null;

      const supportsHd = cap ? cap.supportsHd : (builtin?.supportsHd ?? /^(?:v8\.|v9\.|niji[89])/iu.test(versionKey));
      const supportsEditMode = cap ? cap.supportsEditMode : (builtin?.supportsEditMode ?? /^(?:v8\.|v9\.|niji[89])/iu.test(versionKey));
      const maxReferenceCount = cap
        ? cap.maxReferenceCount
        : (builtin?.maxReferenceCount ?? (supportsEditMode ? 4 : versionKey === 'niji7' ? 2 : 3));
      const maxPromptChars = builtin?.maxPromptChars ?? (/^v8\./iu.test(versionKey) ? 1024 : 2000);
      const disabledOnServer = Boolean(item.disabled);
      const rawName = String(item.name || versionKey).trim();
      const displayName = rawName.startsWith('悠船') ? rawName : `悠船 ${rawName}`;
      const shortName = rawName.replace(/^Model\s+/iu, '悠船 ');

      return {
        remoteModelId,
        displayName,
        shortName: shortName.startsWith('悠船') ? shortName : `悠船 ${shortName}`,
        family: 'youchuan',
        endpointPath: '/front/api/schedule/v1/yc/diffusion',
        payloadKey: versionKey,
        action: 0,
        upstreamModelId: `youchuan-${versionKey}`,
        ...(item.desc ? { description: item.desc } : builtin?.description ? { description: builtin.description } : {}),
        operations: ['text-to-image', 'image-edit'],
        maxReferenceCount,
        maxPromptChars,
        supportedSizes: [...IDRAW_SPINE_SIZES],
        supportsAlpha: null,
        ...(supportsHd ? { supportsHd: true } : {}),
        ...(supportsEditMode ? { supportsEditMode: true } : {}),
        resolutions: supportsHd ? ['1K', '2K'] : ['1K'],
        qualities: [],
        schemaFieldHints: { sizeMode: 'youchuan' },
        ready: !disabledOnServer,
        ...(disabledOnServer ? { disabledOnServer: true, pendingNote: '该型号已在小绘服务端下架' } : {}),
        source: 'pulled',
      };
    });
}

function parseYouchuanCapabilities(ycJs) {
  const map = new Map();
  if (!ycJs) return map;
  // In view-drawyouchuan, schema objects look like: `Te={version:1,...,hd:L,...,edit_mode:j,...,init_images:r}`
  // and `Ce={[o.V8_2]:Te,[o.V8_1]:Ae,[o.V7]:K,...}`
  const ceMatch = /\{(\[[A-Za-z0-9_$]+\.[A-Za-z0-9_]+\]:[A-Za-z0-9_$]+(?:,\[[A-Za-z0-9_$]+\.[A-Za-z0-9_]+\]:[A-Za-z0-9_$]+)+)\}/u.exec(ycJs);
  if (!ceMatch) return map;
  const pairs = [...ceMatch[1].matchAll(/\[[A-Za-z0-9_$]+\.([A-Za-z0-9_]+)\]:([A-Za-z0-9_$]+)/gu)];
  for (const [, enumKey, schemaVar] of pairs) {
    const versionKey = enumKey.toLowerCase().replace(/^v(\d+)_(\d+)$/u, 'v$1.$2');
    const varRe = new RegExp(`(?:const |let |var |,)${escapeRegex(schemaVar)}=\\{([^}]{10,1200})\\}`, 'u');
    const varMatch = varRe.exec(ycJs);
    if (!varMatch) continue;
    const body = varMatch[1];
    const supportsHd = /\bhd\s*:/u.test(body);
    const supportsEditMode = /\bedit_mode\s*:/u.test(body);
    let maxReferenceCount = supportsEditMode ? 4 : 3;
    if (versionKey === 'niji7' && !supportsEditMode) maxReferenceCount = 2;
    map.set(versionKey, { supportsHd, supportsEditMode, maxReferenceCount });
  }
  return map;
}

function extractDrawMenuTabs(commonJs) {
  const gDrawIdx = commonJs.indexOf('key:"gDraw"');
  if (gDrawIdx === -1) return [];
  const childrenIdx = commonJs.indexOf('children:[', gDrawIdx);
  if (childrenIdx === -1 || childrenIdx - gDrawIdx > 300) return [];
  const arrText = extractBalanced(commonJs, childrenIdx + 'children:'.length, '[', ']');
  if (!arrText) return [];
  return parseSimpleObjectArray(arrText);
}

function findEndpointPath(js, family, kind) {
  const patterns = {
    gpt: kind === 'add' ? /["'](\/front\/api\/schedule\/v\d+\/gpt\/photo\/add)["']/u : /["'](\/front\/api\/schedule\/v\d+\/gpt\/photo\/desc)["']/u,
    gemini: kind === 'add' ? /["'](\/front\/api\/schedule\/v\d+\/gemini\/photo\/add)["']/u : /["'](\/front\/api\/schedule\/v\d+\/gemini\/photo\/desc)["']/u,
    qwen: kind === 'add' ? /["'](\/front\/api\/schedule\/v\d+\/qwen\/photo\/add)["']/u : /["'](\/front\/api\/schedule\/v\d+\/qwen\/photo\/desc)["']/u,
    jimeng: kind === 'add' ? /["'](\/front\/api\/schedule\/v\d+\/jimeng\/photo\/add)["']/u : /["'](\/front\/api\/schedule\/v\d+\/jimeng\/photo\/desc)["']/u,
  };
  const m = patterns[family]?.exec(js);
  return m ? m[1] : '';
}

function findConstArrayDefinition(js, varName) {
  const re = new RegExp(`(?:const |let |var |,)${escapeRegex(varName)}=\\[`, 'gu');
  let m;
  while ((m = re.exec(js))) {
    const bracketStart = m.index + m[0].length - 1;
    const text = extractBalanced(js, bracketStart, '[', ']');
    if (text && text.includes('name:')) {
      return { start: m.index, text };
    }
  }
  return null;
}

function parseNearestTsEnum(slice) {
  // Matches TypeScript compiled numeric enum patterns: `e[e.gpt_image_25_sunburst=2]="gpt_image_25_sunburst"`
  // Take the LAST enum block in `slice`.
  const blockRe = /\([A-Za-z0-9_$]+=>\(([^)]+)\)\)/gu;
  let lastBlock = '';
  let m;
  while ((m = blockRe.exec(slice))) lastBlock = m[1];
  const map = new Map();
  if (!lastBlock) return map;
  const entryRe = /\[[A-Za-z0-9_$]+\.([A-Za-z0-9_]+)\s*=\s*(\d+)\]\s*=\s*["']([^"']+)["']/gu;
  while ((m = entryRe.exec(lastBlock))) {
    map.set(Number(m[2]), m[3] || m[1]);
  }
  return map;
}

function inferPayloadKeyFromSchema(family, actionId, schemaBundle) {
  const url = String(schemaBundle?.schemaUrl || '');
  const m = /dynamic\.([A-Za-z0-9_]+)\.json/u.exec(url);
  if (m) {
    const clean = m[1].replace(/GenImgReq$|Req$/u, '');
    return clean.replace(/([a-z0-9])([A-Z])/gu, '$1_$2').toLowerCase();
  }
  return `${family}_${actionId}`;
}

/**
 * Pure, safe parser for flat JS object-literal arrays such as
 * `[{id:2,subType:703,name:"GPT Image 2.5 Sunburst",desc:"...",disabled:!0}]`.
 * Never invokes eval or Function.
 */
export function parseSimpleObjectArray(arrayText) {
  const items = [];
  if (!arrayText || arrayText[0] !== '[') return items;
  let i = 1;
  while (i < arrayText.length) {
    if (arrayText[i] === '{') {
      const objText = extractBalanced(arrayText, i, '{', '}');
      if (!objText) break;
      const obj = parseFlatJsObject(objText);
      if (obj) items.push(obj);
      i += objText.length;
    } else {
      i += 1;
    }
  }
  return items;
}

function parseFlatJsObject(objText) {
  const body = objText.slice(1, -1);
  const result = {};
  let i = 0;
  const len = body.length;
  const skipWs = () => { while (i < len && /[\s,]/u.test(body[i])) i += 1; };

  while (i < len) {
    skipWs();
    if (i >= len) break;
    // Read key (identifier or quoted string)
    let key = '';
    if (body[i] === '"' || body[i] === "'") {
      const str = readJsString(body, i);
      key = str.value;
      i = str.next;
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/u.test(body[i])) i += 1;
      key = body.slice(start, i);
    }
    while (i < len && /\s/u.test(body[i])) i += 1;
    if (!key || body[i] !== ':') {
      // Skip to next comma at depth 0
      i = skipToNextComma(body, i);
      continue;
    }
    i += 1; // skip ':'
    while (i < len && /\s/u.test(body[i])) i += 1;
    if (i >= len) break;

    const ch = body[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const str = readJsString(body, i);
      result[key] = str.value;
      i = str.next;
    } else if (ch === '[' || ch === '{') {
      const nested = extractBalanced(body, i, ch, ch === '[' ? ']' : '}');
      i += nested ? nested.length : 1;
    } else {
      const start = i;
      i = skipToNextComma(body, i);
      const rawVal = body.slice(start, i).trim();
      if (rawVal === '!0' || rawVal === 'true') result[key] = true;
      else if (rawVal === '!1' || rawVal === 'false') result[key] = false;
      else if (rawVal === 'null') result[key] = null;
      else if (/^-?\d+(?:\.\d+)?$/u.test(rawVal)) result[key] = Number(rawVal);
      else result[key] = rawVal;
    }
  }
  return Object.keys(result).length ? result : null;
}

function readJsString(text, start) {
  const quote = text[start];
  let out = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === 'n') { out += '\n'; i += 2; continue; }
      if (next === 'r') { out += '\r'; i += 2; continue; }
      if (next === 't') { out += '\t'; i += 2; continue; }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/u.test(text.slice(i + 2, i + 6))) {
        out += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      }
      out += next;
      i += 2;
      continue;
    }
    if (ch === quote) return { value: out, next: i + 1 };
    out += ch;
    i += 1;
  }
  return { value: out, next: text.length };
}

function skipToNextComma(text, start) {
  let depth = 0;
  let inStr = null;
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === inStr) inStr = null;
    } else {
      if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
      else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) return i;
    }
    i += 1;
  }
  return text.length;
}

function extractBalanced(str, startIdx, openCh, closeCh) {
  if (str[startIdx] !== openCh) return '';
  let depth = 0;
  let inStr = null;
  for (let i = startIdx; i < str.length; i += 1) {
    const ch = str[i];
    if (inStr) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === inStr) inStr = null;
    } else {
      if (ch === '"' || ch === "'" || ch === '`') inStr = ch;
      else if (ch === openCh) depth += 1;
      else if (ch === closeCh) {
        depth -= 1;
        if (depth === 0) return str.slice(startIdx, i + 1);
      }
    }
  }
  return '';
}

function extractAssetPath(html, pattern) {
  const m = pattern.exec(html);
  return m ? m[0] : '';
}

function parseNoteUpstream(note) {
  const text = String(note || '').trim();
  if (!text) return '';
  const m = /^by\s*:?\s*(.+)$/iu.exec(text);
  return m ? m[1].trim() : text;
}

function normalizeResolutions(wireValues, fallback) {
  const out = [];
  for (const raw of wireValues) {
    const up = String(raw || '').trim().toUpperCase();
    if (VALID_RESOLUTIONS.has(up) && !out.includes(up)) out.push(up);
  }
  if (out.length) return out;
  return Array.isArray(fallback) ? [...fallback] : [];
}

function normalizeQualities(wireValues, fallback) {
  if (!wireValues.length) return Array.isArray(fallback) ? [...fallback] : [];
  const out = ['auto'];
  for (const raw of wireValues) {
    const low = String(raw || '').trim().toLowerCase();
    if (VALID_QUALITIES.has(low) && !out.includes(low)) out.push(low);
  }
  return out.length > 1 ? out : [];
}

function extractBackgroundSupport(options, fallback) {
  if (!Array.isArray(options) || !options.length) {
    return {
      supportsAlpha: fallback?.supportsAlpha ?? null,
      backgroundValues: fallback?.backgroundValues,
    };
  }
  let transparent = '';
  let opaque = '';
  let auto = '';
  for (const opt of options) {
    const val = String(typeof opt === 'object' ? (opt.value ?? opt.name ?? '') : opt).trim();
    const label = String(typeof opt === 'object' ? (opt.name ?? opt.value ?? '') : opt).trim();
    if (/transparent|透明/iu.test(val) || /^透明$/u.test(label)) {
      if (!/不透明|opaque/iu.test(val) && !/不透明/u.test(label)) transparent = val;
    }
    if (/opaque|不透明/iu.test(val) || /不透明/u.test(label)) opaque = val;
    if (/^auto$|^自动$/iu.test(val) || /^自动$/u.test(label)) auto = val;
  }
  if (transparent && opaque) {
    return {
      supportsAlpha: true,
      backgroundValues: { transparent, opaque, ...(auto ? { auto } : {}) },
    };
  }
  return { supportsAlpha: null, backgroundValues: undefined };
}

function sortModels(models) {
  const orderOf = (family) => {
    const idx = IDRAW_FAMILY_ORDER.indexOf(family);
    return idx === -1 ? 99 : idx;
  };
  return models
    .map((model, index) => ({ model, index }))
    .sort((a, b) => (
      Number(Boolean(a.model.disabledOnServer)) - Number(Boolean(b.model.disabledOnServer))
      || orderOf(a.model.family) - orderOf(b.model.family)
      || a.index - b.index
    ))
    .map((entry) => entry.model);
}

function cloneBuiltinModels() {
  return IDRAW_IMAGE_MODELS.map((m) => ({
    ...m,
    operations: [...m.operations],
    supportedSizes: [...m.supportedSizes],
    resolutions: [...m.resolutions],
    qualities: [...m.qualities],
    ...(m.resolutionWireValues ? { resolutionWireValues: [...m.resolutionWireValues] } : {}),
    ...(m.qualityWireValues ? { qualityWireValues: [...m.qualityWireValues] } : {}),
    ...(m.backgroundValues ? { backgroundValues: { ...m.backgroundValues } } : {}),
    ...(m.schemaFieldHints ? { schemaFieldHints: { ...m.schemaFieldHints } } : {}),
  }));
}

function sanitizeModelSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const remoteModelId = typeof raw.remoteModelId === 'string' ? raw.remoteModelId.trim() : '';
  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
  const family = IDRAW_FAMILY_ORDER.includes(raw.family) ? raw.family : 'unknown';
  if (!remoteModelId || !displayName) return null;
  const resolutions = Array.isArray(raw.resolutions)
    ? raw.resolutions.filter((r) => VALID_RESOLUTIONS.has(r))
    : [];
  const qualities = Array.isArray(raw.qualities)
    ? raw.qualities.filter((q) => VALID_QUALITIES.has(q))
    : [];
  const operations = Array.isArray(raw.operations)
    ? raw.operations.filter((op) => op === 'text-to-image' || op === 'image-edit')
    : ['text-to-image', 'image-edit'];
  const builtinFallback = IDRAW_IMAGE_MODELS.find((m) => m.remoteModelId === remoteModelId) ?? null;
  const rawMaxPrompt = Number(raw.maxPromptChars);
  const maxPromptChars = Number.isSafeInteger(rawMaxPrompt) && rawMaxPrompt > 0
    ? rawMaxPrompt
    : builtinFallback?.maxPromptChars ?? (family === 'jimeng' ? 1000 : family === 'gpt' ? 4000 : family === 'youchuan' ? 2000 : family === 'gemini' || family === 'qwen' ? 2000 : undefined);
  return {
    remoteModelId,
    displayName,
    shortName: typeof raw.shortName === 'string' && raw.shortName.trim() ? raw.shortName.trim() : displayName,
    family,
    endpointPath: typeof raw.endpointPath === 'string' ? raw.endpointPath.trim() : '',
    payloadKey: typeof raw.payloadKey === 'string' ? raw.payloadKey.trim() : '',
    action: Number.isSafeInteger(raw.action) ? raw.action : 0,
    operations: operations.length ? operations : ['text-to-image'],
    maxReferenceCount: Number.isSafeInteger(raw.maxReferenceCount) && raw.maxReferenceCount >= 0 ? raw.maxReferenceCount : 0,
    ...(maxPromptChars ? { maxPromptChars } : {}),
    supportedSizes: Array.isArray(raw.supportedSizes) && raw.supportedSizes.length
      ? raw.supportedSizes.filter((s) => typeof s === 'string')
      : [...IDRAW_SPINE_SIZES],
    supportsAlpha: raw.supportsAlpha === true ? true : raw.supportsAlpha === false ? false : null,
    resolutions,
    qualities,
    ...(typeof raw.upstreamModelId === 'string' && raw.upstreamModelId.trim() ? { upstreamModelId: raw.upstreamModelId.trim() } : {}),
    ...(typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description.trim() } : {}),
    ...(raw.backgroundValues && typeof raw.backgroundValues === 'object' ? { backgroundValues: { ...raw.backgroundValues } } : {}),
    ...(raw.supportsLayerDecomposition ? { supportsLayerDecomposition: true } : {}),
    ...(raw.supportsHd ? { supportsHd: true } : {}),
    ...(raw.supportsEditMode ? { supportsEditMode: true } : {}),
    ...(Array.isArray(raw.resolutionWireValues) && raw.resolutionWireValues.length ? { resolutionWireValues: raw.resolutionWireValues.map(String) } : {}),
    ...(Array.isArray(raw.qualityWireValues) && raw.qualityWireValues.length ? { qualityWireValues: raw.qualityWireValues.map(String) } : {}),
    ...(raw.schemaFieldHints && typeof raw.schemaFieldHints === 'object' ? { schemaFieldHints: { ...raw.schemaFieldHints } } : {}),
    ready: raw.ready === true,
    ...(raw.disabledOnServer ? { disabledOnServer: true } : {}),
    source: raw.source === 'pulled' ? 'pulled' : 'builtin',
    ...(typeof raw.pendingNote === 'string' && raw.pendingNote.trim() ? { pendingNote: raw.pendingNote.trim() } : {}),
  };
}

function loadFromDisk(catalogPath) {
  const defaultState = {
    schemaVersion: IDRAW_CATALOG_CACHE_SCHEMA,
    pulledAt: null,
    appRelease: '',
    models: cloneBuiltinModels(),
    enabledModelIds: [...DEFAULT_IDRAW_ENABLED_MODEL_IDS],
    newlyDiscoveredIds: [],
    removedModelIds: [],
  };
  if (!catalogPath || !fs.existsSync(catalogPath)) return defaultState;
  try {
    const raw = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    if (!raw || typeof raw !== 'object' || raw.schemaVersion !== IDRAW_CATALOG_CACHE_SCHEMA) return defaultState;
    const models = Array.isArray(raw.models) ? raw.models.map(sanitizeModelSpec).filter(Boolean) : [];
    const enabledModelIds = Array.isArray(raw.enabledModelIds)
      ? raw.enabledModelIds.filter((id) => typeof id === 'string' && id.trim())
      : [...DEFAULT_IDRAW_ENABLED_MODEL_IDS];
    return {
      schemaVersion: IDRAW_CATALOG_CACHE_SCHEMA,
      pulledAt: typeof raw.pulledAt === 'string' ? raw.pulledAt : null,
      appRelease: typeof raw.appRelease === 'string' ? raw.appRelease : '',
      models: models.length ? models : cloneBuiltinModels(),
      enabledModelIds,
      newlyDiscoveredIds: Array.isArray(raw.newlyDiscoveredIds) ? raw.newlyDiscoveredIds.filter((x) => typeof x === 'string') : [],
      removedModelIds: Array.isArray(raw.removedModelIds) ? raw.removedModelIds.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return defaultState;
  }
}

function saveToDisk(catalogPath, state) {
  if (!catalogPath) return;
  try {
    fs.mkdirSync(path.dirname(catalogPath), { recursive: true });
    const tmp = `${catalogPath}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, catalogPath);
  } catch {
    // Non-fatal persistence error; in-memory catalog remains active.
  }
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
