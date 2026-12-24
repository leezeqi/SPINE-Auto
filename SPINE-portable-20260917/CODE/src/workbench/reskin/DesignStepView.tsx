import type { ReactNode, RefObject } from 'react';
import { ArrowRight, Download, ImagePlus, LoaderCircle, RotateCcw, Undo2, Upload, X, Zap } from 'lucide-react';
import { earlyFailure } from '../../modules/reskin/messages';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import type { ReskinRunView } from '../../modules/reskin/runner';
import {
  GeneratingCanvas,
  GeneratingOverlay,
  LiveElapsedClock,
  VlmReviewingCanvas,
  VlmReviewingInlineStatus,
  VlmReviewingOverlay,
  type ActiveGeneration,
  type GenerationProgress,
  type VlmReviewLiveProgress,
} from './GeneratingFeedback';
import { PromptPreviewBox, type PromptReviewImageMap } from './PromptPreviewBox';
import type { StepTarget } from './RunSteps';
import { firstImage, type ViewUrls } from './reskinPrefs';

export function DesignStepView({
  activeView,
  urls,
  runName,
  runFullTitle,
  skinBadge,
  styleBox,
  designGenerating,
  currentActiveGen,
  currentProgress,
  activeModelSuffix,
  stepVlmProgress,
  earlyUrl,
  earlyChoice,
  earlyIndex,
  activeEarlyBlob,
  earlyNote,
  earlyRefUrl,
  earlyRefDragging,
  earlyRefInput,
  earlyReplaceInput,
  designUpcomingPrompt,
  designSentPrompts,
  runDraftPrompts,
  designReviewImages,
  panelBusy,
  canCancel,
  isAutoAdvance,
  hasGenerated,
  hasCompletedOnce,
  fakeSuffix,
  onCancelRun,
  onPauseAuto,
  onOpenLightbox,
  onDownloadBlob,
  onSetEarlyNote,
  onSetDragging,
  onChooseEarlyRef,
  onClearEarlyRef,
  onDraftPromptChange,
  onVlmProgressChange,
  onJumpToStep,
  onBackToComposer,
  onDrawEarly,
  onReplaceEarly,
  onAutoContinue,
  onAcceptDesign,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName: string;
  runFullTitle: string;
  skinBadge: ReactNode;
  styleBox: ReactNode;
  designGenerating: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  activeModelSuffix: string;
  stepVlmProgress: VlmReviewLiveProgress | null;
  earlyUrl: string;
  earlyChoice: ReactNode;
  earlyIndex: number | undefined;
  activeEarlyBlob: Blob | null;
  earlyNote: string;
  earlyRefUrl: string;
  earlyRefDragging: boolean;
  earlyRefInput: RefObject<HTMLInputElement | null>;
  earlyReplaceInput: RefObject<HTMLInputElement | null>;
  designUpcomingPrompt: ReskinPromptPreviewItem | null;
  designSentPrompts: readonly ReskinPromptPreviewItem[];
  runDraftPrompts: Readonly<Record<string, string>> | undefined;
  designReviewImages: PromptReviewImageMap;
  panelBusy: boolean;
  canCancel: boolean;
  isAutoAdvance: boolean;
  hasGenerated: boolean;
  hasCompletedOnce: boolean;
  fakeSuffix: string;
  onCancelRun: () => void;
  onPauseAuto: () => void;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onSetEarlyNote: (text: string) => void;
  onSetDragging: (dragging: boolean) => void;
  onChooseEarlyRef: (file: Blob | null) => void;
  onClearEarlyRef: () => void;
  onDraftPromptChange: (slotKey: string, next: string | null) => void;
  onVlmProgressChange: (progress: VlmReviewLiveProgress | null) => void;
  onJumpToStep: (target: StepTarget) => void;
  onBackToComposer: () => void;
  onDrawEarly: () => void;
  onReplaceEarly: (file: File) => void;
  onAutoContinue: () => void;
  onAcceptDesign: (index: number | undefined) => void;
}) {
  return (
    <section className="rs-step-stack" data-reskin-step="design" aria-label="三视图">
      <div className="rs-stage-card">
        <header className="rs-stage-head">
          <div className="rs-stage-title-row">
            <h2 className="rs-step-title">{runName} · 三视图</h2>
            {skinBadge}
          </div>
          <small>{designGenerating && currentActiveGen ? <>正在生成新的三视图{activeModelSuffix} · 已用时 <LiveElapsedClock startedAt={currentActiveGen.startedAt} /></> : stepVlmProgress ? '视觉 AI 正在看图审核优化重画提示词，完成后自动解锁重画按钮' : '确认三视图造型后再生成同姿势图'}</small>
        </header>
        {urls.design && earlyFailure(activeView.record, 'design') && <p className="rs-notice" role="status">这次没画成：{earlyFailure(activeView.record, 'design')}下面是上一张三视图，可以再画一次。</p>}
        <div className="rs-design rs-image-frame">{earlyUrl
          ? <>
            <img key={earlyUrl} src={earlyUrl} alt="三视图" className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!designGenerating && !stepVlmProgress) onOpenLightbox(earlyUrl, `${runFullTitle} · 三视图`); }} />
            {designGenerating && currentActiveGen
              ? <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
              : stepVlmProgress
                ? <VlmReviewingOverlay progress={stepVlmProgress} subject="三视图重画" />
                : null}
          </>
          : designGenerating && currentActiveGen
            ? <GeneratingCanvas active={currentActiveGen} progress={currentProgress} className="rs-gen-design-slot" onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
            : stepVlmProgress
              ? <VlmReviewingCanvas progress={stepVlmProgress} subject="三视图" className="rs-gen-design-slot" />
              : <p className="rs-notice">三视图没有画成{earlyFailure(activeView.record, 'design') ? `：${earlyFailure(activeView.record, 'design')}` : '。'}可以再画一次，或者返回修改。</p>}</div>
      </div>
      <div className="rs-side-card rs-stack-controls"
        onPaste={(event) => {
          const file = firstImage(event.clipboardData?.files);
          if (!file || panelBusy) return;
          event.preventDefault(); event.nativeEvent.stopPropagation(); onChooseEarlyRef(file);
        }}>
        <div className="rs-section-head">
          <strong>三视图调整</strong>
          {earlyChoice || <small>不满意可补充说明或上传参考图重画，也可以直接替换</small>}
        </div>
        {styleBox}
        <div className="rs-repaint-note">
          <textarea value={earlyNote} disabled={panelBusy} maxLength={300} rows={2} aria-label="三视图修改要求" data-reskin-prompt-input="step-design" placeholder={activeView.record.hasWeaponReference ? '修改要求（可以不填），比如：袖子更宽，手里拿的是毛笔' : '修改要求（可以不填），比如：袖子更宽，发饰改成银色'} onChange={(event) => onSetEarlyNote(event.target.value)} />
          <div className="rs-part-reference" data-dragging={earlyRefDragging || undefined}
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!panelBusy) onSetDragging(true); }}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onSetDragging(false); }}
            onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); onChooseEarlyRef(firstImage(event.dataTransfer?.files)); }}>
            {earlyRefUrl
              ? <figure><img src={earlyRefUrl} alt="三视图参考图" data-reskin-design-reference-preview />
                <button type="button" className="rs-picture-remove" aria-label="移除三视图参考图" disabled={panelBusy} onClick={onClearEarlyRef}><X size={14} /></button></figure>
              : <button type="button" className="rs-quiet" data-reskin-design-reference disabled={panelBusy} onClick={() => earlyRefInput.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
            <input ref={earlyRefInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传三视图参考图" data-reskin-design-reference-input disabled={panelBusy}
              onChange={(event) => { onChooseEarlyRef(event.target.files?.[0] ?? null); event.target.value = ''; }} />
            <small>只对这次重画生效，可上传服饰、武器、发型或细节参考图（支持拖入或 Ctrl+V 粘贴）。</small>
          </div>
        </div>
        {designUpcomingPrompt && (
          <PromptPreviewBox
            key={`step-design:${activeView.record.runId}`}
            ownerKey={activeView.record.runId}
            scope="step-design"
            items={[designUpcomingPrompt]}
            sentItems={designSentPrompts}
            overrides={runDraftPrompts}
            onChangeOverride={onDraftPromptChange}
            reviewImages={designReviewImages}
            onReviewProgressChange={onVlmProgressChange}
            disabled={panelBusy}
            heading="再画一次 · 即将发送给生图模型的提示词"
            sentTabLabel="当前三视图已发送"
          />
        )}
        <div className="rs-step-actions rs-stack-actions">
          {hasGenerated
            ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
            : <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onBackToComposer}><Undo2 size={15} />返回修改</button>}
          <button type="button" className="rs-quiet" data-generating={designGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={onDrawEarly}>
            {designGenerating
              ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成…</>
              : stepVlmProgress
                ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</>
                : <><RotateCcw size={15} />再画一次</>}
          </button>
          <button type="button" className="rs-quiet" data-reskin-design-replace disabled={panelBusy} title="直接上传本地三视图（不发请求，可随时切回之前版本）" onClick={() => earlyReplaceInput.current?.click()}>
            <Upload size={15} />直接替换
          </button>
          <input ref={earlyReplaceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换三视图" data-reskin-design-replace-input disabled={panelBusy}
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceEarly(file); }} />
          {activeEarlyBlob && <button type="button" className="rs-quiet" data-reskin-design-download disabled={panelBusy} title="下载当前三视图，可在外部改好后再直接替换" onClick={() => onDownloadBlob(activeEarlyBlob, `${runFullTitle}-三视图.png`)}>
            <Download size={15} />下载三视图
          </button>}
          {stepVlmProgress ? <VlmReviewingInlineStatus progress={stepVlmProgress} /> : <p className="rs-cost">再画一次将发送 1 次生图请求，约 1 分钟；直接替换不发请求{fakeSuffix}</p>}
          {earlyUrl && <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="从当前三视图起自动推进同姿势图、部件版与贴回" onClick={onAutoContinue}><Zap size={14} />自动直出后续</button>}
          <button type="button" className="rs-send" disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)} onClick={() => onAcceptDesign(earlyIndex)}>满意，下一步<ArrowRight size={16} /></button>
        </div>
      </div>
    </section>
  );
}
