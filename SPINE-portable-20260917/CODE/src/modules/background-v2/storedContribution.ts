import type { Raster } from '../cutout-processing/types.ts'
import type { BlobRef } from './documentTypes.ts'
import {
  contributionManifestHash,
  replayContributionArtifact,
  type ContributionReplayArtifact,
} from './contributionReplay.ts'
import { inputHash } from './planCompiler.ts'
import { hashBytes } from './snapshots.ts'
import * as v from './validationPrimitives.ts'

export const STORED_BYTE_TREE_VERSION = 'stored-byte-tree-v2' as const
export const STORED_CONTRIBUTION_VERSION = 'stored-contribution-v2' as const

export type StoredContributionNode =
  | { kind: 'null' }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'array'; items: StoredContributionNode[] }
  | {
    kind: 'object'
    prototype: 'object' | 'null'
    entries: Array<{ key: string; value: StoredContributionNode }>
  }
  | {
    kind: 'byte-ref'
    byteType: 'Uint8Array' | 'Uint8ClampedArray'
    blobId: string
  }

export type StoredByteTree = {
  version: typeof STORED_BYTE_TREE_VERSION
  treeHash: string
  tree: StoredContributionNode
  blobRefs: BlobRef[]
}

export type PackedStoredByteTree = {
  stored: StoredByteTree
  blobs: Array<{ ref: BlobRef; bytes: Uint8Array }>
}

export type StoredContribution = {
  version: typeof STORED_CONTRIBUTION_VERSION
  manifestHash: string
  artifactManifestHash: string
  tree: StoredContributionNode
  blobRefs: BlobRef[]
}

type Awaitable<T> = T | Promise<T>
type BlobReader = (blobId: string) => Awaitable<Uint8Array | Uint8ClampedArray | undefined>
type CapturedByteNode = {
  kind: 'captured-bytes'
  byteType: 'Uint8Array' | 'Uint8ClampedArray'
  bytes: Uint8Array
  blobId?: string
}
type CapturedNode =
  | Exclude<StoredContributionNode, { kind: 'array' | 'object' | 'byte-ref' }>
  | { kind: 'array'; items: CapturedNode[] }
  | {
    kind: 'object'
    prototype: 'object' | 'null'
    entries: Array<{ key: string; value: CapturedNode }>
  }
  | CapturedByteNode
type CaptureState = {
  nodes: number
  stringBytes: number
  byteBytes: number
  byteNodes: CapturedByteNode[]
  seen: WeakSet<object>
  signal?: AbortSignal
}
type ParseState = {
  nodes: number
  stringBytes: number
  byteBytes: number
  firstBlobIds: string[]
  seenBlobIds: Set<string>
  seen: WeakSet<object>
  refs: ReadonlyMap<string, BlobRef>
  signal?: AbortSignal
}

const MAX_DEPTH = 128
const MAX_NODES = 1_000_000
const MAX_STRING_BYTES = 64 * 1024 * 1024
const MAX_BINARY_BYTES = 3 * 512 * 1024 * 1024
const HASH = /^sha256-[a-f0-9]{64}$/
const BLOB_ID = /^bg-contribution-[a-f0-9]{64}$/
const encoder = new TextEncoder()

function abort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'storedContribution')
}

function addSafe(left: number, right: number, path: string): number {
  const result = left + right
  if (!Number.isSafeInteger(result)) v.invalid('BG_STORED_BUDGET_EXCEEDED', path)
  return result
}

function touch(state: CaptureState | ParseState, depth: number, path: string): void {
  if (depth > MAX_DEPTH) v.invalid('BG_STORED_DEPTH_EXCEEDED', path)
  state.nodes += 1
  if (state.nodes > MAX_NODES) v.invalid('BG_STORED_NODE_BUDGET_EXCEEDED', path)
  if ((state.nodes & 65535) === 0) abort(state.signal)
}

function addString(state: CaptureState | ParseState, value: string, path: string): void {
  state.stringBytes = addSafe(state.stringBytes, encoder.encode(value).byteLength, path)
  if (state.stringBytes > MAX_STRING_BYTES) v.invalid('BG_STORED_STRING_BUDGET_EXCEEDED', path)
  if (addSafe(state.stringBytes, state.byteBytes, path) > MAX_BINARY_BYTES) v.invalid('BG_STORED_BUDGET_EXCEEDED', path)
}

