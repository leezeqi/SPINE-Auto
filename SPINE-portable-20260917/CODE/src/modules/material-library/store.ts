import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { preservePromptText } from '../skin-drafts/prompts.ts';

export type GeneratedMaterialSource = {
  kind: 'generated-master' | 'generated-component';
  draftId: string;
  componentId: string | null;
  revisionId: string | null;
  masterId: string | null;
  generationEvidenceRef: string;
};

export type GeneratedMaterialEntryV1 = {
  schemaVersion: 'generated-material-entry-1';
  entryId: string;
  image: { sha256: string; mediaType: 'image/png'; byteLength: number; width: number; height: number };
  source: GeneratedMaterialSource;
  userPrompt: string;
  createdAt: string;
};

export class GeneratedMaterialLibrary {
  readonly root: string;
  constructor(root: string) {
    this.root = safeRoot(root);
    for (const directory of ['objects', 'entries', 'idempotency']) fs.mkdirSync(path.join(this.root, directory), { recursive: true });
  }

  add(input: { pngBytes: Uint8Array; source: GeneratedMaterialSource; userPrompt: unknown; now?: string }): { entry: GeneratedMaterialEntryV1; idempotent: boolean } {
    const source = parseSource(input.source);
    const userPrompt = preservePromptText(input.userPrompt, 'material.userPrompt');
    const decoded = decodeStrictRgbaPng(input.pngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: false });
    const bytes = Buffer.from(input.pngBytes);
    const sha256 = hashBytes(bytes);
    const idempotencyKey = hashBytes(Buffer.from(canonicalJson({ source, sha256 }), 'utf8'));
    const pointerPath = contained(this.root, path.join(this.root, 'idempotency', `${idempotencyKey}.json`));
    if (fs.existsSync(pointerPath)) {
      const pointer = parsePointer(JSON.parse(fs.readFileSync(pointerPath, 'utf8')));
      return { entry: this.read(pointer.entryId), idempotent: true };
    }
    this.putObject(sha256, bytes);
    const entry = parseEntry({
      schemaVersion: 'generated-material-entry-1', entryId: randomUUID(),
      image: { sha256, mediaType: 'image/png', byteLength: bytes.length, width: decoded.width, height: decoded.height },
      source, userPrompt, createdAt: validTime(input.now),
    });
    writeAtomic(path.join(this.root, 'entries', `${entry.entryId}.json`), entry, parseEntry);
    writeAtomic(pointerPath, { schemaVersion: 'generated-material-idempotency-1', key: idempotencyKey, entryId: entry.entryId }, parsePointer);
    return { entry, idempotent: false };
  }

  list(): GeneratedMaterialEntryV1[] {
    return fs.readdirSync(path.join(this.root, 'entries')).filter((name) => /^[0-9a-f-]{36}\.json$/iu.test(name)).map((name) => this.read(name.slice(0, -5))).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.entryId.localeCompare(b.entryId));
  }

  read(entryId: string): GeneratedMaterialEntryV1 {
    if (!isUuid(entryId)) throw new GeneratedMaterialLibraryError('material entry id is invalid', 'material-entry-id-invalid');
    const entry = parseEntry(JSON.parse(fs.readFileSync(contained(this.root, path.join(this.root, 'entries', `${entryId}.json`)), 'utf8')));
    const bytes = this.readImage(entryId).bytes;
    if (hashBytes(bytes) !== entry.image.sha256 || bytes.length !== entry.image.byteLength) throw new GeneratedMaterialLibraryError('material image no longer matches entry', 'material-image-integrity-failed');
    return entry;
  }

  readImage(entryId: string): { entry: GeneratedMaterialEntryV1; bytes: Buffer } {
    if (!isUuid(entryId)) throw new GeneratedMaterialLibraryError('material entry id is invalid', 'material-entry-id-invalid');
    const entry = parseEntry(JSON.parse(fs.readFileSync(contained(this.root, path.join(this.root, 'entries', `${entryId}.json`)), 'utf8')));
    const objectRoot = contained(this.root, path.join(this.root, 'objects', entry.image.sha256));
    const bytes = fs.readFileSync(path.join(objectRoot, 'bytes'));
    const metadata = JSON.parse(fs.readFileSync(path.join(objectRoot, 'metadata.json'), 'utf8'));
    if (metadata.schemaVersion !== 'generated-material-object-1' || metadata.sha256 !== entry.image.sha256 || metadata.mediaType !== 'image/png' || metadata.byteLength !== bytes.length || hashBytes(bytes) !== entry.image.sha256) throw new GeneratedMaterialLibraryError('material object integrity failed', 'material-image-integrity-failed');
    return { entry, bytes };
  }

  private putObject(sha256: string, bytes: Buffer) {
    const target = contained(this.root, path.join(this.root, 'objects', sha256));
    if (fs.existsSync(target)) {
      const existing = fs.readFileSync(path.join(target, 'bytes'));
      if (hashBytes(existing) !== sha256 || !existing.equals(bytes)) throw new GeneratedMaterialLibraryError('material object hash collision', 'material-image-hash-collision');
      return;
    }
    const stage = contained(this.root, path.join(this.root, 'objects', `.${sha256}.${randomUUID()}.tmp`));
    fs.mkdirSync(stage);
    try {
      writeFlushed(path.join(stage, 'bytes'), bytes);
      writeFlushed(path.join(stage, 'metadata.json'), Buffer.from(`${canonicalJson({ schemaVersion: 'generated-material-object-1', sha256, mediaType: 'image/png', byteLength: bytes.length })}\n`, 'utf8'));
      fs.renameSync(stage, target);
    } catch (error) {
      if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
      throw error;
    }
  }
}

