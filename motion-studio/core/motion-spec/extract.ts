// Extracts a semantic MotionSpec from an existing Spine 3.8.75 animation.
import type { SkelDoc } from '../skel/codec.ts';
import { animationDuration, normalizeAngleDeg, sampleAnimationLocalDeltas } from '../skel/timeline.ts';
import type { CoreBoneRole, RigProfile } from '../rig/types.ts';
import type { BoneEdit, Keypose, MotionSpec } from './types.ts';

const LOOP_HINT_RE = /^(?:idle|run|walk|stun|fei|stand|loop)/iu;

export function isLikelyLoopAnimation(name: string): boolean {
  return LOOP_HINT_RE.test(name);
}

/**
 * Extracts a compact semantic MotionSpec from `baseAnimationName`.
 * When `forVariant` is true, initializes an empty additive overlay so unmodified details,
 * deform curves, and draw order stay 100% faithful to the original animation.
 */
export function extractMotionSpec(
  doc: SkelDoc,
  rig: RigProfile,
  baseAnimationName: string,
  options: { targetName?: string; forVariant?: boolean; maxSamples?: number } = {},
): MotionSpec {
  const anim = doc.animations.find((a) => a.name === baseAnimationName);
  if (!anim) throw new Error(`ANIMATION_NOT_FOUND:${baseAnimationName}`);
  const duration = Math.max(1 / 30, animationDuration(anim));
  const loop = isLikelyLoopAnimation(baseAnimationName);
  const forVariant = Boolean(options.forVariant);
  const name = options.targetName ?? (forVariant ? `${baseAnimationName}_var_1` : baseAnimationName);

  const maxSamples = options.maxSamples ?? (forVariant ? 10 : Math.min(28, Math.max(8, Math.ceil(duration * 12) + 1)));
  const roleEntries = Object.entries(rig.roles).filter((e): e is [CoreBoneRole, number] => typeof e[1] === 'number');
  const keyposes: Keypose[] = [];

  for (let s = 0; s < maxSamples; s += 1) {
    const t = Number(((duration * s) / Math.max(1, maxSamples - 1)).toFixed(4));
    const locals = sampleAnimationLocalDeltas(doc, anim, t);
    const bones: BoneEdit[] = roleEntries.map(([role, boneIdx]) => {
      const l = locals[boneIdx];
      const edit: BoneEdit = {
        role,
        rotDeg: forVariant ? 0 : Number(normalizeAngleDeg(l.rotate).toFixed(2)),
      };
      if (!forVariant && (role === 'pelvis' || Math.abs(l.x) > 0.2 || Math.abs(l.y) > 0.2)) {
        edit.tx = Number(l.x.toFixed(2));
        edit.ty = Number(l.y.toFixed(2));
      }
      if (!forVariant && (Math.abs(l.scaleX - 1) > 0.01 || Math.abs(l.scaleY - 1) > 0.01)) {
        edit.sx = Number(l.scaleX.toFixed(3));
        edit.sy = Number(l.scaleY.toFixed(3));
      }
      return edit;
    });
    keyposes.push({
      time: t,
      label: s === 0 ? 'start' : s === maxSamples - 1 ? 'end' : undefined,
      easingOut: 'linear',
      bones,
    });
  }

  return {
    schemaVersion: 'motion-spec-1',
    name,
    sourceMode: forVariant ? 'variant' : 'retarget',
    baseAnimationName,
    duration,
    loop,
    lockRoot: true,
    additiveOverBase: forVariant,
    amplitudeScale: 1,
    timeWarp: [{ srcTime: 0, dstTime: 0 }, { srcTime: duration, dstTime: duration }],
    preserveBaseDeform: forVariant,
    preserveBaseSlotsAndDrawOrder: forVariant,
    beats: [
      { start: 0, end: duration, phase: loop ? 'idle' : 'burst', note: `来自原动作 ${baseAnimationName}` },
    ],
    keyposes,
    physics: [],
    notes: [],
  };
}

/** Summarizes keypose trajectories compactly for LLM prompts without dumping raw floats. */
export function summarizeAnimationForPrompt(doc: SkelDoc, rig: RigProfile, animName: string, sampleCount = 9): string {
  const anim = doc.animations.find((a) => a.name === animName);
  if (!anim) return `动作 ${animName} 不存在`;
  const dur = Math.max(1 / 30, animationDuration(anim));
  const roles: CoreBoneRole[] = [
    'pelvis', 'torso', 'chest', 'head',
    'l_upper_arm', 'l_forearm', 'l_hand',
    'r_upper_arm', 'r_forearm', 'r_hand',
    'l_thigh', 'l_shin', 'r_thigh', 'r_shin', 'weapon_root',
  ];
  const lines: string[] = [`基准动作 ${animName} | 时长 ${dur.toFixed(3)}s | 建议循环: ${isLikelyLoopAnimation(animName)}`];
  for (let s = 0; s < sampleCount; s += 1) {
    const t = (dur * s) / Math.max(1, sampleCount - 1);
    const locals = sampleAnimationLocalDeltas(doc, anim, t);
    const parts: string[] = [];
    for (const r of roles) {
      const idx = rig.roles[r];
      if (idx === undefined) continue;
      const l = locals[idx];
      if (r === 'pelvis') {
        parts.push(`pelvis(rot:${l.rotate.toFixed(1)},tx:${l.x.toFixed(1)},ty:${l.y.toFixed(1)})`);
      } else {
        parts.push(`${r}:${normalizeAngleDeg(l.rotate).toFixed(1)}`);
      }
    }
    lines.push(`  t=${t.toFixed(2)}s -> ${parts.join(' ')}`);
  }
  return lines.join('\n');
}
