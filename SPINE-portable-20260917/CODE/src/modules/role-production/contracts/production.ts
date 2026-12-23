import { arrayOf, bool, enumeration, fail, nullable, nullableText, record, text } from '../../contracts/validation.ts';
import { workspaceHash } from '../../workspace-kernel/contracts.ts';
import { parseProducedComponentSource, type ProducedComponentSource } from '../../component-revisions/production-source-contracts.ts';
import {
  FACT_STATES,
  PRODUCTION_MODES,
  PRODUCTION_STAGES,
  REQUIREMENTS,
  TASK_STATES,
  finiteNumber,
  hashValue,
  nested,
  numberInteger,
  parseCasArtifact,
  parseRevisionRef,
  parseStrategyChain,
  revisionRefKey,
  sortedObjects,
  sortedStrings,
  versioned,
  type Artifact,
  type ProductionStage,
  type Requirement,
  type RevisionRef,
  type StrategyStep,
} from './base.ts';
import {
  productionTaskId,
  roleProductionTaskIdempotencyKey,
  type ProductionTaskIdentityScope,
} from '../identifiers.ts';

export type ProductionDraft = {
  schemaVersion: 'production-draft-1';
  draftId: string;
  templateId: string;
  profileRevision: string;
  mode: typeof PRODUCTION_MODES[number];
  currentStage: ProductionStage;
  identityMasterHead: RevisionRef | null;
  overlayHead: RevisionRef | null;
  planHead: RevisionRef | null;
  status: 'active' | 'paused' | 'blocked' | 'cancelled' | 'exported';
  workspaceRevision: string;
};

export type CharacterIdentityMaster = {
  schemaVersion: 'character-identity-master-1';
  identityId: string;
  revision: string;
  prompt: string;
  negativePrompt: string;
  referenceResponsibility: 'prompt-only' | 'user-reference' | 'generated-reference' | 'skipped';
  originalArtifact: Artifact | null;
  normalizedArtifact: Artifact | null;
  selectedContent: string[];
  dependencyHash: string;
  status: typeof FACT_STATES[number];
};

export type DeliveryScopeOverlay = {
  schemaVersion: 'delivery-scope-overlay-1';
  overlayRevision: string;
  addedComponentIds: string[];
  enabledComponentIds: string[];
  disabledComponentIds: string[];
  variantIds: string[];
  reason: string;
  source: 'user' | 'automatic-policy' | 'migration';
  legalityResult: 'valid' | 'invalid';
};

export const PRODUCTION_TASK_KINDS = [
  'identity',
  'frame-capture',
  'image-generation',
  'normalize',
  'background-removal',
  'detection',
  'registration',
  'segmentation',
  'crop',
  'publish',
  'special-part',
  'weapon',
  'effect',
  'export',
] as const;

export type ProductionTaskKind = typeof PRODUCTION_TASK_KINDS[number];

export type ProductionTask = {
  schemaVersion: 'production-task-2';
  taskId: string;
  scope: { kind: 'production' } & ProductionTaskIdentityScope;
  kind: ProductionTaskKind;
  inputRefs: string[];
  outputRefs: string[];
  dependencyIds: string[];
  capability: string;
  feeClass: 'local' | 'provider-free' | 'provider-paid' | 'unknown';
  idempotencyKey: string;
  strategyChain: StrategyStep[];
  fallback: string | null;
  status: typeof TASK_STATES[number];
};

export type FrameTask = ProductionTask & { kind: 'frame-capture' };

export type RegistrationEvidence = {
  schemaVersion: 'registration-evidence-1';
  registrationId: string;
  sourceCoordinateSpace: string;
  targetCoordinateSpace: string;
  transform: { a: number; b: number; c: number; d: number; tx: number; ty: number };
  residualMetrics: Array<{ metricId: string; value: number; unit: string }>;
  algorithmVersion: string;
  fixtureRefs: string[];
  decision: 'usable' | 'unusable' | 'manual-required';
  maskScopeComponentIds: string[];
};

