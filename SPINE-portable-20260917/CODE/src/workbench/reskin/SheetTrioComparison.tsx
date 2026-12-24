import type { Dispatch, SetStateAction } from 'react';
import { Download, Maximize2 } from 'lucide-react';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import { chineseSlotLabelOf, LABEL_BAND_PX } from '../../modules/reskin/core/slotLabels.ts';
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
        const sheetTitle = urls.sheets.length > 1 ? `部件版 ${index + 1}` : '部件版';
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
                <strong>{urls.sheets.length > 1 ? `${sheetTitle} · 三图对比` : '部件拆解与发送轮廓三图对比'}</strong>
                <span>
                  {planSlots.length > 0
                    ? (interactiveSlots
                      ? `共 ${planSlots.length} 个部位槽位 · 悬停同步高亮，点击图 ②/③ 任一部件或下方标签即可单独裁剪/擦除`
                      : `共 ${planSlots.length} 个部位槽位 · 悬停任一部件三图同步高亮，点击任意图可 100% 放大`)
                    : '点击任意图可 100% 放大查看'}
                </span>
              </div>
              {activeHover && (
                <span className="rs-sheet-hover-pill" data-reskin-sheet-hover-pill>
                  <span>对照部位：</span>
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
                  <strong>模板的原始部件图</strong>
                </div>
                {sheet.templateOriginal ? (
                  <div
                    className="rs-sheet-trio-media is-checker rs-zoomable"
                    title="点击放大查看模板的原始部件图"
                    onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                    onClick={() => onOpenLightbox(sheet.templateOriginal, `${runFullTitle} · ${sheetTitle} · 1. 模板的原始部件图`, true)}
                  >
                    <div className="rs-sheet-trio-canvas">
                      <img src={sheet.templateOriginal} alt={`${sheetTitle} · 模板的原始部件图`} className="rs-image-reveal" />
                      {renderSlotOverlay(false, false)}
                    </div>
                  </div>
                ) : (
                  <div className="rs-sheet-trio-empty">未读取到模板原始部件图</div>
                )}
                <figcaption className="rs-sheet-col-caption">
                  <span>原 Spine 模板各槽位原始部件（同版位 1:1 排布）</span>
                  {allowDownload && rawSheet?.templateOriginal && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={panelBusy}
                      onClick={() => onDownloadBlob(rawSheet.templateOriginal!, `${runFullTitle}-${sheetTitle}-1-模板原始部件图.png`)}
                    >
                      <Download size={12} />下载
                    </button>
                  )}
                </figcaption>
              </figure>

              <figure className="rs-sheet-trio-col" data-reskin-sheet-col="pose">
                <div className="rs-sheet-col-head">
                  <span className="rs-sheet-col-num">2</span>
                  <strong>姿势图按模板拆解后的部件图</strong>
                </div>
                {sheet.poseDecomposed ? (
                  <div
                    className="rs-sheet-trio-media is-checker rs-zoomable"
                    title={interactiveSlots ? '点击任一部件可单独裁剪/擦除；点击空白处可放大全图' : '点击放大查看姿势图按模板部件拆解后的部件图'}
                    onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                    onClick={() => onOpenLightbox(sheet.poseDecomposed, `${runFullTitle} · ${sheetTitle} · 2. 姿势图按模板拆解后的部件图`, true)}
                  >
                    <div className="rs-sheet-trio-canvas">
                      <img src={sheet.poseDecomposed} alt={`${sheetTitle} · 姿势图按模板拆解后的部件图`} className="rs-image-reveal" />
                      {renderSlotOverlay(false, interactiveSlots)}
                    </div>
                  </div>
                ) : (
                  <div className="rs-sheet-trio-empty">
                    本次未生成同姿势图，跳过姿势图拆解，右侧直接按模板部件生成纯轮廓
                  </div>
                )}
                <figcaption className="rs-sheet-col-caption">
                  <span>{sheet.poseDecomposed ? '皮肤同姿势图按模板部件拆解切片并补齐关节遮挡后的部件图' : '未启用同姿势图时无姿势拆解图'}</span>
                  {interactiveSlots && sheet.poseDecomposed && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={panelBusy}
                      onClick={() => onOpenLightbox(sheet.poseDecomposed, `${runFullTitle} · ${sheetTitle} · 2. 姿势图按模板拆解后的部件图`, true)}
                    >
                      <Maximize2 size={12} />放大
                    </button>
                  )}
                  {allowDownload && rawSheet?.poseDecomposed && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={panelBusy}
                      onClick={() => onDownloadBlob(rawSheet.poseDecomposed!, `${runFullTitle}-${sheetTitle}-2-姿势图拆解部件图.png`)}
                    >
                      <Download size={12} />下载
                    </button>
                  )}
                </figcaption>
              </figure>

              <figure className="rs-sheet-trio-col is-send" data-reskin-sheet-col="ai-input">
                <div className="rs-sheet-col-head">
                  <span className="rs-sheet-col-num is-send">3</span>
                  <strong>{runPartMode === 'free' ? '即将发送给 AI 生图的纯轮廓部件图' : '即将发送给 AI 生图的部件底图'}</strong>
                  <span className="rs-sheet-send-badge">发送给 AI</span>
                </div>
                <div
                  className="rs-sheet-trio-media rs-zoomable"
                  title={interactiveSlots ? '点击任一纯轮廓可单独裁剪/擦除；点击空白处可放大全图' : '点击放大查看即将发送给 AI 生图的纯轮廓部件图'}
                  onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                  onClick={() => onOpenLightbox(sheet.original, `${runFullTitle} · ${sheetTitle} · 3. ${runPartMode === 'free' ? '即将发送给 AI 生图的纯轮廓部件图' : '即将发送给 AI 生图的部件底图'}`)}
                >
                  <div className="rs-sheet-trio-canvas">
                    <img src={sheet.original} alt={`${sheetTitle} · 即将发送给 AI 生图的纯轮廓部件图`} className="rs-image-reveal" />
                    {renderSlotOverlay(true, interactiveSlots)}
                  </div>
                </div>
                <figcaption className="rs-sheet-col-caption">
                  <span>
                    {runPartMode === 'free'
                      ? (sheet.poseDecomposed
                        ? '按左图拆解后的部件进行轮廓纯色填充，并在每个轮廓上方标注对应部位'
                        : '按模板部件进行轮廓纯色填充，并在每个轮廓上方标注对应部位')
                      : '发送给生图模型上色换装的部件底图'}
                  </span>
                  {interactiveSlots && sheet.original && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={panelBusy}
                      onClick={() => onOpenLightbox(sheet.original, `${runFullTitle} · ${sheetTitle} · 3. 即将发送给 AI 生图的纯轮廓部件图`)}
                    >
                      <Maximize2 size={12} />放大
                    </button>
                  )}
                  {allowDownload && rawSheet?.original && (
                    <button
                      type="button"
                      className="rs-quiet"
                      disabled={panelBusy}
                      onClick={() => onDownloadBlob(rawSheet.original, `${runFullTitle}-${sheetTitle}-3-AI生图纯轮廓部件图.png`)}
                    >
                      <Download size={12} />下载
                    </button>
                  )}
                </figcaption>
              </figure>
            </div>

            {planSlots.length > 0 && (
              <div
                className="rs-sheet-legend"
                aria-label="轮廓部位标注对照"
                onMouseLeave={() => onHoverSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
              >
                <span className="rs-sheet-legend-title">
                  {interactiveSlots ? '部位对照（点击单个裁剪）：' : '部位标注对照：'}
                </span>
                {planSlots.map((slot) => {
                  const isActive = activeHover?.regionName === slot.regionName;
                  const isOverridden = Boolean(overriddenRegions?.has(slot.regionName));
                  const isTrimmed = !isOverridden && Boolean(trimmedRegions?.has(slot.regionName));
                  return (
                    <button
                      key={slot.regionName}
                      type="button"
                      className="rs-sheet-legend-chip"
                      data-active={isActive || undefined}
                      data-editable={interactiveSlots || undefined}
                      data-overridden={isOverridden || undefined}
                      data-trimmed={isTrimmed || undefined}
                      data-reskin-sheet-chip={slot.regionName}
                      title={interactiveSlots
                        ? `点击单独裁剪/擦除「${slot.zhLabel} · ${slot.label}」（${slot.regionName}）`
                        : `${slot.zhLabel} · ${slot.label}（模板部件名：${slot.regionName}）`}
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
                      {isOverridden && <em className="rs-sheet-chip-badge">已裁剪</em>}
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
