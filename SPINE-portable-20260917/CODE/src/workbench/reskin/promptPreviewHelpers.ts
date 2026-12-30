import type { ReskinPromptPreviewItem, ReskinReferenceRole } from '../../modules/reskin/promptPreview';
import type { VlmPromptReviewVerdict } from '../../modules/reskin/promptReview';

export type PromptReviewImageMap = {
  /** Shared role -> Blob map across items in this box (e.g. character, weapon, design, pose, assembly-guide). */
  byRole?: Partial<Record<ReskinReferenceRole, Blob | null | undefined>>;
  /** Per-slotKey (`'sheet:0'`, `'weapon:0'`, etc.) role -> Blob overrides. */
  bySlotRole?: Readonly<Record<string, Partial<Record<ReskinReferenceRole, Blob | null | undefined>>>>;
  /** Optional previous output Blob per slotKey for redraw/find-flaws comparison. */
  previousOutputBySlot?: Readonly<Record<string, Blob | null | undefined>>;
  /**
   * `'immediate'` (default): auto-runs VLM review on initial load/image upload when no user modification input is entered.
   * `'on-note-or-manual'`: on redraw panels where a result already exists, never auto-runs; entering a modification switches the action button to "生成提示词".
   */
  autoTriggerMode?: 'immediate' | 'on-note-or-manual';
  /** True when user typed a modification requirement / note or attached an extra reference image. */
  hasRedrawIntent?: boolean;
  /** Opens API Settings so user can add/enable a VLM reasoning model. */
  onOpenSettings?: () => void;
};

export type VlmPromptActionGate = {
  /** Number of reviewable prompt items waiting for user-triggered VLM prompt generation. */
  pendingCount: number;
  /** Triggers VLM prompt generation for the pending items; once finished, the gate clears so the button returns to generate/regenerate. */
  generatePrompt: () => void;
};

export type PromptReviewTriggerAction = 'none' | 'auto' | 'button-gate';

/**
 * Pure decision function for whether VLM prompt review should:
 * - `'none'`: stay idle (already reviewed, disabled, no VLM configured, or redraw step with empty note),
 * - `'auto'`: run automatically (initial generation with no modification requirement entered), or
 * - `'button-gate'`: NEVER auto-trigger on blur/debounce; instead transform the primary Generate/Redraw button into "生成提示词".
 */
export function decidePromptReviewTrigger(input: {
  supportsVlmReview: boolean;
  autoReview: boolean;
  disabled: boolean;
  hasActiveVlmChoice: boolean;
  hasModificationInput: boolean;
  triggerMode: 'immediate' | 'on-note-or-manual';
  pendingTargetCount: number;
  isReviewing: boolean;
}): PromptReviewTriggerAction {
  if (
    !input.supportsVlmReview
    || !input.autoReview
    || input.disabled
    || !input.hasActiveVlmChoice
    || input.pendingTargetCount <= 0
  ) {
    return 'none';
  }
  if (input.hasModificationInput) {
    return input.isReviewing ? 'none' : 'button-gate';
  }
  if (input.triggerMode === 'immediate') {
    return 'auto';
  }
  return 'none';
}

export type SlotReviewState =
  | { status: 'reviewing'; basePrompt: string; ownerKey?: string; imageSig?: string; runToken?: number }
  | {
    status: 'done';
    basePrompt: string;
    ownerKey?: string;
    imageSig?: string;
    verdict: VlmPromptReviewVerdict;
    modelLabel: string;
  }
  | {
    status: 'error';
    basePrompt: string;
    ownerKey?: string;
    imageSig?: string;
    code: string;
    message: string;
  };

export const promptKeyOf = (item: Pick<ReskinPromptPreviewItem, 'id' | 'slotKey'>): string => item.slotKey ?? item.id;

const blobInstanceIds = new WeakMap<Blob, number>();
let nextBlobInstanceId = 1;

/** Assigns a unique monotonic runtime ID to each `Blob` object so switching images never collides in VLM review caches. */
export function blobObjectId(blob: Blob | null | undefined): number {
  if (!blob) return 0;
  let id = blobInstanceIds.get(blob);
  if (!id) {
    id = nextBlobInstanceId++;
    blobInstanceIds.set(blob, id);
  }
  return id;
}

