import type { SourceKey } from '../image-processing/workSource.ts';
import { MAX_WORKING_PIXELS } from '../image-processing/workSource.ts';
import type { Raster, RGB } from '../cutout-processing/types.ts';
import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';

export type Sha256 = `sha256-${string}`;
export type AlphaSemantics = 'authored' | 'composited-on-known-background' | 'unknown';
export type RgbSemantics = 'foreground' | 'composited-known-background' | 'unknown';

export interface SnapshotBlobRef {
  readonly blobId: string;
  readonly sha256: Sha256;
  readonly byteLength: number;
}

export interface SnapshotMaskRef extends SnapshotBlobRef {
  readonly format: 'u8-coverage';
  readonly width: number;
  readonly height: number;
  readonly snapshotId: string;
}

export type SnapshotScope =
  | { readonly kind: 'whole-image'; readonly snapshotId: string }
  | { readonly kind: 'mask'; readonly mask: SnapshotMaskRef };

interface RecoveryRecordCommon {
  readonly recordId: string;
  readonly operatorVersion: string;
  readonly scope: SnapshotScope;
  readonly scopeHash: string;
  readonly inputSnapshotId: string;
  readonly outputSnapshotId: string;
  readonly inputHash: string;
  readonly outputHash: string;
}

export type RecoveryRecord = RecoveryRecordCommon & (
  | {
    readonly method: 'known-background-unmix';
    readonly backgroundRgb: RGB;
    readonly alphaSnapshotId: string;
    readonly colorSpace: 'linear-srgb' | 'srgb-legacy';
  }
  | { readonly method: 'foreground-estimation' | 'model-rgba' }
);

export interface SnapshotSemantics {
  readonly alphaSemantics: AlphaSemantics;
  readonly rgbSemantics: RgbSemantics;
}

export interface SnapshotMeta {
  readonly snapshotId: string;
  readonly coordinateFrameId: string;
  readonly rootSourceKey: Readonly<SourceKey>;
  readonly rgba: SnapshotBlobRef;
  readonly pngSha256: Sha256;
  readonly width: number;
  readonly height: number;
  readonly pixelFormat: 'straight-alpha-rgba8';
  readonly alphaSemantics: AlphaSemantics;
  readonly rgbSemantics: RgbSemantics;
  readonly recoveryRecords: readonly RecoveryRecord[];
}

export interface CreateSourceSnapshotInput {
  readonly snapshotId: string;
  readonly coordinateFrameId: string;
  readonly rootSourceKey: SourceKey;
  readonly raster: Raster;
  readonly pngBytes?: Uint8Array;
  readonly semantics: SnapshotSemantics;
  readonly recoveryRecords?: readonly RecoveryRecord[];
}

export interface CreateModelBaseSnapshotInput {
  readonly snapshotId: string;
  readonly parentSnapshotId: string;
  readonly coordinateFrameId: string;
  readonly raster: Raster;
  readonly expectedRgbaSha256: string;
  readonly pngBytes?: Uint8Array;
  readonly semantics: SnapshotSemantics;
  readonly recoveryRecords?: readonly RecoveryRecord[];
}

export type SnapshotErrorCode =
  | 'SNAPSHOT_ID_INVALID'
  | 'SNAPSHOT_DUPLICATE_ID'
  | 'SNAPSHOT_NOT_FOUND'
  | 'SNAPSHOT_PARENT_NOT_FOUND'
  | 'SNAPSHOT_COORDINATE_FRAME_INVALID'
  | 'SNAPSHOT_COORDINATE_FRAME_MISMATCH'
  | 'SNAPSHOT_DIMENSIONS_INVALID'
  | 'SNAPSHOT_DIMENSIONS_MISMATCH'
  | 'SNAPSHOT_PIXEL_BUDGET_EXCEEDED'
  | 'SNAPSHOT_RGBA_INVALID'
  | 'SNAPSHOT_RGBA_LENGTH_MISMATCH'
  | 'SNAPSHOT_HASH_INVALID'
  | 'SNAPSHOT_RGBA_HASH_MISMATCH'
  | 'SNAPSHOT_PNG_INVALID'
  | 'SNAPSHOT_PNG_DIMENSIONS_MISMATCH'
  | 'SNAPSHOT_PNG_RGBA_MISMATCH'
  | 'SNAPSHOT_ROOT_SOURCE_INVALID'
  | 'SNAPSHOT_SEMANTICS_INVALID'
  | 'SNAPSHOT_RECOVERY_RECORDS_INVALID';

