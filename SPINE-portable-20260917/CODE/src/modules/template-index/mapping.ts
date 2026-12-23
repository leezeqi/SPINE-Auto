import path from 'node:path';
import { canonicalJson, compareUnicodeCodePoints, normalizeRelativePath, sha256Bytes, stableTaggedId } from '../contracts/canonical.ts';
import { parseDiagnostics, type ComponentDiagnostic } from '../contracts/domain.ts';
import { arrayOf, bool, enumeration, exactKeys, finite, hash, integer, nullable, nullableText, record, schema, stringArray, text, uuidOrHash } from '../contracts/validation.ts';
import { createMappingRevisionId, createPsdComponentId, createSourceComponentId, createTemplateFingerprint, type ClassificationSource, type TemplateSourceAssetKind } from './contracts.ts';
import type { PsdIndexManifest, PsdIndexManifestV1, PsdIndexManifestV2, PsdIndexLayer } from './psdIndexContract.ts';
import { createDefaultUngroupedGroup } from './templateCatalog.ts';

export type SourceAssetClassification = {
  sourceAssetId: string;
  relativePath: string;
  fileHash: string;
  width: number;
  height: number;
  kind: TemplateSourceAssetKind;
  classificationSource: ClassificationSource;
  evidence: string[];
};

export type MappingEntry = {
  componentId: string;
  psdLayerId: string | null;
  sourceAssetId: string | null;
  mappingState: 'exact-name' | 'pixel-match' | 'high-confidence-candidate' | 'user-confirmed' | 'unmapped-psd-layer' | 'unmapped-source-png' | 'user-added';
  evidence: string[];
  exportFileName: string;
  semanticGroupId: string | null;
  semanticGroupSource: 'user' | 'suggested' | 'ungrouped';
  manualPlacement: { x: number; y: number; width: number; height: number; rotation: number; order: number } | null;
  placementConfirmedByUser: boolean;
};

export type MappingRevisionV1 = {
  schemaVersion: 'template-mapping-revision-1';
  mappingRevisionId: string;
  templateKey: string;
  templateFingerprint: string;
  parentMappingRevisionId: string | null;
  semanticGroups: Array<{ semanticGroupId: string; label: string; order: number }>;
  sourceAssets: SourceAssetClassification[];
  mappings: MappingEntry[];
  diagnostics: ComponentDiagnostic[];
};

export type MappingSeed = {
  classifications?: Record<string, { kind: TemplateSourceAssetKind; evidence: string }>;
  confirmedMappings?: Record<string, string>;
};

export type MappingRevisionCommand =
  | { command: 'classify-source'; expectedMappingRevisionId: string; sourceAssetId: string; kind: TemplateSourceAssetKind }
  | { command: 'confirm-mapping'; expectedMappingRevisionId: string; componentId: string; sourceAssetId: string }
  | { command: 'set-source-placement'; expectedMappingRevisionId: string; componentId: string; placement: MappingEntry['manualPlacement']; confirmed: boolean }
  | { command: 'set-export-file-name'; expectedMappingRevisionId: string; componentId: string; exportFileName: string };

export class MappingContractError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

const diagnostic = (code: string, messageZh: string, componentId: string | null = null): ComponentDiagnostic => ({
  code, severity: 'warning', messageZh, componentId, revisionId: null,
  dismissible: true, blocksEditing: false, blocksPartialExport: false,
});

export function normalizeConservativeName(value: string): string {
  const basename = path.posix.basename(value.replace(/\\/g, '/')).replace(/\.[^.]+$/u, '');
  return basename.normalize('NFKC').toLocaleLowerCase('en-US').replace(/[\s._\-—–·，,。:：;；()（）\[\]【】]+/gu, '');
}

export async function assertIndexTemplatePin(index: PsdIndexManifest): Promise<void> {
  const recomputed = await createTemplateFingerprint({
    templateKey: index.templateKey,
    layeredFiles: indexDocuments(index).map((entry) => ({ relativePath: entry.relativePath, fileSha256: entry.fileHash })),
    sourcePngs: index.sourcePngs.map(({ relativePath, fileHash }) => ({ relativePath, fileSha256: fileHash })),
  });
  if (recomputed !== index.templateFingerprint) throw new MappingContractError('template source inventory no longer matches its pinned fingerprint', 'template-pin-mismatch');
}

