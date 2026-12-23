import { createHash } from 'node:crypto';

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;
const MAX_BASE_CODE_POINTS = 88;

export type ExportNameInput = { componentId: string; preferredName: string };

export function assignStableExportFileNames(inputs: ExportNameInput[]): Map<string, string> {
  const result = new Map<string, string>();
  const used = new Set<string>();
  for (const input of [...inputs].sort((a, b) => a.componentId.localeCompare(b.componentId, 'en'))) {
    if (result.has(input.componentId)) throw new ExportFileNameError('component occurs more than once', 'export-filename-component-duplicate');
    const base = sanitizeBase(input.preferredName);
    let candidate = `${base}.png`;
    let collision = collisionKey(candidate);
    if (used.has(collision)) {
      const suffix = `~${createHash('sha256').update(`${input.componentId}\0${input.preferredName.normalize('NFC')}`).digest('hex').slice(0, 10)}`;
      candidate = `${truncateCodePoints(base, MAX_BASE_CODE_POINTS - Array.from(suffix).length)}${suffix}.png`;
      collision = collisionKey(candidate);
      let ordinal = 2;
      while (used.has(collision)) { candidate = `${truncateCodePoints(base, MAX_BASE_CODE_POINTS - suffix.length - String(ordinal).length - 1)}${suffix}-${ordinal}.png`; collision = collisionKey(candidate); ordinal += 1; }
    }
    used.add(collision); result.set(input.componentId, candidate);
  }
  return result;
}

export function validateExportFileName(value: string): string {
  if (value !== value.normalize('NFC') || !value.toLocaleLowerCase('en-US').endsWith('.png') || /[<>:"/\\|?*\u0000-\u001f]/u.test(value) || /[ .]\.png$/u.test(value) || WINDOWS_RESERVED.test(value) || Array.from(value).length > MAX_BASE_CODE_POINTS + 4) throw new ExportFileNameError('unsafe Windows export filename', 'export-filename-invalid');
  return value;
}

function sanitizeBase(value: string) {
  let base = String(value).normalize('NFC').replace(/\.png$/iu, '').replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').replace(/[ .]+$/gu, '').trim();
  base = truncateCodePoints(base || 'component', MAX_BASE_CODE_POINTS);
  if (WINDOWS_RESERVED.test(base)) base = `_${base}`;
  return base;
}
function truncateCodePoints(value: string, maximum: number) { return Array.from(value).slice(0, Math.max(1, maximum)).join(''); }
function collisionKey(value: string) { return value.normalize('NFC').toLocaleLowerCase('en-US'); }
export class ExportFileNameError extends Error { readonly code: string; constructor(message: string, code: string) { super(message); this.code = code; } }
