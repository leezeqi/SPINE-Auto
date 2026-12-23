import { arrayOf, bool, enumeration, exactKeys, hash, integer, isoUtc, nullable, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type EffectSequenceManifest = {
  schemaVersion: 'effect-sequence-manifest-1';
  runtimeFamilyRef: string;
  canvas: { width: number; height: number; alphaMode: 'straight' };
  frames: Array<
    | { ordinal: number; state: 'available'; sourceRef: string; durationMs: number; artifact: ArtifactPointer; rgbaHash: string }
    | { ordinal: number; state: 'excluded'; sourceRef: string; durationMs: 0; reasonCode: string }
  >;
  playableFrameCount: number;
  totalDurationMs: number;
};

export type EffectRevision = {
  schemaVersion: 'effect-revision-1';
  effectRevisionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  inputHeads: { profileRevision: string; planRevision: string; taskId: string | null };
  effectId: string;
  outputKind: 'none' | 'static' | 'sequence';
  componentIds: string[];
  framePresetIds: string[];
  runtimeFamilyRef: string | null;
  requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
  status: 'not-required' | 'available' | 'failed' | 'skipped';
  issueCodes: string[];
  staticArtifact: ArtifactPointer | null;
  sequenceManifest: EffectSequenceManifest | null;
  manifestArtifact: ArtifactPointer | null;
  sourceRevisions: string[];
  userDecision: { kind: 'automatic' | 'import' | 'replace' | 'skip' | 'profile-none'; userActionId: string | null; provenanceRefs: string[] };
  coverage: { status: 'not-required' | 'available' | 'failed' | 'skipped'; componentIds: string[]; blocksWorkflow: false };
  replacement: { previousRevision: string | null; staleObjectRefs: string[] };
  policy: { profileSourcesOnly: true; glowRegionAutoPromoted: false; contentGateApplied: false };
  contentResponsibility: 'user';
  createdAt: string;
};

export function parseEffectSequenceManifest(value: unknown, path = '$'): EffectSequenceManifest {
  const source = record(value, path);
  schema(source, 'effect-sequence-manifest-1', path);
  exactKeys(source, ['schemaVersion', 'runtimeFamilyRef', 'canvas', 'frames', 'playableFrameCount', 'totalDurationMs'], path);
  const canvas = record(source.canvas, `${path}.canvas`);
  exactKeys(canvas, ['width', 'height', 'alphaMode'], `${path}.canvas`);
  const frames = arrayOf(source.frames, `${path}.frames`, (entry, entryPath) => {
    const frame = record(entry, entryPath);
    const state = enumeration(frame.state, ['available', 'excluded'] as const, `${entryPath}.state`);
    if (state === 'available') {
      exactKeys(frame, ['ordinal', 'state', 'sourceRef', 'durationMs', 'artifact', 'rgbaHash'], entryPath);
      return {
        ordinal: integer(frame.ordinal, `${entryPath}.ordinal`, 0), state,
        sourceRef: text(frame.sourceRef, `${entryPath}.sourceRef`), durationMs: integer(frame.durationMs, `${entryPath}.durationMs`, 1),
        artifact: pngArtifact(frame.artifact, `${entryPath}.artifact`), rgbaHash: hash(frame.rgbaHash, `${entryPath}.rgbaHash`),
      } as const;
    }
    exactKeys(frame, ['ordinal', 'state', 'sourceRef', 'durationMs', 'reasonCode'], entryPath);
    if (frame.durationMs !== 0) throw effectError('EFFECT_EXCLUDED_DURATION_INVALID');
    return {
      ordinal: integer(frame.ordinal, `${entryPath}.ordinal`, 0), state,
      sourceRef: text(frame.sourceRef, `${entryPath}.sourceRef`), durationMs: 0 as const,
      reasonCode: text(frame.reasonCode, `${entryPath}.reasonCode`),
    };
  });
  const parsed: EffectSequenceManifest = {
    schemaVersion: 'effect-sequence-manifest-1', runtimeFamilyRef: text(source.runtimeFamilyRef, `${path}.runtimeFamilyRef`),
    canvas: { width: integer(canvas.width, `${path}.canvas.width`, 1), height: integer(canvas.height, `${path}.canvas.height`, 1), alphaMode: enumeration(canvas.alphaMode, ['straight'] as const, `${path}.canvas.alphaMode`) },
    frames, playableFrameCount: integer(source.playableFrameCount, `${path}.playableFrameCount`, 2), totalDurationMs: integer(source.totalDurationMs, `${path}.totalDurationMs`, 2),
  };
  if (frames.length < 2 || frames.some((entry, index) => entry.ordinal !== index)) throw effectError('EFFECT_MANIFEST_ORDER_INVALID');
  const available = frames.filter((entry) => entry.state === 'available');
  if (available.length !== parsed.playableFrameCount || available.reduce((sum, entry) => sum + entry.durationMs, 0) !== parsed.totalDurationMs) throw effectError('EFFECT_MANIFEST_TOTAL_INVALID');
  if (available.some((entry) => entry.artifact.byteLength < 1)) throw effectError('EFFECT_MANIFEST_ARTIFACT_EMPTY');
  return parsed;
}

export function parseEffectRevision(value: unknown, path = '$'): EffectRevision {
  const source = record(value, path);
  schema(source, 'effect-revision-1', path);
  exactKeys(source, ['schemaVersion', 'effectRevisionId', 'revision', 'parentRevision', 'draftId', 'inputHeads', 'effectId', 'outputKind', 'componentIds', 'framePresetIds', 'runtimeFamilyRef', 'requirement', 'status', 'issueCodes', 'staticArtifact', 'sequenceManifest', 'manifestArtifact', 'sourceRevisions', 'userDecision', 'coverage', 'replacement', 'policy', 'contentResponsibility', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['profileRevision', 'planRevision', 'taskId'], `${path}.inputHeads`);
  const decision = record(source.userDecision, `${path}.userDecision`); exactKeys(decision, ['kind', 'userActionId', 'provenanceRefs'], `${path}.userDecision`);
  const coverage = record(source.coverage, `${path}.coverage`); exactKeys(coverage, ['status', 'componentIds', 'blocksWorkflow'], `${path}.coverage`);
  const replacement = record(source.replacement, `${path}.replacement`); exactKeys(replacement, ['previousRevision', 'staleObjectRefs'], `${path}.replacement`);
  const policy = record(source.policy, `${path}.policy`); exactKeys(policy, ['profileSourcesOnly', 'glowRegionAutoPromoted', 'contentGateApplied'], `${path}.policy`);
  if (policy.profileSourcesOnly !== true || policy.glowRegionAutoPromoted !== false || policy.contentGateApplied !== false || coverage.blocksWorkflow !== false) throw effectError('EFFECT_POLICY_INVALID');
  const outputKind = enumeration(source.outputKind, ['none', 'static', 'sequence'] as const, `${path}.outputKind`);
  const status = enumeration(source.status, ['not-required', 'available', 'failed', 'skipped'] as const, `${path}.status`);
  const parsed: EffectRevision = {
    schemaVersion: 'effect-revision-1', effectRevisionId: text(source.effectRevisionId, `${path}.effectRevisionId`), revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), draftId: text(source.draftId, `${path}.draftId`),
    inputHeads: { profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`), planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`), taskId: heads.taskId === null ? null : text(heads.taskId, `${path}.inputHeads.taskId`) },
    effectId: text(source.effectId, `${path}.effectId`), outputKind, componentIds: sortedStrings(source.componentIds, `${path}.componentIds`), framePresetIds: sortedStrings(source.framePresetIds, `${path}.framePresetIds`),
    runtimeFamilyRef: source.runtimeFamilyRef === null ? null : text(source.runtimeFamilyRef, `${path}.runtimeFamilyRef`), requirement: enumeration(source.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${path}.requirement`), status,
    issueCodes: sortedStrings(source.issueCodes, `${path}.issueCodes`), staticArtifact: nullable(source.staticArtifact, `${path}.staticArtifact`, pngArtifact),
    sequenceManifest: nullable(source.sequenceManifest, `${path}.sequenceManifest`, parseEffectSequenceManifest), manifestArtifact: nullable(source.manifestArtifact, `${path}.manifestArtifact`, jsonArtifact),
    sourceRevisions: arrayOf(source.sourceRevisions, `${path}.sourceRevisions`, (entry, entryPath) => hash(entry, entryPath)),
    userDecision: { kind: enumeration(decision.kind, ['automatic', 'import', 'replace', 'skip', 'profile-none'] as const, `${path}.userDecision.kind`), userActionId: decision.userActionId === null ? null : text(decision.userActionId, `${path}.userDecision.userActionId`), provenanceRefs: sortedStrings(decision.provenanceRefs, `${path}.userDecision.provenanceRefs`) },
    coverage: { status: enumeration(coverage.status, ['not-required', 'available', 'failed', 'skipped'] as const, `${path}.coverage.status`), componentIds: sortedStrings(coverage.componentIds, `${path}.coverage.componentIds`), blocksWorkflow: false },
    replacement: { previousRevision: replacement.previousRevision === null ? null : hash(replacement.previousRevision, `${path}.replacement.previousRevision`), staleObjectRefs: sortedStrings(replacement.staleObjectRefs, `${path}.replacement.staleObjectRefs`) },
    policy: { profileSourcesOnly: true, glowRegionAutoPromoted: false, contentGateApplied: false }, contentResponsibility: enumeration(source.contentResponsibility, ['user'] as const, `${path}.contentResponsibility`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.coverage.status !== status || parsed.coverage.componentIds.join('\0') !== parsed.componentIds.join('\0')) throw effectError('EFFECT_COVERAGE_STATE_INVALID');
  if ((parsed.parentRevision === null) !== (parsed.replacement.previousRevision === null) || parsed.parentRevision !== parsed.replacement.previousRevision) throw effectError('EFFECT_PARENT_STATE_INVALID');
  if (outputKind === 'none') {
    if (status !== 'not-required' || parsed.componentIds.length || parsed.framePresetIds.length || parsed.runtimeFamilyRef !== null || parsed.staticArtifact || parsed.sequenceManifest || parsed.manifestArtifact || parsed.sourceRevisions.length || parsed.issueCodes.length || parsed.inputHeads.taskId !== null || parsed.userDecision.kind !== 'profile-none') throw effectError('EFFECT_NONE_STATE_INVALID');
  } else if (status === 'available') {
    if (parsed.issueCodes.length || parsed.sourceRevisions.length < 1 || parsed.inputHeads.taskId === null) throw effectError('EFFECT_AVAILABLE_STATE_INVALID');
    if (outputKind === 'static' ? (!parsed.staticArtifact || parsed.sequenceManifest || parsed.manifestArtifact || parsed.sourceRevisions.length !== 1) : (parsed.staticArtifact !== null || !parsed.sequenceManifest || !parsed.manifestArtifact)) throw effectError('EFFECT_OUTPUT_STATE_INVALID');
  } else if (parsed.staticArtifact || parsed.sequenceManifest || parsed.manifestArtifact || parsed.sourceRevisions.length) throw effectError('EFFECT_NONAVAILABLE_ARTIFACT_FORBIDDEN');
  if (status === 'failed' && parsed.issueCodes.length < 1) throw effectError('EFFECT_FAILURE_ISSUE_REQUIRED');
  if (status !== 'failed' && parsed.issueCodes.length) throw effectError('EFFECT_ISSUE_STATE_INVALID');
  if (status === 'skipped' && parsed.userDecision.kind !== 'skip') throw effectError('EFFECT_SKIP_DECISION_REQUIRED');
  if ((parsed.userDecision.kind === 'profile-none') !== (outputKind === 'none') || (parsed.userDecision.kind === 'automatic' && parsed.userDecision.userActionId !== null) || (!['automatic', 'profile-none'].includes(parsed.userDecision.kind) && parsed.userDecision.userActionId === null)) throw effectError('EFFECT_USER_DECISION_INVALID');
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw effectError('EFFECT_REVISION_HASH_INVALID');
  return parsed;
}

function pngArtifact(value: unknown, path: string): ArtifactPointer { const artifact = parseArtifactPointer(value, path); if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') throw effectError('EFFECT_PNG_ARTIFACT_INVALID'); return artifact; }
function jsonArtifact(value: unknown, path: string): ArtifactPointer { const artifact = parseArtifactPointer(value, path); if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'application/json') throw effectError('EFFECT_MANIFEST_ARTIFACT_INVALID'); return artifact; }
function sortedStrings(value: unknown, path: string): string[] { const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath)); if (values.join('\0') !== [...new Set(values)].sort().join('\0')) throw effectError(`EFFECT_STRING_ORDER_INVALID:${path}`); return values; }
export function effectError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
