import { canonicalJson, compareUnicodeCodePoints, hashCanonical, normalizeRelativePath, stableTaggedId } from '../contracts/canonical.ts';
import { parseArtifactPointer, parseBounds, parseCanvas, parseDiagnostics, type ArtifactPointer, type Bounds, type ComponentDiagnostic } from '../contracts/domain.ts';
import { arrayOf, assertUnique, bool, enumeration, exactKeys, finite, hash, integer, isoUtc, nullable, nullableInteger, nullableText, record, schema, stringArray, text, uuidOrHash } from '../contracts/validation.ts';

export type TemplateSourceAssetKind = 'component' | 'full-character-reference' | 'auxiliary' | 'unknown';
export type ClassificationSource = 'exact-name' | 'pixel-match' | 'user-confirmed' | 'unclassified';

export type TemplateComponentDefinition = {
  componentId: string;
  templateKey: string;
  templateFingerprint: string;
  mappingRevisionId: string;
  psdDocumentId: string | null;
  psdLayerId: string | null;
  psdLayerPath: string | null;
  psdLayerName: string | null;
  documentCanvas: { width: number; height: number };
  layerBounds: Bounds | null;
  layerOrder: number | null;
  visibleByDefault: boolean;
  originalLayerPreviewRef: string | null;
  originalMaskRef: string | null;
  sourcePngRef: string | null;
  sourcePngHash: string | null;
  sourcePngWidth: number | null;
  sourcePngHeight: number | null;
  sourceAssetKind: TemplateSourceAssetKind;
  classificationSource: ClassificationSource;
  manualPlacement: { x: number; y: number; width: number; height: number; rotation: number; order: number } | null;
  placementConfirmedByUser: boolean;
  exportFileName: string;
  mappingState: 'exact-name' | 'pixel-match' | 'high-confidence-candidate' | 'user-confirmed' | 'unmapped-psd-layer' | 'unmapped-source-png' | 'user-added';
  semanticGroupId: string | null;
  semanticGroupSource: 'user' | 'suggested' | 'ungrouped';
  diagnosticCodes: string[];
};

export type TemplateManifestV1 = {
  schemaVersion: 'template-manifest-1';
  manifestId: string;
  templateKey: string;
  templateFingerprint: string;
  mappingRevisionId: string;
  mappingFileHash: string;
  canvas: { width: number; height: number };
  layeredDocuments: Array<{ psdDocumentId: string; relativePath: string; fileHash: string; width: number; height: number }>;
  sourceAssets: Array<{ sourceAssetId: string; relativePath: string; fileHash: string; width: number; height: number; kind: TemplateSourceAssetKind; classificationSource: ClassificationSource }>;
  components: TemplateComponentDefinition[];
  semanticGroups: Array<{ semanticGroupId: string; label: string; order: number }>;
  composite: ArtifactPointer;
  diagnostics: ComponentDiagnostic[];
  indexer: { version: string; codeHash: string; generatedAt: string };
};

export function parseTemplateManifestV1(value: unknown): TemplateManifestV1 {
  const path = '$';
  const source = record(value, path);
  schema(source, 'template-manifest-1', path);
  exactKeys(source, ['schemaVersion', 'manifestId', 'templateKey', 'templateFingerprint', 'mappingRevisionId', 'mappingFileHash', 'canvas', 'layeredDocuments', 'sourceAssets', 'components', 'semanticGroups', 'composite', 'diagnostics', 'indexer'], path);
  const templateKey = text(source.templateKey, '$.templateKey');
  const templateFingerprint = hash(source.templateFingerprint, '$.templateFingerprint');
  const mappingRevisionId = uuidOrHash(source.mappingRevisionId, '$.mappingRevisionId');
  const layeredDocuments = arrayOf(source.layeredDocuments, '$.layeredDocuments', parseLayeredDocument);
  const sourceAssets = arrayOf(source.sourceAssets, '$.sourceAssets', parseSourceAsset);
  const components = arrayOf(source.components, '$.components', parseTemplateComponentDefinition);
  const semanticGroups = arrayOf(source.semanticGroups, '$.semanticGroups', parseSemanticGroup);
  const indexerSource = record(source.indexer, '$.indexer');
  exactKeys(indexerSource, ['version', 'codeHash', 'generatedAt'], '$.indexer');
  assertUnique(layeredDocuments.map((entry) => entry.psdDocumentId), '$.layeredDocuments');
  assertUnique(sourceAssets.map((entry) => entry.sourceAssetId), '$.sourceAssets');
  assertUnique(components.map((entry) => entry.componentId), '$.components');
  assertUnique(semanticGroups.map((entry) => entry.semanticGroupId), '$.semanticGroups');
  for (const component of components) {
    if (component.templateKey !== templateKey || component.templateFingerprint !== templateFingerprint || component.mappingRevisionId !== mappingRevisionId) {
      throw new Error(`contract-template-component-pin-mismatch at component ${component.componentId}`);
    }
    if (component.sourceAssetKind !== 'component') throw new Error(`contract-non-component-in-component-list at component ${component.componentId}`);
  }
  return {
    schemaVersion: 'template-manifest-1',
    manifestId: uuidOrHash(source.manifestId, '$.manifestId'),
    templateKey,
    templateFingerprint,
    mappingRevisionId,
    mappingFileHash: hash(source.mappingFileHash, '$.mappingFileHash'),
    canvas: parseCanvas(source.canvas, '$.canvas'),
    layeredDocuments,
    sourceAssets,
    components,
    semanticGroups,
    composite: parseArtifactPointer(source.composite, '$.composite'),
    diagnostics: parseDiagnostics(source.diagnostics, '$.diagnostics'),
    indexer: {
      version: text(indexerSource.version, '$.indexer.version'),
      codeHash: hash(indexerSource.codeHash, '$.indexer.codeHash'),
      generatedAt: isoUtc(indexerSource.generatedAt, '$.indexer.generatedAt'),
    },
  };
}

