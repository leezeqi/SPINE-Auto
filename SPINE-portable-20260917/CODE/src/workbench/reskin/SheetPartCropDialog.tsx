import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Brush, Check, Crop, Eraser, Eye, EyeOff, LoaderCircle, Maximize2, Paintbrush, Pentagon, Redo2, RotateCcw, Scissors, Square, Undo2, X,
} from 'lucide-react';
import { encodeBrowserRgbaPng } from '../../modules/image-processing/browserPngCodec';
import type { RgbaImage } from '../../modules/reskin/core/contracts.ts';
import { renderPureSilhouettePart } from '../../modules/reskin/core/freePart.ts';
import { chineseSlotLabelOf, resolveSlotLabelInput, SLOT_LABEL_PRESETS } from '../../modules/reskin/core/slotLabels.ts';
import { loadReskinSheetPartBaseline, loadReskinSheetPartOverride } from '../../modules/reskin/runner';

type CropTool = 'erase-rect' | 'keep-rect' | 'erase-brush' | 'restore-brush' | 'expand-brush' | 'expand-poly';

type EditorSnapshot = {
  width: number;
  height: number;
  rgba: Uint8Array;
  baselineRgba: Uint8Array;
  templateCanvas: HTMLCanvasElement | null;
  sessionPadX: number;
  sessionPadY: number;
};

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
  hasBoxExpansion?: boolean;
  isCustomLabel?: boolean;
  defaultLabel?: string;
  busy: boolean;
  onSave: (
    regionName: string,
    editedBlob: Blob,
    baselineBlob: Blob | null,
    boxDelta?: { deltaPadX: number; deltaPadY: number } | null,
  ) => Promise<void>;
  onReset: (regionName: string) => Promise<void>;
  onChangeSlotLabel?: (regionName: string, nextLabel: string | null) => Promise<void>;
  onClose: () => void;
};

const MAX_UNDO_STEPS = 20;
const MIN_OPAQUE_PIXELS = 16;
const MAX_SINGLE_SLOT_SIDE = 960;
const POLY_SNAP_CSS_PX = 12;
const EXTEND_FILL_R = 34;
const EXTEND_FILL_G = 197;
const EXTEND_FILL_B = 94;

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

function rgbaToSizedOffscreenCanvas(image: RgbaImage, targetW: number, targetH: number): HTMLCanvasElement {
  const raw = rgbaToOffscreenCanvas(image);
  if (image.width === targetW && image.height === targetH) return raw;
  const scaled = document.createElement('canvas');
  scaled.width = targetW;
  scaled.height = targetH;
  const ctx = scaled.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(raw, 0, 0, targetW, targetH);
  }
  return scaled;
}

function cloneCanvas(src: HTMLCanvasElement | null): HTMLCanvasElement | null {
  if (!src) return null;
  const copy = document.createElement('canvas');
  copy.width = src.width;
  copy.height = src.height;
  const ctx = copy.getContext('2d');
  if (ctx) ctx.drawImage(src, 0, 0);
  return copy;
}

function centerPadRgba(
  src: RgbaImage,
  targetW: number,
  targetH: number,
  offsetX = Math.round((targetW - src.width) / 2),
  offsetY = Math.round((targetH - src.height) / 2),
): RgbaImage {
  if (src.width === targetW && src.height === targetH && offsetX === 0 && offsetY === 0) {
    return { width: src.width, height: src.height, rgba: new Uint8Array(src.rgba) };
  }
  const dst = new Uint8Array(targetW * targetH * 4);
  for (let y = 0; y < src.height; y += 1) {
    const dy = y + offsetY;
    if (dy < 0 || dy >= targetH) continue;
    for (let x = 0; x < src.width; x += 1) {
      const dx = x + offsetX;
      if (dx < 0 || dx >= targetW) continue;
      const sp = (y * src.width + x) * 4;
      const dp = (dy * targetW + dx) * 4;
      dst[dp] = src.rgba[sp];
      dst[dp + 1] = src.rgba[sp + 1];
      dst[dp + 2] = src.rgba[sp + 2];
      dst[dp + 3] = src.rgba[sp + 3];
    }
  }
  return { width: targetW, height: targetH, rgba: dst };
}

