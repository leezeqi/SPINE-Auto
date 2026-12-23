import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type WorkspaceNumberProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  mode?: 'auto' | 'manual';
  disabled?: boolean;
  field?: string;
  syncToken?: number;
  onEdit(value: number): void;
  onGestureStart(): boolean;
  onGestureValue(value: number): void;
  onGestureCommit(): void;
  onGestureCancel(): void;
};

const RANGE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function isLegal(value: number, min: number, max: number, step: number): boolean {
  if (!Number.isFinite(value) || value < min || value > max) return false;
  const steps = (value - min) / step;
  return Math.abs(steps - Math.round(steps)) < 1e-7;
}

function issueText(raw: string, min: number, max: number, step: number): string {
  if (!raw.trim()) return '请输入数值，空值不会应用。';
  return `请输入 ${min} 到 ${max} 之间、步长为 ${step} 的数值。`;
}

export function WorkspaceNumber({
  label, value, min, max, step, unit = '', mode, disabled = false, field, syncToken = 0,
  onEdit, onGestureStart, onGestureValue, onGestureCommit, onGestureCancel,
}: WorkspaceNumberProps) {
  const generatedId = useId();
  const inputId = `bg-number-${generatedId.replaceAll(':', '')}`;
  const issueId = `${inputId}-issue`;
  const [localValue, setLocalValue] = useState(value);
  const localValueRef = useRef(value);
  const [draft, setDraft] = useState(String(value));
  const [issue, setIssue] = useState('');
  const numberFocused = useRef(false);
  const skipBlurDraft = useRef<string | null>(null);
  const active = useRef<'pointer' | 'keyboard' | null>(null);
  const lastSyncToken = useRef(syncToken);
  const lastGestureValue = useRef<number | null>(null);
  const cancelRef = useRef(onGestureCancel);
  cancelRef.current = onGestureCancel;

  useEffect(() => {
    if (lastSyncToken.current !== syncToken) {
      lastSyncToken.current = syncToken;
      active.current = null;
      lastGestureValue.current = null;
    }
    if (active.current || numberFocused.current) return;
    localValueRef.current = value;
    setLocalValue(value);
    setDraft(String(value));
    setIssue('');
  }, [value, syncToken]);

  useEffect(() => {
    if (!disabled || !active.current) return;
    active.current = null;
    lastGestureValue.current = null;
    localValueRef.current = value;
    setLocalValue(value);
    setDraft(String(value));
    setIssue('');
    cancelRef.current();
  }, [disabled, value]);

  useEffect(() => () => {
    if (active.current) cancelRef.current();
  }, []);

  function start(kind: 'pointer' | 'keyboard'): boolean {
    if (disabled) return false;
    if (active.current) return true;
    if (!onGestureStart()) return false;
    active.current = kind;
    lastGestureValue.current = null;
    return true;
  }

  function updateRange(raw: string) {
    const next = Number(raw);
    if (!isLegal(next, min, max, step)) return;
    const prior = localValueRef.current;
    localValueRef.current = next;
    setLocalValue(next);
    setDraft(String(next));
    setIssue('');
    if (!active.current) {
      if (next !== prior) onEdit(next);
      return;
    }
    if (lastGestureValue.current === next) return;
    lastGestureValue.current = next;
    onGestureValue(next);
  }

  function finishGesture(cancel = false) {
    if (!active.current) return;
    active.current = null;
    lastGestureValue.current = null;
    if (cancel) {
      localValueRef.current = value;
      setLocalValue(value);
      setDraft(String(value));
      setIssue('');
      onGestureCancel();
    } else {
      onGestureCommit();
    }
  }

  function pointerDown(event: PointerEvent<HTMLInputElement>) {
    if (!start('pointer')) { event.preventDefault(); return; }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function rangeKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && active.current) {
      event.preventDefault();
      finishGesture(true);
      return;
    }
    if (RANGE_KEYS.has(event.key) && !start('keyboard')) event.preventDefault();
  }

  function commitDraft() {
    if (!draft.trim()) {
      setIssue(issueText(draft, min, max, step));
      return;
    }
    const next = Number(draft);
    if (!isLegal(next, min, max, step)) {
      setIssue(issueText(draft, min, max, step));
      return;
    }
    setIssue('');
    localValueRef.current = next;
    setLocalValue(next);
    setDraft(String(next));
    if (next !== value) onEdit(next);
  }

  return <div className="bg-number-field" data-bg-field={field}>
    <div className="bg-number-heading">
      <label htmlFor={inputId}>{label}</label>
      {mode && <span className={`bg-mode bg-mode-${mode}`}>{mode === 'auto' ? '自动' : '手动'}</span>}
    </div>
    <div className="bg-number-controls">
      <input
        id={inputId}
        aria-label={`${label}滑轨`}
        type="range"
        min={min}
        max={max}
        step={step}
        value={localValue}
        disabled={disabled}
        onPointerDown={pointerDown}
        onPointerUp={event => { updateRange(event.currentTarget.value); finishGesture(); }}
        onPointerCancel={() => finishGesture(true)}
        onInput={event => updateRange(event.currentTarget.value)}
        onChange={event => updateRange(event.currentTarget.value)}
        onKeyDown={rangeKeyDown}
        onKeyUp={event => { if (RANGE_KEYS.has(event.key)) { updateRange(event.currentTarget.value); finishGesture(); } }}
        onBlur={event => { if (active.current) updateRange(event.currentTarget.value); finishGesture(); }}
      />
      <div className="bg-number-box">
        <input
          aria-label={`${label}数值`}
          aria-invalid={issue ? true : undefined}
          aria-describedby={issue ? issueId : undefined}
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          disabled={disabled}
          onFocus={() => { numberFocused.current = true; skipBlurDraft.current = null; }}
          onChange={event => {
            const raw = event.currentTarget.value;
            setDraft(raw);
            const next = Number(raw);
            if (raw.trim() && isLegal(next, min, max, step)) {
              localValueRef.current = next;
              setLocalValue(next);
              setIssue('');
            }
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); skipBlurDraft.current = draft; commitDraft(); }
            if (event.key === 'Escape') {
              event.preventDefault();
              skipBlurDraft.current = draft;
              localValueRef.current = value;
              setDraft(String(value));
              setLocalValue(value);
              setIssue('');
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            numberFocused.current = false;
            if (skipBlurDraft.current === draft) { skipBlurDraft.current = null; return; }
            skipBlurDraft.current = null;
            commitDraft();
          }}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </div>
    </div>
    {issue && <p className="bg-field-issue" id={issueId} role="alert">{issue}</p>}
  </div>;
}
