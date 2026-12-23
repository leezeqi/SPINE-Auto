import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, Crop, Download, Eye, FlipHorizontal2, FlipVertical2, Layers, LoaderCircle,
  MousePointerClick, Package, RefreshCw, RotateCcw, RotateCw, Scissors, X,
} from 'lucide-react';
import type { PartPlacement, RgbaImage } from '../../modules/reskin/core/contracts.ts';
import {
  combineExplodedPieces, cropExplodedRect, initialPasteTransform, sliceExplodedPieces,
  type ExplodedPiece, type PasteTransform,
} from '../../modules/reskin/core/explodedSlice.ts';
import { extractExplodedSheet } from '../../modules/reskin/core/freePart.ts';
import { encodeBrowserRgbaPng } from '../../modules/image-processing/browserPngCodec';
import {
  buildExplodedPiecesZip, decodeExplodedSheet, getReskinPasteTarget,
  type ReskinExplodedView, type ReskinPartView, type ReskinPasteTargetInfo,
} from '../../modules/reskin/runner';

type Props = {
  runId: string;
  entry: ReskinExplodedView;
  parts: ReskinPartView[];
  thumbs: Record<string, string>;
  busy: boolean;
  onPaste: (input: { regionName: string; piece: RgbaImage; transform: PasteTransform; clipToTemplate: boolean }) => Promise<{ ok: true } | { ok: false; error: string }>;
  onClose: () => void;
};

type SelectedCutout = {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  image: RgbaImage;
};

type GhostMode = 'original' | 'current' | 'none';
type PickMode = 'auto' | 'rect';

