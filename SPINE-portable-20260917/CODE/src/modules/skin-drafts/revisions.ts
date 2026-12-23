import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { parseComponentRevisionDocumentV1, type ComponentRevisionDocumentV1, type ComponentRevisionSource } from './contracts.ts';
import { DraftArtifactStore, type StoredDraftArtifact } from './artifactStore.ts';
import { DraftRepository } from './repository.ts';
import { preservePromptText } from './prompts.ts';

export type RevisionEvidenceV1 = {
  schemaVersion: 'component-revision-evidence-1';
  revisionId: string;
  draftId: string;
  componentId: string;
  source: ComponentRevisionSource;
  parentRevisionId: string | null;
  fullCanvas: StoredDraftArtifact;
  exportArtifact: StoredDraftArtifact;
  generationEvidenceRef: string | null;
  cutConfirmedByUser: boolean;
  sourceEvidenceRefs: string[];
  editEventsHash: string;
};

export class ComponentRevisionError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export class ComponentRevisionStore {
  readonly drafts: DraftRepository;
  constructor(drafts: DraftRepository) { this.drafts = drafts; }

  createRevision(draftId: string, input: {
    componentId: string;
    source: ComponentRevisionSource;
    parentRevisionId?: string | null;
    fullCanvasBytes: Uint8Array;
    exportBytes: Uint8Array;
    exportBounds: { x: number; y: number; width: number; height: number };
    userPrompt?: string | null;
    generationEvidenceRef?: string | null;
    editEvents?: string[];
    diagnosticCodes?: string[];
    cutConfirmedByUser?: boolean;
    sourceEvidenceRefs?: string[];
    expectedCurrentRevisionId?: string | null;
    now?: string;
  }): { revision: ComponentRevisionDocumentV1; evidence: RevisionEvidenceV1; draftHeadHash: string } {
    const loaded = this.drafts.loadDraft(draftId);
    const state = loaded.draft.componentStates[input.componentId];
    if (!state) throw new ComponentRevisionError('component is outside the pinned template', 'revision-component-pin-mismatch');
    if (input.expectedCurrentRevisionId !== undefined && state.currentRevisionId !== input.expectedCurrentRevisionId) throw new ComponentRevisionError('component head changed', 'revision-stale-head');
    const parentRevisionId = input.parentRevisionId ?? null;
    if (input.source === 'mixed' && !parentRevisionId) throw new ComponentRevisionError('mixed source requires a parent revision', 'revision-mixed-parent-required');
    if (input.source === 'cut' && input.cutConfirmedByUser !== true) throw new ComponentRevisionError('cut-assisted source requires user confirmation', 'revision-cut-confirmation-required');
    if (parentRevisionId) {
      const parent = this.readRevision(draftId, parentRevisionId).revision;
      if (parent.componentId !== input.componentId) throw new ComponentRevisionError('parent revision belongs to another component', 'revision-parent-component-mismatch');
    }
    const userPrompt = input.userPrompt === null || input.userPrompt === undefined ? null : preservePromptText(input.userPrompt, 'revision.userPrompt');
    const generationEvidenceRef = input.generationEvidenceRef ?? null;
    if (input.source === 'model' && !generationEvidenceRef) throw new ComponentRevisionError('model source requires generation evidence', 'revision-model-evidence-required');
    const editEvents = exactStrings(input.editEvents ?? [], 'editEvents');
    const diagnosticCodes = exactStrings(input.diagnosticCodes ?? [], 'diagnosticCodes');
    const sourceEvidenceRefs = exactStrings(input.sourceEvidenceRefs ?? [], 'sourceEvidenceRefs');
    const root = draftRoot(this.drafts.root, draftId);
    const artifacts = new DraftArtifactStore(path.join(root, 'artifacts'));
    const fullCanvas = artifacts.put(input.fullCanvasBytes, 'image/png');
    const exportArtifact = artifacts.put(input.exportBytes, 'image/png');
    const revisionId = randomUUID(); const createdAt = validTime(input.now);
    const revision = parseComponentRevisionDocumentV1({
      schemaVersion: 'component-revision-1', revisionId, draftId, componentId: input.componentId, parentRevisionId,
      source: input.source, fullCanvasArtifactRef: fullCanvas.artifactRef, exportArtifactRef: exportArtifact.artifactRef,
      exportBounds: input.exportBounds, userPrompt, generationEvidenceRef, editEvents, diagnosticCodes,
      acceptanceStatus: 'editing', createdAt,
    });
    const evidence = parseRevisionEvidence({
      schemaVersion: 'component-revision-evidence-1', revisionId, draftId, componentId: input.componentId, source: input.source, parentRevisionId,
      fullCanvas, exportArtifact, generationEvidenceRef, cutConfirmedByUser: input.source === 'cut' ? true : false,
      sourceEvidenceRefs, editEventsHash: hashBytes(Buffer.from(canonicalJson(editEvents), 'utf8')),
    });
    writeRevisionDirectory(root, revision, evidence);
    const updated = this.drafts.updateDraft(draftId, (draft) => {
      const component = draft.componentStates[input.componentId]!;
      component.currentRevisionId = revisionId; component.acceptance = 'editing'; component.lastAction = null; component.skipped = false;
      if (!draft.revisionRefs.includes(`revision:${revisionId}`)) draft.revisionRefs.push(`revision:${revisionId}`);
      draft.updatedAt = createdAt;
    }, {}, 'component-revision-created');
    return { revision, evidence, draftHeadHash: updated.head.current.sha256 };
  }

