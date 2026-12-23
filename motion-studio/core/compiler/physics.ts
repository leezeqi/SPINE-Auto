// Deterministic spring-damper secondary physics solver for hair, sleeves, robes, and weapon tails.
// Supports periodic warm-up so looping animations wrap cleanly with zero seam snap.
import type { SkelDoc } from '../skel/codec.ts';
import type { RigProfile, SecondaryChain } from '../rig/types.ts';
import type { PhysicsOverride } from '../motion-spec/types.ts';
import type { BonePoseLocal } from '../skel/timeline.ts';
import { evaluateBoneWorldSingle, evaluateWorldTransforms, FRAME_DT, normalizeAngleDeg, worldAngleOf } from '../skel/timeline.ts';

export type PhysicsPostTune = {
  elasticity: number; // 0 = off/pure base, 1 = default, up to 2 = bouncy
  lagScale: number;   // 0..2
  breezeAmp?: number; // extra idle wind deg
};

function matchOverride(chain: SecondaryChain, overrides: PhysicsOverride[]): PhysicsOverride | undefined {
  return overrides.find((o) => o.chainId === chain.id) ?? overrides.find((o) => o.kind === chain.kind);
}

/**
 * Simulates all secondary chains over `sampledLocals` (one entry per 30fps frame in [0..frameCount-1]).
 * Modifies `sampledLocals` in-place (preserving base shape as equilibrium when `blendMode === 'additive'`).
 */