export async function buildInitialMappingRevision(index: PsdIndexManifest, seed: MappingSeed = {}): Promise<MappingRevisionV1> {
  await assertIndexTemplatePin(index);
  const semanticGroups = [await createDefaultUngroupedGroup(index.templateKey)];
  const sourceAssets: SourceAssetClassification[] = [];
  for (const source of index.sourcePngs) {
    const relativePath = normalizeRelativePath(source.relativePath);
    const override = seed.classifications?.[relativePath];
    sourceAssets.push({
      sourceAssetId: await stableTaggedId('source-asset', index.templateKey, relativePath, source.fileHash),
      relativePath, fileHash: source.fileHash, width: source.width, height: source.height,
      kind: override?.kind ?? 'unknown',
      classificationSource: override ? 'user-confirmed' : 'unclassified',
      evidence: override ? [override.evidence] : [],
    });
  }

  const layerGroups = groupBy(index.layers, (layer) => normalizeConservativeName(layer.name));
  const sourceGroups = groupBy(sourceAssets, (source) => normalizeConservativeName(source.relativePath));
  const provisional: Array<Omit<MappingEntry, 'exportFileName'>> = [];
  const claimedSources = new Set<string>();
  const diagnostics: ComponentDiagnostic[] = [];

  for (const [key, layers] of layerGroups) {
    if (layers.length > 1) diagnostics.push(diagnostic('duplicate-normalized-layer-name', `存在${layers.length}个规范化名称为“${key}”的PSD图层，未自动映射。`));
  }
  for (const [key, sources] of sourceGroups) {
    if (sources.length > 1) diagnostics.push(diagnostic('source-name-case-collision', `存在${sources.length}张规范化名称为“${key}”的源PNG，未自动映射。`));
  }

  for (const layer of index.layers) {
    const componentId = await createPsdComponentId(index.templateKey, layer.psdLayerId);
    const explicitPath = seed.confirmedMappings?.[layer.psdLayerId];
    const explicit = explicitPath ? sourceAssets.find((source) => source.relativePath === normalizeRelativePath(explicitPath)) : undefined;
    const key = normalizeConservativeName(layer.name);
    const exact = layerGroups.get(key)?.length === 1 && sourceGroups.get(key)?.length === 1 ? sourceGroups.get(key)![0] : undefined;
    // A user-confirmed link may intentionally reuse one source PNG for more than
    // one PSD placement (for example, the same weapon shown both assembled and
    // as a standalone definition). Exact-name automation remains one-to-one.
    const source = explicit ?? (exact && !claimedSources.has(exact.sourceAssetId) ? exact : undefined);
    if (source) {
      source.kind = 'component';
      source.classificationSource = explicit ? 'user-confirmed' : 'exact-name';
      source.evidence = explicit ? ['user-confirmed-layer-source-link'] : ['normalized-basename-exact'];
      claimedSources.add(source.sourceAssetId);
      provisional.push(baseMapping({ componentId, layerId: layer.psdLayerId, sourceAssetId: source.sourceAssetId, state: explicit ? 'user-confirmed' : 'exact-name', evidence: source.evidence }));
    } else {
      provisional.push(baseMapping({ componentId, layerId: layer.psdLayerId, sourceAssetId: null, state: 'unmapped-psd-layer', evidence: [] }));
      diagnostics.push(diagnostic('unmapped-psd-layer', `PSD图层“${layer.name}”没有确定源PNG，仍保留为可编辑组件。`, componentId));
    }
  }

  for (const source of sourceAssets) {
    if (claimedSources.has(source.sourceAssetId) || source.kind !== 'component') continue;
    const componentId = await createSourceComponentId(index.templateKey, source.relativePath, source.fileHash);
    provisional.push(baseMapping({ componentId, layerId: null, sourceAssetId: source.sourceAssetId, state: 'unmapped-source-png', evidence: source.evidence }));
    diagnostics.push(diagnostic('source-component-placement-pending', `源组件“${source.relativePath}”尚未确认位置，不能进入装配预览。`, componentId));
  }
  for (const source of sourceAssets) {
    if (!claimedSources.has(source.sourceAssetId) && source.kind === 'unknown') diagnostics.push(diagnostic('unknown-source-asset-visible', `源PNG“${source.relativePath}”保持unknown并继续显示。`));
  }

  const names = assignUniqueExportNames(provisional.map((entry) => ({
    componentId: entry.componentId,
    preferred: sourceAssets.find((source) => source.sourceAssetId === entry.sourceAssetId)?.relativePath
      ?? index.layers.find((layer) => layer.psdLayerId === entry.psdLayerId)?.name
      ?? 'component',
  })));
  const mappings: MappingEntry[] = provisional.map((entry) => ({ ...entry, exportFileName: names.get(entry.componentId)! }));
  return finalizeMappingRevision({ templateKey: index.templateKey, templateFingerprint: index.templateFingerprint, parentMappingRevisionId: null, semanticGroups, sourceAssets, mappings, diagnostics });
}

