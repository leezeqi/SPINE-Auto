// Step 3B of the Cross-Structure Closed-Loop Pipeline:
// Pose-Anchored Anatomical Exploded Paper-Doll Sheet (`reskin-paperdoll`, 1-2 requests on Neutral Studio Gray `#808080`).
// Key guarantees:
//   1. Known Translation-Only Matrix `T_i`: every anatomical part stays at its EXACT screen angle (`0 deg` extra rotation)
//      and uniform scale `sheetScale` from the 2K Pose Master, shifted outward by deterministic `(dx_i, dy_i)` to expose
//      occluded areas and spherical joint overlap sockets;
//   2. Pose-Master Pixel Pre-Anchoring: unobstructed Pose-Master pixels of each anatomical zone are pre-stamped in place
//      (with crossing front arms peeled off `TORSO` and `SKIRT` peeled off under-skirt legs!), so reassembled parts match
//      the approved 2K Pose Master 1:1;
//   3. Spherical Joint Overlap Caps: subtle circular joint-socket guides (`shoulder`, `elbow`, `wrist`, `hip`, `knee`, `ankle`)
//      ensure rounded semicircular rotation heads instead of flat straight cut seams;
//   4. Cross-Structure Shard Superseding: fragmented old template ribbon/cape/back-hair shards replaced by Step 3A
//      (or fragmented pant/hip flaps replaced by an unbroken one-piece `SKIRT`) are cleanly flagged `supersededRegions`.
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type {
  StaticTemplate,
  TemplateAnatomyRole,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { evaluateAnimationPose } from '../skel/pose.ts';
import type { RgbaImage, SheetPlan, SheetSlot } from './contracts.ts';
import { createImage, parseHexColor } from './image.ts';
import type { CrossStructureInventory, RigViewport, ScreenBox } from './mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX, type NeuralMatteResult } from './neuralMatting.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { drawSlotLabel, LABEL_BAND_PX } from './slotLabels.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export const PAPERDOLL_CANVAS = { width: 1536, height: 1024 } as const;
const PAPERDOLL_GUTTER = 28;

export type PaperDollZoneId =
  | 'head'
  | 'torso'
  | 'skirt'
  | 'l_upper_arm'
  | 'l_forearm'
  | 'l_hand'
  | 'r_upper_arm'
  | 'r_forearm'
  | 'r_hand'
  | 'l_thigh'
  | 'l_shin'
  | 'l_foot'
  | 'r_thigh'
  | 'r_shin'
  | 'r_foot';

export type PaperDollJointCap = {
  /** Joint center in Pose-Master (`viewport.canvasSize`) pixel coordinates. */
  poseCenter: [number, number];
  /** Spherical cap radius in Pose-Master pixels. */
  poseRadius: number;
};

export type PaperDollPartSpec = {
  id: PaperDollZoneId | string;
  label: string;
  anatomyRole: TemplateAnatomyRole;
  /** Template atlas region names bound/replaced by this anatomical part (or `['ext_one_piece_skirt']` for cross-structure skirt). */
  targetRegions: string[];
  /** Primary Spine bone index this part mounts to in bone-local space (or multi-bone root for `skirt`). */
  primaryBoneIndex: number;
  /** Secondary Spine bone indices for smooth multi-bone skinning (`skirt` -> `[pelvis, lThigh, rThigh, lShin, rShin]`; `wide_sleeve` -> `[upperArm, forearm]`). */
  skinBones: number[];
  /** Bounding box in Pose-Master (`viewport.canvasSize`) coordinates, including spherical joint cap allowance! */
  poseBox: ScreenBox;
  /** Segment endpoints in Pose-Master coordinates used for anatomical pixel ownership & pre-anchoring. */
  poseSegment: [[number, number], [number, number]];
  /** Approximate half-thickness in Pose-Master pixels. */
  poseHalfWidth: number;
  /** Rotational joint caps to draw & preserve at proximal/distal ends. */
  jointCaps: PaperDollJointCap[];
  /** Sheet index (`0` or `1`) and exact slot rectangle on that sheet. */
  sheetIndex: number;
  slot: SheetSlot;
  /** Uniform scale from `poseBox` pixels to `slot` pixels (`slotWidth ≈ poseBox.width * sheetScale`). */
  sheetScale: number;
};

export type PaperDollPlanBundle = {
  sheets: Array<{
    sheetPlan: SheetPlan;
    parts: PaperDollPartSpec[];
  }>;
  allParts: PaperDollPartSpec[];
  /** Old template regions cleanly superseded/hidden by Step 3A continuous appendages or unified cross-structure `SKIRT`. */
  supersededTemplateRegions: string[];
};

export type ExtractedPaperDollPart = {
  spec: PaperDollPartSpec;
  /** Full slot-sized neural-matted straight-alpha PNG (`slot.width x slot.height`). */
  slotImage: RgbaImage;
  /** Resampled back to `1:1` Pose-Master pixel resolution (`poseBox.width x poseBox.height`) at exact `0 deg` alignment! */
  poseAlignedImage: RgbaImage;
  /** Maps pixel `(px, py)` inside `poseAlignedImage` to exact Pose-Master screen coordinates `[ix, iy]`. */
  toPoseScreen: (px: number, py: number) => [number, number];
  /** Maps pixel `(px, py)` inside `poseAlignedImage` to exact Spine world coordinates `[wx, wy]` at `t_ref`. */
  toSpineWorld: (px: number, py: number) => [number, number];
  opaquePixels: number;
};

function clampBox(minX: number, minY: number, maxX: number, maxY: number, limit: number): ScreenBox {
  const x0 = Math.max(0, Math.min(limit - 2, Math.floor(minX)));
  const y0 = Math.max(0, Math.min(limit - 2, Math.floor(minY)));
  const x1 = Math.max(x0 + 16, Math.min(limit - 1, Math.ceil(maxX)));
  const y1 = Math.max(y0 + 16, Math.min(limit - 1, Math.ceil(maxY)));
  return {
    minX: x0,
    minY: y0,
    maxX: x1,
    maxY: y1,
    width: x1 - x0 + 1,
    height: y1 - y0 + 1,
  };
}

function segmentBox(p0: [number, number], p1: [number, number], padRad: number, canvasSize: number): ScreenBox {
  return clampBox(
    Math.min(p0[0], p1[0]) - padRad,
    Math.min(p0[1], p1[1]) - padRad,
    Math.max(p0[0], p1[0]) + padRad,
    Math.max(p0[1], p1[1]) + padRad,
    canvasSize,
  );
}

/**
 * Groups template regions into canonical anatomical zones and computes deterministic translation-only
 * Paper-Doll sheet plans (`1` sheet standard, `2` sheets max when high-resolution large skirts/sleeves demand it).
 */
export function planPaperDollSheets(
  template: StaticTemplate,
  doc: SkelDoc,
  viewport: RigViewport,
  inventory: CrossStructureInventory,
  options: {
    rigProfile?: TemplateRigProfile;
    backgroundHex?: string;
    poseMasterMatted?: RgbaImage;
  } = {},
): PaperDollPlanBundle {
  const profile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const backgroundHex = options.backgroundHex ?? STUDIO_MID_GRAY_HEX;
  const cb = profile.coreBones;
  const j = viewport.joints;
  const cs = viewport.canvasSize;

  // Evaluate active `idle` attachments at `t_ref` + bone ownership so every zone selects its active front-view
  // primary region FIRST (never alphabetical `b_shenti` / `b_youdabi` back-view switch frames!).
  const idleEval = doc.animations.some((a) => a.name === profile.idleAnimation)
    ? evaluateAnimationPose(doc, profile.idleAnimation, profile.idleReferenceTime)
    : null;
  const activeIdleRegions = new Set<string>();
  const regionBones = new Map<string, Set<number>>();
  if (doc.skins[0]) {
    const activeSlotAtt = new Map<number, string>();
    for (const active of idleEval?.activeSlots ?? []) {
      activeSlotAtt.set(active.slot, active.attachment);
    }
    for (const group of doc.skins[0].slots) {
      const slotBone = doc.slots[group.slot]?.bone ?? -1;
      const activeKey = activeSlotAtt.get(group.slot);
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
        const rName = attachmentPath(doc, entry.key, entry.attachment);
        if (!rName) continue;
        let bSet = regionBones.get(rName);
        if (!bSet) {
          bSet = new Set();
          regionBones.set(rName, bSet);
        }
        if (slotBone >= 0) bSet.add(slotBone);
        const keyStr = entry.attachment.name ? doc.strings[entry.attachment.name - 1] : doc.strings[entry.key - 1];
        if (activeKey && (keyStr === activeKey || rName === activeKey)) {
          activeIdleRegions.add(rName);
        }
      }
    }
  }

  // Map existing active character regions (`body`, `head`, `limb`, `ornament`) to anatomical zones (or `supersededTemplateRegions`).
  const regionsByZone = new Map<PaperDollZoneId, string[]>();
  const supersededTemplateRegions: string[] = [];
  const addZoneRegion = (zone: PaperDollZoneId, regionName: string) => {
    const list = regionsByZone.get(zone) ?? [];
    list.push(regionName);
    regionsByZone.set(zone, list);
  };

  const unifiedSkirt = inventory.lowerGarmentKind !== 'split_pants';

  for (const [regionName, role] of Object.entries(profile.partRoles)) {
    if (role.isUnused || (role.kind !== 'body' && role.kind !== 'head' && role.kind !== 'limb' && role.kind !== 'ornament')) continue;
    if (role.sharedAtlasAliasOf) continue;

    // Template ornaments (beards, earrings, detached skull props) are painted directly onto HEAD/TORSO or removed cleanly.
    if (role.kind === 'ornament' || role.anatomyRole === 'ornament') {
      supersededTemplateRegions.push(regionName);
      continue;
    }
    // Old template back hair / cape / ribbon slots are either superseded by Step 3A OR hidden when the new character lacks them!
    if (role.anatomyRole === 'back_hair') {
      supersededTemplateRegions.push(regionName);
      continue;
    }
    if (role.anatomyRole === 'cape' || role.anatomyRole === 'wing') {
      supersededTemplateRegions.push(regionName);
      continue;
    }
    if (role.anatomyRole === 'ribbon' || role.anatomyRole === 'tail') {
      supersededTemplateRegions.push(regionName);
      continue;
    }
    if (role.anatomyRole === 'skirt') {
      if (unifiedSkirt) addZoneRegion('skirt', regionName);
      else supersededTemplateRegions.push(regionName);
      continue;
    }
    if (role.anatomyRole === 'leg_armor') {
      if (/^(?:zuo|l[_-]|left)/iu.test(regionName)) addZoneRegion('l_thigh', regionName);
      else if (/^(?:you|r[_-]|right)/iu.test(regionName)) addZoneRegion('r_thigh', regionName);
      else if (unifiedSkirt) addZoneRegion('skirt', regionName);
      else addZoneRegion('torso', regionName);
      continue;
    }

    switch (role.anatomyRole) {
      case 'head':
      case 'face_swap':
      case 'front_hair':
        addZoneRegion('head', regionName);
        break;
      case 'shoulder_armor':
        if (/^(?:zuo|l[_-]|left)/iu.test(regionName)) addZoneRegion('l_upper_arm', regionName);
        else if (/^(?:you|r[_-]|right)/iu.test(regionName)) addZoneRegion('r_upper_arm', regionName);
        else addZoneRegion('torso', regionName);
        break;
      case 'collar':
      case 'chest_armor':
        addZoneRegion('torso', regionName);
        break;
      case 'l_upper_arm':
        addZoneRegion('l_upper_arm', regionName);
        break;
      case 'l_forearm':
      case 'l_sleeve':
        addZoneRegion('l_forearm', regionName);
        break;
      case 'l_hand':
        addZoneRegion('l_hand', regionName);
        break;
      case 'r_upper_arm':
        addZoneRegion('r_upper_arm', regionName);
        break;
      case 'r_forearm':
      case 'r_sleeve':
        addZoneRegion('r_forearm', regionName);
        break;
      case 'bracer':
        if (/^(?:zuo|l[_-]|left)/iu.test(regionName)) addZoneRegion('l_forearm', regionName);
        else if (/^(?:you|r[_-]|right)/iu.test(regionName)) addZoneRegion('r_forearm', regionName);
        else addZoneRegion('torso', regionName);
        break;
      case 'r_hand':
        addZoneRegion('r_hand', regionName);
        break;
      case 'l_thigh':
        addZoneRegion('l_thigh', regionName);
        break;
      case 'l_shin':
        addZoneRegion('l_shin', regionName);
        break;
      case 'l_foot':
        addZoneRegion('l_foot', regionName);
        break;
      case 'r_thigh':
        addZoneRegion('r_thigh', regionName);
        break;
      case 'r_shin':
        addZoneRegion('r_shin', regionName);
        break;
      case 'r_foot':
        addZoneRegion('r_foot', regionName);
        break;
      default:
        addZoneRegion('torso', regionName);
        break;
    }
  }

  const rankZoneRegions = (zone: PaperDollZoneId, primaryBoneIndex: number, expectedRole: TemplateAnatomyRole): string[] => {
    const list = [...(regionsByZone.get(zone) ?? [])];
    const score = (regionName: string): number => {
      const role = profile.partRoles[regionName];
      let s = 0;
      if (activeIdleRegions.has(regionName)) s += 100;
      if (regionBones.get(regionName)?.has(primaryBoneIndex)) s += 45;
      if (role?.isCoreAnatomy) s += 20;
      if (role?.anatomyRole === expectedRole) s += 15;
      if (/^(?:b_|c_|back_|alt_)/iu.test(regionName)) s -= 30;
      return s;
    };
    list.sort((a, b) => score(b) - score(a) || a.localeCompare(b));
    return list;
  };

  const lr = j.limbRadiusPx;
  const tr = j.torsoRadiusPx;
  const hr = j.headRadiusPx;
  const sleevePad = inventory.wideSleeves ? lr * 2.55 : lr * 1.45;
  const pelvisBone = cb.pelvis ?? cb.torso ?? 0;
  const torsoBone = cb.torso ?? cb.chest ?? pelvisBone;
  const headBone = cb.head ?? cb.neck ?? torsoBone;

  type DraftZone = Omit<PaperDollPartSpec, 'sheetIndex' | 'slot' | 'sheetScale'>;
  const drafts: DraftZone[] = [];

  // 1. HEAD (head + face + complete front/updo hairstyle & twin buns/crowns: adaptively expanded to actual Pose-Master head foreground!)
  const headCenter: [number, number] = [(j.head[0] + j.headTop[0]) / 2, (j.head[1] + j.headTop[1]) / 2];
  let headMinX = headCenter[0] - hr * 1.7;
  let headMinY = headCenter[1] - hr * 1.7;
  let headMaxX = headCenter[0] + hr * 1.7;
  let headMaxY = j.neck[1] + lr * 0.65;
  if (options.poseMasterMatted) {
    const pm = options.poseMasterMatted;
    const pScaleX = pm.width / cs;
    const pScaleY = pm.height / cs;
    const neckCutY = Math.min(j.lShoulder[1], j.rShoulder[1], j.neck[1]) + lr * 0.15;
    const scanMinX = Math.max(0, Math.floor((headCenter[0] - hr * 3.4) * pScaleX));
    const scanMaxX = Math.min(pm.width - 1, Math.ceil((headCenter[0] + hr * 3.4) * pScaleX));
    const scanMinY = Math.max(0, Math.floor((headCenter[1] - hr * 3.6) * pScaleY));
    const scanMaxY = Math.min(pm.height - 1, Math.ceil(neckCutY * pScaleY));
    for (let y = scanMinY; y <= scanMaxY; y += 2) {
      const vy = y / pScaleY;
      for (let x = scanMinX; x <= scanMaxX; x += 2) {
        if (pm.rgba[(y * pm.width + x) * 4 + 3] < 96) continue;
        const vx = x / pScaleX;
        // Skip raised hands/wrists so high hands don't stretch the HEAD bounding box!
        if (pointToSegmentDist(vx, vy, j.lWrist, j.lHandTip) <= lr * 2.0) continue;
        if (pointToSegmentDist(vx, vy, j.rWrist, j.rHandTip) <= lr * 2.0) continue;
        if (vx - 12 < headMinX) headMinX = vx - 12;
        if (vy - 12 < headMinY) headMinY = vy - 12;
        if (vx + 12 > headMaxX) headMaxX = vx + 12;
        if (vy + 10 > headMaxY) headMaxY = vy + 10;
      }
    }
  }
  const headBox = clampBox(headMinX, headMinY, headMaxX, headMaxY, cs);
  drafts.push({
    id: 'head',
    label: 'HEAD',
    anatomyRole: 'head',
    targetRegions: rankZoneRegions('head', headBone, 'head'),
    primaryBoneIndex: headBone,
    skinBones: [headBone],
    poseBox: headBox,
    poseSegment: [j.headTop, j.neck],
    poseHalfWidth: Math.max(hr * 1.25, Math.max(headBox.width, headBox.height) * 0.48),
    jointCaps: [{ poseCenter: j.neck, poseRadius: lr * 0.78 }],
  });

  // 2. TORSO (neck -> pelvis, crossing front arms peeled away)
  drafts.push({
    id: 'torso',
    label: 'TORSO',
    anatomyRole: 'torso',
    targetRegions: rankZoneRegions('torso', torsoBone, 'torso'),
    primaryBoneIndex: torsoBone,
    skinBones: [torsoBone, ...(cb.chest !== undefined && cb.chest !== torsoBone ? [cb.chest] : []), ...(pelvisBone !== torsoBone ? [pelvisBone] : [])],
    poseBox: segmentBox(j.neck, j.pelvis, tr * 1.38, cs),
    poseSegment: [j.neck, j.pelvis],
    poseHalfWidth: tr * 1.15,
    jointCaps: [
      { poseCenter: j.neck, poseRadius: lr * 0.75 },
      { poseCenter: j.pelvis, poseRadius: tr * 0.88 },
    ],
  });

  // 3. Unified Cross-Structure SKIRT (when `lowerGarmentKind !== 'split_pants'`, even if template originally had only split pants!)
  if (unifiedSkirt) {
    const rankedSkirt = rankZoneRegions('skirt', pelvisBone, 'skirt');
    const skirtTargetRegions = rankedSkirt.length ? rankedSkirt : ['ext_one_piece_skirt'];
    const defaultSkirtBox = clampBox(
      Math.min(j.lKnee[0], j.rKnee[0], j.pelvis[0]) - tr * 1.6,
      j.pelvis[1] - tr * 0.45,
      Math.max(j.lKnee[0], j.rKnee[0], j.pelvis[0]) + tr * 1.6,
      Math.max(j.lAnkle[1], j.rAnkle[1]) - lr * 0.25,
      cs,
    );
    const sBox = inventory.skirtPoseBounds
      ? clampBox(
        inventory.skirtPoseBounds.minX - 14,
        Math.min(inventory.skirtPoseBounds.minY, j.pelvis[1] - tr * 0.35) - 10,
        inventory.skirtPoseBounds.maxX + 14,
        inventory.skirtPoseBounds.maxY + 14,
        cs,
      )
      : defaultSkirtBox;
    const skirtBones = [pelvisBone, cb.lThigh, cb.rThigh, cb.lShin, cb.rShin]
      .filter((b): b is number => b !== undefined && b >= 0);
    drafts.push({
      id: 'skirt',
      label: 'SKIRT',
      anatomyRole: 'skirt',
      targetRegions: skirtTargetRegions,
      primaryBoneIndex: pelvisBone,
      skinBones: [...new Set(skirtBones)],
      poseBox: sBox,
      poseSegment: [j.pelvis, [(j.lAnkle[0] + j.rAnkle[0]) / 2, sBox.maxY - 12]],
      poseHalfWidth: Math.max(tr * 1.35, sBox.width * 0.48),
      jointCaps: [{ poseCenter: j.pelvis, poseRadius: tr * 0.92 }],
    });
  }

  // 4. Arms & Legs with spherical joint rotation caps (plus adaptive downward wide-sleeve allowance when `wideSleeves` is true!).
  const spineCenterX = (j.neck[0] + j.chest[0] + j.pelvis[0]) / 3;
  const addLimbZone = (
    id: PaperDollZoneId,
    label: string,
    anatomyRole: TemplateAnatomyRole,
    boneIdx: number | undefined,
    secondaryBone: number | undefined,
    p0: [number, number],
    p1: [number, number],
    padRadius: number,
    capR0: number,
    capR1: number,
  ) => {
    const bPrimary = boneIdx ?? torsoBone;
    const targetRegions = rankZoneRegions(id, bPrimary, anatomyRole);
    if (boneIdx === undefined && !targetRegions.length) return;
    const skinBones = secondaryBone !== undefined && secondaryBone !== bPrimary ? [bPrimary, secondaryBone] : [bPrimary];
    let poseBox = segmentBox(p0, p1, padRadius, cs);

    // Expand wide-sleeve forearm/upper-arm boxes downward to capture hanging sleeves cleanly!
    const isSleeveSegment = inventory.wideSleeves && (id === 'l_forearm' || id === 'r_forearm' || id === 'l_upper_arm' || id === 'r_upper_arm');
    if (isSleeveSegment && options.poseMasterMatted) {
      const pm = options.poseMasterMatted;
      const pScaleX = pm.width / cs;
      const pScaleY = pm.height / cs;
      const minVx = Math.min(p0[0], p1[0]) - padRadius * 1.25;
      const maxVx = Math.max(p0[0], p1[0]) + padRadius * 1.25;
      const topVy = Math.min(p0[1], p1[1]) - padRadius * 0.85;
      const maxDownVy = Math.min(j.groundY - 6, Math.max(p0[1], p1[1]) + tr * 3.8);
      let sMinX = poseBox.minX, sMaxX = poseBox.maxX, sMaxY = poseBox.maxY;
      for (let vy = Math.max(0, Math.floor(topVy)); vy <= Math.min(cs - 1, Math.ceil(maxDownVy)); vy += 2) {
        const py = Math.min(pm.height - 1, Math.round(vy * pScaleY));
        for (let vx = Math.max(0, Math.floor(minVx)); vx <= Math.min(cs - 1, Math.ceil(maxVx)); vx += 2) {
          if (Math.abs(vx - spineCenterX) <= tr * 1.15) continue;
          const px = Math.min(pm.width - 1, Math.round(vx * pScaleX));
          if (pm.rgba[(py * pm.width + px) * 4 + 3] < 96) continue;
          if (vx - 8 < sMinX) sMinX = vx - 8;
          if (vx + 8 > sMaxX) sMaxX = vx + 8;
          if (vy + 8 > sMaxY) sMaxY = vy + 8;
        }
      }
      poseBox = clampBox(sMinX, poseBox.minY, sMaxX, sMaxY, cs);
    }

    drafts.push({
      id,
      label,
      anatomyRole,
      targetRegions,
      primaryBoneIndex: bPrimary,
      skinBones,
      poseBox,
      poseSegment: [p0, p1],
      poseHalfWidth: isSleeveSegment ? Math.max(padRadius * 0.9, poseBox.height * 0.48) : padRadius * 0.8,
      jointCaps: [
        { poseCenter: p0, poseRadius: capR0 },
        ...(capR1 > 0 ? [{ poseCenter: p1, poseRadius: capR1 }] : []),
      ],
    });
  };

  addLimbZone('l_upper_arm', 'L ARM UP', 'l_upper_arm', cb.lUpperArm, inventory.wideSleeves ? cb.lForearm : undefined, j.lShoulder, j.lElbow, sleevePad, lr * 0.95, lr * 0.85);
  addLimbZone('l_forearm', 'L FOREARM', 'l_forearm', cb.lForearm, inventory.wideSleeves ? cb.lUpperArm : undefined, j.lElbow, j.lWrist, sleevePad, lr * 0.85, lr * 0.70);
  addLimbZone('l_hand', 'L HAND', 'l_hand', cb.lHand, undefined, j.lWrist, j.lHandTip, lr * 1.35, lr * 0.68, 0);

  addLimbZone('r_upper_arm', 'R ARM UP', 'r_upper_arm', cb.rUpperArm, inventory.wideSleeves ? cb.rForearm : undefined, j.rShoulder, j.rElbow, sleevePad, lr * 0.95, lr * 0.85);
  addLimbZone('r_forearm', 'R FOREARM', 'r_forearm', cb.rForearm, inventory.wideSleeves ? cb.rUpperArm : undefined, j.rElbow, j.rWrist, sleevePad, lr * 0.85, lr * 0.70);
  addLimbZone('r_hand', 'R HAND', 'r_hand', cb.rHand, undefined, j.rWrist, j.rHandTip, lr * 1.35, lr * 0.68, 0);

  addLimbZone('l_thigh', 'L THIGH', 'l_thigh', cb.lThigh, undefined, j.lHip, j.lKnee, lr * 1.55, lr * 1.08, lr * 0.92);
  addLimbZone('l_shin', 'L SHIN', 'l_shin', cb.lShin, undefined, j.lKnee, j.lAnkle, lr * 1.40, lr * 0.92, lr * 0.78);
  addLimbZone('l_foot', 'L FOOT', 'l_foot', cb.lFoot, undefined, j.lAnkle, j.lToe, lr * 1.35, lr * 0.78, 0);

  addLimbZone('r_thigh', 'R THIGH', 'r_thigh', cb.rThigh, undefined, j.rHip, j.rKnee, lr * 1.55, lr * 1.08, lr * 0.92);
  addLimbZone('r_shin', 'R SHIN', 'r_shin', cb.rShin, undefined, j.rKnee, j.rAnkle, lr * 1.40, lr * 0.92, lr * 0.78);
  addLimbZone('r_foot', 'R FOOT', 'r_foot', cb.rFoot, undefined, j.rAnkle, j.rToe, lr * 1.35, lr * 0.78, 0);

  // Pack onto 1 sheet if uniform `sheetScale >= 0.78`, otherwise split cleanly into 2 sheets (Upper Body + Lower Body/Skirt)
  // so detail stay ultra-crisp at `>= 0.95x` Pose-Master scale while keeping request count strictly `1..2`!
  const tryPackGroup = (items: DraftZone[], sheetIndex: number): { sheetPlan: SheetPlan; parts: PaperDollPartSpec[]; scale: number } | null => {
    const W = PAPERDOLL_CANVAS.width;
    const H = PAPERDOLL_CANVAS.height;
    let bestScale = 0;
    let bestPlacement: Array<{ item: DraftZone; slot: SheetSlot }> | null = null;

    // Anatomical ordering keeps torso/head prominent and limbs grouped logically left-to-right!
    const ordered = [...items];
    for (let sTry = 1.15; sTry >= 0.55; sTry -= 0.03) {
      const s = Math.round(sTry * 100) / 100;
      let x = PAPERDOLL_GUTTER;
      let y = PAPERDOLL_GUTTER + LABEL_BAND_PX;
      let rowH = 0;
      let ok = true;
      const placed: Array<{ item: DraftZone; slot: SheetSlot }> = [];

      for (const item of ordered) {
        const sw = Math.max(28, Math.round(item.poseBox.width * s));
        const sh = Math.max(28, Math.round(item.poseBox.height * s));
        if (sw + PAPERDOLL_GUTTER * 2 > W) { ok = false; break; }
        if (x + sw + PAPERDOLL_GUTTER > W) {
          y += rowH + PAPERDOLL_GUTTER + LABEL_BAND_PX;
          x = PAPERDOLL_GUTTER;
          rowH = 0;
        }
        if (y + sh + PAPERDOLL_GUTTER > H) { ok = false; break; }
        placed.push({
          item,
          slot: {
            regionName: item.id,
            x,
            y,
            width: sw,
            height: sh,
            label: item.label,
          },
        });
        x += sw + PAPERDOLL_GUTTER;
        rowH = Math.max(rowH, sh);
      }

      if (ok) {
        bestScale = s;
        bestPlacement = placed;
        break;
      }
    }

    if (!bestPlacement) return null;
    const parts: PaperDollPartSpec[] = bestPlacement.map(({ item, slot }) => ({
      ...item,
      sheetIndex,
      slot,
      sheetScale: bestScale,
    }));
    return {
      scale: bestScale,
      sheetPlan: {
        sheetIndex,
        width: W,
        height: H,
        scale: bestScale,
        backgroundColor: backgroundHex,
        slots: parts.map((p) => p.slot),
        labelBand: LABEL_BAND_PX,
        detailLossWarning: bestScale < 0.75,
      },
      parts,
    };
  };

  const single = tryPackGroup(drafts, 0);
  if (single && single.scale >= 0.78) {
    return {
      sheets: [{ sheetPlan: single.sheetPlan, parts: single.parts }],
      allParts: single.parts,
      supersededTemplateRegions,
    };
  }

  // Split into 2 crisp sheets: Sheet 0 = Head, Torso, Arms; Sheet 1 = Skirt & Legs!
  const upperSet = new Set<string>(['head', 'torso', 'l_upper_arm', 'l_forearm', 'l_hand', 'r_upper_arm', 'r_forearm', 'r_hand']);
  const upperDrafts = drafts.filter((d) => upperSet.has(d.id));
  const lowerDrafts = drafts.filter((d) => !upperSet.has(d.id));

  const s0 = tryPackGroup(upperDrafts, 0);
  const s1 = lowerDrafts.length ? tryPackGroup(lowerDrafts, 1) : null;
  const sheets: PaperDollPlanBundle['sheets'] = [];
  const allParts: PaperDollPartSpec[] = [];
  if (s0) {
    sheets.push({ sheetPlan: s0.sheetPlan, parts: s0.parts });
    allParts.push(...s0.parts);
  }
  if (s1) {
    sheets.push({ sheetPlan: s1.sheetPlan, parts: s1.parts });
    allParts.push(...s1.parts);
  }

  return {
    sheets,
    allParts,
    supersededTemplateRegions,
  };
}

