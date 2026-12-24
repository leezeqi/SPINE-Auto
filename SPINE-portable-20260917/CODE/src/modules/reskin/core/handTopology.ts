// Deterministic skeleton-graph & animation-liveness analyzer for character hands and weapon grips.
// Pure module: zero DOM or bare npm dependencies so Node 24 smoke tests run directly.

import type { StaticTemplate, TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc, SkelTimeline } from '../skel/codec.ts';
import { refString } from '../skel/codec.ts';
import { evaluateAnimationPose, evaluateSetupWorldTransforms, resolveLinkedMeshParent, toBoneLocal, type BoneWorld } from '../skel/pose.ts';
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import { isJointAnchor } from './bodyParts.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type { PartPlacement } from './contracts.ts';
import { attachmentPath, weaponSlots } from './weaponSkeleton.ts';
import { partUses } from './widenSkeleton.ts';

export type HandGripRole = 'free_hand' | 'single_grip' | 'dual_grip_back' | 'dual_grip_front';
export type ScreenSide = 'left' | 'center' | 'right';

export type LiveAttachmentUse = {
  skinIndex: number;
  slotIndex: number;
  slotName: string;
  boneIndex: number;
  attachmentKey: string;
  attachmentName: string;
  regionName: string;
  blendMode: number;
  inIdle: boolean;
  inSetup: boolean;
  inAnyAnimation: boolean;
  isLive: boolean;
};

export type LiveAttachmentIndex = {
  allUsesOf: (regionName: string) => LiveAttachmentUse[];
  effectiveUsesOf: (regionName: string) => LiveAttachmentUse[];
  primaryUseOf: (regionName: string) => LiveAttachmentUse | undefined;
  liveWeaponSlots: Set<number>;
  idleActiveWeaponSlots: Set<number>;
};

export type HandRegionInfo = {
  regionName: string;
  side: 'left' | 'right' | null;
  role: HandGripRole;
  boneIndex: number;
  primarySlotIndex: number;
  idleActive: boolean;
  screenSide: ScreenSide | null;
  partnerRegions: string[];
  weaponSlotIndices: number[];
};

const RIGHT_SIDE_RE = /(?:^|[_/\d-])(?:you|yuoyi|right)(?=[_a-z0-9-]|$)|(?:^|[_/])y(?:shou|sho|zhi|wan|huwan|xiaobi|dabi|bi)|(?:shou|zhi|xb|db)y\d*$/iu;
const LEFT_SIDE_RE = /(?:^|[_/\d-])(?:zuo|zou|left)(?=[_a-z0-9-]|$)|(?:^|[_/])z(?:shou|sho|zhi|wan|huwan|xiaobi|dabi|bi)|(?:shou|zhi|xb|db)z\d*$/iu;
const NON_HAND_REGION_RE = /jiao|xie|foot|boot|shoe|biao\d|huzi/iu;
const LEG_BONE_RE = /tui|jiao|xie|leg|thigh|shin|calf|foot|boot|ankle|knee/iu;

function inferSideFromStrings(names: readonly (string | null | undefined)[]): 'left' | 'right' | null {
  for (const raw of names) {
    if (!raw) continue;
    const base = raw.split('/').at(-1) ?? raw;
    const stripped = base.replace(/^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|b|bk|back|bei|c|alt|s|z_z|z|ce)_+/iu, '');
    for (const candidate of [stripped, base]) {
      const isR = RIGHT_SIDE_RE.test(candidate);
      const isL = LEFT_SIDE_RE.test(candidate);
      if (isR && !isL) return 'right';
      if (isL && !isR) return 'left';
    }
  }
  return null;
}

function boneAncestors(doc: SkelDoc, startBone: number): number[] {
  const out: number[] = [];
  for (let at = startBone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    out.push(at);
  }
  return out;
}

/**
 * Scans setup state, the canonical `idleAnimation` frame, and every animation's `SLOT_ATTACHMENT` (`type === 0`)
 * timeline so dead leftover attachments (never shown in any animation) cannot pollute hand/limb side detection or
 * trigger false weapon-grip locks.
 */
