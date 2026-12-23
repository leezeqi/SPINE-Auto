import {
  arrayOf,
  enumeration,
  exactKeys,
  hash,
  isoUtc,
  record,
  schema,
  stringArray,
  text,
} from '../../modules/contracts/validation.ts';
import type { ModelFunctionTag } from './types.ts';
import { DMX_IMAGE_BINDINGS, DMX_IMAGE_EXACT_MODELS } from './dmxImageBindingManifest.ts';
/**
 * Documented capabilities of a DMXAPI image model family, separated from
 * SPINE runtime adapter support. A registry hit only proves the model is
 * catalogued; it never proves an Images endpoint is callable.
 */
export type DmxApiImageModelRegistryEntry = {
  schemaVersion: 'dmxapi-image-model-registry-entry-1';
  familyId: string;
  exactRemoteModelIds: string[];
  aliases: Record<string, string>;
  displayName: string;
  functionTags: ModelFunctionTag[];
  protocol: 'openai-images' | 'responses' | 'gemini-generate-content' | 'chat-completions';
  endpoints: string[];
  limits: {
    supportedSizes: string[] | 'provider-defined';
    supportsMask: boolean | 'not-documented';
    maxReferenceCount: number | 'not-documented';
    outputFormats: Array<'png' | 'jpeg' | 'webp' | 'svg'>;
  };
  /** SPINE runtime adapter implementation state. */
  adapterStatus: 'implemented' | 'metadata-only';
  /** Catalog sync state, independent from adapter implementation. */
  catalogStatus: 'documented' | 'catalogued-pending-sync' | 'conflict';
  operationProfileIds: string[];
  documentationUrl: string;
  endpointEvidence: string[];
  codeExampleEvidence: string[];
  sourceDocument: string;
};

/**
 * Versioned, sanitized snapshot of the DMXAPI drawing-model navigation.
 * The snapshot is produced by a Host-only catalog sync job and read by the
 * SPA; it never contains credentials or full provider responses.
 */
export type DmxApiImageModelCatalogSnapshot = {
  schemaVersion: 'dmxapi-image-model-catalog-1';
  sourceUrl: string;
  catalogSourceHash: string;
  parserVersion: number;
  lastSyncedAt: string;
  stale: boolean;
  entries: DmxApiImageModelRegistryEntry[];
};

const REGISTRY: readonly DmxApiImageModelRegistryEntry[] = buildRegistryFromManifest();

export const DMXAPI_IMAGE_MODEL_REGISTRY_ENTRIES: readonly DmxApiImageModelRegistryEntry[] = REGISTRY;

export type DmxApiImageModelRegistryResolution = {
  status: 'exact' | 'alias' | 'catalogued-pending-sync' | 'metadata-only' | 'conflict' | 'unknown';
  entry: DmxApiImageModelRegistryEntry | null;
  matchedId: string | null;
};

/**
 * Resolve a remote model id against the registry. Exact IDs and explicit
 * aliases return a documented entry; unknown ids never guess endpoint,
 * auth, codec or capabilities.
 */
export function resolveDmxApiImageModel(remoteModelId: string): DmxApiImageModelRegistryResolution {
  const needle = remoteModelId.trim();
  if (!needle) return { status: 'unknown', entry: null, matchedId: null };

  for (const entry of REGISTRY) {
    if (entry.exactRemoteModelIds.includes(needle)) {
      const status = entry.catalogStatus === 'conflict'
        ? 'conflict'
        : entry.catalogStatus === 'catalogued-pending-sync'
          ? 'catalogued-pending-sync'
          : entry.adapterStatus === 'metadata-only'
            ? 'metadata-only'
            : 'exact';
      return { status, entry, matchedId: needle };
    }
  }
  for (const entry of REGISTRY) {
    const aliasTarget = entry.aliases[needle];
    if (aliasTarget) return { status: 'alias', entry, matchedId: aliasTarget };
  }
  return { status: 'unknown', entry: null, matchedId: null };
}

