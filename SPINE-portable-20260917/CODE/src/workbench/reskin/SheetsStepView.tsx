import { useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ArrowRight, LoaderCircle, RotateCcw, Sparkles, Undo2, Zap } from 'lucide-react';
import type { ReskinPartMode, ReskinWiden } from '../../modules/reskin/core/contracts.ts';
import type { SlotAlignmentPlan } from '../../modules/reskin/core/slotAlignment.ts';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import { requestCountText } from '../../modules/reskin/requestPlan';
import { readPreferredVlmModelId } from '../../modules/reskin/vlmClient';
import { WIDEN_TEXT, type ViewUrls } from './reskinPrefs';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { LocalWorkingHint } from '../../modules/reskin/taskManager';
import { VlmReviewingInlineStatus, VlmReviewingStageBanner, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { PromptPreviewBox, type PromptReviewImageMap } from './PromptPreviewBox';
import type { StepTarget } from './RunSteps';
import { SheetPartCropDialog } from './SheetPartCropDialog';
import { SheetTrioComparison, type HoveredSheetSlot } from './SheetTrioComparison';
import { SlotAlignmentCard } from './SlotAlignmentCard';

export function SheetsStepView({
  activeView,
  urls,
  runName,
  runFullTitle,
  runPartMode,
  skinBadge,
  styleBox,
  panelBusy,
  currentWorking,
  stepVlmProgress,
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
  onToggleWiden,
  onGrowthDraftChange,
  onApplyWidenGrowth,
  onDraftPromptChange,
  onVlmProgressChange,
  onReturnToPose,
  onJumpToStep,
  onBackToComposer,
  onOpenSettings,
  onGenerate,
  onStartAutoContinue,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName: string;
  runFullTitle: string;
  runPartMode: ReskinPartMode;
  skinBadge: ReactNode;
  styleBox: ReactNode;
  panelBusy: boolean;
  currentWorking: LocalWorkingHint | null;
  stepVlmProgress: VlmReviewLiveProgress | null;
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
  onSaveSheetPartOverride: (regionName: string, editedBlob: Blob, baselineBlob: Blob | null) => Promise<void>;
  onResetSheetPartOverride: (regionName: string) => Promise<void>;
  onToggleWiden: (enabled: boolean) => void;
  onGrowthDraftChange: (text: string) => void;
  onApplyWidenGrowth: () => void;
  onDraftPromptChange: (slotKey: string, next: string | null) => void;
  onVlmProgressChange: (progress: VlmReviewLiveProgress | null) => void;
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
    <section className="rs-step-stack" data-reskin-step="sheets" aria-label="第 1 步：部件版">
      <div className="rs-stage-card" data-working={(currentWorking?.where === 'widen' || currentWorking?.where === 'mode') || undefined}>
        <header className="rs-stage-head">
          <div className="rs-stage-head-main">
            <div className="rs-stage-title-row">
              <h2 className="rs-step-title">{runName} · 部件版</h2>
              {skinBadge}
            </div>
            <small>{currentWorking?.where === 'widen' || currentWorking?.where === 'mode' ? currentWorking.text : stepVlmProgress ? '视觉 AI 正在逐张审核优化部件版提示词，完成后自动解锁开始生成按钮' : !activeView.record.hasWeaponReference && viewHasTemplateWeapons ? `将重画 ${redrawnCount} 个部件，武器、特效和坐骑保持原样` : `将重画 ${redrawnCount} 个部件，特效和坐骑保持原样`}</small>
          </div>
          {isFreeManual && (
            <div className="rs-stage-head-actions">
              <button
                type="button"
                className="rs-quiet rs-stage-reanalyze-btn"
                data-reskin-top-reanalyze
                disabled={panelBusy || Boolean(stepVlmProgress)}
                title="调用视觉模型重新分析同姿势图拆件与大模板轮廓缩减"
                onClick={() => onRunVlmSlotAlignment({ modelId: readPreferredVlmModelId() || undefined, resetUserOverrides: true })}
              >
                {vlmBusy ? <LoaderCircle size={14} className="rs-spin" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}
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
          busy={panelBusy}
          onSave={onSaveSheetPartOverride}
          onReset={onResetSheetPartOverride}
          onClose={() => setEditingSlot(null)}
        />
      )}
      <div className="rs-side-card rs-step-text rs-stack-controls">
        <div className="rs-section-head"><strong>生成设置</strong></div>
        {styleBox}
        {canChangeWiden && <div className="rs-mode-row">
          <span>部件生成方式</span>
          <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-step-part-mode>
            <button type="button" aria-pressed={runPartMode === 'template'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'template') onSetPartMode('template'); }}>沿用模板轮廓</button>
            <button type="button" aria-pressed={runPartMode === 'free'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'free') onSetPartMode('free'); }}>按皮肤全新生成</button>
          </div>
          {currentWorking?.where === 'mode' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
        </div>}
        {runPartMode === 'free' && activeView.record.dualDomain
          ? <p className="rs-mode-hint">历史双域记录：共 {activeView.record.sheetCount} 张双域画布。</p>
          : runPartMode === 'free' && <p className="rs-mode-hint">1:1 姿势拆解纯轮廓模式：{activeView.record.pose != null ? '已将已确认的皮肤同姿势图按模板骨骼部件拆解切片，' : ''}全部 {redrawnCount} 个槽位均按拆解后的部件转为纯色轮廓并在上方标注对应部位（不含旧模板花纹、不预印局部彩图），AI 将参照同姿势图与三视图完整重画每个部件并沿用原模板骨骼与多骨柔体链动作。{activeView.record.design == null ? '本次没有三视图，将直接照角色图/同姿势图生成。' : ''}</p>}
        {runPartMode === 'free' && activeView.record.pose != null && activeView.clothChainCount > 0 && <p className="rs-cloth-chain-note" data-reskin-cloth-chain-note>已识别模板自带 {activeView.clothChainCount} 条柔体布料链，飘带/衣摆将按完整件重画并沿用全动作甩动。</p>}
        {runPartMode === 'free' && !activeView.record.dualDomain && canChangeWiden && (
          <SlotAlignmentCard
            key={activeView.record.runId}
            plan={activeView.record.slotAlignment}
            slots={activeView.alignmentSlots}
            disabled={panelBusy}
            vlmBusy={currentWorking?.where === 'widen' && currentWorking.text.includes('视觉')}
            onUpdatePlan={onUpdateSlotAlignment}
            onRunVlm={onRunVlmSlotAlignment}
          />
        )}
        {runPartMode === 'free' && Boolean(activeView.record.autoHiddenRegions?.length) && <p className="rs-auto-hidden-note" data-reskin-auto-hidden-note>已自动跳过同姿势图中不存在的 {activeView.record.autoHiddenRegions!.length} 个多余模板件（{activeView.record.autoHiddenRegions!.join('、')}），生成后将自动隐藏，可随时一键恢复或重画。</p>}
        {Boolean(widen?.heads?.length) && <p className="rs-widen-none">{runPartMode === 'free' ? '头部轮廓已按同姿势图的实际发型与头饰提取拆解，不受旧模板头部轮廓限制。' : '头部已经换成同姿势图里的样子，发型不受模板轮廓限制。'}</p>}
        {runPartMode !== 'free' && widenChoice && (canChangeWiden || widenOn) && <div className="rs-widen" data-reskin-widen={widenChoice}>
          {canChangeWiden && <label className="rs-design-toggle"><input type="checkbox" data-reskin-widen-toggle checked={widenOn} disabled={panelBusy} onChange={(event) => onToggleWiden(event.target.checked)} />{widenChoice === 'pose' ? '衣服跟着变宽' : '衣服加宽'}</label>}
          {canChangeWiden && <label className="rs-growth" title={widenChoice === 'pose' ? '照同姿势图加宽时，每个部件最多往外长出自身大小的百分之几' : '每个衣服部件四周往外长出自身大小的百分之几'}>{widenChoice === 'pose' ? '最多扩展' : '扩展'}
            <input type="text" inputMode="numeric" aria-label="扩展比例" data-reskin-growth value={growthText} disabled={panelBusy} maxLength={4}
              onChange={(event) => onGrowthDraftChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && growthText !== String(growthPercent) && typedGrowth !== null) onApplyWidenGrowth(); }} />%
            {growthText !== String(growthPercent) && <button type="button" className="rs-quiet" data-reskin-growth-apply disabled={panelBusy || typedGrowth === null} onClick={onApplyWidenGrowth}>应用</button>}
          </label>}
          <small>{widenText}</small>
          {currentWorking?.where === 'widen' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
        </div>}
        {runPartMode !== 'free' && widen && !widenChoice && widen.reason !== 'ok' && <p className="rs-widen-none">{WIDEN_TEXT[widen.reason]}</p>}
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
          disabled={panelBusy}
          heading={sheetsNeedRegenerate ? '重新生成部件版 · 即将发送给生图模型的提示词' : '开始生成部件版 · 即将发送给生图模型的提示词'}
          sentTabLabel="前序步骤已发送"
        />
        <div className="rs-step-actions rs-stack-actions">
          {canReturnToPose
            ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onReturnToPose}><Undo2 size={15} />返回同姿势图</button>
            : hasGenerated && hasDesignRequest
              ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep('design')}><Undo2 size={15} />返回三视图</button>
              : hasGenerated
                ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
                : <button type="button" className="rs-quiet" disabled={panelBusy} onClick={onBackToComposer}><Undo2 size={15} />返回修改</button>}
          {stepVlmProgress
            ? <VlmReviewingInlineStatus progress={stepVlmProgress} />
            : <p className="rs-cost">{sheetsNeedRegenerate
              ? `当前部件版已生成；点「重新生成」将发送 ${requestCountText(regenerateSheetsCount, regenerateWeaponsCount)}，约 ${regenerateSheetsCount + regenerateWeaponsCount} 分钟（旧版本会保留）${fakeSuffix}`
              : `将发送 ${requestCountText(pendingSheets, pendingWeapons)}，约 ${pendingSheets + pendingWeapons} 分钟${fakeSuffix}`}</p>}
          {needsSetup && !activeView.record.fake
            ? <button type="button" className="rs-send" onClick={onOpenSettings}>先配置接口</button>
            : sheetsNeedRegenerate
              ? <>
                <button type="button" className="rs-quiet" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={onGenerate}>
                  {stepVlmProgress ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</> : <><RotateCcw size={15} />重新生成</>}
                </button>
                <button type="button" className="rs-send" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => onJumpToStep('generated')}>查看当前结果<ArrowRight size={16} /></button>
              </>
              : <>
                <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="生成完成后直接进入贴回预览" onClick={onStartAutoContinue}><Zap size={14} />直出到预览</button>
                <button type="button" className="rs-send" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={onGenerate}>
                  {stepVlmProgress
                    ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿中{stepVlmProgress.totalCount > 1 ? `（${Math.min(stepVlmProgress.totalCount, stepVlmProgress.doneCount + 1)}/${stepVlmProgress.totalCount}）` : ''}…</>
                    : <>{hasGenerated ? '重新生成' : '开始生成'}<ArrowRight size={16} /></>}
                </button>
              </>}
        </div>
      </div>
    </section>
  );
}
