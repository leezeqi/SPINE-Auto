import type { SourceKey } from '../image-processing/workSource.ts'
import type { Raster } from '../cutout-processing/types.ts'
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts'
import type { BackgroundDocumentV2, BlobRef, MaskRef, Snapshot } from './documentTypes.ts'
import type { ValidatedBackgroundDocument } from './documentValidation.ts'
import {
  sourceKeyIdentity,
  validateBlobRef,
  validateMaskRef,
  validateScopeShape,
  validateSourceKey,
  type DocumentResourceResolver,
} from './documentResources.ts'
import { hashBytes } from './snapshots.ts'
import * as v from './validationPrimitives.ts'
import {durableBlobIdentity,readVerifiedDurableResources,type DurableResourceToken,type DurableResourceIdentities} from './durableResources.ts'

export type HistoryResourceBundle = {
  blobs: Array<{ ref: BlobRef; bytes: Uint8Array }>
  pngs: Array<{ snapshotId: string; bytes: Uint8Array }>
  sources: Array<{ key: SourceKey; raster: Raster }>
}

export type HistoryResourceRefs = {
  blobs: BlobRef[]
  pngSnapshotIds: string[]
  sources: SourceKey[]
}

export type HistoryResourceStats = {
  blobs: number
  pngs: number
  sources: number
  pixelBytes: number
}

type StoredBlob = { ref: BlobRef; bytes: Uint8Array }
type StoredPng = {
  snapshotId: string
  bytes: Uint8Array
  sha256: string
  width: number
  height: number
  rgbaSha256: string
}
type StoredSource = { key: SourceKey; raster: Raster }
type NormalizedBundle = {
  blobs: Map<string, StoredBlob>
  pngs: Map<string, StoredPng>
  sources: Map<string, StoredSource>
}
type CapturedBundle = {
  blobs: StoredBlob[]
  pngs: Array<{ snapshotId: string; bytes: Uint8Array }>
  sources: StoredSource[]
}

const DOCUMENT_KEYS = [
  'schemaVersion', 'planVersion', 'documentId', 'revision', 'sourceSnapshotId', 'baseSnapshotId',
  'snapshots', 'matteBindings', 'cleanup', 'enhancements', 'models', 'professional', 'repairs', 'result', 'view',
] as const
const SNAPSHOT_KEYS = [
  'snapshotId', 'coordinateFrameId', 'rootSourceKey', 'rgba', 'pngSha256', 'width', 'height',
  'pixelFormat', 'alphaSemantics', 'rgbSemantics', 'recoveryRecords',
] as const
const PROFESSIONAL_KEYS = ['active', 'config'] as const
const PROFESSIONAL_CONFIG_KEYS = [
  'algorithmVersion', 'recipe', 'secondSourceKey', 'roi', 'keep', 'remove',
  'legacyStages', 'legacyModels', 'legacyManual',
] as const
const PROFESSIONAL_CONFIG_OPTIONAL = ['execution', 'legacyEdgeBackgroundColor'] as const
const RESULT_KEYS = ['rgba', 'width', 'height', 'inputKey', 'generation', 'sourceSnapshotId', 'baseSnapshotId'] as const
const MAX_PIXELS = 16_000_000
const DEFAULT_BUDGET_BYTES = 32 * 1024 * 1024

function ownedBytes(value: unknown, path: string, allowClamped: boolean): Uint8Array {
  if (!(value instanceof Uint8Array) && !(allowClamped && value instanceof Uint8ClampedArray)) {
    v.invalid('BG_HISTORY_BYTES_INVALID', path)
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', path)
  }
  return new Uint8Array(value)
}

function equalBytes(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false
  return true
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
}

function sourceStableIdentity(key: SourceKey): string {
  return JSON.stringify([
    key.kind ?? 'image',
    key.imageId,
    key.kind === 'working-version' ? key.documentId : null,
    key.kind === 'working-version' ? key.workingVersionId : null,
  ])
}