export function buildLiveAttachmentIndex(
  doc: SkelDoc,
  idleAnimation?: string,
  idleReferenceTime = 0,
  weaponRegions?: ReadonlySet<string>,
): LiveAttachmentIndex {
  const idleEval = idleAnimation && doc.animations.some((a) => a.name === idleAnimation)
    ? evaluateAnimationPose(doc, idleAnimation, idleReferenceTime, { loop: false })
    : null;

  const idleActive = new Map<number, string>();
  if (idleEval) {
    for (const activeSlot of idleEval.activeSlots) {
      idleActive.set(activeSlot.slot, activeSlot.attachment);
    }
  } else {
    doc.slots.forEach((slot, idx) => {
      const name = refString(doc, slot.attachment);
      if (name) idleActive.set(idx, name);
    });
  }

  const animActivated = new Map<number, Set<string>>();
  for (const anim of doc.animations) {
    for (const slotEntry of anim.slots) {
      for (const tl of slotEntry.timelines) {
        if (tl.type !== 0) continue;
        let set = animActivated.get(slotEntry.slot);
        if (!set) {
          set = new Set<string>();
          animActivated.set(slotEntry.slot, set);
        }
        for (const frame of tl.frames) {
          const attName = refString(doc, Number(frame.values[1] ?? 0));
          if (attName) set.add(attName);
        }
      }
    }
  }

  // Precompute whether a slot's setup attachment stays unkeyed (or delayed past t=0) in at least one animation.
  const animCount = doc.animations.length;
  const setupShownBySlot = new Map<number, boolean>();
  const isSetupShownInAnyAnim = (slotIdx: number): boolean => {
    const cached = setupShownBySlot.get(slotIdx);
    if (cached !== undefined) return cached;
    if (animCount === 0) {
      setupShownBySlot.set(slotIdx, true);
      return true;
    }
    let shown = false;
    for (const anim of doc.animations) {
      const slotEntry = anim.slots.find((s) => s.slot === slotIdx);
      const tl = slotEntry?.timelines.find((t) => t.type === 0);
      if (!tl || tl.frames.length === 0 || Number(tl.frames[0].values[0]) > 0) {
        shown = true;
        break;
      }
    }
    setupShownBySlot.set(slotIdx, shown);
    return shown;
  };

  const usesByRegion = new Map<string, LiveAttachmentUse[]>();
  const liveWeaponSlots = new Set<number>();
  const idleActiveWeaponSlots = new Set<number>();

  for (let skinIndex = 0; skinIndex < doc.skins.length; skinIndex += 1) {
    const skin = doc.skins[skinIndex];
    for (const group of skin.slots) {
      const slotObj = doc.slots[group.slot];
      if (!slotObj) continue;
      const slotName = slotObj.name ?? '';
      const boneIndex = slotObj.bone;
      const setupName = refString(doc, slotObj.attachment);
      const idleNameForSlot = idleActive.get(group.slot);
      const animSet = animActivated.get(group.slot);

      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (!regionName) continue;
        const attachmentKey = refString(doc, entry.key) ?? '';
        const attachmentName = refString(doc, att.name) ?? attachmentKey;
        const matches = (candidate: string | null | undefined): boolean => (
          Boolean(candidate && (candidate === attachmentKey || candidate === attachmentName))
        );
        const inIdle = matches(idleNameForSlot);
        const inSetup = matches(setupName);
        const inAnyAnimation = animSet ? [...animSet].some(matches) : false;
        const setupShownInAnyAnim = inSetup && isSetupShownInAnyAnim(group.slot);
        const isLive = inIdle || inAnyAnimation || setupShownInAnyAnim;

        const use: LiveAttachmentUse = {
          skinIndex,
          slotIndex: group.slot,
          slotName,
          boneIndex,
          attachmentKey,
          attachmentName,
          regionName,
          blendMode: slotObj.blendMode,
          inIdle,
          inSetup,
          inAnyAnimation,
          isLive,
        };

        const list = usesByRegion.get(regionName);
        if (list) list.push(use);
        else usesByRegion.set(regionName, [use]);

        if (weaponRegions?.has(regionName)) {
          if (isLive) liveWeaponSlots.add(group.slot);
          if (inIdle) idleActiveWeaponSlots.add(group.slot);
        }
      }
    }
  }

  const allUsesOf = (regionName: string): LiveAttachmentUse[] => usesByRegion.get(regionName) ?? [];

  const effectiveUsesOf = (regionName: string): LiveAttachmentUse[] => {
    const all = allUsesOf(regionName);
    const live = all.filter((u) => u.isLive);
    return live.length > 0 ? live : all;
  };

  const pickBetter = (a: LiveAttachmentUse, b: LiveAttachmentUse): LiveAttachmentUse => {
    const score = (u: LiveAttachmentUse) => (
      (u.inIdle ? 4 : 0)
      + (u.blendMode === 0 ? 2 : 0)
      + (u.isLive ? 1 : 0)
    );
    const sa = score(a), sb = score(b);
    if (sb !== sa) return sb > sa ? b : a;
    if (a.skinIndex !== b.skinIndex) return a.skinIndex <= b.skinIndex ? a : b;
    return a.slotIndex <= b.slotIndex ? a : b;
  };

  const primaryUseOf = (regionName: string): LiveAttachmentUse | undefined => {
    const eff = effectiveUsesOf(regionName);
    if (!eff.length) return undefined;
    let best = eff[0];
    for (let i = 1; i < eff.length; i += 1) {
      best = pickBetter(best, eff[i]);
    }
    return best;
  };

  return {
    allUsesOf,
    effectiveUsesOf,
    primaryUseOf,
    liveWeaponSlots,
    idleActiveWeaponSlots,
  };
}

