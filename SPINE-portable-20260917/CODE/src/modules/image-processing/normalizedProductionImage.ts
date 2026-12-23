import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type SupportedProductionImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp';

export type NormalizedProductionImage = {
  schemaVersion: 'normalized-production-image-1' | 'normalized-production-image-2';
  normalizedImageId: string;
  revision: string;
  draftId: string;
  planRevision: string;
  taskId: string;
  inputHead: { productionImageRevision: string; rawArtifactSha256: string };
  sourceArtifact: ArtifactPointer;
  normalizedArtifact: ArtifactPointer;
  media: { declared: SupportedProductionImageMediaType; detected: SupportedProductionImageMediaType };
  geometry: { width: number; height: number };
  pixels: { layout: 'rgba8'; alphaMode: 'straight'; colorPolicy: 'srgb-discard-profile-v1'; rgbaHash: string; hiddenRgbPixelCount: number; alphaStats?: { transparent: number; semitransparent: number; opaque: number } };
  provenance: {
    algorithmId: 'production-image-normalize-v1';
    algorithmVersion: '1.0.0';
    decoderId: string;
    decoderVersion: string;
    orientationPolicy: 'exif-transpose';
    metadataPolicy: 'reject-sensitive-strip-all';
  };
  createdAt: string;
};

export function parseNormalizedProductionImage(value: unknown, path = '$'): NormalizedProductionImage {
  const source = record(value, path);
  const version = source.schemaVersion === 'normalized-production-image-2' ? 'normalized-production-image-2' : 'normalized-production-image-1';
  schema(source, version, path);
  exactKeys(source, ['schemaVersion', 'normalizedImageId', 'revision', 'draftId', 'planRevision', 'taskId', 'inputHead', 'sourceArtifact', 'normalizedArtifact', 'media', 'geometry', 'pixels', 'provenance', 'createdAt'], path);
  const inputHead = record(source.inputHead, `${path}.inputHead`); exactKeys(inputHead, ['productionImageRevision', 'rawArtifactSha256'], `${path}.inputHead`);
  const sourceArtifact = artifact(source.sourceArtifact, `${path}.sourceArtifact`, ['image/png', 'image/jpeg', 'image/webp']);
  const normalizedArtifact = artifact(source.normalizedArtifact, `${path}.normalizedArtifact`, ['image/png']);
  const media = record(source.media, `${path}.media`); exactKeys(media, ['declared', 'detected'], `${path}.media`);
  const geometry = record(source.geometry, `${path}.geometry`); exactKeys(geometry, ['width', 'height'], `${path}.geometry`);
  const pixels = record(source.pixels, `${path}.pixels`); exactKeys(pixels, ['layout', 'alphaMode', 'colorPolicy', 'rgbaHash', 'hiddenRgbPixelCount', ...(version === 'normalized-production-image-2' ? ['alphaStats'] : [])], `${path}.pixels`);
  let alphaStats: NormalizedProductionImage['pixels']['alphaStats'];
  if (version === 'normalized-production-image-2') {
    const stats = record(pixels.alphaStats, `${path}.pixels.alphaStats`);
    exactKeys(stats, ['transparent', 'semitransparent', 'opaque'], `${path}.pixels.alphaStats`);
    alphaStats = { transparent: integer(stats.transparent, `${path}.pixels.alphaStats.transparent`, 0), semitransparent: integer(stats.semitransparent, `${path}.pixels.alphaStats.semitransparent`, 0), opaque: integer(stats.opaque, `${path}.pixels.alphaStats.opaque`, 0) };
  }
  const provenance = record(source.provenance, `${path}.provenance`); exactKeys(provenance, ['algorithmId', 'algorithmVersion', 'decoderId', 'decoderVersion', 'orientationPolicy', 'metadataPolicy'], `${path}.provenance`);
  const parsed: NormalizedProductionImage = {
    schemaVersion: version, normalizedImageId: text(source.normalizedImageId, `${path}.normalizedImageId`), revision: hash(source.revision, `${path}.revision`), draftId: text(source.draftId, `${path}.draftId`), planRevision: hash(source.planRevision, `${path}.planRevision`), taskId: text(source.taskId, `${path}.taskId`),
    inputHead: { productionImageRevision: hash(inputHead.productionImageRevision, `${path}.inputHead.productionImageRevision`), rawArtifactSha256: hash(inputHead.rawArtifactSha256, `${path}.inputHead.rawArtifactSha256`) }, sourceArtifact, normalizedArtifact,
    media: { declared: enumeration(media.declared, ['image/png', 'image/jpeg', 'image/webp'] as const, `${path}.media.declared`), detected: enumeration(media.detected, ['image/png', 'image/jpeg', 'image/webp'] as const, `${path}.media.detected`) },
    geometry: { width: integer(geometry.width, `${path}.geometry.width`, 1), height: integer(geometry.height, `${path}.geometry.height`, 1) },
    pixels: { layout: enumeration(pixels.layout, ['rgba8'] as const, `${path}.pixels.layout`), alphaMode: enumeration(pixels.alphaMode, ['straight'] as const, `${path}.pixels.alphaMode`), colorPolicy: enumeration(pixels.colorPolicy, ['srgb-discard-profile-v1'] as const, `${path}.pixels.colorPolicy`), rgbaHash: hash(pixels.rgbaHash, `${path}.pixels.rgbaHash`), hiddenRgbPixelCount: integer(pixels.hiddenRgbPixelCount, `${path}.pixels.hiddenRgbPixelCount`, 0), ...(alphaStats ? { alphaStats } : {}) },
    provenance: { algorithmId: enumeration(provenance.algorithmId, ['production-image-normalize-v1'] as const, `${path}.provenance.algorithmId`), algorithmVersion: enumeration(provenance.algorithmVersion, ['1.0.0'] as const, `${path}.provenance.algorithmVersion`), decoderId: text(provenance.decoderId, `${path}.provenance.decoderId`), decoderVersion: text(provenance.decoderVersion, `${path}.provenance.decoderVersion`), orientationPolicy: enumeration(provenance.orientationPolicy, ['exif-transpose'] as const, `${path}.provenance.orientationPolicy`), metadataPolicy: enumeration(provenance.metadataPolicy, ['reject-sensitive-strip-all'] as const, `${path}.provenance.metadataPolicy`) },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.media.declared !== sourceArtifact.mediaType || parsed.media.declared !== parsed.media.detected || parsed.inputHead.rawArtifactSha256 !== sourceArtifact.sha256) throw normalizedImageError('NORMALIZED_IMAGE_SOURCE_BINDING_INVALID');
  if (alphaStats && alphaStats.transparent + alphaStats.semitransparent + alphaStats.opaque !== parsed.geometry.width * parsed.geometry.height) throw normalizedImageError('NORMALIZED_IMAGE_ALPHA_STATS_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw normalizedImageError('NORMALIZED_IMAGE_REVISION_INVALID');
  return parsed;
}

function artifact(value: unknown, path: string, mediaTypes: string[]) { const parsed = parseArtifactPointer(value, path); if (parsed.artifactRef !== `cas:${parsed.sha256}` || !mediaTypes.includes(parsed.mediaType)) throw normalizedImageError('NORMALIZED_IMAGE_ARTIFACT_INVALID'); return parsed; }
export function normalizedImageError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
