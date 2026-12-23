// The downloadable result: supports both clean artist handoff ("delivery" package: final Spine runtime +
// unpacked single-skin images/ + optional native .spine or launcher + open guide) and full troubleshooting
// ("debug" / "diagnostic" package: adds debug sheets, raw results, reference art, prompts, operation IDs, and QA report).
import { strToU8, Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate';
import { combineBatchZipFiles, sanitizeFileSegment } from './core/batchFiles.ts';

export { combineBatchZipFiles, sanitizeFileSegment };

export type ReskinExportPackageMode = 'delivery' | 'debug';

export type ReskinPackageSummary = {
  mode: ReskinExportPackageMode;
  diagnostic: boolean;
  hasNativeSpine: boolean;
  spineFileName: string | null;
  skeletonFileName: string;
  editorSkeletonPath: string;
  atlasFileName: string;
  pageFileNames: string[];
  imagePartCount: number;
  debugFileCount: number;
  launcherFileName: string | null;
  totalFiles: number;
  includedSummary: string;
  howToOpenText: string;
};

export type ReskinZipInput = {
  /** 'delivery' omits debug sheets, prompts, operationIds, and raw references; 'debug' (default for legacy callers unless specified) includes everything. */
  packageMode?: ReskinExportPackageMode;
  diagnostic?: boolean;
  qaReport?: object | null;
  skeletonName: string;
  skeletonBytes: Uint8Array;
  atlasName: string;
  atlasText: string;
  pages: Array<{ name: string; png: Uint8Array }>;
  parts: Array<{ regionName: string; png: Uint8Array }>;
  images?: Array<{ regionName: string; png: Uint8Array }>;
  references?: Array<{ fileName: string; png: Uint8Array }>;
  editorSkel?: { path: string; bytes: Uint8Array };
  spineProject?: { fileName: string; bytes: Uint8Array };
  spineLauncher?: Record<string, Uint8Array>;
  sheets: Uint8Array[];
  results: Uint8Array[];
  exploded?: Array<{ raw: Uint8Array; transparent: Uint8Array | null }>;
  manifest: object;
};

function buildDeliveryReadmeText(input: ReskinZipInput): string {
  const editorSkelPath = input.editorSkel ? input.editorSkel.path : input.skeletonName;
  const lines: string[] = [
    'SPINE 3.8.75 换皮文件打开与使用说明',
    '====================================',
    '',
    input.diagnostic
      ? '【注意】本压缩包为「体检诊断包」，存在未通过交付体检的阻断项，仅用于排查问题，请勿直接作为正式美术成品交付！'
      : `包类型：${input.packageMode === 'delivery' ? '正式交付包（不含提示词、操作编号与调试中间图）' : '完整调试包（含参考图、调试拼版与生成清单）'}`,
    '',
    '一、包内核心文件：',
    `- 游戏运行时骨骼与图集：${input.skeletonName}、${input.atlasName}、${input.pages.map((p) => p.name).join('、')}`,
    `- 美术精修散件目录：images/（共 ${(input.images ?? []).length} 张单 Skin 直通透明 PNG）`,
  ];
  if (input.spineProject) {
    lines.push(`- 原生 Spine 工程文件：${input.spineProject.fileName}（已由本机 Spine 3.8.75 CLI 生成）`);
  } else {
    lines.push(`- 编辑器骨骼数据：${editorSkelPath}（本机打包时未启用 Spine CLI，未内置 .spine 文件）`);
  }
  lines.push(
    '',
    '二、如何在 Spine 3.8.75 编辑器中打开：',
    ...(input.spineProject
      ? [
        `1. 完整解压本压缩包后，直接双击「${input.spineProject.fileName}」（或双击「双击打开Spine工程.cmd」）即可在 Spine 3.8.75 中打开完整工程。`,
      ]
      : [
        '1. 完整解压本压缩包到任意文件夹（不要在压缩软件内直接双击）；',
        '2. 方式 A（自动转换打开）：在本机已安装 Spine 3.8.75 的电脑上双击「双击打开Spine工程.cmd」，脚本会自动调用本机 Spine 生成 .spine 工程并打开；',
        `3. 方式 B（手动导入数据）：打开 Spine 3.8.75 → 左上角菜单「导入数据 (Import Data)」→ 选择解压目录下的「${editorSkelPath}」，图片目录已自动指向 ./images/。`,
      ]),
    '',
  );
  return lines.join('\r\n');
}

export function buildReskinZipFiles(input: ReskinZipInput): Record<string, Uint8Array> {
  const mode: ReskinExportPackageMode = input.packageMode ?? 'debug';
  const includeDebug = mode === 'debug' || input.diagnostic === true;
  const files: Record<string, Uint8Array> = {
    [input.skeletonName]: input.skeletonBytes,
    [input.atlasName]: strToU8(input.atlasText),
    '打开说明.txt': strToU8(buildDeliveryReadmeText({ ...input, packageMode: mode })),
  };
  for (const page of input.pages) files[page.name] = page.png;
  for (const image of input.images ?? []) files[`images/${image.regionName}.png`] = image.png;
  if (input.editorSkel) files[input.editorSkel.path] = input.editorSkel.bytes;
  if (input.spineProject) files[input.spineProject.fileName] = input.spineProject.bytes;
  if (input.spineLauncher) Object.assign(files, input.spineLauncher);

  if (input.qaReport && (input.diagnostic || includeDebug)) {
    files['qa-report.json'] = strToU8(`${JSON.stringify(input.qaReport, null, 2)}\n`);
  }

  if (includeDebug) {
    files['manifest.json'] = strToU8(`${JSON.stringify(input.manifest, null, 2)}\n`);
    for (const part of input.parts) files[`parts/${part.regionName}.png`] = part.png;
    for (const ref of input.references ?? []) files[`参考图/${ref.fileName}`] = ref.png;
    input.sheets.forEach((sheet, index) => { files[`debug/sheet-${index + 1}.png`] = sheet; });
    input.results.forEach((result, index) => { files[`debug/result-${index + 1}.png`] = result; });
    (input.exploded ?? []).forEach((entry, index) => {
      const suffix = (input.exploded?.length ?? 0) > 1 ? `-${index + 1}` : '';
      files[`exploded/exploded-sheet${suffix}-raw.png`] = entry.raw;
      if (entry.transparent) files[`exploded/exploded-sheet${suffix}.png`] = entry.transparent;
    });
  }
  return files;
}

export function summarizeReskinPackage(input: ReskinZipInput, files: Record<string, Uint8Array>): ReskinPackageSummary {
  const mode: ReskinExportPackageMode = input.packageMode ?? 'debug';
  const names = Object.keys(files);
  const spineFileName = input.spineProject?.fileName ?? null;
  const hasNativeSpine = Boolean(spineFileName && files[spineFileName]);
  const launcherFileName = names.find((n) => n.endsWith('.cmd')) ?? null;
  const editorSkeletonPath = input.editorSkel ? input.editorSkel.path : input.skeletonName;
  const imagePartCount = names.filter((n) => n.startsWith('images/') && n.endsWith('.png')).length;
  const debugFileCount = names.filter((n) => (
    n.startsWith('debug/') || n.startsWith('parts/') || n.startsWith('参考图/') || n.startsWith('exploded/') || n === 'manifest.json'
  )).length;
  const pageFileNames = input.pages.map((p) => p.name);

  const coreList = [
    input.skeletonName,
    input.atlasName,
    ...pageFileNames,
    imagePartCount ? `images/ (${imagePartCount} 张散件)` : '',
    hasNativeSpine ? spineFileName! : '',
    launcherFileName ?? '',
  ].filter(Boolean);

  const includedSummary = `共 ${names.length} 个文件：${coreList.join('、')}${debugFileCount ? `，以及 ${debugFileCount} 个调试与参考文件` : '（纯交付文件，不含提示词与调试图）'}`;
  const howToOpenText = hasNativeSpine
    ? `已生成原生 ${spineFileName}，解压后可直接双击打开（或双击 ${launcherFileName ?? '启动脚本'}）。`
    : `本机未启用 Spine CLI，包内含 ${editorSkeletonPath}、images/ 散件与 ${launcherFileName ?? '启动脚本'}：完整解压后可在装有 Spine 3.8.75 的电脑上双击「${launcherFileName ?? '双击打开Spine工程.cmd'}」，或在 Spine 中用「导入数据」选择 ${editorSkeletonPath} 打开。`;

  return {
    mode,
    diagnostic: Boolean(input.diagnostic),
    hasNativeSpine,
    spineFileName,
    skeletonFileName: input.skeletonName,
    editorSkeletonPath,
    atlasFileName: input.atlasName,
    pageFileNames,
    imagePartCount,
    debugFileCount,
    launcherFileName,
    totalFiles: names.length,
    includedSummary,
    howToOpenText,
  };
}

export function zipReskinFiles(files: Record<string, Uint8Array>): Uint8Array {
  // PNGs are already deflated; storing them avoids re-compressing megabytes for nothing.
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [bytes, { level: name.endsWith('.png') ? 0 : 6 }]])));
}

