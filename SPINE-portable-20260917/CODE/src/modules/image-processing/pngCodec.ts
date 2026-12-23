/** Strict component-image PNG codec retained from the verified legacy helper. */
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const DEFAULT_MAX_DECODED_BYTES = 64 * 1024 * 1024;
const COLOR_INTERPRETATION_CHUNKS = new Set(['gAMA', 'cHRM', 'sRGB', 'iCCP', 'tRNS']);

export type PngAlphaMode = 'straight' | 'associated';

export type StrictPngIssueCode =
  | 'png-input-not-bytes'
  | 'png-signature-invalid'
  | 'png-chunk-truncated'
  | 'png-chunk-crc-invalid'
  | 'png-chunk-order-invalid'
  | 'png-critical-chunk-unsupported'
  | 'png-color-metadata-ambiguous'
  | 'png-ihdr-invalid'
  | 'png-format-unsupported'
  | 'png-pixel-budget-exceeded'
  | 'png-idat-missing'
  | 'png-inflate-failed'
  | 'png-scanline-invalid'
  | 'png-rgba-length-invalid';

export class StrictPngError extends Error {
  readonly code: StrictPngIssueCode;

  constructor(code: StrictPngIssueCode, message: string) {
    super(message);
    this.name = 'StrictPngError';
    this.code = code;
  }
}

export interface StrictPngDecodeOptions {
  /**
   * Alpha interpretation is a caller-owned contract. The codec never converts
   * between straight and associated alpha, so hidden RGB remains observable.
   */
  alphaMode: PngAlphaMode;
  maxDecodedBytes?: number;
  rejectColorInterpretationMetadata?: boolean;
}

export interface StrictRgbaPng {
  version: 'strict-rgba-png-1';
  width: number;
  height: number;
  alphaMode: PngAlphaMode;
  rgba: Uint8Array;
  sourceBytes: Uint8Array;
  sourceByteHash: string;
  rgbaHash: string;
  metadataDigest: string;
  ancillaryChunkTypes: string[];
  transparency: {
    opaquePixelCount: number;
    lowAlphaPixelCount: number;
    fullyTransparentPixelCount: number;
    hiddenRgbPixelCount: number;
  };
}

export interface StrictPngEncodeInput {
  width: number;
  height: number;
  alphaMode: PngAlphaMode;
  rgba: Uint8Array;
  compressionLevel?: number;
}

export interface StrictPngRoundTripResult {
  sourceByteHash: string;
  noOpByteHash: string;
  noOpByteExact: boolean;
  rgbaHash: string;
  reencodedRgbaHash: string;
  reencodedMetadataDigest: string;
  decodedRgbaExact: boolean;
}

/**
 * Reads only non-interlaced RGBA8 PNG samples. No color-management, canvas,
 * premultiplication, or alpha conversion is allowed on this evidence path.
 */