function dataRecord(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) v.invalid('BG_STORED_OBJECT_INVALID', path)
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) v.invalid('BG_STORED_OBJECT_INVALID', path)
  const allowed = new Set([...required, ...optional]), record = value as Record<string, unknown>
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') v.invalid('BG_STORED_OBJECT_INVALID', path)
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) v.invalid('BG_STORED_OBJECT_INVALID', `${path}.${key}`)
    if (!allowed.has(key)) v.invalid('BG_FIELD_UNKNOWN', `${path}.${key}`)
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) v.invalid('BG_FIELD_REQUIRED', `${path}.${key}`)
  }
  return record
}

function denseArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || value.length > MAX_NODES) v.invalid('BG_ARRAY_INVALID', path)
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) v.invalid('BG_ARRAY_INVALID', `${path}[${index}]`)
  }
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length') continue
    if (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length) {
      v.invalid('BG_ARRAY_INVALID', path)
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) v.invalid('BG_ARRAY_INVALID', `${path}[${key}]`)
  }
  return value
}

function copyBytes(value: unknown, path: string): Uint8Array {
  if (!(value instanceof Uint8Array) && !(value instanceof Uint8ClampedArray)) {
    v.invalid('BG_STORED_BYTES_INVALID', path)
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', path)
  }
  const result = new Uint8Array(value.byteLength)
  result.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
  return result
}

function copyReadBytes(value: unknown, path: string): Uint8Array {
  if (value === undefined) v.invalid('BG_STORED_BLOB_MISSING', path)
  return copyBytes(value, path)
}

function captureValue(value: unknown, path: string, depth: number, state: CaptureState): CapturedNode {
  touch(state, depth, path)
  if (value === null) return { kind: 'null' }
  if (typeof value === 'boolean') return { kind: 'boolean', value }
  if (typeof value === 'string') {
    addString(state, value, path)
    return { kind: 'string', value }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) v.invalid('BG_STORED_NUMBER_INVALID', path)
    return { kind: 'number', value: Object.is(value, -0) ? '-0' : String(value) }
  }
  if (!value || typeof value !== 'object') v.invalid('BG_STORED_VALUE_INVALID', path)
  if (ArrayBuffer.isView(value)) {
    if (!(value instanceof Uint8Array) && !(value instanceof Uint8ClampedArray)) {
      v.invalid('BG_STORED_BYTES_INVALID', path)
    }
    const bytes = copyBytes(value, path)
    state.byteBytes = addSafe(state.byteBytes, bytes.byteLength, path)
    if (state.byteBytes > MAX_BINARY_BYTES) v.invalid('BG_STORED_BINARY_BUDGET_EXCEEDED', path)
    if (addSafe(state.stringBytes, state.byteBytes, path) > MAX_BINARY_BYTES) v.invalid('BG_STORED_BUDGET_EXCEEDED', path)
    const node: CapturedByteNode = {
      kind: 'captured-bytes',
      byteType: value instanceof Uint8ClampedArray ? 'Uint8ClampedArray' : 'Uint8Array',
      bytes,
    }
    state.byteNodes.push(node)
    return node
  }
  if (state.seen.has(value)) v.invalid('BG_STORED_CYCLE', path)
  state.seen.add(value)
  try {
    if (Array.isArray(value)) {
      const source = denseArray(value, path)
      return { kind: 'array', items: source.map((child, index) => captureValue(child, `${path}[${index}]`, depth + 1, state)) }
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) v.invalid('BG_STORED_OBJECT_INVALID', path)
    const entries: Array<{ key: string; value: CapturedNode }> = []
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') v.invalid('BG_STORED_OBJECT_INVALID', path)
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !('value' in descriptor)) v.invalid('BG_STORED_OBJECT_INVALID', `${path}.${key}`)
      addString(state, key, path)
      entries.push({ key, value: captureValue(descriptor.value, `${path}.${key}`, depth + 1, state) })
    }
    return { kind: 'object', prototype: prototype === null ? 'null' : 'object', entries }
  } finally {
    state.seen.delete(value)
  }
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false
  return true
}

function storedNode(value: CapturedNode): StoredContributionNode {
  if (value.kind === 'captured-bytes') {
    if (!value.blobId) v.invalid('BG_STORED_BLOB_MISSING', 'storedContribution.pack')
    return { kind: 'byte-ref', byteType: value.byteType, blobId: value.blobId }
  }
  if (value.kind === 'array') return { kind: 'array', items: value.items.map(storedNode) }
  if (value.kind === 'object') return {
    kind: 'object',
    prototype: value.prototype,
    entries: value.entries.map(entry => ({ key: entry.key, value: storedNode(entry.value) })),
  }
  return { ...value }
}

