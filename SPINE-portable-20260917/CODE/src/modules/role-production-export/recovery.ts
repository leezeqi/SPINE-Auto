import fs from 'node:fs';
import path from 'node:path';
import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { exportContractError, parseRoleProductionExportRecord, parseRoleProductionExportSnapshot, type RoleProductionExportRecord, type RoleProductionExportSnapshot } from './contracts.ts';
import {
  commitDirectoryRecord,
  contained,
  directoryRecordMatches,
  exportRecordId,
  readStageIntent,
  safeExportRoot,
  verifyDirectoryPackage,
  writeRecoveredReceipt,
} from './directory-writer.ts';
import { verifyDeterministicZip } from './deterministic-zip.ts';
import { commitZipFields, directoryRecordMatchesVerification } from './zip-publisher.ts';

export type RoleProductionExportRecoveryReport = {
  schemaVersion: 'role-production-export-recovery-1';
  status: 'clean' | 'recovered' | 'failed';
  sourceWorkspaceRootRevisionId: string;
  resultingWorkspaceRootRevisionId: string;
  recoveredStageCount: number;
  recoveredFinalRecordCount: number;
  recoveredZipTempCount: number;
  recoveredZipRecordCount: number;
  verifiedRecordCount: number;
  conflictPaths: string[];
  errorCodes: string[];
  realOrExternalProviderRequests: 0;
};
type RecoveryCounts = Pick<RoleProductionExportRecoveryReport, 'recoveredStageCount' | 'recoveredFinalRecordCount' | 'recoveredZipTempCount' | 'recoveredZipRecordCount' | 'verifiedRecordCount'>;

export class RoleProductionExportRecovery {
  readonly kernel: WorkspaceKernel;
  readonly exportRoot: string;
  readonly stagingRoot: string;

  constructor(input: { kernel: WorkspaceKernel; exportRoot: string }) {
    this.kernel = input.kernel;
    this.exportRoot = safeExportRoot(input.exportRoot);
    this.stagingRoot = contained(this.exportRoot, path.join(this.exportRoot, '.staging'));
    fs.mkdirSync(this.stagingRoot, { recursive: true });
  }

  recover(input: { now?: string } = {}): RoleProductionExportRecoveryReport {
    const source = this.kernel.read('delivery', 'delivery:export-recovery-probe').current.workspaceRootRevisionId;
    const counts = { recoveredStageCount: 0, recoveredFinalRecordCount: 0, recoveredZipTempCount: 0, recoveredZipRecordCount: 0, verifiedRecordCount: 0 };
    const conflictPaths: string[] = [];
    const errorCodes: string[] = [];
    try {
      const snapshots = this.currentSnapshots();
      this.recoverStages(snapshots, counts, conflictPaths, input.now);
      const records = this.reconcileFinalDirectories(snapshots, counts, input.now);
      this.recoverZipTemps(records, counts, conflictPaths);
      this.reconcileZips(records, counts, input.now);
      const resulting = this.kernel.read('delivery', 'delivery:export-recovery-probe').current.workspaceRootRevisionId;
      const recovered = counts.recoveredStageCount + counts.recoveredFinalRecordCount + counts.recoveredZipTempCount + counts.recoveredZipRecordCount > 0;
      return { schemaVersion: 'role-production-export-recovery-1', status: recovered ? 'recovered' : 'clean', sourceWorkspaceRootRevisionId: source, resultingWorkspaceRootRevisionId: resulting, ...counts, conflictPaths, errorCodes, realOrExternalProviderRequests: 0 };
    } catch (error) {
      const code = typeof (error as { code?: unknown })?.code === 'string' ? String((error as { code: string }).code) : 'EXPORT_RECOVERY_UNEXPECTED';
      errorCodes.push(code);
      const detail = String((error as Error)?.message ?? '');
      const relative = detail.split(':').at(-1);
      if (relative && !relative.includes('\\') && !path.isAbsolute(relative)) conflictPaths.push(relative);
      const resulting = this.kernel.read('delivery', 'delivery:export-recovery-probe').current.workspaceRootRevisionId;
      return { schemaVersion: 'role-production-export-recovery-1', status: 'failed', sourceWorkspaceRootRevisionId: source, resultingWorkspaceRootRevisionId: resulting, ...counts, conflictPaths: [...new Set(conflictPaths)].sort(compareUnicodeCodePoints), errorCodes, realOrExternalProviderRequests: 0 };
    }
  }

