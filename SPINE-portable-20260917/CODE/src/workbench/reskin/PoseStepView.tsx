import type { ReactNode, RefObject } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Download, FlipHorizontal2, ImagePlus, LoaderCircle, RefreshCw, RotateCcw, ShieldAlert, Sparkles, Undo2, Upload, X, Zap } from 'lucide-react';
import type { PoseHead, PoseVisualAudit, PoseVisualDefectKind } from '../../modules/reskin/core/contracts.ts';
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
import { PromptPreviewBox, type PromptReviewImageMap } from './PromptPreviewBox';
import type { StepTarget } from './RunSteps';
import { firstImage, poseHeadText, type ViewUrls } from './reskinPrefs';

const POSE_DEFECT_LABELS: Record<PoseVisualDefectKind, string> = {
  template_bleed: '模板覆盖/串穿',
  double_limbs: '双层肩膀/叠肢',
  guide_artifact: '假人头/灰块残留',
  facing_mismatch: '左右朝向反转',
  pose_mismatch: '姿态/朝向偏差',
  identity_drift: '角色特征走样',
  weapon_leak: '违规手持武器',
  framing_cut: '边缘裁切/背景异常',
};

export function PosePairPreview({
  urls,
  posePicture,
  liveStep,
  poseGenerating,
  currentActiveGen,
  currentProgress,
  stepVlmProgress,
  canCancel,
  isAutoAdvance,
  onCancelRun,
  onPauseAuto,
  onOpenLightbox,
}: {
  urls: ViewUrls;
  posePicture: string | undefined;
  liveStep: boolean;
  poseGenerating: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  stepVlmProgress: VlmReviewLiveProgress | null;
  canCancel: boolean;
  isAutoAdvance: boolean;
  onCancelRun: () => void;
  onPauseAuto: () => void;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
}) {
  return (
    <div className="rs-pose-pair">
      <figure>{urls.poseTemplate ? <img src={urls.poseTemplate} alt="模板姿势" className="rs-zoomable" title="点击查看大图" onClick={() => onOpenLightbox(urls.poseTemplate, '模板姿势')} /> : <p className="rs-notice">模板的图没有截下来，不影响生成。</p>}<figcaption>模板</figcaption></figure>
      <figure>
        {posePicture
          ? <div className="rs-image-frame rs-pose-frame">
            <img key={posePicture} src={posePicture} alt="同姿势图" className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!(liveStep && (poseGenerating || Boolean(stepVlmProgress)))) onOpenLightbox(posePicture, '同姿势图'); }} />
            {liveStep && poseGenerating && currentActiveGen
              ? <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
              : liveStep && stepVlmProgress
                ? <VlmReviewingOverlay progress={stepVlmProgress} subject="同姿势图重画" />
                : null}
          </div>
          : liveStep && poseGenerating && currentActiveGen
            ? <GeneratingCanvas active={currentActiveGen} progress={currentProgress} className="rs-pose-generating" onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
            : liveStep && stepVlmProgress
              ? <VlmReviewingCanvas progress={stepVlmProgress} subject="同姿势图" className="rs-pose-generating" />
              : <div className="rs-pose-empty">还没生成</div>}
        <figcaption>{liveStep && poseGenerating ? '同姿势图 · 正在生成中…' : liveStep && stepVlmProgress ? '同姿势图 · 视觉 AI 正在审核优化提示词…' : posePicture ? '同姿势图（纯色底用于自动抠图，进入下一步会自动去掉）' : '同姿势图'}</figcaption>
      </figure>
    </div>
  );
}