export type ComponentRevision = {
  schemaVersion: 'component-revision-v3-1' | 'component-revision-v3-2' | 'component-revision-v3-3';
  productionSource?: ProducedComponentSource;
  requirementBinding?: {
    requirementId: string; requirementRevision: string; viewKey: string; stateKey: string;
    inputRevision: string; publishedRevision: string; sourceBindingStatus: 'legacy-unverified' | 'frame-linked';
    order: { strategyOrdinal: number; taskOrdinal: number; attemptOrdinal: number };
  };
  componentId: string;
  revision: string;
  png: Artifact | null;
  mask: Artifact | null;
  sourceTaskId: string | null;
  sourceRevisionId: string;
  geometry: { x: number; y: number; width: number; height: number; anchorX: number; anchorY: number };
  technicalStatus: 'available' | 'failed' | 'skipped';
  userSelection: 'pinned' | 'automatic' | 'unselected';
  dependencies: RevisionRef[];
  sha256: string;
};

export type TechnicalCheckResult = {
  schemaVersion: 'technical-check-result-1';
  checkId: string;
  algorithmVersion: string;
  observations: Array<{ observationId: string; value: number | string | boolean; unit: string | null }>;
  decision: 'pass' | 'fail' | 'advisory';
  reasonCodes: string[];
  evidenceRefs: string[];
};

export type RoleProductionErrorRecord = {
  schemaVersion: 'role-production-error-1';
  code: string;
  featureId: string;
  objectRef: string;
  stage: ProductionStage;
  retryable: boolean;
  feeState: 'not-applicable' | 'not-sent' | 'possibly-charged' | 'charged' | 'unknown';
  fallbackTried: string[];
  maskedDetail: string;
  evidenceRefs: string[];
};

export type CoverageEntry = {
  componentId: string;
  requirement: Requirement;
  status: 'available' | 'failed' | 'skipped' | 'missing' | 'stale';
  revisionId: string | null;
};

export type ExportSnapshot = {
  schemaVersion: 'export-snapshot-1';
  profileRevision: string;
  identityRevision: string | null;
  overlayRevision: string;
  planRevision: string;
  componentHeads: RevisionRef[];
  coverage: CoverageEntry[];
  packagePolicy: { includeMasters: boolean; includeFrameReferences: boolean; allowPartial: true; zip: boolean };
  frozenHash: string;
};

export function parseProductionDraft(value: unknown, path = '$'): ProductionDraft {
  const source = versioned(value, path, 'production-draft-1', ['draftId', 'templateId', 'profileRevision', 'mode', 'currentStage', 'identityMasterHead', 'overlayHead', 'planHead', 'status', 'workspaceRevision']);
  return {
    schemaVersion: 'production-draft-1',
    draftId: text(source.draftId, path + '.draftId'),
    templateId: text(source.templateId, path + '.templateId'),
    profileRevision: hashValue(source.profileRevision, path + '.profileRevision'),
    mode: enumeration(source.mode, PRODUCTION_MODES, path + '.mode'),
    currentStage: enumeration(source.currentStage, PRODUCTION_STAGES, path + '.currentStage'),
    identityMasterHead: nullable(source.identityMasterHead, path + '.identityMasterHead', parseRevisionRef),
    overlayHead: nullable(source.overlayHead, path + '.overlayHead', parseRevisionRef),
    planHead: nullable(source.planHead, path + '.planHead', parseRevisionRef),
    status: enumeration(source.status, ['active', 'paused', 'blocked', 'cancelled', 'exported'] as const, path + '.status'),
    workspaceRevision: hashValue(source.workspaceRevision, path + '.workspaceRevision'),
  };
}

export function parseCharacterIdentityMaster(value: unknown, path = '$'): CharacterIdentityMaster {
  const source = versioned(value, path, 'character-identity-master-1', ['identityId', 'revision', 'prompt', 'negativePrompt', 'referenceResponsibility', 'originalArtifact', 'normalizedArtifact', 'selectedContent', 'dependencyHash', 'status']);
  const parsed: CharacterIdentityMaster = {
    schemaVersion: 'character-identity-master-1',
    identityId: text(source.identityId, path + '.identityId'),
    revision: hashValue(source.revision, path + '.revision'),
    prompt: text(source.prompt, path + '.prompt', true),
    negativePrompt: text(source.negativePrompt, path + '.negativePrompt', true),
    referenceResponsibility: enumeration(source.referenceResponsibility, ['prompt-only', 'user-reference', 'generated-reference', 'skipped'] as const, path + '.referenceResponsibility'),
    originalArtifact: nullable(source.originalArtifact, path + '.originalArtifact', parseCasArtifact),
    normalizedArtifact: nullable(source.normalizedArtifact, path + '.normalizedArtifact', parseCasArtifact),
    selectedContent: sortedStrings(source.selectedContent, path + '.selectedContent'),
    dependencyHash: hashValue(source.dependencyHash, path + '.dependencyHash'),
    status: enumeration(source.status, FACT_STATES, path + '.status'),
  };
  if (parsed.status === 'available' && parsed.normalizedArtifact === null) fail('identity-available-artifact-missing', path + '.normalizedArtifact', 'available identity requires normalized artifact');
  return parsed;
}