function checkedRaster(value: unknown, key: SourceKey, path: string): Raster {
  const item = v.object(value, path, ['width', 'height', 'rgba'])
  const width = v.integer(item.width, `${path}.width`, 1, MAX_PIXELS)
  const height = v.integer(item.height, `${path}.height`, 1, MAX_PIXELS)
  if (width * height > MAX_PIXELS) v.invalid('BG_PIXEL_BUDGET', path)
  if (width !== key.width || height !== key.height) v.invalid('BG_SOURCE_DIMENSIONS', path)
  if (!(item.rgba instanceof Uint8ClampedArray)) v.invalid('BG_HISTORY_RGBA_INVALID', `${path}.rgba`)
  if (typeof SharedArrayBuffer !== 'undefined' && item.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', `${path}.rgba`)
  }
  if (item.rgba.byteLength !== width * height * 4) v.invalid('BG_SOURCE_DIMENSIONS', path)
  return { width, height, rgba: new Uint8ClampedArray(item.rgba) }
}

function addBlobRef(target: Map<string, BlobRef>, ref: BlobRef, path: string): void {
  // MaskRef is a strict superset of BlobRef. Validate it at the discovery site,
  // then register only the three underlying blob-identity fields here.
  const projected = { blobId: ref.blobId, sha256: ref.sha256, byteLength: ref.byteLength }
  validateBlobRef(projected, path)
  const previous = target.get(projected.blobId)
  if (previous && (previous.sha256 !== projected.sha256 || previous.byteLength !== projected.byteLength)) {
    v.invalid('BG_BLOB_REFERENCE_CONFLICT', path)
  }
  if (!previous) target.set(projected.blobId, projected)
}

function normalizedBlobRef(value: unknown, path: string): BlobRef {
  if (value && typeof value === 'object' && 'format' in value) validateMaskRef(value, path)
  else validateBlobRef(value, path)
  const ref = value as BlobRef
  return { blobId: ref.blobId, sha256: ref.sha256, byteLength: ref.byteLength }
}

function addSourceKey(
  byIdentity: Map<string, SourceKey>,
  byStableIdentity: Map<string, SourceKey>,
  value: SourceKey,
  path: string,
): void {
  const key = structuredClone(value)
  validateSourceKey(key, path)
  const stable = sourceStableIdentity(key), previous = byStableIdentity.get(stable)
  if (previous && sourceKeyIdentity(previous) !== sourceKeyIdentity(key)) {
    v.invalid('BG_HISTORY_SOURCE_CONFLICT', path)
  }
  byStableIdentity.set(stable, key)
  byIdentity.set(sourceKeyIdentity(key), key)
}