async function bindCapturedBytes(
  nodes: CapturedByteNode[],
  signal?: AbortSignal,
): Promise<Array<{ ref: BlobRef; bytes: Uint8Array }>> {
  const byHash = new Map<string, { ref: BlobRef; bytes: Uint8Array }>()
  for (const [index, node] of nodes.entries()) {
    abort(signal)
    const sha256 = await hashBytes(node.bytes), old = byHash.get(sha256)
    if (old && !equalBytes(old.bytes, node.bytes)) v.invalid('BG_STORED_HASH_COLLISION', `storedContribution.bytes[${index}]`)
    const ref = old?.ref ?? {
      blobId: `bg-contribution-${sha256.slice(7)}`,
      sha256,
      byteLength: node.bytes.byteLength,
    }
    if (!old) byHash.set(sha256, { ref, bytes: node.bytes })
    node.blobId = ref.blobId
  }
  abort(signal)
  return [...byHash.values()].map(value => ({ ref: { ...value.ref }, bytes: value.bytes.slice() }))
}

function storedBlobRef(value: unknown, path: string): BlobRef {
  const record = dataRecord(value, path, ['blobId', 'sha256', 'byteLength'])
  if (typeof record.blobId !== 'string' || !BLOB_ID.test(record.blobId)) v.invalid('BG_STORED_BLOB_ID_INVALID', `${path}.blobId`)
  if (typeof record.sha256 !== 'string' || !HASH.test(record.sha256)) v.invalid('BG_HASH_INVALID', `${path}.sha256`)
  const byteLength = v.integer(record.byteLength, `${path}.byteLength`, 0, MAX_BINARY_BYTES)
  if (record.blobId !== `bg-contribution-${record.sha256.slice(7)}`) v.invalid('BG_STORED_BLOB_ID_INVALID', path)
  return { blobId: record.blobId, sha256: record.sha256, byteLength }
}

function parseNumber(value: unknown, path: string): string {
  if (typeof value !== 'string') v.invalid('BG_STORED_NUMBER_INVALID', path)
  if (value === '-0') return value
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || String(parsed) !== value) v.invalid('BG_STORED_NUMBER_INVALID', path)
  return value
}

function parseNode(value: unknown, path: string, depth: number, state: ParseState): StoredContributionNode {
  touch(state, depth, path)
  if (value && typeof value === 'object') {
    if (state.seen.has(value)) v.invalid('BG_STORED_CYCLE', path)
    state.seen.add(value)
  }
  try {
    const header = dataRecord(value, path, ['kind'], ['value', 'items', 'prototype', 'entries', 'byteType', 'blobId'])
    switch (header.kind) {
    case 'null': {
      dataRecord(value, path, ['kind'])
      return { kind: 'null' }
    }
    case 'boolean': {
      const node = dataRecord(value, path, ['kind', 'value'])
      if (typeof node.value !== 'boolean') v.invalid('BG_BOOLEAN_REQUIRED', `${path}.value`)
      return { kind: 'boolean', value: node.value }
    }
    case 'number': {
      const node = dataRecord(value, path, ['kind', 'value'])
      return { kind: 'number', value: parseNumber(node.value, `${path}.value`) }
    }
    case 'string': {
      const node = dataRecord(value, path, ['kind', 'value'])
      if (typeof node.value !== 'string') v.invalid('BG_STORED_STRING_INVALID', `${path}.value`)
      addString(state, node.value, `${path}.value`)
      return { kind: 'string', value: node.value }
    }
    case 'array': {
      const node = dataRecord(value, path, ['kind', 'items']), items = denseArray(node.items, `${path}.items`)
      return { kind: 'array', items: items.map((child, index) => parseNode(child, `${path}.items[${index}]`, depth + 1, state)) }
    }
    case 'object': {
      const node = dataRecord(value, path, ['kind', 'prototype', 'entries'])
      if (node.prototype !== 'object' && node.prototype !== 'null') v.invalid('BG_ENUM_INVALID', `${path}.prototype`)
      const entries = denseArray(node.entries, `${path}.entries`), keys = new Set<string>()
      return {
        kind: 'object',
        prototype: node.prototype,
        entries: entries.map((entry, index) => {
          const itemPath = `${path}.entries[${index}]`, item = dataRecord(entry, itemPath, ['key', 'value'])
          if (typeof item.key !== 'string') v.invalid('BG_STORED_STRING_INVALID', `${itemPath}.key`)
          if (keys.has(item.key)) v.invalid('BG_STORED_DUPLICATE_KEY', `${itemPath}.key`)
          keys.add(item.key); addString(state, item.key, `${itemPath}.key`)
          return { key: item.key, value: parseNode(item.value, `${itemPath}.value`, depth + 1, state) }
        }),
      }
    }
    case 'byte-ref': {
      const node = dataRecord(value, path, ['kind', 'byteType', 'blobId'])
      if (node.byteType !== 'Uint8Array' && node.byteType !== 'Uint8ClampedArray') v.invalid('BG_STORED_BYTE_TYPE_INVALID', `${path}.byteType`)
      if (typeof node.blobId !== 'string') v.invalid('BG_STORED_BLOB_ID_INVALID', `${path}.blobId`)
      const ref = state.refs.get(node.blobId)
      if (!ref) v.invalid('BG_STORED_BLOB_MISSING', `${path}.blobId`)
      state.byteBytes = addSafe(state.byteBytes, ref.byteLength, path)
      if (state.byteBytes > MAX_BINARY_BYTES) v.invalid('BG_STORED_BINARY_BUDGET_EXCEEDED', path)
      if (addSafe(state.stringBytes, state.byteBytes, path) > MAX_BINARY_BYTES) v.invalid('BG_STORED_BUDGET_EXCEEDED', path)
      if (!state.seenBlobIds.has(ref.blobId)) {
        state.seenBlobIds.add(ref.blobId)
        state.firstBlobIds.push(ref.blobId)
      }
      return { kind: 'byte-ref', byteType: node.byteType, blobId: ref.blobId }
    }
      default:
        v.invalid('BG_STORED_NODE_INVALID', `${path}.kind`)
    }
  } finally {
    if (value && typeof value === 'object') state.seen.delete(value)
  }
  return v.invalid('BG_STORED_NODE_INVALID', path)
}

