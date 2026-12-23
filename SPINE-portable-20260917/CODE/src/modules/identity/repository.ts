import { parseCharacterIdentityMaster, parseProductionDraft, type CharacterIdentityMaster, type ProductionDraft } from '../role-production/contracts/production.ts';
import { createWorkspaceRecord, recordRef } from '../workspace-records/records.ts';
import { commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import type { WorkspaceKernel, WorkspaceCommitResult } from '../workspace-kernel/kernel.ts';
import type { WorkspaceRecordV2 } from '../workspace-kernel/contracts.ts';
import { parseIdentitySpec, type IdentitySpec } from './contracts.ts';

export class IdentityRepository {
  constructor(privateKernel: WorkspaceKernel) { this.kernel = privateKernel; }
  private readonly kernel: WorkspaceKernel;

  readDraft(draftId: string): ProductionDraft { const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionDraft', entityId: draftId, scopeId: draftId }); if (!record) throw identityRepoError('IDENTITY_DRAFT_NOT_FOUND'); return parseProductionDraft(record.payload); }
  readSpec(draftId: string): WorkspaceRecordV2 | null { return readCurrentRoleProductionRecord(this.kernel, { entityType: 'IdentitySpec', entityId: `${draftId}-identity-spec`, scopeId: draftId }); }
  readMaster(draftId: string): WorkspaceRecordV2 | null { return readCurrentRoleProductionRecord(this.kernel, { entityType: 'CharacterIdentityMaster', entityId: `${draftId}-identity-master`, scopeId: draftId }); }
  readRevision(record: WorkspaceRecordV2): WorkspaceRecordV2 { return this.kernel.readRecord(record); }

  commitPromptOnly(input: { commandId: string; draftId: string; spec: IdentitySpec; master: CharacterIdentityMaster; now?: string }): WorkspaceCommitResult {
    const draft = this.readDraft(input.draftId);
    if (!['created', 'identity-resolved'].includes(draft.currentStage)) throw identityRepoError('IDENTITY_BEGIN_STAGE_INVALID');
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const entityId = `${input.draftId}-identity-master`;
    const current = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'CharacterIdentityMaster' && entry.entityId === entityId) ?? null;
    const master = parseCharacterIdentityMaster(input.master);
    const preview = createWorkspaceRecord({ owner: 'production', entityType: 'CharacterIdentityMaster', entityId, parentRevisionId: current?.revisionId ?? null, payload: master });
    const ref = recordRef(preview);
    const identityMasterHead = { entityType: ref.entityType, entityId: ref.entityId, revisionId: ref.revisionId, sha256: ref.sha256 };
    const nextDraft = parseProductionDraft({ ...draft, currentStage: 'identity-resolved', identityMasterHead, workspaceRevision: snapshot.current.workspaceRootSha256 });
    return commitRoleProductionRecords(this.kernel, {
      commandId: input.commandId,
      scopeId: input.draftId,
      expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null,
      records: [
        { entityType: 'ProductionDraft', entityId: input.draftId, payload: nextDraft },
        { entityType: 'IdentitySpec', entityId: `${input.draftId}-identity-spec`, payload: parseIdentitySpec(input.spec) },
        { entityType: 'CharacterIdentityMaster', entityId, payload: master },
      ],
      now: input.now,
    });
  }

  commitResolvedAtomic(input: { commandId: string; draftId: string; spec: IdentitySpec; master: CharacterIdentityMaster; artifacts: Array<{ bytes: Uint8Array; mediaType: string }>; now?: string }): WorkspaceCommitResult {
    const draft = this.readDraft(input.draftId);
    if (!['created', 'identity-resolved', 'plan-ready', 'producing', 'processing', 'special-processing', 'result-summarizing', 'export-preparable', 'exported', 'paused', 'blocked'].includes(draft.currentStage)) throw identityRepoError('IDENTITY_REPLACE_STAGE_INVALID');
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const entityId = `${input.draftId}-identity-master`;
    const current = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'CharacterIdentityMaster' && entry.entityId === entityId) ?? null;
    const master = parseCharacterIdentityMaster(input.master);
    const preview = createWorkspaceRecord({ owner: 'production', entityType: 'CharacterIdentityMaster', entityId, parentRevisionId: current?.revisionId ?? null, payload: master });
    const ref = recordRef(preview);
    const identityMasterHead = { entityType: ref.entityType, entityId: ref.entityId, revisionId: ref.revisionId, sha256: ref.sha256 };
    const nextDraft = parseProductionDraft({ ...draft, currentStage: 'identity-resolved', status: 'active', identityMasterHead, planHead: null, workspaceRevision: snapshot.current.workspaceRootSha256 });
    return commitRoleProductionRecords(this.kernel, {
      commandId: input.commandId,
      scopeId: input.draftId,
      expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null,
      records: [
        { entityType: 'ProductionDraft', entityId: input.draftId, payload: nextDraft },
        { entityType: 'IdentitySpec', entityId: `${input.draftId}-identity-spec`, payload: parseIdentitySpec(input.spec) },
        { entityType: 'CharacterIdentityMaster', entityId, payload: master },
      ],
      artifacts: input.artifacts,
      now: input.now,
    });
  }

  commitSpec(input: { commandId: string; draftId: string; spec: IdentitySpec; artifacts: Array<{ bytes: Uint8Array; mediaType: string }>; now?: string }): WorkspaceCommitResult {
    const draft = this.readDraft(input.draftId); if (!['created', 'identity-resolved'].includes(draft.currentStage)) throw identityRepoError('IDENTITY_BEGIN_STAGE_INVALID');
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const nextDraft = parseProductionDraft({ ...draft, currentStage: 'identity-processing', workspaceRevision: snapshot.current.workspaceRootSha256 });
    return commitRoleProductionRecords(this.kernel, { commandId: input.commandId, scopeId: input.draftId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, records: [{ entityType: 'ProductionDraft', entityId: input.draftId, payload: nextDraft }, { entityType: 'IdentitySpec', entityId: `${input.draftId}-identity-spec`, payload: parseIdentitySpec(input.spec) }], artifacts: input.artifacts, now: input.now });
  }

  commitMaster(input: { commandId: string; draftId: string; master: CharacterIdentityMaster; now?: string }): WorkspaceCommitResult {
    const draft = this.readDraft(input.draftId); if (draft.currentStage !== 'identity-processing') throw identityRepoError('IDENTITY_RESOLVE_STAGE_INVALID');
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', input.draftId));
    const entityId = `${input.draftId}-identity-master`; const current = snapshot.index?.currentRecordHeads.find((entry) => entry.entityType === 'CharacterIdentityMaster' && entry.entityId === entityId) ?? null;
    const master = parseCharacterIdentityMaster(input.master); const preview = createWorkspaceRecord({ owner: 'production', entityType: 'CharacterIdentityMaster', entityId, parentRevisionId: current?.revisionId ?? null, payload: master }); const ref = recordRef(preview);
    const identityMasterHead = { entityType: ref.entityType, entityId: ref.entityId, revisionId: ref.revisionId, sha256: ref.sha256 };
    const nextDraft = parseProductionDraft({ ...draft, currentStage: 'identity-resolved', identityMasterHead, workspaceRevision: snapshot.current.workspaceRootSha256 });
    return commitRoleProductionRecords(this.kernel, { commandId: input.commandId, scopeId: input.draftId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, records: [{ entityType: 'ProductionDraft', entityId: input.draftId, payload: nextDraft }, { entityType: 'CharacterIdentityMaster', entityId, payload: master }], now: input.now });
  }
}

function identityRepoError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }
