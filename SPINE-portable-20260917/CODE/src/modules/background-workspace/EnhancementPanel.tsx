import { useId } from 'react';
import { RotateCcw } from 'lucide-react';
import type { BackgroundDocumentV2 } from '../background-v2/documentTypes.ts';
import type { CutoutStage, RGB } from '../cutout-processing/types.ts';
import type { ColorAdjustmentKey } from '../background-v2/colorAdjustmentControls.ts';
import { WorkspaceNumber } from './WorkspaceNumber.tsx';
import {
  ENHANCEMENT_ORDER,
  EXTENDED_SECTION_IDS,
  QUICK_OVERLAY_PASSES,
  QUICK_PALETTE_COUNTS,
  QUICK_STAGE_IDS,
  SEMI_TRANSPARENT_MODES,
  colorAdjustmentCatalog,
  enhancementCatalog,
  enhancementControlBounds,
  enhancementStage,
  enhancementSummary,
  resetAllColorAdjustments,
  resetColorAdjustmentParameter,
  resetEnhancementStage,
  setColorAdjustmentEnabled,
  setColorAdjustmentParameter,
  setEnhancementEnabled,
  setEnhancementParameter,
  setQuickOverlayPasses,
  setQuickPaletteCount,
  setSemiTransparentMode,
  type EnhancementEntry,
  type SemiTransparentMode,
} from './enhancementOperations.ts';

export type EnhancementChange = (draft: BackgroundDocumentV2) => BackgroundDocumentV2;
export type EnhancementPanelProps = {
  document: BackgroundDocumentV2;
  disabled: boolean;
  busy: boolean;
  activeGesture: string | null;
  syncToken: number;
  onChange(label: string, change: EnhancementChange): void;
  onGestureStart(key: string, label: string): boolean;
  onGestureValue(key: string, change: EnhancementChange): void;
  onGestureCommit(key: string, commit: boolean): void;
};

const CATALOG = enhancementCatalog();
const COLOR_CONTROLS = colorAdjustmentCatalog();
const BY_ID = new Map(CATALOG.map((entry) => [entry.id, entry]));
/** Quick area owns three plain stages; semi-transparent is its own mode choice. */
const QUICK_ENTRIES = QUICK_STAGE_IDS.filter((id) => id !== 'alpha-overlay' && id !== 'semi-transparent-solidify').map((id) => BY_ID.get(id)!);
/** Full-parameter section keeps the stages the quick choices do not surface. */
const EXTENDED_ENTRIES = EXTENDED_SECTION_IDS.map((id) => BY_ID.get(id)!);
const UNIT_LABELS: Record<string, string> = { 'source-px': 'px', 'color-distance': '', percent: '%', alpha: '', passes: '次', 'px²': 'px²' };

