import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import { createWorkspaceRecord, readWorkspaceRecord, recordRef, writeWorkspaceRecord } from '../workspace-records/records.ts';
import { WorkspaceCas } from './cas.ts';
import {
  assertNoCredentialMaterial,
  compareCodePoints,
  hashBytes,
  parseCommandReceipt,
  parseWorkspaceCurrent,
  parseWorkspaceHead,
  parseWorkspaceIndex,
  parseWorkspaceRoot,
  recordRefKey,
  stableWorkspaceId,
  workspaceHash,
  workspacePathSegment,
  WorkspaceContractError,
  type WorkspaceArtifactRef,
  type WorkspaceCommandReceiptV2,
  type WorkspaceCurrentV2,
  type WorkspaceHeadV2,
  type WorkspaceIndexV2,
  type WorkspaceOwner,
  type WorkspaceRecordRef,
  type WorkspaceRecordV2,
  type WorkspaceRootV2,
} from './contracts.ts';

export type WorkspaceCrashPoint = 'after-staged' | 'after-verified' | 'after-content-published' | 'after-current-swapped';
export type WorkspaceTestWritePolicy = {
  policyStatus: 'approved-test-only';
  rootKind: 'temporary-test';
  leaseDurationMs: number;
};
export type WorkspaceProductWritePolicy = {
  policyStatus: 'approved-local-product';
  rootKind: 'known-folder';
  leaseDurationMs: number;
};
export type WorkspaceWritePolicy = WorkspaceTestWritePolicy | WorkspaceProductWritePolicy;
export type WorkspaceCommitInput = {
  commandId: string;
  owner: WorkspaceOwner;
  aggregateId: string;
  expectedHeadRevisionId: string | null;
  records: Array<{
    entityType: string;
    entityId: string;
    parentRevisionId: string | null;
    payload: Record<string, unknown>;
  }>;
  artifacts?: Array<{ bytes: Uint8Array; mediaType: string }>;
  crashPoint?: WorkspaceCrashPoint;
  now?: string;
};
export type WorkspaceCommitResult = {
  replayed: boolean;
  receipt: WorkspaceCommandReceiptV2;
  current: WorkspaceCurrentV2;
  root: WorkspaceRootV2;
  head: WorkspaceHeadV2;
  index: WorkspaceIndexV2;
  actualCounts: { workspaceCommits: 0 | 1; realOrExternalProviderRequests: 0 };
};
export type WorkspaceReadSnapshot = {
  current: WorkspaceCurrentV2;
  root: WorkspaceRootV2;
  head: WorkspaceHeadV2 | null;
  index: WorkspaceIndexV2 | null;
};

export type WorkspaceTransactionJournalV2 = {
  schemaVersion: 2;
  transactionId: string;
  target: {
    kind: 'owner';
    owner: WorkspaceOwner;
    aggregateId: string;
    expectedHeadRevisionId: string | null;
    proposedHeadRevisionId: string;
  };
  commandId: string;
  canonicalPlanSha256: string;
  phase: 'staged' | 'verified' | 'content-published' | 'current-swapped' | 'aborted';
  fence: number;
  proposedWorkspaceRootRevisionId: string;
  receiptSha256: string;
  stagedRecordRefs: WorkspaceRecordRef[];
  stagedArtifactRefs: WorkspaceArtifactRef[];
};

const OWNER_ORDER: WorkspaceOwner[] = ['delivery', 'execution', 'production', 'template'];
const LAYOUT = [
  'cas/sha256', 'entities/template', 'entities/production', 'entities/execution', 'entities/delivery',
  'heads/template', 'heads/production', 'heads/execution', 'heads/delivery',
  'indexes/template', 'indexes/production', 'indexes/execution', 'indexes/delivery',
  'commands', 'snapshots', 'packages', 'trash', 'kernel/gc/plans', 'kernel/gc/receipts',
  'policies', 'journal/.staging', 'locks',
];

export class WorkspaceKernel {
  readonly root: string;
  readonly cas: WorkspaceCas;
  readonly policy: WorkspaceWritePolicy;
  private maintenanceLeaseId: string | null = null;

  constructor(root: string, policy: WorkspaceWritePolicy) {
    const approvedTest = policy?.policyStatus === 'approved-test-only' && policy.rootKind === 'temporary-test';
    const approvedProduct = policy?.policyStatus === 'approved-local-product' && policy.rootKind === 'known-folder';
    if ((!approvedTest && !approvedProduct) || !Number.isSafeInteger(policy.leaseDurationMs) || policy.leaseDurationMs < 1000) throw new WorkspaceContractError('WORKSPACE_STORAGE_POLICY_UNAPPROVED', 'workspace write policy is not an approved test or local product policy');
    this.root = safeRoot(root);
    this.policy = { ...policy };
    fs.mkdirSync(this.root, { recursive: true });
    for (const relative of LAYOUT) fs.mkdirSync(contained(this.root, path.join(this.root, relative)), { recursive: true });
    this.cas = new WorkspaceCas(this.root);
    this.initializeGenesis();
  }

