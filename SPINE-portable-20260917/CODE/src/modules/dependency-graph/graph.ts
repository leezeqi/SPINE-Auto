import { canonicalJson, compareUnicodeCodePoints, hashCanonical, stableTaggedId } from '../contracts/canonical.ts';
import {
  parseDependencyGraphSnapshotV1,
  parseDependencyHeadChangeV1,
  type DependencyChangeKind,
  type DependencyEdgeV1,
  type DependencyEntityType,
  type DependencyGraphSnapshotV1,
  type DependencyHeadChangeV1,
  type DependencyNodeV1,
  type DependencyRelation,
  type StaleNodeV1,
  type StalePropagationResultV1,
  type StaleReasonV1,
} from './contracts.ts';

export const DEPENDENCY_CHANGE_RULES: Readonly<Record<DependencyChangeKind, { sourceType: DependencyEntityType | null; description: string }>> = Object.freeze({
  'template-profile': { sourceType: 'TemplateProductionProfile', description: 'Profile 或资产指纹变化沿显式边失效帧、计划与下游成果' },
  'identity-master': { sourceType: 'CharacterIdentityMaster', description: '身份变化只失效显式声明身份依赖的图片和下游成果' },
  'production-plan': { sourceType: 'ProductionPlan', description: '计划变化只失效引用旧计划 revision 的任务和下游成果' },
  'production-image': { sourceType: 'ProductionImage', description: '图片替换只失效引用该图片的处理、组件与汇总成果' },
  'manual-component-edit': { sourceType: 'ComponentRevision', description: '组件人工编辑只失效该组件的汇总、重组和导出依赖' },
  'record-head': { sourceType: null, description: '实际同类型 Workspace 对象的 current 变化沿已解析的显式输入边传播' },
});

export async function dependencyNode(input: Omit<DependencyNodeV1, 'nodeId'>): Promise<DependencyNodeV1> {
  return { ...input, nodeId: await stableTaggedId('dependency-node-v1', input.objectRef, input.revisionId) };
}

export async function dependencyEdge(input: Omit<DependencyEdgeV1, 'edgeId'>): Promise<DependencyEdgeV1> {
  return { ...input, edgeId: await stableTaggedId('dependency-edge-v1', input.fromNodeId, input.toNodeId, input.relation) };
}

export function buildDependencyGraph(nodes: DependencyNodeV1[], edges: DependencyEdgeV1[]): DependencyGraphSnapshotV1 {
  return parseDependencyGraphSnapshotV1({
    schemaVersion: 'role-production-dependency-graph-1',
    nodes: [...nodes].sort((left, right) => compareUnicodeCodePoints(left.nodeId, right.nodeId)),
    edges: [...edges].sort((left, right) => compareUnicodeCodePoints(left.edgeId, right.edgeId)),
  });
}

export function resolveCurrentHeads(graphValue: DependencyGraphSnapshotV1): Readonly<Record<string, DependencyNodeV1>> {
  const graph = parseDependencyGraphSnapshotV1(graphValue);
  return Object.freeze(Object.fromEntries(graph.nodes.filter((node) => node.current).sort(compareObjectRef).map((node) => [node.objectRef, node])));
}

export function traceUpstream(graphValue: DependencyGraphSnapshotV1, nodeId: string): {
  nodeId: string;
  directInputNodeIds: string[];
  upstreamNodeIds: string[];
  paths: string[][];
} {
  const graph = parseDependencyGraphSnapshotV1(graphValue);
  requireNode(graph, nodeId);
  const incoming = incomingMap(graph);
  const directInputNodeIds = [...(incoming.get(nodeId) ?? [])].sort();
  const paths: string[][] = [];
  const visit = (current: string, suffix: string[]) => {
    const parents = [...(incoming.get(current) ?? [])].sort();
    if (parents.length === 0) {
      if (suffix.length > 1) paths.push([...suffix].reverse());
      return;
    }
    for (const parent of parents) visit(parent, [...suffix, parent]);
  };
  visit(nodeId, [nodeId]);
  paths.sort(compareChains);
  const upstreamNodeIds = [...new Set(paths.flatMap((path) => path.slice(0, -1)))].sort();
  return { nodeId, directInputNodeIds, upstreamNodeIds, paths };
}

