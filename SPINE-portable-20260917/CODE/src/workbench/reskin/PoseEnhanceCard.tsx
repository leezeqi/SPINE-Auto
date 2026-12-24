import { Eye, EyeOff, LoaderCircle } from 'lucide-react';
import type { ReskinRibbonMode } from '../../modules/reskin/core/contracts.ts';
import { CURRENT_OUTPUT_RULES, type ReskinRunView } from '../../modules/reskin/runner';
import type { LocalWorkingHint } from '../../modules/reskin/taskManager';

export function PoseEnhanceCard({
  activeView,
  panelBusy,
  currentWorking,
  poseDeviatedCount,
  onTogglePoseOption,
  onUpgradeOutput,
  onToggleWeaponSlot,
  onToggleAllWeaponSlots,
}: {
  activeView: ReskinRunView;
  panelBusy: boolean;
  currentWorking: LocalWorkingHint | null;
  poseDeviatedCount: number;
  onTogglePoseOption: (change: {
    poseClamp?: boolean;
    poseFidelityBlend?: boolean;
    ribbonMode?: ReskinRibbonMode;
    backAccessoryEnabled?: boolean;
  }) => void;
  onUpgradeOutput: () => void;
  onToggleWeaponSlot: (slotIndex: number) => void;
  onToggleAllWeaponSlots: (hideAll: boolean) => void;
}) {
  const hasFreeParts = activeView.record.partMode === 'free' || activeView.parts.some((part) => part.freeVersions.length > 0);
  const hasRibbonControls = activeView.record.pose != null && (activeView.clothChainCount > 0 || activeView.hasRibbonRig);
  const showPoseGuardControls = !activeView.readOnly && activeView.record.pose != null && (hasFreeParts || hasRibbonControls);
  const showWeaponSlotControls = !activeView.readOnly && activeView.weaponSlots.length > 0;
  if (!showPoseGuardControls && !showWeaponSlotControls) return null;

  const ribbonMode: ReskinRibbonMode = activeView.record.ribbonMode ?? (activeView.record.backAccessoryEnabled === false ? 'off' : 'auto');
  const hiddenWeaponSlotSet = new Set(activeView.record.hiddenWeaponSlots ?? []);
  const allWeaponsHidden = activeView.weaponSlots.length > 0 && activeView.weaponSlots.every((slot) => hiddenWeaponSlotSet.has(slot.slotIndex));

  return (
    <div className="rs-side-card rs-enhance" data-reskin-enhance>
      <div className="rs-section-head">
        <strong>{showPoseGuardControls && showWeaponSlotControls ? '贴回优化与武器槽位' : showPoseGuardControls ? '贴回优化' : '武器槽位控制'}</strong>
        <small>本地即时生效 · 不发请求</small>
      </div>
      {showPoseGuardControls && <div className="rs-enhance-group">
        {hasFreeParts && <div className="rs-enhance-toggles">
          <label className="rs-design-toggle" title="默认不勾以保持每个独立部件轮廓完整与关节旋转重叠区；仅在个别部件明显超出轮廓时勾选辅助修边">
            <input type="checkbox" data-reskin-pose-clamp checked={activeView.record.poseClamp === true} disabled={panelBusy} onChange={(event) => onTogglePoseOption({ poseClamp: event.target.checked })} />溢出修边（默认不勾）
          </label>
          {(activeView.record.partMode ?? 'template') !== 'free' && <label className="rs-design-toggle" title="在无遮挡的正面区域融合同姿势图高清纹理，接缝与遮挡区域平滑过渡">
            <input type="checkbox" data-reskin-pose-blend checked={activeView.record.poseFidelityBlend === true} disabled={panelBusy} onChange={(event) => onTogglePoseOption({ poseFidelityBlend: event.target.checked })} />同姿势高保真
          </label>}
        </div>}
        {hasRibbonControls && <div className="rs-enhance-ribbon" data-reskin-ribbon-controls>
          <div className="rs-enhance-label">
            <span>飘带处理</span>
            <span className="rs-ribbon-status" data-reskin-ribbon-strategy={activeView.activeRibbonStrategy}>
              {activeView.activeRibbonStrategy === 'cloth-chain'
                ? `模板柔体链（${activeView.clothChainCount} 条）`
                : activeView.activeRibbonStrategy === 'ribbon-rig'
                  ? `物理飘带骨链（${activeView.ribbonStrandCount} 条独立骨链）`
                  : '已关闭'}
            </span>
          </div>
          <div className="rs-segment rs-ribbon-segment" role="group" aria-label="飘带处理" data-reskin-ribbon-mode>
            <button
              type="button"
              data-reskin-ribbon-opt="auto"
              aria-pressed={ribbonMode === 'auto'}
              disabled={panelBusy}
              title="自动选择最佳方案：新版自由生成优先沿用模板自带柔体布料链，无自带布料链或旧版生成图自动启用 3 骨物理飘带"
              onClick={() => { if (ribbonMode !== 'auto') onTogglePoseOption({ ribbonMode: 'auto' }); }}
            >自动</button>
            {activeView.clothChainCount > 0 && <button
              type="button"
              data-reskin-ribbon-opt="cloth-chain"
              aria-pressed={ribbonMode === 'cloth-chain'}
              disabled={panelBusy}
              title={`沿用模板自带的 ${activeView.clothChainCount} 条多骨柔体布料链，保持全动作自然甩动，不额外叠挂背饰`}
              onClick={() => { if (ribbonMode !== 'cloth-chain') onTogglePoseOption({ ribbonMode: 'cloth-chain' }); }}
            >模板柔体链</button>}
            {activeView.hasRibbonRig && <button
              type="button"
              data-reskin-ribbon-opt="ribbon-rig"
              aria-pressed={ribbonMode === 'ribbon-rig'}
              disabled={panelBusy}
              title={`为左右独立飘带绑定 3 骨弹簧阻尼物理骨链，在待机/跑动/攻击/受击/倒地等全动作中自动柔和甩动且贴地防穿模（${activeView.ribbonStrandCount} 条独立骨链，0 请求即时生效）`}
              onClick={() => { if (ribbonMode !== 'ribbon-rig') onTogglePoseOption({ ribbonMode: 'ribbon-rig' }); }}
            >物理飘带骨链</button>}
            <button
              type="button"
              data-reskin-ribbon-opt="off"
              aria-pressed={ribbonMode === 'off'}
              disabled={panelBusy}
              title="关闭额外物理飘带挂载与柔体链特殊处理"
              onClick={() => { if (ribbonMode !== 'off') onTogglePoseOption({ ribbonMode: 'off' }); }}
            >关闭</button>
          </div>
        </div>}
        {activeView.poseAudit && <small>本地同姿势核对：轮廓重合度 {Math.round(activeView.poseAudit.silhouetteIoU * 100)}%{poseDeviatedCount > 0 ? `，检测到 ${poseDeviatedCount} 个部件有偏离（下方点「偏离同姿势图」可一键选中）` : '，整体轮廓与同姿势图贴合良好'}。</small>}
        {(activeView.record.outputRules ?? 0) < CURRENT_OUTPUT_RULES && <button
          type="button"
          className="rs-quiet"
          data-reskin-upgrade-output
          disabled={panelBusy}
          title="用当前最新对齐与贴回规则本地重算预览和导出文件（不发付费生图请求）"
          onClick={onUpgradeOutput}
        >按最新规则本地重算贴回</button>}
      </div>}
      {showWeaponSlotControls && <div className="rs-enhance-group">
        <div className="rs-enhance-label">
          <span>{activeView.weaponSlots.length > 1 ? '武器槽位（导出 Spine 生效，双持可单持或空手）' : '武器显示（导出 Spine 生效）'}</span>
        </div>
        <div className="rs-weapon-chips" role="group" aria-label="武器槽位开关">
          {activeView.weaponSlots.map((slot) => {
            const isHidden = hiddenWeaponSlotSet.has(slot.slotIndex);
            return <button key={slot.slotIndex} type="button" className="rs-weapon-chip" data-reskin-weapon-slot={slot.slotIndex} data-hidden={isHidden || undefined} aria-pressed={isHidden} disabled={panelBusy} title={isHidden ? `点击恢复显示 ${slot.label}` : `点击在预览和导出的 Spine 文件中隐藏 ${slot.label}`} onClick={() => onToggleWeaponSlot(slot.slotIndex)}>
              {isHidden ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
              <span>{activeView.weaponSlots.length > 1 ? slot.label : isHidden ? '武器已隐藏' : '隐藏武器'}</span>
              {activeView.weaponSlots.length > 1 && isHidden && <span>· 已隐藏</span>}
            </button>;
          })}
          {activeView.weaponSlots.length > 1 && <button type="button" className="rs-quiet rs-weapon-chip-all" data-reskin-weapon-all disabled={panelBusy} onClick={() => onToggleAllWeaponSlots(!allWeaponsHidden)}>
            {allWeaponsHidden ? '全部显示' : '隐藏全部武器'}
          </button>}
        </div>
      </div>}
      {currentWorking?.where === 'enhance' && <p className="rs-working" role="status" data-reskin-enhance-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
    </div>
  );
}

export function ClarityCard({
  activeView,
  sharpOn,
  panelBusy,
  onSetSharp,
}: {
  activeView: ReskinRunView;
  sharpOn: boolean;
  panelBusy: boolean;
  onSetSharp: (sharp: boolean) => void;
}) {
  if (activeView.readOnly || (!activeView.canBeSharp && !sharpOn)) return null;
  return (
    <div className="rs-side-card rs-clarity" data-reskin-clarity>
      <div className="rs-clarity-row">
        <strong>成品清晰度</strong>
        <div className="rs-segment" role="group" aria-label="成品清晰度">
          <button type="button" aria-pressed={!sharpOn} disabled={panelBusy} onClick={() => { if (sharpOn) onSetSharp(false); }}>模板原尺寸</button>
          <button type="button" aria-pressed={sharpOn} disabled={panelBusy} onClick={() => { if (!sharpOn) onSetSharp(true); }}>2 倍清晰</button>
        </div>
      </div>
      <small>{sharpOn ? '贴图的长和宽是模板的 2 倍，骨骼、动作和在游戏里的大小都不变。' : '贴图和模板一样大，模型画的细节会丢掉一些。'}切换不花请求。</small>
    </div>
  );
}
