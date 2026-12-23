// Applies incremental MotionPatch edits cleanly to a MotionSpec (for variants & AI self-review loops).
import type { BoneEdit, Keypose, MotionPatch, MotionSpec, PoseDeltaPatch } from './types.ts';

function smoothBell(t: number, start: number, end: number): number {
  if (end <= start) return Math.abs(t - start) < 1e-3 ? 1 : 0;
  if (t < start || t > end) return 0;
  const u = (t - start) / (end - start);
  // Smooth raised-cosine bell peaking at center (u = 0.5).
  return 0.5 * (1 - Math.cos(Math.PI * 2 * u));
}

function addDeltaToKeypose(kp: Keypose, delta: PoseDeltaPatch): void {
  const w = smoothBell(kp.time, delta.startTime, delta.endTime);
  if (w < 1e-4) return;
  let edit: BoneEdit | undefined = kp.bones.find((b) => b.role === delta.role);
  if (!edit) {
    edit = { role: delta.role, rotDeg: 0 };
    kp.bones.push(edit);
  }
  edit.rotDeg = Number((edit.rotDeg + delta.addRotDeg * w).toFixed(2));
  if (delta.addTx !== undefined) edit.tx = Number(((edit.tx ?? 0) + delta.addTx * w).toFixed(2));
  if (delta.addTy !== undefined) edit.ty = Number(((edit.ty ?? 0) + delta.addTy * w).toFixed(2));
}

/**
 * Ensures dense keyposes exist inside every poseDelta time window so smooth bell edits
 * register cleanly even when the base spec only had sparse poses.
 */
function ensureKeyposesForDeltas(keyposes: Keypose[], deltas: PoseDeltaPatch[], duration: number): Keypose[] {
  const existing = keyposes.map((kp) => ({
    ...kp,
    bones: kp.bones.map((b) => ({ ...b })),
    ...(kp.ikGoals ? { ikGoals: kp.ikGoals.map((g) => ({ ...g })) } : {}),
  }));
  const times = new Set<number>(existing.map((k) => Number(k.time.toFixed(3))));
  const extraTimes: number[] = [];
  for (const d of deltas) {
    const mid = (d.startTime + d.endTime) * 0.5;
    for (const candidate of [d.startTime, (d.startTime + mid) * 0.5, mid, (mid + d.endTime) * 0.5, d.endTime]) {
      const clamped = Math.max(0, Math.min(duration, Number(candidate.toFixed(3))));
      const near = [...times].some((t) => Math.abs(t - clamped) < 0.025);
      if (!near) {
        times.add(clamped);
        extraTimes.push(clamped);
      }
    }
  }
  for (const t of extraTimes) {
    // Interpolate bone edits linearly from neighbor keyposes (or zero for additive specs).
    const sorted = existing.sort((a, b) => a.time - b.time);
    let left = sorted[0];
    let right = sorted[sorted.length - 1];
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (sorted[i].time <= t && sorted[i + 1].time >= t) {
        left = sorted[i];
        right = sorted[i + 1];
        break;
      }
    }
    const u = right.time - left.time > 1e-5 ? (t - left.time) / (right.time - left.time) : 0;
    const roleSet = new Set([...left.bones.map((b) => b.role), ...right.bones.map((b) => b.role)]);
    const bones: BoneEdit[] = [...roleSet].map((role) => {
      const lb = left.bones.find((b) => b.role === role);
      const rb = right.bones.find((b) => b.role === role);
      const edit: BoneEdit = {
        role,
        rotDeg: Number((((lb?.rotDeg ?? 0) * (1 - u)) + ((rb?.rotDeg ?? 0) * u)).toFixed(2)),
      };
      if (lb?.tx !== undefined || rb?.tx !== undefined) {
        edit.tx = Number((((lb?.tx ?? 0) * (1 - u)) + ((rb?.tx ?? 0) * u)).toFixed(2));
      }
      if (lb?.ty !== undefined || rb?.ty !== undefined) {
        edit.ty = Number((((lb?.ty ?? 0) * (1 - u)) + ((rb?.ty ?? 0) * u)).toFixed(2));
      }
      return edit;
    });
    existing.push({ time: t, easingOut: 'linear', bones });
  }
  return existing.sort((a, b) => a.time - b.time);
}

export function applyMotionPatch(base: MotionSpec, patch: MotionPatch): MotionSpec {
  const next: MotionSpec = structuredClone(base);
  const oldDuration = base.duration;

  if (patch.newDuration !== undefined && patch.newDuration > 0.2) {
    const scale = patch.newDuration / Math.max(1e-4, oldDuration);
    next.duration = patch.newDuration;
    if (!patch.replaceKeyposes) {
      next.keyposes = next.keyposes.map((kp) => ({ ...kp, time: Number((kp.time * scale).toFixed(4)) }));
    }
    next.beats = next.beats.map((b) => ({
      ...b,
      start: Number((b.start * scale).toFixed(4)),
      end: Number((b.end * scale).toFixed(4)),
    }));
    if (next.timeWarp.length >= 2 && !patch.timeWarp) {
      next.timeWarp = next.timeWarp.map((p) => ({ srcTime: p.srcTime, dstTime: Number((p.dstTime * scale).toFixed(4)) }));
    }
  }

  if (patch.timeWarp && patch.timeWarp.length >= 2) {
    next.timeWarp = patch.timeWarp.slice().sort((a, b) => a.srcTime - b.srcTime);
    const maxDst = next.timeWarp[next.timeWarp.length - 1].dstTime;
    if (maxDst >= 0.25 && patch.newDuration === undefined) next.duration = maxDst;
  }

  if (patch.amplitudeScale !== undefined) {
    next.amplitudeScale = patch.amplitudeScale;
  }

  if (patch.replaceKeyposes && patch.replaceKeyposes.length >= 2) {
    next.keyposes = structuredClone(patch.replaceKeyposes).sort((a, b) => a.time - b.time);
  } else if (patch.poseDeltas && patch.poseDeltas.length) {
    next.keyposes = ensureKeyposesForDeltas(next.keyposes, patch.poseDeltas, next.duration);
    for (const kp of next.keyposes) {
      for (const delta of patch.poseDeltas) {
        addDeltaToKeypose(kp, delta);
      }
    }
  }

  if (patch.physics && patch.physics.length) {
    next.physics = structuredClone(patch.physics);
  }
  if (patch.notes && patch.notes.length) {
    next.notes = [...next.notes, ...patch.notes].slice(-16);
  }
  if (patch.summary) {
    next.notes = [...next.notes, patch.summary].slice(-16);
  }
  return next;
}
