import { Unzlib, zlibSync } from 'fflate';

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
/** 4096×4096: the largest texture page a sharp reskin output has (core/sharpOutput.ts). */
const MAX_RGBA_BYTES = 4096 * 4096 * 4;
const COMPRESSED_STREAM_CHUNK_BYTES = 512;
const NORMALIZATION_CHUNKS = new Set(['cHRM', 'gAMA', 'iCCP', 'sRGB', 'cICP', 'mDCv', 'cLLi', 'eXIf']);
const BROWSER_DECODE_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT']);

export type BrowserPngErrorCode =
  | 'png-input-invalid'
  | 'png-signature-invalid'
  | 'png-chunk-truncated'
  | 'png-chunk-type-invalid'
  | 'png-chunk-crc-invalid'
  | 'png-chunk-order-invalid'
  | 'png-critical-chunk-unsupported'
  | 'png-header-invalid'
  | 'png-format-unsupported'
  | 'png-normalization-required'
  | 'png-pixel-budget-exceeded'
  | 'png-inflate-failed'
  | 'png-decoded-length-invalid'
  | 'png-scanline-invalid'
  | 'png-rgba-length-invalid';

export class BrowserPngError extends Error {
  readonly code: BrowserPngErrorCode;

  constructor(code: BrowserPngErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BrowserPngError';
    this.code = code;
  }
}

export interface BrowserPngInspection {
  width: number;
  height: number;
  strictRgba8: boolean;
  normalizationRequired: boolean;
}

interface ParsedPng extends BrowserPngInspection {
  bitDepth: number;
  colorType: number;
  interlace: number;
  idat: Uint8Array[];
}

export function inspectBrowserPng(bytes: Uint8Array): BrowserPngInspection {
  const parsed = parsePng(bytes);
  return {
    width: parsed.width,
    height: parsed.height,
    strictRgba8: parsed.strictRgba8,
    normalizationRequired: parsed.normalizationRequired,
  };
}

/**
 * Validates PNG compressed image data without retaining decoded scanlines.
 * This is the authoritative preflight for originals above the working-pixel
 * budget, where allocating a full RGBA or inflated buffer is forbidden.
 */
export function validateBrowserPngData(bytes: Uint8Array): BrowserPngInspection {
  const parsed = parsePng(bytes);
  inflateAndValidate(parsed);
  return {
    width: parsed.width,
    height: parsed.height,
    strictRgba8: parsed.strictRgba8,
    normalizationRequired: parsed.normalizationRequired,
  };
}

export function decodeBrowserRgbaPng(bytes: Uint8Array): {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
} {
  const parsed = parsePng(bytes);
  const rgbaLength = checkedRgbaLength(parsed.width, parsed.height);
  const inflatedLength = expectedInflatedLength(parsed);
  const inflated = new Uint8Array(inflatedLength);
  inflateAndValidate(parsed, inflated);
  if (!parsed.strictRgba8) {
    const code = parsed.normalizationRequired ? 'png-normalization-required' : 'png-format-unsupported';
    throw new BrowserPngError(code, 'PNG requires an explicit browser-decoded working copy.');
  }

  const stride = parsed.width * 4;
  const rgba = new Uint8ClampedArray(rgbaLength);
  let sourceOffset = 0;
  let previous: Uint8Array<ArrayBufferLike> = new Uint8Array(stride);
  for (let y = 0; y < parsed.height; y += 1) {
    const filter = inflated[sourceOffset] ?? 255;
    sourceOffset += 1;
    const current = unfilterScanline(inflated.subarray(sourceOffset, sourceOffset + stride), previous, filter, 4);
    sourceOffset += stride;
    rgba.set(current, y * stride);
    previous = current;
  }
  return { width: parsed.width, height: parsed.height, rgba };
}

export function encodeBrowserRgbaPng(input: {
  width: number;
  height: number;
  rgba: Uint8Array | Uint8ClampedArray;
  level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}): Uint8Array {
  const expectedLength = checkedRgbaLength(input.width, input.height);
  if (!(input.rgba instanceof Uint8Array) && !(input.rgba instanceof Uint8ClampedArray)) {
    throw new BrowserPngError('png-rgba-length-invalid', 'RGBA input must be a Uint8Array or Uint8ClampedArray.');
  }
  if (input.rgba.length !== expectedLength) {
    throw new BrowserPngError('png-rgba-length-invalid', 'RGBA byte length does not match width and height.');
  }
  const stride = input.width * 4;
  const raw = new Uint8Array(input.height * (stride + 1));
  for (let y = 0; y < input.height; y += 1) {
    const sourceStart = y * stride;
    const targetStart = y * (stride + 1);
    raw[targetStart] = 0;
    raw.set(input.rgba.subarray(sourceStart, sourceStart + stride), targetStart + 1);
  }
  const ihdr = new Uint8Array(13);
  writeUint32(ihdr, 0, input.width);
  writeUint32(ihdr, 4, input.height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return concatBytes([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlibSync(raw, { level: input.level ?? 2 })),
    makeChunk('IEND', new Uint8Array()),
  ]);
}