export class SnapshotError extends Error {
  readonly code: SnapshotErrorCode;

  constructor(code: SnapshotErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SnapshotError';
    this.code = code;
  }
}

interface StoredSnapshot {
  readonly meta: SnapshotMeta;
  readonly rgba: Uint8ClampedArray;
  readonly png: Uint8Array;
}

interface FrozenRasterInput {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

const HASH_PATTERN = /^sha256-[a-f0-9]{64}$/u;
const ALPHA_SEMANTICS = new Set<AlphaSemantics>(['authored', 'composited-on-known-background', 'unknown']);
const RGB_SEMANTICS = new Set<RgbSemantics>(['foreground', 'composited-known-background', 'unknown']);

export class SnapshotStore {
  readonly #snapshots = new Map<string, StoredSnapshot>();

  async createSource(input: CreateSourceSnapshotInput): Promise<SnapshotMeta> {
    const snapshotId = validId(input?.snapshotId);
    this.#ensureUnused(snapshotId);
    const coordinateFrameId = validCoordinateFrameId(input.coordinateFrameId);
    const raster = freezeRasterInput(input.raster);
    const rootSourceKey = cloneAndValidateRootSourceKey(input.rootSourceKey);
    const semantics = cloneAndValidateSemantics(input.semantics);
    const recoveryRecords = cloneRecoveryRecords(input.recoveryRecords);
    const png = freezeAndValidatePng(input.pngBytes, raster);

    if (rootSourceKey.width !== raster.width || rootSourceKey.height !== raster.height) {
      fail('SNAPSHOT_DIMENSIONS_MISMATCH', 'The source key dimensions do not match the frozen RGBA raster.');
    }

    const [rgbaSha256, pngSha256] = await Promise.all([
      digestOwnedBytes(raster.rgba),
      digestOwnedBytes(png),
    ]);
    if (rootSourceKey.pixelHash !== rgbaSha256) {
      fail('SNAPSHOT_RGBA_HASH_MISMATCH', 'The frozen source RGBA does not match rootSourceKey.pixelHash.');
    }

    return this.#commit({
      snapshotId,
      coordinateFrameId,
      rootSourceKey,
      raster,
      png,
      rgbaSha256,
      pngSha256,
      semantics,
      recoveryRecords,
    });
  }

  async createModelBase(input: CreateModelBaseSnapshotInput): Promise<SnapshotMeta> {
    const snapshotId = validId(input?.snapshotId);
    this.#ensureUnused(snapshotId);
    const parentSnapshotId = validId(input.parentSnapshotId);
    const parent = this.#snapshots.get(parentSnapshotId);
    if (!parent) fail('SNAPSHOT_PARENT_NOT_FOUND', `Parent snapshot ${parentSnapshotId} does not exist.`);

    const coordinateFrameId = validCoordinateFrameId(input.coordinateFrameId);
    if (coordinateFrameId !== parent.meta.coordinateFrameId) {
      fail('SNAPSHOT_COORDINATE_FRAME_MISMATCH', 'A model base cannot change coordinate frame without an explicit mapping.');
    }
    const raster = freezeRasterInput(input.raster);
    if (raster.width !== parent.meta.width || raster.height !== parent.meta.height) {
      fail('SNAPSHOT_DIMENSIONS_MISMATCH', 'A model base cannot resize its parent without an explicit coordinate mapping.');
    }
    const expectedRgbaSha256 = validHash(input.expectedRgbaSha256);
    const semantics = cloneAndValidateSemantics(input.semantics);
    const recoveryRecords = cloneRecoveryRecords(input.recoveryRecords);
    const png = freezeAndValidatePng(input.pngBytes, raster);
    const rootSourceKey = cloneAndValidateRootSourceKey(parent.meta.rootSourceKey as SourceKey);

    const [rgbaSha256, pngSha256] = await Promise.all([
      digestOwnedBytes(raster.rgba),
      digestOwnedBytes(png),
    ]);
    if (rgbaSha256 !== expectedRgbaSha256) {
      fail('SNAPSHOT_RGBA_HASH_MISMATCH', 'The frozen model-base RGBA does not match expectedRgbaSha256.');
    }

    return this.#commit({
      snapshotId,
      coordinateFrameId,
      rootSourceKey,
      raster,
      png,
      rgbaSha256,
      pngSha256,
      semantics,
      recoveryRecords,
    });
  }

  getMeta(snapshotId: string): SnapshotMeta {
    return cloneMeta(this.#required(snapshotId).meta);
  }

  readRaster(snapshotId: string): Raster {
    const stored = this.#required(snapshotId);
    return { width: stored.meta.width, height: stored.meta.height, rgba: new Uint8ClampedArray(stored.rgba) };
  }

  readPng(snapshotId: string): Uint8Array {
    return new Uint8Array(this.#required(snapshotId).png);
  }

  has(snapshotId: string): boolean {
    return typeof snapshotId === 'string' && this.#snapshots.has(snapshotId);
  }

  #required(snapshotId: string): StoredSnapshot {
    const validSnapshotId = validId(snapshotId);
    const stored = this.#snapshots.get(validSnapshotId);
    if (!stored) fail('SNAPSHOT_NOT_FOUND', `Snapshot ${validSnapshotId} does not exist.`);
    return stored;
  }

  #ensureUnused(snapshotId: string): void {
    if (this.#snapshots.has(snapshotId)) fail('SNAPSHOT_DUPLICATE_ID', `Snapshot ${snapshotId} already exists.`);
  }

  #commit(input: {
    snapshotId: string;
    coordinateFrameId: string;
    rootSourceKey: SourceKey;
    raster: FrozenRasterInput;
    png: Uint8Array;
    rgbaSha256: Sha256;
    pngSha256: Sha256;
    semantics: SnapshotSemantics;
    recoveryRecords: readonly RecoveryRecord[];
  }): SnapshotMeta {
    // A second check closes the race between asynchronous hashing and commit.
    this.#ensureUnused(input.snapshotId);
    const meta = freezeMeta({
      snapshotId: input.snapshotId,
      coordinateFrameId: input.coordinateFrameId,
      rootSourceKey: input.rootSourceKey,
      rgba: {
        blobId: `memory:snapshot:${input.snapshotId}:rgba`,
        sha256: input.rgbaSha256,
        byteLength: input.raster.rgba.byteLength,
      },
      pngSha256: input.pngSha256,
      width: input.raster.width,
      height: input.raster.height,
      pixelFormat: 'straight-alpha-rgba8',
      alphaSemantics: input.semantics.alphaSemantics,
      rgbSemantics: input.semantics.rgbSemantics,
      recoveryRecords: input.recoveryRecords,
    });
    this.#snapshots.set(input.snapshotId, { meta, rgba: input.raster.rgba, png: input.png });
    return cloneMeta(meta);
  }
}

