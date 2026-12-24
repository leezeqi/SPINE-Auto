import type { MutableRefObject, ReactNode } from 'react';
import { ArrowRight, Download, Undo2, Upload } from 'lucide-react';
import type { ReskinRunView } from '../../modules/reskin/runner';
import {
  GeneratingOverlay,
  LiveElapsedClock,
  type ActiveGeneration,
  type GenerationProgress,
} from './GeneratingFeedback';
import type { StepTarget } from './RunSteps';
import type { ViewUrls } from './reskinPrefs';

export function GeneratedStepView({
  activeView,
  urls,
  runName,
  runFullTitle,
  skinBadge,
  styleBox,
  generatedRefTab,
  onGeneratedRefTabChange,
  isRepainting,
  currentActiveGen,
  currentProgress,
  activeModelSuffix,
  canCancel,
  onCancelRun,
  panelBusy,
  sheetReplaceInputs,
  onOpenLightbox,
  onDownloadBlob,
  onReplaceSheet,
  panel,
  explodedPanel,
  runHistoryPromptsBox,
  onJumpToStep,
  onAcceptGenerated,
}: {
  activeView: ReskinRunView;
  urls: ViewUrls;
  runName: string;
  runFullTitle: string;
  skinBadge: ReactNode;
  styleBox: ReactNode;
  generatedRefTab: 'ai' | 'pose' | 'template';
  onGeneratedRefTabChange: (tab: 'ai' | 'pose' | 'template') => void;
  isRepainting: boolean;
  currentActiveGen: ActiveGeneration | null;
  currentProgress: GenerationProgress | null;
  activeModelSuffix: string;
  canCancel: boolean;
  onCancelRun: () => void;
  panelBusy: boolean;
  sheetReplaceInputs: MutableRefObject<Record<number, HTMLInputElement | null>>;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onReplaceSheet: (index: number, file: File) => void;
  panel: ReactNode;
  explodedPanel: ReactNode;
  runHistoryPromptsBox: ReactNode;
  onJumpToStep: (target: StepTarget) => void;
  onAcceptGenerated: () => void;
}) {
  return (
    <section className="rs-split" data-reskin-step="generated" aria-label="第 2 步：生成">
      <div className="rs-split-stage">
        <header className="rs-stage-head">
          <div className="rs-stage-title-row">
            <h2 className="rs-step-title">{runName}</h2>
            {skinBadge}
          </div>
          <small>{isRepainting && currentActiveGen ? <>正在重画选中的部件{activeModelSuffix} · 已用时 <LiveElapsedClock startedAt={currentActiveGen.startedAt} /></> : '对照输入底图与当前结果，在右侧挑选需局部重画的部件'}</small>
        </header>
        <div className="rs-sheet-pairs">{urls.sheets.map((sheet, index) => {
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
            ? '姿势图拆解部件图'
            : effectiveTab === 'template'
              ? '模板原始部件图'
              : 'AI 纯轮廓底图';
          const leftTransparent = effectiveTab !== 'ai';
          return (
            <div key={sheet.original || index} className="rs-sheet-pair">
              <figure>
                <div className={`rs-image-frame rs-gen-ref-frame${leftTransparent ? ' is-checker' : ''}`}>
                  <img src={leftSrc} alt={`部件版 ${index + 1} ${leftTitle}`} className="rs-zoomable" title="点击查看大图" onClick={() => onOpenLightbox(leftSrc, `部件版 ${index + 1} · ${leftTitle}`, leftTransparent)} />
                </div>
                <figcaption className="rs-sheet-caption">
                  <span>{leftTitle}</span>
                  {(sheet.poseDecomposed || sheet.templateOriginal) && (
                    <span className="rs-sheet-ref-tabs" role="group" aria-label="左侧对照底图切换">
                      <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'ai'} onClick={() => onGeneratedRefTabChange('ai')}>纯轮廓底图</button>
                      {sheet.poseDecomposed && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'pose'} onClick={() => onGeneratedRefTabChange('pose')}>姿势拆解图</button>}
                      {sheet.templateOriginal && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'template'} onClick={() => onGeneratedRefTabChange('template')}>模板原部件</button>}
                    </span>
                  )}
                </figcaption>
              </figure>
              <figure>
                <div className="rs-image-frame">
                  <img key={sheet.current} src={sheet.current} alt={`部件版 ${index + 1} 当前结果`} className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!isRepainting) onOpenLightbox(sheet.current, `部件版 ${index + 1} · 当前结果`); }} />
                  {isRepainting && currentActiveGen && <GeneratingOverlay active={currentActiveGen} progress={currentProgress} compact onCancel={canCancel ? onCancelRun : undefined} />}
                </div>
                <figcaption className="rs-sheet-caption">
                  <span>{isRepainting ? '当前结果 · 正在重画中…' : '当前结果'}</span>
                  {!activeView.readOnly && activeView.sheets[index]?.current && <span className="rs-sheet-caption-actions">
                    <button type="button" className="rs-quiet" aria-label={`下载部件版 ${index + 1} 当前结果`} disabled={panelBusy} onClick={() => onDownloadBlob(activeView.sheets[index].current!, `${runFullTitle}-部件版${index + 1}-当前结果.png`)}><Download size={13} />下载</button>
                    <button type="button" className="rs-quiet" data-reskin-sheet-replace={index} aria-label={`直接替换部件版 ${index + 1}`} disabled={panelBusy} title="在外部改好整张部件版后直接上传替换（不发请求，可随时撤销）" onClick={() => sheetReplaceInputs.current[index]?.click()}><Upload size={13} />直接替换整张</button>
                    <input ref={(element) => { sheetReplaceInputs.current[index] = element; }} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label={`上传替换部件版 ${index + 1}`} data-reskin-sheet-replace-input={index} disabled={panelBusy}
                      onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onReplaceSheet(index, file); }} />
                  </span>}
                </figcaption>
              </figure>
            </div>
          );
        })}</div>
      </div>
      <div className="rs-split-side">
        {styleBox}
        {panel}
        {explodedPanel}
        {runHistoryPromptsBox}
        <div className="rs-sticky-dock"><div className="rs-step-actions rs-sticky-actions">
          {!activeView.readOnly && <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => onJumpToStep('sheets')}><Undo2 size={15} />返回上一步</button>}
          <div className="rs-spacer" />
          <button type="button" className="rs-send" disabled={panelBusy} onClick={onAcceptGenerated}>满意，下一步<ArrowRight size={16} /></button>
        </div></div>
      </div>
    </section>
  );
}
