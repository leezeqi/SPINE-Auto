import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  FileText,
  LoaderCircle,
  Maximize2,
  PencilLine,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
} from 'lucide-react';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import { applyVisualReviewToPrompt } from '../../modules/reskin/promptReview';
import {
  listVlmModelChoices,
  readPreferredVlmModelId,
  readVlmAutoReviewEnabled,
  requestVlmPromptReview,
  writePreferredVlmModelId,
  writeVlmAutoReviewEnabled,
  type VlmModelChoice,
} from '../../modules/reskin/vlmClient';
import type { VlmReviewLiveProgress } from './GeneratingFeedback';
import { VlmModelSourceSelect } from './ModelSourceSelect';
import { PromptItemDetail } from './PromptItemDetail';
import {
  buildPromptReviewMemoryKey,
  copyTextToClipboard,
  decidePromptReviewTrigger,
  deletePromptReviewMemory,
  matchesPromptInputScope,
  promptKeyOf,
  readPromptReviewMemory,
  resolveEntryReviewBlobs,
  stableReviewImageSig,
  stripHexForBaselineCompare,
  vlmErrorText,
  writePromptReviewMemory,
  type PromptReviewImageMap,
  type SlotReviewState,
  type VlmPromptActionGate,
} from './promptPreviewHelpers';

export {
  blobObjectId,
  matchesPromptInputScope,
  promptKeyOf,
  type PromptReviewImageMap,
  type VlmPromptActionGate,
} from './promptPreviewHelpers';

type Props = {
  /** Stable task/item identity (`runId`, `batchItemId`, or composer media scope) isolating VLM reviews & overrides across tasks. */
  ownerKey?: string;
  /** Primary prompt items (for pre-generation: the exact prompt(s) about to be sent). */
  items: readonly ReskinPromptPreviewItem[];
  /** Optional already-sent prompt item(s) for the current step/run, switchable via a secondary mode pill. */
  sentItems?: readonly ReskinPromptPreviewItem[];
  /** Optional user-edited (or VLM-optimized) prompt overrides keyed by `item.slotKey ?? item.id`. */
  overrides?: Readonly<Record<string, string>>;
  /** Called whenever a pre-generation prompt is updated (by VLM optimization or user edit) or reset (`next === null`). */
  onChangeOverride?: (slotKey: string, next: string | null) => void;
  /** Visual reference blobs enabling automatic VLM pre-generation prompt review & optimization. */
  reviewImages?: PromptReviewImageMap;
  /** Reports live VLM review progress (`null` when idle/finished) so parent stage canvases show progress and disable Generate buttons. */
  onReviewProgressChange?: (progress: VlmReviewLiveProgress | null) => void;
  /** Reports when user modification input is waiting for a manual click on "生成提示词" before generating/regenerating. */
  onPromptGateChange?: (gate: VlmPromptActionGate | null) => void;
  /** Disable editing while a request is actively submitting/generating. */
  disabled?: boolean;
  /** Box heading, e.g. `即将发送给生图模型的中文提示词（可编辑）`. */
  heading?: string;
  /** Label for the optional `sentItems` tab, e.g. `当前已发送`. */
  sentTabLabel?: string;
  /** Subtitle / badge text on the right of the header. */
  badge?: string;
  /** Shown when `items` is empty (e.g. before any part is selected in RepaintPanel). */
  emptyHint?: string;
  /** Defaults to `true` so pre-generation prompts are always visible before clicking generate. */
  defaultOpen?: boolean;
  /** Tighter vertical height for narrow side columns (Composer / RepaintPanel). */
  compact?: boolean;
  /** Data attribute identifier for E2E / DOM inspection. */
  scope?: string;
};

