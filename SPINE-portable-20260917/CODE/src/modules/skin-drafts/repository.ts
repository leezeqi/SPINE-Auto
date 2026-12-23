import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { parseTemplateManifestV1, type TemplateManifestV1 } from '../template-index/contracts.ts';
import { parseSkinDraftV1, type SkinDraftV1 } from './contracts.ts';
import { DraftArtifactStore, type StoredDraftArtifact } from './artifactStore.ts';
import { assertPromptBytesPreserved, preservePromptText } from './prompts.ts';

export type DraftHeadPointer = { artifactRef: string; sha256: string; byteLength: number };
export type DraftHeadV1 = { schemaVersion: 'draft-head-1'; draftId: string; sequence: number; current: DraftHeadPointer; previous: DraftHeadPointer | null };
export type MasterImportRecordV1 = { schemaVersion: 'design-master-import-1'; masterId: string; draftId: string; original: StoredDraftArtifact; normalizedRgba: StoredDraftArtifact; createdAt: string };
export type DraftCrashPoint = 'after-temp-write' | 'after-reread' | 'after-snapshot-rename' | 'after-head-update';

export class DraftRepositoryError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export class DraftRepository {
  readonly root: string;
  constructor(root: string) {
    this.root = safeRoot(root);
    fs.mkdirSync(this.root, { recursive: true });
  }

  createDraft(input: { templateManifest: unknown; title: string; now?: string }): { draft: SkinDraftV1; head: DraftHeadV1 } {
    const template = parseTemplateManifestV1(input.templateManifest);
    const now = validNow(input.now);
    const draftId = randomUUID();
    const root = this.draftRoot(draftId);
    fs.mkdirSync(root, { recursive: false });
    for (const directory of ['snapshots', 'artifacts', 'masters', 'revisions', 'mappings', 'jobs', 'previews']) fs.mkdirSync(path.join(root, directory));
    const templateBytes = Buffer.from(`${canonicalJson(template)}\n`, 'utf8');
    writeAtomicVerified(path.join(root, 'template-snapshot.json'), templateBytes, (bytes) => parseTemplateManifestV1(JSON.parse(bytes.toString('utf8'))));
    const componentStates = Object.fromEntries(template.components.map((component) => [component.componentId, { currentRevisionId: null, acceptedRevisionId: null, acceptance: null, lastAction: null, skipped: false }]));
    const draft = parseSkinDraftV1({
      schemaVersion: 'skin-draft-1', draftId,
      templatePin: { templateKey: template.templateKey, templateFingerprint: template.templateFingerprint, mappingRevisionId: template.mappingRevisionId },
      title: String(input.title), masterPrompt: '', componentPromptDrafts: {}, designMasters: [], activeDesignMasterId: null,
      componentStates, revisionRefs: [], generationEvidenceRefs: [], jobRefs: [], createdAt: now, updatedAt: now,
    });
    const head = this.commitSnapshot(root, draft, null, {});
    appendEvent(root, { schemaVersion: 'draft-event-1', event: 'draft-created', sequence: head.sequence, draftHash: head.current.sha256, at: now });
    return { draft, head };
  }

