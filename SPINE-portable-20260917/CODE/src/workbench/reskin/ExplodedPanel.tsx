import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, ImagePlus, Layers, LoaderCircle, RotateCcw, Scissors, Upload, X } from 'lucide-react';
import type { ReskinPromptPreviewItem, ReskinReferenceRole } from '../../modules/reskin/promptPreview';
import type { ReskinExplodedView } from '../../modules/reskin/runner';
import { activeModelDisplay, formatClock, GeneratingCanvas, GeneratingInlineStatus, GeneratingOverlay, LiveElapsedClock, VlmReviewingCanvas, VlmReviewingInlineStatus, VlmReviewingOverlay, type ActiveGeneration, type GenerationProgress, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { blobObjectId, PromptPreviewBox } from './PromptPreviewBox';

type Props = {
  exploded: ReskinExplodedView[];
  hasDesign: boolean;
  hasWeapon: boolean;
  busy: boolean;
  fake: boolean;
  errorText: string;
  generatingState?: { active: ActiveGeneration; progress: GenerationProgress | null; elapsedSec?: number; onCancel?: () => void } | null;
  previewPromptFor?: (note: string, hasReference: boolean) => ReskinPromptPreviewItem;
  sentPrompts?: readonly ReskinPromptPreviewItem[];
  onGenerate: (note: string, reference: Blob | null, customPrompt?: string | null) => Promise<boolean>;
  onReplace?: (file: File) => boolean;
  onOpenPaste?: (entry: ReskinExplodedView) => void;
  onZoom?: (src: string, title: string, transparent?: boolean) => void;
  reviewBaseBlobs?: Partial<Record<ReskinReferenceRole, Blob | null | undefined>>;
  onOpenSettings?: () => void;
};

function explodedVersionLabel(list: ReskinExplodedView[], entry: ReskinExplodedView): string {
  if (entry.uploaded) {
    const uploaded = list.filter((item) => item.uploaded);
    return uploaded.length > 1 ? `我上传的 ${uploaded.indexOf(entry) + 1}` : '我上传的';
  }
  const drawn = list.filter((item) => !item.uploaded);
  return `第 ${drawn.indexOf(entry) + 1} 张`;
}

export function ExplodedPanel({ exploded, hasDesign, hasWeapon, busy, fake, errorText, generatingState = null, previewPromptFor, sentPrompts, onGenerate, onReplace, onOpenPaste, onZoom, reviewBaseBlobs, onOpenSettings }: Props) {
  const isGenerating = Boolean(generatingState);
  const generatingModelInfo = generatingState ? activeModelDisplay(generatingState.active) : null;
  const [note, setNote] = useState('');
  const [promptOverrides, setPromptOverrides] = useState<Record<string, string>>({});
  const [vlmReviewProgress, setVlmReviewProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [reference, setReference] = useState<Blob | null>(null);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [draggingRef, setDraggingRef] = useState(false);
  const referenceInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [pickedIndex, setPickedIndex] = useState<number | null>(null);
  const [urls, setUrls] = useState<Record<number, { raw: string; transparent: string }>>({});
  const [open, setOpen] = useState(() => exploded.length > 0 || Boolean(errorText) || isGenerating);

  useEffect(() => {
    if (!reference) { setReferenceUrl(''); return; }
    const url = URL.createObjectURL(reference);
    setReferenceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);

  function clearReference() {
    setReference(null);
    if (referenceInput.current) referenceInput.current.value = '';
  }

  useEffect(() => {
    if (exploded.length > 0 || errorText || isGenerating) setOpen(true);
  }, [exploded.length, errorText, isGenerating]);

  useEffect(() => {
    const made: string[] = [];
    const next: Record<number, { raw: string; transparent: string }> = {};
    for (const entry of exploded) {
      const raw = URL.createObjectURL(entry.raw);
      made.push(raw);
      const transparent = entry.transparent ? URL.createObjectURL(entry.transparent) : '';
      if (transparent) made.push(transparent);
      next[entry.index] = { raw, transparent };
    }
    setUrls(next);
    return () => { for (const url of made) URL.revokeObjectURL(url); };
  }, [exploded]);

  const active = exploded.find((entry) => entry.index === pickedIndex) ?? exploded.at(-1) ?? null;
  const activeUrls = active ? urls[active.index] : null;
  const previewUrl = activeUrls ? (showRaw || !activeUrls.transparent ? activeUrls.raw : activeUrls.transparent) : '';
  const sourceText = `${hasDesign ? '本次的三视图' : '上传的角色图（配合三视图效果更好）'}${hasWeapon ? '和武器图' : ''}`;
  const explodedReviewImages = useMemo(() => ({
    byRole: {
      ...reviewBaseBlobs,
      'reskin-part-reference': reference,
    },
    previousOutputBySlot: active ? { exploded: active.raw } : undefined,
    autoTriggerMode: exploded.length > 0 ? ('on-note-or-manual' as const) : ('immediate' as const),
    hasRedrawIntent: Boolean(note.trim() || reference),
    onOpenSettings,
  }), [reviewBaseBlobs, reference, active, exploded.length, note, onOpenSettings]);

  function downloadBlob(blob: Blob, suffix: string) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `自由拆件图${suffix}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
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

  async function submit() {
    if (busy || vlmReviewProgress) return;
    if (await onGenerate(note, reference, promptOverrides['exploded'])) {
      setNote('');
      setPromptOverrides({});
      clearReference();
    }
  }

  return <section className="rs-step rs-exploded" data-reskin-exploded data-open={open || undefined} aria-label="整张全新自由拆件图"
    onPaste={(event) => {
      if (!open || busy) return;
      const file = [...event.clipboardData.files].find((entry) => entry.type.startsWith('image/'));
      if (!file) return;
      event.preventDefault(); event.nativeEvent.stopPropagation(); setReference(file);
    }}>
    <header className="rs-exploded-head">
      <button type="button" className="rs-exploded-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="rs-exploded-title">
          <Layers size={16} aria-hidden="true" />
          <strong>整张全新自由拆件图</strong>
          {isGenerating && generatingState
            ? <small className="rs-exploded-live"><LoaderCircle size={12} className="rs-spin" aria-hidden="true" />正在生成中{generatingModelInfo ? ` · ${generatingModelInfo.text}` : ''} · {generatingState.elapsedSec !== undefined ? formatClock(generatingState.elapsedSec) : <LiveElapsedClock startedAt={generatingState.active.startedAt} />}</small>
            : <small>{active ? `已生成 ${exploded.length} 张` : '可选 · 独立散件（不绑定原骨骼）'}</small>}
        </span>
        <ChevronDown size={16} className="rs-exploded-chevron" aria-hidden="true" />
      </button>
      {open && active && active.transparent && <div className="rs-segment" role="group" aria-label="拆件图背景">
        <button type="button" aria-pressed={!showRaw} onClick={() => setShowRaw(false)}>透明底</button>
        <button type="button" aria-pressed={showRaw} onClick={() => setShowRaw(true)}>原图</button>
      </div>}
    </header>

    {open && <div className="rs-exploded-body">
      <p className="rs-mode-hint">将按{sourceText}直接拆出全套独立部件，不拘泥原模板拆件数量和形状；生成后可点击「拆件贴回槽位」挑块贴回当前 Spine，或下载散件供美术参考与自绑骨骼，也会随 Spine 压缩包一起打包。</p>
      {errorText && <p className="rs-notice" role="status">上次生成没有完成：{errorText}</p>}

      {active && previewUrl ? <div className="rs-exploded-preview rs-image-frame" data-raw={showRaw || !active.transparent || undefined}>
        <img
          key={previewUrl}
          src={previewUrl}
          alt={showRaw || !active.transparent ? '自由拆件图原图' : '自由拆件图透明底预览'}
          className={`rs-image-reveal${onZoom ? ' rs-zoomable' : ''}`}
          title={onZoom ? '点击查看大图' : undefined}
          data-reskin-exploded-image
          onClick={onZoom && !isGenerating && !vlmReviewProgress ? () => onZoom(previewUrl, showRaw || !active.transparent ? '自由拆件图（原图）' : '自由拆件图（透明底）', !(showRaw || !active.transparent)) : undefined}
        />
        {isGenerating && generatingState
          ? <GeneratingOverlay active={generatingState.active} progress={generatingState.progress} elapsedSec={generatingState.elapsedSec} compact onCancel={generatingState.onCancel} />
          : vlmReviewProgress
            ? <VlmReviewingOverlay progress={vlmReviewProgress} subject="自由拆件图" compact />
            : null}
      </div> : isGenerating && generatingState ? (
        <GeneratingCanvas active={generatingState.active} progress={generatingState.progress} elapsedSec={generatingState.elapsedSec} compact className="rs-gen-exploded-slot" onCancel={generatingState.onCancel} />
      ) : vlmReviewProgress ? (
        <VlmReviewingCanvas progress={vlmReviewProgress} subject="自由拆件图" compact className="rs-gen-exploded-slot" />
      ) : null}

      {exploded.length > 1 && <div className="rs-versions" role="group" aria-label="选择拆件图版本">
        <span>{exploded.some((entry) => entry.uploaded) ? `共 ${exploded.length} 张：` : `画过 ${exploded.length} 张：`}</span>
        {exploded.map((entry) => (
          <button key={entry.index} type="button" aria-pressed={active?.index === entry.index} disabled={busy} onClick={() => setPickedIndex(entry.index)}>
            {explodedVersionLabel(exploded, entry)}
          </button>
        ))}
      </div>}

      {active && <div className="rs-exploded-downloads">
        {onOpenPaste && <button type="button" className="rs-send rs-exploded-paste-btn" data-reskin-exploded-paste disabled={busy} title="自动切出所有独立散件，点选并对齐贴回原模板槽位（不发请求）" onClick={() => onOpenPaste(active)}><Scissors size={15} />拆件贴回槽位</button>}
        {active.transparent && <button type="button" className="rs-quiet" data-reskin-exploded-download disabled={busy} onClick={() => downloadBlob(active.transparent!, '')}><Download size={15} />下载透明拆件图 PNG</button>}
        <button type="button" className="rs-quiet" data-reskin-exploded-download-raw disabled={busy} onClick={() => downloadBlob(active.raw, '-原图')}><Download size={15} />下载原图 PNG</button>
      </div>}

      <div className="rs-repaint-note">
        <textarea value={note} disabled={busy} maxLength={300} rows={2} aria-label="自由拆件图修改要求" data-reskin-prompt-input="exploded"
          placeholder="拆件要求（可以不填），比如：裙摆拆成前中后三片，披风和发饰流苏单独分开"
          onChange={(event) => setNote(event.target.value)} />
        <div className="rs-part-reference" data-dragging={draggingRef || undefined}
          onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) setDraggingRef(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingRef(false); }}
          onDrop={(event) => {
            event.preventDefault(); event.stopPropagation(); setDraggingRef(false);
            const file = [...(event.dataTransfer?.files ?? [])].find((entry) => entry.type.startsWith('image/'));
            if (file && !busy) setReference(file);
          }}>
          {referenceUrl
            ? <figure><img src={referenceUrl} alt="拆件参考图" data-reskin-exploded-reference-preview />
              <button type="button" className="rs-picture-remove" aria-label="移除拆件参考图" disabled={busy} onClick={clearReference}><X size={14} /></button></figure>
            : <button type="button" className="rs-quiet" data-reskin-exploded-reference disabled={busy} onClick={() => referenceInput.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
          <input ref={referenceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传拆件参考图" data-reskin-exploded-reference-input disabled={busy}
            onChange={(event) => { setReference(event.target.files?.[0] ?? null); event.target.value = ''; }} />
          <small>只对这次生成生效，可上传参考图补充拆件结构或细节（支持拖入或 Ctrl+V 粘贴）。</small>
        </div>
      </div>

      {previewPromptFor && (
        <PromptPreviewBox
          ownerKey={`exploded:${active?.index ?? 'new'}:${blobObjectId(reference)}`}
          scope="exploded"
          compact
          items={[previewPromptFor(note, Boolean(reference))]}
          sentItems={sentPrompts}
          overrides={promptOverrides}
          onChangeOverride={handlePromptOverride}
          reviewImages={explodedReviewImages}
          onReviewProgressChange={setVlmReviewProgress}
          disabled={busy}
          heading="即将发送给生图模型的拆件提示词"
          sentTabLabel="已发送拆件提示词"
        />
      )}

      <div className="rs-repaint-bar">
        {isGenerating && generatingState
          ? <GeneratingInlineStatus active={generatingState.active} progress={generatingState.progress} elapsedSec={generatingState.elapsedSec} />
          : vlmReviewProgress
            ? <VlmReviewingInlineStatus progress={vlmReviewProgress} />
            : <p className="rs-cost">{active ? '再画一张' : '生成'}将发送 1 次生图请求，约 1 分钟{onReplace ? '；直接替换不发请求' : ''}{fake ? '（离线模拟，不会真正发送）' : ''}</p>}
        {onReplace && <>
          <button type="button" className="rs-quiet" data-reskin-exploded-replace aria-label="直接替换自由拆件图" disabled={busy || Boolean(vlmReviewProgress)} title="直接上传本地拆件图（不发请求，支持透明底或纯色底自动抠图）" onClick={() => replaceInput.current?.click()}>
            <Upload size={15} />直接替换
          </button>
          <input ref={replaceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换自由拆件图" data-reskin-exploded-replace-input disabled={busy}
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) { setPickedIndex(null); onReplace(file); } }} />
        </>}
        <button type="button" className="rs-quiet rs-repaint-send" data-reskin-exploded-generate data-generating={isGenerating || undefined} disabled={busy || Boolean(vlmReviewProgress)} onClick={() => void submit()}>
          {isGenerating || vlmReviewProgress ? <LoaderCircle size={15} className="rs-spin" aria-hidden="true" /> : active ? <RotateCcw size={15} /> : <Layers size={15} />}
          {isGenerating ? '正在生成…' : vlmReviewProgress ? 'AI 审稿中…' : active ? '再画一张拆件图' : '生成自由拆件图'}
        </button>
      </div>
    </div>}
  </section>;
}
