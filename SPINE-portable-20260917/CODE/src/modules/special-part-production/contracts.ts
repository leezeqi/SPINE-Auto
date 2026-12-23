import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type SpecialPartRevision = {
  schemaVersion: 'special-part-revision-1';
  specialPartId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  componentId: string;
  pixelOwnerId: string;
  requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
  inputHeads: { profileRevision: string; planRevision: string; taskId: string; ruleId: string };
  frameBindings: Array<{ framePresetId: string; renderHash: string; visibility: 'visible' | 'isolated' | 'source-fallback' }>;
  strategyClass: 'pose-specific' | 'occlusion-specific' | 'runtime-isolation' | 'source-fallback';
  componentPolicy: { lane: 'character' | 'weapon' | 'effect'; mountCharacterLane: boolean; dynamicMesh: boolean; planarMaskAllowed: boolean };
  strategyChain: Array<{ strategyId: string; ordinal: number; capability: string; fallbackTo: string | null }>;
  attempts: Array<{
    strategyId: string;
    ordinal: number;
    outcome: 'available' | 'failed';
    resultRevisionRef: string | null;
    errorCode: string | null;
    evidenceRefs: string[];
  }>;
  status: 'available' | 'failed' | 'needs-attention' | 'skipped';
  resultRevisionRef: string | null;
  userOverride: {
    kind: 'none' | 'import' | 'select' | 'edit' | 'skip';
    userActionId: string | null;
    provenanceRefs: string[];
  };
  coverageDelta: {
    previousStatus: 'missing' | 'available' | 'failed' | 'skipped';
    currentStatus: 'available' | 'failed' | 'skipped';
    blocksWorkflow: false;
  };
  technical: { contentGateApplied: false; blocksProgress: false };
  createdAt: string;
};