function rgbaToCanvas(image: RgbaImage): HTMLCanvasElement {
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

function rgbaToThumbDataUrl(image: RgbaImage, maxSide = 88): string {
  const src = rgbaToCanvas(image);
  const scale = Math.min(1, maxSide / Math.max(1, image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const dst = document.createElement('canvas');
  dst.width = w;
  dst.height = h;
  const ctx = dst.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h);
  }
  return dst.toDataURL('image/png');
}

function downloadBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function normalizeDegrees(deg: number): number {
  let v = ((deg + 180) % 360 + 360) % 360 - 180;
  if (v === -180 && deg > 0) v = 180;
  return Math.round(v);
}

export function ExplodedPasteDialog({ runId, entry, parts, thumbs, busy, onPaste, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sheetSvgRef = useRef<SVGSVGElement>(null);
  const alignCanvasRef = useRef<HTMLCanvasElement>(null);
  const alignWrapRef = useRef<HTMLDivElement>(null);

  // Sheet decoding & automatic piece slicing
  const [sheet, setSheet] = useState<RgbaImage | null>(null);
  const [sheetUrl, setSheetUrl] = useState('');
  const [pieces, setPieces] = useState<ExplodedPiece[]>([]);
  const [pieceThumbs, setPieceThumbs] = useState<Record<number, string>>({});
  const [sliceLoading, setSliceLoading] = useState(true);
  const [sliceError, setSliceError] = useState('');

  // Left side: piece selection or manual rect crop
  const [pickMode, setPickMode] = useState<PickMode>('auto');
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [customRect, setCustomRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [dragRect, setDragRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  // Right side: target Spine slot & alignment transform
  const [regionName, setRegionName] = useState<string>(() => parts[0]?.regionName ?? '');
  const [target, setTarget] = useState<ReskinPasteTargetInfo | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [targetError, setTargetError] = useState('');
  const [ghostMode, setGhostMode] = useState<GhostMode>('original');
  const [seeThrough, setSeeThrough] = useState(false);
  const [keepFullShape, setKeepFullShape] = useState(true);

  // Transform state (relative to initial fit)
  const [baseScale, setBaseScale] = useState(1);
  const [scalePct, setScalePct] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [flipX, setFlipX] = useState(false);
  const [flipY, setFlipY] = useState(false);
  const [centerX, setCenterX] = useState(0);
  const [centerY, setCenterY] = useState(0);
  const [draggingAlign, setDraggingAlign] = useState(false);
  const dragStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number; viewScale: number } | null>(null);
  const viewScaleRef = useRef(1);

  // Paste action state
  const [pasting, setPasting] = useState(false);
  const [pastedRegions, setPastedRegions] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [targetReloadKey, setTargetReloadKey] = useState(0);

  // Open native modal dialog
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Keep regionName valid if parts list changes
  useEffect(() => {
    if (!parts.length) return;
    if (!parts.some((p) => p.regionName === regionName)) setRegionName(parts[0].regionName);
  }, [parts, regionName]);

  // Decode transparent exploded sheet and slice connected components
  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    setSliceLoading(true);
    setSliceError('');
    setSelectedIds([]);
    setCustomRect(null);
    void (async () => {
      try {
        const sourceBlob = entry.transparent ?? entry.raw;
        const decoded = await decodeExplodedSheet(sourceBlob);
        const transparentImg = entry.transparent ? decoded : extractExplodedSheet(decoded);
        const sliced = sliceExplodedPieces(transparentImg);
        if (cancelled) return;
        const displayBlob = entry.transparent ?? new Blob([encodeBrowserRgbaPng(transparentImg) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
        objectUrl = URL.createObjectURL(displayBlob);
        const nextThumbs: Record<number, string> = {};
        for (const piece of sliced) nextThumbs[piece.id] = rgbaToThumbDataUrl(piece.image);
        setSheet(transparentImg);
        setSheetUrl(objectUrl);
        setPieces(sliced);
        setPieceThumbs(nextThumbs);
        if (sliced.length > 0) setSelectedIds([sliced[0].id]);
      } catch {
        if (!cancelled) setSliceError('拆件图解析失败，请关闭后重试或重新生成拆件图。');
      } finally {
        if (!cancelled) setSliceLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [entry]);

  // Load target slot info whenever selected slot changes or after pasting
  useEffect(() => {
    if (!regionName) { setTarget(null); return; }
    let cancelled = false;
    setTargetLoading(true);
    setTargetError('');
    void getReskinPasteTarget(runId, regionName)
      .then((info) => {
        if (cancelled) return;
        setTarget(info);
        setKeepFullShape(info.canKeepSilhouette);
      })
      .catch(() => {
        if (!cancelled) setTargetError('无法读取该槽位信息，请换一个槽位或关闭重试。');
      })
      .finally(() => {
        if (!cancelled) setTargetLoading(false);
      });
    return () => { cancelled = true; };
  }, [runId, regionName, targetReloadKey]);

  // Compute active cutout (either selected auto-pieces or custom rect crop)
  const selectedCutout = useMemo<SelectedCutout | null>(() => {
    if (!sheet) return null;
    if (pickMode === 'rect') {
      if (!customRect) return null;
      const cropped = cropExplodedRect(sheet, customRect);
      if (!cropped) return null;
      return { label: `框选区域 (${cropped.width}×${cropped.height})`, ...cropped };
    }
    const chosen = pieces.filter((p) => selectedIds.includes(p.id));
    if (!chosen.length) return null;
    const combined = combineExplodedPieces(chosen);
    if (!combined) return null;
    const label = chosen.length === 1
      ? `散件 #${chosen[0].id}`
      : `合并 ${chosen.map((p) => `#${p.id}`).join(' + ')}`;
    return { label, ...combined };
  }, [sheet, pickMode, customRect, pieces, selectedIds]);

  // Pre-bake HTMLCanvasElement instances for smooth 60fps alignment preview
  const pieceCanvas = useMemo(() => (selectedCutout ? rgbaToCanvas(selectedCutout.image) : null), [selectedCutout]);
  const originalCanvas = useMemo(() => (target ? rgbaToCanvas(target.original) : null), [target]);
  const currentCanvas = useMemo(() => (target ? rgbaToCanvas(target.current) : null), [target]);

  // Reset alignment transform whenever the selected cutout or target slot identity changes
  const resetKey = selectedCutout && target
    ? `${target.regionName}:${selectedCutout.x},${selectedCutout.y},${selectedCutout.width},${selectedCutout.height}`
    : '';
  const resetAlignment = useCallback(() => {
    if (!selectedCutout || !target) return;
    const init = initialPasteTransform(selectedCutout.image, target.original);
    setBaseScale(init.baseScale);
    setScalePct(100);
    setRotation(0);
    setFlipX(false);
    setFlipY(false);
    setCenterX(init.transform.centerX);
    setCenterY(init.transform.centerY);
  }, [selectedCutout, target]);

  useEffect(() => {
    if (!resetKey) return;
    resetAlignment();
    setFeedback(null);
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const currentTransform = useMemo<PasteTransform>(() => ({
    centerX,
    centerY,
    scale: Math.max(1e-4, baseScale * (scalePct / 100)),
    rotation,
    flipX,
    flipY,
  }), [centerX, centerY, baseScale, scalePct, rotation, flipX, flipY]);

  // Render the alignment canvas (HiDPI, checkerboard, guide boxes, ghost, transformed piece)
  const renderAlignCanvas = useCallback(() => {
    const canvas = alignCanvasRef.current;
    const wrap = alignWrapRef.current;
    if (!canvas || !wrap || !target) return;

    const cssW = Math.max(260, Math.floor(wrap.clientWidth));
    const cssH = Math.max(240, Math.floor(wrap.clientHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixelW = Math.round(cssW * dpr);
    const pixelH = Math.round(cssH * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const box: PartPlacement = target.workspaceBox;
    const pad = 18;
    const viewScale = Math.min((cssW - pad * 2) / Math.max(1, box.width), (cssH - pad * 2) / Math.max(1, box.height));
    viewScaleRef.current = viewScale;

    const drawW = box.width * viewScale;
    const drawH = box.height * viewScale;
    const originX = (cssW - drawW) / 2;
    const originY = (cssH - drawH) / 2;

    const toScreenX = (tx: number) => originX + (tx - box.offsetX) * viewScale;
    const toScreenY = (ty: number) => originY + (ty - box.offsetY) * viewScale;

    // Workspace box fill + checkerboard
    const check = 10;
    ctx.save();
    ctx.beginPath();
    ctx.rect(originX, originY, drawW, drawH);
    ctx.clip();
    ctx.fillStyle = '#e8eaee';
    ctx.fillRect(originX, originY, drawW, drawH);
    ctx.fillStyle = '#ffffff';
    for (let y = 0; y < drawH; y += check) {
      for (let x = ((Math.floor(y / check) % 2) * check); x < drawW; x += check * 2) {
        ctx.fillRect(originX + x, originY + y, check, check);
      }
    }

    // Ghost reference (template original or current reskin part)
    if (ghostMode === 'original' && originalCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.48;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        originalCanvas,
        toScreenX(0),
        toScreenY(0),
        target.original.width * viewScale,
        target.original.height * viewScale,
      );
      ctx.restore();
    } else if (ghostMode === 'current' && currentCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.imageSmoothingEnabled = true;
      const cp = target.currentPlacement;
      ctx.drawImage(
        currentCanvas,
        toScreenX(cp.offsetX),
        toScreenY(cp.offsetY),
        cp.width * viewScale,
        cp.height * viewScale,
      );
      ctx.restore();
    }

    // Selected cutout piece with exact transform
    if (pieceCanvas && selectedCutout) {
      ctx.save();
      ctx.globalAlpha = draggingAlign || seeThrough ? 0.72 : 1;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const sx = toScreenX(currentTransform.centerX);
      const sy = toScreenY(currentTransform.centerY);
      ctx.translate(sx, sy);
      ctx.rotate((currentTransform.rotation * Math.PI) / 180);
      ctx.scale(
        (currentTransform.flipX ? -1 : 1) * currentTransform.scale * viewScale,
        (currentTransform.flipY ? -1 : 1) * currentTransform.scale * viewScale,
      );
      ctx.drawImage(pieceCanvas, -selectedCutout.width / 2, -selectedCutout.height / 2);
      ctx.restore();

      // Subtle dashed bounding box around piece & center crosshair while dragging
      if (draggingAlign) {
        ctx.save();
        const sx = toScreenX(currentTransform.centerX);
        const sy = toScreenY(currentTransform.centerY);
        ctx.translate(sx, sy);
        ctx.rotate((currentTransform.rotation * Math.PI) / 180);
        const pw = selectedCutout.width * currentTransform.scale * viewScale;
        const ph = selectedCutout.height * currentTransform.scale * viewScale;
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(-7, 0); ctx.lineTo(7, 0);
        ctx.moveTo(0, -7); ctx.lineTo(0, 7);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Template original frame guide
    const ox = toScreenX(0);
    const oy = toScreenY(0);
    const ow = target.original.width * viewScale;
    const oh = target.original.height * viewScale;
    ctx.strokeStyle = 'rgba(234, 88, 12, 0.85)';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(ox + 0.5, oy + 0.5, ow, oh);
    ctx.setLineDash([]);
    ctx.restore();

    // Workspace outer border
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(originX + 0.5, originY + 0.5, drawW, drawH);

    // Corner labels
    ctx.font = '11px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = 'rgba(194, 65, 12, 0.92)';
    ctx.fillText('模板原框', ox + 4, Math.max(originY + 13, oy - 4));
    if (target.canKeepSilhouette) {
      ctx.fillStyle = 'rgba(71, 85, 105, 0.85)';
      ctx.fillText(target.kind === 'head' ? '头部留白范围' : '可扩展范围', originX + 5, originY + 13);
    }

    ctx.restore();
  }, [target, ghostMode, originalCanvas, currentCanvas, pieceCanvas, selectedCutout, currentTransform, draggingAlign, seeThrough]);

  useEffect(() => {
    renderAlignCanvas();
  }, [renderAlignCanvas]);

  useEffect(() => {
    const wrap = alignWrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => renderAlignCanvas());
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [renderAlignCanvas]);

  // Non-passive wheel zoom on alignment canvas
  useEffect(() => {
    const canvas = alignCanvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      if (!selectedCutout || !target) return;
      event.preventDefault();
      const delta = event.deltaY < 0 ? 5 : -5;
      setScalePct((prev) => Math.min(260, Math.max(25, prev + delta)));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [selectedCutout, target]);

  // Click piece in auto-slice mode
  function clickPiece(id: number, additive: boolean) {
    setPickMode('auto');
    setFeedback(null);
    setSelectedIds((prev) => {
      if (additive || multiSelect) {
        return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      }
      return [id];
    });
  }

  // Pointer marquee crop on exploded sheet SVG using exact SVG CTM (matches xMidYMid meet at any aspect ratio)
  function svgCoords(event: React.PointerEvent<SVGSVGElement>): { x: number; y: number } | null {
    const svg = sheetSvgRef.current;
    if (!svg || !sheet) return null;
    const ctm = svg.getScreenCTM();
    if (ctm) {
      const pt = svg.createSVGPoint();
      pt.x = event.clientX;
      pt.y = event.clientY;
      const local = pt.matrixTransform(ctm.inverse());
      return {
        x: Math.max(0, Math.min(sheet.width, local.x)),
        y: Math.max(0, Math.min(sheet.height, local.y)),
      };
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(sheet.width, ((event.clientX - rect.left) / rect.width) * sheet.width));
    const y = Math.max(0, Math.min(sheet.height, ((event.clientY - rect.top) / rect.height) * sheet.height));
    return { x, y };
  }

  function onSheetPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    if (pickMode !== 'rect' || event.button !== 0) return;
    const pt = svgCoords(event);
    if (!pt) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragRect({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
  }

  function onSheetPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (pickMode !== 'rect' || !dragRect) return;
    const pt = svgCoords(event);
    if (!pt) return;
    setDragRect((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null));
  }

  function onSheetPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    if (pickMode !== 'rect' || !dragRect) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    const x = Math.min(dragRect.x0, dragRect.x1);
    const y = Math.min(dragRect.y0, dragRect.y1);
    const width = Math.abs(dragRect.x1 - dragRect.x0);
    const height = Math.abs(dragRect.y1 - dragRect.y0);
    setDragRect(null);
    if (width >= 6 && height >= 6) {
      setCustomRect({ x, y, width, height });
      setFeedback(null);
    }
  }

  // Pointer drag on alignment canvas
  function onAlignPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || !selectedCutout || !target) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      startX: centerX,
      startY: centerY,
      viewScale: viewScaleRef.current || 1,
    };
    setDraggingAlign(true);
  }

  function onAlignPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const start = dragStartRef.current;
    if (!start) return;
    const dx = (event.clientX - start.clientX) / start.viewScale;
    const dy = (event.clientY - start.clientY) / start.viewScale;
    setCenterX(Math.round((start.startX + dx) * 2) / 2);
    setCenterY(Math.round((start.startY + dy) * 2) / 2);
  }

  function onAlignPointerUp(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!dragStartRef.current) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    dragStartRef.current = null;
    setDraggingAlign(false);
  }

  function onAlignKeyDown(event: React.KeyboardEvent<HTMLCanvasElement>) {
    if (!selectedCutout || !target) return;
    const step = event.shiftKey ? 5 : 1;
    if (event.key === 'ArrowLeft') { event.preventDefault(); setCenterX((v) => v - step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); setCenterX((v) => v + step); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setCenterY((v) => v - step); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); setCenterY((v) => v + step); }
  }

  async function submitPaste() {
    if (!selectedCutout || !target || pasting || busy) return;
    setPasting(true);
    setFeedback(null);
    try {
      const clipToTemplate = target.canKeepSilhouette ? !keepFullShape : false;
      const result = await onPaste({
        regionName: target.regionName,
        piece: selectedCutout.image,
        transform: currentTransform,
        clipToTemplate,
      });
      if (result.ok) {
        setPastedRegions((prev) => (prev.includes(target.regionName) ? prev : [...prev, target.regionName]));
        setTargetReloadKey((k) => k + 1);
        setFeedback({ tone: 'ok', text: `已将${selectedCutout.label}贴回至「${target.regionName}」，Spine 预览已更新（不满意可撤销或切换版本）。` });
      } else {
        setFeedback({ tone: 'error', text: result.error });
      }
    } finally {
      setPasting(false);
    }
  }

  function downloadSelectedCutout() {
    if (!selectedCutout) return;
    const blob = new Blob([encodeBrowserRgbaPng(selectedCutout.image) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    downloadBlobFile(blob, `自由拆件-${selectedCutout.label.replace(/\s+/g, '')}.png`);
  }

  function downloadAllZip() {
    if (!pieces.length) return;
    downloadBlobFile(buildExplodedPiecesZip(pieces), `自由拆件独立散件-${pieces.length}块.zip`);
  }

  const origCenterX = target ? target.original.width / 2 : 0;
  const origCenterY = target ? target.original.height / 2 : 0;
  const offsetDx = Math.round(centerX - origCenterX);
  const offsetDy = Math.round(centerY - origCenterY);
  const canApply = Boolean(selectedCutout && target && !pasting && !busy && !targetLoading);

  const liveRect = dragRect
    ? { x: Math.min(dragRect.x0, dragRect.x1), y: Math.min(dragRect.y0, dragRect.y1), width: Math.abs(dragRect.x1 - dragRect.x0), height: Math.abs(dragRect.y1 - dragRect.y0) }
    : customRect;

  return <dialog
    ref={dialogRef}
    className="rs-lightbox rs-paste-dialog"
    data-reskin-paste-dialog
    aria-label="自由拆件贴回槽位"
    onCancel={(event) => { if (pasting) event.preventDefault(); else onClose(); }}
    onClick={(event) => { if (event.target === dialogRef.current && !pasting) onClose(); }}
  >
    <header className="rs-lightbox-head rs-paste-head">
      <div className="rs-paste-head-title">
        <Scissors size={17} aria-hidden="true" />
        <strong>自由拆件贴回槽位</strong>
        <small>
          {sliceLoading ? '正在自动切分散件…' : `已自动切出 ${pieces.length} 块独立散件 · 本地贴回不发请求`}
          {pastedRegions.length > 0 ? ` · 本次已贴回 ${pastedRegions.length} 个槽位` : ''}
        </small>
      </div>
      {pieces.length > 0 && <button type="button" className="rs-quiet" data-reskin-paste-zip disabled={pasting} onClick={downloadAllZip}>
        <Package size={14} />打包下载全部散件 ZIP
      </button>}
      <button type="button" className="rs-lightbox-close" aria-label="关闭" disabled={pasting} onClick={onClose}>
        <X size={18} />
      </button>
    </header>

    <div className="rs-paste-body">
      {/* Left column: exploded sheet interactive picker */}
      <section className="rs-paste-col rs-paste-source" aria-label="选择自由拆件散件">
        <div className="rs-paste-toolbar">
          <div className="rs-segment" role="group" aria-label="选件方式">
            <button type="button" aria-pressed={pickMode === 'auto'} onClick={() => setPickMode('auto')}>
              <MousePointerClick size={13} />点选散件
            </button>
            <button type="button" aria-pressed={pickMode === 'rect'} onClick={() => setPickMode('rect')}>
              <Crop size={13} />框选区域
            </button>
          </div>

          {pickMode === 'auto' ? <>
            <label className="rs-design-toggle rs-paste-multi" title="开启后可同时选中多块相邻散件合并贴回（如脸+发髻），也可按住 Shift 点选">
              <input type="checkbox" checked={multiSelect} onChange={(event) => setMultiSelect(event.target.checked)} />
              合并多块
            </label>
            {selectedIds.length > 1 && <button type="button" className="rs-quiet rs-paste-mini" onClick={() => setSelectedIds(selectedIds.slice(-1))}>只留最后一块</button>}
          </> : (
            <span className="rs-paste-tip">按住左键拖出矩形区域，适合两块黏连时手工切分</span>
          )}

          <div className="rs-spacer" />
          {selectedCutout && <button type="button" className="rs-quiet rs-paste-mini" onClick={downloadSelectedCutout} title="把当前选中的散件保存为透明 PNG">
            <Download size={13} />存此散件
          </button>}
        </div>

        <div className="rs-paste-sheet-stage" data-pick-mode={pickMode}>
          {sliceLoading ? (
            <div className="rs-paste-empty"><LoaderCircle size={20} className="rs-spin" /><span>正在自动识别并切分独立散件…</span></div>
          ) : sliceError ? (
            <p className="rs-notice">{sliceError}</p>
          ) : sheet && sheetUrl ? (
            <div className="rs-paste-sheet-frame">
              <img src={sheetUrl} alt="自由拆件透明底" draggable={false} />
              <svg
                ref={sheetSvgRef}
                className="rs-paste-sheet-svg"
                viewBox={`0 0 ${sheet.width} ${sheet.height}`}
                preserveAspectRatio="xMidYMid meet"
                onPointerDown={onSheetPointerDown}
                onPointerMove={onSheetPointerMove}
                onPointerUp={onSheetPointerUp}
              >
                {pickMode === 'auto' && pieces.map((piece) => {
                  const selected = selectedIds.includes(piece.id);
                  const hovered = hoveredId === piece.id;
                  const tagScale = Math.max(1, sheet.width / 960);
                  const tagW = (piece.id >= 10 ? 28 : 22) * tagScale;
                  const tagH = 18 * tagScale;
                  const tagX = Math.max(0, Math.min(sheet.width - tagW, piece.x));
                  const tagY = Math.max(0, piece.y - tagH * 0.35);
                  return (
                    <g
                      key={piece.id}
                      className="rs-paste-piece-box"
                      data-selected={selected || undefined}
                      data-hovered={hovered || undefined}
                      data-reskin-exploded-piece={piece.id}
                      onMouseEnter={() => setHoveredId(piece.id)}
                      onMouseLeave={() => setHoveredId((cur) => (cur === piece.id ? null : cur))}
                      onClick={(event) => clickPiece(piece.id, event.shiftKey || event.ctrlKey || event.metaKey)}
                    >
                      <title>{`散件 #${piece.id}（${piece.width}×${piece.height}）· 点击选中，Shift+点击可合并多块`}</title>
                      <rect
                        x={piece.x}
                        y={piece.y}
                        width={piece.width}
                        height={piece.height}
                        rx={4 * tagScale}
                        vectorEffect="non-scaling-stroke"
                      />
                      <rect
                        className="rs-paste-piece-tag-bg"
                        x={tagX}
                        y={tagY}
                        width={tagW}
                        height={tagH}
                        rx={4 * tagScale}
                      />
                      <text
                        className="rs-paste-piece-tag-text"
                        x={tagX + tagW / 2}
                        y={tagY + tagH * 0.72}
                        textAnchor="middle"
                        fontSize={11 * tagScale}
                      >{piece.id}</text>
                    </g>
                  );
                })}
                {pickMode === 'rect' && liveRect && liveRect.width > 1 && liveRect.height > 1 && (
                  <rect
                    className="rs-paste-marquee"
                    x={liveRect.x}
                    y={liveRect.y}
                    width={liveRect.width}
                    height={liveRect.height}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>
            </div>
          ) : (
            <div className="rs-paste-empty">未找到可用的拆件图。</div>
          )}
        </div>

        {pickMode === 'auto' && pieces.length > 0 && (
          <div className="rs-paste-piece-strip" role="group" aria-label="识别出的独立散件列表">
            {pieces.map((piece) => {
              const selected = selectedIds.includes(piece.id);
              return (
                <button
                  key={piece.id}
                  type="button"
                  className="rs-paste-piece-chip"
                  data-selected={selected || undefined}
                  aria-pressed={selected}
                  title={`散件 #${piece.id}（${piece.width}×${piece.height}）`}
                  onMouseEnter={() => setHoveredId(piece.id)}
                  onMouseLeave={() => setHoveredId((cur) => (cur === piece.id ? null : cur))}
                  onClick={(event) => clickPiece(piece.id, event.shiftKey || event.ctrlKey || event.metaKey)}
                >
                  <span className="rs-paste-chip-img">
                    {pieceThumbs[piece.id] && <img src={pieceThumbs[piece.id]} alt={`散件 ${piece.id}`} />}
                  </span>
                  <span className="rs-paste-chip-id">#{piece.id}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Right column: target slot selector & interactive alignment */}
      <section className="rs-paste-col rs-paste-target" aria-label="目标槽位与对齐微调">
        <div className="rs-paste-slot-block">
          <div className="rs-section-head">
            <strong>1. 选择要贴回的模板槽位</strong>
            <small>{regionName ? `当前：${regionName}` : '请选择一个槽位'}</small>
          </div>
          <div className="rs-paste-slots" role="group" aria-label="目标槽位列表">
            {parts.map((part) => {
              const active = part.regionName === regionName;
              const done = pastedRegions.includes(part.regionName);
              return (
                <button
                  key={part.regionName}
                  type="button"
                  className="rs-part rs-paste-slot"
                  data-reskin-paste-slot={part.regionName}
                  aria-pressed={active}
                  disabled={pasting}
                  title={`${part.regionName}${part.lane === 'weapon' ? '（武器）' : ''}`}
                  onClick={() => { setRegionName(part.regionName); setFeedback(null); }}
                >
                  <span className="rs-part-image">
                    {thumbs[part.regionName] && <img src={thumbs[part.regionName]} alt="" />}
                  </span>
                  <span className="rs-part-name">{part.regionName}</span>
                  {done && <span className="rs-paste-slot-done" title="本次已贴回"><Check size={10} /></span>}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rs-paste-align-block">
          <div className="rs-paste-align-head">
            <strong>2. 拖动、缩放与旋转对齐</strong>
            <div className="rs-segment" role="group" aria-label="对齐参考底图">
              <button type="button" aria-pressed={ghostMode === 'original'} onClick={() => setGhostMode('original')}>原模板</button>
              <button type="button" aria-pressed={ghostMode === 'current'} onClick={() => setGhostMode('current')}>当前换皮</button>
              <button type="button" aria-pressed={ghostMode === 'none'} onClick={() => setGhostMode('none')}>隐藏</button>
            </div>
          </div>

          <div ref={alignWrapRef} className="rs-paste-align-stage" data-dragging={draggingAlign || undefined}>
            {targetLoading && !target ? (
              <div className="rs-paste-empty"><LoaderCircle size={18} className="rs-spin" /><span>加载槽位底图…</span></div>
            ) : targetError ? (
              <p className="rs-notice">{targetError}</p>
            ) : (
              <canvas
                ref={alignCanvasRef}
                className="rs-paste-align-canvas"
                tabIndex={0}
                aria-label="对齐预览画布：拖动平移，滚轮缩放，方向键微调"
                onPointerDown={onAlignPointerDown}
                onPointerMove={onAlignPointerMove}
                onPointerUp={onAlignPointerUp}
                onKeyDown={onAlignKeyDown}
              />
            )}
            {!selectedCutout && !sliceLoading && (
              <div className="rs-paste-align-overlay">请先在左侧{pickMode === 'auto' ? '点击一块散件' : '框选一个区域'}</div>
            )}
          </div>

          <div className="rs-paste-controls">
            <div className="rs-paste-quick-row">
              <button type="button" className="rs-quiet rs-paste-mini" disabled={!selectedCutout} title="逆时针旋转 90°" onClick={() => setRotation((r) => normalizeDegrees(r - 90))}>
                <RotateCcw size={13} />-90°
              </button>
              <button type="button" className="rs-quiet rs-paste-mini" disabled={!selectedCutout} title="顺时针旋转 90°" onClick={() => setRotation((r) => normalizeDegrees(r + 90))}>
                <RotateCw size={13} />+90°
              </button>
              <button type="button" className="rs-quiet rs-paste-mini" aria-pressed={flipX} disabled={!selectedCutout} title="水平镜像翻转" onClick={() => setFlipX((v) => !v)}>
                <FlipHorizontal2 size={13} />水平翻转
              </button>
              <button type="button" className="rs-quiet rs-paste-mini" aria-pressed={flipY} disabled={!selectedCutout} title="垂直镜像翻转" onClick={() => setFlipY((v) => !v)}>
                <FlipVertical2 size={13} />垂直翻转
              </button>
              <button type="button" className="rs-quiet rs-paste-mini" aria-pressed={seeThrough} disabled={!selectedCutout} title="让散件半透明显示，方便对齐关节与五官" onClick={() => setSeeThrough((v) => !v)}>
                <Eye size={13} />半透明
              </button>
              <button type="button" className="rs-quiet rs-paste-mini" disabled={!selectedCutout} title="重新居中并自适应模板大小" onClick={resetAlignment}>
                <RefreshCw size={13} />重置
              </button>
            </div>

            <div className="rs-paste-sliders">
              <label className="rs-paste-slider-row">
                <span>缩放</span>
                <input
                  type="range" min={25} max={260} step={1} value={scalePct}
                  disabled={!selectedCutout}
                  aria-label="缩放比例"
                  data-reskin-paste-scale
                  onChange={(event) => setScalePct(Number(event.target.value))}
                />
                <output>{scalePct}%</output>
              </label>
              <label className="rs-paste-slider-row">
                <span>旋转</span>
                <input
                  type="range" min={-180} max={180} step={1} value={rotation}
                  disabled={!selectedCutout}
                  aria-label="旋转角度"
                  data-reskin-paste-rotation
                  onChange={(event) => setRotation(Number(event.target.value))}
                />
                <output>{rotation}°</output>
              </label>
            </div>

            <div className="rs-paste-meta-row">
              <small>画面内可直接拖动平移、滚轮缩放（偏移 X {offsetDx}px，Y {offsetDy}px）</small>
            </div>

            {target && (target.canKeepSilhouette ? (
              <label className="rs-design-toggle rs-paste-silhouette" title="勾选后保留散件超出模板原轮廓的部分，并自动扩展 Spine 网格；取消则严格按原模板轮廓裁切">
                <input
                  type="checkbox"
                  data-reskin-paste-keep-shape
                  checked={keepFullShape}
                  disabled={pasting}
                  onChange={(event) => setKeepFullShape(event.target.checked)}
                />
                <span>
                  {target.kind === 'head'
                    ? '保留散件完整发型与轮廓（不裁切到模板旧头型）'
                    : target.kind === 'weapon'
                      ? '保留散件完整武器造型（自动更新武器尺寸，贴回后仍可用武器滑块微调）'
                      : '保留散件完整轮廓（自动扩展 Spine 网格，不裁切）'}
                </span>
              </label>
            ) : (
              <p className="rs-mode-hint">当前槽位为关联网格，将贴回在模板原框内以保持骨骼动画完整。</p>
            ))}
          </div>
        </div>

        {feedback && (
          <p className={`rs-paste-feedback ${feedback.tone === 'ok' ? 'is-ok' : 'is-error'}`} role="status" data-reskin-paste-feedback>
            {feedback.tone === 'ok' && <Check size={14} aria-hidden="true" />}
            <span>{feedback.text}</span>
          </p>
        )}

        <footer className="rs-paste-foot">
          <div className="rs-paste-foot-summary">
            {selectedCutout && target ? (
              <small><Layers size={13} aria-hidden="true" />{selectedCutout.label} → <strong>{target.regionName}</strong></small>
            ) : (
              <small>选好左侧散件和目标槽位后即可贴回</small>
            )}
          </div>
          <div className="rs-paste-foot-actions">
            <button type="button" className="rs-quiet" disabled={pasting} onClick={onClose}>
              {pastedRegions.length > 0 ? '完成并看动画' : '关闭'}
            </button>
            <button
              type="button"
              className="rs-send"
              data-reskin-paste-apply
              disabled={!canApply}
              onClick={() => void submitPaste()}
            >
              {pasting ? <><LoaderCircle size={15} className="rs-spin" />正在贴回…</> : <><Check size={15} />贴回此槽位</>}
            </button>
          </div>
        </footer>
      </section>
    </div>
  </dialog>;
}