function pointToSegmentDist(px: number, py: number, a: [number, number], b: [number, number]): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / lenSq)) : 0;
  return Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t));
}

function drawDashedCircle(img: RgbaImage, cx: number, cy: number, radius: number, tone: [number, number, number]): void {
  const steps = Math.max(24, Math.round(2 * Math.PI * radius));
  for (let s = 0; s < steps; s += 1) {
    if (Math.floor((s / steps) * 16) % 2 === 1) continue;
    const ang = (s / steps) * Math.PI * 2;
    const px = Math.round(cx + Math.cos(ang) * radius);
    const py = Math.round(cy + Math.sin(ang) * radius);
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
    const at = (py * img.width + px) * 4;
    img.rgba[at] = tone[0];
    img.rgba[at + 1] = tone[1];
    img.rgba[at + 2] = tone[2];
    img.rgba[at + 3] = 255;
  }
}

/**
 * Renders one Step 3B Paper-Doll Sheet Guide on Neutral Studio Gray:
 *   - Pre-stamps unobstructed pixels from `poseMasterMatted` at exact translation `T_i` and uniform `sheetScale`;
 *   - Peels off crossing near-side arm occlusion from `TORSO` (leaving clean studio gray + faint completion contour for AI inpaint!);
 *   - Draws subtle dashed spherical joint-cap guides at every rotational joint!
 */
