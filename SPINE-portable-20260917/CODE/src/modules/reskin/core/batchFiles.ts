// Pure batch archive path & deduplication helpers. No bare package imports.

export function sanitizeFileSegment(value: string, fallback = 'reskin'): string {
  const cleaned = value
    .replace(/[<>:"/\\|?*\x00-\x1f]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/gu, '');
  return (cleaned || fallback).slice(0, 80);
}

/** Merges multiple run file maps under deduplicated top-level folder names for a single batch ZIP. */
export function combineBatchZipFiles(entries: Array<{ folderName: string; files: Record<string, Uint8Array> }>): Record<string, Uint8Array> {
  const combined: Record<string, Uint8Array> = {};
  const usedFolders = new Set<string>();
  for (const entry of entries) {
    const base = sanitizeFileSegment(entry.folderName, 'reskin');
    let folder = base;
    let suffix = 2;
    while (usedFolders.has(folder.toLowerCase())) {
      folder = `${base}-${suffix}`;
      suffix += 1;
    }
    usedFolders.add(folder.toLowerCase());
    for (const [relativePath, bytes] of Object.entries(entry.files)) {
      combined[`${folder}/${relativePath}`] = bytes;
    }
  }
  return combined;
}
