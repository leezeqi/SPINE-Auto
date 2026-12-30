import type { ReactNode, RefObject } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Download, FlipHorizontal2, ImagePlus, LoaderCircle, RefreshCw, RotateCcw, ShieldAlert, Sparkles, Undo2, Upload, X, Zap } from 'lucide-react';
import type { PoseHead, PoseVisualAudit, PoseVisualDefectKind } from '../../modules/reskin/core/contracts.ts';
import { viewLabelChinese } from '../../modules/reskin/core/viewGroups.ts';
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

export type PoseTrackKind =
  | 'protagonist'
  | 'phantom_avatar'
  | 'mount'
  | 'pet_bird'
  | 'floating_construct'
  | 'pure_creature';

export type PoseTrackViewItem = {
  trackId: string;
  entityId: string | null;
  label: string;
  kind: PoseTrackKind;
  poseTemplate: Blob | null;
  poseAiGuide: Blob | null;
  poseImage: Blob | null;
  chosenIndex: number | null;
  poses: Array<{ index: number; image: Blob; head: PoseHead | null; uploaded?: boolean }>;
};

export type PoseTrackRenderedTab = {
  trackKey: string;
  trackId: string;
  entityId: string | null;
  label: string;
  kind: PoseTrackKind;
  hasPose: boolean;
  versionCount: number;
  poseTemplateUrl: string;
  poseImageUrl: string;
};

function sanitizeTrackDisplayLabel(raw: string): string {
  return raw.replace(/region|atlas|mesh/giu, '').replace(/\s+/gu, ' ').trim();
}

