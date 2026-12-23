import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Props = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  field: string;
  syncToken?: number;
  onEdit(value: number): void;
  onGestureStart(): boolean;
  onGestureValue(value: number): void;
  onGestureCommit(): void;
  onGestureCancel(): void;
};

const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function legal(value: number, min: number, max: number, step: number) {
  return Number.isFinite(value) && value >= min && value <= max && Math.abs((value - min) / step - Math.round((value - min) / step)) < 1e-7;
}

export function RepairNumber({
  label, value, min, max, step, unit = '', disabled = false, field, syncToken = 0,
  onEdit, onGestureStart, onGestureValue, onGestureCommit, onGestureCancel,
}: Props) {
  const id = `bg-repair-number-${useId().replaceAll(':', '')}`;
  const issueId = `${id}-issue`;
  const [local, setLocal] = useState(value);
  const localRef = useRef(value);
  const [draft, setDraft] = useState(String(value));
  const [issue, setIssue] = useState('');
  const focused = useRef(false);
  const skipNumberBlur = useRef(false);
  const active = useRef<'pointer' | 'keyboard' | null>(null);
  const startValue = useRef(value);
  const pointerId = useRef<number | null>(null);
  const suppressPointerUp = useRef(false);
  const lastValue = useRef<number | null>(null);
  const cancelCallback = useRef(onGestureCancel);
  cancelCallback.current = onGestureCancel;

  function show(next: number) {
    localRef.current = next;
    setLocal(next);
    setDraft(String(next));
    setIssue('');
  }

  useEffect(() => {
    if (active.current || focused.current) return;
    show(value);
  }, [value, syncToken]);

  useEffect(() => {
    if (!disabled || !active.current) return;
    const prior = startValue.current;
    active.current = null;
    suppressPointerUp.current = pointerId.current !== null;
    pointerId.current = null;
    lastValue.current = null;
    show(prior);
    cancelCallback.current();
  }, [disabled]);

  useEffect(() => () => { if (active.current) cancelCallback.current(); }, []);

  function begin(kind: 'pointer' | 'keyboard') {
    if (disabled) return false;
    if (active.current) return true;
    if (!onGestureStart()) return false;
    startValue.current = localRef.current;
    active.current = kind;
    lastValue.current = null;
    suppressPointerUp.current = false;
    return true;
  }

  function update(raw: string) {
    const next = Number(raw);
    if (!legal(next, min, max, step)) return;
    const prior = localRef.current;
    show(next);
    if (!active.current) {
      if (next !== prior) onEdit(next);
      return;
    }
    if (lastValue.current !== next) { lastValue.current = next; onGestureValue(next); }
  }

  function finish(cancel = false) {
    if (!active.current) return;
    const wasPointer = active.current === 'pointer';
    active.current = null;
    lastValue.current = null;
    pointerId.current = null;
    if (cancel) {
      suppressPointerUp.current = wasPointer;
      show(startValue.current);
      onGestureCancel();
    } else onGestureCommit();
  }

  function pointerDown(event: PointerEvent<HTMLInputElement>) {
    if (!begin('pointer')) { event.preventDefault(); return; }
    pointerId.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && active.current) {
      event.preventDefault();
      const captured = pointerId.current;
      finish(true);
      if (captured !== null && event.currentTarget.hasPointerCapture(captured)) event.currentTarget.releasePointerCapture(captured);
      return;
    }
    if (RANGE_KEYS.has(event.key) && !begin('keyboard')) event.preventDefault();
  }

  function commitDraft(raw = draft) {
    if (!raw.trim()) { setIssue('请输入数值，空值不会应用。'); return; }
    const next = Number(raw);
    if (!legal(next, min, max, step)) { setIssue(`请输入 ${min} 到 ${max} 之间、步长为 ${step} 的数值。`); return; }
    show(next);
    if (next !== value) onEdit(next);
  }

  return <div className="bg-number-field" data-bg-field={field}>
    <div className="bg-number-heading"><label htmlFor={id}>{label}</label></div>
    <div className="bg-number-controls">
      <input
        id={id} aria-label={`${label}滑轨`} type="range" min={min} max={max} step={step} value={local} disabled={disabled}
        onPointerDown={pointerDown}
        onPointerUp={event => { if (suppressPointerUp.current) { suppressPointerUp.current = false; return; } update(event.currentTarget.value); finish(); }}
        onPointerCancel={() => { if (suppressPointerUp.current) { suppressPointerUp.current = false; return; } finish(true); }}
        onInput={event => update(event.currentTarget.value)} onChange={event => update(event.currentTarget.value)}
        onKeyDown={keyDown} onKeyUp={event => { if (RANGE_KEYS.has(event.key)) { update(event.currentTarget.value); finish(); } }}
        onBlur={event => { if (active.current) update(event.currentTarget.value); finish(); }}
      />
      <div className="bg-number-box"><input
        aria-label={`${label}数值`} aria-invalid={issue ? true : undefined} aria-describedby={issue ? issueId : undefined}
        type="number" min={min} max={max} step={step} value={draft} disabled={disabled}
        onFocus={() => { focused.current = true; skipNumberBlur.current = false; }}
        onChange={event => { const raw = event.currentTarget.value; setDraft(raw); const next = Number(raw); if (raw.trim() && legal(next, min, max, step)) { localRef.current = next; setLocal(next); setIssue(''); } }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); skipNumberBlur.current = true; const raw = event.currentTarget.value; commitDraft(raw); event.currentTarget.blur(); }
          if (event.key === 'Escape') { event.preventDefault(); skipNumberBlur.current = true; show(value); event.currentTarget.blur(); }
        }}
        onBlur={event => { focused.current = false; if (skipNumberBlur.current) { skipNumberBlur.current = false; return; } if (event.currentTarget.value !== String(value)) commitDraft(event.currentTarget.value); }}
      />{unit && <span aria-hidden="true">{unit}</span>}</div>
    </div>
    {issue && <p className="bg-field-issue" id={issueId} role="alert">{issue}</p>}
  </div>;
}
