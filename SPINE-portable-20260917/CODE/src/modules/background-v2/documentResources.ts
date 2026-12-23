import type { SourceKey } from '../image-processing/workSource.ts';
import type { Raster } from '../cutout-processing/types.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { hashBytes } from './snapshots.ts';
import type { BlobRef, MaskRef, Scope, Snapshot } from './documentTypes.ts';
import * as v from './validationPrimitives.ts';
type Awaitable<T> = T | Promise<T>;
export interface DocumentResourceResolver {
    readBlob(blobId: string): Awaitable<Uint8Array | Uint8ClampedArray | undefined>;
    readPng(snapshotId: string): Awaitable<Uint8Array | undefined>;
    readSource(key: SourceKey): Awaitable<Raster | undefined>;
}
export interface ResolvedScope {
    snapshotId: string;
    coordinateFrameId: string;
    width: number;
    height: number;
    coverage: Uint8Array;
}
export const sourceKeyIdentity = (key: SourceKey) => JSON.stringify([key.kind ?? 'image', key.imageId, key.kind === 'working-version' ? key.documentId : null, key.kind === 'working-version' ? key.workingVersionId : null, key.pixelHash, key.width, key.height]);
function bytes(value: unknown, path: string): Uint8Array {
    if (!(value instanceof Uint8Array) && !(value instanceof Uint8ClampedArray))
        v.invalid('BG_BLOB_MISSING', path);
    if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer)
        v.invalid('BG_SHARED_BYTES_REJECTED', path);
    return new Uint8Array(value);
}
function equals(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray) { return a.length === b.length && a.every((value, i) => value === b[i]); }
export function validateSourceKey(value: unknown, path: string): asserts value is SourceKey {
    const item = v.object(value, path, ['imageId', 'pixelHash', 'width', 'height'], ['kind', 'documentId', 'workingVersionId']);
    v.text(item.imageId, path + '.imageId');
    v.hash(item.pixelHash, path + '.pixelHash');
    const w = v.integer(item.width, path + '.width', 1, 16000000), h = v.integer(item.height, path + '.height', 1, 16000000);
    if (w * h > 16000000)
        v.invalid('BG_PIXEL_BUDGET', path);
    if (item.kind === 'working-version') {
        v.text(item.documentId, path + '.documentId');
        v.text(item.workingVersionId, path + '.workingVersionId');
    }
    else {
        if (item.kind !== undefined && item.kind !== 'image')
            v.invalid('BG_SOURCE_KIND', path + '.kind');
        if ('documentId' in item || 'workingVersionId' in item)
            v.invalid('BG_SOURCE_KIND_FIELDS', path);
    }
}
export function validateBlobRef(value: unknown, path: string): asserts value is BlobRef {
    const ref = v.object(value, path, ['blobId', 'sha256', 'byteLength']);
    v.text(ref.blobId, path + '.blobId');
    v.hash(ref.sha256, path + '.sha256');
    v.integer(ref.byteLength, path + '.byteLength', 1, 64000000);
}
export function validateMaskRef(value: unknown, path: string): asserts value is MaskRef {
    const ref = v.object(value, path, ['blobId', 'sha256', 'byteLength', 'format', 'width', 'height', 'snapshotId']);
    v.text(ref.blobId, path + '.blobId');
    v.hash(ref.sha256, path + '.sha256');
    v.enumeration(ref.format, path + '.format', ['u8-coverage']);
    v.text(ref.snapshotId, path + '.snapshotId');
    const w = v.integer(ref.width, path + '.width', 1, 16000000), h = v.integer(ref.height, path + '.height', 1, 16000000);
    if (w * h > 16000000)
        v.invalid('BG_PIXEL_BUDGET', path);
    if (ref.byteLength !== w * h)
        v.invalid('BG_MASK_LENGTH', path + '.byteLength');
}
export function validateScopeShape(value: unknown, path: string): asserts value is Scope {
    if (!value || typeof value !== 'object')
        v.invalid('BG_SCOPE_INVALID', path);
    if ((value as {
        kind?: unknown;
    }).kind === 'whole-image') {
        const scope = v.object(value, path, ['kind', 'snapshotId']);
        v.text(scope.snapshotId, path + '.snapshotId');
    }
    else {
        const scope = v.object(value, path, ['kind', 'mask']);
        v.enumeration(scope.kind, path + '.kind', ['mask']);
        validateMaskRef(scope.mask, path + '.mask');
    }
}
/** Owns verified byte copies. Provider buffers cannot mutate accepted resources. */
export class DocumentResources {
    readonly #snapshots = new Map<string, Snapshot>();
    readonly #blobs = new Map<string, {
        hash: string;
        bytes: Uint8Array;
    }>();
    readonly #blobBindings = new Map<string, {
        hash: string;
        length: number;
    }>();
    readonly #blobReads = new Map<string, Promise<Uint8Array>>();
    readonly #sources = new Map<string, Raster>();
    readonly #verifiedSnapshots = new Set<string>();
    readonly #resolver: DocumentResourceResolver;
    constructor(snapshots: Snapshot[], resolver: DocumentResourceResolver) { this.#resolver = resolver; for (const snapshot of snapshots) {
        if (this.#snapshots.has(snapshot.snapshotId))
            v.invalid('BG_DUPLICATE_SNAPSHOT', 'snapshots');
        this.#snapshots.set(snapshot.snapshotId, structuredClone(snapshot));
    } }
    snapshot(id: string, path = 'snapshot'): Snapshot { const found = this.#snapshots.get(id); if (!found)
        v.invalid('BG_SNAPSHOT_MISSING', path); return structuredClone(found); }
    assertSameFrame(ids: string[], path: string): void {
        const items = ids.map(id => this.snapshot(id, path)), first = items[0];
        if (!first)
            return;
        for (const item of items)
            if (item.coordinateFrameId !== first.coordinateFrameId || item.width !== first.width || item.height !== first.height || sourceKeyIdentity(item.rootSourceKey) !== sourceKeyIdentity(first.rootSourceKey))
                v.invalid('BG_COORDINATE_OR_SOURCE_MISMATCH', path);
    }
    async blob(ref: BlobRef, path: string): Promise<Uint8Array> {
        ref = { blobId: ref.blobId, sha256: ref.sha256, byteLength: ref.byteLength };
        validateBlobRef(ref, path);
        const binding = this.#blobBindings.get(ref.blobId);
        if (binding && (binding.hash !== ref.sha256 || binding.length !== ref.byteLength))
            v.invalid('BG_BLOB_REFERENCE_CONFLICT', path);
        this.#blobBindings.set(ref.blobId, { hash: ref.sha256, length: ref.byteLength });
        const cached = this.#blobs.get(ref.blobId);
        if (cached) {
            if (cached.hash !== ref.sha256 || cached.bytes.length !== ref.byteLength)
                v.invalid('BG_BLOB_REFERENCE_CONFLICT', path);
            return cached.bytes.slice();
        }
        let pending = this.#blobReads.get(ref.blobId);
        if (!pending) {
            pending = (async () => {
                const data = bytes(await this.#resolver.readBlob(ref.blobId), path);
                if (data.byteLength !== ref.byteLength)
                    v.invalid('BG_BLOB_LENGTH', path);
                if (await hashBytes(data) !== ref.sha256)
                    v.invalid('BG_BLOB_HASH_MISMATCH', path);
                this.#blobs.set(ref.blobId, { hash: ref.sha256, bytes: data });
                return data;
            })();
            this.#blobReads.set(ref.blobId, pending);
        }
        try {
            return (await pending).slice();
        }
        finally {
            if (this.#blobReads.get(ref.blobId) === pending)
                this.#blobReads.delete(ref.blobId);
        }
    }
    async source(key: SourceKey, path: string): Promise<Raster> {
        key = structuredClone(key);
        validateSourceKey(key, path);
        const identity = sourceKeyIdentity(key), cached = this.#sources.get(identity);
        if (cached)
            return { width: cached.width, height: cached.height, rgba: cached.rgba.slice() };
        const source = await this.#resolver.readSource(structuredClone(key));
        if (!source)
            v.invalid('BG_SOURCE_MISSING', path);
        const width = source.width, height = source.height, data = bytes(source.rgba, path);
        if (width !== key.width || height !== key.height || data.length !== width * height * 4)
            v.invalid('BG_SOURCE_DIMENSIONS', path);
        if (await hashBytes(data) !== key.pixelHash)
            v.invalid('BG_SOURCE_HASH_MISMATCH', path);
        const raster = { width, height, rgba: new Uint8ClampedArray(data) };
        this.#sources.set(identity, raster);
        return { width, height, rgba: raster.rgba.slice() };
    }
    async verifySnapshot(id: string, path: string): Promise<void> {
        if (this.#verifiedSnapshots.has(id))
            return;
        const snapshot = this.snapshot(id, path);
        await this.source(snapshot.rootSourceKey, path + '.rootSourceKey');
        const rgba = await this.blob(snapshot.rgba, path + '.rgba');
        if (rgba.length !== snapshot.width * snapshot.height * 4)
            v.invalid('BG_SNAPSHOT_RGBA_LENGTH', path);
        const png = bytes(await this.#resolver.readPng(id), path + '.png');
        if (await hashBytes(png) !== snapshot.pngSha256)
            v.invalid('BG_SNAPSHOT_PNG_HASH', path);
        let decoded: Raster;
        try {
            decoded = decodeBrowserRgbaPng(png);
        }
        catch {
            v.invalid('BG_SNAPSHOT_PNG_INVALID', path);
        }
        if (decoded.width !== snapshot.width || decoded.height !== snapshot.height || !equals(decoded.rgba, rgba))
            v.invalid('BG_SNAPSHOT_PNG_PIXELS', path);
        this.#verifiedSnapshots.add(id);
    }
    async raster(id: string, path = 'snapshot'): Promise<Raster> { const s = this.snapshot(id, path); await this.verifySnapshot(id, path); const data = await this.blob(s.rgba, path + '.rgba'); return { width: s.width, height: s.height, rgba: new Uint8ClampedArray(data) }; }
    async mask(ref: MaskRef, path: string, frameSnapshotId?: string): Promise<Uint8Array> {
        ref = structuredClone(ref);
        validateMaskRef(ref, path);
        const owner = this.snapshot(ref.snapshotId, path + '.snapshotId');
        if (owner.width !== ref.width || owner.height !== ref.height)
            v.invalid('BG_MASK_DIMENSIONS', path);
        if (frameSnapshotId)
            this.assertSameFrame([ref.snapshotId, frameSnapshotId], path);
        return this.blob(ref, path);
    }
    async scope(scope: Scope, path: string, frameSnapshotId?: string): Promise<ResolvedScope> {
        scope = structuredClone(scope);
        validateScopeShape(scope, path);
        const id = scope.kind === 'whole-image' ? scope.snapshotId : scope.mask.snapshotId, s = this.snapshot(id, path);
        if (frameSnapshotId)
            this.assertSameFrame([id, frameSnapshotId], path);
        const coverage = scope.kind === 'mask' ? await this.mask(scope.mask, path + '.mask') : new Uint8Array(s.width * s.height).fill(255);
        return { snapshotId: id, coordinateFrameId: s.coordinateFrameId, width: s.width, height: s.height, coverage };
    }
    async intersectScopes(a: Scope, b: Scope, path = 'scope-intersection'): Promise<ResolvedScope> {
        a = structuredClone(a);
        b = structuredClone(b);
        const first = await this.scope(a, path + '.first'), second = await this.scope(b, path + '.second', first.snapshotId);
        return { ...first, coverage: Uint8Array.from(first.coverage, (v, i) => Math.min(v, second.coverage[i]!)) };
    }
}
