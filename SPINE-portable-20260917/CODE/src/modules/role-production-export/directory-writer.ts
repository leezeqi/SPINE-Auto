import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import {
  exportContractError,
  parseRoleProductionExportRecord,
  parseRoleProductionExportSnapshot,
  safePackageName,
  safeRelativePath,
  type RoleProductionExportRecord,
  type RoleProductionExportSnapshot,
} from './contracts.ts';

type Entry = { relativePath: string; bytes: Buffer; sha256: string };
export type DirectoryCrashPoint = 'after-stage-write' | 'after-stage-verify' | 'after-rename';
export type ExportStageIntent = {
  schemaVersion: 'role-production-export-stage-1';
  draftId: string;
  snapshotRevision: string;
  packageName: string;
  createdAt: string;
};
export type DirectoryReceipt = {
  schemaVersion: 'role-production-export-receipt-1';
  snapshotRevision: string;
  packageName: string;
  packageStatus: 'complete' | 'partial';
  manifestSha256: string;
  treeSha256: string;
  fileCount: number;
  byteLength: number;
  reloadState: 'passed';
  qualityCertification: false;
  createdAt: string;
  receiptSha256: string;
};

export class RoleProductionDirectoryWriter {
  readonly kernel: WorkspaceKernel;
  readonly exportRoot: string;
  readonly stagingRoot: string;

  constructor(input: { kernel: WorkspaceKernel; exportRoot: string }) {
    this.kernel = input.kernel;
    this.exportRoot = safeExportRoot(input.exportRoot);
    this.stagingRoot = path.join(this.exportRoot, '.staging');
    fs.mkdirSync(this.stagingRoot, { recursive: true });
  }

  write(input: {
    snapshot: RoleProductionExportSnapshot;
    packageName: string;
    crashPoint?: DirectoryCrashPoint;
    crashMode?: 'throw' | 'hard-exit';
    now?: string;
  }) {
    const snapshot = parseRoleProductionExportSnapshot(input.snapshot);
    const packageName = safePackageName(input.packageName);
    const snapshotRecord = readCurrentRoleProductionRecord(this.kernel, {
      entityType: 'RoleProductionExportSnapshot', entityId: snapshot.snapshotId, scopeId: snapshot.draftId,
    });
    if (!snapshotRecord || canonicalJson(parseRoleProductionExportSnapshot(snapshotRecord.payload)) !== canonicalJson(snapshot)) {
      throw exportContractError('EXPORT_DIRECTORY_SNAPSHOT_NOT_CURRENT');
    }
    const finalPath = contained(this.exportRoot, path.join(this.exportRoot, packageName));
    if (fs.existsSync(finalPath)) throw exportContractError('EXPORT_DIRECTORY_TARGET_EXISTS');
    const stagePath = contained(this.stagingRoot, path.join(this.stagingRoot, `${packageName}-${randomUUID()}.stage`));
    fs.mkdirSync(stagePath);
    let renamed = false;
    try {
      const createdAt = validExportTime(input.now);
      writeStageIntent(stagePath, { schemaVersion: 'role-production-export-stage-1', draftId: snapshot.draftId, snapshotRevision: snapshot.revision, packageName, createdAt });
      const built = buildEntries(this.kernel, snapshot);
      for (const item of built.entries) writeEntry(stagePath, item);
      crash(input.crashPoint, 'after-stage-write', input.crashMode);
      const verified = verifyDirectoryPackage(stagePath, { receiptRequired: false });
      if (verified.manifest.snapshotRevision !== snapshot.revision) throw exportContractError('EXPORT_DIRECTORY_SNAPSHOT_MISMATCH');
      crash(input.crashPoint, 'after-stage-verify', input.crashMode);
      const receipt = createDirectoryReceipt({ verified, packageName, createdAt });
      writeEntry(stagePath, entry('export-receipt.json', jsonBytes(receipt)));
      verifyDirectoryPackage(stagePath, { receiptRequired: true });
      fs.rmSync(path.join(stagePath, '.stage'));
      fs.renameSync(stagePath, finalPath);
      renamed = true;
      crash(input.crashPoint, 'after-rename', input.crashMode);
      const record = commitDirectoryRecord(this.kernel, snapshot, receipt, input.now);
      return { record, receipt, manifest: built.manifest, packagePath: finalPath };
    } catch (error) {
      const simulated = typeof (error as { code?: unknown })?.code === 'string'
        && String((error as { code: string }).code).startsWith('EXPORT_DIRECTORY_SIMULATED_CRASH:');
      if (!renamed && !simulated && fs.existsSync(stagePath)) fs.rmSync(stagePath, { recursive: true, force: true });
      // A verified final is publication evidence. Never delete it after rename; startup reconciliation owns recovery.
      throw error;
    }
  }