export function indexDocuments(index: PsdIndexManifest): Array<PsdIndexManifestV1['document'] | PsdIndexManifestV2['documents'][number]> {
  return index.schemaVersion === 'psd-index-manifest-1' ? [index.document] : index.documents;
}

export function indexDocumentForLayer(index: PsdIndexManifest, layer: PsdIndexLayer | PsdIndexManifestV2['layers'][number]) {
  if (index.schemaVersion === 'psd-index-manifest-1') return index.document;
  const document = index.documents.find((entry) => entry.psdDocumentId === (layer as PsdIndexManifestV2['layers'][number]).psdDocumentId);
  if (!document) throw new MappingContractError('PSD layer document is missing', 'mapping-layer-document-missing');
  return document;
}

function baseMapping(input: { componentId: string; layerId: string | null; sourceAssetId: string | null; state: MappingEntry['mappingState']; evidence: string[] }): Omit<MappingEntry, 'exportFileName'> {
  return {
    componentId: input.componentId, psdLayerId: input.layerId, sourceAssetId: input.sourceAssetId,
    mappingState: input.state, evidence: [...input.evidence], semanticGroupId: null, semanticGroupSource: 'ungrouped',
    manualPlacement: null, placementConfirmedByUser: false,
  };
}

export async function applyMappingRevisionCommand(current: MappingRevisionV1, command: MappingRevisionCommand): Promise<MappingRevisionV1> {
  parseMappingRevisionV1(current);
  if (command.expectedMappingRevisionId !== current.mappingRevisionId) throw new MappingContractError('mapping revision changed before this command was applied', 'mapping-revision-conflict');
  const sourceAssets = structuredClone(current.sourceAssets);
  const mappings = structuredClone(current.mappings);
  const diagnostics = current.diagnostics.filter((entry) => entry.code !== 'source-component-placement-pending');
  if (command.command === 'classify-source') {
    const source = sourceAssets.find((entry) => entry.sourceAssetId === command.sourceAssetId);
    if (!source) throw new MappingContractError('source asset does not exist', 'mapping-source-not-found');
    source.kind = command.kind; source.classificationSource = 'user-confirmed'; source.evidence = ['user-confirmed-classification'];
    removeDiagnostics(diagnostics, (entry) => entry.code === 'unknown-source-asset-visible' && entry.messageZh.includes(`“${source.relativePath}”`));
    if (command.kind === 'component' && !mappings.some((entry) => entry.sourceAssetId === source.sourceAssetId)) {
      const componentId = await createSourceComponentId(current.templateKey, source.relativePath, source.fileHash);
      mappings.push({ ...baseMapping({ componentId, layerId: null, sourceAssetId: source.sourceAssetId, state: 'unmapped-source-png', evidence: source.evidence }), exportFileName: sanitizeExportFileName(source.relativePath) });
    } else if (command.kind !== 'component') {
      for (let index = mappings.length - 1; index >= 0; index -= 1) {
        const mapping = mappings[index]!;
        if (mapping.sourceAssetId !== source.sourceAssetId) continue;
        if (mapping.psdLayerId === null) mappings.splice(index, 1);
        else { mapping.sourceAssetId = null; mapping.mappingState = 'unmapped-psd-layer'; mapping.evidence = []; }
      }
    }
  } else if (command.command === 'confirm-mapping') {
    const target = mappings.find((entry) => entry.componentId === command.componentId);
    const source = sourceAssets.find((entry) => entry.sourceAssetId === command.sourceAssetId);
    if (!target || !source) throw new MappingContractError('mapping target does not exist', 'mapping-target-not-found');
    target.sourceAssetId = source.sourceAssetId; target.mappingState = 'user-confirmed'; target.evidence = ['user-confirmed-layer-source-link'];
    source.kind = 'component'; source.classificationSource = 'user-confirmed'; source.evidence = ['user-confirmed-layer-source-link'];
    removeDiagnostics(diagnostics, (entry) => entry.code === 'unmapped-psd-layer' && entry.componentId === target.componentId);
    removeDiagnostics(diagnostics, (entry) => entry.code === 'unknown-source-asset-visible' && entry.messageZh.includes(`“${source.relativePath}”`));
  } else if (command.command === 'set-source-placement') {
    const target = mappings.find((entry) => entry.componentId === command.componentId);
    if (!target || target.psdLayerId !== null) throw new MappingContractError('placement applies only to a source-only component', 'mapping-placement-target-invalid');
    if (command.confirmed && !command.placement) throw new MappingContractError('confirmed placement requires values', 'mapping-placement-required');
    target.manualPlacement = command.placement; target.placementConfirmedByUser = command.confirmed;
  } else {
    const target = mappings.find((entry) => entry.componentId === command.componentId);
    if (!target) throw new MappingContractError('component does not exist', 'mapping-component-not-found');
    target.exportFileName = sanitizeExportFileName(command.exportFileName);
    const collision = mappings.find((entry) => entry.componentId !== target.componentId && entry.exportFileName.toLocaleLowerCase('en-US') === target.exportFileName.toLocaleLowerCase('en-US'));
    if (collision) throw new MappingContractError('export filename collides on Windows', 'mapping-export-name-conflict');
  }
  for (const mapping of mappings) if (mapping.psdLayerId === null && !mapping.placementConfirmedByUser) diagnostics.push(diagnostic('source-component-placement-pending', 'source-only组件尚未确认位置，不能进入装配预览。', mapping.componentId));
  return finalizeMappingRevision({ templateKey: current.templateKey, templateFingerprint: current.templateFingerprint, parentMappingRevisionId: current.mappingRevisionId, semanticGroups: current.semanticGroups, sourceAssets, mappings, diagnostics });
}

