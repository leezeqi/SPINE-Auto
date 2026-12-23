// Step 2 of the Cross-Structure Closed-Loop Pipeline:
//   1. Exact pure-TS constrained skeleton viewport (`computeRigViewport`) matching WebGL frame capture 1:1;
//   2. Costume-free Anatomical Rig Mannequin Guide (`renderRigMannequinGuide`) on Neutral Studio Gray (`#808080`),
//      eliminating old template beard/robe/ribbon/summon silhouette pollution;
//   3. Cross-Structure Inventory Analyzer (`analyzeCrossStructureInventory`) fusing neural-matted 2K Pose Master
//      silhouette geometry with optional VLM structured audit.
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type {
  StaticTemplate,
  TemplateCoreBones,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelDoc } from '../skel/codec.ts';
import {
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  resolveLinkedMeshParent,
  type BoneWorld,
} from '../skel/pose.ts';
import { isHead, isOrnament } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { RgbaImage } from './contracts.ts';
import { headGauge } from './headFit.ts';
import { cloneImage, createImage, parseHexColor } from './image.ts';
import { STUDIO_MID_GRAY_HEX } from './neuralMatting.ts';
import { attachmentName, firstDeform, meshWorldPoints, poseMaps, type PoseFrame } from './poseGeometry.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { attachmentPath, weaponSlots } from './weaponSkeleton.ts';

export const POSE_MASTER_DEFAULT_SIZE = 1024;

export type LowerGarmentKind = 'one_piece_skirt' | 'robe_hem' | 'split_pants';

export type ScreenBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type RigJointScreenMap = {
  head: [number, number];
  headTop: [number, number];
  neck: [number, number];
  chest: [number, number];
  torso: [number, number];
  pelvis: [number, number];
  lShoulder: [number, number];
  lElbow: [number, number];
  lWrist: [number, number];
  lHandTip: [number, number];
  rShoulder: [number, number];
  rElbow: [number, number];
  rWrist: [number, number];
  rHandTip: [number, number];
  lHip: [number, number];
  lKnee: [number, number];
  lAnkle: [number, number];
  lToe: [number, number];
  rHip: [number, number];
  rKnee: [number, number];
  rAnkle: [number, number];
  rToe: [number, number];
  groundY: number;
  torsoRadiusPx: number;
  limbRadiusPx: number;
  headRadiusPx: number;
};

export type RigViewport = {
  canvasSize: number;
  padding: number;
  scale: number;
  /** Spine native Y-up world -> image Y-down pixels: `ix = a*wx + c*wy + tx`, `iy = b*wx + d*wy + ty` (`a = scale, d = -scale`). */
  worldToImage: [number, number, number, number, number, number];
  bones: readonly BoneWorld[];
  worldBounds: ScreenBox;
  joints: RigJointScreenMap;
  facing: TemplateRigProfile['facing'];
  toImage: (wx: number, wy: number) => [number, number];
  toWorld: (ix: number, iy: number) => [number, number];
};

export type CrossStructureRibbonSpec = {
  id: string;
  side: 'left' | 'right';
  poseBounds: ScreenBox;
  anchorPose: [number, number];
  tipPose: [number, number];
  anchorWorld: [number, number];
  tipWorld: [number, number];
};

export type CrossStructureInventory = {
  hasBackHair: boolean;
  backHairPoseBounds?: ScreenBox;
  hasCape: boolean;
  capePoseBounds?: ScreenBox;
  ribbonCount: number;
  ribbons: CrossStructureRibbonSpec[];
  lowerGarmentKind: LowerGarmentKind;
  skirtPoseBounds?: ScreenBox;
  wideSleeves: boolean;
  needsNewWeapon: boolean;
};

export type VlmCrossStructureHint = {
  hasBackHair?: boolean;
  hasCape?: boolean;
  ribbonCount?: number;
  lowerGarment?: LowerGarmentKind;
  wideSleeves?: boolean;
  notes?: string;
};

function boneTipWorld(doc: SkelDoc, bones: readonly BoneWorld[], boneIdx: number | undefined, fallbackLenWorld: number): [number, number] | null {
  if (boneIdx === undefined || !bones[boneIdx]) return null;
  const bw = bones[boneIdx];
  const len = Math.max(fallbackLenWorld, doc.bones[boneIdx]?.length ?? 0);
  return [bw.worldX + bw.a * len, bw.worldY + bw.c * len];
}

function bonePosWorld(bones: readonly BoneWorld[], boneIdx: number | undefined, fallback: [number, number]): [number, number] {
  if (boneIdx !== undefined && bones[boneIdx]) {
    return [bones[boneIdx].worldX, bones[boneIdx].worldY];
  }
  return fallback;
}