  readRevision(draftId: string, revisionId: string): { revision: ComponentRevisionDocumentV1; evidence: RevisionEvidenceV1 } {
    if (!isUuid(revisionId)) throw new ComponentRevisionError('revision id is invalid', 'revision-id-invalid');
    const root = revisionRoot(this.drafts.root, draftId, revisionId);
    const revision = parseComponentRevisionDocumentV1(JSON.parse(fs.readFileSync(path.join(root, 'revision.json'), 'utf8')));
    const evidence = parseRevisionEvidence(JSON.parse(fs.readFileSync(path.join(root, 'evidence.json'), 'utf8')));
    if (revision.revisionId !== evidence.revisionId || revision.draftId !== draftId || evidence.draftId !== draftId || revision.componentId !== evidence.componentId || canonicalJson({ source: revision.source, parentRevisionId: revision.parentRevisionId, generationEvidenceRef: revision.generationEvidenceRef }) !== canonicalJson({ source: evidence.source, parentRevisionId: evidence.parentRevisionId, generationEvidenceRef: evidence.generationEvidenceRef })) throw new ComponentRevisionError('revision/evidence identity mismatch', 'revision-evidence-mismatch');
    const artifacts = new DraftArtifactStore(path.join(draftRoot(this.drafts.root, draftId), 'artifacts'), { readOnly: true });
    artifacts.verify(evidence.fullCanvas); artifacts.verify(evidence.exportArtifact);
    if (revision.fullCanvasArtifactRef !== evidence.fullCanvas.artifactRef || revision.exportArtifactRef !== evidence.exportArtifact.artifactRef) throw new ComponentRevisionError('revision artifact refs differ from evidence', 'revision-artifact-evidence-mismatch');
    return { revision, evidence };
  }

  listComponentRevisions(draftId: string, componentId: string, options: { readOnly?: boolean } = {}): Array<{ revision: ComponentRevisionDocumentV1; evidence: RevisionEvidenceV1 }> {
    const loaded = this.drafts.loadDraft(draftId, undefined, options);
    if (!(componentId in loaded.draft.componentStates)) throw new ComponentRevisionError('component is outside the pinned template', 'revision-component-pin-mismatch');
    return loaded.draft.revisionRefs.map((ref) => /^revision:([0-9a-f-]+)$/iu.exec(ref)?.[1]).filter(Boolean).map((id) => this.readRevision(draftId, id!)).filter((entry) => entry.revision.componentId === componentId).sort((a, b) => a.revision.createdAt.localeCompare(b.revision.createdAt) || a.revision.revisionId.localeCompare(b.revision.revisionId));
  }
}

