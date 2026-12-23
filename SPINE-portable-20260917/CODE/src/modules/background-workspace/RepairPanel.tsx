import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Pipette, RotateCcw, Shield, Sparkles, Trash2 } from 'lucide-react';
import type { BackgroundDocumentV2, LocalRecovery, MatteBinding, RestoreStroke } from '../background-v2/documentTypes.ts';
import type { RGB } from '../cutout-processing/types.ts';
import type { ProtectionOperation, WorkspaceRecoveryRequest } from './repairContracts.ts';
import { RepairNumber } from './RepairNumber.tsx';

export type RepairMode = 'restore' | 'protect' | 'recover';
export type BrushField = 'radius' | 'hardness' | 'opacity';
export type PickedRecoveryColor = { sequence: number; strokeId: string; rgb: RGB };

type Props = {
  document: BackgroundDocumentV2;
  mode: RepairMode;
  disabled: boolean;
  busy: boolean;
  activeGesture: string | null;
  drawing: boolean;
  syncToken: number;
  protectionOperation: ProtectionOperation;
  showProtection: boolean;
  pickedColor: PickedRecoveryColor | null;
  onModeChange(mode: RepairMode): void;
  onBrushSource(sourceSnapshotId: string): void;
  onBrushEdit(field: BrushField, value: number): void;
  onBrushGestureStart(field: BrushField): boolean;
  onBrushGestureValue(field: BrushField, value: number): void;
  onBrushGestureCommit(field: BrushField): void;
  onBrushGestureCancel(field: BrushField): void;
  onPauseShrink(paused: boolean): void;
  onProtectionOperation(operation: ProtectionOperation): void;
  onShowProtection(show: boolean): void;
  onClearProtection(): void;
  onSetStrokeEnabled(id: string, enabled: boolean): void;
  onRemoveStroke(id: string): void;
  onRequestColorPick(strokeId: string, sourceSnapshotId: string): void;
  onRecover(request: WorkspaceRecoveryRequest): void;
  onSetRecoveryEnabled(undoGroupId: string, enabled: boolean): void;
  onRemoveRecovery(undoGroupId: string): void;
};

type RecoveryScopeChoice = 'selected-strokes' | 'protection' | 'existing';
type RecoveryGroup = { undoGroupId: string; rows: LocalRecovery[] };

const operationLabels: Record<ProtectionOperation, string> = {
  add: '增加', subtract: '减去', replace: '替换', intersect: '求交',
};

function sourceName(document: BackgroundDocumentV2, id: string): string {
  const modelBaseActive = document.models.foreground.enabled || document.models.preSmoothing.enabled;
  const effectiveBaseId = modelBaseActive ? document.baseSnapshotId : document.sourceSnapshotId;
  if (effectiveBaseId === document.sourceSnapshotId && id === document.sourceSnapshotId) return '处理基底（当前与原图相同）';
  if (id === effectiveBaseId) return '处理基底';
  if (!modelBaseActive && id === document.baseSnapshotId) return '已保存的处理基底';
  if (id === document.sourceSnapshotId) return '原图';
  const extras = document.snapshots.filter(snapshot => snapshot.snapshotId !== document.sourceSnapshotId && snapshot.snapshotId !== document.baseSnapshotId);
  const index = extras.findIndex(snapshot => snapshot.snapshotId === id);
  return index < 0 ? '已保存来源' : `已保存来源 ${index + 1}`;
}

function bindingName(binding: MatteBinding, index: number): string {
  const origin = binding.origin === 'known-composite' ? '已知背景透明度' : binding.origin === 'model-estimate' ? '模型透明度' : '已确认透明度';
  return `${origin} ${index + 1}`;
}

function bindingCandidates(document: BackgroundDocumentV2, stroke: RestoreStroke): MatteBinding[] {
  const snapshots = new Map(document.snapshots.map(snapshot => [snapshot.snapshotId, snapshot]));
  return document.matteBindings.filter(binding => {
    const composite = snapshots.get(binding.compositeSnapshotId), alpha = snapshots.get(binding.alphaSnapshotId);
    return binding.compositeSnapshotId === stroke.sourceSnapshotId
      && alpha?.alphaSemantics === 'authored'
      && composite?.coordinateFrameId === binding.coordinateFrameId
      && alpha.coordinateFrameId === binding.coordinateFrameId;
  });
}

