import { useEffect, useId, useRef, useState } from 'react';
import { Copy, Eraser, FileImage, PenLine, RotateCcw, Trash2 } from 'lucide-react';
import type { BackgroundDocumentV2, MaskRef } from '../background-v2/documentTypes.ts';
import type { ColorSample, CutoutStage, ParameterSpec, PixelPoint, RGB } from '../cutout-processing/types.ts';
import { WorkspaceNumber } from './WorkspaceNumber.tsx';
import {
  PROFESSIONAL_SCOPE_KINDS,
  PROFESSIONAL_SCOPE_LABELS,
  addCombinationBackgroundColor,
  canLoadAlgorithm,
  clearProfessional,
  copyAsCustom,
  professionalCatalog,
  professionalCombinations,
  professionalState,
  professionalStepControls,
  removeCombinationBackgroundColor,
  setCombinationBackgroundColor,
  setCombinationStage,
  setProfessionalActive,
  setProfessionalScope,
  setRecipeParameter,
  type PointPickTarget,
  setRecipeStage,
  type ProfessionalScopeKind,
} from './professionalOperations.ts';

export type ProfessionalChange = (draft: BackgroundDocumentV2) => BackgroundDocumentV2;
export type ProfessionalPanelProps = {
  document: BackgroundDocumentV2;
  size: {width: number; height: number};
  disabled: boolean;
  busy: boolean;
  activeGesture: string | null;
  syncToken: number;
  viewOnly: boolean;
  drawingScope: ProfessionalScopeKind | null;
  pickTarget: PointPickTarget | null;
  onChange(label: string, change: ProfessionalChange): void;
  onGestureStart(key: string, label: string): boolean;
  onGestureValue(key: string, change: ProfessionalChange): void;
  onGestureCommit(key: string, commit: boolean): void;
  onLoadAlgorithm(id: string): void;
  onLoadCombination(name: string): void;
  onDrawScope(which: ProfessionalScopeKind): void;
  onCancelScope(): void;
  onImportSecondSource(file: File): void;
  onClearSecondSource(): void;
  onRequestPointPick(target: PointPickTarget): void;
};

const UNIT_LABELS: Record<string, string> = {'source-px': 'px', 'color-distance': '', percent: '%', alpha: '', passes: '次', 'px²': 'px²'};

function toHex(color: RGB): string {
  return '#' + color.map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0')).join('');
}
function fromHex(value: string): RGB {
  const match = /^#([0-9a-f]{6})$/iu.exec(value.trim());
  if (!match) return [255, 255, 255];
  const parsed = Number.parseInt(match[1]!, 16);
  return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
}
function scopeSummary(value: unknown): string {
  if (!value) return '未设置';
  const item = value as {kind?: string; mask?: MaskRef; width?: number; height?: number};
  if (item.kind === 'whole-image') return '整图';
  if (item.kind === 'mask' && item.mask) return `${item.mask.width}×${item.mask.height}`;
  return `${item.width}×${item.height}`;
}

const sameTarget = (left: PointPickTarget | null, right: PointPickTarget | null) => !!left && !!right
  && left.branch === right.branch && left.stageIndex === right.stageIndex && left.key === right.key && left.replaceSample === right.replaceSample;

/** One writer shape for every holder, so no control can be routed to the wrong place. */
type Writer = (value: unknown) => ProfessionalChange;