  readCurrent(draftId: string): RoleProductionExportRecord | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'RoleProductionExportRecord', entityId: exportRecordId(draftId), scopeId: draftId });
    return record ? parseRoleProductionExportRecord(record.payload) : null;
  }
}

export function commitDirectoryRecord(kernel: WorkspaceKernel, snapshot: RoleProductionExportSnapshot, receipt: DirectoryReceipt, now?: string): RoleProductionExportRecord {
  const currentRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'RoleProductionExportRecord', entityId: exportRecordId(snapshot.draftId), scopeId: snapshot.draftId });
  const current = currentRecord ? parseRoleProductionExportRecord(currentRecord.payload) : null;
  if (current && directoryRecordMatches(current, snapshot, receipt)) return current;
  if (current && current.snapshotRevision === snapshot.revision && current.packageName === receipt.packageName) throw exportContractError('EXPORT_RECEIPT_MISMATCH');
  const recordCore = {
    schemaVersion: 'role-production-export-record-2' as const,
    exportRecordId: exportRecordId(snapshot.draftId), parentRevision: current?.revision ?? null,
    draftId: snapshot.draftId, snapshotRevision: snapshot.revision, packageName: receipt.packageName,
    packageStatus: snapshot.packageStatus, manifestSha256: receipt.manifestSha256, receiptSha256: receipt.receiptSha256,
    directoryTreeSha256: receipt.treeSha256, directoryAlgorithmVersion: 'role-production-directory-v1' as const,
    fileCount: receipt.fileCount, byteLength: receipt.byteLength, zipSha256: null, zipByteLength: null,
    zipAlgorithmVersion: null, validation: 'passed' as const, qualityCertification: false as const, createdAt: receipt.createdAt,
  };
  const record = parseRoleProductionExportRecord({ ...recordCore, revision: workspaceHash(recordCore) });
  commitRoleProductionRecord(kernel, {
    commandId: `export-record-${record.revision.slice(7, 39)}`,
    entityType: 'RoleProductionExportRecord', entityId: record.exportRecordId, scopeId: record.draftId,
    payload: record, now,
  });
  return record;
}

export function directoryRecordMatches(record: RoleProductionExportRecord, snapshot: RoleProductionExportSnapshot, receipt: DirectoryReceipt): boolean {
  return record.draftId === snapshot.draftId && record.snapshotRevision === snapshot.revision
    && record.packageName === receipt.packageName && record.packageStatus === snapshot.packageStatus
    && record.manifestSha256 === receipt.manifestSha256 && record.receiptSha256 === receipt.receiptSha256
    && record.directoryTreeSha256 === receipt.treeSha256 && record.fileCount === receipt.fileCount
    && record.byteLength === receipt.byteLength && record.validation === 'passed';
}

