// Can this template take a new weapon, and the skeleton rewrite that puts one in. Pure module.
// A weapon is replaced only when it is one image (possibly shown by several slots) held rigidly:
// fixed-image attachments keep their rotation and scale and get a new box; a mesh becomes a fixed
// image on its slot's bone, placed where its texture sat in the setup pose, and loses its deform keys.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import { readSkel, refString, writeSkel, type SkelAnimation, type SkelDoc, type SkelMesh, type SkelRegion } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  dominantBoneShare,
  fullControlBoneShare,
  meshSetupPointsInBone,
  meshWorldPoints,
  MIN_FULL_CONTROL_WEIGHT,
  setupWorldTransforms,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/pose.ts';
import { classifyParts, idleAnimationOf } from './classify.ts';
import type { PartPlacement, WeaponPlacement, WeaponTarget, WeaponTargetResult, WeaponTurn, WeaponUse } from './contracts.ts';

/** One weapon-carrying slot in a skeleton, for per-slot visibility toggles. */
export type WeaponSlotInfo = {
  slotIndex: number;
  slotName: string;
  boneName: string;
  regionName: string;
  attachmentName: string;
  label: string;
};

export { MIN_FULL_CONTROL_WEIGHT };
/** Every vertex of a rigid mesh weapon must be >= 0.98 controlled by its slot bone. */
export const MIN_RIGID_FULL_CONTROL_SHARE = 1.0;
/** Legacy alias preserved for callers importing `MIN_GRIP_SHARE`. */
export const MIN_GRIP_SHARE = MIN_RIGID_FULL_CONTROL_SHARE;
/** Setup-pose UV-to-bone affine fit error ceiling (in image pixels). */
export const MAX_FIT_ERROR_PX = 1.5;
/** Maximum allowed absolute deform keyframe offset before a weapon mesh is protected from Mesh->Region conversion. */
export const MAX_RIGID_DEFORM_OFFSET = 0.5;
/** Maximum allowed cross-animation world-space vertex residual (Spine world units) between original mesh and rigid region. */
export const MAX_MULTI_ANIM_RIGID_RESIDUAL = 1.5;

export type WeaponRigidityAudit = {
  result: WeaponTargetResult;
  regionName: string | null;
  minDominantBoneShare: number;
  minFullControlBoneShare: number;
  maxSetupFitErrorPx: number;
  deformKeyframeCount: number;
  nonZeroDeformKeyframeCount: number;
  maxDeformOffset: number;
  maxWorldResidual: number;
  worstAnimation: string | null;
};

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);
/** The atlas region an attachment shows. */
export const attachmentPath = (doc: SkelDoc, key: number, attachment: { name: number; path?: number }) =>
  refString(doc, attachment.path ?? 0) ?? refString(doc, attachment.name) ?? refString(doc, key);
function entryOf(doc: SkelDoc, use: Pick<WeaponUse, 'skin' | 'slot' | 'attachment'>) {
  const entry = doc.skins[use.skin]?.slots.find((group) => group.slot === use.slot)?.entries.find((candidate) => refString(doc, candidate.key) === use.attachment);
  if (!entry) throw new Error('RESKIN_WEAPON_ATTACHMENT_MISSING');
  return entry;
}

/** Least-squares affine map from image pixels (x right, y down) to the slot bone's space: [a, b, c, d, e, f] with x = a·px + b·py + c, y = d·px + e·py + f. */
function fitAffine(pixels: Array<[number, number]>, points: Array<[number, number]>): { affine: number[]; maxError: number } {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], rx = [0, 0, 0], ry = [0, 0, 0];
  pixels.forEach(([px, py], index) => {
    const row = [px, py, 1];
    for (let i = 0; i < 3; i += 1) { for (let j = 0; j < 3; j += 1) m[i][j] += row[i] * row[j]; rx[i] += row[i] * points[index][0]; ry[i] += row[i] * points[index][1]; }
  });
  const det3 = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const solve = (rhs: number[]) => { const d = det3(m); return [0, 1, 2].map((column) => det3(m.map((row, i) => row.map((value, j) => (j === column ? rhs[i] : value)))) / d); };
  const [a, b, c] = solve(rx), [d, e, f] = solve(ry);
  const unitsPerPixel = Math.sqrt(Math.abs(a * e - b * d)) || 1;
  let maxError = 0;
  pixels.forEach(([px, py], index) => { maxError = Math.max(maxError, Math.hypot(a * px + b * py + c - points[index][0], d * px + e * py + f - points[index][1]) / unitsPerPixel); });
  return { affine: [a, b, c, d, e, f], maxError };
}