/** Computes constrained skeleton world bounds across active non-unused attachments at `t_ref`. */
function computeActiveSkeletonWorldBounds(
  template: StaticTemplate,
  doc: SkelDoc,
  profile: TemplateRigProfile,
  bones: readonly BoneWorld[],
  activeBySlot?: ReadonlyMap<number, string>,
): ScreenBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includePt = (wx: number, wy: number) => {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  };

  // Sample attachment corners/vertices on active character & mount slots (excluding dead slices, summoned effects, AND weapons since Pose Master is weaponless!).
  // Filter strictly to attachments active at `(idleAnimation, idleReferenceTime)` first so inactive full-screen slash/attack frames never shrink the mannequin.
  const skin = doc.skins[0];
  const accumulateFromSkin = (onlyIdleActive: boolean) => {
    if (!skin) return;
    const restrictActive = onlyIdleActive && Boolean(activeBySlot && activeBySlot.size > 0);
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      const role = profile.partRoles[part.regionName];
      if (role?.isUnused || role?.kind === 'effect' || role?.kind === 'weapon') continue;
      for (const use of part.attachmentUses) {
        if (restrictActive && !activeBySlot!.has(use.slotIndex)) continue;
        const wanted = restrictActive ? activeBySlot!.get(use.slotIndex) : undefined;
        const slot = doc.slots[use.slotIndex];
        const bw = slot ? bones[slot.bone] : undefined;
        if (!slot || !bw) continue;
        const group = skin.slots.find((g) => g.slot === use.slotIndex);
        if (!group) continue;
        for (const entry of group.entries) {
          if (wanted !== undefined) {
            const keyStr = attachmentName(doc, entry.key, entry.attachment);
            const pathStr = (entry.attachment.type === 'region' || entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh')
              ? attachmentPath(doc, entry.key, entry.attachment)
              : null;
            if (keyStr !== wanted && pathStr !== wanted) continue;
          }
          const att = entry.attachment;
          if (att.type === 'region') {
            const hw = (att.width * att.scaleX) / 2;
            const hh = (att.height * att.scaleY) / 2;
            const rad = (att.rotation * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            for (const [cx, cy] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
              const lx = att.x + cx * cos - cy * sin;
              const ly = att.y + cx * sin + cy * cos;
              includePt(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
            }
          } else if (att.type === 'mesh' || att.type === 'linkedmesh') {
            const mesh = att.type === 'mesh'
              ? att
              : resolveLinkedMeshParent(doc, use.slotIndex, 0, att)?.mesh ?? null;
            if (!mesh) continue;
            if (!mesh.vertices.weighted) {
              const xy = mesh.vertices.xy;
              for (let i = 0; i + 1 < xy.length; i += 2) {
                includePt(bw.a * xy[i] + bw.b * xy[i + 1] + bw.worldX, bw.c * xy[i] + bw.d * xy[i + 1] + bw.worldY);
              }
            } else {
              for (const pv of mesh.vertices.perVertex) {
                let wx = 0;
                let wy = 0;
                for (const [bi, bx, by, w] of pv) {
                  const mb = bones[bi];
                  if (!mb) continue;
                  wx += (mb.a * bx + mb.b * by + mb.worldX) * w;
                  wy += (mb.c * bx + mb.d * by + mb.worldY) * w;
                }
                includePt(wx, wy);
              }
            }
          }
        }
      }
    }
  };
  accumulateFromSkin(true);
  if (!Number.isFinite(minX) || maxX - minX < 10 || maxY - minY < 10) {
    minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
    accumulateFromSkin(false);
  }

  if (!Number.isFinite(minX)) {
    for (let i = 1; i < bones.length; i += 1) {
      includePt(bones[i].worldX, bones[i].worldY);
    }
  }
  if (!Number.isFinite(minX) || maxX - minX < 10 || maxY - minY < 10) {
    minX = -120;
    maxX = 120;
    minY = 0;
    maxY = 260;
  }

  // Reserve generous breathing margin above head & around hands for cross-structure tall crowns / twin buns / wide sleeves / long hair.
  const w = maxX - minX;
  const h = maxY - minY;
  const padX = w * 0.20;
  const padTop = h * 0.16;
  const padBot = h * 0.05;
  return {
    minX: minX - padX,
    minY: minY - padBot,
    maxX: maxX + padX,
    maxY: maxY + padTop,
    width: w + padX * 2,
    height: h + padTop + padBot,
  };
}

/**
 * Evaluates the template's constrained skeleton at `(idleAnimation, idleReferenceTime)` and builds
 * the exact 1:1 `RigViewport` + projected anatomical joint screen coordinates.
 */
export function computeRigViewport(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
  canvasSize = POSE_MASTER_DEFAULT_SIZE,
  padding = 48,
  overridePixiWorldToImage?: [number, number, number, number, number, number],
): RigViewport {
  const profile = rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const pose = doc.animations.some((a) => a.name === profile.idleAnimation)
    ? evaluateAnimationPose(doc, profile.idleAnimation, profile.idleReferenceTime)
    : null;
  const bones = pose?.bones ?? evaluateSetupWorldTransforms(doc);
  const activeBySlot = new Map<number, string>();
  if (pose) {
    for (const active of pose.activeSlots) activeBySlot.set(active.slot, active.attachment);
  } else {
    doc.slots.forEach((slot, sIdx) => {
      const name = refString(doc, slot.attachment);
      if (name) activeBySlot.set(sIdx, name);
    });
  }
  const worldBounds = computeActiveSkeletonWorldBounds(template, doc, profile, bones, activeBySlot);

  let scale: number;
  let tx: number;
  let ty: number;
  if (overridePixiWorldToImage) {
    // Pixi's worldToImage `[s, 0, 0, s, tx, ty]` acts on `wy_pixi = -wy_spine`, so for Spine Y-up `d = -s` with identical `tx, ty`!
    scale = overridePixiWorldToImage[0];
    tx = overridePixiWorldToImage[4];
    ty = overridePixiWorldToImage[5];
  } else {
    scale = Math.min(
      (canvasSize - padding * 2) / Math.max(1, worldBounds.width),
      (canvasSize - padding * 2) / Math.max(1, worldBounds.height),
    );
    const cx = (worldBounds.minX + worldBounds.maxX) / 2;
    const cy = (worldBounds.minY + worldBounds.maxY) / 2;
    tx = canvasSize / 2 - cx * scale;
    ty = canvasSize / 2 + cy * scale;
  }

  const worldToImage: [number, number, number, number, number, number] = [scale, 0, 0, -scale, tx, ty];
  const toImage = (wx: number, wy: number): [number, number] => [wx * scale + tx, -wy * scale + ty];
  const toWorld = (ix: number, iy: number): [number, number] => [(ix - tx) / scale, (ty - iy) / scale];

  const cb: TemplateCoreBones = profile.coreBones;
  const groundWorldY = profile.anchors.groundWorldY ?? worldBounds.minY;
  const charHeightWorld = Math.max(60, (worldBounds.maxY - groundWorldY) * 0.88);

  const pelvisW = bonePosWorld(bones, cb.pelvis ?? cb.torso, [(worldBounds.minX + worldBounds.maxX) / 2, groundWorldY + charHeightWorld * 0.48]);
  const torsoW = bonePosWorld(bones, cb.torso ?? cb.pelvis, [pelvisW[0], pelvisW[1] + charHeightWorld * 0.12]);
  const chestW = bonePosWorld(bones, cb.chest ?? cb.torso, [torsoW[0], torsoW[1] + charHeightWorld * 0.12]);
  const headW = bonePosWorld(bones, cb.head, [chestW[0], groundWorldY + charHeightWorld * 0.80]);
  const neckW = profile.anchors.neckChinWorld
    ?? bonePosWorld(bones, cb.neck, [(chestW[0] + headW[0]) / 2, (chestW[1] + headW[1]) / 2]);

  const headTopW: [number, number] = boneTipWorld(doc, bones, cb.head, charHeightWorld * 0.18)
    ?? [headW[0], headW[1] + charHeightWorld * 0.18];

  const shoulderSpanW = charHeightWorld * 0.15;
  const hipSpanW = charHeightWorld * 0.09;
  const dirSign = profile.facing === 'left' ? -1 : 1;

  const lShoulderW = bonePosWorld(bones, cb.lUpperArm, [chestW[0] + dirSign * shoulderSpanW * 0.75, chestW[1] + charHeightWorld * 0.03]);
  const rShoulderW = bonePosWorld(bones, cb.rUpperArm, [chestW[0] - dirSign * shoulderSpanW * 0.85, chestW[1] + charHeightWorld * 0.03]);
  const lElbowW = bonePosWorld(bones, cb.lForearm, boneTipWorld(doc, bones, cb.lUpperArm, charHeightWorld * 0.14) ?? [lShoulderW[0] + dirSign * shoulderSpanW * 0.4, lShoulderW[1] - charHeightWorld * 0.14]);
  const rElbowW = bonePosWorld(bones, cb.rForearm, boneTipWorld(doc, bones, cb.rUpperArm, charHeightWorld * 0.14) ?? [rShoulderW[0] - dirSign * shoulderSpanW * 0.4, rShoulderW[1] - charHeightWorld * 0.14]);
  const lWristW = bonePosWorld(bones, cb.lHand, boneTipWorld(doc, bones, cb.lForearm, charHeightWorld * 0.13) ?? [lElbowW[0] + dirSign * shoulderSpanW * 0.3, lElbowW[1] - charHeightWorld * 0.12]);
  const rWristW = bonePosWorld(bones, cb.rHand, boneTipWorld(doc, bones, cb.rForearm, charHeightWorld * 0.13) ?? [rElbowW[0] - dirSign * shoulderSpanW * 0.2, rElbowW[1] - charHeightWorld * 0.12]);
  const lHandTipW = boneTipWorld(doc, bones, cb.lHand, charHeightWorld * 0.07) ?? [lWristW[0] + dirSign * charHeightWorld * 0.04, lWristW[1] - charHeightWorld * 0.06];
  const rHandTipW = boneTipWorld(doc, bones, cb.rHand, charHeightWorld * 0.07) ?? [rWristW[0] + dirSign * charHeightWorld * 0.03, rWristW[1] - charHeightWorld * 0.06];

  const lHipW = bonePosWorld(bones, cb.lThigh, [pelvisW[0] + dirSign * hipSpanW, pelvisW[1] - charHeightWorld * 0.03]);
  const rHipW = bonePosWorld(bones, cb.rThigh, [pelvisW[0] - dirSign * hipSpanW, pelvisW[1] - charHeightWorld * 0.03]);
  const lKneeW = bonePosWorld(bones, cb.lShin, boneTipWorld(doc, bones, cb.lThigh, charHeightWorld * 0.20) ?? [lHipW[0] + dirSign * hipSpanW * 0.25, (lHipW[1] + groundWorldY) / 2]);
  const rKneeW = bonePosWorld(bones, cb.rShin, boneTipWorld(doc, bones, cb.rThigh, charHeightWorld * 0.20) ?? [rHipW[0] - dirSign * hipSpanW * 0.25, (rHipW[1] + groundWorldY) / 2]);
  const lAnkleW = bonePosWorld(bones, cb.lFoot, boneTipWorld(doc, bones, cb.lShin, charHeightWorld * 0.20) ?? [lKneeW[0], groundWorldY + charHeightWorld * 0.05]);
  const rAnkleW = bonePosWorld(bones, cb.rFoot, boneTipWorld(doc, bones, cb.rShin, charHeightWorld * 0.20) ?? [rKneeW[0], groundWorldY + charHeightWorld * 0.05]);
  const lToeW = boneTipWorld(doc, bones, cb.lFoot, charHeightWorld * 0.08) ?? [lAnkleW[0] + dirSign * charHeightWorld * 0.07, groundWorldY + charHeightWorld * 0.015];
  const rToeW = boneTipWorld(doc, bones, cb.rFoot, charHeightWorld * 0.08) ?? [rAnkleW[0] + dirSign * charHeightWorld * 0.07, groundWorldY + charHeightWorld * 0.015];

  const bodyPx = Math.max(120, Math.abs(toImage(0, headTopW[1])[1] - toImage(0, groundWorldY)[1]));
  const headRadiusPx = Math.max(22, Math.min(92, Math.hypot(
    toImage(headTopW[0], headTopW[1])[0] - toImage(neckW[0], neckW[1])[0],
    toImage(headTopW[0], headTopW[1])[1] - toImage(neckW[0], neckW[1])[1],
  ) * 0.56 || bodyPx * 0.11));

  const joints: RigJointScreenMap = {
    head: toImage(headW[0], headW[1]),
    headTop: toImage(headTopW[0], headTopW[1]),
    neck: toImage(neckW[0], neckW[1]),
    chest: toImage(chestW[0], chestW[1]),
    torso: toImage(torsoW[0], torsoW[1]),
    pelvis: toImage(pelvisW[0], pelvisW[1]),
    lShoulder: toImage(lShoulderW[0], lShoulderW[1]),
    lElbow: toImage(lElbowW[0], lElbowW[1]),
    lWrist: toImage(lWristW[0], lWristW[1]),
    lHandTip: toImage(lHandTipW[0], lHandTipW[1]),
    rShoulder: toImage(rShoulderW[0], rShoulderW[1]),
    rElbow: toImage(rElbowW[0], rElbowW[1]),
    rWrist: toImage(rWristW[0], rWristW[1]),
    rHandTip: toImage(rHandTipW[0], rHandTipW[1]),
    lHip: toImage(lHipW[0], lHipW[1]),
    lKnee: toImage(lKneeW[0], lKneeW[1]),
    lAnkle: toImage(lAnkleW[0], lAnkleW[1]),
    lToe: toImage(lToeW[0], lToeW[1]),
    rHip: toImage(rHipW[0], rHipW[1]),
    rKnee: toImage(rKneeW[0], rKneeW[1]),
    rAnkle: toImage(rAnkleW[0], rAnkleW[1]),
    rToe: toImage(rToeW[0], rToeW[1]),
    groundY: toImage(0, groundWorldY)[1],
    torsoRadiusPx: Math.max(20, Math.round(bodyPx * 0.095)),
    limbRadiusPx: Math.max(10, Math.round(bodyPx * 0.038)),
    headRadiusPx: Math.round(headRadiusPx),
  };

  return {
    canvasSize,
    padding,
    scale,
    worldToImage,
    bones,
    worldBounds,
    joints,
    facing: profile.facing,
    toImage,
    toWorld,
  };
}

function blendPx(img: RgbaImage, x: number, y: number, rgb: [number, number, number], alpha: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const at = (y * img.width + x) * 4;
  const inv = 1 - alpha;
  img.rgba[at] = Math.round(rgb[0] * alpha + img.rgba[at] * inv);
  img.rgba[at + 1] = Math.round(rgb[1] * alpha + img.rgba[at + 1] * inv);
  img.rgba[at + 2] = Math.round(rgb[2] * alpha + img.rgba[at + 2] * inv);
  img.rgba[at + 3] = 255;
}

/** Anti-aliased tapered capsule primitive with rim shading so limb volume & joint order read clearly to vision/image models. */
function drawShadedCapsule(
  img: RgbaImage,
  p0: [number, number],
  p1: [number, number],
  r0: number,
  r1: number,
  fillRgb: [number, number, number],
  rimRgb: [number, number, number],
  alpha = 1,
): void {
  const minX = Math.max(0, Math.floor(Math.min(p0[0] - r0, p1[0] - r1) - 2));
  const maxX = Math.min(img.width - 1, Math.ceil(Math.max(p0[0] + r0, p1[0] + r1) + 2));
  const minY = Math.max(0, Math.floor(Math.min(p0[1] - r0, p1[1] - r1) - 2));
  const maxY = Math.min(img.height - 1, Math.ceil(Math.max(p0[1] + r0, p1[1] + r1) + 2));

  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const lenSq = vx * vx + vy * vy;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - p0[0]) * vx + (y - p0[1]) * vy) / lenSq)) : 0;
      const cx = p0[0] + vx * t;
      const cy = p0[1] + vy * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1.2) continue;
      const cov = d <= r - 0.8 ? 1 : Math.max(0, (r + 1.2 - d) / 2);
      const isRim = d >= r - 2.0;
      const shade = isRim ? 0 : Math.max(0, 1 - (d / Math.max(1, r)) * 0.22);
      const rgb: [number, number, number] = isRim
        ? rimRgb
        : [
          Math.min(255, Math.round(fillRgb[0] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[1] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[2] * (0.86 + 0.18 * shade))),
        ];
      blendPx(img, x, y, rgb, cov * alpha);
    }
  }
}