export function renderPaperDollSheetGuide(
  sheet: PaperDollPlanBundle['sheets'][number],
  poseMasterMatted: RgbaImage,
  viewport: RigViewport,
  facing: 'right' | 'left' | 'front' = 'right',
): RgbaImage {
  const bg = parseHexColor(sheet.sheetPlan.backgroundColor);
  const canvas = createImage(sheet.sheetPlan.width, sheet.sheetPlan.height, [...bg, 255]);
  const guideTone: [number, number, number] = [
    Math.max(38, bg[0] - 18),
    Math.max(38, bg[1] - 18),
    Math.max(42, bg[2] - 16),
  ];

  const poseScaleX = poseMasterMatted.width / viewport.canvasSize;
  const poseScaleY = poseMasterMatted.height / viewport.canvasSize;
  const j = viewport.joints;
  const nearArmSegs: Array<[[number, number], [number, number]]> = facing === 'left'
    ? [[j.lShoulder, j.lElbow], [j.lElbow, j.lWrist], [j.lWrist, j.lHandTip]]
    : [[j.rShoulder, j.rElbow], [j.rElbow, j.rWrist], [j.rWrist, j.rHandTip]];
  const allArmSegs: Array<[[number, number], [number, number]]> = [
    [j.lShoulder, j.lElbow], [j.lElbow, j.lWrist], [j.lWrist, j.lHandTip],
    [j.rShoulder, j.rElbow], [j.rElbow, j.rWrist], [j.rWrist, j.rHandTip],
  ];
  const spineMidX = (j.neck[0] + j.chest[0] + j.pelvis[0]) / 3;
  const headMidX = (j.head[0] + j.headTop[0]) / 2;
  const skirtSpanY = Math.max(24, j.groundY - j.pelvis[1]);

  for (const part of sheet.parts) {
    const { slot, poseBox, sheetScale } = part;
    if (slot.label) {
      drawSlotLabel(canvas, slot, slot.label, sheet.sheetPlan.backgroundColor);
    }

    // 1. Draw faint spherical joint-cap guides first (so anchored Pose-Master pixels paint cleanly over them!).
    for (const cap of part.jointCaps) {
      const cx = slot.x + (cap.poseCenter[0] - poseBox.minX) * sheetScale;
      const cy = slot.y + (cap.poseCenter[1] - poseBox.minY) * sheetScale;
      drawDashedCircle(canvas, cx, cy, cap.poseRadius * sheetScale, guideTone);
    }

    // 2. Stamp unobstructed Pose-Master pixels belonging to this anatomical zone at `0 deg` rotation!
    const isArmZone = part.id === 'l_upper_arm' || part.id === 'r_upper_arm' || part.id === 'l_forearm' || part.id === 'r_forearm';
    for (let sy = 0; sy < slot.height; sy += 1) {
      const pyViewport = poseBox.minY + (sy + 0.5) / sheetScale;
      const srcY = Math.min(poseMasterMatted.height - 1, Math.max(0, Math.round(pyViewport * poseScaleY)));

      for (let sx = 0; sx < slot.width; sx += 1) {
        const pxViewport = poseBox.minX + (sx + 0.5) / sheetScale;

        if (part.id === 'head') {
          // Keep 100% of full hairstyle / twin buns / crowns inside `poseBox`, while peeling shoulders/torso & raised hands!
          const onTorsoBelowNeck = pyViewport > j.neck[1] + j.limbRadiusPx * 0.12
            && pointToSegmentDist(pxViewport, pyViewport, j.neck, j.pelvis) <= j.torsoRadiusPx * 1.15;
          const onRaisedHand = pointToSegmentDist(pxViewport, pyViewport, j.lWrist, j.lHandTip) <= j.limbRadiusPx * 1.85
            || pointToSegmentDist(pxViewport, pyViewport, j.rWrist, j.rHandTip) <= j.limbRadiusPx * 1.85;
          const onShoulderArm = pyViewport > j.neck[1] + j.limbRadiusPx * 0.15
            && (pointToSegmentDist(pxViewport, pyViewport, j.lShoulder, j.lElbow) <= j.limbRadiusPx * 1.35
              || pointToSegmentDist(pxViewport, pyViewport, j.rShoulder, j.rElbow) <= j.limbRadiusPx * 1.35);
          if (onTorsoBelowNeck || onRaisedHand || onShoulderArm) continue;
        } else if (part.id === 'skirt') {
          // Keep 100% unbroken A-line skirt silhouette inside trapezoid around `pelvis -> ground`, excluding outer wide sleeves & crossing arm!
          if (pyViewport < j.pelvis[1] - j.torsoRadiusPx * 0.4) continue;
          const tDown = Math.max(0, Math.min(1, (pyViewport - j.pelvis[1]) / skirtSpanY));
          const maxSkirtHalfW = j.torsoRadiusPx * (1.45 + 3.6 * tDown);
          if (Math.abs(pxViewport - j.pelvis[0]) > maxSkirtHalfW) continue;
          const occludedByArm = allArmSegs.some(([a, b]) => pointToSegmentDist(pxViewport, pyViewport, a, b) <= j.limbRadiusPx * 1.15);
          if (occludedByArm) continue;
        } else {
          const distOwn = pointToSegmentDist(pxViewport, pyViewport, part.poseSegment[0], part.poseSegment[1]);
          if (distOwn > part.poseHalfWidth * 1.25) continue;

          if (part.id === 'torso') {
            const occludedByNearArm = nearArmSegs.some(([a, b]) => pointToSegmentDist(pxViewport, pyViewport, a, b) <= j.limbRadiusPx * 1.15);
            if (occludedByNearArm) continue;
            // Cleanly cut off everything above the neck pivot so zero floating hair/chin halo ever appears above TORSO!
            if (pyViewport < j.neck[1] - j.limbRadiusPx * 0.35) continue;
            if (pyViewport > j.pelvis[1] + j.torsoRadiusPx * 0.9) continue;
          } else if (isArmZone) {
            // Peel head/hair/buns and inner chest/torso core off arm slots so arms never copy hair curls or chest ornaments!
            if (pyViewport < j.neck[1] + j.limbRadiusPx * 0.35 && Math.abs(pxViewport - headMidX) <= j.headRadiusPx * 2.2) {
              continue;
            }
            const distTorso = pointToSegmentDist(pxViewport, pyViewport, j.chest, j.pelvis);
            const shoulderCenter = part.id.startsWith('l_') ? j.lShoulder : j.rShoulder;
            const inShoulderCap = Math.hypot(pxViewport - shoulderCenter[0], pyViewport - shoulderCenter[1]) <= j.limbRadiusPx * 1.05;
            if (!inShoulderCap && (distTorso < j.torsoRadiusPx * 1.08 || Math.abs(pxViewport - spineMidX) <= j.torsoRadiusPx * 1.12)) {
              continue;
            }
          }
        }

        const srcX = Math.min(poseMasterMatted.width - 1, Math.max(0, Math.round(pxViewport * poseScaleX)));
        const srcAt = (srcY * poseMasterMatted.width + srcX) * 4;
        const sa = poseMasterMatted.rgba[srcAt + 3] / 255;
        if (sa <= 0.05) continue;

        const dstAt = ((slot.y + sy) * canvas.width + (slot.x + sx)) * 4;
        canvas.rgba[dstAt] = Math.round(poseMasterMatted.rgba[srcAt] * sa + canvas.rgba[dstAt] * (1 - sa));
        canvas.rgba[dstAt + 1] = Math.round(poseMasterMatted.rgba[srcAt + 1] * sa + canvas.rgba[dstAt + 1] * (1 - sa));
        canvas.rgba[dstAt + 2] = Math.round(poseMasterMatted.rgba[srcAt + 2] * sa + canvas.rgba[dstAt + 2] * (1 - sa));
        canvas.rgba[dstAt + 3] = 255;
      }
    }
  }

  return canvas;
}

