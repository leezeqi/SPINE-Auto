import { useEffect, useMemo, useRef, useState } from 'react';
import { Brush, Eraser, Hand, Redo2, RotateCcw, Shield, ShieldOff, Undo2 } from 'lucide-react';
import { CutoutCanvas, type CanvasGesture } from '../cutout-workspace/CutoutCanvas.tsx';
import { ManualEditorDialog } from '../cutout-workspace/ManualEditorDialog.tsx';
import { applyStroke, strokeCoverage, type Point, type Stroke } from '../cutout-workspace/manualPixels.ts';
import { classifyManualReturn, type ManualReturnBase, type ManualReturnPayload } from '../background-v2/manualReturn.ts';
import { hashRgba } from '../background-v2/snapshots.ts';
import { WorkspaceNumber } from './WorkspaceNumber.tsx';

type EditorTool = 'pan' | 'paint' | 'erase' | 'restore' | 'protect' | 'unprotect';
type Patch =
  | { kind: 'rgba'; label: string; indices: Uint32Array; before: Uint8ClampedArray; after: Uint8ClampedArray; bytes: number }
  | { kind: 'mask'; label: string; before: Uint8Array; after: Uint8Array; bytes: number };
type StrokeRun = { tool: Exclude<EditorTool, 'pan'>; points: Point[]; baseRgba: Uint8ClampedArray; baseMask: Uint8Array };

const PIXEL_BUDGET = 32 * 1024 * 1024;
const TOOLS: ReadonlyArray<{ id: EditorTool; label: string; icon: typeof Hand; hint: string }> = [
  { id: 'pan', label: '平移', icon: Hand, hint: '拖动或滚轮缩放，不修改像素' },
  { id: 'protect', label: '保护范围', icon: Shield, hint: '覆盖处不参与自动清理' },
  { id: 'unprotect', label: '取消保护', icon: ShieldOff, hint: '擦掉已画的保护范围' },
  { id: 'paint', label: '画笔', icon: Brush, hint: '直接写入前景色' },
  { id: 'erase', label: '擦除', icon: Eraser, hint: '降低 Alpha，不改变 RGB' },
  { id: 'restore', label: '恢复', icon: Undo2, hint: '从已保存的工作稿取回像素' },
];

const equalBytes = (a: Uint8Array, b: Uint8Array) => {
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) if (a[index] !== b[index]) return false;
  return true;
};

/** One ordered history for hand edits: pixel strokes and protection strokes undo together. */
function diffRgba(before: Uint8ClampedArray, after: Uint8ClampedArray, label: string): Patch | null {
  let count = 0;
  for (let index = 0; index < before.length; index += 4) {
    if (before[index] !== after[index] || before[index + 1] !== after[index + 1] || before[index + 2] !== after[index + 2] || before[index + 3] !== after[index + 3]) count += 1;
  }
  if (!count) return null;
  const bytes = count * 12;
  if (bytes > PIXEL_BUDGET) throw new Error('此次修改超过 32 MiB 撤销预算，请缩小画笔半径后操作');
  const patch: Patch = { kind: 'rgba', label, indices: new Uint32Array(count), before: new Uint8ClampedArray(count * 4), after: new Uint8ClampedArray(count * 4), bytes };
  for (let index = 0, position = 0; index < before.length; index += 4) {
    if (before[index] === after[index] && before[index + 1] === after[index + 1] && before[index + 2] === after[index + 2] && before[index + 3] === after[index + 3]) continue;
    patch.indices[position] = index;
    patch.before.set(before.subarray(index, index + 4), position * 4);
    patch.after.set(after.subarray(index, index + 4), position * 4);
    position += 1;
  }
  return patch;
}

function applyRgbaPatch(rgba: Uint8ClampedArray, patch: Extract<Patch, { kind: 'rgba' }>, side: 'before' | 'after') {
  const next = rgba.slice();
  for (let index = 0; index < patch.indices.length; index += 1) next.set(patch[side].subarray(index * 4, index * 4 + 4), patch.indices[index]);
  return next;
}

const hex = (rgb: readonly number[]) => '#' + rgb.map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('');
const fromHex = (value: string): [number, number, number] => {
  const match = /^#?([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return [217, 119, 87];
  const raw = Number.parseInt(match[1]!, 16);
  return [(raw >> 16) & 255, (raw >> 8) & 255, raw & 255];
};