function drawJointSphere(img: RgbaImage, center: [number, number], radius: number, fill: [number, number, number], rim: [number, number, number]): void {
  drawShadedCapsule(img, center, center, radius, radius, fill, rim, 1);
}

/**
 * Renders the clean, costume-free Anatomical Rig Mannequin Pose Guide at `t_ref` on Neutral Studio Gray (`#808080`).
 * Zero old costume pixels (beards, wide sleeves, tattered ribbons, demon skulls) appear on the canvas!
 */
export function renderRigMannequinGuide(
  template: StaticTemplate,
  doc: SkelDoc,
  options: {
    rigProfile?: TemplateRigProfile;
    viewport?: RigViewport;
    canvasSize?: number;
    backgroundHex?: string;
  } = {},
): { guide: RgbaImage; viewport: RigViewport } {
  const profile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const canvasSize = options.canvasSize ?? POSE_MASTER_DEFAULT_SIZE;
  const viewport = options.viewport ?? computeRigViewport(template, doc, profile, canvasSize);
  const bg = parseHexColor(options.backgroundHex ?? STUDIO_MID_GRAY_HEX);
  const guide = createImage(canvasSize, canvasSize, [...bg, 255]);

  const j = viewport.joints;
  const lr = j.limbRadiusPx;
  const tr = j.torsoRadiusPx;
  const hr = j.headRadiusPx;

  // Subtle ground baseline tick so feet plant accurately without floating.
  const gy = Math.round(j.groundY);
  if (gy >= 4 && gy < canvasSize - 4) {
    const gx0 = Math.max(16, Math.round(Math.min(j.lAnkle[0], j.rAnkle[0], j.pelvis[0]) - tr * 1.8));
    const gx1 = Math.min(canvasSize - 16, Math.round(Math.max(j.lToe[0], j.rToe[0], j.pelvis[0]) + tr * 1.8));
    for (let x = gx0; x <= gx1; x += 1) {
      blendPx(guide, x, gy, [96, 98, 104], 0.55);
    }
  }

  // Optional simplified mount body cushion on `mounted_composite` so rider straddle height is clear.
  if (profile.archetype === 'mounted_composite' && profile.coreBones.mountRoot !== undefined) {
    const mw = viewport.bones[profile.coreBones.mountRoot];
    if (mw) {
      const mp = viewport.toImage(mw.worldX, mw.worldY);
      const dir = profile.facing === 'left' ? -1 : 1;
      drawShadedCapsule(
        guide,
        [mp[0] - dir * tr * 1.3, Math.max(mp[1], j.pelvis[1] + tr * 0.8)],
        [mp[0] + dir * tr * 1.4, Math.max(mp[1], j.pelvis[1] + tr * 0.65)],
        tr * 1.15,
        tr * 1.05,
        [152, 146, 138],
        [92, 88, 84],
        0.78,
      );
    }
  }

  // Determine far-side vs near-side limbs from character facing (`right` in SA 3/4 view => left arm `zuoshou` is far/forward-side, right arm `youshou` is near/viewer-side).
  const farIsLeft = profile.facing !== 'left';
  const farTone: [number, number, number] = [156, 168, 186];
  const farRim: [number, number, number] = [74, 82, 96];
  const torsoTone: [number, number, number] = [212, 206, 198];
  const torsoRim: [number, number, number] = [78, 74, 72];
  const nearTone: [number, number, number] = [224, 198, 178];
  const nearRim: [number, number, number] = [84, 68, 58];
  const jointTone: [number, number, number] = [238, 224, 196];

  const drawArm = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const sh = side === 'left' ? j.lShoulder : j.rShoulder;
    const el = side === 'left' ? j.lElbow : j.rElbow;
    const wr = side === 'left' ? j.lWrist : j.rWrist;
    const tip = side === 'left' ? j.lHandTip : j.rHandTip;
    drawShadedCapsule(guide, sh, el, lr * 1.05, lr * 0.88, fill, rim);
    drawJointSphere(guide, sh, lr * 1.08, jointTone, rim);
    drawShadedCapsule(guide, el, wr, lr * 0.88, lr * 0.72, fill, rim);
    drawJointSphere(guide, el, lr * 0.90, jointTone, rim);
    drawShadedCapsule(guide, wr, tip, lr * 0.75, lr * 0.62, fill, rim);
    drawJointSphere(guide, wr, lr * 0.74, jointTone, rim);
  };

  const drawLeg = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const hip = side === 'left' ? j.lHip : j.rHip;
    const kn = side === 'left' ? j.lKnee : j.rKnee;
    const an = side === 'left' ? j.lAnkle : j.rAnkle;
    const toe = side === 'left' ? j.lToe : j.rToe;
    drawShadedCapsule(guide, hip, kn, lr * 1.28, lr * 1.02, fill, rim);
    drawJointSphere(guide, hip, lr * 1.24, jointTone, rim);
    drawShadedCapsule(guide, kn, an, lr * 1.02, lr * 0.80, fill, rim);
    drawJointSphere(guide, kn, lr * 1.02, jointTone, rim);
    drawShadedCapsule(guide, an, toe, lr * 0.84, lr * 0.66, fill, rim);
    drawJointSphere(guide, an, lr * 0.82, jointTone, rim);
  };

  // 1. Far-side limbs behind torso
  drawLeg(farIsLeft ? 'left' : 'right', farTone, farRim);
  drawArm(farIsLeft ? 'left' : 'right', farTone, farRim);

  // 2. Pelvis, Torso/Ribcage, Neck, and Head with 3/4 orientation cross-lines
  drawShadedCapsule(guide, j.pelvis, j.torso, tr * 0.95, tr * 0.88, torsoTone, torsoRim);
  drawShadedCapsule(guide, j.torso, j.chest, tr * 0.92, tr * 1.08, torsoTone, torsoRim);
  drawShadedCapsule(guide, j.chest, j.neck, tr * 0.62, lr * 0.85, torsoTone, torsoRim);

  const headCenter: [number, number] = [
    (j.neck[0] * 0.35 + j.head[0] * 0.35 + j.headTop[0] * 0.30),
    (j.neck[1] * 0.25 + j.head[1] * 0.35 + j.headTop[1] * 0.40),
  ];
  const faceDir = profile.facing === 'right' ? 1 : profile.facing === 'left' ? -1 : 0;
  // Back-side ear capsule + 3D Loomis cranium + directional jaw taper + protruding nose wedge so facing is unmistakable!
  if (faceDir !== 0) {
    drawShadedCapsule(
      guide,
      [headCenter[0] - faceDir * hr * 0.58, headCenter[1] - hr * 0.02],
      [headCenter[0] - faceDir * hr * 0.55, headCenter[1] + hr * 0.18],
      Math.max(2.6, hr * 0.18),
      Math.max(2.4, hr * 0.15),
      [206, 188, 170],
      torsoRim,
    );
  }
  drawShadedCapsule(guide, [headCenter[0], headCenter[1] + hr * 0.18], [headCenter[0], headCenter[1] - hr * 0.18], hr * 0.88, hr * 0.94, [234, 216, 198], torsoRim);
  if (faceDir !== 0) {
    drawShadedCapsule(
      guide,
      [headCenter[0] + faceDir * hr * 0.10, headCenter[1] + hr * 0.20],
      [headCenter[0] + faceDir * hr * 0.28, headCenter[1] + hr * 0.82],
      hr * 0.64,
      hr * 0.36,
      [234, 216, 198],
      torsoRim,
    );
  }

  // Draw bold 3/4 facial center meridian + brow/eye-line band + protruding 3D nose-bridge wedge on the facing front.
  const faceShiftX = faceDir * hr * 0.38;
  const lineRadius = Math.max(2.0, hr * 0.044);
  drawShadedCapsule(
    guide,
    [headCenter[0] + faceShiftX, headCenter[1] - hr * 0.72],
    [headCenter[0] + (faceDir !== 0 ? faceDir * hr * 0.32 : 0), headCenter[1] + hr * 0.80],
    lineRadius,
    lineRadius,
    [80, 70, 64],
    [80, 70, 64],
    0.9,
  );
  drawShadedCapsule(
    guide,
    [headCenter[0] - hr * (faceDir !== 0 ? 0.24 : 0.58) + faceShiftX * 0.25, headCenter[1] - hr * 0.06],
    [headCenter[0] + hr * (faceDir !== 0 ? 0.76 : 0.58) * (faceDir || 1), headCenter[1] - hr * 0.06],
    lineRadius,
    lineRadius,
    [80, 70, 64],
    [80, 70, 64],
    0.9,
  );
  if (faceDir !== 0) {
    drawShadedCapsule(
      guide,
      [headCenter[0] + faceDir * hr * 0.44, headCenter[1] - hr * 0.06],
      [headCenter[0] + faceDir * hr * 0.82, headCenter[1] + hr * 0.16],
      Math.max(2.5, hr * 0.16),
      Math.max(1.9, hr * 0.10),
      [244, 226, 208],
      torsoRim,
    );
  }

  // 3. Near-side limbs in front of torso
  drawLeg(farIsLeft ? 'right' : 'left', nearTone, nearRim);
  drawArm(farIsLeft ? 'right' : 'left', nearTone, nearRim);

  return { guide, viewport };
}

function makeBox(minX: number, minY: number, maxX: number, maxY: number): ScreenBox {
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX + 1),
    height: Math.max(0, maxY - minY + 1),
  };
}

