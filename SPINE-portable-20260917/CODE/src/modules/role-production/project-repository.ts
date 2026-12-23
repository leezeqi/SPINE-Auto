import { parseDeliveryScopeOverlay, parseProductionDraft, type DeliveryScopeOverlay, type ProductionDraft } from './contracts/production.ts';
import { type WorkspaceCrashPoint, type WorkspaceKernel, type WorkspaceReadSnapshot } from '../workspace-kernel/kernel.ts';
import { WorkspaceContractError, workspaceHash, type WorkspaceRecordRef, type WorkspaceRecordV2 } from '../workspace-kernel/contracts.ts';
import { createWorkspaceRecord, recordRef } from '../workspace-records/records.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';

export type StoredProductionProject = {
  draft: ProductionDraft;
  record: WorkspaceRecordV2;
  snapshot: WorkspaceReadSnapshot;
};

export type ProductionProjectCommit = StoredProductionProject & {
  replayed: boolean;
  workspaceCommits: 0 | 1;
};

export class ProductionProjectRepositoryError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) { super(`${code}:${detail}`); this.name = 'ProductionProjectRepositoryError'; this.code = code; }
}

export type ProductionProjectReadSet = {
  aggregateHeadRevisionId: string | null;
  currentRecordHeadsSha256: string;
  queryFingerprint: string;
};

export interface ProductionProjectRepository {
  currentWorkspaceSha256(projectId: string): string;
  read(projectId: string): StoredProductionProject | null;
  readInitialDraft(projectId: string): ProductionDraft | null;
  commitDraft(input: { commandId: string; draft: ProductionDraft; now?: string; crashPoint?: WorkspaceCrashPoint }): ProductionProjectCommit;
  commitDraftWithOverlay(input: { commandId: string; draft: ProductionDraft; overlay: DeliveryScopeOverlay; now?: string }): ProductionProjectCommit;
  readRevision(ref: WorkspaceRecordRef): WorkspaceRecordV2;
  readSet(projectId: string): ProductionProjectReadSet;
}

export class WorkspaceProductionProjectRepository implements ProductionProjectRepository {
  protected readonly kernel: WorkspaceKernel;
  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  currentWorkspaceSha256(projectId: string): string {
    return this.snapshot(projectId).current.workspaceRootSha256;
  }