export async function hashBytes(bytes: Uint8Array | Uint8ClampedArray): Promise<Sha256> {
  return digestOwnedBytes(copyByteView(bytes, 'SNAPSHOT_RGBA_INVALID'));
}

export async function hashRgba(raster: Raster): Promise<Sha256> {
  return digestOwnedBytes(freezeRasterInput(raster).rgba);
}

function freezeRasterInput(raster: Raster): FrozenRasterInput {
  if (!raster || typeof raster !== 'object') fail('SNAPSHOT_RGBA_INVALID', 'Raster input is required.');
  const width = raster.width;
  const height = raster.height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    fail('SNAPSHOT_DIMENSIONS_INVALID', 'Snapshot dimensions must be positive safe integers.');
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels)) fail('SNAPSHOT_DIMENSIONS_INVALID', 'Snapshot dimensions are unsafe.');
  if (pixels > MAX_WORKING_PIXELS) {
    fail('SNAPSHOT_PIXEL_BUDGET_EXCEEDED', `Snapshot exceeds the ${MAX_WORKING_PIXELS}-pixel limit.`);
  }
  const rgba = copyByteView(raster.rgba, 'SNAPSHOT_RGBA_INVALID', true);
  if (rgba.byteLength !== pixels * 4) {
    fail('SNAPSHOT_RGBA_LENGTH_MISMATCH', 'RGBA byte length does not match snapshot dimensions.');
  }
  return { width, height, rgba: new Uint8ClampedArray(rgba) };
}