/** The same for a large picture, packed by the browser itself: a 4096×4096 page takes about a second instead of ten. */
export async function encodeLargeRgbaPng(input: { width: number; height: number; rgba: Uint8Array }): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') return encodeBrowserRgbaPng(input);
  if (input.rgba.length !== checkedRgbaLength(input.width, input.height)) throw new BrowserPngError('png-rgba-length-invalid', 'RGBA byte length does not match width and height.');
  const stride = input.width * 4, raw = new Uint8Array(input.height * (stride + 1));
  for (let y = 0; y < input.height; y += 1) {
    const from = y * stride, to = y * (stride + 1) + 1;
    // Each pixel as its difference from the one to its left ("Sub"): drawings pack much smaller that way.
    raw[to - 1] = 1;
    for (let x = 0; x < stride; x += 1) raw[to + x] = x < 4 ? input.rgba[from + x] : input.rgba[from + x] - input.rgba[from + x - 4];
  }
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const ihdr = new Uint8Array(13);
  writeUint32(ihdr, 0, input.width);
  writeUint32(ihdr, 4, input.height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return concatBytes([PNG_SIGNATURE, makeChunk('IHDR', ihdr), makeChunk('IDAT', packed), makeChunk('IEND', new Uint8Array())]);
}

function parsePng(input: Uint8Array): ParsedPng {
  if (!(input instanceof Uint8Array)) {
    throw new BrowserPngError('png-input-invalid', 'PNG input must be a Uint8Array.');
  }
  const bytes = input;
  if (!hasPrefix(bytes, PNG_SIGNATURE)) {
    throw new BrowserPngError('png-signature-invalid', 'PNG signature is invalid.');
  }

  let offset = PNG_SIGNATURE.length;
  let ihdr: Uint8Array | undefined;
  let palette: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  let seenIdat = false;
  let endedIdat = false;
  let seenIend = false;
  let transparency: Uint8Array | undefined;
  let normalizationRequired = false;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new BrowserPngError('png-chunk-truncated', 'PNG chunk header is truncated.');
    }
    const length = readUint32(bytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (!Number.isSafeInteger(chunkEnd) || dataEnd < dataStart || chunkEnd > bytes.length) {
      throw new BrowserPngError('png-chunk-truncated', 'PNG chunk data is truncated.');
    }
    const typeBytes = bytes.subarray(offset + 4, offset + 8);
    const type = ascii(typeBytes);
    if (!/^[A-Za-z]{4}$/u.test(type) || (typeBytes[2] ?? 0) >= 97) {
      throw new BrowserPngError('png-chunk-type-invalid', 'PNG chunk type is invalid.');
    }
    const data = bytes.subarray(dataStart, dataEnd);
    if (readUint32(bytes, dataEnd) !== crc32Parts(typeBytes, data)) {
      throw new BrowserPngError('png-chunk-crc-invalid', `PNG chunk CRC is invalid for ${type}.`);
    }
    if (seenIend) {
      throw new BrowserPngError('png-chunk-order-invalid', 'PNG contains data after IEND.');
    }

    if (type === 'IHDR') {
      if (ihdr || offset !== PNG_SIGNATURE.length || data.length !== 13) {
        throw new BrowserPngError('png-chunk-order-invalid', 'PNG must contain one 13-byte IHDR as its first chunk.');
      }
      ihdr = new Uint8Array(data);
    } else if (type === 'PLTE') {
      if (!ihdr || palette || seenIdat || data.length < 3 || data.length > 768 || data.length % 3 !== 0) {
        throw new BrowserPngError('png-chunk-order-invalid', 'PNG PLTE is missing, duplicated, misplaced, or malformed.');
      }
      palette = new Uint8Array(data);
    } else if (type === 'IDAT') {
      if (!ihdr || endedIdat) {
        throw new BrowserPngError('png-chunk-order-invalid', 'PNG IDAT chunks must be contiguous after IHDR.');
      }
      seenIdat = true;
      idat.push(data);
    } else if (type === 'IEND') {
      if (!seenIdat || data.length !== 0 || chunkEnd !== bytes.length) {
        throw new BrowserPngError('png-chunk-order-invalid', 'PNG IEND is malformed or is not the final chunk.');
      }
      seenIend = true;
    } else {
      if (!ihdr) {
        throw new BrowserPngError('png-chunk-order-invalid', 'PNG contains a chunk before IHDR.');
      }
      if (seenIdat) endedIdat = true;
      if (isCritical(typeBytes)) {
        throw new BrowserPngError('png-critical-chunk-unsupported', `Unsupported critical PNG chunk ${type}.`);
      }
      if (type === 'tRNS') {
        if (transparency || seenIdat) {
          throw new BrowserPngError('png-chunk-order-invalid', 'PNG tRNS is duplicated or appears after IDAT.');
        }
        if (ihdr[9] === 3 && !palette) {
          throw new BrowserPngError('png-chunk-order-invalid', 'Indexed PNG tRNS must appear after PLTE.');
        }
        transparency = new Uint8Array(data);
      }
      if (NORMALIZATION_CHUNKS.has(type) && seenIdat) {
        throw new BrowserPngError('png-chunk-order-invalid', `PNG ${type} must appear before IDAT.`);
      }
      if (NORMALIZATION_CHUNKS.has(type) || BROWSER_DECODE_CHUNKS.has(type)) normalizationRequired = true;
    }
    offset = chunkEnd;
  }

  if (!ihdr || !seenIdat || !seenIend || idat.every((part) => part.length === 0)) {
    throw new BrowserPngError('png-chunk-order-invalid', 'PNG is missing IHDR, IDAT, or IEND.');
  }
  const width = readUint32(ihdr, 0);
  const height = readUint32(ihdr, 4);
  const bitDepth = ihdr[8] ?? -1;
  const colorType = ihdr[9] ?? -1;
  const compression = ihdr[10] ?? -1;
  const filter = ihdr[11] ?? -1;
  const interlace = ihdr[12] ?? -1;
  validateHeader(width, height, bitDepth, colorType, compression, filter, interlace);
  validatePaletteAndTransparency(colorType, bitDepth, palette, transparency);
  return {
    width,
    height,
    bitDepth,
    colorType,
    interlace,
    idat,
    strictRgba8: bitDepth === 8 && colorType === 6 && interlace === 0 && !normalizationRequired,
    normalizationRequired,
  };
}

