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
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import { isCoreAnatomy, isHead } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { PartPlacement, SheetPlan } from './contracts.ts';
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
  /** Per-region drawing hints (e.g. bare arm for short sleeves, or under-layer closure when front hem is omitted). */
  regionNotes?: Record<string, string>;
  /** Explicit user toggles (`'keep' | 'omit'`) preserved when merging or re-running analysis. */
  userRegionOverrides?: Record<string, 'keep' | 'omit'>;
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
  /** True ONLY when omitting/blanking this slot is guaranteed not to sever the character's head, torso, limbs, or sole lower body. */
  canOmit: boolean;
  /** Representative primary region when multiple `ALT`/`BK` swap regions share a decorative `switchGroup`. */
  primaryGroupRegion: string;
};

export const EXPAND_TIER_SHARE: Record<SlotAlignmentExpandTier, number> = {
  compact: 0.22,
  standard: 0.42,
  generous: 0.65,
};

const VALID_EXPAND_TIERS = new Set<SlotAlignmentExpandTier>(['compact', 'standard', 'generous']);
const VALID_DIRECTIONS = new Set<SlotAlignmentDirection>(['top', 'bottom', 'left', 'right']);

/** Labels that represent optional/removable decorative or outer-garment layers when core anatomy exists underneath. */
const DECORATIVE_OR_OUTER_LABEL_RE = /\b(?:CAPE|WING|RIBBON|SASH|SHLDR|SHOULDER|HIP GUARD|HIP-GD|FRONT HEM|FR-HEM|BELT|HELMET|EARRING|EAR|ORNAMENT|ORNMNT|BEARD|COLLAR|VEIL|HAIR VEIL|BACK HAIR|BK-HAIR|BK-HR|HAIR|SLEEVE|TAIL|TOP)\b/u;
const SKIRT_OR_PANTS_LABEL_RE = /\b(?:SKIRT|SKRT|PANTS)\b/u;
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
  const classified = classifyParts(template).filter((p) => p.lane === 'character' || p.lane === 'weapon');
  const labels = input.labels ?? buildSlotLabels(template, classified);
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

  // First pass: collect raw entries so we can assign `primaryGroupRegion` cleanly across `switchGroup`s.
  const rawEntries = classified.map((part) => {
    const origPart = runtimeParts.get(part.regionName);
    const primaryUse = origPart?.attachmentUses[0];
    const slotObj = doc.slots[primaryUse?.slotIndex ?? -1];
    const boneIdx = slotObj?.bone ?? -1;
    const boneObj = boneIdx >= 0 ? doc.bones[boneIdx] : undefined;
    const parentObj = boneObj && boneObj.parent >= 0 ? doc.bones[boneObj.parent] : undefined;
    const role = profile.partRoles[part.regionName];
    const label = labels.get(part.regionName) ?? role?.label ?? (part.lane === 'weapon' ? 'WEAPON' : 'TORSO');
    const chineseLabel = chineseSlotLabelOf(label);
    const kind: TemplatePartKind = role?.kind ?? (part.lane === 'weapon' ? 'weapon' : isHead(template, part.regionName) ? 'head' : 'body');
    const anatomyRole: TemplateAnatomyRole = role?.anatomyRole ?? (part.lane === 'weapon' ? 'weapon' : kind === 'head' ? 'head' : 'torso');
    const idleActive = role?.idleHint?.active ?? (!label.startsWith('ALT ') && !label.startsWith('BK '));

    let canOmit = false;
    if (part.lane === 'weapon') {
      // Weapon slots can be omitted only when the user did NOT upload a dedicated weapon reference.
      canOmit = !input.hasWeaponReference;
    } else if (kind === 'head' || anatomyRole === 'head' || isHead(template, part.regionName) || /\bHEAD\b/u.test(label)) {
      canOmit = false;
    } else if (part.regionName === firstActiveSkirtRegion) {
      canOmit = false;
    } else if (kind === 'ornament' || anatomyRole === 'ornament' || anatomyRole === 'cape' || anatomyRole === 'ribbon' || anatomyRole === 'back_hair' || anatomyRole === 'front_hair' || anatomyRole === 'shoulder_armor') {
      canOmit = true;
    } else if (DECORATIVE_OR_OUTER_LABEL_RE.test(label)) {
      canOmit = true;
    } else if (SKIRT_OR_PANTS_LABEL_RE.test(label) && hasDedicatedLegParts) {
      canOmit = true;
    } else if (anatomyRole === 'face_swap') {
      canOmit = false;
    } else if (CORE_LIMB_OR_TORSO_ROLES.has(anatomyRole) || isCoreAnatomy(template, part.regionName)) {
      canOmit = false;
    } else {
      // Non-core secondary garment flaps (`ARMOR`, `WAIST`, etc.) when core torso & limbs exist.
      canOmit = /\b(?:ARMOR|HIP|HEM|CAPE|RIBBON|SASH)\b/u.test(label);
    }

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
      canOmit,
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

  // Cascade omission across `primaryGroupRegion` (`switchGroup` `ALT` / `BK` siblings) so attack/turn animations never flash old sprites!
  const omittedPrimaries = new Set<string>();
  for (const rn of omittedSet) {
    const desc = byRegion.get(rn);
    if (desc) omittedPrimaries.add(desc.primaryGroupRegion);
  }
  for (const desc of descriptors) {
    if (!desc.canOmit || protectedHosts.has(desc.regionName)) continue;
    if (userRegionOverrides[desc.regionName] === 'keep') continue;
    if (userRegionOverrides[desc.primaryGroupRegion] === 'keep') continue;
    if (omittedPrimaries.has(desc.primaryGroupRegion)) {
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

  const omittedRegions = [...omittedSet].sort();
  const autoSummary = summarizeAlignmentPlan(omittedRegions.length, absorptions.length);
  const rawSummary = sanitizeText(obj.summary, 90);
  const source: SlotAlignmentPlan['source'] = (
    obj.source === 'vlm' || obj.source === 'local-fallback' || obj.source === 'user-edited'
      ? obj.source
      : options.defaultSource ?? 'local-fallback'
  );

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
    ...(Object.keys(regionNotes).length ? { regionNotes } : {}),
    ...(Object.keys(userRegionOverrides).length ? { userRegionOverrides } : {}),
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
): string {
  if (!alignment) return '';
  const slotByRegion = new Map(sheetPlan.slots.map((s) => [s.regionName, s]));
  if (!slotByRegion.size) return '';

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

  // 2. Per-region notes (short-sleeve bare-limb conversion, under-layer seam closure after omitting outer armor/hem).
  if (alignment.regionNotes) {
    const seenNotes = new Set<string>();
    for (const [regionName, note] of Object.entries(alignment.regionNotes)) {
      if (!slotByRegion.has(regionName) || !note) continue;
      const lbl = labelOf(regionName);
      const cn = chineseSlotLabelOf(lbl);
      const key = `${lbl}:${note}`;
      if (seenNotes.has(key)) continue;
      seenNotes.add(key);
      lines.push(`${lbl}（${cn}）槽位要求：${note}。`);
    }
  }

  return lines.join('\n');
}
