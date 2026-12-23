import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { renderCut, type CutSelection, type CutTransform, type Rect } from '../image-processing/masks.ts';
import { verifyNormalizedImport, type NormalizedImportEvidence, type SupportedImportMediaType } from '../image-processing/normalizeImport.ts';
import { DraftArtifactStore, type StoredDraftArtifact } from './artifactStore.ts';
import { DraftRepository } from './repository.ts';
import { ComponentRevisionStore } from './revisions.ts';

export type CutSpec = { selection: CutSelection; transform: CutTransform; outputCanvas: Rect };
export type CutMaskState = { enabled: boolean; inverted: boolean; usage: 'disabled' | 'local-preprocess-and-postprocess'; artifact: StoredDraftArtifact | null; sourceRef: string | null; placement: Rect | null };
export type CutCandidateRevisionV1 = {
  schemaVersion: 'component-cut-candidate-1'; cutRevisionId: string; draftId: string; componentId: string; parentCutRevisionId: string | null;
  sourceRole: 'full-canvas' | 'component'; original: StoredDraftArtifact; normalizedRgba: StoredDraftArtifact; normalization: NormalizedImportEvidence;
  spec: CutSpec; mask: CutMaskState; fullCanvas: StoredDraftArtifact | null; exportArtifact: StoredDraftArtifact | null; exportBounds: Rect | null;
  fullCanvasRgbaHash: string | null; exportRgbaHash: string | null; hiddenRgbPixelCount: number; diagnosticCodes: string[]; createdAt: string;
};

export class CutCandidateError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export class CutCandidateStore {
  readonly drafts: DraftRepository;
  constructor(drafts: DraftRepository) { this.drafts = drafts; }

  importSource(draftId: string, componentId: string, input: { sourceBytes: Uint8Array; mediaType: SupportedImportMediaType; normalizedPngBytes: Uint8Array; sourceRole: 'full-canvas' | 'component'; spec: CutSpec; expectedCutRevisionId?: string | null; now?: string }) {
    this.assertComponent(draftId, componentId); const current = this.readCurrent(draftId, componentId); expectHead(current?.cutRevisionId ?? null, input.expectedCutRevisionId);
    const verified = verifyNormalizedImport(input.sourceBytes, input.mediaType, input.normalizedPngBytes); const artifacts = this.artifacts(draftId); const original = artifacts.put(input.sourceBytes, input.mediaType); const normalizedRgba = artifacts.put(verified.pngBytes, 'image/png');
    const revision = this.commit({ schemaVersion: 'component-cut-candidate-1', cutRevisionId: '', draftId, componentId, parentCutRevisionId: current?.cutRevisionId ?? null, sourceRole: input.sourceRole, original, normalizedRgba, normalization: verified.evidence, spec: parseSpec(input.spec), mask: { enabled: false, inverted: false, usage: 'disabled', artifact: null, sourceRef: null, placement: null }, fullCanvas: null, exportArtifact: null, exportBounds: null, fullCanvasRgbaHash: null, exportRgbaHash: null, hiddenRgbPixelCount: 0, diagnosticCodes: ['cut-awaiting-preview', 'occluded-pixels-not-recoverable-warning'], createdAt: validTime(input.now) });
    return { revision };
  }

  render(draftId: string, componentId: string, input: { spec: CutSpec; mask?: { enabled: boolean; inverted: boolean; normalizedPngBytes?: Uint8Array | null; sourceRef?: string | null; placement?: Rect | null }; expectedCutRevisionId: string; now?: string }) {
    this.assertComponent(draftId, componentId); const current = this.requireCurrent(draftId, componentId); expectHead(current.cutRevisionId, input.expectedCutRevisionId); const artifacts = this.artifacts(draftId); const source = artifacts.read(current.normalizedRgba.artifactRef); const spec = parseSpec(input.spec);
    let maskArtifact = current.mask.artifact; let maskBytes: Uint8Array | null = null; const enabled = input.mask?.enabled === true; const inverted = input.mask?.inverted === true; const placement = enabled ? parseRect(input.mask?.placement, 'mask placement') : null; const sourceRef = enabled ? input.mask?.sourceRef ?? current.mask.sourceRef : null;
    if (enabled && input.mask?.normalizedPngBytes) maskArtifact = artifacts.put(input.mask.normalizedPngBytes, 'image/png');
    if (enabled) { if (!maskArtifact) throw new CutCandidateError('enabled mask has no artifact', 'cut-mask-artifact-required'); maskBytes = artifacts.read(maskArtifact.artifactRef).bytes; }
    const template = this.drafts.readTemplateSnapshot(draftId); const rendered = renderCut({ sourcePngBytes: source.bytes, selection: spec.selection, transform: spec.transform, outputCanvas: spec.outputCanvas, psdMask: enabled ? { enabled: true, inverted, normalizedPngBytes: maskBytes!, placement: placement! } : null, documentCanvas: template.canvas });
    const fullCanvas = artifacts.put(rendered.fullCanvasPngBytes, 'image/png'); const exportArtifact = artifacts.put(rendered.exportPngBytes, 'image/png');
    const revision = this.commit({ ...current, cutRevisionId: '', parentCutRevisionId: current.cutRevisionId, spec, mask: { enabled, inverted, usage: rendered.maskUsage, artifact: enabled ? maskArtifact : null, sourceRef, placement }, fullCanvas, exportArtifact, exportBounds: rendered.exportBounds, fullCanvasRgbaHash: rendered.fullCanvasRgbaHash, exportRgbaHash: rendered.exportRgbaHash, hiddenRgbPixelCount: rendered.hiddenRgbPixelCount, diagnosticCodes: rendered.diagnostics, createdAt: validTime(input.now) });
    return { revision };
  }