  private currentSnapshots(): Map<string, RoleProductionExportSnapshot> {
    const result = new Map<string, RoleProductionExportSnapshot>();
    const root = this.kernel.read('delivery', 'delivery:export-snapshot-probe').root;
    for (const ownerHead of root.ownerHeads.filter((item) => item.owner === 'delivery')) {
      const snapshot = this.kernel.read('delivery', ownerHead.aggregateId);
      for (const ref of snapshot.index?.currentRecordHeads ?? []) {
        if (ref.entityType !== 'RoleProductionExportSnapshot') continue;
        const value = parseRoleProductionExportSnapshot(this.kernel.readRecord(ref).payload);
        if (result.has(value.revision)) throw exportContractError('EXPORT_SNAPSHOT_CURRENT_AMBIGUOUS');
        result.set(value.revision, value);
      }
    }
    return result;
  }

  private recoverStages(snapshots: Map<string, RoleProductionExportSnapshot>, counts: RecoveryCounts, conflictPaths: string[], now?: string): void {
    for (const item of sortedEntries(this.stagingRoot)) {
      if (!item.isDirectory() || item.isSymbolicLink()) throw exportContractError('EXPORT_STAGE_ENTRY_INVALID');
      const stagePath = contained(this.stagingRoot, path.join(this.stagingRoot, item.name));
      const intent = readStageIntent(stagePath);
      const snapshot = snapshots.get(intent.snapshotRevision);
      if (!snapshot || snapshot.draftId !== intent.draftId) throw exportContractError('EXPORT_DIRECTORY_SNAPSHOT_NOT_CURRENT');
      const finalPath = contained(this.exportRoot, path.join(this.exportRoot, intent.packageName));
      if (fs.existsSync(finalPath)) { conflictPaths.push(intent.packageName); throw exportContractError('EXPORT_STAGING_FINAL_CONFLICT'); }
      let verified = verifyDirectoryPackage(stagePath, { receiptRequired: fs.existsSync(path.join(stagePath, 'export-receipt.json')) });
      const receipt = verified.receipt ?? writeRecoveredReceipt(stagePath, intent.packageName, intent.createdAt);
      verified = verifyDirectoryPackage(stagePath, { receiptRequired: true });
      if (!verified.receipt || verified.manifest.snapshotRevision !== intent.snapshotRevision || verified.receipt.receiptSha256 !== receipt.receiptSha256) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
      fs.rmSync(path.join(stagePath, '.stage'));
      fs.renameSync(stagePath, finalPath);
      commitDirectoryRecord(this.kernel, snapshot, receipt, now);
      counts.recoveredStageCount += 1;
    }
  }

  private reconcileFinalDirectories(snapshots: Map<string, RoleProductionExportSnapshot>, counts: RecoveryCounts, now?: string): Map<string, RoleProductionExportRecord> {
    const records = this.currentRecords();
    const candidates = new Map<string, Array<{ snapshot: RoleProductionExportSnapshot; receipt: NonNullable<ReturnType<typeof verifyDirectoryPackage>['receipt']> }>>();
    for (const item of sortedEntries(this.exportRoot)) {
      if (item.name === '.staging' || item.isFile()) continue;
      if (!item.isDirectory() || item.isSymbolicLink()) throw exportContractError('EXPORT_FINAL_ENTRY_INVALID');
      const packageName = item.name;
      const finalPath = contained(this.exportRoot, path.join(this.exportRoot, packageName));
      const verified = verifyDirectoryPackage(finalPath, { receiptRequired: true });
      if (!verified.receipt || verified.receipt.packageName !== packageName) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
      const snapshot = snapshots.get(String(verified.manifest.snapshotRevision));
      const current = [...records.values()].find((record) => record.packageName === packageName) ?? null;
      if (current) {
        if (!snapshot || !directoryRecordMatches(current, snapshot, verified.receipt)) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
        counts.verifiedRecordCount += 1;
      } else if (snapshot) {
        const entries = candidates.get(snapshot.draftId) ?? [];
        entries.push({ snapshot, receipt: verified.receipt });
        candidates.set(snapshot.draftId, entries);
      }
    }
    for (const [draftId, entries] of candidates) {
      if (records.has(draftId)) continue;
      if (entries.length !== 1) throw exportContractError('EXPORT_FINAL_RECORD_RECOVERY_AMBIGUOUS');
      const committed = commitDirectoryRecord(this.kernel, entries[0].snapshot, entries[0].receipt, now);
      records.set(draftId, committed);
      counts.recoveredFinalRecordCount += 1;
    }
    for (const current of records.values()) {
      const finalPath = contained(this.exportRoot, path.join(this.exportRoot, current.packageName));
      if (!fs.existsSync(finalPath)) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
      const verified = verifyDirectoryPackage(finalPath, { receiptRequired: true });
      if (!directoryRecordMatchesVerification(current, verified)) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
    }
    return records;
  }

