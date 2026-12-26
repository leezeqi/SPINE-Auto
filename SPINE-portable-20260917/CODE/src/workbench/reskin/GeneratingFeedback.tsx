import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, Eye, LoaderCircle, Sparkles, X, XCircle } from 'lucide-react';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import type { ReskinStage } from '../../modules/reskin/runner';
import { extractProviderFromModelTitle } from './ModelSourceSelect';
import { PromptPreviewBox } from './PromptPreviewBox';

export type GenerationKind = 'prepare' | 'design' | 'pose' | 'generate' | 'repaint' | 'exploded';

export type GenerationProgress = {
  stage: ReskinStage;
  detail?: { sheet: number; of: number };
};

export type ActiveGeneration = {
  kind: GenerationKind;
  startedAt: number;
  title: string;
  subject: string;
  redraw: boolean;
  expectedRequests: number;
  regions?: string[];
  fake?: boolean;
  modelName?: string;
  modelDetail?: string;
  modelTitle?: string;
  autoAdvance?: boolean;
  autoStopping?: boolean;
  autoStepText?: string;
};

/** Returns display text and tooltip for the model currently being called, or null for local-only / offline steps. */
export function activeModelDisplay(active: ActiveGeneration): { text: string; title: string } | null {
  if (active.kind === 'prepare' || active.fake || !active.modelName) return null;
  const provider = extractProviderFromModelTitle(active.modelTitle);
  const text = [active.modelName, provider, active.modelDetail].filter(Boolean).join(' · ');
  return { text, title: active.modelTitle ?? `当前调用模型：${active.modelName}` };
}

export type GenerationOutcome = {
  id: number;
  tone: 'done' | 'warn' | 'cancelled';
  title: string;
  detail?: string;
  kind: GenerationKind;
};

