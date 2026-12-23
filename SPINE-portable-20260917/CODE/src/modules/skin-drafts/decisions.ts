import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import type { RevisionAcceptance, SkinDraftV1 } from './contracts.ts';
import { DraftRepository } from './repository.ts';
import { ComponentRevisionStore } from './revisions.ts';

export type ComponentDecision =
  | { decision: 'accept'; acceptance: 'accepted' | 'accepted-with-error'; revisionId: string; expectedCurrentRevisionId: string }
  | { decision: 'continue-editing' | 'reject'; revisionId: string; expectedCurrentRevisionId: string }
  | { decision: 'switch-head'; revisionId: string; expectedCurrentRevisionId: string | null }
  | { decision: 'regenerate' | 'skip'; expectedCurrentRevisionId: string | null }
  | { decision: 'use-original' | 'blank'; revisionId: string; expectedCurrentRevisionId: string };

export class ComponentDecisionError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }

export class ComponentDecisionStore {
  readonly revisions: ComponentRevisionStore;
  readonly drafts: DraftRepository;
  constructor(drafts: DraftRepository) { this.drafts = drafts; this.revisions = new ComponentRevisionStore(drafts); }

  record(draftId: string, componentId: string, inputValue: unknown, now?: string) {
    const input = parseComponentDecision(inputValue);
    const loaded = this.drafts.loadDraft(draftId); const state = loaded.draft.componentStates[componentId];
    if (!state) throw new ComponentDecisionError('component is outside the pinned template', 'decision-component-pin-mismatch');
    if (state.currentRevisionId !== input.expectedCurrentRevisionId) throw new ComponentDecisionError('decision references a stale component head', 'decision-stale-head');
    let revision = null;
    if ('revisionId' in input) {
      if (input.revisionId !== state.currentRevisionId && input.decision !== 'switch-head') throw new ComponentDecisionError('decision revision is not current', 'decision-stale-head');
      revision = this.revisions.readRevision(draftId, input.revisionId).revision;
      if (revision.componentId !== componentId) throw new ComponentDecisionError('revision belongs to another component', 'decision-revision-component-mismatch');
    }
    if (input.decision === 'use-original' && revision?.source !== 'original') throw new ComponentDecisionError('use-original requires an original revision', 'decision-original-revision-required');
    if (input.decision === 'blank' && revision?.source !== 'blank') throw new ComponentDecisionError('blank requires a blank revision', 'decision-blank-revision-required');
    const at = validTime(now); const decisionId = randomUUID();
    const saved = this.drafts.updateDraft(draftId, (draft) => {
      const target = draft.componentStates[componentId]!;
      applyProjection(target, input);
      draft.updatedAt = at;
    }, {}, 'component-decision-recorded');
    appendDecision(this.drafts.root, draftId, { schemaVersion: 'component-decision-event-1', decisionId, draftId, componentId, revisionId: 'revisionId' in input ? input.revisionId : null, decision: input.decision, acceptance: input.decision === 'accept' ? input.acceptance : input.decision === 'use-original' || input.decision === 'blank' ? 'accepted' : input.decision === 'reject' ? 'rejected' : input.decision === 'continue-editing' || input.decision === 'switch-head' ? 'editing' : null, at, resultingDraftHeadHash: saved.head.current.sha256 });
    return { decisionId, draft: saved.draft, headHash: saved.head.current.sha256 };
  }

  partialExportProjection(draftId: string) {
    const draft = this.drafts.loadDraft(draftId).draft;
    const eligible = []; const excluded = [];
    for (const [componentId, state] of Object.entries(draft.componentStates)) {
      if (state.skipped) { excluded.push({ componentId, reason: 'skipped' }); continue; }
      if (state.acceptedRevisionId && (state.acceptance === 'accepted' || state.acceptance === 'accepted-with-error')) eligible.push({ componentId, revisionId: state.acceptedRevisionId, acceptance: state.acceptance });
      else excluded.push({ componentId, reason: state.currentRevisionId ? 'not-accepted' : 'unfinished' });
    }
    return { schemaVersion: 'partial-export-projection-1', draftId, eligible, excluded, allowed: eligible.length > 0 };
  }
}