export function parseDeliveryScopeOverlay(value: unknown, path = '$'): DeliveryScopeOverlay {
  const source = versioned(value, path, 'delivery-scope-overlay-1', ['overlayRevision', 'addedComponentIds', 'enabledComponentIds', 'disabledComponentIds', 'variantIds', 'reason', 'source', 'legalityResult']);
  const parsed: DeliveryScopeOverlay = {
    schemaVersion: 'delivery-scope-overlay-1',
    overlayRevision: hashValue(source.overlayRevision, path + '.overlayRevision'),
    addedComponentIds: sortedStrings(source.addedComponentIds, path + '.addedComponentIds'),
    enabledComponentIds: sortedStrings(source.enabledComponentIds, path + '.enabledComponentIds'),
    disabledComponentIds: sortedStrings(source.disabledComponentIds, path + '.disabledComponentIds'),
    variantIds: sortedStrings(source.variantIds, path + '.variantIds'),
    reason: text(source.reason, path + '.reason', true),
    source: enumeration(source.source, ['user', 'automatic-policy', 'migration'] as const, path + '.source'),
    legalityResult: enumeration(source.legalityResult, ['valid', 'invalid'] as const, path + '.legalityResult'),
  };
  if (parsed.enabledComponentIds.some((id) => parsed.disabledComponentIds.includes(id))) fail('overlay-component-conflict', path, 'component both enabled and disabled');
  return parsed;
}

export function parseProductionTask(value: unknown, path = '$'): ProductionTask {
  const source = versioned(value, path, 'production-task-2', ['taskId', 'scope', 'kind', 'inputRefs', 'outputRefs', 'dependencyIds', 'capability', 'feeClass', 'idempotencyKey', 'strategyChain', 'fallback', 'status']);
  const rawScope = nested(source.scope, path + '.scope', ['kind', 'projectId', 'draftId', 'planBasisRevision', 'nodeSemanticKey']);
  if (rawScope.kind !== 'production') fail('production-task-scope-kind-invalid', path + '.scope.kind', String(rawScope.kind));
  const identityScope = {
    projectId: text(rawScope.projectId, path + '.scope.projectId'),
    draftId: text(rawScope.draftId, path + '.scope.draftId'),
    planBasisRevision: hashValue(rawScope.planBasisRevision, path + '.scope.planBasisRevision'),
    nodeSemanticKey: text(rawScope.nodeSemanticKey, path + '.scope.nodeSemanticKey'),
  };
  const scope = { kind: 'production' as const, ...identityScope };
  const taskId = text(source.taskId, path + '.taskId');
  if (taskId !== productionTaskId(identityScope)) fail('production-task-id-invalid', path + '.taskId', taskId);
  const dependencyIds = sortedStrings(source.dependencyIds, path + '.dependencyIds');
  if (dependencyIds.includes(taskId)) fail('production-task-self-dependency', path + '.dependencyIds', taskId);
  const idempotencyKey = text(source.idempotencyKey, path + '.idempotencyKey');
  if (idempotencyKey !== roleProductionTaskIdempotencyKey({ kind: 'production', production: identityScope })) fail('production-task-idempotency-invalid', path + '.idempotencyKey', idempotencyKey);
  return {
    schemaVersion: 'production-task-2',
    taskId,
    scope,
    kind: enumeration(source.kind, PRODUCTION_TASK_KINDS, path + '.kind'),
    inputRefs: sortedStrings(source.inputRefs, path + '.inputRefs'),
    outputRefs: sortedStrings(source.outputRefs, path + '.outputRefs'),
    dependencyIds,
    capability: text(source.capability, path + '.capability'),
    feeClass: enumeration(source.feeClass, ['local', 'provider-free', 'provider-paid', 'unknown'] as const, path + '.feeClass'),
    idempotencyKey,
    strategyChain: parseStrategyChain(source.strategyChain, path + '.strategyChain'),
    fallback: nullableText(source.fallback, path + '.fallback'),
    status: enumeration(source.status, TASK_STATES, path + '.status'),
  };
}

