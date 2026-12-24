import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check, Crop, Eraser, Eye, EyeOff, LoaderCircle, Paintbrush, Redo2, RotateCcw, Scissors, Square, Undo2, X,
} from 'lucide-react';
import { encodeBrowserRgbaPng } from '../../modules/image-processing/browserPngCodec';
import type { RgbaImage } from '../../modules/reskin/core/contracts.ts';
import { renderPureSilhouettePart } from '../../modules/reskin/core/freePart.ts';
import { loadReskinSheetPartBaseline } from '../../modules/reskin/runner';

type CropTool = 'erase-rect' | 'keep-rect' | 'erase-brush' | 'restore-brush';

export type SheetPartCropDialogProps = {
  runId: string;
  regionName: string;
  label: string;
  zhLabel: string;
  slot: { x: number; y: number; width: number; height: number };
  backgroundColor: string;
  poseSheetBlob: Blob | null;
  templateSheetBlob: Blob | null;
  hasOverride: boolean;
  busy: boolean;
  onSave: (regionName: string, editedBlob: Blob, baselineBlob: Blob | null) => Promise<void>;
  onReset: (regionName: string) => Promise<void>;
  onClose: () => void;
};

const MAX_UNDO_STEPS = 20;
const MIN_OPAQUE_PIXELS = 16;

function countOpaquePixels(rgba: Uint8Array, threshold = 16): number {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= threshold) count += 1;
  }
  return count;
}

function rgbaToOffscreenCanvas(image: RgbaImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const copy = new Uint8ClampedArray(image.rgba.length);
    copy.set(image.rgba);
    ctx.putImageData(new ImageData(copy, image.width, image.height), 0, 0);
  }
  return canvas;
}

async function cropSlotBlobToRgba(
  blob: Blob,
  slot: { x: number; y: number; width: number; height: number },
): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = slot.width;
    canvas.height = slot.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
    ctx.clearRect(0, 0, slot.width, slot.height);
    ctx.drawImage(bmp, slot.x, slot.y, slot.width, slot.height, 0, 0, slot.width, slot.height);
    const data = ctx.getImageData(0, 0, slot.width, slot.height).data;
    return { width: slot.width, height: slot.height, rgba: new Uint8Array(data) };
  } finally {
    bmp.close();
  }
}

async function decodeBlobSizedToRgba(blob: Blob, width: number, height: number): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bmp, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    return { width, height, rgba: new Uint8Array(data) };
  } finally {
    bmp.close();
  }
}