  read(owner: WorkspaceOwner, aggregateId: string): WorkspaceReadSnapshot {
    const current = parseWorkspaceCurrent(readJson(this.currentPath()));
    const root = parseWorkspaceRoot(readJson(this.snapshotPath(current.workspaceRootRevisionId)));
    if (root.workspaceRootRevisionId !== current.workspaceRootRevisionId || workspaceHash(root) !== current.workspaceRootSha256) {
      throw new WorkspaceContractError('WORKSPACE_CURRENT_ROOT_MISMATCH', current.workspaceRootRevisionId);
    }
    const ownerHead = root.ownerHeads.find((entry) => entry.owner === owner && entry.aggregateId === aggregateId) ?? null;
    if (!ownerHead) return { current, root, head: null, index: null };
    const head = parseWorkspaceHead(readJson(this.headPath(owner, aggregateId, ownerHead.headRevisionId)));
    if (head.owner !== owner || head.aggregateId !== aggregateId || head.headRevisionId !== ownerHead.headRevisionId || head.entityIndexRevisionId !== ownerHead.entityIndexRevisionId || head.closureSha256 !== ownerHead.closureSha256) {
      throw new WorkspaceContractError('WORKSPACE_OWNER_HEAD_MISMATCH', ownerHead.headRevisionId);
    }
    const index = parseWorkspaceIndex(readJson(this.indexPath(owner, head.entityIndexRevisionId)));
    if (index.owner !== owner || index.aggregateId !== aggregateId || index.entityIndexRevisionId !== head.entityIndexRevisionId
      || canonicalJson(index.currentRecordHeads) !== canonicalJson(head.currentRecordHeads)
      || canonicalJson(index.artifactRefs) !== canonicalJson(head.artifactRefs)) {
      throw new WorkspaceContractError('WORKSPACE_HEAD_INDEX_MISMATCH', head.headRevisionId);
    }
    return { current, root, head, index };
  }

  commit(input: WorkspaceCommitInput): WorkspaceCommitResult {
    this.assertMaintenanceAvailable();
    const logical = normalizeLogicalInput(input);
    assertNoCredentialMaterial(logical);
    const canonicalInputSha256 = workspaceHash(logical);
    const initial = this.read(input.owner, input.aggregateId);
    const priorReceipt = this.tryReadReceipt(input.commandId);
    if (priorReceipt && priorReceipt.canonicalInputSha256 !== canonicalInputSha256) {
      throw new WorkspaceContractError('COMMAND_ID_INPUT_MISMATCH', input.commandId);
    }
    if (priorReceipt && initial.root.commandReceiptRefs.some((entry) => entry.commandId === input.commandId && entry.receiptSha256 === priorReceipt.receiptSha256)) {
      return this.replayedResult(priorReceipt);
    }
    const initialHeadRevisionId = initial.head?.headRevisionId ?? null;
    if (initialHeadRevisionId !== input.expectedHeadRevisionId) throw new WorkspaceContractError('HEAD_CONFLICT', input.aggregateId);
    validateRecordLineage(input.records, initial.index?.currentRecordHeads ?? []);

    // Logical record time may be replayed from frozen evidence. Process leases must
    // use the current wall clock or an older replay can look permanently locked.
    const lease = this.acquireLock(input.owner, input.aggregateId);
    try {
      const base = this.read(input.owner, input.aggregateId);
      if ((base.head?.headRevisionId ?? null) !== input.expectedHeadRevisionId || base.current.workspaceRootRevisionId !== initial.current.workspaceRootRevisionId) {
        throw new WorkspaceContractError('HEAD_CONFLICT', input.aggregateId);
      }
      const plan = buildCommitPlan({ input, canonicalInputSha256, base });
      plan.journal.fence = lease.fence;
      const stageRoot = this.stagePlan(plan, input.artifacts ?? []);
      this.writeJournal(plan.journal, 'staged');
      simulateCrash(input.crashPoint, 'after-staged');

      verifyStage(stageRoot, plan, input.artifacts ?? []);
      this.writeJournal(plan.journal, 'verified');
      simulateCrash(input.crashPoint, 'after-verified');

      this.assertLease(lease);
      if (this.read(input.owner, input.aggregateId).current.workspaceRootRevisionId !== base.current.workspaceRootRevisionId) throw new WorkspaceContractError('HEAD_CONFLICT', input.aggregateId);
      this.publishContent(plan, input.artifacts ?? []);
      this.writeJournal(plan.journal, 'content-published');
      simulateCrash(input.crashPoint, 'after-content-published');

      this.assertLease(lease);
      if (this.read(input.owner, input.aggregateId).current.workspaceRootRevisionId !== base.current.workspaceRootRevisionId) throw new WorkspaceContractError('HEAD_CONFLICT', input.aggregateId);
      writeReplaceJson(this.currentPath(), plan.current, (value) => parseWorkspaceCurrent(value));
      simulateCrash(input.crashPoint, 'after-current-swapped');
      this.writeJournal(plan.journal, 'current-swapped');
      return { replayed: false, receipt: plan.receipt, current: plan.current, root: plan.root, head: plan.head, index: plan.index, actualCounts: { workspaceCommits: 1, realOrExternalProviderRequests: 0 } };
    } finally {
      this.releaseLock(lease);
    }
  }

