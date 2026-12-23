import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import type { Point } from './manualPixels'

export type CanvasView = { zoom: number; x: number; y: number }
export type CanvasGesture = { phase: 'start' | 'move' | 'end' | 'cancel'; point: Point; shift: boolean; alt: boolean }
type Props = {
  width: number; height: number; rgba: Uint8ClampedArray; original: Uint8ClampedArray;
  mode: 'result' | 'original' | 'mask' | 'compare'; background: 'checker' | 'black' | 'white';
  /** Compare mode only: 0–100, share of width left of the wipe that shows the original. */
  comparePct?: number;
  selection: Uint8Array | null; keepMask?: Uint8Array | null; removeMask?: Uint8Array | null;
  path?: Point[]; pan: boolean; disabled?: boolean;
  brushCursor?: { radius: number; hardness: number; opacity: number; tone?: 'restore' | 'protect' } | null;
  onGesture: (event: CanvasGesture) => void; onView?: (view: CanvasView) => void;
  /** Pan mode only: left click without a drag (idle canvas position). */
  onIdleClick?: (point: Point) => void;
}
export function CutoutCanvas(props: Props) {
  const host = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), overlay = useRef<HTMLCanvasElement>(null), brushOverlay = useRef<HTMLCanvasElement>(null)
  const [view, setView] = useState<CanvasView>({ zoom: 1, x: 0, y: 0 }), viewRef = useRef(view), propsRef = useRef(props)
  const [hover, setHover] = useState<Point | null>(null)
  const gesture = useRef<{ pan: boolean; startX: number; startY: number; startView: CanvasView } | null>(null)
  viewRef.current = view; propsRef.current = props
  function update(next: CanvasView) { viewRef.current = next; setView(next); propsRef.current.onView?.(next) }
  function fit() {
    const box = host.current?.getBoundingClientRect()
    if (!box) return
    const zoom = Math.min((box.width - 48) / props.width, (box.height - 48) / props.height, 1)
    update({ zoom, x: (box.width - props.width * zoom) / 2, y: (box.height - props.height * zoom) / 2 })
  }
  function zoomTo(zoom: number, at?: Point) {
    const box = host.current?.getBoundingClientRect()
    if (!box) return
    const point = at ?? { x: box.width / 2, y: box.height / 2 }, prior = viewRef.current
    zoom = Math.max(.05, Math.min(16, zoom))
    update({ zoom, x: point.x - (point.x - prior.x) / prior.zoom * zoom, y: point.y - (point.y - prior.y) / prior.zoom * zoom })
  }
  useLayoutEffect(() => { fit(); const observer = new ResizeObserver(() => fit()); if (host.current) observer.observe(host.current); return () => observer.disconnect() }, [props.width, props.height])
  useEffect(() => {
    const element = host.current
    const wheel = (event: WheelEvent) => { event.preventDefault(); const box = element!.getBoundingClientRect(); zoomTo(viewRef.current.zoom * Math.exp(-event.deltaY * .0015), { x: event.clientX - box.left, y: event.clientY - box.top }) }
    element?.addEventListener('wheel', wheel, { passive: false })
    return () => element?.removeEventListener('wheel', wheel)
  }, [])
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    if (props.mode === 'mask') {
      const mask = new Uint8ClampedArray(props.rgba.length)
      for (let i = 0; i < props.rgba.length; i += 4) { mask[i] = mask[i + 1] = mask[i + 2] = props.rgba[i + 3]; mask[i + 3] = 255 }
      ctx.putImageData(new ImageData(mask, props.width, props.height), 0, 0)
    } else if (props.mode === 'compare') {
      // Same-frame wipe: left of the split shows the original, right shows the result. Raw RGBA is
      // kept so the CSS backdrop (`cutout-bg-*`) stays shared with the other modes.
      const split = Math.max(1, Math.min(props.width - 1, Math.round(props.width * Math.max(0, Math.min(100, props.comparePct ?? 50)) / 100)))
      const out = new Uint8ClampedArray(props.rgba)
      for (let y = 0; y < props.height; y++) {
        for (let x = 0; x < split; x++) {
          const offset = (y * props.width + x) * 4
          out[offset] = props.original[offset]
          out[offset + 1] = props.original[offset + 1]
          out[offset + 2] = props.original[offset + 2]
          out[offset + 3] = props.original[offset + 3]
        }
      }
      ctx.putImageData(new ImageData(out, props.width, props.height), 0, 0)
      ctx.fillStyle = 'rgba(255,255,255,0.85)'
      ctx.fillRect(split, 0, 1, props.height)
    } else {
      const data = props.mode === 'original' ? props.original : props.rgba
      ctx.putImageData(new ImageData(new Uint8ClampedArray(data), props.width, props.height), 0, 0)
    }
  }, [props.rgba, props.original, props.mode, props.comparePct, props.width, props.height])
  useEffect(() => {
    const ctx = overlay.current?.getContext('2d')
    if (!ctx) return
    const data = new Uint8ClampedArray(props.width * props.height * 4)
    for (let p = 0; p < data.length / 4; p++) {
      const selected = props.selection?.[p], keep = props.keepMask?.[p], remove = props.removeMask?.[p]
      if (keep || remove) { data[p * 4 + (keep ? 1 : 0)] = 230; data[p * 4 + 3] = 55 }
      if (selected && (p % props.width === 0 || p < props.width || !props.selection?.[p - 1] || !props.selection?.[p + 1] || !props.selection?.[p - props.width] || !props.selection?.[p + props.width])) { data[p * 4] = 255; data[p * 4 + 1] = 190; data[p * 4 + 2] = 120; data[p * 4 + 3] = 255 }
    }
    ctx.putImageData(new ImageData(data, props.width, props.height), 0, 0)
  }, [props.width, props.height, props.selection, props.keepMask, props.removeMask])
  useEffect(() => {
    const ctx = brushOverlay.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, props.width, props.height)
    const path = props.path
    const brush = props.brushCursor
    if (path?.length) {
      const trace = () => { ctx.beginPath(); path.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)) }
      if (brush) {
        const color = brush.tone === 'protect' ? '90, 205, 170' : '244, 189, 145'
        trace(); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = `rgba(${color}, ${Math.max(.16, brush.opacity * .34)})`; ctx.lineWidth = brush.radius * 2; ctx.stroke()
        if (brush.hardness > 0) { trace(); ctx.strokeStyle = `rgba(${color}, ${Math.max(.34, brush.opacity * .78)})`; ctx.lineWidth = Math.max(1 / view.zoom, brush.radius * 2 * brush.hardness); ctx.stroke() }
      } else {
        trace(); ctx.strokeStyle = '#f4bd91'; ctx.lineWidth = 1.5 / view.zoom; ctx.stroke()
      }
    }
    if (brush && hover && !props.disabled && hover.x >= 0 && hover.y >= 0 && hover.x <= props.width && hover.y <= props.height) {
      const color = brush.tone === 'protect' ? '#71d4b5' : '#f4bd91'
      ctx.beginPath(); ctx.arc(hover.x, hover.y, brush.radius, 0, Math.PI * 2); ctx.strokeStyle = color; ctx.lineWidth = 1 / view.zoom; ctx.stroke()
      if (brush.hardness > 0 && brush.hardness < 1) { ctx.beginPath(); ctx.arc(hover.x, hover.y, brush.radius * brush.hardness, 0, Math.PI * 2); ctx.strokeStyle = `${color}aa`; ctx.stroke() }
    }
  }, [props.width, props.height, props.path, props.brushCursor, props.disabled, hover, view.zoom])
  const point = (event: React.PointerEvent) => { const box = host.current!.getBoundingClientRect(), current = viewRef.current; return { x: (event.clientX - box.left - current.x) / current.zoom, y: (event.clientY - box.top - current.y) / current.zoom } }
  return <section className="cutout-canvas-section">
    <div ref={host} className={`cutout-canvas cutout-bg-${props.background}`} data-cutout-canvas onContextMenu={e => e.preventDefault()}
      onPointerDown={event => {
        if (props.disabled) return
        const pan = props.pan || event.button === 1 || event.button === 2
        gesture.current = { pan, startX: event.clientX, startY: event.clientY, startView: viewRef.current }
        event.currentTarget.setPointerCapture(event.pointerId)
        if (!pan) props.onGesture({ phase: 'start', point: point(event), shift: event.shiftKey, alt: event.altKey })
      }}
      onPointerMove={event => {
        if (propsRef.current.brushCursor) setHover(point(event))
        const active = gesture.current
        if (!active) return
        if (active.pan) update({ ...active.startView, x: active.startView.x + event.clientX - active.startX, y: active.startView.y + event.clientY - active.startY })
        else props.onGesture({ phase: 'move', point: point(event), shift: event.shiftKey, alt: event.altKey })
      }}
      onPointerUp={event => {
        if (gesture.current) {
          const dragged = gesture.current.pan && (Math.abs(event.clientX - gesture.current.startX) > 3 || Math.abs(event.clientY - gesture.current.startY) > 3)
          if (!gesture.current.pan && !props.disabled) props.onGesture({ phase: 'end', point: point(event), shift: event.shiftKey, alt: event.altKey })
          else if (gesture.current.pan && !dragged && !props.disabled && event.button === 0) propsRef.current.onIdleClick?.(point(event))
        }
        gesture.current = null
      }}
      onPointerCancel={event => { if (gesture.current && !gesture.current.pan) props.onGesture({ phase: 'cancel', point: point(event), shift: event.shiftKey, alt: event.altKey }); gesture.current = null }}
      onPointerLeave={() => { if (propsRef.current.brushCursor && !gesture.current) setHover(null) }}>
      <div className="cutout-canvas-transform" style={{ width: props.width, height: props.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`, cursor: props.pan ? 'grab' : 'crosshair' }}>
        <canvas ref={canvas} width={props.width} height={props.height} data-cutout-pixels />
        <canvas ref={overlay} width={props.width} height={props.height} className="cutout-canvas-overlay" />
        <canvas ref={brushOverlay} width={props.width} height={props.height} className="cutout-canvas-overlay cutout-brush-overlay" data-cutout-brush-overlay />
      </div>
    </div>
    <footer className="cutout-canvas-footer"><span>{props.width} × {props.height} · 原图像素</span><span className="cutout-spacer" /><button title="适合画布" aria-label="适合画布" onClick={fit}><Maximize size={15} /></button><button onClick={() => zoomTo(1)}>100%</button><button aria-label="缩小" onClick={() => zoomTo(view.zoom / 1.25)}><Minus size={15} /></button><output>{Math.round(view.zoom * 100)}%</output><button aria-label="放大" onClick={() => zoomTo(view.zoom * 1.25)}><Plus size={15} /></button></footer>
  </section>
}