function rgbaToPngBlob(image: RgbaImage): Blob {
  return new Blob([encodeBrowserRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
}

export function SheetPartCropDialog({
  runId,
  regionName,
  label,
  zhLabel,
  slot,
  backgroundColor,
  poseSheetBlob,
  templateSheetBlob,
  hasOverride,
  busy,
  onSave,
  onReset,
  onClose,
}: SheetPartCropDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const editCanvasRef = useRef<HTMLCanvasElement>(null);
  const silhouetteCanvasRef = useRef<HTMLCanvasElement>(null);
  const templateThumbCanvasRef = useRef<HTMLCanvasElement>(null);

  const workingRgbaRef = useRef<RgbaImage | null>(null);
  const baselineRgbaRef = useRef<RgbaImage | null>(null);
  const templateCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const workingScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const undoStackRef = useRef<Uint8Array[]>([]);
  const redoStackRef = useRef<Uint8Array[]>([]);

  const strokeBeforeRef = useRef<Uint8Array | null>(null);
  const strokeChangedRef = useRef(false);
  const lastBrushPtRef = useRef<{ x: number; y: number } | null>(null);
  const rectStartRef = useRef<{ x: number; y: number } | null>(null);
  const dragRectRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const hoverPtRef = useRef<{ x: number; y: number } | null>(null);
  const viewMetricsRef = useRef<{ originX: number; originY: number; viewScale: number }>({
    originX: 0,
    originY: 0,
    viewScale: 1,
  });

  const [tool, setTool] = useState<CropTool>('erase-rect');
  const [brushSize, setBrushSize] = useState<number>(22);
  const [showTemplateOverlay, setShowTemplateOverlay] = useState<boolean>(true);
  const [hasTemplateThumb, setHasTemplateThumb] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string>('');
  const [rev, setRev] = useState<number>(0);
  const [undoCount, setUndoCount] = useState<number>(0);
  const [redoCount, setRedoCount] = useState<number>(0);
  const [opaqueCount, setOpaqueCount] = useState<number>(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Load slot pixels from Panel ② (or fallback Panel ①), baseline cutout, and Panel ① reference overlay.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setActionError('');
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoCount(0);
    setRedoCount(0);

    (async () => {
      try {
        const primaryBlob = poseSheetBlob ?? templateSheetBlob;
        if (!primaryBlob) {
          throw new Error('未读取到部件图像数据，无法打开单部件裁剪。');
        }
        const [currentRgba, templateRgba, baselineBlob] = await Promise.all([
          cropSlotBlobToRgba(primaryBlob, slot),
          templateSheetBlob ? cropSlotBlobToRgba(templateSheetBlob, slot) : Promise.resolve(null),
          loadReskinSheetPartBaseline(runId, regionName).catch(() => null),
        ]);
        if (cancelled) return;

        const baselineRgba = baselineBlob
          ? await decodeBlobSizedToRgba(baselineBlob, slot.width, slot.height).catch(() => ({
            width: currentRgba.width,
            height: currentRgba.height,
            rgba: new Uint8Array(currentRgba.rgba),
          }))
          : { width: currentRgba.width, height: currentRgba.height, rgba: new Uint8Array(currentRgba.rgba) };
        if (cancelled) return;

        workingRgbaRef.current = {
          width: currentRgba.width,
          height: currentRgba.height,
          rgba: new Uint8Array(currentRgba.rgba),
        };
        baselineRgbaRef.current = baselineRgba;
        templateCanvasRef.current = templateRgba ? rgbaToOffscreenCanvas(templateRgba) : null;
        setHasTemplateThumb(Boolean(templateRgba));
        workingScratchCanvasRef.current = null;
        setOpaqueCount(countOpaquePixels(currentRgba.rgba));
        setLoading(false);
        setRev((r) => r + 1);
      } catch (error) {
        if (cancelled) return;
        setLoadError(error instanceof Error ? error.message : '加载单部件像素失败');
        setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [runId, regionName, slot.x, slot.y, slot.width, slot.height, poseSheetBlob, templateSheetBlob]);

  // Draw small Panel ① template reference thumbnail cleanly whenever loaded.
  useEffect(() => {
    const src = templateCanvasRef.current;
    const dst = templateThumbCanvasRef.current;
    if (!src || !dst) return;
    dst.width = src.width;
    dst.height = src.height;
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(src, 0, 0);
  }, [hasTemplateThumb, rev]);

  const redrawEditorCanvas = useCallback(() => {
    const canvas = editCanvasRef.current;
    const stage = stageRef.current;
    const working = workingRgbaRef.current;
    if (!canvas || !stage || !working) return;

    const cssW = Math.max(240, Math.floor(stage.clientWidth));
    const cssH = Math.max(240, Math.floor(stage.clientHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelW = Math.round(cssW * dpr);
    const pixelH = Math.round(cssH * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let scratch = workingScratchCanvasRef.current;
    if (!scratch || scratch.width !== working.width || scratch.height !== working.height) {
      scratch = document.createElement('canvas');
      scratch.width = working.width;
      scratch.height = working.height;
      workingScratchCanvasRef.current = scratch;
    }
    const scratchCtx = scratch.getContext('2d');
    if (!scratchCtx) return;
    const copy = new Uint8ClampedArray(working.rgba.length);
    copy.set(working.rgba);
    scratchCtx.putImageData(new ImageData(copy, working.width, working.height), 0, 0);

    const pad = 20;
    const viewScale = Math.max(
      0.2,
      Math.min(
        (cssW - pad * 2) / Math.max(1, working.width),
        (cssH - pad * 2) / Math.max(1, working.height),
        6,
      ),
    );
    const drawW = working.width * viewScale;
    const drawH = working.height * viewScale;
    const originX = (cssW - drawW) / 2;
    const originY = (cssH - drawH) / 2;
    viewMetricsRef.current = { originX, originY, viewScale };

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Checkerboard scoped strictly to the slot region.
    const check = 10;
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, drawW, drawH);
    ctx.clip();
    ctx.fillStyle = '#e5e7eb';
    ctx.fillRect(originX, originY, drawW, drawH);
    ctx.fillStyle = '#ffffff';
    for (let y = 0; y < drawH; y += check) {
      for (let x = ((Math.floor(y / check) % 2) * check); x < drawW; x += check * 2) {
        ctx.fillRect(originX + x, originY + y, check, check);
      }
    }

    ctx.imageSmoothingEnabled = false;
    if (showTemplateOverlay && templateCanvasRef.current) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      ctx.drawImage(templateCanvasRef.current, originX, originY, drawW, drawH);
      ctx.restore();
    }
    ctx.drawImage(scratch, originX, originY, drawW, drawH);
    ctx.restore();

    // Subtle slot boundary frame.
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(originX + 0.5, originY + 0.5, drawW - 1, drawH - 1);

    // Active marquee box overlay.
    const drag = dragRectRef.current;
    if (drag) {
      const rx = originX + Math.min(drag.x0, drag.x1) * viewScale;
      const ry = originY + Math.min(drag.y0, drag.y1) * viewScale;
      const rw = Math.abs(drag.x1 - drag.x0) * viewScale;
      const rh = Math.abs(drag.y1 - drag.y0) * viewScale;
      if (rw >= 1 && rh >= 1) {
        ctx.save();
        ctx.fillStyle = tool === 'keep-rect' ? 'rgba(22, 163, 74, 0.14)' : 'rgba(220, 38, 38, 0.16)';
        ctx.strokeStyle = tool === 'keep-rect' ? '#16a34a' : '#dc2626';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      }
    }

    // Active circular brush cursor ring overlay.
    const hover = hoverPtRef.current;
    if (hover && (tool === 'erase-brush' || tool === 'restore-brush')) {
      const cx = originX + hover.x * viewScale;
      const cy = originY + hover.y * viewScale;
      const r = Math.max(2, (brushSize / 2) * viewScale);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = tool === 'restore-brush' ? 'rgba(37, 99, 235, 0.14)' : 'rgba(220, 38, 38, 0.14)';
      ctx.strokeStyle = tool === 'restore-brush' ? '#2563eb' : '#dc2626';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }, [showTemplateOverlay, tool, brushSize]);

  const redrawSilhouettePreview = useCallback(() => {
    const canvas = silhouetteCanvasRef.current;
    const working = workingRgbaRef.current;
    if (!canvas || !working) return;
    if (canvas.width !== working.width || canvas.height !== working.height) {
      canvas.width = working.width;
      canvas.height = working.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const sil = renderPureSilhouettePart(working, backgroundColor, false);
    const copy = new Uint8ClampedArray(sil.rgba.length);
    copy.set(sil.rgba);
    ctx.putImageData(new ImageData(copy, sil.width, sil.height), 0, 0);
  }, [backgroundColor]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!loading && !loadError) redrawEditorCanvas();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, loadError, redrawEditorCanvas]);

  useEffect(() => {
    if (loading || loadError) return;
    redrawEditorCanvas();
    redrawSilhouettePreview();
  }, [rev, showTemplateOverlay, tool, brushSize, loading, loadError, redrawEditorCanvas, redrawSilhouettePreview]);

  const pushSnapshot = useCallback((snapshot: Uint8Array) => {
    const nextUndo = [...undoStackRef.current, snapshot];
    if (nextUndo.length > MAX_UNDO_STEPS) nextUndo.shift();
    undoStackRef.current = nextUndo;
    redoStackRef.current = [];
    setUndoCount(nextUndo.length);
    setRedoCount(0);
  }, []);

  const commitWorkingMutation = useCallback(() => {
    const working = workingRgbaRef.current;
    if (!working) return;
    setOpaqueCount(countOpaquePixels(working.rgba));
    setActionError('');
    setRev((r) => r + 1);
  }, []);

  const handleUndo = useCallback(() => {
    const working = workingRgbaRef.current;
    if (!working || !undoStackRef.current.length || saving) return;
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, new Uint8Array(working.rgba)].slice(-MAX_UNDO_STEPS);
    working.rgba.set(prev);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    commitWorkingMutation();
  }, [commitWorkingMutation, saving]);

  const handleRedo = useCallback(() => {
    const working = workingRgbaRef.current;
    if (!working || !redoStackRef.current.length || saving) return;
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current, new Uint8Array(working.rgba)].slice(-MAX_UNDO_STEPS);
    working.rgba.set(next);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    commitWorkingMutation();
  }, [commitWorkingMutation, saving]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  function canvasPixelCoords(event: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = event.currentTarget.getBoundingClientRect();
    const { originX, originY, viewScale } = viewMetricsRef.current;
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const x = Math.max(0, Math.min(slot.width, (sx - originX) / Math.max(1e-4, viewScale)));
    const y = Math.max(0, Math.min(slot.height, (sy - originY) / Math.max(1e-4, viewScale)));
    return { x, y };
  }

  function applyBrushCircle(cx: number, cy: number, mode: 'erase-brush' | 'restore-brush'): boolean {
    const working = workingRgbaRef.current;
    const baseline = baselineRgbaRef.current;
    if (!working || !baseline) return false;
    const radius = Math.max(2, brushSize / 2);
    const r2 = radius * radius;
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(working.width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(working.height - 1, Math.ceil(cy + radius));
    let changed = false;

    for (let y = y0; y <= y1; y += 1) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x <= x1; x += 1) {
        const dx = x + 0.5 - cx;
        if (dx * dx + dy * dy > r2) continue;
        const p = (y * working.width + x) * 4;
        if (mode === 'erase-brush') {
          if (working.rgba[p + 3] !== 0) {
            working.rgba[p] = 0;
            working.rgba[p + 1] = 0;
            working.rgba[p + 2] = 0;
            working.rgba[p + 3] = 0;
            changed = true;
          }
        } else if (
          working.rgba[p] !== baseline.rgba[p]
          || working.rgba[p + 1] !== baseline.rgba[p + 1]
          || working.rgba[p + 2] !== baseline.rgba[p + 2]
          || working.rgba[p + 3] !== baseline.rgba[p + 3]
        ) {
          working.rgba[p] = baseline.rgba[p];
          working.rgba[p + 1] = baseline.rgba[p + 1];
          working.rgba[p + 2] = baseline.rgba[p + 2];
          working.rgba[p + 3] = baseline.rgba[p + 3];
          changed = true;
        }
      }
    }
    return changed;
  }

  function applyBrushStrokeSegment(
    fromPt: { x: number; y: number },
    toPt: { x: number; y: number },
    mode: 'erase-brush' | 'restore-brush',
  ) {
    const dx = toPt.x - fromPt.x;
    const dy = toPt.y - fromPt.y;
    const dist = Math.hypot(dx, dy);
    const stepPx = Math.max(1, brushSize * 0.2);
    const steps = Math.max(1, Math.ceil(dist / stepPx));
    let anyChanged = false;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      if (applyBrushCircle(fromPt.x + dx * t, fromPt.y + dy * t, mode)) {
        anyChanged = true;
      }
    }
    if (anyChanged) {
      strokeChangedRef.current = true;
      redrawEditorCanvas();
      redrawSilhouettePreview();
    } else {
      redrawEditorCanvas();
    }
  }

  function onCanvasPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || loading || loadError || saving || !workingRgbaRef.current) return;
    const pt = canvasPixelCoords(event);
    hoverPtRef.current = pt;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === 'erase-rect' || tool === 'keep-rect') {
      rectStartRef.current = pt;
      dragRectRef.current = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      redrawEditorCanvas();
      return;
    }
    strokeBeforeRef.current = new Uint8Array(workingRgbaRef.current.rgba);
    strokeChangedRef.current = false;
    lastBrushPtRef.current = pt;
    applyBrushStrokeSegment(pt, pt, tool);
  }

  function onCanvasPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const pt = canvasPixelCoords(event);
    hoverPtRef.current = pt;
    if (rectStartRef.current && (tool === 'erase-rect' || tool === 'keep-rect')) {
      const start = rectStartRef.current;
      dragRectRef.current = { x0: start.x, y0: start.y, x1: pt.x, y1: pt.y };
      redrawEditorCanvas();
      return;
    }
    if (lastBrushPtRef.current && (tool === 'erase-brush' || tool === 'restore-brush')) {
      applyBrushStrokeSegment(lastBrushPtRef.current, pt, tool);
      lastBrushPtRef.current = pt;
      return;
    }
    if (tool === 'erase-brush' || tool === 'restore-brush') {
      redrawEditorCanvas();
    }
  }

  function finishPointerOperation(event: React.PointerEvent<HTMLCanvasElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const working = workingRgbaRef.current;
    if (rectStartRef.current && (tool === 'erase-rect' || tool === 'keep-rect')) {
      const pt = canvasPixelCoords(event);
      const x0 = Math.max(0, Math.floor(Math.min(rectStartRef.current.x, pt.x)));
      const x1 = Math.min(slot.width, Math.ceil(Math.max(rectStartRef.current.x, pt.x)));
      const y0 = Math.max(0, Math.floor(Math.min(rectStartRef.current.y, pt.y)));
      const y1 = Math.min(slot.height, Math.ceil(Math.max(rectStartRef.current.y, pt.y)));
      rectStartRef.current = null;
      dragRectRef.current = null;
      if (working && x1 - x0 >= 2 && y1 - y0 >= 2) {
        const snapshot = new Uint8Array(working.rgba);
        let modified = false;
        for (let y = 0; y < working.height; y += 1) {
          const inY = y >= y0 && y < y1;
          for (let x = 0; x < working.width; x += 1) {
            const inside = inY && x >= x0 && x < x1;
            const shouldErase = tool === 'erase-rect' ? inside : !inside;
            if (!shouldErase) continue;
            const p = (y * working.width + x) * 4;
            if (working.rgba[p + 3] !== 0) {
              working.rgba[p] = 0;
              working.rgba[p + 1] = 0;
              working.rgba[p + 2] = 0;
              working.rgba[p + 3] = 0;
              modified = true;
            }
          }
        }
        if (modified) {
          pushSnapshot(snapshot);
          commitWorkingMutation();
        } else {
          redrawEditorCanvas();
        }
      } else {
        redrawEditorCanvas();
      }
      return;
    }

    if (strokeBeforeRef.current) {
      if (strokeChangedRef.current) {
        pushSnapshot(strokeBeforeRef.current);
        commitWorkingMutation();
      }
      strokeBeforeRef.current = null;
      strokeChangedRef.current = false;
      lastBrushPtRef.current = null;
    }
  }

  function handleRestoreToBaselineLocal() {
    const working = workingRgbaRef.current;
    const baseline = baselineRgbaRef.current;
    if (!working || !baseline || saving) return;
    pushSnapshot(new Uint8Array(working.rgba));
    working.rgba.set(baseline.rgba);
    commitWorkingMutation();
  }

  async function handleSave() {
    const working = workingRgbaRef.current;
    const baseline = baselineRgbaRef.current;
    if (!working || saving || busy || loading || loadError) return;
    if (opaqueCount < MIN_OPAQUE_PIXELS) {
      setActionError(`剩余有效像素过少（至少需要 ${MIN_OPAQUE_PIXELS} 个非透明像素）`);
      return;
    }
    setSaving(true);
    setActionError('');
    try {
      const editedBlob = rgbaToPngBlob(working);
      const baselineBlob = !hasOverride && baseline ? rgbaToPngBlob(baseline) : null;
      await onSave(regionName, editedBlob, baselineBlob);
      onClose();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '保存单部件裁剪失败');
    } finally {
      setSaving(false);
    }
  }

  async function handleResetOverride() {
    if (saving || busy) return;
    setSaving(true);
    setActionError('');
    try {
      await onReset(regionName);
      onClose();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '恢复自动拆解失败');
    } finally {
      setSaving(false);
    }
  }

  const canSave = !saving && !busy && !loading && !loadError && opaqueCount >= MIN_OPAQUE_PIXELS;
  const toolHint = tool === 'erase-rect'
    ? '在图上拖出矩形框，松手即直接擦除框内多余部位（如衣袖下方多出的下摆）'
    : tool === 'keep-rect'
      ? '在图上框住要保留的主体部位，松手即清除框外所有杂物'
      : tool === 'erase-brush'
        ? '按住左键涂抹即可精细擦除多余像素'
        : '按住左键涂抹可恢复初始拆解时的原像素';

  return (
    <dialog
      ref={dialogRef}
      className="rs-lightbox rs-crop-dialog"
      data-reskin-crop-dialog
      aria-label={`单部件裁剪微调：${zhLabel}`}
      onCancel={(event) => {
        if (saving) event.preventDefault();
        else onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) onClose();
      }}
    >
      <header className="rs-lightbox-head rs-paste-head">
        <div className="rs-paste-head-title">
          <Scissors size={17} aria-hidden="true" />
          <strong>单部件裁剪微调 · {zhLabel}</strong>
          <small>
            {label} · <code>{regionName}</code> · {slot.width}×{slot.height} px · 仅修改当前部位，其余部件保持不变
          </small>
        </div>
        <button type="button" className="rs-lightbox-close" aria-label="关闭" disabled={saving} onClick={onClose}>
          <X size={18} />
        </button>
      </header>

      <div className="rs-crop-body">
        <section className="rs-crop-editor-col" aria-label="单部件像素裁剪画布">
          <div className="rs-crop-toolbar">
            <div className="rs-segment" role="group" aria-label="裁剪工具">
              <button type="button" aria-pressed={tool === 'erase-rect'} data-reskin-crop-tool="erase-rect" onClick={() => setTool('erase-rect')}>
                <Square size={13} />框选擦除
              </button>
              <button type="button" aria-pressed={tool === 'keep-rect'} data-reskin-crop-tool="keep-rect" onClick={() => setTool('keep-rect')}>
                <Crop size={13} />框选保留
              </button>
              <button type="button" aria-pressed={tool === 'erase-brush'} data-reskin-crop-tool="erase-brush" onClick={() => setTool('erase-brush')}>
                <Eraser size={13} />橡皮擦
              </button>
              <button type="button" aria-pressed={tool === 'restore-brush'} data-reskin-crop-tool="restore-brush" onClick={() => setTool('restore-brush')}>
                <Paintbrush size={13} />还原画笔
              </button>
            </div>

            {(tool === 'erase-brush' || tool === 'restore-brush') && (
              <label className="rs-crop-brush-control">
                <span>画笔</span>
                <input
                  type="range"
                  min={6}
                  max={64}
                  step={2}
                  value={brushSize}
                  aria-label="画笔大小"
                  onChange={(event) => setBrushSize(Number(event.target.value))}
                />
                <output>{brushSize}px</output>
              </label>
            )}

            <div className="rs-spacer" />

            <button
              type="button"
              className="rs-quiet rs-paste-mini"
              aria-pressed={showTemplateOverlay}
              disabled={!hasTemplateThumb}
              title="半透明叠显原模板部件轮廓作为对齐参考"
              onClick={() => setShowTemplateOverlay((v) => !v)}
            >
              {showTemplateOverlay ? <Eye size={13} /> : <EyeOff size={13} />}叠显原模板轮廓
            </button>
            <button type="button" className="rs-quiet rs-paste-mini" disabled={undoCount === 0 || saving} title="撤销 (Ctrl+Z)" onClick={handleUndo}>
              <Undo2 size={13} />撤销
            </button>
            <button type="button" className="rs-quiet rs-paste-mini" disabled={redoCount === 0 || saving} title="重做 (Ctrl+Y)" onClick={handleRedo}>
              <Redo2 size={13} />重做
            </button>
          </div>

          <p className="rs-crop-hint">{toolHint}</p>

          <div ref={stageRef} className="rs-crop-stage">
            {loading ? (
              <div className="rs-paste-empty"><LoaderCircle size={20} className="rs-spin" /><span>正在载入部件像素…</span></div>
            ) : loadError ? (
              <p className="rs-notice">{loadError}</p>
            ) : (
              <canvas
                ref={editCanvasRef}
                className="rs-crop-canvas"
                data-tool={tool}
                onPointerDown={onCanvasPointerDown}
                onPointerMove={onCanvasPointerMove}
                onPointerUp={finishPointerOperation}
                onPointerCancel={finishPointerOperation}
                onPointerLeave={() => {
                  hoverPtRef.current = null;
                  if (tool === 'erase-brush' || tool === 'restore-brush') redrawEditorCanvas();
                }}
              />
            )}
          </div>
        </section>

        <aside className="rs-crop-preview-col" aria-label="纯轮廓发送效果实时预览">
          <div className="rs-crop-preview-card is-send">
            <div className="rs-section-head">
              <strong>发送给 AI 的纯轮廓效果（图 ③）</strong>
              <span className="rs-sheet-send-badge">实时同步</span>
            </div>
            <div className="rs-crop-preview-box">
              <canvas ref={silhouetteCanvasRef} className="rs-crop-preview-canvas" />
            </div>
            <small>保存后会同步更新部件版图 ② 与图 ③ 轮廓，其余部件与上方标签均不变。</small>
          </div>

          {hasTemplateThumb && (
            <div className="rs-crop-preview-card">
              <div className="rs-section-head">
                <strong>原模板部件参考（图 ①）</strong>
                <small>{slot.width}×{slot.height}</small>
              </div>
              <div className="rs-crop-preview-box is-checker is-compact">
                <canvas ref={templateThumbCanvasRef} className="rs-crop-preview-canvas" />
              </div>
            </div>
          )}

          <div className="rs-crop-status-box">
            <span>当前有效像素：<strong>{opaqueCount}</strong> px</span>
            {opaqueCount < MIN_OPAQUE_PIXELS && (
              <p className="rs-paste-feedback is-error" role="status">
                剩余有效像素少于 {MIN_OPAQUE_PIXELS} 个，无法保存。请点「撤销」或切换「还原画笔」。
              </p>
            )}
            {actionError && (
              <p className="rs-paste-feedback is-error" role="status">{actionError}</p>
            )}
          </div>
        </aside>
      </div>

      <footer className="rs-crop-foot">
        <div className="rs-crop-foot-left">
          {hasOverride ? (
            <button
              type="button"
              className="rs-quiet"
              data-reskin-crop-reset
              disabled={saving || busy || loading}
              onClick={() => void handleResetOverride()}
            >
              <RotateCcw size={14} />清除已保存裁剪并恢复自动拆解
            </button>
          ) : (
            <button
              type="button"
              className="rs-quiet"
              disabled={saving || loading || undoCount === 0}
              onClick={handleRestoreToBaselineLocal}
            >
              <RotateCcw size={14} />恢复自动拆解
            </button>
          )}
        </div>
        <div className="rs-paste-foot-actions">
          <button type="button" className="rs-quiet" disabled={saving} onClick={onClose}>取消</button>
          <button
            type="button"
            className="rs-send"
            data-reskin-crop-save
            disabled={!canSave}
            onClick={() => void handleSave()}
          >
            {saving ? <><LoaderCircle size={15} className="rs-spin" />正在保存…</> : <><Check size={15} />保存并更新此部件（0 费用）</>}
          </button>
        </div>
      </footer>
    </dialog>
  );
}