type WeaponSlotMeta = {
  slotIndex: number;
  boneIndex: number;
  inIdle: boolean;
  inSetup: boolean;
  matches: (name: string | null) => boolean;
};

/**
 * Verifies that a hand attachment use `u` and a weapon slot `w` can actually be active at the same time
 * (both in `idle`, or simultaneously shown in setup when static, or active together at some timeline instant
 * in at least one animation). Prevents alternate-pose hands (e.g., `6020貂蝉` `youshou` vs off-idle `sanbing3`)
 * from being classified as grips solely because they share a bone across mutually exclusive animations.
 */
function areUseAndWeaponCoActive(doc: SkelDoc, u: LiveAttachmentUse, w: WeaponSlotMeta): boolean {
  if (u.inIdle && w.inIdle) return true;
  if (doc.animations.length === 0) return u.inSetup && w.inSetup;

  const slotA = doc.slots[u.slotIndex];
  const slotB = doc.slots[w.slotIndex];
  const setupA = slotA ? refString(doc, slotA.attachment) : null;
  const setupB = slotB ? refString(doc, slotB.attachment) : null;
  const matchesHand = (name: string | null): boolean => (
    Boolean(name && (name === u.attachmentKey || name === u.attachmentName))
  );

  const EPS = 1e-5;
  const activeAt = (
    setupName: string | null,
    tl: SkelTimeline | undefined,
    t: number,
  ): string | null => {
    if (!tl || tl.frames.length === 0 || t + EPS < Number(tl.frames[0].values[0] ?? 0)) {
      return setupName;
    }
    let current = setupName;
    for (const frame of tl.frames) {
      if (Number(frame.values[0] ?? 0) <= t + EPS) {
        current = refString(doc, Number(frame.values[1] ?? 0));
      } else {
        break;
      }
    }
    return current;
  };

  for (const anim of doc.animations) {
    const tlA = anim.slots.find((s) => s.slot === u.slotIndex)?.timelines.find((tl) => tl.type === 0);
    const tlB = anim.slots.find((s) => s.slot === w.slotIndex)?.timelines.find((tl) => tl.type === 0);
    const canShowA = matchesHand(setupA)
      || Boolean(tlA?.frames.some((f) => matchesHand(refString(doc, Number(f.values[1] ?? 0)))));
    if (!canShowA) continue;
    const canShowB = w.matches(setupB)
      || Boolean(tlB?.frames.some((f) => w.matches(refString(doc, Number(f.values[1] ?? 0)))));
    if (!canShowB) continue;

    const times = new Set<number>([0]);
    if (tlA) for (const f of tlA.frames) times.add(Number(f.values[0] ?? 0));
    if (tlB) for (const f of tlB.frames) times.add(Number(f.values[0] ?? 0));
    for (const t of times) {
      if (matchesHand(activeAt(setupA, tlA, t)) && w.matches(activeAt(setupB, tlB, t))) {
        return true;
      }
    }
  }
  return false;
}