export function PromptPreviewBox({
  ownerKey,
  items,
  sentItems,
  overrides,
  onChangeOverride,
  reviewImages,
  onReviewProgressChange,
  onPromptGateChange,
  disabled = false,
  heading = '即将发送给生图模型的提示词（可编辑）',
  sentTabLabel = '当前已发送',
  badge,
  defaultOpen = false,
  compact = false,
  scope,
}: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [mode, setMode] = useState<'primary' | 'sent'>('primary');
  const [activeIdx, setActiveIdx] = useState(0);
  const [copied, setCopied] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const hasSent = Boolean(sentItems && sentItems.length > 0);
  const effectiveMode = mode === 'sent' && hasSent ? 'sent' : 'primary';
  const isEditable = effectiveMode === 'primary' && Boolean(onChangeOverride);
  const activeList = effectiveMode === 'sent' ? (sentItems ?? []) : items;
  const safeIndex = activeList.length > 0 ? Math.min(activeIdx, activeList.length - 1) : 0;
  const current = activeList[safeIndex] ?? null;

  // VLM Pre-Review configuration & per-slot review states
  const [vlmChoices, setVlmChoices] = useState<VlmModelChoice[]>([]);
  const [vlmLoaded, setVlmLoaded] = useState(false);
  const [autoReview, setAutoReview] = useState<boolean>(() => readVlmAutoReviewEnabled());
  const [preferredVlmId, setPreferredVlmId] = useState<string>(() => readPreferredVlmModelId());
  const [slotReviews, setSlotReviews] = useState<Record<string, SlotReviewState>>({});
  const [dismissedAiKeys, setDismissedAiKeys] = useState<Record<string, string>>({});
  const [liveProgress, setLiveProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [reviewEpoch, setReviewEpoch] = useState(0);

  // Refs prevent `slotReviews` state updates from re-triggering or self-aborting the auto-review `useEffect`!
  const effectiveOwnerKey = ownerKey ?? '';
  const ownerKeyRef = useRef(effectiveOwnerKey);
  ownerKeyRef.current = effectiveOwnerKey;
  const completedSigByKeyRef = useRef<Record<string, string>>({});
  const lastAutoAppliedRef = useRef<Record<string, { ownerKey: string; imageSig: string; baseSkeleton: string; appliedText: string }>>({});
  const manualEditedBaseRef = useRef<Record<string, string>>({});
  const dismissedAiRef = useRef<Record<string, string>>({});
  dismissedAiRef.current = dismissedAiKeys;
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;
  const onChangeOverrideRef = useRef(onChangeOverride);
  onChangeOverrideRef.current = onChangeOverride;
  const onProgressChangeRef = useRef(onReviewProgressChange);
  onProgressChangeRef.current = onReviewProgressChange;
  const onPromptGateChangeRef = useRef(onPromptGateChange);
  onPromptGateChangeRef.current = onPromptGateChange;
  const triggerGateRef = useRef<(() => void) | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const reviewImagesRef = useRef(reviewImages);
  reviewImagesRef.current = reviewImages;
  const activeVlmChoiceRef = useRef<VlmModelChoice | null>(null);
  const activeRunControllerRef = useRef<AbortController | null>(null);
  const activeRunTokenRef = useRef(0);
  const activeReviewDepKeyRef = useRef('');
  const inFlightSigByKeyRef = useRef<Record<string, string>>({});
  const dirtyScopedInputsRef = useRef<Set<HTMLElement>>(new Set());
  const [scopedInputDirty, setScopedInputDirty] = useState(false);

  // Immediately purge per-task VLM verdicts, auto-applied trackers, and in-flight reviews whenever `ownerKey` switches.
  const [syncedOwnerKey, setSyncedOwnerKey] = useState(effectiveOwnerKey);
  if (syncedOwnerKey !== effectiveOwnerKey) {
    setSyncedOwnerKey(effectiveOwnerKey);
    activeRunTokenRef.current += 1;
    activeRunControllerRef.current?.abort();
    activeRunControllerRef.current = null;
    inFlightSigByKeyRef.current = {};
    completedSigByKeyRef.current = {};
    lastAutoAppliedRef.current = {};
    manualEditedBaseRef.current = {};
    dirtyScopedInputsRef.current.clear();
    if (scopedInputDirty) setScopedInputDirty(false);
    if (Object.keys(slotReviews).length > 0) setSlotReviews({});
    if (Object.keys(dismissedAiKeys).length > 0) setDismissedAiKeys({});
    if (liveProgress !== null) setLiveProgress(null);
  }
  const composingInputRef = useRef(false);
  const blurSettleTimerRef = useRef<number | null>(null);
  const lastPointerDownRef = useRef<{ target: Node | null; at: number }>({ target: null, at: 0 });
  const [isEditingInput, setIsEditingInput] = useState<boolean>(
    () => typeof document !== 'undefined' && matchesPromptInputScope(document.activeElement, scope),
  );

  useEffect(() => {
    if (typeof document === 'undefined' || !scope) return undefined;
    const clearBlurTimer = () => {
      if (blurSettleTimerRef.current !== null) {
        window.clearTimeout(blurSettleTimerRef.current);
        blurSettleTimerRef.current = null;
      }
    };

    const syncScopedInputDirty = () => {
      let hasDirty = false;
      for (const el of dirtyScopedInputsRef.current) {
        if (!el.isConnected) {
          dirtyScopedInputsRef.current.delete(el);
          continue;
        }
        const val = 'value' in el ? String((el as HTMLInputElement | HTMLTextAreaElement).value) : '';
        if (val.trim().length > 0) {
          hasDirty = true;
        } else {
          dirtyScopedInputsRef.current.delete(el);
        }
      }
      setScopedInputDirty(hasDirty);
    };

    const onPointerDown = (event: PointerEvent) => {
      lastPointerDownRef.current = { target: event.target as Node | null, at: Date.now() };
    };

    const onInput = (event: Event) => {
      if (!matchesPromptInputScope(event.target, scope)) return;
      const el = event.target as HTMLInputElement | HTMLTextAreaElement;
      if (el.value.trim().length > 0) {
        dirtyScopedInputsRef.current.add(el);
      } else {
        dirtyScopedInputsRef.current.delete(el);
      }
      syncScopedInputDirty();
    };

    const onFocusIn = (event: FocusEvent) => {
      if (matchesPromptInputScope(event.target, scope)) {
        clearBlurTimer();
        setIsEditingInput(true);
      }
    };

    const onCompositionStart = (event: CompositionEvent) => {
      if (matchesPromptInputScope(event.target, scope)) {
        clearBlurTimer();
        composingInputRef.current = true;
        setIsEditingInput(true);
      }
    };

    const onCompositionEnd = (event: CompositionEvent) => {
      if (matchesPromptInputScope(event.target, scope)) {
        composingInputRef.current = false;
        const el = event.target as HTMLInputElement | HTMLTextAreaElement;
        if (el.value.trim().length > 0) {
          dirtyScopedInputsRef.current.add(el);
          syncScopedInputDirty();
        }
        if (!matchesPromptInputScope(document.activeElement, scope)) {
          setIsEditingInput(false);
        }
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey)
        && event.key === 'Enter'
        && !event.isComposing
        && event.keyCode !== 229
        && matchesPromptInputScope(event.target, scope)
      ) {
        if (triggerGateRef.current) {
          event.preventDefault();
          clearBlurTimer();
          composingInputRef.current = false;
          setIsEditingInput(false);
          triggerGateRef.current();
        }
      }
    };

    const onFocusOut = (event: FocusEvent) => {
      if (!matchesPromptInputScope(event.target, scope)) return;
      clearBlurTimer();
      const recentPointerTarget = Date.now() - lastPointerDownRef.current.at < 400
        ? lastPointerDownRef.current.target
        : null;
      const nextTarget = (event.relatedTarget as Node | null) ?? recentPointerTarget;
      if (matchesPromptInputScope(nextTarget, scope)) {
        return;
      }
      const clickingVlmControls = nextTarget instanceof Element && Boolean(nextTarget.closest('[data-reskin-vlm-controls]'));
      const delayMs = clickingVlmControls ? 260 : 0;
      blurSettleTimerRef.current = window.setTimeout(() => {
        blurSettleTimerRef.current = null;
        if (matchesPromptInputScope(document.activeElement, scope)) {
          return;
        }
        composingInputRef.current = false;
        setIsEditingInput(false);
      }, delayMs);
    };

    setIsEditingInput(matchesPromptInputScope(document.activeElement, scope));
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('compositionstart', onCompositionStart);
    document.addEventListener('compositionend', onCompositionEnd);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearBlurTimer();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('compositionstart', onCompositionStart);
      document.removeEventListener('compositionend', onCompositionEnd);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [scope]);

  useEffect(() => {
    onProgressChangeRef.current?.(liveProgress);
  }, [liveProgress]);

  useEffect(() => () => {
    activeRunControllerRef.current?.abort();
    onProgressChangeRef.current?.(null);
    onPromptGateChangeRef.current?.(null);
  }, []);

  const supportsVlmReview = Boolean(onChangeOverride && reviewImages);

  const refreshVlmChoices = useCallback((forceSync = false) => {
    if (!supportsVlmReview) return;
    void listVlmModelChoices({ forceSync }).then((choices) => {
      setVlmChoices(choices);
      setVlmLoaded(true);
    }).catch(() => {
      setVlmLoaded(true);
    });
  }, [supportsVlmReview]);

  useEffect(() => {
    if (!supportsVlmReview) return;
    refreshVlmChoices(false);
    // Only listen to explicit user edits in API Settings (never `spine:provider-credentials-changed` emitted by sync itself).
    const onSettingsChanged = () => {
      setSlotReviews((prev) => {
        let changed = false;
        const copy = { ...prev };
        for (const [k, v] of Object.entries(copy)) {
          if (v.status === 'error') {
            delete copy[k];
            delete completedSigByKeyRef.current[k];
            changed = true;
          }
        }
        return changed ? copy : prev;
      });
      setReviewEpoch((n) => n + 1);
      refreshVlmChoices(true);
    };
    const onVlmPrefsChanged = () => {
      setAutoReview(readVlmAutoReviewEnabled());
      setPreferredVlmId(readPreferredVlmModelId());
    };
    window.addEventListener('spine:api-settings-changed', onSettingsChanged);
    window.addEventListener('spine:vlm-prefs-changed', onVlmPrefsChanged);
    return () => {
      window.removeEventListener('spine:api-settings-changed', onSettingsChanged);
      window.removeEventListener('spine:vlm-prefs-changed', onVlmPrefsChanged);
    };
  }, [supportsVlmReview, refreshVlmChoices]);

  const activeVlmChoice = useMemo(() => {
    if (!vlmChoices.length) return null;
    if (preferredVlmId) {
      const found = vlmChoices.find((c) => c.id === preferredVlmId || c.remoteModelId === preferredVlmId);
      if (found) return found;
    }
    return vlmChoices.find((c) => c.activeForTools) ?? vlmChoices[0];
  }, [vlmChoices, preferredVlmId]);
  activeVlmChoiceRef.current = activeVlmChoice;

  const computeImageSig = useCallback((entry: ReskinPromptPreviewItem, imgs?: PromptReviewImageMap, owner = effectiveOwnerKey) => (
    stableReviewImageSig(entry, imgs, owner)
  ), [effectiveOwnerKey]);

  const computeEntrySig = useCallback((entry: ReskinPromptPreviewItem, imgs?: PromptReviewImageMap, vlmId?: string) => (
    buildPromptReviewMemoryKey(entry, imgs, vlmId, effectiveOwnerKey)
  ), [effectiveOwnerKey]);

  const freshReviewFor = useCallback((entry: ReskinPromptPreviewItem | null): SlotReviewState | undefined => {
    if (!entry) return undefined;
    const key = promptKeyOf(entry);
    const imgSig = computeImageSig(entry, reviewImages, effectiveOwnerKey);
    const st = slotReviews[key];
    if (st) {
      if ((st.ownerKey ?? '') === effectiveOwnerKey && (st.imageSig === undefined || st.imageSig === imgSig)) {
        if (st.status === 'reviewing') return st;
        if (stripHexForBaselineCompare(st.basePrompt) === stripHexForBaselineCompare(entry.finalPrompt)) {
          return st;
        }
      }
    }
    if (!activeVlmChoice || !reviewImages) return undefined;
    const mem = readPromptReviewMemory(computeEntrySig(entry, reviewImages, activeVlmChoice.id));
    if (mem?.status === 'done') {
      return {
        status: 'done',
        basePrompt: entry.finalPrompt,
        ownerKey: effectiveOwnerKey,
        imageSig: imgSig,
        verdict: mem.verdict,
        modelLabel: mem.modelLabel || activeVlmChoice.label,
      };
    }
    return undefined;
  }, [slotReviews, effectiveOwnerKey, reviewImages, activeVlmChoice, computeImageSig, computeEntrySig]);

  const aiOptimizedByKey = useMemo(() => {
    const out: Record<string, string> = {};
    for (const entry of items) {
      const key = promptKeyOf(entry);
      const st = freshReviewFor(entry);
      if (st?.status === 'done' && st.verdict.status === 'optimized') {
        out[key] = applyVisualReviewToPrompt(entry.finalPrompt, st.verdict, entry.backgroundColor);
      }
    }
    return out;
  }, [items, freshReviewFor]);

  // Hydrate per-slot tracking refs from persistent session memory on remount so auto-applied/manual edits stay synchronized.
  useEffect(() => {
    if (!activeVlmChoice || !reviewImages) return;
    const curOwner = ownerKeyRef.current;
    for (const entry of items) {
      const key = promptKeyOf(entry);
      const sig = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
      const mem = readPromptReviewMemory(sig);
      if (!mem) continue;
      completedSigByKeyRef.current[key] = sig;
      const baseSkeleton = stripHexForBaselineCompare(entry.finalPrompt);
      const imageSig = computeImageSig(entry, reviewImages, curOwner);
      if (mem.status === 'manual') {
        manualEditedBaseRef.current[key] = baseSkeleton;
      } else if (mem.status === 'done') {
        const curOv = overridesRef.current?.[key];
        const expectedAi = mem.verdict.status === 'optimized'
          ? applyVisualReviewToPrompt(entry.finalPrompt, mem.verdict, entry.backgroundColor)
          : undefined;
        if (curOv !== undefined && (curOv === mem.appliedText || (expectedAi && curOv === expectedAi))) {
          lastAutoAppliedRef.current[key] = { ownerKey: curOwner, imageSig, baseSkeleton, appliedText: curOv };
        }
      }
    }
  }, [items, activeVlmChoice, reviewImages, computeEntrySig, computeImageSig]);

  // Keep auto-applied overrides synchronized with exact background hex or clear stale auto-overrides when base prompt changes.
  useEffect(() => {
    if (!onChangeOverrideRef.current || !overridesRef.current) return;
    const curOwner = ownerKeyRef.current;
    for (const entry of items) {
      const key = promptKeyOf(entry);
      const curOverride = overridesRef.current[key];
      const autoMeta = lastAutoAppliedRef.current[key];
      if (!autoMeta || curOverride === undefined) continue;
      if (autoMeta.ownerKey !== curOwner) {
        delete lastAutoAppliedRef.current[key];
        continue;
      }
      if (curOverride !== autoMeta.appliedText) {
        delete lastAutoAppliedRef.current[key];
        continue;
      }
      const nowImgSig = computeImageSig(entry, reviewImagesRef.current, curOwner);
      const nowSkeleton = stripHexForBaselineCompare(entry.finalPrompt);
      if (nowSkeleton !== autoMeta.baseSkeleton || (autoMeta.imageSig && nowImgSig !== autoMeta.imageSig)) {
        delete lastAutoAppliedRef.current[key];
        onChangeOverrideRef.current(key, null);
        continue;
      }
      const latestAiText = aiOptimizedByKey[key];
      if (latestAiText && latestAiText !== curOverride) {
        lastAutoAppliedRef.current[key] = { ownerKey: curOwner, imageSig: nowImgSig, baseSkeleton: nowSkeleton, appliedText: latestAiText };
        onChangeOverrideRef.current(key, latestAiText);
      }
    }
  }, [items, aiOptimizedByKey, computeImageSig]);

  const skipActiveReview = useCallback(() => {
    activeRunTokenRef.current += 1;
    activeRunControllerRef.current?.abort();
    activeRunControllerRef.current = null;
    inFlightSigByKeyRef.current = {};
    const curImages = reviewImagesRef.current;
    const curChoice = activeVlmChoiceRef.current;
    for (const entry of itemsRef.current) {
      const key = promptKeyOf(entry);
      const sig = computeEntrySig(entry, curImages, curChoice?.id);
      completedSigByKeyRef.current[key] = sig;
      if (curChoice) {
        const existing = readPromptReviewMemory(sig);
        if (!existing) {
          writePromptReviewMemory(sig, { status: 'skipped', basePrompt: entry.finalPrompt });
        }
      }
    }
    setReviewEpoch((n) => n + 1);
    setSlotReviews((prev) => {
      let changed = false;
      const copy = { ...prev };
      for (const [k, v] of Object.entries(copy)) {
        if (v.status === 'reviewing') {
          delete copy[k];
          changed = true;
        }
      }
      return changed ? copy : prev;
    });
    setLiveProgress(null);
  }, [computeEntrySig]);

  const executeReviewBatch = useCallback(async (
    targets: readonly ReskinPromptPreviewItem[],
    options: {
      runToken: number;
      startedAt: number;
      bypassCache?: boolean;
      forceApplyResult?: boolean;
      allowFallbackCharacter?: boolean;
      signal: AbortSignal;
    },
  ) => {
    const curChoice = activeVlmChoiceRef.current;
    const curImages = reviewImagesRef.current;
    const batchOwner = ownerKeyRef.current;
    if (!curChoice || !curImages || !targets.length) return;
    const totalCount = targets.length;
    try {
      for (let idx = 0; idx < targets.length; idx += 1) {
        if (options.signal.aborted || activeRunTokenRef.current !== options.runToken || ownerKeyRef.current !== batchOwner) return;
        const entry = targets[idx];
        const key = promptKeyOf(entry);
        const imageSig = computeImageSig(entry, curImages, batchOwner);
        const entrySig = computeEntrySig(entry, curImages, curChoice.id);
        const resolved = resolveEntryReviewBlobs(entry, curImages, options.allowFallbackCharacter);

        if (!options.allowFallbackCharacter && resolved.missingCoreRoles.length > 0) {
          continue;
        }
        if (!resolved.attached.length) {
          if (options.bypassCache && ownerKeyRef.current === batchOwner) {
            setSlotReviews((prev) => ({
              ...prev,
              [key]: { status: 'error', basePrompt: entry.finalPrompt, ownerKey: batchOwner, imageSig, code: 'VLM_NO_IMAGES', message: '请先上传角色图后再执行视觉审稿' },
            }));
          }
          continue;
        }

        setLiveProgress({
          active: true,
          startedAt: options.startedAt,
          doneCount: idx,
          totalCount,
          currentTabLabel: entry.tabLabel || entry.title,
          modelLabel: curChoice.label,
          skip: skipActiveReview,
        });

        const baseSkeleton = stripHexForBaselineCompare(entry.finalPrompt);
        setSlotReviews((prev) => ({
          ...prev,
          [key]: { status: 'reviewing', basePrompt: entry.finalPrompt, ownerKey: batchOwner, imageSig, runToken: options.runToken },
        }));

        const res = await requestVlmPromptReview({
          modelId: curChoice.id,
          slotKey: key,
          images: resolved.attached,
          context: {
            outputKind: entry.outputKind,
            outputKindLabel: entry.outputKindLabel,
            title: entry.title,
            imageRoles: entry.images,
            hasPreviousAttempt: resolved.hasPreviousAttempt,
            regions: entry.regions,
            backgroundColor: entry.backgroundColor,
            userInstruction: entry.userInstruction,
            originalPrompt: entry.finalPrompt,
          },
          bypassCache: options.bypassCache,
          signal: options.signal,
        });

        if (options.signal.aborted || activeRunTokenRef.current !== options.runToken || ownerKeyRef.current !== batchOwner) return;
        completedSigByKeyRef.current[key] = entrySig;
        setReviewEpoch((n) => n + 1);

        if (!res.ok) {
          if (res.code === 'VLM_ABORTED') return;
          setSlotReviews((prev) => ({
            ...prev,
            [key]: {
              status: 'error',
              basePrompt: entry.finalPrompt,
              ownerKey: batchOwner,
              imageSig,
              code: res.code,
              message: vlmErrorText(res.code, res.httpStatus),
            },
          }));
          continue;
        }

        const resolvedModelLabel = res.modelLabel || curChoice.label;
        setSlotReviews((prev) => ({
          ...prev,
          [key]: {
            status: 'done',
            basePrompt: entry.finalPrompt,
            ownerKey: batchOwner,
            imageSig,
            verdict: res.verdict,
            modelLabel: resolvedModelLabel,
          },
        }));

        let appliedText: string | undefined;
        let dismissed = false;
        if (res.verdict.status === 'optimized' && onChangeOverrideRef.current && ownerKeyRef.current === batchOwner) {
          const optimizedText = applyVisualReviewToPrompt(entry.finalPrompt, res.verdict, entry.backgroundColor);
          if (optimizedText !== entry.finalPrompt) {
            const currentOverride = overridesRef.current?.[key];
            const autoOwned = lastAutoAppliedRef.current[key]?.ownerKey === batchOwner
              && lastAutoAppliedRef.current[key]?.appliedText === currentOverride;
            const forceApply = Boolean(options.bypassCache || options.forceApplyResult);
            const userDismissedThisBase = !forceApply && dismissedAiRef.current[key] === baseSkeleton;
            dismissed = userDismissedThisBase;
            if (!userDismissedThisBase && (currentOverride === undefined || autoOwned || forceApply)) {
              if (forceApply) {
                setDismissedAiKeys((prev) => {
                  if (!(key in prev)) return prev;
                  const copy = { ...prev };
                  delete copy[key];
                  return copy;
                });
                delete manualEditedBaseRef.current[key];
              }
              appliedText = optimizedText;
              lastAutoAppliedRef.current[key] = { ownerKey: batchOwner, imageSig, baseSkeleton, appliedText: optimizedText };
              onChangeOverrideRef.current(key, optimizedText);
            }
          }
        } else if (res.verdict.status === 'pass' && onChangeOverrideRef.current && ownerKeyRef.current === batchOwner) {
          const currentOverride = overridesRef.current?.[key];
          if (
            currentOverride !== undefined
            && (
              options.forceApplyResult
              || (
                lastAutoAppliedRef.current[key]?.ownerKey === batchOwner
                && lastAutoAppliedRef.current[key]?.appliedText === currentOverride
              )
            )
          ) {
            delete lastAutoAppliedRef.current[key];
            delete manualEditedBaseRef.current[key];
            onChangeOverrideRef.current(key, null);
          }
        }
        writePromptReviewMemory(entrySig, {
          status: 'done',
          verdict: res.verdict,
          modelLabel: resolvedModelLabel,
          basePrompt: entry.finalPrompt,
          ...(appliedText ? { appliedText } : {}),
          ...(dismissed ? { dismissed: true } : {}),
        });
      }
    } finally {
      if (activeRunTokenRef.current === options.runToken) {
        inFlightSigByKeyRef.current = {};
        setLiveProgress(null);
      }
      if (options.signal.aborted) {
        setSlotReviews((prev) => {
          let changed = false;
          const copy = { ...prev };
          for (const [k, v] of Object.entries(copy)) {
            if (v.status === 'reviewing' && (v.runToken === undefined || v.runToken === options.runToken)) {
              delete copy[k];
              changed = true;
            }
          }
          return changed ? copy : prev;
        });
      }
    }
  }, [computeImageSig, computeEntrySig, skipActiveReview]);

  // Determine whether VLM prompt review should run automatically (initial generation with no modification note)
  // or gate the parent's primary Generate/Redraw button behind "生成提示词" (whenever user entered a modification requirement).
  const triggerMode = reviewImages?.autoTriggerMode ?? 'immediate';
  const hasModificationInput = Boolean(reviewImages?.hasRedrawIntent) || scopedInputDirty;
  const isReviewing = effectiveMode === 'primary' && Boolean(liveProgress);

  const pendingReviewTargets = useMemo(() => {
    if (!supportsVlmReview || !autoReview || disabled || !activeVlmChoice || !reviewImages || !items.length) {
      return [] as ReskinPromptPreviewItem[];
    }
    return items.filter((entry) => {
      const key = promptKeyOf(entry);
      const resolved = resolveEntryReviewBlobs(entry, reviewImages, false);
      if (resolved.missingCoreRoles.length > 0 || resolved.attached.length === 0) return false;
      const sig = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
      if (completedSigByKeyRef.current[key] === sig) return false;
      if (readPromptReviewMemory(sig) !== null) return false;
      const ov = overrides?.[key];
      const baseSkeleton = stripHexForBaselineCompare(entry.finalPrompt);
      const isStaleAutoOverride = lastAutoAppliedRef.current[key]?.ownerKey === effectiveOwnerKey
        && lastAutoAppliedRef.current[key]?.appliedText === ov;
      const hasFreshManualEdit = ov !== undefined
        && ov !== entry.finalPrompt
        && ov !== aiOptimizedByKey[key]
        && !isStaleAutoOverride
        && manualEditedBaseRef.current[key] === baseSkeleton;
      if (hasFreshManualEdit) return false;
      return true;
    });
  }, [
    supportsVlmReview,
    autoReview,
    disabled,
    activeVlmChoice,
    reviewImages,
    items,
    overrides,
    aiOptimizedByKey,
    effectiveOwnerKey,
    computeEntrySig,
    reviewEpoch,
  ]);

  const triggerAction = decidePromptReviewTrigger({
    supportsVlmReview,
    autoReview,
    disabled,
    hasActiveVlmChoice: Boolean(activeVlmChoice),
    hasModificationInput,
    triggerMode,
    pendingTargetCount: pendingReviewTargets.length,
    isReviewing,
  });

  const shouldAutoTrigger = triggerAction === 'auto';
  const isPromptGateActive = effectiveMode === 'primary' && triggerAction === 'button-gate';

  const currentItemsSigKey = useMemo(() => {
    if (!supportsVlmReview || !reviewImages || !activeVlmChoice || !items.length) return '';
    return items.map((entry) => {
      const resolved = resolveEntryReviewBlobs(entry, reviewImages, false);
      if (resolved.missingCoreRoles.length > 0 || resolved.attached.length === 0) {
        return `${promptKeyOf(entry)}::pending`;
      }
      return computeEntrySig(entry, reviewImages, activeVlmChoice.id);
    }).join('||');
  }, [supportsVlmReview, items, reviewImages, activeVlmChoice, computeEntrySig]);

  const autoReviewDepKey = shouldAutoTrigger ? currentItemsSigKey : '';

  // Abort any in-flight VLM run whose prompt/image signature became stale (e.g. user edited the modification note mid-review).
  useEffect(() => {
    const inFlightEntries = Object.entries(inFlightSigByKeyRef.current);
    if (!inFlightEntries.length || !activeRunControllerRef.current) return;
    const curChoice = activeVlmChoiceRef.current;
    const curImages = reviewImagesRef.current;
    if (!curChoice || !curImages) return;
    const byKey = new Map(itemsRef.current.map((entry) => [promptKeyOf(entry), entry]));
    const stale = inFlightEntries.some(([key, expectedSig]) => {
      const entry = byKey.get(key);
      if (!entry) return true;
      return computeEntrySig(entry, curImages, curChoice.id) !== expectedSig;
    });
    if (stale) {
      activeRunTokenRef.current += 1;
      activeRunControllerRef.current.abort();
      activeRunControllerRef.current = null;
      inFlightSigByKeyRef.current = {};
      setLiveProgress(null);
    }
  }, [currentItemsSigKey, computeEntrySig]);

  // Auto-review ONLY runs for initial generation without modification input (`triggerAction === 'auto'`).
  // Whenever a modification requirement is entered, blur NEVER auto-triggers VLM — the user clicks "生成提示词" instead.
  useEffect(() => {
    const curChoice = activeVlmChoiceRef.current;
    const curImages = reviewImagesRef.current;
    const curItems = itemsRef.current;
    const currentlyFocusedInDom = typeof document !== 'undefined' && matchesPromptInputScope(document.activeElement, scope);
    if (isEditingInput || currentlyFocusedInDom || composingInputRef.current) {
      if (
        activeRunControllerRef.current
        && activeReviewDepKeyRef.current
        && activeReviewDepKeyRef.current !== autoReviewDepKey
      ) {
        activeRunTokenRef.current += 1;
        activeRunControllerRef.current.abort();
        activeRunControllerRef.current = null;
        inFlightSigByKeyRef.current = {};
        setLiveProgress(null);
      }
      return undefined;
    }
    if (!autoReviewDepKey || !shouldAutoTrigger || !curChoice || !curImages) return undefined;
    const targets = curItems.filter((entry) => {
      const key = promptKeyOf(entry);
      const resolved = resolveEntryReviewBlobs(entry, curImages, false);
      if (resolved.missingCoreRoles.length > 0 || resolved.attached.length === 0) return false;
      const sig = computeEntrySig(entry, curImages, curChoice.id);
      return completedSigByKeyRef.current[key] !== sig
        && inFlightSigByKeyRef.current[key] !== sig
        && readPromptReviewMemory(sig) === null;
    });
    if (!targets.length) return undefined;

    const hadPriorCompletion = targets.some((entry) => Boolean(completedSigByKeyRef.current[promptKeyOf(entry)]));
    const debounceMs = hadPriorCompletion ? 320 : 40;

    activeRunControllerRef.current?.abort();
    const controller = new AbortController();
    activeRunControllerRef.current = controller;
    activeReviewDepKeyRef.current = autoReviewDepKey;
    const runToken = ++activeRunTokenRef.current;

    const timer = window.setTimeout(() => {
      if (controller.signal.aborted || activeRunTokenRef.current !== runToken) return;
      for (const entry of targets) {
        inFlightSigByKeyRef.current[promptKeyOf(entry)] = computeEntrySig(entry, curImages, curChoice.id);
      }
      const startedAt = Date.now();
      setLiveProgress({
        active: true,
        startedAt,
        doneCount: 0,
        totalCount: targets.length,
        currentTabLabel: targets[0].tabLabel || targets[0].title,
        modelLabel: curChoice.label,
        skip: skipActiveReview,
      });
      void executeReviewBatch(targets, {
        runToken,
        startedAt,
        signal: controller.signal,
      });
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (activeRunTokenRef.current === runToken) {
        inFlightSigByKeyRef.current = {};
        setLiveProgress(null);
      }
    };
  }, [autoReviewDepKey, shouldAutoTrigger, isEditingInput, scope, computeEntrySig, executeReviewBatch, skipActiveReview]);

  const handleGeneratePromptFromGate = useCallback(() => {
    const curChoice = activeVlmChoiceRef.current;
    const curImages = reviewImagesRef.current;
    const curItems = itemsRef.current;
    if (!curChoice || !curImages || !curItems.length) return;
    if (blurSettleTimerRef.current !== null) {
      window.clearTimeout(blurSettleTimerRef.current);
      blurSettleTimerRef.current = null;
    }
    composingInputRef.current = false;
    setIsEditingInput(false);
    const targets = curItems.filter((entry) => {
      const key = promptKeyOf(entry);
      const resolved = resolveEntryReviewBlobs(entry, curImages, false);
      if (resolved.missingCoreRoles.length > 0 || resolved.attached.length === 0) return false;
      const sig = computeEntrySig(entry, curImages, curChoice.id);
      return completedSigByKeyRef.current[key] !== sig && readPromptReviewMemory(sig) === null;
    });
    if (!targets.length) return;
    activeRunControllerRef.current?.abort();
    const controller = new AbortController();
    activeRunControllerRef.current = controller;
    activeReviewDepKeyRef.current = '';
    const runToken = ++activeRunTokenRef.current;
    const startedAt = Date.now();
    const nextInFlight: Record<string, string> = {};
    for (const entry of targets) {
      nextInFlight[promptKeyOf(entry)] = computeEntrySig(entry, curImages, curChoice.id);
    }
    inFlightSigByKeyRef.current = nextInFlight;
    setLiveProgress({
      active: true,
      startedAt,
      doneCount: 0,
      totalCount: targets.length,
      currentTabLabel: targets[0].tabLabel || targets[0].title,
      modelLabel: curChoice.label,
      skip: skipActiveReview,
    });
    void executeReviewBatch(targets, {
      runToken,
      startedAt,
      bypassCache: false,
      forceApplyResult: true,
      allowFallbackCharacter: false,
      signal: controller.signal,
    });
  }, [computeEntrySig, executeReviewBatch, skipActiveReview]);

  triggerGateRef.current = isPromptGateActive ? handleGeneratePromptFromGate : null;

  useEffect(() => {
    if (isPromptGateActive) {
      onPromptGateChangeRef.current?.({
        pendingCount: pendingReviewTargets.length,
        generatePrompt: handleGeneratePromptFromGate,
      });
    } else {
      onPromptGateChangeRef.current?.(null);
    }
  }, [isPromptGateActive, pendingReviewTargets.length, handleGeneratePromptFromGate]);

  const handleManualReview = (targetAll = false) => {
    if (!activeVlmChoice || !items.length) return;
    if (blurSettleTimerRef.current !== null) {
      window.clearTimeout(blurSettleTimerRef.current);
      blurSettleTimerRef.current = null;
    }
    composingInputRef.current = false;
    setIsEditingInput(false);
    activeRunControllerRef.current?.abort();
    const controller = new AbortController();
    activeRunControllerRef.current = controller;
    activeReviewDepKeyRef.current = '';
    const runToken = ++activeRunTokenRef.current;
    const startedAt = Date.now();
    const targets = targetAll || items.length === 1 ? items : (current ? [current] : items);
    const nextInFlight: Record<string, string> = {};
    for (const entry of targets) {
      nextInFlight[promptKeyOf(entry)] = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
    }
    inFlightSigByKeyRef.current = nextInFlight;
    setLiveProgress({
      active: true,
      startedAt,
      doneCount: 0,
      totalCount: targets.length,
      currentTabLabel: targets[0].tabLabel || targets[0].title,
      modelLabel: activeVlmChoice.label,
      skip: skipActiveReview,
    });
    void executeReviewBatch(targets, {
      runToken,
      startedAt,
      bypassCache: true,
      forceApplyResult: true,
      allowFallbackCharacter: true,
      signal: controller.signal,
    });
  };

  const handleToggleAutoReview = (checked: boolean) => {
    setAutoReview(checked);
    writeVlmAutoReviewEnabled(checked);
    if (!checked && liveProgress) {
      skipActiveReview();
    }
  };

  const handleSelectVlmModel = (nextModelId: string) => {
    setPreferredVlmId(nextModelId);
    writePreferredVlmModelId(nextModelId);
    completedSigByKeyRef.current = {};
    setReviewEpoch((n) => n + 1);
    setSlotReviews({});
  };

  const handleAdoptOriginalForSlot = (entry: ReskinPromptPreviewItem) => {
    const key = promptKeyOf(entry);
    delete lastAutoAppliedRef.current[key];
    delete manualEditedBaseRef.current[key];
    setDismissedAiKeys((prev) => ({ ...prev, [key]: stripHexForBaselineCompare(entry.finalPrompt) }));
    if (activeVlmChoice && reviewImages) {
      const sig = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
      const mem = readPromptReviewMemory(sig);
      if (mem?.status === 'done') {
        writePromptReviewMemory(sig, { ...mem, appliedText: undefined, dismissed: true });
      }
    }
    onChangeOverride?.(key, null);
  };

  const handleApplyAiForSlot = (entry: ReskinPromptPreviewItem) => {
    const key = promptKeyOf(entry);
    const aiText = aiOptimizedByKey[key];
    if (!aiText) return;
    const baseSkeleton = stripHexForBaselineCompare(entry.finalPrompt);
    const imageSig = computeImageSig(entry, reviewImages, effectiveOwnerKey);
    delete manualEditedBaseRef.current[key];
    setDismissedAiKeys((prev) => {
      if (!(key in prev)) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    lastAutoAppliedRef.current[key] = { ownerKey: effectiveOwnerKey, imageSig, baseSkeleton, appliedText: aiText };
    if (activeVlmChoice && reviewImages) {
      const sig = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
      const mem = readPromptReviewMemory(sig);
      if (mem?.status === 'done') {
        writePromptReviewMemory(sig, { ...mem, appliedText: aiText, dismissed: false });
      }
    }
    onChangeOverride?.(key, aiText);
  };

  const handleEditPromptSlot = (entry: ReskinPromptPreviewItem, next: string | null) => {
    const key = promptKeyOf(entry);
    const sig = activeVlmChoice && reviewImages ? computeEntrySig(entry, reviewImages, activeVlmChoice.id) : '';
    if (next !== null && next !== entry.finalPrompt) {
      manualEditedBaseRef.current[key] = stripHexForBaselineCompare(entry.finalPrompt);
      if (sig && next !== aiOptimizedByKey[key]) {
        const mem = readPromptReviewMemory(sig);
        if (mem?.status !== 'done') {
          writePromptReviewMemory(sig, { status: 'manual', basePrompt: entry.finalPrompt });
        }
      }
    } else {
      delete manualEditedBaseRef.current[key];
      if (sig) {
        const mem = readPromptReviewMemory(sig);
        if (mem?.status === 'manual') deletePromptReviewMemory(sig);
      }
    }
    onChangeOverride?.(key, next);
  };

  const textOf = (entry: ReskinPromptPreviewItem) => {
    if (effectiveMode !== 'primary' || !overrides) return entry.finalPrompt;
    const key = promptKeyOf(entry);
    return overrides[key] !== undefined ? overrides[key] : entry.finalPrompt;
  };

  const manualEditedCount = effectiveMode === 'primary' && overrides
    ? items.filter((entry) => {
      const key = promptKeyOf(entry);
      return overrides[key] !== undefined && overrides[key] !== entry.finalPrompt && overrides[key] !== aiOptimizedByKey[key];
    }).length
    : 0;

  const aiOptimizedCount = effectiveMode === 'primary' && overrides
    ? items.filter((entry) => {
      const key = promptKeyOf(entry);
      return Boolean(aiOptimizedByKey[key] && overrides[key] === aiOptimizedByKey[key]);
    }).length
    : 0;

  useEffect(() => {
    setActiveIdx(0);
  }, [effectiveMode, activeList.length]);

  const currentEffectiveText = current ? textOf(current) : '';
  useEffect(() => {
    setCopied(false);
  }, [currentEffectiveText]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (dialogOpen) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [dialogOpen]);

  const hasUnreviewedTargets = pendingReviewTargets.length > 0;

  if (!items.length && !hasSent) {
    return null;
  }

  const countText = badge ?? (activeList.length > 1 ? `共 ${activeList.length} 次请求` : '1 次请求');

  const handleCopyAll = async () => {
    if (!activeList.length) return;
    const combined = activeList
      .map((entry, i) => `【${i + 1}/${activeList.length} · ${entry.title}】\n${textOf(entry)}`)
      .join('\n\n');
    if (await copyTextToClipboard(combined)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleResetAll = () => {
    if (!onChangeOverride) return;
    const nextDismissed: Record<string, string> = { ...dismissedAiKeys };
    for (const entry of items) {
      const key = promptKeyOf(entry);
      delete lastAutoAppliedRef.current[key];
      delete manualEditedBaseRef.current[key];
      if (aiOptimizedByKey[key]) {
        nextDismissed[key] = stripHexForBaselineCompare(entry.finalPrompt);
      }
      if (activeVlmChoice && reviewImages) {
        const sig = computeEntrySig(entry, reviewImages, activeVlmChoice.id);
        const mem = readPromptReviewMemory(sig);
        if (mem?.status === 'done') {
          writePromptReviewMemory(sig, { ...mem, appliedText: undefined, dismissed: true });
        } else if (mem?.status === 'manual') {
          deletePromptReviewMemory(sig);
        }
      }
      onChangeOverride(key, null);
    }
    setDismissedAiKeys(nextDismissed);
  };

  const waitingForInputFinish = isEditingInput && hasUnreviewedTargets && !isReviewing && !isPromptGateActive;
  const aiPassedCount = effectiveMode === 'primary'
    ? items.filter((entry) => {
      const key = promptKeyOf(entry);
      const st = freshReviewFor(entry);
      return Boolean(
        st?.status === 'done'
        && st.verdict.status === 'pass'
        && !(overrides?.[key] !== undefined && overrides[key] !== entry.finalPrompt),
      );
    }).length
    : 0;
  const aiErrorCount = effectiveMode === 'primary'
    ? items.filter((entry) => freshReviewFor(entry)?.status === 'error').length
    : 0;

  const currentKey = current ? promptKeyOf(current) : '';
  const currentReview = freshReviewFor(current);
  const currentResolved = current && isEditable ? resolveEntryReviewBlobs(current, reviewImages, false) : null;
  const currentWaitingEarlierStep = Boolean(
    currentResolved && currentResolved.missingCoreRoles.length > 0 && (
      reviewImages?.byRole?.['reskin-target-character']
      || reviewImages?.byRole?.['reskin-design-sheet']
      || reviewImages?.byRole?.['reskin-target-companion']
    ),
  );

  const renderVlmToolbar = () => {
    if (!isEditable || !supportsVlmReview || !vlmLoaded) return null;
    if (!activeVlmChoice) {
      return (
        <div className="rs-vlm-bar is-unconfigured" data-reskin-vlm-bar="unconfigured">
          <span className="rs-vlm-bar-lead">
            <Eye size={13} aria-hidden="true" />
            <span>可开启<strong>视觉 AI 自动审稿</strong>：生图前看图排查冲突并自动优化提示词</span>
          </span>
          {reviewImages?.onOpenSettings && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-ai"
              onClick={reviewImages.onOpenSettings}
            >
              <Settings2 size={11} aria-hidden="true" />去接口设置添加 VLM
            </button>
          )}
        </div>
      );
    }

    return (
      <div className="rs-vlm-bar" data-reskin-vlm-bar={isReviewing ? 'reviewing' : isPromptGateActive ? 'pending-generate' : waitingForInputFinish ? 'typing' : 'ready'}>
        <div className="rs-vlm-bar-lead">
          {isReviewing && liveProgress ? (
            <>
              <LoaderCircle size={13} className="rs-spin rs-vlm-accent" aria-hidden="true" />
              <span>
                视觉 AI 正在看图生成并优化提示词
                {liveProgress.totalCount > 1
                  ? `（第 ${Math.min(liveProgress.totalCount, liveProgress.doneCount + 1)}/${liveProgress.totalCount} 条 · ${liveProgress.currentTabLabel}）`
                  : ''}
                ，完成后即可重新生成…
              </span>
            </>
          ) : isPromptGateActive ? (
            <>
              <Sparkles size={13} className="rs-vlm-accent" aria-hidden="true" />
              <span>已输入修改要求 · 请先点击「生成提示词」（或按 Ctrl+Enter），生成后即可重新生成</span>
            </>
          ) : waitingForInputFinish ? (
            <>
              <PencilLine size={13} className="rs-vlm-accent" aria-hidden="true" />
              <span>正在输入说明 · 输入修改要求后请点击「生成提示词」由视觉 AI 优化提示词</span>
            </>
          ) : currentWaitingEarlierStep && !currentReview ? (
            <>
              <Sparkles size={13} className="rs-vlm-accent" aria-hidden="true" />
              <span>此步骤依赖前序生图结果（分步推进时会自动看真图审稿，也可先按角色图预审）</span>
            </>
          ) : triggerMode === 'on-note-or-manual' && !hasModificationInput && !currentReview ? (
            <>
              <Sparkles size={13} className="rs-vlm-accent" aria-hidden="true" />
              <span>输入修改要求后，原生成按钮会先变为「生成提示词」；也可直接点右侧让 AI 看图找茬优化</span>
            </>
          ) : (
            <>
              <Sparkles size={13} className="rs-vlm-accent" aria-hidden="true" />
              <span>生图前视觉 AI 审核：没问题保持原词，发现冲突先优化再供你二次编辑</span>
            </>
          )}
        </div>

        <div className="rs-vlm-bar-controls" data-reskin-vlm-controls>
          <VlmModelSourceSelect
            choices={vlmChoices}
            selectedId={activeVlmChoice.id}
            ariaLabel="选择视觉审稿模型"
            className="rs-vlm-select"
            disabled={disabled || isReviewing}
            showSingleTag
            onSelect={handleSelectVlmModel}
          />
          <label className="rs-vlm-auto-toggle" title="开启后，初始生图会自动视觉审稿；输入修改要求后，生图按钮会先切换为「生成提示词」，点击后再重新生成">
            <input
              type="checkbox"
              checked={autoReview}
              disabled={disabled}
              onChange={(e) => handleToggleAutoReview(e.target.checked)}
            />
            <span>自动审稿</span>
          </label>
          {isReviewing ? (
            <button
              type="button"
              className="rs-prompt-mini-btn is-reset"
              onClick={skipActiveReview}
              title="跳过本次视觉审稿，立即解锁生图按钮并使用当前提示词"
            >
              跳过审稿
            </button>
          ) : (
            <button
              type="button"
              className="rs-prompt-mini-btn is-ai"
              disabled={disabled}
              title={items.length > 1 ? '让视觉 AI 重新看图审核当前提示词' : '让视觉 AI 看图审核并优化提示词'}
              onClick={() => handleManualReview(false)}
            >
              <RefreshCw size={11} aria-hidden="true" />
              {currentReview ? '重新审稿' : '视觉审稿'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      className="rs-prompt-box"
      data-reskin-prompt-preview={scope}
      data-open={open || undefined}
      data-compact={compact || undefined}
      data-edited={(manualEditedCount + aiOptimizedCount) > 0 || undefined}
      aria-label={heading}
    >
      <header className="rs-prompt-head">
        <button
          type="button"
          className="rs-prompt-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {isEditable ? <Sparkles size={13} aria-hidden="true" className="rs-prompt-icon" /> : <FileText size={13} aria-hidden="true" className="rs-prompt-icon" />}
          <strong className="rs-prompt-heading">{effectiveMode === 'sent' ? `${sentTabLabel}提示词` : isEditable ? '提示词与视觉审稿' : heading}</strong>
          <span className="rs-prompt-count">{countText}</span>
          {isReviewing && <span className="rs-prompt-ai-pill"><LoaderCircle size={10} className="rs-spin" aria-hidden="true" />生成提示词中</span>}
          {!isReviewing && isPromptGateActive && <span className="rs-prompt-pending-pill"><Sparkles size={10} aria-hidden="true" />待生成提示词</span>}
          {!isReviewing && !isPromptGateActive && aiOptimizedCount > 0 && <span className="rs-prompt-ai-pill"><Sparkles size={10} aria-hidden="true" />AI 优化 {aiOptimizedCount}</span>}
          {!isReviewing && !isPromptGateActive && aiOptimizedCount === 0 && aiPassedCount > 0 && <span className="rs-prompt-pass-pill"><Check size={10} aria-hidden="true" />提示词已就绪</span>}
          {!isReviewing && !isPromptGateActive && aiOptimizedCount === 0 && aiPassedCount === 0 && aiErrorCount > 0 && <span className="rs-prompt-warn-pill">审稿失败</span>}
          {manualEditedCount > 0 && <span className="rs-prompt-edited-pill">已改 {manualEditedCount}</span>}
          {!isReviewing && !isPromptGateActive && aiOptimizedCount === 0 && aiPassedCount === 0 && aiErrorCount === 0 && manualEditedCount === 0 && isEditable && activeVlmChoice && autoReview && (
            <span className="rs-prompt-count">自动审稿开</span>
          )}
          <ChevronDown size={13} aria-hidden="true" className="rs-prompt-chevron" />
        </button>

        <div className="rs-prompt-actions" data-reskin-vlm-controls>
          {isReviewing && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-reset"
              onClick={skipActiveReview}
              title="跳过本次视觉审稿，立即解锁生图按钮"
            >
              跳过审稿
            </button>
          )}
          {(manualEditedCount + aiOptimizedCount) > 0 && isEditable && !isReviewing && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-reset"
              disabled={disabled}
              title="恢复为系统默认原提示词"
              onClick={handleResetAll}
            >
              <RotateCcw size={11} aria-hidden="true" />恢复
            </button>
          )}
          {activeList.length > 0 && (
            <button
              type="button"
              className="rs-prompt-mini-btn"
              title={isEditable ? '展开窗口查看或编辑完整提示词与视觉审稿设置' : '展开窗口查看完整提示词记录'}
              onClick={() => setDialogOpen(true)}
            >
              <Maximize2 size={11} aria-hidden="true" />{isEditable ? '编辑提示词' : '查看记录'}
            </button>
          )}
        </div>
      </header>

      {open && current && (
        <div className="rs-prompt-body">
          {renderVlmToolbar()}
          {activeList.length > 1 && (
            <div className="rs-prompt-tabs" role="tablist" aria-label="选择要查看或编辑的生图请求">
              {activeList.map((entry, idx) => {
                const key = promptKeyOf(entry);
                const entryAi = aiOptimizedByKey[key];
                const tabAiOptimized = effectiveMode === 'primary' && Boolean(entryAi && overrides?.[key] === entryAi);
                const tabEdited = effectiveMode === 'primary' && overrides?.[key] !== undefined && overrides[key] !== entry.finalPrompt && !tabAiOptimized;
                const entryReview = freshReviewFor(entry);
                const tabPassed = effectiveMode === 'primary' && !tabAiOptimized && !tabEdited && entryReview?.status === 'done' && entryReview.verdict.status === 'pass';
                return (
                  <button
                    key={entry.id}
                    type="button"
                    role="tab"
                    aria-selected={idx === safeIndex}
                    className="rs-prompt-tab"
                    data-edited={tabEdited || tabAiOptimized || undefined}
                    onClick={() => setActiveIdx(idx)}
                  >
                    <span>{entry.tabLabel}</span>
                    {tabAiOptimized && <em className="rs-prompt-tab-dot is-ai">AI优化</em>}
                    {tabEdited && <em className="rs-prompt-tab-dot">已改</em>}
                    {tabPassed && <em className="rs-prompt-tab-dot is-pass">已审</em>}
                  </button>
                );
              })}
            </div>
          )}
          <PromptItemDetail
            item={current}
            overrideValue={effectiveMode === 'primary' ? overrides?.[currentKey] : undefined}
            aiOptimizedPrompt={effectiveMode === 'primary' ? aiOptimizedByKey[currentKey] : undefined}
            reviewState={effectiveMode === 'primary' ? currentReview : undefined}
            editable={isEditable}
            disabled={disabled || isReviewing}
            compact={compact}
            onChange={isEditable ? (next) => handleEditPromptSlot(current, next) : undefined}
            onAdoptOriginal={isEditable ? () => handleAdoptOriginalForSlot(current) : undefined}
            onApplyAiOptimized={isEditable ? () => handleApplyAiForSlot(current) : undefined}
          />
        </div>
      )}

      {dialogOpen && (
        <dialog
          ref={dialogRef}
          className="rs-prompt-dialog"
          aria-label={heading}
          onCancel={(e) => { if (e.target === dialogRef.current) { e.preventDefault(); setDialogOpen(false); } }}
          onClick={(e) => { if (e.target === dialogRef.current) setDialogOpen(false); }}
        >
          <header className="rs-prompt-dialog-head">
            <div className="rs-prompt-dialog-title">
              {isEditable ? <PencilLine size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
              <strong>{effectiveMode === 'sent' ? `${sentTabLabel}的提示词` : heading}</strong>
              <span className="rs-prompt-count">{countText}</span>
              {aiOptimizedCount > 0 && <span className="rs-prompt-ai-pill"><Sparkles size={11} aria-hidden="true" />视觉 AI 已优化 {aiOptimizedCount} 条</span>}
              {manualEditedCount > 0 && <span className="rs-prompt-edited-pill">已手动修改 {manualEditedCount} 条</span>}
            </div>
            <div className="rs-prompt-dialog-actions" data-reskin-vlm-controls>
              {hasSent && items.length > 0 && (
                <div className="rs-prompt-mode-switch" role="group" aria-label="切换提示词视图">
                  <button
                    type="button"
                    aria-pressed={effectiveMode === 'primary'}
                    onClick={() => setMode('primary')}
                  >即将发送</button>
                  <button
                    type="button"
                    aria-pressed={effectiveMode === 'sent'}
                    onClick={() => setMode('sent')}
                  >{sentTabLabel}</button>
                </div>
              )}
              {isEditable && activeVlmChoice && (
                isReviewing ? (
                  <button type="button" className="rs-quiet" onClick={skipActiveReview}>
                    跳过本次审稿
                  </button>
                ) : (
                  <button
                    type="button"
                    className="rs-quiet"
                    disabled={disabled}
                    onClick={() => handleManualReview(true)}
                  >
                    <Sparkles size={14} aria-hidden="true" />全部视觉重审
                  </button>
                )
              )}
              {(manualEditedCount + aiOptimizedCount) > 0 && isEditable && (
                <button type="button" className="rs-quiet" disabled={disabled || isReviewing} onClick={handleResetAll}>
                  <RotateCcw size={14} aria-hidden="true" />全部恢复原词
                </button>
              )}
              <button type="button" className="rs-quiet" onClick={() => void handleCopyAll()}>
                {copied ? <><Check size={14} aria-hidden="true" />已复制</> : <><Copy size={14} aria-hidden="true" />{activeList.length > 1 ? '复制全部提示词' : '复制完整提示词'}</>}
              </button>
              <button type="button" className="rs-send" onClick={() => setDialogOpen(false)}>
                <Check size={15} aria-hidden="true" />{isEditable ? '完成编辑' : '关闭'}
              </button>
            </div>
          </header>
          <div className="rs-prompt-dialog-body">
            {renderVlmToolbar()}
            {activeList.map((entry) => {
              const key = promptKeyOf(entry);
              return (
                <article key={entry.id} className="rs-prompt-dialog-card">
                  <PromptItemDetail
                    item={entry}
                    overrideValue={effectiveMode === 'primary' ? overrides?.[key] : undefined}
                    aiOptimizedPrompt={effectiveMode === 'primary' ? aiOptimizedByKey[key] : undefined}
                    reviewState={effectiveMode === 'primary' ? freshReviewFor(entry) : undefined}
                    editable={isEditable}
                    disabled={disabled || isReviewing}
                    inDialog
                    onChange={isEditable ? (next) => handleEditPromptSlot(entry, next) : undefined}
                    onAdoptOriginal={isEditable ? () => handleAdoptOriginalForSlot(entry) : undefined}
                    onApplyAiOptimized={isEditable ? () => handleApplyAiForSlot(entry) : undefined}
                  />
                </article>
              );
            })}
          </div>
        </dialog>
      )}
    </section>
  );
}
