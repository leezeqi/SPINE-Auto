import { sha256Bytes } from '../contracts/canonical.ts';
import {
  BrowserPngError,
  decodeBrowserRgbaPng,
  encodeBrowserRgbaPng,
  inspectBrowserPng,
  validateBrowserPngData,
} from './browserPngCodec.ts';
import {
  MAX_WORKING_PIXELS,
  type ImageSize,
  type PreparedImageInput,
  type PreparedWorkingImage,
} from './workSource.ts';

const THUMBNAIL_MAX_EDGE = 256;
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export type BrowserImageInputErrorCode =
  | 'image-input-invalid'
  | 'image-empty'
  | 'image-format-unsupported'
  | 'image-mime-mismatch'
  | 'image-decode-failed'
  | 'image-dimensions-invalid'
  | 'image-copy-size-invalid'
  | 'image-copy-budget-exceeded'
  | 'image-canvas-unavailable'
  | 'image-pixels-unreadable'
  | 'image-thumbnail-failed';

export class BrowserImageInputError extends Error {
  readonly code: BrowserImageInputErrorCode;

  constructor(code: BrowserImageInputErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BrowserImageInputError';
    this.code = code;
  }
}

type DetectedImage = 'png' | 'jpeg' | 'webp';

interface BrowserPixels extends ImageSize {
  rgba: Uint8ClampedArray;
}

export async function prepareImageInput(
  blob: Blob,
  fileName: string,
  options: { copySize?: ImageSize } = {},
): Promise<PreparedImageInput> {
  if (!(blob instanceof Blob) || typeof fileName !== 'string' || !fileName.trim()) {
    throw new BrowserImageInputError('image-input-invalid', 'Image input requires a Blob and a non-empty file name.');
  }
  if (blob.size === 0) throw new BrowserImageInputError('image-empty', 'Image file is empty.');
  const copySize = options.copySize === undefined ? undefined : validateCopySize(options.copySize);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const detected = detectImage(bytes);
  const mime = canonicalMime(detected);
  validateDeclaredMime(blob.type, mime);
  const fileHash = await sha256Bytes(bytes);

  if (detected === 'png') {
    return preparePng(blob, fileName, bytes, mime, fileHash, copySize);
  }

  const bitmap = await decodeBitmap(blob);
  try {
    const originalSize = checkedSize(bitmap.width, bitmap.height);
    const original = { fileName, mime, originalBlob: blob, fileHash, originalSize };
    if (!copySize && pixelCount(originalSize) > MAX_WORKING_PIXELS) return { ...original, kind: 'needs-copy' };
    const target = copySize ?? originalSize;
    const pixels = bitmapPixels(bitmap, target);
    return { ...original, kind: 'ready', working: await makeWorking(pixels, copySize ? 'resized' : 'browser-decoded') };
  } finally {
    bitmap.close();
  }
}

async function preparePng(
  blob: Blob,
  fileName: string,
  bytes: Uint8Array,
  mime: string,
  fileHash: string,
  copySize: ImageSize | undefined,
): Promise<PreparedImageInput> {
  const inspection = inspectBrowserPng(bytes);
  const originalSize = checkedSize(inspection.width, inspection.height);
  const original = { fileName, mime, originalBlob: blob, fileHash, originalSize };
  if (pixelCount(originalSize) > MAX_WORKING_PIXELS) {
    validateBrowserPngData(bytes);
    if (!copySize) return { ...original, kind: 'needs-copy' };
  }

  if (pixelCount(originalSize) <= MAX_WORKING_PIXELS) {
    try {
      const strict = decodeBrowserRgbaPng(bytes);
      if (!copySize) return { ...original, kind: 'ready', working: await makeWorking(strict, 'strict-png') };
    } catch (error) {
      if (!(error instanceof BrowserPngError)
        || (error.code !== 'png-format-unsupported' && error.code !== 'png-normalization-required')) throw error;
    }
  }

  // Structure and CRC were checked before this explicit browser conversion.
  // For in-budget PNGs, the strict decoder also verified the zlib stream,
  // decoded byte count, checksum, and scanline filters before reaching here.
  const bitmap = await decodeBitmap(blob);
  try {
    const target = copySize ?? checkedSize(bitmap.width, bitmap.height);
    const pixels = bitmapPixels(bitmap, target);
    return { ...original, kind: 'ready', working: await makeWorking(pixels, copySize ? 'resized' : 'browser-decoded') };
  } finally {
    bitmap.close();
  }
}

async function makeWorking(
  pixels: BrowserPixels,
  conversion: 'strict-png' | 'browser-decoded' | 'resized',
): Promise<PreparedWorkingImage> {
  const pngBytes = encodeBrowserRgbaPng(pixels);
  const png = new Blob([ownedBuffer(pngBytes)], { type: 'image/png' });
  const pixelBytes = new Uint8Array(pixels.rgba.buffer, pixels.rgba.byteOffset, pixels.rgba.byteLength);
  const [pixelHash, thumbnail] = await Promise.all([
    sha256Bytes(pixelBytes),
    createImageThumbnail(png, pixels),
  ]);
  return {
    png,
    pixelHash,
    thumbnail,
    width: pixels.width,
    height: pixels.height,
    conversion,
    normalization: conversion === 'strict-png'
      ? { orientation: 'unchanged', colorSpace: 'unchanged' }
      : { orientation: 'from-image', colorSpace: 'browser-default' },
  };
}