function centerPadCanvas(
  src: HTMLCanvasElement | null,
  targetW: number,
  targetH: number,
  offsetX?: number,
  offsetY?: number,
): HTMLCanvasElement | null {
  if (!src) return null;
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const dx = offsetX ?? Math.round((targetW - src.width) / 2);
    const dy = offsetY ?? Math.round((targetH - src.height) / 2);
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(src, dx, dy);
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

async function decodeBlobIntrinsicToRgba(blob: Blob): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob);
  try {
    const width = Math.max(1, bmp.width);
    const height = Math.max(1, bmp.height);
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

async function decodeBaselineBlobToRgba(blob: Blob, currentW: number, currentH: number): Promise<RgbaImage> {
  const bmp = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = currentW;
    canvas.height = currentH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('CANVAS_UNAVAILABLE');
    ctx.clearRect(0, 0, currentW, currentH);
    if (bmp.width < currentW || bmp.height < currentH) {
      const dx = Math.round((currentW - bmp.width) / 2);
      const dy = Math.round((currentH - bmp.height) / 2);
      ctx.drawImage(bmp, dx, dy);
    } else {
      ctx.drawImage(bmp, 0, 0, currentW, currentH);
    }
    const data = ctx.getImageData(0, 0, currentW, currentH).data;
    return { width: currentW, height: currentH, rgba: new Uint8Array(data) };
  } finally {
    bmp.close();
  }
}