  readPinnedArtifact(ref: WorkspaceArtifactRef): Buffer { this.assertMaintenanceAvailable(); return this.cas.read(ref); }
  readRecord(ref: WorkspaceRecordRef): WorkspaceRecordV2 { return readWorkspaceRecord(this.root, ref); }

  withMaintenanceFence<T>(operation: () => T): T {
    if (this.maintenanceLeaseId) throw new WorkspaceContractError('WORKSPACE_MAINTENANCE_BUSY', this.maintenanceLeaseId);
    const target = contained(this.root, path.join(this.root, 'locks', 'workspace-maintenance.json'));
    const leaseId = stableWorkspaceId('workspace-maintenance', [String(process.pid), randomUUID()]);
    let handle: number | null = null;
    try {
      handle = fs.openSync(target, 'wx');
      fs.writeFileSync(handle, `${JSON.stringify({ schemaVersion: 1, leaseId, ownerProcessId: String(process.pid), acquiredAt: new Date().toISOString() })}\n`, 'utf8');
      fs.fsyncSync(handle);
      this.maintenanceLeaseId = leaseId;
      return operation();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') throw new WorkspaceContractError('WORKSPACE_MAINTENANCE_BUSY', 'workspace-maintenance');
      throw error;
    } finally {
      if (handle !== null) fs.closeSync(handle);
      if (this.maintenanceLeaseId === leaseId) {
        this.maintenanceLeaseId = null;
        try { fs.rmSync(target, { force: true }); } catch { /* recovery may remove a stale test lease */ }
      }
    }
  }

  private initializeGenesis() {
    const currentPath = this.currentPath();
    if (fs.existsSync(currentPath)) {
      this.read('template', 'workspace-genesis-probe');
      return;
    }
    const workspaceRootRevisionId = stableWorkspaceId('workspace-root', ['workspace-v2-local', 'genesis']);
    const preimage = {
      schemaVersion: 2 as const,
      workspaceId: 'workspace-v2-local',
      workspaceRootRevisionId,
      parentWorkspaceRootRevisionId: null,
      ownerHeads: [],
      commandReceiptRefs: [],
    };
    const root = parseWorkspaceRoot({ ...preimage, rootClosureSha256: workspaceHash(preimage) });
    writeImmutableJson(this.snapshotPath(workspaceRootRevisionId), root, (value) => parseWorkspaceRoot(value));
    const current = parseWorkspaceCurrent({ schemaVersion: 2, workspaceRootRevisionId, workspaceRootSha256: workspaceHash(root) });
    writeReplaceJson(currentPath, current, (value) => parseWorkspaceCurrent(value));
  }

  private replayedResult(receipt: WorkspaceCommandReceiptV2): WorkspaceCommitResult {
    const snapshot = this.read(receipt.owner, receipt.aggregateId);
    if (!snapshot.head || !snapshot.index) throw new WorkspaceContractError('WORKSPACE_RECEIPT_HEAD_UNREACHABLE', receipt.commandId);
    return { replayed: true, receipt, current: snapshot.current, root: snapshot.root, head: snapshot.head, index: snapshot.index, actualCounts: { workspaceCommits: 0, realOrExternalProviderRequests: 0 } };
  }

  private tryReadReceipt(commandId: string): WorkspaceCommandReceiptV2 | null {
    const target = this.receiptPath(commandId);
    return fs.existsSync(target) ? parseCommandReceipt(readJson(target)) : null;
  }