function buildEntries(kernel: WorkspaceKernel, snapshot: RoleProductionExportSnapshot) {
  const entries: Entry[] = [];
  for (const artifact of snapshot.artifacts) {
    const bytes = kernel.readPinnedArtifact(artifact.artifact);
    if (hashBytes(bytes) !== artifact.artifact.sha256 || bytes.byteLength !== artifact.artifact.byteLength) throw exportContractError('EXPORT_DIRECTORY_CAS_MISMATCH');
    entries.push(entry(artifact.relativePath, bytes));
  }
  if (snapshot.requirementResults) {
    entries.push(entry('requirements.json', jsonBytes({
      schemaVersion: 'role-production-export-requirements-1',
      snapshotRevision: snapshot.revision,
      results: snapshot.requirementResults,
    })));
  }
  entries.push(entry('coverage.json', jsonBytes({ schemaVersion: 'role-production-export-coverage-1', snapshotRevision: snapshot.revision, packageStatus: snapshot.packageStatus, counts: snapshot.counts, results: snapshot.results.map(({ componentId, requirement, status, issueCodes }) => ({ componentId, requirement, status, issueCodes })) })));
  entries.push(entry('revisions.json', jsonBytes({ schemaVersion: 'role-production-export-revisions-1', snapshotRevision: snapshot.revision, results: snapshot.results.map(({ componentId, entityType, entityId, revisionId }) => ({ componentId, entityType, entityId, revisionId })) })));
  entries.push(entry('diagnostics.json', jsonBytes({ schemaVersion: 'role-production-export-diagnostics-1', snapshotRevision: snapshot.revision, qualityCertification: false, items: snapshot.results.filter((item) => item.status !== 'available').map((item) => ({ componentId: item.componentId, status: item.status, issueCodes: item.issueCodes, blocking: false })) })));
  entries.push(entry('provenance.json', jsonBytes({ schemaVersion: 'role-production-export-provenance-1', snapshotRevision: snapshot.revision, inputHeads: snapshot.inputHeads, framePresetRefs: snapshot.framePresetRefs, provenanceRefs: snapshot.provenanceRefs, sourceProjectFilesIncluded: false })));
  entries.sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath));
  scanSensitive(entries);
  const files = entries.map((item) => ({ relativePath: item.relativePath, sha256: item.sha256, byteLength: item.bytes.byteLength }));
  const manifest = { schemaVersion: 'role-production-package-manifest-1', snapshotRevision: snapshot.revision, frozenHash: snapshot.frozenHash, packageStatus: snapshot.packageStatus, counts: snapshot.counts, files, qualityCertification: false, contentResponsibility: 'user', sourceProjectFilesIncluded: false, algorithmVersion: 'directory-package-v1' };
  const manifestEntry = entry('manifest.json', jsonBytes(manifest));
  return { entries: [...entries, manifestEntry].sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath)), manifest, manifestSha256: manifestEntry.sha256 };
}

export function verifyDirectoryPackage(root: string, input: { receiptRequired: boolean }) {
  const resolved = safeExportRoot(root);
  const files = listFiles(resolved).filter((item) => item.relativePath !== '.stage');
  scanSensitive(files);
  const manifestFile = files.find((item) => item.relativePath === 'manifest.json');
  if (!manifestFile) throw exportContractError('EXPORT_DIRECTORY_MANIFEST_MISSING');
  const manifest = JSON.parse(manifestFile.bytes.toString('utf8'));
  if (manifest.schemaVersion !== 'role-production-package-manifest-1' || manifest.qualityCertification !== false || !Array.isArray(manifest.files)) throw exportContractError('EXPORT_DIRECTORY_MANIFEST_INVALID');
  for (const expected of manifest.files) {
    const actual = files.find((item) => item.relativePath === expected.relativePath);
    if (!actual || actual.sha256 !== expected.sha256 || actual.bytes.byteLength !== expected.byteLength) throw exportContractError('EXPORT_DIRECTORY_FILE_HASH_INVALID');
  }
  const expectedPaths = [...manifest.files.map((item: { relativePath: string }) => item.relativePath), 'manifest.json', ...(input.receiptRequired ? ['export-receipt.json'] : [])].sort(compareUnicodeCodePoints);
  const actualPaths = files.map((item) => item.relativePath).sort(compareUnicodeCodePoints);
  if (canonicalJson(expectedPaths) !== canonicalJson(actualPaths)) throw exportContractError('EXPORT_DIRECTORY_UNEXPECTED_FILE');
  const packageFiles = files.filter((item) => item.relativePath !== 'export-receipt.json').sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath));
  const treeSha256 = hashBytes(Buffer.from(packageFiles.map((item) => `${item.relativePath}\0${item.sha256}`).join('\n'), 'utf8'));
  const packageByteLength = packageFiles.reduce((sum, item) => sum + item.bytes.byteLength, 0);
  let receipt: DirectoryReceipt | null = null;
  if (input.receiptRequired) {
    const receiptFile = files.find((item) => item.relativePath === 'export-receipt.json');
    if (!receiptFile) throw exportContractError('EXPORT_DIRECTORY_RECEIPT_MISSING');
    receipt = parseDirectoryReceipt(JSON.parse(receiptFile.bytes.toString('utf8')));
    if (receipt.manifestSha256 !== manifestFile.sha256 || receipt.treeSha256 !== treeSha256 || receipt.snapshotRevision !== manifest.snapshotRevision || receipt.packageStatus !== manifest.packageStatus || receipt.fileCount !== files.length || receipt.byteLength !== packageByteLength) throw exportContractError('EXPORT_DIRECTORY_RECEIPT_INVALID');
  }
  return { manifest, manifestSha256: manifestFile.sha256, receipt, treeSha256, fileCount: files.length, packageByteLength };
}

