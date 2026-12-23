import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';

export type StoredDraftArtifact = ArtifactPointer & { schemaVersion: 'draft-artifact-1' };

export class DraftArtifactStoreError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export class DraftArtifactStore {
  readonly root: string;
  constructor(root: string, options: { readOnly?: boolean } = {}) {
    this.root = safeRoot(root);
    if (!options.readOnly) fs.mkdirSync(this.root, { recursive: true });
  }

  put(bytesInput: Uint8Array, mediaType: string): StoredDraftArtifact {
    const bytes = Buffer.from(bytesInput);
    if (bytes.length < 1) throw new DraftArtifactStoreError('artifact bytes are empty', 'draft-artifact-empty');
    if (!/^[-+.a-z0-9]+\/[-+.a-z0-9]+$/u.test(mediaType)) throw new DraftArtifactStoreError('artifact media type is invalid', 'draft-artifact-media-type-invalid');
    const sha256 = `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
    const artifactRef = `artifact:${sha256}`;
    const pointer: StoredDraftArtifact = { schemaVersion: 'draft-artifact-1', artifactRef, sha256, mediaType, byteLength: bytes.length };
    parseArtifactPointer({ artifactRef, sha256, mediaType, byteLength: bytes.length });
    const finalRoot = contained(this.root, path.join(this.root, sha256));
    if (fs.existsSync(finalRoot)) { this.verify(pointer); return pointer; }
    const stage = contained(this.root, path.join(this.root, `.${sha256}.${randomUUID()}.tmp`));
    fs.mkdirSync(stage, { recursive: false });
    try {
      writeFileFlushed(path.join(stage, 'bytes'), bytes);
      writeFileFlushed(path.join(stage, 'metadata.json'), Buffer.from(`${canonicalJson(pointer)}\n`, 'utf8'));
      verifyAt(stage, pointer);
      try { fs.renameSync(stage, finalRoot); }
      catch (error) {
        if (!fs.existsSync(finalRoot)) throw error;
        fs.rmSync(stage, { recursive: true, force: true });
        this.verify(pointer);
      }
      return pointer;
    } catch (error) {
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }

  read(artifactRef: string): { pointer: StoredDraftArtifact; bytes: Buffer } {
    const sha256 = parseArtifactRef(artifactRef);
    const root = contained(this.root, path.join(this.root, sha256));
    const metadata = readMetadata(root);
    this.verify(metadata);
    return { pointer: metadata, bytes: fs.readFileSync(path.join(root, 'bytes')) };
  }

  verify(expected: StoredDraftArtifact): void {
    const sha256 = parseArtifactRef(expected.artifactRef);
    if (sha256 !== expected.sha256) throw new DraftArtifactStoreError('artifact ref/hash mismatch', 'draft-artifact-ref-mismatch');
    verifyAt(contained(this.root, path.join(this.root, sha256)), expected);
  }
}

function verifyAt(root: string, expected: StoredDraftArtifact) {
  const stored = readMetadata(root);
  if (canonicalJson(stored) !== canonicalJson(expected)) throw new DraftArtifactStoreError('artifact metadata mismatch', 'draft-artifact-metadata-mismatch');
  const bytesPath = path.join(root, 'bytes');
  const info = fs.lstatSync(bytesPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size !== expected.byteLength) throw new DraftArtifactStoreError('artifact bytes metadata mismatch', 'draft-artifact-size-mismatch');
  const actual = `sha256-${createHash('sha256').update(fs.readFileSync(bytesPath)).digest('hex')}`;
  if (actual !== expected.sha256) throw new DraftArtifactStoreError('artifact bytes hash mismatch', 'draft-artifact-hash-mismatch');
}
function readMetadata(root: string): StoredDraftArtifact { const parsed = JSON.parse(fs.readFileSync(path.join(root, 'metadata.json'), 'utf8')); if (parsed.schemaVersion !== 'draft-artifact-1' || Object.keys(parsed).sort().join('\0') !== ['artifactRef', 'byteLength', 'mediaType', 'schemaVersion', 'sha256'].sort().join('\0')) throw new DraftArtifactStoreError('artifact metadata schema invalid', 'draft-artifact-schema-invalid'); const pointer = parseArtifactPointer({ artifactRef: parsed.artifactRef, sha256: parsed.sha256, mediaType: parsed.mediaType, byteLength: parsed.byteLength }); return { schemaVersion: 'draft-artifact-1', ...pointer }; }
function parseArtifactRef(value: string): string { const match = /^artifact:(sha256-[a-f0-9]{64})$/u.exec(value); if (!match) throw new DraftArtifactStoreError('artifact ref is invalid', 'draft-artifact-ref-invalid'); return match[1]!; }
function writeFileFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function safeRoot(value: string) { const resolved = path.resolve(value); if (resolved === path.parse(resolved).root) throw new DraftArtifactStoreError('artifact root is too broad', 'draft-artifact-root-invalid'); return resolved; }
function contained(root: string, target: string) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(target); const relative = path.relative(resolvedRoot, resolved); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new DraftArtifactStoreError('artifact path escaped root', 'draft-artifact-path-boundary'); return resolved; }