export function buildReskinZip(input: ReskinZipInput): Uint8Array {
  return zipReskinFiles(buildReskinZipFiles(input));
}

export function buildBatchReskinZip(entries: Array<{ folderName: string; files: Record<string, Uint8Array> }>): Uint8Array {
  return zipReskinFiles(combineBatchZipFiles(entries));
}

/**
 * Streaming batch ZIP writer: appends one task's files at a time into an `fflate.Zip` stream
 * so batch exports never hold all unpacked runs in memory simultaneously.
 */
export function createStreamingBatchZipWriter() {
  const chunks: Uint8Array[] = [];
  let streamError: unknown = null;
  const usedFolders = new Set<string>();
  const zip = new Zip((err, data) => {
    if (err) { streamError = err; return; }
    if (data && data.byteLength > 0) chunks.push(data);
  });

  const allocateFolder = (rawFolderName: string): string => {
    const base = sanitizeFileSegment(rawFolderName, 'spine');
    let candidate = base;
    let seq = 2;
    while (usedFolders.has(candidate.toLowerCase())) {
      candidate = `${base}-${seq}`;
      seq += 1;
    }
    usedFolders.add(candidate.toLowerCase());
    return candidate;
  };

  return {
    addEntry(folderName: string, files: Record<string, Uint8Array>): string {
      if (streamError) throw streamError;
      const folder = allocateFolder(folderName);
      for (const [relPath, bytes] of Object.entries(files)) {
        const cleanPath = `${folder}/${relPath.replace(/^\/+/u, '')}`;
        const entry = cleanPath.endsWith('.png')
          ? new ZipPassThrough(cleanPath)
          : new ZipDeflate(cleanPath, { level: 6 });
        zip.add(entry);
        entry.push(bytes, true);
      }
      return folder;
    },
    finish(): Blob {
      zip.end();
      if (streamError) throw streamError;
      return new Blob(chunks as BlobPart[], { type: 'application/zip' });
    },
  };
}