export function parseFrameTask(value: unknown, path = '$'): FrameTask {
  const parsed = parseProductionTask(value, path);
  if (parsed.kind !== 'frame-capture') fail('frame-task-kind-invalid', path + '.kind', parsed.kind);
  return parsed as FrameTask;
}

export function parseRegistrationEvidence(value: unknown, path = '$'): RegistrationEvidence {
  const source = versioned(value, path, 'registration-evidence-1', ['registrationId', 'sourceCoordinateSpace', 'targetCoordinateSpace', 'transform', 'residualMetrics', 'algorithmVersion', 'fixtureRefs', 'decision', 'maskScopeComponentIds']);
  const transform = nested(source.transform, path + '.transform', ['a', 'b', 'c', 'd', 'tx', 'ty']);
  const parsedTransform = {
    a: finiteNumber(transform.a, path + '.transform.a'),
    b: finiteNumber(transform.b, path + '.transform.b'),
    c: finiteNumber(transform.c, path + '.transform.c'),
    d: finiteNumber(transform.d, path + '.transform.d'),
    tx: finiteNumber(transform.tx, path + '.transform.tx'),
    ty: finiteNumber(transform.ty, path + '.transform.ty'),
  };
  if (Math.abs(parsedTransform.a * parsedTransform.d - parsedTransform.b * parsedTransform.c) < 1e-12) fail('registration-transform-singular', path + '.transform', 'matrix is singular');
  const residualMetrics = sortedObjects(arrayOf(source.residualMetrics, path + '.residualMetrics', (entry, entryPath) => {
    const item = nested(entry, entryPath, ['metricId', 'value', 'unit']);
    return { metricId: text(item.metricId, entryPath + '.metricId'), value: finiteNumber(item.value, entryPath + '.value'), unit: text(item.unit, entryPath + '.unit') };
  }), (entry) => entry.metricId, path + '.residualMetrics');
  return {
    schemaVersion: 'registration-evidence-1',
    registrationId: text(source.registrationId, path + '.registrationId'),
    sourceCoordinateSpace: text(source.sourceCoordinateSpace, path + '.sourceCoordinateSpace'),
    targetCoordinateSpace: text(source.targetCoordinateSpace, path + '.targetCoordinateSpace'),
    transform: parsedTransform,
    residualMetrics,
    algorithmVersion: text(source.algorithmVersion, path + '.algorithmVersion'),
    fixtureRefs: sortedStrings(source.fixtureRefs, path + '.fixtureRefs'),
    decision: enumeration(source.decision, ['usable', 'unusable', 'manual-required'] as const, path + '.decision'),
    maskScopeComponentIds: sortedStrings(source.maskScopeComponentIds, path + '.maskScopeComponentIds'),
  };
}

