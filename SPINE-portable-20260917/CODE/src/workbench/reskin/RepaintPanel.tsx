import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Download, Eye, EyeOff, ImagePlus, LoaderCircle, Pencil, RotateCcw, Sparkles, Upload, Wand2, X } from 'lucide-react';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import type { PoseAuditReport } from '../../modules/reskin/core/poseConsistency.ts';
import { chineseSlotLabelOf, resolveSlotLabelInput, SLOT_LABEL_PRESETS } from '../../modules/reskin/core/slotLabels.ts';
import type { ReskinPromptPreviewItem, ReskinReferenceRole } from '../../modules/reskin/promptPreview';
import type { ReskinPartView } from '../../modules/reskin/runner';
import { GeneratingInlineStatus, VlmReviewingInlineStatus, type ActiveGeneration, type GenerationProgress, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { blobObjectId, PromptPreviewBox, type PromptReviewImageMap, type VlmPromptActionGate } from './PromptPreviewBox';

type Props = {
  parts: ReskinPartView[];
  /** Object URL of each part's current picture, by region name. */
  thumbs: Record<string, string>;
  busy: boolean;
  fake: boolean;
  /** Default mode for redrawing parts; follows the run's mode and can be switched per repaint. */
  defaultPartMode?: ReskinPartMode;
  /** True when the run has an approved/uploaded three-view design sheet. */
  hasDesign?: boolean;
  /** True when the run was given a weapon reference image. */
  hasWeaponReference?: boolean;
  /** parts.filter((part) => part.isNew).length; 0 hides the undo banner. */
  lastRepaintCount: number;
  /** How many image requests redrawing these parts takes in `partMode`. */
  costFor: (regions: string[], partMode: ReskinPartMode, hasReference?: boolean) => number;
  /** Builds the exact prompt(s) that will be sent when redrawing `regions` with `note` and `hasReference`. */
  previewPromptsFor?: (regions: string[], partMode: ReskinPartMode, note: string, hasReference: boolean) => ReskinPromptPreviewItem[];
  /** Resolves true when at least one part was redrawn; the selection, note and picture are then cleared. */
  onRepaint: (regions: string[], note: string, reference: Blob | null, partMode: ReskinPartMode, customPrompts?: Readonly<Record<string, string>>) => Promise<boolean>;
  onChooseVersion: (regionName: string, requestIndex: number) => void;
  /** 下载这个部件: the part's picture in the box an upload into it goes into. */
  onDownload: (regionName: string) => void;
  /** 上传替换: false when nothing was begun because another change is being saved. */
  onUpload: (regionName: string, file: File) => boolean;
  /** 隐藏此部件: writes a reversible transparent local version; false when nothing was begun. */
  onHide?: (regionName: string) => boolean;
  /** Per-part mesh expansion (② ③); false when nothing was begun because another change is being saved. */
  onExpandPart: (regionName: string, change: { limit?: number; fill?: boolean }) => boolean;
  /** True while a per-part expansion is being recomputed and saved. */
  expanding?: boolean;
  onUndo: () => void;
  /** 武器大小 (%) and 武器旋转 (degrees clockwise) while a new-shape weapon is in use; null hides the sliders. */
  weapon: { size: number; turn: number } | null;
  /** Both return false when nothing was begun because another change is being saved. */
  onWeapon: (change: { size?: number; turn?: number }) => boolean;
  /** Where the two sliders stand now, also before it is saved. */
  onWeaponMove: (change: { size?: number; turn?: number }) => void;
  /** 头部大小 (%), 头部高低 (% of the template head's height, upwards), 头部左右 (% of the template head's width, rightwards) and 头部旋转 (degrees clockwise) while a head with its own outline is in use; null hides the sliders. */
  head: { size: number; rise: number; shift: number; turn: number } | null;
  onHead: (change: { size?: number; rise?: number; shift?: number; turn?: number }) => boolean;
  /** Live draft positions of the head sliders while dragging, before saving. */
  onHeadMove?: (change: { size?: number; rise?: number; shift?: number; turn?: number }) => void;
  /** The moving preview is on this step's screen, so what the sliders do can be seen at once. */
  previewing: boolean;
  /** Regions actively being repainted right now, so their part tiles animate while generating. */
  repaintingRegions?: string[];
  /** Live repaint progress state while a repaint request is in flight. */
  repaintProgress?: { active: ActiveGeneration; progress: GenerationProgress | null; elapsedSec?: number } | null;
  /** Local idle-vs-pose consistency audit report (flags parts deviating from the approved pose image). */
  poseAudit?: PoseAuditReport | null;
  /** Non-core template regions automatically detected as absent in the approved pose image and hidden locally. */
  autoHiddenRegions?: string[];
  /** Reference blobs of the run (pose, design, character, weapon, assembly guide) for pre-repaint VLM prompt review. */
  reviewBaseBlobs?: Partial<Record<ReskinReferenceRole, Blob | null | undefined>>;
  /** Optional per-item VLM review image builder routing companion/phantom repaint sheets to their own `poseImage` via `bySlotRole`. */
  reviewImagesFor?: (items: readonly ReskinPromptPreviewItem[], partReference: Blob | null) => PromptReviewImageMap;
  /** Opens API Settings drawer so the user can configure a VLM model. */
  onOpenSettings?: () => void;
  /** Resolved uppercase anatomical slot labels per region (what the prompt & green silhouette sheet actually name each part). */
  slotLabels?: Readonly<Record<string, string>>;
  /** Auto-inferred default slot labels per region (before per-run `customSlotLabels` overrides). */
  defaultSlotLabels?: Readonly<Record<string, string>>;
  /** Per-run user overrides for slot labels (`regionName -> uppercase ASCII label`). */
  customSlotLabels?: Readonly<Record<string, string>>;
  /** Saves or clears (`null`) a per-run semantic slot label override when the user finds a part misnamed in the prompt. */
  onChangeSlotLabel?: (regionName: string, nextLabel: string | null) => void;
  /** Optional display section filter for tabbed studio inspector ('all' | 'parts' | 'sliders'). */
  section?: 'all' | 'parts' | 'sliders';
  /** Optional generation model & detail selector rendered above the repaint action bar. */
  modelBox?: ReactNode;
};

/**
 * Moves at once; the value is saved 300 ms after it stops — not while it is held, so one can stop and look in the middle
 * of a drag, and not while something else is being saved. When it could not be saved, the slider goes back to what is.
 */
function SavedSlider({ value, min, max, step, name, text, hint, disabled, onSave, onMove }: { value: number; min: number; max: number; step: number; name: string; text: (value: number) => string; hint: string; disabled: boolean; onSave: (value: number) => boolean; onMove?: (value: number) => void }) {
  const [draft, setDraft] = useState(value), [held, setHeld] = useState(false);
  const move = useRef(onMove);
  move.current = onMove;
  useEffect(() => { move.current?.(draft); }, [draft]);
  useEffect(() => {
    if (!held) return;
    const release = () => setHeld(false), ends = ['pointerup', 'pointercancel', 'blur'];
    for (const end of ends) window.addEventListener(end, release);
    return () => { for (const end of ends) window.removeEventListener(end, release); };
  }, [held]);
  const save = useRef(onSave);
  save.current = onSave;
  // Follow the saved value only when it changes (not on mount): a late effect could undo a move made right away.
  const [synced, setSynced] = useState(value);
  if (value !== synced) { setSynced(value); setDraft(value); }
  const tried = useRef<number | null>(null);
  useEffect(() => {
    if (disabled || held) return;
    if (draft === value) { tried.current = null; return; }
    if (draft === tried.current) { tried.current = null; setDraft(value); return; }
    const timer = setTimeout(() => { if (save.current(draft)) tried.current = draft; }, 300);
    return () => clearTimeout(timer);
  }, [draft, value, disabled, held]);
  return <label className="rs-slider">
    <div className="rs-slider-row">
      <span className="rs-slider-label">{text(draft)}</span>
      <input type="range" min={min} max={max} step={step} value={draft} disabled={disabled} aria-label={name} data-reskin-slider={name} onPointerDown={() => setHeld(true)} onChange={(event) => setDraft(Number(event.target.value))} />
    </div>
    <small>{hint}</small>
  </label>;
}

/** 原版, (原轮廓) 第 n 版 for template-locked sheets, 自由生成 (n) for free-shape sheets, 按参考图换形 (n) for weapon requests, 我上传的 (n) for the user's own pictures. */
function versionLabel(part: ReskinPartView, index: number) {
  if (index < 0) return '原版';
  const numbered = (name: string, list: number[]) => (list.length > 1 ? `${name} ${list.indexOf(index) + 1}` : name);
  if (part.hiddenVersions.includes(index)) return numbered('已隐藏', part.hiddenVersions);
  if (part.explodedPasteVersions.includes(index)) return numbered('拆件贴回', part.explodedPasteVersions);
  if (part.uploadedVersions.includes(index)) return numbered('我上传的', part.uploadedVersions);
  const isLocalVersion = (version: number) => part.hiddenVersions.includes(version) || part.explodedPasteVersions.includes(version) || part.uploadedVersions.includes(version);
  const aiShaped = part.shapedVersions.filter((version) => !isLocalVersion(version));
  if (aiShaped.includes(index)) return numbered('按参考图换形', aiShaped);
  const aiFree = part.freeVersions.filter((version) => !isLocalVersion(version));
  if (aiFree.includes(index)) return numbered('自由生成', aiFree);
  const templateVersions = part.versions.filter((version) => version >= 0 && !isLocalVersion(version) && !part.shapedVersions.includes(version) && !part.freeVersions.includes(version));
  const prefix = aiFree.length > 0 ? '原轮廓 ' : '';
  return `${prefix}第 ${templateVersions.indexOf(index) + 1} 版`;
}

/** Pick the parts that are wrong, say what to change, and redraw only those. */
export function RepaintPanel({ parts, thumbs, busy, fake, defaultPartMode = 'template', hasWeaponReference = false, lastRepaintCount, costFor, previewPromptsFor, onRepaint, onChooseVersion, onDownload, onUpload, onHide, onExpandPart, expanding = false, onUndo, weapon, onWeapon, onWeaponMove, head, onHead, onHeadMove, previewing, repaintingRegions = [], repaintProgress = null, poseAudit = null, autoHiddenRegions = [], reviewBaseBlobs, reviewImagesFor, onOpenSettings, slotLabels, defaultSlotLabels, customSlotLabels, onChangeSlotLabel, section = 'all', modelBox }: Props) {
  const repaintingSet = new Set(repaintingRegions);
  const isRepainting = Boolean(repaintProgress);
  const later = previewing ? '' : '；效果在下一步的预览里看';
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [partMode, setPartMode] = useState<ReskinPartMode>(defaultPartMode);
  const [note, setNote] = useState('');
  const [promptOverrides, setPromptOverrides] = useState<Record<string, string>>({});
  const [vlmReviewProgress, setVlmReviewProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [promptGate, setPromptGate] = useState<VlmPromptActionGate | null>(null);
  const [partGrowthDraft, setPartGrowthDraft] = useState<{ key: string; text: string } | null>(null);
  const [partSliderDraft, setPartSliderDraft] = useState<{ key: string; value: number } | null>(null);
  const [sliderHeld, setSliderHeld] = useState(false);
  const sliderHeldRef = useRef(false);
  const sliderLatestPctRef = useRef(0);
  const [expandFoldState, setExpandFoldState] = useState<{ region: string; open: boolean } | null>(null);
  const [editingLabelFor, setEditingLabelFor] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [entityFilter, setEntityFilter] = useState<string>('all');
  const partDisplayOf = (regionName: string, lane?: 'character' | 'weapon') => {
    const slotLabel = (slotLabels?.[regionName] ?? (lane === 'weapon' ? 'WEAPON' : '')).trim();
    const zhLabel = slotLabel ? chineseSlotLabelOf(slotLabel) : '';
    const hasZh = Boolean(zhLabel && /[\u4e00-\u9fff]/u.test(zhLabel) && zhLabel.toLowerCase() !== regionName.toLowerCase());
    const isCustomLabel = Boolean(customSlotLabels?.[regionName]);
    const defaultLabel = (defaultSlotLabels?.[regionName] ?? '').trim();
    const defaultZh = defaultLabel ? chineseSlotLabelOf(defaultLabel) : '';
    return { slotLabel, zhLabel, hasZh, isCustomLabel, defaultLabel, defaultZh };
  };
  /** A picture for the pieces being redrawn now; like the note, it is for this redraw only. */
  const [reference, setReference] = useState<Blob | null>(null);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [draggingRef, setDraggingRef] = useState(false);
  const referenceInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!reference) { setReferenceUrl(''); return; }
    const url = URL.createObjectURL(reference); setReferenceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);
  function clearReference() { setReference(null); if (referenceInput.current) referenceInput.current.value = ''; }
  const uploadInput = useRef<HTMLInputElement>(null);
  const chosen = parts.filter((part) => selected.has(part.regionName)).map((part) => part.regionName);
  const overrideScopeKey = `${partMode}:${blobObjectId(reference)}:${chosen.join('\0')}`;
  const [syncedOverrideScope, setSyncedOverrideScope] = useState(overrideScopeKey);
  if (syncedOverrideScope !== overrideScopeKey) {
    setSyncedOverrideScope(overrideScopeKey);
    if (Object.keys(promptOverrides).length > 0) setPromptOverrides({});
  }
  const handlePromptOverride = (slotKey: string, next: string | null) => {
    setPromptOverrides((current) => {
      if (next == null || !next.trim()) {
        if (!(slotKey in current)) return current;
        const copy = { ...current };
        delete copy[slotKey];
        return copy;
      }
      if (current[slotKey] === next) return current;
      return { ...current, [slotKey]: next };
    });
  };
  // The undo banner names an upload: one part (or a whole uploaded sheet) shows pictures the user gave.
  const fresh = parts.filter((part) => part.isNew);
  const uploadedNow = fresh.length === 1 && fresh[0].uploadedVersions.includes(fresh[0].current) ? fresh[0].regionName : null;
  const explodedPastedNow = fresh.length === 1 && fresh[0].explodedPasteVersions.includes(fresh[0].current) ? fresh[0].regionName : null;
  const uploadedSheetNow = fresh.length > 1 && fresh.every((part) => part.uploadedVersions.includes(part.current));
  const hiddenNow = fresh.length === 1 && fresh[0].hiddenVersions.includes(fresh[0].current) ? fresh[0].regionName : null;
  const autoHiddenSet = new Set(autoHiddenRegions);
  const isPartAutoHidden = (part: ReskinPartView) => Boolean(part.autoHidden) || (autoHiddenSet.has(part.regionName) && part.hiddenVersions.includes(part.current));
  const entityTabs = useMemo(() => {
    const companionGroups = new Map<string, { key: string; kind: NonNullable<ReskinPartView['trackKind']>; count: number }>();
    let protagCount = 0;
    for (const part of parts) {
      if (part.trackKind && part.trackKind !== 'protagonist') {
        const key = part.trackEntityId ? `entity:${part.trackEntityId}` : `kind:${part.trackKind}`;
        const existing = companionGroups.get(key);
        if (existing) existing.count += 1;
        else companionGroups.set(key, { key, kind: part.trackKind, count: 1 });
      } else {
        protagCount += 1;
      }
    }
    if (companionGroups.size === 0) return [];
    const kindTotals = new Map<string, number>();
    for (const g of companionGroups.values()) kindTotals.set(g.kind, (kindTotals.get(g.kind) ?? 0) + 1);
    const kindSeen = new Map<string, number>();
    const kindNameOf = (kind: NonNullable<ReskinPartView['trackKind']>) => {
      switch (kind) {
        case 'phantom_avatar': return '魔神法相';
        case 'mount': return '坐骑';
        case 'pet_bird': return '灵禽';
        case 'floating_construct': return '悬浮机关';
        case 'pure_creature': return '独立生物';
        default: return '副主体';
      }
    };
    const tabs: Array<{ key: string; label: string; count: number }> = [
      { key: 'all', label: '全部', count: parts.length },
    ];
    if (protagCount > 0) {
      tabs.push({ key: 'protagonist', label: '本体角色', count: protagCount });
    }
    for (const g of companionGroups.values()) {
      const ord = (kindSeen.get(g.kind) ?? 0) + 1;
      kindSeen.set(g.kind, ord);
      const suffix = (kindTotals.get(g.kind) ?? 1) > 1 ? ` ${ord}` : '';
      tabs.push({ key: g.key, label: `${kindNameOf(g.kind)}${suffix}`, count: g.count });
    }
    return tabs;
  }, [parts]);
  const activeEntityFilter = entityTabs.some((t) => t.key === entityFilter) ? entityFilter : 'all';
  const visibleParts = useMemo(() => {
    if (activeEntityFilter === 'all') return parts;
    if (activeEntityFilter === 'protagonist') {
      return parts.filter((part) => !part.trackKind || part.trackKind === 'protagonist');
    }
    return parts.filter((part) => {
      if (!part.trackKind || part.trackKind === 'protagonist') return false;
      const key = part.trackEntityId ? `entity:${part.trackEntityId}` : `kind:${part.trackKind}`;
      return key === activeEntityFilter;
    });
  }, [parts, activeEntityFilter]);
  const weapons = visibleParts.filter((part) => part.lane === 'weapon').map((part) => part.regionName);
  const idleMainParts = visibleParts.filter((part) => part.lane === 'character' && part.idleActive !== false && !isPartAutoHidden(part)).map((part) => part.regionName);
  const switchFrameParts = visibleParts.filter((part) => part.lane === 'character' && part.idleActive === false && !isPartAutoHidden(part)).map((part) => part.regionName);
  const suspects = visibleParts.filter((part) => part.suspect && !isPartAutoHidden(part)).map((part) => part.regionName);
  const deviations = new Map((poseAudit?.parts ?? []).filter((entry) => entry.severity !== 'ok').map((entry) => [entry.regionName, entry]));
  const poseDeviated = visibleParts.filter((part) => !isPartAutoHidden(part) && deviations.has(part.regionName)).map((part) => part.regionName);
  const only = chosen.length === 1 ? parts.find((part) => part.regionName === chosen[0]) ?? null : null;
  const onlyIsAutoHidden = Boolean(only && isPartAutoHidden(only));
  const onlyIsHidden = Boolean(only && (onlyIsAutoHidden || only.hiddenVersions.includes(only.current)));
  const onlyDeviation = only && !onlyIsHidden ? deviations.get(only.regionName) ?? null : null;
  const restoreVersion = only ? (only.versions.filter((version) => !only.hiddenVersions.includes(version)).at(-1) ?? -1) : -1;
  const chosenKey = chosen.join('\0');
  const hasRef = Boolean(reference);
  const cost = useMemo(() => {
    if (!chosen.length) return 0;
    try {
      return costFor(chosen, partMode, hasRef);
    } catch {
      return 1;
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey, partMode, hasRef, costFor]);
  const upcomingPrompts = useMemo(() => {
    if (!chosen.length || !previewPromptsFor) return [];
    try {
      return previewPromptsFor(chosen, partMode, note, hasRef);
    } catch {
      return [];
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenKey, partMode, note, hasRef, previewPromptsFor]);
  const hasRepaintNoteOrRef = Boolean(note.trim() || reference);
  const repaintReviewImages = useMemo<PromptReviewImageMap>(() => {
    const base: PromptReviewImageMap = reviewImagesFor
      ? reviewImagesFor(upcomingPrompts, reference)
      : {
          byRole: {
            ...reviewBaseBlobs,
            'reskin-part-reference': reference,
          },
          onOpenSettings,
        };
    return {
      ...base,
      autoTriggerMode: 'on-note-or-manual',
      hasRedrawIntent: hasRepaintNoteOrRef,
    };
  }, [reviewImagesFor, upcomingPrompts, reviewBaseBlobs, reference, onOpenSettings, hasRepaintNoteOrRef]);
  const needsPromptGen = Boolean(promptGate && chosen.length > 0 && !isRepainting && !vlmReviewProgress);
  const weaponSelected = parts.some((part) => part.reshapable && selected.has(part.regionName));
  const reshaping = weaponSelected && (hasWeaponReference || Boolean(reference));
  const expansion = only?.expansion ?? null;
  const isCompanionOnly = Boolean(only?.trackKind && only.trackKind !== 'protagonist');
  const partPercent = expansion && expansion.source !== 'pose' ? Math.round(expansion.limit * 100) : 0;
  const partGrowthKey = only && expansion ? `${only.regionName}:${expansion.source}:${partPercent}` : '';
  const liveSliderPercent = partSliderDraft?.key === partGrowthKey ? partSliderDraft.value : partPercent;
  const partGrowthText = partGrowthDraft?.key === partGrowthKey ? partGrowthDraft.text : expansion?.source === 'pose' ? '' : String(partPercent);
  const typedPartGrowth = (): number | null => {
    const raw = partGrowthText.trim().replace(/[%％]$/u, '');
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    return rounded <= 0 ? 0 : Math.min(100, rounded) / 100;
  };
  const applyPartGrowth = (limit: number) => {
    if (!only || busy) return;
    setExpandFoldState({ region: only.regionName, open: true });
    if (onExpandPart(only.regionName, { limit })) {
      setPartGrowthDraft(null);
      setPartSliderDraft({ key: partGrowthKey, value: Math.round(limit * 100) });
    } else {
      setPartSliderDraft(null);
    }
  };
  const applyPartGrowthRef = useRef(applyPartGrowth);
  applyPartGrowthRef.current = applyPartGrowth;
  const sliderCommitNeededRef = useRef(false);
  sliderCommitNeededRef.current = Boolean(
    expansion && (expansion.source === 'pose' || sliderLatestPctRef.current !== partPercent),
  );
  useEffect(() => {
    if (!sliderHeld) return;
    const release = () => {
      if (!sliderHeldRef.current) return;
      sliderHeldRef.current = false;
      setSliderHeld(false);
      if (sliderCommitNeededRef.current) {
        applyPartGrowthRef.current(sliderLatestPctRef.current / 100);
      } else {
        setPartSliderDraft(null);
      }
    };
    const ends = ['pointerup', 'pointercancel', 'blur'] as const;
    for (const end of ends) window.addEventListener(end, release);
    return () => {
      for (const end of ends) window.removeEventListener(end, release);
    };
  }, [sliderHeld]);
  const expansionHint = (() => {
    if (!only || !expansion) return '';
    if (!expansion.canExpand) {
      if (expansion.reason === 'head') return '头部不固定轮廓，可用「头部大小」滑块调整。';
      if (expansion.reason === 'weapon') return '换形后的武器自带轮廓，可用「武器大小」滑块调整。';
      if (expansion.reason === 'free') return '当前是自由造型版，自带外轮廓；切回原轮廓版后可调整网格扩展。';
      return '这个部件是关联网格，暂时不能扩展。';
    }
    const origNote = only.current < 0 ? '（当前选中「原版」，切回生成的版本或上传版后生效）' : '';
    if (isCompanionOnly) {
      const companionName = only.trackKind === 'phantom_avatar'
        ? '魔神法相'
        : only.trackKind === 'mount'
          ? '坐骑'
          : only.trackKind === 'pet_bird'
            ? '灵禽'
            : only.trackKind === 'floating_construct'
              ? '悬浮机关'
              : only.trackKind === 'pure_creature'
                ? '独立生物'
                : '副主体';
      if (expansion.source === 'pose') {
        return `当前：照同姿势图扩展${companionName}的多骨骼 SkelMesh 外圈（0 请求，保留原有骨骼权重与飘动形变）。拖动滑块或点选比例可改为手动百分比扩网。${origNote}`;
      }
      if (expansion.limit <= 0) {
        return `当前：不扩展（沿用原网格边界）。拖动滑块或点选比例可将${companionName}的 Spine 多骨骼 SkelMesh 外圈向外推开（0 请求，保留原有骨骼权重与飘动形变），可搭配「边缘补色」、「重画选中」（让 AI 画满扩大后的网格）或「下载 → 改图 → 替换」。${origNote}`;
      }
      return expansion.fill
        ? `当前：已将${companionName}的 Spine 多骨骼 SkelMesh 外圈向外推开 ${partPercent}%（0 请求，保留原有骨骼权重与飘动形变；新增外圈已开启「边缘补色」）。如需完整精细造型，可点「重画选中」（让 AI 画满扩大后的网格）或「下载 → 改图 → 替换」。${origNote}`
        : `当前：已将${companionName}的 Spine 多骨骼 SkelMesh 外圈向外推开 ${partPercent}%（0 请求，保留原有骨骼权重与飘动形变；新增外圈留透明）。可勾选「边缘补色」、点「重画选中」（让 AI 画满扩大后的网格）或「下载 → 改图 → 替换」。${origNote}`;
    }
    if (expansion.source === 'pose') return `当前：照第①步同姿势图加宽。想改成均匀扩展或取消，拖动滑块、点选比例或输入百分比；不发请求。${origNote}`;
    if (expansion.source === 'even') return `当前：第①步整体加宽 ${partPercent}%。在这里改只影响这个部件；不发请求。${origNote}`;
    if (expansion.limit <= 0) return `当前：不扩展（用模板原轮廓）。拖动滑块或选 10%–50% 即可单独扩大这个部件的网格，不发请求。${origNote}`;
    return expansion.fill
      ? `当前：网格扩展 ${partPercent}%（新增一圈已用边缘颜色补齐）。如要更精细的花纹，可「下载 → 改图 → 替换」或点「重画选中」。${origNote}`
      : `当前：网格扩展 ${partPercent}%（新增一圈留透明，不改已画好的图）。可「下载 → 改图 → 替换」，或点「重画选中」让 AI 画满扩大后的网格。${origNote}`;
  })();

  const toggle = (regionName: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(regionName)) next.delete(regionName); else next.add(regionName);
    return next;
  });

  async function repaint() {
    if (!chosen.length || busy || vlmReviewProgress) return;
    if (await onRepaint(chosen, note, reference, partMode, promptOverrides)) {
      setSelected(new Set());
      setNote('');
      setPromptOverrides({});
      clearReference();
    }
  }

  // Next to the moving preview while there is one: one looks at the character while moving them.
  const adjust = (weapon || head) && <div className="rs-adjust" role="group" aria-label="微调">
    <div className="rs-section-head">
      <strong>外观微调</strong>
      <small>{previewing ? '拖动即时看效果 · 不发请求' : '不发请求'}</small>
    </div>
    <div className="rs-sliders">
      {weapon && <>
        <SavedSlider name="武器大小" value={weapon.size} min={30} max={300} step={5} disabled={busy} onSave={(size) => onWeapon({ size })} onMove={(size) => onWeaponMove({ size })}
          text={(value) => `武器大小：${value}%`} hint={`整把一起放大缩小，手握的地方不动，不发请求${later}`} />
        <SavedSlider name="武器旋转" value={weapon.turn} min={-180} max={180} step={5} disabled={busy} onSave={(turn) => onWeapon({ turn })} onMove={(turn) => onWeaponMove({ turn })}
          text={(value) => `武器旋转：${value > 0 ? `顺时针 ${value}°` : value < 0 ? `逆时针 ${-value}°` : '不转'}`} hint={`绕着手握的地方转，所有动作一起变，不发请求${later}`} />
      </>}
      {head && <>
        <SavedSlider name="头部大小" value={head.size} min={60} max={160} step={5} disabled={busy} onSave={(size) => onHead({ size })} onMove={onHeadMove && ((size) => onHeadMove({ size }))}
          text={(value) => `头部大小：${value}%`} hint={`头已经自动对齐模板的大小和脖子，这里再微调，不发请求${later}`} />
        <SavedSlider name="头部高低" value={head.rise} min={-30} max={30} step={1} disabled={busy} onSave={(rise) => onHead({ rise })} onMove={onHeadMove && ((rise) => onHeadMove({ rise }))}
          text={(value) => `头部高低：${value > 0 ? `往上 ${value}%` : value < 0 ? `往下 ${-value}%` : '不动'}`} hint="头和脖子没接上，就往下移一点；单独成块的发髻、发冠、耳坠不跟着动" />
        <SavedSlider name="头部左右" value={head.shift} min={-30} max={30} step={1} disabled={busy} onSave={(shift) => onHead({ shift })} onMove={onHeadMove && ((shift) => onHeadMove({ shift }))}
          text={(value) => `头部左右：${value > 0 ? `往右 ${value}%` : value < 0 ? `往左 ${-value}%` : '不动'}`} hint={`头和脖子左右没对齐时微调，单独成块的发髻、发冠、耳坠不跟着动${later}`} />
        <SavedSlider name="头部旋转" value={head.turn} min={-45} max={45} step={1} disabled={busy} onSave={(turn) => onHead({ turn })} onMove={onHeadMove && ((turn) => onHeadMove({ turn }))}
          text={(value) => `头部旋转：${value > 0 ? `顺时针 ${value}°` : value < 0 ? `逆时针 ${-value}°` : '不转'}`} hint={`绕着下巴和脖子连接处转，所有动作一起变，不发请求${later}`} />
      </>}
    </div>
  </div>;

  const showSliders = section === 'all' || section === 'sliders';
  const showParts = section === 'all' || section === 'parts';

  if (section === 'sliders' && !weapon && !head) {
    return (
      <section className="rs-repaint" aria-label="位置微调">
        <div className="rs-section-head">
          <strong>头部与武器位置微调</strong>
          <small>当前模板使用固定槽位，无需手动校准</small>
        </div>
      </section>
    );
  }

  return <section className="rs-repaint" data-reskin-repaint={section !== 'sliders' ? true : undefined} aria-label={section === 'sliders' ? '位置微调' : '重画部件'}
    onPaste={(event) => {
      if (!showParts) return;
      const file = [...event.clipboardData.files].find((entry) => entry.type.startsWith('image/'));
      if (!file || busy) return;
      event.preventDefault(); event.nativeEvent.stopPropagation(); setReference(file);
    }}>
    {showParts && lastRepaintCount > 0 && <div className="rs-undo" role="status">
      <p>{hiddenNow ? `已隐藏 ${hiddenNow}` : explodedPastedNow ? `已更新 ${explodedPastedNow}` : uploadedNow ? `已替换 ${uploadedNow}` : uploadedSheetNow ? `已替换 ${fresh.length} 个部件` : `刚重画了 ${lastRepaintCount} 个部件`}</p>
      <button type="button" className="rs-quiet" disabled={busy} onClick={onUndo}><RotateCcw size={13} />撤销</button>
    </div>}

    {showSliders && adjust}

    {showParts && <>
    <div className="rs-parts-block">
      <div className="rs-section-head">
        <strong>点选部件局部精修</strong>
        <span className={`rs-chips-count${chosen.length ? ' is-active' : ''}`}>{chosen.length ? `已选 ${chosen.length} 件` : `共 ${parts.length} 件`}</span>
      </div>
      {entityTabs.length > 1 && (
        <div className="rs-segment rs-entity-filter-seg" role="group" aria-label="按角色主体筛选部件" data-reskin-entity-filter>
          {entityTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              aria-pressed={activeEntityFilter === tab.key}
              disabled={busy}
              onClick={() => setEntityFilter(tab.key)}
            >
              {tab.label} ({tab.count})
            </button>
          ))}
        </div>
      )}
      <div className="rs-chips" role="group" aria-label="快速选择">
        {switchFrameParts.length > 0 && idleMainParts.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(idleMainParts))}>待机主件 ({idleMainParts.length})</button>}
        {switchFrameParts.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(switchFrameParts))}>动作帧 ({switchFrameParts.length})</button>}
        {weapons.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(weapons))}>武器</button>}
        {suspects.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(suspects))}>可能画错</button>}
        {poseDeviated.length > 0 && <button type="button" data-reskin-pick-deviated disabled={busy} onClick={() => setSelected(new Set(poseDeviated))}>偏离姿势 ({poseDeviated.length})</button>}
        <button type="button" disabled={busy} onClick={() => setSelected(new Set(visibleParts.map((part) => part.regionName)))}>
          {activeEntityFilter === 'all' ? '全选' : `全选当前 (${visibleParts.length})`}
        </button>
        {chosen.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set())}>清空</button>}
      </div>

      <div className="rs-parts" role="group" aria-label="部件">
        {visibleParts.map((part) => {
          const isPartRepainting = repaintingSet.has(part.regionName);
          const isAutoHidden = isPartAutoHidden(part);
          const isHidden = isAutoHidden || part.hiddenVersions.includes(part.current);
          const deviation = isHidden ? undefined : deviations.get(part.regionName);
          const isSwitchFrame = part.lane === 'character' && part.idleActive === false;
          const hasBadges = isPartRepainting || part.isNew || part.suspect || Boolean(deviation) || isHidden || isSwitchFrame;
          const info = partDisplayOf(part.regionName, part.lane);
          const baseTip = info.hasZh
            ? `${info.zhLabel} · 提示词部位 ${info.slotLabel}${info.isCustomLabel ? '（已手动指定）' : ''} · 原部件 ${part.regionName}`
            : info.slotLabel && info.slotLabel !== part.regionName
              ? `${part.regionName} · 提示词部位 ${info.slotLabel}`
              : part.regionName;
          const fullTip = deviation
            ? `${baseTip} · ${deviation.reason}`
            : isAutoHidden
              ? `${baseTip} · 已自动省去`
              : isHidden
                ? `${baseTip} · 已隐藏`
                : isSwitchFrame
                  ? `${baseTip} · 动作切换帧部件`
                  : part.isClothChain
                    ? `${baseTip} · 模板柔体布料链`
                    : baseTip;
          return <button key={part.regionName} type="button" className="rs-part" data-reskin-part={part.regionName} data-repainting={isPartRepainting || undefined} aria-pressed={selected.has(part.regionName)} disabled={busy} title={fullTip} onClick={() => toggle(part.regionName)}>
            <span className="rs-part-image">
              {thumbs[part.regionName] && <img src={thumbs[part.regionName]} alt="" />}
              {isPartRepainting && <span className="rs-part-shimmer" aria-hidden="true" />}
            </span>
            <span className="rs-part-zh" data-custom={info.isCustomLabel || undefined}>
              {info.hasZh ? info.zhLabel : part.regionName}
            </span>
            <span className="rs-part-name">
              {info.hasZh ? part.regionName : (info.slotLabel || part.regionName)}
            </span>
            {hasBadges && <span className="rs-part-badges">
              {isPartRepainting
                ? <span className="rs-badge rs-badge-gen">重画中</span>
                : <>
                  {part.isNew && <span className="rs-badge rs-badge-new">新</span>}
                  {part.suspect && <span className="rs-badge rs-badge-warn">待查</span>}
                  {deviation && <span className={`rs-badge ${deviation.severity === 'high' ? 'rs-badge-pose-high' : 'rs-badge-pose'}`} title={deviation.reason}>偏离</span>}
                  {isHidden && <span className="rs-badge rs-badge-muted">已隐</span>}
                  {!isHidden && isSwitchFrame && <span className="rs-badge rs-badge-muted">切帧</span>}
                </>}
            </span>}
          </button>;
        })}
      </div>
    </div>

    {chosen.length > 1 && (
      <div className="rs-multi-parts-summary" data-reskin-selected-mapping aria-label="已选部件提示词部位对照">
        <span className="rs-multi-parts-head">提示词部位映射（点击单选可改名）：</span>
        <div className="rs-multi-parts-chips">
          {chosen.map((regionName) => {
            const p = parts.find((item) => item.regionName === regionName);
            const info = partDisplayOf(regionName, p?.lane);
            return (
              <button
                key={regionName}
                type="button"
                className="rs-multi-part-chip"
                disabled={busy}
                title={`点击单独查看或修改「${info.hasZh ? info.zhLabel : regionName}」的提示词部位名（原部件：${regionName}）`}
                onClick={() => {
                  setSelected(new Set([regionName]));
                  if (onChangeSlotLabel) {
                    setEditingLabelFor(regionName);
                    setLabelDraft(info.slotLabel);
                  }
                }}
              >
                <strong>{info.hasZh ? info.zhLabel : regionName}</strong>
                {info.slotLabel && <span>{info.slotLabel}</span>}
                <code>{regionName}</code>
              </button>
            );
          })}
        </div>
      </div>
    )}

    {only && (() => {
      const onlyInfo = partDisplayOf(only.regionName, only.lane);
      const isEditingLabel = Boolean(onChangeSlotLabel && editingLabelFor === only.regionName);
      const resolvedDraft = resolveSlotLabelInput(labelDraft);
      const resolvedDraftZh = resolvedDraft ? chineseSlotLabelOf(resolvedDraft) : '';
      const applyDraftLabel = (rawValue: string) => {
        if (!onChangeSlotLabel || busy) return;
        const nextClean = resolveSlotLabelInput(rawValue);
        if (!nextClean) return;
        setPromptOverrides({});
        onChangeSlotLabel(only.regionName, onlyInfo.defaultLabel && nextClean === onlyInfo.defaultLabel ? null : nextClean);
        setEditingLabelFor('');
      };
      return <div className="rs-one-part" data-reskin-one-part>
      <div className="rs-one-part-row">
        <span className="rs-one-part-title">
          <strong>{onlyInfo.hasZh ? onlyInfo.zhLabel : only.regionName}</strong>
          {onlyInfo.slotLabel && (
            onChangeSlotLabel ? (
              <button
                type="button"
                className={`rs-one-part-tag${onlyInfo.isCustomLabel ? ' is-custom' : ''}`}
                data-reskin-edit-slot-label
                aria-expanded={isEditingLabel}
                disabled={busy}
                title="提示词与轮廓底图中该部件使用的部位名；若发现映射不对，点击可直接修改"
                onClick={() => {
                  if (isEditingLabel) {
                    setEditingLabelFor('');
                  } else {
                    setEditingLabelFor(only.regionName);
                    setLabelDraft(onlyInfo.slotLabel);
                  }
                }}
              >
                <span>{onlyInfo.slotLabel}</span>
                <Pencil size={10} aria-hidden="true" />
              </button>
            ) : (
              <span className="rs-one-part-tag" title="提示词与轮廓底图部位标签">{onlyInfo.slotLabel}</span>
            )
          )}
          {onlyInfo.hasZh && <code className="rs-one-part-code" title="模板原始部件名">{only.regionName}</code>}
        </span>
        {only.isClothChain && <span className="rs-badge rs-badge-cloth">柔体链</span>}
        <div className="rs-one-part-actions">
          <button type="button" className="rs-quiet" data-reskin-part-download disabled={busy} title="下载单件 PNG" onClick={() => onDownload(only.regionName)}><Download size={13} />下载</button>
          <button type="button" className="rs-quiet" data-reskin-part-upload disabled={busy} title="上传外部改好的单件 PNG 替换（0 请求）" onClick={() => uploadInput.current?.click()}><Upload size={13} />替换</button>
          {onlyIsHidden
            ? <button type="button" className="rs-quiet" data-reskin-part-restore disabled={busy} title="恢复显示此部件（0 请求）" onClick={() => (hiddenNow === only.regionName ? onUndo() : onChooseVersion(only.regionName, restoreVersion))}><Eye size={13} />{onlyIsAutoHidden ? '恢复' : '取消隐藏'}</button>
            : onHide && <button type="button" className="rs-quiet" data-reskin-part-hide disabled={busy} title="隐藏此部件（0 请求，可随时取消隐藏）" onClick={() => onHide(only.regionName)}><EyeOff size={13} />隐藏</button>}
        </div>
      </div>
      {isEditingLabel && (
        <div className="rs-slot-label-editor" data-reskin-slot-label-editor>
          <div className="rs-slot-label-editor-row">
            <select
              className="rs-slot-label-select"
              aria-label="选择正确部位名称"
              disabled={busy}
              value={(SLOT_LABEL_PRESETS as readonly string[]).includes(resolvedDraft) ? resolvedDraft : ''}
              onChange={(event) => {
                const val = event.target.value;
                if (val) {
                  setLabelDraft(val);
                  applyDraftLabel(val);
                }
              }}
            >
              <option value="">常用部位速选…</option>
              {SLOT_LABEL_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {chineseSlotLabelOf(preset)} · {preset}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="rs-slot-label-input"
              aria-label="自定义部位名称"
              placeholder="输入中文或英文，如：披风 / CAPE"
              maxLength={20}
              disabled={busy}
              value={labelDraft}
              onChange={(event) => setLabelDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && resolvedDraft) {
                  event.preventDefault();
                  applyDraftLabel(labelDraft);
                } else if (event.key === 'Escape') {
                  setEditingLabelFor('');
                }
              }}
            />
            <button
              type="button"
              className="rs-quiet rs-slot-label-apply"
              data-reskin-slot-label-save
              disabled={busy || !resolvedDraft}
              onClick={() => applyDraftLabel(labelDraft)}
            >
              <Check size={12} />应用
            </button>
            {onlyInfo.isCustomLabel && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-slot-label-reset
                disabled={busy}
                title={onlyInfo.defaultLabel ? `恢复为自动映射：${onlyInfo.defaultZh} · ${onlyInfo.defaultLabel}` : '恢复默认自动映射'}
                onClick={() => {
                  setPromptOverrides({});
                  onChangeSlotLabel!(only.regionName, null);
                  setEditingLabelFor('');
                }}
              >
                恢复默认
              </button>
            )}
          </div>
          <small className="rs-slot-label-hint">
            {resolvedDraft
              ? `将按「${resolvedDraftZh} · ${resolvedDraft}」更新轮廓底图上方标签与重画提示词（0 请求）`
              : '若原部件命名不规范导致映射成了错误的部位，可在此直接更正提示词里的部位名'}
          </small>
        </div>
      )}
      {only.versions.length > 1 && (
        <div className="rs-versions" role="group" aria-label={`${only.regionName} 的版本`}>
          {only.versions.map((index) => (
            <button key={index} type="button" aria-pressed={only.current === index} disabled={busy || only.current === index} onClick={() => onChooseVersion(only.regionName, index)}>
              {versionLabel(only, index)}
            </button>
          ))}
        </div>
      )}
      {onlyDeviation && <p className="rs-one-part-note is-warn">{onlyDeviation.reason}{onlyDeviation.overflowRatio > 0.05 ? `（溢出 ${Math.round(onlyDeviation.overflowRatio * 100)}%）` : ''}</p>}
      {onlyIsAutoHidden && <p className="rs-one-part-note">同姿势图未检测到此挂件，已自动隐藏；可点「恢复」找回。</p>}
      <input ref={uploadInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换这个部件" data-reskin-part-upload-input disabled={busy}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onUpload(only.regionName, file); }} />
      {expansion && expansion.canExpand && (() => {
        const defaultExpandOpen = partPercent > 0 || isCompanionOnly;
        const isExpandFoldOpen = expandFoldState?.region === only.regionName ? expandFoldState.open : defaultExpandOpen;
        return (
        <details
          className="rs-fold-box rs-part-expand-fold"
          open={isExpandFoldOpen || undefined}
          data-reskin-part-expand={only.regionName}
        >
          <summary
            onClick={(event) => {
              event.preventDefault();
              setExpandFoldState({ region: only.regionName, open: !isExpandFoldOpen });
            }}
          >
            <span>单部件网格扩展（可选）</span>
            {liveSliderPercent > 0 && <em className="rs-fold-badge">+{liveSliderPercent}%</em>}
            <ChevronDown size={13} className="rs-fold-chevron" aria-hidden="true" />
          </summary>
          <div className="rs-fold-content">
            <div className="rs-part-expand-slider-row">
              <span className="rs-part-expand-slider-label">扩展幅度</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                aria-label={`${only.regionName} 网格扩展百分比`}
                data-reskin-part-slider
                value={liveSliderPercent}
                disabled={busy}
                onPointerDown={() => {
                  sliderHeldRef.current = true;
                  sliderLatestPctRef.current = liveSliderPercent;
                  setSliderHeld(true);
                }}
                onChange={(event) => {
                  const nextPct = Number(event.target.value);
                  sliderLatestPctRef.current = nextPct;
                  setPartSliderDraft({ key: partGrowthKey, value: nextPct });
                  if (!sliderHeldRef.current) {
                    applyPartGrowth(nextPct / 100);
                  }
                }}
                onPointerUp={() => {
                  if (!sliderHeldRef.current) return;
                  sliderHeldRef.current = false;
                  setSliderHeld(false);
                  const nextPct = sliderLatestPctRef.current;
                  if (expansion.source === 'pose' || nextPct !== partPercent) {
                    applyPartGrowth(nextPct / 100);
                  } else {
                    setPartSliderDraft(null);
                  }
                }}
                onKeyUp={(event) => {
                  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
                    const nextPct = sliderLatestPctRef.current;
                    if (expansion.source === 'pose' || nextPct !== partPercent) {
                      applyPartGrowth(nextPct / 100);
                    }
                  }
                }}
              />
              <output className="rs-part-expand-slider-val" data-active={liveSliderPercent > 0 || undefined}>
                {liveSliderPercent > 0 ? `+${liveSliderPercent}%` : '0%'}
              </output>
            </div>
            <div className="rs-part-expand-row">
              <div className="rs-versions" role="group" aria-label={`${only.regionName} 的网格扩展`}>
                {[0, 10, 20, 35, 50].map((pct) => (
                  <button key={pct} type="button" data-reskin-part-preset={pct}
                    aria-pressed={expansion.source !== 'pose' && partPercent === pct}
                    disabled={busy}
                    onClick={() => applyPartGrowth(pct / 100)}>{pct === 0 ? '不扩展' : `${pct}%`}</button>
                ))}
              </div>
              <label className="rs-growth">
                <span>自定义</span>
                <input type="text" inputMode="numeric" aria-label="单个部件扩展比例" data-reskin-part-growth value={partGrowthText} disabled={busy} maxLength={4} placeholder="0–100"
                  onChange={(event) => setPartGrowthDraft({ key: partGrowthKey, text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      const value = typedPartGrowth();
                      if (value !== null) applyPartGrowth(value);
                    }
                  }} />%
                {(partGrowthDraft?.key === partGrowthKey && partGrowthText !== (expansion.source === 'pose' ? '' : String(partPercent))) && (
                  <button type="button" className="rs-quiet" data-reskin-part-growth-apply disabled={busy || typedPartGrowth() === null}
                    onClick={() => { const value = typedPartGrowth(); if (value !== null) applyPartGrowth(value); }}>应用</button>
                )}
              </label>
              <label className="rs-design-toggle">
                <input type="checkbox" data-reskin-part-fill checked={expansion.fill}
                  disabled={busy || expansion.source === 'pose' || expansion.limit <= 0}
                  onChange={(event) => onExpandPart(only.regionName, { fill: event.target.checked })} />边缘补色
              </label>
            </div>
            <small>{expansionHint}</small>
            {expanding && <p className="rs-working" role="status" data-reskin-part-working><LoaderCircle size={13} aria-hidden="true" />正在更新网格扩展…</p>}
          </div>
        </details>
        );
      })()}
    </div>;
    })()}

    <div className="rs-repaint-note">
      <div className="rs-mode-row">
        <span>重画模式</span>
        <div className="rs-segment" role="group" aria-label="重画方式" data-reskin-repaint-mode>
          <button type="button" aria-pressed={partMode === 'free'} disabled={busy} onClick={() => setPartMode('free')}>按皮肤全新生成</button>
          <button type="button" aria-pressed={partMode === 'template'} disabled={busy} onClick={() => setPartMode('template')}>沿用模板轮廓</button>
        </div>
      </div>
      <textarea value={note} disabled={busy} maxLength={300} rows={2} aria-label="修改要求" data-reskin-prompt-input="repaint" placeholder="修改要求（可选），如：拂尘毛改成金色，手柄改成黑檀木" onChange={(event) => setNote(event.target.value)} />
      <div className="rs-part-reference" data-dragging={draggingRef || undefined}
        onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) setDraggingRef(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingRef(false); }}
        onDrop={(event) => {
          event.preventDefault(); event.stopPropagation(); setDraggingRef(false);
          const file = [...(event.dataTransfer?.files ?? [])].find((entry) => entry.type.startsWith('image/'));
          if (file && !busy) setReference(file);
        }}>
        {referenceUrl
          ? <figure><img src={referenceUrl} alt="部件参考图" data-reskin-part-reference-preview />
            <button type="button" className="rs-picture-remove" aria-label="移除参考图" disabled={busy} onClick={clearReference}><X size={12} /></button></figure>
          : <button type="button" className="rs-quiet" disabled={busy} onClick={() => referenceInput.current?.click()}><ImagePlus size={14} />局部参考图（可选）</button>}
        <input ref={referenceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传部件参考图" data-reskin-part-reference-input disabled={busy}
          onChange={(event) => setReference(event.target.files?.[0] ?? null)} />
        <small>{reshaping ? '武器将按参考图换形' : weaponSelected ? '传参考图可换武器形状' : '支持拖入或粘贴参考'}</small>
      </div>
    </div>

    {previewPromptsFor && chosen.length > 0 && (
      <PromptPreviewBox
        ownerKey={`repaint:${overrideScopeKey}`}
        scope="repaint"
        compact
        items={upcomingPrompts}
        overrides={promptOverrides}
        onChangeOverride={handlePromptOverride}
        reviewImages={repaintReviewImages}
        onReviewProgressChange={setVlmReviewProgress}
        onPromptGateChange={setPromptGate}
        disabled={busy}
        heading="局部重画提示词"
      />
    )}

    {modelBox}

    <div className="rs-repaint-bar">
      {repaintProgress
        ? <GeneratingInlineStatus active={repaintProgress.active} progress={repaintProgress.progress} elapsedSec={repaintProgress.elapsedSec} />
        : vlmReviewProgress
          ? <VlmReviewingInlineStatus progress={vlmReviewProgress} />
          : <p className="rs-cost">{chosen.length ? `已选 ${chosen.length} 件 · ${cost} 次请求${fake ? '（模拟）' : ''}` : '点选上方部件以局部重画'}</p>}
      <button
        type="button"
        className={needsPromptGen ? 'rs-send rs-repaint-send is-prompt-gen' : 'rs-send rs-repaint-send'}
        data-generating={isRepainting || undefined}
        data-reskin-prompt-gate={needsPromptGen ? 'repaint' : undefined}
        disabled={busy || !chosen.length || Boolean(vlmReviewProgress)}
        onClick={() => {
          if (needsPromptGen) {
            promptGate?.generatePrompt();
          } else {
            void repaint();
          }
        }}
      >
        {isRepainting
          ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />重画中…</>
          : vlmReviewProgress
            ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
            : needsPromptGen
              ? <><Sparkles size={14} aria-hidden="true" />生成提示词</>
              : <><Wand2 size={14} />重画选中</>}
      </button>
    </div>
    </>}
  </section>;
}