/** Live elapsed seconds since `startedAt`, ticking cleanly once per second while an operation is active. */
export function useElapsedSeconds(startedAt: number | null): number {
  const [elapsed, setElapsed] = useState(() => (startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0));
  useEffect(() => {
    if (startedAt == null) {
      setElapsed((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const update = () => {
      const next = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      setElapsed((prev) => (prev === next ? prev : next));
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return elapsed;
}

/** Self-contained leaf clock (`MM:SS`) so ticking elapsed seconds never re-renders large parent pages. */
export function LiveElapsedClock({ startedAt }: { startedAt: number }) {
  const elapsedSec = useElapsedSeconds(startedAt);
  return <>{formatClock(elapsedSec)}</>;
}

/** MM:SS clock string for live timers (rendered with tabular-nums). */
export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Human-friendly elapsed duration for completion feedback, e.g. 「42 秒」 or 「1 分 18 秒」. */
export function formatDurationMs(ms: number): string {
  const secs = Math.max(0, Math.round(ms / 1000));
  if (secs < 1) return '不到 1 秒';
  if (secs < 60) return `${secs} 秒`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return rem ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
}

export type GenerationCopy = {
  badge: string;
  headline: string;
  stepText: string;
  subtext: string;
  estimateText: string;
  /** Progress floor (0..100) for stepped visual feedback, or null for pure indeterminate shimmer. */
  progressFloor: number | null;
};

export function describeGeneration(
  active: ActiveGeneration,
  progress: GenerationProgress | null,
  elapsedSec: number,
): GenerationCopy {
  const stage = progress?.stage ?? 'preparing';
  const detail = progress?.detail;

  let badge = '生成中';
  let headline = `正在生成${active.subject}`;
  let stepText = detail ? `第 ${detail.sheet}/${detail.of} 次请求` : '准备发送请求';
  let progressFloor: number | null = null;

  if (active.kind === 'prepare') {
    badge = '准备中';
    headline = '正在整理部件版';
    stepText = '本地提取与排版';
  } else if (stage === 'queued') {
    badge = '排队中';
    headline = `等待并发槽位，即将生成${active.subject}`;
    stepText = detail ? `第 ${detail.sheet}/${detail.of} 次请求 · 排队中` : '排队等待发送';
    progressFloor = 5;
  } else if (stage === 'preparing') {
    badge = '准备中';
    headline = active.redraw ? `正在准备重新生成${active.subject}` : `正在准备生成${active.subject}`;
    stepText = '准备发送请求';
    progressFloor = 8;
  } else if (stage === 'processing') {
    badge = '贴回中';
    headline = '生图已返回，正在切分并贴回部件';
    stepText = '最后一步处理';
    progressFloor = 88;
  } else if (stage === 'repainting') {
    badge = '重画中';
    headline = `正在重画${active.subject}`;
    stepText = detail ? `第 ${detail.sheet}/${detail.of} 次重画请求` : '正在发送重画请求';
    if (detail && detail.of > 0) progressFloor = Math.round(((detail.sheet - 0.6) / detail.of) * 85);
  } else {
    badge = '生成中';
    headline = active.redraw ? `正在重新生成${active.subject}` : `正在生成${active.subject}`;
    stepText = detail
      ? `第 ${detail.sheet}/${detail.of} 次生图请求`
      : active.expectedRequests > 0
        ? `共 ${active.expectedRequests} 次生图请求 · 准备发送`
        : '正在连接生图模型';
    if (detail && detail.of > 0) progressFloor = Math.round(((detail.sheet - 0.65) / detail.of) * 84);
  }

  const estimateText = active.kind === 'prepare'
    ? '本地处理，约需几秒'
    : active.fake
      ? '离线模拟，不会发送请求'
      : active.expectedRequests > 1
        ? `预计约 ${active.expectedRequests} 分钟`
        : '通常约 1 分钟';

  let subtext = '模型正在绘制中，完成后会自动展示结果';
  if (active.kind === 'prepare') {
    subtext = '正在提取模板部件并排版，不会发送生图请求';
  } else if (stage === 'queued') {
    subtext = '当前并发数已满，前序请求完成后会自动开始；可在左侧调高并发数或切去处理其他任务';
  } else if (stage === 'processing') {
    subtext = '图片已全部收到，正在抠图、对齐并更新角色预览';
  } else if (active.fake) {
    subtext = '离线模拟生成中，完成后会自动进入下一步';
  } else if (elapsedSec >= 90) {
    subtext = '本次耗时较长，仍在等待模型返回图片，请耐心等待或点击取消';
  } else if (active.kind === 'generate' && active.expectedRequests > 1) {
    subtext = `将依次完成 ${active.expectedRequests} 次生图并自动贴回，无需手动刷新`;
  } else if (active.kind === 'repaint') {
    subtext = '仅重画选中的部件，其余部件保持不变，完成后可随时撤销';
  }
  if (active.autoAdvance && stage !== 'queued') {
    subtext = `${active.autoStepText ? `${active.autoStepText} · ` : ''}自动直出模式：完成后会自动推进到贴回预览，随时可点「转为分步把关」`;
  } else if (active.autoStopping) {
    subtext = '已请求转为分步把关：当前这步完成后会停下来等你确认';
  }

  return { badge, headline, stepText, subtext, estimateText, progressFloor };
}

type VisualProps = {
  active: ActiveGeneration;
  progress: GenerationProgress | null;
  elapsedSec?: number;
  compact?: boolean;
  className?: string;
  onCancel?: () => void;
  onPauseAuto?: () => void;
};

/** Quantizes a 0..100 progress floor to a 10% bucket for pure-CSS width without inline styles (strict CSP). */
function progressBucket(pct: number | null): number | undefined {
  if (pct == null) return undefined;
  return Math.max(10, Math.min(90, Math.round(pct / 10) * 10));
}

/** Centered animated generating card shared by both empty canvas placeholders and image overlays. */
function GeneratingCard({ active, progress, elapsedSec: externalElapsed, compact = false, onCancel, onPauseAuto }: Omit<VisualProps, 'className'>) {
  const liveElapsed = useElapsedSeconds(externalElapsed === undefined ? active.startedAt : null);
  const elapsedSec = externalElapsed ?? liveElapsed;
  const copy = describeGeneration(active, progress, elapsedSec);
  const bucket = progressBucket(copy.progressFloor);
  const modelInfo = activeModelDisplay(active);
  return (
    <div className="rs-gen-card" data-compact={compact || undefined}>
      <div className="rs-gen-orb" aria-hidden="true">
        <span className="rs-gen-ring rs-gen-ring-outer" />
        <span className="rs-gen-ring rs-gen-ring-inner" />
        <Sparkles size={compact ? 16 : 20} className="rs-gen-spark" />
      </div>
      <div className="rs-gen-pill">
        <span className="rs-pulse-dot" aria-hidden="true" />
        <span>{copy.badge}</span>
        <span className="rs-gen-pill-sep" aria-hidden="true">·</span>
        <span>{copy.stepText}</span>
        {active.autoAdvance && <>
          <span className="rs-gen-pill-sep" aria-hidden="true">·</span>
          <span>自动直出</span>
        </>}
      </div>
      <strong className="rs-gen-headline">{copy.headline}</strong>
      {modelInfo && (
        <div className="rs-gen-model" data-reskin-generating-model title={modelInfo.title}>
          <Cpu size={compact ? 11 : 12} aria-hidden="true" />
          <span>{modelInfo.text}</span>
        </div>
      )}
      <div className="rs-gen-bar" aria-hidden="true">
        {bucket !== undefined && <span className="rs-gen-bar-floor" data-pct={bucket} />}
        <span className="rs-gen-bar-flow" />
      </div>
      <div className="rs-gen-meta">
        <span className="rs-gen-clock">已用时 {formatClock(elapsedSec)}</span>
        <span aria-hidden="true">·</span>
        <span>{copy.estimateText}</span>
      </div>
      {!compact && <p className="rs-gen-sub">{copy.subtext}</p>}
      {!compact && (onCancel || (active.autoAdvance && onPauseAuto)) && (
        <div className="rs-gen-card-actions">
          {active.autoAdvance && onPauseAuto && (
            <button type="button" className="rs-quiet" data-reskin-pause-auto onClick={onPauseAuto}>
              转为分步把关
            </button>
          )}
          {onCancel && (
            <button type="button" className="rs-quiet rs-gen-cancel" onClick={onCancel}>
              取消生成
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Shimmering placeholder canvas when no generated picture exists yet (e.g. pose empty slot, initial design, sheets generating). */
export function GeneratingCanvas({ active, progress, elapsedSec, compact = false, className = '', onCancel, onPauseAuto }: VisualProps) {
  return (
    <div
      className={`rs-gen-canvas${className ? ` ${className}` : ''}`}
      data-reskin-generating={active.kind}
      data-compact={compact || undefined}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="rs-gen-shimmer" aria-hidden="true" />
      <div className="rs-gen-scan" aria-hidden="true" />
      <GeneratingCard active={active} progress={progress} elapsedSec={elapsedSec} compact={compact} onCancel={onCancel} onPauseAuto={onPauseAuto} />
    </div>
  );
}

/** Translucent frosted-glass shimmer overlay placed over an existing image or preview during redraw/repaint. */
export function GeneratingOverlay({ active, progress, elapsedSec, compact = false, className = '', onCancel, onPauseAuto }: VisualProps) {
  return (
    <div
      className={`rs-gen-overlay${className ? ` ${className}` : ''}`}
      data-reskin-generating={active.kind}
      data-compact={compact || undefined}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="rs-gen-shimmer" aria-hidden="true" />
      <div className="rs-gen-scan" aria-hidden="true" />
      <GeneratingCard active={active} progress={progress} elapsedSec={elapsedSec} compact={compact} onCancel={onCancel} onPauseAuto={onPauseAuto} />
    </div>
  );
}

/** Live inline status strip replacing future-tense cost copy inside action bars while generating. */
export function GeneratingInlineStatus({
  active,
  progress,
  elapsedSec: externalElapsed,
}: {
  active: ActiveGeneration;
  progress: GenerationProgress | null;
  elapsedSec?: number;
}) {
  const liveElapsed = useElapsedSeconds(externalElapsed === undefined ? active.startedAt : null);
  const elapsedSec = externalElapsed ?? liveElapsed;
  const copy = describeGeneration(active, progress, elapsedSec);
  const modelInfo = activeModelDisplay(active);
  return (
    <p className="rs-cost rs-gen-inline" data-reskin-generating-inline={active.kind} role="status" aria-live="polite">
      <LoaderCircle size={14} className="rs-spin" aria-hidden="true" />
      <span className="rs-gen-inline-text">
        <strong>{copy.headline}</strong>
        <span>（{copy.stepText}）</span>
      </span>
      {modelInfo && (
        <span className="rs-gen-inline-model" data-reskin-generating-model title={modelInfo.title}>
          <Cpu size={12} aria-hidden="true" />
          <span>{modelInfo.text}</span>
        </span>
      )}
      <span className="rs-gen-inline-clock">已用时 {formatClock(elapsedSec)}</span>
    </p>
  );
}

/** Full-width generating stage shown when no step view is mounted (startDesign, prepare, or sheets → generated). */
export function GeneratingStage({
  active,
  progress,
  elapsedSec: externalElapsed,
  inputSheets,
  activePrompts,
  onCancel,
  onPauseAuto,
}: {
  active: ActiveGeneration;
  progress: GenerationProgress | null;
  elapsedSec?: number;
  inputSheets?: Array<{ original: string }>;
  activePrompts?: readonly ReskinPromptPreviewItem[];
  onCancel?: () => void;
  onPauseAuto?: () => void;
}) {
  const liveElapsed = useElapsedSeconds(externalElapsed === undefined ? active.startedAt : null);
  const elapsedSec = externalElapsed ?? liveElapsed;
  const copy = describeGeneration(active, progress, elapsedSec);
  const modelInfo = activeModelDisplay(active);
  const hasSheetPairs = active.kind === 'generate' && Boolean(inputSheets?.length);
  return (
    <section className="rs-step-stack" data-reskin-generating-stage={active.kind} aria-label={copy.headline}>
      <div className="rs-stage-card rs-gen-stage-card">
        <header className="rs-stage-head">
          <div className="rs-gen-stage-title">
            <h2 className="rs-step-title">{active.title}</h2>
            <span className="rs-gen-live-badge">
              <span className="rs-pulse-dot" aria-hidden="true" />
              {copy.badge} · {formatClock(elapsedSec)}
            </span>
            {modelInfo && (
              <span className="rs-gen-model-badge" data-reskin-generating-model title={modelInfo.title}>
                <Cpu size={12} aria-hidden="true" />
                <span className="rs-gen-model-prefix">模型</span>
                <span className="rs-gen-model-name">{modelInfo.text}</span>
              </span>
            )}
          </div>
          <small>{copy.stepText} · {copy.estimateText}</small>
        </header>

        {hasSheetPairs ? (
          <>
            <div className="rs-gen-stage-banner" role="status" aria-live="polite">
              <div className="rs-gen-stage-banner-row">
                <LoaderCircle size={16} className="rs-spin" aria-hidden="true" />
                <strong>{copy.headline}</strong>
                <span>{copy.subtext}</span>
                {active.autoAdvance && onPauseAuto && <button type="button" className="rs-quiet" data-reskin-pause-auto onClick={onPauseAuto}>转为分步把关</button>}
                {onCancel && <button type="button" className="rs-quiet rs-gen-stage-cancel" onClick={onCancel}>取消生成</button>}
              </div>
              <div className="rs-gen-bar rs-gen-bar-wide" aria-hidden="true">
                {progressBucket(copy.progressFloor) !== undefined && (
                  <span className="rs-gen-bar-floor" data-pct={progressBucket(copy.progressFloor)} />
                )}
                <span className="rs-gen-bar-flow" />
              </div>
            </div>
            <div className="rs-sheet-pairs">
              {inputSheets!.map((sheet, index) => (
                <div key={sheet.original || index} className="rs-sheet-pair">
                  <figure>
                    <img src={sheet.original} alt={`部件版 ${index + 1} 输入底图`} />
                    <figcaption>部件版 {index + 1} · 输入底图</figcaption>
                  </figure>
                  <figure>
                    <GeneratingCanvas
                      active={active}
                      progress={progress}
                      elapsedSec={elapsedSec}
                      compact
                      className="rs-gen-sheet-slot"
                    />
                    <figcaption>部件版 {index + 1} · {copy.badge}…</figcaption>
                  </figure>
                </div>
              ))}
            </div>
          </>
        ) : (
          <GeneratingCanvas
            active={active}
            progress={progress}
            elapsedSec={elapsedSec}
            className="rs-gen-stage-canvas"
            onCancel={onCancel}
            onPauseAuto={onPauseAuto}
          />
        )}
        {activePrompts && activePrompts.length > 0 && (
          <div className="rs-gen-prompt-wrap">
            <PromptPreviewBox
              scope="generating-live"
              items={activePrompts}
              heading="本次发送给生图模型的提示词"
            />
          </div>
        )}
      </div>
    </section>
  );
}

/** Crisp, dismissible completion / cancellation notice so the user clearly knows image generation has ended. */
export function OutcomeBanner({ outcome, onDismiss }: { outcome: GenerationOutcome; onDismiss: () => void }) {
  return (
    <div className="rs-outcome" data-tone={outcome.tone} data-reskin-outcome={outcome.kind} role="status" aria-live="polite">
      <span className="rs-outcome-icon" aria-hidden="true">
        {outcome.tone === 'done'
          ? <CheckCircle2 size={18} />
          : outcome.tone === 'warn'
            ? <AlertTriangle size={18} />
            : <XCircle size={18} />}
      </span>
      <div className="rs-outcome-copy">
        <strong>{outcome.title}</strong>
        {outcome.detail && <span>{outcome.detail}</span>}
      </div>
      <button type="button" className="rs-outcome-close" aria-label="关闭提示" onClick={onDismiss}>
        <X size={15} />
      </button>
    </div>
  );
}

export type VlmReviewLiveProgress = {
  active: true;
  startedAt: number;
  doneCount: number;
  totalCount: number;
  currentTabLabel: string;
  modelLabel: string;
  skip: () => void;
};

function VlmReviewCard({
  progress,
  subject,
  compact = false,
}: {
  progress: VlmReviewLiveProgress;
  subject: string;
  compact?: boolean;
}) {
  const elapsedSec = useElapsedSeconds(progress.startedAt);
  const stepNum = Math.min(progress.totalCount, progress.doneCount + 1);
  const pct = progress.totalCount > 1
    ? Math.max(15, Math.min(90, Math.round(((progress.doneCount + 0.45) / progress.totalCount) * 90)))
    : 40;
  const bucket = progressBucket(pct);
  const stepText = progress.totalCount > 1
    ? `第 ${stepNum}/${progress.totalCount} 条（${progress.currentTabLabel}）`
    : '看图核查与优化提示词';

  return (
    <div className="rs-gen-card rs-vlm-stage-card" data-compact={compact || undefined}>
      <div className="rs-gen-orb" aria-hidden="true">
        <span className="rs-gen-ring rs-gen-ring-outer" />
        <span className="rs-gen-ring rs-gen-ring-inner" />
        <Eye size={compact ? 16 : 20} className="rs-gen-spark" />
      </div>
      <div className="rs-gen-pill">
        <span className="rs-pulse-dot" aria-hidden="true" />
        <span>AI 审稿中</span>
        <span className="rs-gen-pill-sep" aria-hidden="true">·</span>
        <span>{stepText}</span>
      </div>
      <strong className="rs-gen-headline">视觉 AI 正在审核优化{subject}提示词</strong>
      {progress.modelLabel && (
        <div className="rs-gen-model" data-reskin-vlm-review-model title={`当前视觉审稿模型：${progress.modelLabel}`}>
          <Cpu size={compact ? 11 : 12} aria-hidden="true" />
          <span>{progress.modelLabel}</span>
        </div>
      )}
      <div className="rs-gen-bar" aria-hidden="true">
        {bucket !== undefined && <span className="rs-gen-bar-floor" data-pct={bucket} />}
        <span className="rs-gen-bar-flow" />
      </div>
      <div className="rs-gen-meta">
        <span className="rs-gen-clock">已用时 {formatClock(elapsedSec)}</span>
        <span aria-hidden="true">·</span>
        <span>通常约 3～8 秒 · 完成后自动解锁生图按钮</span>
      </div>
      {!compact && (
        <p className="rs-gen-sub">
          正在对照参考图排查手持物串扰、跨槽位服装冲突与朝向细节；没问题将保持原提示词，发现隐患会自动优化并供你二次编辑
        </p>
      )}
      <div className="rs-gen-card-actions">
        <button type="button" className="rs-quiet" data-reskin-vlm-skip onClick={progress.skip}>
          跳过本次审稿，直接可生图
        </button>
      </div>
    </div>
  );
}

/** Shimmering canvas placeholder shown inside empty image frames (e.g. Pose empty slot) while VLM is reviewing prompts. */
export function VlmReviewingCanvas({
  progress,
  subject,
  compact = false,
  className = '',
}: {
  progress: VlmReviewLiveProgress;
  subject: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`rs-gen-canvas rs-vlm-canvas${className ? ` ${className}` : ''}`}
      data-reskin-vlm-reviewing="canvas"
      data-compact={compact || undefined}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="rs-gen-shimmer" aria-hidden="true" />
      <div className="rs-gen-scan" aria-hidden="true" />
      <VlmReviewCard progress={progress} subject={subject} compact={compact} />
    </div>
  );
}

/** Frosted-glass shimmer overlay shown over existing images when VLM is reviewing a redraw prompt. */
export function VlmReviewingOverlay({
  progress,
  subject,
  compact = false,
  className = '',
}: {
  progress: VlmReviewLiveProgress;
  subject: string;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`rs-gen-overlay rs-vlm-overlay${className ? ` ${className}` : ''}`}
      data-reskin-vlm-reviewing="overlay"
      data-compact={compact || undefined}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="rs-gen-shimmer" aria-hidden="true" />
      <div className="rs-gen-scan" aria-hidden="true" />
      <VlmReviewCard progress={progress} subject={subject} compact={compact} />
    </div>
  );
}

/** Wide animated progress banner shown at the top of multi-sheet stages (Step 3 部件版) while VLM reviews sheet prompts. */
export function VlmReviewingStageBanner({
  progress,
  subject = '部件版',
}: {
  progress: VlmReviewLiveProgress;
  subject?: string;
}) {
  const elapsedSec = useElapsedSeconds(progress.startedAt);
  const stepNum = Math.min(progress.totalCount, progress.doneCount + 1);
  const pct = progress.totalCount > 1
    ? Math.max(15, Math.min(90, Math.round(((progress.doneCount + 0.45) / progress.totalCount) * 90)))
    : 40;
  const bucket = progressBucket(pct);
  return (
    <div className="rs-gen-stage-banner rs-vlm-stage-banner" data-reskin-vlm-reviewing="banner" role="status" aria-live="polite">
      <div className="rs-gen-stage-banner-row">
        <LoaderCircle size={16} className="rs-spin" aria-hidden="true" />
        <strong>视觉 AI 正在审核优化{subject}提示词</strong>
        <span>
          {progress.totalCount > 1
            ? `第 ${stepNum}/${progress.totalCount} 条（${progress.currentTabLabel}）`
            : '正在看图排查冲突'}
          {progress.modelLabel ? ` · ${progress.modelLabel}` : ''}
          {` · 已用时 ${formatClock(elapsedSec)}（审稿完成后自动解锁开始生成按钮）`}
        </span>
        <button type="button" className="rs-quiet" data-reskin-vlm-skip onClick={progress.skip}>
          跳过本次审稿
        </button>
      </div>
      <div className="rs-gen-bar rs-gen-bar-wide" aria-hidden="true">
        {bucket !== undefined && <span className="rs-gen-bar-floor" data-pct={bucket} />}
        <span className="rs-gen-bar-flow" />
      </div>
    </div>
  );
}

/** Compact live progress line for narrow action bars (Composer / Repaint / Exploded) while VLM is reviewing. */
export function VlmReviewingInlineStatus({
  progress,
}: {
  progress: VlmReviewLiveProgress;
}) {
  const elapsedSec = useElapsedSeconds(progress.startedAt);
  const stepNum = Math.min(progress.totalCount, progress.doneCount + 1);
  return (
    <p className="rs-cost rs-gen-inline rs-vlm-inline" data-reskin-vlm-reviewing="inline" role="status" aria-live="polite">
      <LoaderCircle size={14} className="rs-spin" aria-hidden="true" />
      <span className="rs-gen-inline-text">
        <strong>视觉 AI 正在看图审稿优化</strong>
        <span>
          （{progress.totalCount > 1 ? `第 ${stepNum}/${progress.totalCount} 条` : '完成后自动解锁生图按钮'}）
        </span>
      </span>
      <span className="rs-gen-inline-clock">已用时 {formatClock(elapsedSec)}</span>
      <button type="button" className="rs-prompt-mini-btn" data-reskin-vlm-skip onClick={progress.skip}>
        跳过
      </button>
    </p>
  );
}
