import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type CandidateRegion = {
  candidateId: string;
  source: 'fixed-cell' | 'connected-suggestion' | 'frame-guided' | 'user-region';
  componentId: string | null;
  bounds: { x: number; y: number; width: number; height: number };
  pixelCount: number;
  confidence: 'high' | 'medium' | 'low';
  evidenceRefs: string[];
  overlapCandidateIds: string[];
};

export type ComponentDetectionRevision = {
  schemaVersion: 'component-detection-revision-1';
  detectionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  planRevision: string;
  taskId: string;
  inputHeads: { profileRevision: string; normalizedImageRevision: string; maskRevision: string };
  mode: 'fixed-grid' | 'connected-components' | 'frame-guided';
  expectedComponentIds: string[];
  candidates: CandidateRegion[];
  componentStates: Array<{
    componentId: string;
    lane: string;
    pixelOwnerId: string;
    candidateIds: string[];
    status: 'auto-selected' | 'needs-choice' | 'missing' | 'user-selected' | 'skipped';
    selectedCandidateId: string | null;
    userActionId: string | null;
    diagnosticCodes: string[];
  }>;
  technical: { contentGateApplied: false; blocksProgress: false };
  createdAt: string;
};

export function parseComponentDetectionRevision(value: unknown, path = '$'): ComponentDetectionRevision {
  const source = record(value, path);
  schema(source, 'component-detection-revision-1', path);
  exactKeys(source, ['schemaVersion', 'detectionId', 'revision', 'parentRevision', 'draftId', 'planRevision', 'taskId', 'inputHeads', 'mode', 'expectedComponentIds', 'candidates', 'componentStates', 'technical', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`);
  exactKeys(heads, ['profileRevision', 'normalizedImageRevision', 'maskRevision'], `${path}.inputHeads`);
  const expected = sortedUniqueStrings(source.expectedComponentIds, `${path}.expectedComponentIds`);
  const candidates = arrayOf(source.candidates, `${path}.candidates`, parseCandidate);
  assertSorted(candidates.map((entry) => entry.candidateId), 'DETECTION_CANDIDATE_ORDER_INVALID');
  const candidateIds = new Set(candidates.map((entry) => entry.candidateId));
  if (candidateIds.size !== candidates.length || candidates.some((entry) => entry.componentId !== null && !expected.includes(entry.componentId) || entry.overlapCandidateIds.some((id) => !candidateIds.has(id) || id === entry.candidateId))) throw detectionError('DETECTION_CANDIDATE_IDENTITY_INVALID');
  const states = arrayOf(source.componentStates, `${path}.componentStates`, (entry, entryPath) => parseState(entry, entryPath, candidateIds));
  assertSorted(states.map((entry) => entry.componentId), 'DETECTION_STATE_ORDER_INVALID');
  if (states.length !== expected.length || states.some((entry, index) => entry.componentId !== expected[index])) throw detectionError('DETECTION_EXPECTED_COMPONENT_MISMATCH');
  const technical = record(source.technical, `${path}.technical`);
  exactKeys(technical, ['contentGateApplied', 'blocksProgress'], `${path}.technical`);
  if (technical.contentGateApplied !== false || technical.blocksProgress !== false) throw detectionError('DETECTION_CONTENT_GATE_FORBIDDEN');
  const parsed: ComponentDetectionRevision = {
    schemaVersion: 'component-detection-revision-1',
    detectionId: text(source.detectionId, `${path}.detectionId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    planRevision: hash(source.planRevision, `${path}.planRevision`),
    taskId: text(source.taskId, `${path}.taskId`),
    inputHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`),
      normalizedImageRevision: hash(heads.normalizedImageRevision, `${path}.inputHeads.normalizedImageRevision`),
      maskRevision: hash(heads.maskRevision, `${path}.inputHeads.maskRevision`),
    },
    mode: enumeration(source.mode, ['fixed-grid', 'connected-components', 'frame-guided'] as const, `${path}.mode`),
    expectedComponentIds: expected,
    candidates,
    componentStates: states,
    technical: { contentGateApplied: false, blocksProgress: false },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw detectionError('DETECTION_REVISION_INVALID');
  return parsed;
}

function parseCandidate(value: unknown, path: string): CandidateRegion {
  const source = record(value, path);
  exactKeys(source, ['candidateId', 'source', 'componentId', 'bounds', 'pixelCount', 'confidence', 'evidenceRefs', 'overlapCandidateIds'], path);
  const bounds = record(source.bounds, `${path}.bounds`);
  exactKeys(bounds, ['x', 'y', 'width', 'height'], `${path}.bounds`);
  return {
    candidateId: hash(source.candidateId, `${path}.candidateId`),
    source: enumeration(source.source, ['fixed-cell', 'connected-suggestion', 'frame-guided', 'user-region'] as const, `${path}.source`),
    componentId: source.componentId === null ? null : text(source.componentId, `${path}.componentId`),
    bounds: { x: integer(bounds.x, `${path}.bounds.x`, 0), y: integer(bounds.y, `${path}.bounds.y`, 0), width: integer(bounds.width, `${path}.bounds.width`, 1), height: integer(bounds.height, `${path}.bounds.height`, 1) },
    pixelCount: integer(source.pixelCount, `${path}.pixelCount`, 0),
    confidence: enumeration(source.confidence, ['high', 'medium', 'low'] as const, `${path}.confidence`),
    evidenceRefs: sortedUniqueStrings(source.evidenceRefs, `${path}.evidenceRefs`),
    overlapCandidateIds: sortedUniqueStrings(source.overlapCandidateIds, `${path}.overlapCandidateIds`),
  };
}

function parseState(value: unknown, path: string, candidateIds: Set<string>) {
  const source = record(value, path);
  exactKeys(source, ['componentId', 'lane', 'pixelOwnerId', 'candidateIds', 'status', 'selectedCandidateId', 'userActionId', 'diagnosticCodes'], path);
  const ids = sortedUniqueStrings(source.candidateIds, `${path}.candidateIds`);
  if (ids.some((id) => !candidateIds.has(id))) throw detectionError('DETECTION_STATE_CANDIDATE_UNKNOWN');
  const status = enumeration(source.status, ['auto-selected', 'needs-choice', 'missing', 'user-selected', 'skipped'] as const, `${path}.status`);
  const selected = source.selectedCandidateId === null ? null : hash(source.selectedCandidateId, `${path}.selectedCandidateId`);
  const action = source.userActionId === null ? null : text(source.userActionId, `${path}.userActionId`);
  if ((status === 'auto-selected' || status === 'user-selected') ? !selected || !ids.includes(selected) : selected !== null) throw detectionError('DETECTION_SELECTION_INVALID');
  if ((status === 'user-selected' || status === 'skipped') !== (action !== null)) throw detectionError('DETECTION_USER_ACTION_INVALID');
  return { componentId: text(source.componentId, `${path}.componentId`), lane: text(source.lane, `${path}.lane`), pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`), candidateIds: ids, status, selectedCandidateId: selected, userActionId: action, diagnosticCodes: sortedUniqueStrings(source.diagnosticCodes, `${path}.diagnosticCodes`) };
}

function sortedUniqueStrings(value: unknown, path: string) {
  const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath));
  assertSorted(values, 'DETECTION_ARRAY_ORDER_INVALID');
  if (new Set(values).size !== values.length) throw detectionError('DETECTION_ARRAY_DUPLICATE');
  return values;
}
function assertSorted(values: string[], code: string) { if (values.join('\0') !== [...values].sort(compareUnicodeCodePoints).join('\0')) throw detectionError(code); }
export function detectionError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
