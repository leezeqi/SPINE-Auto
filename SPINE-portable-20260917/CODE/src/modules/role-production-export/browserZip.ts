import { compareUnicodeCodePoints } from '../contracts/canonical';

export const ZIP32_LIMIT = 0xffff_ffff;
export const ZIP_ENTRY_LIMIT = 0xffff;
export const ZIP_UTF8_FLAG = 0x0800;
export const ZIP_FIXED_DOS_TIME = 0;
export const ZIP_FIXED_DOS_DATE = 0x21;
export const ZIP_UNIX_FILE_MODE = (0o100644 << 16) >>> 0;

export class BrowserPackageError extends Error {
  readonly code: string;
  readonly entryPath?: string;
  readonly entryIndex?: number;

  constructor(code: string, message: string, location?: { entryPath?: string; entryIndex?: number }) {
    super(message);
    this.name = 'BrowserPackageError';
    this.code = code;
    this.entryPath = location?.entryPath;
    this.entryIndex = location?.entryIndex;
  }
}

export type BrowserZipSizedEntry = { relativePath: string; byteLength: number };
export type BrowserZipBlobEntry = { relativePath: string; blob: Blob; crc32: number };

export type BrowserZipPlanEntry<T extends BrowserZipSizedEntry> = T & {
  nameBytes: Uint8Array;
  localOffset: number;
};

export type BrowserZipPlan<T extends BrowserZipSizedEntry> = {
  entries: Array<BrowserZipPlanEntry<T>>;
  byteLength: number;
  centralOffset: number;
  centralSize: number;
};

export function planBrowserZip<T extends BrowserZipSizedEntry>(input: readonly T[], budgetBytes: number): BrowserZipPlan<T> {
  if (!Array.isArray(input) || input.length < 1) fail('empty-selection', '没有可打包的导出项。');
  if (input.length > ZIP_ENTRY_LIMIT) fail('zip32-limit', '导出项数量超过 ZIP32 上限。');
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1) fail('invalid-budget', '导出预算无效。');

  const seen = new Set<string>();
  const entries = input.map((entry, index) => {
    const relativePath = safeBrowserPackagePath(entry?.relativePath, index);
    const collisionKey = relativePath.toLowerCase();
    if (seen.has(collisionKey)) fail('duplicate-path', `导出项 ${index + 1} 的路径与其它条目冲突。`, { entryIndex: index, entryPath: relativePath });
    seen.add(collisionKey);
    if (!Number.isSafeInteger(entry.byteLength) || entry.byteLength < 0 || entry.byteLength >= ZIP32_LIMIT) {
      fail('zip32-limit', `导出项 ${index + 1}（${relativePath}）的字节长度不适用于 ZIP32。`, { entryIndex: index, entryPath: relativePath });
    }
    const nameBytes = new TextEncoder().encode(relativePath);
    if (nameBytes.length > ZIP_ENTRY_LIMIT) fail('zip32-limit', `导出项 ${index + 1} 的 UTF-8 路径超过 ZIP32 上限。`, { entryIndex: index, entryPath: relativePath });
    return { ...entry, relativePath, nameBytes, localOffset: 0 };
  }).sort((left, right) => compareUnicodeCodePoints(left.relativePath, right.relativePath));

  let localSize = 0;
  for (const entry of entries) {
    if (localSize >= ZIP32_LIMIT) fail('zip32-limit', 'ZIP32 本地条目偏移超过上限。');
    entry.localOffset = localSize;
    localSize = checkedAdd(localSize, 30 + entry.nameBytes.length + entry.byteLength);
  }
  if (localSize >= ZIP32_LIMIT) fail('zip32-limit', 'ZIP32 中央目录偏移超过上限。');
  const centralOffset = localSize;
  let centralSize = 0;
  for (const entry of entries) {
    centralSize = checkedAdd(centralSize, 46 + entry.nameBytes.length);
    if (centralSize >= ZIP32_LIMIT) fail('zip32-limit', 'ZIP32 中央目录长度超过上限。');
  }
  const byteLength = checkedAdd(checkedAdd(centralOffset, centralSize), 22);
  if (byteLength > budgetBytes) fail('budget-exceeded', `导出包预计 ${byteLength} 字节，超过 ${budgetBytes} 字节预算。`);
  return { entries, byteLength, centralOffset, centralSize };
}

export function assembleBrowserZip(entries: readonly BrowserZipBlobEntry[], budgetBytes: number): { blob: Blob; byteLength: number; entries: string[] } {
  const plan = planBrowserZip(entries.map(entry => ({ ...entry, byteLength: entry.blob.size })), budgetBytes);
  const parts: BlobPart[] = [];
  for (const entry of plan.entries) {
    if (!Number.isInteger(entry.crc32) || entry.crc32 < 0 || entry.crc32 > 0xffff_ffff) fail('worker-result-invalid', 'ZIP 条目 CRC 无效。');
    const header = new Uint8Array(30);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, ZIP_UTF8_FLAG, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, ZIP_FIXED_DOS_TIME, true);
    view.setUint16(12, ZIP_FIXED_DOS_DATE, true);
    view.setUint32(14, entry.crc32, true);
    view.setUint32(18, entry.byteLength, true);
    view.setUint32(22, entry.byteLength, true);
    view.setUint16(26, entry.nameBytes.length, true);
    view.setUint16(28, 0, true);
    parts.push(header.buffer as ArrayBuffer, new Uint8Array(entry.nameBytes).buffer as ArrayBuffer, entry.blob);
  }
  for (const entry of plan.entries) {
    const header = new Uint8Array(46);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 0x0314, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, ZIP_UTF8_FLAG, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, ZIP_FIXED_DOS_TIME, true);
    view.setUint16(14, ZIP_FIXED_DOS_DATE, true);
    view.setUint32(16, entry.crc32, true);
    view.setUint32(20, entry.byteLength, true);
    view.setUint32(24, entry.byteLength, true);
    view.setUint16(28, entry.nameBytes.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, ZIP_UNIX_FILE_MODE, true);
    view.setUint32(42, entry.localOffset, true);
    parts.push(header.buffer as ArrayBuffer, new Uint8Array(entry.nameBytes).buffer as ArrayBuffer);
  }
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, plan.entries.length, true);
  endView.setUint16(10, plan.entries.length, true);
  endView.setUint32(12, plan.centralSize, true);
  endView.setUint32(16, plan.centralOffset, true);
  endView.setUint16(20, 0, true);
  parts.push(end);
  const blob = new Blob(parts, { type: 'application/zip' });
  if (blob.size !== plan.byteLength) fail('zip-size-mismatch', 'ZIP 实际字节数与预算估算不一致。');
  return { blob, byteLength: plan.byteLength, entries: plan.entries.map(entry => entry.relativePath) };
}

export function safeBrowserPackagePath(value: unknown, index: number): string {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0')
    || value.startsWith('/') || /^[A-Za-z]:/u.test(value)
    || value.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('invalid-path', `导出项 ${index + 1} 的相对路径无效。`, { entryIndex: index });
  }
  return value;
}

function checkedAdd(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(result)) fail('zip32-limit', '导出包字节数超出安全整数范围。');
  return result;
}

function fail(code: string, message: string, location?: { entryPath?: string; entryIndex?: number }): never {
  throw new BrowserPackageError(code, message, location);
}
