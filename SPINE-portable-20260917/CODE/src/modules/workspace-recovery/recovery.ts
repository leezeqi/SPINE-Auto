import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/canonical.ts';
import {
  compareCodePoints,
  parseWorkspaceCurrent,
  parseWorkspaceHead,
  parseWorkspaceIndex,
  parseWorkspaceRoot,
  workspaceHash,
  workspacePathSegment,
  WorkspaceContractError,
} from '../workspace-kernel/contracts.ts';
import { WorkspaceCas } from '../workspace-kernel/cas.ts';
import { parseWorkspaceJournal, type WorkspaceTransactionJournalV2 } from '../workspace-kernel/kernel.ts';

export type WorkspaceRecoveryReport = {
  status: 'clean' | 'recovered' | 'failed';
  currentRootRevisionId: string | null;
  recoveredTransactionIds: string[];
  ignoredStagingTransactionIds: string[];
  orphanStagingEntries: string[];
  errorCodes: string[];
};

export class WorkspaceRecovery {
  readonly root: string;
  constructor(root: string) { this.root = path.resolve(root); }

  recover(): WorkspaceRecoveryReport {
    const recoveredTransactionIds: string[] = [];
    const ignoredStagingTransactionIds: string[] = [];
    const orphanStagingEntries: string[] = [];
    const errorCodes: string[] = [];
    let currentRootRevisionId: string | null = null;
    try {
      const current = parseWorkspaceCurrent(readJson(path.join(this.root, 'current.json')));
      const root = parseWorkspaceRoot(readJson(this.snapshotPath(current.workspaceRootRevisionId)));
      if (root.workspaceRootRevisionId !== current.workspaceRootRevisionId || workspaceHash(root) !== current.workspaceRootSha256) throw new WorkspaceContractError('WORKSPACE_CURRENT_ROOT_MISMATCH', current.workspaceRootRevisionId);
      currentRootRevisionId = current.workspaceRootRevisionId;
      const cas = new WorkspaceCas(this.root);
      for (const ownerHead of root.ownerHeads) {
        const head = parseWorkspaceHead(readJson(path.join(this.root, 'heads', ownerHead.owner, workspacePathSegment(ownerHead.aggregateId), `${workspacePathSegment(ownerHead.headRevisionId)}.json`)));
        const index = parseWorkspaceIndex(readJson(path.join(this.root, 'indexes', ownerHead.owner, `${workspacePathSegment(ownerHead.entityIndexRevisionId)}.json`)));
        if (head.closureSha256 !== ownerHead.closureSha256 || head.entityIndexRevisionId !== index.entityIndexRevisionId || canonicalJson(head.currentRecordHeads) !== canonicalJson(index.currentRecordHeads) || canonicalJson(head.artifactRefs) !== canonicalJson(index.artifactRefs)) throw new WorkspaceContractError('WORKSPACE_RECOVERY_CLOSURE_INVALID', ownerHead.headRevisionId);
        for (const artifact of index.artifactRefs) cas.read(artifact);
      }
      const journals = fs.readdirSync(path.join(this.root, 'journal'), { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .map((entry) => parseWorkspaceJournal(readJson(path.join(this.root, 'journal', entry.name))))
        .sort((a, b) => compareCodePoints(a.transactionId, b.transactionId));
      const expectedStageEntries = new Set(journals.map((journal) => workspacePathSegment(journal.transactionId)));
      const stagingRoot = path.join(this.root, 'journal', '.staging');
      for (const entry of fs.readdirSync(stagingRoot, { withFileTypes: true }).sort((a, b) => compareCodePoints(a.name, b.name))) {
        const target = path.join(stagingRoot, entry.name);
        if (!entry.isDirectory() || entry.isSymbolicLink() || !inside(stagingRoot, fs.realpathSync(target))) throw new WorkspaceContractError('WORKSPACE_RECOVERY_STAGE_ENTRY_INVALID', entry.name);
        if (!expectedStageEntries.has(entry.name)) orphanStagingEntries.push(entry.name);
      }
      for (const journal of journals) {
        const pinned = root.commandReceiptRefs.some((entry) => entry.commandId === journal.commandId && entry.receiptSha256 === journal.receiptSha256);
        if (pinned) {
          if (journal.phase !== 'current-swapped') {
            writeReplace(path.join(this.root, 'journal', `${workspacePathSegment(journal.transactionId)}.json`), { ...journal, phase: 'current-swapped' }, parseWorkspaceJournal);
            recoveredTransactionIds.push(journal.transactionId);
          }
        } else if (journal.phase !== 'aborted') ignoredStagingTransactionIds.push(journal.transactionId);
      }
      return { status: recoveredTransactionIds.length ? 'recovered' : 'clean', currentRootRevisionId, recoveredTransactionIds, ignoredStagingTransactionIds, orphanStagingEntries, errorCodes };
    } catch (error) {
      errorCodes.push(error instanceof WorkspaceContractError ? error.code : 'WORKSPACE_RECOVERY_UNEXPECTED');
      return { status: 'failed', currentRootRevisionId, recoveredTransactionIds, ignoredStagingTransactionIds, orphanStagingEntries, errorCodes };
    }
  }

  private snapshotPath(revisionId: string) { return path.join(this.root, 'snapshots', `${workspacePathSegment(revisionId)}.json`); }
}

function writeReplace(filename: string, value: WorkspaceTransactionJournalV2, parse: (value: unknown) => unknown) {
  const temporary = `${filename}.${process.pid}.${randomUUID()}.tmp`;
  const bytes = Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
  const handle = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
  try { parse(JSON.parse(fs.readFileSync(temporary, 'utf8'))); fs.renameSync(temporary, filename); }
  catch (error) { if (fs.existsSync(temporary)) fs.rmSync(temporary); throw error; }
}

function readJson(filename: string): unknown { return JSON.parse(fs.readFileSync(filename, 'utf8')); }
function inside(root: string, target: string): boolean { const relative=path.relative(path.resolve(root),path.resolve(target));return relative.length>0&&!relative.startsWith('..')&&!path.isAbsolute(relative); }
