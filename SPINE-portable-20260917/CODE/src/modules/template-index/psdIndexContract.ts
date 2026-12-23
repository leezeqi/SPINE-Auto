import { normalizeRelativePath } from '../contracts/canonical.ts';
import { parseArtifactPointer, parseBounds, parseDiagnostics, type ArtifactPointer, type Bounds, type ComponentDiagnostic } from '../contracts/domain.ts';
import { arrayOf, bool, enumeration, exactKeys, finite, hash, integer, nullableInteger, record, stringArray, text } from '../contracts/validation.ts';

export type PsdIndexLayer = {
  psdLayerId: string;
  traversalIndex: number;
  layerOrder: number;
  sourceLayerId: number | null;
  name: string;
  normalizedName: string;
  treePath: string;
  normalizedTreePath: string;
  siblingOrdinal: number;
  kind: 'pixel' | 'smartobject';
  visible: boolean;
  bounds: Bounds;
  width: number;
  height: number;
  hasUserMask: boolean;
  hasVectorMask: boolean;
  rgba: ArtifactPointer;
  alphaMask: ArtifactPointer;
  rgbaContentHash: string;
  diagnosticCodes: string[];
};

export type PsdIndexManifestV1 = {
  schemaVersion: 'psd-index-manifest-1';
  indexId: string;
  templateKey: string;
  templateFingerprint: string;
  limits: { maxDecodedBytes: number; timeoutMs: number; maxLogBytes: number };
  document: { psdDocumentId: string; relativePath: string; fileHash: string; width: number; height: number; colorMode: string; depth: number };
  sourcePngs: Array<{ relativePath: string; fileHash: string; width: number; height: number }>;
  layers: PsdIndexLayer[];
  previews: { psdComposite: ArtifactPointer; reconstructed: ArtifactPointer; difference: ArtifactPointer };
  comparison: { comparisonSpace: string; totalPixels: number; differingPixels: number; differingPixelRatio: number; meanAbsoluteError: number; maxChannelDelta: number; threshold: { maxChannelDelta: number; meanAbsoluteError: number; differingPixelRatio: number }; withinTolerance: boolean; referenceSha256: string; reconstructedSha256: string };
  diagnostics: ComponentDiagnostic[];
  stats: { pixelLayerCount: number; estimatedDecodedBytes: number };
  indexer: { version: string; codeHash: string; python: string; psdTools: string; pillow: string; numpy: string };
};

export type PsdIndexDocumentV2 = PsdIndexManifestV1['document'] & {
  previews: PsdIndexManifestV1['previews'];
  comparison: PsdIndexManifestV1['comparison'];
  stats: PsdIndexManifestV1['stats'];
};

export type PsdIndexLayerV2 = PsdIndexLayer & {
  psdDocumentId: string;
  documentLayerOrder: number;
};

export type PsdIndexManifestV2 = {
  schemaVersion: 'psd-index-manifest-2';
  indexId: string;
  templateKey: string;
  templateFingerprint: string;
  limits: PsdIndexManifestV1['limits'];
  documents: PsdIndexDocumentV2[];
  sourcePngs: PsdIndexManifestV1['sourcePngs'];
  layers: PsdIndexLayerV2[];
  diagnostics: ComponentDiagnostic[];
  stats: { pixelLayerCount: number; visibleLayerCount: number; estimatedDecodedBytes: number };
  indexer: PsdIndexManifestV1['indexer'];
};

export type PsdIndexManifest = PsdIndexManifestV1 | PsdIndexManifestV2;

export function parsePsdIndexManifest(value: unknown): PsdIndexManifest {
  const source = record(value, '$');
  if (source.schemaVersion === 'psd-index-manifest-1') return parsePsdIndexManifestV1(value);
  if (source.schemaVersion === 'psd-index-manifest-2') return parsePsdIndexManifestV2(value);
  throw new Error('contract-psd-index-schema-unknown');
}

export function parsePsdIndexManifestV1(value: unknown): PsdIndexManifestV1 {
  const source = record(value, '$');
  exactKeys(source, ['schemaVersion', 'indexId', 'templateKey', 'templateFingerprint', 'limits', 'document', 'sourcePngs', 'layers', 'previews', 'comparison', 'diagnostics', 'stats', 'indexer'], '$');
  if (source.schemaVersion !== 'psd-index-manifest-1') throw new Error('contract-psd-index-schema-unknown');
  const limits = record(source.limits, '$.limits'); exactKeys(limits, ['maxDecodedBytes', 'timeoutMs', 'maxLogBytes'], '$.limits');
  const document = record(source.document, '$.document'); exactKeys(document, ['psdDocumentId', 'relativePath', 'fileHash', 'width', 'height', 'colorMode', 'depth'], '$.document');
  const previews = record(source.previews, '$.previews'); exactKeys(previews, ['psdComposite', 'reconstructed', 'difference'], '$.previews');
  const comparison = record(source.comparison, '$.comparison'); exactKeys(comparison, ['comparisonSpace', 'totalPixels', 'differingPixels', 'differingPixelRatio', 'meanAbsoluteError', 'maxChannelDelta', 'threshold', 'withinTolerance', 'referenceSha256', 'reconstructedSha256'], '$.comparison');
  const threshold = record(comparison.threshold, '$.comparison.threshold'); exactKeys(threshold, ['maxChannelDelta', 'meanAbsoluteError', 'differingPixelRatio'], '$.comparison.threshold');
  const stats = record(source.stats, '$.stats'); exactKeys(stats, ['pixelLayerCount', 'estimatedDecodedBytes'], '$.stats');
  const indexer = record(source.indexer, '$.indexer'); exactKeys(indexer, ['version', 'codeHash', 'python', 'psdTools', 'pillow', 'numpy'], '$.indexer');
  const layers = arrayOf(source.layers, '$.layers', parseLayer);
  const result: PsdIndexManifestV1 = {
    schemaVersion: 'psd-index-manifest-1', indexId: hash(source.indexId, '$.indexId'), templateKey: text(source.templateKey, '$.templateKey'), templateFingerprint: hash(source.templateFingerprint, '$.templateFingerprint'),
    limits: { maxDecodedBytes: integer(limits.maxDecodedBytes, '$.limits.maxDecodedBytes', 1), timeoutMs: integer(limits.timeoutMs, '$.limits.timeoutMs', 1), maxLogBytes: integer(limits.maxLogBytes, '$.limits.maxLogBytes', 1) },
    document: { psdDocumentId: hash(document.psdDocumentId, '$.document.psdDocumentId'), relativePath: normalizeRelativePath(text(document.relativePath, '$.document.relativePath')), fileHash: hash(document.fileHash, '$.document.fileHash'), width: integer(document.width, '$.document.width', 1), height: integer(document.height, '$.document.height', 1), colorMode: text(document.colorMode, '$.document.colorMode'), depth: integer(document.depth, '$.document.depth', 1) },
    sourcePngs: arrayOf(source.sourcePngs, '$.sourcePngs', parseSourcePng), layers,
    previews: { psdComposite: parseArtifactPointer(previews.psdComposite, '$.previews.psdComposite'), reconstructed: parseArtifactPointer(previews.reconstructed, '$.previews.reconstructed'), difference: parseArtifactPointer(previews.difference, '$.previews.difference') },
    comparison: { comparisonSpace: text(comparison.comparisonSpace, '$.comparison.comparisonSpace'), totalPixels: integer(comparison.totalPixels, '$.comparison.totalPixels', 1), differingPixels: integer(comparison.differingPixels, '$.comparison.differingPixels', 0), differingPixelRatio: finite(comparison.differingPixelRatio, '$.comparison.differingPixelRatio'), meanAbsoluteError: finite(comparison.meanAbsoluteError, '$.comparison.meanAbsoluteError'), maxChannelDelta: integer(comparison.maxChannelDelta, '$.comparison.maxChannelDelta', 0), threshold: { maxChannelDelta: integer(threshold.maxChannelDelta, '$.comparison.threshold.maxChannelDelta', 0), meanAbsoluteError: finite(threshold.meanAbsoluteError, '$.comparison.threshold.meanAbsoluteError'), differingPixelRatio: finite(threshold.differingPixelRatio, '$.comparison.threshold.differingPixelRatio') }, withinTolerance: bool(comparison.withinTolerance, '$.comparison.withinTolerance'), referenceSha256: hash(comparison.referenceSha256, '$.comparison.referenceSha256'), reconstructedSha256: hash(comparison.reconstructedSha256, '$.comparison.reconstructedSha256') },
    diagnostics: parseDiagnostics(source.diagnostics, '$.diagnostics'),
    stats: { pixelLayerCount: integer(stats.pixelLayerCount, '$.stats.pixelLayerCount', 1), estimatedDecodedBytes: integer(stats.estimatedDecodedBytes, '$.stats.estimatedDecodedBytes', 1) },
    indexer: { version: text(indexer.version, '$.indexer.version'), codeHash: hash(indexer.codeHash, '$.indexer.codeHash'), python: text(indexer.python, '$.indexer.python'), psdTools: text(indexer.psdTools, '$.indexer.psdTools'), pillow: text(indexer.pillow, '$.indexer.pillow'), numpy: text(indexer.numpy, '$.indexer.numpy') },
  };
  if (layers.length !== result.stats.pixelLayerCount) throw new Error('contract-psd-index-layer-count-mismatch');
  if (new Set(layers.map((layer) => layer.psdLayerId)).size !== layers.length) throw new Error('contract-psd-index-layer-id-duplicate');
  for (const layer of layers) if (layer.width !== layer.bounds.width || layer.height !== layer.bounds.height) throw new Error('contract-psd-index-layer-bounds-mismatch');
  return result;
}