export async function createTemplateFingerprint(input: {
  templateKey: string;
  layeredFiles: Array<{ relativePath: string; fileSha256: string }>;
  sourcePngs: Array<{ relativePath: string; fileSha256: string }>;
}) {
  const normalize = (entries: Array<{ relativePath: string; fileSha256: string }>) => entries.map((entry) => ({
    relativePath: normalizeRelativePath(entry.relativePath),
    fileSha256: hash(entry.fileSha256, '$.fileSha256'),
  })).sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath));
  return hashCanonical({ templateKey: text(input.templateKey, '$.templateKey'), layeredFiles: normalize(input.layeredFiles), sourcePngs: normalize(input.sourcePngs) });
}

export async function createPsdDocumentId(templateKey: string, relativePath: string, fileSha256: string) {
  return stableTaggedId('psd-document', templateKey, normalizeRelativePath(relativePath), hash(fileSha256, '$.fileSha256'));
}
export async function createPsdLayerId(input: { psdDocumentId: string; normalizedTreePath: string; siblingOrdinal: number; kind: string; bounds: Bounds }) {
  return stableTaggedId('psd-layer', hash(input.psdDocumentId, '$.psdDocumentId'), input.normalizedTreePath.normalize('NFKC'), integer(input.siblingOrdinal, '$.siblingOrdinal', 0), text(input.kind, '$.kind'), canonicalJson(input.bounds));
}
export async function createPsdComponentId(templateKey: string, psdLayerId: string) {
  return stableTaggedId('component', templateKey, hash(psdLayerId, '$.psdLayerId'));
}
export async function createSourceComponentId(templateKey: string, relativePath: string, fileSha256: string) {
  return stableTaggedId('component-source', templateKey, normalizeRelativePath(relativePath), hash(fileSha256, '$.fileSha256'));
}
export async function createMappingRevisionId(mapping: unknown) { return hashCanonical(mapping); }