  read(projectId: string): StoredProductionProject | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: projectId, scopeId: projectId });
    if (!record) return null;
    return { draft: parseProductionDraft(record.payload), record, snapshot: this.snapshot(projectId) };
  }

  readInitialDraft(projectId: string): ProductionDraft | null {
    const snapshot = this.snapshot(projectId);
    const roots = (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'ProductionDraft' && entry.entityId === projectId).map((entry) => this.kernel.readRecord(entry)).filter((record) => record.parentRevisionId === null);
    if (roots.length === 0) return null;
    if (roots.length !== 1) throw new Error('PRODUCTION_PROJECT_INITIAL_REVISION_AMBIGUOUS');
    return parseProductionDraft(roots[0].payload);
  }

  commitDraft(input: { commandId: string; draft: ProductionDraft; now?: string; crashPoint?: WorkspaceCrashPoint }): ProductionProjectCommit {
    const draft = parseProductionDraft(input.draft);
    const result = this.commitWithReadSetRetry({ commandId: input.commandId, draftId: draft.draftId, now: input.now, crashPoint: input.crashPoint, records: [{ entityType: 'ProductionDraft', entityId: draft.draftId, payload: draft }] });
    return this.afterCommit(draft.draftId, result.replayed, result.actualCounts.workspaceCommits);
  }

  commitDraftWithOverlay(input: { commandId: string; draft: ProductionDraft; overlay: DeliveryScopeOverlay; now?: string }): ProductionProjectCommit {
    const overlay = parseDeliveryScopeOverlay(input.overlay);
    if (input.draft.status === 'cancelled') throw new ProductionProjectRepositoryError('PROJECT_OVERLAY_NOT_ACTIVE', input.draft.draftId);
    const before = this.snapshot(input.draft.draftId);
    const overlayEntityId = `${input.draft.draftId}-overlay`;
    const currentOverlay = before.index?.currentRecordHeads.find((entry) => entry.entityType === 'DeliveryScopeOverlay' && entry.entityId === overlayEntityId) ?? null;
    const overlayRecord = createWorkspaceRecord({ owner: 'production', entityType: 'DeliveryScopeOverlay', entityId: overlayEntityId, parentRevisionId: currentOverlay?.revisionId ?? null, payload: overlay });
    const overlayRef = recordRef(overlayRecord);
    const overlayHead = { entityType: overlayRef.entityType, entityId: overlayRef.entityId, revisionId: overlayRef.revisionId, sha256: overlayRef.sha256 };
    const changed = !currentOverlay || this.kernel.readRecord(currentOverlay).payload.overlayRevision !== overlay.overlayRevision;
    const draft = parseProductionDraft({ ...input.draft, overlayHead, ...(changed && input.draft.planHead ? { planHead: null, currentStage: input.draft.identityMasterHead ? 'identity-resolved' : 'created', status: 'active' } : {}) });
    const result = this.commitWithReadSetRetry({ commandId: input.commandId, draftId: draft.draftId, now: input.now, records: [
      { entityType: 'ProductionDraft', entityId: draft.draftId, payload: draft },
      { entityType: 'DeliveryScopeOverlay', entityId: overlayEntityId, payload: overlay },
    ] });
    return this.afterCommit(draft.draftId, result.replayed, result.actualCounts.workspaceCommits);
  }

  readRevision(ref: WorkspaceRecordRef): WorkspaceRecordV2 {
    return this.kernel.readRecord(ref);
  }

  readSet(projectId: string): ProductionProjectReadSet {
    return this.readSetForSnapshot(this.snapshot(projectId));
  }

  protected beforeCommitAttempt(_context: { commandId: string; projectId: string; attempt: number; readSet: ProductionProjectReadSet }): void {}

  private snapshot(projectId: string): WorkspaceReadSnapshot {
    return this.kernel.read('production', roleProductionAggregateId('production', projectId));
  }

  private commitWithReadSetRetry(input: { commandId: string; draftId: string; records: Array<{ entityType: 'ProductionDraft' | 'DeliveryScopeOverlay'; entityId: string; payload: unknown }>; now?: string; crashPoint?: WorkspaceCrashPoint }) {
    const initial = this.snapshot(input.draftId);
    const readSet = this.readSetForSnapshot(initial);
    const parentByEntity = new Map((initial.index?.currentRecordHeads ?? []).map((entry) => [`${entry.entityType}\0${entry.entityId}`, entry.revisionId]));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.beforeCommitAttempt({ commandId: input.commandId, projectId: input.draftId, attempt, readSet });
        return commitRoleProductionRecords(this.kernel, {
          commandId: input.commandId,
          scopeId: input.draftId,
          expectedHeadRevisionId: readSet.aggregateHeadRevisionId,
          records: input.records.map((record) => ({ ...record, parentRevisionId: parentByEntity.get(`${record.entityType}\0${record.entityId}`) ?? null })),
          now: input.now,
          crashPoint: input.crashPoint,
        });
      } catch (error) {
        if (!(error instanceof WorkspaceContractError) || error.code !== 'HEAD_CONFLICT') throw error;
        const currentReadSet = this.readSet(input.draftId);
        if (currentReadSet.queryFingerprint !== readSet.queryFingerprint) throw new ProductionProjectRepositoryError('STALE_INPUT_HEAD', input.draftId);
        if (attempt === 1) throw new ProductionProjectRepositoryError('HEAD_CONFLICT_RETRY_EXHAUSTED', input.draftId);
      }
    }
    throw new ProductionProjectRepositoryError('HEAD_CONFLICT_RETRY_EXHAUSTED', input.draftId);
  }

  private readSetForSnapshot(snapshot: WorkspaceReadSnapshot): ProductionProjectReadSet {
    const currentRecordHeads = snapshot.index?.currentRecordHeads ?? [];
    const currentRecordHeadsSha256 = workspaceHash(currentRecordHeads);
    const aggregateHeadRevisionId = snapshot.head?.headRevisionId ?? null;
    return { aggregateHeadRevisionId, currentRecordHeadsSha256, queryFingerprint: workspaceHash({ aggregateHeadRevisionId, currentRecordHeadsSha256 }) };
  }

  private afterCommit(projectId: string, replayed: boolean, workspaceCommits: 0 | 1): ProductionProjectCommit {
    const stored = this.read(projectId);
    if (!stored) throw new Error('PRODUCTION_PROJECT_COMMIT_MISSING');
    return { ...stored, replayed, workspaceCommits };
  }
}