function validateHeader(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  compression: number,
  filter: number,
  interlace: number,
): void {
  if (!width || !height || compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) {
    throw new BrowserPngError('png-header-invalid', 'PNG IHDR dimensions or methods are invalid.');
  }
  const validDepths: Record<number, readonly number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  };
  if (!validDepths[colorType]?.includes(bitDepth)) {
    throw new BrowserPngError('png-header-invalid', `PNG bit depth ${bitDepth} is invalid for color type ${colorType}.`);
  }
}

function validatePaletteAndTransparency(
  colorType: number,
  bitDepth: number,
  palette: Uint8Array | undefined,
  transparency: Uint8Array | undefined,
): void {
  if ((colorType === 0 || colorType === 4) && palette) {
    throw new BrowserPngError('png-chunk-order-invalid', 'PNG PLTE is forbidden for grayscale color types.');
  }
  if (colorType === 3) {
    if (!palette || palette.length / 3 > 2 ** bitDepth) {
      throw new BrowserPngError('png-chunk-order-invalid', 'Indexed PNG requires a palette compatible with its bit depth.');
    }
  }
  if ((colorType === 4 || colorType === 6) && transparency) {
    throw new BrowserPngError('png-chunk-order-invalid', 'PNG tRNS is forbidden when the color type already has alpha.');
  }
  if (colorType === 0 && transparency && transparency.length !== 2) {
    throw new BrowserPngError('png-chunk-order-invalid', 'Grayscale PNG tRNS must contain one sample value.');
  }
  if (colorType === 2 && transparency && transparency.length !== 6) {
    throw new BrowserPngError('png-chunk-order-invalid', 'Truecolor PNG tRNS must contain three sample values.');
  }
  if (colorType === 3 && transparency && (!transparency.length || !palette || transparency.length > palette.length / 3)) {
    throw new BrowserPngError('png-chunk-order-invalid', 'Indexed PNG tRNS length must fit its palette.');
  }
}