export function parsePsdIndexManifestV2(value: unknown): PsdIndexManifestV2 {
  const source = record(value, '$');
  exactKeys(source, ['schemaVersion', 'indexId', 'templateKey', 'templateFingerprint', 'limits', 'documents', 'sourcePngs', 'layers', 'diagnostics', 'stats', 'indexer'], '$');
  if (source.schemaVersion !== 'psd-index-manifest-2') throw new Error('contract-psd-index-schema-unknown');
  const limits = record(source.limits, '$.limits'); exactKeys(limits, ['maxDecodedBytes', 'timeoutMs', 'maxLogBytes'], '$.limits');
  const stats = record(source.stats, '$.stats'); exactKeys(stats, ['pixelLayerCount', 'visibleLayerCount', 'estimatedDecodedBytes'], '$.stats');
  const indexer = record(source.indexer, '$.indexer'); exactKeys(indexer, ['version', 'codeHash', 'python', 'psdTools', 'pillow', 'numpy'], '$.indexer');
  const documents = arrayOf(source.documents, '$.documents', parseDocumentV2);
  const layers = arrayOf(source.layers, '$.layers', parseLayerV2);
  const result: PsdIndexManifestV2 = {
    schemaVersion: 'psd-index-manifest-2', indexId: hash(source.indexId, '$.indexId'), templateKey: text(source.templateKey, '$.templateKey'), templateFingerprint: hash(source.templateFingerprint, '$.templateFingerprint'),
    limits: { maxDecodedBytes: integer(limits.maxDecodedBytes, '$.limits.maxDecodedBytes', 1), timeoutMs: integer(limits.timeoutMs, '$.limits.timeoutMs', 1), maxLogBytes: integer(limits.maxLogBytes, '$.limits.maxLogBytes', 1) },
    documents, sourcePngs: arrayOf(source.sourcePngs, '$.sourcePngs', parseSourcePng), layers,
    diagnostics: parseDiagnostics(source.diagnostics, '$.diagnostics'),
    stats: { pixelLayerCount: integer(stats.pixelLayerCount, '$.stats.pixelLayerCount', 1), visibleLayerCount: integer(stats.visibleLayerCount, '$.stats.visibleLayerCount', 0), estimatedDecodedBytes: integer(stats.estimatedDecodedBytes, '$.stats.estimatedDecodedBytes', 1) },
    indexer: { version: text(indexer.version, '$.indexer.version'), codeHash: hash(indexer.codeHash, '$.indexer.codeHash'), python: text(indexer.python, '$.indexer.python'), psdTools: text(indexer.psdTools, '$.indexer.psdTools'), pillow: text(indexer.pillow, '$.indexer.pillow'), numpy: text(indexer.numpy, '$.indexer.numpy') },
  };
  if (documents.length < 2 || new Set(documents.map((entry) => entry.psdDocumentId)).size !== documents.length) throw new Error('contract-psd-index-document-id-invalid');
  if (layers.length !== result.stats.pixelLayerCount || layers.filter((entry) => entry.visible).length !== result.stats.visibleLayerCount) throw new Error('contract-psd-index-layer-count-mismatch');
  if (new Set(layers.map((entry) => entry.psdLayerId)).size !== layers.length || new Set(layers.map((entry) => entry.layerOrder)).size !== layers.length) throw new Error('contract-psd-index-layer-id-duplicate');
  const documentIds = new Set(documents.map((entry) => entry.psdDocumentId));
  for (const layer of layers) {
    if (!documentIds.has(layer.psdDocumentId)) throw new Error('contract-psd-index-layer-document-missing');
    if (layer.width !== layer.bounds.width || layer.height !== layer.bounds.height) throw new Error('contract-psd-index-layer-bounds-mismatch');
  }
  return result;
}