function freezeAndValidatePng(pngBytes: Uint8Array | undefined, raster: FrozenRasterInput): Uint8Array {
  if (pngBytes === undefined) return encodeBrowserRgbaPng(raster);
  const png = copyByteView(pngBytes, 'SNAPSHOT_PNG_INVALID');
  let decoded: Raster;
  try {
    decoded = decodeBrowserRgbaPng(png);
  } catch (cause) {
    throw new SnapshotError('SNAPSHOT_PNG_INVALID', 'PNG bytes are invalid or require normalization before snapshot creation.', { cause });
  }
  if (decoded.width !== raster.width || decoded.height !== raster.height) {
    fail('SNAPSHOT_PNG_DIMENSIONS_MISMATCH', 'PNG dimensions do not match the frozen RGBA raster.');
  }
  if (!equalBytes(decoded.rgba, raster.rgba)) {
    fail('SNAPSHOT_PNG_RGBA_MISMATCH', 'PNG decoded pixels do not match the frozen RGBA raster.');
  }
  return png;
}

function cloneAndValidateRootSourceKey(source: SourceKey): SourceKey {
  if (!source || typeof source !== 'object'
    || !nonEmpty(source.imageId)
    || typeof source.pixelHash !== 'string' || !HASH_PATTERN.test(source.pixelHash)
    || !Number.isSafeInteger(source.width) || source.width < 1
    || !Number.isSafeInteger(source.height) || source.height < 1) {
    fail('SNAPSHOT_ROOT_SOURCE_INVALID', 'rootSourceKey has an invalid pixel identity.');
  }
  if (source.width * source.height > MAX_WORKING_PIXELS) {
    fail('SNAPSHOT_PIXEL_BUDGET_EXCEEDED', `rootSourceKey exceeds the ${MAX_WORKING_PIXELS}-pixel limit.`);
  }
  if (source.kind === 'working-version') {
    if (!nonEmpty(source.documentId) || !nonEmpty(source.workingVersionId)) {
      fail('SNAPSHOT_ROOT_SOURCE_INVALID', 'A working-version source must retain its document and working-version identity.');
    }
    return {
      kind: 'working-version',
      imageId: source.imageId,
      documentId: source.documentId,
      workingVersionId: source.workingVersionId,
      pixelHash: source.pixelHash,
      width: source.width,
      height: source.height,
    };
  }
  if (source.kind !== undefined && source.kind !== 'image') {
    fail('SNAPSHOT_ROOT_SOURCE_INVALID', 'rootSourceKey kind is invalid.');
  }
  return source.kind === 'image'
    ? { kind: 'image', imageId: source.imageId, pixelHash: source.pixelHash, width: source.width, height: source.height }
    : { imageId: source.imageId, pixelHash: source.pixelHash, width: source.width, height: source.height };
}