export function collectHistoryResourceRefs(document: BackgroundDocumentV2): HistoryResourceRefs {
  const root = v.object(document, 'history.document', DOCUMENT_KEYS)
  const blobRefs = new Map<string, BlobRef>()
  const maskRefs: MaskRef[] = []
  const sourceKeys = new Map<string, SourceKey>()
  const stableSourceKeys = new Map<string, SourceKey>()
  const snapshotIds = new Set<string>()
  const snapshotSizes = new Map<string, { width: number; height: number }>()
  const pngSnapshotIds: string[] = []

  const addMaskRef = (value: unknown, path: string): void => {
    validateMaskRef(value, path)
    const mask = structuredClone(value as MaskRef)
    maskRefs.push(mask)
    addBlobRef(blobRefs, mask, path)
  }

  const snapshots = v.array(root.snapshots, 'history.document.snapshots', 1) as Snapshot[]
  for (let index = 0; index < snapshots.length; index += 1) {
    const path = `history.document.snapshots[${index}]`
    const snapshot = v.object(snapshots[index], path, SNAPSHOT_KEYS)
    const snapshotId = v.text(snapshot.snapshotId, `${path}.snapshotId`)
    if (snapshotIds.has(snapshotId)) v.invalid('BG_DUPLICATE_SNAPSHOT', `${path}.snapshotId`)
    snapshotIds.add(snapshotId)
    const width = v.integer(snapshot.width, `${path}.width`, 1, MAX_PIXELS)
    const height = v.integer(snapshot.height, `${path}.height`, 1, MAX_PIXELS)
    if (width * height > MAX_PIXELS) v.invalid('BG_PIXEL_BUDGET', path)
    validateSourceKey(snapshot.rootSourceKey, `${path}.rootSourceKey`)
    if (snapshot.rootSourceKey.width !== width || snapshot.rootSourceKey.height !== height) {
      v.invalid('BG_SOURCE_DIMENSIONS', `${path}.rootSourceKey`)
    }
    validateBlobRef(snapshot.rgba, `${path}.rgba`)
    if (snapshot.rgba.byteLength !== width * height * 4) v.invalid('BG_SNAPSHOT_RGBA_LENGTH', `${path}.rgba`)
    v.hash(snapshot.pngSha256, `${path}.pngSha256`)
    v.enumeration(snapshot.pixelFormat, `${path}.pixelFormat`, ['straight-alpha-rgba8'])
    addBlobRef(blobRefs, snapshot.rgba as BlobRef, `${path}.rgba`)
    addSourceKey(sourceKeys, stableSourceKeys, snapshot.rootSourceKey as SourceKey, `${path}.rootSourceKey`)
    snapshotSizes.set(snapshotId, { width, height })
    pngSnapshotIds.push(snapshotId)
  }

  const professional = v.object(root.professional, 'history.document.professional', PROFESSIONAL_KEYS)
  v.bool(professional.active, 'history.document.professional.active')
  if (professional.config !== null) {
    const config = v.object(
      professional.config,
      'history.document.professional.config',
      PROFESSIONAL_CONFIG_KEYS,
      PROFESSIONAL_CONFIG_OPTIONAL,
    )
    if (config.secondSourceKey !== null) {
      addSourceKey(
        sourceKeys,
        stableSourceKeys,
        config.secondSourceKey as SourceKey,
        'history.document.professional.config.secondSourceKey',
      )
    }
  }

  if (root.result !== null) {
    const result = v.object(root.result, 'history.document.result', RESULT_KEYS)
    validateBlobRef(result.rgba, 'history.document.result.rgba')
    const width = v.integer(result.width, 'history.document.result.width', 1, MAX_PIXELS)
    const height = v.integer(result.height, 'history.document.result.height', 1, MAX_PIXELS)
    if (width * height > MAX_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'history.document.result')
    if (result.rgba.byteLength !== width * height * 4) v.invalid('BG_RESULT_DIMENSIONS', 'history.document.result')
    addBlobRef(blobRefs, result.rgba as BlobRef, 'history.document.result.rgba')
  }

  const scopeSnapshotIds = new Set<string>()
  const seen = new Set<object>()
  const walk = (value: unknown, path: string): void => {
    if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return
    if (seen.has(value)) return
    seen.add(value)
    const record = value as Record<string, unknown>
    if (record.kind === 'whole-image' || record.kind === 'mask') {
      validateScopeShape(record, path)
      if (record.kind === 'whole-image') scopeSnapshotIds.add(record.snapshotId as string)
      else {
        const mask = record.mask as MaskRef
        addMaskRef(mask, `${path}.mask`)
        scopeSnapshotIds.add(mask.snapshotId)
      }
      return
    }
    if ('blobId' in record && (
      'format' in record || 'snapshotId' in record || 'width' in record || 'height' in record
    )) {
      const mask = record as MaskRef
      addMaskRef(mask, path)
      scopeSnapshotIds.add(mask.snapshotId)
      return
    }
    if (Array.isArray(value)) {
      value.forEach((child, index) => walk(child, `${path}[${index}]`))
    } else {
      for (const [key, child] of Object.entries(record)) walk(child, `${path}.${key}`)
    }
  }
  walk(document, 'history.document')
  for (const snapshotId of scopeSnapshotIds) {
    const size = snapshotSizes.get(snapshotId)
    if (!size) v.invalid('BG_SNAPSHOT_MISSING', 'history.document.scope')
  }
  for (const mask of maskRefs) {
    const size = snapshotSizes.get(mask.snapshotId)
    if (!size) v.invalid('BG_SNAPSHOT_MISSING', 'history.document.mask.snapshotId')
    if (size.width !== mask.width || size.height !== mask.height) {
      v.invalid('BG_MASK_DIMENSIONS', 'history.document.mask')
    }
  }

  return {
    blobs: [...blobRefs.values()].map(ref => structuredClone(ref)),
    pngSnapshotIds: [...pngSnapshotIds],
    sources: [...sourceKeys.values()].map(key => structuredClone(key)),
  }
}