  private stagePlan(plan: CommitPlan, artifacts: WorkspaceCommitInput['artifacts']): string {
    const stageRoot = contained(this.root, path.join(this.root, 'journal', '.staging', workspacePathSegment(plan.journal.transactionId)));
    fs.mkdirSync(stageRoot, { recursive: true });
    plan.records.forEach((record, index) => writeImmutableJson(path.join(stageRoot, `record-${index}.json`), record, (value) => parseWorkspaceRecordForStage(value)));
    writeImmutableJson(path.join(stageRoot, 'index.json'), plan.index, (value) => parseWorkspaceIndex(value));
    writeImmutableJson(path.join(stageRoot, 'head.json'), plan.head, (value) => parseWorkspaceHead(value));
    writeImmutableJson(path.join(stageRoot, 'receipt.json'), plan.receipt, (value) => parseCommandReceipt(value));
    writeImmutableJson(path.join(stageRoot, 'root.json'), plan.root, (value) => parseWorkspaceRoot(value));
    (artifacts ?? []).forEach((artifact, index) => writeImmutableBytes(path.join(stageRoot, `artifact-${index}.bin`), Buffer.from(artifact.bytes)));
    return stageRoot;
  }

  private publishContent(plan: CommitPlan, artifacts: NonNullable<WorkspaceCommitInput['artifacts']>) {
    artifacts.forEach((artifact, index) => {
      const published = this.cas.put(artifact.bytes, artifact.mediaType);
      if (canonicalJson(published) !== canonicalJson(plan.newArtifactRefs[index])) throw new WorkspaceContractError('WORKSPACE_CAS_PLAN_MISMATCH', published.artifactRef);
    });
    plan.records.forEach((record) => writeWorkspaceRecord(this.root, record));
    writeImmutableJson(this.indexPath(plan.index.owner, plan.index.entityIndexRevisionId), plan.index, (value) => parseWorkspaceIndex(value));
    writeImmutableJson(this.headPath(plan.head.owner, plan.head.aggregateId, plan.head.headRevisionId), plan.head, (value) => parseWorkspaceHead(value));
    writeImmutableJson(this.receiptPath(plan.receipt.commandId), plan.receipt, (value) => parseCommandReceipt(value));
    writeImmutableJson(this.snapshotPath(plan.root.workspaceRootRevisionId), plan.root, (value) => parseWorkspaceRoot(value));
  }

  private writeJournal(journal: WorkspaceTransactionJournalV2, phase: WorkspaceTransactionJournalV2['phase']) {
    writeReplaceJson(this.journalPath(journal.transactionId), { ...journal, phase }, parseWorkspaceJournal);
  }

  private acquireLock(owner: WorkspaceOwner, aggregateId: string, nowInput?: string) {
    const now = parseNow(nowInput);
    const aggregateKey = `${owner}:${aggregateId}`;
    const target = this.lockPath(aggregateKey);
    const previous = fs.existsSync(target) ? parseLock(readJson(target)) : null;
    if (previous && Date.parse(previous.expiresAt) > Date.parse(now)) throw new WorkspaceContractError('WORKSPACE_LOCK_BUSY', aggregateKey);
    const lock = {
      schemaVersion: 2 as const,
      aggregateKey,
      leaseId: stableWorkspaceId('workspace-lease', [aggregateKey, String((previous?.fence ?? 0) + 1), randomUUID()]),
      ownerProcessId: String(process.pid),
      fence: (previous?.fence ?? 0) + 1,
      acquiredAt: now,
      expiresAt: new Date(Date.parse(now) + this.policy.leaseDurationMs).toISOString(),
    };
    writeReplaceJson(target, lock, parseLock);
    return lock;
  }

  private assertLease(lease: WorkspaceLockLeaseV2, nowInput?: string) {
    const current = parseLock(readJson(this.lockPath(lease.aggregateKey)));
    const now = parseNow(nowInput);
    if (current.leaseId !== lease.leaseId || current.fence !== lease.fence || Date.parse(current.expiresAt) <= Date.parse(now)) throw new WorkspaceContractError('WORKSPACE_FENCE_STALE', lease.aggregateKey);
  }

  private releaseLock(lease: WorkspaceLockLeaseV2, nowInput?: string) {
    const target = this.lockPath(lease.aggregateKey);
    if (!fs.existsSync(target)) return;
    const current = parseLock(readJson(target));
    if (current.leaseId !== lease.leaseId || current.fence !== lease.fence) return;
    writeReplaceJson(target, { ...current, expiresAt: parseNow(nowInput) }, parseLock);
  }

