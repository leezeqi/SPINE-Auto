import { canonicalJson } from '../contracts/canonical.ts';
import { parseProductionImage, type ProductionImage } from '../image-generation/contracts.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { decodeStrictRgbaPng } from './pngCodec.ts';
import { normalizedImageError, parseNormalizedProductionImage, type NormalizedProductionImage, type SupportedProductionImageMediaType } from './normalizedProductionImage.ts';

const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_NORMALIZED_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_BYTES = 64 * 1024 * 1024;

export type NormalizedImageDecoder = { decode(input: { bytes: Uint8Array; mediaType: SupportedProductionImageMediaType }): {
  pngBytes: Uint8Array;
  detectedMediaType: SupportedProductionImageMediaType;
  decoderId: string;
  decoderVersion: string;
  orientationPolicy: 'exif-transpose';
  metadataPolicy: 'reject-sensitive-strip-all';
} };

export class NormalizedImageService {
  readonly kernel: WorkspaceKernel;
  readonly decoder: NormalizedImageDecoder;
  constructor(kernel: WorkspaceKernel, decoder: NormalizedImageDecoder) { this.kernel = kernel; this.decoder = decoder; }

  normalize(input: { productionImage: ProductionImage; now?: string }): { image: NormalizedProductionImage; idempotent: boolean } {
    const productionImage = parseProductionImage(input.productionImage);
    this.assertCurrentProductionImage(productionImage);
    const raw = this.kernel.readPinnedArtifact(productionImage.rawArtifact);
    if (raw.byteLength < 1 || raw.byteLength > MAX_SOURCE_BYTES) throw normalizedImageError('NORMALIZED_IMAGE_SOURCE_SIZE_INVALID');
    const detected = detectProductionImageMediaType(raw);
    if (detected !== productionImage.rawArtifact.mediaType) throw normalizedImageError('NORMALIZED_IMAGE_MIME_MISMATCH');
    const output = this.decoder.decode({ bytes: raw, mediaType: detected });
    if (output.detectedMediaType !== detected || output.orientationPolicy !== 'exif-transpose' || output.metadataPolicy !== 'reject-sensitive-strip-all') throw normalizedImageError('NORMALIZED_IMAGE_DECODER_EVIDENCE_INVALID');
    if (!(output.pngBytes instanceof Uint8Array) || output.pngBytes.byteLength < 1 || output.pngBytes.byteLength > MAX_NORMALIZED_BYTES) throw normalizedImageError('NORMALIZED_IMAGE_OUTPUT_SIZE_INVALID');
    let decoded; try { decoded = decodeStrictRgbaPng(output.pngBytes, { alphaMode: 'straight', maxDecodedBytes: MAX_DECODED_BYTES, rejectColorInterpretationMetadata: true }); } catch { throw normalizedImageError('NORMALIZED_IMAGE_OUTPUT_INVALID'); }
    const normalizedArtifact = { artifactRef: `cas:${hashBytes(output.pngBytes)}`, sha256: hashBytes(output.pngBytes), mediaType: 'image/png', byteLength: output.pngBytes.byteLength };
    const entityId = normalizedEntityId(productionImage.draftId, productionImage.taskId);
    const current = this.readCurrent(productionImage.draftId, productionImage.taskId);
    if (current && current.inputHead.productionImageRevision === productionImage.revision && current.inputHead.rawArtifactSha256 === productionImage.rawArtifact.sha256 && current.normalizedArtifact.sha256 === normalizedArtifact.sha256 && current.provenance.decoderId === output.decoderId && current.provenance.decoderVersion === output.decoderVersion) return { image: current, idempotent: true };
    this.assertCurrentProductionImage(productionImage);
    const alphaStats = { transparent: 0, semitransparent: 0, opaque: 0 };
    for (let index = 3; index < decoded.rgba.length; index += 4) {
      const alpha = decoded.rgba[index];
      if (alpha === 0) alphaStats.transparent++;
      else if (alpha === 255) alphaStats.opaque++;
      else alphaStats.semitransparent++;
    }
    const core = {
      schemaVersion: 'normalized-production-image-2' as const, normalizedImageId: entityId, draftId: productionImage.draftId, planRevision: productionImage.planRevision, taskId: productionImage.taskId,
      inputHead: { productionImageRevision: productionImage.revision, rawArtifactSha256: productionImage.rawArtifact.sha256 }, sourceArtifact: productionImage.rawArtifact, normalizedArtifact,
      media: { declared: detected, detected }, geometry: { width: decoded.width, height: decoded.height },
      pixels: { layout: 'rgba8' as const, alphaMode: 'straight' as const, colorPolicy: 'srgb-discard-profile-v1' as const, rgbaHash: decoded.rgbaHash, hiddenRgbPixelCount: decoded.transparency.hiddenRgbPixelCount, alphaStats },
      provenance: { algorithmId: 'production-image-normalize-v1' as const, algorithmVersion: '1.0.0' as const, decoderId: safeLabel(output.decoderId), decoderVersion: safeLabel(output.decoderVersion), orientationPolicy: 'exif-transpose' as const, metadataPolicy: 'reject-sensitive-strip-all' as const }, createdAt: validTime(input.now),
    };
    const image = parseNormalizedProductionImage({ ...core, revision: workspaceHash(core) });
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', image.draftId));
    const artifacts = snapshot.index?.artifactRefs.some((entry) => entry.sha256 === normalizedArtifact.sha256) ? [] : [{ bytes: output.pngBytes, mediaType: 'image/png' }];
    commitRoleProductionRecord(this.kernel, { commandId: `normalized-image-${image.revision.slice(7, 39)}`, entityType: 'NormalizedProductionImage', entityId, scopeId: image.draftId, payload: image, artifacts, now: input.now });
    return { image, idempotent: false };
  }

  readCurrent(draftId: string, taskId: string): NormalizedProductionImage | null { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'NormalizedProductionImage', entityId: normalizedEntityId(draftId, taskId), scopeId: draftId }); return record ? parseNormalizedProductionImage(record.payload) : null; }
  private assertCurrentProductionImage(image: ProductionImage) { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionImage', entityId: image.imageId, scopeId: image.draftId }); if (!record || canonicalJson(parseProductionImage(record.payload)) !== canonicalJson(image)) throw normalizedImageError('NORMALIZED_IMAGE_INPUT_HEAD_STALE'); }
}

export function detectProductionImageMediaType(bytes: Uint8Array): SupportedProductionImageMediaType {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) throw normalizedImageError('NORMALIZED_IMAGE_SIGNATURE_INVALID');
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  throw normalizedImageError('NORMALIZED_IMAGE_SIGNATURE_INVALID');
}
function normalizedEntityId(draftId: string, taskId: string) { return `normalized-image-${workspaceHash([draftId, taskId]).slice(7, 47)}`; }
function ascii(bytes: Uint8Array, start: number, end: number) { return String.fromCharCode(...bytes.subarray(start, end)); }
function safeLabel(value: string) { if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/u.test(value)) throw normalizedImageError('NORMALIZED_IMAGE_DECODER_LABEL_INVALID'); return value; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw normalizedImageError('NORMALIZED_IMAGE_TIME_INVALID'); return new Date(time).toISOString(); }