function captureBundleInput(value: HistoryResourceBundle, path: string): CapturedBundle {
  const bundle = v.object(value, path, ['blobs', 'pngs', 'sources'])
  const blobs: StoredBlob[] = []
  for (const [index, value] of v.array(bundle.blobs, `${path}.blobs`).entries()) {
    const itemPath = `${path}.blobs[${index}]`, item = v.object(value, itemPath, ['ref', 'bytes'])
    const ref = normalizedBlobRef(item.ref, `${itemPath}.ref`), bytes = ownedBytes(item.bytes, `${itemPath}.bytes`, true)
    if (bytes.byteLength !== ref.byteLength) v.invalid('BG_BLOB_LENGTH', itemPath)
    blobs.push({ ref, bytes })
  }

  const pngs: CapturedBundle['pngs'] = []
  for (const [index, value] of v.array(bundle.pngs, `${path}.pngs`).entries()) {
    const itemPath = `${path}.pngs[${index}]`, item = v.object(value, itemPath, ['snapshotId', 'bytes'])
    const snapshotId = v.text(item.snapshotId, `${itemPath}.snapshotId`)
    const bytes = ownedBytes(item.bytes, `${itemPath}.bytes`, false)
    if (bytes.byteLength === 0) v.invalid('BG_HISTORY_PNG_INVALID', itemPath)
    pngs.push({ snapshotId, bytes })
  }

  const sources: StoredSource[] = []
  for (const [index, value] of v.array(bundle.sources, `${path}.sources`).entries()) {
    const itemPath = `${path}.sources[${index}]`, item = v.object(value, itemPath, ['key', 'raster'])
    const key = structuredClone(item.key as SourceKey)
    validateSourceKey(key, `${itemPath}.key`)
    sources.push({ key, raster: checkedRaster(item.raster, key, `${itemPath}.raster`) })
  }
  return { blobs, pngs, sources }
}

async function normalizeBundle(value: HistoryResourceBundle, path: string): Promise<NormalizedBundle> {
  // Capture every caller-owned value before the first hash await. This prevents
  // later entries from changing while an earlier digest is in flight.
  const captured = captureBundleInput(value, path), blobs = new Map<string, StoredBlob>()
  for (const [index, item] of captured.blobs.entries()) {
    const itemPath = `${path}.blobs[${index}]`, { ref, bytes } = item
    if (await hashBytes(bytes) !== ref.sha256) v.invalid('BG_BLOB_HASH_MISMATCH', itemPath)
    const previous = blobs.get(ref.blobId)
    if (previous && (previous.ref.sha256 !== ref.sha256 || previous.ref.byteLength !== ref.byteLength || !equalBytes(previous.bytes, bytes))) {
      v.invalid('BG_HISTORY_BLOB_CONFLICT', itemPath)
    }
    if (!previous) blobs.set(ref.blobId, item)
  }

  const pngs = new Map<string, StoredPng>()
  for (const [index, item] of captured.pngs.entries()) {
    const itemPath = `${path}.pngs[${index}]`, { snapshotId, bytes } = item
    let raster: Raster
    try {
      raster = decodeBrowserRgbaPng(bytes)
    } catch {
      v.invalid('BG_HISTORY_PNG_INVALID', itemPath)
    }
    const sha256 = await hashBytes(bytes), rgbaSha256 = await hashBytes(raster.rgba), previous = pngs.get(snapshotId)
    if (previous && (previous.sha256 !== sha256 || !equalBytes(previous.bytes, bytes))) {
      v.invalid('BG_HISTORY_PNG_CONFLICT', itemPath)
    }
    if (!previous) pngs.set(snapshotId, {
      snapshotId,
      bytes,
      sha256,
      width: raster.width,
      height: raster.height,
      rgbaSha256,
    })
  }

  const sources = new Map<string, StoredSource>(), stableSources = new Map<string, SourceKey>()
  for (const [index, item] of captured.sources.entries()) {
    const itemPath = `${path}.sources[${index}]`, { key, raster } = item
    if (await hashBytes(raster.rgba) !== key.pixelHash) v.invalid('BG_SOURCE_HASH_MISMATCH', itemPath)
    const identity = sourceKeyIdentity(key), stable = sourceStableIdentity(key), stablePrevious = stableSources.get(stable)
    if (stablePrevious && sourceKeyIdentity(stablePrevious) !== identity) v.invalid('BG_HISTORY_SOURCE_CONFLICT', itemPath)
    stableSources.set(stable, key)
    const previous = sources.get(identity)
    if (previous && !equalBytes(previous.raster.rgba, raster.rgba)) v.invalid('BG_HISTORY_SOURCE_CONFLICT', itemPath)
    if (!previous) sources.set(identity, { key, raster })
  }
  return { blobs, pngs, sources }
}