  private currentPath() { return contained(this.root, path.join(this.root, 'current.json')); }
  private snapshotPath(rootRevisionId: string) { return contained(this.root, path.join(this.root, 'snapshots', `${workspacePathSegment(rootRevisionId)}.json`)); }
  private indexPath(owner: WorkspaceOwner, revisionId: string) { return contained(this.root, path.join(this.root, 'indexes', owner, `${workspacePathSegment(revisionId)}.json`)); }
  private headPath(owner: WorkspaceOwner, aggregateId: string, revisionId: string) { return contained(this.root, path.join(this.root, 'heads', owner, workspacePathSegment(aggregateId), `${workspacePathSegment(revisionId)}.json`)); }
  private receiptPath(commandId: string) { return contained(this.root, path.join(this.root, 'commands', `${workspacePathSegment(commandId)}.json`)); }
  private journalPath(transactionId: string) { return contained(this.root, path.join(this.root, 'journal', `${workspacePathSegment(transactionId)}.json`)); }
  private lockPath(aggregateKey: string) { return contained(this.root, path.join(this.root, 'locks', `${workspacePathSegment(aggregateKey)}.json`)); }
  private assertMaintenanceAvailable() {
    const target = contained(this.root, path.join(this.root, 'locks', 'workspace-maintenance.json'));
    if (fs.existsSync(target) && !this.maintenanceLeaseId) throw new WorkspaceContractError('WORKSPACE_MAINTENANCE_BUSY', 'workspace-maintenance');
  }
}

type WorkspaceLockLeaseV2 = ReturnType<typeof parseLock>;
type CommitPlan = ReturnType<typeof buildCommitPlan>;