function removeDiagnostics(entries: ComponentDiagnostic[], predicate: (entry: ComponentDiagnostic) => boolean): void {
  for (let index = entries.length - 1; index >= 0; index -= 1) if (predicate(entries[index]!)) entries.splice(index, 1);
}

export function isMappingAssemblyReady(entry: MappingEntry): boolean {
  return entry.psdLayerId !== null || (entry.manualPlacement !== null && entry.placementConfirmedByUser);
}

async function finalizeMappingRevision(core: Omit<MappingRevisionV1, 'schemaVersion' | 'mappingRevisionId'>): Promise<MappingRevisionV1> {
  const normalizedCore = {
    ...core,
    sourceAssets: [...core.sourceAssets].sort((a, b) => compareUnicodeCodePoints(a.relativePath, b.relativePath)),
    mappings: [...core.mappings].sort((a, b) => compareUnicodeCodePoints(a.componentId, b.componentId)),
    diagnostics: [...core.diagnostics].sort((a, b) => compareUnicodeCodePoints(`${a.code}\0${a.componentId ?? ''}\0${a.messageZh}`, `${b.code}\0${b.componentId ?? ''}\0${b.messageZh}`)),
  };
  const mappingRevisionId = await createMappingRevisionId(normalizedCore);
  const revision = { schemaVersion: 'template-mapping-revision-1' as const, mappingRevisionId, ...normalizedCore };
  return parseMappingRevisionV1(revision);
}

