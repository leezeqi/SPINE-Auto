import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { ReskinCheckpoint } from '../../modules/reskin/core/contracts.ts';
import { LiveElapsedClock } from './GeneratingFeedback';

export type StepTarget = ReskinCheckpoint | 'done';

/** Unified final stage represents `generated` | `preview` | `done` as one seamless Preview & Export workspace. */
type DisplayStepKey = 'design' | 'pose' | 'sheets' | 'final';

const DISPLAY_STEPS: Array<[DisplayStepKey, string]> = [
  ['design', '三视图'],
  ['pose', '同姿势图'],
  ['sheets', '部件版'],
  ['final', '预览与导出'],
];

export type RevisitStep = 'design' | 'pose' | 'sheets';
const REVISITABLE: string[] = ['design', 'pose', 'sheets'];

function toDisplayKey(at: StepTarget): DisplayStepKey {
  if (at === 'design' || at === 'pose' || at === 'sheets') return at;
  return 'final';
}

export function RunSteps({
  at,
  title,
  skinBadge,
  styleBadge,
  withDesign = false,
  withPose = false,
  running,
  autoAdvance = false,
  autoStopping = false,
  onPauseAuto,
  onCancel,
  reachedSteps,
  onNavigate,
  disabled = false,
  onRevisit,
  revisiting = null,
}: {
  at: StepTarget;
  title?: string;
  skinBadge?: ReactNode;
  styleBadge?: ReactNode;
  withDesign?: boolean;
  withPose?: boolean;
  running: { label: string; elapsed?: string; startedAt?: number } | null;
  autoAdvance?: boolean;
  autoStopping?: boolean;
  onPauseAuto?: () => void;
  onCancel?: () => void;
  reachedSteps?: ReadonlySet<StepTarget>;
  onNavigate?: (step: StepTarget) => void;
  disabled?: boolean;
  onRevisit?: (step: RevisitStep) => void;
  revisiting?: RevisitStep | null;
}) {
  const steps = DISPLAY_STEPS.filter(([step]) => (step !== 'design' || withDesign) && (step !== 'pose' || withPose));
  const activeDisplay = toDisplayKey(at);
  const current = steps.findIndex(([step]) => step === activeDisplay);
  const hasReachedFinal = Boolean(
    reachedSteps?.has('done') || reachedSteps?.has('preview') || reachedSteps?.has('generated'),
  );
  const finalTarget: StepTarget = reachedSteps?.has('done')
    ? 'done'
    : reachedSteps?.has('preview')
      ? 'preview'
      : 'generated';

  return (
    <div className="rs-task-topbar" data-reskin-steps={at} data-running={Boolean(running) || undefined}>
      {title && (
        <div className="rs-task-identity">
          <strong>{title}</strong>
          {skinBadge}
          {styleBadge}
        </div>
      )}

      <div className="rs-steps">
        <ol>
          {steps.map(([step, label], index) => {
            const isCurrent = index === current;
            const isStepRunning = isCurrent && Boolean(running);
            const reachedThis = step === 'final' ? hasReachedFinal : Boolean(reachedSteps?.has(step));
            const finished = (!isCurrent && (index < current || reachedThis)) || (step === 'final' && at === 'done' && !running);
            const jumpTarget: StepTarget = step === 'final' ? finalTarget : step;
            const navigable = Boolean(onNavigate && !running && !isCurrent && reachedThis);
            const revisitable = !navigable && Boolean(onRevisit && !running && finished && REVISITABLE.includes(step));

            return (
              <li
                key={step}
                data-state={isCurrent ? 'active' : finished ? 'done' : 'todo'}
                data-running={isStepRunning || undefined}
              >
                {navigable ? (
                  <button
                    type="button"
                    className="rs-step-revisit"
                    data-reskin-step-jump={jumpTarget}
                    disabled={disabled}
                    title={`切换到「${label}」阶段`}
                    onClick={() => onNavigate!(jumpTarget)}
                  >
                    {label}
                  </button>
                ) : revisitable ? (
                  <button
                    type="button"
                    className="rs-step-revisit"
                    aria-pressed={revisiting === step}
                    disabled={disabled}
                    title={`回看「${label}」`}
                    onClick={() => onRevisit!(step as RevisitStep)}
                  >
                    {label}
                  </button>
                ) : isStepRunning && running ? (
                  <>
                    <span>{label}</span>
                    <span className="rs-step-live">
                      <LoaderCircle size={12} className="rs-spin" aria-hidden="true" />
                      <span>{running.label}</span>
                      {running.elapsed ? (
                        <span className="rs-step-clock">{running.elapsed}</span>
                      ) : running.startedAt !== undefined ? (
                        <span className="rs-step-clock"><LiveElapsedClock startedAt={running.startedAt} /></span>
                      ) : null}
                    </span>
                  </>
                ) : (
                  <span>{label}</span>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      {(autoAdvance || autoStopping || onCancel) && (
        <div className="rs-steps-actions">
          {autoAdvance && <span className="rs-auto-pill" data-reskin-auto-badge>自动直出中</span>}
          {autoStopping && <span className="rs-auto-pill is-stopping">本步后暂停</span>}
          {autoAdvance && onPauseAuto && (
            <button type="button" className="rs-quiet" data-reskin-pause-auto onClick={onPauseAuto}>
              转为分步
            </button>
          )}
          {onCancel && (
            <button type="button" className="rs-quiet rs-danger" onClick={onCancel}>
              取消请求
            </button>
          )}
        </div>
      )}

      {running && <div className="rs-run-steps-rail" aria-hidden="true"><span /></div>}
    </div>
  );
}