/**
 * Deterministic offline stand-in for Step 3B (`reskin-paperdoll`):
 * Preserves pre-anchored Pose-Master pixels AND completes occluded chest/under-skirt fabric + rounded spherical joint overlap caps!
 */
export function fakePaperDollSheetResult(
  sheet: PaperDollPlanBundle['sheets'][number],
  poseMasterMatted: RgbaImage,
  viewport: RigViewport,
  characterRef: RgbaImage,
): RgbaImage {
  const out = renderPaperDollSheetGuide(sheet, poseMasterMatted, viewport);

  let rSum = 0, gSum = 0, bSum = 0, n = 0;
  for (let i = 0; i < characterRef.rgba.length; i += 16) {
    if (characterRef.rgba[i + 3] >= 128) {
      rSum += characterRef.rgba[i];
      gSum += characterRef.rgba[i + 1];
      bSum += characterRef.rgba[i + 2];
      n += 1;
    }
  }
  const baseRgb: [number, number, number] = n
    ? [Math.max(40, Math.round(rSum / n)), Math.max(40, Math.round(gSum / n)), Math.max(50, Math.round(bSum / n))]
    : [168, 56, 78];

  // Fill every anatomical capsule + spherical joint rotation cap smoothly (overwriting faint guide rings while preserving anchored pixels!).
  for (const part of sheet.parts) {
    const { slot, poseBox, sheetScale } = part;
    const p0: [number, number] = [
      slot.x + (part.poseSegment[0][0] - poseBox.minX) * sheetScale,
      slot.y + (part.poseSegment[0][1] - poseBox.minY) * sheetScale,
    ];
    const p1: [number, number] = [
      slot.x + (part.poseSegment[1][0] - poseBox.minX) * sheetScale,
      slot.y + (part.poseSegment[1][1] - poseBox.minY) * sheetScale,
    ];
    const rad = Math.max(8, part.poseHalfWidth * 0.78 * sheetScale);
    const fill: [number, number, number] = part.id === 'head'
      ? [240, 202, 180]
      : part.id.endsWith('hand')
        ? [240, 202, 180]
        : part.id.endsWith('foot')
          ? [46, 40, 54]
          : baseRgb;

    for (let sy = 4; sy < slot.height - 4; sy += 1) {
      for (let sx = 4; sx < slot.width - 4; sx += 1) {
        const px = slot.x + sx;
        const py = slot.y + sy;
        const dSeg = pointToSegmentDist(px, py, p0, p1);
        let inCap = false;
        for (const cap of part.jointCaps) {
          const cx = slot.x + (cap.poseCenter[0] - poseBox.minX) * sheetScale;
          const cy = slot.y + (cap.poseCenter[1] - poseBox.minY) * sheetScale;
          if (Math.hypot(px - cx, py - cy) <= cap.poseRadius * sheetScale) {
            inCap = true;
            break;
          }
        }
        if (dSeg > rad && !inCap) continue;
        const at = (py * out.width + px) * 4;
        const isRim = dSeg >= rad - 1.8 && !inCap;
        out.rgba[at] = isRim ? 24 : fill[0];
        out.rgba[at + 1] = isRim ? 20 : fill[1];
        out.rgba[at + 2] = isRim ? 30 : fill[2];
        out.rgba[at + 3] = 255;
      }
    }
  }
  return out;
}