function expectedInflatedLength(parsed: ParsedPng): number {
  const bitsPerPixel = parsed.bitDepth * channelsForColorType(parsed.colorType);
  if (parsed.interlace === 0) return checkedScanlineLength(parsed.width, parsed.height, bitsPerPixel);
  const startsX = [0, 4, 0, 2, 0, 1, 0];
  const startsY = [0, 0, 4, 0, 2, 0, 1];
  const stepsX = [8, 8, 4, 4, 2, 2, 1];
  const stepsY = [8, 8, 8, 4, 4, 2, 2];
  let total = 0;
  for (let pass = 0; pass < 7; pass += 1) {
    const passWidth = passSize(parsed.width, startsX[pass]!, stepsX[pass]!);
    const passHeight = passSize(parsed.height, startsY[pass]!, stepsY[pass]!);
    if (passWidth && passHeight) total += checkedScanlineLength(passWidth, passHeight, bitsPerPixel);
  }
  if (!Number.isSafeInteger(total)) {
    throw new BrowserPngError('png-pixel-budget-exceeded', 'PNG decompressed byte count is unsafe.');
  }
  return total;
}

function checkedScanlineLength(width: number, height: number, bitsPerPixel: number): number {
  const rowBytes = Math.ceil(width * bitsPerPixel / 8);
  const length = height * (rowBytes + 1);
  if (!Number.isSafeInteger(length)) {
    throw new BrowserPngError('png-pixel-budget-exceeded', 'PNG decompressed byte count is unsafe.');
  }
  return length;
}

function checkedRgbaLength(width: number, height: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new BrowserPngError('png-header-invalid', 'PNG dimensions must be positive integers.');
  }
  const length = width * height * 4;
  if (!Number.isSafeInteger(length) || length > MAX_RGBA_BYTES) {
    throw new BrowserPngError('png-pixel-budget-exceeded', 'PNG exceeds the 16,000,000-pixel working image budget.');
  }
  return length;
}

function channelsForColorType(colorType: number): number {
  if (colorType === 0 || colorType === 3) return 1;
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  throw new BrowserPngError('png-header-invalid', `PNG color type ${colorType} is invalid.`);
}

function passSize(size: number, start: number, step: number): number {
  return size <= start ? 0 : Math.ceil((size - start) / step);
}

function unfilterScanline(filtered: Uint8Array, previous: Uint8Array, filter: number, bytesPerPixel: number): Uint8Array {
  if (filter > 4 || filtered.length !== previous.length) {
    throw new BrowserPngError('png-scanline-invalid', `PNG scanline filter ${filter} or row length is invalid.`);
  }
  const result = new Uint8Array(filtered.length);
  for (let index = 0; index < filtered.length; index += 1) {
    const left = index >= bytesPerPixel ? result[index - bytesPerPixel]! : 0;
    const up = previous[index]!;
    const upperLeft = index >= bytesPerPixel ? previous[index - bytesPerPixel]! : 0;
    const value = filtered[index]!;
    if (filter === 0) result[index] = value;
    else if (filter === 1) result[index] = (value + left) & 0xff;
    else if (filter === 2) result[index] = (value + up) & 0xff;
    else if (filter === 3) result[index] = (value + Math.floor((left + up) / 2)) & 0xff;
    else result[index] = (value + paeth(left, up, upperLeft)) & 0xff;
  }
  return result;
}

function paeth(left: number, up: number, upperLeft: number): number {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
  return upDistance <= upperLeftDistance ? up : upperLeft;
}

function inflateAndValidate(parsed: ParsedPng, destination?: Uint8Array): void {
  const expectedLength = expectedInflatedLength(parsed);
  if (destination && destination.length !== expectedLength) {
    throw new BrowserPngError('png-decoded-length-invalid', 'PNG decode destination length is invalid.');
  }
  const scanlines = new StreamingScanlineValidator(parsed, expectedLength, destination);
  let a = 1;
  let b = 0;
  const totalCompressedBytes = parsed.idat.reduce((total, part) => total + part.length, 0);
  if (totalCompressedBytes < 6) {
    throw new BrowserPngError('png-inflate-failed', 'PNG zlib stream is too short.');
  }
  const expectedAdler = readZlibTrailer(parsed.idat);

  const decoder = new Unzlib((chunk) => {
    scanlines.push(chunk);
    for (let offset = 0; offset < chunk.length; offset += 2_655) {
      const end = Math.min(offset + 2_655, chunk.length);
      for (let index = offset; index < end; index += 1) {
        a += chunk[index]!;
        b += a;
      }
      a %= 65_521;
      b %= 65_521;
    }
  });

  let remaining = totalCompressedBytes;
  try {
    for (const part of parsed.idat) {
      for (let offset = 0; offset < part.length; offset += COMPRESSED_STREAM_CHUNK_BYTES) {
        const chunk = part.subarray(offset, Math.min(offset + COMPRESSED_STREAM_CHUNK_BYTES, part.length));
        remaining -= chunk.length;
        decoder.push(chunk, remaining === 0);
      }
    }
  } catch (error) {
    if (error instanceof BrowserPngError) throw error;
    throw new BrowserPngError('png-inflate-failed', 'PNG IDAT data is not a valid zlib stream.', { cause: error });
  }
  scanlines.finish();
  const actualAdler = ((b << 16) | a) >>> 0;
  if (actualAdler !== expectedAdler) {
    throw new BrowserPngError('png-decoded-length-invalid', 'PNG decompressed data checksum is invalid.');
  }
}