export function ProfessionalPanel(props: ProfessionalPanelProps) {
  const {document, size, disabled, busy, activeGesture, syncToken, viewOnly, drawingScope, pickTarget, onChange, onGestureStart, onGestureValue, onGestureCommit} = props;
  const groupId = useId().replaceAll(':', '');
  const state = professionalState(document, size);
  const catalog = professionalCatalog(size);
  const combinations = professionalCombinations(size);
  const config = document.professional.config;
  const recipe = config?.recipe ?? null;
  const stagesOnly = config?.execution?.kind === 'stages-only';
  const blocked = disabled || busy || viewOnly;
  const [algorithmId, setAlgorithmId] = useState(state.algorithmId ?? catalog[0]!.id);
  const [combinationName, setCombinationName] = useState(state.combinationName ?? combinations[0]!.name);
  const [notes, setNotes] = useState<string[]>([]);
  const followed = useRef<{algorithmId: string | null; combinationName: string | null}>({algorithmId: null, combinationName: null});

  // Follow the document, but never fight a choice the user just made in the selectors.
  useEffect(() => {
    if (state.algorithmId && state.algorithmId !== followed.current.algorithmId) { setAlgorithmId(state.algorithmId); followed.current.algorithmId = state.algorithmId; }
    if (state.combinationName && state.combinationName !== followed.current.combinationName) { setCombinationName(state.combinationName); followed.current.combinationName = state.combinationName; }
  }, [state.algorithmId, state.combinationName]);

  function renderParameter(spec: ParameterSpec, value: unknown, write: Writer, path: string) {
    const gestureKey = `prof:${path}:${spec.key}`;
    const own = activeGesture === gestureKey;
    const target: PointPickTarget = {branch: 'recipe-stage', stageIndex: 0, key: spec.key};
    if (spec.kind === 'number') {
      return <WorkspaceNumber
        key={spec.key}
        field={`prof:${path}:${spec.key}`}
        label={spec.label}
        value={Number(value ?? spec.minimum ?? 0)}
        min={spec.minimum ?? 0}
        max={spec.maximum ?? 255}
        step={spec.step ?? 1}
        unit={UNIT_LABELS[spec.unit ?? ''] ?? ''}
        syncToken={syncToken}
        disabled={blocked || (!activeGesture ? false : !own)}
        onEdit={(next) => onChange(`调整${spec.label}`, write(next))}
        onGestureStart={() => onGestureStart(gestureKey, `调整${spec.label}`)}
        onGestureValue={(next) => onGestureValue(gestureKey, write(next))}
        onGestureCommit={() => onGestureCommit(gestureKey, true)}
        onGestureCancel={() => onGestureCommit(gestureKey, false)}
      />;
    }
    if (spec.kind === 'boolean') {
      return <label className="bg-switch bg-professional-boolean" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <input type="checkbox" checked={value === true} disabled={blocked} onChange={(event) => onChange(`${event.currentTarget.checked ? '开启' : '关闭'}${spec.label}`, write(event.currentTarget.checked))} />
        <span>{spec.label}</span>
      </label>;
    }
    if (spec.kind === 'select') {
      return <label className="bg-select-field" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <span>{spec.label}</span>
        <select value={String(value ?? '')} disabled={blocked} onChange={(event) => onChange(`选择${spec.label}`, write(event.currentTarget.value))}>
          {(spec.options ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>;
    }
    if (spec.kind === 'color') {
      return <div className="bg-color-field" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <label htmlFor={`${groupId}-${path}-${spec.key}`}>{spec.label}</label>
        <input id={`${groupId}-${path}-${spec.key}`} type="color" value={toHex((value as RGB | undefined) ?? [255, 255, 255])} disabled={blocked}
          onChange={(event) => onChange(`调整${spec.label}`, write(fromHex(event.currentTarget.value)))} />
      </div>;
    }
    if (spec.kind === 'colors') {
      const colors = Array.isArray(value) ? (value as RGB[]) : [];
      return <div className="bg-professional-list" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <span className="bg-professional-list-label">{spec.label} <small>1–5 色</small></span>
        {colors.map((color, index) => <div className="bg-professional-row" key={index} data-bg-professional-color={index}>
          <input type="color" aria-label={`${spec.label} ${index + 1}`} value={toHex(color)} disabled={blocked}
            onChange={(event) => { const next = colors.slice(); next[index] = fromHex(event.currentTarget.value); onChange(`调整${spec.label}`, write(next)); }} />
          <code>{color.join(', ')}</code>
          <button type="button" disabled={blocked || colors.length <= 1} onClick={() => onChange(`移除${spec.label}`, write(colors.filter((_, at) => at !== index)))}><Trash2 size={13} aria-hidden="true" />移除</button>
        </div>)}
        <button type="button" data-bg-professional-color-add disabled={blocked || colors.length >= 5} onClick={() => onChange(`添加${spec.label}`, write([...colors, [255, 255, 255] as RGB].slice(0, 5)))}>添加颜色</button>
      </div>;
    }
    if (spec.kind === 'point') {
      return <div className="bg-professional-point" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <span>{spec.label}</span>
        <code>{value ? `${(value as PixelPoint).x}, ${(value as PixelPoint).y}` : '未选择'}</code>
        <button type="button" data-bg-professional-pick={`${path}:${spec.key}`} disabled={blocked || viewOnly} className={sameTarget(pickTarget, {...target, branch: pointBranch(path)}) ? 'is-active' : ''}
          onClick={() => props.onRequestPointPick({...target, branch: pointBranch(path)})}><PenLine size={13} aria-hidden="true" />在画布取点</button>
      </div>;
    }
    if (spec.kind === 'samples') {
      const samples = Array.isArray(value) ? (value as ColorSample[]) : [];
      return <div className="bg-professional-list" key={spec.key} data-bg-professional-parameter={`${path}:${spec.key}`}>
        <span className="bg-professional-list-label">{spec.label} <small>最多 5 点</small></span>
        {samples.map((sample, index) => <div className="bg-professional-row" key={index} data-bg-professional-sample={index}>
          <i style={{backgroundColor: `rgb(${sample.color.join(' ')})`}} aria-hidden="true" />
          <code>{sample.x}, {sample.y} · RGB {sample.color.join(', ')}</code>
          <button type="button" data-bg-professional-pick-sample={index} disabled={blocked || viewOnly} onClick={() => props.onRequestPointPick({...target, branch: pointBranch(path), replaceSample: index})}>替换</button>
          <button type="button" disabled={blocked} onClick={() => onChange(`移除${spec.label}`, write(samples.filter((_, at) => at !== index)))}><Trash2 size={13} aria-hidden="true" />移除</button>
        </div>)}
        <button type="button" data-bg-professional-sample-add disabled={blocked || viewOnly || samples.length >= 5} onClick={() => props.onRequestPointPick({...target, branch: pointBranch(path), replaceSample: samples.length})}>添加采样点</button>
      </div>;
    }
    return null;
  }

  /** Path is `recipe-parameters`, `recipe-stage:<i>` or `combination-stage:<i>`. */
  function pointBranch(path: string): PointPickTarget['branch'] {
    if (path === 'recipe-parameters') return 'recipe-parameters';
    return path.startsWith('combination-stage') ? 'combination-stage' : 'recipe-stage';
  }
  function stageIndex(path: string): number {
    const parts = path.split(':');
    return Number(parts[1] ?? 0);
  }
  function writerFor(path: string, key: string): Writer {
    if (path === 'recipe-parameters') return (value) => (draft) => setRecipeParameter(draft, key, value);
    return (value) => (draft) => path.startsWith('combination-stage') ? setCombinationStage(draft, stageIndex(path), key, value) : setRecipeStage(draft, stageIndex(path), key, value);
  }

  function renderSteps(list: CutoutStage[], branch: 'recipe' | 'combination', prefix: string) {
    if (!list.length) return <p className="bg-empty">此分支没有内置步骤。</p>;
    return list.map((stage, index) => <details className="control-group bg-professional-step" key={`${stage.id}:${index}`} data-bg-professional-stage={`${prefix}:${index}`}>
      <summary>
        <input type="checkbox" data-bg-professional-step-enabled={`${prefix}:${index}`} checked={stage.enabled} disabled={blocked}
          onChange={(event) => { const value = event.currentTarget.checked; onChange(`${value ? '启用' : '停用'}步骤 ${stage.id}`, (draft) => branch === 'recipe' ? setRecipeStage(draft, index, 'enabled', value) : setCombinationStage(draft, index, 'enabled', value)); }} />
        <strong>{stage.id}</strong>
        <span className="bg-alpha-badge">保留原序 {index + 1}</span>
      </summary>
      <div className="control-group-body">
        {professionalStepControls(stage.id).map((spec) => renderParameter(spec, (stage as unknown as Record<string, unknown>)[spec.key], writerFor(`${prefix}:${index}`, spec.key), `${prefix}:${index}`))}
      </div>
    </details>);
  }

  const loadedEntry = recipe ? catalog.find((row) => row.engineId === recipe.engineId && row.mode === recipe.mode) ?? null : null;
  const candidate = catalog.find((row) => row.id === algorithmId) ?? catalog[0]!;
  const candidates = canLoadAlgorithm(candidate, document, size);

  return <div className="bg-professional" data-bg-advanced-panel="algorithms">
    <section className="bg-section" aria-labelledby={`${groupId}-catalog`}>
      <div className="bg-section-heading"><h2 id={`${groupId}-catalog`}>19 种专业算法</h2><span>{catalog.length} 种 / 完整保全</span></div>
      <div className="bg-professional-selects">
        <label className="bg-select-field"><span>算法</span>
          <select data-bg-professional-algorithm value={algorithmId} disabled={blocked} onChange={(event) => { setAlgorithmId(event.currentTarget.value); setNotes([]); }}>
            {catalog.map((row) => <option key={row.id} value={row.id}>{row.group} · {row.label}</option>)}
          </select>
        </label>
        <button type="button" data-bg-professional-load-algorithm disabled={blocked || candidates.length > 0} onClick={() => { const missing = canLoadAlgorithm(candidate, document, size); if (missing.length) { setNotes(missing); return; } props.onLoadAlgorithm(candidate.id); }}>载入算法配方</button>
        <label className="bg-select-field"><span>旧 8 组合</span>
          <select data-bg-professional-combination value={combinationName} disabled={blocked} onChange={(event) => { setCombinationName(event.currentTarget.value); setNotes([]); }}>
            {combinations.map((row) => <option key={row.name} value={row.name}>{row.name}</option>)}
          </select>
        </label>
        <button type="button" data-bg-professional-load-combination disabled={blocked} onClick={() => props.onLoadCombination(combinationName)}>载入 stages-only 组合</button>
      </div>
      {candidates.map((reason) => <p className="bg-hint bg-professional-reason" key={reason}>{reason} 已准备的输入不会执行像素或写入历史；载入完整配方时一次提交。</p>)}
      {notes.map((reason) => <p className="bg-hint bg-professional-reason" key={reason}>{reason}</p>)}
      <label className="bg-switch bg-professional-active">
        <input type="checkbox" data-bg-professional-active checked={state.active} disabled={blocked || (!state.active && state.reasons.length > 0)}
          onChange={(event) => { const value = event.currentTarget.checked; onChange(`${value ? '启用' : '停用'}专业分支`, (draft) => setProfessionalActive(draft, value, size)); }} />
        <span>启用当前专业分支</span>
      </label>
      {state.reasons.map((reason) => <p className="bg-hint bg-professional-reason" key={reason}>{reason}</p>)}
      <p className="bg-hint">载入只写入完整 typed 配方并保留当前普通设置；启用后才执行。旧重复步骤和特殊顺序不去重、不重排。</p>
      <button type="button" className="bg-reset-field" data-bg-professional-clear disabled={blocked || !config} onClick={() => onChange('清除专业分支', (draft) => clearProfessional(draft))}><RotateCcw size={13} aria-hidden="true" />清除专业分支</button>
    </section>

    <section className="bg-section" aria-labelledby={`${groupId}-inputs`}>
      <div className="bg-section-heading"><h2 id={`${groupId}-inputs`}>复合输入与范围</h2><span>{stagesOnly ? '组合分支' : recipe ? '算法分支' : '未载入'}</span></div>
      <div className="bg-professional-scopes">
        {PROFESSIONAL_SCOPE_KINDS.map((which) => <div className="bg-professional-scope" key={which} data-bg-professional-scope={which}>
          <button type="button" aria-pressed={drawingScope === which} disabled={blocked || !config} className={drawingScope === which ? 'is-active' : ''} onClick={() => (drawingScope === which ? props.onCancelScope() : props.onDrawScope(which))}><PenLine size={14} aria-hidden="true" />画{PROFESSIONAL_SCOPE_LABELS[which]}</button>
          <small>{state.scopes[which] ? `已绑定 · ${scopeSummary(state.scopes[which])}` : '未设置'}</small>
          <button type="button" data-bg-professional-scope-clear={which} disabled={blocked || !state.scopes[which]} onClick={() => onChange(`清除${PROFESSIONAL_SCOPE_LABELS[which]}`, (draft) => setProfessionalScope(draft, which, null))}><Eraser size={13} aria-hidden="true" />清除</button>
        </div>)}
      </div>
      <label className="bg-professional-file"><FileImage size={14} aria-hidden="true" /><span>第二图 PNG</span>
        <input type="file" accept="image/png" data-bg-professional-second-source disabled={blocked || !config} onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) props.onImportSecondSource(file); event.currentTarget.value = ''; }} />
      </label>
      <p className="bg-hint" data-bg-professional-second-status>{state.secondSource
        ? `已绑定 ${state.secondSource.imageId} · ${state.secondSource.width}×${state.secondSource.height}`
        : '未绑定。双背景固定主图黑底、第二图白底，尺寸一致仍不保证主体对齐。'}</p>
      {state.secondSource && <button type="button" className="bg-reset-field" disabled={blocked} onClick={props.onClearSecondSource}><Trash2 size={13} aria-hidden="true" />移除第二图</button>}
      {stagesOnly && <div className="bg-professional-list">
        <span className="bg-professional-list-label">组合背景色（可多色）</span>
        {state.backgroundColors.map((color, index) => <div className="bg-professional-row" key={index} data-bg-professional-combo-color={index}>
          <input type="color" aria-label={`组合背景色 ${index + 1}`} value={toHex(color)} disabled={blocked} onChange={(event) => { const value = fromHex(event.currentTarget.value); onChange('调整组合背景色', (draft) => setCombinationBackgroundColor(draft, index, value)); }} />
          <code>{color.join(', ')}</code>
          <button type="button" disabled={blocked || state.backgroundColors.length <= 1} onClick={() => onChange('移除组合背景色', (draft) => removeCombinationBackgroundColor(draft, index))}><Trash2 size={13} aria-hidden="true" />移除</button>
        </div>)}
        <button type="button" data-bg-professional-combo-color-add disabled={blocked} onClick={() => onChange('添加组合背景色', (draft) => addCombinationBackgroundColor(draft))}>添加背景色</button>
      </div>}
    </section>

    {recipe && loadedEntry && <section className="bg-section" aria-labelledby={`${groupId}-recipe`}>
      <div className="bg-section-heading"><h2 id={`${groupId}-recipe`}>{loadedEntry.label}</h2><span>{state.algorithmId}</span></div>
      {loadedEntry.controls.map((spec) => renderParameter(spec, (recipe.parameters as unknown as Record<string, unknown>)[spec.key], writerFor('recipe-parameters', spec.key), 'recipe-parameters'))}
      <details className="control-group"><summary><strong>配方内步骤</strong><span className="bg-alpha-badge">{recipe.stages.length} · 原序</span></summary>
        <div className="control-group-body">{renderSteps(recipe.stages, 'recipe', 'recipe-stage')}</div>
      </details>
    </section>}

    {stagesOnly && config && <section className="bg-section" aria-labelledby={`${groupId}-combination`}>
      <div className="bg-section-heading"><h2 id={`${groupId}-combination`}>组合步骤完整参数</h2><span>{config.legacyStages.length} 步骤</span></div>
      {renderSteps(config.legacyStages, 'combination', 'combination-stage')}
    </section>}

    <section className="bg-section" aria-labelledby={`${groupId}-order`}>
      <div className="bg-section-heading"><h2 id={`${groupId}-order`}>兼容顺序</h2><span>{state.order.length} 行</span></div>
      <ol className="bg-professional-order" data-bg-professional-order>
        {state.order.length === 0 && <li>尚未载入分支。</li>}
        {state.order.map((row) => <li key={row.key} data-bg-professional-order-row={row.key}>
          {row.key} · {row.status === 'active' ? '启用' : row.status === 'disabled' ? '停用' : '非当前分支'} · {row.label}
        </li>)}
      </ol>
      <button type="button" data-bg-professional-copy disabled={blocked || !recipe} onClick={() => onChange('复制兼容配方为自定义', (draft) => copyAsCustom(draft))}><Copy size={13} aria-hidden="true" />复制为自定义（保留原序）</button>
    </section>
  </div>;
}
