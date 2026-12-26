// Unified Spine 3.8 animation timestamp semantics & boundary-safe keyframe resolver.
// Eliminates float32 -> integer-microsecond rounding drift across CPU evaluation, Pixi frame capture,
// setup-pose vs t=0 keyframe checks, and end-of-animation duration boundaries.

import type { SkelAnimation, SkelDoc } from './codec.ts';
import {
  createSkeletonEvaluator,
  skelAnimationDuration,
  type EvaluatedPoseSnapshot,
} from './evaluator.ts';

export const ANIMATION_SAMPLING_MODES = [
  'setup_pose',
  'before_key',
  'at_key',
  'after_key',
  'continuous',
  'animation_end',
] as const;

export type AnimationSamplingMode = (typeof ANIMATION_SAMPLING_MODES)[number];

export interface AnimationSampleTime {
  animation: string;
  sourceTimeSeconds: number;
  samplingMode: AnimationSamplingMode;
}

export type AnimationSampleBoundaryState =
  | 'ok'
  | 'setup_pose_unanimated'
  | 'at_zero_uses_setup_pose'
  | 'promoted_to_animation_end'
  | 'tight_key_exact_float'
  | 'clamped_to_range'
  | 'clamped_to_bounds';

export interface ResolveAnimationSampleOptions {
  durationSeconds: number;
  /** Optional sorted unique discrete switch keyframe timestamps (attachment / drawOrder) in seconds. */
  switchTimes?: readonly number[];
}

export interface ResolvedAnimationSampleTime {
  animation: string;
  sourceTimeSeconds: number;
  samplingMode: AnimationSamplingMode;
  effectiveMode: AnimationSamplingMode;
  applyAnimation: boolean;
  effectiveTimeSeconds: number;
  effectiveTimeMicros: number;
  durationSeconds: number;
  boundaryState: AnimationSampleBoundaryState;
  /** Deterministic cache-key token uniquely encoding the resolved animation sampling state. */
  cacheKeyToken: string;
}

function formatSampleCacheKeyToken(
  animation: string,
  effectiveMode: AnimationSamplingMode,
  applyAnimation: boolean,
  effectiveTimeSeconds: number,
): string {
  if (!applyAnimation || effectiveMode === 'setup_pose') return 'setup_pose';
  return `${animation}:${effectiveMode}:${effectiveTimeSeconds}`;
}

const SLOT_ATTACHMENT_TIMELINE = 0;
const MICROS_PER_SECOND = 1_000_000;

/** Collects sorted unique discrete switch timestamps (slot attachment & drawOrder) from a `SkelAnimation`. */
export function collectAnimationSwitchTimes(animation: SkelAnimation): number[] {
  const unique = new Set<number>();
  for (const entry of animation.drawOrder) {
    if (Number.isFinite(entry.time) && entry.time >= 0) unique.add(entry.time);
  }
  for (const slot of animation.slots) {
    for (const tl of slot.timelines) {
      if (tl.type !== SLOT_ATTACHMENT_TIMELINE) continue;
      for (const frame of tl.frames) {
        const t = frame.values[0];
        if (typeof t === 'number' && Number.isFinite(t) && t >= 0) unique.add(t);
      }
    }
  }
  return [...unique].sort((a, b) => a - b);
}

function findPrevSwitchTime(switchTimes: readonly number[] | undefined, target: number): number | undefined {
  if (!switchTimes || !switchTimes.length) return undefined;
  let prev: number | undefined;
  for (const t of switchTimes) {
    if (t < target) prev = t;
    else break;
  }
  return prev;
}

function findNextSwitchTime(switchTimes: readonly number[] | undefined, target: number): number | undefined {
  if (!switchTimes || !switchTimes.length) return undefined;
  for (const t of switchTimes) {
    if (t > target) return t;
  }
  return undefined;
}

/**
 * Resolves an `AnimationSampleTime` into an exact floating-point evaluation timestamp and animation application mode:
 * - `setup_pose`: skips animation track application completely (`applyAnimation = false`).
 * - `before_key`: at `t <= 0`, explicitly falls back to unanimated `setup_pose` (`at_zero_uses_setup_pose`);
 *   for `t > 0`, picks a microsecond strictly `< t` without crossing any earlier discrete switch keyframe.
 * - `at_key`: rounds up to microsecond (`Math.ceil(t * 1e6) / 1e6`) so float32 keyframe times never slip before the switch;
 *   promotes `t >= durationSeconds` to `animation_end` (using raw `durationSeconds` directly) and falls back to exact float
 *   if rounding up would cross the next switch keyframe or `durationSeconds`.
 * - `after_key`: picks a microsecond strictly `> t` (or exact midpoint if tight) without crossing the next switch keyframe,
 *   promoting `t >= durationSeconds` to `animation_end`.
 * - `continuous`: preserves raw double-precision `sourceTimeSeconds` clamped to `[0, durationSeconds]`.
 * - `animation_end`: directly uses raw runtime `durationSeconds` without microsecond-ceiling truncation.
 */