export function parseMappingRevisionV1(value: unknown): MappingRevisionV1 {
  const source = record(value, '$'); schema(source, 'template-mapping-revision-1', '$');
  exactKeys(source, ['schemaVersion', 'mappingRevisionId', 'templateKey', 'templateFingerprint', 'parentMappingRevisionId', 'semanticGroups', 'sourceAssets', 'mappings', 'diagnostics'], '$');
  const revision: MappingRevisionV1 = {
    schemaVersion: 'template-mapping-revision-1', mappingRevisionId: uuidOrHash(source.mappingRevisionId, '$.mappingRevisionId'),
    templateKey: text(source.templateKey, '$.templateKey'), templateFingerprint: hash(source.templateFingerprint, '$.templateFingerprint'),
    parentMappingRevisionId: source.parentMappingRevisionId === null ? null : uuidOrHash(source.parentMappingRevisionId, '$.parentMappingRevisionId'),
    semanticGroups: arrayOf(source.semanticGroups, '$.semanticGroups', parseSemanticGroup),
    sourceAssets: arrayOf(source.sourceAssets, '$.sourceAssets', parseSourceAssetClassification),
    mappings: arrayOf(source.mappings, '$.mappings', parseMappingEntry), diagnostics: parseDiagnostics(source.diagnostics, '$.diagnostics'),
  };
  assertUniqueValues(revision.sourceAssets.map((entry) => entry.sourceAssetId), 'sourceAssetId');
  assertUniqueValues(revision.mappings.map((entry) => entry.componentId), 'componentId');
  assertUniqueValues(revision.mappings.map((entry) => entry.exportFileName.toLocaleLowerCase('en-US')), 'exportFileName');
  return revision;
}

function parseSemanticGroup(value: unknown, valuePath: string) { const source = record(value, valuePath); exactKeys(source, ['semanticGroupId', 'label', 'order'], valuePath); return { semanticGroupId: uuidOrHash(source.semanticGroupId, `${valuePath}.semanticGroupId`), label: text(source.label, `${valuePath}.label`), order: integer(source.order, `${valuePath}.order`, 0) }; }
function parseSourceAssetClassification(value: unknown, valuePath: string): SourceAssetClassification { const source = record(value, valuePath); exactKeys(source, ['sourceAssetId', 'relativePath', 'fileHash', 'width', 'height', 'kind', 'classificationSource', 'evidence'], valuePath); return { sourceAssetId: uuidOrHash(source.sourceAssetId, `${valuePath}.sourceAssetId`), relativePath: normalizeRelativePath(text(source.relativePath, `${valuePath}.relativePath`)), fileHash: hash(source.fileHash, `${valuePath}.fileHash`), width: integer(source.width, `${valuePath}.width`, 1), height: integer(source.height, `${valuePath}.height`, 1), kind: enumeration(source.kind, ['component', 'full-character-reference', 'auxiliary', 'unknown'] as const, `${valuePath}.kind`), classificationSource: enumeration(source.classificationSource, ['exact-name', 'pixel-match', 'user-confirmed', 'unclassified'] as const, `${valuePath}.classificationSource`), evidence: stringArray(source.evidence, `${valuePath}.evidence`) }; }
function parsePlacement(value: unknown, valuePath: string) { const source = record(value, valuePath); exactKeys(source, ['x', 'y', 'width', 'height', 'rotation', 'order'], valuePath); return { x: integer(source.x, `${valuePath}.x`), y: integer(source.y, `${valuePath}.y`), width: integer(source.width, `${valuePath}.width`, 1), height: integer(source.height, `${valuePath}.height`, 1), rotation: finite(source.rotation, `${valuePath}.rotation`), order: integer(source.order, `${valuePath}.order`) }; }
function parseMappingEntry(value: unknown, valuePath: string): MappingEntry { const source = record(value, valuePath); exactKeys(source, ['componentId', 'psdLayerId', 'sourceAssetId', 'mappingState', 'evidence', 'exportFileName', 'semanticGroupId', 'semanticGroupSource', 'manualPlacement', 'placementConfirmedByUser'], valuePath); const placement = nullable(source.manualPlacement, `${valuePath}.manualPlacement`, parsePlacement); const confirmed = bool(source.placementConfirmedByUser, `${valuePath}.placementConfirmedByUser`); if (confirmed && !placement) throw new MappingContractError('confirmed placement requires values', 'mapping-placement-required'); return { componentId: uuidOrHash(source.componentId, `${valuePath}.componentId`), psdLayerId: source.psdLayerId === null ? null : hash(source.psdLayerId, `${valuePath}.psdLayerId`), sourceAssetId: source.sourceAssetId === null ? null : uuidOrHash(source.sourceAssetId, `${valuePath}.sourceAssetId`), mappingState: enumeration(source.mappingState, ['exact-name', 'pixel-match', 'high-confidence-candidate', 'user-confirmed', 'unmapped-psd-layer', 'unmapped-source-png', 'user-added'] as const, `${valuePath}.mappingState`), evidence: stringArray(source.evidence, `${valuePath}.evidence`), exportFileName: sanitizeExportFileName(text(source.exportFileName, `${valuePath}.exportFileName`)), semanticGroupId: nullableText(source.semanticGroupId, `${valuePath}.semanticGroupId`), semanticGroupSource: enumeration(source.semanticGroupSource, ['user', 'suggested', 'ungrouped'] as const, `${valuePath}.semanticGroupSource`), manualPlacement: placement, placementConfirmedByUser: confirmed }; }