function parseLayeredDocument(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['psdDocumentId', 'relativePath', 'fileHash', 'width', 'height'], path);
  return { psdDocumentId: hash(source.psdDocumentId, `${path}.psdDocumentId`), relativePath: normalizeRelativePath(text(source.relativePath, `${path}.relativePath`)), fileHash: hash(source.fileHash, `${path}.fileHash`), width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1) };
}
function parseSourceAsset(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['sourceAssetId', 'relativePath', 'fileHash', 'width', 'height', 'kind', 'classificationSource'], path);
  return { sourceAssetId: uuidOrHash(source.sourceAssetId, `${path}.sourceAssetId`), relativePath: normalizeRelativePath(text(source.relativePath, `${path}.relativePath`)), fileHash: hash(source.fileHash, `${path}.fileHash`), width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1), kind: enumeration(source.kind, ['component', 'full-character-reference', 'auxiliary', 'unknown'] as const, `${path}.kind`), classificationSource: enumeration(source.classificationSource, ['exact-name', 'pixel-match', 'user-confirmed', 'unclassified'] as const, `${path}.classificationSource`) };
}
function parseSemanticGroup(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['semanticGroupId', 'label', 'order'], path);
  return { semanticGroupId: uuidOrHash(source.semanticGroupId, `${path}.semanticGroupId`), label: text(source.label, `${path}.label`), order: integer(source.order, `${path}.order`, 0) };
}
function parseManualPlacement(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['x', 'y', 'width', 'height', 'rotation', 'order'], path);
  return { x: integer(source.x, `${path}.x`), y: integer(source.y, `${path}.y`), width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1), rotation: finite(source.rotation, `${path}.rotation`), order: integer(source.order, `${path}.order`) };
}
export function parseTemplateComponentDefinition(value: unknown, path = '$'): TemplateComponentDefinition {
  const source = record(value, path);
  exactKeys(source, ['componentId', 'templateKey', 'templateFingerprint', 'mappingRevisionId', 'psdDocumentId', 'psdLayerId', 'psdLayerPath', 'psdLayerName', 'documentCanvas', 'layerBounds', 'layerOrder', 'visibleByDefault', 'originalLayerPreviewRef', 'originalMaskRef', 'sourcePngRef', 'sourcePngHash', 'sourcePngWidth', 'sourcePngHeight', 'sourceAssetKind', 'classificationSource', 'manualPlacement', 'placementConfirmedByUser', 'exportFileName', 'mappingState', 'semanticGroupId', 'semanticGroupSource', 'diagnosticCodes'], path);
  const kind = enumeration(source.sourceAssetKind, ['component', 'full-character-reference', 'auxiliary', 'unknown'] as const, `${path}.sourceAssetKind`);
  const placement = nullable(source.manualPlacement, `${path}.manualPlacement`, parseManualPlacement);
  const confirmed = bool(source.placementConfirmedByUser, `${path}.placementConfirmedByUser`);
  if (confirmed && !placement) throw new Error(`contract-placement-confirmation-without-placement at ${path}`);
  return {
    componentId: uuidOrHash(source.componentId, `${path}.componentId`), templateKey: text(source.templateKey, `${path}.templateKey`), templateFingerprint: hash(source.templateFingerprint, `${path}.templateFingerprint`), mappingRevisionId: uuidOrHash(source.mappingRevisionId, `${path}.mappingRevisionId`),
    psdDocumentId: source.psdDocumentId === null ? null : hash(source.psdDocumentId, `${path}.psdDocumentId`), psdLayerId: source.psdLayerId === null ? null : hash(source.psdLayerId, `${path}.psdLayerId`), psdLayerPath: nullableText(source.psdLayerPath, `${path}.psdLayerPath`), psdLayerName: nullableText(source.psdLayerName, `${path}.psdLayerName`),
    documentCanvas: parseCanvas(source.documentCanvas, `${path}.documentCanvas`), layerBounds: nullable(source.layerBounds, `${path}.layerBounds`, parseBounds), layerOrder: nullableInteger(source.layerOrder, `${path}.layerOrder`), visibleByDefault: bool(source.visibleByDefault, `${path}.visibleByDefault`),
    originalLayerPreviewRef: nullableText(source.originalLayerPreviewRef, `${path}.originalLayerPreviewRef`), originalMaskRef: nullableText(source.originalMaskRef, `${path}.originalMaskRef`), sourcePngRef: nullableText(source.sourcePngRef, `${path}.sourcePngRef`), sourcePngHash: source.sourcePngHash === null ? null : hash(source.sourcePngHash, `${path}.sourcePngHash`),
    sourcePngWidth: nullableInteger(source.sourcePngWidth, `${path}.sourcePngWidth`), sourcePngHeight: nullableInteger(source.sourcePngHeight, `${path}.sourcePngHeight`), sourceAssetKind: kind,
    classificationSource: enumeration(source.classificationSource, ['exact-name', 'pixel-match', 'user-confirmed', 'unclassified'] as const, `${path}.classificationSource`), manualPlacement: placement, placementConfirmedByUser: confirmed,
    exportFileName: text(source.exportFileName, `${path}.exportFileName`), mappingState: enumeration(source.mappingState, ['exact-name', 'pixel-match', 'high-confidence-candidate', 'user-confirmed', 'unmapped-psd-layer', 'unmapped-source-png', 'user-added'] as const, `${path}.mappingState`),
    semanticGroupId: source.semanticGroupId === null ? null : uuidOrHash(source.semanticGroupId, `${path}.semanticGroupId`), semanticGroupSource: enumeration(source.semanticGroupSource, ['user', 'suggested', 'ungrouped'] as const, `${path}.semanticGroupSource`), diagnosticCodes: stringArray(source.diagnosticCodes, `${path}.diagnosticCodes`),
  };
}