function meshFit(doc: SkelDoc, use: Pick<WeaponUse, 'skin' | 'slot' | 'attachment'>, original: { width: number; height: number }) {
  const mesh = entryOf(doc, use).attachment as SkelMesh;
  const slotBone = doc.slots[use.slot].bone;
  const points = meshSetupPointsInBone(doc, mesh, slotBone, slotBone);
  const pixels = points.map((_, index): [number, number] => [mesh.uvs[index * 2] * original.width, mesh.uvs[index * 2 + 1] * original.height]);
  return { mesh, slotBone, ...fitAffine(pixels, points) };
}

/** The weapon image's pixels → its slot bone's space, as the template places them in the setup pose. */
export function weaponImageAffine(doc: SkelDoc, use: WeaponUse, original: { width: number; height: number }): number[] {
  const attachment = entryOf(doc, use).attachment;
  if (attachment.type === 'mesh') return meshFit(doc, use, original).affine;
  const region = attachment as SkelRegion;
  const kx = region.width / original.width * region.scaleX, ky = region.height / original.height * region.scaleY;
  const r = region.rotation * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  // local = R · (kx·(px − W/2), ky·(H/2 − py)) + (x, y)
  return [cos * kx, sin * ky, region.x - cos * kx * original.width / 2 - sin * ky * original.height / 2,
    sin * kx, -cos * ky, region.y - sin * kx * original.width / 2 + cos * ky * original.height / 2];
}

/**
 * Where and along which line the template holds its weapon: the first use's slot bone origin in the image's
 * pixels (y down), kept on the image, and the direction of the bone's x axis there (weapon bones run along
 * the shaft, unlike the outline: a whisk's hair or a fan's edge). Null when degenerate.
 */
export function weaponGrip(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }): { x: number; y: number; dirX: number; dirY: number } | null {
  const [a, b, c, d, e, f] = weaponImageAffine(doc, target.uses[0], original);
  const det = a * e - b * d;
  const x = (b * f - c * e) / det, y = (c * d - a * f) / det;
  const length = Math.hypot(e, d);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(length > 0)) return null;
  return { x: Math.min(original.width, Math.max(0, x)), y: Math.min(original.height, Math.max(0, y)), dirX: e / det / (length / Math.abs(det)), dirY: -d / det / (length / Math.abs(det)) };
}

/** Every slot that can show a weapon part, in any skin (ascending): hidden when the template is pictured without its weapon. */
export function weaponSlots(template: StaticTemplate, doc: SkelDoc): number[] {
  const regions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
  const slots = new Set<number>();
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
    const path = attachmentPath(doc, entry.key, attachment);
    if (path && regions.has(path)) slots.add(group.slot);
  }
  return [...slots].sort((a, b) => a - b);
}

const RIGHT_SIDE_PATTERN = /(?:^|[_/\d-])(?:you|right)(?=[_a-z0-9-]|$)|(?:^|[_/])y(?:shou|sho|xiaobi|dabi|bi|xiu|wuqi)|(?:^|[_-])r(?:$|[_-])/iu;
const LEFT_SIDE_PATTERN = /(?:^|[_/\d-])(?:zuo|left)(?=[_a-z0-9-]|$)|(?:^|[_/])z(?:shou|sho|xiaobi|dabi|bi|xiu|wuqi)|(?:^|[_-])l(?:$|[_-])/iu;

function inferWeaponSide(doc: SkelDoc, slotIndex: number, attachmentName: string): '右手' | '左手' | null {
  const slot = doc.slots[slotIndex];
  const names: string[] = [];
  if (slot?.name) names.push(slot.name);
  if (attachmentName) names.push(attachmentName);
  for (let at = slot?.bone ?? -1, guard = 0; at > 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    const boneName = doc.bones[at]?.name;
    if (boneName) names.push(boneName);
  }
  for (const name of names) {
    const right = RIGHT_SIDE_PATTERN.test(name), left = LEFT_SIDE_PATTERN.test(name);
    if (right && !left) return '右手';
    if (left && !right) return '左手';
  }
  return null;
}

type SlotWeaponEntry = { key: number; attachmentName: string; regionName: string };

