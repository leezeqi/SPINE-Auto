import { useState, type MutableRefObject, type ReactNode } from 'react';
import { Download, Eye, EyeOff, Film, Images, Pause, Play, Upload } from 'lucide-react';
import { TemplateSpinePlayer } from '../../modules/role-production-workbench/TemplateSpinePlayer';
import type { ReskinAt } from '../../modules/reskin/messages';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { FixedImagePlace, SlotLocalTransform } from '../../modules/template-index/staticTemplateRepository';
import {
  GeneratingOverlay,
  type ActiveGeneration,
  type GenerationProgress,
} from './GeneratingFeedback';
import type { ViewUrls } from './reskinPrefs';

export function PreviewCompareStage({
  activeView,
  urls,
  runFullTitle,
  effectiveCompareMode,
  onCompareModeChange,
  isSplitCompare,
  poseBg,
  onPoseBgChange,
  previewHideWeapons,
  onToggleHideWeapons,
  previewHiddenSlotNames,
  showBonesOverlay,
  onToggleBonesOverlay,
  showMeshOverlay,
  onToggleMeshOverlay,
  showPoseRefOverlay,
  onTogglePoseRefOverlay,
  animation,
  onAnimationChange,
  playing,
  onPlayingChange,
  imagePlaces,
  slotTransforms,
  poseDeviatedCount,
  warning,
  isRepainting,
  currentActiveGen,
  currentProgress,
  canCancel,
  panelBusy = false,
  generatedRefTab = 'ai',
  onGeneratedRefTabChange,
  sheetReplaceInputs,
  onReplaceSheet,
  onDownloadBlob,
  onCancelRun,
  onOpenLightbox,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName?: string;
  runFullTitle: string;
  skinBadge?: ReactNode;
  effectiveCompareMode: 'original' | 'pose' | 'single';
  onCompareModeChange: (mode: 'original' | 'pose' | 'single') => void;
  isSplitCompare: boolean;
  poseBg: 'checker' | 'white' | 'black';
  onPoseBgChange: (bg: 'checker' | 'white' | 'black') => void;
  previewHideWeapons: boolean;
  onToggleHideWeapons: () => void;
  previewHiddenSlotNames: string[] | undefined;
  showBonesOverlay: boolean;
  onToggleBonesOverlay: () => void;
  showMeshOverlay: boolean;
  onToggleMeshOverlay: () => void;
  showPoseRefOverlay: boolean;
  onTogglePoseRefOverlay: () => void;
  animation: string;
  onAnimationChange: (animation: string) => void;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  imagePlaces: FixedImagePlace[] | null;
  slotTransforms: SlotLocalTransform[] | null;
  poseDeviatedCount: number;
  warning: boolean;
  isRepainting: boolean;
  viewAt?: ReskinAt | null;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  canCancel: boolean;
  panelBusy?: boolean;
  generatedRefTab?: 'ai' | 'pose' | 'template';
  onGeneratedRefTabChange?: (tab: 'ai' | 'pose' | 'template') => void;
  sheetReplaceInputs?: MutableRefObject<Record<number, HTMLInputElement | null>>;
  onReplaceSheet?: (index: number, file: File) => void;
  onDownloadBlob?: (blob: Blob, filename: string) => void;
  onCancelRun: () => void;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
}) {
  const [stageTab, setStageTab] = useState<'spine' | 'sheets'>('spine');
  const hasSheets = urls.sheets.length > 0;
  const activeStageTab = stageTab === 'sheets' && hasSheets ? 'sheets' : 'spine';

  return (
    <div className={`rs-split-stage${activeStageTab === 'spine' ? ' is-player' : ''}`}>
      <header className="rs-result-head">
        <div className="rs-result-views">
          {hasSheets && (
            <div className="rs-segment" role="group" aria-label="画布视图切换">
              <button
                type="button"
                aria-pressed={activeStageTab === 'spine'}
                onClick={() => setStageTab('spine')}
              >
                <Film size={13} aria-hidden="true" />Spine 动画
              </button>
              <button
                type="button"
                aria-pressed={activeStageTab === 'sheets'}
                onClick={() => setStageTab('sheets')}
              >
                <Images size={13} aria-hidden="true" />部件版大图
              </button>
            </div>
          )}

          {activeStageTab === 'spine' && (
            <div className="rs-segment" role="group" aria-label="预览对比方式">
              <button type="button" aria-pressed={effectiveCompareMode === 'original'} onClick={() => onCompareModeChange('original')}>对比原版</button>
              {urls.pose && (
                <button type="button" data-reskin-compare-pose aria-pressed={effectiveCompareMode === 'pose'} onClick={() => onCompareModeChange('pose')}>
                  对照同姿势
                </button>
              )}
              <button type="button" aria-pressed={effectiveCompareMode === 'single'} onClick={() => onCompareModeChange('single')}>单画面</button>
            </div>
          )}
        </div>

        {activeStageTab === 'spine' && (
          <div className="rs-result-controls">
            <select
              aria-label="换皮预览动作"
              value={animation}
              onChange={(event) => { onAnimationChange(event.target.value); onPlayingChange(false); }}
            >
              {activeView.template.runtimeSets[0].animations.map((entry) => (
                <option key={entry.name} value={entry.name}>{entry.name}</option>
              ))}
            </select>
            <button type="button" className="rs-quiet" onClick={() => onPlayingChange(!playing)}>
              {playing ? <><Pause size={13} aria-hidden="true" />暂停</> : <><Play size={13} aria-hidden="true" />播放</>}
            </button>

            <div className="rs-overlay-pills" role="group" aria-label="辅助叠层">
              {activeView.weaponSlots.length > 0 && (
                <button
                  type="button"
                  className="rs-quiet rs-preview-toggle"
                  data-reskin-preview-hide-weapons
                  aria-pressed={previewHideWeapons}
                  title="仅在预览中临时隐藏武器，方便对照无武器同姿势图"
                  onClick={onToggleHideWeapons}
                >
                  {previewHideWeapons ? <Eye size={13} aria-hidden="true" /> : <EyeOff size={13} aria-hidden="true" />}
                  <span>武器</span>
                </button>
              )}
              <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-bones aria-pressed={showBonesOverlay} title="显示骨骼与柔体物理骨链" onClick={onToggleBonesOverlay}>骨骼</button>
              <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-mesh aria-pressed={showMeshOverlay} title="显示变形网格三角线框" onClick={onToggleMeshOverlay}>网格</button>
              {urls.pose && (
                <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-pose-overlay aria-pressed={showPoseRefOverlay} title="半透明叠印同姿势母版核对贴合度" onClick={onTogglePoseRefOverlay}>叠印</button>
              )}
            </div>
          </div>
        )}
      </header>

      {warning && (
        <p className="rs-warning" role="alert">检测到部分槽位可能偏离或画乱，可在右侧点选「可能画错」快速局部重画。</p>
      )}

      {activeStageTab === 'spine' ? (
        <div className="rs-players" data-compare={isSplitCompare || undefined}>
          {effectiveCompareMode === 'original' && (
            <TemplateSpinePlayer
              compact
              template={activeView.template}
              runtime={activeView.template.runtimeSets[0]}
              title="原版"
              hiddenSlotNames={previewHiddenSlotNames}
              syncAnimation={animation}
              syncPlaying={playing}
              onAnimationChange={onAnimationChange}
              onPlayingChange={onPlayingChange}
            />
          )}
          {effectiveCompareMode === 'pose' && urls.pose && (
            <section className="tl-player wf-compact-player rs-pose-compare" data-reskin-pose-compare aria-label="同姿势图对照">
              <div className="tl-player-main">
                <div className="tl-toolbar">
                  <span className="tl-player-title">同姿势母版</span>
                  <label>
                    底色
                    <select aria-label="同姿势图背景" value={poseBg} onChange={(event) => onPoseBgChange(event.target.value as 'checker' | 'white' | 'black')}>
                      <option value="checker">棋盘</option>
                      <option value="white">纯白</option>
                      <option value="black">纯黑</option>
                    </select>
                  </label>
                  <button type="button" className="lp-button" onClick={() => onOpenLightbox(urls.pose, `${runFullTitle} · 同姿势图`)}>放大</button>
                </div>
                <div className={`tl-player-stage rs-pose-compare-stage is-${poseBg}`}>
                  <img src={urls.pose} alt="同姿势图" className="rs-zoomable" title="点击放大查看" onClick={() => onOpenLightbox(urls.pose, `${runFullTitle} · 同姿势图`)} />
                </div>
                <div className="tl-player-zoom rs-pose-compare-foot">
                  {activeView.poseAudit ? (
                    <span className={`rs-audit-pill${poseDeviatedCount > 0 ? ' is-warn' : ''}`} data-reskin-pose-audit>
                      重合度 {Math.round(activeView.poseAudit.silhouetteIoU * 100)}%{poseDeviatedCount > 0 ? ` · ${poseDeviatedCount} 处偏离` : ' · 贴合良好'}
                    </span>
                  ) : (
                    <span>已确认的同姿势参考图</span>
                  )}
                </div>
              </div>
            </section>
          )}
          <TemplateSpinePlayer
            compact
            template={activeView.template}
            runtime={activeView.template.runtimeSets[0]}
            title="换皮成品"
            runtimeOverride={activeView.runtime ?? undefined}
            imagePlaces={imagePlaces}
            slotTransforms={slotTransforms}
            hiddenSlotNames={previewHiddenSlotNames}
            showBones={showBonesOverlay}
            showMeshWireframe={showMeshOverlay}
            poseOverlayUrl={urls.pose ?? null}
            showPoseOverlay={showPoseRefOverlay}
            syncAnimation={animation}
            syncPlaying={playing}
            onAnimationChange={onAnimationChange}
            onPlayingChange={onPlayingChange}
          />
          {isRepainting && currentActiveGen && (
            <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} />
          )}
        </div>
      ) : (
        <div className="rs-sheet-pairs">
          {urls.sheets.map((sheet, index) => {
            const effectiveTab = generatedRefTab === 'pose' && !sheet.poseDecomposed
              ? 'ai'
              : generatedRefTab === 'template' && !sheet.templateOriginal
                ? 'ai'
                : generatedRefTab;
            const leftSrc = effectiveTab === 'pose'
              ? sheet.poseDecomposed
              : effectiveTab === 'template'
                ? sheet.templateOriginal
                : sheet.original;
            const leftTitle = effectiveTab === 'pose'
              ? '姿势拆解图'
              : effectiveTab === 'template'
                ? '模板原部件'
                : 'AI 发送轮廓';
            const leftTransparent = effectiveTab !== 'ai';
            return (
              <div key={sheet.original || index} className="rs-sheet-pair">
                <figure>
                  <div className={`rs-image-frame rs-gen-ref-frame${leftTransparent ? ' is-checker' : ''}`}>
                    <img
                      src={leftSrc}
                      alt={`部件版 ${index + 1} ${leftTitle}`}
                      className="rs-zoomable"
                      title="点击放大查看"
                      onClick={() => onOpenLightbox(leftSrc, `部件版 ${index + 1} · ${leftTitle}`, leftTransparent)}
                    />
                  </div>
                  <figcaption className="rs-sheet-caption">
                    <span>{leftTitle}</span>
                    {(sheet.poseDecomposed || sheet.templateOriginal) && onGeneratedRefTabChange && (
                      <span className="rs-sheet-ref-tabs" role="group" aria-label="左侧对照底图切换">
                        <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'ai'} onClick={() => onGeneratedRefTabChange('ai')}>轮廓底图</button>
                        {sheet.poseDecomposed && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'pose'} onClick={() => onGeneratedRefTabChange('pose')}>姿势拆解</button>}
                        {sheet.templateOriginal && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'template'} onClick={() => onGeneratedRefTabChange('template')}>原版部件</button>}
                      </span>
                    )}
                  </figcaption>
                </figure>
                <figure>
                  <div className="rs-image-frame">
                    <img
                      key={sheet.current}
                      src={sheet.current}
                      alt={`部件版 ${index + 1} 当前结果`}
                      className="rs-zoomable rs-image-reveal"
                      title="点击放大查看"
                      onClick={() => { if (!isRepainting) onOpenLightbox(sheet.current, `部件版 ${index + 1} · 当前结果`); }}
                    />
                    {isRepainting && currentActiveGen && (
                      <GeneratingOverlay active={currentActiveGen} progress={currentProgress} compact onCancel={canCancel ? onCancelRun : undefined} />
                    )}
                  </div>
                  <figcaption className="rs-sheet-caption">
                    <span>{isRepainting ? '正在重画中…' : `部件版 ${index + 1} 生成结果`}</span>
                    {!activeView.readOnly && activeView.sheets[index]?.current && (
                      <span className="rs-sheet-caption-actions">
                        {onDownloadBlob && (
                          <button
                            type="button"
                            className="rs-quiet"
                            disabled={panelBusy}
                            onClick={() => onDownloadBlob(activeView.sheets[index].current!, `${runFullTitle}-部件版${index + 1}-结果.png`)}
                          >
                            <Download size={12} />下载
                          </button>
                        )}
                        {sheetReplaceInputs && onReplaceSheet && (
                          <>
                            <button
                              type="button"
                              className="rs-quiet"
                              data-reskin-sheet-replace={index}
                              disabled={panelBusy}
                              title="外部修图后直接上传替换整张部件版（不扣请求）"
                              onClick={() => sheetReplaceInputs.current[index]?.click()}
                            >
                              <Upload size={12} />替换整张
                            </button>
                            <input
                              ref={(element) => { sheetReplaceInputs.current[index] = element; }}
                              className="rs-file"
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              tabIndex={-1}
                              aria-label={`上传替换部件版 ${index + 1}`}
                              data-reskin-sheet-replace-input={index}
                              disabled={panelBusy}
                              onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceSheet(index, file); }}
                            />
                          </>
                        )}
                      </span>
                    )}
                  </figcaption>
                </figure>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