function pointToSegDist2D(px: number, py: number, a: [number, number], b: [number, number]): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / lenSq)) : 0;
  return Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t));
}

/**
 * Analyzes the neural-matted 2K Pose Master against the Rig Mannequin's anatomical skeleton zones
 * (plus optional VLM `vlmHint` & user prompt cues) to produce a deterministic `CrossStructureInventory`.
 */
export function analyzeCrossStructureInventory(
  poseMasterMatted: RgbaImage,
  viewport: RigViewport,
  rigProfile: TemplateRigProfile,
  options: {
    hasWeaponReference?: boolean;
    userPrompt?: string;
    vlmHint?: VlmCrossStructureHint | null;
  } = {},
): CrossStructureInventory {
  const { width, height, rgba } = poseMasterMatted;
  const j = viewport.joints;
  const scaleX = width / viewport.canvasSize;
  const scaleY = height / viewport.canvasSize;
  const sx = (x: number) => Math.round(x * scaleX);
  const sy = (y: number) => Math.round(y * scaleY);
  const sr = (r: number) => r * ((scaleX + scaleY) / 2);

  const solidAt = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return rgba[(y * width + x) * 4 + 3] >= 128;
  };

  // Back side direction in screen X (`facing === 'right'` => back is toward `-X`, front is `+X`).
  const backDirX = rigProfile.facing === 'left' ? 1 : -1;
  const headCx = sx((j.head[0] + j.headTop[0]) / 2);
  const headCy = sy(j.head[1]);
  const headTopY = sy(j.headTop[1]);
  const neckY = sy(j.neck[1]);
  const chestY = sy(j.chest[1]);
  const pelvisY = sy(j.pelvis[1]);
  const kneeY = sy((j.lKnee[1] + j.rKnee[1]) / 2);
  const ankleY = sy((j.lAnkle[1] + j.rAnkle[1]) / 2);
  const headR = sr(j.headRadiusPx);
  const torsoR = sr(j.torsoRadiusPx);
  const limbR = sr(j.limbRadiusPx);
  const spineMidX = (sx(j.neck[0]) + sx(j.chest[0]) + sx(j.pelvis[0])) / 3;

  // Full arm capsule + hanging wide-sleeve exclusion so raised arms & flowing wide sleeves are NEVER misread as long back hair or waist ribbons!
  const armSegsPx: Array<[[number, number], [number, number]]> = [
    [[sx(j.lShoulder[0]), sy(j.lShoulder[1])], [sx(j.lElbow[0]), sy(j.lElbow[1])]],
    [[sx(j.lElbow[0]), sy(j.lElbow[1])], [sx(j.lWrist[0]), sy(j.lWrist[1])]],
    [[sx(j.lWrist[0]), sy(j.lWrist[1])], [sx(j.lHandTip[0]), sy(j.lHandTip[1])]],
    [[sx(j.rShoulder[0]), sy(j.rShoulder[1])], [sx(j.rElbow[0]), sy(j.rElbow[1])]],
    [[sx(j.rElbow[0]), sy(j.rElbow[1])], [sx(j.rWrist[0]), sy(j.rWrist[1])]],
    [[sx(j.rWrist[0]), sy(j.rWrist[1])], [sx(j.rHandTip[0]), sy(j.rHandTip[1])]],
  ];
  const isOnArmCapsule = (x: number, y: number, padScale = 1.95): boolean => (
    armSegsPx.some(([a, b]) => pointToSegDist2D(x, y, a, b) <= limbR * padScale)
  );
  const isInHangingSleeveZone = (x: number, y: number): boolean => {
    if (Math.abs(x - spineMidX) <= torsoR * 1.38) return false;
    for (const [a, b] of [armSegsPx[0], armSegsPx[1], armSegsPx[3], armSegsPx[4]]) {
      const xMin = Math.min(a[0], b[0]) - limbR * 2.4;
      const xMax = Math.max(a[0], b[0]) + limbR * 2.4;
      if (x < xMin || x > xMax) continue;
      const dx = b[0] - a[0];
      const t = Math.abs(dx) > 2 ? Math.max(0, Math.min(1, (x - a[0]) / dx)) : 0.5;
      const armY = a[1] + (b[1] - a[1]) * t;
      if (y >= armY - limbR * 1.2 && y <= armY + torsoR * 5.2) return true;
    }
    return false;
  };

  // Sample crown hair palette from the top of the head so white sleeves / contrasting cloaks are distinguished from true long hair!
  const crownSamples: Array<[number, number, number]> = [];
  const cY0 = Math.max(0, Math.round(headTopY - headR * 0.55));
  const cY1 = Math.min(height - 1, Math.round(headCy - headR * 0.12));
  const cX0 = Math.max(0, Math.round(headCx - headR * 0.95));
  const cX1 = Math.min(width - 1, Math.round(headCx + headR * 0.95));
  const cStep = Math.max(2, Math.round(headR / 10));
  for (let y = cY0; y <= cY1; y += cStep) {
    for (let x = cX0; x <= cX1; x += cStep) {
      if (!solidAt(x, y)) continue;
      const at = (y * width + x) * 4;
      crownSamples.push([rgba[at], rgba[at + 1], rgba[at + 2]]);
    }
  }
  const matchesCrownHairColor = (x: number, y: number): boolean => {
    if (crownSamples.length < 6) return true;
    const at = (y * width + x) * 4;
    const r = rgba[at], g = rgba[at + 1], b = rgba[at + 2];
    let bestSq = Infinity;
    for (let i = 0; i < crownSamples.length; i += 1) {
      const dr = r - crownSamples[i][0];
      const dg = g - crownSamples[i][1];
      const db = b - crownSamples[i][2];
      const sq = dr * dr + dg * dg + db * db;
      if (sq < bestSq) bestSq = sq;
    }
    return bestSq <= 68 * 68;
  };

  // 1. Trace dorsal long back hair / cape strictly BEHIND the torso/waist envelope with vertical continuity & arm/sleeve exclusion!
  //    Short hair, bob hair, and twin-bun updos stop above/at the shoulder line and belong 100% inside `HEAD` (never `BACK HAIR`).
  const shoulderLineY = Math.max(neckY, Math.min(sy(j.lShoulder[1]), sy(j.rShoulder[1])));
  const dorsalXNear = Math.round(spineMidX + backDirX * Math.max(torsoR * 1.38, headR * 0.72));
  const dorsalXFar = Math.round(spineMidX + backDirX * (headR * 1.6 + torsoR * 1.9));
  const dXStart = Math.max(0, Math.min(dorsalXNear, dorsalXFar));
  const dXEnd = Math.min(width - 1, Math.max(dorsalXNear, dorsalXFar));
  const yHair0 = Math.max(0, Math.round(neckY - headR * 0.2));
  const yHair1 = Math.min(height - 1, Math.round(Math.max(pelvisY + torsoR * 1.35, kneeY)));
  const maxGapRows = Math.max(8, Math.round(limbR * 0.55));

  let dorsalAnyPixels = 0;
  let dorsalHairPixels = 0;
  let belowShoulderHairPixels = 0;
  let bhMinX = width, bhMinY = height, bhMaxX = -1, bhMaxY = -1;
  let cpMinX = width, cpMinY = height, cpMaxX = -1, cpMaxY = -1;
  let emptyHairRowsBelowShoulder = 0;
  let hairTraceStopped = false;

  for (let y = yHair0; y <= yHair1; y += 1) {
    let rowHair = 0;
    for (let x = dXStart; x <= dXEnd; x += 1) {
      if (!solidAt(x, y)) continue;
      if (isOnArmCapsule(x, y) || isInHangingSleeveZone(x, y)) continue;

      dorsalAnyPixels += 1;
      if (x < cpMinX) cpMinX = x;
      if (y < cpMinY) cpMinY = y;
      if (x > cpMaxX) cpMaxX = x;
      if (y > cpMaxY) cpMaxY = y;

      if (!hairTraceStopped && matchesCrownHairColor(x, y)) {
        rowHair += 1;
        dorsalHairPixels += 1;
        if (y > shoulderLineY + limbR * 0.45) {
          belowShoulderHairPixels += 1;
        }
        if (x < bhMinX) bhMinX = x;
        if (y < bhMinY) bhMinY = y;
        if (x > bhMaxX) bhMaxX = x;
        if (y > bhMaxY) bhMaxY = y;
      }
    }
    if (!hairTraceStopped && y > shoulderLineY) {
      if (rowHair >= 3) {
        emptyHairRowsBelowShoulder = 0;
      } else {
        emptyHairRowsBelowShoulder += 1;
        if (emptyHairRowsBelowShoulder >= maxGapRows) {
          hairTraceStopped = true;
        }
      }
    }
  }

  const minAppendageArea = Math.round(torsoR * torsoR * 0.45);
  const promptText = options.userPrompt ?? '';
  const promptAsksCape = /披风|斗篷|翅膀|羽翼|cape|cloak|wing/iu.test(promptText);
  const promptAsksHair = /长发|披肩发|及腰|长马尾|双马尾|long\s*hair|ponytail/iu.test(promptText);
  const promptAsksShortHair = /短发|齐耳|丸子头|盘发|short\s*hair|bob\s*hair|updo/iu.test(promptText);

  const hasVerifiedLongBackHair = bhMaxY >= chestY + torsoR * 1.15 && belowShoulderHairPixels >= minAppendageArea;

  let hasCape: boolean;
  if (typeof options.vlmHint?.hasCape === 'boolean') {
    hasCape = options.vlmHint.hasCape || promptAsksCape;
  } else {
    hasCape = promptAsksCape && dorsalAnyPixels >= minAppendageArea * 0.5;
  }

  let hasBackHair: boolean;
  if (typeof options.vlmHint?.hasBackHair === 'boolean') {
    hasBackHair = options.vlmHint.hasBackHair || (promptAsksHair && !promptAsksShortHair);
  } else if (promptAsksShortHair && !promptAsksHair) {
    hasBackHair = false;
  } else {
    hasBackHair = (!hasCape && hasVerifiedLongBackHair)
      || (promptAsksHair && (dorsalHairPixels >= minAppendageArea * 0.35 || dorsalAnyPixels >= minAppendageArea * 0.35));
  }

  const backHairBounds = bhMaxX >= bhMinX
    ? makeBox(
      Math.max(0, Math.round(bhMinX / scaleX - j.headRadiusPx * 0.35)),
      Math.max(0, Math.round(bhMinY / scaleY - j.headRadiusPx * 0.45)),
      Math.min(viewport.canvasSize - 1, Math.round(bhMaxX / scaleX + j.torsoRadiusPx * 0.5)),
      Math.min(viewport.canvasSize - 1, Math.round(bhMaxY / scaleY + 8)),
    )
    : undefined;
  const capeBounds = cpMaxX >= cpMinX
    ? makeBox(
      Math.max(0, Math.round(cpMinX / scaleX - j.torsoRadiusPx * 0.4)),
      Math.max(0, Math.round(cpMinY / scaleY - j.torsoRadiusPx * 0.3)),
      Math.min(viewport.canvasSize - 1, Math.round(cpMaxX / scaleX + j.torsoRadiusPx * 0.6)),
      Math.min(viewport.canvasSize - 1, Math.round(cpMaxY / scaleY + 12)),
    )
    : undefined;

  // 2. Check Lower Garment Kind (`one_piece_skirt` vs `robe_hem` vs `split_pants`) by measuring inter-leg midline opacity!
  const legMidX0 = Math.round(Math.min(sx(j.lKnee[0]), sx(j.rKnee[0]), sx(j.pelvis[0]) - limbR * 0.5));
  const legMidX1 = Math.round(Math.max(sx(j.lKnee[0]), sx(j.rKnee[0]), sx(j.pelvis[0]) + limbR * 0.5));
  const yValley0 = Math.max(0, Math.round(pelvisY + (kneeY - pelvisY) * 0.35));
  const yValley1 = Math.min(height - 1, Math.round(kneeY + (ankleY - kneeY) * 0.55));
  let valleySamples = 0;
  let valleyOpaque = 0;
  const centerX = Math.round((legMidX0 + legMidX1) / 2);
  const halfProbe = Math.max(3, Math.round((legMidX1 - legMidX0) * 0.22));
  for (let y = yValley0; y <= yValley1; y += 2) {
    for (let x = centerX - halfProbe; x <= centerX + halfProbe; x += 2) {
      valleySamples += 1;
      if (solidAt(x, y)) valleyOpaque += 1;
    }
  }
  const valleyFillShare = valleySamples > 0 ? valleyOpaque / valleySamples : 0;
  let lowerGarmentKind: LowerGarmentKind = options.vlmHint?.lowerGarment
    ?? (/长裙|连衣裙|百褶裙|裙|gown|dress|skirt/iu.test(promptText)
      ? 'one_piece_skirt'
      : valleyFillShare >= 0.68
        ? 'one_piece_skirt'
        : valleyFillShare >= 0.42
          ? 'robe_hem'
          : 'split_pants');

  // Measure full skirt bounding box (`pelvisY - torsoR*0.3 .. ankleY + limbR`) within an A-line trapezoid so outer wide sleeves stay cleanly excluded!
  let skirtPoseBounds: ScreenBox | undefined;
  if (lowerGarmentKind !== 'split_pants') {
    let skMinX = width, skMaxX = -1, skMaxY = pelvisY;
    const skY0 = Math.max(0, Math.round(pelvisY - torsoR * 0.35));
    const skY1 = Math.min(height - 1, Math.round(ankleY + limbR * 0.9));
    const skirtSpanY = Math.max(24, sy(j.groundY) - pelvisY);
    const pelvisCx = sx(j.pelvis[0]);
    for (let y = skY0; y <= skY1; y += 2) {
      const tDown = Math.max(0, Math.min(1, (y - pelvisY) / skirtSpanY));
      const maxSkirtHalfW = torsoR * (1.45 + 3.6 * tDown);
      const xStart = Math.max(0, Math.floor(pelvisCx - maxSkirtHalfW));
      const xEnd = Math.min(width - 1, Math.ceil(pelvisCx + maxSkirtHalfW));
      for (let x = xStart; x <= xEnd; x += 2) {
        if (!solidAt(x, y)) continue;
        if (isOnArmCapsule(x, y, 1.5)) continue;
        if (x < skMinX) skMinX = x;
        if (x > skMaxX) skMaxX = x;
        if (y > skMaxY) skMaxY = y;
      }
    }
    if (skMaxX > skMinX) {
      skirtPoseBounds = makeBox(
        Math.max(0, Math.round(skMinX / scaleX)),
        Math.max(0, Math.round(skY0 / scaleY)),
        Math.min(viewport.canvasSize - 1, Math.round(skMaxX / scaleX)),
        Math.min(viewport.canvasSize - 1, Math.round(skMaxY / scaleY)),
      );
    }
  }

  // 3. Check lateral flowing Ribbons / Sashes extending OUTSIDE thigh/skirt envelope (`pelvisY - torsoR*0.4 .. ankleY`)
  const skirtMarginMul = lowerGarmentKind === 'split_pants' ? 1.35 : 1.75;
  const bodyCoreLeft = Math.min(sx(j.pelvis[0]) - torsoR * skirtMarginMul, sx(j.lKnee[0]) - limbR * 2.0, sx(j.rKnee[0]) - limbR * 2.0);
  const bodyCoreRight = Math.max(sx(j.pelvis[0]) + torsoR * skirtMarginMul, sx(j.lKnee[0]) + limbR * 2.0, sx(j.rKnee[0]) + limbR * 2.0);
  const promptAsksRibbon = /飘带|绶带|缎带|丝带|ribbon|sash/iu.test(promptText);
  const ribbons: CrossStructureRibbonSpec[] = [];

  const scanLateralRibbon = (side: 'left' | 'right') => {
    let count = 0;
    let upperCount = 0;
    let gapRowsAtMid = 0;
    let rMinX = width, rMinY = height, rMaxX = -1, rMaxY = -1;
    const ry0 = Math.max(0, Math.round(pelvisY - torsoR * 0.4));
    const ry1 = Math.min(height - 1, Math.round(ankleY + limbR * 1.2));
    const midThighY = Math.round((pelvisY + kneeY) / 2);
    for (let y = ry0; y <= ry1; y += 1) {
      const x0 = side === 'left' ? 0 : Math.min(width - 1, Math.round(bodyCoreRight));
      const x1 = side === 'left' ? Math.max(0, Math.round(bodyCoreLeft)) : width - 1;
      // Check if there is an open background air gap right at the skirt boundary (true floating ribbon vs solid flared skirt!)
      if (lowerGarmentKind !== 'split_pants' && Math.abs(y - midThighY) <= Math.round(torsoR * 0.5)) {
        const probeX = side === 'left' ? Math.round(bodyCoreLeft + torsoR * 0.15) : Math.round(bodyCoreRight - torsoR * 0.15);
        if (!solidAt(probeX, y)) gapRowsAtMid += 1;
      }
      for (let x = x0; x <= x1; x += 1) {
        // Skip pixels on outstretched arms & hanging wide sleeves so sleeves aren't misread as waist ribbons.
        if (isOnArmCapsule(x, y, 2.0) || isInHangingSleeveZone(x, y)) continue;
        if (solidAt(x, y)) {
          count += 1;
          if (y <= kneeY) upperCount += 1;
          if (x < rMinX) rMinX = x;
          if (y < rMinY) rMinY = y;
          if (x > rMaxX) rMaxX = x;
          if (y > rMaxY) rMaxY = y;
        }
      }
    }
    // On skirted characters, require either explicit VLM/prompt confirmation OR an actual waist-level detached ribbon strand (not just bottom skirt flare)!
    const hasDetachedOrExplicitRibbon = lowerGarmentKind === 'split_pants'
      || Boolean(options.vlmHint?.ribbonCount && options.vlmHint.ribbonCount > 0)
      || promptAsksRibbon
      || (upperCount >= Math.round(limbR * limbR * 0.9) && gapRowsAtMid >= 4);
    if (hasDetachedOrExplicitRibbon && count >= Math.round(limbR * limbR * 1.4) && rMaxY - rMinY >= limbR * 2.2) {
      const poseBounds = makeBox(
        Math.max(0, Math.round(rMinX / scaleX)),
        Math.max(0, Math.round(rMinY / scaleY)),
        Math.min(viewport.canvasSize - 1, Math.round(rMaxX / scaleX)),
        Math.min(viewport.canvasSize - 1, Math.round(rMaxY / scaleY)),
      );
      // Always anchor waist ribbons directly to the left/right hip socket on `pelvis` (never floating far out on a cape hem lever arm!).
      const anchorPose: [number, number] = [
        j.pelvis[0] + (side === 'left' ? -1 : 1) * j.torsoRadiusPx * 0.52,
        j.pelvis[1],
      ];
      const rawTipX = side === 'left' ? poseBounds.minX + 6 : poseBounds.maxX - 6;
      const maxLateralReach = j.torsoRadiusPx * 3.4;
      const clampedTipX = side === 'left'
        ? Math.max(anchorPose[0] - maxLateralReach, rawTipX)
        : Math.min(anchorPose[0] + maxLateralReach, rawTipX);
      const clampedTipY = Math.min(j.groundY - 4, poseBounds.maxY - 4);
      const tipPose: [number, number] = [
        clampedTipX,
        Math.max(anchorPose[1] + j.limbRadiusPx * 2, clampedTipY),
      ];
      ribbons.push({
        id: side === 'left' ? 'ext_ribbon_L' : 'ext_ribbon_R',
        side,
        poseBounds,
        anchorPose,
        tipPose,
        anchorWorld: viewport.toWorld(anchorPose[0], anchorPose[1]),
        tipWorld: viewport.toWorld(tipPose[0], tipPose[1]),
      });
    }
  };
  scanLateralRibbon('left');
  scanLateralRibbon('right');

  // If VLM or prompt explicitly notes flowing ribbons while pose arms tucked them slightly closer, ensure at least 1 ribbon spec.
  if (ribbons.length === 0 && ((options.vlmHint?.ribbonCount ?? 0) > 0 || /飘带|绶带|缎带|丝带|ribbon|sash/iu.test(promptText))) {
    const side: 'left' | 'right' = backDirX < 0 ? 'left' : 'right';
    const ax = j.pelvis[0] + backDirX * j.torsoRadiusPx * 0.6;
    const ay = j.pelvis[1];
    const tx = ax + backDirX * j.torsoRadiusPx * 1.8;
    const ty = Math.min(viewport.canvasSize - 24, j.lAnkle[1]);
    ribbons.push({
      id: side === 'left' ? 'ext_ribbon_L' : 'ext_ribbon_R',
      side,
      poseBounds: makeBox(Math.round(Math.min(ax, tx) - 18), Math.round(ay - 10), Math.round(Math.max(ax, tx) + 18), Math.round(ty)),
      anchorPose: [ax, ay],
      tipPose: [tx, ty],
      anchorWorld: viewport.toWorld(ax, ay),
      tipWorld: viewport.toWorld(tx, ty),
    });
  }

  // 4. Check wide sleeves around forearm midpoints.
  const checkForearmThickness = (el: [number, number], wr: [number, number]): number => {
    const mx = sx((el[0] + wr[0]) / 2);
    const my = sy((el[1] + wr[1]) / 2);
    let span = 0;
    for (let dy = -Math.round(limbR * 3); dy <= Math.round(limbR * 3); dy += 1) {
      if (solidAt(mx, my + dy)) span += 1;
    }
    return span;
  };
  const maxSleeveSpan = Math.max(checkForearmThickness(j.lElbow, j.lWrist), checkForearmThickness(j.rElbow, j.rWrist));
  const wideSleeves = Boolean(options.vlmHint?.wideSleeves)
    || /宽袖|广袖|大袖|水袖|wide\s*sleeve/iu.test(promptText)
    || maxSleeveSpan > limbR * 3.8;

  const hasTemplateWeapon = (rigProfile.anchors.weaponGroups?.length ?? 0) > 0;
  const needsNewWeapon = Boolean(options.hasWeaponReference) && hasTemplateWeapon;

  return {
    hasBackHair,
    ...(hasBackHair && backHairBounds ? { backHairPoseBounds: backHairBounds } : {}),
    hasCape,
    ...(hasCape && capeBounds ? { capePoseBounds: capeBounds } : {}),
    ribbonCount: ribbons.length,
    ribbons,
    lowerGarmentKind,
    ...(skirtPoseBounds ? { skirtPoseBounds } : {}),
    wideSleeves,
    needsNewWeapon,
  };
}

