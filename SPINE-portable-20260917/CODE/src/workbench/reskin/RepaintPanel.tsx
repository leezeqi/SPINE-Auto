import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, EyeOff, ImagePlus, LoaderCircle, RotateCcw, Upload, Wand2, X } from 'lucide-react';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import type { PoseAuditReport } from '../../modules/reskin/core/poseConsistency.ts';
import type { ReskinPromptPreviewItem, ReskinReferenceRole } from '../../modules/reskin/promptPreview';
import type { ReskinPartView } from '../../modules/reskin/runner';
import { GeneratingInlineStatus, VlmReviewingInlineStatus, type ActiveGeneration, type GenerationProgress, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { blobObjectId, PromptPreviewBox } from './PromptPreviewBox';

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
  /** Opens API Settings drawer so the user can configure a VLM model. */
  onOpenSettings?: () => void;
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
  if (part.shapedVersions.includes(index)) return numbered('按参考图换形', part.shapedVersions);
  if (part.freeVersions.includes(index)) return numbered('自由生成', part.freeVersions);
  const templateVersions = part.versions.filter((version) => version >= 0 && !part.hiddenVersions.includes(version) && !part.explodedPasteVersions.includes(version) && !part.uploadedVersions.includes(version) && !part.shapedVersions.includes(version) && !part.freeVersions.includes(version));
  const prefix = part.freeVersions.length > 0 ? '原轮廓 ' : '';
  return `${prefix}第 ${templateVersions.indexOf(index) + 1} 版`;
}