async function decodeBitmap(blob: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== 'function') {
    throw new BrowserImageInputError('image-canvas-unavailable', 'This browser cannot decode image files.');
  }
  try {
    return await createImageBitmap(blob, {
      imageOrientation: 'from-image',
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'default',
    });
  } catch (error) {
    throw new BrowserImageInputError('image-decode-failed', 'Image bytes could not be decoded by the browser.', { cause: error });
  }
}

function bitmapPixels(bitmap: ImageBitmap, target: ImageSize): BrowserPixels {
  const canvas = createCanvas(target.width, target.height);
  const context = canvas.getContext('2d', { alpha: true, willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!context) throw new BrowserImageInputError('image-canvas-unavailable', 'A 2D canvas context is unavailable.');
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(bitmap, 0, 0, target.width, target.height);
  try {
    const imageData = context.getImageData(0, 0, target.width, target.height);
    return { width: target.width, height: target.height, rgba: new Uint8ClampedArray(imageData.data) };
  } catch (error) {
    throw new BrowserImageInputError('image-pixels-unreadable', 'Decoded image pixels cannot be read.', { cause: error });
  }
}

export async function createImageThumbnail(png: Blob, source: ImageSize): Promise<Blob> {
  const scale = Math.min(1, THUMBNAIL_MAX_EDGE / Math.max(source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const bitmap = await decodeBitmap(png);
  try {
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d', { alpha: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw new BrowserImageInputError('image-canvas-unavailable', 'A 2D canvas context is unavailable.');
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const thumbnail = await canvasToPng(canvas);
    if (!thumbnail.size) throw new BrowserImageInputError('image-thumbnail-failed', 'Thumbnail encoding returned an empty file.');
    return thumbnail;
  } finally {
    bitmap.close();
  }
}

function createCanvas(width: number, height: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new BrowserImageInputError('image-canvas-unavailable', 'Canvas is unavailable in this browser context.');
}

async function canvasToPng(canvas: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  if ('convertToBlob' in canvas) {
    try {
      return await canvas.convertToBlob({ type: 'image/png' });
    } catch (error) {
      throw new BrowserImageInputError('image-thumbnail-failed', 'Thumbnail encoding failed.', { cause: error });
    }
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new BrowserImageInputError('image-thumbnail-failed', 'Thumbnail encoding failed.'));
    }, 'image/png');
  });
}

function detectImage(bytes: Uint8Array): DetectedImage {
  if (hasPrefix(bytes, PNG_SIGNATURE)) return 'png';
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) return 'jpeg';
  if (bytes.length >= 12 && ascii(bytes.subarray(0, 4)) === 'RIFF' && ascii(bytes.subarray(8, 12)) === 'WEBP') {
    const declaredLength = readUint32LittleEndian(bytes, 4) + 8;
    if (declaredLength === bytes.length) return 'webp';
    throw new BrowserImageInputError('image-decode-failed', 'WebP RIFF length does not match the file length.');
  }
  throw new BrowserImageInputError('image-format-unsupported', 'Only PNG, JPEG, and WebP image files are supported.');
}

function validateDeclaredMime(declared: string, detected: string): void {
  const normalized = declared.trim().toLowerCase() === 'image/jpg' ? 'image/jpeg' : declared.trim().toLowerCase();
  if (normalized && normalized !== 'application/octet-stream' && normalized !== detected) {
    throw new BrowserImageInputError('image-mime-mismatch', `Declared MIME ${declared} does not match detected ${detected}.`);
  }
}

function canonicalMime(format: DetectedImage): string {
  if (format === 'png') return 'image/png';
  return format === 'jpeg' ? 'image/jpeg' : 'image/webp';
}

function validateCopySize(size: ImageSize): ImageSize {
  const checked = checkedSize(size.width, size.height, 'image-copy-size-invalid');
  if (pixelCount(checked) > MAX_WORKING_PIXELS) {
    throw new BrowserImageInputError('image-copy-budget-exceeded', 'Working copy must contain at most 16,000,000 pixels.');
  }
  return checked;
}

function checkedSize(
  width: number,
  height: number,
  code: BrowserImageInputErrorCode = 'image-dimensions-invalid',
): ImageSize {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new BrowserImageInputError(code, 'Image width and height must be positive safe integers.');
  }
  return { width, height };
}

function pixelCount(size: ImageSize): number {
  const count = size.width * size.height;
  if (!Number.isSafeInteger(count)) throw new BrowserImageInputError('image-dimensions-invalid', 'Image pixel count is unsafe.');
  return count;
}

function hasPrefix(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((value, index) => bytes[index] === value);
}

function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

function readUint32LittleEndian(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0)
    + ((bytes[offset + 1] ?? 0) << 8)
    + ((bytes[offset + 2] ?? 0) << 16)
    + (((bytes[offset + 3] ?? 0) << 24) >>> 0)) >>> 0;
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}
