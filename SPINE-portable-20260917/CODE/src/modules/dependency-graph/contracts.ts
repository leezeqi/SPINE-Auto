import {
  arrayOf,
  bool,
  enumeration,
  exactKeys,
  hash,
  record,
  schema,
  text,
} from '../contracts/validation.ts';

export const DEPENDENCY_ENTITY_TYPES = [
  'TemplateProductionProfile',
  'FramePreset',
  'CharacterIdentityMaster',
  'DeliveryScopeOverlay',
  'ProductionPlan',
  'ProductionTask',
  'ProductionImage',
  'RegistrationEvidence',
  'MaskRevision',
  'CandidateRevision',
  'ComponentRevision',
  'CoverageSummary',
  'WeaponAssembly',
  'ExportSnapshot',
  'ProviderSelectionSnapshot',
  'StyleLock',
  'GenerationTaskInput',
  'ComponentRequirementInput',
  'ComponentStructureIdentity',
  'GenerationFrameReferences',
  'TechnicalCheckResult',
  'ImageExecutionRequest',
  'ImageOutputReceipt',
  'ImageLifecycleRevision',
  'ArtifactRetirementPlan',
  'ArtifactRetirementReceipt',
  'ImageTaskResult',
  'NormalizedProductionImage',
  'ComponentDetectionRevision',
  'SpatialRegistrationRevision',
  'ComponentMaskRevision',
  'ManualMaskEditDraft',
  'ComponentCropRevision',
  'PublishedComponentRevision',
  'ComponentCoverageRevision',
  'ResultSummaryRevision',
  'RoleProductionExportSnapshot',
  'SpecialPartRevision',
  'SpecialAssetArtifactRevision',
  'WeaponRevision',
  'WeaponSegmentRevision',
  'WeaponDecisionRevision',
  'EffectRevision',
  'TemplateFrameCaptureRevision',
  'ProjectFrameCaptureRevision',
] as const;

export const DEPENDENCY_RELATIONS = [
  'profile-input',
  'identity-input',
  'overlay-input',
  'plan-input',
  'image-input',
  'registration-input',
  'mask-input',
  'component-input',
  'provider-input',
  'algorithm-input',
  'task-output',
  'observed-input',
  'artifact-source',
] as const;

export const DEPENDENCY_CHANGE_KINDS = [
  'template-profile',
  'identity-master',
  'production-plan',
  'production-image',
  'manual-component-edit',
  'record-head',
] as const;

export type DependencyEntityType = typeof DEPENDENCY_ENTITY_TYPES[number];
export type DependencyRelation = typeof DEPENDENCY_RELATIONS[number];
export type DependencyChangeKind = typeof DEPENDENCY_CHANGE_KINDS[number];

export type DependencyNodeV1 = {
  nodeId: string;
  objectRef: string;
  entityType: DependencyEntityType;
  revisionId: string;
  current: boolean;
};

export type DependencyEdgeV1 = {
  edgeId: string;
  fromNodeId: string;
  toNodeId: string;
  relation: DependencyRelation;
};

export type DependencyGraphSnapshotV1 = {
  schemaVersion: 'role-production-dependency-graph-1';
  nodes: DependencyNodeV1[];
  edges: DependencyEdgeV1[];
};

export type DependencyHeadChangeV1 = {
  objectRef: string;
  fromRevisionId: string;
  toRevisionId: string;
  changeKind: DependencyChangeKind;
};

export type StaleReasonV1 = DependencyHeadChangeV1 & {
  chain: string[];
};

export type StaleNodeV1 = {
  nodeId: string;
  objectRef: string;
  entityType: DependencyEntityType;
  revisionId: string;
  reasons: StaleReasonV1[];
};

export type StalePropagationResultV1 = {
  schemaVersion: 'role-production-stale-result-1';
  stale: StaleNodeV1[];
};

export function parseDependencyGraphSnapshotV1(value: unknown): DependencyGraphSnapshotV1 {
  const source = record(value, '$');
  schema(source, 'role-production-dependency-graph-1', '$');
  exactKeys(source, ['schemaVersion', 'nodes', 'edges'], '$');
  const nodes = arrayOf(source.nodes, '$.nodes', parseNode);
  const edges = arrayOf(source.edges, '$.edges', parseEdge);
  requireSortedUnique(nodes.map((node) => node.nodeId), 'DEPENDENCY_NODES_ORDER_INVALID');
  requireSortedUnique(edges.map((edge) => edge.edgeId), 'DEPENDENCY_EDGES_ORDER_INVALID');
  const nodeIds = new Set(nodes.map((node) => node.nodeId));
  const semanticEdges = new Set<string>();
  for (const edge of edges) {
    if (!nodeIds.has(edge.fromNodeId) || !nodeIds.has(edge.toNodeId)) throw dependencyError('DEPENDENCY_EDGE_ENDPOINT_UNKNOWN');
    if (edge.fromNodeId === edge.toNodeId) throw dependencyError('DEPENDENCY_SELF_EDGE_INVALID');
    const semanticKey = `${edge.fromNodeId}\0${edge.toNodeId}\0${edge.relation}`;
    if (semanticEdges.has(semanticKey)) throw dependencyError('DEPENDENCY_EDGE_DUPLICATE');
    semanticEdges.add(semanticKey);
  }
  const byObject = new Map<string, DependencyNodeV1[]>();
  for (const node of nodes) byObject.set(node.objectRef, [...(byObject.get(node.objectRef) ?? []), node]);
  for (const [objectRef, revisions] of byObject) {
    if (revisions.filter((node) => node.current).length !== 1) throw dependencyError('DEPENDENCY_CURRENT_HEAD_CARDINALITY', objectRef);
    if (new Set(revisions.map((node) => node.revisionId)).size !== revisions.length) throw dependencyError('DEPENDENCY_OBJECT_REVISION_DUPLICATE', objectRef);
  }
  assertAcyclic(nodes, edges);
  return { schemaVersion: 'role-production-dependency-graph-1', nodes, edges };
}