export function parseRevisionEvidence(value: unknown): RevisionEvidenceV1 {
  const source = value as Record<string, unknown>;
  const keys = ['schemaVersion', 'revisionId', 'draftId', 'componentId', 'source', 'parentRevisionId', 'fullCanvas', 'exportArtifact', 'generationEvidenceRef', 'cutConfirmedByUser', 'sourceEvidenceRefs', 'editEventsHash'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'component-revision-evidence-1' || !isUuid(String(source.revisionId)) || !isUuid(String(source.draftId)) || !isComponentId(String(source.componentId)) || !['model', 'cut', 'manual', 'imported', 'mixed', 'original', 'blank'].includes(String(source.source)) || (source.parentRevisionId !== null && !isUuid(String(source.parentRevisionId))) || typeof source.cutConfirmedByUser !== 'boolean' || !Array.isArray(source.sourceEvidenceRefs) || !source.sourceEvidenceRefs.every((entry) => typeof entry === 'string') || !/^sha256-[a-f0-9]{64}$/u.test(String(source.editEventsHash))) throw new ComponentRevisionError('revision evidence schema is invalid', 'revision-evidence-schema-invalid');
  if (source.source === 'mixed' && !source.parentRevisionId) throw new ComponentRevisionError('mixed evidence requires parent', 'revision-mixed-parent-required');
  if (source.source === 'cut' && source.cutConfirmedByUser !== true) throw new ComponentRevisionError('cut evidence requires confirmation', 'revision-cut-confirmation-required');
  return source as RevisionEvidenceV1;
}

function writeRevisionDirectory(draft: string, revision: ComponentRevisionDocumentV1, evidence: RevisionEvidenceV1) { const revisions = path.join(draft, 'revisions'); const stage = path.join(revisions, `.${revision.revisionId}.${randomUUID()}.stage`); const target = path.join(revisions, revision.revisionId); if (fs.existsSync(target)) throw new ComponentRevisionError('revision already exists', 'revision-immutable-conflict'); fs.mkdirSync(stage); try { writeFlushed(path.join(stage, 'revision.json'), Buffer.from(`${canonicalJson(revision)}\n`, 'utf8')); writeFlushed(path.join(stage, 'evidence.json'), Buffer.from(`${canonicalJson(evidence)}\n`, 'utf8')); parseComponentRevisionDocumentV1(JSON.parse(fs.readFileSync(path.join(stage, 'revision.json'), 'utf8'))); parseRevisionEvidence(JSON.parse(fs.readFileSync(path.join(stage, 'evidence.json'), 'utf8'))); fs.renameSync(stage, target); } catch (error) { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); throw error; } }
function exactStrings(values: unknown[], label: string) { if (!Array.isArray(values) || !values.every((entry) => typeof entry === 'string')) throw new ComponentRevisionError(`${label} must contain strings`, `revision-${label.toLocaleLowerCase('en-US')}-invalid`); return [...values] as string[]; }
function writeFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function hashBytes(bytes: Uint8Array) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)) || !time.endsWith('Z')) throw new ComponentRevisionError('revision time invalid', 'revision-time-invalid'); return time; }
function isUuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
function isComponentId(value: string) { return isUuid(value) || /^sha256-[a-f0-9]{64}$/u.test(value); }
function draftRoot(base: string, draftId: string) { if (!isUuid(draftId)) throw new ComponentRevisionError('draft id invalid', 'revision-draft-id-invalid'); return contained(base, path.join(base, draftId)); }
function revisionRoot(base: string, draftId: string, revisionId: string) { return contained(draftRoot(base, draftId), path.join(draftRoot(base, draftId), 'revisions', revisionId)); }
function contained(root: string, target: string) { const relative = path.relative(path.resolve(root), path.resolve(target)); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new ComponentRevisionError('revision path boundary rejected', 'revision-path-boundary'); return path.resolve(target); }