/**
 * Deterministic offline stand-in for Step 2 (`reskin-pose-master`) on Neutral Studio Gray (`#808080`),
 * supporting optional cross-structure features (waist-length back hair, one-piece skirt, left/right ribbons, wide sleeves)
 * for full offline end-to-end tests.
 */
export function fakePoseMasterFromMannequin(
  viewport: RigViewport,
  characterRef: RgbaImage,
  backgroundHex = STUDIO_MID_GRAY_HEX,
  features: {
    longBackHair?: boolean;
    onePieceSkirt?: boolean;
    ribbons?: boolean;
    wideSleeves?: boolean;
    cape?: boolean;
  } = {},
): RgbaImage {
  const bg = parseHexColor(backgroundHex);
  const out = createImage(viewport.canvasSize, viewport.canvasSize, [...bg, 255]);

  // Sample primary & accent palette from `characterRef`
  let rSum = 0, gSum = 0, bSum = 0, n = 0;
  for (let i = 0; i < characterRef.rgba.length; i += 16) {
    if (characterRef.rgba[i + 3] >= 128) {
      rSum += characterRef.rgba[i];
      gSum += characterRef.rgba[i + 1];
      bSum += characterRef.rgba[i + 2];
      n += 1;
    }
  }
  const primary: [number, number, number] = n
    ? [Math.max(36, Math.round(rSum / n)), Math.max(36, Math.round(gSum / n)), Math.max(48, Math.round(bSum / n))]
    : [168, 56, 78];
  const accent: [number, number, number] = [
    Math.min(245, primary[0] + 45),
    Math.min(245, Math.max(40, primary[1] + 25)),
    Math.min(245, primary[2] + 55),
  ];
  const hairRgb: [number, number, number] = [32, 28, 44];
  const skinRgb: [number, number, number] = [242, 204, 182];
  const darkRim: [number, number, number] = [22, 18, 28];

  const j = viewport.joints;
  const tr = j.torsoRadiusPx;
  const lr = j.limbRadiusPx;
  const hr = j.headRadiusPx;
  const backDir = viewport.facing === 'left' ? 1 : viewport.facing === 'right' ? -1 : (j.head[0] >= j.neck[0] ? -1 : 1);

  // Optional flowing cape or waist-length back hair behind torso
  if (features.cape) {
    drawShadedCapsule(
      out,
      [j.chest[0] + backDir * tr * 0.4, j.chest[1]],
      [j.pelvis[0] + backDir * tr * 2.2, Math.min(viewport.canvasSize - 24, j.lAnkle[1] - lr * 0.4)],
      tr * 0.9,
      tr * 1.45,
      [Math.max(24, primary[0] - 35), Math.max(24, primary[1] - 35), Math.max(30, primary[2] - 20)],
      darkRim,
    );
  }
  if (features.longBackHair) {
    drawShadedCapsule(
      out,
      [j.head[0] + backDir * hr * 0.4, j.head[1]],
      [j.pelvis[0] + backDir * tr * 1.75, j.pelvis[1] + tr * 0.7],
      hr * 0.78,
      hr * 0.52,
      hairRgb,
      darkRim,
    );
  }

  // Optional lateral flowing waist ribbons
  if (features.ribbons) {
    drawShadedCapsule(
      out,
      [j.pelvis[0] - tr * 0.8, j.pelvis[1]],
      [j.pelvis[0] - tr * 2.4, Math.min(viewport.canvasSize - 20, j.lAnkle[1])],
      lr * 0.62,
      lr * 0.48,
      accent,
      darkRim,
    );
    drawShadedCapsule(
      out,
      [j.pelvis[0] + tr * 0.8, j.pelvis[1]],
      [j.pelvis[0] + tr * 2.4, Math.min(viewport.canvasSize - 20, j.rAnkle[1])],
      lr * 0.62,
      lr * 0.48,
      accent,
      darkRim,
    );
  }

  // Legs & boots
  for (const [hip, kn, an, toe] of [[j.lHip, j.lKnee, j.lAnkle, j.lToe], [j.rHip, j.rKnee, j.rAnkle, j.rToe]] as const) {
    drawShadedCapsule(out, hip, kn, lr * 1.25, lr * 1.0, primary, darkRim);
    drawShadedCapsule(out, kn, an, lr * 0.98, lr * 0.82, [54, 48, 64], darkRim);
    drawShadedCapsule(out, an, toe, lr * 0.85, lr * 0.70, [42, 36, 48], darkRim);
  }

  // Optional unbroken one-piece skirt spanning waist -> mid-shin across both legs!
  if (features.onePieceSkirt) {
    const skirtBottomY = (j.lKnee[1] + j.rKnee[1]) * 0.3 + (j.lAnkle[1] + j.rAnkle[1]) * 0.35;
    const midFootX = (j.lAnkle[0] + j.rAnkle[0]) / 2;
    drawShadedCapsule(out, j.pelvis, [midFootX, skirtBottomY], tr * 1.08, tr * 1.65, primary, darkRim);
  }

  // Torso & arms
  drawShadedCapsule(out, j.pelvis, j.chest, tr * 0.98, tr * 1.12, primary, darkRim);
  const sleeveMul = features.wideSleeves ? 1.85 : 1.05;
  for (const [sh, el, wr, tip] of [[j.lShoulder, j.lElbow, j.lWrist, j.lHandTip], [j.rShoulder, j.rElbow, j.rWrist, j.rHandTip]] as const) {
    drawShadedCapsule(out, sh, el, lr * 1.1, lr * sleeveMul, accent, darkRim);
    drawShadedCapsule(out, el, wr, lr * sleeveMul, lr * (features.wideSleeves ? 1.65 : 0.82), accent, darkRim);
    drawShadedCapsule(out, wr, tip, lr * 0.75, lr * 0.62, skinRgb, darkRim);
  }

  // Neck, face & front hair
  drawShadedCapsule(out, j.chest, j.neck, lr * 0.82, lr * 0.76, skinRgb, darkRim);
  const headMid: [number, number] = [(j.head[0] + j.headTop[0]) / 2, (j.head[1] + j.headTop[1]) / 2];
  drawShadedCapsule(out, [headMid[0] + backDir * hr * 0.16, headMid[1] - hr * 0.25], [headMid[0] + backDir * hr * 0.12, headMid[1] + hr * 0.15], hr * 0.96, hr * 0.88, hairRgb, darkRim);
  drawShadedCapsule(out, [headMid[0] - backDir * hr * 0.24, headMid[1] + hr * 0.06], [headMid[0] - backDir * hr * 0.26, headMid[1] + hr * 0.24], hr * 0.72, hr * 0.68, skinRgb, darkRim);

  return out;
}