export function PoseStepView({
  activeView,
  urls,
  runName,
  runFullTitle,
  skinBadge,
  styleBox,
  posePicture,
  poseHead,
  poseGenerating,
  currentActiveGen,
  currentProgress,
  activeModelSuffix,
  stepVlmProgress,
  currentWorking,
  earlyUrl,
  earlyChoice,
  earlyIndex,
  activeEarlyBlob,
  activePoseLineage,
  poseRedrawMode,
  priorPoseNotes,
  activePoseVersionText,
  earlyNote,
  earlyRefUrl,
  earlyRefDragging,
  earlyRefInput,
  earlyReplaceInput,
  poseUpcomingPrompt,
  poseSentPrompts,
  runDraftPrompts,
  poseReviewImages,
  poseQaStatus,
  poseQaAudit,
  poseQaError,
  panelBusy,
  canCancel,
  isAutoAdvance,
  hasDesignRequest,
  hasGenerated,
  hasCompletedOnce,
  fakeSuffix,
  onCancelRun,
  onPauseAuto,
  onOpenLightbox,
  onDownloadBlob,
  onTurnHead,
  onSelectRedrawMode,
  onRerunPoseQa,
  onApplyPoseQaFix,
  onSetEarlyNote,
  onSetDragging,
  onChooseEarlyRef,
  onClearEarlyRef,
  onDraftPromptChange,
  onVlmProgressChange,
  onReturnToDesign,
  onJumpToStep,
  onDrawEarly,
  onReplaceEarly,
  onAutoContinue,
  onAcceptPose,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName: string;
  runFullTitle: string;
  skinBadge: ReactNode;
  styleBox: ReactNode;
  posePicture: string | undefined;
  poseHead: PoseHead | null | undefined;
  poseGenerating: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  activeModelSuffix: string;
  stepVlmProgress: VlmReviewLiveProgress | null;
  currentWorking: LocalWorkingHint | null;
  earlyUrl: string;
  earlyChoice: ReactNode;
  earlyIndex: number | undefined;
  activeEarlyBlob: Blob | null;
  activePoseLineage: { baseLabel: string | null; noteText: string } | null;
  poseRedrawMode: 'edit' | 'reroll';
  priorPoseNotes: readonly string[];
  activePoseVersionText: string;
  earlyNote: string;
  earlyRefUrl: string;
  earlyRefDragging: boolean;
  earlyRefInput: RefObject<HTMLInputElement | null>;
  earlyReplaceInput: RefObject<HTMLInputElement | null>;
  poseUpcomingPrompt: ReskinPromptPreviewItem | null;
  poseSentPrompts: readonly ReskinPromptPreviewItem[];
  runDraftPrompts: Readonly<Record<string, string>> | undefined;
  poseReviewImages: PromptReviewImageMap;
  poseQaStatus: 'idle' | 'auditing' | 'done' | 'error';
  poseQaAudit: PoseVisualAudit | null;
  poseQaError: string;
  panelBusy: boolean;
  canCancel: boolean;
  isAutoAdvance: boolean;
  hasDesignRequest: boolean;
  hasGenerated: boolean;
  hasCompletedOnce: boolean;
  fakeSuffix: string;
  onCancelRun: () => void;
  onPauseAuto: () => void;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onTurnHead: (index: number, turn: boolean) => void;
  onSelectRedrawMode: (mode: 'edit' | 'reroll', applyPriorNotesIfEmpty: boolean) => void;
  onRerunPoseQa: () => void;
  onApplyPoseQaFix: (fixPrompt: string, action: 'edit' | 'reroll') => void;
  onSetEarlyNote: (text: string) => void;
  onSetDragging: (dragging: boolean) => void;
  onChooseEarlyRef: (file: Blob | null) => void;
  onClearEarlyRef: () => void;
  onDraftPromptChange: (slotKey: string, next: string | null) => void;
  onVlmProgressChange: (progress: VlmReviewLiveProgress | null) => void;
  onReturnToDesign: () => void;
  onJumpToStep: (target: StepTarget) => void;
  onDrawEarly: () => void;
  onReplaceEarly: (file: File) => void;
  onAutoContinue: () => void;
  onAcceptPose: (index: number | undefined) => void;
}) {
  return (
    <section className="rs-step-stack" data-reskin-step="pose" aria-label="同姿势图">
      <div className="rs-stage-card">
        <header className="rs-stage-head">
          <div className="rs-stage-title-row">
            <h2 className="rs-step-title">{runName} · 同姿势图</h2>
            {skinBadge}
          </div>
          <small>{poseGenerating && currentActiveGen ? <>正在生成同姿势图{activeModelSuffix} · 已用时 <LiveElapsedClock startedAt={currentActiveGen.startedAt} /></> : stepVlmProgress ? '视觉 AI 正在看图审核优化提示词，完成后自动解锁生图按钮' : '左右对比模板姿势与生成角色'}</small>
        </header>
        {earlyFailure(activeView.record, 'pose') && <p className="rs-notice" role="status">这次没画成：{earlyFailure(activeView.record, 'pose')}{urls.pose ? '下面是上一张同姿势图，可以再画一次。' : '可以再画一次。'}</p>}
        <PosePairPreview
          urls={urls}
          posePicture={posePicture}
          liveStep
          poseGenerating={poseGenerating}
          currentActiveGen={currentActiveGen}
          currentProgress={currentProgress}
          stepVlmProgress={stepVlmProgress}
          canCancel={canCancel}
          isAutoAdvance={isAutoAdvance}
          onCancelRun={onCancelRun}
          onPauseAuto={onPauseAuto}
          onOpenLightbox={onOpenLightbox}
        />
        {urls.pose && !poseGenerating && !activeView.record.fake && (
          <div
            className="rs-pose-qa"
            data-reskin-pose-qa
            data-status={poseQaStatus === 'auditing' ? 'auditing' : poseQaStatus === 'error' ? 'error' : poseQaAudit?.status ?? 'idle'}
          >
            {poseQaStatus === 'auditing' ? (
              <div className="rs-pose-qa-row">
                <span className="rs-pose-qa-title">
                  <LoaderCircle size={15} className="rs-spin" aria-hidden="true" />
                  <strong>视觉 AI 正在验收刚生成的同姿势图…</strong>
                </span>
                <small>核查模板覆盖 / 双层肩膀 / 底图残留 / 朝向与还原度</small>
              </div>
            ) : poseQaStatus === 'error' && poseQaError ? (
              <div className="rs-pose-qa-row">
                <span className="rs-pose-qa-title">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{poseQaError}</span>
                </span>
                <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                  <RefreshCw size={13} aria-hidden="true" />重新质检
                </button>
              </div>
            ) : poseQaAudit ? (
              <>
                <div className="rs-pose-qa-row">
                  <span className="rs-pose-qa-title">
                    {poseQaAudit.status === 'pass' ? (
                      <CheckCircle2 size={15} aria-hidden="true" />
                    ) : poseQaAudit.status === 'fail' ? (
                      <ShieldAlert size={15} aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={15} aria-hidden="true" />
                    )}
                    <span className="rs-pose-qa-pill">
                      {poseQaAudit.status === 'pass' ? '成图验收通过' : poseQaAudit.status === 'fail' ? '质检未通过 · 建议彻底重抽' : '质检提示 · 可局部微调'}
                    </span>
                    <strong>{poseQaAudit.summary}</strong>
                  </span>
                  <div className="rs-pose-qa-actions">
                    {poseQaAudit.status !== 'pass' && poseQaAudit.fixPrompt && (
                      <button
                        type="button"
                        className="rs-quiet is-fix"
                        disabled={panelBusy}
                        onClick={() => onApplyPoseQaFix(
                          poseQaAudit.fixPrompt,
                          poseQaAudit.status === 'fail' || poseQaAudit.recommendedAction === 'reroll' ? 'reroll' : 'edit',
                        )}
                      >
                        <Sparkles size={13} aria-hidden="true" />
                        {poseQaAudit.status === 'fail' || poseQaAudit.recommendedAction === 'reroll'
                          ? '带入修正要求（彻底重抽）'
                          : '带入建议并局部微调'}
                      </button>
                    )}
                    <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                      <RefreshCw size={13} aria-hidden="true" />重新质检
                    </button>
                  </div>
                </div>
                {poseQaAudit.defects.length > 0 && (
                  <ul className="rs-pose-qa-defects">
                    {poseQaAudit.defects.map((defect, idx) => (
                      <li key={`${idx}:${defect.kind}`}>
                        <span className={`rs-pose-qa-kind${defect.severity === 'high' ? ' is-high' : ''}`}>
                          {POSE_DEFECT_LABELS[defect.kind] ?? defect.kind}
                        </span>
                        <span>{defect.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="rs-pose-qa-row">
                <span className="rs-pose-qa-title">
                  <Sparkles size={14} aria-hidden="true" />
                  <span>视觉 AI 成图质检：可自动核查是否发生模板覆盖、双层肩膀或结构偏差</span>
                </span>
                <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                  <Sparkles size={13} aria-hidden="true" />视觉 AI 成图质检
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="rs-side-card rs-stack-controls"
        onPaste={(event) => {
          const file = firstImage(event.clipboardData?.files);
          if (!file || panelBusy) return;
          event.preventDefault(); event.nativeEvent.stopPropagation(); onChooseEarlyRef(file);
        }}>
        <div className="rs-section-head">
          <strong>同姿势图核对</strong>
          {earlyChoice || <small>{urls.pose ? '满意后每个部件都会照右边这张图来画' : '生成和模板同姿势的角色图，手里不画武器；也可直接上传替换'}</small>}
        </div>
        {styleBox}
        {urls.pose && earlyIndex !== undefined && <div className="rs-pose-head is-inline">
          <button type="button" className="rs-quiet" data-reskin-turn-head aria-pressed={Boolean(poseHead?.turn)} disabled={panelBusy} onClick={() => onTurnHead(earlyIndex, !poseHead?.turn)}><FlipHorizontal2 size={15} />头左右翻转</button>
          <small>{poseHeadText(poseHead)}</small>
        </div>}
        {activePoseLineage && (
          <p className="rs-pose-lineage" data-reskin-pose-lineage>
            {activePoseLineage.baseLabel ? <span className="rs-pose-lineage-tag">基于 {activePoseLineage.baseLabel} 局部微调</span> : <span className="rs-pose-lineage-tag">从零生成</span>}
            {activePoseLineage.noteText && <span className="rs-pose-lineage-note">当时要求：{activePoseLineage.noteText}</span>}
          </p>
        )}
        <p className="rs-pose-hint">{urls.pose ? '对比一下姿势、脸和衣服。满意后，每个部件都会照右边这张图来画。' : activeView.record.hasWeaponReference ? '把三视图里的角色画成和模板一样的姿势，方便对比，后面的部件也照它来画。手里不画武器，武器在后面的步骤里按武器图画。' : '把三视图里的角色画成和模板一样的姿势，方便对比，后面的部件也照它来画。手里不画武器，默认沿用模板原版武器。'}</p>
        {urls.pose && (
          <div className="rs-pose-redraw-bar" data-reskin-pose-redraw-bar>
            <div className="rs-pose-redraw-head">
              <strong>重画方式</strong>
              <div className="rs-segment" role="group" aria-label="同姿势图重画方式">
                <button
                  type="button"
                  data-reskin-pose-mode="edit"
                  aria-pressed={poseRedrawMode === 'edit'}
                  disabled={panelBusy}
                  onClick={() => { if (poseRedrawMode !== 'edit') onSelectRedrawMode('edit', false); }}
                >
                  基于当前图局部修改（保留其余部位）
                </button>
                <button
                  type="button"
                  data-reskin-pose-mode="reroll"
                  aria-pressed={poseRedrawMode === 'reroll'}
                  disabled={panelBusy}
                  onClick={() => { if (poseRedrawMode !== 'reroll') onSelectRedrawMode('reroll', !earlyNote.trim() && priorPoseNotes.length > 0); }}
                >
                  放弃当前图，彻底重抽
                </button>
              </div>
            </div>
            <small className="rs-pose-redraw-desc">
              {poseRedrawMode === 'edit'
                ? `将把右侧当前选中的「${activePoseVersionText}」传给生图模型做局部修补，只改你下方点名的部位，锁住其余已画对的脸和衣服（若前面某张脸更好，先在上方切回那张再改）。`
                : '不传当前成图，从姿态底图与三视图彻底重新生成一张新图。'}
            </small>
            {priorPoseNotes.length > 0 && (
              <div className="rs-prior-pose-notes" data-reskin-prior-pose-notes>
                <span className="rs-prior-notes-label">历次修改记录（点击带入）：</span>
                {priorPoseNotes.map((item, idx) => (
                  <button
                    key={`${idx}:${item}`}
                    type="button"
                    className="rs-prior-note-chip"
                    disabled={panelBusy}
                    title="点击追加到下方修改要求"
                    onClick={() => {
                      const cur = earlyNote.trim();
                      if (cur.includes(item)) return;
                      onSetEarlyNote(cur ? `${cur}；${item}` : item);
                    }}
                  >
                    + {item}
                  </button>
                ))}
                {priorPoseNotes.length > 1 && (
                  <button
                    type="button"
                    className="rs-prior-note-chip is-all"
                    disabled={panelBusy}
                    onClick={() => onSetEarlyNote(priorPoseNotes.join('；'))}
                  >
                    全部合并带入
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        <div className="rs-repaint-note">
          <textarea value={earlyNote} disabled={panelBusy} maxLength={300} rows={2} aria-label="同姿势图修改要求" data-reskin-prompt-input="step-pose" placeholder={urls.pose && poseRedrawMode === 'edit' ? `针对当前选中的「${activePoseVersionText}」填写要修补的局部问题，比如：把悬浮马尾根部接到发髻后脑勺上（其余部位会自动保留）` : '修改要求（可以不填），比如：表情改成微笑、手画成爪子、保留腰间红符牌'} onChange={(event) => onSetEarlyNote(event.target.value)} />
          <div className="rs-part-reference" data-dragging={earlyRefDragging || undefined}
            onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!panelBusy) onSetDragging(true); }}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onSetDragging(false); }}
            onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); onChooseEarlyRef(firstImage(event.dataTransfer?.files)); }}>
            {earlyRefUrl
              ? <figure><img src={earlyRefUrl} alt="同姿势图参考图" data-reskin-pose-reference-preview />
                <button type="button" className="rs-picture-remove" aria-label="移除同姿势图参考图" disabled={panelBusy} onClick={onClearEarlyRef}><X size={14} /></button></figure>
              : <button type="button" className="rs-quiet" data-reskin-pose-reference disabled={panelBusy} onClick={() => earlyRefInput.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
            <input ref={earlyRefInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传同姿势图参考图" data-reskin-pose-reference-input disabled={panelBusy}
              onChange={(event) => { onChooseEarlyRef(event.target.files?.[0] ?? null); event.target.value = ''; }} />
            <small>只对这次生成/重画生效，可上传服饰、脸部或细节参考图（支持拖入或 Ctrl+V 粘贴）。</small>
          </div>
        </div>
        {currentWorking?.where === 'pose' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
        {poseUpcomingPrompt && (
          <PromptPreviewBox
            key={`step-pose:${activeView.record.runId}`}
            ownerKey={activeView.record.runId}
            scope="step-pose"
            items={[poseUpcomingPrompt]}
            sentItems={poseSentPrompts}
            overrides={runDraftPrompts}
            onChangeOverride={onDraftPromptChange}
            reviewImages={poseReviewImages}
            onReviewProgressChange={onVlmProgressChange}
            disabled={panelBusy}
            heading={urls.pose ? '再画一次 · 即将发送给生图模型的提示词' : '生成同姿势图 · 即将发送给生图模型的提示词'}
            sentTabLabel="当前同姿势图已发送"
          />
        )}
        <div className="rs-step-actions rs-stack-actions">
          {hasDesignRequest
            ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onReturnToDesign}><Undo2 size={15} />返回三视图</button>
            : hasGenerated
              ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
              : null}
          {urls.pose && <button type="button" className="rs-quiet" data-generating={poseGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={onDrawEarly}>
            {poseGenerating
              ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成…</>
              : stepVlmProgress
                ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</>
                : <><RotateCcw size={15} />再画一次</>}
          </button>}
          <button type="button" className="rs-quiet" data-reskin-pose-replace disabled={panelBusy} title="直接上传本地同姿势图（不发请求，需与模板同姿势，可随时切回之前版本）" onClick={() => earlyReplaceInput.current?.click()}>
            <Upload size={15} />直接替换
          </button>
          <input ref={earlyReplaceInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换同姿势图" data-reskin-pose-replace-input disabled={panelBusy}
            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceEarly(file); }} />
          {activeEarlyBlob && <button type="button" className="rs-quiet" data-reskin-pose-download disabled={panelBusy} title="下载当前同姿势图，可在外部改好后再直接替换" onClick={() => onDownloadBlob(activeEarlyBlob, `${runFullTitle}-同姿势图.png`)}>
            <Download size={15} />下载当前图
          </button>}
          {stepVlmProgress ? <VlmReviewingInlineStatus progress={stepVlmProgress} /> : <p className="rs-cost">{urls.pose ? '再画一次将发送' : '将发送'} 1 次生图请求，约 1 分钟；直接替换不发请求{fakeSuffix}</p>}
          {!urls.pose && <button type="button" className="rs-send" data-generating={poseGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={onDrawEarly}>
            {poseGenerating
              ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在生成…</>
              : stepVlmProgress
                ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿中，请稍候…</>
                : <>生成同姿势图<ArrowRight size={16} /></>}
          </button>}
          {earlyUrl && <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="自动排部件版、生成全部部件并进入贴回预览" onClick={onAutoContinue}><Zap size={14} />自动直出后续</button>}
          <button type="button" className="rs-send" disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)} onClick={() => onAcceptPose(earlyIndex)}>
            {currentWorking?.where === 'pose' ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在整理…</> : <>满意，下一步<ArrowRight size={16} /></>}
          </button>
        </div>
      </div>
    </section>
  );
}