export function decodeStrictRgbaPng(
  bytes: Uint8Array,
  options: StrictPngDecodeOptions,
): StrictRgbaPng {
  if (!(bytes instanceof Uint8Array)) {
    throw new StrictPngError('png-input-not-bytes', 'PNG authority input must be a stored Uint8Array byte stream.');
  }
  const sourceBytes = new Uint8Array(bytes);
  const rejectColorMetadata = options.rejectColorInterpretationMetadata ?? true;
  if (!isAlphaMode(options.alphaMode)) {
    throw new StrictPngError('png-format-unsupported', 'PNG alpha mode must be explicit.');
  }
  if (!hasPrefix(sourceBytes, PNG_SIGNATURE)) {
    throw new StrictPngError('png-signature-invalid', 'PNG signature is invalid.');
  }

  let offset = PNG_SIGNATURE.length;
  let ihdr: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  const metadataParts: Uint8Array[] = [];
  const ancillaryChunkTypes: string[] = [];
  let seenIdat = false;
  let seenNonIdatAfterIdat = false;
  let seenIend = false;

  while (offset < sourceBytes.length) {
    if (offset + 12 > sourceBytes.length) {
      throw new StrictPngError('png-chunk-truncated', 'PNG chunk header is truncated.');
    }
    const length = readUint32(sourceBytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd < dataEnd || chunkEnd > sourceBytes.length) {
      throw new StrictPngError('png-chunk-truncated', 'PNG chunk data is truncated.');
    }
    const typeBytes = sourceBytes.slice(offset + 4, offset + 8);
    const type = ascii(typeBytes);
    if (!/^[A-Za-z]{4}$/.test(type)) {
      throw new StrictPngError('png-chunk-order-invalid', 'PNG chunk type is invalid.');
    }
    const data = sourceBytes.slice(dataStart, dataEnd);
    const declaredCrc = readUint32(sourceBytes, dataEnd);
    const actualCrc = crc32(concatBytes([typeBytes, data]));
    if (declaredCrc !== actualCrc) {
      throw new StrictPngError('png-chunk-crc-invalid', `PNG chunk CRC is invalid for ${type}.`);
    }
    if (seenIend) {
      throw new StrictPngError('png-chunk-order-invalid', 'PNG contains data after IEND.');
    }
    if (type === 'IHDR') {
      if (ihdr !== null || offset !== PNG_SIGNATURE.length || data.length !== 13) {
        throw new StrictPngError('png-chunk-order-invalid', 'PNG IHDR must be the first and only IHDR chunk.');
      }
      ihdr = data;
    } else if (type === 'IDAT') {
      if (ihdr === null || seenNonIdatAfterIdat) {
        throw new StrictPngError('png-chunk-order-invalid', 'PNG IDAT chunks must be contiguous after IHDR.');
      }
      seenIdat = true;
      idat.push(data);
    } else if (type === 'IEND') {
      if (!seenIdat || data.length !== 0 || chunkEnd !== sourceBytes.length) {
        throw new StrictPngError('png-chunk-order-invalid', 'PNG IEND is invalid or is not final.');
      }
      seenIend = true;
    } else {
      if (ihdr === null) {
        throw new StrictPngError('png-chunk-order-invalid', 'PNG has a chunk before IHDR.');
      }
      if (seenIdat) seenNonIdatAfterIdat = true;
      if (isCriticalChunk(typeBytes)) {
        throw new StrictPngError('png-critical-chunk-unsupported', `Unsupported critical PNG chunk ${type}.`);
      }
      if (rejectColorMetadata && COLOR_INTERPRETATION_CHUNKS.has(type)) {
        throw new StrictPngError('png-color-metadata-ambiguous', `PNG color interpretation chunk ${type} is not allowed.`);
      }
      ancillaryChunkTypes.push(type);
      metadataParts.push(typeBytes, data);
    }
    offset = chunkEnd;
  }

  if (ihdr === null) throw new StrictPngError('png-ihdr-invalid', 'PNG IHDR is missing.');
  if (!seenIdat) throw new StrictPngError('png-idat-missing', 'PNG IDAT is missing.');
  if (!seenIend) throw new StrictPngError('png-chunk-order-invalid', 'PNG IEND is missing.');

  const width = readUint32(ihdr, 0);
  const height = readUint32(ihdr, 4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const compressionMethod = ihdr[10];
  const filterMethod = ihdr[11];
  const interlaceMethod = ihdr[12];
  const decodedByteBudget = checkedRgbaByteLength(width, height, options.maxDecodedBytes ?? DEFAULT_MAX_DECODED_BYTES);
  if (bitDepth !== 8 || colorType !== 6 || compressionMethod !== 0 || filterMethod !== 0 || interlaceMethod !== 0) {
    throw new StrictPngError(
      'png-format-unsupported',
      `Only non-interlaced RGBA8 PNG is allowed (got depth=${bitDepth}, colorType=${colorType}, compression=${compressionMethod}, filter=${filterMethod}, interlace=${interlaceMethod}).`,
    );
  }

  // Nothing longer than the picture is unpacked: a few hostile kilobytes can stand for gigabytes.
  let inflated: Uint8Array;
  try {
    inflated = new Uint8Array(inflateSync(concatBytes(idat), { maxOutputLength: height * (width * 4 + 1) + 1 }));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new StrictPngError('png-inflate-failed', `PNG IDAT cannot be inflated: ${detail}`);
  }
  const stride = width * 4;
  const expectedInflatedLength = height * (stride + 1);
  if (inflated.length !== expectedInflatedLength) {
    throw new StrictPngError('png-scanline-invalid', `PNG scanline size is ${inflated.length}, expected ${expectedInflatedLength}.`);
  }
  const rgba = new Uint8Array(decodedByteBudget);
  let scanlineOffset = 0;
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[scanlineOffset];
    scanlineOffset += 1;
    const filtered = inflated.slice(scanlineOffset, scanlineOffset + stride);
    scanlineOffset += stride;
    const current = unfilterScanline(filtered, previous, filter, 4);
    rgba.set(current, y * stride);
    // Copy into an owned ArrayBuffer so the next scanline never aliases an
    // ArrayBufferLike view supplied by zlib.
    previous = new Uint8Array(current);
  }

  return {
    version: 'strict-rgba-png-1',
    width,
    height,
    alphaMode: options.alphaMode,
    rgba,
    sourceBytes,
    sourceByteHash: hashBytes(sourceBytes),
    rgbaHash: hashBytes(rgba),
    metadataDigest: hashBytes(concatBytes(metadataParts)),
    ancillaryChunkTypes: [...ancillaryChunkTypes],
    transparency: inspectTransparency(rgba),
  };
}