export function parseComponentDecision(value: unknown): ComponentDecision {
  const source = value as Record<string, unknown>;
  if (!source || typeof source !== 'object' || Array.isArray(source) || typeof source.decision !== 'string') throw new ComponentDecisionError('decision request is invalid', 'decision-schema-invalid');
  const decision = source.decision;
  const groups: Record<string, string[]> = {
    accept: ['decision', 'acceptance', 'revisionId', 'expectedCurrentRevisionId'],
    'continue-editing': ['decision', 'revisionId', 'expectedCurrentRevisionId'], reject: ['decision', 'revisionId', 'expectedCurrentRevisionId'],
    'switch-head': ['decision', 'revisionId', 'expectedCurrentRevisionId'], regenerate: ['decision', 'expectedCurrentRevisionId'], skip: ['decision', 'expectedCurrentRevisionId'],
    'use-original': ['decision', 'revisionId', 'expectedCurrentRevisionId'], blank: ['decision', 'revisionId', 'expectedCurrentRevisionId'],
  };
  const keys = groups[decision];
  if (!keys || Object.keys(source).sort().join('\0') !== [...keys].sort().join('\0')) throw new ComponentDecisionError('decision fields are invalid', 'decision-schema-invalid');
  const uuid = (entry: unknown) => typeof entry === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(entry);
  if ('revisionId' in source && !uuid(source.revisionId)) throw new ComponentDecisionError('decision revision id is invalid', 'decision-schema-invalid');
  if (source.expectedCurrentRevisionId !== null && !uuid(source.expectedCurrentRevisionId)) throw new ComponentDecisionError('decision expected head is invalid', 'decision-schema-invalid');
  if (decision === 'accept' && !['accepted', 'accepted-with-error'].includes(String(source.acceptance))) throw new ComponentDecisionError('decision acceptance is invalid', 'decision-schema-invalid');
  return source as ComponentDecision;
}

function applyProjection(state: SkinDraftV1['componentStates'][string], input: ComponentDecision) {
  if (input.decision === 'accept') { state.acceptedRevisionId = input.revisionId; state.acceptance = input.acceptance; state.lastAction = null; state.skipped = false; }
  else if (input.decision === 'continue-editing') { state.acceptance = 'editing'; state.lastAction = null; state.skipped = false; }
  else if (input.decision === 'reject') { state.acceptedRevisionId = null; state.acceptance = 'rejected'; state.lastAction = null; state.skipped = false; }
  else if (input.decision === 'switch-head') { state.currentRevisionId = input.revisionId; state.acceptance = 'editing'; state.lastAction = null; state.skipped = false; }
  else if (input.decision === 'regenerate') { state.lastAction = 'regenerate'; state.skipped = false; }
  else if (input.decision === 'skip') { state.acceptedRevisionId = null; state.acceptance = null; state.lastAction = 'skip'; state.skipped = true; }
  else { state.acceptedRevisionId = input.revisionId; state.acceptance = 'accepted'; state.lastAction = input.decision; state.skipped = false; }
}
function appendDecision(base: string, draftId: string, event: Record<string, unknown>) { const root = path.resolve(base, draftId); const relative = path.relative(path.resolve(base), root); if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new ComponentDecisionError('decision path boundary rejected', 'decision-path-boundary'); const filename = path.join(root, 'revisions', 'decisions.ndjson'); const handle = fs.openSync(filename, 'a'); try { fs.writeFileSync(handle, `${canonicalJson(event)}\n`, 'utf8'); fs.fsyncSync(handle); } finally { fs.closeSync(handle); } }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time)) || !time.endsWith('Z')) throw new ComponentDecisionError('decision time invalid', 'decision-time-invalid'); return time; }