class StreamingScanlineValidator {
  private readonly passes: Array<{ rowBytes: number; height: number }>;
  private readonly expectedLength: number;
  private readonly destination: Uint8Array | undefined;
  private passIndex = 0;
  private rowIndex = 0;
  private rowOffset = 0;
  private decodedLength = 0;

  constructor(parsed: ParsedPng, expectedLength: number, destination?: Uint8Array) {
    this.passes = scanlinePasses(parsed);
    this.expectedLength = expectedLength;
    this.destination = destination;
  }

  push(bytes: Uint8Array): void {
    if (this.decodedLength + bytes.length > this.expectedLength) {
      throw new BrowserPngError('png-decoded-length-invalid', 'PNG decompressed data is longer than its IHDR requires.');
    }
    if (this.destination) this.destination.set(bytes, this.decodedLength);
    for (const byte of bytes) {
      const pass = this.passes[this.passIndex];
      if (!pass) throw new BrowserPngError('png-decoded-length-invalid', 'PNG contains excess decompressed scanlines.');
      if (this.rowOffset === 0 && byte > 4) {
        throw new BrowserPngError('png-scanline-invalid', `PNG scanline filter ${byte} is invalid.`);
      }
      this.rowOffset += 1;
      if (this.rowOffset === pass.rowBytes + 1) {
        this.rowOffset = 0;
        this.rowIndex += 1;
        if (this.rowIndex === pass.height) {
          this.passIndex += 1;
          this.rowIndex = 0;
        }
      }
    }
    this.decodedLength += bytes.length;
  }

  finish(): void {
    if (this.decodedLength !== this.expectedLength || this.passIndex !== this.passes.length || this.rowOffset !== 0) {
      throw new BrowserPngError('png-decoded-length-invalid', 'PNG decompressed data is shorter than its IHDR requires.');
    }
  }
}

function scanlinePasses(parsed: ParsedPng): Array<{ rowBytes: number; height: number }> {
  const bitsPerPixel = parsed.bitDepth * channelsForColorType(parsed.colorType);
  if (parsed.interlace === 0) return [{ rowBytes: Math.ceil(parsed.width * bitsPerPixel / 8), height: parsed.height }];
  const startsX = [0, 4, 0, 2, 0, 1, 0];
  const startsY = [0, 0, 4, 0, 2, 0, 1];
  const stepsX = [8, 8, 4, 4, 2, 2, 1];
  const stepsY = [8, 8, 8, 4, 4, 2, 2];
  const passes: Array<{ rowBytes: number; height: number }> = [];
  for (let pass = 0; pass < 7; pass += 1) {
    const width = passSize(parsed.width, startsX[pass]!, stepsX[pass]!);
    const height = passSize(parsed.height, startsY[pass]!, stepsY[pass]!);
    if (width && height) passes.push({ rowBytes: Math.ceil(width * bitsPerPixel / 8), height });
  }
  return passes;
}

function readZlibTrailer(parts: readonly Uint8Array[]): number {
  const trailer = new Uint8Array(4);
  let writeOffset = trailer.length;
  for (let partIndex = parts.length - 1; partIndex >= 0 && writeOffset > 0; partIndex -= 1) {
    const part = parts[partIndex]!;
    for (let index = part.length - 1; index >= 0 && writeOffset > 0; index -= 1) trailer[--writeOffset] = part[index]!;
  }
  if (writeOffset !== 0) throw new BrowserPngError('png-inflate-failed', 'PNG zlib trailer is missing.');
  return readUint32(trailer, 0);
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(data.length + 12);
  writeUint32(chunk, 0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  writeUint32(chunk, data.length + 8, crc32Parts(typeBytes, data));
  return chunk;
}

function crc32Parts(...parts: Uint8Array[]): number {
  let crc = 0xffffffff;
  for (const bytes of parts) {
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  if (!Number.isSafeInteger(length)) throw new BrowserPngError('png-input-invalid', 'PNG byte length is unsafe.');
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function isCritical(typeBytes: Uint8Array): boolean {
  return ((typeBytes[0] ?? 0) & 0x20) === 0;
}

function hasPrefix(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);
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
