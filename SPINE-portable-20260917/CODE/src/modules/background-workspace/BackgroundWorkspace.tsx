import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Brush, Check, Eraser, Hand, LoaderCircle, Pipette, Redo2, RotateCcw, Save, Shield, Sparkles, Trash2, Undo2,
} from 'lucide-react';
import { CutoutCanvas, type CanvasGesture } from '../cutout-workspace/CutoutCanvas.tsx';
import type { NoiseCleanupResult } from '../background-v2/noiseResults.ts';
import type { StageTrace } from '../background-v2/pipelineTypes.ts';
import {
  compileCleanup, resetCleanupOverrides, type CleanupKey,
} from '../background-v2/cleanupCompiler.ts';
import { SIMPLE_SCHEMES } from '../background-v2/uiContract.ts';
import { historyShortcut } from '../background-v2/backgroundHistory.ts';
import type { BackgroundDocumentV2 } from '../background-v2/documentTypes.ts';
import type { PixelPoint, RGB } from '../cutout-processing/types.ts';
import type { BackgroundWorkspaceProps, BackgroundWorkspaceSession, DocumentMutation, WorkspaceSnapshot } from './contracts.ts';
import type { ProtectionOperation, WorkspaceStrokeRequest } from './repairContracts.ts';
import { RepairPanel, type BrushField, type PickedRecoveryColor, type RepairMode } from './RepairPanel.tsx';
import { EnhancementPanel } from './EnhancementPanel.tsx';
import { ProfessionalPanel, type ProfessionalChange } from './ProfessionalPanel.tsx';
import { applyPointPick, applyProfessionalChange, loadAlgorithm, loadCombination, professionalCatalog, professionalCombinations, setSecondSource, type PointPickTarget, type ProfessionalScopeKind } from './professionalOperations.ts';
import { applyEnhancementChange } from './enhancementOperations.ts';
import { WorkspaceNumber } from './WorkspaceNumber.tsx';
import { ManualReturnEditor } from './ManualReturnEditor.tsx';
import type { ManualReturnBase, ManualReturnPayload } from '../background-v2/manualReturn.ts';
import './workspace.css';

type CanvasTool = 'pan' | 'pick-background' | 'clear-point' | 'restore' | 'protect' | 'recovery-pick' | 'professional-scope' | 'professional-point';
type NumericCleanupKey = Exclude<CleanupKey, 'antiAlias'>;
type NumericField = { key: NumericCleanupKey; label: string; min: number; max: number | 'pixels'; step: number; unit?: string };
type GestureRun = { key: string; session: BackgroundWorkspaceSession; begin: Promise<void>; updates: Promise<void>[]; final?: Promise<boolean> };
type DrawingRun = {
  session: BackgroundWorkspaceSession;
  kind: 'restore' | 'protect' | 'professional-scope';
  points: PixelPoint[];
  brush: WorkspaceStrokeRequest['brush'];
  operation?: ProtectionOperation;
  invalid: boolean;
};
type RecoveryPickTarget = { strokeId: string; sourceSnapshotId: string };

const NUMERIC_FIELDS: readonly NumericField[] = [
  { key: 'tolerance', label: '连通容差', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'gaussianSigma', label: '高斯平滑 σ', min: 0, max: 3, step: .1 },
  { key: 'boundaryBand', label: '边界带', min: 1, max: 8, step: .5, unit: 'px' },
  { key: 'edgeShrink', label: '有效收边', min: 0, max: 20, step: .5, unit: 'px' },
  { key: 'feather', label: '羽化', min: 0, max: 20, step: .5, unit: 'px' },
  { key: 'edgeColorStrength', label: '边缘净色强度', min: 0, max: 100, step: 1, unit: '%' },
  { key: 'edgeColorRadius', label: '净色边界半径', min: 1, max: 16, step: 1, unit: 'px' },
  { key: 'lowAlphaThreshold', label: '低 Alpha 阈值', min: 0, max: 255, step: 1 },
  { key: 'islandArea', label: '散点面积', min: 0, max: 'pixels', step: 1, unit: 'px²' },
  { key: 'islandAlphaThreshold', label: '散点 Alpha 阈值', min: 0, max: 255, step: 1 },
];

const failureMessage = (reason: unknown): string => {
  if (reason instanceof Error && reason.message) return reason.message;
  if (reason && typeof reason === 'object' && 'code' in reason) return `操作未完成（${String(reason.code)}）。`;
  return '操作未完成，当前设置仍保留，请重试。';
};

const writeManualOverride = (document: BackgroundDocumentV2, key: CleanupKey, value: number | boolean | 'reference-by-image-size') => {
  const overrides = document.cleanup.overrides as unknown as Record<CleanupKey, { mode: 'auto' } | { mode: 'manual'; value: number | boolean | 'reference-by-image-size' }>;
  overrides[key] = { mode: 'manual', value };
};

const writeAutoOverride = (document: BackgroundDocumentV2, key: CleanupKey) => {
  const overrides = document.cleanup.overrides as unknown as Record<CleanupKey, { mode: 'auto' }>;
  overrides[key] = { mode: 'auto' };
};

const viewOnly = (snapshot: WorkspaceSnapshot) => snapshot.history.status === 'view-only' || snapshot.history.version.mode === 'viewing';

const PIPELINE_GROUP_LABEL: Record<StageTrace['group'], string> = { core: '核心', repair: '补偿', enhancement: '增强', output: '输出' };
const traceStatusText = (trace: StageTrace): string => trace.status === 'skipped'
  ? `跳过${trace.reason ? `：${trace.reason}` : ''}`
  : trace.status === 'cached' ? '复用' : trace.status === 'started' ? '执行中' : '已执行';

/** 4× same-coordinate window over real pixels; composition mirrors the main canvas view mode. */
function SamePointInspector({ result, source, point, background, mode, comparePct }: {
  result: { width: number; height: number; rgba: Uint8ClampedArray };
  source: { width: number; height: number; rgba: Uint8ClampedArray };
  point: PixelPoint; background: 'checker' | 'black' | 'white';
  mode: 'result' | 'original' | 'compare' | 'alpha'; comparePct: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const raster = mode === 'original' ? source : result;
  const clamped = {
    x: Math.max(0, Math.min(raster.width - 1, point.x)),
    y: Math.max(0, Math.min(raster.height - 1, point.y)),
  };
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const size = Math.min(32, raster.width, raster.height), half = Math.floor(size / 2);
    const left = Math.max(0, Math.min(raster.width - size, clamped.x - half)), top = Math.max(0, Math.min(raster.height - size, clamped.y - half));
    const split = Math.max(1, Math.min(raster.width - 1, Math.round(raster.width * Math.max(0, Math.min(100, comparePct)) / 100)));
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    const out = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const sx = left + x, sy = top + y, target = (y * size + x) * 4;
      if (mode === 'alpha') {
        const offset = (sy * raster.width + sx) * 4;
        out[target] = out[target + 1] = out[target + 2] = raster.rgba[offset + 3];
        out[target + 3] = 255;
        continue;
      }
      const shown = mode === 'original' || (mode === 'compare' && sx < split) ? source : result;
      const offset = (sy * shown.width + sx) * 4, a = shown.rgba[offset + 3];
      const checker = ((sx >> 3) + (sy >> 3)) % 2 === 0 ? 205 : 154;
      const bg = background === 'black' ? [0, 0, 0] : background === 'white' ? [255, 255, 255] : [checker, checker, checker];
      const ratio = a / 255, inv = 1 - ratio;
      out[target] = Math.round(shown.rgba[offset] * ratio + bg[0] * inv);
      out[target + 1] = Math.round(shown.rgba[offset + 1] * ratio + bg[1] * inv);
      out[target + 2] = Math.round(shown.rgba[offset + 2] * ratio + bg[2] * inv);
      out[target + 3] = 255;
    }
    ctx.putImageData(new ImageData(out, size, size), 0, 0);
    ctx.strokeStyle = 'rgba(255, 255, 255, .9)';
    ctx.strokeRect(clamped.x - left + .5, clamped.y - top + .5, 0, 0);
  }, [raster, source, result, clamped.x, clamped.y, background, mode, comparePct]);
  const offset = (clamped.y * raster.width + clamped.x) * 4;
  return <figure className="bg-samepoint" data-bg-samepoint>
    <canvas ref={canvasRef} data-bg-samepoint-canvas aria-label="同坐标4倍检查窗" />
    <figcaption>( {clamped.x}, {clamped.y} ) · RGBA {raster.rgba[offset]}, {raster.rgba[offset + 1]}, {raster.rgba[offset + 2]}, {raster.rgba[offset + 3]}</figcaption>
  </figure>;
}

