import { useEffect, type Dispatch, type SetStateAction } from 'react';

export function usePlaybackClock({
  playing,
  playSpeed,
  loopOverride,
  maxPlayDur,
  setTimeSec,
}: {
  playing: boolean;
  playSpeed: number;
  loopOverride: boolean;
  maxPlayDur: number;
  setTimeSec: Dispatch<SetStateAction<number>>;
}) {
  // Single shared playback clock keeps both viewports and the timeline slider in lockstep.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;
      setTimeSec((prev) => {
        const next = prev + dt * playSpeed;
        if (loopOverride) return maxPlayDur > 0.05 ? next % maxPlayDur : 0;
        if (next >= maxPlayDur) return 0; // Restart cleanly so non-loop actions stay inspectable while playing.
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, playSpeed, loopOverride, maxPlayDur, setTimeSec]);
}