export function bakeSecondaryPhysics(
  doc: SkelDoc,
  rig: RigProfile,
  sampledLocals: BonePoseLocal[][],
  options: {
    loop: boolean;
    overrides: PhysicsOverride[];
    postTune?: PhysicsPostTune;
    additiveOverBase?: boolean;
  },
): void {
  const frameCount = sampledLocals.length;
  if (frameCount < 2 || !rig.secondaryChains.length) return;
  const elasticity = options.postTune?.elasticity ?? 1;
  const globalLag = options.postTune?.lagScale ?? 1;
  if (elasticity <= 0.01) return;

  const extraBreeze = options.postTune?.breezeAmp ?? 0;
  const dt = FRAME_DT;
  const warmCycles = options.loop ? 2 : 0;
  const totalSteps = (warmCycles + 1) * frameCount;

  // Precompute frame-by-frame base world transforms for parent bones.
  const baseWorlds = sampledLocals.map((locals) => evaluateWorldTransforms(doc, locals));
  const duration = (frameCount - 1) * dt;

  for (const chain of rig.secondaryChains) {
    if (!chain.bones.length) continue;
    const ov = matchOverride(chain, options.overrides);
    const stiffness = Math.max(0.04, Math.min(0.95, chain.stiffness * (ov?.stiffnessScale ?? 1)));
    const damping = Math.max(0.05, Math.min(0.95, chain.damping * (ov?.dampingScale ?? 1)));
    const lagGain = Math.max(0, Math.min(3, chain.lagGain * (ov?.lagScale ?? 1) * globalLag * elasticity));
    const breezeAmp = ((ov?.breezeAmp ?? (chain.kind === 'hair' || chain.kind === 'weapon_tail' ? 2.5 : 1.2)) + extraBreeze) * elasticity;
    const breezeFreq = ov?.breezeFreq ?? (options.loop ? Math.max(1, Math.round(duration)) / Math.max(0.5, duration) : 1.2);
    const maxAngle = chain.maxAngleDeg * Math.max(0.5, Math.min(2, elasticity));

    // Per-link angular offset state (deg) relative to equilibrium local rotate.
    const angles = new Array<number>(chain.bones.length).fill(0);
    const vels = new Array<number>(chain.bones.length).fill(0);
    const recorded: number[][] = Array.from({ length: frameCount }, () => new Array<number>(chain.bones.length).fill(0));

    let prevParentAngle = 0;
    let prevParentX = 0;
    let prevParentY = 0;
    let prevVx = 0;
    let prevVy = 0;
    let initialized = false;

    for (let step = 0; step < totalSteps; step += 1) {
      const fIdx = step % frameCount;
      const t = step * dt;
      const parentIdx = doc.bones[chain.bones[0]].parent;
      const parentW = parentIdx >= 0 ? baseWorlds[fIdx][parentIdx] : { a: 1, b: 0, c: 0, d: 1, worldX: 0, worldY: 0 };
      const parentAngle = worldAngleOf(parentW);
      const px = parentW.worldX;
      const py = parentW.worldY;

      let parentAngVel = 0;
      let parentAx = 0;
      let parentAy = 0;
      if (initialized) {
        parentAngVel = normalizeAngleDeg(parentAngle - prevParentAngle) / dt;
        const vx = (px - prevParentX) / dt;
        const vy = (py - prevParentY) / dt;
        parentAx = (vx - prevVx) / dt;
        parentAy = (vy - prevVy) / dt;
        prevVx = vx;
        prevVy = vy;
      }
      prevParentAngle = parentAngle;
      prevParentX = px;
      prevParentY = py;
      initialized = true;

      // Clamp extreme spikes (e.g. loop wrap if any).
      const clampedAngVel = Math.max(-450, Math.min(450, parentAngVel));
      const clampedAx = Math.max(-1800, Math.min(1800, parentAx));
      const clampedAy = Math.max(-1800, Math.min(1800, parentAy));

      const k = stiffness * 220;
      const c = damping * 24;

      for (let j = 0; j < chain.bones.length; j += 1) {
        const waveFactor = 0.65 + j * 0.25;
        const phaseLag = j * 0.55;
        const angularFreq = options.loop
          ? (Math.PI * 2 * Math.max(1, Math.round(duration * breezeFreq))) / Math.max(dt, frameCount * dt)
          : Math.PI * 2 * breezeFreq;
        const breeze = breezeAmp * waveFactor * Math.sin(angularFreq * t - phaseLag);

        // Inertial lag opposes parent angular & horizontal acceleration.
        const inertial =
          (-clampedAngVel * 0.045 * lagGain * (0.6 + j * 0.18))
          + (clampedAx * 0.014 * lagGain * (chain.gravity >= 0 ? 1 : -1))
          + (clampedAy * 0.004 * lagGain * (j % 2 === 0 ? 1 : 0.7));
        const inherit = j > 0 ? angles[j - 1] * 0.28 : 0;
        const target = Math.max(-maxAngle, Math.min(maxAngle, breeze + inertial + inherit));

        const acc = (target - angles[j]) * k - vels[j] * c;
        vels[j] += acc * dt;
        angles[j] = Math.max(-maxAngle * 1.25, Math.min(maxAngle * 1.25, angles[j] + vels[j] * dt));
      }

      if (step >= warmCycles * frameCount) {
        for (let j = 0; j < chain.bones.length; j += 1) {
          recorded[fIdx][j] = angles[j];
        }
      }
    }

    // For loops, softly blend any tiny residual seam difference at frameCount-1 -> 0.
    if (options.loop && frameCount > 3) {
      for (let j = 0; j < chain.bones.length; j += 1) {
        const seam = recorded[frameCount - 1][j] - recorded[0][j];
        const blendLen = Math.min(5, Math.floor(frameCount / 3));
        for (let b = 0; b < blendLen; b += 1) {
          const w = (b + 1) / blendLen;
          recorded[frameCount - 1 - (blendLen - 1 - b)][j] -= seam * w * w;
        }
      }
    }

    // Apply physics deltas onto sampled locals.
    for (let f = 0; f < frameCount; f += 1) {
      for (let j = 0; j < chain.bones.length; j += 1) {
        const boneIdx = chain.bones[j];
        const delta = recorded[f][j];
        if (options.additiveOverBase) {
          sampledLocals[f][boneIdx].rotate += delta * 0.65;
        } else {
          sampledLocals[f][boneIdx].rotate += delta;
        }
      }
    }
    // Keep world array fresh only if needed downstream.
    void evaluateBoneWorldSingle;
  }
}