export function propagateStale(graphValue: DependencyGraphSnapshotV1, changesValue: DependencyHeadChangeV1[], includeHistory = false): StalePropagationResultV1 {
  const graph = parseDependencyGraphSnapshotV1(graphValue);
  const changes = changesValue.map(parseDependencyHeadChangeV1).sort((left, right) => compareUnicodeCodePoints(canonicalJson(left), canonicalJson(right)));
  const outgoing = outgoingMap(graph, 'head-change');
  const inherited = outgoingMap(graph, 'upstream-change');
  const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const stale = new Map<string, StaleNodeV1>();
  for (const change of changes) {
    const source = graph.nodes.find((node) => node.objectRef === change.objectRef && node.revisionId === change.fromRevisionId);
    const target = graph.nodes.find((node) => node.objectRef === change.objectRef && node.revisionId === change.toRevisionId);
    if (!source || !target || !target.current) throw graphError('DEPENDENCY_HEAD_CHANGE_UNRESOLVED');
    const rule = DEPENDENCY_CHANGE_RULES[change.changeKind];
    if (source.entityType !== target.entityType || (rule.sourceType && source.entityType !== rule.sourceType)) throw graphError('DEPENDENCY_CHANGE_KIND_SOURCE_MISMATCH');
    const queue: Array<{ nodeId: string; chain: string[] }> = [...(outgoing.get(source.nodeId) ?? [])].sort().map((nodeId) => ({ nodeId, chain: [source.nodeId, nodeId] }));
    const shortest = new Map<string, string[]>();
    while (queue.length) {
      const candidate = queue.shift()!;
      const existing = shortest.get(candidate.nodeId);
      if (existing && compareChains(existing, candidate.chain) <= 0) continue;
      shortest.set(candidate.nodeId, candidate.chain);
      for (const child of [...(inherited.get(candidate.nodeId) ?? [])].sort()) queue.push({ nodeId: child, chain: [...candidate.chain, child] });
      queue.sort((left, right) => compareChains(left.chain, right.chain));
    }
    for (const [nodeId, chain] of shortest) {
      const node = byId.get(nodeId)!;
      if (!node.current && !includeHistory) continue;
      const reason: StaleReasonV1 = { ...change, chain };
      const current = stale.get(nodeId) ?? { nodeId, objectRef: node.objectRef, entityType: node.entityType, revisionId: node.revisionId, reasons: [] };
      current.reasons.push(reason);
      current.reasons.sort((left, right) => compareUnicodeCodePoints(canonicalJson(left), canonicalJson(right)));
      stale.set(nodeId, current);
    }
  }
  return { schemaVersion: 'role-production-stale-result-1', stale: [...stale.values()].sort((left, right) => compareUnicodeCodePoints(left.nodeId, right.nodeId)) };
}

export function switchCurrentHead(
  graphValue: DependencyGraphSnapshotV1,
  objectRef: string,
  targetRevisionId: string,
  changeKind: DependencyChangeKind,
): { graph: DependencyGraphSnapshotV1; change: DependencyHeadChangeV1 } {
  const graph = parseDependencyGraphSnapshotV1(graphValue);
  const revisions = graph.nodes.filter((node) => node.objectRef === objectRef);
  const current = revisions.find((node) => node.current);
  const target = revisions.find((node) => node.revisionId === targetRevisionId);
  if (!current || !target) throw graphError('DEPENDENCY_HEAD_TARGET_UNKNOWN');
  const change = parseDependencyHeadChangeV1({ objectRef, fromRevisionId: current.revisionId, toRevisionId: target.revisionId, changeKind });
  const expectedType = DEPENDENCY_CHANGE_RULES[changeKind].sourceType;
  if (current.entityType !== target.entityType || (expectedType && current.entityType !== expectedType)) throw graphError('DEPENDENCY_CHANGE_KIND_SOURCE_MISMATCH');
  const nodes = graph.nodes.map((node) => node.objectRef === objectRef ? { ...node, current: node.revisionId === targetRevisionId } : node);
  return { graph: buildDependencyGraph(nodes, graph.edges), change };
}

export async function staleResultHash(result: StalePropagationResultV1): Promise<string> {
  return hashCanonical(result);
}

function incomingMap(graph: DependencyGraphSnapshotV1): Map<string, string[]> {
  const result = new Map(graph.nodes.map((node) => [node.nodeId, [] as string[]]));
  for (const edge of graph.edges) result.get(edge.toNodeId)!.push(edge.fromNodeId);
  return result;
}

function outgoingMap(graph: DependencyGraphSnapshotV1, cause: 'head-change' | 'upstream-change'): Map<string, string[]> {
  const result = new Map(graph.nodes.map((node) => [node.nodeId, [] as string[]]));
  for (const edge of graph.edges) {
    // A selected immutable artifact does not change when another view is
    // published. A report that already records stale is a head observation,
    // not a request to recompute it forever from the same known stale input.
    if (cause === 'head-change' && edge.relation === 'artifact-source') continue;
    if (cause === 'upstream-change' && edge.relation === 'observed-input') continue;
    result.get(edge.fromNodeId)!.push(edge.toNodeId);
  }
  return result;
}

function requireNode(graph: DependencyGraphSnapshotV1, nodeId: string) {
  if (!graph.nodes.some((node) => node.nodeId === nodeId)) throw graphError('DEPENDENCY_NODE_UNKNOWN');
}

function compareObjectRef(left: DependencyNodeV1, right: DependencyNodeV1): number {
  return compareUnicodeCodePoints(left.objectRef, right.objectRef);
}

function compareChains(left: string[], right: string[]): number {
  if (left.length !== right.length) return left.length - right.length;
  return compareUnicodeCodePoints(left.join('\0'), right.join('\0'));
}

function graphError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

export type { DependencyGraphSnapshotV1, DependencyHeadChangeV1, DependencyNodeV1, DependencyRelation };