  confirm(draftId: string, componentId: string, input: { expectedCutRevisionId: string; expectedCurrentRevisionId?: string | null; now?: string }) {
    const candidate = this.requireCurrent(draftId, componentId); expectHead(candidate.cutRevisionId, input.expectedCutRevisionId); if (!candidate.fullCanvas || !candidate.exportArtifact || !candidate.exportBounds) throw new CutCandidateError('cut must be rendered before confirmation', 'cut-preview-required');
    const artifacts = this.artifacts(draftId); const revisions = new ComponentRevisionStore(this.drafts); const created = revisions.createRevision(draftId, { componentId, source: 'cut', fullCanvasBytes: artifacts.read(candidate.fullCanvas.artifactRef).bytes, exportBytes: artifacts.read(candidate.exportArtifact.artifactRef).bytes, exportBounds: candidate.exportBounds, cutConfirmedByUser: true, editEvents: [`selection:${canonicalJson(candidate.spec.selection)}`, `transform:${canonicalJson(candidate.spec.transform)}`, `canvas:${canonicalJson(candidate.spec.outputCanvas)}`, `mask:${canonicalJson({ enabled: candidate.mask.enabled, inverted: candidate.mask.inverted, usage: candidate.mask.usage, placement: candidate.mask.placement })}`], diagnosticCodes: candidate.diagnosticCodes, sourceEvidenceRefs: [`cut-candidate:${candidate.cutRevisionId}`, candidate.original.artifactRef, candidate.normalizedRgba.artifactRef, ...(candidate.mask.artifact ? [candidate.mask.artifact.artifactRef] : [])], expectedCurrentRevisionId: input.expectedCurrentRevisionId, now: input.now });
    return { candidate, ...created };
  }

  readCurrent(draftId: string, componentId: string): CutCandidateRevisionV1 | null { this.assertComponent(draftId, componentId); const root = this.componentRoot(draftId, componentId); cleanup(root); const headFile = path.join(root, 'head.json'); if (!fs.existsSync(headFile)) return null; const head = JSON.parse(fs.readFileSync(headFile, 'utf8')); if (head.schemaVersion !== 'component-cut-head-1' || !/^sha256-[a-f0-9]{64}$/u.test(String(head.currentCutRevisionId))) throw new CutCandidateError('cut head is invalid', 'cut-head-invalid'); return this.readRevision(draftId, componentId, head.currentCutRevisionId); }
  list(draftId: string, componentId: string) { const current = this.readCurrent(draftId, componentId); if (!current) return []; const revisions = path.join(this.componentRoot(draftId, componentId), 'revisions'); return fs.readdirSync(revisions).filter((entry) => /^sha256-[a-f0-9]{64}\.json$/u.test(entry)).sort().map((entry) => this.readRevision(draftId, componentId, entry.replace(/\.json$/u, ''))); }