function pointInPolygonEvenOdd(
  px: number,
  py: number,
  pts: ReadonlyArray<{ x: number; y: number }>,
): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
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
  hasBoxExpansion = false,
  isCustomLabel = false,
  defaultLabel = '',
  busy,
  onSave,
  onReset,
  onChangeSlotLabel,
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
  const initialSnapshotRef = useRef<EditorSnapshot | null>(null);
  const undoStackRef = useRef<EditorSnapshot[]>([]);
  const redoStackRef = useRef<EditorSnapshot[]>([]);
  const sessionPadRef = useRef<{ deltaPadX: number; deltaPadY: number }>({ deltaPadX: 0, deltaPadY: 0 });
  const polyPointsRef = useRef<Array<{ x: number; y: number }>>([]);

  const strokeBeforeRef = useRef<EditorSnapshot | null>(null);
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
  const [polyPoints, setPolyPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [workingSize, setWorkingSize] = useState<{ width: number; height: number }>({
    width: slot.width,
    height: slot.height,
  });
  const [sessionPad, setSessionPad] = useState<{ deltaPadX: number; deltaPadY: number }>({
    deltaPadX: 0,
    deltaPadY: 0,
  });
  const [showTemplateOverlay, setShowTemplateOverlay] = useState<boolean>(true);
  const [hasTemplateThumb, setHasTemplateThumb] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string>('');
  const [infoNotice, setInfoNotice] = useState<string>('');
  const [rev, setRev] = useState<number>(0);
  const [undoCount, setUndoCount] = useState<number>(0);
  const [redoCount, setRedoCount] = useState<number>(0);
  const [opaqueCount, setOpaqueCount] = useState<number>(0);
  const [labelInput, setLabelInput] = useState<string>(label);
  const [savingLabel, setSavingLabel] = useState<boolean>(false);

  const updatePolyPoints = useCallback((next: Array<{ x: number; y: number }>) => {
    polyPointsRef.current = next;
    setPolyPoints(next);
  }, []);

  const switchTool = useCallback((nextTool: CropTool) => {
    setTool(nextTool);
    if (nextTool !== 'expand-poly' && polyPointsRef.current.length > 0) {
      polyPointsRef.current = [];
      setPolyPoints([]);
    }
    setInfoNotice('');
  }, []);

  useEffect(() => {
    setLabelInput(label);
  }, [regionName, label]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Load saved override (when hasOverride is true) or slot pixels from Panel ② / Panel ①,
  // center-padded baseline cutout, and Panel ① reference overlay.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setActionError('');
    setInfoNotice('');
    undoStackRef.current = [];
    redoStackRef.current = [];
    initialSnapshotRef.current = null;
    sessionPadRef.current = { deltaPadX: 0, deltaPadY: 0 };
    setSessionPad({ deltaPadX: 0, deltaPadY: 0 });
    setWorkingSize({ width: slot.width, height: slot.height });
    polyPointsRef.current = [];
    setPolyPoints([]);
    setUndoCount(0);
    setRedoCount(0);

    (async () => {
      try {
        const primaryBlob = poseSheetBlob ?? templateSheetBlob;
        const overrideBlob = hasOverride
          ? await loadReskinSheetPartOverride(runId, regionName).catch(() => null)
          : null;
        if (cancelled) return;

        if (!overrideBlob && !primaryBlob) {
          throw new Error('未读取到部件图像数据，无法打开单部件裁剪。');
        }

        let currentRgba: RgbaImage | null = null;
        if (overrideBlob) {
          currentRgba = await decodeBlobIntrinsicToRgba(overrideBlob).catch(() => null);
        }
        if (!currentRgba) {
          if (!primaryBlob) throw new Error('未读取到部件图像数据，无法打开单部件裁剪。');
          currentRgba = await cropSlotBlobToRgba(primaryBlob, slot);
        }
        if (cancelled) return;

        const [rawTemplateRgba, baselineBlob] = await Promise.all([
          templateSheetBlob ? cropSlotBlobToRgba(templateSheetBlob, slot).catch(() => null) : Promise.resolve(null),
          loadReskinSheetPartBaseline(runId, regionName).catch(() => null),
        ]);
        if (cancelled) return;

        const currentW = currentRgba.width;
        const currentH = currentRgba.height;
        const baselineRgba = baselineBlob
          ? await decodeBaselineBlobToRgba(baselineBlob, currentW, currentH).catch(() => ({
            width: currentW,
            height: currentH,
            rgba: new Uint8Array(currentRgba.rgba),
          }))
          : { width: currentW, height: currentH, rgba: new Uint8Array(currentRgba.rgba) };
        if (cancelled) return;

        const tplCanvas = rawTemplateRgba
          ? rgbaToSizedOffscreenCanvas(rawTemplateRgba, currentW, currentH)
          : null;

        workingRgbaRef.current = {
          width: currentW,
          height: currentH,
          rgba: new Uint8Array(currentRgba.rgba),
        };
        baselineRgbaRef.current = baselineRgba;
        templateCanvasRef.current = tplCanvas;
        initialSnapshotRef.current = {
          width: currentW,
          height: currentH,
          rgba: new Uint8Array(baselineRgba.rgba),
          baselineRgba: new Uint8Array(baselineRgba.rgba),
          templateCanvas: cloneCanvas(tplCanvas),
          sessionPadX: 0,
          sessionPadY: 0,
        };
        setWorkingSize({ width: currentW, height: currentH });
        setHasTemplateThumb(Boolean(tplCanvas));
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
  }, [runId, regionName, slot.x, slot.y, slot.width, slot.height, poseSheetBlob, templateSheetBlob, hasOverride]);

  // Draw small Panel ① template reference thumbnail cleanly whenever loaded or expanded.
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

    // Active in-progress polygon overlay.
    const pts = polyPointsRef.current;
    const hover = hoverPtRef.current;
    if (tool === 'expand-poly' && pts.length > 0) {
      const canSnapClose = Boolean(
        pts.length >= 3
        && hover
        && Math.hypot((hover.x - pts[0].x) * viewScale, (hover.y - pts[0].y) * viewScale) <= POLY_SNAP_CSS_PX,
      );

      ctx.save();
      if (pts.length >= 3 || (pts.length === 2 && hover)) {
        ctx.beginPath();
        ctx.moveTo(originX + pts[0].x * viewScale, originY + pts[0].y * viewScale);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(originX + pts[i].x * viewScale, originY + pts[i].y * viewScale);
        }
        if (hover && !canSnapClose) {
          ctx.lineTo(originX + hover.x * viewScale, originY + hover.y * viewScale);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(34, 197, 94, 0.16)';
        ctx.fill();
      }

      if (pts.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(originX + pts[0].x * viewScale, originY + pts[0].y * viewScale);
        for (let i = 1; i < pts.length; i += 1) {
          ctx.lineTo(originX + pts[i].x * viewScale, originY + pts[i].y * viewScale);
        }
        ctx.strokeStyle = '#16a34a';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      if (hover) {
        const last = pts[pts.length - 1];
        const target = canSnapClose ? pts[0] : hover;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(originX + last.x * viewScale, originY + last.y * viewScale);
        ctx.lineTo(originX + target.x * viewScale, originY + target.y * viewScale);
        ctx.strokeStyle = '#16a34a';
        ctx.lineWidth = 1.75;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.restore();
      }

      if (canSnapClose) {
        const sx0 = originX + pts[0].x * viewScale;
        const sy0 = originY + pts[0].y * viewScale;
        ctx.beginPath();
        ctx.arc(sx0, sy0, 9, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 197, 94, 0.28)';
        ctx.strokeStyle = '#15803d';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
      }

      for (let i = 0; i < pts.length; i += 1) {
        const vx = originX + pts[i].x * viewScale;
        const vy = originY + pts[i].y * viewScale;
        ctx.beginPath();
        ctx.arc(vx, vy, i === 0 ? 4.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 && canSnapClose ? '#22c55e' : '#ffffff';
        ctx.strokeStyle = '#16a34a';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Active circular brush cursor ring overlay.
    if (hover && (tool === 'erase-brush' || tool === 'restore-brush' || tool === 'expand-brush')) {
      const cx = originX + hover.x * viewScale;
      const cy = originY + hover.y * viewScale;
      const r = Math.max(2, (brushSize / 2) * viewScale);
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = tool === 'expand-brush'
        ? 'rgba(22, 163, 74, 0.18)'
        : tool === 'restore-brush'
          ? 'rgba(37, 99, 235, 0.14)'
          : 'rgba(220, 38, 38, 0.14)';
      ctx.strokeStyle = tool === 'expand-brush'
        ? '#16a34a'
        : tool === 'restore-brush'
          ? '#2563eb'
          : '#dc2626';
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
  }, [rev, polyPoints, showTemplateOverlay, tool, brushSize, loading, loadError, redrawEditorCanvas, redrawSilhouettePreview]);

  const captureCurrentSnapshot = useCallback((): EditorSnapshot | null => {
    const working = workingRgbaRef.current;
    const baseline = baselineRgbaRef.current;
    if (!working || !baseline) return null;
    return {
      width: working.width,
      height: working.height,
      rgba: new Uint8Array(working.rgba),
      baselineRgba: new Uint8Array(baseline.rgba),
      templateCanvas: cloneCanvas(templateCanvasRef.current),
      sessionPadX: sessionPadRef.current.deltaPadX,
      sessionPadY: sessionPadRef.current.deltaPadY,
    };
  }, []);

  const pushSnapshot = useCallback((snapshot: EditorSnapshot) => {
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
    setInfoNotice('');
    setRev((r) => r + 1);
  }, []);

  const applySnapshot = useCallback((snap: EditorSnapshot) => {
    workingRgbaRef.current = {
      width: snap.width,
      height: snap.height,
      rgba: new Uint8Array(snap.rgba),
    };
    baselineRgbaRef.current = {
      width: snap.width,
      height: snap.height,
      rgba: new Uint8Array(snap.baselineRgba),
    };
    templateCanvasRef.current = cloneCanvas(snap.templateCanvas);
    setHasTemplateThumb(Boolean(snap.templateCanvas));
    workingScratchCanvasRef.current = null;
    sessionPadRef.current = { deltaPadX: snap.sessionPadX, deltaPadY: snap.sessionPadY };
    setSessionPad({ deltaPadX: snap.sessionPadX, deltaPadY: snap.sessionPadY });
    setWorkingSize({ width: snap.width, height: snap.height });
    updatePolyPoints([]);
    commitWorkingMutation();
  }, [commitWorkingMutation, updatePolyPoints]);

  const handleUndo = useCallback(() => {
    const current = captureCurrentSnapshot();
    if (!current || !undoStackRef.current.length || saving) return;
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current, current].slice(-MAX_UNDO_STEPS);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    applySnapshot(prev);
  }, [applySnapshot, captureCurrentSnapshot, saving]);

  const handleRedo = useCallback(() => {
    const current = captureCurrentSnapshot();
    if (!current || !redoStackRef.current.length || saving) return;
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current, current].slice(-MAX_UNDO_STEPS);
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
    applySnapshot(next);
  }, [applySnapshot, captureCurrentSnapshot, saving]);

  const commitPolygonFill = useCallback(() => {
    const working = workingRgbaRef.current;
    const pts = polyPointsRef.current;
    if (!working || saving || pts.length < 3) return;
    const snapshot = captureCurrentSnapshot();
    if (!snapshot) return;

    let minX = working.width;
    let minY = working.height;
    let maxX = 0;
    let maxY = 0;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const x0 = Math.max(0, Math.floor(minX));
    const x1 = Math.min(working.width - 1, Math.ceil(maxX));
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(working.height - 1, Math.ceil(maxY));

    let modified = false;
    for (let y = y0; y <= y1; y += 1) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x += 1) {
        const px = x + 0.5;
        if (!pointInPolygonEvenOdd(px, py, pts)) continue;
        const idx = (y * working.width + x) * 4;
        if (working.rgba[idx + 3] < 220) {
          working.rgba[idx] = EXTEND_FILL_R;
          working.rgba[idx + 1] = EXTEND_FILL_G;
          working.rgba[idx + 2] = EXTEND_FILL_B;
          working.rgba[idx + 3] = 255;
          modified = true;
        }
      }
    }

    updatePolyPoints([]);
    if (modified) {
      pushSnapshot(snapshot);
      commitWorkingMutation();
    } else {
      setInfoNotice('所绘多边形区域内已有不透明像素，未新增扩展像素。');
      redrawEditorCanvas();
    }
  }, [captureCurrentSnapshot, commitWorkingMutation, pushSnapshot, redrawEditorCanvas, saving, updatePolyPoints]);

  const handleExpandCanvas = useCallback((pct: 0.25 | 0.5) => {
    const working = workingRgbaRef.current;
    const baseline = baselineRgbaRef.current;
    if (!working || !baseline || loading || Boolean(loadError) || saving || busy) return;

    const curW = working.width;
    const curH = working.height;
    const addPadX = Math.max(0, Math.min(Math.floor((MAX_SINGLE_SLOT_SIDE - curW) / 2), Math.max(8, Math.round((curW * pct) / 2))));
    const addPadY = Math.max(0, Math.min(Math.floor((MAX_SINGLE_SLOT_SIDE - curH) / 2), Math.max(8, Math.round((curH * pct) / 2))));

    if (addPadX <= 0 && addPadY <= 0) {
      setInfoNotice(`当前部件槽位画布已达最大尺寸上限（${MAX_SINGLE_SLOT_SIDE}px），无法继续扩框。`);
      return;
    }

    const snapshot = captureCurrentSnapshot();
    if (!snapshot) return;
    pushSnapshot(snapshot);

    const nextW = curW + 2 * addPadX;
    const nextH = curH + 2 * addPadY;
    workingRgbaRef.current = centerPadRgba(working, nextW, nextH, addPadX, addPadY);
    baselineRgbaRef.current = centerPadRgba(baseline, nextW, nextH, addPadX, addPadY);
    templateCanvasRef.current = centerPadCanvas(templateCanvasRef.current, nextW, nextH, addPadX, addPadY);
    workingScratchCanvasRef.current = null;

    if (polyPointsRef.current.length > 0) {
      updatePolyPoints(polyPointsRef.current.map((pt) => ({ x: pt.x + addPadX, y: pt.y + addPadY })));
    }

    const nextPad = {
      deltaPadX: sessionPadRef.current.deltaPadX + addPadX,
      deltaPadY: sessionPadRef.current.deltaPadY + addPadY,
    };
    sessionPadRef.current = nextPad;
    setSessionPad(nextPad);
    setWorkingSize({ width: nextW, height: nextH });
    commitWorkingMutation();
  }, [busy, captureCurrentSnapshot, commitWorkingMutation, loadError, loading, pushSnapshot, saving, updatePolyPoints]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
        return;
      }
      if (tool === 'expand-poly') {
        const tag = (event.target as HTMLElement | null)?.tagName;
        const isFormField = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
        if (event.key === 'Escape' && polyPointsRef.current.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          updatePolyPoints([]);
        } else if (event.key === 'Enter' && !isFormField && polyPointsRef.current.length >= 3) {
          event.preventDefault();
          commitPolygonFill();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleUndo, handleRedo, tool, updatePolyPoints, commitPolygonFill]);

  function canvasPixelCoords(event: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = event.currentTarget.getBoundingClientRect();
    const { originX, originY, viewScale } = viewMetricsRef.current;
    const working = workingRgbaRef.current;
    const maxW = working ? working.width : slot.width;
    const maxH = working ? working.height : slot.height;
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    const x = Math.max(0, Math.min(maxW, (sx - originX) / Math.max(1e-4, viewScale)));
    const y = Math.max(0, Math.min(maxH, (sy - originY) / Math.max(1e-4, viewScale)));
    return { x, y };
  }

  function applyBrushCircle(
    cx: number,
    cy: number,
    mode: 'erase-brush' | 'restore-brush' | 'expand-brush',
  ): boolean {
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
        } else if (mode === 'expand-brush') {
          if (working.rgba[p + 3] < 220) {
            working.rgba[p] = EXTEND_FILL_R;
            working.rgba[p + 1] = EXTEND_FILL_G;
            working.rgba[p + 2] = EXTEND_FILL_B;
            working.rgba[p + 3] = 255;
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
    mode: 'erase-brush' | 'restore-brush' | 'expand-brush',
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

    if (tool === 'expand-poly') {
      const pts = polyPointsRef.current;
      const { viewScale } = viewMetricsRef.current;
      if (pts.length >= 3) {
        const distToFirstCss = Math.hypot((pt.x - pts[0].x) * viewScale, (pt.y - pts[0].y) * viewScale);
        if (distToFirstCss <= POLY_SNAP_CSS_PX) {
          commitPolygonFill();
          return;
        }
      }
      const lastPt = pts.length > 0 ? pts[pts.length - 1] : null;
      const distToLastCss = lastPt
        ? Math.hypot((pt.x - lastPt.x) * viewScale, (pt.y - lastPt.y) * viewScale)
        : Infinity;
      if (distToLastCss >= 2) {
        updatePolyPoints([...pts, pt]);
      }
      return;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    if (tool === 'erase-rect' || tool === 'keep-rect') {
      rectStartRef.current = pt;
      dragRectRef.current = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
      redrawEditorCanvas();
      return;
    }
    strokeBeforeRef.current = captureCurrentSnapshot();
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
    if (lastBrushPtRef.current && (tool === 'erase-brush' || tool === 'restore-brush' || tool === 'expand-brush')) {
      applyBrushStrokeSegment(lastBrushPtRef.current, pt, tool);
      lastBrushPtRef.current = pt;
      return;
    }
    if (
      tool === 'erase-brush'
      || tool === 'restore-brush'
      || tool === 'expand-brush'
      || (tool === 'expand-poly' && polyPointsRef.current.length > 0)
    ) {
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
      const maxW = working ? working.width : slot.width;
      const maxH = working ? working.height : slot.height;
      const x0 = Math.max(0, Math.floor(Math.min(rectStartRef.current.x, pt.x)));
      const x1 = Math.min(maxW, Math.ceil(Math.max(rectStartRef.current.x, pt.x)));
      const y0 = Math.max(0, Math.floor(Math.min(rectStartRef.current.y, pt.y)));
      const y1 = Math.min(maxH, Math.ceil(Math.max(rectStartRef.current.y, pt.y)));
      rectStartRef.current = null;
      dragRectRef.current = null;
      if (working && x1 - x0 >= 2 && y1 - y0 >= 2) {
        const snapshot = captureCurrentSnapshot();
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
        if (modified && snapshot) {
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
    const current = captureCurrentSnapshot();
    const initial = initialSnapshotRef.current;
    if (!current || !initial || saving) return;
    pushSnapshot(current);
    applySnapshot(initial);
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
      const pad = sessionPadRef.current;
      const boxDelta = pad.deltaPadX > 0 || pad.deltaPadY > 0
        ? { deltaPadX: pad.deltaPadX, deltaPadY: pad.deltaPadY }
        : null;
      await onSave(regionName, editedBlob, baselineBlob, boxDelta);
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
  const isExpanded = Boolean(hasBoxExpansion) || sessionPad.deltaPadX > 0 || sessionPad.deltaPadY > 0;
  const toolHint = tool === 'erase-rect'
    ? '在图上拖出矩形框，松手即直接擦除框内多余部位（如衣袖下方多出的下摆）'
    : tool === 'keep-rect'
      ? '在图上框住要保留的主体部位，松手即清除框外所有杂物'
      : tool === 'erase-brush'
        ? '按住左键涂抹即可精细擦除多余像素'
        : tool === 'restore-brush'
          ? '按住左键涂抹可恢复初始拆解时的原像素'
          : tool === 'expand-brush'
            ? '按住左键在透明区涂抹即可向外扩充轮廓范围（若触碰画布边缘，先点上方「四周扩框 +25% / +50%」）'
            : '依次左键点击勾勒多边形扩展区域；点击起点圆点、双击、按 Enter 或点「闭合填充」即可填满轮廓（右键 / Esc 清除顶点）';

  return (
    <dialog
      ref={dialogRef}
      className="rs-lightbox rs-crop-dialog"
      data-reskin-crop-dialog
      aria-label={`单部件裁剪微调：${zhLabel}`}
      onCancel={(event) => {
        if (saving) {
          event.preventDefault();
        } else if (tool === 'expand-poly' && polyPointsRef.current.length > 0) {
          event.preventDefault();
          updatePolyPoints([]);
        } else {
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !saving) onClose();
      }}
    >
      <header className="rs-lightbox-head rs-paste-head">
        <div className="rs-paste-head-title">
          <Scissors size={17} aria-hidden="true" />
          <strong>单部件裁剪与部位校准 · {zhLabel}</strong>
          <small>
            提示词部位：<b>{label}</b> · 原部件名：<code>{regionName}</code> · {workingSize.width}×{workingSize.height} px
            {isExpanded && <em className="rs-crop-expanded-tag">(已扩框)</em>}
          </small>
        </div>
        <button type="button" className="rs-lightbox-close" aria-label="关闭" disabled={saving || savingLabel} onClick={onClose}>
          <X size={18} />
        </button>
      </header>

      {onChangeSlotLabel && (
        <div className="rs-crop-label-bar" data-reskin-crop-label-bar>
          <span>提示词部位名：</span>
          <select
            className="rs-slot-label-select"
            aria-label="选择该槽位的提示词部位名称"
            disabled={saving || savingLabel || busy}
            value={(SLOT_LABEL_PRESETS as readonly string[]).includes(resolveSlotLabelInput(labelInput)) ? resolveSlotLabelInput(labelInput) : ''}
            onChange={(event) => {
              const val = event.target.value;
              if (!val) return;
              setLabelInput(val);
              setSavingLabel(true);
              setActionError('');
              void onChangeSlotLabel(regionName, defaultLabel && val === defaultLabel ? null : val)
                .then(() => onClose())
                .catch((err) => setActionError(err instanceof Error ? err.message : '更新部位名失败'))
                .finally(() => setSavingLabel(false));
            }}
          >
            <option value="">常用部位速选…</option>
            {SLOT_LABEL_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {chineseSlotLabelOf(preset)} · {preset}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="rs-slot-label-input"
            aria-label="自定义该槽位提示词部位名"
            placeholder="输入中文或英文，如：披风 / CAPE"
            maxLength={20}
            disabled={saving || savingLabel || busy}
            value={labelInput}
            onChange={(event) => setLabelInput(event.target.value)}
          />
          <button
            type="button"
            className="rs-quiet rs-slot-label-apply"
            disabled={saving || savingLabel || busy || !resolveSlotLabelInput(labelInput) || resolveSlotLabelInput(labelInput) === label}
            onClick={() => {
              const nextClean = resolveSlotLabelInput(labelInput);
              if (!nextClean) return;
              setSavingLabel(true);
              setActionError('');
              void onChangeSlotLabel(regionName, defaultLabel && nextClean === defaultLabel ? null : nextClean)
                .then(() => onClose())
                .catch((err) => setActionError(err instanceof Error ? err.message : '更新部位名失败'))
                .finally(() => setSavingLabel(false));
            }}
          >
            <Check size={12} />{savingLabel ? '更新中…' : '改部位名'}
          </button>
          {isCustomLabel && (
            <button
              type="button"
              className="rs-quiet"
              disabled={saving || savingLabel || busy}
              onClick={() => {
                setSavingLabel(true);
                setActionError('');
                void onChangeSlotLabel(regionName, null)
                  .then(() => onClose())
                  .catch((err) => setActionError(err instanceof Error ? err.message : '恢复默认部位名失败'))
                  .finally(() => setSavingLabel(false));
              }}
            >
              恢复默认{defaultLabel ? `（${chineseSlotLabelOf(defaultLabel)}）` : ''}
            </button>
          )}
        </div>
      )}

      <div className="rs-crop-body">
        <section className="rs-crop-editor-col" aria-label="单部件像素裁剪画布">
          <div className="rs-crop-toolbar">
            <div className="rs-segment" role="group" aria-label="裁剪工具">
              <button type="button" aria-pressed={tool === 'erase-rect'} data-reskin-crop-tool="erase-rect" onClick={() => switchTool('erase-rect')}>
                <Square size={13} />框选擦除
              </button>
              <button type="button" aria-pressed={tool === 'keep-rect'} data-reskin-crop-tool="keep-rect" onClick={() => switchTool('keep-rect')}>
                <Crop size={13} />框选保留
              </button>
              <button type="button" aria-pressed={tool === 'erase-brush'} data-reskin-crop-tool="erase-brush" onClick={() => switchTool('erase-brush')}>
                <Eraser size={13} />橡皮擦
              </button>
              <button type="button" aria-pressed={tool === 'restore-brush'} data-reskin-crop-tool="restore-brush" onClick={() => switchTool('restore-brush')}>
                <Paintbrush size={13} />还原画笔
              </button>
              <button type="button" aria-pressed={tool === 'expand-brush'} data-reskin-crop-tool="expand-brush" onClick={() => switchTool('expand-brush')}>
                <Brush size={13} />涂鸦扩展
              </button>
              <button type="button" aria-pressed={tool === 'expand-poly'} data-reskin-crop-tool="expand-poly" onClick={() => switchTool('expand-poly')}>
                <Pentagon size={13} />多边形填充
              </button>
            </div>

            <div className="rs-crop-expand-group" role="group" aria-label="四周扩框">
              <span className="rs-crop-expand-label">
                <Maximize2 size={12} aria-hidden="true" />四周扩框
              </span>
              <button
                type="button"
                className="rs-quiet rs-paste-mini"
                data-reskin-crop-expand="25"
                disabled={loading || Boolean(loadError) || saving || busy}
                title="将当前部件槽位画布向四周对称扩大 25%（支持 Ctrl+Z 撤销）"
                onClick={() => handleExpandCanvas(0.25)}
              >
                +25%
              </button>
              <button
                type="button"
                className="rs-quiet rs-paste-mini"
                data-reskin-crop-expand="50"
                disabled={loading || Boolean(loadError) || saving || busy}
                title="将当前部件槽位画布向四周对称扩大 50%（支持 Ctrl+Z 撤销）"
                onClick={() => handleExpandCanvas(0.5)}
              >
                +50%
              </button>
            </div>

            {(tool === 'erase-brush' || tool === 'restore-brush' || tool === 'expand-brush') && (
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

            {tool === 'expand-poly' && polyPoints.length > 0 && (
              <div className="rs-crop-poly-actions" role="group" aria-label="多边形填充操作">
                <span className="rs-crop-poly-count">已选 {polyPoints.length} 点</span>
                {polyPoints.length >= 3 && (
                  <button
                    type="button"
                    className="rs-quiet rs-paste-mini is-emerald"
                    data-reskin-crop-poly-apply
                    disabled={saving}
                    onClick={commitPolygonFill}
                  >
                    <Check size={12} />闭合填充
                  </button>
                )}
                <button
                  type="button"
                  className="rs-quiet rs-paste-mini"
                  data-reskin-crop-poly-clear
                  disabled={saving}
                  onClick={() => updatePolyPoints([])}
                >
                  <X size={12} />清除顶点
                </button>
              </div>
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
                onDoubleClick={() => {
                  if (tool === 'expand-poly' && polyPointsRef.current.length >= 3) {
                    commitPolygonFill();
                  }
                }}
                onContextMenu={(event) => {
                  if (tool === 'expand-poly' && polyPointsRef.current.length > 0) {
                    event.preventDefault();
                    updatePolyPoints([]);
                  }
                }}
                onPointerLeave={() => {
                  hoverPtRef.current = null;
                  if (
                    tool === 'erase-brush'
                    || tool === 'restore-brush'
                    || tool === 'expand-brush'
                    || (tool === 'expand-poly' && polyPointsRef.current.length > 0)
                  ) {
                    redrawEditorCanvas();
                  }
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
                <small>{workingSize.width}×{workingSize.height}</small>
              </div>
              <div className="rs-crop-preview-box is-checker is-compact">
                <canvas ref={templateThumbCanvasRef} className="rs-crop-preview-canvas" />
              </div>
            </div>
          )}

          <div className="rs-crop-status-box">
            <span>当前有效像素：<strong>{opaqueCount}</strong> px</span>
            {infoNotice && (
              <p className="rs-paste-feedback is-info" role="status">{infoNotice}</p>
            )}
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