/** Pick the parts that are wrong, say what to change, and redraw only those. */
export function RepaintPanel({ parts, thumbs, busy, fake, defaultPartMode = 'template', hasDesign = false, hasWeaponReference = false, lastRepaintCount, costFor, previewPromptsFor, onRepaint, onChooseVersion, onDownload, onUpload, onHide, onExpandPart, expanding = false, onUndo, weapon, onWeapon, onWeaponMove, head, onHead, onHeadMove, previewing, repaintingRegions = [], repaintProgress = null, poseAudit = null, autoHiddenRegions = [], reviewBaseBlobs, onOpenSettings }: Props) {
  const repaintingSet = new Set(repaintingRegions);
  const isRepainting = Boolean(repaintProgress);
  const later = previewing ? '' : '；效果在下一步的预览里看';
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [partMode, setPartMode] = useState<ReskinPartMode>(defaultPartMode);
  const [note, setNote] = useState('');
  const [promptOverrides, setPromptOverrides] = useState<Record<string, string>>({});
  const [vlmReviewProgress, setVlmReviewProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [partGrowthDraft, setPartGrowthDraft] = useState<{ key: string; text: string } | null>(null);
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
  const weapons = parts.filter((part) => part.lane === 'weapon').map((part) => part.regionName);
  const idleMainParts = parts.filter((part) => part.lane === 'character' && part.idleActive !== false && !isPartAutoHidden(part)).map((part) => part.regionName);
  const switchFrameParts = parts.filter((part) => part.lane === 'character' && part.idleActive === false && !isPartAutoHidden(part)).map((part) => part.regionName);
  const suspects = parts.filter((part) => part.suspect && !isPartAutoHidden(part)).map((part) => part.regionName);
  const deviations = new Map((poseAudit?.parts ?? []).filter((entry) => entry.severity !== 'ok').map((entry) => [entry.regionName, entry]));
  const poseDeviated = parts.filter((part) => !isPartAutoHidden(part) && deviations.has(part.regionName)).map((part) => part.regionName);
  const only = chosen.length === 1 ? parts.find((part) => part.regionName === chosen[0]) ?? null : null;
  const onlyIsAutoHidden = Boolean(only && isPartAutoHidden(only));
  const onlyDeviation = only && !onlyIsAutoHidden ? deviations.get(only.regionName) ?? null : null;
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
  const repaintReviewImages = useMemo(() => ({
    byRole: {
      ...reviewBaseBlobs,
      'reskin-part-reference': reference,
    },
    onOpenSettings,
  }), [reviewBaseBlobs, reference, onOpenSettings]);
  const weaponSelected = parts.some((part) => part.reshapable && selected.has(part.regionName));
  const reshaping = weaponSelected && (hasWeaponReference || Boolean(reference));
  const freeSelectedCount = parts.filter((part) => part.freeCandidate && selected.has(part.regionName)).length;
  const expansion = only?.expansion ?? null;
  const partPercent = expansion && expansion.source !== 'pose' ? Math.round(expansion.limit * 100) : 0;
  const partGrowthKey = only && expansion ? `${only.regionName}:${expansion.source}:${partPercent}` : '';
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
    if (onExpandPart(only.regionName, { limit })) setPartGrowthDraft(null);
  };
  const expansionHint = (() => {
    if (!only || !expansion) return '';
    if (!expansion.canExpand) {
      if (expansion.reason === 'head') return '头部不固定轮廓，可用「头部大小」滑块调整。';
      if (expansion.reason === 'weapon') return '换形后的武器自带轮廓，可用「武器大小」滑块调整。';
      if (expansion.reason === 'free') return '当前是自由造型版，自带外轮廓；切回原轮廓版后可调整网格扩展。';
      return '这个部件是关联网格，暂时不能扩展。';
    }
    const origNote = only.current < 0 ? '（当前选中「原版」，切回生成的版本或上传版后生效）' : '';
    if (expansion.source === 'pose') return `当前：照第①步同姿势图加宽。想改成均匀扩展或取消，点不扩展、10%、20% 或输入比例；不发请求。${origNote}`;
    if (expansion.source === 'even') return `当前：第①步整体加宽 ${partPercent}%。在这里改只影响这个部件；不发请求。${origNote}`;
    if (expansion.limit <= 0) return `当前：不扩展（用模板原轮廓）。选 10%、20% 或输入比例就能单独扩大这个部件的网格，不发请求。${origNote}`;
    return expansion.fill
      ? `当前：网格扩展 ${partPercent}%（新增一圈已用边缘颜色补齐）。如要更精细的花纹，可「上传替换」或「重画选中的部件」。${origNote}`
      : `当前：网格扩展 ${partPercent}%（新增一圈留透明，不改已画好的图）。可下载改图后「上传替换」，或点「重画选中的部件」让 AI 照扩大后的轮廓画。${origNote}`;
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

  return <section className="rs-repaint" data-reskin-repaint aria-label="重画部件"
    onPaste={(event) => {
      // A picture pasted in this panel is for these pieces, not a new character picture.
      const file = [...event.clipboardData.files].find((entry) => entry.type.startsWith('image/'));
      if (!file || busy) return;
      event.preventDefault(); event.nativeEvent.stopPropagation(); setReference(file);
    }}>
    {lastRepaintCount > 0 && <div className="rs-undo" role="status">
      <p>{hiddenNow ? `刚隐藏了 ${hiddenNow}，不满意可以撤销或切回原版本` : explodedPastedNow ? `刚把自由拆件贴回到了 ${explodedPastedNow}，不满意可以撤销或切换版本` : uploadedNow ? `刚把 ${uploadedNow} 换成了你上传的图，不满意可以撤销` : uploadedSheetNow ? `刚把 ${fresh.length} 个部件换成了你上传的图，不满意可以撤销` : `刚重画了 ${lastRepaintCount} 个部件，不满意可以撤销`}</p>
      <button type="button" className="rs-quiet" disabled={busy} onClick={onUndo}><RotateCcw size={15} />撤销</button>
    </div>}

    {previewing && adjust}

    <div className="rs-parts-block">
      <div className="rs-section-head">
        <strong>部件调整与重画</strong>
        <span className={`rs-chips-count${chosen.length ? ' is-active' : ''}`}>{chosen.length ? `已选 ${chosen.length} 个` : `共 ${parts.length} 个部件`}</span>
      </div>
      <div className="rs-chips" role="group" aria-label="快速选择">
        {switchFrameParts.length > 0 && idleMainParts.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(idleMainParts))}>待机主件（{idleMainParts.length}）</button>}
        {switchFrameParts.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(switchFrameParts))}>动作切换帧（{switchFrameParts.length}）</button>}
        {weapons.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(weapons))}>武器</button>}
        {suspects.length > 0 && <button type="button" disabled={busy} onClick={() => setSelected(new Set(suspects))}>可能画错的</button>}
        {poseDeviated.length > 0 && <button type="button" data-reskin-pick-deviated disabled={busy} onClick={() => setSelected(new Set(poseDeviated))}>偏离同姿势图（{poseDeviated.length}）</button>}
        <button type="button" disabled={busy} onClick={() => setSelected(new Set(parts.map((part) => part.regionName)))}>全选</button>
        <button type="button" disabled={busy || !chosen.length} onClick={() => setSelected(new Set())}>清空</button>
      </div>
      {!chosen.length && <p className="rs-parts-tip">点部件选中，再点取消；只选一个可以下载、上传替换、隐藏多余挂件或扩展网格</p>}

      <div className="rs-parts" role="group" aria-label="部件">
        {parts.map((part) => {
          const isPartRepainting = repaintingSet.has(part.regionName);
          const isAutoHidden = isPartAutoHidden(part);
          const deviation = isAutoHidden ? undefined : deviations.get(part.regionName);
          const isSwitchFrame = part.lane === 'character' && part.idleActive === false;
          const hasBadges = isPartRepainting || part.isNew || part.suspect || Boolean(deviation) || isAutoHidden || isSwitchFrame;
          return <button key={part.regionName} type="button" className="rs-part" data-reskin-part={part.regionName} data-repainting={isPartRepainting || undefined} aria-pressed={selected.has(part.regionName)} disabled={busy} title={deviation ? `${part.regionName} · ${deviation.reason}` : isAutoHidden ? `${part.regionName} · 已由头部发型覆盖或新造型无此挂件（已自动隐藏）` : isSwitchFrame ? `${part.regionName} · 动作切换帧部件（攻击/转身/切手型/切表情时显示）` : part.isClothChain ? `${part.regionName} · 模板柔体布料链` : part.regionName} onClick={() => toggle(part.regionName)}>
            <span className="rs-part-image">
              {thumbs[part.regionName] && <img src={thumbs[part.regionName]} alt="" />}
              {isPartRepainting && <span className="rs-part-shimmer" aria-hidden="true" />}
            </span>
            <span className="rs-part-name">{part.regionName}</span>
            {hasBadges && <span className="rs-part-badges">
              {isPartRepainting
                ? <span className="rs-badge rs-badge-gen">重画中</span>
                : <>
                  {part.isNew && <span className="rs-badge rs-badge-new">新</span>}
                  {part.suspect && <span className="rs-badge rs-badge-warn">可能画错</span>}
                  {deviation && <span className={`rs-badge ${deviation.severity === 'high' ? 'rs-badge-pose-high' : 'rs-badge-pose'}`} title={deviation.reason}>偏离同姿势图</span>}
                  {isAutoHidden && <span className="rs-badge rs-badge-muted" title="头部部件已包含新角色完整发型或新造型无此挂件，已自动隐藏避免多出重复长发；点选可恢复或单独重画">已省去多余发饰</span>}
                  {!isAutoHidden && isSwitchFrame && <span className="rs-badge rs-badge-muted" title="待机隐藏，攻击/转身/表情切换动作时使用的切换帧部件">动作帧</span>}
                </>}
            </span>}
          </button>;
        })}
      </div>
    </div>

    {only && <div className="rs-one-part" data-reskin-one-part>
      <div className="rs-one-part-row">
        <span>{only.regionName}：</span>
        {only.isClothChain && <span className="rs-badge rs-badge-cloth" title="模板自带多骨柔体布料链，支持沿骨骼链平滑弯曲与完整飘带重画">柔体链</span>}
        {only.versions.length > 1 && <div className="rs-versions" role="group" aria-label={`${only.regionName} 的版本`}>
          {only.versions.map((index) => <button key={index} type="button" aria-pressed={only.current === index} disabled={busy || only.current === index} onClick={() => onChooseVersion(only.regionName, index)}>{versionLabel(only, index)}</button>)}
        </div>}
        <div className="rs-one-part-actions">
          <button type="button" className="rs-quiet" data-reskin-part-download disabled={busy} onClick={() => onDownload(only.regionName)}><Download size={15} />下载这个部件</button>
          <button type="button" className="rs-quiet" data-reskin-part-upload disabled={busy} onClick={() => uploadInput.current?.click()}><Upload size={15} />上传替换</button>
          {onlyIsAutoHidden && <button type="button" className="rs-quiet" data-reskin-part-restore disabled={busy} title="恢复显示这个自动隐藏的部件（不发请求）" onClick={() => onChooseVersion(only.regionName, restoreVersion)}><Eye size={15} />恢复显示</button>}
          {onHide && <button type="button" className="rs-quiet" data-reskin-part-hide disabled={busy || only.hiddenVersions.includes(only.current)} title="不需要这个多余挂件时一键透明隐藏，不发请求，可随时撤销或切回原版本" onClick={() => onHide(only.regionName)}><EyeOff size={15} />{only.hiddenVersions.includes(only.current) ? '已隐藏' : '隐藏此部件'}</button>}
        </div>
      </div>
      {onlyDeviation && <p className="rs-one-part-note is-warn">同姿势图核对：{onlyDeviation.reason}{onlyDeviation.overflowRatio > 0.05 ? `（轮廓溢出 ${Math.round(onlyDeviation.overflowRatio * 100)}%）` : ''}，可重画此部件或调整轮廓防膨胀。</p>}
      {onlyIsAutoHidden && <p className="rs-one-part-note">同姿势图中未检测到这个多余模板部件，已自动隐藏；点「恢复显示」可一键找回，也可直接重画。</p>}
      <input ref={uploadInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换这个部件" data-reskin-part-upload-input disabled={busy}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onUpload(only.regionName, file); }} />
      <small>在下载的图上改好再传回来，大小比例一样就正好对上；不发请求。</small>
      {expansion && <div className="rs-part-expand" data-reskin-part-expand={only.regionName}>
        {expansion.canExpand ? <>
          <div className="rs-part-expand-row">
            <span>网格扩展：</span>
            <div className="rs-versions" role="group" aria-label={`${only.regionName} 的网格扩展`}>
              {[0, 10, 20].map((pct) => (
                <button key={pct} type="button" data-reskin-part-preset={pct}
                  aria-pressed={expansion.source !== 'pose' && partPercent === pct}
                  disabled={busy}
                  onClick={() => applyPartGrowth(pct / 100)}>{pct === 0 ? '不扩展' : `${pct}%`}</button>
              ))}
            </div>
            <label className="rs-growth" title="按这个部件原图自身大小（√(宽×高)）均匀往外扩展百分之几，0–100">自定义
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
            <label className="rs-design-toggle" title={expansion.source === 'pose' ? '先选一个均匀扩展比例后再切换' : expansion.limit <= 0 ? '扩展比例大于 0% 时可用' : '勾选后会用部件边缘颜色把新增一圈均匀补出来'}>
              <input type="checkbox" data-reskin-part-fill checked={expansion.fill}
                disabled={busy || expansion.source === 'pose' || expansion.limit <= 0}
                onChange={(event) => onExpandPart(only.regionName, { fill: event.target.checked })} />用边缘颜色补齐
            </label>
          </div>
          <small>{expansionHint}</small>
          {expanding && <p className="rs-working" role="status" data-reskin-part-working><LoaderCircle size={14} aria-hidden="true" />正在调整这个部件的网格扩展…</p>}
        </> : <small>网格扩展：{expansionHint}</small>}
      </div>}
    </div>}

    {!previewing && adjust}

    <div className="rs-repaint-note">
      <div className="rs-mode-row">
        <span>重画方式</span>
        <div className="rs-segment" role="group" aria-label="重画方式" data-reskin-repaint-mode>
          <button type="button" aria-pressed={partMode === 'template'} disabled={busy} onClick={() => setPartMode('template')}>沿用模板轮廓</button>
          <button type="button" aria-pressed={partMode === 'free'} disabled={busy} onClick={() => setPartMode('free')}>按皮肤全新生成</button>
        </div>
      </div>
      <textarea value={note} disabled={busy} maxLength={300} rows={2} aria-label="修改要求" data-reskin-prompt-input="repaint" placeholder="修改要求（可以不填），比如：拂尘的毛改成金色，手柄改成黑檀木" onChange={(event) => setNote(event.target.value)} />
      <small>{partMode === 'free'
        ? `高度还原模式${chosen.length ? `（已选中 ${freeSelectedCount} 个可自由重画的部件）` : ''}：衣服、手脚、头发、配饰都会去掉原图细节并留白重画（自动稳住手腕、脚踝接口不脱节）${reshaping ? '；武器按参考图换形' : weaponSelected ? '；武器未传参考图时按模板轮廓改色（上传参考图可换形）' : ''}。${hasDesign ? '' : '当前没有三视图，将用角色图/同姿势图生成，配合三视图效果更好。'}`
        : reshaping
          ? '武器会按参考图重画，形状可以和模板不一样；其他部件只能改颜色、材质、花纹和细节，头还可以改发型。'
          : weaponSelected
            ? '未上传武器参考图，武器将沿用模板轮廓重绘颜色、材质和花纹（如需换形请在下方上传参考图）；头还可以改发型。'
            : '只能改颜色、材质、花纹和细节，形状和部件版里的一样；头还可以改发型。'}</small>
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
            <button type="button" className="rs-picture-remove" aria-label="移除参考图" disabled={busy} onClick={clearReference}><X size={14} /></button></figure>
          : <button type="button" className="rs-quiet" disabled={busy} onClick={() => referenceInput.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
        <input ref={referenceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传部件参考图" data-reskin-part-reference-input disabled={busy}
          onChange={(event) => setReference(event.target.files?.[0] ?? null)} />
        <small>{reshaping ? '只对这次重画生效；武器会照这张图画（支持拖入或 Ctrl+V 粘贴）。' : weaponSelected ? '不传参考图时武器按模板轮廓改色；上传武器参考图则会按图换形重画（支持拖入或 Ctrl+V 粘贴）。' : '只对这次重画生效，选中的部件会参考这张图来改（支持拖入或 Ctrl+V 粘贴）。'}</small>
      </div>
    </div>

    {previewPromptsFor && (
      <PromptPreviewBox
        ownerKey={`repaint:${overrideScopeKey}`}
        scope="repaint"
        compact
        items={upcomingPrompts}
        overrides={promptOverrides}
        onChangeOverride={handlePromptOverride}
        reviewImages={repaintReviewImages}
        onReviewProgressChange={setVlmReviewProgress}
        disabled={busy}
        heading="即将发送给生图模型的重画提示词"
        emptyHint="先在上方点选要重画的部件，这里会实时显示即将发送给生图模型的完整中文提示词"
      />
    )}

    <div className="rs-repaint-bar">
      {repaintProgress
        ? <GeneratingInlineStatus active={repaintProgress.active} progress={repaintProgress.progress} elapsedSec={repaintProgress.elapsedSec} />
        : vlmReviewProgress
          ? <VlmReviewingInlineStatus progress={vlmReviewProgress} />
          : <p className="rs-cost">{chosen.length ? `重画这 ${chosen.length} 个部件：发送 ${cost} 次生图请求，约 ${cost} 分钟${fake ? '（离线模拟，不会真正发送）' : ''}` : '先选要重画的部件'}</p>}
      <button type="button" className="rs-quiet rs-repaint-send" data-generating={isRepainting || undefined} disabled={busy || !chosen.length || Boolean(vlmReviewProgress)} onClick={() => void repaint()}>
        {isRepainting
          ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在重画…</>
          : vlmReviewProgress
            ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</>
            : <><Wand2 size={15} />重画选中的部件</>}
      </button>
    </div>
  </section>;
}