function slotWeaponEntries(doc: SkelDoc, slotIndex: number, weaponRegions: ReadonlySet<string>): SlotWeaponEntry[] {
  const out: SlotWeaponEntry[] = [];
  const seen = new Set<string>();
  for (const skin of doc.skins) {
    const group = skin.slots.find((candidate) => candidate.slot === slotIndex);
    if (!group) continue;
    for (const entry of group.entries) {
      const attachment = entry.attachment;
      if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
      const regionName = attachmentPath(doc, entry.key, attachment);
      const attachmentName = refString(doc, entry.key) ?? refString(doc, attachment.name) ?? regionName ?? '';
      if (!regionName || !weaponRegions.has(regionName)) continue;
      const sig = `${attachmentName}\0${regionName}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({ key: entry.key, attachmentName, regionName });
    }
  }
  return out;
}

/**
 * Lists the active weapon-carrying slots in `doc` (ordered by draw order) with clear Chinese UI labels.
 * Skips animation-only auxiliary swap/drop slots (empty in setup pose and idle) unless no active weapon slot exists.
 */
export function listWeaponSlots(template: StaticTemplate, doc: SkelDoc): WeaponSlotInfo[] {
  const weaponRegions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
  if (!weaponRegions.size) return [];
  const idleName = idleAnimationOf(template);
  const idleAnim = doc.animations.find((animation) => animation.name === idleName);

  const candidates: Array<{ slotIndex: number; active: boolean; chosen: SlotWeaponEntry }> = [];
  for (let slotIndex = 0; slotIndex < doc.slots.length; slotIndex += 1) {
    const entries = slotWeaponEntries(doc, slotIndex, weaponRegions);
    if (!entries.length) continue;
    const slot = doc.slots[slotIndex];
    const setupName = refString(doc, slot.attachment);
    const setupMatch = setupName ? entries.find((entry) => entry.attachmentName === setupName) : undefined;
    const idleAttachmentTimeline = idleAnim?.slots.find((entry) => entry.slot === slotIndex)?.timelines.find((timeline) => timeline.type === 0);

    let idleMatch: SlotWeaponEntry | undefined;
    let activeInIdle = Boolean(setupMatch);
    if (idleAttachmentTimeline && idleAttachmentTimeline.frames.length) {
      activeInIdle = false;
      for (const frame of idleAttachmentTimeline.frames) {
        const frameName = refString(doc, Number(frame.values[1] ?? 0));
        const matched = frameName ? entries.find((entry) => entry.attachmentName === frameName) : undefined;
        if (matched) { idleMatch = matched; activeInIdle = true; break; }
      }
    }

    const active = Boolean(setupMatch) || activeInIdle;
    candidates.push({ slotIndex, active, chosen: setupMatch ?? idleMatch ?? entries[0] });
  }

  const selected = candidates.some((candidate) => candidate.active)
    ? candidates.filter((candidate) => candidate.active)
    : candidates;

  return selected.map(({ slotIndex, chosen }, index) => {
    const slot = doc.slots[slotIndex];
    const slotName = slot.name ?? '';
    const boneName = doc.bones[slot.bone]?.name ?? '';
    let label = '武器';
    if (selected.length > 1) {
      const side = inferWeaponSide(doc, slotIndex, chosen.attachmentName);
      const detail = side && slotName ? `${side}/${slotName}` : side || slotName;
      label = detail ? `武器 ${index + 1}（${detail}）` : `武器 ${index + 1}`;
    }
    return {
      slotIndex,
      slotName,
      boneName,
      regionName: chosen.regionName,
      attachmentName: chosen.attachmentName,
      label,
    };
  });
}

/**
 * Expands a list of hidden active weapon slot indices to also cover auxiliary animation-only weapon slots
 * (e.g. death-drop or hand-swap slots) whenever every active slot for that weapon region is hidden.
 */
export function expandHiddenWeaponSlots(template: StaticTemplate, doc: SkelDoc, slotIndices: readonly number[]): number[] {
  const hidden = new Set(slotIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < doc.slots.length));
  if (!hidden.size) return [];
  const active = listWeaponSlots(template, doc);
  const activeSet = new Set(active.map((info) => info.slotIndex));
  const activeByRegion = new Map<string, number[]>();
  for (const info of active) {
    const list = activeByRegion.get(info.regionName) ?? [];
    list.push(info.slotIndex);
    activeByRegion.set(info.regionName, list);
  }
  const fullyHiddenRegions = new Set<string>();
  for (const [regionName, indices] of activeByRegion) {
    if (indices.every((slotIndex) => hidden.has(slotIndex))) fullyHiddenRegions.add(regionName);
  }
  if (fullyHiddenRegions.size) {
    const weaponRegions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
    for (const slotIndex of weaponSlots(template, doc)) {
      if (activeSet.has(slotIndex) || hidden.has(slotIndex)) continue;
      const entries = slotWeaponEntries(doc, slotIndex, weaponRegions);
      if (entries.length && entries.every((entry) => fullyHiddenRegions.has(entry.regionName))) hidden.add(slotIndex);
    }
  }
  return [...hidden].sort((a, b) => a - b);
}

/**
 * Returns a cloned `SkelDoc` where every slot in `slotIndices` has its setup attachment cleared (`0` / null)
 * and all `SLOT_ATTACHMENT` (`type === 0`) animation timelines for that slot stripped across every animation,
 * ensuring hidden slots never pop back in during idle/walk/attack/skill/die playback.
 */
export function hideSkeletonSlots(doc: SkelDoc, slotIndices: readonly number[]): SkelDoc {
  const next = structuredClone(doc);
  const hidden = new Set(slotIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < next.slots.length));
  if (!hidden.size) return next;
  for (const slotIndex of hidden) next.slots[slotIndex].attachment = 0;
  for (const animation of next.animations) {
    for (const slotEntry of animation.slots) {
      if (hidden.has(slotEntry.slot)) {
        slotEntry.timelines = slotEntry.timelines.filter((timeline) => timeline.type !== 0);
      }
    }
    animation.slots = animation.slots.filter((slotEntry) => slotEntry.timelines.length > 0);
  }
  return next;
}

const ANATOMICAL_LIMB_FALSE_WEAPON_TOKEN_RE =
  /(?:^|[_/\d-])(?:[zy]|zuo|zou|you|left|right)?(?:xiaobi|xiaoshoubi|shoubi|dabi|shangbi|xiaotui|datui|bihou)\d*$/iu;
const EXPLICIT_REAL_WEAPON_TOKEN_RE =
  /(?:wuqi|wq|dao|jian|gong|qiang|mao|fu|chui|shan|zhang|dun|tieqiu|liantiao|tielian|jiandao)/iu;

/**
 * Returns true when a part classified into `weapon` lane by legacy heuristics is actually an anatomical
 * arm/leg/forearm-plume limb slice (e.g. `[dist] 500魔神张飞` `bm_xiaoshoubi4`, `sc1_zxiaobi`, `bihou1`, `bihou2`),
 * so `TemplateDnaV23` and `multiWeaponAssembly` never treat or amputate character limbs as weapons.
 */
export function isAnatomicalLimbFalseWeaponRegion(doc: SkelDoc, regionName: string): boolean {
  const base = regionName.split('/').at(-1) ?? regionName;
  if (EXPLICIT_REAL_WEAPON_TOKEN_RE.test(base)) return false;
  if (ANATOMICAL_LIMB_FALSE_WEAPON_TOKEN_RE.test(base)) return true;
  let skinSlotCount = 0;
  let limbSlotCount = 0;
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        if (attachmentPath(doc, entry.key, att) !== regionName) continue;
        skinSlotCount += 1;
        const slotName = doc.slots[group.slot]?.name ?? '';
        if (ANATOMICAL_LIMB_FALSE_WEAPON_TOKEN_RE.test(slotName) && !EXPLICIT_REAL_WEAPON_TOKEN_RE.test(slotName)) {
          limbSlotCount += 1;
        }
      }
    }
  }
  return skinSlotCount > 0 && limbSlotCount === skinSlotCount;
}

/**
 * Returns true when `regionName` is referenced in `doc.skins` AND actively mounted in setup pose
 * (not unconditionally cleared at `t <= 0` across every animation) or in at least one animation `SLOT_ATTACHMENT` keyframe.
 * Filters out `static_unreferenced` and `static_unmounted` dead weapon slices (e.g. `200 刀兵` `dao2`).
 */
export function isStaticMountedWeaponRegion(doc: SkelDoc, regionName: string): boolean {
  const mountedPairs = new Set<string>();
  doc.slots.forEach((slot, slotIdx) => {
    const setupAtt = refString(doc, slot.attachment);
    if (!setupAtt) return;
    const overriddenAtZeroInAllAnims = doc.animations.length > 0 && doc.animations.every((anim) => {
      const tl = anim.slots.find((s) => s.slot === slotIdx)?.timelines.find((t) => t.type === 0);
      if (!tl || !tl.frames.length) return false;
      const t0 = Number(tl.frames[0].values[0] ?? 1);
      const n0 = refString(doc, Number(tl.frames[0].values[1] ?? 0));
      return t0 <= 1e-6 && n0 !== setupAtt;
    });
    if (!overriddenAtZeroInAllAnims) mountedPairs.add(`${slotIdx}\0${setupAtt}`);
  });
  for (const anim of doc.animations) {
    for (const sl of anim.slots) {
      for (const tl of sl.timelines) {
        if (tl.type !== 0) continue;
        for (const frame of tl.frames) {
          const attName = refString(doc, Number(frame.values[1] ?? 0));
          if (attName) mountedPairs.add(`${sl.slot}\0${attName}`);
        }
      }
    }
  }
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        if (attachmentPath(doc, entry.key, att) !== regionName) continue;
        const keyName = refString(doc, entry.key);
        if (keyName && mountedPairs.has(`${group.slot}\0${keyName}`)) return true;
      }
    }
  }
  return false;
}

const RIGID_AUDIT_HZ = 15;

export function collectRigidAuditTimes(anim: SkelAnimation): number[] {
  const end = skelAnimationDuration(anim);
  const ticks = Array.from({ length: Math.floor(end * RIGID_AUDIT_HZ) + 1 }, (_, i) => i / RIGID_AUDIT_HZ);
  const groupTimes = (groups: ReadonlyArray<{ timelines: ReadonlyArray<{ frames: ReadonlyArray<{ values: readonly unknown[] }> }> }>) =>
    groups.flatMap((g) => g.timelines.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)));
  const times = new Set<number>([
    0,
    end,
    ...ticks,
    ...groupTimes(anim.bones),
    ...groupTimes(anim.slots),
    ...groupTimes(anim.paths),
    ...anim.ik.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)),
    ...anim.transform.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)),
    ...anim.deform.flatMap((d) => d.slots.flatMap((s) => s.attachments.flatMap((a) => a.frames.map((f) => f.time)))),
  ]);
  return [...times].filter((t) => Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
}

export function regionUvWorldPoint(region: SkelRegion, bone: BoneWorld, u: number, v: number): [number, number] {
  const lx = (u - 0.5) * region.width * region.scaleX;
  const ly = (0.5 - v) * region.height * region.scaleY;
  const rad = (region.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const bx = region.x + lx * cos - ly * sin;
  const by = region.y + lx * sin + ly * cos;
  return [bone.a * bx + bone.b * by + bone.worldX, bone.c * bx + bone.d * by + bone.worldY];
}

function measureMeshDeformTimelineStats(doc: SkelDoc, use: WeaponUse): {
  deformKeyframeCount: number;
  nonZeroDeformKeyframeCount: number;
  maxDeformOffset: number;
  worstDeformAnimation: string | null;
} {
  let deformKeyframeCount = 0;
  let nonZeroDeformKeyframeCount = 0;
  let maxDeformOffset = 0;
  let worstDeformAnimation: string | null = null;
  for (const anim of doc.animations) {
    for (const dSkin of anim.deform) {
      if (dSkin.skin !== use.skin) continue;
      for (const dSlot of dSkin.slots) {
        if (dSlot.slot !== use.slot) continue;
        for (const dAtt of dSlot.attachments) {
          if (refString(doc, dAtt.key) !== use.attachment) continue;
          for (const frame of dAtt.frames) {
            deformKeyframeCount += 1;
            let hasNonZero = false;
            for (const val of frame.values) {
              const abs = Math.abs(val);
              if (abs > 1e-6) hasNonZero = true;
              if (abs > maxDeformOffset) {
                maxDeformOffset = abs;
                worstDeformAnimation = anim.name;
              }
            }
            if (hasNonZero) nonZeroDeformKeyframeCount += 1;
          }
        }
      }
    }
  }
  return { deformKeyframeCount, nonZeroDeformKeyframeCount, maxDeformOffset, worstDeformAnimation };
}

function measureCrossAnimationMeshResidual(
  doc: SkelDoc,
  use: WeaponUse,
  mesh: SkelMesh,
  slotBone: number,
  convertedRegion: SkelRegion,
): { maxWorldResidual: number; worstAnimation: string | null } {
  const skinName = doc.skins[use.skin]?.isDefault
    ? 'default'
    : (refString(doc, doc.skins[use.skin]?.name ?? 0) ?? undefined);
  const evaluator = createSkeletonEvaluator(doc, skinName);
  let maxWorldResidual = 0;
  let worstAnimation: string | null = null;

  const checkPose = (bones: readonly BoneWorld[], deform: readonly number[] | null, animLabel: string) => {
    const meshPts = meshWorldPoints(mesh, slotBone, bones, deform);
    const bone = bones[slotBone];
    if (!bone) return;
    for (let i = 0; i < meshPts.length; i += 1) {
      const u = mesh.uvs[i * 2];
      const v = mesh.uvs[i * 2 + 1];
      const [rx, ry] = regionUvWorldPoint(convertedRegion, bone, u, v);
      const err = Math.hypot(meshPts[i][0] - rx, meshPts[i][1] - ry);
      if (err > maxWorldResidual) {
        maxWorldResidual = err;
        worstAnimation = animLabel;
      }
    }
  };

  evaluator.setToSetupPose();
  const setupPose = evaluator.snapshot();
  if (setupPose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) {
    checkPose(setupPose.bones, null, 'setup_pose');
  }

  for (const anim of doc.animations) {
    if (!anim.name) continue;
    for (const t of collectRigidAuditTimes(anim)) {
      evaluator.setToSetupPose();
      evaluator.applyAnimation(anim.name, t, false);
      const pose = evaluator.snapshot();
      if (!pose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) continue;
      const deform = evaluator.getDeform(use.slot, use.attachment);
      checkPose(pose.bones, deform, anim.name);
    }
  }

  return { maxWorldResidual, worstAnimation };
}

/**
 * 4-Gate Kinematic Weapon Rigidity Audit:
 * - Gate 1: Single-bone full-control weight check (`fullControlBoneShare >= 1.0` at `>= 0.98` weight) + setup affine fit (`<= 1.5px`).
 * - Gate 2: Non-zero `SkelDeform` keyframe displacement check (`max(|deform|) <= 0.5`).
 * - Gate 3: Cross-animation world-space vertex residual check (`maxWorldResidual <= 1.5` world units).
 * - Gate 4: Structural multi-part, `LinkedMesh`, and binary round-trip integrity checks.
 *
 * Only weapons passing all 4 gates may be freely reshaped (`SkelMesh -> SkelRegion`); any weapon failing Gate 1–3
 * is protected from destructive conversion and routed through `mesh_preserving_repaint`.
 */
export function auditWeaponRigidity(
  template: StaticTemplate,
  skelBytes: Uint8Array,
  options: { fullMetrics?: boolean } = {},
): WeaponRigidityAudit {
  const emptyAudit = (result: WeaponTargetResult, regionName: string | null = null): WeaponRigidityAudit => ({
    result,
    regionName,
    minDominantBoneShare: 1,
    minFullControlBoneShare: 1,
    maxSetupFitErrorPx: 0,
    deformKeyframeCount: 0,
    nonZeroDeformKeyframeCount: 0,
    maxDeformOffset: 0,
    maxWorldResidual: 0,
    worstAnimation: null,
  });

  let doc: SkelDoc;
  try { doc = readSkel(skelBytes); } catch { return emptyAudit({ ok: false, reason: 'roundtrip-mismatch' }); }
  if (!sameBytes(writeSkel(doc), skelBytes)) return emptyAudit({ ok: false, reason: 'roundtrip-mismatch' });

  const rawWeapons = [...new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName))];
  if (!rawWeapons.length) return emptyAudit({ ok: false, reason: 'no-weapon' });
  const weapons = rawWeapons.filter((candidate) => isStaticMountedWeaponRegion(doc, candidate));
  if (!weapons.length) return emptyAudit({ ok: false, reason: 'no-weapon' }, rawWeapons[0] ?? null);
  if (weapons.length > 1) return emptyAudit({ ok: false, reason: 'multi-part' });

  const regionName = weapons[0];
  const part = template.runtimeSets[0].parts.find((candidate) => candidate.regionName === regionName);
  if (!part) return emptyAudit({ ok: false, reason: 'no-weapon' }, regionName);
  const original = { width: part.region.originalWidth, height: part.region.originalHeight };

  const uses: WeaponUse[] = [];
  let linked = false;
  doc.skins.forEach((skin, skinIndex) => skin.slots.forEach((group) => group.entries.forEach((entry) => {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return;
    if (attachmentPath(doc, entry.key, attachment) !== regionName) return;
    if (attachment.type === 'linkedmesh') { linked = true; return; }
    uses.push({ skin: skinIndex, slot: group.slot, attachment: refString(doc, entry.key)!, kind: attachment.type });
  })));
  // Gate 4: A linked mesh borrowing a weapon mesh's geometry would lose it.
  const meshKeys = new Set(uses.filter((use) => use.kind === 'mesh').map((use) => `${use.slot}/${use.attachment}`));
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) linked = true;
  }
  if (linked) return emptyAudit({ ok: false, reason: 'linked-mesh' }, regionName);
  if (!uses.length) return emptyAudit({ ok: false, reason: 'no-weapon' }, regionName);

  const meshUses = uses.filter((candidate) => candidate.kind === 'mesh');
  if (!meshUses.length) {
    return emptyAudit({ ok: true, target: { regionName, uses } }, regionName);
  }

  let minDominant = 1;
  let minFullControl = 1;
  let maxFitErr = 0;
  let deformKeyframeCount = 0;
  let nonZeroDeformKeyframeCount = 0;
  let maxDeformOffset = 0;
  let maxWorldResidual = 0;
  let worstAnimation: string | null = null;
  let failureReason: 'not-rigid-grip' | 'deforming-mesh' | null = null;

  const sameSizeBox: WeaponPlacement = { width: original.width, height: original.height, offsetX: 0, offsetY: 0 };

  for (const use of meshUses) {
    const fit = meshFit(doc, use, original);
    const domShare = dominantBoneShare(fit.mesh, fit.slotBone);
    const fullShare = fullControlBoneShare(fit.mesh, fit.slotBone, MIN_FULL_CONTROL_WEIGHT);
    minDominant = Math.min(minDominant, domShare);
    minFullControl = Math.min(minFullControl, fullShare);
    maxFitErr = Math.max(maxFitErr, fit.maxError);

    // Gate 1: Full-control single-bone weight & setup-pose undistorted UV affine check.
    if (fullShare < MIN_RIGID_FULL_CONTROL_SHARE - 1e-9 || fit.maxError > MAX_FIT_ERROR_PX) {
      failureReason ??= 'not-rigid-grip';
      if (!options.fullMetrics) break;
    }

    // Gate 2: Non-zero deform keyframe check across all animations.
    const deformStats = measureMeshDeformTimelineStats(doc, use);
    deformKeyframeCount += deformStats.deformKeyframeCount;
    nonZeroDeformKeyframeCount += deformStats.nonZeroDeformKeyframeCount;
    if (deformStats.maxDeformOffset > maxDeformOffset) {
      maxDeformOffset = deformStats.maxDeformOffset;
      worstAnimation ??= deformStats.worstDeformAnimation;
    }
    if (deformStats.maxDeformOffset > MAX_RIGID_DEFORM_OFFSET) {
      failureReason ??= 'deforming-mesh';
      if (!options.fullMetrics) break;
    }

    // Gate 3: Cross-animation multi-pose world-space vertex residual check against simulated rigid RegionAttachment.
    const [simRegion] = weaponRegions(doc, { regionName, uses: [use] }, original, sameSizeBox, null);
    const residual = measureCrossAnimationMeshResidual(doc, use, fit.mesh, fit.slotBone, simRegion);
    if (residual.maxWorldResidual > maxWorldResidual) {
      maxWorldResidual = residual.maxWorldResidual;
      worstAnimation = residual.worstAnimation ?? worstAnimation;
    }
    if (residual.maxWorldResidual > MAX_MULTI_ANIM_RIGID_RESIDUAL) {
      failureReason ??= deformStats.maxDeformOffset > MAX_RIGID_DEFORM_OFFSET ? 'deforming-mesh' : 'not-rigid-grip';
      if (!options.fullMetrics) break;
    }
  }

  const result: WeaponTargetResult = failureReason
    ? { ok: false, reason: failureReason }
    : { ok: true, target: { regionName, uses } };

  return {
    result,
    regionName,
    minDominantBoneShare: minDominant,
    minFullControlBoneShare: minFullControl,
    maxSetupFitErrorPx: maxFitErr,
    deformKeyframeCount,
    nonZeroDeformKeyframeCount,
    maxDeformOffset,
    maxWorldResidual,
    worstAnimation,
  };
}

export function analyzeWeaponTarget(template: StaticTemplate, skelBytes: Uint8Array): WeaponTargetResult {
  return auditWeaponRigidity(template, skelBytes).result;
}

/** Gives a fixed-image attachment the box of a picture of another size and place (in the original picture's pixels). */
export function resizeRegionAttachment(region: SkelRegion, original: { width: number; height: number }, placement: PartPlacement): void {
  const kx = region.width / original.width, ky = region.height / original.height;
  const dx = (placement.offsetX + placement.width / 2 - original.width / 2) * kx * region.scaleX, dy = (original.height / 2 - placement.offsetY - placement.height / 2) * ky * region.scaleY;
  const r = region.rotation * Math.PI / 180;
  region.x += dx * Math.cos(r) - dy * Math.sin(r);
  region.y += dx * Math.sin(r) + dy * Math.cos(r);
  region.width *= placement.width / original.width;
  region.height *= placement.height / original.height;
}

/** The fixed image each use of the weapon becomes, in their order, with a picture of `placement`'s size and place, turned when `turn` says so. */
export function weaponRegions(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }, placement: WeaponPlacement, turn: WeaponTurn | null = null): SkelRegion[] {
  const centerX = placement.offsetX + placement.width / 2, centerY = placement.offsetY + placement.height / 2;
  const affines = target.uses.map((use) => weaponImageAffine(doc, use, original)), mirrors = ([a, b, , d, e]: number[]) => a * e - b * d > 0;
  let degrees = turn?.degrees ?? 0;
  if (degrees) {
    // Clockwise for the one who looks at it, also when the hand is mirrored.
    const bone = setupWorldTransforms(doc)[doc.slots[target.uses[0].slot].bone];
    if (mirrors(affines[0]) !== bone.a * bone.d - bone.b * bone.c < 0) degrees = -degrees;
  }
  return target.uses.map((use, index) => {
    const attachment = entryOf(doc, use).attachment, affine = affines[index], [a, b, c, d, e, f] = affine;
    let region: SkelRegion;
    if (attachment.type === 'region') { region = { ...attachment }; resizeRegionAttachment(region, original, placement); }
    else {
      const mesh = attachment as SkelMesh;
      // Image +x is (a, d) per pixel; image up is −(b, e) per pixel.
      const rotation = Math.atan2(d, a);
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      const scaleX = Math.hypot(a, d);
      const scaleY = -b * -sin + -e * cos; // the up vector expressed along the rotated y axis (negative when mirrored)
      region = {
        type: 'region', name: mesh.name, path: mesh.path, rotation: rotation * 180 / Math.PI,
        x: a * centerX + b * centerY + c, y: d * centerX + e * centerY + f,
        scaleX, scaleY, width: placement.width, height: placement.height, color: mesh.color,
      };
    }
    if (!turn || !degrees) return region;
    // The picture's y points down and the bone's up, so clockwise on the picture is clockwise there too unless the picture is mirrored.
    const angle = mirrors(affine) ? degrees : -degrees, r = angle * Math.PI / 180, px = a * turn.x + b * turn.y + c, py = d * turn.x + e * turn.y + f, dx = region.x - px, dy = region.y - py;
    return { ...region, rotation: region.rotation + angle, x: px + dx * Math.cos(r) - dy * Math.sin(r), y: py + dx * Math.sin(r) + dy * Math.cos(r) };
  });
}

/** A new skeleton document with the weapon image replaced by one of `placement`'s size and place, turned when `turn` says so. */
export function replaceWeapon(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }, placement: WeaponPlacement, turn: WeaponTurn | null = null): SkelDoc {
  const next = structuredClone(doc), regions = weaponRegions(doc, target, original, placement, turn);
  for (const [index, use] of target.uses.entries()) {
    const entry = entryOf(next, use), wasMesh = entry.attachment.type !== 'region';
    entry.attachment = regions[index];
    if (wasMesh) for (const animation of next.animations) {
      for (const deform of animation.deform) {
        if (deform.skin !== use.skin) continue;
        for (const slot of deform.slots) if (slot.slot === use.slot) slot.attachments = slot.attachments.filter((attachment) => refString(next, attachment.key) !== use.attachment);
        deform.slots = deform.slots.filter((slot) => slot.attachments.length);
      }
      animation.deform = animation.deform.filter((deform) => deform.slots.length);
    }
  }
  return next;
}