function groupBy<T>(entries: T[], keyFor: (entry: T) => string): Map<string, T[]> { const groups = new Map<string, T[]>(); for (const entry of entries) { const key = keyFor(entry); const values = groups.get(key) ?? []; values.push(entry); groups.set(key, values); } return groups; }
function assertUniqueValues(values: string[], label: string) { if (new Set(values).size !== values.length) throw new MappingContractError(`${label} values must be unique`, `mapping-${label.toLocaleLowerCase('en-US')}-duplicate`); }

export function sanitizeExportFileName(input: string): string {
  let basename = path.posix.basename(input.replace(/\\/g, '/')).replace(/\.png$/iu, '').normalize('NFKC').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[ .]+$/gu, '');
  if (!basename) basename = 'component';
  basename = Array.from(basename).slice(0, 120).join('');
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(basename)) basename = `_${basename}`;
  return `${basename}.png`;
}

function assignUniqueExportNames(entries: Array<{ componentId: string; preferred: string }>): Map<string, string> {
  const result = new Map<string, string>(); const used = new Set<string>();
  for (const entry of [...entries].sort((a, b) => compareUnicodeCodePoints(a.componentId, b.componentId))) {
    const initial = sanitizeExportFileName(entry.preferred); const extension = '.png'; const basename = initial.slice(0, -extension.length);
    let candidate = initial; let key = candidate.toLocaleLowerCase('en-US');
    if (used.has(key)) { candidate = sanitizeExportFileName(`${basename}__${entry.componentId.replace(/^sha256-/u, '').slice(0, 8)}`); key = candidate.toLocaleLowerCase('en-US'); }
    if (used.has(key)) { candidate = sanitizeExportFileName(`${basename}__${entry.componentId.replace(/^sha256-/u, '')}`); key = candidate.toLocaleLowerCase('en-US'); }
    if (used.has(key)) throw new MappingContractError('unable to allocate unique export filename', 'mapping-export-name-conflict');
    used.add(key); result.set(entry.componentId, candidate);
  }
  return result;
}

export function mappingRevisionBytes(revision: MappingRevisionV1): string { return `${canonicalJson(parseMappingRevisionV1(revision))}\n`; }
export async function mappingRevisionFileHash(revision: MappingRevisionV1): Promise<string> { return sha256Bytes(new TextEncoder().encode(mappingRevisionBytes(revision))); }