function cloneAndValidateSemantics(semantics: SnapshotSemantics): SnapshotSemantics {
  if (!semantics || typeof semantics !== 'object'
    || !ALPHA_SEMANTICS.has(semantics.alphaSemantics)
    || !RGB_SEMANTICS.has(semantics.rgbSemantics)) {
    fail('SNAPSHOT_SEMANTICS_INVALID', 'Snapshot alpha/RGB semantics are invalid.');
  }
  return { alphaSemantics: semantics.alphaSemantics, rgbSemantics: semantics.rgbSemantics };
}

function cloneRecoveryRecords(records: readonly RecoveryRecord[] | undefined): readonly RecoveryRecord[] {
  if (records === undefined) return Object.freeze([]) as readonly RecoveryRecord[];
  if (!Array.isArray(records)) fail('SNAPSHOT_RECOVERY_RECORDS_INVALID', 'recoveryRecords must be an array.');
  try {
    return deepFreeze(structuredClone(records)) as readonly RecoveryRecord[];
  } catch (cause) {
    throw new SnapshotError('SNAPSHOT_RECOVERY_RECORDS_INVALID', 'recoveryRecords must be structured-cloneable typed records.', { cause });
  }
}

function freezeMeta(meta: SnapshotMeta): SnapshotMeta {
  return deepFreeze({
    ...meta,
    rootSourceKey: cloneAndValidateRootSourceKey(meta.rootSourceKey as SourceKey),
    rgba: { ...meta.rgba },
    recoveryRecords: structuredClone(meta.recoveryRecords),
  }) as SnapshotMeta;
}

function cloneMeta(meta: SnapshotMeta): SnapshotMeta {
  return freezeMeta(meta);
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (!value || typeof value !== 'object' || seen.has(value as object)) return value;
  seen.add(value as object);
  for (const key of Reflect.ownKeys(value as object)) {
    deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function copyByteView(
  value: Uint8Array | Uint8ClampedArray,
  code: 'SNAPSHOT_RGBA_INVALID' | 'SNAPSHOT_PNG_INVALID',
  clamped: true,
): Uint8ClampedArray;
function copyByteView(
  value: Uint8Array | Uint8ClampedArray,
  code: 'SNAPSHOT_RGBA_INVALID' | 'SNAPSHOT_PNG_INVALID',
  clamped?: false,
): Uint8Array;
function copyByteView(
  value: Uint8Array | Uint8ClampedArray,
  code: 'SNAPSHOT_RGBA_INVALID' | 'SNAPSHOT_PNG_INVALID',
  clamped = false,
): Uint8Array | Uint8ClampedArray {
  if (!(value instanceof Uint8Array) && !(value instanceof Uint8ClampedArray)) {
    fail(code, 'Byte input must be a Uint8Array or Uint8ClampedArray.');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    fail(code, 'SharedArrayBuffer input is not accepted because it can change during snapshot creation.');
  }
  return clamped ? new Uint8ClampedArray(value) : new Uint8Array(value);
}

async function digestOwnedBytes(bytes: Uint8Array | Uint8ClampedArray): Promise<Sha256> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return `sha256-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

function validId(value: string): string {
  if (!nonEmpty(value)) fail('SNAPSHOT_ID_INVALID', 'Snapshot IDs must be non-empty strings.');
  return value;
}

function validCoordinateFrameId(value: string): string {
  if (!nonEmpty(value)) fail('SNAPSHOT_COORDINATE_FRAME_INVALID', 'coordinateFrameId must be a non-empty string.');
  return value;
}

function validHash(value: string): Sha256 {
  if (typeof value !== 'string' || !HASH_PATTERN.test(value)) {
    fail('SNAPSHOT_HASH_INVALID', 'Hash must use the sha256- prefix and 64 lowercase hexadecimal characters.');
  }
  return value as Sha256;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function equalBytes(left: Uint8Array | Uint8ClampedArray, right: Uint8Array | Uint8ClampedArray): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function fail(code: SnapshotErrorCode, message: string): never {
  throw new SnapshotError(code, message);
}
