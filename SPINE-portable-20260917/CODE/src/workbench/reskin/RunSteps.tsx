import { LoaderCircle } from 'lucide-react';
import type { ReskinCheckpoint } from '../../modules/reskin/core/contracts.ts';
import { LiveElapsedClock } from './GeneratingFeedback';

export type StepTarget = ReskinCheckpoint | 'done';

const STEPS: Array<[StepTarget, string]> = [['design', '三视图'], ['pose', '同姿势图'], ['sheets', '部件版'], ['generated', '生成'], ['preview', '贴回预览'], ['done', '完成']];

/** Earlier steps whose pictures can be looked at again in read-only mode (legacy / template-changed runs). */
export type RevisitStep = 'design' | 'pose' | 'sheets';
const REVISITABLE: string[] = ['design', 'pose', 'sheets'];

/**
 * The steps of a run (设定图 and 同姿势图 only when the run has them). The active step says whether it waits for the
 * user or is running; `running.label` is the text added after it, e.g. 「（第 1/2 次）」.
 * Reached steps become clickable buttons when `onNavigate` is provided so the user can jump back for secondary editing.
 */

export function RunSteps({
  at, withDesign = false, withPose = false, running, autoAdvance = false, autoStopping = false, onPauseAuto, onCancel,
  reachedSteps, onNavigate, disabled = false, onRevisit, revisiting = null,
}: {
  at: StepTarget; withDesign?: boolean; withPose?: boolean; running: { label: string; elapsed?: string; startedAt?: number } | null;
  autoAdvance?: boolean; autoStopping?: boolean; onPauseAuto?: () => void;
  onCancel?: () => void;
  /** Steps already reached/completed, shown as ✓ and clickable when `onNavigate` is given. */
  reachedSteps?: ReadonlySet<StepTarget>;
  /** When given, any reached step other than `at` becomes a button that switches directly to that step for editing. */
  onNavigate?: (step: StepTarget) => void;
  disabled?: boolean;
  /** Read-only fallback when editing is unavailable (legacy/template-changed runs): finished 设定图/同姿势图/部件版 open a peek panel. */
  onRevisit?: (step: RevisitStep) => void; revisiting?: RevisitStep | null;
}) {
  const steps = STEPS.filter(([step]) => (step !== 'design' || withDesign) && (step !== 'pose' || withPose));
  const current = steps.findIndex(([step]) => step === at);
  return <div className="rs-status rs-run-steps" data-reskin-steps={at} data-running={Boolean(running) || undefined}>
    <div className="rs-steps">
      <ol>{steps.map(([step, label], index) => {
        const isCurrent = index === current;
        const isStepRunning = isCurrent && Boolean(running);
        const finished = (!isCurrent && (index < current || Boolean(reachedSteps?.has(step)))) || (at === 'done' && !running);
        const navigable = Boolean(onNavigate && !running && !isCurrent && reachedSteps?.has(step));
        const revisitable = !navigable && Boolean(onRevisit && !running && finished && REVISITABLE.includes(step));
        return <li key={step} data-state={finished ? 'done' : isCurrent ? 'active' : 'todo'} data-running={isStepRunning || undefined}>
          {navigable
            ? <button type="button" className="rs-step-revisit" data-reskin-step-jump={step} disabled={disabled} title={step === 'done' ? '返回「完成」结果页' : `返回「${label}」进行编辑`} onClick={() => onNavigate!(step)}>{label}</button>
            : revisitable
              ? <button type="button" className="rs-step-revisit" aria-pressed={revisiting === step} disabled={disabled} title="再看一眼这一步的图" onClick={() => onRevisit!(step as RevisitStep)}>{label}</button>
              : isStepRunning && running
                ? <>
                  <span>{label}</span>
                  <span className="rs-step-live">
                    <LoaderCircle size={13} className="rs-spin" aria-hidden="true" />
                    <span>{running.label}</span>
                    {running.elapsed
                      ? <span className="rs-step-clock">{running.elapsed}</span>
                      : running.startedAt !== undefined
                        ? <span className="rs-step-clock"><LiveElapsedClock startedAt={running.startedAt} /></span>
                        : null}
                  </span>
                </>
                : <>{label}{isCurrent && at !== 'done' ? '（等你确认）' : ''}</>}
        </li>;
      })}</ol>
      <div className="rs-steps-actions">
        {autoAdvance && <span className="rs-auto-pill" data-reskin-auto-badge>自动直出中</span>}
        {autoStopping && <span className="rs-auto-pill is-stopping">本步后停住</span>}
        {autoAdvance && onPauseAuto && <button type="button" className="rs-quiet" data-reskin-pause-auto onClick={onPauseAuto}>转为分步把关</button>}
        {onCancel && <button type="button" className="rs-quiet" onClick={onCancel}>取消</button>}
      </div>
    </div>
    {running && <div className="rs-run-steps-rail" aria-hidden="true"><span /></div>}
  </div>;
}