export function parseSpecialPartRevision(value: unknown, path = '$'): SpecialPartRevision {
  const source = record(value, path);
  schema(source, 'special-part-revision-1', path);
  exactKeys(source, [
    'schemaVersion', 'specialPartId', 'revision', 'parentRevision', 'draftId', 'componentId', 'pixelOwnerId',
    'requirement', 'inputHeads', 'frameBindings', 'strategyClass', 'componentPolicy', 'strategyChain', 'attempts', 'status',
    'resultRevisionRef', 'userOverride', 'coverageDelta', 'technical', 'createdAt',
  ], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`);
  exactKeys(heads, ['profileRevision', 'planRevision', 'taskId', 'ruleId'], `${path}.inputHeads`);
  const frames = arrayOf(source.frameBindings, `${path}.frameBindings`, (entry, entryPath) => {
    const frame = record(entry, entryPath);
    exactKeys(frame, ['framePresetId', 'renderHash', 'visibility'], entryPath);
    return {
      framePresetId: hash(frame.framePresetId, `${entryPath}.framePresetId`),
      renderHash: hash(frame.renderHash, `${entryPath}.renderHash`),
      visibility: enumeration(frame.visibility, ['visible', 'isolated', 'source-fallback'] as const, `${entryPath}.visibility`),
    };
  });
  assertOrder(frames.map((entry) => entry.framePresetId), 'SPECIAL_PART_FRAME_ORDER_INVALID');
  const chain = arrayOf(source.strategyChain, `${path}.strategyChain`, (entry, entryPath) => {
    const step = record(entry, entryPath);
    exactKeys(step, ['strategyId', 'ordinal', 'capability', 'fallbackTo'], entryPath);
    return {
      strategyId: text(step.strategyId, `${entryPath}.strategyId`),
      ordinal: integer(step.ordinal, `${entryPath}.ordinal`, 0),
      capability: text(step.capability, `${entryPath}.capability`),
      fallbackTo: step.fallbackTo === null ? null : text(step.fallbackTo, `${entryPath}.fallbackTo`),
    };
  });
  if (chain.some((entry, index) => entry.ordinal !== index) || new Set(chain.map((entry) => entry.strategyId)).size !== chain.length) {
    throw specialPartError('SPECIAL_PART_STRATEGY_CHAIN_INVALID');
  }
  const attempts = arrayOf(source.attempts, `${path}.attempts`, (entry, entryPath) => {
    const attempt = record(entry, entryPath);
    exactKeys(attempt, ['strategyId', 'ordinal', 'outcome', 'resultRevisionRef', 'errorCode', 'evidenceRefs'], entryPath);
    const outcome = enumeration(attempt.outcome, ['available', 'failed'] as const, `${entryPath}.outcome`);
    const resultRevisionRef = attempt.resultRevisionRef === null ? null : hash(attempt.resultRevisionRef, `${entryPath}.resultRevisionRef`);
    const errorCode = attempt.errorCode === null ? null : text(attempt.errorCode, `${entryPath}.errorCode`);
    if ((outcome === 'available') !== (resultRevisionRef !== null) || (outcome === 'failed') !== (errorCode !== null)) {
      throw specialPartError('SPECIAL_PART_ATTEMPT_STATE_INVALID');
    }
    const evidenceRefs = sortedStrings(attempt.evidenceRefs, `${entryPath}.evidenceRefs`);
    return { strategyId: text(attempt.strategyId, `${entryPath}.strategyId`), ordinal: integer(attempt.ordinal, `${entryPath}.ordinal`, 0), outcome, resultRevisionRef, errorCode, evidenceRefs };
  });
  if (attempts.some((entry, index) => entry.ordinal !== index || chain[index]?.strategyId !== entry.strategyId)) {
    throw specialPartError('SPECIAL_PART_ATTEMPT_ORDER_INVALID');
  }
  const override = record(source.userOverride, `${path}.userOverride`);
  exactKeys(override, ['kind', 'userActionId', 'provenanceRefs'], `${path}.userOverride`);
  const overrideKind = enumeration(override.kind, ['none', 'import', 'select', 'edit', 'skip'] as const, `${path}.userOverride.kind`);
  const action = override.userActionId === null ? null : text(override.userActionId, `${path}.userOverride.userActionId`);
  if ((overrideKind === 'none') !== (action === null)) throw specialPartError('SPECIAL_PART_OVERRIDE_STATE_INVALID');
  const delta = record(source.coverageDelta, `${path}.coverageDelta`);
  exactKeys(delta, ['previousStatus', 'currentStatus', 'blocksWorkflow'], `${path}.coverageDelta`);
  if (delta.blocksWorkflow !== false) throw specialPartError('SPECIAL_PART_WORKFLOW_BLOCK_FORBIDDEN');
  const technical = record(source.technical, `${path}.technical`);
  exactKeys(technical, ['contentGateApplied', 'blocksProgress'], `${path}.technical`);
  if (technical.contentGateApplied !== false || technical.blocksProgress !== false) throw specialPartError('SPECIAL_PART_CONTENT_GATE_FORBIDDEN');
  const status = enumeration(source.status, ['available', 'failed', 'needs-attention', 'skipped'] as const, `${path}.status`);
  const componentPolicySource = record(source.componentPolicy, `${path}.componentPolicy`);
  exactKeys(componentPolicySource, ['lane', 'mountCharacterLane', 'dynamicMesh', 'planarMaskAllowed'], `${path}.componentPolicy`);
  if (typeof componentPolicySource.mountCharacterLane !== 'boolean' || typeof componentPolicySource.dynamicMesh !== 'boolean' || typeof componentPolicySource.planarMaskAllowed !== 'boolean') {
    throw specialPartError('SPECIAL_PART_COMPONENT_POLICY_INVALID');
  }
  const resultRevisionRef = source.resultRevisionRef === null ? null : hash(source.resultRevisionRef, `${path}.resultRevisionRef`);
  const currentStatus = enumeration(delta.currentStatus, ['available', 'failed', 'skipped'] as const, `${path}.coverageDelta.currentStatus`);
  const parsed: SpecialPartRevision = {
    schemaVersion: 'special-part-revision-1',
    specialPartId: text(source.specialPartId, `${path}.specialPartId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    componentId: text(source.componentId, `${path}.componentId`),
    pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    requirement: enumeration(source.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${path}.requirement`),
    inputHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`),
      planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`),
      taskId: text(heads.taskId, `${path}.inputHeads.taskId`),
      ruleId: text(heads.ruleId, `${path}.inputHeads.ruleId`),
    },
    frameBindings: frames,
    strategyClass: enumeration(source.strategyClass, ['pose-specific', 'occlusion-specific', 'runtime-isolation', 'source-fallback'] as const, `${path}.strategyClass`),
    componentPolicy: {
      lane: enumeration(componentPolicySource.lane, ['character', 'weapon', 'effect'] as const, `${path}.componentPolicy.lane`),
      mountCharacterLane: componentPolicySource.mountCharacterLane,
      dynamicMesh: componentPolicySource.dynamicMesh,
      planarMaskAllowed: componentPolicySource.planarMaskAllowed,
    },
    strategyChain: chain,
    attempts,
    status,
    resultRevisionRef,
    userOverride: { kind: overrideKind, userActionId: action, provenanceRefs: sortedStrings(override.provenanceRefs, `${path}.userOverride.provenanceRefs`) },
    coverageDelta: {
      previousStatus: enumeration(delta.previousStatus, ['missing', 'available', 'failed', 'skipped'] as const, `${path}.coverageDelta.previousStatus`),
      currentStatus,
      blocksWorkflow: false,
    },
    technical: { contentGateApplied: false, blocksProgress: false },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (
    (status === 'available') !== (resultRevisionRef !== null)
    || (status === 'skipped') !== (overrideKind === 'skip')
    || (status === 'available' ? currentStatus !== 'available' : status === 'skipped' ? currentStatus !== 'skipped' : currentStatus !== 'failed')
    || (attempts.some((entry) => entry.outcome === 'available') && attempts.at(-1)?.resultRevisionRef !== resultRevisionRef && overrideKind === 'none')
    || parsed.componentPolicy.planarMaskAllowed === parsed.componentPolicy.dynamicMesh
    || (parsed.componentPolicy.mountCharacterLane && parsed.componentPolicy.lane !== 'character')
  ) {
    throw specialPartError('SPECIAL_PART_STATE_INVALID');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw specialPartError('SPECIAL_PART_REVISION_INVALID');
  return parsed;
}

function sortedStrings(value: unknown, path: string): string[] {
  const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath));
  assertOrder(values, 'SPECIAL_PART_STRING_ORDER_INVALID');
  return values;
}

function assertOrder(values: string[], code: string) {
  if (values.join('\0') !== [...new Set(values)].sort().join('\0')) throw specialPartError(code);
}

export function specialPartError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
