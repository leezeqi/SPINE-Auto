// Cross-template motion retargeting: normalizes a source animation into target rig proportions.
import type { SkelDoc } from '../skel/codec.ts';
import type { CoreBoneRole, RigProfile } from '../rig/types.ts';
import { extractMotionSpec } from '../motion-spec/extract.ts';
import type { MotionSpec } from '../motion-spec/types.ts';

export type RetargetOptions = {
  targetName: string;
  mirrorX?: boolean;
  amplitudeScale?: number;
};

/**
 * Extracts `sourceAnimName` from `sourceDoc` and retargets core bone trajectories onto `targetRig`.
 * Secondary chains (hair/robes/weapon tail) are intentionally dropped and re-simulated by the target's physics.
 */
export function retargetMotion(
  sourceDoc: SkelDoc,
  sourceRig: RigProfile,
  sourceAnimName: string,
  targetRig: RigProfile,
  options: RetargetOptions,
): MotionSpec {
  const raw = extractMotionSpec(sourceDoc, sourceRig, sourceAnimName, {
    targetName: options.targetName,
    forVariant: false,
    maxSamples: 22,
  });

  const pelvisRatio = targetRig.pelvisHeight / Math.max(20, sourceRig.pelvisHeight);
  const autoMirror = options.mirrorX ?? (sourceRig.facing !== targetRig.facing);
  const mirrorSign = autoMirror ? -1 : 1;

  const swapRole = (role: CoreBoneRole): CoreBoneRole => {
    if (!autoMirror) return role;
    if (role.startsWith('l_')) return (`r_${role.slice(2)}`) as CoreBoneRole;
    if (role.startsWith('r_')) return (`l_${role.slice(2)}`) as CoreBoneRole;
    return role;
  };

  const retargetedKeyposes = raw.keyposes.map((kp) => ({
    ...kp,
    bones: kp.bones
      .map((edit) => {
        const mappedRole = swapRole(edit.role);
        if (targetRig.roles[mappedRole] === undefined) return null;
        return {
          role: mappedRole,
          rotDeg: Number((edit.rotDeg * mirrorSign).toFixed(2)),
          ...(edit.tx !== undefined ? { tx: Number((edit.tx * pelvisRatio * mirrorSign).toFixed(2)) } : {}),
          ...(edit.ty !== undefined ? { ty: Number((edit.ty * pelvisRatio).toFixed(2)) } : {}),
          ...(edit.sx !== undefined ? { sx: edit.sx } : {}),
          ...(edit.sy !== undefined ? { sy: edit.sy } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null),
  }));

  return {
    schemaVersion: 'motion-spec-1',
    name: options.targetName,
    sourceMode: 'retarget',
    baseAnimationName: null,
    duration: raw.duration,
    loop: raw.loop,
    lockRoot: true,
    additiveOverBase: false,
    amplitudeScale: options.amplitudeScale ?? 1,
    timeWarp: [],
    preserveBaseDeform: false,
    preserveBaseSlotsAndDrawOrder: false,
    beats: [
      { start: 0, end: raw.duration, phase: raw.loop ? 'idle' : 'burst', note: `迁自 ${sourceRig.templateId} · ${sourceAnimName}（比例系数 ${pelvisRatio.toFixed(2)}）` },
    ],
    keyposes: retargetedKeyposes,
    physics: [],
    notes: [
      `从模板 ${sourceRig.templateId} 的 ${sourceAnimName} 迁移，骨盆高度比 ${pelvisRatio.toFixed(2)}${autoMirror ? '，已自动左右镜像' : ''}`,
      '次级物理链（头发/衣袖/裙摆/武器尾毛）将按目标骨架物理自动重新烘焙',
    ],
  };
}