function cloneBundle(bundle: NormalizedBundle): HistoryResourceBundle {
  return {
    blobs: [...bundle.blobs.values()].map(value => ({ ref: structuredClone(value.ref), bytes: value.bytes.slice() })),
    pngs: [...bundle.pngs.values()].map(value => ({ snapshotId: value.snapshotId, bytes: value.bytes.slice() })),
    sources: [...bundle.sources.values()].map(value => ({
      key: structuredClone(value.key),
      raster: { width: value.raster.width, height: value.raster.height, rgba: value.raster.rgba.slice() },
    })),
  }
}

export async function captureHistoryResources(
  validated: ValidatedBackgroundDocument,
  resolver: DocumentResourceResolver,
): Promise<HistoryResourceBundle> {
  if (!validated || typeof validated !== 'object' || !validated.document || !validated.resources) {
    v.invalid('BG_HISTORY_VALIDATED_DOCUMENT_INVALID', 'history.validated')
  }
  if (!resolver || typeof resolver !== 'object'
    || typeof resolver.readBlob !== 'function'
    || typeof resolver.readPng !== 'function'
    || typeof resolver.readSource !== 'function') {
    v.invalid('BG_HISTORY_RESOLVER_INVALID', 'history.resolver')
  }
  const refs = collectHistoryResourceRefs(validated.document), snapshots = new Map(validated.document.snapshots.map(value => [value.snapshotId, value]))
  const blobs = await Promise.all(refs.blobs.map(async (ref, index) => ({
    ref: structuredClone(ref),
    bytes: await validated.resources.blob(ref, `history.capture.blobs[${index}]`),
  })))
  const blobById = new Map(blobs.map(value => [value.ref.blobId, value.bytes]))
  const pngs = await Promise.all(refs.pngSnapshotIds.map(async (snapshotId, index) => {
    const path = `history.capture.pngs[${index}]`, snapshot = snapshots.get(snapshotId)!
    const bytes = ownedBytes(await resolver.readPng(snapshotId), `${path}.bytes`, false)
    if (await hashBytes(bytes) !== snapshot.pngSha256) v.invalid('BG_SNAPSHOT_PNG_HASH', path)
    let raster: Raster
    try {
      raster = decodeBrowserRgbaPng(bytes)
    } catch {
      v.invalid('BG_SNAPSHOT_PNG_INVALID', path)
    }
    const rgba = blobById.get(snapshot.rgba.blobId)!
    if (raster.width !== snapshot.width || raster.height !== snapshot.height || !equalBytes(raster.rgba, rgba)) {
      v.invalid('BG_SNAPSHOT_PNG_PIXELS', path)
    }
    return { snapshotId, bytes }
  }))
  const sources = await Promise.all(refs.sources.map(async (key, index) => ({
    key: structuredClone(key),
    raster: await validated.resources.source(key, `history.capture.sources[${index}]`),
  })))
  return cloneBundle(await normalizeBundle({ blobs, pngs, sources }, 'history.capture.bundle'))
}

export class HistoryResourcePool {
  readonly #blobs: ReadonlyMap<string, StoredBlob>
  readonly #pngs: ReadonlyMap<string, StoredPng>
  readonly #sources: ReadonlyMap<string, StoredSource>
  readonly #baselineBlobs: ReadonlyMap<string, string>
  readonly #baselinePngs: ReadonlyMap<string, string>
  readonly #baselineSources: ReadonlyMap<string, string>
  readonly #pixelBytes: number
  readonly #durable: DurableResourceIdentities | null