export function matchesPromptInputScope(target: EventTarget | null, scope?: string): target is HTMLElement {
  if (!scope || !(target instanceof Element)) return false;
  const el = target.closest('[data-reskin-prompt-input]');
  if (!(el instanceof HTMLElement)) return false;
  const raw = el.getAttribute('data-reskin-prompt-input') ?? '';
  if (raw === '*' || raw === scope) return true;
  return raw.split(',').map((part) => part.trim()).includes(scope);
}

export const SYNTHETIC_CANVAS_ROLES = new Set<ReskinReferenceRole>([
  'reskin-parts-sheet',
  'reskin-weapon-canvas',
  'reskin-style-anchor',
]);

export function resolveEntryReviewBlobs(
  entry: ReskinPromptPreviewItem,
  reviewImages?: PromptReviewImageMap,
  allowFallbackCharacter = false,
): {
  attached: Array<{ label: string; blob: Blob }>;
  missingCoreRoles: ReskinReferenceRole[];
  hasPreviousAttempt: boolean;
} {
  if (!reviewImages) {
    return { attached: [], missingCoreRoles: entry.images.map((i) => i.role), hasPreviousAttempt: false };
  }
  const key = promptKeyOf(entry);
  const attached: Array<{ label: string; blob: Blob }> = [];
  const missingCoreRoles: ReskinReferenceRole[] = [];

  for (const img of entry.images) {
    const blob = reviewImages.bySlotRole?.[key]?.[img.role] ?? reviewImages.byRole?.[img.role] ?? null;
    if (blob) {
      attached.push({ label: `图${img.index}：${img.label} (${img.role})`, blob });
    } else if (!SYNTHETIC_CANVAS_ROLES.has(img.role)) {
      missingCoreRoles.push(img.role);
    }
  }

  if (allowFallbackCharacter && attached.length === 0) {
    const charBlob = reviewImages.byRole?.['reskin-target-character'] ?? reviewImages.byRole?.['reskin-design-sheet'] ?? null;
    if (charBlob) {
      attached.push({ label: '角色主参考图（用于提前预审特征）', blob: charBlob });
    }
    const wpnBlob = reviewImages.byRole?.['reskin-target-weapon'] ?? null;
    if (wpnBlob) {
      attached.push({ label: '武器参考图（用于提前预审器物）', blob: wpnBlob });
    }
  }

  const prevBlob = reviewImages.previousOutputBySlot?.[key] ?? null;
  let hasPreviousAttempt = false;
  if (prevBlob) {
    attached.push({ label: '上次生成结果图（供对比找茬修正）', blob: prevBlob });
    hasPreviousAttempt = true;
  }

  return { attached, missingCoreRoles, hasPreviousAttempt };
}

export function vlmErrorText(code: string, httpStatus?: number): string {
  if (code === 'VLM_NOT_CONFIGURED') return '尚未添加视觉推理模型（VLM）';
  if (code === 'VLM_CREDENTIAL_REQUIRED') return '视觉推理模型缺少 API Key';
  if (code === 'VLM_TIMEOUT') return '视觉审稿超时，已保留原提示词';
  if (code === 'VLM_UPSTREAM_HTTP_ERROR') return `视觉模型请求返回 HTTP ${httpStatus ?? '错误'}，已保留原提示词`;
  if (code === 'VLM_RESPONSE_NOT_JSON') return '视觉模型返回格式异常，已保留原提示词';
  if (code === 'VLM_NO_IMAGES' || code === 'VLM_IMAGE_ENCODE_FAILED') return '请先上传参考图后再执行视觉审稿';
  return `视觉审稿暂不可用（${code}），已保留原提示词`;
}