export function parseComponentRevision(value: unknown, path = '$'): ComponentRevision {
  const rawVersion = record(value, path).schemaVersion;
  const version = rawVersion === 'component-revision-v3-3' ? 'component-revision-v3-3' : rawVersion === 'component-revision-v3-2' ? 'component-revision-v3-2' : 'component-revision-v3-1';
  const source = versioned(value, path, version, ['componentId', 'revision', 'png', 'mask', 'sourceTaskId', 'sourceRevisionId', 'geometry', 'technicalStatus', 'userSelection', 'dependencies', 'sha256', ...(version !== 'component-revision-v3-1' ? ['requirementBinding'] : []), ...(version === 'component-revision-v3-3' ? ['productionSource'] : [])]);
  const geometry = nested(source.geometry, path + '.geometry', ['x', 'y', 'width', 'height', 'anchorX', 'anchorY']);
  const technicalStatus = enumeration(source.technicalStatus, ['available', 'failed', 'skipped'] as const, path + '.technicalStatus');
  const parsed: ComponentRevision = {
    schemaVersion: version,
    componentId: text(source.componentId, path + '.componentId'),
    revision: hashValue(source.revision, path + '.revision'),
    png: nullable(source.png, path + '.png', parseCasArtifact),
    mask: nullable(source.mask, path + '.mask', parseCasArtifact),
    sourceTaskId: nullableText(source.sourceTaskId, path + '.sourceTaskId'),
    sourceRevisionId: text(source.sourceRevisionId, path + '.sourceRevisionId'),
    geometry: {
      x: numberInteger(geometry.x, path + '.geometry.x'),
      y: numberInteger(geometry.y, path + '.geometry.y'),
      width: numberInteger(geometry.width, path + '.geometry.width', 1),
      height: numberInteger(geometry.height, path + '.geometry.height', 1),
      anchorX: finiteNumber(geometry.anchorX, path + '.geometry.anchorX'),
      anchorY: finiteNumber(geometry.anchorY, path + '.geometry.anchorY'),
    },
    technicalStatus,
    userSelection: enumeration(source.userSelection, ['pinned', 'automatic', 'unselected'] as const, path + '.userSelection'),
    dependencies: sortedObjects(arrayOf(source.dependencies, path + '.dependencies', parseRevisionRef), revisionRefKey, path + '.dependencies'),
    sha256: hashValue(source.sha256, path + '.sha256'),
  };
  if (technicalStatus === 'available' && parsed.png === null) fail('component-available-png-missing', path + '.png', 'available component requires PNG');
  if (version !== 'component-revision-v3-1') {
    const binding = nested(source.requirementBinding, path + '.requirementBinding', ['requirementId', 'requirementRevision', 'viewKey', 'stateKey', 'inputRevision', 'publishedRevision', 'sourceBindingStatus', 'order']);
    const order = nested(binding.order, path + '.requirementBinding.order', ['strategyOrdinal', 'taskOrdinal', 'attemptOrdinal']);
    parsed.requirementBinding = {
      requirementId: text(binding.requirementId, path + '.requirementBinding.requirementId'),
      requirementRevision: hashValue(binding.requirementRevision, path + '.requirementBinding.requirementRevision'),
      viewKey: text(binding.viewKey, path + '.requirementBinding.viewKey'),
      stateKey: text(binding.stateKey, path + '.requirementBinding.stateKey'),
      inputRevision: hashValue(binding.inputRevision, path + '.requirementBinding.inputRevision'),
      publishedRevision: hashValue(binding.publishedRevision, path + '.requirementBinding.publishedRevision'),
      sourceBindingStatus: enumeration(binding.sourceBindingStatus, version === 'component-revision-v3-3' ? ['frame-linked'] as const : ['legacy-unverified'] as const, path + '.requirementBinding.sourceBindingStatus'),
      order: { strategyOrdinal: numberInteger(order.strategyOrdinal, path + '.requirementBinding.order.strategyOrdinal', 0), taskOrdinal: numberInteger(order.taskOrdinal, path + '.requirementBinding.order.taskOrdinal', 0), attemptOrdinal: numberInteger(order.attemptOrdinal, path + '.requirementBinding.order.attemptOrdinal', 0) },
    };
    if (version === 'component-revision-v3-3') {
      const proof = parseProducedComponentSource(source.productionSource, path + '.productionSource');
      parsed.productionSource = proof;
      if (proof.componentId !== parsed.componentId || proof.publishedRevision !== parsed.requirementBinding.publishedRevision
        || proof.imageTaskId !== parsed.sourceTaskId || proof.cropRevision !== parsed.sourceRevisionId
        || parsed.requirementBinding.inputRevision !== workspaceHash({ requirementRevision: parsed.requirementBinding.requirementRevision, inputPins: proof.inputPins })) fail('component-production-source-mismatch', path, 'source and requirement pins must agree');
    }
    const { revision, ...core } = parsed;
    if (revision !== workspaceHash(core) || parsed.userSelection !== 'unselected' || parsed.png?.sha256 !== parsed.sha256) fail('component-requirement-revision-invalid', path, 'candidate hash / immutable selection / PNG mismatch');
  }
  return parsed;
}

export function parseTechnicalCheckResult(value: unknown, path = '$'): TechnicalCheckResult {
  const source = versioned(value, path, 'technical-check-result-1', ['checkId', 'algorithmVersion', 'observations', 'decision', 'reasonCodes', 'evidenceRefs']);
  const observations = sortedObjects(arrayOf(source.observations, path + '.observations', (entry, entryPath) => {
    const item = nested(entry, entryPath, ['observationId', 'value', 'unit']);
    if (!['string', 'number', 'boolean'].includes(typeof item.value) || (typeof item.value === 'number' && !Number.isFinite(item.value))) fail('technical-observation-value-invalid', entryPath + '.value', 'expected finite JSON scalar');
    return { observationId: text(item.observationId, entryPath + '.observationId'), value: item.value as number | string | boolean, unit: nullableText(item.unit, entryPath + '.unit') };
  }), (entry) => entry.observationId, path + '.observations');
  return {
    schemaVersion: 'technical-check-result-1',
    checkId: text(source.checkId, path + '.checkId'),
    algorithmVersion: text(source.algorithmVersion, path + '.algorithmVersion'),
    observations,
    decision: enumeration(source.decision, ['pass', 'fail', 'advisory'] as const, path + '.decision'),
    reasonCodes: sortedStrings(source.reasonCodes, path + '.reasonCodes'),
    evidenceRefs: sortedStrings(source.evidenceRefs, path + '.evidenceRefs'),
  };
}

