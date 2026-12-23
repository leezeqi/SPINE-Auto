import { Maximize2, Minimize2, X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import './manual-editor-dialog.css'

const INITIAL_MARGIN = 24
const MAXIMIZED_MARGIN = 12
const MAX_WIDTH = 1540
const MAX_HEIGHT = 960

type DialogRect = {
  left: number
  top: number
  width: number
  height: number
}

type DragState = {
  pointerId: number
  pointerX: number
  pointerY: number
  rect: DialogRect
}

function viewportRect(margin: number, widthLimit: number, heightLimit: number): DialogRect {
  if (typeof window === 'undefined') return { left: margin, top: margin, width: 1232, height: 672 }
  const width = Math.min(window.innerWidth - margin * 2, widthLimit)
  const height = Math.min(window.innerHeight - margin * 2, heightLimit)
  return {
    left: Math.round((window.innerWidth - width) / 2),
    top: Math.round((window.innerHeight - height) / 2),
    width,
    height,
  }
}

function constrainedRect(rect: DialogRect, margin = MAXIMIZED_MARGIN): DialogRect {
  const availableWidth = Math.max(0, window.innerWidth - margin * 2)
  const availableHeight = Math.max(0, window.innerHeight - margin * 2)
  const width = Math.min(rect.width, availableWidth)
  const height = Math.min(rect.height, availableHeight)
  return {
    left: Math.min(Math.max(rect.left, margin), window.innerWidth - margin - width),
    top: Math.min(Math.max(rect.top, margin), window.innerHeight - margin - height),
    width,
    height,
  }
}

export function ManualEditorDialog({ title, children, onRequestClose }: {
  title: string
  children: ReactNode
  onRequestClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const restoreRectRef = useRef<DialogRect | null>(null)
  const [rect, setRect] = useState<DialogRect>(() => viewportRect(INITIAL_MARGIN, MAX_WIDTH, MAX_HEIGHT))
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (dialog && !dialog.open) dialog.showModal()
    return () => {
      if (dialog?.open) dialog.close()
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const constrainToViewport = () => {
      dragRef.current = null
      setRect(current => maximized
        ? viewportRect(MAXIMIZED_MARGIN, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)
        : constrainedRect(current, INITIAL_MARGIN))
    }
    window.addEventListener('resize', constrainToViewport)
    return () => window.removeEventListener('resize', constrainToViewport)
  }, [maximized])

  function toggleMaximized() {
    if (maximized) {
      setRect(constrainedRect(restoreRectRef.current ?? viewportRect(INITIAL_MARGIN, MAX_WIDTH, MAX_HEIGHT), INITIAL_MARGIN))
      setMaximized(false)
      return
    }
    restoreRectRef.current = rect
    setRect(viewportRect(MAXIMIZED_MARGIN, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY))
    setMaximized(true)
  }

  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (maximized || event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('button, input, select, textarea, a, [contenteditable="true"]')) return
    dragRef.current = {
      pointerId: event.pointerId,
      pointerX: event.clientX,
      pointerY: event.clientY,
      rect,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.currentTarget.dataset.dragging = 'true'
  }

  function drag(event: ReactPointerEvent<HTMLDivElement>) {
    const active = dragRef.current
    if (!active || active.pointerId !== event.pointerId) return
    setRect(constrainedRect({
      ...active.rect,
      left: active.rect.left + event.clientX - active.pointerX,
      top: active.rect.top + event.clientY - active.pointerY,
    }))
  }

  function stopDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    delete event.currentTarget.dataset.dragging
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return (
    <dialog
      ref={dialogRef}
      className="manual-editor-dialog"
      aria-label="手工编辑"
      data-manual-editor-dialog
      data-maximized={maximized || undefined}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      onCancel={event => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        onRequestClose()
      }}
    >
      <div
        className="manual-editor-dialog__titlebar"
        onPointerDown={startDrag}
        onPointerMove={drag}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onLostPointerCapture={event => {
          dragRef.current = null
          delete event.currentTarget.dataset.dragging
        }}
      >
        <span className="manual-editor-dialog__rail" aria-hidden="true" />
        <span className="manual-editor-dialog__kind">手工编辑</span>
        <strong className="manual-editor-dialog__title" title={title}>{title}</strong>
        <div className="manual-editor-dialog__window-actions">
          <button
            type="button"
            aria-label={maximized ? '还原窗口' : '最大化窗口'}
            title={maximized ? '还原窗口' : '最大化窗口'}
            onClick={toggleMaximized}
          >
            {maximized ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
          </button>
          <button type="button" aria-label="关闭手工编辑" title="关闭手工编辑" onClick={onRequestClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="manual-editor-dialog__body">{children}</div>
    </dialog>
  )
}