function rasterizeTexturedTriangle(
  guide: RgbaImage,
  slotAt: Uint16Array,
  slotId1Based: number,
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  tex: RgbaImage,
): void {
  const denom = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
  if (Math.abs(denom) < 1e-4) return;
  const invDenom = 1 / denom;
  const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
  const maxX = Math.min(guide.width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
  const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
  const maxY = Math.min(guide.height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;
    const row = y * guide.width;
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const w0 = ((p1[1] - p2[1]) * (px - p2[0]) + (p2[0] - p1[0]) * (py - p2[1])) * invDenom;
      if (w0 < -1e-4) continue;
      const w1 = ((p2[1] - p0[1]) * (px - p2[0]) + (p0[0] - p2[0]) * (py - p2[1])) * invDenom;
      if (w1 < -1e-4) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-4) continue;
      const tx = Math.max(0, Math.min(tex.width - 1, Math.floor(w0 * uv0[0] + w1 * uv1[0] + w2 * uv2[0])));
      const ty = Math.max(0, Math.min(tex.height - 1, Math.floor(w0 * uv0[1] + w1 * uv1[1] + w2 * uv2[1])));
      const sIdx = (ty * tex.width + tx) * 4;
      if (tex.rgba[sIdx + 3] < 128) continue;
      const dIdx = (row + x) * 4;
      guide.rgba[dIdx] = tex.rgba[sIdx];
      guide.rgba[dIdx + 1] = tex.rgba[sIdx + 1];
      guide.rgba[dIdx + 2] = tex.rgba[sIdx + 2];
      guide.rgba[dIdx + 3] = 255;
      slotAt[row + x] = slotId1Based;
    }
  }
}