export function createDirectoryReceipt(input: { verified: ReturnType<typeof verifyDirectoryPackage>; packageName: string; createdAt: string }): DirectoryReceipt {
  const base = {
    schemaVersion: 'role-production-export-receipt-1' as const, snapshotRevision: String(input.verified.manifest.snapshotRevision),
    packageName: safePackageName(input.packageName), packageStatus: input.verified.manifest.packageStatus as 'complete' | 'partial',
    manifestSha256: input.verified.manifestSha256, treeSha256: input.verified.treeSha256,
    fileCount: input.verified.fileCount + 1, byteLength: input.verified.packageByteLength,
    reloadState: 'passed' as const, qualityCertification: false as const, createdAt: validExportTime(input.createdAt),
  };
  return parseDirectoryReceipt({ ...base, receiptSha256: hashBytes(Buffer.from(canonicalJson(base), 'utf8')) });
}

export function parseDirectoryReceipt(value: unknown): DirectoryReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw exportContractError('EXPORT_DIRECTORY_RECEIPT_INVALID');
  const source = value as Record<string, unknown>;
  const keys = ['schemaVersion','snapshotRevision','packageName','packageStatus','manifestSha256','treeSha256','fileCount','byteLength','reloadState','qualityCertification','createdAt','receiptSha256'];
  if (Object.keys(source).sort().join('\0') !== keys.sort().join('\0') || source.schemaVersion !== 'role-production-export-receipt-1' || !isHash(source.snapshotRevision) || !isHash(source.manifestSha256) || !isHash(source.treeSha256) || !isHash(source.receiptSha256) || !['complete','partial'].includes(String(source.packageStatus)) || source.reloadState !== 'passed' || source.qualityCertification !== false || !Number.isSafeInteger(source.fileCount) || Number(source.fileCount) < 1 || !Number.isSafeInteger(source.byteLength) || Number(source.byteLength) < 1) throw exportContractError('EXPORT_DIRECTORY_RECEIPT_INVALID');
  const parsed = { ...source, packageName: safePackageName(source.packageName), createdAt: validExportTime(String(source.createdAt)) } as DirectoryReceipt;
  const { receiptSha256, ...base } = parsed;
  if (receiptSha256 !== hashBytes(Buffer.from(canonicalJson(base), 'utf8'))) throw exportContractError('EXPORT_DIRECTORY_RECEIPT_INVALID');
  return parsed;
}

export function readStageIntent(stagePath: string): ExportStageIntent {
  const target = path.join(safeExportRoot(stagePath), '.stage');
  const value = JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, unknown>;
  const keys = ['schemaVersion','draftId','snapshotRevision','packageName','createdAt'];
  if (Object.keys(value).sort().join('\0') !== keys.sort().join('\0') || value.schemaVersion !== 'role-production-export-stage-1' || typeof value.draftId !== 'string' || value.draftId.length < 1 || !isHash(value.snapshotRevision)) throw exportContractError('EXPORT_STAGE_INTENT_INVALID');
  return { schemaVersion: 'role-production-export-stage-1', draftId: value.draftId, snapshotRevision: value.snapshotRevision, packageName: safePackageName(value.packageName), createdAt: validExportTime(String(value.createdAt)) };
}