  private constructor(
    resources: NormalizedBundle,
    baseline: { blobs: ReadonlyMap<string, string>; pngs: ReadonlyMap<string, string>; sources: ReadonlyMap<string, string> },
    durable: DurableResourceIdentities | null = null,
  ) {
    this.#blobs = resources.blobs
    this.#pngs = resources.pngs
    this.#sources = resources.sources
    // Baseline exemption belongs to an exact retained resource, never a reusable ID.
    this.#baselineBlobs = new Map([...baseline.blobs].filter(([id, identity]) => {
      const value = resources.blobs.get(id)
      return value && identity === durableBlobIdentity(value.ref.sha256, value.bytes.byteLength)
    }))
    this.#baselinePngs = new Map([...baseline.pngs].filter(([id, identity]) => {
      const value = resources.pngs.get(id)
      return value && identity === durableBlobIdentity(value.sha256, value.bytes.byteLength)
    }))
    this.#baselineSources = new Map([...baseline.sources].filter(([id, identity]) => {
      const value = resources.sources.get(id)
      return value && identity === canonical(value.key)
    }))
    this.#durable = durable
    let bytes = 0
    for (const [id, value] of resources.blobs) if (this.#baselineBlobs.get(id)!==durableBlobIdentity(value.ref.sha256,value.bytes.byteLength) && durable?.blobs.get(id)!==durableBlobIdentity(value.ref.sha256,value.bytes.byteLength)) bytes += value.bytes.byteLength
    for (const [id, value] of resources.pngs) if (this.#baselinePngs.get(id)!==durableBlobIdentity(value.sha256,value.bytes.byteLength) && durable?.pngs.get(id)!==durableBlobIdentity(value.sha256,value.bytes.byteLength)) bytes += value.bytes.byteLength
    for (const [id, value] of resources.sources) if (this.#baselineSources.get(id)!==canonical(value.key) && durable?.sources.get(id)!==canonical(value.key)) bytes += value.raster.rgba.byteLength
    if (!Number.isSafeInteger(bytes)) v.invalid('BG_HISTORY_BUDGET_INVALID', 'history.pixelBytes')
    this.#pixelBytes = bytes
  }

  static async create(initialBundle: HistoryResourceBundle): Promise<HistoryResourcePool> {
    const resources = await normalizeBundle(initialBundle, 'history.initialBundle')
    return new HistoryResourcePool(resources, {
      blobs: new Map([...resources.blobs].map(([id, value]) => [id, durableBlobIdentity(value.ref.sha256, value.bytes.byteLength)])),
      pngs: new Map([...resources.pngs].map(([id, value]) => [id, durableBlobIdentity(value.sha256, value.bytes.byteLength)])),
      sources: new Map([...resources.sources].map(([id, value]) => [id, canonical(value.key)])),
    })
  }

  get pixelBytes(): number { return this.#pixelBytes }

  stats(): HistoryResourceStats {
    return { blobs: this.#blobs.size, pngs: this.#pngs.size, sources: this.#sources.size, pixelBytes: this.#pixelBytes }
  }

  resolver(): DocumentResourceResolver {
    const blobs = this.#blobs, pngs = this.#pngs, sources = this.#sources
    return {
      readBlob(blobId: string) {
        v.text(blobId, 'history.resolver.blobId')
        return blobs.get(blobId)?.bytes.slice()
      },
      readPng(snapshotId: string) {
        v.text(snapshotId, 'history.resolver.snapshotId')
        return pngs.get(snapshotId)?.bytes.slice()
      },
      readSource(key: SourceKey) {
        const captured = structuredClone(key)
        validateSourceKey(captured, 'history.resolver.sourceKey')
        const found = sources.get(sourceKeyIdentity(captured))
        return found ? { width: found.raster.width, height: found.raster.height, rgba: found.raster.rgba.slice() } : undefined
      },
    }
  }

  async with(
    bundle: HistoryResourceBundle,
    retainedDocuments: BackgroundDocumentV2[],
    budgetBytes = DEFAULT_BUDGET_BYTES,
    durableToken?: DurableResourceToken,
  ): Promise<HistoryResourcePool> {
    v.integer(budgetBytes, 'history.budgetBytes', 0)
    const incomingProof=durableToken===undefined?null:readVerifiedDurableResources(durableToken)
    const documents = v.array(retainedDocuments, 'history.retainedDocuments').map((document, index) => {
      try {
        return structuredClone(document) as BackgroundDocumentV2
      } catch {
        v.invalid('BG_HISTORY_DOCUMENT_INVALID', `history.retainedDocuments[${index}]`)
      }
    })
    const incoming = await normalizeBundle(bundle, 'history.bundle')
    if(incomingProof && documents.some(doc=>doc.documentId!==incomingProof.documentId))v.invalid('BG_DURABLE_DOCUMENT_MISMATCH','history.durableToken')
    const candidates: NormalizedBundle = {
      blobs: new Map(this.#blobs),
      pngs: new Map(this.#pngs),
      sources: new Map(this.#sources),
    }

    for (const [id, value] of incoming.blobs) {
      const prior = candidates.blobs.get(id)
      if (prior && (prior.ref.sha256 !== value.ref.sha256 || prior.ref.byteLength !== value.ref.byteLength || !equalBytes(prior.bytes, value.bytes))) {
        v.invalid('BG_HISTORY_BLOB_CONFLICT', `history.bundle.blobs.${id}`)
      }
      if (!prior) candidates.blobs.set(id, value)
    }
    for (const [id, value] of incoming.pngs) {
      const prior = candidates.pngs.get(id)
      if (prior && (prior.sha256 !== value.sha256 || !equalBytes(prior.bytes, value.bytes))) {
        v.invalid('BG_HISTORY_PNG_CONFLICT', `history.bundle.pngs.${id}`)
      }
      if (!prior) candidates.pngs.set(id, value)
    }
    const candidateStableSources = new Map<string, SourceKey>()
    for (const value of candidates.sources.values()) candidateStableSources.set(sourceStableIdentity(value.key), value.key)
    for (const [id, value] of incoming.sources) {
      const stable = sourceStableIdentity(value.key), stablePrior = candidateStableSources.get(stable)
      if (stablePrior && sourceKeyIdentity(stablePrior) !== id) v.invalid('BG_HISTORY_SOURCE_CONFLICT', 'history.bundle.sources')
      const prior = candidates.sources.get(id)
      if (prior && !equalBytes(prior.raster.rgba, value.raster.rgba)) v.invalid('BG_HISTORY_SOURCE_CONFLICT', 'history.bundle.sources')
      candidateStableSources.set(stable, value.key)
      if (!prior) candidates.sources.set(id, value)
    }

    const requiredBlobs = new Map<string, BlobRef>(), requiredPngs = new Set<string>(), requiredSources = new Map<string, SourceKey>()
    const requiredStableSources = new Map<string, SourceKey>(), snapshotMetadata = new Map<string, Snapshot>(), snapshotCanonical = new Map<string, string>()
    for (let index = 0; index < documents.length; index += 1) {
      const document = documents[index], refs = collectHistoryResourceRefs(document)
      for (const ref of refs.blobs) addBlobRef(requiredBlobs, ref, `history.retainedDocuments[${index}].blob`)
      refs.pngSnapshotIds.forEach(id => requiredPngs.add(id))
      for (const key of refs.sources) addSourceKey(requiredSources, requiredStableSources, key, `history.retainedDocuments[${index}].source`)
      for (const snapshot of document.snapshots) {
        const encoded = canonical(snapshot), prior = snapshotCanonical.get(snapshot.snapshotId)
        if (prior && prior !== encoded) v.invalid('BG_HISTORY_SNAPSHOT_CONFLICT', `history.retainedDocuments[${index}].snapshots`)
        snapshotCanonical.set(snapshot.snapshotId, encoded)
        if (!snapshotMetadata.has(snapshot.snapshotId)) snapshotMetadata.set(snapshot.snapshotId, structuredClone(snapshot))
      }
    }

    const retainedBlobs = new Map<string, StoredBlob>()
    for (const [id, ref] of requiredBlobs) {
      const found = candidates.blobs.get(id)
      if (!found) v.invalid('BG_HISTORY_RESOURCE_MISSING', `history.blob.${id}`)
      if (found.ref.sha256 !== ref.sha256 || found.ref.byteLength !== ref.byteLength) v.invalid('BG_BLOB_REFERENCE_CONFLICT', `history.blob.${id}`)
      retainedBlobs.set(id, found)
    }
    const retainedPngs = new Map<string, StoredPng>()
    for (const id of requiredPngs) {
      const found = candidates.pngs.get(id), snapshot = snapshotMetadata.get(id)
      if (!found || !snapshot) v.invalid('BG_HISTORY_RESOURCE_MISSING', `history.png.${id}`)
      if (found.sha256 !== snapshot.pngSha256) v.invalid('BG_SNAPSHOT_PNG_HASH', `history.png.${id}`)
      const rgba = retainedBlobs.get(snapshot.rgba.blobId)
      if (!rgba) v.invalid('BG_HISTORY_RESOURCE_MISSING', `history.blob.${snapshot.rgba.blobId}`)
      if (found.width !== snapshot.width || found.height !== snapshot.height || found.rgbaSha256 !== rgba.ref.sha256) {
        v.invalid('BG_SNAPSHOT_PNG_PIXELS', `history.png.${id}`)
      }
      retainedPngs.set(id, found)
    }
    const retainedSources = new Map<string, StoredSource>()
    for (const [id] of requiredSources) {
      const found = candidates.sources.get(id)
      if (!found) v.invalid('BG_HISTORY_RESOURCE_MISSING', `history.source.${id}`)
      retainedSources.set(id, found)
    }
    const retainedProof = retainDurable(this.#durable,null,retainedBlobs,retainedPngs,retainedSources,snapshotCanonical)
    if(retainedProof && documents.some(doc=>doc.documentId!==retainedProof.documentId))v.invalid('BG_DURABLE_DOCUMENT_MISMATCH','history.durableToken')
    const result = new HistoryResourcePool(
      { blobs: retainedBlobs, pngs: retainedPngs, sources: retainedSources },
      { blobs: this.#baselineBlobs, pngs: this.#baselinePngs, sources: this.#baselineSources },
      retainDurable(retainedProof,incomingProof,retainedBlobs,retainedPngs,retainedSources,snapshotCanonical),
    )
    if (result.pixelBytes > budgetBytes) v.invalid('BG_HISTORY_BUDGET_EXCEEDED', 'history.budgetBytes')
    return result
  }
}

function retainDurable(previous:DurableResourceIdentities|null,incoming:DurableResourceIdentities|null,
 blobs:Map<string,StoredBlob>,pngs:Map<string,StoredPng>,sources:Map<string,StoredSource>,snapshots:Map<string,string>):DurableResourceIdentities|null{
 if(!previous&&!incoming)return null;
 if(previous&&incoming&&previous.documentId!==incoming.documentId)v.invalid('BG_DURABLE_DOCUMENT_MISMATCH','history.durableToken');
 const output:DurableResourceIdentities={documentId:(incoming??previous)!.documentId,blobs:new Map(),pngs:new Map(),sources:new Map(),snapshots:new Map()};
 for(const proof of [previous,incoming])if(proof){
  for(const [id,identity] of proof.blobs){const actual=blobs.get(id);if(!actual)continue;if(durableBlobIdentity(actual.ref.sha256,actual.bytes.byteLength)!==identity)v.invalid('BG_DURABLE_RESOURCE_MISMATCH','history.durable.blob');output.blobs.set(id,identity);}
  for(const [id,identity] of proof.pngs){const actual=pngs.get(id);if(!actual)continue;if(durableBlobIdentity(actual.sha256,actual.bytes.byteLength)!==identity)v.invalid('BG_DURABLE_RESOURCE_MISMATCH','history.durable.png');output.pngs.set(id,identity);}
  for(const [id,identity] of proof.sources){const actual=sources.get(id);if(!actual)continue;if(canonical(actual.key)!==identity)v.invalid('BG_DURABLE_RESOURCE_MISMATCH','history.durable.source');output.sources.set(id,identity);}
  for(const [id,identity] of proof.snapshots){const actual=snapshots.get(id);if(!actual)continue;if(actual!==identity)v.invalid('BG_DURABLE_RESOURCE_MISMATCH','history.durable.snapshot');output.snapshots.set(id,identity);}
 }
 return output.blobs.size||output.pngs.size||output.sources.size||output.snapshots.size?output:null;
}