  listDrafts(options: { readOnly?: boolean } = {}): Array<{ draftId: string; title: string; templatePin: SkinDraftV1['templatePin']; updatedAt: string; recovery: string }> {
    const result = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isUuidV4(entry.name)) continue;
      try { const loaded = this.loadDraft(entry.name, undefined, options); result.push({ draftId: loaded.draft.draftId, title: loaded.draft.title, templatePin: loaded.draft.templatePin, updatedAt: loaded.draft.updatedAt, recovery: loaded.recovery }); }
      catch { /* A damaged draft remains on disk and is omitted from launchable results. */ }
    }
    return result.sort((a, b) => a.draftId.localeCompare(b.draftId, 'en'));
  }

  loadDraft(draftId: string, currentPin?: SkinDraftV1['templatePin'], options: { readOnly?: boolean } = {}): { draft: SkinDraftV1; head: DraftHeadV1; recovery: string; pinStatus: 'current' | 'conflict'; pinConflict: null | { stored: SkinDraftV1['templatePin']; current: SkinDraftV1['templatePin'] } } {
    const recovered = this.recoverDraft(draftId, options);
    const draft = this.readPointer(this.draftRoot(draftId), recovered.head.current);
    const conflict = currentPin && canonicalJson(currentPin) !== canonicalJson(draft.templatePin) ? { stored: draft.templatePin, current: currentPin } : null;
    return { draft, head: recovered.head, recovery: recovered.recovery, pinStatus: conflict ? 'conflict' : 'current', pinConflict: conflict };
  }

  closeDraft(draftId: string): { draftId: string; headHash: string } { const loaded = this.loadDraft(draftId); return { draftId, headHash: loaded.head.current.sha256 }; }

  saveMasterPrompt(draftId: string, masterPrompt: unknown, options: { now?: string; crashPoint?: DraftCrashPoint; expectedCurrentHeadHash?: string } = {}) {
    const exact = preservePromptText(masterPrompt, 'masterPrompt');
    return this.updateDraft(draftId, (draft) => { draft.masterPrompt = exact; draft.updatedAt = validNow(options.now); }, options, 'master-prompt-saved');
  }

  saveComponentPrompt(draftId: string, componentId: string, componentPrompt: unknown, repairPrompt: unknown, options: { now?: string; crashPoint?: DraftCrashPoint; expectedCurrentHeadHash?: string } = {}) {
    const component = preservePromptText(componentPrompt, 'componentPrompt');
    const repair = preservePromptText(repairPrompt, 'repairPrompt');
    return this.updateDraft(draftId, (draft) => {
      if (!(componentId in draft.componentStates)) throw new DraftRepositoryError('component is outside the pinned template', 'draft-component-pin-mismatch');
      const updatedAt = validNow(options.now);
      draft.componentPromptDrafts[componentId] = { componentId, componentPrompt: component, repairPrompt: repair, updatedAt };
      draft.updatedAt = updatedAt;
    }, options, 'component-prompt-saved');
  }

  importPngDesignMaster(draftId: string, input: { sourceBytes: Uint8Array; userPrompt?: string | null; now?: string; crashPoint?: DraftCrashPoint }) {
    const decoded = decodeStrictRgbaPng(input.sourceBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: false });
    const normalized = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
    return this.importDesignMaster(draftId, { sourceBytes: input.sourceBytes, sourceMediaType: 'image/png', normalizedPngBytes: normalized, userPrompt: input.userPrompt, now: input.now, crashPoint: input.crashPoint });
  }

  importDesignMaster(draftId: string, input: { sourceBytes: Uint8Array; sourceMediaType: 'image/png' | 'image/jpeg' | 'image/webp'; normalizedPngBytes: Uint8Array; userPrompt?: string | null; now?: string; crashPoint?: DraftCrashPoint; expectedCurrentHeadHash?: string }) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(input.sourceMediaType)) throw new DraftRepositoryError('master media type is unsupported', 'draft-master-media-type-unsupported');
    if (input.expectedCurrentHeadHash !== undefined && this.loadDraft(draftId).head.current.sha256 !== input.expectedCurrentHeadHash) throw new DraftRepositoryError('draft head changed before import', 'draft-head-conflict');
    const decoded = decodeStrictRgbaPng(input.normalizedPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: false });
    const normalized = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
    const root = this.draftRoot(draftId);
    const store = new DraftArtifactStore(path.join(root, 'artifacts'));
    const original = store.put(input.sourceBytes, input.sourceMediaType);
    const normalizedRgba = store.put(normalized, 'image/png');
    const masterId = randomUUID(); const now = validNow(input.now);
    const record: MasterImportRecordV1 = { schemaVersion: 'design-master-import-1', masterId, draftId, original, normalizedRgba, createdAt: now };
    writeAtomicVerified(path.join(root, 'masters', `${masterId}.json`), Buffer.from(`${canonicalJson(record)}\n`, 'utf8'), parseMasterImportRecord);
    const userPrompt = input.userPrompt === null || input.userPrompt === undefined ? null : preservePromptText(input.userPrompt, 'userPrompt');
    const committed = this.updateDraft(draftId, (draft) => {
      draft.designMasters.push({ masterId, draftId, source: 'imported', artifactRef: normalizedRgba.artifactRef, generationRequestRef: null, userPrompt, alignment: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, flipX: false }, alignmentConfirmedByUser: false, createdAt: now });
      draft.activeDesignMasterId = masterId; draft.updatedAt = now;
    }, { crashPoint: input.crashPoint, expectedCurrentHeadHash: input.expectedCurrentHeadHash }, 'design-master-imported');
    return { ...committed, master: record };
  }

  importGeneratedDesignMaster(draftId: string, input: { pngBytes: Uint8Array; userPrompt: unknown; generationEvidenceRef: string; now?: string }) {
    if (!/^generation-evidence:sha256-[a-f0-9]{64}$/u.test(input.generationEvidenceRef)) throw new DraftRepositoryError('generated master evidence ref is invalid', 'draft-master-generation-evidence-invalid');
    const decoded = decodeStrictRgbaPng(input.pngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: false });
    const normalized = encodeStrictRgbaPng({ width: decoded.width, height: decoded.height, alphaMode: 'straight', rgba: decoded.rgba });
    const root = this.draftRoot(draftId); const store = new DraftArtifactStore(path.join(root, 'artifacts'));
    const original = store.put(input.pngBytes, 'image/png'); const normalizedRgba = store.put(normalized, 'image/png');
    const masterId = randomUUID(); const now = validNow(input.now); const userPrompt = preservePromptText(input.userPrompt, 'userPrompt');
    const record: MasterImportRecordV1 = { schemaVersion: 'design-master-import-1', masterId, draftId, original, normalizedRgba, createdAt: now };
    writeAtomicVerified(path.join(root, 'masters', `${masterId}.json`), Buffer.from(`${canonicalJson(record)}\n`, 'utf8'), parseMasterImportRecord);
    const committed = this.updateDraft(draftId, (draft) => {
      draft.designMasters.push({ masterId, draftId, source: 'model', artifactRef: normalizedRgba.artifactRef, generationRequestRef: input.generationEvidenceRef, userPrompt, alignment: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, flipX: false }, alignmentConfirmedByUser: false, createdAt: now });
      draft.activeDesignMasterId = masterId; draft.updatedAt = now;
    }, {}, 'design-master-generated');
    return { ...committed, master: record };
  }

  saveMasterAlignment(draftId: string, masterId: string, alignmentValue: unknown, confirmedValue: unknown, options: { now?: string; expectedCurrentHeadHash?: string } = {}) {
    if (!isUuidV4(masterId)) throw new DraftRepositoryError('master id is invalid', 'draft-master-id-invalid'); const alignment = parseAlignment(alignmentValue); if (typeof confirmedValue !== 'boolean') throw new DraftRepositoryError('alignment confirmation is invalid', 'draft-master-alignment-invalid');
    return this.updateDraft(draftId, (draft) => { const master = draft.designMasters.find((entry) => entry.masterId === masterId); if (!master) throw new DraftRepositoryError('master does not exist', 'draft-master-not-found'); master.alignment = alignment; master.alignmentConfirmedByUser = confirmedValue; draft.updatedAt = validNow(options.now); }, options, 'design-master-alignment-saved');
  }

  readMasterImport(draftId: string, masterId: string): MasterImportRecordV1 { if (!isUuidV4(masterId)) throw new DraftRepositoryError('master id is invalid', 'draft-master-id-invalid'); return parseMasterImportRecord(fs.readFileSync(path.join(this.draftRoot(draftId), 'masters', `${masterId}.json`))); }
  readArtifact(draftId: string, artifactRef: string) { return new DraftArtifactStore(path.join(this.draftRoot(draftId), 'artifacts'), { readOnly: true }).read(artifactRef); }
  readTemplateSnapshot(draftId: string): TemplateManifestV1 { return parseTemplateManifestV1(JSON.parse(fs.readFileSync(path.join(this.draftRoot(draftId), 'template-snapshot.json'), 'utf8'))); }

  updateDraft(draftId: string, mutate: (draft: SkinDraftV1) => void, options: { crashPoint?: DraftCrashPoint; expectedCurrentHeadHash?: string } = {}, event: string) {
    const loaded = this.loadDraft(draftId); const next = structuredClone(loaded.draft); mutate(next); const parsed = parseSkinDraftV1(next);
    if (options.expectedCurrentHeadHash !== undefined && options.expectedCurrentHeadHash !== loaded.head.current.sha256) throw new DraftRepositoryError('draft head changed before save', 'draft-head-conflict');
    const head = this.commitSnapshot(this.draftRoot(draftId), parsed, loaded.head, options);
    appendEvent(this.draftRoot(draftId), { schemaVersion: 'draft-event-1', event, sequence: head.sequence, draftHash: head.current.sha256, at: parsed.updatedAt });
    return { draft: parsed, head };
  }

  recoverDraft(draftId: string, options: { readOnly?: boolean } = {}): { head: DraftHeadV1; recovery: string } {
    const root = this.draftRoot(draftId);
    if (!fs.existsSync(root)) throw new DraftRepositoryError('draft does not exist', 'draft-not-found');
    if (!options.readOnly) removeTemporaryEntries(root);
    const current = tryReadHead(path.join(root, 'draft-head.json'));
    if (current && this.pointerValid(root, current.current)) { if (!options.readOnly) this.syncMirror(root, current); return { head: current, recovery: 'clean' }; }
    const previous = tryReadHead(path.join(root, 'draft-head.previous.json'));
    if (previous && this.pointerValid(root, previous.current)) {
      if (options.readOnly) return { head: previous, recovery: 'previous-head-read-only' };
      writeAtomicVerified(path.join(root, 'draft-head.json'), Buffer.from(`${canonicalJson(previous)}\n`, 'utf8'), parseDraftHead);
      this.syncMirror(root, previous);
      appendEvent(root, { schemaVersion: 'draft-event-1', event: 'recovered-previous-head', sequence: previous.sequence, draftHash: previous.current.sha256, at: new Date().toISOString() });
      return { head: previous, recovery: 'recovered-previous-head' };
    }
    throw new DraftRepositoryError('no valid draft head is recoverable', 'draft-head-unrecoverable');
  }

  private commitSnapshot(root: string, draft: SkinDraftV1, previous: DraftHeadV1 | null, options: { crashPoint?: DraftCrashPoint }): DraftHeadV1 {
    const bytes = Buffer.from(`${canonicalJson(parseSkinDraftV1(draft))}\n`, 'utf8');
    const sha256 = hashBytes(bytes); const pointer = { artifactRef: `snapshot:${sha256}`, sha256, byteLength: bytes.length };
    const temporary = path.join(root, 'snapshots', `.${sha256}.${randomUUID()}.tmp`);
    writeFileFlushed(temporary, bytes);
    crash(options.crashPoint, 'after-temp-write');
    const reread = fs.readFileSync(temporary); parseSkinDraftV1(JSON.parse(reread.toString('utf8'))); if (hashBytes(reread) !== sha256) throw new DraftRepositoryError('snapshot reread hash mismatch', 'draft-snapshot-reread-mismatch');
    crash(options.crashPoint, 'after-reread');
    const snapshot = path.join(root, 'snapshots', `${sha256}.json`);
    if (fs.existsSync(snapshot)) { if (!fs.readFileSync(snapshot).equals(bytes)) throw new DraftRepositoryError('snapshot hash collision', 'draft-snapshot-hash-collision'); fs.rmSync(temporary); }
    else fs.renameSync(temporary, snapshot);
    crash(options.crashPoint, 'after-snapshot-rename');
    const head = parseDraftHead({ schemaVersion: 'draft-head-1', draftId: draft.draftId, sequence: (previous?.sequence ?? 0) + 1, current: pointer, previous: previous?.current ?? null });
    if (previous) writeAtomicVerified(path.join(root, 'draft-head.previous.json'), Buffer.from(`${canonicalJson(previous)}\n`, 'utf8'), parseDraftHead);
    writeAtomicVerified(path.join(root, 'draft-head.json'), Buffer.from(`${canonicalJson(head)}\n`, 'utf8'), parseDraftHead);
    crash(options.crashPoint, 'after-head-update');
    this.syncMirror(root, head);
    return head;
  }

  private pointerValid(root: string, pointer: DraftHeadPointer): boolean { try { this.readPointer(root, pointer); return true; } catch { return false; } }
  private readPointer(root: string, pointer: DraftHeadPointer): SkinDraftV1 { const match = /^snapshot:(sha256-[a-f0-9]{64})$/u.exec(pointer.artifactRef); if (!match || match[1] !== pointer.sha256) throw new DraftRepositoryError('snapshot pointer invalid', 'draft-snapshot-pointer-invalid'); const filename = contained(root, path.join(root, 'snapshots', `${pointer.sha256}.json`)); const bytes = fs.readFileSync(filename); if (bytes.length !== pointer.byteLength || hashBytes(bytes) !== pointer.sha256) throw new DraftRepositoryError('snapshot integrity invalid', 'draft-snapshot-integrity-invalid'); return parseSkinDraftV1(JSON.parse(bytes.toString('utf8'))); }
  private syncMirror(root: string, head: DraftHeadV1) { const draft = this.readPointer(root, head.current); writeAtomicVerified(path.join(root, 'draft.json'), Buffer.from(`${canonicalJson(draft)}\n`, 'utf8'), (bytes) => parseSkinDraftV1(JSON.parse(bytes.toString('utf8')))); }
  private draftRoot(draftId: string) { if (!isUuidV4(draftId)) throw new DraftRepositoryError('draft id is invalid', 'draft-id-invalid'); return contained(this.root, path.join(this.root, draftId)); }
}