export function resolveAnimationSampleTime(
  sample: AnimationSampleTime,
  options: ResolveAnimationSampleOptions,
): ResolvedAnimationSampleTime {
  const durationSeconds = Number.isFinite(options.durationSeconds) && options.durationSeconds > 0
    ? options.durationSeconds
    : 0;
  const durationRoundMicros = Math.round(durationSeconds * MICROS_PER_SECOND);
  const rawSource = Number.isFinite(sample.sourceTimeSeconds) ? sample.sourceTimeSeconds : 0;
  const mode = sample.samplingMode;

  const withToken = (
    entry: Omit<ResolvedAnimationSampleTime, 'cacheKeyToken'>,
  ): ResolvedAnimationSampleTime => ({
    ...entry,
    cacheKeyToken: formatSampleCacheKeyToken(
      entry.animation,
      entry.effectiveMode,
      entry.applyAnimation,
      entry.effectiveTimeSeconds,
    ),
  });

  if (mode === 'setup_pose') {
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'setup_pose',
      applyAnimation: false,
      effectiveTimeSeconds: 0,
      effectiveTimeMicros: 0,
      durationSeconds,
      boundaryState: 'setup_pose_unanimated',
    });
  }

  if (mode === 'animation_end') {
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'animation_end',
      applyAnimation: true,
      effectiveTimeSeconds: durationSeconds,
      effectiveTimeMicros: durationRoundMicros,
      durationSeconds,
      boundaryState: 'ok',
    });
  }

  if (mode === 'before_key') {
    if (rawSource <= 0 || durationSeconds <= 0) {
      return withToken({
        animation: sample.animation,
        sourceTimeSeconds: rawSource,
        samplingMode: mode,
        effectiveMode: 'setup_pose',
        applyAnimation: false,
        effectiveTimeSeconds: 0,
        effectiveTimeMicros: 0,
        durationSeconds,
        boundaryState: 'at_zero_uses_setup_pose',
      });
    }
    const wasClamped = rawSource > durationSeconds;
    const clamped = wasClamped ? durationSeconds : rawSource;
    const prevKey = findPrevSwitchTime(options.switchTimes, clamped);
    const minAllowed = prevKey ?? 0;
    const floorMicros = Math.floor(clamped * MICROS_PER_SECOND);
    const candMicros = floorMicros / MICROS_PER_SECOND < clamped ? floorMicros : floorMicros - 1;
    const candSec = candMicros / MICROS_PER_SECOND;

    if (candSec > minAllowed && candSec < clamped) {
      return withToken({
        animation: sample.animation,
        sourceTimeSeconds: rawSource,
        samplingMode: mode,
        effectiveMode: 'before_key',
        applyAnimation: true,
        effectiveTimeSeconds: candSec,
        effectiveTimeMicros: Math.min(durationRoundMicros, Math.max(0, candMicros)),
        durationSeconds,
        boundaryState: wasClamped ? 'clamped_to_range' : 'ok',
      });
    }

    const mid = (minAllowed + clamped) / 2;
    const exactSec = mid > minAllowed && mid < clamped ? mid : minAllowed;
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'before_key',
      applyAnimation: true,
      effectiveTimeSeconds: exactSec,
      effectiveTimeMicros: Math.min(durationRoundMicros, Math.max(0, Math.floor(exactSec * MICROS_PER_SECOND))),
      durationSeconds,
      boundaryState: 'tight_key_exact_float',
    });
  }

  const wasClampedLow = rawSource < 0;
  const wasClampedHigh = rawSource > durationSeconds;
  const clamped = Math.min(Math.max(0, rawSource), durationSeconds);

  if (mode === 'continuous') {
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'continuous',
      applyAnimation: true,
      effectiveTimeSeconds: clamped,
      effectiveTimeMicros: Math.min(durationRoundMicros, Math.max(0, Math.round(clamped * MICROS_PER_SECOND))),
      durationSeconds,
      boundaryState: wasClampedLow || wasClampedHigh ? 'clamped_to_range' : 'ok',
    });
  }

  // `at_key` or `after_key`: promote end-of-animation timestamps to `animation_end` so raw float duration is preserved.
  if (durationSeconds <= 0 || clamped >= durationSeconds) {
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'animation_end',
      applyAnimation: true,
      effectiveTimeSeconds: durationSeconds,
      effectiveTimeMicros: durationRoundMicros,
      durationSeconds,
      boundaryState: wasClampedHigh ? 'clamped_to_range' : 'promoted_to_animation_end',
    });
  }

  const nextKey = findNextSwitchTime(options.switchTimes, clamped);
  const upperBound = nextKey !== undefined ? Math.min(nextKey, durationSeconds) : durationSeconds;
  const hasNextKeyGuard = nextKey !== undefined && nextKey <= durationSeconds;
  const ceilMicros = Math.ceil(clamped * MICROS_PER_SECOND);

  if (mode === 'at_key') {
    const ceilSec = ceilMicros / MICROS_PER_SECOND;
    const withinUpper = hasNextKeyGuard ? ceilSec < upperBound : ceilSec <= durationSeconds;
    if (withinUpper && ceilMicros <= durationRoundMicros) {
      return withToken({
        animation: sample.animation,
        sourceTimeSeconds: rawSource,
        samplingMode: mode,
        effectiveMode: 'at_key',
        applyAnimation: true,
        effectiveTimeSeconds: ceilSec,
        effectiveTimeMicros: ceilMicros,
        durationSeconds,
        boundaryState: wasClampedLow ? 'clamped_to_range' : 'ok',
      });
    }
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'at_key',
      applyAnimation: true,
      effectiveTimeSeconds: clamped,
      effectiveTimeMicros: Math.min(durationRoundMicros, Math.max(0, Math.round(clamped * MICROS_PER_SECOND))),
      durationSeconds,
      boundaryState: 'tight_key_exact_float',
    });
  }

  // `after_key` with `0 <= clamped < durationSeconds`
  const afterMicros = ceilMicros / MICROS_PER_SECOND > clamped ? ceilMicros : ceilMicros + 1;
  const afterSec = afterMicros / MICROS_PER_SECOND;
  const withinUpper = hasNextKeyGuard ? afterSec < upperBound : afterSec <= durationSeconds;
  if (withinUpper && afterMicros <= durationRoundMicros) {
    return withToken({
      animation: sample.animation,
      sourceTimeSeconds: rawSource,
      samplingMode: mode,
      effectiveMode: 'after_key',
      applyAnimation: true,
      effectiveTimeSeconds: afterSec,
      effectiveTimeMicros: afterMicros,
      durationSeconds,
      boundaryState: wasClampedLow ? 'clamped_to_range' : 'ok',
    });
  }

  const mid = (clamped + upperBound) / 2;
  const exactSec = mid > clamped && (hasNextKeyGuard ? mid < upperBound : mid <= durationSeconds) ? mid : clamped;
  return withToken({
    animation: sample.animation,
    sourceTimeSeconds: rawSource,
    samplingMode: mode,
    effectiveMode: 'after_key',
    applyAnimation: true,
    effectiveTimeSeconds: exactSec,
    effectiveTimeMicros: Math.min(durationRoundMicros, Math.max(0, Math.round(exactSec * MICROS_PER_SECOND))),
    durationSeconds,
    boundaryState: 'tight_key_exact_float',
  });
}

/** Evaluates `SkelDoc` using unified `AnimationSampleTime` boundary semantics. */
export function evaluateSampledPose(
  doc: SkelDoc,
  sample: AnimationSampleTime,
  options: { skinName?: string | null; switchTimes?: readonly number[] } = {},
): { pose: EvaluatedPoseSnapshot; resolved: ResolvedAnimationSampleTime } {
  const anim = doc.animations.find((a) => a.name === sample.animation);
  const durationSeconds = anim ? skelAnimationDuration(anim) : 0;
  const switchTimes = options.switchTimes ?? (anim ? collectAnimationSwitchTimes(anim) : undefined);
  const resolved = resolveAnimationSampleTime(sample, { durationSeconds, switchTimes });
  const evaluator = createSkeletonEvaluator(doc, options.skinName);
  evaluator.setToSetupPose();
  if (resolved.applyAnimation && anim) {
    evaluator.applyAnimation(sample.animation, resolved.effectiveTimeSeconds, false);
  }
  return { pose: evaluator.snapshot(), resolved };
}