function buildCommitPlan(input: { input: WorkspaceCommitInput; canonicalInputSha256: string; base: WorkspaceReadSnapshot }) {
  const records = input.input.records.map((entry) => createWorkspaceRecord({ owner: input.input.owner, ...entry }));
  const newRecordRefs = records.map(recordRef).sort((a, b) => compareCodePoints(recordRefKey(a), recordRefKey(b)));
  const newArtifactRefs = (input.input.artifacts ?? []).map((entry) => artifactRefFor(entry.bytes, entry.mediaType));
  const previousRecordRefs = input.base.index?.recordRefs ?? [];
  const previousHeads = input.base.index?.currentRecordHeads ?? [];
  const previousArtifacts = input.base.index?.artifactRefs ?? [];
  const recordRefs = uniqueSorted([...previousRecordRefs, ...newRecordRefs], recordRefKey, 'WORKSPACE_RECORD_REF_COLLISION');
  const replacedKeys = new Set(newRecordRefs.map((ref) => `${ref.entityType}\0${ref.entityId}`));
  const currentRecordHeads = [...previousHeads.filter((ref) => !replacedKeys.has(`${ref.entityType}\0${ref.entityId}`)), ...newRecordRefs]
    .sort((a, b) => compareCodePoints(recordRefKey(a), recordRefKey(b)));
  const artifactRefs = uniqueArtifacts([...previousArtifacts, ...newArtifactRefs]);
  const recordRefsSha256 = workspaceHash(recordRefs);
  const currentRecordHeadsSha256 = workspaceHash(currentRecordHeads);
  const artifactRefsSha256 = workspaceHash(artifactRefs);
  const entityIndexRevisionId = stableWorkspaceId('entity-index-revision', [input.input.owner, input.input.aggregateId, input.base.head?.headRevisionId ?? 'root', recordRefsSha256, currentRecordHeadsSha256, artifactRefsSha256]);
  const index = parseWorkspaceIndex({ schemaVersion: 2, owner: input.input.owner, aggregateId: input.input.aggregateId, entityIndexRevisionId, recordRefs, currentRecordHeads, artifactRefs, recordRefsSha256, currentRecordHeadsSha256, artifactRefsSha256 });
  const headRevisionId = stableWorkspaceId('aggregate-head-revision', [input.input.owner, input.input.aggregateId, input.base.head?.headRevisionId ?? 'root', entityIndexRevisionId, currentRecordHeadsSha256, artifactRefsSha256]);
  const headPreimage = { schemaVersion: 2 as const, owner: input.input.owner, aggregateId: input.input.aggregateId, headRevisionId, entityIndexRevisionId, parentHeadRevisionId: input.base.head?.headRevisionId ?? null, currentRecordHeads, artifactRefs };
  const head = parseWorkspaceHead({ ...headPreimage, closureSha256: workspaceHash(headPreimage) });
  const workspaceRootRevisionId = stableWorkspaceId('workspace-root', [input.base.current.workspaceRootRevisionId, input.input.commandId, input.canonicalInputSha256, headRevisionId, entityIndexRevisionId]);
  const receiptPreimage = {
    schemaVersion: 2 as const,
    commandId: input.input.commandId,
    canonicalInputSha256: input.canonicalInputSha256,
    owner: input.input.owner,
    aggregateId: input.input.aggregateId,
    committedHeadRevisionId: headRevisionId,
    committedEntityIndexRevisionId: entityIndexRevisionId,
    committedWorkspaceRootRevisionId: workspaceRootRevisionId,
    counts: { workspaceCommits: 1 as const, realOrExternalProviderRequests: 0 as const },
    result: { recordRefs: newRecordRefs, artifactRefs: newArtifactRefs },
  };
  const receipt = parseCommandReceipt({ ...receiptPreimage, receiptSha256: workspaceHash(receiptPreimage) });
  const ownerHeads = [...input.base.root.ownerHeads.filter((entry) => !(entry.owner === input.input.owner && entry.aggregateId === input.input.aggregateId)), {
    owner: input.input.owner, aggregateId: input.input.aggregateId, headRevisionId, entityIndexRevisionId, closureSha256: head.closureSha256,
  }].sort((a, b) => compareCodePoints(`${a.owner}\0${a.aggregateId}`, `${b.owner}\0${b.aggregateId}`));
  const commandReceiptRefs = uniqueSorted([...input.base.root.commandReceiptRefs, { commandId: input.input.commandId, receiptSha256: receipt.receiptSha256 }], (entry) => entry.commandId, 'WORKSPACE_COMMAND_RECEIPT_COLLISION');
  const rootPreimage = { schemaVersion: 2 as const, workspaceId: input.base.root.workspaceId, workspaceRootRevisionId, parentWorkspaceRootRevisionId: input.base.root.workspaceRootRevisionId, ownerHeads, commandReceiptRefs };
  const root = parseWorkspaceRoot({ ...rootPreimage, rootClosureSha256: workspaceHash(rootPreimage) });
  const current = parseWorkspaceCurrent({ schemaVersion: 2, workspaceRootRevisionId, workspaceRootSha256: workspaceHash(root) });
  const transactionId = stableWorkspaceId('workspace-transaction', [input.input.commandId, input.canonicalInputSha256, workspaceRootRevisionId]);
  const journal: WorkspaceTransactionJournalV2 = {
    schemaVersion: 2,
    transactionId,
    target: { kind: 'owner', owner: input.input.owner, aggregateId: input.input.aggregateId, expectedHeadRevisionId: input.input.expectedHeadRevisionId, proposedHeadRevisionId: headRevisionId },
    commandId: input.input.commandId,
    canonicalPlanSha256: workspaceHash({ records: newRecordRefs, artifacts: newArtifactRefs, index: entityIndexRevisionId, head: headRevisionId, root: workspaceRootRevisionId }),
    phase: 'staged',
    fence: 0,
    proposedWorkspaceRootRevisionId: workspaceRootRevisionId,
    receiptSha256: receipt.receiptSha256,
    stagedRecordRefs: newRecordRefs,
    stagedArtifactRefs: newArtifactRefs,
  };
  return { records, newArtifactRefs, index, head, receipt, root, current, journal };
}

function normalizeLogicalInput(input: WorkspaceCommitInput) {
  if (!input || !Array.isArray(input.records) || input.records.length < 1) throw new WorkspaceContractError('WORKSPACE_COMMAND_RECORDS_REQUIRED', input?.commandId ?? 'unknown');
  if (!OWNER_ORDER.includes(input.owner)) throw new WorkspaceContractError('WORKSPACE_OWNER_INVALID', String(input.owner));
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,160}$/u.test(input.commandId)) throw new WorkspaceContractError('WORKSPACE_COMMAND_ID_INVALID', input.commandId);
  if (typeof input.aggregateId !== 'string' || input.aggregateId.length < 3 || input.aggregateId.includes('\0')) throw new WorkspaceContractError('WORKSPACE_AGGREGATE_ID_INVALID', String(input.aggregateId));
  const artifacts = (input.artifacts ?? []).map((entry) => ({ sha256: hashBytes(entry.bytes), byteLength: entry.bytes.byteLength, mediaType: entry.mediaType }));
  return { owner: input.owner, aggregateId: input.aggregateId, expectedHeadRevisionId: input.expectedHeadRevisionId, records: input.records, artifacts };
}