export function parseDraftHead(value: unknown): DraftHeadV1 { const parsed = Buffer.isBuffer(value) || value instanceof Uint8Array ? JSON.parse(Buffer.from(value).toString('utf8')) : value; if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).sort().join('\0') !== ['current', 'draftId', 'previous', 'schemaVersion', 'sequence'].sort().join('\0') || parsed.schemaVersion !== 'draft-head-1' || !isUuidV4(parsed.draftId) || !Number.isSafeInteger(parsed.sequence) || parsed.sequence < 1) throw new DraftRepositoryError('draft head schema invalid', 'draft-head-schema-invalid'); return { schemaVersion: 'draft-head-1', draftId: parsed.draftId, sequence: parsed.sequence, current: parsePointer(parsed.current), previous: parsed.previous === null ? null : parsePointer(parsed.previous) }; }
function parsePointer(value: unknown): DraftHeadPointer { const parsed = value as Record<string, unknown>; if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).sort().join('\0') !== ['artifactRef', 'byteLength', 'sha256'].sort().join('\0') || typeof parsed.artifactRef !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(String(parsed.sha256)) || !Number.isSafeInteger(parsed.byteLength) || Number(parsed.byteLength) < 1) throw new DraftRepositoryError('draft pointer schema invalid', 'draft-pointer-schema-invalid'); return { artifactRef: parsed.artifactRef, sha256: String(parsed.sha256), byteLength: Number(parsed.byteLength) }; }
function parseMasterImportRecord(value: unknown): MasterImportRecordV1 { const parsed = Buffer.isBuffer(value) || value instanceof Uint8Array ? JSON.parse(Buffer.from(value).toString('utf8')) : value as Record<string, unknown>; if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).sort().join('\0') !== ['createdAt', 'draftId', 'masterId', 'normalizedRgba', 'original', 'schemaVersion'].sort().join('\0') || parsed.schemaVersion !== 'design-master-import-1' || !isUuidV4(String(parsed.masterId)) || !isUuidV4(String(parsed.draftId))) throw new DraftRepositoryError('master import schema invalid', 'draft-master-import-schema-invalid'); const storePointer = (entry: unknown) => { const source = entry as StoredDraftArtifact; if (source?.schemaVersion !== 'draft-artifact-1') throw new DraftRepositoryError('master artifact schema invalid', 'draft-master-artifact-invalid'); return source; }; return { schemaVersion: 'design-master-import-1', masterId: String(parsed.masterId), draftId: String(parsed.draftId), original: storePointer(parsed.original), normalizedRgba: storePointer(parsed.normalizedRgba), createdAt: validNow(String(parsed.createdAt)) }; }
function parseAlignment(value: unknown) { const source = value as Record<string, unknown>; const keys = ['flipX', 'rotation', 'scaleX', 'scaleY', 'x', 'y']; if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || !['x', 'y', 'scaleX', 'scaleY', 'rotation'].every((key) => typeof source[key] === 'number' && Number.isFinite(source[key])) || typeof source.flipX !== 'boolean') throw new DraftRepositoryError('alignment schema is invalid', 'draft-master-alignment-invalid'); return { x: source.x as number, y: source.y as number, scaleX: source.scaleX as number, scaleY: source.scaleY as number, rotation: source.rotation as number, flipX: source.flipX }; }
function tryReadHead(filename: string): DraftHeadV1 | null { try { return parseDraftHead(fs.readFileSync(filename)); } catch { return null; } }
function writeAtomicVerified(target: string, bytes: Buffer, verify: (bytes: Buffer) => unknown) { const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`; writeFileFlushed(temporary, bytes); const reread = fs.readFileSync(temporary); verify(reread); if (!reread.equals(bytes)) throw new DraftRepositoryError('atomic write reread differs', 'draft-atomic-reread-mismatch'); try { fs.renameSync(temporary, target); } catch (error) { if (fs.existsSync(temporary)) fs.rmSync(temporary); throw error; } }
function writeFileFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function appendEvent(root: string, event: Record<string, unknown>) { const line = Buffer.from(`${canonicalJson(event)}\n`, 'utf8'); const handle = fs.openSync(path.join(root, 'events.ndjson'), 'a'); try { fs.writeFileSync(handle, line); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function removeTemporaryEntries(root: string) { for (const directory of [root, path.join(root, 'snapshots'), path.join(root, 'masters')]) { if (!fs.existsSync(directory)) continue; for (const entry of fs.readdirSync(directory)) if (entry.includes('.tmp')) { const target = contained(root, path.join(directory, entry)); const info = fs.lstatSync(target); if (info.isFile()) fs.rmSync(target); } } }
function validNow(value?: string) { const now = value ?? new Date().toISOString(); if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(now) || Number.isNaN(Date.parse(now))) throw new DraftRepositoryError('timestamp is invalid', 'draft-time-invalid'); return now; }
function crash(actual: DraftCrashPoint | undefined, point: DraftCrashPoint) { if (actual === point) throw new DraftRepositoryError(`simulated interruption at ${point}`, `draft-simulated-crash:${point}`); }
function hashBytes(bytes: Uint8Array) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function isUuidV4(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function safeRoot(value: string) { const resolved = path.resolve(value); if (resolved === path.parse(resolved).root) throw new DraftRepositoryError('draft root is too broad', 'draft-root-invalid'); return resolved; }
function contained(root: string, target: string) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(target); const relative = path.relative(resolvedRoot, resolved); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new DraftRepositoryError('draft path escaped root', 'draft-path-boundary'); return resolved; }
