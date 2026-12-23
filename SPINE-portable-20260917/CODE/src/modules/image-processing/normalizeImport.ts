import { createHash } from 'node:crypto';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from './pngCodec.ts';

export type SupportedImportMediaType = 'image/png' | 'image/jpeg' | 'image/webp';

export type NormalizedImportEvidence = {
  schemaVersion: 'normalized-image-import-1';
  mediaType: SupportedImportMediaType;
  originalSha256: string;
  normalizedSha256: string;
  rgbaHash: string;
  width: number;
  height: number;
  alphaMode: 'straight';
  hiddenRgbPixelCount: number;
};

export function verifyNormalizedImport(sourceBytes: Uint8Array, mediaType: SupportedImportMediaType, normalizedPngBytes: Uint8Array): { pngBytes: Uint8Array; evidence: NormalizedImportEvidence } {
  if (!(sourceBytes instanceof Uint8Array) || sourceBytes.length < 1) throw new NormalizedImportError('import source is empty', 'image-import-empty');
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaType)) throw new NormalizedImportError('import media type is unsupported', 'image-import-media-type-unsupported');
  const decoded = decodeStrictRgbaPng(normalizedPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const pngBytes = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
  const reparsed = decodeStrictRgbaPng(pngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  if (reparsed.rgbaHash !== decoded.rgbaHash) throw new NormalizedImportError('normalized RGBA changed during strict re-encode', 'image-import-rgba-roundtrip-failed');
  return { pngBytes, evidence: { schemaVersion: 'normalized-image-import-1', mediaType, originalSha256: hash(sourceBytes), normalizedSha256: hash(pngBytes), rgbaHash: reparsed.rgbaHash, width: reparsed.width, height: reparsed.height, alphaMode: 'straight', hiddenRgbPixelCount: reparsed.transparency.hiddenRgbPixelCount } };
}

export class NormalizedImportError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

function hash(bytes: Uint8Array) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
