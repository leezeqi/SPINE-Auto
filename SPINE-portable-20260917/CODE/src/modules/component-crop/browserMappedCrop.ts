import type { CropResult, CutSnapshot, CutSource, PartOutput, Rect, SourceKey } from '../component-editor/cutSession';
import { sameSource } from '../component-editor/cutSession';
import { sha256Bytes } from '../contracts/canonical';
import { encodeBrowserRgbaPng } from '../image-processing/browserPngCodec';

const SHA256_PATTERN = /^sha256-[a-f0-9]{64}$/u;
const MAX_WORKING_PIXELS = 16_000_000;

export function validateCutSnapshot(snapshot: CutSnapshot): void {
  validateSourceKey(snapshot.source, 'snapshot source');
  if (!Number.isSafeInteger(snapshot.editRevision) || snapshot.editRevision < 0) {
    throw new Error('Cut snapshot editRevision must be a non-negative safe integer.');
  }
  const pixelCount = snapshot.source.width * snapshot.source.height;
  if (snapshot.mask.kind !== 'retention' || !sameSource(snapshot.mask.source, snapshot.source)) {
    throw new Error('Retention mask source does not match the cut snapshot source.');
  }
  if (!(snapshot.mask.data instanceof Uint8Array) || !(snapshot.mask.data.buffer instanceof ArrayBuffer)
    || snapshot.mask.data.length !== pixelCount) {
    throw new Error('Retention mask byte length does not match the source dimensions.');
  }
  if (snapshot.contentReview !== 'unreviewed' && snapshot.contentReview !== 'confirmed') {
    throw new Error('Cut snapshot contentReview is invalid.');
  }
  validateTask02TransformDefaults(snapshot);

  if (snapshot.mappedPart && !sameSource(snapshot.mappedPart.targetSource, snapshot.source)) {
    throw new Error('Mapped part target source does not match the cut snapshot source.');
  }

  if (snapshot.cropMode === 'rect') {
    if (snapshot.geometry !== null) throw new Error('Rectangle mode must not contain selection geometry.');
    validateCropRect(snapshot.cropRect, snapshot.source);
    return;
  }
  if (snapshot.cropMode !== 'selection') throw new Error('Cut snapshot cropMode is invalid.');
  if (!snapshot.geometry || snapshot.geometry.kind !== 'selection-geometry') {
    throw new Error('Selection mode requires independent selection geometry.');
  }
  if (!sameSource(snapshot.geometry.source, snapshot.source)) {
    throw new Error('Selection geometry source does not match the cut snapshot source.');
  }
  if (!(snapshot.geometry.data instanceof Uint8Array) || !(snapshot.geometry.data.buffer instanceof ArrayBuffer)
    || snapshot.geometry.data.length !== pixelCount) {
    throw new Error('Selection geometry byte length does not match the source dimensions.');
  }

  const geometryBounds = geometryBoundingBox(snapshot.geometry.data, snapshot.source.width, snapshot.mask.data);
  if (geometryBounds === null) {
    if (snapshot.cropRect !== null) throw new Error('Empty selection geometry must have a null cropRect.');
    return;
  }
  validateCropRect(snapshot.cropRect, snapshot.source);
  if (!sameRect(snapshot.cropRect, geometryBounds)) {
    throw new Error('Selection cropRect must equal the independent geometry bounding box.');
  }
}

export async function renderBrowserMappedCrop(source: CutSource, snapshot: CutSnapshot): Promise<CropResult> {
  validateCutSource(source);
  validateCutSnapshot(snapshot);
  if (!sameSource(source.key, snapshot.source)) throw new Error('Cut source does not match the snapshot source.');
  const expectedSourceHash = source.key.pixelHash;
  // SHA-256 captures its input in the same synchronous turn as validation and
  // pixel extraction, so a direct caller cannot change ordinary ArrayBuffers
  // during the first await.
  const actualSourceHashPromise = sha256Bytes(uint8View(source.rgba));

  if (snapshot.cropMode === 'selection' && snapshot.cropRect === null) {
    if (await actualSourceHashPromise !== expectedSourceHash) throw new Error('Cut source RGBA hash does not match its SourceKey.');
    return { kind: 'no-selection' };
  }
  const cropRect = snapshot.cropRect!;
  const rgba = cropPixels(source, snapshot, cropRect);
  const pngBytes = encodeBrowserRgbaPng({ width: cropRect.width, height: cropRect.height, rgba });
  const metadata = {
    source: { ...snapshot.source },
    editRevision: snapshot.editRevision,
    binding: structuredClone(snapshot.binding),
    cropRect: { ...cropRect },
    cropMode: snapshot.cropMode,
    mappedPart: structuredClone(snapshot.mappedPart),
    contentReview: snapshot.contentReview,
    padding: { ...snapshot.padding },
  } satisfies Pick<PartOutput, 'source' | 'editRevision' | 'binding' | 'cropRect' | 'cropMode' | 'mappedPart' | 'contentReview' | 'padding'>;
  const [actualSourceHash, outputPixelHash] = await Promise.all([
    actualSourceHashPromise,
    sha256Bytes(uint8View(rgba)),
  ]);
  if (actualSourceHash !== expectedSourceHash) throw new Error('Cut source RGBA hash does not match its SourceKey.');
  const output: PartOutput = {
    ...metadata,
    png: new Blob([ownedBuffer(pngBytes)], { type: 'image/png' }),
    width: cropRect.width,
    height: cropRect.height,
    sourceToOutputMatrix: { a: 1, b: 0, c: 0, d: 1, tx: -cropRect.x, ty: -cropRect.y },
    anchors: [],
    pixelHash: outputPixelHash,
  };
  return { kind: 'output', output };
}