/**
 * Pure-CPU `PoseFrame` builder aligned 1:1 with `computeRigViewport` (zero WebGL dependency).
 * Rasterizes the template's active idle non-weapon attachments in draw order onto `(guide, slotAt)`
 * and reports the set of active idle `isHead` regions.
 */
export function buildRigPoseFrame(
  template: StaticTemplate,
  doc: SkelDoc,
  originals: ReadonlyMap<string, RgbaImage>,
  options: {
    rigProfile?: TemplateRigProfile;
    viewport?: RigViewport;
    canvasSize?: number;
    hiddenSlotIndices?: ReadonlySet<number>;
  } = {},
): { frame: PoseFrame; viewport: RigViewport; activeHeadRegions: Set<string> } {
  const profile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const canvasSize = options.canvasSize ?? POSE_MASTER_DEFAULT_SIZE;
  const viewport = options.viewport ?? computeRigViewport(template, doc, profile, canvasSize);
  const idleName = profile.idleAnimation;
  const pose = doc.animations.some((a) => a.name === idleName)
    ? evaluateAnimationPose(doc, idleName, profile.idleReferenceTime)
    : null;
  const bones = pose ? [...pose.bones] : evaluateSetupWorldTransforms(doc);
  const hidden = options.hiddenSlotIndices ?? new Set<number>(weaponSlots(template, doc));

  const rawActive: Array<{ slot: number; attachment: string }> = pose
    ? pose.activeSlots
    : doc.slots.flatMap((slot, idx) => {
      const name = refString(doc, slot.attachment);
      return name ? [{ slot: idx, attachment: name }] : [];
    });
  const active = rawActive.filter((entry) => !hidden.has(entry.slot));
  const activeBySlot = new Map(active.map((entry) => [entry.slot, entry.attachment]));

  const guide = createImage(canvasSize, canvasSize);
  const slotAt = new Uint16Array(canvasSize * canvasSize);
  const activeHeadRegions = new Set<string>();
  const skin = doc.skins[0];

  if (skin) {
    for (let slotIdx = 0; slotIdx < doc.slots.length; slotIdx += 1) {
      const wanted = activeBySlot.get(slotIdx);
      if (!wanted) continue;
      const group = skin.slots.find((g) => g.slot === slotIdx);
      if (!group) continue;
      const entry = group.entries.find(({ key, attachment }) => {
        const keyStr = attachmentName(doc, key, attachment);
        const pathStr = (attachment.type === 'region' || attachment.type === 'mesh' || attachment.type === 'linkedmesh')
          ? attachmentPath(doc, key, attachment)
          : null;
        return keyStr === wanted || pathStr === wanted;
      });
      if (!entry) continue;
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const regionName = attachmentPath(doc, entry.key, att);
      if (!regionName) continue;
      if (isHead(template, regionName)) activeHeadRegions.add(regionName);
      const tex = originals.get(regionName);
      if (!tex) continue;
      const slotBone = doc.slots[slotIdx]?.bone ?? 0;
      const bw = bones[slotBone];
      if (!bw) continue;

      if (att.type === 'region') {
        const hw = (att.width * att.scaleX) / 2;
        const hh = (att.height * att.scaleY) / 2;
        const rad = (att.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const cornerScreen = ([lx0, ly0]: [number, number]): [number, number] => {
          const lx = att.x + lx0 * cos - ly0 * sin;
          const ly = att.y + lx0 * sin + ly0 * cos;
          return viewport.toImage(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
        };
        const pTL = cornerScreen([-hw, hh]);
        const pTR = cornerScreen([hw, hh]);
        const pBR = cornerScreen([hw, -hh]);
        const pBL = cornerScreen([-hw, -hh]);
        const uvTL: [number, number] = [0, 0];
        const uvTR: [number, number] = [tex.width, 0];
        const uvBR: [number, number] = [tex.width, tex.height];
        const uvBL: [number, number] = [0, tex.height];
        rasterizeTexturedTriangle(guide, slotAt, slotIdx + 1, pTL, pTR, pBR, uvTL, uvTR, uvBR, tex);
        rasterizeTexturedTriangle(guide, slotAt, slotIdx + 1, pTL, pBR, pBL, uvTL, uvBR, uvBL, tex);
      } else {
        const parentInfo = att.type === 'linkedmesh' ? resolveLinkedMeshParent(doc, slotIdx, 0, att) : null;
        const mesh = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
        if (!mesh) continue;
        const deformOffsets = firstDeform(doc, idleName, 0, slotIdx, entry.key)
          ?? (att.type === 'linkedmesh' && att.inheritDeform && parentInfo
            ? firstDeform(doc, idleName, parentInfo.skinIndex, slotIdx, parentInfo.key)
            : null);
        const screenPts = meshWorldPoints(mesh, slotBone, bones, deformOffsets)
          .map(([wx, wy]) => viewport.toImage(wx, wy));
        const uvs = screenPts.map((_, idx): [number, number] => [
          mesh.uvs[idx * 2] * tex.width,
          mesh.uvs[idx * 2 + 1] * tex.height,
        ]);
        const tris = mesh.triangles;
        for (let t = 0; t + 2 < tris.length; t += 3) {
          const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
          if (!screenPts[i0] || !screenPts[i1] || !screenPts[i2]) continue;
          rasterizeTexturedTriangle(
            guide, slotAt, slotIdx + 1,
            screenPts[i0], screenPts[i1], screenPts[i2],
            uvs[i0], uvs[i1], uvs[i2],
            tex,
          );
        }
      }
    }
  }

  return {
    frame: {
      guide,
      slotAt,
      active,
      bones,
      worldToImage: viewport.worldToImage,
      animation: idleName,
    },
    viewport,
    activeHeadRegions,
  };
}

const HEAD_FACIAL_OR_HAIR_REGION_RE =
  /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*|lian|face|fa\d*|hair|toufa|bianzi|mawei|liuhai|huzi|beard|mao\d*|hat|guan|crown|jiao|horn|mianju|mask|erhuan)/iu;

/**
 * Returns sorted Spine slot indices carrying the template's head, facial switch features, hair, beard, horns,
 * crown, or mask so AI pose/sheet guides can hide 100% of the template character's facial features while
 * keeping every body, limb, hand, foot, and costume-pose slot intact.
 */
export function poseGuideHeadHiddenSlots(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
): number[] {
  const profile = rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const cb = profile.coreBones;
  const bodyStopBones = new Set<number>(
    [
      0,
      cb.root,
      cb.pelvis,
      cb.torso,
      cb.chest,
      cb.neck,
      cb.mountRoot,
      cb.lUpperArm,
      cb.lForearm,
      cb.lHand,
      cb.rUpperArm,
      cb.rForearm,
      cb.rHand,
      cb.lThigh,
      cb.lShin,
      cb.lFoot,
      cb.rThigh,
      cb.rShin,
      cb.rFoot,
    ].filter((b): b is number => b !== undefined),
  );

  const headRootBones = new Set<number>();
  if (cb.head !== undefined && !bodyStopBones.has(cb.head)) {
    headRootBones.add(cb.head);
  }
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const slotBone = doc.slots[group.slot]?.bone ?? 0;
      if (bodyStopBones.has(slotBone)) continue;
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (regionName && lanes.get(regionName) === 'character' && isHead(template, regionName)) {
          headRootBones.add(slotBone);
        }
      }
    }
  }

  const isOnHeadSubtree = (boneIdx: number): boolean => {
    for (let b = boneIdx; b > 0; b = doc.bones[b]?.parent ?? -1) {
      if (headRootBones.has(b)) return true;
      if (bodyStopBones.has(b)) return false;
    }
    return false;
  };

  const charSlotIndices: number[] = [];
  const candidateHidden = new Set<number>();

  for (let slotIdx = 0; slotIdx < doc.slots.length; slotIdx += 1) {
    const charRegions = new Set<string>();
    for (const skin of doc.skins) {
      const group = skin.slots.find((g) => g.slot === slotIdx);
      if (!group) continue;
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (regionName && lanes.get(regionName) === 'character') {
          charRegions.add(regionName);
        }
      }
    }
    if (!charRegions.size) continue;
    charSlotIndices.push(slotIdx);

    const slotBone = doc.slots[slotIdx]?.bone ?? -1;
    if (isOnHeadSubtree(slotBone)) {
      candidateHidden.add(slotIdx);
      continue;
    }

    const allHeadRelated = [...charRegions].every((rName) => {
      if (isHead(template, rName)) return true;
      const anatomy = profile.partRoles[rName]?.anatomyRole;
      if (anatomy === 'head' || anatomy === 'face_swap' || anatomy === 'front_hair' || anatomy === 'back_hair') {
        return true;
      }
      if (/(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu.test(rName)) {
        return true;
      }
      return isOrnament(template, rName) && HEAD_FACIAL_OR_HAIR_REGION_RE.test(rName);
    });
    if (allHeadRelated) {
      candidateHidden.add(slotIdx);
    }
  }

  // Safety guard: never hide all character slots on a single-sprite custom template.
  const remainingBodySlots = charSlotIndices.filter((s) => !candidateHidden.has(s)).length;
  if (remainingBodySlots === 0) return [];
  return [...candidateHidden].sort((a, b) => a - b);
}

function blendStraightOverPx(
  img: RgbaImage,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const srcA = Math.min(1, alpha);
  const at = (y * img.width + x) * 4;
  const dstA = img.rgba[at + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 1e-5) return;
  const dstWeight = dstA * (1 - srcA);
  img.rgba[at] = Math.round((rgb[0] * srcA + img.rgba[at] * dstWeight) / outA);
  img.rgba[at + 1] = Math.round((rgb[1] * srcA + img.rgba[at + 1] * dstWeight) / outA);
  img.rgba[at + 2] = Math.round((rgb[2] * srcA + img.rgba[at + 2] * dstWeight) / outA);
  img.rgba[at + 3] = Math.min(255, Math.round(outA * 255));
}