function bilinearResizeStraightRgba(src: RgbaImage, targetW: number, targetH: number): RgbaImage {
  if (src.width === targetW && src.height === targetH) return src;
  const out = createImage(targetW, targetH);
  for (let oy = 0; oy < targetH; oy += 1) {
    const sy = Math.max(0, Math.min(src.height - 1, ((oy + 0.5) * src.height) / targetH - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(src.height - 1, y0 + 1), fy = sy - y0;
    for (let ox = 0; ox < targetW; ox += 1) {
      const sx = Math.max(0, Math.min(src.width - 1, ((ox + 0.5) * src.width) / targetW - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(src.width - 1, x0 + 1), fx = sx - x0;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const i00 = (y0 * src.width + x0) * 4, i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4, i11 = (y1 * src.width + x1) * 4;

      const a00 = src.rgba[i00 + 3] * w00;
      const a10 = src.rgba[i10 + 3] * w10;
      const a01 = src.rgba[i01 + 3] * w01;
      const a11 = src.rgba[i11 + 3] * w11;
      const aSum = a00 + a10 + a01 + a11;
      const dst = (oy * targetW + ox) * 4;
      if (aSum <= 1e-3) continue;
      out.rgba[dst] = Math.round((src.rgba[i00] * a00 + src.rgba[i10] * a10 + src.rgba[i01] * a01 + src.rgba[i11] * a11) / aSum);
      out.rgba[dst + 1] = Math.round((src.rgba[i00 + 1] * a00 + src.rgba[i10 + 1] * a10 + src.rgba[i01 + 1] * a01 + src.rgba[i11 + 1] * a11) / aSum);
      out.rgba[dst + 2] = Math.round((src.rgba[i00 + 2] * a00 + src.rgba[i10 + 2] * a10 + src.rgba[i01 + 2] * a01 + src.rgba[i11 + 2] * a11) / aSum);
      out.rgba[dst + 3] = Math.max(0, Math.min(255, Math.round(aSum)));
    }
  }
  return out;
}

/**
 * Extracts and neural-mattes all anatomical slots across the Step 3B Paper-Doll sheet(s) and binds
 * their exact closed-form inverse translation `T_i⁻¹` back to Pose-Master & Spine world space!
 */
export async function extractPaperDollParts(
  bundle: PaperDollPlanBundle,
  sheetResults: readonly RgbaImage[],
  viewport: RigViewport,
  matteSlotsFn: (sheet: RgbaImage, slots: readonly SheetSlot[], backgroundHex: string) => Promise<ReadonlyMap<string, NeuralMatteResult>>,
): Promise<ExtractedPaperDollPart[]> {
  const extracted: ExtractedPaperDollPart[] = [];

  for (let sIdx = 0; sIdx < bundle.sheets.length; sIdx += 1) {
    const sheet = bundle.sheets[sIdx];
    const resImg = sheetResults[sIdx];
    if (!resImg) throw new Error(`PAPERDOLL_SHEET_RESULT_MISSING:${sIdx}`);

    const scaleX = resImg.width / sheet.sheetPlan.width;
    const scaleY = resImg.height / sheet.sheetPlan.height;
    const scaledSlots: SheetSlot[] = sheet.parts.map((spec) => {
      const sx = Math.max(0, Math.round(spec.slot.x * scaleX));
      const sy = Math.max(0, Math.round(spec.slot.y * scaleY));
      return {
        regionName: spec.id,
        x: sx,
        y: sy,
        width: Math.min(resImg.width - sx, Math.round(spec.slot.width * scaleX)),
        height: Math.min(resImg.height - sy, Math.round(spec.slot.height * scaleY)),
      };
    });
    const mattedBySlot = await matteSlotsFn(resImg, scaledSlots, sheet.sheetPlan.backgroundColor);

    for (const spec of sheet.parts) {
      const matted = mattedBySlot.get(spec.id);
      if (!matted) throw new Error(`PAPERDOLL_SLOT_MATTE_MISSING:${spec.id}`);
      const poseAlignedImage = bilinearResizeStraightRgba(matted.image, spec.poseBox.width, spec.poseBox.height);

      const toPoseScreen = (px: number, py: number): [number, number] => [
        spec.poseBox.minX + px,
        spec.poseBox.minY + py,
      ];
      const toSpineWorld = (px: number, py: number): [number, number] => viewport.toWorld(
        spec.poseBox.minX + px,
        spec.poseBox.minY + py,
      );

      extracted.push({
        spec,
        slotImage: matted.image,
        poseAlignedImage,
        toPoseScreen,
        toSpineWorld,
        opaquePixels: matted.diagnostics.opaquePixels,
      });
    }
  }

  return extracted;
}