export function normalizeOpaqueRgb8PngToStrictRgba(
  bytes: Uint8Array,
  maxDecodedBytes = DEFAULT_MAX_DECODED_BYTES,
): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw new StrictPngError('png-input-not-bytes', 'PNG input must be bytes.');
  const sourceBytes = new Uint8Array(bytes);
  if (!hasPrefix(sourceBytes, PNG_SIGNATURE)) throw new StrictPngError('png-signature-invalid', 'PNG signature is invalid.');
  let offset = PNG_SIGNATURE.length;
  let ihdr: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let seenIdat = false;
  let seenNonIdatAfterIdat = false;
  let seenIend = false;
  while (offset < sourceBytes.length) {
    if (offset + 12 > sourceBytes.length) throw new StrictPngError('png-chunk-truncated', 'PNG chunk header is truncated.');
    const length = readUint32(sourceBytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd < dataEnd || chunkEnd > sourceBytes.length) throw new StrictPngError('png-chunk-truncated', 'PNG chunk data is truncated.');
    const typeBytes = sourceBytes.slice(offset + 4, offset + 8);
    const type = ascii(typeBytes);
    if (!/^[A-Za-z]{4}$/.test(type)) throw new StrictPngError('png-chunk-order-invalid', 'PNG chunk type is invalid.');
    const data = sourceBytes.slice(dataStart, dataEnd);
    if (readUint32(sourceBytes, dataEnd) !== crc32(concatBytes([typeBytes, data]))) throw new StrictPngError('png-chunk-crc-invalid', `PNG chunk CRC is invalid for ${type}.`);
    if (seenIend) throw new StrictPngError('png-chunk-order-invalid', 'PNG contains data after IEND.');
    if (type === 'IHDR') {
      if (ihdr !== null || offset !== PNG_SIGNATURE.length || data.length !== 13) throw new StrictPngError('png-chunk-order-invalid', 'PNG IHDR must be the first and only IHDR chunk.');
      ihdr = data;
    } else if (type === 'IDAT') {
      if (ihdr === null || seenNonIdatAfterIdat) throw new StrictPngError('png-chunk-order-invalid', 'PNG IDAT chunks must be contiguous after IHDR.');
      seenIdat = true;
      idat.push(data);
    } else if (type === 'IEND') {
      if (!seenIdat || data.length !== 0 || chunkEnd !== sourceBytes.length) throw new StrictPngError('png-chunk-order-invalid', 'PNG IEND is invalid or is not final.');
      seenIend = true;
    } else {
      if (ihdr === null) throw new StrictPngError('png-chunk-order-invalid', 'PNG has a chunk before IHDR.');
      if (seenIdat) seenNonIdatAfterIdat = true;
      if (isCriticalChunk(typeBytes)) throw new StrictPngError('png-critical-chunk-unsupported', `Unsupported critical PNG chunk ${type}.`);
    }
    offset = chunkEnd;
  }
  if (ihdr === null) throw new StrictPngError('png-ihdr-invalid', 'PNG IHDR is missing.');
  if (!seenIdat) throw new StrictPngError('png-idat-missing', 'PNG IDAT is missing.');
  if (!seenIend) throw new StrictPngError('png-chunk-order-invalid', 'PNG IEND is missing.');
  const width = readUint32(ihdr, 0);
  const height = readUint32(ihdr, 4);
  const rgbaLength = checkedRgbaByteLength(width, height, maxDecodedBytes);
  if (ihdr[8] !== 8 || ihdr[9] !== 2 || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12] !== 0) {
    throw new StrictPngError('png-format-unsupported', 'Only non-interlaced opaque RGB8 PNG can be normalized.');
  }
  let inflated: Uint8Array;
  try { inflated = new Uint8Array(inflateSync(concatBytes(idat), { maxOutputLength: height * (width * 3 + 1) + 1 })); }
  catch (error) { throw new StrictPngError('png-inflate-failed', `PNG IDAT cannot be inflated: ${error instanceof Error ? error.message : String(error)}`); }
  const rgbStride = width * 3;
  const expectedLength = height * (rgbStride + 1);
  if (inflated.length !== expectedLength) throw new StrictPngError('png-scanline-invalid', `PNG scanline size is ${inflated.length}, expected ${expectedLength}.`);
  const rgba = new Uint8Array(rgbaLength);
  let scanlineOffset = 0;
  let previous = new Uint8Array(rgbStride);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[scanlineOffset++];
    const filtered = inflated.slice(scanlineOffset, scanlineOffset + rgbStride);
    scanlineOffset += rgbStride;
    const current = unfilterScanline(filtered, previous, filter, 3);
    for (let x = 0; x < width; x += 1) {
      const source = x * 3;
      const target = (y * width + x) * 4;
      rgba[target] = current[source];
      rgba[target + 1] = current[source + 1];
      rgba[target + 2] = current[source + 2];
      rgba[target + 3] = 255;
    }
    previous = new Uint8Array(current);
  }
  return encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
}

