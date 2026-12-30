import type { Dispatch, SetStateAction } from 'react';
import { Download, Maximize2 } from 'lucide-react';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import { chineseSlotLabelOf, LABEL_BAND_PX } from '../../modules/reskin/core/slotLabels.ts';
import { viewLabelChinese } from '../../modules/reskin/core/viewGroups.ts';
import type { ReskinRunView } from '../../modules/reskin/runner';
import type { ViewUrls } from './reskinPrefs';

export type HoveredSheetSlot = {
  sheetIndex: number;
  regionName: string;
  label: string;
  zhLabel: string;
};

export function SheetTrioComparison({
  urls,
  activeView,
  runFullTitle,
  runPartMode,
  panelBusy,
  hoveredSheetSlot,
  onHoverSlot,
  onOpenLightbox,
  onDownloadBlob,
  allowDownload,
  canEditPart = false,
  overriddenRegions,
  trimmedRegions,
  onEditSlot,
}: {
  urls: ViewUrls;
  activeView: ReskinRunView;
  runFullTitle: string;
  runPartMode: ReskinPartMode;
  panelBusy: boolean;
  hoveredSheetSlot: HoveredSheetSlot | null;
  onHoverSlot: Dispatch<SetStateAction<HoveredSheetSlot | null>>;
  onOpenLightbox: (src: string, title: string, transparent?: boolean) => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  allowDownload: boolean;
  canEditPart?: boolean;
  overriddenRegions?: ReadonlySet<string>;
  trimmedRegions?: ReadonlySet<string>;
  onEditSlot?: (target: HoveredSheetSlot) => void;
}) {
  const labelMap = activeView.slotLabels ?? {};
  const interactiveSlots = Boolean(canEditPart && onEditSlot);
  return (
    <div className="rs-sheet-trio-list" data-reskin-sheet-trio-list>
      {urls.sheets.map((sheet, index) => {
        const rawSheet = activeView.sheets[index];
        const baseSheetTitle = urls.sheets.length > 1 ? `部件版 ${index + 1}` : '部件版';
        const isPhantomCompletionSheet = rawSheet?.trackRole === 'phantom-completion';
        const isCompanionSheet = rawSheet?.trackRole === 'companion-sheet';
        const sheetTitle = isPhantomCompletionSheet
          ? `${baseSheetTitle} · 魔神法相补全`
          : isCompanionSheet
            ? `${baseSheetTitle} · 副主体/坐骑`
            : baseSheetTitle;
        const isProtagonistViewSheet = !isPhantomCompletionSheet && !isCompanionSheet && Boolean(rawSheet?.viewKind);
        const sheetViewKind = isProtagonistViewSheet ? rawSheet!.viewKind! : undefined;
        const sheetViewLabel = sheetViewKind ? viewLabelChinese(sheetViewKind) : '';
        const isSecondaryViewSheet = Boolean(sheetViewKind && sheetViewKind !== 'front' && sheetViewKind !== 'local_variant');
        const hasOwnViewPoseForSheet = Boolean(
          isSecondaryViewSheet
          && rawSheet?.viewGroupId
          && activeView.record.viewPoses?.[rawSheet.viewGroupId] !== undefined,
        );
        const uvDirectCount = rawSheet?.uvDirectCount ?? 0;
        const planSlots = (sheet.plan?.slots ?? []).map((slot) => {
          const label = (labelMap[slot.regionName] ?? slot.regionName).trim();
          const zhLabel = chineseSlotLabelOf(label);
          return { ...slot, label, zhLabel };
        });
        const activeHover = hoveredSheetSlot?.sheetIndex === index ? hoveredSheetSlot : null;
        const renderSlotOverlay = (includeLabelBand: boolean, slotEditable: boolean) => {
          if (!sheet.plan || !planSlots.length) return null;
          return (
            <svg
              className="rs-sheet-slot-overlay"
              viewBox={`0 0 ${sheet.plan.width} ${sheet.plan.height}`}
              preserveAspectRatio="xMidYMid meet"
              aria-hidden="true"
            >
              {planSlots.map((slot) => {
                const isActive = activeHover?.regionName === slot.regionName;
                const topExtend = includeLabelBand ? Math.min(Math.max(0, slot.y - 1), LABEL_BAND_PX) : 3;
                const boxX = Math.max(1, slot.x - 3);
                const boxY = Math.max(1, slot.y - topExtend);
                const boxW = Math.min(sheet.plan!.width - boxX - 1, slot.width + 6);
                const boxH = Math.min(sheet.plan!.height - boxY - 1, slot.height + topExtend + 3);
                return (
                  <rect
                    key={slot.regionName}
                    className="rs-sheet-slot-rect"
                    data-active={isActive || undefined}
                    data-editable={slotEditable || undefined}
                    x={boxX}
                    y={boxY}
                    width={boxW}
                    height={boxH}
                    rx={8}
                    onMouseEnter={() => onHoverSlot({
                      sheetIndex: index,
                      regionName: slot.regionName,
                      label: slot.label,
                      zhLabel: slot.zhLabel,
                    })}
                    onClick={slotEditable && onEditSlot ? (event) => {
                      event.stopPropagation();
                      onEditSlot({
                        sheetIndex: index,
                        regionName: slot.regionName,
                        label: slot.label,
                        zhLabel: slot.zhLabel,
                      });
                    } : undefined}
                  >
                    <title>
                      {slotEditable
                        ? `点击单独裁剪/擦除：${slot.zhLabel}（${slot.label} · ${slot.regionName}）`
                        : `${slot.zhLabel}（${slot.label} · ${slot.regionName}）`}
                    </title>
                  </rect>
                );
              })}
            </svg>
          );
        };

        return (
          <article key={sheet.original || index} className="rs-sheet-trio-block" data-reskin-sheet-trio={index}>
            <div className="rs-sheet-trio-bar">
              <div className="rs-sheet-trio-bar-title">
                <strong>{sheetTitle}</strong>
                {sheetViewLabel && (
                  <span
                    className="rs-sheet-view-badge"
                    data-view={sheetViewKind}
                    data-reskin-sheet-view-badge={sheetViewKind}
                  >
                    {sheetViewLabel}
                  </span>
                )}
                <span>
                  {planSlots.length > 0
                    ? (isPhantomCompletionSheet && uvDirectCount > 0
                      ? `${planSlots.length} 个后层/被遮挡补全槽位 · 其余 ${uvDirectCount} 件正面法相部件由法相同姿势图直接 UV 切取（可在下一步逐件精修）`
                      : isSecondaryViewSheet
                        ? `${planSlots.length} 个槽位 · ${hasOwnViewPoseForSheet ? `已关联专属${sheetViewLabel}同姿势图（1:1 姿态拆解）` : '以三视图设定图为主参考 · 正面同姿势图仅对齐画风配色'}`
                        : interactiveSlots
                          ? `${planSlots.length} 个槽位 · 悬停同步高亮，点选部件可单独裁剪或擦除`
                          : `${planSlots.length} 个槽位 · 悬停同步高亮，点图放大`)
                    : '点击图片可放大查看'}
                </span>
              </div>
              {activeHover && (
                <span className="rs-sheet-hover-pill" data-reskin-sheet-hover-pill>
                  <strong>{activeHover.zhLabel}</strong>
                  <span>{activeHover.label}</span>
                  <code>{activeHover.regionName}</code>
                </span>
              )}
            </div>

            <div className="rs-sheet-trio">
              <figure className="rs-sheet-trio-col" data-reskin-sheet-col="template">
                <div className="rs-sheet-col-head">
                  <span className="rs-sheet-col-num">1</span>
                  <strong>模板原部件</strong>
                  {allowDownload && rawSheet?.templateOriginal && (
                    <button
                      type="button"
                      className="rs-icon-mini"
                      disabled={panelBusy}
                      title="下载模板原始部件图"
                      onClick={() => onDownloadBlob(rawSheet.templateOriginal!, `${runFullTitle}-${sheetTitle}-1-模板原始部件图.png`)}
                    >
                      <Download size={12} />
                    </button>
                  )}
                </div>
                {sheet.templateOriginal ? (
                  <div
                    className="rs-sheet-trio-media is-checker rs-zoomable"
                    title="点击放大查看模板原始部件图"
                    onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                    onClick={() => onOpenLightbox(sheet.templateOriginal, `${runFullTitle} · ${sheetTitle} · 模板原部件`, true)}
                  >
                    <div className="rs-sheet-trio-canvas">
                      <img src={sheet.templateOriginal} alt={`${sheetTitle} · 模板原部件`} className="rs-image-reveal" />
                      {renderSlotOverlay(false, false)}
                    </div>
                  </div>
                ) : (
                  <div className="rs-sheet-trio-empty">无模板部件图</div>
                )}
              </figure>

              <figure className="rs-sheet-trio-col" data-reskin-sheet-col="pose">
                <div className="rs-sheet-col-head">
                  <span className="rs-sheet-col-num">2</span>
                  <strong>姿势图拆解</strong>
                  <span className="rs-sheet-col-tools">
                    {interactiveSlots && sheet.poseDecomposed && (
                      <button
                        type="button"
                        className="rs-icon-mini"
                        disabled={panelBusy}
                        title="全屏放大查看"
                        onClick={() => onOpenLightbox(sheet.poseDecomposed, `${runFullTitle} · ${sheetTitle} · 姿势图拆解`, true)}
                      >
                        <Maximize2 size={12} />
                      </button>
                    )}
                    {allowDownload && rawSheet?.poseDecomposed && (
                      <button
                        type="button"
                        className="rs-icon-mini"
                        disabled={panelBusy}
                        title="下载姿势图拆解部件图"
                        onClick={() => onDownloadBlob(rawSheet.poseDecomposed!, `${runFullTitle}-${sheetTitle}-2-姿势图拆解部件图.png`)}
                      >
                        <Download size={12} />
                      </button>
                    )}
                  </span>
                </div>
                {sheet.poseDecomposed ? (
                  <div
                    className="rs-sheet-trio-media is-checker rs-zoomable"
                    title={interactiveSlots ? '点击任一部件单独裁剪/擦除' : '点击放大查看'}
                    onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                    onClick={() => onOpenLightbox(sheet.poseDecomposed, `${runFullTitle} · ${sheetTitle} · 姿势图拆解`, true)}
                  >
                    <div className="rs-sheet-trio-canvas">
                      <img src={sheet.poseDecomposed} alt={`${sheetTitle} · 姿势图拆解`} className="rs-image-reveal" />
                      {renderSlotOverlay(false, interactiveSlots)}
                    </div>
                  </div>
                ) : (
                  <div className="rs-sheet-trio-empty">
                    {isPhantomCompletionSheet
                      ? (uvDirectCount > 0
                        ? `正面 ${uvDirectCount} 件核心法相部件已由法相同姿势图直接 UV 切取；本版仅补全被遮挡与后层条带`
                        : '法相后层/遮挡补全槽位（按轮廓独立生成）')
                      : isCompanionSheet
                        ? '副主体/坐骑独立拆件槽位'
                        : '未启用同姿势图'}
                  </div>
                )}
              </figure>

              <figure className="rs-sheet-trio-col is-send" data-reskin-sheet-col="ai-input">
                <div className="rs-sheet-col-head">
                  <span className="rs-sheet-col-num is-send">3</span>
                  <strong>{runPartMode === 'free' ? 'AI 发送纯轮廓' : 'AI 发送底图'}</strong>
                  <span className="rs-sheet-send-badge">发送</span>
                  <span className="rs-sheet-col-tools">
                    {interactiveSlots && sheet.original && (
                      <button
                        type="button"
                        className="rs-icon-mini"
                        disabled={panelBusy}
                        title="全屏放大查看"
                        onClick={() => onOpenLightbox(sheet.original, `${runFullTitle} · ${sheetTitle} · AI 发送轮廓`)}
                      >
                        <Maximize2 size={12} />
                      </button>
                    )}
                    {allowDownload && rawSheet?.original && (
                      <button
                        type="button"
                        className="rs-icon-mini"
                        disabled={panelBusy}
                        title="下载发送给 AI 的底图"
                        onClick={() => onDownloadBlob(rawSheet.original, `${runFullTitle}-${sheetTitle}-3-AI发送底图.png`)}
                      >
                        <Download size={12} />
                      </button>
                    )}
                  </span>
                </div>
                <div
                  className="rs-sheet-trio-media rs-zoomable"
                  title={interactiveSlots ? '点击任一轮廓单独裁剪/擦除' : '点击放大查看'}
                  onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                  onClick={() => onOpenLightbox(sheet.original, `${runFullTitle} · ${sheetTitle} · AI 发送轮廓`)}
                >
                  <div className="rs-sheet-trio-canvas">
                    <img src={sheet.original} alt={`${sheetTitle} · AI 发送轮廓`} className="rs-image-reveal" />
                    {renderSlotOverlay(true, interactiveSlots)}
                  </div>
                </div>
              </figure>
            </div>

            {planSlots.length > 0 && (
              <div
                className="rs-sheet-legend"
                aria-label="轮廓部位标注对照"
                onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
              >
                <span className="rs-sheet-legend-title">
                  {interactiveSlots ? '点击部件裁剪：' : '部位对照：'}
                </span>
                {planSlots.map((slot) => {
                  const isActive = activeHover?.regionName === slot.regionName;
                  const isOverridden = Boolean(overriddenRegions?.has(slot.regionName));
                  const isTrimmed = !isOverridden && Boolean(trimmedRegions?.has(slot.regionName));
                  const isCustomNamed = Boolean(activeView.record.customSlotLabels?.[slot.regionName]);
                  return (
                    <button
                      key={slot.regionName}
                      type="button"
                      className="rs-sheet-legend-chip"
                      data-active={isActive || undefined}
                      data-editable={interactiveSlots || undefined}
                      data-overridden={isOverridden || undefined}
                      data-trimmed={isTrimmed || undefined}
                      data-custom-label={isCustomNamed || undefined}
                      data-reskin-sheet-chip={slot.regionName}
                      title={interactiveSlots
                        ? `点击单独裁剪或修改部位名：「${slot.zhLabel} · ${slot.label}」（原部件：${slot.regionName}）`
                        : `${slot.zhLabel} · ${slot.label}（原部件：${slot.regionName}）`}
                      onMouseEnter={() => onHoverSlot({
                        sheetIndex: index,
                        regionName: slot.regionName,
                        label: slot.label,
                        zhLabel: slot.zhLabel,
                      })}
                      onFocus={() => onHoverSlot({
                        sheetIndex: index,
                        regionName: slot.regionName,
                        label: slot.label,
                        zhLabel: slot.zhLabel,
                      })}
                      onClick={interactiveSlots && onEditSlot ? () => onEditSlot({
                        sheetIndex: index,
                        regionName: slot.regionName,
                        label: slot.label,
                        zhLabel: slot.zhLabel,
                      }) : undefined}
                    >
                      <strong>{slot.zhLabel}</strong>
                      <span>{slot.label}</span>
                      {isCustomNamed && <em className="rs-sheet-chip-badge">已改名</em>}
                      {isOverridden && <em className="rs-sheet-chip-badge">已裁</em>}
                      {isTrimmed && <em className="rs-sheet-chip-badge is-trim">缩减</em>}
                    </button>
                  );
                })}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