function captureTreeAndRefs(
  treeValue: unknown,
  refsValue: unknown,
  signal?: AbortSignal,
): { tree: StoredContributionNode; blobRefs: BlobRef[] } {
  abort(signal)
  const sourceRefs = denseArray(refsValue, 'storedContribution.blobRefs'), blobRefs: BlobRef[] = [], refs = new Map<string, BlobRef>()
  let uniqueBytes = 0
  for (const [index, value] of sourceRefs.entries()) {
    const ref = storedBlobRef(value, `storedContribution.blobRefs[${index}]`)
    if (refs.has(ref.blobId)) v.invalid('BG_STORED_BLOB_CONFLICT', `storedContribution.blobRefs[${index}]`)
    uniqueBytes = addSafe(uniqueBytes, ref.byteLength, 'storedContribution.blobRefs')
    if (uniqueBytes > MAX_BINARY_BYTES) v.invalid('BG_STORED_BINARY_BUDGET_EXCEEDED', 'storedContribution.blobRefs')
    refs.set(ref.blobId, ref); blobRefs.push(ref)
  }
  const state: ParseState = {
    nodes: 0,
    stringBytes: 0,
    byteBytes: 0,
    firstBlobIds: [],
    seenBlobIds: new Set(),
    seen: new WeakSet(),
    refs,
    signal,
  }
  const tree = parseNode(treeValue, 'storedContribution.tree', 0, state)
  if (state.firstBlobIds.length !== blobRefs.length
    || state.firstBlobIds.some((id, index) => id !== blobRefs[index]?.blobId)) {
    v.invalid('BG_STORED_BLOB_ORDER_INVALID', 'storedContribution.blobRefs')
  }
  return { tree, blobRefs }
}

function materialize(node: StoredContributionNode, blobs: ReadonlyMap<string, Uint8Array>): unknown {
  switch (node.kind) {
    case 'null': return null
    case 'boolean': return node.value
    case 'number': return node.value === '-0' ? -0 : Number(node.value)
    case 'string': return node.value
    case 'byte-ref': {
      const bytes = blobs.get(node.blobId)
      if (!bytes) v.invalid('BG_STORED_BLOB_MISSING', 'storedContribution.tree')
      return node.byteType === 'Uint8ClampedArray'
        ? new Uint8ClampedArray(bytes)
        : new Uint8Array(bytes)
    }
    case 'array': return node.items.map(item => materialize(item, blobs))
    case 'object': {
      const result = node.prototype === 'null' ? Object.create(null) as Record<string, unknown> : {}
      for (const entry of node.entries) Object.defineProperty(result, entry.key, {
        value: materialize(entry.value, blobs), enumerable: true, writable: true, configurable: true,
      })
      return result
    }
  }
}