export function stripHexForBaselineCompare(prompt: string): string {
  return prompt.replace(/统一使用均匀纯色\s*#[0-9a-f]{6}\s*背景/giu, '统一使用均匀纯色 #HEX 背景').trim();
}

/**
 * Stable image signature across IndexedDB reloads and component remounts: uses attachment role label + byte size + MIME
 * (plus `File.name`/`lastModified` for disk uploads) instead of volatile JS object identity (`WeakMap<Blob>`).
 */
export function stableReviewImageSig(
  entry: ReskinPromptPreviewItem,
  imgs?: PromptReviewImageMap,
  owner = '',
): string {
  const resolved = resolveEntryReviewBlobs(entry, imgs, false);
  const blobSig = resolved.attached
    .map((a) => {
      const fileTag = typeof File !== 'undefined' && a.blob instanceof File
        ? `:${a.blob.name}:${a.blob.lastModified}`
        : '';
      return `${a.label}:${a.blob.size}:${a.blob.type}${fileTag}`;
    })
    .join('+');
  return `${owner}::${blobSig}`;
}

export function buildPromptReviewMemoryKey(
  entry: ReskinPromptPreviewItem,
  imgs: PromptReviewImageMap | undefined,
  vlmId: string | undefined,
  owner = '',
): string {
  const key = promptKeyOf(entry);
  const imgSig = stableReviewImageSig(entry, imgs, owner);
  return `${vlmId ?? ''}::${key}::${imgSig}::${stripHexForBaselineCompare(entry.finalPrompt)}`;
}

export type PromptReviewMemoryEntry =
  | {
    status: 'done';
    verdict: VlmPromptReviewVerdict;
    modelLabel: string;
    basePrompt: string;
    appliedText?: string;
    dismissed?: boolean;
  }
  | {
    status: 'skipped';
    basePrompt: string;
  }
  | {
    status: 'manual';
    basePrompt: string;
  };

const PROMPT_REVIEW_MEMORY_STORAGE_KEY = 'spine.reskin.promptReviewUiMemory.v1';
const MAX_PROMPT_REVIEW_MEMORY_ENTRIES = 100;
const promptReviewMemoryMap = new Map<string, PromptReviewMemoryEntry>();
let promptReviewMemoryHydrated = false;

function hydratePromptReviewMemory(): void {
  if (promptReviewMemoryHydrated) return;
  promptReviewMemoryHydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const raw = window.sessionStorage.getItem(PROMPT_REVIEW_MEMORY_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const pair of parsed) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [key, val] = pair;
      if (typeof key !== 'string' || !val || typeof val !== 'object') continue;
      const entry = val as Partial<PromptReviewMemoryEntry>;
      if (entry.status === 'done' && entry.verdict && typeof entry.basePrompt === 'string') {
        promptReviewMemoryMap.set(key, {
          status: 'done',
          verdict: entry.verdict,
          modelLabel: typeof entry.modelLabel === 'string' ? entry.modelLabel : '',
          basePrompt: entry.basePrompt,
          ...(typeof entry.appliedText === 'string' ? { appliedText: entry.appliedText } : {}),
          ...(entry.dismissed ? { dismissed: true } : {}),
        });
      } else if ((entry.status === 'skipped' || entry.status === 'manual') && typeof entry.basePrompt === 'string') {
        promptReviewMemoryMap.set(key, { status: entry.status, basePrompt: entry.basePrompt });
      }
    }
  } catch {
    // Ignore storage errors
  }
}

function persistPromptReviewMemory(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    const entries = [...promptReviewMemoryMap.entries()].slice(-MAX_PROMPT_REVIEW_MEMORY_ENTRIES);
    window.sessionStorage.setItem(PROMPT_REVIEW_MEMORY_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Ignore storage quota errors
  }
}

export function readPromptReviewMemory(sig: string): PromptReviewMemoryEntry | null {
  if (!sig) return null;
  hydratePromptReviewMemory();
  return promptReviewMemoryMap.get(sig) ?? null;
}

export function writePromptReviewMemory(sig: string, entry: PromptReviewMemoryEntry): void {
  if (!sig) return;
  hydratePromptReviewMemory();
  if (promptReviewMemoryMap.has(sig)) promptReviewMemoryMap.delete(sig);
  while (promptReviewMemoryMap.size >= MAX_PROMPT_REVIEW_MEMORY_ENTRIES) {
    const oldest = promptReviewMemoryMap.keys().next().value;
    if (oldest === undefined) break;
    promptReviewMemoryMap.delete(oldest);
  }
  promptReviewMemoryMap.set(sig, entry);
  persistPromptReviewMemory();
}

export function deletePromptReviewMemory(sig: string): void {
  if (!sig) return;
  hydratePromptReviewMemory();
  if (promptReviewMemoryMap.delete(sig)) {
    persistPromptReviewMemory();
  }
}

export function clearPromptReviewMemory(): void {
  promptReviewMemoryMap.clear();
  promptReviewMemoryHydrated = true;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try { window.sessionStorage.removeItem(PROMPT_REVIEW_MEMORY_STORAGE_KEY); } catch { /* ignore */ }
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.className = 'rs-file';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