function buildRegistryFromManifest(): readonly DmxApiImageModelRegistryEntry[] {
  const byCanonical = new Map<string, typeof DMX_IMAGE_EXACT_MODELS[number][]>();
  for (const model of DMX_IMAGE_EXACT_MODELS) {
    const values = byCanonical.get(model.canonicalModelId) ?? [];
    values.push(model);
    byCanonical.set(model.canonicalModelId, values);
  }
  return Object.freeze([...byCanonical.entries()].map(([canonicalModelId, models]) => {
    const exactRemoteModelIds = models.map((model) => model.exactRemoteModelId);
    const bindings = DMX_IMAGE_BINDINGS.filter((binding) => exactRemoteModelIds.includes(binding.exactRemoteModelId));
    const productBindings = bindings.filter((binding) => binding.disposition === 'product-target');
    const operations = new Set(bindings.map((binding) => binding.operation));
    const functionTags: ModelFunctionTag[] = [];
    if (operations.has('text_to_image')) functionTags.push('text_to_image');
    if (operations.has('image_edit') || operations.has('image_to_image') || operations.has('multi_turn_edit') || operations.has('interactive_edit')) functionTags.push('image_edit');
    if (operations.has('image_fusion') || operations.has('group_generation') || operations.has('interleave')) functionTags.push('image_fusion');
    const requestCodecs = new Set(bindings.map((binding) => binding.requestCodecId));
    const protocol: DmxApiImageModelRegistryEntry['protocol'] = requestCodecs.has('gemini-generate-content')
      ? 'gemini-generate-content'
      : requestCodecs.has('chat-image')
        ? 'chat-completions'
        : [...requestCodecs].some((codec) => codec === 'responses-image' || codec === 'qwen3-responses')
          ? 'responses'
          : 'openai-images';
    const conflict = bindings.some((binding) => binding.disposition === 'blocking-conflict');
    const vectorOnly = operations.size === 1 && operations.has('vector_generation');
    return {
      schemaVersion: 'dmxapi-image-model-registry-entry-1',
      familyId: canonicalModelId,
      exactRemoteModelIds,
      aliases: {},
      displayName: canonicalModelId,
      functionTags,
      protocol,
      endpoints: [...new Set(bindings.map((binding) => binding.path))],
      limits: {
        supportedSizes: [...new Set(models.flatMap((model) => model.supportedSizes))],
        supportsMask: false,
        maxReferenceCount: Math.max(...models.map((model) => model.maxReferenceCount)),
        outputFormats: vectorOnly ? ['svg'] : ['png'],
      },
      adapterStatus: productBindings.length > 0 && !conflict ? 'implemented' : 'metadata-only',
      catalogStatus: conflict ? 'conflict' : 'documented',
      operationProfileIds: [...new Set(productBindings.map((binding) => binding.apiOperationProfileId))],
      documentationUrl: bindings[0]?.sourceUrl ?? 'https://doc.dmxapi.cn/jichu.html',
      endpointEvidence: bindings.map((binding) => binding.sourceUrl),
      codeExampleEvidence: bindings.map((binding) => binding.sourceUrl),
      sourceDocument: 'docs/2026-08-28-DMXAPI绘图模型与API配置遗留问题闭环方案.md',
    } satisfies DmxApiImageModelRegistryEntry;
  }).sort((left, right) => left.familyId.localeCompare(right.familyId)));
}

/**
 * Project registry entries into a sanitized view safe for UI and export.
 * Strips any field that could leak credentials; keeps only documentation
 * evidence, endpoint summaries and adapter/catalog status.
 */
export function projectDmxApiImageModelEntry(entry: DmxApiImageModelRegistryEntry) {
  return {
    schemaVersion: entry.schemaVersion,
    familyId: entry.familyId,
    exactRemoteModelIds: [...entry.exactRemoteModelIds],
    displayName: entry.displayName,
    functionTags: [...entry.functionTags],
    protocol: entry.protocol,
    endpoints: [...entry.endpoints],
    adapterStatus: entry.adapterStatus,
    catalogStatus: entry.catalogStatus,
    operationProfileIds: [...entry.operationProfileIds],
    documentationUrl: entry.documentationUrl,
    endpointEvidence: [...entry.endpointEvidence],
    codeExampleEvidence: [...entry.codeExampleEvidence],
    sourceDocument: entry.sourceDocument,
  };
}