function blendStraightUnderPx(
  img: RgbaImage,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const srcA = Math.min(1, alpha);
  const at = (y * img.width + x) * 4;
  const dstA = img.rgba[at + 3] / 255;
  if (dstA >= 0.999) return;
  const outA = dstA + srcA * (1 - dstA);
  if (outA <= 1e-5) return;
  const srcWeight = srcA * (1 - dstA);
  img.rgba[at] = Math.round((img.rgba[at] * dstA + rgb[0] * srcWeight) / outA);
  img.rgba[at + 1] = Math.round((img.rgba[at + 1] * dstA + rgb[1] * srcWeight) / outA);
  img.rgba[at + 2] = Math.round((img.rgba[at + 2] * dstA + rgb[2] * srcWeight) / outA);
  img.rgba[at + 3] = Math.min(255, Math.round(outA * 255));
}

function drawStraightCapsule(
  img: RgbaImage,
  p0: [number, number],
  p1: [number, number],
  r0: number,
  r1: number,
  fillRgb: [number, number, number],
  rimRgb: [number, number, number],
  alpha = 1,
  mode: 'over' | 'under' = 'over',
): void {
  const minX = Math.max(0, Math.floor(Math.min(p0[0] - r0, p1[0] - r1) - 2));
  const maxX = Math.min(img.width - 1, Math.ceil(Math.max(p0[0] + r0, p1[0] + r1) + 2));
  const minY = Math.max(0, Math.floor(Math.min(p0[1] - r0, p1[1] - r1) - 2));
  const maxY = Math.min(img.height - 1, Math.ceil(Math.max(p0[1] + r0, p1[1] + r1) + 2));
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const lenSq = vx * vx + vy * vy;
  const blend = mode === 'under' ? blendStraightUnderPx : blendStraightOverPx;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - p0[0]) * vx + (y - p0[1]) * vy) / lenSq)) : 0;
      const cx = p0[0] + vx * t;
      const cy = p0[1] + vy * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1.1) continue;
      const cov = d <= r - 0.8 ? 1 : Math.max(0, (r + 1.1 - d) / 1.9);
      const isRim = d >= r - 2.0;
      const shade = isRim ? 0 : Math.max(0, 1 - (d / Math.max(1, r)) * 0.22);
      const rgb: [number, number, number] = isRim
        ? rimRgb
        : [
          Math.min(255, Math.round(fillRgb[0] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[1] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[2] * (0.86 + 0.18 * shade))),
        ];
      blend(img, x, y, rgb, cov * alpha);
    }
  }
}

/**
 * Composites a cool-stone Faceless 3D Loomis Mannequin Head (blank sculpting cranium + jaw taper + back ear +
 * bold 3/4 vertical meridian + horizontal brow/eye axis + protruding 3D directional nose wedge, with ZERO eyes,
 * irises, eyebrows, mouth, or hair) onto a headless+weaponless template pose capture at the exact template chin,
 * chibi skull scale, head-bone tilt, and left/right facing direction.
 */
export function overlayFacelessPoseDummyHead(
  headlessGuide: RgbaImage,
  input: {
    template: StaticTemplate;
    doc: SkelDoc;
    originals?: ReadonlyMap<string, RgbaImage>;
    rigProfile?: TemplateRigProfile;
    pixiWorldToImage?: [number, number, number, number, number, number];
  },
): RgbaImage {
  const { template, doc } = input;
  const profile = input.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const canvasSize = headlessGuide.width;
  const viewport = computeRigViewport(
    template,
    doc,
    profile,
    canvasSize,
    48,
    input.pixiWorldToImage,
  );
  const out = cloneImage(headlessGuide);
  const j = viewport.joints;
  const faceDir = profile.facing === 'right' ? 1 : profile.facing === 'left' ? -1 : 0;

  // Prefer calibrated HeadGauge projected through the active idle head attachment transform when available,
  // so chibi skull ratio, chin-on-collar landing, and head-bone idle tilt match the template 1:1.
  let chinPt: [number, number] | null = null;
  let upVec: [number, number] = [0, -1];
  let hr = j.headRadiusPx;

  if (input.originals && input.originals.size > 0) {
    const idlePose = doc.animations.some((a) => a.name === profile.idleAnimation)
      ? evaluateAnimationPose(doc, profile.idleAnimation, profile.idleReferenceTime)
      : null;
    const active = idlePose
      ? idlePose.activeSlots
      : doc.slots.flatMap((slot, idx) => {
        const name = refString(doc, slot.attachment);
        return name ? [{ slot: idx, attachment: name }] : [];
      });
    const dummyFrame: PoseFrame = {
      guide: headlessGuide,
      slotAt: new Uint16Array(0),
      active,
      bones: [...viewport.bones],
      worldToImage: viewport.worldToImage,
      animation: profile.idleAnimation,
    };
    for (const [regionName, headOrig] of input.originals) {
      if (!isHead(template, regionName)) continue;
      const gauge = headGauge(template, doc, regionName, headOrig);
      if (!gauge) continue;
      const [headMap] = poseMaps(doc, dummyFrame, new Map([[regionName, headOrig]]));
      if (!headMap) continue;
      const cPt = headMap.toGuide(gauge.chin[0], gauge.chin[1]);
      const uPt = headMap.toGuide(gauge.chin[0], gauge.chin[1] - gauge.skull);
      const skullPx = Math.hypot(uPt[0] - cPt[0], uPt[1] - cPt[1]);
      if (
        Number.isFinite(skullPx)
        && skullPx >= 12
        && skullPx <= canvasSize * 0.42
        && cPt[0] >= 12
        && cPt[0] <= canvasSize - 12
        && cPt[1] >= 20
        && cPt[1] <= canvasSize - 16
      ) {
        chinPt = cPt;
        upVec = [(uPt[0] - cPt[0]) / skullPx, (uPt[1] - cPt[1]) / skullPx];
        hr = Math.max(22, Math.min(canvasSize * 0.20, skullPx * 1.12));
        break;
      }
    }
  }

  if (!chinPt) {
    chinPt = [j.neck[0], j.neck[1]];
    const dx = j.headTop[0] - j.neck[0];
    const dy = j.headTop[1] - j.neck[1];
    const len = Math.hypot(dx, dy);
    if (len > 4 && dy < 0) {
      upVec = [dx / len, dy / len];
    }
    hr = Math.max(22, Math.min(canvasSize * 0.20, j.headRadiusPx));
  }

  // Ensure `upVec` points upward in Y-down screen space and `rightVec` points toward screen-right (+X).
  if (upVec[1] > 0) upVec = [-upVec[0], -upVec[1]];
  let rightVec: [number, number] = [-upVec[1], upVec[0]];
  if (rightVec[0] < 0) rightVec = [-rightVec[0], -rightVec[1]];

  const pt = (alongRight: number, alongUp: number, origin: [number, number] = chinPt!): [number, number] => [
    origin[0] + rightVec[0] * alongRight + upVec[0] * alongUp,
    origin[1] + rightVec[1] * alongRight + upVec[1] * alongUp,
  ];

  // Cool neutral sculpting-stone mannequin palette so no skin tone or facial detail ever bleeds into the target character.
  const stoneFill: [number, number, number] = [196, 202, 210];
  const stoneEar: [number, number, number] = [174, 180, 190];
  const stoneWedge: [number, number, number] = [218, 224, 232];
  const stoneRim: [number, number, number] = [68, 74, 84];
  const crossInk: [number, number, number] = [56, 64, 76];

  // 1. Short neutral neck cylinder tucked UNDER existing collar/torso pixels so front collars remain crisp.
  drawStraightCapsule(
    out,
    [j.chest[0] * 0.25 + chinPt[0] * 0.75, j.chest[1] * 0.25 + chinPt[1] * 0.75],
    pt(0, hr * 0.42),
    Math.max(8, hr * 0.34),
    Math.max(8, hr * 0.32),
    stoneEar,
    stoneRim,
    1,
    'under',
  );

  const headCenter = pt(-faceDir * hr * 0.10, hr * 1.24);

  // 2. Back-side ear capsule on `-faceDir` to disambiguate rear of skull vs face front.
  if (faceDir !== 0) {
    drawStraightCapsule(
      out,
      pt(-faceDir * hr * 0.62, hr * 0.04, headCenter),
      pt(-faceDir * hr * 0.58, -hr * 0.18, headCenter),
      Math.max(2.6, hr * 0.18),
      Math.max(2.4, hr * 0.15),
      stoneEar,
      stoneRim,
    );
  }

  // 3. Smooth faceless Loomis cranium sphere + directional lower jaw tapering precisely to `chinPt`.
  drawStraightCapsule(
    out,
    pt(0, -hr * 0.16, headCenter),
    pt(0, hr * 0.18, headCenter),
    hr * 0.90,
    hr * 0.95,
    stoneFill,
    stoneRim,
  );
  const jawTipRadius = hr * 0.36;
  drawStraightCapsule(
    out,
    pt(faceDir * hr * 0.08, -hr * 0.16, headCenter),
    pt(faceDir * hr * 0.14, jawTipRadius),
    hr * 0.66,
    jawTipRadius,
    stoneFill,
    stoneRim,
  );

  // 4. Bold 3/4 vertical facial meridian + horizontal brow/eye axis + protruding 3D directional nose-bridge wedge.
  const meridianShift = faceDir * hr * 0.36;
  const lineRadius = Math.max(2.0, hr * 0.044);
  drawStraightCapsule(
    out,
    pt(meridianShift, hr * 0.74, headCenter),
    pt(faceDir * hr * 0.24, -hr * 0.82, headCenter),
    lineRadius,
    lineRadius,
    crossInk,
    crossInk,
    0.92,
  );
  drawStraightCapsule(
    out,
    pt(faceDir !== 0 ? meridianShift - faceDir * hr * 0.52 : -hr * 0.60, -hr * 0.06, headCenter),
    pt(faceDir !== 0 ? meridianShift + faceDir * hr * 0.44 : hr * 0.60, -hr * 0.06, headCenter),
    lineRadius,
    lineRadius,
    crossInk,
    crossInk,
    0.92,
  );
  if (faceDir !== 0) {
    drawStraightCapsule(
      out,
      pt(faceDir * hr * 0.42, -hr * 0.04, headCenter),
      pt(faceDir * hr * 0.82, -hr * 0.22, headCenter),
      Math.max(2.5, hr * 0.16),
      Math.max(1.9, hr * 0.10),
      stoneWedge,
      stoneRim,
    );
  }

  return out;
}
