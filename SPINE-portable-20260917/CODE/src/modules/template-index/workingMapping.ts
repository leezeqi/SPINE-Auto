import { hashCanonical, sha256Bytes } from '../contracts/canonical.ts';
import { parseTemplateManifestV1, type TemplateComponentDefinition, type TemplateManifestV1 } from './contracts.ts';
import { mappingRevisionBytes, type MappingRevisionV1 } from './mapping.ts';

export async function projectWorkingTemplateManifest(baseValue: unknown, revision: MappingRevisionV1): Promise<TemplateManifestV1> {
  const base = parseTemplateManifestV1(baseValue);
  if (base.templateKey !== revision.templateKey || base.templateFingerprint !== revision.templateFingerprint) throw new Error('working-mapping-template-pin-mismatch');
  const existing = new Map(base.components.map((component) => [component.componentId, component]));
  const assets = new Map(revision.sourceAssets.map((asset) => [asset.sourceAssetId, asset]));
  const diagnosticCodes = new Map<string, string[]>();
  for (const diagnostic of revision.diagnostics) if (diagnostic.componentId) diagnosticCodes.set(diagnostic.componentId, [...(diagnosticCodes.get(diagnostic.componentId) ?? []), diagnostic.code]);
  const components: TemplateComponentDefinition[] = revision.mappings.map((mapping) => {
    const source = mapping.sourceAssetId ? assets.get(mapping.sourceAssetId) ?? null : null;
    const prior = existing.get(mapping.componentId) ?? null;
    if (source && source.kind !== 'component') throw new Error('working-mapping-non-component-source');
    return {
      componentId: mapping.componentId,
      templateKey: revision.templateKey,
      templateFingerprint: revision.templateFingerprint,
      mappingRevisionId: revision.mappingRevisionId,
      psdDocumentId: prior?.psdDocumentId ?? null,
      psdLayerId: mapping.psdLayerId,
      psdLayerPath: prior?.psdLayerPath ?? null,
      psdLayerName: prior?.psdLayerName ?? null,
      documentCanvas: prior?.documentCanvas ?? base.canvas,
      layerBounds: prior?.layerBounds ?? null,
      layerOrder: prior?.layerOrder ?? null,
      visibleByDefault: prior?.visibleByDefault ?? true,
      originalLayerPreviewRef: prior?.originalLayerPreviewRef ?? null,
      originalMaskRef: prior?.originalMaskRef ?? null,
      sourcePngRef: source ? `template-source:${source.sourceAssetId}` : null,
      sourcePngHash: source?.fileHash ?? null,
      sourcePngWidth: source?.width ?? null,
      sourcePngHeight: source?.height ?? null,
      sourceAssetKind: 'component',
      classificationSource: source?.classificationSource ?? prior?.classificationSource ?? 'unclassified',
      manualPlacement: mapping.manualPlacement,
      placementConfirmedByUser: mapping.placementConfirmedByUser,
      exportFileName: mapping.exportFileName,
      mappingState: mapping.mappingState,
      semanticGroupId: mapping.semanticGroupId,
      semanticGroupSource: mapping.semanticGroupSource,
      diagnosticCodes: [...new Set([...(prior?.diagnosticCodes ?? []), ...(diagnosticCodes.get(mapping.componentId) ?? [])])],
    };
  });
  const mappingFileHash = await sha256Bytes(new TextEncoder().encode(mappingRevisionBytes(revision)));
  const core = {
    ...base,
    mappingRevisionId: revision.mappingRevisionId,
    mappingFileHash,
    sourceAssets: revision.sourceAssets.map(({ evidence: _evidence, ...asset }) => asset),
    components,
    semanticGroups: revision.semanticGroups,
    diagnostics: revision.diagnostics,
    indexer: { ...base.indexer, version: 'draft-mapping-1' },
  };
  const { manifestId: _oldManifestId, ...withoutManifestId } = core;
  return parseTemplateManifestV1({ ...withoutManifestId, manifestId: await hashCanonical(withoutManifestId) });
}