export function writeRecoveredReceipt(stagePath: string, packageName: string, createdAt: string): DirectoryReceipt {
  const verified = verifyDirectoryPackage(stagePath, { receiptRequired: false });
  const receipt = createDirectoryReceipt({ verified, packageName, createdAt });
  writeEntry(stagePath, entry('export-receipt.json', jsonBytes(receipt)));
  verifyDirectoryPackage(stagePath, { receiptRequired: true });
  return receipt;
}

export function safeExportRoot(value: string): string {
  const resolved = path.resolve(value);
  if (resolved === path.parse(resolved).root) throw exportContractError('EXPORT_DIRECTORY_ROOT_TOO_BROAD');
  return resolved;
}
export function contained(root: string, target: string): string {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw exportContractError('EXPORT_DIRECTORY_PATH_ESCAPE');
  return path.resolve(target);
}
export function exportRecordId(draftId: string): string { return `export-record-${workspaceHash(draftId).slice(7, 47)}`; }
export function validExportTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw exportContractError('EXPORT_DIRECTORY_TIME_INVALID');
  return new Date(time).toISOString();
}

function listFiles(root: string, relative = ''): Entry[] {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((item) => {
    if (item.isSymbolicLink()) throw exportContractError('EXPORT_DIRECTORY_SYMLINK_FORBIDDEN');
    const next = relative ? `${relative}/${item.name}` : item.name;
    safeRelativePath(next);
    return item.isDirectory() ? listFiles(root, next) : [entry(next, fs.readFileSync(path.join(root, ...next.split('/'))))];
  });
}
function scanSensitive(entries: Entry[]): void {
  for (const item of entries) {
    if (/(?:^|\/)\.env(?:\.|\/|$)|api[_-]?key|access[_-]?token|credential|private[_-]?key|secret/iu.test(item.relativePath)) throw exportContractError('EXPORT_DIRECTORY_SENSITIVE_MATERIAL');
    if (!item.relativePath.endsWith('.png') && /(?:Bearer\s+[A-Za-z0-9._-]{8,}|\bsk-[A-Za-z0-9_-]{12,}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|"?(?:apiKey|accessToken|authorization|password|secret|credential)"?\s*:)/iu.test(item.bytes.toString('utf8'))) throw exportContractError('EXPORT_DIRECTORY_SENSITIVE_MATERIAL');
  }
}
function entry(relativePath: string, bytes: Uint8Array): Entry { return { relativePath: safeRelativePath(relativePath), bytes: Buffer.from(bytes), sha256: hashBytes(bytes) }; }
function writeEntry(root: string, item: Entry): void {
  const target = contained(root, path.join(root, ...item.relativePath.split('/')));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, item.bytes, { flag: 'wx' });
  if (hashBytes(fs.readFileSync(target)) !== item.sha256) throw exportContractError('EXPORT_DIRECTORY_REREAD_MISMATCH');
}
function writeStageIntent(root: string, intent: ExportStageIntent): void { writeEntry(root, entry('.stage', jsonBytes(intent))); }
function jsonBytes(value: unknown): Buffer { return Buffer.from(`${canonicalJson(value)}\n`, 'utf8'); }
function hashBytes(bytes: Uint8Array): string { return `sha256-${createHash('sha256').update(bytes).digest('hex')}`; }
function isHash(value: unknown): value is string { return typeof value === 'string' && /^sha256-[a-f0-9]{64}$/u.test(value); }
function crash(actual: DirectoryCrashPoint | undefined, expected: DirectoryCrashPoint, mode: 'throw' | 'hard-exit' = 'throw'): void {
  if (actual !== expected) return;
  if (mode === 'hard-exit') process.exit(86);
  throw exportContractError(`EXPORT_DIRECTORY_SIMULATED_CRASH:${expected}`);
}