  private recoverZipTemps(records: Map<string, RoleProductionExportRecord>, counts: RecoveryCounts, conflictPaths: string[]): void {
    const pattern = /^\.(?<package>[A-Za-z0-9][A-Za-z0-9._-]{2,100})\.zip\.[0-9a-f-]{36}\.tmp$/u;
    for (const item of sortedEntries(this.exportRoot)) {
      if (!item.isFile() || item.isSymbolicLink()) continue;
      const match = pattern.exec(item.name);
      if (!match?.groups?.package) continue;
      const packageName = match.groups.package;
      const record = [...records.values()].find((candidate) => candidate.packageName === packageName);
      if (!record) throw exportContractError('EXPORT_ZIP_RECORD_REQUIRED');
      const temporary = contained(this.exportRoot, path.join(this.exportRoot, item.name));
      const finalZip = contained(this.exportRoot, path.join(this.exportRoot, `${packageName}.zip`));
      const verified = verifyDeterministicZip(temporary);
      if (verified.treeSha256 !== record.directoryTreeSha256 || verified.snapshotRevision !== record.snapshotRevision) throw exportContractError('EXPORT_ZIP_DIRECTORY_MISMATCH');
      if (fs.existsSync(finalZip)) { conflictPaths.push(`${packageName}.zip`); throw exportContractError('EXPORT_ZIP_TEMP_FINAL_CONFLICT'); }
      fs.renameSync(temporary, finalZip);
      counts.recoveredZipTempCount += 1;
    }
  }

  private reconcileZips(records: Map<string, RoleProductionExportRecord>, counts: RecoveryCounts, now?: string): void {
    for (const [draftId, initial] of records) {
      const currentRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RoleProductionExportRecord', entityId: exportRecordId(draftId), scopeId: draftId });
      const current = currentRecord ? parseRoleProductionExportRecord(currentRecord.payload) : initial;
      const zipPath = contained(this.exportRoot, path.join(this.exportRoot, `${current.packageName}.zip`));
      if (!fs.existsSync(zipPath)) {
        if (current.zipSha256 !== null) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
        continue;
      }
      const verified = verifyDeterministicZip(zipPath);
      const byteLength = fs.statSync(zipPath).size;
      if (verified.treeSha256 !== current.directoryTreeSha256 || verified.snapshotRevision !== current.snapshotRevision) throw exportContractError('EXPORT_ZIP_DIRECTORY_MISMATCH');
      if (current.zipSha256 === null) {
        const updated = commitZipFields(this.kernel, current, { zipSha256: verified.zipSha256, byteLength, algorithmVersion: 'deterministic-zip-store-v1' }, now);
        records.set(draftId, updated);
        counts.recoveredZipRecordCount += 1;
      } else if (current.zipSha256 !== verified.zipSha256 || current.zipByteLength !== byteLength || current.zipAlgorithmVersion !== 'deterministic-zip-store-v1') {
        throw exportContractError('EXPORT_RECEIPT_MISMATCH');
      }
    }
  }

  private currentRecords(): Map<string, RoleProductionExportRecord> {
    const result = new Map<string, RoleProductionExportRecord>();
    const root = this.kernel.read('delivery', 'delivery:export-record-probe').root;
    for (const ownerHead of root.ownerHeads.filter((item) => item.owner === 'delivery')) {
      const snapshot = this.kernel.read('delivery', ownerHead.aggregateId);
      for (const ref of snapshot.index?.currentRecordHeads ?? []) {
        if (ref.entityType !== 'RoleProductionExportRecord') continue;
        const value = parseRoleProductionExportRecord(this.kernel.readRecord(ref).payload);
        if (result.has(value.draftId)) throw exportContractError('EXPORT_RECORD_CURRENT_AMBIGUOUS');
        result.set(value.draftId, value);
      }
    }
    return result;
  }
}

function sortedEntries(root: string): fs.Dirent[] { return fs.readdirSync(root, { withFileTypes: true }).sort((left, right) => compareUnicodeCodePoints(left.name, right.name)); }
