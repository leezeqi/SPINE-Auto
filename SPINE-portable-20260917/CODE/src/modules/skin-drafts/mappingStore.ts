import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { mappingRevisionBytes, parseMappingRevisionV1, type MappingRevisionV1 } from '../template-index/mapping.ts';
import { projectWorkingTemplateManifest } from '../template-index/workingMapping.ts';
import type { DraftRepository } from './repository.ts';
import { applyDraftMappingCommand, type DraftMappingCommand } from './mappingCommands.ts';

type MappingHead = { schemaVersion: 'draft-mapping-head-1'; draftId: string; baseMappingRevisionId: string; currentMappingRevisionId: string; sequence: number };

export class DraftMappingStore {
  readonly drafts: DraftRepository;
  readonly resolveBase: (templateKey: string, mappingRevisionId: string) => MappingRevisionV1;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(drafts: DraftRepository, resolveBase: (templateKey: string, mappingRevisionId: string) => MappingRevisionV1) { this.drafts = drafts; this.resolveBase = resolveBase; }

  async read(draftId: string) {
    const loaded = this.drafts.loadDraft(draftId);
    const baseManifest = this.drafts.readTemplateSnapshot(draftId);
    const base = this.resolveBase(loaded.draft.templatePin.templateKey, loaded.draft.templatePin.mappingRevisionId);
    const head = this.readHead(draftId, loaded.draft.templatePin.mappingRevisionId);
    const revision = head.sequence === 0 ? base : this.readRevision(draftId, head.currentMappingRevisionId);
    const manifest = await projectWorkingTemplateManifest(baseManifest, revision);
    return { head, revision, manifest };
  }

  apply(draftId: string, command: DraftMappingCommand): Promise<Awaited<ReturnType<DraftMappingStore['read']>>> {
    const prior = this.queues.get(draftId) ?? Promise.resolve();
    const operation = prior.catch(() => undefined).then(async () => {
      const current = await this.read(draftId);
      const next = await applyDraftMappingCommand(current.revision, command);
      this.writeRevision(draftId, next);
      this.writeHead(draftId, { schemaVersion: 'draft-mapping-head-1', draftId, baseMappingRevisionId: current.head.baseMappingRevisionId, currentMappingRevisionId: next.mappingRevisionId, sequence: current.head.sequence + 1 });
      const working = await this.read(draftId); const loaded = this.drafts.loadDraft(draftId); const missing = working.manifest.components.filter((component) => !(component.componentId in loaded.draft.componentStates));
      if (missing.length) this.drafts.updateDraft(draftId, (draft) => { for (const component of missing) draft.componentStates[component.componentId] = { currentRevisionId: null, acceptedRevisionId: null, acceptance: null, lastAction: null, skipped: false }; draft.updatedAt = new Date().toISOString(); }, {}, 'working-mapping-components-synchronized');
      return working;
    });
    const queued = operation.then(() => undefined, () => undefined);
    this.queues.set(draftId, queued);
    void queued.then(() => { if (this.queues.get(draftId) === queued) this.queues.delete(draftId); });
    return operation;
  }

  private mappingRoot(draftId: string) { this.drafts.loadDraft(draftId); return contained(this.drafts.root, path.join(this.drafts.root, draftId, 'mappings')); }
  private readHead(draftId: string, baseMappingRevisionId: string): MappingHead {
    const filename = path.join(this.mappingRoot(draftId), 'head.json');
    if (!fs.existsSync(filename)) return { schemaVersion: 'draft-mapping-head-1', draftId, baseMappingRevisionId, currentMappingRevisionId: baseMappingRevisionId, sequence: 0 };
    const head = parseHead(JSON.parse(fs.readFileSync(filename, 'utf8')));
    if (head.draftId !== draftId || head.baseMappingRevisionId !== baseMappingRevisionId) throw new DraftMappingError('mapping head pin differs from draft', 'mapping-head-pin-conflict');
    return head;
  }
  private readRevision(draftId: string, mappingRevisionId: string) { return parseMappingRevisionV1(JSON.parse(fs.readFileSync(path.join(this.mappingRoot(draftId), mappingRevisionId, 'mapping-revision.json'), 'utf8'))); }
  private writeRevision(draftId: string, revision: MappingRevisionV1) {
    const root = this.mappingRoot(draftId); const finalRoot = contained(root, path.join(root, revision.mappingRevisionId)); const bytes = Buffer.from(mappingRevisionBytes(revision), 'utf8');
    if (fs.existsSync(finalRoot)) { if (!fs.readFileSync(path.join(finalRoot, 'mapping-revision.json')).equals(bytes)) throw new DraftMappingError('immutable mapping revision differs', 'mapping-immutable-conflict'); return; }
    const stage = contained(root, path.join(root, `.${revision.mappingRevisionId}.${randomUUID()}.stage`)); fs.mkdirSync(stage);
    try { writeFlushed(path.join(stage, 'mapping-revision.json'), bytes); parseMappingRevisionV1(JSON.parse(fs.readFileSync(path.join(stage, 'mapping-revision.json'), 'utf8'))); fs.renameSync(stage, finalRoot); }
    catch (error) { if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true }); throw error; }
  }
  private writeHead(draftId: string, head: MappingHead) {
    const root = this.mappingRoot(draftId); const filename = path.join(root, 'head.json'); const temporary = path.join(root, `.head.${randomUUID()}.tmp`); const bytes = Buffer.from(`${canonicalJson(parseHead(head))}\n`, 'utf8');
    writeFlushed(temporary, bytes); parseHead(JSON.parse(fs.readFileSync(temporary, 'utf8'))); fs.renameSync(temporary, filename);
  }
}

export class DraftMappingError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
function parseHead(value: unknown): MappingHead { const source = value as Record<string, unknown>; const keys = ['baseMappingRevisionId', 'currentMappingRevisionId', 'draftId', 'schemaVersion', 'sequence']; if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'draft-mapping-head-1' || !/^[0-9a-f-]{36}$/u.test(String(source.draftId)) || !/^sha256-[a-f0-9]{64}$/u.test(String(source.baseMappingRevisionId)) || !/^sha256-[a-f0-9]{64}$/u.test(String(source.currentMappingRevisionId)) || !Number.isSafeInteger(source.sequence) || Number(source.sequence) < 0) throw new DraftMappingError('mapping head schema is invalid', 'mapping-head-invalid'); return source as MappingHead; }
function writeFlushed(filename: string, bytes: Buffer) { const handle = fs.openSync(filename, 'wx'); try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function contained(root: string, candidate: string) { const relative = path.relative(path.resolve(root), path.resolve(candidate)); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new DraftMappingError('mapping path escaped root', 'mapping-path-boundary'); return path.resolve(candidate); }
