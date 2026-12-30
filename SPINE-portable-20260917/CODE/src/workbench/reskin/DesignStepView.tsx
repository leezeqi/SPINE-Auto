import type { ReactNode, RefObject } from 'react';
import { ArrowRight, Download, ImagePlus, LoaderCircle, RotateCcw, Sparkles, Undo2, Upload, X, Zap } from 'lucide-react';
import { earlyFailure } from '../../modules/reskin/messages';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { LocalWorkingHint } from '../../modules/reskin/taskManager';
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
import { PromptPreviewBox, type PromptReviewImageMap, type VlmPromptActionGate } from './PromptPreviewBox';
import type { StepTarget } from './RunSteps';
import { firstImage, type ViewUrls } from './reskinPrefs';

export function DesignStepView({
  activeView,
  urls,
  runFullTitle,
  modelBox,
  styleBox,
  designGenerating,
  currentActiveGen,
  currentProgress,
  activeModelSuffix,
  stepVlmProgress,
  stepPromptGate = null,
  currentWorking = null,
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
  onPromptGateChange,
  onJumpToStep,
  onBackToComposer,
  onDrawEarly,
  onReplaceEarly,
  onAutoContinue,
  onAcceptDesign,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName?: string;
  runFullTitle: string;
  skinBadge?: ReactNode;
  modelBox?: ReactNode;
  styleBox: ReactNode;
  designGenerating: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  activeModelSuffix: string;
  stepVlmProgress: VlmReviewLiveProgress | null;
  stepPromptGate?: VlmPromptActionGate | null;
  currentWorking?: LocalWorkingHint | null;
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
  onPromptGateChange?: (gate: VlmPromptActionGate | null) => void;
  onJumpToStep: (target: StepTarget) => void;
  onBackToComposer: () => void;
  onDrawEarly: () => void;
  onReplaceEarly: (file: File) => void;
  onAutoContinue: () => void;
  onAcceptDesign: (index: number | undefined) => void;
}) {
  return (
    <section className="rs-split" data-reskin-step="design" aria-label="三视图">
      <div className="rs-split-stage">
        <header className="rs-stage-head">
          <div className="rs-stage-title-row">
            <strong>角色三视图定稿</strong>
            <small>
              {designGenerating && currentActiveGen
                ? <>正在生成三视图{activeModelSuffix} · <LiveElapsedClock startedAt={currentActiveGen.startedAt} /></>
                : stepVlmProgress
                  ? '视觉 AI 正在审核提示词…'
                  : '确认正/侧/背造型细节后进入同姿势图'}
            </small>
          </div>
          <div className="rs-stage-head-actions">
            {activeEarlyBlob && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-design-download
                disabled={panelBusy}
                title="下载当前三视图"
                onClick={() => onDownloadBlob(activeEarlyBlob, `${runFullTitle}-三视图.png`)}
              >
                <Download size={13} />下载
              </button>
            )}
            <button
              type="button"
              className="rs-quiet"
              data-reskin-design-replace
              disabled={panelBusy}
              title="直接上传本地改好的三视图替换（不扣请求）"
              onClick={() => earlyReplaceInput.current?.click()}
            >
              <Upload size={13} />本地替换
            </button>
            <input
              ref={earlyReplaceInput}
              className="rs-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              tabIndex={-1}
              aria-label="上传替换三视图"
              data-reskin-design-replace-input
              disabled={panelBusy}
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceEarly(file); }}
            />
          </div>
        </header>

        {urls.design && earlyFailure(activeView.record, 'design') && (
          <p className="rs-notice" role="status">上次生成未成功：{earlyFailure(activeView.record, 'design')} 当前展示上一版。</p>
        )}

        <div className="rs-design rs-image-frame">
          {earlyUrl ? (
            <>
              <img
                key={earlyUrl}
                src={earlyUrl}
                alt="三视图"
                className="rs-zoomable rs-image-reveal"
                title="点击放大查看"
                onClick={() => { if (!designGenerating && !stepVlmProgress) onOpenLightbox(earlyUrl, `${runFullTitle} · 三视图`); }}
              />
              {designGenerating && currentActiveGen ? (
                <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
              ) : stepVlmProgress ? (
                <VlmReviewingOverlay progress={stepVlmProgress} subject="三视图重画" />
              ) : null}
            </>
          ) : designGenerating && currentActiveGen ? (
            <GeneratingCanvas active={currentActiveGen} progress={currentProgress} className="rs-gen-design-slot" onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
          ) : stepVlmProgress ? (
            <VlmReviewingCanvas progress={stepVlmProgress} subject="三视图" className="rs-gen-design-slot" />
          ) : (
            <p className="rs-notice">三视图尚未生成{earlyFailure(activeView.record, 'design') ? `：${earlyFailure(activeView.record, 'design')}` : '。'}可在右侧点击重画。</p>
          )}
        </div>
      </div>

      <div
        className="rs-split-side"
        onPaste={(event) => {
          const file = firstImage(event.clipboardData?.files);
          if (!file || panelBusy) return;
          event.preventDefault();
          event.nativeEvent.stopPropagation();
          onChooseEarlyRef(file);
        }}
      >
        {modelBox}

        <div className="rs-side-card">
          <div className="rs-section-head">
            <strong>核对与重画</strong>
            <small>重画消耗 1 次请求{fakeSuffix}</small>
          </div>

          {earlyChoice}

          <div className="rs-repaint-note">
            <textarea
              value={earlyNote}
              disabled={panelBusy}
              maxLength={300}
              rows={3}
              aria-label="三视图修改要求"
              data-reskin-prompt-input="step-design"
              placeholder={activeView.record.hasWeaponReference ? '修改要求（可选），如：袖子更宽，手里握毛笔' : '修改要求（可选），如：发饰改为银色，下摆加长'}
              onChange={(event) => onSetEarlyNote(event.target.value)}
            />
            <div
              className="rs-part-reference"
              data-dragging={earlyRefDragging || undefined}
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!panelBusy) onSetDragging(true); }}
              onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onSetDragging(false); }}
              onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); onChooseEarlyRef(firstImage(event.dataTransfer?.files)); }}
            >
              {earlyRefUrl ? (
                <figure>
                  <img src={earlyRefUrl} alt="三视图参考图" data-reskin-design-reference-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除三视图参考图" disabled={panelBusy} onClick={onClearEarlyRef}><X size={12} /></button>
                </figure>
              ) : (
                <button type="button" className="rs-quiet" data-reskin-design-reference disabled={panelBusy} onClick={() => earlyRefInput.current?.click()}>
                  <ImagePlus size={14} />局部参考图（可选）
                </button>
              )}
              <input
                ref={earlyRefInput}
                className="rs-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                tabIndex={-1}
                aria-label="上传三视图参考图"
                data-reskin-design-reference-input
                disabled={panelBusy}
                onChange={(event) => { onChooseEarlyRef(event.target.files?.[0] ?? null); event.target.value = ''; }}
              />
              <small>可拖入或粘贴服饰/细节参考</small>
            </div>
          </div>

          {(() => {
            const needsPromptGen = Boolean(stepPromptGate && !designGenerating && !stepVlmProgress);
            return (
              <button
                type="button"
                className={needsPromptGen ? 'rs-quiet rs-w-full is-prompt-gen' : 'rs-quiet rs-w-full'}
                data-generating={designGenerating || undefined}
                data-reskin-prompt-gate={needsPromptGen ? 'step-design' : undefined}
                disabled={panelBusy || Boolean(stepVlmProgress)}
                onClick={() => {
                  if (needsPromptGen) {
                    stepPromptGate?.generatePrompt();
                  } else {
                    onDrawEarly();
                  }
                }}
              >
                {designGenerating
                  ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在重画三视图…</>
                  : stepVlmProgress
                    ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                    : needsPromptGen
                      ? <><Sparkles size={14} aria-hidden="true" />生成提示词</>
                      : <><RotateCcw size={14} />按要求再画一次</>}
              </button>
            );
          })()}

          {styleBox}

          {designUpcomingPrompt && (
            <PromptPreviewBox
              key={`step-design:${activeView.record.runId}`}
              ownerKey={activeView.record.runId}
              scope="step-design"
              compact
              items={[designUpcomingPrompt]}
              sentItems={designSentPrompts}
              overrides={runDraftPrompts}
              onChangeOverride={onDraftPromptChange}
              reviewImages={designReviewImages}
              onReviewProgressChange={onVlmProgressChange}
              onPromptGateChange={onPromptGateChange}
              disabled={panelBusy}
              heading="三视图提示词"
              sentTabLabel="当前已发"
            />
          )}
        </div>

        <div className="rs-side-card rs-action-dock">
          {stepVlmProgress && <VlmReviewingInlineStatus progress={stepVlmProgress} />}
          {currentWorking?.where === 'design' && (
            <p className="rs-working" role="status" data-reskin-working>
              <LoaderCircle size={13} aria-hidden="true" />{currentWorking.text}
            </p>
          )}
          <button
            type="button"
            className="rs-send rs-send-full"
            disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)}
            onClick={() => onAcceptDesign(earlyIndex)}
          >
            {currentWorking?.where === 'design'
              ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在进入同姿势图…</>
              : <>满意，下一步<ArrowRight size={15} /></>}
          </button>
          <div className="rs-action-subrow">
            {hasGenerated ? (
              <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}>
                <Undo2 size={14} />返回预览与导出
              </button>
            ) : (
              <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onBackToComposer}>
                <Undo2 size={14} />返回修改参数
              </button>
            )}
            {earlyUrl && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-auto-continue
                disabled={panelBusy || Boolean(stepVlmProgress)}
                title="从当前三视图起自动直出后续全部步骤"
                onClick={onAutoContinue}
              >
                <Zap size={13} />自动直出后续
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
