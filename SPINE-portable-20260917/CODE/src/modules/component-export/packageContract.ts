import { parseArtifactPointer, parseBounds, parseCanvas, parseDiagnostics, type ArtifactPointer, type Bounds, type ComponentDiagnostic } from '../contracts/domain.ts';
import { arrayOf, assertUnique, enumeration, exactKeys, finite, hash, integer, isoUtc, record, schema, text, uuidOrHash, uuidV4 } from '../contracts/validation.ts';
import type { ComponentRevisionSource } from '../skin-drafts/contracts.ts';

export type SkinComponentPackageV1 = {
  schemaVersion: 'skin-component-package-1';
  packageId: string;
  draftId: string;
  templatePin: { templateKey: string; templateFingerprint: string; mappingRevisionId: string };
  exportPolicy: 'accepted-only' | 'accepted-plus-original' | 'selected' | 'all-revisions';
  components: Array<{
    componentId: string;
    revisionId: string;
    exportFileName: string;
    image: ArtifactPointer;
    imageRgbaSha256: string;
    fullCanvas: { width: number; height: number };
    exportBounds: Bounds;
    placement: { x: number; y: number; rotation: number; order: number } | null;
    acceptance: 'accepted' | 'accepted-with-error' | 'editing' | 'rejected' | 'template-original';
    source: ComponentRevisionSource;
  }>;
  previews: ArtifactPointer[];
  diagnostics: ComponentDiagnostic[];
  revisionManifestRef: string;
  packageHash: string;
  createdAt: string;
};

export function parseSkinComponentPackageV1(value: unknown): SkinComponentPackageV1 {
  const source = record(value, '$');
  schema(source, 'skin-component-package-1', '$');
  exactKeys(source, ['schemaVersion', 'packageId', 'draftId', 'templatePin', 'exportPolicy', 'components', 'previews', 'diagnostics', 'revisionManifestRef', 'packageHash', 'createdAt'], '$');
  const pin = record(source.templatePin, '$.templatePin');
  exactKeys(pin, ['templateKey', 'templateFingerprint', 'mappingRevisionId'], '$.templatePin');
  const components = arrayOf(source.components, '$.components', parsePackageComponent);
  assertUnique(components.map((entry) => entry.componentId), '$.components.componentId');
  assertUnique(components.map((entry) => entry.exportFileName.toLocaleLowerCase('en-US')), '$.components.exportFileName');
  return {
    schemaVersion: 'skin-component-package-1',
    packageId: uuidV4(source.packageId, '$.packageId'),
    draftId: uuidV4(source.draftId, '$.draftId'),
    templatePin: { templateKey: text(pin.templateKey, '$.templatePin.templateKey'), templateFingerprint: hash(pin.templateFingerprint, '$.templatePin.templateFingerprint'), mappingRevisionId: uuidOrHash(pin.mappingRevisionId, '$.templatePin.mappingRevisionId') },
    exportPolicy: enumeration(source.exportPolicy, ['accepted-only', 'accepted-plus-original', 'selected', 'all-revisions'] as const, '$.exportPolicy'),
    components,
    previews: arrayOf(source.previews, '$.previews', parseArtifactPointer),
    diagnostics: parseDiagnostics(source.diagnostics, '$.diagnostics'),
    revisionManifestRef: text(source.revisionManifestRef, '$.revisionManifestRef'),
    packageHash: hash(source.packageHash, '$.packageHash'),
    createdAt: isoUtc(source.createdAt, '$.createdAt'),
  };
}
function parsePackageComponent(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['componentId', 'revisionId', 'exportFileName', 'image', 'imageRgbaSha256', 'fullCanvas', 'exportBounds', 'placement', 'acceptance', 'source'], path);
  return {
    componentId: uuidOrHash(source.componentId, `${path}.componentId`),
    revisionId: uuidOrHash(source.revisionId, `${path}.revisionId`),
    exportFileName: text(source.exportFileName, `${path}.exportFileName`),
    image: parseArtifactPointer(source.image, `${path}.image`),
    imageRgbaSha256: hash(source.imageRgbaSha256, `${path}.imageRgbaSha256`),
    fullCanvas: parseCanvas(source.fullCanvas, `${path}.fullCanvas`),
    exportBounds: parseBounds(source.exportBounds, `${path}.exportBounds`),
    placement: source.placement === null ? null : parsePlacement(source.placement, `${path}.placement`),
    acceptance: enumeration(source.acceptance, ['accepted', 'accepted-with-error', 'editing', 'rejected', 'template-original'] as const, `${path}.acceptance`),
    source: enumeration(source.source, ['model', 'cut', 'manual', 'imported', 'mixed', 'original', 'blank'] as const, `${path}.source`),
  };
}
function parsePlacement(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['x', 'y', 'rotation', 'order'], path);
  return { x: finite(source.x, `${path}.x`), y: finite(source.y, `${path}.y`), rotation: finite(source.rotation, `${path}.rotation`), order: integer(source.order, `${path}.order`) };
}
