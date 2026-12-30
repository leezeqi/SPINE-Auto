import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ArrowRight, ChevronDown, LoaderCircle, RotateCcw, Sparkles, Undo2, Zap } from 'lucide-react';
import type { ReskinPartMode, ReskinWiden } from '../../modules/reskin/core/contracts.ts';
import type { SlotAlignmentPlan } from '../../modules/reskin/core/slotAlignment.ts';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import { requestCountText } from '../../modules/reskin/requestPlan';
import { readPreferredVlmModelId } from '../../modules/reskin/vlmClient';
import { WIDEN_TEXT, type ViewUrls } from './reskinPrefs';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { LocalWorkingHint } from '../../modules/reskin/taskManager';
import { VlmReviewingInlineStatus, VlmReviewingStageBanner, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { PromptPreviewBox, type PromptReviewImageMap, type VlmPromptActionGate } from './PromptPreviewBox';
import type { StepTarget } from './RunSteps';
import { SheetPartCropDialog } from './SheetPartCropDialog';
import { SheetTrioComparison, type HoveredSheetSlot } from './SheetTrioComparison';
import { SlotAlignmentCard } from './SlotAlignmentCard';

export function SheetsStepView({
  activeView,
  urls,
  runFullTitle,
  runPartMode,
  modelBox,
  styleBox,
  panelBusy,
  currentWorking,
  stepVlmProgress,
  stepPromptGate = null,
  hoveredSheetSlot,
  onHoverSlot,
  onOpenLightbox,
  onDownloadBlob,
  canChangeWiden,
  widen,
  widenChoice,
  widenOn,
  growthText,
  growthPercent,
  typedGrowth,
  widenText,
  redrawnCount,
  viewHasTemplateWeapons,
  needsSetup,
  sheetsNeedRegenerate,
  regenerateSheetsCount,
  regenerateWeaponsCount,
  pendingSheets,
  pendingWeapons,
  fakeSuffix,
  canReturnToPose,
  hasDesignRequest,
  hasGenerated,
  hasCompletedOnce,
  sheetsUpcomingPrompts,
  allRunSentPrompts,
  runDraftPrompts,
  sheetsReviewImages,
  onSetPartMode,
  onUpdateSlotAlignment,
  onRunVlmSlotAlignment,
  onSaveSheetPartOverride,
  onResetSheetPartOverride,
  onChangeSlotLabel,
  onToggleWiden,
  onGrowthDraftChange,
  onApplyWidenGrowth,
  onDraftPromptChange,
  onVlmProgressChange,
  onPromptGateChange,
  onReturnToPose,
  onJumpToStep,
  onBackToComposer,
  onOpenSettings,
  onGenerate,
  onStartAutoContinue,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName?: string;
  runFullTitle: string;
  runPartMode: ReskinPartMode;
  skinBadge?: ReactNode;
  modelBox?: ReactNode;
  styleBox: ReactNode;
  panelBusy: boolean;
  currentWorking: LocalWorkingHint | null;
  stepVlmProgress: VlmReviewLiveProgress | null;
  stepPromptGate?: VlmPromptActionGate | null;
  hoveredSheetSlot: HoveredSheetSlot | null;
  onHoverSlot: Dispatch<SetStateAction<HoveredSheetSlot | null>>;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  canChangeWiden: boolean;
  widen: ReskinWiden | null;
  widenChoice: 'pose' | 'even' | null;
  widenOn: boolean;
  growthText: string;
  growthPercent: number;
  typedGrowth: number | null;
  widenText: string;
  redrawnCount: number;
  viewHasTemplateWeapons: boolean;
  needsSetup: boolean;
  sheetsNeedRegenerate: boolean;
  regenerateSheetsCount: number;
  regenerateWeaponsCount: number;
  pendingSheets: number;
  pendingWeapons: number;
  fakeSuffix: string;
  canReturnToPose: boolean;
  hasDesignRequest: boolean;
  hasGenerated: boolean;
  hasCompletedOnce: boolean;
  sheetsUpcomingPrompts: readonly ReskinPromptPreviewItem[];
  allRunSentPrompts: readonly ReskinPromptPreviewItem[];
  runDraftPrompts: Readonly<Record<string, string>> | undefined;
  sheetsReviewImages: PromptReviewImageMap;
  onSetPartMode: (mode: ReskinPartMode) => void;
  onUpdateSlotAlignment: (patch: Partial<SlotAlignmentPlan>) => void;
  onRunVlmSlotAlignment: (opts?: { modelId?: string; resetUserOverrides?: boolean }) => void;
  onSaveSheetPartOverride: (
    regionName: string,
    editedBlob: Blob,
    baselineBlob: Blob | null,
    boxDelta?: { deltaPadX: number; deltaPadY: number } | null,
  ) => Promise<void>;
  onResetSheetPartOverride: (regionName: string) => Promise<void>;
  onChangeSlotLabel?: (regionName: string, nextLabel: string | null) => Promise<void>;
  onToggleWiden: (enabled: boolean) => void;
  onGrowthDraftChange: (text: string) => void;
  onApplyWidenGrowth: () => void;
  onDraftPromptChange: (slotKey: string, next: string | null) => void;
  onVlmProgressChange: (progress: VlmReviewLiveProgress | null) => void;
  onPromptGateChange?: (gate: VlmPromptActionGate | null) => void;
  onReturnToPose: () => void;
  onJumpToStep: (target: StepTarget) => void;
  onBackToComposer: () => void;
  onOpenSettings: () => void;
  onGenerate: () => void;
  onStartAutoContinue: () => void;
}) {
  const [editingSlot, setEditingSlot] = useState<HoveredSheetSlot | null>(null);
  const runId = activeView.record.runId;

  useEffect(() => {
    setEditingSlot(null);
  }, [runId]);

  const isFreeManual = runPartMode === 'free' && !activeView.record.dualDomain && canChangeWiden;
  const canEditParts = isFreeManual && !panelBusy;
  const vlmBusy = currentWorking?.where === 'widen' && currentWorking.text.includes('视觉');
  const needsPromptGen = Boolean(stepPromptGate && !stepVlmProgress);

  const overriddenRegions = useMemo(
    () => new Set(Object.keys(activeView.record.customSheetPartOverrides ?? {})),
    [activeView.record.customSheetPartOverrides],
  );
  const trimmedRegions = useMemo(
    () => new Set((activeView.record.slotAlignment?.trims ?? []).map((t) => t.regionName)),
    [activeView.record.slotAlignment?.trims],
  );

  const editingSheet = editingSlot ? activeView.sheets[editingSlot.sheetIndex] : undefined;
  const editingSlotPlan = editingSlot && editingSheet?.plan
    ? editingSheet.plan.slots.find((slot) => slot.regionName === editingSlot.regionName)
    : undefined;

  return (
    <section className="rs-step-stack" data-reskin-step="sheets" aria-label="部件版确认">
      <div className="rs-stage-card" data-working={(currentWorking?.where === 'widen' || currentWorking?.where === 'mode') || undefined}>
        <header className="rs-stage-head">
          <div className="rs-stage-head-main">
            <div className="rs-stage-title-row">
              <strong>部件版拆解确认</strong>
              <span className="rs-meta-pill">共重画 {redrawnCount} 个部件</span>
              {activeView.clothChainCount > 0 && runPartMode === 'free' && (
                <span className="rs-meta-pill is-info">含 {activeView.clothChainCount} 条柔体链</span>
              )}
              {Boolean(activeView.record.autoHiddenRegions?.length) && runPartMode === 'free' && (
                <span className="rs-meta-pill">已自动省去 {activeView.record.autoHiddenRegions!.length} 个多余件</span>
              )}
            </div>
            <small>
              {currentWorking?.where === 'widen' || currentWorking?.where === 'mode'
                ? currentWorking.text
                : stepVlmProgress
                  ? '视觉 AI 正在审核部件版提示词…'
                  : !activeView.record.hasWeaponReference && viewHasTemplateWeapons
                    ? '武器、特效与坐骑保持原版不变；点击部件可单独裁剪轮廓'
                    : '特效与坐骑保持原版不变；点击部件可单独裁剪轮廓'}
            </small>
          </div>
          {isFreeManual && (
            <div className="rs-stage-head-actions">
              <button
                type="button"
                className="rs-quiet rs-stage-reanalyze-btn"
                data-reskin-top-reanalyze
                disabled={panelBusy || Boolean(stepVlmProgress)}
                title="调用视觉模型重新分析同姿势图拆件与轮廓缩减"
                onClick={() => onRunVlmSlotAlignment({ modelId: readPreferredVlmModelId() || undefined, resetUserOverrides: true })}
              >
                {vlmBusy ? <LoaderCircle size={13} className="rs-spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
                {vlmBusy ? '正在视觉拆件…' : '重新视觉拆件'}
              </button>
            </div>
          )}
        </header>

        {stepVlmProgress && <VlmReviewingStageBanner progress={stepVlmProgress} subject="部件版" />}

        <SheetTrioComparison
          urls={urls}
          activeView={activeView}
          runFullTitle={runFullTitle}
          runPartMode={runPartMode}
          panelBusy={panelBusy}
          hoveredSheetSlot={hoveredSheetSlot}
          onHoverSlot={onHoverSlot}
          onOpenLightbox={onOpenLightbox}
          onDownloadBlob={onDownloadBlob}
          allowDownload
          canEditPart={canEditParts}
          overriddenRegions={overriddenRegions}
          trimmedRegions={trimmedRegions}
          onEditSlot={setEditingSlot}
        />
      </div>

      {editingSlot && editingSheet && editingSlotPlan && (
        <SheetPartCropDialog
          runId={runId}
          regionName={editingSlot.regionName}
          label={editingSlot.label}
          zhLabel={editingSlot.zhLabel}
          slot={editingSlotPlan}
          backgroundColor={editingSheet.plan?.backgroundColor ?? '#21d921'}
          poseSheetBlob={editingSheet.poseDecomposed}
          templateSheetBlob={editingSheet.templateOriginal}
          hasOverride={overriddenRegions.has(editingSlot.regionName)}
          hasBoxExpansion={Boolean(activeView.record.customSheetPartBoxes?.[editingSlot.regionName])}
          isCustomLabel={Boolean(activeView.record.customSlotLabels?.[editingSlot.regionName])}
          defaultLabel={activeView.defaultSlotLabels?.[editingSlot.regionName] ?? ''}
          busy={panelBusy}
          onSave={onSaveSheetPartOverride}
          onReset={onResetSheetPartOverride}
          onChangeSlotLabel={onChangeSlotLabel}
          onClose={() => setEditingSlot(null)}
        />
      )}

      <div className="rs-sheets-control-dock">
        {runPartMode === 'free' && !activeView.record.dualDomain && canChangeWiden && (
          <SlotAlignmentCard
            key={activeView.record.runId}
            plan={activeView.record.slotAlignment}
            slots={activeView.alignmentSlots}
            disabled={panelBusy}
            vlmBusy={vlmBusy}
            onUpdatePlan={onUpdateSlotAlignment}
            onRunVlm={onRunVlmSlotAlignment}
          />
        )}

        {(canChangeWiden || styleBox) && (
          <details className="rs-fold-box" open={runPartMode === 'template' || undefined}>
            <summary>
              <span>生成模式、轮廓加宽与画风选项</span>
              <em className="rs-fold-badge">{runPartMode === 'free' ? '按皮肤全新生成' : '沿用模板轮廓'}</em>
              <ChevronDown size={14} className="rs-fold-chevron" aria-hidden="true" />
            </summary>
            <div className="rs-fold-content">
              {canChangeWiden && (
                <div className="rs-mode-row">
                  <span>部件生成模式</span>
                  <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-step-part-mode>
                    <button type="button" aria-pressed={runPartMode === 'free'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'free') onSetPartMode('free'); }}>按皮肤全新生成</button>
                    <button type="button" aria-pressed={runPartMode === 'template'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'template') onSetPartMode('template'); }}>沿用模板轮廓</button>
                  </div>
                </div>
              )}

              {runPartMode !== 'free' && widenChoice && (canChangeWiden || widenOn) && (
                <div className="rs-widen" data-reskin-widen={widenChoice}>
                  {canChangeWiden && (
                    <label className="rs-design-toggle">
                      <input type="checkbox" data-reskin-widen-toggle checked={widenOn} disabled={panelBusy} onChange={(event) => onToggleWiden(event.target.checked)} />
                      {widenChoice === 'pose' ? '衣服跟着同姿势图变宽' : '衣服均匀加宽'}
                    </label>
                  )}
                  {canChangeWiden && (
                    <label className="rs-growth">
                      <span>{widenChoice === 'pose' ? '最大扩展' : '扩展'}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        aria-label="扩展比例"
                        data-reskin-growth
                        value={growthText}
                        disabled={panelBusy}
                        maxLength={4}
                        onChange={(event) => onGrowthDraftChange(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && growthText !== String(growthPercent) && typedGrowth !== null) onApplyWidenGrowth();
                        }}
                      />%
                      {growthText !== String(growthPercent) && (
                        <button type="button" className="rs-quiet" data-reskin-growth-apply disabled={panelBusy || typedGrowth === null} onClick={onApplyWidenGrowth}>
                          应用
                        </button>
                      )}
                    </label>
                  )}
                  <small>{widenText}</small>
                </div>
              )}
              {runPartMode !== 'free' && widen && !widenChoice && widen.reason !== 'ok' && (
                <p className="rs-widen-none">{WIDEN_TEXT[widen.reason]}</p>
              )}

              {styleBox}
            </div>
          </details>
        )}

        <PromptPreviewBox
          key={`step-sheets:${activeView.record.runId}`}
          ownerKey={activeView.record.runId}
          scope="step-sheets"
          items={sheetsUpcomingPrompts}
          sentItems={allRunSentPrompts}
          overrides={runDraftPrompts}
          onChangeOverride={onDraftPromptChange}
          reviewImages={sheetsReviewImages}
          onReviewProgressChange={onVlmProgressChange}
          onPromptGateChange={onPromptGateChange}
          disabled={panelBusy}
          heading="部件版生图提示词"
          sentTabLabel="已发送记录"
        />

        {modelBox}

        <div className="rs-step-actions rs-sheets-action-bar">
          {canReturnToPose ? (
            <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onReturnToPose}>
              <Undo2 size={14} />返回同姿势图
            </button>
          ) : hasGenerated && hasDesignRequest ? (
            <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep('design')}>
              <Undo2 size={14} />返回三视图
            </button>
          ) : hasGenerated ? (
            <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}>
              <Undo2 size={14} />返回预览与导出
            </button>
          ) : (
            <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onBackToComposer}>
              <Undo2 size={14} />放弃并返回新建
            </button>
          )}

          {stepVlmProgress ? (
            <VlmReviewingInlineStatus progress={stepVlmProgress} />
          ) : (
            <p className="rs-cost">
              {sheetsNeedRegenerate
                ? `已生成完毕 · 重新生成将发送 ${requestCountText(regenerateSheetsCount, regenerateWeaponsCount)}${fakeSuffix}`
                : `确认后发送 ${requestCountText(pendingSheets, pendingWeapons)}，约 ${pendingSheets + pendingWeapons} 分钟${fakeSuffix}`}
            </p>
          )}

          {needsSetup && !activeView.record.fake ? (
            <button type="button" className="rs-send" onClick={onOpenSettings}>先配置接口</button>
          ) : sheetsNeedRegenerate ? (
            <>
              <button
                type="button"
                className={needsPromptGen ? 'rs-quiet is-prompt-gen' : 'rs-quiet'}
                data-reskin-prompt-gate={needsPromptGen ? 'step-sheets' : undefined}
                disabled={panelBusy || Boolean(stepVlmProgress)}
                onClick={() => {
                  if (needsPromptGen) {
                    stepPromptGate?.generatePrompt();
                  } else {
                    onGenerate();
                  }
                }}
              >
                {stepVlmProgress
                  ? <><LoaderCircle size={14} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                  : needsPromptGen
                    ? <><Sparkles size={14} aria-hidden="true" />生成提示词</>
                    : <><RotateCcw size={14} />重新生成部件</>}
              </button>
              <button type="button" className="rs-send" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}>
                前往预览与导出<ArrowRight size={15} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="rs-quiet"
                data-reskin-auto-continue
                disabled={panelBusy || Boolean(stepVlmProgress) || needsPromptGen}
                title={needsPromptGen ? '请先点击「生成提示词」' : '生成完成后直接进入 Spine 动画预览'}
                onClick={onStartAutoContinue}
              >
                <Zap size={14} />直出到预览
              </button>
              <button
                type="button"
                className={needsPromptGen ? 'rs-send is-prompt-gen' : 'rs-send'}
                data-reskin-prompt-gate={needsPromptGen ? 'step-sheets' : undefined}
                disabled={panelBusy || Boolean(stepVlmProgress)}
                onClick={() => {
                  if (needsPromptGen) {
                    stepPromptGate?.generatePrompt();
                  } else {
                    onGenerate();
                  }
                }}
              >
                {stepVlmProgress ? (
                  <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                ) : needsPromptGen ? (
                  <><Sparkles size={15} aria-hidden="true" />生成提示词</>
                ) : (
                  <>{hasGenerated ? '重新生成' : '开始生成部件'}<ArrowRight size={15} /></>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