function validateCutSource(source: CutSource): void {
  validateSourceKey(source.key, 'cut source');
  if (source.alphaMode !== 'straight') throw new Error('Cut source must use straight RGBA alpha.');
  if (!(source.rgba instanceof Uint8ClampedArray) || !(source.rgba.buffer instanceof ArrayBuffer)
    || source.rgba.length !== source.key.width * source.key.height * 4) {
    throw new Error('Cut source RGBA byte length does not match its SourceKey dimensions.');
  }
}

function validateSourceKey(source: SourceKey, label: string): void {
  if (!source || typeof source.imageId !== 'string' || source.imageId.length === 0) {
    throw new Error(`${label} imageId is invalid.`);
  }
  if (!SHA256_PATTERN.test(source.pixelHash)) throw new Error(`${label} pixelHash is invalid.`);
  if (!Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height) || source.width < 1 || source.height < 1) {
    throw new Error(`${label} dimensions are invalid.`);
  }
  const pixelCount = source.width * source.height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > MAX_WORKING_PIXELS) {
    throw new Error(`${label} exceeds the working pixel budget.`);
  }
}

function validateTask02TransformDefaults(snapshot: CutSnapshot): void {
  if (![0, 90, 180, 270].includes(snapshot.restoreRotation)) throw new Error('Cut snapshot restoreRotation is invalid.');
  const padding = snapshot.padding;
  if (!padding || ![padding.left, padding.top, padding.right, padding.bottom].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Cut snapshot padding must use non-negative safe integers.');
  }
  if (!Array.isArray(snapshot.anchors)) throw new Error('Cut snapshot anchors must be an array.');
  if (snapshot.restoreRotation !== 0 || padding.left !== 0 || padding.top !== 0 || padding.right !== 0 || padding.bottom !== 0 || snapshot.anchors.length !== 0) {
    throw new Error('Rotation, padding, and anchors are unsupported until TASK12.');
  }
}

function validateCropRect(rect: Rect | null, source: SourceKey): asserts rect is Rect {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger)
    || rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1
    || rect.x + rect.width > source.width || rect.y + rect.height > source.height) {
    throw new Error('Cut cropRect must be a non-empty integer rectangle inside the source image.');
  }
}

function geometryBoundingBox(geometry: Uint8Array, width: number, mask: Uint8Array): Rect | null {
  let minX = width;
  let minY = Math.floor(geometry.length / width);
  let maxX = -1;
  let maxY = -1;
  for (let index = 0; index < geometry.length; index += 1) {
    const value = geometry[index]!;
    if (value !== 0 && value !== 255) throw new Error('Selection geometry must contain only 0 or 255.');
    if (value === 0) {
      if (mask[index] !== 0) throw new Error('Retention mask must be zero outside selection geometry.');
      continue;
    }
    const x = index % width;
    const y = Math.floor(index / width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function sameRect(left: Rect, right: Rect): boolean {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

function cropPixels(source: CutSource, snapshot: CutSnapshot, rect: Rect): Uint8ClampedArray {
  const output = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let outputY = 0; outputY < rect.height; outputY += 1) {
    for (let outputX = 0; outputX < rect.width; outputX += 1) {
      const sourcePixel = (rect.y + outputY) * source.key.width + rect.x + outputX;
      const outputOffset = (outputY * rect.width + outputX) * 4;
      const sourceOffset = sourcePixel * 4;
      output[outputOffset] = source.rgba[sourceOffset]!;
      output[outputOffset + 1] = source.rgba[sourceOffset + 1]!;
      output[outputOffset + 2] = source.rgba[sourceOffset + 2]!;
      output[outputOffset + 3] = Math.round(source.rgba[sourceOffset + 3]! * snapshot.mask.data[sourcePixel]! / 255);
    }
  }
  return output;
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function uint8View(bytes: Uint8ClampedArray): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength);
}