function validateRecordLineage(records: WorkspaceCommitInput['records'], currentHeads: WorkspaceRecordRef[]) {
  const keys = records.map((entry) => `${entry.entityType}\0${entry.entityId}`);
  if (new Set(keys).size !== keys.length) throw new WorkspaceContractError('WORKSPACE_COMMAND_ENTITY_DUPLICATE', keys.join(','));
  for (const entry of records) {
    const current = currentHeads.find((ref) => ref.entityType === entry.entityType && ref.entityId === entry.entityId) ?? null;
    if ((current?.revisionId ?? null) !== entry.parentRevisionId) throw new WorkspaceContractError('WORKSPACE_RECORD_PARENT_CONFLICT', `${entry.entityType}:${entry.entityId}`);
  }
}

function verifyStage(stageRoot: string, plan: CommitPlan, artifacts: NonNullable<WorkspaceCommitInput['artifacts']>) {
  plan.records.forEach((record, index) => {
    const parsed = parseWorkspaceRecordForStage(readJson(path.join(stageRoot, `record-${index}.json`)));
    if (canonicalJson(parsed) !== canonicalJson(record)) throw new WorkspaceContractError('WORKSPACE_STAGE_RECORD_MISMATCH', record.revisionId);
  });
  const index = parseWorkspaceIndex(readJson(path.join(stageRoot, 'index.json')));
  const head = parseWorkspaceHead(readJson(path.join(stageRoot, 'head.json')));
  const receipt = parseCommandReceipt(readJson(path.join(stageRoot, 'receipt.json')));
  const root = parseWorkspaceRoot(readJson(path.join(stageRoot, 'root.json')));
  if (canonicalJson(index) !== canonicalJson(plan.index) || canonicalJson(head) !== canonicalJson(plan.head) || canonicalJson(receipt) !== canonicalJson(plan.receipt) || canonicalJson(root) !== canonicalJson(plan.root)) throw new WorkspaceContractError('WORKSPACE_STAGE_METADATA_MISMATCH', plan.journal.transactionId);
  artifacts.forEach((artifact, artifactIndex) => {
    const bytes = fs.readFileSync(path.join(stageRoot, `artifact-${artifactIndex}.bin`));
    if (hashBytes(bytes) !== plan.newArtifactRefs[artifactIndex]?.sha256 || bytes.length !== artifact.bytes.byteLength) throw new WorkspaceContractError('WORKSPACE_STAGE_ARTIFACT_MISMATCH', String(artifactIndex));
  });
}

function parseWorkspaceRecordForStage(value: unknown) {
  return createWorkspaceRecordFromPersisted(value);
}

function createWorkspaceRecordFromPersisted(value: unknown): WorkspaceRecordV2 {
  const source = value as WorkspaceRecordV2;
  const parsed = createWorkspaceRecord({ owner: source.owner, entityType: source.entityType, entityId: source.entityId, parentRevisionId: source.parentRevisionId, payload: source.payload });
  if (canonicalJson(parsed) !== canonicalJson(source)) throw new WorkspaceContractError('WORKSPACE_STAGE_RECORD_SCHEMA_INVALID', source?.revisionId ?? 'unknown');
  return parsed;
}

function artifactRefFor(bytesInput: Uint8Array, mediaType: string): WorkspaceArtifactRef {
  const bytes = Buffer.from(bytesInput);
  if (bytes.length < 1) throw new WorkspaceContractError('WORKSPACE_CAS_EMPTY', 'empty bytes');
  if (!/^[-+.a-z0-9]+\/[-+.a-z0-9]+$/u.test(mediaType)) throw new WorkspaceContractError('WORKSPACE_CAS_MEDIA_TYPE_INVALID', mediaType);
  const sha256 = hashBytes(bytes);
  return { artifactRef: `cas:${sha256}`, sha256, byteLength: bytes.length, mediaType };
}

function uniqueArtifacts(refs: WorkspaceArtifactRef[]): WorkspaceArtifactRef[] {
  const values = new Map<string, WorkspaceArtifactRef>();
  for (const ref of refs) {
    const existing = values.get(ref.artifactRef);
    if (existing && canonicalJson(existing) !== canonicalJson(ref)) throw new WorkspaceContractError('WORKSPACE_ARTIFACT_REF_COLLISION', ref.artifactRef);
    values.set(ref.artifactRef, ref);
  }
  return [...values.values()].sort((a, b) => compareCodePoints(a.artifactRef, b.artifactRef));
}

function uniqueSorted<T>(values: T[], key: (value: T) => string, code: string): T[] {
  const result = new Map<string, T>();
  for (const value of values) {
    const itemKey = key(value);
    const existing = result.get(itemKey);
    if (existing && canonicalJson(existing) !== canonicalJson(value)) throw new WorkspaceContractError(code, itemKey);
    result.set(itemKey, value);
  }
  return [...result.values()].sort((a, b) => compareCodePoints(key(a), key(b)));
}