function toHex(color: RGB): string {
  return '#' + color.map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('');
}
function fromHex(value: string): RGB {
  const match = /^#([0-9a-f]{6})$/iu.exec(value.trim());
  if (!match) return [0, 0, 0];
  const number = Number.parseInt(match[1]!, 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

export function EnhancementPanel({ document, disabled, busy, activeGesture, syncToken, onChange, onGestureStart, onGestureValue, onGestureCommit }: EnhancementPanelProps) {
  const groupId = useId().replaceAll(':', '');
  const summary = enhancementSummary(document);
  const blocked = disabled || busy;

  function toggle(id: CutoutStage['id'], enabled: boolean) {
    onChange(`${enabled ? '开启' : '关闭'}${labelOf(id)}`, (draft) => setEnhancementEnabled(draft, id, enabled));
  }

  function parameter(id: CutoutStage['id'], key: string, value: unknown, label: string) {
    onChange(`调整${label}`, (draft) => setEnhancementParameter(draft, id, key, value));
  }

  function parameterControls(entry: EnhancementEntry) {
    const stage = enhancementStage(document, entry.id).stage as unknown as Record<string, unknown>;
    const own = (key: string) => activeGesture === `enh:${entry.id}:${key}`;
    const gestureFree = !activeGesture;
    return <>
      {entry.controls.map((control) => {
        const spec = control;
        if (spec.kind === 'color') {
          const current = stage[spec.key] as RGB | undefined;
          return <div className="bg-color-field" key={spec.key} data-bg-enhancement-parameter={`${entry.id}:${spec.key}`}>
            <label htmlFor={`${groupId}-${entry.id}-${spec.key}`}>{spec.label}</label>
            <input
              id={`${groupId}-${entry.id}-${spec.key}`}
              type="color"
              value={toHex(current ?? [0, 0, 0])}
              disabled={blocked}
              onChange={(event) => parameter(entry.id, spec.key, fromHex(event.currentTarget.value), spec.label)}
            />
          </div>;
        }
        const gestureKey = `enh:${entry.id}:${spec.key}`;
        const coupled = enhancementControlBounds(entry.id, spec.key, stage as unknown as CutoutStage);
        return <WorkspaceNumber
          key={spec.key}
          field={`enh:${entry.id}:${spec.key}`}
          label={spec.label}
          value={Number(stage[spec.key] ?? spec.minimum ?? 0)}
          min={coupled ? Math.max(spec.minimum ?? 0, coupled.minimum) : spec.minimum ?? 0}
          max={coupled ? Math.min(spec.maximum ?? 255, coupled.maximum) : spec.maximum ?? 255}
          step={spec.step ?? 1}
          unit={UNIT_LABELS[spec.unit ?? ''] ?? ''}
          syncToken={syncToken}
          disabled={blocked || busy || (!gestureFree && !own(spec.key))}
          onEdit={(value) => parameter(entry.id, spec.key, value, `${entry.label}${spec.label}`)}
          onGestureStart={() => onGestureStart(gestureKey, `调整${entry.label}${spec.label}`)}
          onGestureValue={(value) => onGestureValue(gestureKey, (draft) => setEnhancementParameter(draft, entry.id, spec.key, value))}
          onGestureCommit={() => onGestureCommit(gestureKey, true)}
          onGestureCancel={() => onGestureCommit(gestureKey, false)}
        />;
      })}
      <button type="button" className="bg-reset-field" data-bg-enhancement-reset={entry.id} disabled={blocked} onClick={() => onChange(`重置${entry.label}`, (draft) => resetEnhancementStage(draft, entry.id))}>
        <RotateCcw size={13} aria-hidden="true" />重置本步骤
      </button>
    </>;
  }

  /** A quick choice shows its own parameters only while it is on. */
  function quickBlock(entry: EnhancementEntry) {
    if (enhancementStage(document, entry.id).stage.enabled !== true) return null;
    return <div className="bg-enhancement-row bg-enhancement-inline" data-bg-enhancement-stage={entry.id}>
      <div className="bg-enhancement-head">
        <strong>{entry.label}</strong>
        <span className="bg-alpha-badge" data-bg-alpha-badge={entry.id}>{entry.alphaNote}</span>
      </div>
      {parameterControls(entry)}
    </div>;
  }

  /** The full-parameter section keeps the stages the four quick choices do not surface. */
  function stageRow(entry: EnhancementEntry) {
    const enabled = enhancementStage(document, entry.id).stage.enabled === true;
    return <div className="bg-enhancement-row" key={entry.id} data-bg-enhancement-stage={entry.id}>
      <div className="bg-enhancement-head">
        <label className="bg-switch">
          <input
            type="checkbox"
            data-bg-enhancement-enabled={entry.id}
            checked={enabled}
            disabled={blocked}
            onChange={(event) => toggle(entry.id, event.currentTarget.checked)}
          />
          <span>{entry.label}</span>
        </label>
        <span className="bg-alpha-badge" data-bg-alpha-badge={entry.id}>{entry.alphaNote}</span>
      </div>
      {parameterControls(entry)}
    </div>;
  }

  const colorStage = enhancementStage(document, 'color-adjustments').stage as unknown as Record<string, unknown>;
  const colorEnabled = colorStage.enabled === true;

  return <section className="bg-section bg-enhancement" data-bg-enhancement aria-labelledby={`${groupId}-enhancement`}>
    <div className="bg-section-heading"><h2 id={`${groupId}-enhancement`}>配套增强</h2><span>{summary.enabledCount} 项已开启</span></div>
    <p className="bg-hint">固定顺序：线条增强 → 色彩整理 → 半透明调整 → 内描边。默认全部关闭，关闭时结果与清理一致；开启后只展开本项参数。</p>

    <div className="bg-quick-grid" role="group" aria-label="配套增强快捷">
      {(['edge-sharpen', 'color-quantize'] as CutoutStage['id'][]).map((id) => <button
        key={id}
        type="button"
        data-bg-quick-enhancement={id}
        aria-pressed={enhancementStage(document, id).stage.enabled === true}
        disabled={blocked}
        onClick={() => toggle(id, !(enhancementStage(document, id).stage.enabled === true))}
      >{labelOf(id)}</button>)}
      <label className="bg-quick-select">半透明
        <select
          data-bg-semi-mode
          value={summary.semiMode}
          disabled={blocked}
          onChange={(event) => { const mode = event.currentTarget.value as SemiTransparentMode; onChange('切换半透明调整', (draft) => setSemiTransparentMode(draft, mode)); }}
        >{SEMI_TRANSPARENT_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}</select>
      </label>
      <button
        type="button"
        data-bg-quick-enhancement="inner-stroke"
        aria-pressed={enhancementStage(document, 'inner-stroke').stage.enabled === true}
        disabled={blocked}
        onClick={() => toggle('inner-stroke', !(enhancementStage(document, 'inner-stroke').stage.enabled === true))}
      >{labelOf('inner-stroke')}</button>
    </div>

    <div className="bg-preset-row">
      <label>量化快捷档
        <select
          data-bg-quick-palette
          value={String((enhancementStage(document, 'color-quantize').stage as unknown as Record<string, unknown>).colors ?? 128)}
          disabled={blocked}
          onChange={(event) => { const value = Number(event.currentTarget.value); onChange('选择量化快捷档', (draft) => setQuickPaletteCount(draft, value)); }}
        >
          {(() => { const current = Number((enhancementStage(document, 'color-quantize').stage as unknown as Record<string, unknown>).colors ?? 128); return !QUICK_PALETTE_COUNTS.includes(current as typeof QUICK_PALETTE_COUNTS[number]) ? <option value={String(current)}>{current} 色（当前值）</option> : null; })()}
          {QUICK_PALETTE_COUNTS.map((value) => <option key={value} value={String(value)}>{value} 色</option>)}
        </select>
      </label>
      <label>透明度叠加次数
        <select
          data-bg-quick-overlay
          value={String((enhancementStage(document, 'alpha-overlay').stage as unknown as Record<string, unknown>).passes ?? 2)}
          disabled={blocked}
          onChange={(event) => { const value = Number(event.currentTarget.value); onChange('选择透明度叠加快捷档', (draft) => setQuickOverlayPasses(draft, value)); }}
        >
          {(() => { const current = Number((enhancementStage(document, 'alpha-overlay').stage as unknown as Record<string, unknown>).passes ?? 2); return !QUICK_OVERLAY_PASSES.includes(current as typeof QUICK_OVERLAY_PASSES[number]) ? <option value={String(current)}>{current} 次（当前值）</option> : null; })()}
          {QUICK_OVERLAY_PASSES.map((value) => <option key={value} value={String(value)}>{value} 次</option>)}
        </select>
      </label>
    </div>

    {QUICK_ENTRIES.map((entry) => quickBlock(entry))}
    {summary.semiMode !== 'keep' && quickBlock(BY_ID.get(summary.semiMode === 'overlay' ? 'alpha-overlay' : 'semi-transparent-solidify')!)}

    {summary.alphaNotices.length > 0 && <p className="bg-alpha-note" data-bg-alpha-note="true">
      已开启的{summary.alphaNotices.map((row) => `${row.label}（${row.note}）`).join('、')}会改变软阴影与透明材质，请对照结果确认。
    </p>}

    <details className="bg-fine">
      <summary><span>增强完整参数</span><small>{EXTENDED_ENTRIES.length} 项 / 全部范围</small></summary>
      <p className="bg-hint">除四项快捷之外，这里保留其余增强的完整取值范围；四项快捷不是功能上限。</p>
      {EXTENDED_ENTRIES.map((entry) => stageRow(entry))}
    </details>

    <details className="bg-fine">
      <summary><span>色彩调整</span><small>5 项 / 保持透明度</small></summary>
      <p className="bg-hint">只调整可见 RGB，透明度和尺寸不变。中性值为 0，中性时不改变像素，也不调用任何模型。</p>
      <div className="bg-color-enable">
        <label className="bg-switch">
          <input
            type="checkbox"
            data-bg-color-enabled
            checked={colorEnabled}
            disabled={blocked}
            onChange={(event) => { const enabled = event.currentTarget.checked; onChange(`${enabled ? '开启' : '关闭'}色彩调整`, (draft) => setColorAdjustmentEnabled(draft, enabled)); }}
          />
          <span>启用色彩调整</span>
        </label>
        <span className="bg-alpha-badge">保持透明度</span>
      </div>
      {COLOR_CONTROLS.map((control) => {
        const gestureKey = `enh:color-adjustments:${control.key}`;
        const own = activeGesture === gestureKey;
        return <div key={control.key} className="bg-color-adjustment">
          <WorkspaceNumber
            field={`enh:color-adjustments:${control.key}`}
            label={control.label}
            value={Number(colorStage[control.key] ?? 0)}
            min={control.minimum}
            max={control.maximum}
            step={control.step}
            unit={control.unit === 'percent' ? '%' : control.unit === 'degrees' ? '°' : ''}
            syncToken={syncToken}
            disabled={blocked || (!activeGesture ? false : !own)}
            onEdit={(value) => onChange(`调整${control.label}`, (draft) => setColorAdjustmentParameter(draft, control.key as ColorAdjustmentKey, value))}
            onGestureStart={() => onGestureStart(gestureKey, `调整${control.label}`)}
            onGestureValue={(value) => onGestureValue(gestureKey, (draft) => setColorAdjustmentParameter(draft, control.key as ColorAdjustmentKey, value))}
            onGestureCommit={() => onGestureCommit(gestureKey, true)}
            onGestureCancel={() => onGestureCommit(gestureKey, false)}
          />
          <button
            type="button"
            className="bg-reset-field"
            data-bg-color-reset={control.key}
            disabled={blocked || Number(colorStage[control.key] ?? 0) === 0}
            onClick={() => onChange(`重置${control.label}`, (draft) => resetColorAdjustmentParameter(draft, control.key as ColorAdjustmentKey))}
          >仅重置{control.label}</button>
        </div>;
      })}
      <button type="button" className="bg-reset-field" data-bg-color-reset-all disabled={blocked} onClick={() => onChange('重置色彩调整', (draft) => resetAllColorAdjustments(draft))}>
        <RotateCcw size={13} aria-hidden="true" />全部归零
      </button>
    </details>
    <span className="bg-enhancement-order" data-bg-enhancement-order={ENHANCEMENT_ORDER.join(',')} hidden />
  </section>;
}

function labelOf(id: CutoutStage['id']): string {
  return CATALOG.find((entry) => entry.id === id)?.label ?? id;
}