function parseDocumentV2(value: unknown, path: string): PsdIndexDocumentV2 {
  const source = record(value, path); exactKeys(source, ['psdDocumentId', 'relativePath', 'fileHash', 'width', 'height', 'colorMode', 'depth', 'previews', 'comparison', 'stats'], path);
  const previews = record(source.previews, `${path}.previews`); exactKeys(previews, ['psdComposite', 'reconstructed', 'difference'], `${path}.previews`);
  const comparison = parseComparison(source.comparison, `${path}.comparison`);
  const stats = record(source.stats, `${path}.stats`); exactKeys(stats, ['pixelLayerCount', 'estimatedDecodedBytes'], `${path}.stats`);
  return {
    psdDocumentId: hash(source.psdDocumentId, `${path}.psdDocumentId`), relativePath: normalizeRelativePath(text(source.relativePath, `${path}.relativePath`)), fileHash: hash(source.fileHash, `${path}.fileHash`),
    width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1), colorMode: text(source.colorMode, `${path}.colorMode`), depth: integer(source.depth, `${path}.depth`, 1),
    previews: { psdComposite: parseArtifactPointer(previews.psdComposite, `${path}.previews.psdComposite`), reconstructed: parseArtifactPointer(previews.reconstructed, `${path}.previews.reconstructed`), difference: parseArtifactPointer(previews.difference, `${path}.previews.difference`) },
    comparison,
    stats: { pixelLayerCount: integer(stats.pixelLayerCount, `${path}.stats.pixelLayerCount`, 1), estimatedDecodedBytes: integer(stats.estimatedDecodedBytes, `${path}.stats.estimatedDecodedBytes`, 1) },
  };
}

