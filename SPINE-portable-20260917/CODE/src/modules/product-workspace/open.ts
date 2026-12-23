import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceContractError } from '../workspace-kernel/contracts.ts';
import { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { WorkspaceRecovery, type WorkspaceRecoveryReport } from '../workspace-recovery/recovery.ts';

export const LOCAL_PRODUCT_WORKSPACE_AUTHORIZATION = 'spine-local-product-v1';
export const TEST_BUILD_WORKSPACE_AUTHORIZATION = 'spine-test-build-workspace-v1';

export type ProductWorkspaceHandle = {
  mode: 'local-product' | 'test-build';
  root: string;
  stagingRoot: string;
  kernel: WorkspaceKernel;
  recovery: WorkspaceRecoveryReport;
  publicMutationEnabled: false;
};

export function resolveWorkspaceV2ProductRoot(): string {
  if (process.platform !== 'win32') throw new WorkspaceContractError('WORKSPACE_KNOWN_FOLDER_PLATFORM_UNSUPPORTED', process.platform);
  return path.join(readKnownFolder('[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)'), 'SPINE', 'workspace-v2');
}

/**
 * Evaluates a PowerShell expression that yields a folder path. PowerShell prints text in the console
 * code page (GBK on Chinese Windows), so a user folder such as C:\Users\张三 came back garbled when
 * read as UTF-8 and the workspace could never be opened. The path travels as Base64 of UTF-8 instead.
 */
export function readKnownFolder(expression: string): string {
  const command = `[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string](${expression})))`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true });
  const encoded = String(result.stdout ?? '').trim();
  const knownFolder = /^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) ? Buffer.from(encoded, 'base64').toString('utf8') : '';
  if (result.status !== 0 || !path.isAbsolute(knownFolder)) throw new WorkspaceContractError('WORKSPACE_KNOWN_FOLDER_RESOLUTION_FAILED', String(result.stderr ?? result.status));
  return knownFolder;
}

export function openProductWorkspaceForWrite(options: unknown): ProductWorkspaceHandle {
  const input = parseOpenOptions(options);
  const mode = input.mode;
  const root = mode === 'local-product' ? resolveWorkspaceV2ProductRoot() : validateTemporaryTestRoot(input.root);
  const policy = mode === 'local-product'
    ? { policyStatus: 'approved-local-product' as const, rootKind: 'known-folder' as const, leaseDurationMs: 300_000 }
    : { policyStatus: 'approved-test-only' as const, rootKind: 'temporary-test' as const, leaseDurationMs: 60_000 };
  let kernel: WorkspaceKernel;
  try { kernel = new WorkspaceKernel(root, policy); }
  catch (error) {
    if (error instanceof WorkspaceContractError) throw new WorkspaceContractError('WORKSPACE_PRODUCT_RECOVERY_FAILED', error.code);
    throw error;
  }
  const stagingRoot = path.join(kernel.root, 'journal', '.staging');
  assertSafeSameVolumeStaging(kernel.root, stagingRoot);
  const recovery = new WorkspaceRecovery(kernel.root).recover();
  if (recovery.status === 'failed') throw new WorkspaceContractError('WORKSPACE_PRODUCT_RECOVERY_FAILED', recovery.errorCodes.join(','));
  return { mode, root: kernel.root, stagingRoot, kernel, recovery, publicMutationEnabled: false };
}

function parseOpenOptions(value: unknown): { mode: 'local-product'; authorization: string } | { mode: 'test-build'; authorization: string; root: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new WorkspaceContractError('WORKSPACE_STORAGE_POLICY_UNAPPROVED', 'explicit workspace mode and authorization are required');
  const source = value as Record<string, unknown>;
  if (source.mode === 'local-product') {
    exactKeys(source, ['mode', 'authorization']);
    if (source.authorization !== LOCAL_PRODUCT_WORKSPACE_AUTHORIZATION) throw new WorkspaceContractError('WORKSPACE_STORAGE_POLICY_UNAPPROVED', 'local product authorization is invalid');
    return { mode: 'local-product', authorization: String(source.authorization) };
  }
  if (source.mode === 'test-build') {
    exactKeys(source, ['mode', 'authorization', 'root']);
    if (source.authorization !== TEST_BUILD_WORKSPACE_AUTHORIZATION) throw new WorkspaceContractError('WORKSPACE_STORAGE_POLICY_UNAPPROVED', 'test/build authorization is invalid');
    if (typeof source.root !== 'string') throw new WorkspaceContractError('WORKSPACE_TEST_ROOT_INVALID', String(source.root));
    return { mode: 'test-build', authorization: String(source.authorization), root: source.root };
  }
  throw new WorkspaceContractError('WORKSPACE_STORAGE_POLICY_UNAPPROVED', String(source.mode));
}

function validateTemporaryTestRoot(value: string): string {
  if (!path.isAbsolute(value)) throw new WorkspaceContractError('WORKSPACE_TEST_ROOT_INVALID', value);
  const root = path.resolve(value);
  const temporary = fs.realpathSync(os.tmpdir());
  const parent = path.dirname(root);
  if (!fs.existsSync(parent) || !insideByDirectoryIdentity(temporary, fs.realpathSync(parent)) || sameDirectory(temporary, root)) throw new WorkspaceContractError('WORKSPACE_TEST_ROOT_INVALID', root);
  return root;
}

function insideByDirectoryIdentity(root: string, target: string): boolean {
  let current = target;
  if (sameDirectory(root, current)) return false;
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    if (sameDirectory(root, parent)) return true;
    current = parent;
  }
}

function sameDirectory(left: string, right: string): boolean {
  try {
    const leftStat = fs.statSync(left);
    const rightStat = fs.statSync(right);
    return leftStat.isDirectory() && rightStat.isDirectory() && leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
  } catch { return false; }
}

function assertSafeSameVolumeStaging(root: string, stagingRoot: string): void {
  const resolvedRoot = fs.realpathSync(root);
  const resolvedStaging = fs.realpathSync(stagingRoot);
  if (path.parse(resolvedRoot).root.toLocaleLowerCase('en-US') !== path.parse(resolvedStaging).root.toLocaleLowerCase('en-US')) throw new WorkspaceContractError('WORKSPACE_STAGING_CROSS_VOLUME', stagingRoot);
  if (!inside(resolvedRoot, resolvedStaging)) throw new WorkspaceContractError('WORKSPACE_STAGING_BOUNDARY_INVALID', stagingRoot);
}

function exactKeys(source: Record<string, unknown>, expected: string[]): void {
  const actual = Object.keys(source).sort();
  const wanted = [...expected].sort();
  if (actual.join('\0') !== wanted.join('\0')) throw new WorkspaceContractError('WORKSPACE_OPEN_OPTIONS_INVALID', actual.join(','));
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}