function readFailure(error: unknown, path: string): never {
  if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    && (error as { code: string }).code.startsWith('BG_')) throw error
  v.invalid('BG_STORED_BLOB_READ_FAILED', path)
}

function launchBlobReads(blobRefs: BlobRef[], readBlob: BlobReader): Promise<Uint8Array>[] {
  const reads = blobRefs.map((ref, index) => {
    const path = `storedContribution.blobs[${index}]`
    let pending: Promise<Uint8Array>
    try {
      const value = readBlob(ref.blobId)
      pending = value instanceof Uint8Array || value instanceof Uint8ClampedArray
        ? Promise.resolve(copyReadBytes(value, path))
        : Promise.resolve(value).then(bytes => copyReadBytes(bytes, path))
    } catch (error) {
      pending = Promise.reject(error)
    }
    const guarded = pending.catch(error => readFailure(error, path))
    void guarded.catch(() => undefined)
    return guarded
  })
  return reads
}

async function verifiedBlobMap(
  refs: BlobRef[],
  reads: Promise<Uint8Array>[],
  signal?: AbortSignal,
): Promise<Map<string, Uint8Array>> {
  const bytes = await Promise.all(reads), result = new Map<string, Uint8Array>()
  for (const [index, ref] of refs.entries()) {
    abort(signal)
    const value = bytes[index]!
    if (value.byteLength !== ref.byteLength) v.invalid('BG_STORED_BLOB_LENGTH', `storedContribution.blobs[${index}]`)
    if (await hashBytes(value) !== ref.sha256) v.invalid('BG_STORED_BLOB_HASH', `storedContribution.blobs[${index}]`)
    result.set(ref.blobId, value)
  }
  abort(signal)
  return result
}

async function treeHash(tree: StoredContributionNode, blobRefs: BlobRef[]): Promise<string> {
  return inputHash({ version: STORED_BYTE_TREE_VERSION, tree, blobRefs })
}

async function storedManifestHash(
  tree: StoredContributionNode,
  blobRefs: BlobRef[],
  artifactManifestHash: string,
): Promise<string> {
  return inputHash({ version: STORED_CONTRIBUTION_VERSION, artifactManifestHash, tree, blobRefs })
}

function sameRaster(left: Raster, right: Raster): boolean {
  if (left.width !== right.width || left.height !== right.height || left.rgba.byteLength !== right.rgba.byteLength) return false
  for (let index = 0; index < left.rgba.byteLength; index += 1) if (left.rgba[index] !== right.rgba[index]) return false
  return true
}

async function verifyContribution(artifact: ContributionReplayArtifact, signal?: AbortSignal): Promise<void> {
  try {
    abort(signal)
    if (!artifact || artifact.version !== 'contribution-replay-v2') {
      v.invalid('BG_IMPLEMENTATION_UNAVAILABLE', 'storedContribution.artifact.version')
    }
    const manifestHash = v.hash(artifact.manifestHash, 'storedContribution.artifact.manifestHash')
    if (await contributionManifestHash(artifact, signal) !== manifestHash) {
      v.invalid('BG_REPLAY_MANIFEST_MISMATCH', 'storedContribution.artifact')
    }
    const replayed = await replayContributionArtifact(artifact, signal)
    if (!sameRaster(replayed, artifact.output.raster)) v.invalid('BG_REPLAY_RESULT_MISMATCH', 'storedContribution.artifact')
    abort(signal)
  } catch (error) {
    if (error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      && (error as { code: string }).code.startsWith('BG_')) throw error
    v.invalid('BG_STORED_ARTIFACT_INVALID', 'storedContribution.artifact')
  }
}

export async function packStoredByteTree(value: unknown, signal?: AbortSignal): Promise<PackedStoredByteTree> {
  const state: CaptureState = { nodes: 0, stringBytes: 0, byteBytes: 0, byteNodes: [], seen: new WeakSet(), signal }
  const captured = captureValue(value, 'storedContribution.value', 0, state)
  const blobs = await bindCapturedBytes(state.byteNodes, signal), tree = storedNode(captured)
  const blobRefs = blobs.map(value => ({ ...value.ref })), digest = await treeHash(tree, blobRefs)
  abort(signal)
  return {
    stored: { version: STORED_BYTE_TREE_VERSION, treeHash: digest, tree, blobRefs },
    blobs: blobs.map(value => ({ ref: { ...value.ref }, bytes: value.bytes.slice() })),
  }
}