export function parseRoleProductionErrorRecord(value: unknown, path = '$'): RoleProductionErrorRecord {
  const source = versioned(value, path, 'role-production-error-1', ['code', 'featureId', 'objectRef', 'stage', 'retryable', 'feeState', 'fallbackTried', 'maskedDetail', 'evidenceRefs']);
  const maskedDetail = text(source.maskedDetail, path + '.maskedDetail', true);
  if (/(?:Bearer\s+|sk-[A-Za-z0-9_-]{12,}|api[_-]?key\s*[:=])/iu.test(maskedDetail)) fail('role-production-error-secret-invalid', path + '.maskedDetail', 'credential-like detail forbidden');
  return {
    schemaVersion: 'role-production-error-1',
    code: text(source.code, path + '.code'),
    featureId: text(source.featureId, path + '.featureId'),
    objectRef: text(source.objectRef, path + '.objectRef'),
    stage: enumeration(source.stage, PRODUCTION_STAGES, path + '.stage'),
    retryable: bool(source.retryable, path + '.retryable'),
    feeState: enumeration(source.feeState, ['not-applicable', 'not-sent', 'possibly-charged', 'charged', 'unknown'] as const, path + '.feeState'),
    fallbackTried: sortedStrings(source.fallbackTried, path + '.fallbackTried'),
    maskedDetail,
    evidenceRefs: sortedStrings(source.evidenceRefs, path + '.evidenceRefs'),
  };
}

export function parseExportSnapshot(value: unknown, path = '$'): ExportSnapshot {
  const source = versioned(value, path, 'export-snapshot-1', ['profileRevision', 'identityRevision', 'overlayRevision', 'planRevision', 'componentHeads', 'coverage', 'packagePolicy', 'frozenHash']);
  const policy = nested(source.packagePolicy, path + '.packagePolicy', ['includeMasters', 'includeFrameReferences', 'allowPartial', 'zip']);
  if (policy.allowPartial !== true) fail('export-snapshot-partial-policy-invalid', path + '.packagePolicy.allowPartial', 'partial export must be allowed');
  const coverage = sortedObjects(arrayOf(source.coverage, path + '.coverage', parseCoverageEntry), (entry) => entry.componentId, path + '.coverage');
  return {
    schemaVersion: 'export-snapshot-1',
    profileRevision: hashValue(source.profileRevision, path + '.profileRevision'),
    identityRevision: source.identityRevision === null ? null : hashValue(source.identityRevision, path + '.identityRevision'),
    overlayRevision: hashValue(source.overlayRevision, path + '.overlayRevision'),
    planRevision: hashValue(source.planRevision, path + '.planRevision'),
    componentHeads: sortedObjects(arrayOf(source.componentHeads, path + '.componentHeads', parseRevisionRef), revisionRefKey, path + '.componentHeads'),
    coverage,
    packagePolicy: {
      includeMasters: bool(policy.includeMasters, path + '.packagePolicy.includeMasters'),
      includeFrameReferences: bool(policy.includeFrameReferences, path + '.packagePolicy.includeFrameReferences'),
      allowPartial: true,
      zip: bool(policy.zip, path + '.packagePolicy.zip'),
    },
    frozenHash: hashValue(source.frozenHash, path + '.frozenHash'),
  };
}

function parseCoverageEntry(value: unknown, path: string): CoverageEntry {
  const source = nested(value, path, ['componentId', 'requirement', 'status', 'revisionId']);
  return {
    componentId: text(source.componentId, path + '.componentId'),
    requirement: enumeration(source.requirement, REQUIREMENTS, path + '.requirement'),
    status: enumeration(source.status, ['available', 'failed', 'skipped', 'missing', 'stale'] as const, path + '.status'),
    revisionId: nullableText(source.revisionId, path + '.revisionId'),
  };
}