  private readRevision(draftId: string, componentId: string, cutRevisionId: string) { const filename = path.join(this.componentRoot(draftId, componentId), 'revisions', `${cutRevisionId}.json`); const bytes = fs.readFileSync(filename); const parsed = parseCandidate(JSON.parse(bytes.toString('utf8'))); const expectedId = candidateId({ ...parsed, cutRevisionId: '' }); if (expectedId !== cutRevisionId) throw new CutCandidateError('cut revision hash differs', 'cut-revision-hash-mismatch'); if (parsed.draftId !== draftId || parsed.componentId !== componentId || parsed.cutRevisionId !== cutRevisionId) throw new CutCandidateError('cut revision identity differs', 'cut-revision-identity-mismatch'); for (const pointer of [parsed.original, parsed.normalizedRgba, parsed.mask.artifact, parsed.fullCanvas, parsed.exportArtifact].filter(Boolean) as StoredDraftArtifact[]) this.artifacts(draftId).verify(pointer); return parsed; }
  private requireCurrent(draftId: string, componentId: string) { const current = this.readCurrent(draftId, componentId); if (!current) throw new CutCandidateError('cut candidate does not exist', 'cut-candidate-not-found'); return current; }
  private commit(candidate: CutCandidateRevisionV1) { const root = this.componentRoot(candidate.draftId, candidate.componentId); fs.mkdirSync(path.join(root, 'revisions'), { recursive: true }); const withoutId = { ...candidate, cutRevisionId: '' }; const cutRevisionId = candidateId(withoutId); const revision = { ...withoutId, cutRevisionId }; const revisionBytes = Buffer.from(`${canonicalJson(revision)}\n`, 'utf8'); const target = path.join(root, 'revisions', `${cutRevisionId}.json`); if (!fs.existsSync(target)) writeAtomic(target, revisionBytes); else if (!fs.readFileSync(target).equals(revisionBytes)) throw new CutCandidateError('immutable cut revision differs', 'cut-immutable-conflict'); writeAtomic(path.join(root, 'head.json'), Buffer.from(`${canonicalJson({ schemaVersion: 'component-cut-head-1', currentCutRevisionId: cutRevisionId })}\n`, 'utf8')); return parseCandidate(revision); }
  private artifacts(draftId: string) { return new DraftArtifactStore(path.join(this.drafts.root, draftId, 'artifacts')); }
  private componentRoot(draftId: string, componentId: string) { if (!isUuid(draftId) || !/^sha256-[a-f0-9]{64}$/u.test(componentId)) throw new CutCandidateError('cut identity is invalid', 'cut-identity-invalid'); const draftRoot = path.resolve(this.drafts.root, draftId); const root = path.resolve(draftRoot, 'cuts', componentId); if (!root.startsWith(`${draftRoot}${path.sep}`)) throw new CutCandidateError('cut path escaped draft', 'cut-path-boundary'); fs.mkdirSync(root, { recursive: true }); return root; }
  private assertComponent(draftId: string, componentId: string) { const draft = this.drafts.loadDraft(draftId).draft; if (!(componentId in draft.componentStates)) throw new CutCandidateError('component is outside pinned template', 'cut-component-pin-mismatch'); }
}

function parseCandidate(value: unknown): CutCandidateRevisionV1 { const source = value as CutCandidateRevisionV1; if (!source || source.schemaVersion !== 'component-cut-candidate-1' || !/^sha256-[a-f0-9]{64}$/u.test(source.cutRevisionId) || !isUuid(source.draftId) || !/^sha256-[a-f0-9]{64}$/u.test(source.componentId) || !['full-canvas', 'component'].includes(source.sourceRole) || !source.original?.artifactRef || !source.normalizedRgba?.artifactRef || !Array.isArray(source.diagnosticCodes) || !source.diagnosticCodes.every((entry) => typeof entry === 'string')) throw new CutCandidateError('cut candidate schema is invalid', 'cut-candidate-schema-invalid'); source.spec = parseSpec(source.spec); return source; }
function parseSpec(value: CutSpec): CutSpec { if (!value || !value.selection || !value.transform || !value.outputCanvas) throw new CutCandidateError('cut spec is invalid', 'cut-spec-invalid'); return structuredClone(value); }
function parseRect(value: Rect | null | undefined, label: string): Rect { if (!value || ![value.x, value.y, value.width, value.height].every((entry) => typeof entry === 'number' && Number.isFinite(entry)) || value.width <= 0 || value.height <= 0) throw new CutCandidateError(`${label} is invalid`, 'cut-bounds-invalid'); return { ...value }; }
function expectHead(actual: string | null, expected: string | null | undefined) { if (expected !== undefined && expected !== actual) throw new CutCandidateError('cut head changed', 'cut-head-conflict'); }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)) || !time.endsWith('Z')) throw new CutCandidateError('cut time invalid', 'cut-time-invalid'); return time; }
function hash(bytes: Uint8Array) { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function candidateId(candidateWithoutId: CutCandidateRevisionV1) { return hash(Buffer.from(`${canonicalJson(candidateWithoutId)}\n`, 'utf8')); }
function writeAtomic(target: string, bytes: Buffer) { const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`; const handle = fs.openSync(temporary, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } try { fs.renameSync(temporary, target); } catch (error) { if (fs.existsSync(temporary)) fs.rmSync(temporary); throw error; } }
function cleanup(root: string) { if (!fs.existsSync(root)) return; for (const entry of fs.readdirSync(root)) if (entry.includes('.tmp')) fs.rmSync(path.join(root, entry), { force: true, recursive: true }); }
function isUuid(value: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value); }