function parseComparison(value: unknown, path: string): PsdIndexManifestV1['comparison'] {
  const source = record(value, path); exactKeys(source, ['comparisonSpace', 'totalPixels', 'differingPixels', 'differingPixelRatio', 'meanAbsoluteError', 'maxChannelDelta', 'threshold', 'withinTolerance', 'referenceSha256', 'reconstructedSha256'], path);
  const threshold = record(source.threshold, `${path}.threshold`); exactKeys(threshold, ['maxChannelDelta', 'meanAbsoluteError', 'differingPixelRatio'], `${path}.threshold`);
  return { comparisonSpace: text(source.comparisonSpace, `${path}.comparisonSpace`), totalPixels: integer(source.totalPixels, `${path}.totalPixels`, 1), differingPixels: integer(source.differingPixels, `${path}.differingPixels`, 0), differingPixelRatio: finite(source.differingPixelRatio, `${path}.differingPixelRatio`), meanAbsoluteError: finite(source.meanAbsoluteError, `${path}.meanAbsoluteError`), maxChannelDelta: integer(source.maxChannelDelta, `${path}.maxChannelDelta`, 0), threshold: { maxChannelDelta: integer(threshold.maxChannelDelta, `${path}.threshold.maxChannelDelta`, 0), meanAbsoluteError: finite(threshold.meanAbsoluteError, `${path}.threshold.meanAbsoluteError`), differingPixelRatio: finite(threshold.differingPixelRatio, `${path}.threshold.differingPixelRatio`) }, withinTolerance: bool(source.withinTolerance, `${path}.withinTolerance`), referenceSha256: hash(source.referenceSha256, `${path}.referenceSha256`), reconstructedSha256: hash(source.reconstructedSha256, `${path}.reconstructedSha256`) };
}

function parseLayerV2(value: unknown, path: string): PsdIndexLayerV2 {
  const source = record(value, path);
  const core = { ...source }; delete core.psdDocumentId; delete core.documentLayerOrder;
  return { ...parseLayer(core, path), psdDocumentId: hash(source.psdDocumentId, `${path}.psdDocumentId`), documentLayerOrder: integer(source.documentLayerOrder, `${path}.documentLayerOrder`, 0) };
}

function parseSourcePng(value: unknown, path: string) {
  const source = record(value, path); exactKeys(source, ['relativePath', 'fileHash', 'width', 'height'], path);
  return { relativePath: normalizeRelativePath(text(source.relativePath, `${path}.relativePath`)), fileHash: hash(source.fileHash, `${path}.fileHash`), width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1) };
}

function parseLayer(value: unknown, path: string): PsdIndexLayer {
  const source = record(value, path);
  exactKeys(source, ['psdLayerId', 'traversalIndex', 'layerOrder', 'sourceLayerId', 'name', 'normalizedName', 'treePath', 'normalizedTreePath', 'siblingOrdinal', 'kind', 'visible', 'bounds', 'width', 'height', 'hasUserMask', 'hasVectorMask', 'rgba', 'alphaMask', 'rgbaContentHash', 'diagnosticCodes'], path);
  return { psdLayerId: hash(source.psdLayerId, `${path}.psdLayerId`), traversalIndex: integer(source.traversalIndex, `${path}.traversalIndex`, 1), layerOrder: integer(source.layerOrder, `${path}.layerOrder`, 0), sourceLayerId: nullableInteger(source.sourceLayerId, `${path}.sourceLayerId`), name: text(source.name, `${path}.name`), normalizedName: text(source.normalizedName, `${path}.normalizedName`), treePath: text(source.treePath, `${path}.treePath`), normalizedTreePath: text(source.normalizedTreePath, `${path}.normalizedTreePath`), siblingOrdinal: integer(source.siblingOrdinal, `${path}.siblingOrdinal`, 0), kind: enumeration(source.kind, ['pixel', 'smartobject'] as const, `${path}.kind`), visible: bool(source.visible, `${path}.visible`), bounds: parseBounds(source.bounds, `${path}.bounds`), width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1), hasUserMask: bool(source.hasUserMask, `${path}.hasUserMask`), hasVectorMask: bool(source.hasVectorMask, `${path}.hasVectorMask`), rgba: parseArtifactPointer(source.rgba, `${path}.rgba`), alphaMask: parseArtifactPointer(source.alphaMask, `${path}.alphaMask`), rgbaContentHash: hash(source.rgbaContentHash, `${path}.rgbaContentHash`), diagnosticCodes: stringArray(source.diagnosticCodes, `${path}.diagnosticCodes`) };
}