function missingBindingMessage(document: BackgroundDocumentV2, stroke: RestoreStroke): string {
  const snapshots = new Map(document.snapshots.map(snapshot => [snapshot.snapshotId, snapshot]));
  const authored = document.matteBindings.filter(binding => snapshots.get(binding.alphaSnapshotId)?.alphaSemantics === 'authored');
  if (authored.some(binding => binding.compositeSnapshotId === stroke.sourceSnapshotId)) {
    return '这条笔迹的透明度依据坐标不匹配；仍可保留恢复笔迹，但当前不能净化。';
  }
  return authored.length
    ? '现有可信透明度依据与这条笔迹来源不匹配；仍可保留恢复笔迹，但当前不能净化。'
    : '缺少可信透明度依据；仍可保留恢复笔迹，但当前不能净化。';
}

function rgbToHex(rgb: RGB): string {
  return `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
}

function hexToRgb(hex: string): RGB {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

function groupRecoveries(rows: LocalRecovery[]): RecoveryGroup[] {
  const groups = new Map<string, LocalRecovery[]>();
  for (const row of rows) {
    const group = groups.get(row.undoGroupId);
    if (group) group.push(row); else groups.set(row.undoGroupId, [row]);
  }
  return [...groups].map(([undoGroupId, members]) => ({ undoGroupId, rows: members }));
}

function recoverySignature(row: LocalRecovery): string {
  return JSON.stringify(row);
}

export function RepairPanel(props: Props) {
  const { document } = props;
  const strokes = document.repairs.restoreStrokes;
  const [selected, setSelected] = useState<Set<string>>(() => new Set(strokes.at(-1) ? [strokes.at(-1)!.id] : []));
  const [bindingByStroke, setBindingByStroke] = useState<Record<string, string>>({});
  const [colorByStroke, setColorByStroke] = useState<Record<string, string>>({});
  const [strengthPct, setStrengthPct] = useState(50);
  const [boundaryRadius, setBoundaryRadius] = useState(1);
  const [scopeChoice, setScopeChoice] = useState<RecoveryScopeChoice>('selected-strokes');
  const [editingRecovery, setEditingRecovery] = useState<string | null>(null);
  const editingRecoverySignature = useRef<{ id: string; signature: string } | null>(null);
  const priorStrokeIds = useRef(strokes.map(stroke => stroke.id));
  const consumedPickSequence = useRef(0);
  const recoveryGestureStart = useRef<{ strength?: number; boundary?: number }>({});
  const recoverySection = useRef<HTMLElement>(null);
  const groups = useMemo(() => groupRecoveries(document.repairs.localRecoveries), [document.repairs.localRecoveries]);
  const formDisabled = props.disabled || props.busy || props.drawing || !!props.activeGesture;
  const brushDisabled = (field: BrushField) => props.disabled || props.busy || props.drawing
    || (!!props.activeGesture && props.activeGesture !== `repair-brush:${field}`);

  useEffect(() => {
    const previous = new Set(priorStrokeIds.current);
    const added = strokes.filter(stroke => !previous.has(stroke.id));
    priorStrokeIds.current = strokes.map(stroke => stroke.id);
    setSelected(current => {
      const valid = new Set(strokes.filter(stroke => current.has(stroke.id)).map(stroke => stroke.id));
      if (added.length) return new Set([added.at(-1)!.id]);
      return valid;
    });
    const ids = new Set(strokes.map(stroke => stroke.id));
    setBindingByStroke(current => Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))));
    setColorByStroke(current => Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))));
  }, [strokes]);

  useEffect(() => {
    if (!editingRecovery) {
      editingRecoverySignature.current = null;
      return;
    }
    const row = document.repairs.localRecoveries.find(candidate => candidate.id === editingRecovery);
    if (!row) {
      resetRecoveryDraft();
      return;
    }
    const signature = recoverySignature(row);
    const prior = editingRecoverySignature.current;
    if (prior?.id === row.id && prior.signature === signature) return;
    editingRecoverySignature.current = { id: row.id, signature };
    hydrateRecoveryDraft(row);
  }, [editingRecovery, document.repairs.localRecoveries]);

  useEffect(() => {
    const picked = props.pickedColor;
    if (!picked || picked.sequence <= consumedPickSequence.current) return;
    consumedPickSequence.current = picked.sequence;
    if (!strokes.some(stroke => stroke.id === picked.strokeId)) return;
    setColorByStroke(current => ({ ...current, [picked.strokeId]: rgbToHex(picked.rgb) }));
  }, [props.pickedColor, strokes]);

  useEffect(() => {
    if (props.mode === 'recover') recoverySection.current?.scrollIntoView({ block: 'start' });
  }, [props.mode]);

  const sourceIds = useMemo(() => {
    const ids = new Set([document.baseSnapshotId, document.sourceSnapshotId, document.repairs.brush.sourceSnapshotId]);
    for (const stroke of strokes) ids.add(stroke.sourceSnapshotId);
    if (document.repairs.protection) ids.add(document.repairs.protection.sourceSnapshotId);
    for (const binding of document.matteBindings) ids.add(binding.compositeSnapshotId);
    return [...ids].filter(id => document.snapshots.some(snapshot => snapshot.snapshotId === id));
  }, [document, strokes]);

  const protectionConflict = !!document.repairs.protection
    && document.repairs.protection.sourceSnapshotId !== document.repairs.brush.sourceSnapshotId
    && props.protectionOperation !== 'replace';
  const editingRow = document.repairs.localRecoveries.find(row => row.id === editingRecovery);
  const originalOrder = editingRow?.restoreStrokeIds.flatMap(id => {
    const stroke = strokes.find(candidate => candidate.id === id);
    return stroke && selected.has(id) ? [stroke] : [];
  }) ?? [];
  const originalIds = new Set(originalOrder.map(stroke => stroke.id));
  const selectedStrokes = [...originalOrder, ...strokes.filter(stroke => selected.has(stroke.id) && !originalIds.has(stroke.id))];
  const assignmentRows = selectedStrokes.map(stroke => {
    const candidates = bindingCandidates(document, stroke);
    const chosen = candidates.some(binding => binding.bindingId === bindingByStroke[stroke.id])
      ? bindingByStroke[stroke.id]!
      : candidates.length === 1 ? candidates[0]!.bindingId : '';
    const color = colorByStroke[stroke.id] ?? '';
    return { stroke, candidates, chosen, color };
  });
  const recoveryIssues = assignmentRows.flatMap(row => [
    ...(row.candidates.length === 0 ? [`${strokeName(strokes, row.stroke.id)}：${missingBindingMessage(document, row.stroke)}`] : []),
    ...(row.candidates.length > 1 && !row.chosen ? [`${strokeName(strokes, row.stroke.id)}需要选择透明度依据`] : []),
    ...(!row.color ? [`${strokeName(strokes, row.stroke.id)}尚未设置底色`] : []),
  ]);
  if (!selectedStrokes.length) recoveryIssues.push('请先选择至少一条恢复笔迹');
  if (scopeChoice === 'protection' && !document.repairs.protection) recoveryIssues.push('尚未建立保护范围');
  const originalEditingStrokes = new Set(editingRow?.restoreStrokeIds ?? []);
  if (editingRecovery && scopeChoice === 'existing' && selectedStrokes.some(stroke => !originalEditingStrokes.has(stroke.id))) {
    recoveryIssues.push('新增笔迹没有原净化范围，请改选“所选笔迹范围”或已有保护范围');
  }
  const compatibleGroups = new Set(assignmentRows.filter(row => row.chosen && row.color).map(row => `${row.chosen}:${row.color}`)).size;

  function updateSelection(id: string, checked: boolean) {
    setSelected(current => {
      const next = new Set(current);
      if (checked) next.add(id); else next.delete(id);
      return next;
    });
  }

  function setStrokeBinding(id: string, value: string) {
    setBindingByStroke(current => ({ ...current, [id]: value }));
  }

  function setStrokeColor(id: string, value: string) {
    setColorByStroke(current => ({ ...current, [id]: value }));
  }

  function hydrateRecoveryDraft(row: LocalRecovery) {
    const bindings: Record<string, string> = {}, colors: Record<string, string> = {};
    const strokeIds = new Set<string>();
    for (const strokeId of row.restoreStrokeIds) {
      strokeIds.add(strokeId);
      bindings[strokeId] = row.matteBindingId;
      colors[strokeId] = rgbToHex(row.backgroundRgb);
    }
    setSelected(strokeIds);
    setBindingByStroke(bindings);
    setColorByStroke(colors);
    setStrengthPct(row.strengthPct);
    setBoundaryRadius(row.boundaryRadius);
    setScopeChoice('existing');
  }

  function startEditing(row: LocalRecovery) {
    editingRecoverySignature.current = { id: row.id, signature: recoverySignature(row) };
    hydrateRecoveryDraft(row);
    setEditingRecovery(row.id);
    props.onModeChange('recover');
  }

  function resetRecoveryDraft() {
    editingRecoverySignature.current = null;
    setEditingRecovery(null);
    setStrengthPct(50);
    setBoundaryRadius(1);
    setScopeChoice('selected-strokes');
    setBindingByStroke({});
    setColorByStroke({});
  }

  function applyRecovery() {
    if (formDisabled || recoveryIssues.length) return;
    const assignments = assignmentRows.map(row => ({
      restoreStrokeId: row.stroke.id,
      matteBindingId: row.chosen,
      backgroundRgb: hexToRgb(row.color),
    }));
    const request: WorkspaceRecoveryRequest = { assignments, strengthPct, boundaryRadius };
    if (scopeChoice === 'selected-strokes') request.scope = 'selected-strokes';
    if (scopeChoice === 'protection' && document.repairs.protection) request.scope = { kind: 'mask', mask: document.repairs.protection.mask };
    if (editingRecovery) request.replaceRecoveryId = editingRecovery;
    props.onRecover(request);
  }

  return <div className="bg-repair-panel" data-bg-repair="panel" data-bg-repair-panel>
    <section className="bg-section" aria-labelledby="bg-brush-heading">
      <div className="bg-section-heading"><h2 id="bg-brush-heading">恢复画笔</h2><span>{props.drawing ? '正在绘制' : '每笔独立保存'}</span></div>
      <label className="bg-select-field" data-bg-field="repair-source"><span>画笔来源</span><select
        aria-label="画笔来源"
        value={document.repairs.brush.sourceSnapshotId}
        disabled={formDisabled}
        onChange={event => props.onBrushSource(event.currentTarget.value)}
      >{sourceIds.map(id => <option key={id} value={id}>{sourceName(document, id)}</option>)}</select></label>
      {sourceIds.some(id => id !== document.sourceSnapshotId && id !== ((document.models.foreground.enabled || document.models.preSmoothing.enabled) ? document.baseSnapshotId : document.sourceSnapshotId)) && <p className="bg-hint">旧笔迹使用的额外来源会继续随文档保存；新笔只读取当前选择的来源。</p>}
      <RepairNumber
        field="repair-radius" label="画笔半径" value={document.repairs.brush.radius} min={.5} max={150} step={.5} unit="px"
        syncToken={props.syncToken} disabled={brushDisabled('radius')}
        onEdit={value => props.onBrushEdit('radius', value)}
        onGestureStart={() => props.onBrushGestureStart('radius')}
        onGestureValue={value => props.onBrushGestureValue('radius', value)}
        onGestureCommit={() => props.onBrushGestureCommit('radius')}
        onGestureCancel={() => props.onBrushGestureCancel('radius')}
      />
      {(['hardness', 'opacity'] as const).map(field => {
        const label = field === 'hardness' ? '画笔硬度' : '画笔力度';
        return <RepairNumber
          key={field} field={`repair-${field}`} label={label} value={Math.round(document.repairs.brush[field] * 100)} min={0} max={100} step={1} unit="%"
          syncToken={props.syncToken} disabled={brushDisabled(field)}
          onEdit={value => props.onBrushEdit(field, value / 100)}
          onGestureStart={() => props.onBrushGestureStart(field)}
          onGestureValue={value => props.onBrushGestureValue(field, value / 100)}
          onGestureCommit={() => props.onBrushGestureCommit(field)}
          onGestureCancel={() => props.onBrushGestureCancel(field)}
        />;
      })}
      <div className="bg-repair-mode-grid" role="group" aria-label="补偿画笔工具">
        <button type="button" data-bg-repair-tool="restore" aria-pressed={props.mode === 'restore'} disabled={formDisabled} onClick={() => props.onModeChange('restore')}>恢复误删</button>
        <button type="button" data-bg-repair-tool="protect" aria-pressed={props.mode === 'protect'} disabled={formDisabled || protectionConflict} onClick={() => props.onModeChange('protect')}><Shield size={14} aria-hidden="true" />保护范围</button>
      </div>
      <label className="bg-check-row" data-bg-field="pause-shrink"><input type="checkbox" checked={document.repairs.pauseShrink} disabled={formDisabled} onChange={event => props.onPauseShrink(event.currentTarget.checked)} /><span><strong>暂停收边</strong><small>仅暂停有效收边与分层边缘侵蚀；羽化和净色继续按原设置执行。</small></span></label>
    </section>

    <section className="bg-section" aria-labelledby="bg-protection-heading">
      <div className="bg-section-heading"><h2 id="bg-protection-heading">保护范围</h2><span>{document.repairs.protection ? '已建立' : '未建立'}</span></div>
      <div className="bg-four-actions" role="group" aria-label="保护范围操作">
        {(Object.keys(operationLabels) as ProtectionOperation[]).map(operation => <button type="button" key={operation} data-bg-protection-operation={operation} aria-pressed={props.protectionOperation === operation} disabled={formDisabled} onClick={() => props.onProtectionOperation(operation)}>{operationLabels[operation]}</button>)}
      </div>
      {protectionConflict && <p className="bg-repair-warning" role="alert">现有保护范围来自另一画笔来源。请选择原来源，或用“替换”重新建立范围。</p>}
      <div className="bg-inline-actions">
        <button type="button" aria-pressed={props.showProtection} disabled={props.busy || props.drawing || !document.repairs.protection} onClick={() => props.onShowProtection(!props.showProtection)}>{props.showProtection ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}{props.showProtection ? '隐藏覆盖层' : '显示覆盖层'}</button>
        <button type="button" disabled={formDisabled || !document.repairs.protection} onClick={props.onClearProtection}><Trash2 size={14} aria-hidden="true" />清除范围</button>
      </div>
    </section>

    <section className="bg-section" aria-labelledby="bg-strokes-heading">
      <div className="bg-section-heading"><h2 id="bg-strokes-heading">恢复笔迹</h2><span>{strokes.length} 条</span></div>
      <div className="bg-list-actions">
        <button type="button" disabled={formDisabled || !strokes.length} onClick={() => setSelected(new Set(strokes.at(-1) ? [strokes.at(-1)!.id] : []))}>当前笔迹</button>
        <button type="button" disabled={formDisabled || !strokes.length} onClick={() => setSelected(new Set(strokes.map(stroke => stroke.id)))}>全部选择</button>
        <button type="button" disabled={formDisabled || !selected.size} onClick={() => setSelected(new Set())}>取消选择</button>
      </div>
      {!strokes.length && <p className="bg-empty">在画布上绘制后，笔迹会显示在这里。</p>}
      <div className="bg-repair-list">{strokes.map((stroke, index) => <article className="bg-repair-row" key={stroke.id} data-bg-stroke={index + 1}>
        <label className="bg-row-select"><input type="checkbox" checked={selected.has(stroke.id)} disabled={formDisabled} onChange={event => updateSelection(stroke.id, event.currentTarget.checked)} /><span><strong>笔迹 {index + 1}</strong><small>{sourceName(document, stroke.sourceSnapshotId)} · {stroke.radius}px · 硬度 {Math.round(stroke.hardness * 100)}% · 力度 {Math.round(stroke.opacity * 100)}%</small></span></label>
        <div className="bg-row-actions"><label><input type="checkbox" checked={stroke.enabled} disabled={formDisabled} onChange={event => props.onSetStrokeEnabled(stroke.id, event.currentTarget.checked)} />启用</label><button type="button" disabled={formDisabled} aria-label={`移除笔迹 ${index + 1}`} onClick={() => props.onRemoveStroke(stroke.id)}><Trash2 size={13} aria-hidden="true" />移除</button></div>
      </article>)}</div>
    </section>

    <section ref={recoverySection} className="bg-section bg-recovery-section" aria-labelledby="bg-recovery-heading">
      <div className="bg-section-heading"><h2 id="bg-recovery-heading">净化恢复区域</h2><span>{editingRecovery ? '修改现有净化' : '按需应用'}</span></div>
      <p className="bg-hint">恢复笔迹可直接补回内容。净化还需要每条笔迹的可信透明度依据和该来源对应的底色。</p>
      {assignmentRows.map((row, index) => <article className="bg-binding-row" key={row.stroke.id} data-bg-recovery-assignment={index + 1}>
        <strong>{strokeName(strokes, row.stroke.id)}</strong><small>{sourceName(document, row.stroke.sourceSnapshotId)}</small>
        {row.candidates.length ? <label className="bg-select-field"><span>透明度依据</span><select
          aria-label={`${strokeName(strokes, row.stroke.id)}透明度依据`}
          value={row.chosen}
          disabled={formDisabled}
          onChange={event => setStrokeBinding(row.stroke.id, event.currentTarget.value)}
        ><option value="">请选择</option>{row.candidates.map(binding => <option key={binding.bindingId} value={binding.bindingId}>{bindingName(binding, document.matteBindings.indexOf(binding))}</option>)}</select></label>
          : <p className="bg-repair-warning">{missingBindingMessage(document, row.stroke)}</p>}
        <div className="bg-color-row"><span>来源底色</span><input type="color" aria-label={`${strokeName(strokes, row.stroke.id)}来源底色`} value={row.color || '#ffffff'} disabled={formDisabled} onInput={event => setStrokeColor(row.stroke.id, event.currentTarget.value)} onChange={event => setStrokeColor(row.stroke.id, event.currentTarget.value)} /><output>{row.color ? hexToRgb(row.color).join(', ') : '尚未确认'}</output><button type="button" disabled={formDisabled} onClick={() => setStrokeColor(row.stroke.id, '#ffffff')}>确认白色</button><button type="button" disabled={formDisabled} onClick={() => props.onRequestColorPick(row.stroke.id, row.stroke.sourceSnapshotId)}><Pipette size={13} aria-hidden="true" />从来源取色</button></div>
      </article>)}
      {!assignmentRows.length && <p className="bg-empty">选择恢复笔迹后，可在这里补齐净化输入。</p>}

      <fieldset className="bg-scope-choices" disabled={formDisabled}>
        <legend>净化范围</legend>
        <label><input type="radio" name="bg-recovery-scope" checked={scopeChoice === 'selected-strokes'} onChange={() => setScopeChoice('selected-strokes')} />所选笔迹范围</label>
        <label><input type="radio" name="bg-recovery-scope" checked={scopeChoice === 'protection'} disabled={!document.repairs.protection} onChange={() => setScopeChoice('protection')} />已有保护范围</label>
        {editingRecovery && <label><input type="radio" name="bg-recovery-scope" checked={scopeChoice === 'existing'} onChange={() => setScopeChoice('existing')} />保留原范围</label>}
      </fieldset>
      <RepairNumber field="recovery-strength" label="净化强度" value={strengthPct} min={0} max={100} step={1} unit="%" disabled={formDisabled} onEdit={setStrengthPct} onGestureStart={() => { if (formDisabled) return false; recoveryGestureStart.current.strength = strengthPct; return true; }} onGestureValue={setStrengthPct} onGestureCommit={() => { delete recoveryGestureStart.current.strength; }} onGestureCancel={() => { const value = recoveryGestureStart.current.strength; delete recoveryGestureStart.current.strength; if (value !== undefined) setStrengthPct(value); }} />
      <RepairNumber field="recovery-boundary" label="净化边界" value={boundaryRadius} min={1} max={16} step={1} unit="px" disabled={formDisabled} onEdit={setBoundaryRadius} onGestureStart={() => { if (formDisabled) return false; recoveryGestureStart.current.boundary = boundaryRadius; return true; }} onGestureValue={setBoundaryRadius} onGestureCommit={() => { delete recoveryGestureStart.current.boundary; }} onGestureCancel={() => { const value = recoveryGestureStart.current.boundary; delete recoveryGestureStart.current.boundary; if (value !== undefined) setBoundaryRadius(value); }} />
      {!!compatibleGroups && <p className="bg-recovery-summary">本次会拆分为 {compatibleGroups} 个兼容组，并作为一次操作撤销。</p>}
      {!!recoveryIssues.length && <ul className="bg-repair-issues">{recoveryIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
      <div className="bg-recovery-actions">
        {editingRecovery && <button type="button" disabled={formDisabled} onClick={resetRecoveryDraft}><RotateCcw size={14} aria-hidden="true" />取消修改</button>}
        <button type="button" className="bg-primary" data-bg-recovery-action={editingRecovery ? 'update' : 'apply'} disabled={formDisabled || !!recoveryIssues.length} onClick={applyRecovery}><Sparkles size={14} aria-hidden="true" />{editingRecovery ? '更新净化' : '应用净化'}</button>
      </div>
    </section>

    <section className="bg-section bg-recovery-records" aria-labelledby="bg-recovery-records-heading">
      <div className="bg-section-heading"><h2 id="bg-recovery-records-heading">净化记录</h2><span>{groups.length} 次</span></div>
      {!groups.length && <p className="bg-empty">尚未应用局部净化。</p>}
      <div className="bg-repair-list">{groups.map((group, index) => {
        const strokeCount = new Set(group.rows.flatMap(row => row.restoreStrokeIds)).size;
        const enabled = group.rows.every(row => row.enabled);
        return <article className="bg-repair-row" key={group.undoGroupId} data-bg-recovery={index + 1}>
          <div className="bg-recovery-title"><strong>净化 {index + 1}</strong><small>{strokeCount} 条笔迹 · {group.rows.length} 个净化项 · 可一起撤销</small></div>
          <div className="bg-recovery-items">{group.rows.map(row => {
            const itemIndex = document.repairs.localRecoveries.indexOf(row) + 1;
            const binding = document.matteBindings.find(candidate => candidate.bindingId === row.matteBindingId);
            return <div className="bg-recovery-item" key={row.id} data-bg-recovery-item={itemIndex}>
              <span><strong>净化项 {itemIndex}</strong><small>{sourceName(document, row.compositeSnapshotId)} · {binding ? bindingName(binding, document.matteBindings.indexOf(binding)) : '透明度依据不可用'} · RGB {row.backgroundRgb.join(', ')}</small><small>{row.restoreStrokeIds.length} 条笔迹 · 强度 {row.strengthPct}% · 边界 {row.boundaryRadius}px</small></span>
              <button type="button" data-bg-recovery-edit={row.id} aria-label={`修改净化项 ${itemIndex}`} disabled={formDisabled} onClick={() => startEditing(row)}>修改</button>
            </div>;
          })}</div>
          <div className="bg-row-actions"><label><input type="checkbox" checked={enabled} disabled={formDisabled} onChange={event => props.onSetRecoveryEnabled(group.undoGroupId, event.currentTarget.checked)} />启用</label><button type="button" disabled={formDisabled} aria-label={`移除净化 ${index + 1}`} onClick={() => props.onRemoveRecovery(group.undoGroupId)}><Trash2 size={13} aria-hidden="true" />移除</button></div>
        </article>;
      })}</div>
    </section>
  </div>;
}

function strokeName(strokes: RestoreStroke[], id: string): string {
  const index = strokes.findIndex(stroke => stroke.id === id);
  return index < 0 ? '已移除笔迹' : `笔迹 ${index + 1}`;
}