export function parseDependencyHeadChangeV1(value: unknown): DependencyHeadChangeV1 {
  const source = record(value, '$');
  exactKeys(source, ['objectRef', 'fromRevisionId', 'toRevisionId', 'changeKind'], '$');
  const fromRevisionId = hash(source.fromRevisionId, '$.fromRevisionId');
  const toRevisionId = hash(source.toRevisionId, '$.toRevisionId');
  if (fromRevisionId === toRevisionId) throw dependencyError('DEPENDENCY_HEAD_CHANGE_NOOP');
  return {
    objectRef: objectReference(source.objectRef, '$.objectRef'),
    fromRevisionId,
    toRevisionId,
    changeKind: enumeration(source.changeKind, DEPENDENCY_CHANGE_KINDS, '$.changeKind'),
  };
}

export function objectReference(value: unknown, path: string): string {
  const parsed = text(value, path);
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/-]{2,255}$/u.test(parsed)) throw dependencyError('DEPENDENCY_OBJECT_REF_INVALID');
  return parsed;
}

function parseNode(value: unknown, path: string): DependencyNodeV1 {
  const source = record(value, path);
  exactKeys(source, ['nodeId', 'objectRef', 'entityType', 'revisionId', 'current'], path);
  return {
    nodeId: hash(source.nodeId, `${path}.nodeId`),
    objectRef: objectReference(source.objectRef, `${path}.objectRef`),
    entityType: enumeration(source.entityType, DEPENDENCY_ENTITY_TYPES, `${path}.entityType`),
    revisionId: hash(source.revisionId, `${path}.revisionId`),
    current: bool(source.current, `${path}.current`),
  };
}

function parseEdge(value: unknown, path: string): DependencyEdgeV1 {
  const source = record(value, path);
  exactKeys(source, ['edgeId', 'fromNodeId', 'toNodeId', 'relation'], path);
  return {
    edgeId: hash(source.edgeId, `${path}.edgeId`),
    fromNodeId: hash(source.fromNodeId, `${path}.fromNodeId`),
    toNodeId: hash(source.toNodeId, `${path}.toNodeId`),
    relation: enumeration(source.relation, DEPENDENCY_RELATIONS, `${path}.relation`),
  };
}

function requireSortedUnique(values: string[], code: string) {
  if (new Set(values).size !== values.length || values.some((value, index) => index > 0 && values[index - 1]! >= value)) {
    throw dependencyError(code);
  }
}

function assertAcyclic(nodes: DependencyNodeV1[], edges: DependencyEdgeV1[]) {
  const outgoing = new Map(nodes.map((node) => [node.nodeId, [] as string[]]));
  const indegree = new Map(nodes.map((node) => [node.nodeId, 0]));
  for (const edge of edges) {
    outgoing.get(edge.fromNodeId)!.push(edge.toNodeId);
    indegree.set(edge.toNodeId, indegree.get(edge.toNodeId)! + 1);
  }
  const queue = [...nodes.map((node) => node.nodeId).filter((nodeId) => indegree.get(nodeId) === 0)].sort();
  let visited = 0;
  while (queue.length) {
    const nodeId = queue.shift()!;
    visited += 1;
    for (const next of outgoing.get(nodeId)!.sort()) {
      const remaining = indegree.get(next)! - 1;
      indegree.set(next, remaining);
      if (remaining === 0) insertSorted(queue, next);
    }
  }
  if (visited !== nodes.length) throw dependencyError('DEPENDENCY_GRAPH_CYCLE');
}

function insertSorted(values: string[], value: string) {
  const index = values.findIndex((entry) => entry > value);
  if (index < 0) values.push(value);
  else values.splice(index, 0, value);
}

function dependencyError(code: string, detail = ''): Error & { code: string } {
  return Object.assign(new Error(detail ? `${code}:${detail}` : code), { code });
}