function parseEntry(value: unknown): GeneratedMaterialEntryV1 {
  const source = value as Record<string, unknown>; const keys = ['schemaVersion', 'entryId', 'image', 'source', 'userPrompt', 'createdAt'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'generated-material-entry-1' || !isUuid(String(source.entryId)) || typeof source.userPrompt !== 'string') throw new GeneratedMaterialLibraryError('material entry schema is invalid', 'material-entry-schema-invalid');
  const image = source.image as Record<string, unknown>; const imageKeys = ['sha256', 'mediaType', 'byteLength', 'width', 'height'];
  if (!image || typeof image !== 'object' || Array.isArray(image) || Object.keys(image).sort().join('\0') !== imageKeys.sort().join('\0') || !isHash(String(image.sha256)) || image.mediaType !== 'image/png' || ![image.byteLength, image.width, image.height].every((number) => Number.isSafeInteger(number) && Number(number) > 0)) throw new GeneratedMaterialLibraryError('material image schema is invalid', 'material-entry-schema-invalid');
  return { schemaVersion: 'generated-material-entry-1', entryId: String(source.entryId), image: image as GeneratedMaterialEntryV1['image'], source: parseSource(source.source), userPrompt: String(source.userPrompt), createdAt: validTime(String(source.createdAt)) };
}
function parseSource(value: unknown): GeneratedMaterialSource {
  const source = value as Record<string, unknown>; const keys = ['kind', 'draftId', 'componentId', 'revisionId', 'masterId', 'generationEvidenceRef'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || !['generated-master', 'generated-component'].includes(String(source.kind)) || !isUuid(String(source.draftId)) || (source.componentId !== null && !isComponentId(String(source.componentId))) || (source.revisionId !== null && !isUuid(String(source.revisionId))) || (source.masterId !== null && !isUuid(String(source.masterId))) || !/^generation-evidence:sha256-[a-f0-9]{64}$/u.test(String(source.generationEvidenceRef))) throw new GeneratedMaterialLibraryError('material source schema is invalid', 'material-source-schema-invalid');
  if ((source.kind === 'generated-component') !== (source.componentId !== null && source.revisionId !== null && source.masterId === null)) throw new GeneratedMaterialLibraryError('component material source is inconsistent', 'material-source-schema-invalid');
  if ((source.kind === 'generated-master') !== (source.componentId === null && source.revisionId === null && source.masterId !== null)) throw new GeneratedMaterialLibraryError('master material source is inconsistent', 'material-source-schema-invalid');
  return source as GeneratedMaterialSource;
}
function parsePointer(value: unknown) { const source = value as Record<string, unknown>; if (!source || Object.keys(source).sort().join('\0') !== ['schemaVersion', 'key', 'entryId'].sort().join('\0') || source.schemaVersion !== 'generated-material-idempotency-1' || !isHash(String(source.key)) || !isUuid(String(source.entryId))) throw new GeneratedMaterialLibraryError('material idempotency pointer is invalid', 'material-idempotency-invalid'); return { entryId: String(source.entryId) }; }
function writeAtomic(filename: string, value: unknown, parse: (value: unknown) => unknown) { const temporary = `${filename}.${randomUUID()}.tmp`; const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8'); writeFlushed(temporary, bytes); parse(JSON.parse(fs.readFileSync(temporary, 'utf8'))); fs.renameSync(temporary, filename); }
function writeFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function hashBytes(bytes: Uint8Array) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function validTime(value?: string) { const result = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(result)) || !result.endsWith('Z')) throw new GeneratedMaterialLibraryError('material time is invalid', 'material-time-invalid'); return result; }
function isHash(value: string) { return /^sha256-[a-f0-9]{64}$/u.test(value); }
function isUuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function isComponentId(value: string) { return isUuid(value) || isHash(value); }
function safeRoot(value: string) { const root = path.resolve(value); if (root === path.parse(root).root) throw new GeneratedMaterialLibraryError('material root is too broad', 'material-root-invalid'); return root; }
function contained(root: string, target: string) { const relative = path.relative(path.resolve(root), path.resolve(target)); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new GeneratedMaterialLibraryError('material path escaped root', 'material-path-boundary'); return path.resolve(target); }
export class GeneratedMaterialLibraryError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