export function BackgroundWorkspace({
  session, projectId, imageName, returnLabel = '返回', closeRequest = 0, inactive = false, onClose, onSaved, onBranchCreated,
}: BackgroundWorkspaceProps) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot>(() => session.getState());
  const [tool, setTool] = useState<CanvasTool>('pan');
  const [panelTab, setPanelTab] = useState<'cleanup' | 'repair'>('cleanup');
  const [repairMode, setRepairMode] = useState<RepairMode>('restore');
  const [protectionOperation, setProtectionOperation] = useState<ProtectionOperation>('add');
  const [showProtection, setShowProtection] = useState(true);
  const [protectionMask, setProtectionMask] = useState<Uint8Array | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [drawPath, setDrawPath] = useState<PixelPoint[]>([]);
  const [recoveryPickTarget, setRecoveryPickTarget] = useState<RecoveryPickTarget | null>(null);
  const [pickedRecoveryColor, setPickedRecoveryColor] = useState<PickedRecoveryColor | null>(null);
  const [fineOpen, setFineOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const [pendingOperations, setPendingOperations] = useState(0);
  const [activeGesture, setActiveGesture] = useState<string | null>(null);
  const [gestureFinishing, setGestureFinishing] = useState(false);
  const [gestureSyncToken, setGestureSyncToken] = useState(0);
  const [savingAction, setSavingAction] = useState<'draft' | 'version' | 'adopt' | null>(null);
  const [closing, setClosing] = useState(false);
  const [advanced, setAdvanced] = useState<'closed' | 'models' | 'algorithms'>('closed');
  const [comparePct, setComparePct] = useState(50);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [showCandidates, setShowCandidates] = useState(true);
  const [drawingScope, setDrawingScope] = useState<ProfessionalScopeKind | null>(null);
  const [pickTarget, setPickTarget] = useState<PointPickTarget | null>(null);
  const [manualBase, setManualBase] = useState<ManualReturnBase | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState('');
  const drawingScopeRef = useRef<ProfessionalScopeKind | null>(null);
  const pickTargetRef = useRef<PointPickTarget | null>(null);

  const mounted = useRef(false);
  const snapshotRef = useRef(snapshot);
  const sessionRef = useRef(session);
  const callbacksRef = useRef({ onClose, onSaved, onBranchCreated });
  const pendingRef = useRef(0);
  const operationTail = useRef<Promise<void>>(Promise.resolve());
  const gestureRef = useRef<GestureRun | null>(null);
  const drawingRef = useRef<DrawingRun | null>(null);
  const pickSequence = useRef(0);
  const saveRunRef = useRef<Promise<boolean> | null>(null);
  const closeRunRef = useRef<Promise<void> | null>(null);
  const priorCloseRequest = useRef(closeRequest);
  snapshotRef.current = snapshot;
  sessionRef.current = session;
  callbacksRef.current = { onClose, onSaved, onBranchCreated };
  drawingScopeRef.current = drawingScope;
  pickTargetRef.current = pickTarget;

  useEffect(() => {
    mounted.current = true;
    const currentSession = session;
    drawingRef.current = null;
    setTool('pan');
    setPanelTab('cleanup');
    setRepairMode('restore');
    setProtectionOperation('add');
    setShowProtection(true);
    setDrawing(false);
    setDrawPath([]);
    setRecoveryPickTarget(null);
    setPickedRecoveryColor(null);
    setProtectionMask(null);
    setAdvanced('closed');
    setComparePct(50);
    setInspectorOpen(false);
    setTraceOpen(false);
    setShowCandidates(true);
    setDrawingScope(null);
    setPickTarget(null);
    setSnapshot(currentSession.getState());
    const unsubscribe = currentSession.subscribe(next => {
      if (mounted.current && sessionRef.current === currentSession) {
        snapshotRef.current = next;
        setSnapshot(next);
      }
    });
    return () => {
      unsubscribe();
      if (gestureRef.current?.session === currentSession) {
        void currentSession.cancelGesture().catch(() => undefined);
        gestureRef.current = null;
      }
      if (drawingRef.current?.session === currentSession) drawingRef.current = null;
      mounted.current = false;
    };
  }, [session]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      const current = snapshotRef.current;
      if (current.dirty || current.saving || pendingRef.current > 0 || !!gestureRef.current || !!drawingRef.current || !!saveRunRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  const document = snapshot.history.document;
  const compiled = compileCleanup(document.cleanup, snapshot.source.width, snapshot.source.height);
  const professionalActive = document.professional.active;
  const readOnly = viewOnly(snapshot);
  const hardDisabled = inactive || snapshot.inactive || snapshot.disposed || snapshot.saving || !!savingAction || closing;
  const editDisabled = hardDisabled || readOnly;
  const gestureBusy = !!activeGesture || snapshot.history.gestureActive;
  const pixelCount = snapshot.source.width * snapshot.source.height;
  const protectionMaskKey = document.repairs.protection?.mask.sha256 ?? '';
  const protectionSourceConflict = !!document.repairs.protection
    && document.repairs.protection.sourceSnapshotId !== document.repairs.brush.sourceSnapshotId
    && protectionOperation !== 'replace';

  function canOperate(kind: 'edit' | 'view'): boolean {
    const current = snapshotRef.current;
    if (inactive || current.inactive || current.disposed || current.saving || !!saveRunRef.current || !!closeRunRef.current) return false;
    return kind === 'view' || !viewOnly(current);
  }

  function report(reason: unknown, expectedSession = sessionRef.current) {
    if (!mounted.current || sessionRef.current !== expectedSession) return;
    setActionError(failureMessage(reason));
  }

  function queueOperation(kind: 'edit' | 'view', operation: (target: BackgroundWorkspaceSession) => Promise<void>): boolean {
    if (!canOperate(kind) || gestureRef.current || drawingRef.current) return false;
    const target = sessionRef.current;
    pendingRef.current += 1;
    setPendingOperations(value => value + 1);
    const run = operationTail.current.then(async () => {
      if (sessionRef.current !== target) return;
      const current = target.getState();
      if (current.disposed || current.inactive || current.saving || (kind === 'edit' && viewOnly(current))) {
        throw new Error(kind === 'view' ? '当前工作区暂时不可操作。' : '当前工作区暂时不可编辑。');
      }
      await operation(target);
    });
    const handled = run.then(() => {
      if (mounted.current && sessionRef.current === target) setActionError('');
    }, reason => report(reason, target)).finally(() => {
      pendingRef.current = Math.max(0, pendingRef.current - 1);
      if (mounted.current && sessionRef.current === target) setPendingOperations(value => Math.max(0, value - 1));
    });
    operationTail.current = handled;
    return true;
  }

  function edit(label: string, mutate: DocumentMutation): boolean {
    return queueOperation('edit', target => target.edit(label, mutate));
  }

  function cancelDrawing(message?: string) {
    drawingRef.current = null;
    setDrawing(false);
    setDrawPath([]);
    if (message) setActionError(message);
  }

  function activateRepair(mode: RepairMode) {
    if (drawingRef.current || hardDisabled || pendingRef.current > 0 || gestureRef.current) return;
    setPanelTab('repair');
    setRepairMode(mode);
    setRecoveryPickTarget(null);
    setTool(mode === 'recover' ? 'pan' : mode);
    setActionError('');
  }

  function writeBrush(field: BrushField, value: number, document: BackgroundDocumentV2) {
    document.repairs.brush[field] = value;
  }

  function beginGesture(key: string, label: string): boolean {
    if (!canOperate('edit') || gestureRef.current || drawingRef.current || pendingRef.current > 0) return false;
    const target = sessionRef.current;
    setActionError('');
    setActiveGesture(key);
    setGestureFinishing(false);
    const begin = target.beginGesture(label);
    void begin.catch(() => undefined);
    gestureRef.current = { key, session: target, begin, updates: [] };
    return true;
  }

  function updateGesture(key: string, mutate: DocumentMutation) {
    const current = gestureRef.current;
    if (!current || current.final || current.key !== key || current.session !== sessionRef.current) return;
    const next = current.begin.then(() => current.session.updateGesture(mutate));
    void next.catch(() => undefined);
    current.updates.push(next);
  }

  function finishGesture(key: string, commit: boolean): Promise<boolean> {
    const current = gestureRef.current;
    if (!current || current.key !== key) return Promise.resolve(false);
    if (current.final) return current.final;
    setGestureFinishing(true);
    const updates = current.begin.then(() => Promise.all(current.updates).then(() => undefined));
    const finish = updates.then(() => commit ? current.session.commitGesture() : current.session.cancelGesture());
    void finish.catch(() => undefined);
    const handled = finish.then(() => {
      if (mounted.current && sessionRef.current === current.session) setActionError('');
      return true;
    }, async reason => {
      await current.session.cancelGesture().catch(() => undefined);
      report(reason, current.session);
      return false;
    }).finally(() => {
      if (gestureRef.current === current) gestureRef.current = null;
      if (mounted.current && sessionRef.current === current.session) {
        setActiveGesture(null);
        setGestureFinishing(false);
        setGestureSyncToken(value => value + 1);
      }
    });
    current.final = handled;
    return handled;
  }

  function numberControl(field: NumericField, value: number, mode: 'auto' | 'manual', disabled = false) {
    const max = field.max === 'pixels' ? pixelCount : field.max;
    const key = field.key;
    const ownGesture = activeGesture === key;
    return <WorkspaceNumber
      key={key}
      field={key}
      label={field.label}
      value={value}
      min={field.min}
      max={max}
      step={field.step}
      unit={field.unit}
      mode={mode}
      syncToken={gestureSyncToken}
      disabled={disabled || pendingOperations > 0 || gestureFinishing || (gestureBusy && !ownGesture)}
      onEdit={next => { edit(`调整${field.label}`, doc => writeManualOverride(doc, key, next)); }}
      onGestureStart={() => beginGesture(key, `调整${field.label}`)}
      onGestureValue={next => updateGesture(key, doc => writeManualOverride(doc, key, next))}
      onGestureCommit={() => { void finishGesture(key, true); }}
      onGestureCancel={() => { void finishGesture(key, false); }}
    />;
  }

  async function runSave(action: 'draft' | 'version' | 'adopt', duringClose = false): Promise<boolean> {
    if (saveRunRef.current) return saveRunRef.current;
    const target = sessionRef.current;
    const work = (async () => {
      const current = snapshotRef.current;
      const blockedByState = current.disposed || current.inactive || current.saving || viewOnly(current) || inactive;
      if (pendingRef.current > 0 || gestureRef.current || drawingRef.current || blockedByState || (!duringClose && !canOperate('edit'))) {
        report(new Error('请先结束当前调整，再保存。'), target);
        return false;
      }
      setSavingAction(action);
      setActionError('');
      try {
        const current = await target.whenIdle();
        if (sessionRef.current !== target || current.disposed || current.inactive || viewOnly(current)) return false;
        if (current.history.status !== 'ready' || !current.history.displayMatchesCurrent) {
          throw new Error('当前预览尚未完成，或参数与最后有效结果不一致，暂时不能保存。');
        }
        await target.save(action);
        if (!mounted.current || sessionRef.current !== target) return false;
        setActionError('');
        try {
          callbacksRef.current.onSaved();
        } catch {
          setActionError('保存已完成，但页面列表未能刷新；重新打开页面可读取已保存内容。');
        }
        return true;
      } catch (reason) {
        report(reason, target);
        return false;
      } finally {
        if (mounted.current && sessionRef.current === target) setSavingAction(null);
      }
    })();
    saveRunRef.current = work;
    void work.finally(() => { if (saveRunRef.current === work) saveRunRef.current = null; });
    return work;
  }

  /** F12 entry: persist the RGBA working draft first, then open the floating manual editor over this page. */
  async function openManualEditor() {
    if (saveRunRef.current) return;
    const target = sessionRef.current;
    if (!(await runSave('draft'))) return;
    if (sessionRef.current !== target || !mounted.current) return;
    setManualBusy(true);
    setManualError('');
    try {
      const base = await target.readManualReturnBase();
      if (!mounted.current || sessionRef.current !== target) return;
      setManualBase(base);
    } catch (reason) {
      report(reason, target);
    } finally {
      if (mounted.current && sessionRef.current === target) setManualBusy(false);
    }
  }

  async function returnFromManualEditor(payload: ManualReturnPayload) {
    const target = sessionRef.current;
    setManualBusy(true);
    setManualError('');
    try {
      const result = await target.returnManualEdit(payload);
      if (!mounted.current || sessionRef.current !== target) return;
      setManualBase(null);
      callbacksRef.current.onSaved();
      if (result.path === 'baked') callbacksRef.current.onBranchCreated?.(result.imageId);
    } catch (reason) {
      if (mounted.current && sessionRef.current === target) setManualError(failureMessage(reason));
    } finally {
      if (mounted.current && sessionRef.current === target) setManualBusy(false);
    }
  }

  function requestClose() {    if (closeRunRef.current) return;
    if (drawingRef.current) cancelDrawing();
    const target = sessionRef.current;
    const work = (async () => {
      setClosing(true);
      try {
        if (saveRunRef.current) await saveRunRef.current;
        const gesture = gestureRef.current;
        if (gesture && !await finishGesture(gesture.key, true)) return;
        await operationTail.current;
        if (sessionRef.current !== target || !mounted.current) return;
        let current = await target.whenIdle();
        if (sessionRef.current !== target || !mounted.current) return;
        if (!current.dirty) {
          callbacksRef.current.onClose();
          return;
        }
        if (current.history.status !== 'ready' || !current.history.displayMatchesCurrent) {
          throw new Error('当前预览尚未完成，无法保存退出。请等待预览完成或修正错误。');
        }
        if (!await runSave('draft', true)) return;
        current = target.getState();
        if (sessionRef.current === target && mounted.current && !current.dirty) callbacksRef.current.onClose();
      } catch (reason) {
        report(reason, target);
      } finally {
        if (mounted.current && sessionRef.current === target) setClosing(false);
      }
    })();
    closeRunRef.current = work;
    void work.finally(() => { if (closeRunRef.current === work) closeRunRef.current = null; });
  }

  useEffect(() => {
    // The floating manual editor owns the pixels while it is open; the automatic canvas stays paused.
    session.setInactive(!!manualBase || inactive);
  }, [session, manualBase, inactive]);

  useEffect(() => {
    if (priorCloseRequest.current === closeRequest) return;
    priorCloseRequest.current = closeRequest;
    if (closeRequest) requestClose();
  }, [closeRequest]);

  useEffect(() => {
    if (professionalActive && tool === 'pick-background') setTool('pan');
    if (document.repairs.seeds.length >= 5 && tool === 'clear-point') setTool('pan');
  }, [professionalActive, document.repairs.seeds.length, tool]);

  useEffect(() => {
    if (!(inactive || snapshot.inactive || snapshot.disposed)) return;
    const gesture = gestureRef.current;
    if (gesture) void finishGesture(gesture.key, false);
    if (drawingRef.current) cancelDrawing('绘制已取消；返回页面后可重新开始。');
    if (recoveryPickTarget) { setRecoveryPickTarget(null); setTool('pan'); }
  }, [inactive, snapshot.inactive, snapshot.disposed]);

  useEffect(() => {
    const target = session;
    if (!protectionMaskKey || inactive || snapshot.inactive || snapshot.disposed) {
      setProtectionMask(null);
      return;
    }
    let cancelled = false;
    void target.readProtectionMask().then(mask => {
      const current = target.getState().history.document.repairs.protection;
      if (!cancelled && mounted.current && sessionRef.current === target && current?.mask.sha256 === protectionMaskKey) setProtectionMask(mask);
    }, reason => { if (!cancelled) report(reason, target); });
    return () => { cancelled = true; };
  }, [session, protectionMaskKey, inactive, snapshot.inactive, snapshot.disposed]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (drawingRef.current) { event.preventDefault(); cancelDrawing('本次笔迹已取消。'); return; }
        if (recoveryPickTarget) { event.preventDefault(); setRecoveryPickTarget(null); setTool('pan'); setActionError('已取消来源取色。'); return; }
      }
      const target = event.target as HTMLElement | null;
      const action = historyShortcut({
        key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey,
        tagName: target?.tagName, inputType: target instanceof HTMLInputElement ? target.type : undefined,
        isContentEditable: target?.isContentEditable,
      });
      if (!action) return;
      if (drawingRef.current) { event.preventDefault(); return; }
      const count = action === 'undo' ? snapshotRef.current.history.undoCount : snapshotRef.current.history.redoCount;
      if (!count || !canOperate('edit') || gestureRef.current || pendingRef.current > 0) return;
      event.preventDefault();
      queueOperation('edit', current => action === 'undo' ? current.undo() : current.redo());
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [recoveryPickTarget, inactive]);

  const displayedRaster = snapshot.history.rendered?.raster ?? snapshot.source;
  const canvasMode = document.view.mode === 'original' ? 'original' : document.view.mode === 'alpha' ? 'mask' : document.view.mode === 'compare' ? 'compare' : 'result';
  const canvasBackground = typeof document.view.background === 'string' ? document.view.background : 'checker';
  const pipeline = snapshot.history.rendered?.pipeline ?? null;
  const noiseResults: NoiseCleanupResult[] = pipeline?.noiseResults ?? [];
  const candidateOverlay = useMemo(() => noiseResults.length > 0 && showCandidates && tool === 'pan'
    ? (() => {
      const merged = new Uint8Array(snapshot.source.width * snapshot.source.height);
      for (const result of noiseResults) for (let p = 0; p < merged.length; p++) if (result.candidateMask[p]) merged[p] = 255;
      return merged;
    })()
    : null, [noiseResults, showCandidates, tool, snapshot.source.width, snapshot.source.height]);
  const canvasUnavailable = hardDisabled || (tool !== 'pan' && (readOnly || gestureBusy || pendingOperations > 0))
    || (tool === 'pick-background' && professionalActive)
    || (tool === 'clear-point' && document.repairs.seeds.length >= 5)
    || (tool === 'protect' && protectionSourceConflict);

  const pointInside = (point: PixelPoint) => point.x >= 0 && point.y >= 0 && point.x <= snapshot.source.width && point.y <= snapshot.source.height;
  const appendPoint = (points: PixelPoint[], point: PixelPoint) => {
    const prior = points.at(-1);
    if (!prior || prior.x !== point.x || prior.y !== point.y) points.push({ x: point.x, y: point.y });
  };

  function canvasGesture(event: CanvasGesture) {
    if (tool === 'restore' || tool === 'protect' || tool === 'professional-scope') {
      if (event.phase === 'start') {
        if (canvasUnavailable || !pointInside(event.point) || drawingRef.current) return;
        const target = sessionRef.current, brush = structuredClone(target.getState().history.document.repairs.brush);
        const run: DrawingRun = { session: target, kind: tool, points: [{ x: event.point.x, y: event.point.y }], brush, operation: tool === 'protect' ? protectionOperation : undefined, invalid: false };
        drawingRef.current = run;
        setDrawing(true);
        setDrawPath([...run.points]);
        setActionError('');
        return;
      }
      const run = drawingRef.current;
      if (!run || run.session !== sessionRef.current || run.kind !== tool) return;
      if (event.phase === 'cancel') { cancelDrawing('本次笔迹已取消。'); return; }
      if (!pointInside(event.point)) {
        run.invalid = true;
        setDrawPath([]);
        setActionError('笔迹已离开图像范围；松开后将取消整笔，请重新绘制。');
      } else if (!run.invalid) {
        appendPoint(run.points, event.point);
        setDrawPath([...run.points]);
      }
      if (event.phase === 'end') {
        if (run.invalid || !pointInside(event.point)) { cancelDrawing('本次笔迹因离开图像范围而取消，未写入历史。'); return; }
        const points = structuredClone(run.points), brush = structuredClone(run.brush);
        drawingRef.current = null;
        setDrawing(false);
        setDrawPath([]);
        if (run.kind === 'professional-scope') {
          const which = drawingScopeRef.current;
          if (!which) { setActionError('专业范围绘制目标已结束。'); return; }
          queueOperation('edit', target => target.drawProfessionalScope(which, { points, brush }));
          return;
        }
        const request: WorkspaceStrokeRequest = { kind: run.kind, points, brush };
        if (run.kind === 'protect') request.operation = run.operation;
        queueOperation('edit', target => target.stroke(request));
      }
      return;
    }
    if (event.phase !== 'end' || tool === 'pan' || canvasUnavailable) return;
    const point = { x: Math.floor(event.point.x), y: Math.floor(event.point.y) };
    if (tool === 'pick-background') queueOperation('edit', target => target.pickBackground(point));
    if (tool === 'clear-point') queueOperation('edit', target => target.addSeed(point));
    if (tool === 'professional-point' && pickTargetRef.current) {
      // Sample the frozen source pixel, never the checkerboard or the composite result.
      const requested = pickTargetRef.current;
      queueOperation('view', async target => {
        const rgb = await target.pickRecoveryBackground(target.getState().history.document.sourceSnapshotId, point);
        if (!mounted.current || sessionRef.current !== target) return;
        setPickTarget(null);
        setTool('pan');
        setActionError('');
        edit('在画布选定采样点', draft => { applyProfessionalChange(draft, current => applyPointPick(current, requested, {x: point.x, y: point.y, color: rgb})); });
      });
      return;
    }
    if (tool === 'recovery-pick' && recoveryPickTarget) {
      const requested = recoveryPickTarget;
      queueOperation('view', async target => {
        const rgb = await target.pickRecoveryBackground(requested.sourceSnapshotId, point);
        if (!mounted.current || sessionRef.current !== target) return;
        pickSequence.current += 1;
        setPickedRecoveryColor({ sequence: pickSequence.current, strokeId: requested.strokeId, rgb });
        setRecoveryPickTarget(null);
        setTool('pan');
      });
    }
  }

  /** Professional edits share the ordinary write path; only pixels and the branch change. */
  const professionalEdit = (label: string, change: ProfessionalChange) => {
    edit(label, draft => { applyProfessionalChange(draft, change); });
  };

  const background = document.cleanup.background;  const shownRgb = background.mode === 'picked' ? background.rgb : snapshot.classification.background.rgb;
  const backgroundLabel = background.mode === 'picked'
    ? `已点选 · ${background.rgb.join(', ')}`
    : shownRgb ? `自动识别 · ${shownRgb.join(', ')}` : '自动识别 · 尚未确认背景色';
  const routeLabel = snapshot.classification.route === 'transparent'
    ? '原图边界已有透明度，默认保留现有 Alpha。'
    : snapshot.classification.route === 'trusted-background'
      ? '背景色已确认，普通清理可执行。'
      : '未能可靠识别背景色，可在原图上点选背景。';

  const historyError = snapshot.error || snapshot.history.transitionError || snapshot.history.error;
  const visibleError = actionError || historyError || '';
  const stale = snapshot.history.status === 'pending' || !snapshot.history.displayMatchesCurrent;
  const statusKey = visibleError ? 'error' : snapshot.saving || savingAction || closing ? 'saving' : readOnly ? 'view-only' : stale ? 'pending' : 'ready';
  const statusText = visibleError
    ? `${visibleError}${snapshot.history.rendered ? ' 画布保留最后一次有效结果。' : ''}`
    : drawing ? `正在绘制${tool === 'protect' ? '保护范围' : '恢复笔迹'}；松开后写入一次撤销记录，Esc 可取消。`
      : closing ? '正在保存工作稿并退出…'
      : snapshot.saving || savingAction ? '正在保存当前完整结果…'
        : readOnly ? '此版本只能查看；普通参数、点除和保存均已停用。'
          : snapshot.history.status === 'pending' ? '正在更新预览…'
            : !snapshot.history.displayMatchesCurrent ? '当前参数尚无匹配结果，画布显示最后一次有效结果。'
              : snapshot.dirty ? '预览已更新 · 工作稿有未保存修改' : '预览已更新 · 工作稿已保存';

  const saveDisabled = editDisabled || drawing || gestureBusy || pendingOperations > 0 || snapshot.history.status !== 'ready' || !snapshot.history.displayMatchesCurrent;
  const ordinaryDisabled = editDisabled || professionalActive;
  const areaOverride = document.cleanup.overrides.islandArea;
  const areaUsesReference = areaOverride.mode === 'manual' && areaOverride.value === 'reference-by-image-size';

  return <div
    className="bg-workspace"
    data-bg-workspace
    data-inactive={inactive || snapshot.inactive}
    data-view-only={readOnly}
    data-preview-current={snapshot.history.displayMatchesCurrent}
  >
    <header className="bg-header">
      <button type="button" className="bg-return" disabled={snapshot.saving || !!savingAction || closing || drawing} onClick={requestClose}>
        <ArrowLeft size={17} aria-hidden="true" />{returnLabel}
      </button>
      <div className="bg-title">
        <strong>背景处理</strong>
        <span title={imageName}>{imageName}</span>
      </div>
      <span className="bg-spacer" />
      <button type="button" disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0 || snapshot.history.undoCount === 0} onClick={() => { queueOperation('edit', target => target.undo()); }}>
        <Undo2 size={16} aria-hidden="true" />撤销
      </button>
      <button type="button" disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0 || snapshot.history.redoCount === 0} onClick={() => { queueOperation('edit', target => target.redo()); }}>
        <Redo2 size={16} aria-hidden="true" />重做
      </button>
    </header>

    <main className="bg-main">
      <section className="bg-canvas-column" aria-label="背景处理画布">
        <div className="bg-canvas-toolbar">
          <div className="bg-tool-group" role="group" aria-label="画布工具">
            <button type="button" aria-pressed={tool === 'pan'} disabled={hardDisabled || drawing} onClick={() => setTool('pan')}><Hand size={15} aria-hidden="true" />平移</button>
            <button type="button" aria-pressed={tool === 'pick-background'} disabled={editDisabled || drawing || professionalActive || gestureBusy || pendingOperations > 0} onClick={() => { setPanelTab('cleanup'); setTool('pick-background'); }}><Pipette size={15} aria-hidden="true" />取色</button>
            <button type="button" aria-pressed={tool === 'clear-point'} disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0 || document.repairs.seeds.length >= 5} onClick={() => { setPanelTab('cleanup'); setTool('clear-point'); }}><Eraser size={15} aria-hidden="true" />点除</button>
          </div>
          <div className="bg-tool-group bg-repair-tools" role="group" aria-label="误删补偿">
            <button type="button" data-bg-repair="restore" aria-pressed={panelTab === 'repair' && repairMode === 'restore'} disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0} onClick={() => activateRepair('restore')}><Brush size={15} aria-hidden="true" />恢复误删</button>
            <button type="button" data-bg-repair="protect" aria-pressed={panelTab === 'repair' && repairMode === 'protect'} disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0 || protectionSourceConflict} onClick={() => activateRepair('protect')}><Shield size={15} aria-hidden="true" />保护范围</button>
            <button type="button" data-bg-repair="recover" aria-pressed={panelTab === 'repair' && repairMode === 'recover'} disabled={editDisabled || drawing || gestureBusy || pendingOperations > 0} onClick={() => activateRepair('recover')}><Sparkles size={15} aria-hidden="true" />净化恢复区域</button>
          </div>
          {tool !== 'pan' && <span className="bg-tool-instruction">{
            tool === 'pick-background' ? '在原图坐标点选不透明背景'
              : tool === 'clear-point' ? `点选残留区域 · ${document.repairs.seeds.length}/5`
                : tool === 'restore' ? '按住并绘制需要补回的区域'
                  : tool === 'protect' ? '按住并绘制需要保护的范围'
                    : '在冻结来源中点选不透明底色'
          }</span>}
          <span className="bg-spacer" />
          <div className="bg-tool-group" role="group" aria-label="预览内容">
            {([['result', '结果'], ['original', '原图'], ['compare', '对比'], ['alpha', 'Alpha']] as const).map(([mode, label]) => <button
              type="button"
              key={mode}
              aria-pressed={document.view.mode === mode}
              disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0}
              onClick={() => { queueOperation('view', target => target.setView({ mode })); }}
            >{label}</button>)}
          </div>
          <div className="bg-tool-group bg-background-group" role="group" aria-label="预览衬底">
            {([['checker', '棋盘'], ['black', '黑底'], ['white', '白底']] as const).map(([value, label]) => <button
              type="button"
              key={value}
              aria-pressed={document.view.background === value}
              disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0}
              onClick={() => { queueOperation('view', target => target.setView({ background: value })); }}
            >{label}</button>)}
          </div>
        </div>
        <CutoutCanvas
          width={snapshot.source.width}
          height={snapshot.source.height}
          rgba={displayedRaster.rgba}
          original={snapshot.source.rgba}
          mode={canvasMode}
          background={canvasBackground}
          comparePct={comparePct}
          selection={null}
          keepMask={showProtection ? protectionMask : null}
          removeMask={candidateOverlay}
          path={drawPath}
          brushCursor={tool === 'restore' || tool === 'protect' ? {
            radius: document.repairs.brush.radius,
            hardness: document.repairs.brush.hardness,
            opacity: document.repairs.brush.opacity,
            tone: tool,
          } : null}
          pan={tool === 'pan'}
          disabled={canvasUnavailable}
          onGesture={canvasGesture}
          onIdleClick={point => {
            const checkPoint = { x: Math.max(0, Math.min(snapshot.source.width - 1, Math.floor(point.x))), y: Math.max(0, Math.min(snapshot.source.height - 1, Math.floor(point.y))) };
            queueOperation('view', target => target.setView({ checkPoint: checkPoint.x === document.view.checkPoint?.x && checkPoint.y === document.view.checkPoint?.y ? null : checkPoint }));
          }}
        />
        <div className={`bg-status bg-status-${statusKey}`} data-bg-status={statusKey} role={visibleError ? 'alert' : 'status'} aria-live="polite">
          {(statusKey === 'pending' || statusKey === 'saving') && <LoaderCircle className="bg-spinner" size={15} aria-hidden="true" />}
          <span>{statusText}</span>
          <span className="bg-spacer" />
          {document.view.mode === 'compare' && <label className="bg-compare-slider" data-bg-compare-slider>
            对比
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={comparePct}
              aria-label="对比擦拭位置"
              onChange={event => setComparePct(Number(event.currentTarget.value))}
            />
            {comparePct}%
          </label>}
          <button type="button" data-bg-toggle-inspector aria-pressed={inspectorOpen} disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0}
            onClick={() => setInspectorOpen(open => !open)}>边缘检查</button>
          <button type="button" data-bg-toggle-trace aria-pressed={traceOpen} disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0}
            onClick={() => setTraceOpen(open => !open)}>步骤与跳过原因</button>
        </div>
        {inspectorOpen && <div className="bg-canvas-panel" data-bg-inspector-panel>
          {document.view.checkPoint
            ? <SamePointInspector
              result={displayedRaster}
              source={snapshot.source}
              point={document.view.checkPoint}
              background={canvasBackground}
              mode={canvasMode === 'mask' ? 'alpha' : canvasMode}
              comparePct={comparePct}
            />
            : <p className="bg-empty">在画布空闲处点击以放置检查点；再次点击同一点可清除。</p>}
          <label className="bg-reference-toggle"><input
            type="checkbox"
            checked={showCandidates}
            disabled={noiseResults.length === 0}
            onChange={event => setShowCandidates(event.currentTarget.checked)}
          />候选 mask 覆盖（{noiseResults.length === 0 ? '本轮无噪点候选' : `${noiseResults.length} 个候选区域组`}）</label>
        </div>}
        {traceOpen && <div className="bg-canvas-panel" data-bg-trace-panel>
          {pipeline && pipeline.trace.length > 0 ? <ul className="bg-trace-list">
            {pipeline.trace.map(trace => <li key={trace.instanceId} data-bg-trace={trace.status}>
              <span>{PIPELINE_GROUP_LABEL[trace.group]} · {trace.implementation}</span>
              <span className={`bg-mode bg-mode-${trace.status}`}>{traceStatusText(trace)}</span>
            </li>)}
          </ul> : <p className="bg-empty">当前预览没有可显示的执行记录（只读版本或尚无有效结果）。</p>}
        </div>}
      </section>

      <aside className="bg-sidebar" aria-label="背景处理参数">
        <div className="bg-sidebar-heading">
          <div><h1>{panelTab === 'cleanup' ? '清理参数' : '误删补偿'}</h1><p>{panelTab === 'cleanup' ? routeLabel : '恢复画笔保留内容；局部净化需可信透明度依据。'}</p></div>
          <span className="bg-live-indicator">{panelTab === 'cleanup' ? '实时预览' : '补偿工具'}</span>
        </div>
        <div className="bg-sidebar-tabs" role="tablist" aria-label="背景处理面板">
          <button type="button" role="tab" data-bg-panel="cleanup" aria-selected={panelTab === 'cleanup'} disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0} onClick={() => { setPanelTab('cleanup'); setRecoveryPickTarget(null); if (tool === 'restore' || tool === 'protect' || tool === 'recovery-pick') setTool('pan'); }}>清理</button>
          <button type="button" role="tab" data-bg-panel="repair" aria-selected={panelTab === 'repair'} disabled={hardDisabled || drawing || gestureBusy || pendingOperations > 0} onClick={() => activateRepair(repairMode)}>补偿</button>
        </div>
        <div className="bg-sidebar-scroll">
          {readOnly && <div className="bg-callout bg-callout-readonly"><strong>保存版本只读</strong><p>该版本包含当前运行时不能编辑的实现。可以查看像素，不能修改或覆盖保存。</p></div>}
          {panelTab === 'cleanup' ? <>
          {professionalActive && <div className="bg-callout"><strong>当前专业配方生效</strong><p>下方普通清理参数暂不参与结果，已保存的专业配方保持原样。</p></div>}

          <section className="bg-section" aria-labelledby="bg-scheme-heading">
            <div className="bg-section-heading"><h2 id="bg-scheme-heading">清理方案</h2><span>{compiled.coreEnabled ? '已启用' : '强度为 0'}</span></div>
            <div className="bg-schemes" role="group" aria-label="清理方案">
              {SIMPLE_SCHEMES.map(scheme => <button
                type="button"
                key={scheme.id}
                data-bg-scheme={scheme.id}
                aria-pressed={document.cleanup.scheme === scheme.id}
                title={scheme.description}
                disabled={ordinaryDisabled || gestureBusy}
                onClick={() => { edit(`选择${scheme.label}`, doc => { doc.cleanup.scheme = scheme.id; }); }}
              >{scheme.label}</button>)}
            </div>
            <p className="bg-hint">切换方案只更新自动值，已手动调整的项目会保留。</p>
            <div data-bg-strength={document.cleanup.strength}>
              <WorkspaceNumber
                field="strength"
                label="清理强度"
                value={document.cleanup.strength}
                min={0}
                max={100}
                step={1}
                unit="%"
                syncToken={gestureSyncToken}
                disabled={ordinaryDisabled || pendingOperations > 0 || gestureFinishing || (gestureBusy && activeGesture !== 'strength')}
                onEdit={next => { edit('调整清理强度', doc => { doc.cleanup.strength = next; }); }}
                onGestureStart={() => beginGesture('strength', '调整清理强度')}
                onGestureValue={next => updateGesture('strength', doc => { doc.cleanup.strength = next; })}
                onGestureCommit={() => { void finishGesture('strength', true); }}
                onGestureCancel={() => { void finishGesture('strength', false); }}
              />
            </div>
          </section>

          <section className="bg-section" aria-labelledby="bg-background-heading">
            <div className="bg-section-heading"><h2 id="bg-background-heading">背景色</h2><span>{background.mode === 'picked' ? '手动' : '自动'}</span></div>
            <div className="bg-background-card">
              <i style={shownRgb ? { background: `rgb(${shownRgb.join(' ')})` } : undefined} aria-hidden="true" />
              <div><strong>{backgroundLabel}</strong><small>画布取色读取原图像素。</small></div>
            </div>
            <div className="bg-inline-actions">
              <button type="button" aria-pressed={tool === 'pick-background'} disabled={ordinaryDisabled || gestureBusy || pendingOperations > 0} onClick={() => setTool('pick-background')}><Pipette size={15} aria-hidden="true" />在画布取色</button>
              <button type="button" disabled={ordinaryDisabled || gestureBusy} onClick={() => { queueOperation('edit', target => target.resetBackground()); }}><RotateCcw size={15} aria-hidden="true" />恢复自动</button>
            </div>
          </section>

          <details className="bg-fine" open={fineOpen} onToggle={event => setFineOpen(event.currentTarget.open)}>
            <summary><span>微调清理</span><small>10 个数值 + 抗锯齿</small></summary>
            <div className="bg-fine-heading">
              <p>拖动时连续预览；每次拖动只生成一个撤销步骤。</p>
              <button type="button" disabled={ordinaryDisabled || gestureBusy} onClick={() => { edit('恢复全部自动清理参数', doc => { doc.cleanup = resetCleanupOverrides(doc.cleanup); }); }}><RotateCcw size={14} aria-hidden="true" />全部恢复自动</button>
            </div>

            <div className="bg-boolean-field" data-bg-field="antiAlias">
              <div>
                <span>抗锯齿／平滑</span>
                <small>自动值：{compiled.automaticValues.antiAlias ? '开启' : '关闭'}</small>
              </div>
              <label className="bg-switch"><input
                type="checkbox"
                aria-label="抗锯齿／平滑"
                checked={compiled.values.antiAlias}
                disabled={ordinaryDisabled || gestureBusy || pendingOperations > 0}
                onChange={event => { const checked = event.currentTarget.checked; edit('调整抗锯齿', doc => writeManualOverride(doc, 'antiAlias', checked)); }}
              /><span>{compiled.values.antiAlias ? '开启' : '关闭'}</span></label>
              <span className={`bg-mode bg-mode-${compiled.modes.antiAlias}`}>{compiled.modes.antiAlias === 'auto' ? '自动' : '手动'}</span>
              <button type="button" className="bg-reset-field" disabled={ordinaryDisabled || gestureBusy || compiled.modes.antiAlias === 'auto'} onClick={() => { edit('恢复抗锯齿自动值', doc => writeAutoOverride(doc, 'antiAlias')); }}>恢复自动</button>
            </div>

            {NUMERIC_FIELDS.map(field => {
              const mode = compiled.modes[field.key];
              const automatic = compiled.automaticValues[field.key];
              return <div className="bg-fine-field" key={field.key}>
                {numberControl(field, compiled.values[field.key], mode, ordinaryDisabled)}
                <div className="bg-field-meta">
                  <span>自动值 {automatic}{field.unit ? ` ${field.unit}` : ''}</span>
                  <button type="button" disabled={ordinaryDisabled || gestureBusy || mode === 'auto'} onClick={() => { edit(`恢复${field.label}自动值`, doc => writeAutoOverride(doc, field.key)); }}>恢复自动</button>
                </div>
                {field.key === 'islandArea' && <>
                  <label className="bg-reference-toggle"><input
                    type="checkbox"
                    checked={areaUsesReference}
                    disabled={ordinaryDisabled || gestureBusy || pendingOperations > 0}
                    onChange={event => {
                      const checked = event.currentTarget.checked;
                      edit(checked ? '散点面积改为随图像尺寸' : '散点面积改为固定值', doc => writeManualOverride(doc, 'islandArea', checked ? 'reference-by-image-size' : compiled.values.islandArea));
                    }}
                  />随图像尺寸计算</label>
                  {areaUsesReference && <p className="bg-compat-note">兼容配置当前投影为 {compiled.values.islandArea} px²；修改滑轨或数值会明确切换为固定面积。</p>}
                </>}
              </div>;
            })}
          </details>

          <section className="bg-section bg-seed-section" aria-labelledby="bg-seed-heading">
            <div className="bg-section-heading"><h2 id="bg-seed-heading">点除残留</h2><span>{document.repairs.seeds.length} / 5</span></div>
            <p className="bg-hint">每个点使用冻结原图颜色和独立容差，可随时停用或移除。</p>
            <WorkspaceNumber
              field="seedTolerancePct"
              label="新点默认容差"
              value={document.repairs.seedTolerancePct}
              min={0}
              max={100}
              step={1}
              unit="%"
              syncToken={gestureSyncToken}
              disabled={editDisabled || pendingOperations > 0 || gestureFinishing || (gestureBusy && activeGesture !== 'seedTolerancePct')}
              onEdit={next => { edit('调整新点默认容差', doc => { doc.repairs.seedTolerancePct = next; }); }}
              onGestureStart={() => beginGesture('seedTolerancePct', '调整新点默认容差')}
              onGestureValue={next => updateGesture('seedTolerancePct', doc => { doc.repairs.seedTolerancePct = next; })}
              onGestureCommit={() => { void finishGesture('seedTolerancePct', true); }}
              onGestureCancel={() => { void finishGesture('seedTolerancePct', false); }}
            />
            <button type="button" className="bg-add-seed" aria-pressed={tool === 'clear-point'} disabled={editDisabled || gestureBusy || pendingOperations > 0 || document.repairs.seeds.length >= 5} onClick={() => setTool('clear-point')}>
              <Eraser size={15} aria-hidden="true" />{document.repairs.seeds.length >= 5 ? '已达到 5 个点' : '在画布添加点除'}
            </button>
            <div className="bg-seed-list">
              {document.repairs.seeds.length === 0 && <p className="bg-empty">尚未添加点除标记。</p>}
              {document.repairs.seeds.map((seed, index) => {
                const gestureKey = `seed:${seed.id}`;
                const ownGesture = activeGesture === gestureKey;
                return <article className="bg-seed" key={seed.id} data-bg-seed={seed.id}>
                  <div className="bg-seed-title">
                    <i style={{ backgroundColor: `rgb(${seed.sampledRgb.join(' ')})` }} aria-hidden="true" />
                    <div><strong>点 {index + 1}</strong><small>({seed.point.x}, {seed.point.y}) · RGB {seed.sampledRgb.join(', ')}</small></div>
                    <label className="bg-seed-enabled"><input
                      type="checkbox"
                      checked={seed.enabled}
                      disabled={editDisabled || gestureBusy || pendingOperations > 0}
                      onChange={event => { const enabled = event.currentTarget.checked; edit(`${enabled ? '启用' : '停用'}点除`, doc => { const item = doc.repairs.seeds.find(row => row.id === seed.id); if (item) item.enabled = enabled; }); }}
                    />启用</label>
                  </div>
                  <WorkspaceNumber
                    field={`seed-tolerance:${seed.id}`}
                    label="独立容差"
                    value={seed.tolerancePct}
                    min={0}
                    max={100}
                    step={1}
                    unit="%"
                    syncToken={gestureSyncToken}
                    disabled={editDisabled || pendingOperations > 0 || gestureFinishing || (gestureBusy && !ownGesture)}
                    onEdit={next => { edit('调整点除容差', doc => { const item = doc.repairs.seeds.find(row => row.id === seed.id); if (item) item.tolerancePct = next; }); }}
                    onGestureStart={() => beginGesture(gestureKey, '调整点除容差')}
                    onGestureValue={next => updateGesture(gestureKey, doc => { const item = doc.repairs.seeds.find(row => row.id === seed.id); if (item) item.tolerancePct = next; })}
                    onGestureCommit={() => { void finishGesture(gestureKey, true); }}
                    onGestureCancel={() => { void finishGesture(gestureKey, false); }}
                  />
                  <button type="button" className="bg-remove-seed" disabled={editDisabled || gestureBusy} onClick={() => { edit('移除点除', doc => { doc.repairs.seeds = doc.repairs.seeds.filter(row => row.id !== seed.id); }); }}><Trash2 size={14} aria-hidden="true" />移除</button>
                </article>;
              })}
            </div>
          </section>

          <EnhancementPanel
            document={document}
            disabled={ordinaryDisabled}
            busy={pendingOperations > 0 || gestureFinishing}
            activeGesture={activeGesture}
            syncToken={gestureSyncToken}
            onChange={(label, change) => { edit(label, draft => { applyEnhancementChange(draft, change); }); }}
            onGestureStart={(key, label) => beginGesture(key, label)}
            onGestureValue={(key, change) => updateGesture(key, draft => { applyEnhancementChange(draft, change); })}
            onGestureCommit={(key, commit) => { void finishGesture(key, commit); }}
          />

          <div className="bg-advanced-entry">
            <button type="button" data-bg-open-advanced="models" disabled={editDisabled} onClick={() => setAdvanced('models')}>本地模型</button>
            <button type="button" data-bg-open-advanced="algorithms" disabled={editDisabled} onClick={() => setAdvanced('algorithms')}>专业算法</button>
          </div>
          </> : <RepairPanel
            document={document}
            mode={repairMode}
            disabled={editDisabled}
            busy={pendingOperations > 0 || gestureFinishing}
            activeGesture={activeGesture}
            drawing={drawing}
            syncToken={gestureSyncToken}
            protectionOperation={protectionOperation}
            showProtection={showProtection}
            pickedColor={pickedRecoveryColor}
            onModeChange={activateRepair}
            onBrushSource={sourceSnapshotId => { edit('选择补偿画笔来源', doc => { doc.repairs.brush.sourceSnapshotId = sourceSnapshotId; }); }}
            onBrushEdit={(field, value) => { edit(`调整补偿画笔${field === 'radius' ? '半径' : field === 'hardness' ? '硬度' : '力度'}`, doc => writeBrush(field, value, doc)); }}
            onBrushGestureStart={field => beginGesture(`repair-brush:${field}`, `调整补偿画笔${field === 'radius' ? '半径' : field === 'hardness' ? '硬度' : '力度'}`)}
            onBrushGestureValue={(field, value) => updateGesture(`repair-brush:${field}`, doc => writeBrush(field, value, doc))}
            onBrushGestureCommit={field => { void finishGesture(`repair-brush:${field}`, true); }}
            onBrushGestureCancel={field => { void finishGesture(`repair-brush:${field}`, false); }}
            onPauseShrink={paused => { edit(paused ? '暂停收边' : '恢复收边', doc => { doc.repairs.pauseShrink = paused; }); }}
            onProtectionOperation={operation => { setProtectionOperation(operation); setRepairMode('protect'); setRecoveryPickTarget(null); setTool('protect'); }}
            onShowProtection={setShowProtection}
            onClearProtection={() => { queueOperation('edit', target => target.clearProtection()); }}
            onSetStrokeEnabled={(id, enabled) => { queueOperation('edit', target => target.setStrokeEnabled(id, enabled)); }}
            onRemoveStroke={id => { queueOperation('edit', target => target.removeStroke(id)); }}
            onRequestColorPick={(strokeId, sourceSnapshotId) => { setPanelTab('repair'); setRepairMode('recover'); setRecoveryPickTarget({ strokeId, sourceSnapshotId }); setTool('recovery-pick'); setActionError(''); }}
            onRecover={request => { queueOperation('edit', target => target.recover(request)); }}
            onSetRecoveryEnabled={(id, enabled) => { queueOperation('edit', target => target.setRecoveryEnabled(id, enabled)); }}
            onRemoveRecovery={id => { queueOperation('edit', target => target.removeRecovery(id)); }}
          />}
          <div className="bg-manual-entry">
            <button type="button" data-bg-manual-open disabled={saveDisabled || !!manualBase} onClick={() => { void openManualEditor(); }}>手工编辑</button>
            <span>独立浮窗，自动处理保留在本页；关闭时按保护 mask 或烘焙 RGBA 新分支返回，父版本保留原配方。</span>
          </div>
        </div>

        <footer className="bg-savebar">
          <div className="bg-save-meta"><span>{snapshot.dirty ? '有未保存修改' : '工作稿已保存'}</span><small>本次保存版本 {snapshot.savedVersions}</small></div>
          <div>
            <button type="button" data-bg-save="draft" disabled={saveDisabled} onClick={() => { void runSave('draft'); }}><Save size={15} aria-hidden="true" />保存草稿</button>
            <button type="button" data-bg-save="version" disabled={saveDisabled} onClick={() => { void runSave('version'); }}>保存版本</button>
            <button type="button" className="bg-primary" data-bg-save="adopt" disabled={saveDisabled} onClick={() => { const target = sessionRef.current; void runSave('adopt').then(saved => { if (saved && mounted.current && sessionRef.current === target) callbacksRef.current.onClose(); }); }}><Check size={15} aria-hidden="true" />采用并返回</button>
          </div>
        </footer>
      </aside>
    </main>
    {advanced !== 'closed' && <div className="bg-drawer-scrim" data-bg-drawer-scrim onClick={() => setAdvanced('closed')} />}
    {advanced !== 'closed' && <aside className="bg-drawer" role="dialog" aria-modal="true" aria-label="高级设置" data-bg-drawer={advanced}>
      <header className="bg-drawer-header">
        <div><h2>高级设置</h2><span>专业算法真实像素 · 本地模型按后续编号接入</span></div>
        <button type="button" data-bg-close-advanced aria-label="关闭高级设置" onClick={() => setAdvanced('closed')}>关闭</button>
      </header>
      <nav className="bg-drawer-tabs" aria-label="高级分类">
        <button type="button" data-bg-drawer-tab="models" aria-pressed={advanced === 'models'} onClick={() => setAdvanced('models')}>本地模型</button>
        <button type="button" data-bg-drawer-tab="algorithms" aria-pressed={advanced === 'algorithms'} onClick={() => setAdvanced('algorithms')}>专业算法</button>
      </nav>
      <div className="bg-drawer-body">
        {advanced === 'models'
          ? <div className="bg-section" data-bg-models-placeholder>
            <div className="bg-section-heading"><h2>本地模型</h2><span>未接入</span></div>
            <p className="bg-hint">本地模型槽、资源准备与调度按 D01–D05 接入，本编号不提供模型控件，也不伪造已运行状态。普通区与专业算法区都不会调用模型。</p>
          </div>
          : <ProfessionalPanel
            document={document}
            size={{ width: snapshot.source.width, height: snapshot.source.height }}
            disabled={editDisabled}
            busy={pendingOperations > 0 || gestureFinishing}
            activeGesture={activeGesture}
            syncToken={gestureSyncToken}
            viewOnly={readOnly}
            drawingScope={drawingScope}
            pickTarget={pickTarget}
            onChange={professionalEdit}
            onGestureStart={(key, label) => beginGesture(key, label)}
            onGestureValue={(key, change) => updateGesture(key, draft => { applyProfessionalChange(draft, change); })}
            onGestureCommit={(key, commit) => { void finishGesture(key, commit); }}
            onLoadAlgorithm={id => {
              const entry = professionalCatalog({ width: snapshot.source.width, height: snapshot.source.height }).find(row => row.id === id);
              if (!entry) return;
              professionalEdit('载入专业算法配方', draft => loadAlgorithm(draft, entry));
            }}
            onLoadCombination={name => {
              const entry = professionalCombinations({ width: snapshot.source.width, height: snapshot.source.height }).find(row => row.name === name);
              if (!entry) return;
              const background2 = document.cleanup.background;
              const colors = background2.mode === 'picked' ? [background2.rgb] : background2.resolvedRgb ? [background2.resolvedRgb] : [];
              professionalEdit('载入专业组合', draft => loadCombination(draft, entry, colors as RGB[]));
            }}
            onDrawScope={which => { setAdvanced('closed'); setDrawingScope(which); setPickTarget(null); setTool('professional-scope'); setActionError(''); }}
            onCancelScope={() => { setDrawingScope(null); setTool('pan'); }}
            onImportSecondSource={file => {
              const target = sessionRef.current;
              queueOperation('view', async session2 => {
                await session2.importSecondSource({projectId, fileName: file.name, bytes: new Uint8Array(await file.arrayBuffer())});
                if (!mounted.current || sessionRef.current !== target) return;
                setActionError('');
              });
            }}
            onClearSecondSource={() => professionalEdit('移除专业第二图', draft => setSecondSource(draft, null, { width: snapshot.source.width, height: snapshot.source.height }))}
            onRequestPointPick={target => { setAdvanced('closed'); setPickTarget(target); setDrawingScope(null); setTool('professional-point'); setActionError(''); }}
          />}
        </div>
    </aside>}
    {manualBase && <ManualReturnEditor base={manualBase} busy={manualBusy} error={manualError} onCancel={() => { setManualBase(null); setManualError(''); }} onReturn={returnFromManualEditor} />}
  </div>;
}
