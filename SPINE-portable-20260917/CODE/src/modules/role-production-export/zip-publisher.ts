import fs from 'node:fs';
import path from 'node:path';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { exportContractError, parseRoleProductionExportRecord, type RoleProductionExportRecord } from './contracts.ts';
import { contained, exportRecordId, safeExportRoot, validExportTime, verifyDirectoryPackage } from './directory-writer.ts';
import { DeterministicZipWriter, type ZipCrashPoint, verifyDeterministicZip } from './deterministic-zip.ts';

export class RoleProductionZipPublisher {
  readonly kernel: WorkspaceKernel;
  readonly exportRoot: string;
  private readonly writer = new DeterministicZipWriter();

  constructor(input: { kernel: WorkspaceKernel; exportRoot: string }) {
    this.kernel = input.kernel;
    this.exportRoot = safeExportRoot(input.exportRoot);
    fs.mkdirSync(this.exportRoot, { recursive: true });
  }

  publish(input: { draftId: string; crashPoint?: ZipCrashPoint; crashMode?: 'throw' | 'hard-exit'; now?: string }) {
    const current = this.readCurrent(input.draftId);
    if (!current) throw exportContractError('EXPORT_RECORD_REQUIRED');
    const sourceRoot = contained(this.exportRoot, path.join(this.exportRoot, current.packageName));
    const targetPath = contained(this.exportRoot, path.join(this.exportRoot, `${current.packageName}.zip`));
    const directory = verifyDirectoryPackage(sourceRoot, { receiptRequired: true });
    if (!directory.receipt || !directoryRecordMatchesVerification(current, directory)) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
    let result;
    if (fs.existsSync(targetPath)) {
      const verified = verifyDeterministicZip(targetPath);
      result = { targetPath, zipSha256: verified.zipSha256, byteLength: fs.statSync(targetPath).size, algorithmVersion: 'deterministic-zip-store-v1' };
    } else {
      result = this.writer.write({ sourceRoot, targetPath, crashPoint: input.crashPoint, crashMode: input.crashMode });
    }
    const verified = verifyDeterministicZip(targetPath);
    if (verified.treeSha256 !== current.directoryTreeSha256 || verified.snapshotRevision !== current.snapshotRevision || verified.zipSha256 !== result.zipSha256) throw exportContractError('EXPORT_ZIP_DIRECTORY_MISMATCH');
    const record = commitZipFields(this.kernel, current, { zipSha256: result.zipSha256, byteLength: result.byteLength, algorithmVersion: result.algorithmVersion }, input.now);
    return { record, targetPath, zip: verified };
  }

  readCurrent(draftId: string): RoleProductionExportRecord | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RoleProductionExportRecord', entityId: exportRecordId(draftId), scopeId: draftId });
    return record ? parseRoleProductionExportRecord(record.payload) : null;
  }
}

export function commitZipFields(kernel: WorkspaceKernel, current: RoleProductionExportRecord, zip: { zipSha256: string; byteLength: number; algorithmVersion: string }, now?: string): RoleProductionExportRecord {
  if (current.zipSha256 !== null) {
    if (current.zipSha256 !== zip.zipSha256 || current.zipByteLength !== zip.byteLength || current.zipAlgorithmVersion !== zip.algorithmVersion) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
    return current;
  }
  const recordCore = {
    ...current,
    parentRevision: current.revision,
    zipSha256: zip.zipSha256,
    zipByteLength: zip.byteLength,
    zipAlgorithmVersion: zip.algorithmVersion,
    createdAt: validExportTime(now),
  };
  delete (recordCore as Partial<RoleProductionExportRecord>).revision;
  const record = parseRoleProductionExportRecord({ ...recordCore, revision: workspaceHash(recordCore) });
  commitRoleProductionRecord(kernel, {
    commandId: `export-zip-record-${record.revision.slice(7, 39)}`,
    entityType: 'RoleProductionExportRecord', entityId: record.exportRecordId, scopeId: record.draftId,
    payload: record, now,
  });
  return record;
}

export function directoryRecordMatchesVerification(record: RoleProductionExportRecord, verified: ReturnType<typeof verifyDirectoryPackage>): boolean {
  return Boolean(verified.receipt)
    && record.snapshotRevision === verified.manifest.snapshotRevision
    && record.packageName === verified.receipt!.packageName
    && record.packageStatus === verified.receipt!.packageStatus
    && record.manifestSha256 === verified.manifestSha256
    && record.receiptSha256 === verified.receipt!.receiptSha256
    && record.directoryTreeSha256 === verified.treeSha256
    && record.fileCount === verified.fileCount
    && record.byteLength === verified.packageByteLength;
}