export function PosePairPreview({
  urls,
  poseTemplateUrl,
  posePicture,
  trackLabel,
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
  poseTemplateUrl?: string;
  posePicture: string | undefined;
  trackLabel?: string;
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
  const effectiveTemplateUrl = poseTemplateUrl !== undefined ? poseTemplateUrl : urls.poseTemplate;
  const cleanTrack = trackLabel ? sanitizeTrackDisplayLabel(trackLabel) : '';
  const leftCaption = cleanTrack ? `原模板当前轨道无遮挡姿势（${cleanTrack}）` : '原模板待机姿势';
  const rightTitle = cleanTrack ? `新角色当前轨道同姿势图（${cleanTrack}）` : '新角色同姿势图';

  return (
    <div className="rs-pose-pair">
      <figure>
        {effectiveTemplateUrl ? (
          <img
            src={effectiveTemplateUrl}
            alt="模板姿势"
            className="rs-zoomable"
            title="点击放大查看模板姿势"
            onClick={() => onOpenLightbox(effectiveTemplateUrl, leftCaption)}
          />
        ) : (
          <div className="rs-pose-empty">未截取模板预览</div>
        )}
        <figcaption>{leftCaption}</figcaption>
      </figure>
      <figure>
        {posePicture ? (
          <div className="rs-image-frame rs-pose-frame">
            <img
              key={posePicture}
              src={posePicture}
              alt="同姿势图"
              className="rs-zoomable rs-image-reveal"
              title="点击放大查看同姿势图"
              onClick={() => { if (!(liveStep && (poseGenerating || Boolean(stepVlmProgress)))) onOpenLightbox(posePicture, rightTitle); }}
            />
            {liveStep && poseGenerating && currentActiveGen ? (
              <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
            ) : liveStep && stepVlmProgress ? (
              <VlmReviewingOverlay progress={stepVlmProgress} subject="同姿势图重画" />
            ) : null}
          </div>
        ) : liveStep && poseGenerating && currentActiveGen ? (
          <GeneratingCanvas active={currentActiveGen} progress={currentProgress} className="rs-pose-generating" onCancel={canCancel ? onCancelRun : undefined} onPauseAuto={isAutoAdvance ? onPauseAuto : undefined} />
        ) : liveStep && stepVlmProgress ? (
          <VlmReviewingCanvas progress={stepVlmProgress} subject="同姿势图" className="rs-pose-generating" />
        ) : (
          <div className="rs-pose-empty">待生成同姿势图</div>
        )}
        <figcaption>
          {liveStep && poseGenerating
            ? (cleanTrack ? `正在生成${cleanTrack}同姿势图…` : '正在生成同姿势图…')
            : posePicture
              ? (cleanTrack ? `${rightTitle}（纯色底在下一步自动抠除）` : '新角色同姿势图（纯色底在下一步自动抠除）')
              : rightTitle}
        </figcaption>
      </figure>
    </div>
  );
}

export function PoseStepView({
  activeView,
  urls,
  poseTracks,
  selectedTrackKey,
  onSelectTrack,
  runFullTitle,
  modelBox,
  styleBox,
  posePicture,
  poseHead,
  poseGenerating,
  currentActiveGen,
  currentProgress,
  activeModelSuffix,
  stepVlmProgress,
  stepPromptGate = null,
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
  allTracksUpcomingPrompts,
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
  onPromptGateChange,
  onReturnToDesign,
  onJumpToStep,
  onDrawEarly,
  onReplaceEarly,
  onAutoContinue,
  onAcceptPose,
  onSetMultiViewPoseMode,
  onRedrawViewPanel,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  poseTracks?: readonly PoseTrackRenderedTab[];
  selectedTrackKey?: string;
  onSelectTrack?: (trackKey: string) => void;
  runName?: string;
  runFullTitle: string;
  skinBadge?: ReactNode;
  modelBox?: ReactNode;
  styleBox: ReactNode;
  posePicture: string | undefined;
  poseHead: PoseHead | null | undefined;
  poseGenerating: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  activeModelSuffix: string;
  stepVlmProgress: VlmReviewLiveProgress | null;
  stepPromptGate?: VlmPromptActionGate | null;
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
  allTracksUpcomingPrompts?: readonly ReskinPromptPreviewItem[];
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
  onPromptGateChange?: (gate: VlmPromptActionGate | null) => void;
  onReturnToDesign: () => void;
  onJumpToStep: (target: StepTarget) => void;
  onDrawEarly: () => void;
  onReplaceEarly: (file: File) => void;
  onAutoContinue: () => void;
  onAcceptPose: (index: number | undefined) => void;
  onSetMultiViewPoseMode?: (mode: 'composite' | 'single_front') => void;
  onRedrawViewPanel?: (viewGroupId: string) => void;
}) {
  const isMultiTrack = Boolean(poseTracks && poseTracks.length > 1);
  const activeTrack = isMultiTrack && poseTracks
    ? (poseTracks.find((entry) => entry.trackKey === selectedTrackKey) ?? poseTracks[0] ?? null)
    : null;
  const isProtagonistTrack = !activeTrack || activeTrack.kind === 'protagonist';
  const activeTrackLabel = activeTrack ? (sanitizeTrackDisplayLabel(activeTrack.label) || (isProtagonistTrack ? '本体角色' : '副主体')) : '';
  const effectivePoseTemplateUrl = activeTrack ? activeTrack.poseTemplateUrl : urls.poseTemplate;
  const hasCurrentTrackPose = Boolean(posePicture);
  const anyTrackHasPose = isMultiTrack && poseTracks ? poseTracks.some((entry) => entry.hasPose) : Boolean(urls.pose);
  const pendingTrackCount = isMultiTrack && poseTracks ? poseTracks.filter((entry) => !entry.hasPose).length : 0;
  const expectedPoseReqCount = !anyTrackHasPose && isMultiTrack && poseTracks ? poseTracks.length : 1;
  const needsPromptGen = Boolean(stepPromptGate && !poseGenerating && !stepVlmProgress);
  const majorViewGroups = activeView.majorViewGroups ?? [];
  const isMultiViewTemplate = isProtagonistTrack && majorViewGroups.length >= 2 && activeView.record.pipelineVersion !== 2;
  const currentMultiViewMode: 'composite' | 'single_front' = activeView.record.multiViewPoseMode === 'composite' ? 'composite' : 'single_front';
  const activePoseReq = earlyIndex !== undefined ? activeView.record.requests[earlyIndex] : undefined;
  const isCompositePoseResult = Boolean(activePoseReq?.multiViewPanels?.length);
  const multiViewPanels = isMultiViewTemplate ? (urls.multiViewPanels ?? []) : [];
  const hasAnySlicedPanelPose = multiViewPanels.some((p) => Boolean(p.poseUrl));

  return (
    <section className="rs-split" data-reskin-step="pose" aria-label="同姿势图">
      <div className="rs-split-stage">
        <header className="rs-stage-head">
          <div className="rs-stage-title-row">
            <strong>同姿势对齐图{isMultiTrack && activeTrackLabel ? ` · ${activeTrackLabel}` : ''}</strong>
            <small>
              {poseGenerating && currentActiveGen
                ? <>正在生成同姿势图{activeModelSuffix} · <LiveElapsedClock startedAt={currentActiveGen.startedAt} /></>
                : stepVlmProgress
                  ? '视觉 AI 正在审核提示词…'
                  : isMultiTrack && !isProtagonistTrack
                    ? (activeTrack?.entityId && activeView.record.companionReferenceAssetIds?.includes(activeTrack.entityId)
                      ? `当前为「${activeTrackLabel}」独立无遮挡轨道（按已上传的坐骑/魂体参考图生成），请核对姿态轮廓与参考图一致性`
                      : `当前为「${activeTrackLabel}」独立无遮挡轨道（已隔离隐藏其他主体），请核对姿态轮廓与新角色主题一致性`)
                    : '对照模板站姿与朝向（手部留空不画武器），后续部件均按右图拆解生成'}
            </small>
          </div>
          <div className="rs-stage-head-actions">
            {isProtagonistTrack && hasCurrentTrackPose && !isCompositePoseResult && earlyIndex !== undefined && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-turn-head
                aria-pressed={Boolean(poseHead?.turn)}
                disabled={panelBusy}
                title={poseHeadText(poseHead)}
                onClick={() => onTurnHead(earlyIndex, !poseHead?.turn)}
              >
                <FlipHorizontal2 size={13} />翻转头部
              </button>
            )}
            {activeEarlyBlob && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-pose-download
                disabled={panelBusy}
                onClick={() => onDownloadBlob(activeEarlyBlob, `${runFullTitle}${isMultiTrack && activeTrackLabel ? `-${activeTrackLabel}` : ''}-同姿势图.png`)}
              >
                <Download size={13} />下载
              </button>
            )}
            <button
              type="button"
              className="rs-quiet"
              data-reskin-pose-replace
              disabled={panelBusy}
              title={isMultiTrack && activeTrackLabel ? `直接上传本地改好的「${activeTrackLabel}」同姿势图替换（不扣请求）` : '直接上传本地改好的同姿势图替换（不扣请求）'}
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
              aria-label="上传替换同姿势图"
              data-reskin-pose-replace-input
              disabled={panelBusy}
              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceEarly(file); }}
            />
          </div>
        </header>

        {earlyFailure(activeView.record, 'pose') && (
          <p className="rs-notice" role="status">上次生成未成功：{earlyFailure(activeView.record, 'pose')}</p>
        )}

        {isMultiTrack && poseTracks && (
          <div className="rs-pose-tracks" role="tablist" aria-label="同姿势图主体轨道切换" data-reskin-pose-tracks>
            <span className="rs-pose-tracks-lead">主体轨道：</span>
            {poseTracks.map((track, idx) => {
              const selected = activeTrack?.trackKey === track.trackKey;
              const labelText = sanitizeTrackDisplayLabel(track.label) || (track.kind === 'protagonist' ? '本体角色' : `副主体 ${idx}`);
              return (
                <button
                  key={track.trackKey}
                  type="button"
                  role="tab"
                  className="rs-pose-track-tab"
                  aria-selected={selected}
                  data-reskin-pose-track={track.entityId ?? 'protagonist'}
                  data-track-kind={track.kind}
                  onClick={() => onSelectTrack?.(track.trackKey)}
                >
                  <span>轨道 {idx + 1} · {labelText}</span>
                  <em className="rs-pose-track-status" data-ready={track.hasPose ? 'true' : 'false'}>
                    {track.hasPose ? (track.versionCount > 1 ? `已生成(${track.versionCount})` : '已生成') : '待生成'}
                  </em>
                </button>
              );
            })}
          </div>
        )}

        {isMultiViewTemplate && onSetMultiViewPoseMode && (
          <div className="rs-pose-mv-bar" data-reskin-multiview-pose-bar>
            <div className="rs-pose-mv-bar-info">
              <strong>多视角模板（{majorViewGroups.length} 个主视角）</strong>
              <small>
                {currentMultiViewMode === 'composite'
                  ? '方案 A：1 次拼板生成正/侧/背同姿势图并自动切片，后续背面/侧面部件按真实姿态 1:1 拆解'
                  : '仅生成正面同姿势图；背面/侧面部件版将自动以三视图设定图为主参考'}
              </small>
            </div>
            <div className="rs-segment" role="group" aria-label="多视角同姿势方案">
              <button
                type="button"
                data-reskin-mv-mode="composite"
                aria-pressed={currentMultiViewMode === 'composite'}
                disabled={panelBusy || poseGenerating}
                onClick={() => { if (currentMultiViewMode !== 'composite') onSetMultiViewPoseMode('composite'); }}
              >
                多视角拼板（推荐）
              </button>
              <button
                type="button"
                data-reskin-mv-mode="single_front"
                aria-pressed={currentMultiViewMode === 'single_front'}
                disabled={panelBusy || poseGenerating}
                onClick={() => { if (currentMultiViewMode !== 'single_front') onSetMultiViewPoseMode('single_front'); }}
              >
                仅正面单图
              </button>
            </div>
          </div>
        )}

        <PosePairPreview
          urls={urls}
          poseTemplateUrl={effectivePoseTemplateUrl}
          posePicture={posePicture}
          trackLabel={isMultiTrack ? activeTrackLabel : (isMultiViewTemplate && currentMultiViewMode === 'composite' ? `多视角拼板（${Math.min(3, majorViewGroups.length)} 视角）` : undefined)}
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

        {isMultiViewTemplate && multiViewPanels.length >= 2 && (hasAnySlicedPanelPose || currentMultiViewMode === 'composite') && (
          <div className="rs-pose-mv-panels" data-reskin-multiview-panels>
            <div className="rs-pose-mv-panels-head">
              <strong>{hasAnySlicedPanelPose ? '自动切分的各视角同姿势图（将分别用于正/侧/背 1:1 拆解）' : '本模板将一次生成以下视角'}</strong>
              <small>{hasAnySlicedPanelPose ? '如某个视角不满意，可点击该卡「单独重画」' : '1 次 1536×1024 请求同时出图，保持画风与配色一致'}</small>
            </div>
            <div className="rs-pose-mv-grid">
              {multiViewPanels.map((panel) => {
                const viewName = viewLabelChinese(panel.view);
                const imgUrl = panel.poseUrl || panel.guideUrl;
                const hasPose = Boolean(panel.poseUrl);
                return (
                  <div key={panel.viewGroupId} className="rs-pose-mv-card" data-view={panel.view} data-ready={hasPose ? 'true' : 'false'}>
                    <div className="rs-pose-mv-card-head">
                      <span className="rs-sheet-view-badge" data-view={panel.view}>{viewName}</span>
                      <small>{hasPose ? (panel.isStandalone ? '已单独重画' : '已自动切片') : '待生成'}</small>
                    </div>
                    {imgUrl ? (
                      <img
                        src={imgUrl}
                        alt={`${viewName}同姿势图`}
                        className="rs-zoomable rs-pose-mv-img"
                        title={`点击放大查看${viewName}`}
                        onClick={() => onOpenLightbox(imgUrl, `${viewName}${hasPose ? '同姿势图' : '姿态底图'}`)}
                      />
                    ) : (
                      <div className="rs-pose-mv-empty">待生成</div>
                    )}
                    {hasAnySlicedPanelPose && panel.view !== 'front' && onRedrawViewPanel && (
                      <button
                        type="button"
                        className="rs-quiet rs-pose-mv-redraw"
                        disabled={panelBusy || poseGenerating}
                        data-reskin-redraw-view={panel.viewGroupId}
                        title={`仅重画「${viewName}」单张 1024×1024 同姿势图，不影响其他视角`}
                        onClick={() => onRedrawViewPanel(panel.viewGroupId)}
                      >
                        <RotateCcw size={12} aria-hidden="true" />单独重画此视角
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {hasCurrentTrackPose && !poseGenerating && !activeView.record.fake && (
          <div
            className="rs-pose-qa"
            data-reskin-pose-qa
            data-status={poseQaStatus === 'auditing' ? 'auditing' : poseQaStatus === 'error' ? 'error' : poseQaAudit?.status ?? 'idle'}
          >
            {poseQaStatus === 'auditing' ? (
              <div className="rs-pose-qa-row">
                <span className="rs-pose-qa-title">
                  <LoaderCircle size={14} className="rs-spin" aria-hidden="true" />
                  <strong>视觉 AI 正在验收同姿势图…</strong>
                </span>
                <small>自动排查模板串色、叠肢、灰块残留与朝向</small>
              </div>
            ) : poseQaStatus === 'error' && poseQaError ? (
              <div className="rs-pose-qa-row">
                <span className="rs-pose-qa-title">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>{poseQaError}</span>
                </span>
                <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                  <RefreshCw size={12} aria-hidden="true" />重试质检
                </button>
              </div>
            ) : poseQaAudit ? (
              <>
                <div className="rs-pose-qa-row">
                  <span className="rs-pose-qa-title">
                    {poseQaAudit.status === 'pass' ? (
                      <CheckCircle2 size={14} aria-hidden="true" />
                    ) : poseQaAudit.status === 'fail' ? (
                      <ShieldAlert size={14} aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={14} aria-hidden="true" />
                    )}
                    <span className="rs-pose-qa-pill">
                      {poseQaAudit.status === 'pass' ? '质检通过' : poseQaAudit.status === 'fail' ? '建议彻底重抽' : '可局部微调'}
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
                        <Sparkles size={12} aria-hidden="true" />带入修正要求
                      </button>
                    )}
                    <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                      <RefreshCw size={12} aria-hidden="true" />重检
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
                  <Sparkles size={13} aria-hidden="true" />
                  <span>可调用视觉 AI 自动核查是否存在模板串色或肢体叠影</span>
                </span>
                <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onRerunPoseQa}>
                  <Sparkles size={12} aria-hidden="true" />AI 质检
                </button>
              </div>
            )}
          </div>
        )}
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
            <strong>{isMultiTrack && activeTrackLabel ? `核对与重画 · ${activeTrackLabel}` : '核对与重画'}</strong>
            <small>{expectedPoseReqCount} 次请求{fakeSuffix}</small>
          </div>

          {earlyChoice}

          {activePoseLineage && (
            <p className="rs-pose-lineage" data-reskin-pose-lineage>
              {activePoseLineage.baseLabel ? (
                <span className="rs-pose-lineage-tag">基于 {activePoseLineage.baseLabel} 微调</span>
              ) : (
                <span className="rs-pose-lineage-tag">从零生成</span>
              )}
              {activePoseLineage.noteText && <span className="rs-pose-lineage-note">{activePoseLineage.noteText}</span>}
            </p>
          )}

          {hasCurrentTrackPose && (
            <div className="rs-pose-redraw-bar" data-reskin-pose-redraw-bar>
              <div className="rs-segment rs-w-full-seg" role="group" aria-label="同姿势图重画方式">
                <button
                  type="button"
                  data-reskin-pose-mode="edit"
                  aria-pressed={poseRedrawMode === 'edit'}
                  disabled={panelBusy}
                  title={`基于当前选中的「${activePoseVersionText}」只修补点名部位，锁住其余已画对的特征`}
                  onClick={() => { if (poseRedrawMode !== 'edit') onSelectRedrawMode('edit', false); }}
                >
                  局部修补当前图
                </button>
                <button
                  type="button"
                  data-reskin-pose-mode="reroll"
                  aria-pressed={poseRedrawMode === 'reroll'}
                  disabled={panelBusy}
                  title="放弃当前成图，从姿态底图与三视图彻底重抽"
                  onClick={() => { if (poseRedrawMode !== 'reroll') onSelectRedrawMode('reroll', !earlyNote.trim() && priorPoseNotes.length > 0); }}
                >
                  放弃重抽新图
                </button>
              </div>
              {priorPoseNotes.length > 0 && (
                <div className="rs-prior-pose-notes" data-reskin-prior-pose-notes>
                  {priorPoseNotes.map((item, idx) => (
                    <button
                      key={`${idx}:${item}`}
                      type="button"
                      className="rs-prior-note-chip"
                      disabled={panelBusy}
                      title="点击追加到修改要求"
                      onClick={() => {
                        const cur = earlyNote.trim();
                        if (cur.includes(item)) return;
                        onSetEarlyNote(cur ? `${cur}；${item}` : item);
                      }}
                    >
                      + {item}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="rs-repaint-note">
            <textarea
              value={earlyNote}
              disabled={panelBusy}
              maxLength={300}
              rows={3}
              aria-label="同姿势图修改要求"
              data-reskin-prompt-input="step-pose"
              placeholder={
                hasCurrentTrackPose && poseRedrawMode === 'edit'
                  ? `填写对「${activePoseVersionText}」的局部修补要求…`
                  : isMultiTrack && !isProtagonistTrack
                    ? `对「${activeTrackLabel}」的要求（可选），如：魂体火焰改为青金色`
                    : '修改要求（可选），如：表情改为微笑，保留腰间红符牌'
              }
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
                  <img src={earlyRefUrl} alt="同姿势图参考图" data-reskin-pose-reference-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除同姿势图参考图" disabled={panelBusy} onClick={onClearEarlyRef}><X size={12} /></button>
                </figure>
              ) : (
                <button type="button" className="rs-quiet" data-reskin-pose-reference disabled={panelBusy} onClick={() => earlyRefInput.current?.click()}>
                  <ImagePlus size={14} />局部参考图（可选）
                </button>
              )}
              <input
                ref={earlyRefInput}
                className="rs-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                tabIndex={-1}
                aria-label="上传同姿势图参考图"
                data-reskin-pose-reference-input
                disabled={panelBusy}
                onChange={(event) => { onChooseEarlyRef(event.target.files?.[0] ?? null); event.target.value = ''; }}
              />
              <small>可拖入或粘贴造型/纹理参考</small>
            </div>
          </div>

          {hasCurrentTrackPose && (
            <button
              type="button"
              className={needsPromptGen ? 'rs-quiet rs-w-full is-prompt-gen' : 'rs-quiet rs-w-full'}
              data-generating={poseGenerating || undefined}
              data-reskin-prompt-gate={needsPromptGen ? 'step-pose' : undefined}
              disabled={panelBusy || Boolean(stepVlmProgress)}
              onClick={() => {
                if (needsPromptGen) {
                  stepPromptGate?.generatePrompt();
                } else {
                  onDrawEarly();
                }
              }}
            >
              {poseGenerating
                ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在生成…</>
                : stepVlmProgress
                  ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                  : needsPromptGen
                    ? <><Sparkles size={14} aria-hidden="true" />生成提示词</>
                    : <><RotateCcw size={14} />{poseRedrawMode === 'edit' ? '执行局部修补' : '彻底重新生成'}</>}
            </button>
          )}

          {styleBox}

          {(() => {
            const promptItems = !anyTrackHasPose && allTracksUpcomingPrompts && allTracksUpcomingPrompts.length > 1
              ? allTracksUpcomingPrompts
              : (poseUpcomingPrompt ? [poseUpcomingPrompt] : []);
            if (promptItems.length === 0) return null;
            const previewHeading = !anyTrackHasPose && promptItems.length > 1
              ? `同姿势图提示词（主副共 ${promptItems.length} 轨）`
              : (isMultiTrack && activeTrackLabel ? `${activeTrackLabel}提示词` : '同姿势图提示词');
            return (
              <PromptPreviewBox
                key={`step-pose:${activeView.record.runId}`}
                ownerKey={activeView.record.runId}
                scope="step-pose"
                compact
                items={promptItems}
                sentItems={poseSentPrompts}
                overrides={runDraftPrompts}
                onChangeOverride={onDraftPromptChange}
                reviewImages={poseReviewImages}
                onReviewProgressChange={onVlmProgressChange}
                onPromptGateChange={onPromptGateChange}
                disabled={panelBusy}
                heading={previewHeading}
                sentTabLabel="当前已发"
              />
            );
          })()}
        </div>

        <div className="rs-side-card rs-action-dock">
          {stepVlmProgress && <VlmReviewingInlineStatus progress={stepVlmProgress} />}
          {currentWorking?.where === 'pose' && (
            <p className="rs-working" role="status" data-reskin-working>
              <LoaderCircle size={13} aria-hidden="true" />{currentWorking.text}
            </p>
          )}
          {isMultiTrack && hasCurrentTrackPose && pendingTrackCount > 0 && (
            <p className="rs-strategy-hint is-warn" role="status">
              还有 {pendingTrackCount} 条副主体轨道待生成同姿势图，可切换上方轨道标签补齐后再进入下一步。
            </p>
          )}

          {!hasCurrentTrackPose ? (
            <button
              type="button"
              className={needsPromptGen ? 'rs-send rs-send-full is-prompt-gen' : 'rs-send rs-send-full'}
              data-generating={poseGenerating || undefined}
              data-reskin-prompt-gate={needsPromptGen ? 'step-pose' : undefined}
              disabled={panelBusy || Boolean(stepVlmProgress)}
              onClick={() => {
                if (needsPromptGen) {
                  stepPromptGate?.generatePrompt();
                } else {
                  onDrawEarly();
                }
              }}
            >
              {poseGenerating
                ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成…</>
                : stepVlmProgress
                  ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                  : needsPromptGen
                    ? <><Sparkles size={15} aria-hidden="true" />生成提示词</>
                    : <>生成同姿势图<ArrowRight size={15} /></>}
            </button>
          ) : (
            <button
              type="button"
              className="rs-send rs-send-full"
              disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)}
              onClick={() => onAcceptPose(earlyIndex)}
            >
              {currentWorking?.where === 'pose'
                ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在拆解部件版…</>
                : <>满意，下一步<ArrowRight size={15} /></>}
            </button>
          )}

          <div className="rs-action-subrow">
            {hasDesignRequest ? (
              <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onReturnToDesign}>
                <Undo2 size={14} />返回三视图
              </button>
            ) : hasGenerated ? (
              <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}>
                <Undo2 size={14} />返回预览与导出
              </button>
            ) : null}
            {earlyUrl && (
              <button
                type="button"
                className="rs-quiet"
                data-reskin-auto-continue
                disabled={panelBusy || Boolean(stepVlmProgress)}
                title="自动排部件版、生成全部部件并直达 Spine 预览"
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
