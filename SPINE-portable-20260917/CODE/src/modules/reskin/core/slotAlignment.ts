// Slot Topology Alignment Planner & Kinematic Safety Guardrails for Spine 3.8 Reskin.
// Unifies the 3 template-vs-skin structural cases right before parts-sheet layout (`pose -> sheets`):
//   Case 1 (`1to1`): Skin split matches template 1:1 -> tight boxes + boundary anti-duplication prompts;
//   Case 2 (`skin_has_more`): Skin has extra local features -> absorb into kinematically matching host slot,
//     directionally expand `PartPlacement`, widen pose-silhouette capture, and emit positive/negative prompts;
//   Case 3 (`skin_has_fewer`): Skin lacks template decorative parts -> omit from AI sheets (saving canvas space
//     and preventing hallucinated armor), cascade across `switchGroup` (`ALT`/`BK` swap frames), write 0-alpha
//     transparent blanks into the atlas, and append under-layer seam closure prompts.
// Pure TS module: zero DOM or bare npm dependencies so Node 24 smoke tests run it directly.

import type {
  StaticTemplate,
  TemplateAnatomyRole,
  TemplatePartKind,
  TemplatePartView,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import { isCoreAnatomy, isHead } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { PartPlacement, SheetPlan } from './contracts.ts';
import {
  analyzeHandTopology,
  buildLiveAttachmentIndex,
  type HandGripRole,
  type ScreenSide,
} from './handTopology.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { buildSlotLabels, chineseSlotLabelOf } from './slotLabels.ts';

export type SlotAlignmentExpandTier = 'compact' | 'standard' | 'generous';
export type SlotAlignmentDirection = 'top' | 'bottom' | 'left' | 'right';
export type SlotAlignmentVerdictKind = '1to1' | 'skin_has_more' | 'skin_has_fewer' | 'mixed';

export type SlotAbsorptionRule = {
  id: string;
  /** Concise Chinese name of the extra skin feature (e.g. "左肩兽首护肩", "腰间金玉佩"). */
  feature: string;
  /** Host template `regionName` that absorbs and draws this feature. */
  hostRegion: string;
  /** Outward box expansion tier (`compact` +22%, `standard` +42%, `generous` +65%). */
  expandTier: SlotAlignmentExpandTier;
  /** Optional directional expansion sides; empty/omitted expands all 4 sides symmetrically. */
  directions?: SlotAlignmentDirection[];
  /** Adjacent template `regionName`s explicitly forbidden from duplicating this feature. */
  excludeRegions?: string[];
};

export type SlotTrimRule = {
  /** Template `regionName` whose original silhouette extends far beyond the new skin's actual part (e.g. knee-length wide sleeve vs short sleeve). */
  regionName: string;
  /** Upright screen-space edge(s) (`top`/`bottom`/`left`/`right`, max 2 non-opposite edges) to trim away from the oversized template silhouette. */
  trimEdges: SlotAlignmentDirection[];
  /** Share of the slot's upright screen span along each listed edge to trim (`0.15`..`0.82`, clamped strictly with core bone-joint protection). */
  trimRatio: number;
  /** Short Chinese reason (<= 48 chars). */
  reason: string;
};

export type SlotHandRoleSummary = {
  role: HandGripRole;
  side: 'left' | 'right' | null;
  screenSide: ScreenSide | null;
  partnerRegions?: string[];
};

export type SlotAlignmentPlan = {
  schemaVersion: 1;
  /** Pose request index (`record.pose`) this plan was computed for (`null` when no pose image). */
  poseIndex: number | null;
  source: 'vlm' | 'local-fallback' | 'user-edited';
  modelLabel?: string;
  verdict: SlotAlignmentVerdictKind;
  summary: string;
  /** Non-core regions skipped from AI sheet generation and written as 0-alpha transparent blanks. */
  omittedRegions: string[];
  /** Extra skin features absorbed into existing host regions with expanded boxes & prompt directives. */
  absorptions: SlotAbsorptionRule[];
  /** Oversized retained template slots whose decomposed silhouette is trimmed down to match smaller skin garments. */
  trims?: SlotTrimRule[];
  /** Per-region drawing hints (e.g. bare arm for short sleeves, or under-layer closure when front hem is omitted). */
  regionNotes?: Record<string, string>;
  /** Explicit user toggles (`'keep' | 'omit'`) preserved when merging or re-running analysis. */
  userRegionOverrides?: Record<string, 'keep' | 'omit'>;
  /** Deterministic skeleton-derived hand grip role, anatomical side, and pose screen side per hand region. */
  handRoles?: Record<string, SlotHandRoleSummary>;
};

export type TemplateAlignmentSlotDescriptor = {
  regionName: string;
  lane: 'character' | 'weapon';
  kind: TemplatePartKind;
  anatomyRole: TemplateAnatomyRole;
  label: string;
  chineseLabel: string;
  boneName: string;
  parentBoneName: string;
  idleActive: boolean;
  switchGroup?: string;
  /** Semantic camera view of this original part ('front' | 'side_right' | 'side_left' | 'back' | 'local_variant'). */
  view?: TemplatePartView;
  /** ID of the template view group owning this part. */
  viewGroupId?: string;
  /** Cross-view physical structure family ID for front/side/back synchronized omit & trim. */
  structureFamily?: string;
  /** True ONLY when omitting/blanking this slot is guaranteed not to sever the character's head, torso, limbs, or sole lower body. */
  canOmit: boolean;
  /** Representative primary region when multiple `ALT`/`BK` swap regions share a decorative `switchGroup`. */
  primaryGroupRegion: string;
  /** Viewer screen side in idle pose (`left` / `center` / `right`) for aligning with empty-handed pose image. */
  screenSide?: ScreenSide;
  /** Deterministic hand grip role (`free_hand` / `single_grip` / `dual_grip_back` / `dual_grip_front`). */
  handGripRole?: HandGripRole;
  /** Paired palm/front-finger partner region(s) when `handGripRole` is part of a dual-layer weapon grip. */
  handPartnerRegions?: string[];
};

export const EXPAND_TIER_SHARE: Record<SlotAlignmentExpandTier, number> = {
  compact: 0.22,
  standard: 0.42,
  generous: 0.65,
};

export const SLOT_TRIM_MIN_RATIO = 0.15;
export const SLOT_TRIM_MAX_RATIO = 0.82;

const VALID_EXPAND_TIERS = new Set<SlotAlignmentExpandTier>(['compact', 'standard', 'generous']);
const VALID_DIRECTIONS = new Set<SlotAlignmentDirection>(['top', 'bottom', 'left', 'right']);
const TRIM_FORBIDDEN_ROLES = new Set<TemplateAnatomyRole>([
  'head', 'face_swap', 'l_hand', 'r_hand', 'l_foot', 'r_foot',
]);

/** Returns true when a character slot may safely have oversized template edges trimmed (blocks head/face/hands/feet/weapons). */
export function canTrimAlignmentSlot(desc: Pick<TemplateAlignmentSlotDescriptor, 'lane' | 'anatomyRole'>): boolean {
  return desc.lane === 'character' && !TRIM_FORBIDDEN_ROLES.has(desc.anatomyRole);
}

/** Labels that represent optional/removable decorative or outer-garment layers when core anatomy exists underneath. */
const DECORATIVE_OR_OUTER_LABEL_RE = /\b(?:CAPE|WING|RIBBON|SASH|SHLDR|SHOULDER|HIP GUARD|HIP-GD|FRONT HEM|FR-HEM|INNER HEM|IN-HEM|BK SKIRT|BK-SKRT|BELT|HELMET|EARRING|EAR|ORNAMENT|ORNMNT|BEARD|COLLAR|LAPEL|CHEST ARMOR|CH-ARM|LEG ARMOR|LG-ARM|BRACER|BRCR|VEIL|HAIR VEIL|BACK HAIR|BK-HAIR|BK-HR|HAIR|TAIL|TOP)\b/u;
const SKIRT_OR_PANTS_LABEL_RE = /\b(?:SKIRT|SKRT|BK-SKRT|INNER HEM|IN-HEM|PANTS)\b/u;
const CORE_LIMB_OR_TORSO_ROLES = new Set<TemplateAnatomyRole>([
  'head',
  'torso',
  'l_upper_arm',
  'l_forearm',
  'l_hand',
  'r_upper_arm',
  'r_forearm',
  'r_hand',
  'l_thigh',
  'l_shin',
  'l_foot',
  'r_thigh',
  'r_shin',
  'r_foot',
]);

function capAsymmetricPad(size: number, padNeg: number, padPos: number): [number, number] {
  const budget = Math.max(0, ATLAS_MAX_SIDE - size);
  const total = padNeg + padPos;
  if (total <= budget) return [padNeg, padPos];
  if (total <= 0) return [0, 0];
  const nextNeg = Math.floor((padNeg * budget) / total);
  return [nextNeg, Math.max(0, budget - nextNeg)];
}

/**
 * Builds deterministic slot descriptors for a template, enforcing the Hard Core-Anatomy Lock
 * and Lower-Body Coverage Lock so essential body/limb parts can NEVER be blanked out.
 */
export function describeTemplateAlignmentSlots(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  rigProfile?: TemplateRigProfile;
  labels?: ReadonlyMap<string, string>;
  hasWeaponReference?: boolean;
}): TemplateAlignmentSlotDescriptor[] {
  const { template, doc } = input;
  const profile = input.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const liveIndex = buildLiveAttachmentIndex(doc, profile.idleAnimation, profile.idleReferenceTime);
  const handTopo = analyzeHandTopology({ template, doc, rigProfile: profile, liveIndex });
  const classified = classifyParts(template).filter((p) => p.lane === 'character' || p.lane === 'weapon');
  const labels = input.labels ?? buildSlotLabels(template, classified, undefined, undefined, handTopo);
  const runtimeParts = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));

  // Check if the template has dedicated thigh/shin core leg parts; on robed rigs with NO thigh/shin parts
  // (e.g. `205张让`), the primary `SKIRT` region IS the entire lower body and must NOT be omitted!
  const hasDedicatedLegParts = classified.some((p) => {
    if (p.lane !== 'character') return false;
    const role = profile.partRoles[p.regionName];
    const lbl = labels.get(p.regionName) ?? role?.label ?? '';
    if (role && ['l_thigh', 'r_thigh', 'l_shin', 'r_shin'].includes(role.anatomyRole)) return true;
    return /\b(?:THIGH|SHIN|LEG)\b/u.test(lbl) && !/\bSKIRT\/LEG\b/u.test(lbl);
  });

  // Check whether separate non-sleeve forearm slots exist per side so integral wide sleeves (`232李儒`, `205张让`) lock against omission while overlay sleeves (`6020貂蝉`) remain omittable.
  const hasLeftForearm = classified.some((p) => {
    if (p.lane !== 'character') return false;
    const role = profile.partRoles[p.regionName];
    const lbl = labels.get(p.regionName) ?? role?.label ?? '';
    return role?.anatomyRole === 'l_forearm' || /^L\s+(?:FOREARM|F-ARM)\b/u.test(lbl);
  });
  const hasRightForearm = classified.some((p) => {
    if (p.lane !== 'character') return false;
    const role = profile.partRoles[p.regionName];
    const lbl = labels.get(p.regionName) ?? role?.label ?? '';
    return role?.anatomyRole === 'r_forearm' || /^R\s+(?:FOREARM|F-ARM)\b/u.test(lbl);
  });

  // Track primary active representative per `(anatomyRole)` so if a template has only 1 torso/limb region it is strictly locked,
  // while secondary overlays (`CAPE`, `SHLDR`, `SLEEVE`, `FRONT HEM`, `EARRING`, `RIBBON`) remain omittable.
  const firstActiveSkirtRegion = !hasDedicatedLegParts
    ? classified.find((p) => {
      if (p.lane !== 'character') return false;
      const role = profile.partRoles[p.regionName];
      const lbl = labels.get(p.regionName) ?? role?.label ?? '';
      const active = role?.idleHint?.active ?? (!lbl.startsWith('ALT ') && !lbl.startsWith('BK '));
      return active && (SKIRT_OR_PANTS_LABEL_RE.test(lbl) || role?.anatomyRole === 'skirt');
    })?.regionName
    : undefined;

  // Track slots whose active idle attachment is a `face_swap` overlay sitting on top of a separate active `HEAD`
  // (e.g. `570` `z_wuguang`, `312` `zm_moren`, `511` `lian`, `25003` `bq_daiji`). In free mode, `HEAD` already paints
  // the full face, so those overlays and their same-slot expression swaps can be cleanly absorbed/omitted, whereas
  // standalone non-idle hurt/skill expression swaps (`主角1/2` `biao1..4`, `6025关羽` `biao1`) stay locked.
  const hasSeparateActiveHead = classified.some((p) => {
    if (p.lane !== 'character') return false;
    const role = profile.partRoles[p.regionName];
    return (role?.kind === 'head' || isHead(template, p.regionName)) && (role?.idleHint?.active ?? false);
  });
  const activeIdleFaceSwapSlots = new Set<string>();
  if (hasSeparateActiveHead) {
    for (const part of classified) {
      if (part.lane !== 'character') continue;
      const role = profile.partRoles[part.regionName];
      if (role?.anatomyRole !== 'face_swap' || !role.idleHint?.active) continue;
      const livePrimary = liveIndex.primaryUseOf(part.regionName);
      const slotName = doc.slots[livePrimary?.slotIndex ?? runtimeParts.get(part.regionName)?.attachmentUses[0]?.slotIndex ?? -1]?.name;
      if (slotName) activeIdleFaceSwapSlots.add(slotName);
    }
  }

  // First pass: collect raw entries so we can assign `primaryGroupRegion` cleanly across `switchGroup`s.
  const rawEntries = classified.map((part) => {
    const origPart = runtimeParts.get(part.regionName);
    const livePrimary = liveIndex.primaryUseOf(part.regionName);
    const fallbackUse = origPart?.attachmentUses[0];
    const slotObj = doc.slots[livePrimary?.slotIndex ?? fallbackUse?.slotIndex ?? -1];
    const boneIdx = slotObj?.bone ?? -1;
    const boneObj = boneIdx >= 0 ? doc.bones[boneIdx] : undefined;
    const parentObj = boneObj && boneObj.parent >= 0 ? doc.bones[boneObj.parent] : undefined;
    const role = profile.partRoles[part.regionName];
    const label = labels.get(part.regionName) ?? role?.label ?? (part.lane === 'weapon' ? 'WEAPON' : 'TORSO');
    const chineseLabel = chineseSlotLabelOf(label);
    const kind: TemplatePartKind = role?.kind ?? (part.lane === 'weapon' ? 'weapon' : isHead(template, part.regionName) ? 'head' : 'body');
    const anatomyRole: TemplateAnatomyRole = role?.anatomyRole ?? (part.lane === 'weapon' ? 'weapon' : kind === 'head' ? 'head' : 'torso');
    const idleActive = role?.idleHint?.active ?? (!label.startsWith('ALT ') && !label.startsWith('BK '));
    const handInfo = part.lane === 'character' ? handTopo.get(part.regionName) : undefined;

    const isInnerLiningOrDecorativeTrim = /(?:anbu|neichen|lining|rongmao|maoqiu|jiaoshen|jiaodai|lingdang|hudiejie|butiao)/iu.test(part.regionName);
    let canOmit = false;
    if (part.lane === 'weapon') {
      // Never auto-omit template weapons into 0-alpha blanks; when no weapon reference is uploaded, template weapon stays intact by default.
      canOmit = false;
    } else if (handInfo) {
      // Both free hands and single/dual-layer gripping hands are core hand slots and must NEVER be blanked out.
      canOmit = false;
    } else if (kind === 'head' || anatomyRole === 'head' || isHead(template, part.regionName) || /\bHEAD\b/u.test(label)) {
      canOmit = false;
    } else if (isInnerLiningOrDecorativeTrim) {
      // Dark sleeve linings (`*anbu`), fur cuff puffs (`*rongmao`), ankle cords (`*jiaoshen`), bells, and bows are always omittable.
      canOmit = true;
    } else if (part.regionName === firstActiveSkirtRegion) {
      canOmit = false;
    } else if (anatomyRole === 'l_sleeve' || anatomyRole === 'r_sleeve' || /\bSLEEVE\b/u.test(label)) {
      const isLeftSleeve = anatomyRole === 'l_sleeve' || /^L\s+/u.test(label);
      const isRightSleeve = anatomyRole === 'r_sleeve' || /^R\s+/u.test(label);
      const sameSideSleeves = classified.filter((p) => {
        if (p.lane !== 'character') return false;
        const pr = profile.partRoles[p.regionName];
        const pl = labels.get(p.regionName) ?? pr?.label ?? '';
        if (isLeftSleeve) return pr?.anatomyRole === 'l_sleeve' || /^L\s+SLEEVE\b/u.test(pl);
        if (isRightSleeve) return pr?.anatomyRole === 'r_sleeve' || /^R\s+SLEEVE\b/u.test(pl);
        return false;
      });
      // When the rig has NO dedicated forearm slot on this side (e.g. `570` Tamamo where `z_zuoyixiu` + `z_zuoyixiu2`
      // ARE her entire upper+forearm sleeves, or `232李儒`/`205张让`), lock non-lining outer sleeves so neither local
      // pruning nor VLM can amputate her arms! Dark inner linings (`*anbu`/`*neichen`) already exited above with `canOmit=true`.
      const integral = role?.isCoreAnatomy === true
        || (isLeftSleeve && !hasLeftForearm)
        || (isRightSleeve && !hasRightForearm)
        || sameSideSleeves.length <= 1;
      canOmit = !integral;
    } else if (
      kind === 'ornament'
      || anatomyRole === 'ornament'
      || anatomyRole === 'cape'
      || anatomyRole === 'wing'
      || anatomyRole === 'tail'
      || anatomyRole === 'ribbon'
      || anatomyRole === 'back_hair'
      || anatomyRole === 'front_hair'
      || anatomyRole === 'shoulder_armor'
      || anatomyRole === 'bracer'
      || anatomyRole === 'collar'
      || anatomyRole === 'chest_armor'
      || anatomyRole === 'leg_armor'
    ) {
      canOmit = true;
    } else if (DECORATIVE_OR_OUTER_LABEL_RE.test(label)) {
      canOmit = true;
    } else if (SKIRT_OR_PANTS_LABEL_RE.test(label) && hasDedicatedLegParts) {
      canOmit = true;
    } else if (anatomyRole === 'face_swap') {
      canOmit = Boolean(slotObj?.name && activeIdleFaceSwapSlots.has(slotObj.name));
    } else if (CORE_LIMB_OR_TORSO_ROLES.has(anatomyRole) || isCoreAnatomy(template, part.regionName)) {
      canOmit = false;
    } else {
      // Non-core secondary garment flaps (`ARMOR`, `WAIST`, etc.) when core torso & limbs exist.
      canOmit = /\b(?:ARMOR|HIP|HEM|CAPE|RIBBON|SASH)\b/u.test(label);
    }

    const screenSide: ScreenSide | undefined = handInfo?.screenSide
      ?? (role?.idleHint?.active
        ? (role.idleHint.nx < -0.05 ? 'left' : role.idleHint.nx > 0.05 ? 'right' : 'center')
        : undefined);

    return {
      regionName: part.regionName,
      lane: part.lane as 'character' | 'weapon',
      kind,
      anatomyRole,
      label,
      chineseLabel,
      boneName: boneObj?.name ?? '',
      parentBoneName: parentObj?.name ?? '',
      idleActive,
      switchGroup: role?.switchGroup,
      ...(role?.view ? { view: role.view } : {}),
      ...(role?.viewGroupId ? { viewGroupId: role.viewGroupId } : {}),
      ...(role?.structureFamily ? { structureFamily: role.structureFamily } : {}),
      canOmit,
      ...(screenSide ? { screenSide } : {}),
      ...(handInfo ? { handGripRole: handInfo.role } : {}),
      ...(handInfo?.partnerRegions.length ? { handPartnerRegions: handInfo.partnerRegions } : {}),
    };
  });

  // Group same-role omittable `switchGroup` siblings under their active primary representative so UI & VLM cascade cleanly.
  const primaryBySwitchKey = new Map<string, string>();
  for (const entry of rawEntries) {
    if (!entry.switchGroup || !entry.canOmit) continue;
    const key = `${entry.switchGroup}::${entry.anatomyRole}`;
    const existing = primaryBySwitchKey.get(key);
    if (!existing || (entry.idleActive && !rawEntries.find((e) => e.regionName === existing)?.idleActive)) {
      primaryBySwitchKey.set(key, entry.regionName);
    }
  }

  return rawEntries.map((entry) => {
    const key = entry.switchGroup && entry.canOmit ? `${entry.switchGroup}::${entry.anatomyRole}` : '';
    const primaryGroupRegion = (key && primaryBySwitchKey.get(key)) || entry.regionName;
    return { ...entry, primaryGroupRegion };
  });
}