export function ManualReturnEditor({ base, busy, error, onCancel, onReturn }: {
  base: ManualReturnBase; busy: boolean; error: string;
  onCancel: () => void;
  onReturn: (payload: ManualReturnPayload) => Promise<void>;
}) {
  const pixels = base.width * base.height;
  const baseRgba = useMemo(() => new Uint8ClampedArray(base.rgba), [base]);
  const baseMask = useMemo(() => base.protection ? new Uint8Array(base.protection) : new Uint8Array(pixels), [base, pixels]);
  const [rgba, setRgba] = useState(() => new Uint8ClampedArray(base.rgba));
  const [mask, setMask] = useState(() => base.protection ? new Uint8Array(base.protection) : new Uint8Array(pixels));
  const [tool, setTool] = useState<EditorTool>('protect');
  const [color, setColor] = useState<[number, number, number]>([217, 119, 87]);
  const [radius, setRadius] = useState(8), [hardness, setHardness] = useState(1), [opacity, setOpacity] = useState(1);
  const [mode, setMode] = useState<'result' | 'original' | 'alpha'>('result');
  const [background, setBackground] = useState<'checker' | 'black' | 'white'>('checker');
  const [showProtection, setShowProtection] = useState(true);
  const [historyToken, setHistoryToken] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [localError, setLocalError] = useState('');

  const rgbaRef = useRef(rgba), maskRef = useRef(mask), runRef = useRef<StrokeRun | null>(null);
  const past = useRef<Patch[]>([]), future = useRef<Patch[]>([]);
  const historyBytes = useRef(0);
  rgbaRef.current = rgba;
  maskRef.current = mask;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const path = classifyManualReturn(baseRgba, rgba);
  const maskChanged = !equalBytes(mask, baseMask);
  const changed = path === 'baked' || maskChanged;
  const canUndo = past.current.length > 0, canRedo = future.current.length > 0;

  function record(patch: Patch | null) {
    if (!patch) return;
    future.current = [];
    past.current.push(patch);
    historyBytes.current += patch.bytes;
    while (past.current.length > 1 && historyBytes.current > PIXEL_BUDGET) historyBytes.current -= past.current.shift()!.bytes;
    setHistoryToken(value => value + 1);
  }

  function undo() {
    const patch = past.current.pop();
    if (!patch) return;
    if (patch.kind === 'rgba') setRgba(current => applyRgbaPatch(current, patch, 'before'));
    else setMask(new Uint8Array(patch.before));
    historyBytes.current -= patch.bytes;
    future.current.push(patch);
    setHistoryToken(value => value + 1);
  }

  function redo() {
    const patch = future.current.pop();
    if (!patch) return;
    if (patch.kind === 'rgba') setRgba(current => applyRgbaPatch(current, patch, 'after'));
    else setMask(new Uint8Array(patch.after));
    historyBytes.current += patch.bytes;
    past.current.push(patch);
    setHistoryToken(value => value + 1);
  }

  function strokeFor(points: Point[], run: StrokeRun): Stroke {
    const paint = run.tool === 'paint' ? 'paint' : run.tool === 'erase' ? 'erase' : 'restore';
    return { tool: paint, points, radius, hardness, opacity, color };
  }

  function draw(run: StrokeRun) {
    if (run.tool === 'protect' || run.tool === 'unprotect') {
      const coverage = strokeCoverage(base.width, base.height, { tool: 'paint', points: run.points, radius, hardness, opacity, color });
      const next = new Uint8Array(run.baseMask);
      for (let index = 0; index < next.length; index += 1) {
        const amount = coverage[index]!;
        if (!amount) continue;
        next[index] = run.tool === 'protect' ? Math.max(next[index]!, amount) : Math.max(0, next[index]! - amount);
      }
      setMask(next);
      return;
    }
    const coverage = strokeCoverage(base.width, base.height, strokeFor(run.points, run));
    setRgba(new Uint8ClampedArray(applyStroke(run.baseRgba, baseRgba, coverage, strokeFor(run.points, run))));
  }

  function gesture(event: CanvasGesture) {
    if (tool === 'pan' || busyRef.current) return;
    if (event.phase === 'start') {
      runRef.current = { tool, points: [{ x: event.point.x, y: event.point.y }], baseRgba: rgbaRef.current, baseMask: maskRef.current };
      setLocalError('');
      draw(runRef.current);
      return;
    }
    const run = runRef.current;
    if (!run) return;
    if (event.phase === 'move') {
      run.points.push({ x: event.point.x, y: event.point.y });
      draw(run);
      return;
    }
    runRef.current = null;
    if (event.phase === 'cancel') {
      setRgba(new Uint8ClampedArray(run.baseRgba));
      setMask(new Uint8Array(run.baseMask));
      return;
    }
    try {
      if (run.tool === 'protect' || run.tool === 'unprotect') {
        const after = maskRef.current;
        if (!equalBytes(after, run.baseMask)) record({ kind: 'mask', label: run.tool === 'protect' ? '保护范围' : '取消保护', before: new Uint8Array(run.baseMask), after: new Uint8Array(after), bytes: after.byteLength * 2 });
        return;
      }
      record(diffRgba(run.baseRgba, rgbaRef.current, run.tool === 'paint' ? '画笔' : run.tool === 'erase' ? '擦除' : '恢复'));
    } catch (reason) {
      setRgba(new Uint8ClampedArray(run.baseRgba));
      setLocalError(reason instanceof Error ? reason.message : '此次修改未被采纳。');
    }
  }

  function resetAll() {
    setRgba(new Uint8ClampedArray(baseRgba));
    setMask(new Uint8Array(baseMask));
    past.current = [];
    future.current = [];
    historyBytes.current = 0;
    setHistoryToken(value => value + 1);
    setLocalError('');
  }

  async function submit() {
    if (busy || !changed) return;
    setLocalError('');
    if (path === 'baked') {
      const width = base.width, height = base.height, next = new Uint8ClampedArray(rgba);
      const sha256 = await hashRgba({ width, height, rgba: next });
      await onReturn({
        path: 'baked', documentId: base.documentId, parentVersionId: null, sourceSnapshotId: base.sourceSnapshotId,
        coordinateFrameId: base.coordinateFrameId, expectedRevision: base.revision,
        newSnapshotId: 'bg-baked:' + sha256.slice(7), rgba: next, width, height,
      });
      return;
    }
    await onReturn({
      path: 'protection', documentId: base.documentId, sourceSnapshotId: base.sourceSnapshotId,
      coordinateFrameId: base.coordinateFrameId, expectedRevision: base.revision,
      coverage: new Uint8Array(mask), width: base.width, height: base.height,
    });
  }

  function requestClose() {
    if (busy) return;
    if (changed) { setConfirming(true); return; }
    onCancel();
  }

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (busyRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (event.ctrlKey || event.metaKey) {
        if (event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
        if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
        return;
      }
      const match = { h: 'pan', k: 'protect', d: 'unprotect', b: 'paint', e: 'erase', r: 'restore' } as const;
      const next = match[event.key.toLowerCase() as keyof typeof match];
      if (next) { event.preventDefault(); setTool(next); }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  });

  const brushCursor = tool === 'pan' ? null : {
    radius, hardness, opacity,
    tone: tool === 'protect' ? 'protect' as const : tool === 'unprotect' ? 'restore' as const : tool === 'restore' ? 'restore' as const : undefined,
  };
  const status = busy ? '正在返回…'
    : error || localError ? (error || localError)
      : path === 'baked' ? '已修改像素：将返回烘焙 RGBA 新分支；旧点除、笔迹、增强和模型不会带入新分支，父版本保留原配方。'
        : maskChanged ? '仅保护范围改变：将返回绑定当前源版本的保护 mask，其余配置完整保留。'
          : '尚未修改：绘制保护范围后返回 mask，或修改像素后返回烘焙新分支。';

  return (
    <ManualEditorDialog title={`手工编辑 · ${base.width} × ${base.height}`} onRequestClose={requestClose}>
      <div className="bg-manual-editor" data-bg-manual-editor>
        <header className="bg-manual-toolbar">
          <div className="bg-manual-tools" role="toolbar" aria-label="手工编辑工具">
            {TOOLS.map(item => <button key={item.id} type="button" className={tool === item.id ? 'is-active' : ''} aria-pressed={tool === item.id} title={item.hint} data-bg-manual-tool={item.id} disabled={busy} onClick={() => setTool(item.id)}><item.icon size={15} aria-hidden="true" />{item.label}</button>)}
          </div>
          <div className="bg-manual-view">
            {([['result', '结果'], ['original', '原图'], ['alpha', 'Alpha']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={mode === value} data-bg-manual-view={value} disabled={busy} onClick={() => setMode(value)}>{label}</button>)}
            {([['checker', '棋盘'], ['black', '黑'], ['white', '白']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={background === value} data-bg-manual-backdrop={value} disabled={busy} onClick={() => setBackground(value)}>{label}</button>)}
          </div>
        </header>
        <div className="bg-manual-body">
          <CutoutCanvas
            width={base.width} height={base.height} rgba={rgba} original={baseRgba} mode={mode === 'alpha' ? 'mask' : mode} background={background}
            selection={null} keepMask={showProtection ? mask : null} pan={tool === 'pan'} disabled={busy}
            brushCursor={brushCursor} onGesture={gesture}
          />
          <aside className="bg-manual-panel">
            <section>
              <h3>返回方式</h3>
              <p className="bg-manual-path" data-bg-manual-path={path} role="status">{status}</p>
            </section>
            <section>
              <h3>画笔</h3>
              <WorkspaceNumber field="manual-radius" label="半径" value={radius} min={.5} max={150} step={.5} unit="px" disabled={busy} syncToken={historyToken} onEdit={setRadius} onGestureStart={() => true} onGestureValue={setRadius} onGestureCommit={() => undefined} onGestureCancel={() => undefined} />
              <WorkspaceNumber field="manual-hardness" label="硬度" value={hardness} min={0} max={1} step={.01} disabled={busy} syncToken={historyToken} onEdit={setHardness} onGestureStart={() => true} onGestureValue={setHardness} onGestureCommit={() => undefined} onGestureCancel={() => undefined} />
              <WorkspaceNumber field="manual-opacity" label="力度" value={opacity} min={0} max={1} step={.01} disabled={busy} syncToken={historyToken} onEdit={setOpacity} onGestureStart={() => true} onGestureValue={setOpacity} onGestureCommit={() => undefined} onGestureCancel={() => undefined} />
              <label className="bg-manual-color">前景色<input type="color" aria-label="前景色" value={hex(color)} disabled={busy} onChange={event => setColor(fromHex(event.target.value))} /></label>
            </section>
            <section>
              <h3>显示与历史</h3>
              <label className="bg-manual-check"><input type="checkbox" checked={showProtection} disabled={busy} onChange={event => setShowProtection(event.target.checked)} />显示保护范围</label>
              <div className="bg-manual-history">
                <button type="button" data-bg-manual-undo disabled={busy || !canUndo} onClick={undo} title="撤销上一步"><Undo2 size={15} aria-hidden="true" />撤销</button>
                <button type="button" data-bg-manual-redo disabled={busy || !canRedo} onClick={redo} title="重做上一步"><Redo2 size={15} aria-hidden="true" />重做</button>
                <button type="button" data-bg-manual-reset disabled={busy || !changed} onClick={resetAll} title="回到打开时的像素与保护范围"><RotateCcw size={15} aria-hidden="true" />重置</button>
              </div>
              <p className="bg-hint">像素、保护范围和增强不会互相覆盖；这里的手工像素只作为返回件，不写回父版本。</p>
            </section>
          </aside>
        </div>
        <footer className="bg-manual-footer">
          {confirming
            ? <div className="bg-manual-confirm" role="alert" data-bg-manual-confirm><span>有未返回的手工修改，关闭将丢弃这些修改。</span><button type="button" data-bg-manual-discard disabled={busy} onClick={onCancel}>丢弃并关闭</button><button type="button" className="bg-primary" onClick={() => setConfirming(false)}>继续编辑</button></div>
            : <div className="bg-manual-actions"><span className="bg-manual-count">{changed ? '有未返回的修改' : '没有修改'}</span><button type="button" data-bg-manual-cancel disabled={busy} onClick={requestClose}>取消</button><button type="button" className="bg-primary" data-bg-manual-return disabled={busy || !changed} onClick={() => void submit()}>{busy ? '正在返回…' : path === 'baked' ? '返回新分支' : '返回保护范围'}</button></div>}
        </footer>
      </div>
    </ManualEditorDialog>
  );
}