function pointInWeaponIdleBounds(
  doc: SkelDoc,
  bones: readonly BoneWorld[],
  slotIndex: number,
  attName: string | undefined,
  wx: number,
  wy: number,
  padRatio = 0.05,
): boolean {
  const bIdx = doc.slots[slotIndex]?.bone ?? -1;
  if (!attName || bIdx <= 0 || bIdx >= bones.length) return false;
  let att: SkelDoc['skins'][number]['slots'][number]['entries'][number]['attachment'] | null = null;
  let attSkinIdx = 0;
  for (let si = 0; si < doc.skins.length; si += 1) {
    const g = doc.skins[si].slots.find((s) => s.slot === slotIndex);
    if (!g) continue;
    for (const e of g.entries) {
      if (refString(doc, e.key) === attName || refString(doc, e.attachment.name) === attName) {
        att = e.attachment;
        attSkinIdx = si;
        break;
      }
    }
    if (att) break;
  }
  if (!att) return false;
  if (att.type === 'region') {
    const [lx, ly] = toBoneLocal(bones[bIdx], wx, wy);
    const dx = lx - att.x;
    const dy = ly - att.y;
    const rad = -(att.rotation ?? 0) * (Math.PI / 180);
    const rx = (dx * Math.cos(rad) - dy * Math.sin(rad)) / (att.scaleX || 1);
    const ry = (dx * Math.sin(rad) + dy * Math.cos(rad)) / (att.scaleY || 1);
    const hw = (att.width / 2) * (1 + padRatio);
    const hh = (att.height / 2) * (1 + padRatio);
    return Math.abs(rx) <= hw && Math.abs(ry) <= hh;
  }
  if (att.type === 'mesh' || att.type === 'linkedmesh') {
    const mesh = att.type === 'mesh'
      ? att
      : resolveLinkedMeshParent(doc, slotIndex, attSkinIdx, att)?.mesh;
    const verts = mesh?.vertices;
    if (!verts) return false;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    if (!verts.weighted) {
      const b = bones[bIdx];
      for (let i = 0; i < verts.xy.length; i += 2) {
        const px = b.a * verts.xy[i] + b.b * verts.xy[i + 1] + b.worldX;
        const py = b.c * verts.xy[i] + b.d * verts.xy[i + 1] + b.worldY;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    } else {
      for (const list of verts.perVertex) {
        let px = 0, py = 0;
        for (const [bi, vx, vy, w] of list) {
          const b = bones[bi];
          if (!b) continue;
          px += (b.a * vx + b.b * vy + b.worldX) * w;
          py += (b.c * vx + b.d * vy + b.worldY) * w;
        }
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
    if (!Number.isFinite(minX)) return false;
    const padX = Math.max(0, maxX - minX) * padRatio;
    const padY = Math.max(0, maxY - minY) * padRatio;
    return wx >= minX - padX && wx <= maxX + padX && wy >= minY - padY && wy <= maxY + padY;
  }
  return false;
}

/**
 * Classifies every character hand region into `free_hand`, `single_grip`, `dual_grip_back` (palm behind weapon),
 * or `dual_grip_front` (front fingers over weapon), with deterministic L/R and viewer screen-side metadata.
 */
export function analyzeHandTopology(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  rigProfile?: TemplateRigProfile;
  liveIndex?: LiveAttachmentIndex;
}): Map<string, HandRegionInfo> {
  const { template, doc } = input;
  const prof = input.rigProfile ?? template.custom?.rigProfile;
  const parts = classifyParts(template);
  const laneOf = (p: { regionName: string; lane: string }): string => {
    const role = prof?.partRoles?.[p.regionName];
    if (!role) return p.lane;
    if (role.isUnused || role.kind === 'effect') return 'effect';
    if (role.kind === 'weapon') return 'weapon';
    if (role.kind === 'mount') return 'mount';
    return 'character';
  };
  const weaponRegions = new Set(parts.filter((p) => laneOf(p) === 'weapon').map((p) => p.regionName));
  const idleName = prof?.idleAnimation ?? idleAnimationOf(template);
  const idleTime = prof?.idleReferenceTime ?? idleReferenceTimeOf(template);
  const liveIndex = input.liveIndex ?? buildLiveAttachmentIndex(doc, idleName, idleTime, weaponRegions);

  const pose = idleName && doc.animations.some((a) => a.name === idleName)
    ? evaluateAnimationPose(doc, idleName, idleTime, { loop: false })
    : null;
  const bones = pose?.bones ?? evaluateSetupWorldTransforms(doc);

  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
  for (let i = 1; i < bones.length; i += 1) {
    if (bones[i].worldX < minX) minX = bones[i].worldX;
    if (bones[i].worldX > maxX) maxX = bones[i].worldX;
    if (bones[i].worldY < minY) minY = bones[i].worldY;
    if (bones[i].worldY > maxY) maxY = bones[i].worldY;
  }
  const charH = Math.max(60, Number.isFinite(maxY - minY) ? maxY - minY : 200);
  const spanX = Math.max(20, Number.isFinite(maxX - minX) ? maxX - minX : 120);
  const centerX = Number.isFinite(minX + maxX) ? (minX + maxX) / 2 : 0;

  const coreSet = new Set<number>();
  if (prof?.coreBones) {
    for (const b of [
      prof.coreBones.root,
      prof.coreBones.pelvis,
      prof.coreBones.torso,
      prof.coreBones.chest,
      prof.coreBones.neck,
      prof.coreBones.head,
    ]) {
      if (b !== undefined) coreSet.add(b);
    }
  } else {
    coreSet.add(0);
  }

  // Collect live weapon slot metadata (falling back to all weapon slots if static).
  const allWpnSlots = weaponSlots(template, doc);
  const wpnSlotLiveSet = new Set<number>(liveIndex.liveWeaponSlots);
  const wpnSlotIdleSet = new Set<number>(liveIndex.idleActiveWeaponSlots);
  const weaponLiveNamesBySlot = new Map<number, Set<string>>();
  for (const part of parts) {
    if (laneOf(part) !== 'weapon') continue;
    for (const u of liveIndex.effectiveUsesOf(part.regionName)) {
      if (u.isLive) {
        wpnSlotLiveSet.add(u.slotIndex);
        let names = weaponLiveNamesBySlot.get(u.slotIndex);
        if (!names) {
          names = new Set<string>();
          weaponLiveNamesBySlot.set(u.slotIndex, names);
        }
        if (u.attachmentKey) names.add(u.attachmentKey);
        if (u.attachmentName) names.add(u.attachmentName);
      }
      if (u.inIdle) wpnSlotIdleSet.add(u.slotIndex);
    }
  }
  const activeWpnSlots = wpnSlotLiveSet.size > 0
    ? allWpnSlots.filter((s) => wpnSlotLiveSet.has(s))
    : allWpnSlots;

  const idleActiveBySlot = new Map<number, string>();
  if (pose) {
    for (const activeSlot of pose.activeSlots) {
      idleActiveBySlot.set(activeSlot.slot, activeSlot.attachment);
    }
  }

  const idleDrawPos = new Map<number, number>();
  if (pose) {
    pose.drawOrder.forEach((slotIdx, pos) => idleDrawPos.set(slotIdx, pos));
  }

  const wSlotMeta: WeaponSlotMeta[] = activeWpnSlots
    .map((slotIndex) => {
      const slotObj = doc.slots[slotIndex];
      const boneIndex = slotObj?.bone ?? -1;
      const liveNames = weaponLiveNamesBySlot.get(slotIndex) ?? null;
      const matches = (name: string | null): boolean => Boolean(name && (!liveNames || liveNames.has(name)));
      const setupAtt = slotObj ? refString(doc, slotObj.attachment) : null;
      const inSetup = matches(setupAtt);
      const inIdle = pose
        ? (wpnSlotIdleSet.has(slotIndex) || matches(idleActiveBySlot.get(slotIndex) ?? null))
        : inSetup;
      return { slotIndex, boneIndex, inIdle, inSetup, matches };
    })
    .filter((w) => w.boneIndex > 0 && !coreSet.has(w.boneIndex));
  const wInIdleBySlot = new Map<number, boolean>(wSlotMeta.map((w) => [w.slotIndex, w.inIdle]));

  type HandCandidate = {
    regionName: string;
    effUses: LiveAttachmentUse[];
    primaryUse: LiveAttachmentUse;
    side: 'left' | 'right' | null;
    screenSide: ScreenSide | null;
    linkedWeaponSlots: number[];
    isGrip: boolean;
  };

  const candidates: HandCandidate[] = [];

  for (const part of parts) {
    if (laneOf(part) !== 'character') continue;
    const rn = part.regionName;
    const roleEntry = prof?.partRoles?.[rn];

    if (roleEntry) {
      if (roleEntry.anatomyRole !== 'l_hand' && roleEntry.anatomyRole !== 'r_hand') continue;
    } else {
      if (!isJointAnchor(template, rn)) continue;
    }

    const effUses = liveIndex.effectiveUsesOf(rn);
    const primaryUse = liveIndex.primaryUseOf(rn);
    if (!effUses.length || !primaryUse) continue;
    if (!partUses(doc, rn).length) continue;

    if (!roleEntry) {
      const pBones = effUses.map((u) => u.boneIndex).filter((b) => b > 0);
      if (!pBones.length) continue;
      const hasLegBone = pBones.some((b) => {
        for (let c = b; c > 0; c = doc.bones[c]?.parent ?? -1) {
          if (LEG_BONE_RE.test(doc.bones[c]?.name ?? '')) return true;
        }
        return false;
      });
      const isNonHand = hasLegBone
        || NON_HAND_REGION_RE.test(rn)
        || pBones.every((b) => bones[b].worldY < minY + 0.22 * charH);
      if (isNonHand) continue;
    }

    // Match weapon grip relations ONLY against live effective uses (dead leftover attachments are ignored!).
    const linkedWeaponSlotsSet = new Set<number>();
    for (const u of effUses) {
      const hb = u.boneIndex;
      if (hb <= 0 || hb >= bones.length) continue;
      const hp = doc.bones[hb]?.parent ?? -1;
      for (const w of wSlotMeta) {
        const wb = w.boneIndex;
        const wp = doc.bones[wb]?.parent ?? -1;
        const wpp = wp > 0 ? (doc.bones[wp]?.parent ?? -1) : -1;
        const directBoneLink = (
          wb === hb
          || wp === hb
          || wpp === hb
          || (hp > 0 && !coreSet.has(hp) && (wb === hp || wp === hp))
        );
        const nearWpn = u.inIdle && w.inIdle
          && Math.hypot(bones[hb].worldX - bones[wb].worldX, bones[hb].worldY - bones[wb].worldY) <= 0.11 * charH;
        if ((directBoneLink && areUseAndWeaponCoActive(doc, u, w)) || nearWpn) {
          linkedWeaponSlotsSet.add(w.slotIndex);
        }
      }
    }

    const side: 'left' | 'right' | null = roleEntry?.anatomyRole === 'l_hand'
      ? 'left'
      : roleEntry?.anatomyRole === 'r_hand'
        ? 'right'
        : inferSideFromStrings([
            primaryUse.slotName,
            ...boneAncestors(doc, primaryUse.boneIndex).map((b) => doc.bones[b]?.name),
            rn,
          ]);

    let screenSide: ScreenSide | null = null;
    if (roleEntry?.idleHint && (roleEntry.idleHint.active || roleEntry.idleHint.nx !== 0 || roleEntry.idleHint.ny !== 0.5)) {
      const nx = roleEntry.idleHint.nx;
      screenSide = nx < -0.05 ? 'left' : nx > 0.05 ? 'right' : 'center';
    } else if (primaryUse.boneIndex > 0 && primaryUse.boneIndex < bones.length) {
      const nx = (bones[primaryUse.boneIndex].worldX - centerX) / spanX;
      screenSide = nx < -0.05 ? 'left' : nx > 0.05 ? 'right' : 'center';
    }

    candidates.push({
      regionName: rn,
      effUses,
      primaryUse,
      side,
      screenSide,
      linkedWeaponSlots: [...linkedWeaponSlotsSet].sort((a, b) => a - b),
      isGrip: linkedWeaponSlotsSet.size > 0,
    });
  }

  // Two-handed off-bone grips: require BOTH strict idle drawOrder straddle around an idle weapon slot
  // AND containment inside that weapon attachment's idle world bounds.
  if (pose) {
    const idleByBone = new Map<number, HandCandidate[]>();
    for (const c of candidates) {
      if (!c.primaryUse.inIdle) continue;
      const arr = idleByBone.get(c.primaryUse.boneIndex);
      if (arr) arr.push(c);
      else idleByBone.set(c.primaryUse.boneIndex, [c]);
    }
    for (const [boneIdx, bonePeers] of idleByBone) {
      if (bonePeers.length < 2) continue;
      const hb = bones[boneIdx];
      if (!hb) continue;
      for (const w of wSlotMeta) {
        if (!w.inIdle) continue;
        const wPos = idleDrawPos.get(w.slotIndex) ?? w.slotIndex;
        const hasBack = bonePeers.some((c) => (idleDrawPos.get(c.primaryUse.slotIndex) ?? c.primaryUse.slotIndex) < wPos);
        const hasFront = bonePeers.some((c) => (idleDrawPos.get(c.primaryUse.slotIndex) ?? c.primaryUse.slotIndex) > wPos);
        if (!hasBack || !hasFront) continue;
        if (!pointInWeaponIdleBounds(doc, bones, w.slotIndex, idleActiveBySlot.get(w.slotIndex), hb.worldX, hb.worldY, 0.05)) {
          continue;
        }
        for (const c of bonePeers) {
          if (!c.linkedWeaponSlots.includes(w.slotIndex)) {
            c.linkedWeaponSlots = [...c.linkedWeaponSlots, w.slotIndex].sort((a, b) => a - b);
          }
          c.isGrip = true;
        }
      }
    }
  }

  // Group grip hands by canonical hand bone (collapsing direct parent-child hand bones so palm/fingers group cleanly).
  const gripBoneSet = new Set(candidates.filter((c) => c.isGrip).map((c) => c.primaryUse.boneIndex));
  const canonicalGripBone = (b: number): number => {
    const p = doc.bones[b]?.parent ?? -1;
    if (p > 0 && gripBoneSet.has(p)) return p;
    return b;
  };

  const gripByBone = new Map<number, HandCandidate[]>();
  for (const c of candidates) {
    if (!c.isGrip) continue;
    const gb = canonicalGripBone(c.primaryUse.boneIndex);
    const list = gripByBone.get(gb);
    if (list) list.push(c);
    else gripByBone.set(gb, [c]);
  }

  const out = new Map<string, HandRegionInfo>();

  for (const c of candidates) {
    if (!c.isGrip) {
      out.set(c.regionName, {
        regionName: c.regionName,
        side: c.side,
        role: 'free_hand',
        boneIndex: c.primaryUse.boneIndex,
        primarySlotIndex: c.primaryUse.slotIndex,
        idleActive: c.primaryUse.inIdle,
        screenSide: c.screenSide,
        partnerRegions: [],
        weaponSlotIndices: [],
      });
      continue;
    }

    const gb = canonicalGripBone(c.primaryUse.boneIndex);
    const peers = gripByBone.get(gb) ?? [c];

    // Dual-layer sandwich check: consider weapons linked to `c` (preferring idle-active weapons first),
    // restrict peers to those linked to that weapon, and compare effective idle drawOrder when idle-active.
    let sandwichWeaponSlot: number | null = null;
    let sandwichPeers: HandCandidate[] = peers;
    let sandwichOrderOf = (slotIdx: number): number => slotIdx;
    const candidateWeapons = [...c.linkedWeaponSlots].sort(
      (a, b) => Number(wInIdleBySlot.get(b) ?? false) - Number(wInIdleBySlot.get(a) ?? false) || a - b,
    );
    for (const ws of candidateWeapons) {
      const wsPeers = peers.filter((p) => p.linkedWeaponSlots.includes(ws));
      const useIdleOrder = Boolean(pose && wInIdleBySlot.get(ws) && idleDrawPos.has(ws));
      const orderOf = (slotIdx: number): number => (useIdleOrder ? (idleDrawPos.get(slotIdx) ?? slotIdx) : slotIdx);
      const wsOrder = orderOf(ws);
      const hasBack = wsPeers.some((p) => orderOf(p.primaryUse.slotIndex) < wsOrder);
      const hasFront = wsPeers.some((p) => orderOf(p.primaryUse.slotIndex) > wsOrder);
      if (hasBack && hasFront) {
        sandwichWeaponSlot = ws;
        sandwichPeers = wsPeers;
        sandwichOrderOf = orderOf;
        break;
      }
    }

    let role: HandGripRole = 'single_grip';
    let partnerRegions: string[] = [];
    if (sandwichWeaponSlot !== null) {
      const cOrder = sandwichOrderOf(c.primaryUse.slotIndex);
      const wsOrder = sandwichOrderOf(sandwichWeaponSlot);
      if (cOrder < wsOrder) {
        role = 'dual_grip_back';
        partnerRegions = sandwichPeers
          .filter((p) => p.regionName !== c.regionName && sandwichOrderOf(p.primaryUse.slotIndex) > wsOrder)
          .map((p) => p.regionName);
      } else if (cOrder > wsOrder) {
        role = 'dual_grip_front';
        partnerRegions = sandwichPeers
          .filter((p) => p.regionName !== c.regionName && sandwichOrderOf(p.primaryUse.slotIndex) < wsOrder)
          .map((p) => p.regionName);
      }
    }

    out.set(c.regionName, {
      regionName: c.regionName,
      side: c.side,
      role,
      boneIndex: c.primaryUse.boneIndex,
      primarySlotIndex: c.primaryUse.slotIndex,
      idleActive: c.primaryUse.inIdle,
      screenSide: c.screenSide,
      partnerRegions: [...new Set(partnerRegions)].sort(),
      weaponSlotIndices: c.linkedWeaponSlots,
    });
  }

  return out;
}

export function gripHandRegionsFromTopology(topology: ReadonlyMap<string, HandRegionInfo>): Set<string> {
  const out = new Set<string>();
  for (const [regionName, info] of topology) {
    if (info.role !== 'free_hand') out.add(regionName);
  }
  return out;
}

/** Symmetric grip-centered padding in free mode: tighter for front fingers (`0.12×`) so fingers don't drift or bloat. */
export function handGripPlacement(original: { width: number; height: number }, role: HandGripRole): PartPlacement {
  const long = Math.max(original.width, original.height);
  const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
  const share = role === 'dual_grip_front' ? 0.12 : role === 'free_hand' ? 0.22 : 0.18;
  const minPx = role === 'dual_grip_front' ? 6 : role === 'free_hand' ? 10 : 8;
  const room = Math.min(maxSymRoom, Math.max(minPx, Math.ceil(share * long)));
  return {
    width: original.width + 2 * room,
    height: original.height + 2 * room,
    offsetX: -room,
    offsetY: -room,
  };
}