export function parseDmxApiImageModelRegistryEntry(value: unknown): DmxApiImageModelRegistryEntry {
  const source = record(value, '$');
  schema(source, 'dmxapi-image-model-registry-entry-1', '$');
  exactKeys(source, [
    'schemaVersion',
    'familyId',
    'exactRemoteModelIds',
    'aliases',
    'displayName',
    'functionTags',
    'protocol',
    'endpoints',
    'limits',
    'adapterStatus',
    'catalogStatus',
    'operationProfileIds',
    'documentationUrl',
    'endpointEvidence',
    'codeExampleEvidence',
    'sourceDocument',
  ], '$');
  const limits = record(source.limits, '$.limits');
  exactKeys(limits, ['supportedSizes', 'supportsMask', 'maxReferenceCount', 'outputFormats'], '$.limits');
  const supportedSizes = limits.supportedSizes === 'provider-defined'
    ? 'provider-defined'
    : stringArray(limits.supportedSizes, '$.limits.supportedSizes');
  const supportsMask = typeof limits.supportsMask === 'boolean' ? limits.supportsMask : 'not-documented';
  const maxReferenceCount = typeof limits.maxReferenceCount === 'number' ? limits.maxReferenceCount : 'not-documented';
  return {
    schemaVersion: 'dmxapi-image-model-registry-entry-1',
    familyId: text(source.familyId, '$.familyId'),
    exactRemoteModelIds: stringArray(source.exactRemoteModelIds, '$.exactRemoteModelIds'),
    aliases: Object.fromEntries(Object.entries(record(source.aliases, '$.aliases')).map(([key, value]) => [key, text(value, `$.aliases.${key}`)])),
    displayName: text(source.displayName, '$.displayName'),
    functionTags: arrayOf(source.functionTags, '$.functionTags', (entry, entryPath) => text(entry, entryPath)) as ModelFunctionTag[],
    protocol: enumeration(source.protocol, ['openai-images', 'responses', 'gemini-generate-content', 'chat-completions'], '$.protocol'),
    endpoints: stringArray(source.endpoints, '$.endpoints'),
    limits: {
      supportedSizes,
      supportsMask,
      maxReferenceCount,
      outputFormats: arrayOf(limits.outputFormats, '$.limits.outputFormats', (entry, entryPath) => enumeration(entry, ['png', 'jpeg', 'webp', 'svg'], entryPath)),
    },
    adapterStatus: enumeration(source.adapterStatus, ['implemented', 'metadata-only'], '$.adapterStatus'),
    catalogStatus: enumeration(source.catalogStatus, ['documented', 'catalogued-pending-sync', 'conflict'], '$.catalogStatus'),
    operationProfileIds: stringArray(source.operationProfileIds, '$.operationProfileIds'),
    documentationUrl: text(source.documentationUrl, '$.documentationUrl'),
    endpointEvidence: stringArray(source.endpointEvidence, '$.endpointEvidence'),
    codeExampleEvidence: stringArray(source.codeExampleEvidence, '$.codeExampleEvidence'),
    sourceDocument: text(source.sourceDocument, '$.sourceDocument'),
  };
}

export function parseDmxApiImageModelCatalogSnapshot(value: unknown): DmxApiImageModelCatalogSnapshot {
  const source = record(value, '$');
  schema(source, 'dmxapi-image-model-catalog-1', '$');
  exactKeys(source, ['schemaVersion', 'sourceUrl', 'catalogSourceHash', 'parserVersion', 'lastSyncedAt', 'stale', 'entries'], '$');
  return {
    schemaVersion: 'dmxapi-image-model-catalog-1',
    sourceUrl: text(source.sourceUrl, '$.sourceUrl'),
    catalogSourceHash: hash(source.catalogSourceHash, '$.catalogSourceHash'),
    parserVersion: Number.isSafeInteger(source.parserVersion) ? (source.parserVersion as number) : NaN,
    lastSyncedAt: isoUtc(source.lastSyncedAt, '$.lastSyncedAt'),
    stale: source.stale === true,
    entries: arrayOf(source.entries, '$.entries', parseDmxApiImageModelRegistryEntry),
  };
}