function summarizeAlignmentPlan(omittedCount: number, absorptionCount: number): {
  verdict: SlotAlignmentVerdictKind;
  summary: string;
} {
  if (absorptionCount > 0 && omittedCount > 0) {
    return {
      verdict: 'mixed',
      summary: `增减混合对齐：合并扩展 ${absorptionCount} 处多出结构，留空跳过 ${omittedCount} 个多余模板件`,
    };
  }
  if (absorptionCount > 0) {
    return {
      verdict: 'skin_has_more',
      summary: `皮肤结构较多：已将 ${absorptionCount} 处多出结构定向合并扩展至相邻宿主部件`,
    };
  }
  if (omittedCount > 0) {
    return {
      verdict: 'skin_has_fewer',
      summary: `皮肤结构较精简：已自动留空跳过 ${omittedCount} 个多余装饰槽位并写入全透明图集`,
    };
  }
  return {
    verdict: '1to1',
    summary: '1:1 结构一致：皮肤拆分与模板槽位刚好匹配，全部按原槽位紧凑重绘',
  };
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\r\n`]+/gu, ' ')
    .replace(/#[0-9a-f]{6}\b/giu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Enforces all 4 hard Spine engineering guardrails on a candidate (VLM, local-fallback, or user-edited) `SlotAlignmentPlan`:
 * 1. Core-Anatomy & Sole-Lower-Body Lock (`canOmit === false` can NEVER be omitted);
 * 2. `switchGroup` (`ALT` / `BK`) Cascade Blanking (omitting an active decorative part cascades to its swap frames unless overridden);
 * 3. Host-vs-Omit Conflict Resolution (a host receiving an absorbed feature cannot simultaneously be omitted);
 * 4. Under-Layer Seam Closure Notes (omitting `FRONT HEM`/`HIP GUARD`/`SHLDR`/`CAPE` prompts underlying `TORSO`/`THIGH`/`UP-ARM` to draw closed contours).
 */
export function sanitizeAndEnforceSlotAlignment(
  raw: Partial<SlotAlignmentPlan> | Record<string, unknown> | null | undefined,
  descriptors: readonly TemplateAlignmentSlotDescriptor[],
  options: {
    poseIndex?: number | null;
    defaultSource?: SlotAlignmentPlan['source'];
    modelLabel?: string;
    baselineOmitted?: Iterable<string>;
  } = {},
): SlotAlignmentPlan {
  const byRegion = new Map(descriptors.map((d) => [d.regionName, d]));
  const byLower = new Map(descriptors.map((d) => [d.regionName.toLowerCase(), d.regionName]));
  const byLabel = new Map<string, string>();
  for (const d of descriptors) {
    if (!byLabel.has(d.label)) byLabel.set(d.label, d.regionName);
  }
  const resolveRegion = (val: unknown): string | null => {
    if (typeof val !== 'string') return null;
    const t = val.trim();
    if (!t) return null;
    if (byRegion.has(t)) return t;
    const lowerHit = byLower.get(t.toLowerCase());
    if (lowerHit) return lowerHit;
    const upperHit = byLabel.get(t.toUpperCase());
    if (upperHit) return upperHit;
    return null;
  };

  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  // 1. User explicit keep/omit overrides.
  const userRegionOverrides: Record<string, 'keep' | 'omit'> = {};
  if (obj.userRegionOverrides && typeof obj.userRegionOverrides === 'object' && !Array.isArray(obj.userRegionOverrides)) {
    for (const [k, v] of Object.entries(obj.userRegionOverrides as Record<string, unknown>)) {
      const rn = resolveRegion(k);
      if (!rn || (v !== 'keep' && v !== 'omit')) continue;
      const desc = byRegion.get(rn)!;
      if (v === 'omit' && !desc.canOmit) continue;
      userRegionOverrides[rn] = v;
    }
  }

  // 2. Sanitize absorptions (`Case 2`) FIRST so any chosen host region is protected from omission.
  const absorptions: SlotAbsorptionRule[] = [];
  const rawAbs = Array.isArray(obj.absorptions) ? obj.absorptions : [];
  for (let i = 0; i < rawAbs.length && absorptions.length < 16; i += 1) {
    const item = rawAbs[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const feature = sanitizeText(rec.feature, 36);
    const hostRegion = resolveRegion(rec.hostRegion);
    if (!feature || !hostRegion) continue;
    const hostDesc = byRegion.get(hostRegion);
    if (!hostDesc || hostDesc.lane !== 'character') continue;
    // If user explicitly forced this hostRegion to 'omit', skip attaching an absorption to it.
    if (userRegionOverrides[hostRegion] === 'omit') continue;

    const tierRaw = typeof rec.expandTier === 'string' ? rec.expandTier.trim() as SlotAlignmentExpandTier : 'standard';
    const expandTier: SlotAlignmentExpandTier = VALID_EXPAND_TIERS.has(tierRaw) ? tierRaw : 'standard';
    const dirsRaw = Array.isArray(rec.directions)
      ? rec.directions.filter((d): d is SlotAlignmentDirection => typeof d === 'string' && VALID_DIRECTIONS.has(d as SlotAlignmentDirection))
      : [];
    const directions = [...new Set(dirsRaw)];
    const exclRaw = Array.isArray(rec.excludeRegions)
      ? rec.excludeRegions.map(resolveRegion).filter((r): r is string => Boolean(r && r !== hostRegion))
      : [];
    const excludeRegions = [...new Set(exclRaw)].slice(0, 6);
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 40) : `abs-${absorptions.length + 1}-${hostRegion}`;
    absorptions.push({
      id,
      feature,
      hostRegion,
      expandTier,
      ...(directions.length ? { directions } : {}),
      ...(excludeRegions.length ? { excludeRegions } : {}),
    });
  }
  const protectedHosts = new Set(absorptions.map((a) => a.hostRegion));

  // 3. Sanitize omittedRegions (`Case 3`) + enforce Core-Anatomy Lock + cascade across `primaryGroupRegion` (`switchGroup`).
  const omittedSet = new Set<string>();
  for (const baseRn of options.baselineOmitted ?? []) {
    const desc = byRegion.get(baseRn);
    if (desc?.canOmit && !protectedHosts.has(baseRn) && userRegionOverrides[baseRn] !== 'keep') {
      omittedSet.add(baseRn);
    }
  }
  const rawOmitted = Array.isArray(obj.omittedRegions) ? obj.omittedRegions : [];
  for (const item of rawOmitted) {
    const rn = resolveRegion(item);
    if (!rn) continue;
    const desc = byRegion.get(rn);
    if (!desc || !desc.canOmit || protectedHosts.has(rn)) continue;
    if (userRegionOverrides[rn] === 'keep') continue;
    omittedSet.add(rn);
  }
  for (const [rn, mode] of Object.entries(userRegionOverrides)) {
    if (mode === 'omit' && byRegion.get(rn)?.canOmit && !protectedHosts.has(rn)) omittedSet.add(rn);
    if (mode === 'keep') omittedSet.delete(rn);
  }

  // Cascade omission across `primaryGroupRegion` (`switchGroup` `ALT` / `BK` siblings, NEVER cascading absorbed idle
  // `face_swap` overlays onto expression swaps!) AND selectively across cross-view `structureFamily` ONLY for
  // genuinely detachable physical structures (tails, wings, animal ears/horns, capes, ribbons, ornaments, armor,
  // ground talismans) — NEVER cascading front-view hair absorption, face overlays, sleeves, or core skirts onto
  // back/side views where those parts are the primary visible body!
  const CROSS_VIEW_CASCADE_ROLES = new Set<string>([
    'tail', 'wing', 'cape', 'ribbon', 'ornament', 'shoulder_armor', 'chest_armor', 'leg_armor', 'bracer',
  ]);
  const CROSS_VIEW_CASCADE_NAME_RE = /(?:weiba|tail|wing|chibang|erduo|errongmao|jiao\b|horn|lingjian|fuzhi|talisman|houbai1)/iu;
  const isCrossViewCascadable = (d: TemplateAlignmentSlotDescriptor): boolean => (
    CROSS_VIEW_CASCADE_ROLES.has(d.anatomyRole) || CROSS_VIEW_CASCADE_NAME_RE.test(d.regionName)
  );
  const omittedPrimaries = new Set<string>();
  const omittedFamilies = new Set<string>();
  for (const rn of omittedSet) {
    const desc = byRegion.get(rn);
    if (!desc) continue;
    // Active idle `face_swap` overlays (e.g. `z_wuguang`) MUST cascade across their same-slot `primaryGroupRegion`
    // (`kaixing`/`shouji`/`siwang`) so painted eyes on `HEAD` never double-stack with hurt/attack face overlays,
    // while front-view head-hair absorption (`z_houtoufa`) must NEVER cascade onto back/side views!
    const isFrontHairAbsorb = (desc.anatomyRole === 'front_hair' || desc.anatomyRole === 'back_hair')
      && !CROSS_VIEW_CASCADE_NAME_RE.test(desc.regionName);
    if (!isFrontHairAbsorb) {
      omittedPrimaries.add(desc.primaryGroupRegion);
    }
    if (desc.structureFamily && isCrossViewCascadable(desc)) {
      omittedFamilies.add(desc.structureFamily);
    }
  }
  for (const desc of descriptors) {
    if (!desc.canOmit || protectedHosts.has(desc.regionName)) continue;
    if (userRegionOverrides[desc.regionName] === 'keep') continue;
    if (userRegionOverrides[desc.primaryGroupRegion] === 'keep') continue;
    const samePrimary = omittedPrimaries.has(desc.primaryGroupRegion)
      && (desc.view === undefined || desc.view === 'front' || desc.view === 'local_variant' || desc.anatomyRole === 'face_swap' || isCrossViewCascadable(desc));
    const sameFamily = Boolean(desc.structureFamily && omittedFamilies.has(desc.structureFamily) && isCrossViewCascadable(desc));
    if (samePrimary || sameFamily) {
      omittedSet.add(desc.regionName);
    }
  }

  // Safety fallback: never omit 100% of character parts!
  const activeCharLeft = descriptors.some((d) => d.lane === 'character' && !omittedSet.has(d.regionName));
  if (!activeCharLeft) omittedSet.clear();

  // 4. Sanitize `regionNotes` + auto-inject Under-Layer Seam Closure Notes when outer flaps are omitted.
  const regionNotes: Record<string, string> = {};
  if (obj.regionNotes && typeof obj.regionNotes === 'object' && !Array.isArray(obj.regionNotes)) {
    for (const [k, v] of Object.entries(obj.regionNotes as Record<string, unknown>)) {
      const rn = resolveRegion(k);
      const note = sanitizeText(v, 80);
      if (rn && note && !omittedSet.has(rn)) {
        regionNotes[rn] = note;
      }
    }
  }

  const omittedDescs = [...omittedSet].map((rn) => byRegion.get(rn)!).filter(Boolean);
  const omittedWaistOverlay = omittedDescs.some((d) => /\b(?:FRONT HEM|FR-HEM|HIP GUARD|HIP-GD|SKIRT|SKRT|BELT)\b/u.test(d.label));
  const omittedUpperOverlay = omittedDescs.some((d) => /\b(?:SHLDR|SHOULDER|CAPE|COLLAR)\b/u.test(d.label));

  if (omittedWaistOverlay) {
    const torsoTarget = descriptors.find((d) => d.idleActive && !omittedSet.has(d.regionName) && d.anatomyRole === 'torso');
    if (torsoTarget && !regionNotes[torsoTarget.regionName]) {
      regionNotes[torsoTarget.regionName] = '已省略外层独立前摆/腰甲，请将躯干下缘衣摆或腰部衔接绘制完整闭合，勿留遮挡缺口';
    }
  }
  if (omittedUpperOverlay) {
    const torsoTarget = descriptors.find((d) => d.idleActive && !omittedSet.has(d.regionName) && d.anatomyRole === 'torso');
    if (torsoTarget && !regionNotes[torsoTarget.regionName]) {
      regionNotes[torsoTarget.regionName] = '已省略独立肩甲/披风，请将肩颈与衣身边缘绘制完整闭合';
    }
  }

  const trims: SlotTrimRule[] = [];
  const trimmedSeen = new Set<string>();
  const rawTrims = Array.isArray(obj.trims) ? obj.trims : [];
  for (const item of rawTrims) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rn = resolveRegion(rec.regionName);
    if (!rn || trimmedSeen.has(rn) || omittedSet.has(rn)) continue;
    const desc = byRegion.get(rn);
    if (!desc || !canTrimAlignmentSlot(desc)) continue;
    const rawEdges = Array.isArray(rec.trimEdges)
      ? rec.trimEdges.filter((d): d is SlotAlignmentDirection => typeof d === 'string' && VALID_DIRECTIONS.has(d as SlotAlignmentDirection))
      : [];
    let verticalEdge: SlotAlignmentDirection | null = null;
    let horizontalEdge: SlotAlignmentDirection | null = null;
    const trimEdges: SlotAlignmentDirection[] = [];
    for (const edge of rawEdges) {
      if (edge === 'top' || edge === 'bottom') {
        if (!verticalEdge) { verticalEdge = edge; trimEdges.push(edge); }
      } else if (!horizontalEdge) {
        horizontalEdge = edge;
        trimEdges.push(edge);
      }
      if (trimEdges.length >= 2) break;
    }
    if (!trimEdges.length) continue;
    const rawRatio = typeof rec.trimRatio === 'number' ? rec.trimRatio : Number(rec.trimRatio);
    const clampedRatio = Number.isFinite(rawRatio) ? Math.min(SLOT_TRIM_MAX_RATIO, Math.max(SLOT_TRIM_MIN_RATIO, rawRatio)) : 0.42;
    const trimRatio = Math.round(clampedRatio * 100) / 100;
    const reason = sanitizeText(rec.reason, 48) || '新皮肤该部位较原模板更短更窄';
    trimmedSeen.add(rn);
    trims.push({ regionName: rn, trimEdges, trimRatio, reason });
    if (trims.length >= 10) break;
  }

  const omittedRegions = [...omittedSet].sort();
  const autoSummary = summarizeAlignmentPlan(omittedRegions.length, absorptions.length);
  const rawSummary = sanitizeText(obj.summary, 90);
  const source: SlotAlignmentPlan['source'] = (
    obj.source === 'vlm' || obj.source === 'local-fallback' || obj.source === 'user-edited'
      ? obj.source
      : options.defaultSource ?? 'local-fallback'
  );

  const handRoles: Record<string, SlotHandRoleSummary> = {};
  for (const desc of descriptors) {
    if (!desc.handGripRole || omittedSet.has(desc.regionName)) continue;
    const side = desc.anatomyRole === 'l_hand' ? 'left' : desc.anatomyRole === 'r_hand' ? 'right' : null;
    handRoles[desc.regionName] = {
      role: desc.handGripRole,
      side,
      screenSide: desc.screenSide ?? null,
      ...(desc.handPartnerRegions?.length ? { partnerRegions: [...desc.handPartnerRegions] } : {}),
    };
  }

  return {
    schemaVersion: 1,
    poseIndex: typeof options.poseIndex === 'number' ? options.poseIndex : (typeof obj.poseIndex === 'number' ? obj.poseIndex : null),
    source,
    ...(options.modelLabel || typeof obj.modelLabel === 'string'
      ? { modelLabel: String(options.modelLabel ?? obj.modelLabel).slice(0, 80) }
      : {}),
    verdict: autoSummary.verdict,
    summary: source === 'user-edited' || !rawSummary ? autoSummary.summary : rawSummary,
    omittedRegions,
    absorptions,
    ...(trims.length ? { trims } : {}),
    ...(Object.keys(regionNotes).length ? { regionNotes } : {}),
    ...(Object.keys(userRegionOverrides).length ? { userRegionOverrides } : {}),
    ...(Object.keys(handRoles).length ? { handRoles } : {}),
  };
}

/**
 * Applies directional or symmetric `PartPlacement` box expansion for `Case 2` (`plan.absorptions`)
 * on top of existing free-mode placements, respecting `ATLAS_MAX_SIDE`.
 */
export function applySlotAlignmentPlacements(
  basePlacements: ReadonlyMap<string, PartPlacement>,
  templateOriginals: ReadonlyMap<string, { width: number; height: number }>,
  plan: SlotAlignmentPlan | null | undefined,
): Map<string, PartPlacement> {
  const out = new Map<string, PartPlacement>(basePlacements);
  if (!plan?.absorptions.length) return out;

  for (const rule of plan.absorptions) {
    const orig = templateOriginals.get(rule.hostRegion);
    if (!orig) continue;
    const current = out.get(rule.hostRegion) ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 };
    const curLeft = Math.max(0, -current.offsetX);
    const curTop = Math.max(0, -current.offsetY);
    const curRight = Math.max(0, current.offsetX + current.width - orig.width);
    const curBottom = Math.max(0, current.offsetY + current.height - orig.height);

    const long = Math.max(orig.width, orig.height);
    const share = EXPAND_TIER_SHARE[rule.expandTier] ?? EXPAND_TIER_SHARE.standard;
    const extraPx = Math.max(16, Math.ceil(share * long));
    const dirs = rule.directions?.length ? new Set(rule.directions) : null;

    const wantLeft = !dirs || dirs.has('left') ? Math.max(curLeft, extraPx) : curLeft;
    const wantRight = !dirs || dirs.has('right') ? Math.max(curRight, extraPx) : curRight;
    const wantTop = !dirs || dirs.has('top') ? Math.max(curTop, extraPx) : curTop;
    const wantBottom = !dirs || dirs.has('bottom') ? Math.max(curBottom, extraPx) : curBottom;

    const [padLeft, padRight] = capAsymmetricPad(orig.width, wantLeft, wantRight);
    const [padTop, padBottom] = capAsymmetricPad(orig.height, wantTop, wantBottom);
    out.set(rule.hostRegion, {
      width: orig.width + padLeft + padRight,
      height: orig.height + padTop + padBottom,
      offsetX: -padLeft,
      offsetY: -padTop,
    });
  }
  return out;
}

/**
 * Compiles concise, unambiguous Chinese prompt instructions for one free-shape `SheetPlan` from `SlotAlignmentPlan`.
 * Shared identically by `promptPreview.ts` and `runner.ts` so prompt previews match actual requests byte-for-byte.
 */
export function slotAlignmentSheetNote(
  sheetPlan: SheetPlan,
  alignment: SlotAlignmentPlan | null | undefined,
  allLabels?: Readonly<Record<string, string>> | ReadonlyMap<string, string>,
  options?: { skipEditRegions?: ReadonlySet<string> },
): string {
  if (!alignment) return '';
  const slotByRegion = new Map(sheetPlan.slots.map((s) => [s.regionName, s]));
  if (!slotByRegion.size) return '';
  const skip = options?.skipEditRegions;

  const labelOf = (regionName: string): string => {
    const slotLbl = slotByRegion.get(regionName)?.label;
    if (slotLbl) return slotLbl;
    if (allLabels) {
      if ('get' in allLabels && typeof allLabels.get === 'function') {
        return allLabels.get(regionName) ?? regionName.toUpperCase();
      }
      return (allLabels as Readonly<Record<string, string>>)[regionName] ?? regionName.toUpperCase();
    }
    return regionName.toUpperCase();
  };

  const lines: string[] = [];

  // 1. Case 2: Absorbed extra skin features (positive merge instruction on host sheet + negative exclusion on neighbor sheet).
  for (const rule of alignment.absorptions) {
    const hostOnSheet = slotByRegion.has(rule.hostRegion);
    if (hostOnSheet && skip?.has(rule.hostRegion)) continue;
    const hostLbl = labelOf(rule.hostRegion);
    const hostCn = chineseSlotLabelOf(hostLbl);
    const exclOnSheet = (rule.excludeRegions ?? [])
      .filter((r) => slotByRegion.has(r))
      .map((r) => `${labelOf(r)}（${chineseSlotLabelOf(labelOf(r))}）`);

    if (hostOnSheet) {
      const dirHint = rule.directions?.length
        ? `（向${rule.directions.map((d) => (d === 'top' ? '上' : d === 'bottom' ? '下' : d === 'left' ? '左' : '右')).join('/')}扩展区延伸）`
        : '';
      lines.push(
        `【多出结构合并】请将新皮肤的「${rule.feature}」完整合并绘制在 ${hostLbl}（${hostCn}）槽位内${dirHint}，与该部件自然连为一体`
        + `${exclOnSheet.length ? `，严禁在 ${exclOnSheet.join('、')}槽位重复画出该结构` : ''}。`,
      );
    } else if (exclOnSheet.length > 0) {
      lines.push(
        `新皮肤的「${rule.feature}」已合并至另一张画布的 ${hostLbl} 槽位，本张画布的 ${exclOnSheet.join('、')}槽位严禁重复绘制该结构。`,
      );
    }
  }

  // 1b. Case 4: Oversized retained template slots trimmed down to match smaller new-skin garments.
  for (const rule of alignment.trims ?? []) {
    if (!slotByRegion.has(rule.regionName) || skip?.has(rule.regionName)) continue;
    const lbl = labelOf(rule.regionName);
    const cn = chineseSlotLabelOf(lbl);
    const dirCn = rule.trimEdges
      .map((d) => (d === 'top' ? '上方' : d === 'bottom' ? '下方' : d === 'left' ? '左侧' : '右侧'))
      .join('与');
    lines.push(
      `【轮廓缩减】${lbl}（${cn}）槽位已按新皮肤实际尺寸裁去多余的${dirCn}外扩/垂摆区（${rule.reason}），请仅按图1缩减后的紧凑轮廓绘制，严禁补回原模板的宽大垂摆。`,
    );
  }

  // 2. Per-region notes (short-sleeve bare-limb conversion, under-layer seam closure after omitting outer armor/hem).
  if (alignment.regionNotes) {
    const seenNotes = new Set<string>();
    for (const [regionName, note] of Object.entries(alignment.regionNotes)) {
      if (!slotByRegion.has(regionName) || skip?.has(regionName) || !note) continue;
      const lbl = labelOf(regionName);
      const cn = chineseSlotLabelOf(lbl);
      const key = `${lbl}:${note}`;
      if (seenNotes.has(key)) continue;
      seenNotes.add(key);
      lines.push(`${lbl}（${cn}）槽位要求：${note}。`);
    }
  }

  // 3. Deterministic anatomical L/R + pose screen-side + single/dual-layer grip preservation directives.
  if (alignment.handRoles) {
    const locLabel = (side: 'left' | 'right' | null, screenSide: ScreenSide | null): string => {
      const anat = side === 'left' ? '人物左手' : side === 'right' ? '人物右手' : '手部';
      const scr = screenSide === 'left'
        ? '（对应同姿势图画面左侧）'
        : screenSide === 'right'
          ? '（对应同姿势图画面右侧）'
          : screenSide === 'center'
            ? '（对应同姿势图画面中部）'
            : '';
      return `${anat}${scr}`;
    };
    for (const slot of sheetPlan.slots) {
      const info = alignment.handRoles[slot.regionName];
      if (!info) continue;
      const lbl = labelOf(slot.regionName);
      const loc = locLabel(info.side, info.screenSide);
      if (info.role === 'free_hand') {
        lines.push(`${lbl}：${loc}，非握持自由手，按目标角色自身手型自由绘制。`);
      } else if (info.role === 'single_grip') {
        lines.push(`${lbl}：${loc}，握持武器手，严格保持图1浅色手指线稿的握柄姿态与中心握点，但手部粗细、指型与手套/护甲形态按目标角色重绘（勿画武器本体；若与同姿势空手图手势不同，握法以图1为准）。`);
      } else if (info.role === 'dual_grip_back') {
        const partnerLbls = (info.partnerRegions ?? []).map((r) => labelOf(r)).join('、');
        lines.push(`${lbl}：${loc}，双层握持掌心后层（垫在武器握柄后方${partnerLbls ? `，与前层 ${partnerLbls} 夹持武器` : ''}），保持图1浅色引导的掌心/虎口朝向与握点，按目标角色手部形态与材质重绘，勿画武器本体或重复画前层扣指。`);
      } else if (info.role === 'dual_grip_front') {
        const partnerLbls = (info.partnerRegions ?? []).map((r) => labelOf(r)).join('、');
        lines.push(`${lbl}：${loc}，双层握持前层手指（压在武器握柄正面${partnerLbls ? `，须与后层 ${partnerLbls} 指型材质一致` : ''}），仅绘制图1浅色引导中扣压握柄的卷曲手指与指节（勿画整只手掌或武器本体）。`);
      }
    }
  }

  return lines.join('\n');
}
