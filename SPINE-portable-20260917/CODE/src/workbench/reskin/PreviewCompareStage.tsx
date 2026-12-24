import type { ReactNode } from 'react';
import { Eye, EyeOff, Pause, Play } from 'lucide-react';
import { TemplateSpinePlayer } from '../../modules/role-production-workbench/TemplateSpinePlayer';
import type { ReskinAt } from '../../modules/reskin/messages';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { FixedImagePlace, SlotLocalTransform } from '../../modules/template-index/staticTemplateRepository';
import {
  GeneratingOverlay,
  type ActiveGeneration,
  type GenerationProgress,
} from './GeneratingFeedback';
import { timeText, type ViewUrls } from './reskinPrefs';

export function PreviewCompareStage({
  activeView,
  urls,
  runName,
  runFullTitle,
  skinBadge,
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
  viewAt,
  currentActiveGen,
  currentProgress,
  canCancel,
  onCancelRun,
  onOpenLightbox,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName: string;
  runFullTitle: string;
  skinBadge: ReactNode;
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
  viewAt: ReskinAt | null;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  canCancel: boolean;
  onCancelRun: () => void;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
}) {
  return (
    <div className="rs-split-stage is-player">
      <header className="rs-result-head">
        <div className="rs-result-title">
          <h2>{runName}</h2>
          {skinBadge}
          <small>{timeText(activeView.record.createdAt)}{activeView.record.fake ? '，离线模拟' : ''}</small>
        </div>
        <div className="rs-result-controls">
          <div className="rs-segment" role="group" aria-label="预览方式">
            <button type="button" aria-pressed={effectiveCompareMode === 'original'} onClick={() => onCompareModeChange('original')}>对比原版</button>
            {urls.pose && <button type="button" data-reskin-compare-pose aria-pressed={effectiveCompareMode === 'pose'} onClick={() => onCompareModeChange('pose')}>同姿势图对照</button>}
            <button type="button" aria-pressed={effectiveCompareMode === 'single'} onClick={() => onCompareModeChange('single')}>只看新皮</button>
          </div>
          {activeView.weaponSlots.length > 0 && <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-hide-weapons aria-pressed={previewHideWeapons} title="仅在预览中临时隐藏武器，方便对照无武器的同姿势图（不影响导出文件）" onClick={onToggleHideWeapons}>
            {previewHideWeapons ? <><Eye size={14} aria-hidden="true" />显示武器</> : <><EyeOff size={14} aria-hidden="true" />隐藏武器对比</>}
          </button>}
          <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-bones aria-pressed={showBonesOverlay} title="在预览画布上实时显示骨骼与柔体物理骨链（用于核对动作跟随与锚点）" onClick={onToggleBonesOverlay}>骨骼</button>
          <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-mesh aria-pressed={showMeshOverlay} title="在预览画布上实时显示变形网格三角线框（用于核对跨骨蒙皮与长裙折痕）" onClick={onToggleMeshOverlay}>网格</button>
          {urls.pose && <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-pose-overlay aria-pressed={showPoseRefOverlay} title="半透明叠印已确认的同姿势母版，核对待机姿态 1:1 贴合度" onClick={onTogglePoseRefOverlay}>母版叠印</button>}
          <select aria-label="换皮预览动作" value={animation} onChange={(event) => { onAnimationChange(event.target.value); onPlayingChange(false); }}>
            {activeView.template.runtimeSets[0].animations.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
          </select>
          <button type="button" className="rs-quiet" onClick={() => onPlayingChange(!playing)}>{playing ? <><Pause size={14} aria-hidden="true" />暂停</> : <><Play size={14} aria-hidden="true" />播放</>}</button>
        </div>
      </header>
      {warning && <p className="rs-warning" role="alert">这次可能有部件画乱了，可以选「可能画错的」重画。</p>}
      <div className="rs-players" data-compare={isSplitCompare || undefined}>
        {effectiveCompareMode === 'original' && <TemplateSpinePlayer compact template={activeView.template} runtime={activeView.template.runtimeSets[0]} title="原版" hiddenSlotNames={previewHiddenSlotNames} syncAnimation={animation} syncPlaying={playing} onAnimationChange={onAnimationChange} onPlayingChange={onPlayingChange} />}
        {effectiveCompareMode === 'pose' && urls.pose && <section className="tl-player wf-compact-player rs-pose-compare" data-reskin-pose-compare aria-label="同姿势图对照">
          <div className="tl-player-main">
            <div className="tl-toolbar">
              <span className="tl-player-title">同姿势图</span>
              <label>背景<select aria-label="同姿势图背景" value={poseBg} onChange={(event) => onPoseBgChange(event.target.value as 'checker' | 'white' | 'black')}><option value="checker">棋盘</option><option value="white">白色</option><option value="black">黑色</option></select></label>
              <button type="button" className="lp-button" onClick={() => onOpenLightbox(urls.pose, `${runFullTitle} · 同姿势图`)}>查看大图</button>
            </div>
            <div className={`tl-player-stage rs-pose-compare-stage is-${poseBg}`}>
              <img src={urls.pose} alt="同姿势图" className="rs-zoomable" title="点击查看大图" onClick={() => onOpenLightbox(urls.pose, `${runFullTitle} · 同姿势图`)} />
            </div>
            <div className="tl-player-zoom rs-pose-compare-foot">
              {activeView.poseAudit
                ? <span className={`rs-audit-pill${poseDeviatedCount > 0 ? ' is-warn' : ''}`} data-reskin-pose-audit>
                    轮廓重合度 {Math.round(activeView.poseAudit.silhouetteIoU * 100)}%{poseDeviatedCount > 0 ? ` · ${poseDeviatedCount} 处偏离` : ' · 贴合良好'}
                  </span>
                : <span>已确认的同姿势参考图（无武器）</span>}
              <output>对照参考</output>
            </div>
          </div>
        </section>}
        <TemplateSpinePlayer compact template={activeView.template} runtime={activeView.template.runtimeSets[0]} title="换皮后" runtimeOverride={activeView.runtime ?? undefined} imagePlaces={imagePlaces} slotTransforms={slotTransforms} hiddenSlotNames={previewHiddenSlotNames} showBones={showBonesOverlay} showMeshWireframe={showMeshOverlay} poseOverlayUrl={urls.pose ?? null} showPoseOverlay={showPoseRefOverlay} syncAnimation={animation} syncPlaying={playing} onAnimationChange={onAnimationChange} onPlayingChange={onPlayingChange} />
        {isRepainting && currentActiveGen && viewAt === 'preview' && <GeneratingOverlay active={currentActiveGen} progress={currentProgress} onCancel={canCancel ? onCancelRun : undefined} />}
      </div>
    </div>
  );
}