export function parseWorkspaceJournal(value: unknown): WorkspaceTransactionJournalV2 {
  const source = value as WorkspaceTransactionJournalV2;
  const fields = ['schemaVersion', 'transactionId', 'target', 'commandId', 'canonicalPlanSha256', 'phase', 'fence', 'proposedWorkspaceRootRevisionId', 'receiptSha256', 'stagedRecordRefs', 'stagedArtifactRefs'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort(compareCodePoints).join('\0') !== fields.sort(compareCodePoints).join('\0') || source.schemaVersion !== 2 || !['staged', 'verified', 'content-published', 'current-swapped', 'aborted'].includes(source.phase)) throw new WorkspaceContractError('WORKSPACE_JOURNAL_SCHEMA_INVALID', String(source?.transactionId));
  if (!Number.isSafeInteger(source.fence) || source.fence < 0 || !Array.isArray(source.stagedRecordRefs) || !Array.isArray(source.stagedArtifactRefs)) throw new WorkspaceContractError('WORKSPACE_JOURNAL_SCHEMA_INVALID', source.transactionId);
  return structuredClone(source);
}

function parseLock(value: unknown) {
  const source = value as Record<string, unknown>;
  const fields = ['schemaVersion', 'aggregateKey', 'leaseId', 'ownerProcessId', 'fence', 'acquiredAt', 'expiresAt'];
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).sort(compareCodePoints).join('\0') !== fields.sort(compareCodePoints).join('\0') || source.schemaVersion !== 2 || typeof source.aggregateKey !== 'string' || typeof source.leaseId !== 'string' || typeof source.ownerProcessId !== 'string' || !Number.isSafeInteger(source.fence) || Number(source.fence) < 1) throw new WorkspaceContractError('WORKSPACE_LOCK_SCHEMA_INVALID', String(source?.aggregateKey));
  const acquiredAt = parseNow(String(source.acquiredAt)); const expiresAt = parseNow(String(source.expiresAt));
  return { schemaVersion: 2 as const, aggregateKey: source.aggregateKey, leaseId: source.leaseId, ownerProcessId: source.ownerProcessId, fence: Number(source.fence), acquiredAt, expiresAt };
}

function parseNow(value?: string): string {
  const result = value ?? new Date().toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(result) || !Number.isFinite(Date.parse(result))) throw new WorkspaceContractError('WORKSPACE_TIME_INVALID', result);
  return result;
}

function simulateCrash(actual: WorkspaceCrashPoint | undefined, expected: WorkspaceCrashPoint) {
  if (actual === expected) throw new WorkspaceContractError('WORKSPACE_SIMULATED_CRASH', expected);
}

function writeImmutableJson(filename: string, value: unknown, parse: (value: unknown) => unknown) {
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  if (fs.existsSync(filename)) {
    if (!fs.readFileSync(filename).equals(bytes)) throw new WorkspaceContractError('WORKSPACE_IMMUTABLE_COLLISION', filename);
    parse(readJson(filename));
    return;
  }
  writeImmutableBytes(filename, bytes);
  parse(readJson(filename));
}

function writeImmutableBytes(filename: string, bytes: Buffer) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  if (fs.existsSync(filename)) {
    if (!fs.readFileSync(filename).equals(bytes)) throw new WorkspaceContractError('WORKSPACE_IMMUTABLE_COLLISION', filename);
    return;
  }
  const handle = fs.openSync(filename, 'wx');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
}

function writeReplaceJson(filename: string, value: unknown, parse: (value: unknown) => unknown) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
  const handle = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  try {
    const reread = fs.readFileSync(temporary);
    if (!reread.equals(bytes)) throw new WorkspaceContractError('WORKSPACE_ATOMIC_REREAD_MISMATCH', filename);
    parse(JSON.parse(reread.toString('utf8')));
    fs.renameSync(temporary, filename);
  } catch (error) {
    if (fs.existsSync(temporary)) fs.rmSync(temporary);
    throw error;
  }
}

function readJson(filename: string): unknown { return JSON.parse(fs.readFileSync(filename, 'utf8')); }

function safeRoot(root: string): string {
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) throw new WorkspaceContractError('WORKSPACE_ROOT_INVALID', resolved);
  return resolved;
}

function contained(root: string, target: string): string {
  const base = path.resolve(root); const resolved = path.resolve(target); const relative = path.relative(base, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new WorkspaceContractError('WORKSPACE_PATH_BOUNDARY', target);
  return resolved;
}