export async function unpackStoredByteTree(
  input: StoredByteTree,
  readBlob: BlobReader,
  signal?: AbortSignal,
): Promise<unknown> {
  if (typeof readBlob !== 'function') v.invalid('BG_STORED_BLOB_READER_INVALID', 'storedContribution.readBlob')
  const root = dataRecord(input, 'storedContribution.byteTree', ['version', 'treeHash', 'tree', 'blobRefs'])
  const header = Object.freeze({ version: root.version, treeHash: root.treeHash })
  if (header.version !== STORED_BYTE_TREE_VERSION) v.invalid('BG_IMPLEMENTATION_UNAVAILABLE', 'storedContribution.byteTree.version')
  if (typeof header.treeHash !== 'string' || !HASH.test(header.treeHash)) v.invalid('BG_HASH_INVALID', 'storedContribution.byteTree.treeHash')
  const captured = captureTreeAndRefs(root.tree, root.blobRefs, signal), reads = launchBlobReads(captured.blobRefs, readBlob)
  if (await treeHash(captured.tree, captured.blobRefs) !== header.treeHash) v.invalid('BG_STORED_MANIFEST_MISMATCH', 'storedContribution.byteTree')
  const blobs = await verifiedBlobMap(captured.blobRefs, reads, signal)
  return materialize(captured.tree, blobs)
}

export async function packStoredContribution(
  artifact: ContributionReplayArtifact,
  signal?: AbortSignal,
): Promise<{ stored: StoredContribution; blobs: Array<{ ref: BlobRef; bytes: Uint8Array }> }> {
  const packed = await packStoredByteTree(artifact, signal), blobMap = new Map(packed.blobs.map(value => [value.ref.blobId, value.bytes]))
  const captured = materialize(packed.stored.tree, blobMap) as ContributionReplayArtifact
  await verifyContribution(captured, signal)
  const artifactManifestHash = v.hash(captured.manifestHash, 'storedContribution.artifactManifestHash')
  const stored: StoredContribution = {
    version: STORED_CONTRIBUTION_VERSION,
    manifestHash: '',
    artifactManifestHash,
    tree: packed.stored.tree,
    blobRefs: packed.stored.blobRefs.map(ref => ({ ...ref })),
  }
  stored.manifestHash = await storedManifestHash(stored.tree, stored.blobRefs, stored.artifactManifestHash)
  abort(signal)
  return {
    stored,
    blobs: packed.blobs.map(value => ({ ref: { ...value.ref }, bytes: value.bytes.slice() })),
  }
}

export async function unpackStoredContribution(
  input: StoredContribution,
  readBlob: BlobReader,
  signal?: AbortSignal,
): Promise<ContributionReplayArtifact> {
  if (typeof readBlob !== 'function') v.invalid('BG_STORED_BLOB_READER_INVALID', 'storedContribution.readBlob')
  const root = dataRecord(input, 'storedContribution', ['version', 'manifestHash', 'artifactManifestHash', 'tree', 'blobRefs'])
  const header = Object.freeze({
    version: root.version,
    manifestHash: root.manifestHash,
    artifactManifestHash: root.artifactManifestHash,
  })
  if (header.version !== STORED_CONTRIBUTION_VERSION) v.invalid('BG_IMPLEMENTATION_UNAVAILABLE', 'storedContribution.version')
  if (typeof header.manifestHash !== 'string' || !HASH.test(header.manifestHash)) v.invalid('BG_HASH_INVALID', 'storedContribution.manifestHash')
  if (typeof header.artifactManifestHash !== 'string' || !HASH.test(header.artifactManifestHash)) v.invalid('BG_HASH_INVALID', 'storedContribution.artifactManifestHash')
  const captured = captureTreeAndRefs(root.tree, root.blobRefs, signal), reads = launchBlobReads(captured.blobRefs, readBlob)
  if (await storedManifestHash(captured.tree, captured.blobRefs, header.artifactManifestHash) !== header.manifestHash) {
    v.invalid('BG_STORED_MANIFEST_MISMATCH', 'storedContribution')
  }
  const blobs = await verifiedBlobMap(captured.blobRefs, reads, signal)
  const artifact = materialize(captured.tree, blobs) as ContributionReplayArtifact
  if (artifact.manifestHash !== header.artifactManifestHash) v.invalid('BG_STORED_ARTIFACT_HASH_MISMATCH', 'storedContribution.artifactManifestHash')
  await verifyContribution(artifact, signal)
  return artifact
}