/**
 * A no-op intentionally returns the source bytes. Re-encoding is forbidden
 * for identity proof because a valid PNG encoder may change deflate/chunk bytes.
 */
export function passThroughNoOpPng(decoded: StrictRgbaPng): Uint8Array {
  return new Uint8Array(decoded.sourceBytes);
}

export function encodeStrictRgbaPng(input: StrictPngEncodeInput): Uint8Array {
  if (!isAlphaMode(input.alphaMode)) {
    throw new StrictPngError('png-format-unsupported', 'PNG alpha mode must be explicit.');
  }
  const expectedLength = checkedRgbaByteLength(input.width, input.height, DEFAULT_MAX_DECODED_BYTES);
  if (!(input.rgba instanceof Uint8Array) || input.rgba.length !== expectedLength) {
    throw new StrictPngError('png-rgba-length-invalid', 'RGBA input length does not match width and height.');
  }
  const compressionLevel = input.compressionLevel ?? 9;
  if (!Number.isInteger(compressionLevel) || compressionLevel < 0 || compressionLevel > 9) {
    throw new StrictPngError('png-format-unsupported', 'PNG compression level must be an integer from 0 through 9.');
  }
  const rowLength = input.width * 4;
  const raw = new Uint8Array(input.height * (rowLength + 1));
  for (let y = 0; y < input.height; y += 1) {
    const sourceStart = y * rowLength;
    const targetStart = y * (rowLength + 1);
    raw[targetStart] = 0;
    raw.set(input.rgba.subarray(sourceStart, sourceStart + rowLength), targetStart + 1);
  }
  const ihdr = new Uint8Array(13);
  writeUint32(ihdr, 0, input.width);
  writeUint32(ihdr, 4, input.height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return concatBytes([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', new Uint8Array(deflateSync(raw, { level: compressionLevel }))),
    makeChunk('IEND', new Uint8Array()),
  ]);
}

export function verifyStrictPngRoundTrip(decoded: StrictRgbaPng): StrictPngRoundTripResult {
  const noOp = passThroughNoOpPng(decoded);
  const reencoded = encodeStrictRgbaPng({
    width: decoded.width,
    height: decoded.height,
    alphaMode: decoded.alphaMode,
    rgba: decoded.rgba,
  });
  const reparsed = decodeStrictRgbaPng(reencoded, {
    alphaMode: decoded.alphaMode,
    rejectColorInterpretationMetadata: true,
  });
  return {
    sourceByteHash: decoded.sourceByteHash,
    noOpByteHash: hashBytes(noOp),
    noOpByteExact: equalBytes(decoded.sourceBytes, noOp),
    rgbaHash: decoded.rgbaHash,
    reencodedRgbaHash: reparsed.rgbaHash,
    reencodedMetadataDigest: reparsed.metadataDigest,
    decodedRgbaExact: equalBytes(decoded.rgba, reparsed.rgba),
  };
}

export function hashBytes(bytes: Uint8Array): string {
  return `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
}

function checkedRgbaByteLength(width: number, height: number, budget: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new StrictPngError('png-ihdr-invalid', 'PNG width and height must be positive integers.');
  }
  const byteLength = width * height * 4;
  if (!Number.isSafeInteger(byteLength) || byteLength > budget) {
    throw new StrictPngError('png-pixel-budget-exceeded', 'PNG exceeds the allowed decoded byte budget.');
  }
  return byteLength;
}

function unfilterScanline(filtered: Uint8Array, previous: Uint8Array, filter: number, bytesPerPixel: number): Uint8Array {
  if (filter < 0 || filter > 4 || previous.length !== filtered.length) {
    throw new StrictPngError('png-scanline-invalid', `Unsupported PNG filter ${filter}.`);
  }
  const result = new Uint8Array(filtered.length);
  for (let index = 0; index < filtered.length; index += 1) {
    const left = index >= bytesPerPixel ? result[index - bytesPerPixel] : 0;
    const up = previous[index] ?? 0;
    const upLeft = index >= bytesPerPixel ? previous[index - bytesPerPixel] ?? 0 : 0;
    const filteredByte = filtered[index] ?? 0;
    switch (filter) {
      case 0:
        result[index] = filteredByte;
        break;
      case 1:
        result[index] = (filteredByte + left) & 0xff;
        break;
      case 2:
        result[index] = (filteredByte + up) & 0xff;
        break;
      case 3:
        result[index] = (filteredByte + Math.floor((left + up) / 2)) & 0xff;
        break;
      case 4:
        result[index] = (filteredByte + paeth(left, up, upLeft)) & 0xff;
        break;
      default:
        throw new StrictPngError('png-scanline-invalid', `Unsupported PNG filter ${filter}.`);
    }
  }
  return result;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

function inspectTransparency(rgba: Uint8Array): StrictRgbaPng['transparency'] {
  let opaquePixelCount = 0;
  let lowAlphaPixelCount = 0;
  let fullyTransparentPixelCount = 0;
  let hiddenRgbPixelCount = 0;
  for (let index = 0; index < rgba.length; index += 4) {
    const alpha = rgba[index + 3] ?? 0;
    if (alpha === 255) opaquePixelCount += 1;
    else if (alpha === 0) {
      fullyTransparentPixelCount += 1;
      if ((rgba[index] ?? 0) !== 0 || (rgba[index + 1] ?? 0) !== 0 || (rgba[index + 2] ?? 0) !== 0) {
        hiddenRgbPixelCount += 1;
      }
    } else lowAlphaPixelCount += 1;
  }
  return { opaquePixelCount, lowAlphaPixelCount, fullyTransparentPixelCount, hiddenRgbPixelCount };
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(12 + data.length);
  writeUint32(chunk, 0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  writeUint32(chunk, 8 + data.length, crc32(concatBytes([typeBytes, data])));
  return chunk;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function isCriticalChunk(typeBytes: Uint8Array): boolean {
  return (typeBytes[0] ?? 0) & 0x20 ? false : true;
}

function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 24) >>> 0)
    + ((bytes[offset + 1] ?? 0) << 16)
    + ((bytes[offset + 2] ?? 0) << 8)
    + (bytes[offset + 3] ?? 0);
}

function writeUint32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function hasPrefix(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);
}

function isAlphaMode(value: unknown): value is PngAlphaMode {
  return value === 'straight' || value === 'associated';
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
