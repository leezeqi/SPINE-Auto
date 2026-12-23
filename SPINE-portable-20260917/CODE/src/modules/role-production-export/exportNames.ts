export class ExportMetadataError extends Error {
  constructor(readonly code: string, message: string, readonly candidateId?: string) { super(message); this.name = 'ExportMetadataError'; }
}

/** Only diagnostic codes leave this boundary; rejected values never enter error messages. */
export function safeExportText(value: unknown): string {
  if (typeof value !== 'string' || !value.length || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new ExportMetadataError('invalid-metadata', '所选素材的文字资料无效，请检查该素材。');
  }
  if (/(?:Bearer\s+[A-Za-z0-9._-]{8,}|\bsk-[A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9_]{20,}|\bAKIA[A-Z0-9]{16}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|authorization|password|credential|secret)["']?\s*[:=])/iu.test(value)) {
    throw new ExportMetadataError('sensitive-metadata', '所选素材含疑似凭据资料，已阻止导出；请清除敏感内容。');
  }
  if (/(?:^\/|[A-Za-z]:[\\/]|\\\\|file:\/\/|(?:^|[\s"'=])\/(?:Users|home|tmp|etc|var|mnt|opt|private)\/)/iu.test(value)) {
    throw new ExportMetadataError('absolute-path-metadata', '所选素材含内部绝对路径，已阻止导出；请使用项目内的相对资料。');
  }
  return value;
}

export function exportBaseName(value: unknown): string {
  const text = safeExportText(value);
  const base = text.replace(/\.png$/iu, '');
  validateBase(base);
  return base;
}

function validateBase(base: string): void {
  if (!base || base === '.' || base === '..' || /[<>:"/\\|?*]/u.test(base) || /[ .]$/u.test(base)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\.|$)/iu.test(base)
    || base.length + 4 > 255) {
    throw new ExportMetadataError('invalid-export-name', '文件名不符合 Windows 规则，请明确填写本次导出名。');
  }
}

/** Inputs are already in visible source order. Reserve every base before numbering duplicates. */
export function assignExportNames(inputs: readonly { candidateId: string; baseName: string }[]): Map<string, string> {
  const normalized = inputs.map(item => ({ candidateId: item.candidateId, base: exportBaseName(item.baseName) }));
  const reserved = new Set(normalized.map(item => item.base.toLocaleLowerCase('en-US')));
  const used = new Set<string>();
  const result = new Map<string, string>();
  for (const item of normalized) {
    if (result.has(item.candidateId)) throw new ExportMetadataError('duplicate-selection', '导出名单包含重复候选，请重新选择。');
    let name = item.base;
    if (used.has(name.toLocaleLowerCase('en-US'))) {
      let suffix = 1;
      do { name = `${item.base}_${suffix++}`; }
      while (used.has(name.toLocaleLowerCase('en-US')) || reserved.has(name.toLocaleLowerCase('en-US')));
    }
    try { validateBase(name); }
    catch (reason) {
      if (reason instanceof ExportMetadataError) throw new ExportMetadataError(reason.code, reason.message, item.candidateId);
      throw reason;
    }
    used.add(name.toLocaleLowerCase('en-US'));
    result.set(item.candidateId, `${name}.png`);
  }
  return result;
}
