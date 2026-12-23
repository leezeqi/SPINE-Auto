// Phase 5: Cross-Structure Adaptive Skeleton & Mesh Compiler (`CrossStructureSpineCompiler`)
// Replaces fragile `growth.ts` + `poseConsistency.ts` + blind slot-0 `backAccessory.ts` patchwork with:
//   1. Closed-Form Inverse Transform Re-Mounting (`T_i^-1`): maps Step 3B Paper-Doll parts back to Spine world &
//      bone-local space at `t_ref` with 0.00px error, preserving spherical joint overlap caps;
//   2. Legacy FFD Deform Purging & LinkedMesh Decoupling: strips incompatible old `anim.deform` vertex offsets
//      on replaced parts and expands enclosing `ClippingAttachment` masks;
//   3. Interior-Subdivided Silhouette Meshing + Multi-Bone Distance-Field Smooth Skinning: compiles unbroken
//      `one_piece_skirt` (weighted smoothly across `pelvis + L/R thigh + L/R shin`, even on split-pants templates!)
//      and `wide_sleeve` (`upperArm + forearm`) with complete `nonessential` hull & interior `edges`;
//   4. Continuous Soft Appendages (`back_hair`, `cape`, `ribbons`) Medial-Axis Rigging + Smart Draw-Order Insertion
//      (behind character torso, IN FRONT OF `mountRoot` & ground shadows!) + Head-Nod Counter-Rotation,
//      Torso-Capsule Collision Avoidance & Ground-Clamped Loop-Closed Physics Baking;
//   5. Weapon PCA Major-Axis & Multi-Part Group Alignment.
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type {
  StaticTemplate,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import {
  internString,
  readSkel,
  refString,
  writeSkel,
  type SkelAttachment,
  type SkelBone,
  type SkelDoc,
  type SkelFrame,
  type SkelMesh,
  type SkelRegion,
  type SkelSlot,
} from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  decoupleLinkedMeshes,
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  expandEnclosingClippingMasks,
  skelAnimationDuration,
  toBoneLocal,
  type BoneWorld,
} from '../skel/pose.ts';
import type { ExtractedAppendagePart } from './appendageSheet.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from './atlasWrite.ts';
import type { RgbaImage } from './contracts.ts';
import { createImage, premultiply } from './image.ts';
import type { CrossStructureInventory, RigViewport } from './mannequinGuide.ts';
import type { ExtractedPaperDollPart } from './paperDollSheet.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { attachmentPath, hideSkeletonSlots } from './weaponSkeleton.ts';

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const FULL_WHITE_COLOR = -1; // 0xffffffff in signed int32
const SOFT_BONE_COLOR = -16728065; // 0xff00cfff cyan-blue bone tint in Spine Editor
const LOOPING_ANIM_RE = /^(?:idle|stand|walk|run|move|stun|dizzy|loop|wait|breath|daiji)/iu;

export type CompiledSoftChainSummary = {
  id: string;
  kind: 'back_hair' | 'cape' | 'ribbon';
  parentBoneName: string;
  boneIndices: number[];
  boneNames: string[];
  slotIndex: number;
  regionName: string;
};

export type CrossStructureCompileInput = {
  template: StaticTemplate;
  skelBytes: Uint8Array;
  atlasText: string;
  pagesPma: RgbaImage[];
  rigProfile?: TemplateRigProfile;
  viewport: RigViewport;
  inventory: CrossStructureInventory;
  paperDollParts: readonly ExtractedPaperDollPart[];
  appendageParts: readonly ExtractedAppendagePart[];
  supersededTemplateRegions?: readonly string[];
};

export type CrossStructureCompileOutput = {
  doc: SkelDoc;
  skeletonBytes: Uint8Array;
  atlasText: string;
  pagesPma: Array<{ name: string; image: RgbaImage }>;
  /** Full-resolution Straight-Alpha PNGs keyed by final atlas `regionName` (for Option-B 2x `.spine` export!). */
  straightAlphaImages: Map<string, RgbaImage>;
  /** Old template regions hidden/purged from the compiled single-skin rig. */
  hiddenRegions: Set<string>;
  compiledSoftChains: CompiledSoftChainSummary[];
  compiledGarmentMeshes: string[];
  weaponAlignedRegion: string | null;
};

function normalizeDeg(deg: number): number {
  let a = deg % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
}

function uniqueName(existing: Set<string>, base: string): string {
  if (!existing.has(base)) {
    existing.add(base);
    return base;
  }
  for (let k = 2; ; k += 1) {
    const candidate = `${base}_${k}`;
    if (!existing.has(candidate)) {
      existing.add(candidate);
      return candidate;
    }
  }
}

/**
 * Inserts a new `SkelSlot` at ANY arbitrary draw-order index `insertAt` (`0 <= insertAt <= doc.slots.length`)
 * and updates all slot references (`paths`, `skins`, `clipping.endSlot`, `animations.slots`, `deform`, and
 * `drawOrder` `[slotIndex, offset]` relative shifts!) losslessly.
 */
export function insertSlotAtDrawOrder(doc: SkelDoc, insertAt: number, newSlot: SkelSlot): number {
  const idx = Math.max(0, Math.min(doc.slots.length, insertAt));
  const oldCount = doc.slots.length;
  doc.slots.splice(idx, 0, newSlot);

  for (const pc of doc.paths) {
    if (pc.target >= idx && pc.target < oldCount) pc.target += 1;
  }
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      if (group.slot >= idx) group.slot += 1;
      for (const entry of group.entries) {
        if (entry.attachment.type === 'clipping' && entry.attachment.endSlot >= idx && entry.attachment.endSlot < oldCount) {
          entry.attachment.endSlot += 1;
        }
      }
    }
  }
  for (const anim of doc.animations) {
    for (const st of anim.slots) {
      if (st.slot >= idx) st.slot += 1;
    }
    for (const def of anim.deform) {
      for (const ds of def.slots) {
        if (ds.slot >= idx) ds.slot += 1;
      }
    }
    for (const frame of anim.drawOrder) {
      frame.offsets = frame.offsets.map(([oldSlot, offset]) => {
        const oldTarget = oldSlot + offset;
        const newSlotIdx = oldSlot >= idx ? oldSlot + 1 : oldSlot;
        const newTarget = oldTarget >= idx ? oldTarget + 1 : oldTarget;
        return [newSlotIdx, newTarget - newSlotIdx];
      });
    }
  }
  return idx;
}

/**
 * Computes the exact Draw-Order insertion index right BEHIND all active character body/head/limb slots
 * and strictly IN FRONT OF `mountRoot` mount subtrees and `shadow_multiply` ground FX slots!
 */
export function findDorsalCharacterDrawOrderIndex(doc: SkelDoc, profile: TemplateRigProfile): number {
  const isDescendant = (bone: number, anc: number | undefined): boolean => {
    if (anc === undefined || anc < 0) return false;
    for (let at = bone, g = 0; at >= 0 && g <= doc.bones.length; at = doc.bones[at]?.parent ?? -1, g += 1) {
      if (at === anc) return true;
    }
    return false;
  };

  let minRearMountOrShadow = -1;
  let firstCharBodySlot = -1;

  for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
    const slot = doc.slots[sIdx];
    const attName = refString(doc, slot.attachment);
    const role = attName ? profile.partRoles[attName] : undefined;

    // Ground multiply shadows (blendMode === 2 or shadow_multiply role) stay at the very bottom.
    if (slot.blendMode === 2 || role?.anatomyRole === 'shadow_multiply') {
      minRearMountOrShadow = Math.max(minRearMountOrShadow, sIdx);
      continue;
    }
    // Mount back-layer slots before rider body stay behind rider's cape!
    if (firstCharBodySlot === -1 && (role?.kind === 'mount' || isDescendant(slot.bone, profile.coreBones.mountRoot))) {
      minRearMountOrShadow = Math.max(minRearMountOrShadow, sIdx);
      continue;
    }
    if (role && (role.kind === 'body' || role.kind === 'head' || role.kind === 'limb') && !role.isUnused) {
      if (firstCharBodySlot === -1) firstCharBodySlot = sIdx;
    }
  }

  if (firstCharBodySlot >= 0) return Math.max(minRearMountOrShadow + 1, firstCharBodySlot);
  return Math.max(0, minRearMountOrShadow + 1);
}

/** Finds Draw-Order insertion index for a unified cross-structure `SKIRT` (in front of thighs/pelvis, behind arms/hands/weapon). */
function findSkirtDrawOrderIndex(doc: SkelDoc, profile: TemplateRigProfile): number {
  const armAndWeaponRoles = new Set([
    'l_upper_arm', 'l_forearm', 'l_hand', 'l_shoulder',
    'r_upper_arm', 'r_forearm', 'r_hand', 'r_shoulder',
    'weapon', 'head', 'face', 'front_hair', 'hat',
  ]);
  let afterLegsOrPelvis = findDorsalCharacterDrawOrderIndex(doc, profile);
  for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
    const attName = refString(doc, doc.slots[sIdx].attachment);
    const role = attName ? profile.partRoles[attName] : undefined;
    if (!role || role.isUnused) continue;
    if (['l_thigh', 'r_thigh', 'l_shin', 'r_shin', 'pelvis', 'skirt'].includes(role.anatomyRole)) {
      afterLegsOrPelvis = Math.max(afterLegsOrPelvis, sIdx + 1);
    }
  }
  // Ensure we don't place skirt in front of near-side arms/hands if near-side arms appear earlier
  for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
    const attName = refString(doc, doc.slots[sIdx].attachment);
    const role = attName ? profile.partRoles[attName] : undefined;
    if (role && armAndWeaponRoles.has(role.anatomyRole) && sIdx >= afterLegsOrPelvis) {
      return afterLegsOrPelvis;
    }
  }
  return Math.min(doc.slots.length, afterLegsOrPelvis);
}

/** Purges legacy FFD `deform` timelines for the specified `slotIndices` across every animation in `doc`. */
export function purgeSlotDeformTimelines(doc: SkelDoc, slotIndices: ReadonlySet<number>): void {
  if (!slotIndices.size) return;
  for (const anim of doc.animations) {
    for (const def of anim.deform) {
      def.slots = def.slots.filter((ds) => !slotIndices.has(ds.slot));
    }
    anim.deform = anim.deform.filter((def) => def.slots.length > 0);
  }
}

/** Tightly crops a Straight-Alpha image while keeping its top-left offset `(cropX, cropY)` in the source image. */
function cropTightWithMargin(img: RgbaImage, margin = 3): { cropped: RgbaImage; cropX: number; cropY: number } | null {
  let minX = img.width, minY = img.height, maxX = -1, maxY = -1;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      if (img.rgba[(y * img.width + x) * 4 + 3] >= 12) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return null;
  const x0 = Math.max(0, minX - margin);
  const y0 = Math.max(0, minY - margin);
  const x1 = Math.min(img.width - 1, maxX + margin);
  const y1 = Math.min(img.height - 1, maxY + margin);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const cropped = createImage(w, h);
  for (let y = 0; y < h; y += 1) {
    const srcOff = ((y0 + y) * img.width + x0) * 4;
    cropped.rgba.set(img.rgba.subarray(srcOff, srcOff + w * 4), y * w * 4);
  }
  return { cropped, cropX: x0, cropY: y0 };
}

function pointToBoneSegmentDistWorld(
  wx: number,
  wy: number,
  doc: SkelDoc,
  bones: readonly BoneWorld[],
  boneIdx: number,
): number {
  const bw = bones[boneIdx];
  if (!bw) return 1e6;
  const len = Math.max(8, doc.bones[boneIdx]?.length ?? 18);
  const x0 = bw.worldX;
  const y0 = bw.worldY;
  const x1 = x0 + bw.a * len;
  const y1 = y0 + bw.c * len;
  const vx = x1 - x0;
  const vy = y1 - y0;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((wx - x0) * vx + (wy - y0) * vy) / lenSq)) : 0;
  return Math.hypot(wx - (x0 + vx * t), wy - (y0 + vy * t));
}

/**
 * Builds an interior-subdivided, multi-bone smoothly-weighted `SkelMesh` from a Pose-Aligned straight-alpha image:
 *   - Boundary vertices come FIRST in perimeter order (`hullLength = boundaryCount * 2`), followed by interior grid vertices,
 *     satisfying Spine 3.8.75 MeshAttachment's hull invariant!
 *   - Every vertex `(px, py)` is mapped to its exact `t_ref` Spine world coordinate `(wx, wy)` and inverted via
 *     `toBoneLocal(idleBones[b], wx, wy)` across all influencing `skinBones`, guaranteeing 0.00px error at `t_ref`
 *     and smooth multi-bone deformation across `walk` / `attack` / `skill`!
 */
export function buildMultiBoneSubdividedMesh(
  doc: SkelDoc,
  nameRef: number,
  pathRef: number,
  cropped: RgbaImage,
  pixelToSpineWorld: (cx: number, cy: number) => [number, number],
  idleBones: readonly BoneWorld[],
  skinBones: readonly number[],
  anatomyRole: string,
  gridCols = 6,
  gridRows = 8,
): SkelMesh {
  const cols = Math.max(2, gridCols);
  const rows = Math.max(2, gridRows);
  const W = cropped.width;
  const H = cropped.height;

  // Order vertices so perimeter ring vertices come FIRST (counter-clockwise / clockwise hull) and interior vertices follow!
  const gridToVertIdx = new Int32Array((cols + 1) * (rows + 1)).fill(-1);
  const gridCoords: Array<[number, number]> = [];

  const addGridPt = (gx: number, gy: number) => {
    const key = gy * (cols + 1) + gx;
    if (gridToVertIdx[key] !== -1) return;
    gridToVertIdx[key] = gridCoords.length;
    gridCoords.push([gx, gy]);
  };

  // Perimeter ring in continuous loop order: top (0..cols, 0) -> right (cols, 1..rows) -> bottom (cols-1..0, rows) -> left (0, rows-1..1)
  for (let gx = 0; gx <= cols; gx += 1) addGridPt(gx, 0);
  for (let gy = 1; gy <= rows; gy += 1) addGridPt(cols, gy);
  for (let gx = cols - 1; gx >= 0; gx -= 1) addGridPt(gx, rows);
  for (let gy = rows - 1; gy >= 1; gy -= 1) addGridPt(0, gy);
  const hullCount = gridCoords.length;

  // Interior vertices
  for (let gy = 1; gy < rows; gy += 1) {
    for (let gx = 1; gx < cols; gx += 1) {
      addGridPt(gx, gy);
    }
  }

  const uvs: number[] = [];
  const worldPts: Array<[number, number]> = [];
  const perVertex: Array<Array<[number, number, number, number]>> = [];
  const activeBones = skinBones.length ? skinBones : [0];
  const pelvisBone = activeBones[0];

  for (const [gx, gy] of gridCoords) {
    const u = gx / cols;
    const v = gy / rows;
    uvs.push(u, v);
    const px = u * (W - 1);
    const py = v * (H - 1);
    const [wx, wy] = pixelToSpineWorld(px, py);
    worldPts.push([wx, wy]);

    if (activeBones.length === 1) {
      const bIdx = activeBones[0];
      const [lx, ly] = toBoneLocal(idleBones[bIdx], wx, wy);
      perVertex.push([[bIdx, lx, ly, 1]]);
      continue;
    }

    // Smooth anatomical multi-bone distance-field weights (`one_piece_skirt` / `wide_sleeve` / `torso`)!
    const rawWeights: Array<[number, number]> = [];
    if (anatomyRole === 'skirt') {
      // Lock top waist band (`v <= 0.16`) smoothly to `pelvisBone`, and blend lower skirt smoothly across `pelvis + legs`!
      const waistLock = v <= 0.15 ? 1 : Math.max(0.16, 1 - (v - 0.15) * 0.98);
      rawWeights.push([pelvisBone, waistLock * 1.35]);
      if (v > 0.15) {
        const legFactor = 1 - waistLock * 0.75;
        for (const bIdx of activeBones.slice(1)) {
          const d = pointToBoneSegmentDistWorld(wx, wy, doc, idleBones, bIdx);
          const w = legFactor / Math.pow(Math.max(10, d), 1.85);
          rawWeights.push([bIdx, w]);
        }
      }
    } else {
      for (const bIdx of activeBones) {
        const d = pointToBoneSegmentDistWorld(wx, wy, doc, idleBones, bIdx);
        rawWeights.push([bIdx, 1 / Math.pow(Math.max(8, d), 1.9)]);
      }
    }

    // Keep top 4 bones, normalize to exact sum = 1.0
    rawWeights.sort((a, b) => b[1] - a[1]);
    const top = rawWeights.slice(0, 4).filter(([, w]) => w > 1e-5);
    const wSum = top.reduce((s, [, w]) => s + w, 0) || 1;
    const influences: Array<[number, number, number, number]> = top.map(([bIdx, w]) => {
      const [lx, ly] = toBoneLocal(idleBones[bIdx], wx, wy);
      return [bIdx, lx, ly, w / wSum];
    });
    perVertex.push(influences);
  }

  // Build non-empty silhouette-overlapping triangles with strictly positive Spine Y-up CCW winding!
  const cellHasAlpha = (gx: number, gy: number): boolean => {
    const x0 = Math.max(0, Math.floor(((gx - 0.35) / cols) * W));
    const x1 = Math.min(W - 1, Math.ceil(((gx + 1.35) / cols) * W));
    const y0 = Math.max(0, Math.floor(((gy - 0.35) / rows) * H));
    const y1 = Math.min(H - 1, Math.ceil(((gy + 1.35) / rows) * H));
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        if (cropped.rgba[(y * W + x) * 4 + 3] >= 8) return true;
      }
    }
    return false;
  };

  const triangles: number[] = [];
  const pushOrientedTri = (i0: number, i1: number, i2: number) => {
    const [x0, y0] = worldPts[i0];
    const [x1, y1] = worldPts[i1];
    const [x2, y2] = worldPts[i2];
    const cross = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (cross >= 0) triangles.push(i0, i1, i2);
    else triangles.push(i0, i2, i1);
  };

  // Ensure at least all interior/silhouette cells are triangulated; keep full perimeter connectivity so hull edges stay valid in Spine Editor!
  for (let gy = 0; gy < rows; gy += 1) {
    for (let gx = 0; gx < cols; gx += 1) {
      const isPerimeterCell = gx === 0 || gy === 0 || gx === cols - 1 || gy === rows - 1;
      if (!isPerimeterCell && !cellHasAlpha(gx, gy)) continue;
      const v00 = gridToVertIdx[gy * (cols + 1) + gx];
      const v10 = gridToVertIdx[gy * (cols + 1) + (gx + 1)];
      const v01 = gridToVertIdx[(gy + 1) * (cols + 1) + gx];
      const v11 = gridToVertIdx[(gy + 1) * (cols + 1) + (gx + 1)];
      pushOrientedTri(v00, v10, v11);
      pushOrientedTri(v00, v11, v01);
    }
  }

  // Synthesize Spine Editor `nonessential.edges` (even vertex indices = vertexIndex * 2)!
  const edges: number[] = [];
  for (let h = 0; h < hullCount; h += 1) {
    edges.push(h * 2, ((h + 1) % hullCount) * 2);
  }

  return {
    type: 'mesh',
    name: nameRef,
    path: pathRef,
    color: FULL_WHITE_COLOR,
    uvs,
    triangles,
    vertices: { weighted: true, perVertex },
    hullLength: hullCount * 2,
    nonessential: doc.nonessential
      ? {
        edges,
        width: W,
        height: H,
      }
      : null,
  };
}

/**
 * Computes a rigid `SkelRegion` attachment in `boneIdx`'s local frame at `t_ref` (`idleBones[boneIdx]`)
 * from an unrotated Pose-Aligned cropped image (`cropped`).
 */
function buildPoseAlignedRegionAttachment(
  nameRef: number,
  pathRef: number,
  cropped: RgbaImage,
  centerWorld: [number, number],
  worldPerPixel: number,
  boneWorldAtIdle: BoneWorld,
): SkelRegion {
  const [lx, ly] = toBoneLocal(boneWorldAtIdle, centerWorld[0], centerWorld[1]);
  // In Spine Y-up world, our image horizontal axis points along `+X` (`0 deg` world angle) and vertical down along `-Y`
  // (which is standard RegionAttachment local Y-up orientation at `worldAngle = 0 deg`!).
  // Invert `boneWorldAtIdle`'s rotation & scale so the RegionAttachment stays upright at `0 deg` world angle and `worldPerPixel` scale!
  const boneAngleRad = Math.atan2(boneWorldAtIdle.c, boneWorldAtIdle.a);
  const boneScaleX = Math.max(0.05, Math.hypot(boneWorldAtIdle.a, boneWorldAtIdle.c));
  const det = boneWorldAtIdle.a * boneWorldAtIdle.d - boneWorldAtIdle.b * boneWorldAtIdle.c;
  const boneScaleY = Math.max(0.05, Math.hypot(boneWorldAtIdle.b, boneWorldAtIdle.d)) * (det < 0 ? -1 : 1);

  return {
    type: 'region',
    name: nameRef,
    path: pathRef,
    x: lx,
    y: ly,
    rotation: normalizeDeg(-boneAngleRad * RAD_TO_DEG),
    scaleX: worldPerPixel / boneScaleX,
    scaleY: worldPerPixel / boneScaleY,
    width: cropped.width,
    height: cropped.height,
    color: FULL_WHITE_COLOR,
  };
}

/**
 * Extracts `segmentCount + 1` smooth medial-axis stations `[(px_0, py_0), ..., (px_K, py_K)]`
 * along the painted foreground centerline of a continuous appendage (`back_hair`, `cape`, `ribbon`).
 */
export function extractAppendageMedialAxis(
  img: RgbaImage,
  rootPixel: [number, number],
  tipPixel: [number, number],
  segmentCount: number,
): Array<[number, number]> {
  const { width, height, rgba } = img;
  const dx = tipPixel[0] - rootPixel[0];
  const dy = tipPixel[1] - rootPixel[1];
  const axisLen = Math.max(12, Math.hypot(dx, dy));
  const ux = dx / axisLen;
  const uy = dy / axisLen;
  const nx = -uy;
  const ny = ux;

  const stations: Array<[number, number]> = [];
  const halfBand = Math.max(4, axisLen / (segmentCount * 3));

  for (let k = 0; k <= segmentCount; k += 1) {
    const targetS = (k / segmentCount) * axisLen;
    let wSum = 0;
    let lateralSum = 0;
    let sSum = 0;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const a = rgba[(y * width + x) * 4 + 3];
        if (a < 64) continue;
        const rx = x - rootPixel[0];
        const ry = y - rootPixel[1];
        const s = rx * ux + ry * uy;
        if (Math.abs(s - targetS) > halfBand) continue;
        const lat = rx * nx + ry * ny;
        wSum += a;
        lateralSum += lat * a;
        sSum += s * a;
      }
    }

    if (wSum > 0) {
      const meanS = k === 0 ? 0 : k === segmentCount ? axisLen : sSum / wSum;
      const meanLat = k === 0 ? 0 : lateralSum / wSum;
      stations.push([
        rootPixel[0] + ux * meanS + nx * meanLat,
        rootPixel[1] + uy * meanS + ny * meanLat,
      ]);
    } else {
      const t = k / segmentCount;
      stations.push([
        rootPixel[0] + dx * t,
        rootPixel[1] + dy * t,
      ]);
    }
  }
  return stations;
}

type SoftAppendageRig = {
  summary: CompiledSoftChainSummary;
  parentBone: number;
  boneIndices: number[];
  restWorldAnglesDeg: number[];
  localLengths: number[];
  kind: 'back_hair' | 'cape' | 'ribbon';
  side: 'left' | 'right' | 'center';
};

/**
 * Compiles one unbroken Step 3A soft appendage (`back_hair`, `cape`, `ribbon`) into:
 *   - A medial-axis-aligned 3- or 4-bone chain mounted to its true anatomical parent bone (`neck`/`head`, `chest`, or `pelvis`);
 *   - A smooth multi-bone weighted mesh inserted at the exact dorsal Draw-Order slot (behind character torso, in front of mount & ground shadow!).
 */
function compileSoftAppendage(
  doc: SkelDoc,
  profile: TemplateRigProfile,
  part: ExtractedAppendagePart,
  setupBones: BoneWorld[],
  idleBones: BoneWorld[],
  existingBoneNames: Set<string>,
  existingSlotNames: Set<string>,
): SoftAppendageRig {
  const kind = part.kind as 'back_hair' | 'cape' | 'ribbon';
  const cb = profile.coreBones;
  const parentBone = kind === 'back_hair'
    ? (cb.neck ?? cb.head ?? cb.chest ?? cb.torso ?? 0)
    : kind === 'cape'
      ? (cb.chest ?? cb.torso ?? cb.pelvis ?? 0)
      : (cb.pelvis ?? cb.torso ?? 0);

  const segCount = kind === 'ribbon' ? 3 : 4;
  const stationsPx = extractAppendageMedialAxis(part.croppedImage, part.rootPixel, part.tipPixel, segCount);

  // Map pixel stations `[px, py]` into Spine world coordinates `[wx, wy]` matching `anchorWorld -> tipWorld`!
  const pxVecX = part.tipPixel[0] - part.rootPixel[0];
  const pxVecY = part.tipPixel[1] - part.rootPixel[1];
  const pxSpan = Math.max(12, Math.hypot(pxVecX, pxVecY));
  const wdVecX = part.tipWorld[0] - part.anchorWorld[0];
  const wdVecY = part.tipWorld[1] - part.anchorWorld[1];
  const wdSpan = Math.max(24, Math.hypot(wdVecX, wdVecY));
  const worldPerPx = wdSpan / pxSpan;

  // Compute pixel->world similarity transform mapping `rootPixel -> anchorWorld` and `pxVec -> wdVec` (with Spine Y-up handedness flip `py -> -py`)!
  const pxAng = Math.atan2(-pxVecY, pxVecX);
  const wdAng = Math.atan2(wdVecY, wdVecX);
  const deltaRot = wdAng - pxAng;
  const cosR = Math.cos(deltaRot) * worldPerPx;
  const sinR = Math.sin(deltaRot) * worldPerPx;

  const pixelToWorld = (px: number, py: number): [number, number] => {
    const dx = px - part.rootPixel[0];
    const dy = -(py - part.rootPixel[1]);
    return [
      part.anchorWorld[0] + dx * cosR - dy * sinR,
      part.anchorWorld[1] + dx * sinR + dy * cosR,
    ];
  };

  const stationsWorld = stationsPx.map(([px, py]) => pixelToWorld(px, py));

  // Append `segCount` chain bones in Setup Pose so Setup & Idle rest along the medial axis!
  const boneIndices: number[] = [];
  const boneNames: string[] = [];
  const restWorldAnglesDeg: number[] = [];
  const localLengths: number[] = [];

  let curParent = parentBone;
  for (let k = 0; k < segCount; k += 1) {
    const w0 = stationsWorld[k];
    const w1 = stationsWorld[k + 1];
    const worldDeg = Math.atan2(w1[1] - w0[1], w1[0] - w0[0]) * RAD_TO_DEG;

    // Solve bone origin `(lx, ly)`, local rotation, and local length in `curParent`'s exact scaled/sheared frame
    // so skeletons with `root.scale = 0.44` (e.g. `217双刀兵`) have 100% tip-to-tail bone chains!
    const parentWorld = setupBones[curParent];
    const [lx, ly] = toBoneLocal(parentWorld, w0[0], w0[1]);
    const [tipLx, tipLy] = toBoneLocal(parentWorld, w1[0], w1[1]);
    const localLen = Math.max(8, Math.hypot(tipLx - lx, tipLy - ly));
    const localRotDeg = normalizeDeg(Math.atan2(tipLy - ly, tipLx - lx) * RAD_TO_DEG);

    const bName = uniqueName(existingBoneNames, `${part.id}_b${k + 1}`);
    const newBoneIdx = doc.bones.length;
    const newBone: SkelBone = {
      name: bName,
      parent: curParent,
      x: lx,
      y: ly,
      rotation: localRotDeg,
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length: localLen,
      transformMode: 0,
      skinRequired: false,
      color: doc.nonessential ? SOFT_BONE_COLOR : null,
    };
    doc.bones.push(newBone);

    const makeChildWorld = (pw: BoneWorld, bone: SkelBone): BoneWorld => {
      const rad = bone.rotation * DEG_TO_RAD;
      const la = Math.cos(rad);
      const lc = Math.sin(rad);
      const lb = -lc;
      const ld = la;
      return {
        a: pw.a * la + pw.b * lc,
        b: pw.a * lb + pw.b * ld,
        c: pw.c * la + pw.d * lc,
        d: pw.c * lb + pw.d * ld,
        worldX: pw.a * bone.x + pw.b * bone.y + pw.worldX,
        worldY: pw.c * bone.x + pw.d * bone.y + pw.worldY,
      };
    };
    setupBones.push(makeChildWorld(setupBones[curParent], newBone));
    idleBones.push(makeChildWorld(idleBones[curParent], newBone));

    boneIndices.push(newBoneIdx);
    boneNames.push(bName);
    restWorldAnglesDeg.push(worldDeg);
    localLengths.push(localLen);
    curParent = newBoneIdx;
  }

  // Insert dorsal Draw-Order slot (behind character torso, IN FRONT OF mount & ground shadow!).
  const insertAt = findDorsalCharacterDrawOrderIndex(doc, profile);
  const slotName = uniqueName(existingSlotNames, `${part.id}_slot`);
  const regionRef = internString(doc, part.id);
  const newSlot: SkelSlot = {
    name: slotName,
    bone: boneIndices[0],
    color: FULL_WHITE_COLOR,
    darkColor: 0,
    attachment: regionRef,
    blendMode: 0,
  };
  const slotIndex = insertSlotAtDrawOrder(doc, insertAt, newSlot);

  // Build smooth multi-bone subdivided mesh weighted across `[parentBone, ...boneIndices]` so the root behind neck/chest/waist never detaches!
  const mesh = buildMultiBoneSubdividedMesh(
    doc,
    regionRef,
    regionRef,
    part.croppedImage,
    pixelToWorld,
    idleBones,
    [parentBone, ...boneIndices],
    kind,
    kind === 'cape' ? 6 : 4,
    segCount * 3,
  );

  if (!doc.skins.length) {
    doc.skins.push({ isDefault: true, name: internString(doc, 'default'), bones: [], ik: [], transform: [], path: [], slots: [] });
  }
  doc.skins[0].slots.push({
    slot: slotIndex,
    entries: [{ key: regionRef, attachment: mesh }],
  });

  return {
    summary: {
      id: part.id,
      kind,
      parentBoneName: doc.bones[parentBone]?.name ?? `bone_${parentBone}`,
      boneIndices,
      boneNames,
      slotIndex,
      regionName: part.id,
    },
    parentBone,
    boneIndices,
    restWorldAnglesDeg,
    localLengths,
    kind,
    side: part.side,
  };
}

/**
 * Bakes smooth spring-damper follow-through rotation timelines across EVERY animation in `doc.animations`
 * for all compiled soft appendages (`back_hair`, `cape`, `ribbons`):
 *   - `back_hair` counter-rotates 72% against `head`/`neck` pitch/nod so hair hangs naturally under gravity instead of swinging like a rigid plank!
 *   - Torso-capsule dorsal repulsion prevents hair/capes from clipping forward through the chest during lunges!
 *   - Ground clamping (`worldY >= groundWorldY + 2`) prevents tips from plunging underground during crouch/attack/die!
 *   - Periodic warm-up pass closes looping animations (`idle`, `walk`, `run`) seamlessly!
 */
function bakeSoftAppendagesFollowThrough(
  doc: SkelDoc,
  profile: TemplateRigProfile,
  rigs: readonly SoftAppendageRig[],
  idleBonesAtRef: readonly BoneWorld[],
): void {
  if (!rigs.length || !doc.animations.length) return;

  const evaluator = createSkeletonEvaluator(doc);
  const groundY = (profile.anchors.groundWorldY ?? 0) + 2;
  const dorsalSign = profile.facing === 'left' ? 1 : -1; // dorsal (behind character back) X sign in Spine world
  const torsoBone = profile.coreBones.torso ?? profile.coreBones.pelvis ?? 0;
  const chestBone = profile.coreBones.chest ?? torsoBone;
  const dt = 1 / 30;

  // Record parent bone rest world position & angle at `t_ref`!
  const parentRest = rigs.map((rig) => {
    const pw = idleBonesAtRef[rig.parentBone];
    return {
      x: pw?.worldX ?? 0,
      y: pw?.worldY ?? 0,
      deg: pw ? Math.atan2(pw.c, pw.a) * RAD_TO_DEG : 0,
    };
  });

  // Record setup local rotation of each appended bone (`SkelAnimation` bone timeline type 0 = `rotate` is additive offset over `bone.rotation`!).
  for (const anim of doc.animations) {
    const animName = anim.name ?? '';
    const dur = skelAnimationDuration(anim);
    if (dur <= 1e-4) continue;

    const isLoop = LOOPING_ANIM_RE.test(animName);
    const isIdleAnim = animName === profile.idleAnimation;
    const steps = Math.max(2, Math.ceil(dur / dt));
    const sampleDt = dur / steps;

    // Per-rig angular offsets `theta[k]` and angular velocities `omega[k]` in world degrees!
    const states = rigs.map((rig) => ({
      theta: new Float64Array(rig.boneIndices.length),
      omega: new Float64Array(rig.boneIndices.length),
      prevParentX: parentRest[0].x,
      prevParentY: parentRest[0].y,
    }));

    // Initialize parent positions at t = 0
    evaluator.setToSetupPose();
    evaluator.applyAnimation(animName, 0, isLoop);
    const snap0 = evaluator.snapshot().bones;
    rigs.forEach((rig, rIdx) => {
      states[rIdx].prevParentX = snap0[rig.parentBone]?.worldX ?? parentRest[rIdx].x;
      states[rIdx].prevParentY = snap0[rig.parentBone]?.worldY ?? parentRest[rIdx].y;
    });

    const passes = isLoop ? 2 : 1;
    const recordedOffsets: Array<Array<SkelFrame[]>> = rigs.map((rig) => rig.boneIndices.map(() => []));

    for (let pass = 0; pass < passes; pass += 1) {
      for (let s = 0; s <= steps; s += 1) {
        const t = Math.min(dur, s * sampleDt);
        evaluator.setToSetupPose();
        evaluator.applyAnimation(animName, t, isLoop);
        const worldBones = evaluator.snapshot().bones;

        const torsoW = worldBones[torsoBone];
        const chestW = worldBones[chestBone];
        const torsoCenterX = ((torsoW?.worldX ?? 0) + (chestW?.worldX ?? 0)) * 0.5;
        const torsoCenterY = ((torsoW?.worldY ?? 0) + (chestW?.worldY ?? 0)) * 0.5;
        const pelvisY = worldBones[profile.coreBones.pelvis ?? torsoBone]?.worldY ?? groundY;
        const chestY = chestW?.worldY ?? groundY;
        const headY = profile.coreBones.head !== undefined ? (worldBones[profile.coreBones.head]?.worldY ?? groundY) : groundY;
        const lFootY = profile.coreBones.lFoot !== undefined ? (worldBones[profile.coreBones.lFoot]?.worldY ?? groundY) : groundY;
        const rFootY = profile.coreBones.rFoot !== undefined ? (worldBones[profile.coreBones.rFoot]?.worldY ?? groundY) : groundY;
        // Follow corpse floor during knockdown / `die` animations if chest/head/pelvis drops below standing `groundY`!
        const frameFloorY = Math.min(groundY, pelvisY - 4, chestY - 4, headY - 4, lFootY - 2, rFootY - 2);

        for (let rIdx = 0; rIdx < rigs.length; rIdx += 1) {
          const rig = rigs[rIdx];
          const st = states[rIdx];
          const pw = worldBones[rig.parentBone];
          if (!pw) continue;

          const vx = s === 0 && pass === 0 ? 0 : (pw.worldX - st.prevParentX) / sampleDt;
          const vy = s === 0 && pass === 0 ? 0 : (pw.worldY - st.prevParentY) / sampleDt;
          st.prevParentX = pw.worldX;
          st.prevParentY = pw.worldY;

          const parentDeg = Math.atan2(pw.c, pw.a) * RAD_TO_DEG;
          const parentDeltaDeg = normalizeDeg(parentDeg - parentRest[rIdx].deg);

          // Inertial lag torque from parent linear motion (clamped smoothly so teleports never explode!)
          const clampedVx = Math.max(-420, Math.min(420, vx));
          const clampedVy = Math.max(-420, Math.min(420, vy));
          const inertiaDeg = Math.max(-28, Math.min(28, -clampedVx * 0.048 - clampedVy * 0.022 * dorsalSign));

          const rootBoneSetup = doc.bones[rig.boneIndices[0]];
          let jointX = pw.a * rootBoneSetup.x + pw.b * rootBoneSetup.y + pw.worldX;
          let jointY = pw.c * rootBoneSetup.x + pw.d * rootBoneSetup.y + pw.worldY;

          // Track exact 2x2 linear matrix `[curA, curB; curC, curD]` of the current parent in the chain (handles negative scale & shear!).
          let curA = pw.a, curB = pw.b, curC = pw.c, curD = pw.d;

          for (let k = 0; k < rig.boneIndices.length; k += 1) {
            const bIdx = rig.boneIndices[k];
            const setupLocalRot = doc.bones[bIdx].rotation;
            const localLen = rig.localLengths[k];
            const parentScale = Math.max(0.05, Math.hypot(curA, curC));
            const len = localLen * parentScale;

            const gravityCounterFactor = rig.kind === 'back_hair' ? 0.72 : 0.55;
            const counterOffset = -parentDeltaDeg * gravityCounterFactor * (k === 0 ? 1 : 0.25);
            const targetOffset = counterOffset + inertiaDeg * (1 + k * 0.28);

            const stiffness = isIdleAnim ? 26 : 34;
            const damping = 10.5;
            const accel = stiffness * (targetOffset - st.theta[k]) - damping * st.omega[k];
            st.omega[k] = (st.omega[k] + accel * sampleDt) * 0.96;
            st.theta[k] = Math.max(-42, Math.min(42, st.theta[k] + st.omega[k] * sampleDt));

            // Base world angle of `setupLocalRot` under current parent matrix `[curA, curB; curC, curD]`:
            const sr = setupLocalRot * DEG_TO_RAD;
            const sCos = Math.cos(sr), sSin = Math.sin(sr);
            const baseWorldDeg = Math.atan2(curC * sCos + curD * sSin, curA * sCos + curB * sSin) * RAD_TO_DEG;
            const detCur = curA * curD - curB * curC;
            const handedSign = detCur < 0 ? -1 : 1;
            let desiredWorldDeg = baseWorldDeg + handedSign * st.theta[k];

            // Collision Avoidance 1: Torso-capsule dorsal repulsion
            const radTry = desiredWorldDeg * DEG_TO_RAD;
            let tipX = jointX + Math.cos(radTry) * len;
            let tipY = jointY + Math.sin(radTry) * len;

            if (rig.kind === 'back_hair' || rig.kind === 'cape') {
              const chestPenetration = (tipX - torsoCenterX) * (-dorsalSign);
              if (chestPenetration > 4 && Math.abs(tipY - torsoCenterY) < len * 2.2) {
                const pushDeg = dorsalSign < 0 ? -Math.min(28, chestPenetration * 0.65) : Math.min(28, chestPenetration * 0.65);
                desiredWorldDeg += pushDeg;
              }
            }

            // Collision Avoidance 2: Dynamic floor clamping (`tipY >= frameFloorY`) with consistent horizontal drape side
            // (never discontinuous `Math.cos >= 0` sign-flip across `-90 deg`, which would interpolate straight down between keyframes!).
            const radAfterChest = desiredWorldDeg * DEG_TO_RAD;
            tipX = jointX + Math.cos(radAfterChest) * len;
            tipY = jointY + Math.sin(radAfterChest) * len;
            if (tipY < frameFloorY && len > 1e-3) {
              const clampedSin = Math.max(-0.98, Math.min(0.98, (frameFloorY - jointY) / len));
              // Constant per-rig drape direction across the whole animation guarantees C0-continuous floor draping with 0 mid-keyframe 180-deg flips!
              const signCos = rig.side === 'left' ? -1 : rig.side === 'right' ? 1 : dorsalSign;
              const clampedCos = signCos * Math.sqrt(Math.max(0, 1 - clampedSin * clampedSin));
              desiredWorldDeg = Math.atan2(clampedSin, clampedCos) * RAD_TO_DEG;
              tipX = jointX + clampedCos * len;
              tipY = jointY + clampedSin * len;
            }

            // Invert parent linear matrix `[curA, curB; curC, curD]` to obtain exact local bone rotation!
            const dirWorldX = Math.cos(desiredWorldDeg * DEG_TO_RAD);
            const dirWorldY = Math.sin(desiredWorldDeg * DEG_TO_RAD);
            let requiredLocalDeg = setupLocalRot;
            if (Math.abs(detCur) > 1e-6) {
              const lxDir = (curD * dirWorldX - curB * dirWorldY) / detCur;
              const lyDir = (-curC * dirWorldX + curA * dirWorldY) / detCur;
              requiredLocalDeg = Math.atan2(lyDir, lxDir) * RAD_TO_DEG;
            }
            const additiveRotOffset = normalizeDeg(requiredLocalDeg - setupLocalRot);

            const refBlend = isIdleAnim && Math.abs(t - profile.idleReferenceTime) < 0.04 ? 0.25 : 1;
            const finalAddonDeg = additiveRotOffset * refBlend;
            if (pass === passes - 1) {
              recordedOffsets[rIdx][k].push({
                values: [Math.round(t * 10000) / 10000, Math.round(finalAddonDeg * 1000) / 1000],
                curve: s < steps ? { type: 0, bezier: null } : null,
              });
            }

            // Advance parent 2x2 matrix & joint origin to next child bone's exact setup local offset!
            const actualLocalRad = (setupLocalRot + finalAddonDeg) * DEG_TO_RAD;
            const la = Math.cos(actualLocalRad), lc = Math.sin(actualLocalRad);
            const nextA = curA * la + curB * lc;
            const nextB = -curA * lc + curB * la;
            const nextC = curC * la + curD * lc;
            const nextD = -curC * lc + curD * la;
            curA = nextA;
            curB = nextB;
            curC = nextC;
            curD = nextD;
            const nextChild = k + 1 < rig.boneIndices.length ? doc.bones[rig.boneIndices[k + 1]] : null;
            const stepLx = nextChild ? nextChild.x : localLen;
            const stepLy = nextChild ? nextChild.y : 0;
            jointX += curA * stepLx + curB * stepLy;
            jointY += curC * stepLx + curD * stepLy;
          }
        }
      }
    }

    // Enforce exact periodic loop closure on `isLoop` animations (`frame[last].angle === frame[0].angle`)!
    for (let rIdx = 0; rIdx < rigs.length; rIdx += 1) {
      const rig = rigs[rIdx];
      for (let k = 0; k < rig.boneIndices.length; k += 1) {
        const frames = recordedOffsets[rIdx][k];
        if (!frames.length) continue;
        if (isLoop && frames.length >= 2) {
          frames[frames.length - 1].values[1] = frames[0].values[1];
        }
        const bIdx = rig.boneIndices[k];
        let boneEntry = anim.bones.find((b) => b.bone === bIdx);
        if (!boneEntry) {
          boneEntry = { bone: bIdx, timelines: [] };
          anim.bones.push(boneEntry);
        }
        boneEntry.timelines = boneEntry.timelines.filter((tl) => tl.type !== 0);
        boneEntry.timelines.push({ type: 0, frames });
      }
    }
  }
}

/**
 * Computes the 2D Principal Component Analysis (PCA) major axis angle (in Spine Y-up world degrees, pointing from `rootPixel` toward `tipPixel`)
 * of a neural-matted weapon PNG (`croppedImage`).
 */
export function computeWeaponPcaAxisDeg(img: RgbaImage, rootPixel: [number, number], tipPixel: [number, number]): number {
  const { width, height, rgba } = img;
  let m00 = 0, mx = 0, my = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a < 64) continue;
      const wy = -y; // Spine Y-up orientation
      m00 += a;
      mx += x * a;
      my += wy * a;
    }
  }
  if (m00 <= 0) return 90;
  const cx = mx / m00;
  const cy = my / m00;
  let cxx = 0, cxy = 0, cyy = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a < 64) continue;
      const dx = x - cx;
      const dy = -y - cy;
      cxx += dx * dx * a;
      cxy += dx * dy * a;
      cyy += dy * dy * a;
    }
  }
  let pcaRad = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  // Disambiguate 180-degree sign so PCA vector points from `rootPixel` (grip) toward `tipPixel`!
  const dirX = tipPixel[0] - rootPixel[0];
  const dirY = -(tipPixel[1] - rootPixel[1]);
  if (Math.cos(pcaRad) * dirX + Math.sin(pcaRad) * dirY < 0) {
    pcaRad += Math.PI;
  }
  return pcaRad * RAD_TO_DEG;
}

/**
 * Compiles a complete cross-structure reskinned character (`Step 3A Appendages + Step 3B Paper-Doll`)
 * into a lossless Spine 3.8.75 binary `.skel`, multi-page `.atlas`, PMA runtime pages, AND full-res Straight-Alpha `images/`!
 */
export function compileCrossStructureSpine(input: CrossStructureCompileInput): CrossStructureCompileOutput {
  const { template, viewport, inventory, paperDollParts, appendageParts } = input;
  let doc = readSkel(input.skelBytes);
  decoupleLinkedMeshes(doc);

  const profile = input.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const setupBones = [...evaluateSetupWorldTransforms(doc)];
  const idleEval = doc.animations.some((a) => a.name === profile.idleAnimation)
    ? evaluateAnimationPose(doc, profile.idleAnimation, profile.idleReferenceTime)
    : null;
  const idleBones = [...(idleEval?.bones ?? setupBones)];

  const existingBoneNames = new Set<string>(doc.bones.map((b) => b.name).filter((n): n is string => Boolean(n)));
  const existingSlotNames = new Set<string>(doc.slots.map((s) => s.name).filter((n): n is string => Boolean(n)));

  const straightAlphaImages = new Map<string, RgbaImage>();
  const atlasReplacements: Array<{ name: string; image: RgbaImage }> = [];
  const hiddenRegions = new Set<string>(input.supersededTemplateRegions ?? []);
  const modifiedSlots = new Set<number>();
  const compiledGarmentMeshes: string[] = [];

  const registerTexture = (regionName: string, straightImg: RgbaImage) => {
    straightAlphaImages.set(regionName, straightImg);
    atlasReplacements.push({ name: regionName, image: premultiply(straightImg) });
  };

  // Helper: locate all `(skinIdx, slotGroup, entry)` tuples referencing a template `regionName`.
  const findAttachmentsByRegion = (regionName: string) => {
    const hits: Array<{ skinIdx: number; slotIndex: number; entryIdx: number; key: number }> = [];
    doc.skins.forEach((skin, skinIdx) => {
      for (const group of skin.slots) {
        group.entries.forEach((entry, entryIdx) => {
          const r = attachmentPath(doc, entry.key, entry.attachment);
          if (r === regionName) {
            hits.push({ skinIdx, slotIndex: group.slot, entryIdx, key: entry.key });
          }
        });
      }
    });
    return hits;
  };

  const worldPerPosePixel = 1 / Math.max(1e-4, viewport.scale);
  const claimedPrimaryRegions = new Set<string>(
    paperDollParts
      .map((p) => p.spec.targetRegions[0])
      .filter((r): r is string => Boolean(r && r !== 'ext_one_piece_skirt')),
  );

  // 1. Mount Step 3B Anatomical Paper-Doll Parts via Closed-Form Inverse Transform `T_i^-1`!
  for (const part of paperDollParts) {
    const tight = cropTightWithMargin(part.poseAlignedImage, 3);
    if (!tight) continue;
    const { cropped, cropX, cropY } = tight;
    const pixelToWorld = (cx: number, cy: number): [number, number] => part.toSpineWorld(cropX + cx, cropY + cy);
    const centerWorld = pixelToWorld((cropped.width - 1) / 2, (cropped.height - 1) / 2);

    const needsMultiBoneMesh = part.spec.id === 'skirt'
      || (inventory.wideSleeves && (part.spec.id === 'l_upper_arm' || part.spec.id === 'l_forearm' || part.spec.id === 'r_upper_arm' || part.spec.id === 'r_forearm'))
      || (part.spec.id === 'torso' && part.spec.skinBones.length >= 2);

    // Case A: Brand-new cross-structure unified `SKIRT` on a split-pants template that had no skirt region!
    if (part.spec.id === 'skirt' && (part.spec.targetRegions.length === 0 || part.spec.targetRegions[0] === 'ext_one_piece_skirt')) {
      const regionName = 'ext_one_piece_skirt';
      const regionRef = internString(doc, regionName);
      const insertAt = findSkirtDrawOrderIndex(doc, profile);
      const slotName = uniqueName(existingSlotNames, 'ext_skirt_slot');
      const slotIdx = insertSlotAtDrawOrder(doc, insertAt, {
        name: slotName,
        bone: part.spec.primaryBoneIndex,
        color: FULL_WHITE_COLOR,
        darkColor: 0,
        attachment: regionRef,
        blendMode: 0,
      });
      const mesh = buildMultiBoneSubdividedMesh(
        doc,
        regionRef,
        regionRef,
        cropped,
        pixelToWorld,
        idleBones,
        part.spec.skinBones,
        'skirt',
        7,
        9,
      );
      if (!doc.skins.length) {
        doc.skins.push({ isDefault: true, name: internString(doc, 'default'), bones: [], ik: [], transform: [], path: [], slots: [] });
      }
      doc.skins[0].slots.push({ slot: slotIdx, entries: [{ key: regionRef, attachment: mesh }] });
      registerTexture(regionName, cropped);
      compiledGarmentMeshes.push(regionName);
      continue;
    }

    // Case B: Replace primary target region AND all same-slot switch frames (`b_*`, `c_*`, alt hands/faces/feet)
    // on existing primary slot(s), and cleanly hide separate redundant sub-slots in the same zone!
    const [primaryRegion, ...secondaryZoneRegions] = part.spec.targetRegions;
    if (!primaryRegion) continue;
    for (const sec of secondaryZoneRegions) {
      if (!claimedPrimaryRegions.has(sec)) hiddenRegions.add(sec);
    }

    const hits = findAttachmentsByRegion(primaryRegion);
    if (!hits.length) continue;

    registerTexture(primaryRegion, cropped);
    const pathRef = internString(doc, primaryRegion);
    const primarySlotIndices = new Set(hits.map((h) => h.slotIndex));

    const buildPartAttachment = (nameRef: number, slotBone: number): SkelAttachment => {
      if (needsMultiBoneMesh) {
        return buildMultiBoneSubdividedMesh(
          doc,
          nameRef,
          pathRef,
          cropped,
          pixelToWorld,
          idleBones,
          part.spec.skinBones,
          part.spec.anatomyRole,
          part.spec.id === 'skirt' ? 7 : 5,
          part.spec.id === 'skirt' ? 9 : 6,
        );
      }
      const bwIdle = idleBones[slotBone] ?? idleBones[part.spec.primaryBoneIndex] ?? idleBones[0];
      return buildPoseAlignedRegionAttachment(
        nameRef,
        pathRef,
        cropped,
        centerWorld,
        worldPerPosePixel,
        bwIdle,
      );
    };

    for (const skin of doc.skins) {
      for (const group of skin.slots) {
        if (!primarySlotIndices.has(group.slot)) continue;
        const slotBone = doc.slots[group.slot]?.bone ?? part.spec.primaryBoneIndex;
        modifiedSlots.add(group.slot);
        for (const entry of group.entries) {
          if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
          const oldRegion = attachmentPath(doc, entry.key, entry.attachment);
          if (oldRegion && oldRegion !== primaryRegion) {
            if (claimedPrimaryRegions.has(oldRegion)) continue;
            const oldRole = profile.partRoles[oldRegion];
            if (oldRole && (oldRole.kind === 'weapon' || oldRole.kind === 'effect' || oldRole.kind === 'mount')) continue;
            hiddenRegions.add(oldRegion);
          }
          const nameRef = entry.attachment.name || entry.key;
          entry.attachment = buildPartAttachment(nameRef, slotBone);
        }
      }
    }
    if (needsMultiBoneMesh && !compiledGarmentMeshes.includes(primaryRegion)) {
      compiledGarmentMeshes.push(primaryRegion);
    }
  }

  // Purge incompatible legacy FFD `deform` timelines on all modified character slots & expand any clipping masks!
  purgeSlotDeformTimelines(doc, modifiedSlots);
  for (const sIdx of modifiedSlots) {
    expandEnclosingClippingMasks(doc, sIdx, 32);
  }

  // 2. Mount Step 3A Weapon via PCA Major-Axis & Multi-Part Group Alignment!
  let weaponAlignedRegion: string | null = null;
  const weaponPart = appendageParts.find((p) => p.kind === 'weapon');
  const weaponGroups = profile.anchors.weaponGroups ?? [];
  if (weaponPart && weaponGroups.length > 0) {
    const wg = weaponGroups[0];
    const [primaryWeaponRegion, ...extraWeaponRegions] = wg.regions;
    for (const extra of extraWeaponRegions) hiddenRegions.add(extra);

    if (primaryWeaponRegion) {
      const pcaDeg = computeWeaponPcaAxisDeg(weaponPart.croppedImage, weaponPart.rootPixel, weaponPart.tipPixel);
      const targetWorldDeg = wg.axisAngleDeg;
      const rotWorldDeg = normalizeDeg(targetWorldDeg - pcaDeg);
      const rotRad = rotWorldDeg * DEG_TO_RAD;

      // Scale weapon to match template's weapon world span (or Step 3A planned world span) cleanly
      const pxSpan = Math.max(16, Math.hypot(
        weaponPart.tipPixel[0] - weaponPart.rootPixel[0],
        weaponPart.tipPixel[1] - weaponPart.rootPixel[1],
      ));
      const worldSpan = Math.max(48, Math.hypot(
        weaponPart.tipWorld[0] - weaponPart.anchorWorld[0],
        weaponPart.tipWorld[1] - weaponPart.anchorWorld[1],
      ));
      const wpnWorldPerPx = worldSpan / pxSpan;

      // Center of `croppedImage` relative to `rootPixel` in Spine Y-up pixels:
      const dxCenterPx = (weaponPart.croppedImage.width - 1) / 2 - weaponPart.rootPixel[0];
      const dyCenterPx = -((weaponPart.croppedImage.height - 1) / 2 - weaponPart.rootPixel[1]);
      const centerWorld: [number, number] = [
        wg.gripWorld[0] + (dxCenterPx * Math.cos(rotRad) - dyCenterPx * Math.sin(rotRad)) * wpnWorldPerPx,
        wg.gripWorld[1] + (dxCenterPx * Math.sin(rotRad) + dyCenterPx * Math.cos(rotRad)) * wpnWorldPerPx,
      ];

      const hits = findAttachmentsByRegion(primaryWeaponRegion);
      const pathRef = internString(doc, primaryWeaponRegion);
      const wpnSlots = new Set<number>();

      for (const hit of hits) {
        const slotBone = doc.slots[hit.slotIndex]?.bone ?? wg.gripBone;
        const bwIdle = idleBones[slotBone] ?? idleBones[wg.gripBone] ?? idleBones[0];
        const [lx, ly] = toBoneLocal(bwIdle, centerWorld[0], centerWorld[1]);
        const boneDeg = Math.atan2(bwIdle.c, bwIdle.a) * RAD_TO_DEG;
        const boneScaleX = Math.max(0.05, Math.hypot(bwIdle.a, bwIdle.c));
        const det = bwIdle.a * bwIdle.d - bwIdle.b * bwIdle.c;
        const boneScaleY = Math.max(0.05, Math.hypot(bwIdle.b, bwIdle.d)) * (det < 0 ? -1 : 1);

        const group = doc.skins[hit.skinIdx].slots.find((g) => g.slot === hit.slotIndex);
        if (!group) continue;
        const entry = group.entries[hit.entryIdx];
        entry.attachment = {
          type: 'region',
          name: entry.attachment.name || hit.key,
          path: pathRef,
          x: lx,
          y: ly,
          rotation: normalizeDeg(rotWorldDeg - boneDeg),
          scaleX: wpnWorldPerPx / boneScaleX,
          scaleY: wpnWorldPerPx / boneScaleY,
          width: weaponPart.croppedImage.width,
          height: weaponPart.croppedImage.height,
          color: FULL_WHITE_COLOR,
        };
        wpnSlots.add(hit.slotIndex);
      }

      purgeSlotDeformTimelines(doc, wpnSlots);
      registerTexture(primaryWeaponRegion, weaponPart.croppedImage);
      weaponAlignedRegion = primaryWeaponRegion;
    }
  }

  // 3. Hide all superseded / consolidated secondary regions cleanly across setup & animation timelines!
  if (hiddenRegions.size > 0) {
    const slotsToHide: number[] = [];
    for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
      const group = doc.skins[0]?.slots.find((g) => g.slot === sIdx);
      if (!group || !group.entries.length) continue;
      const allHidden = group.entries.every((entry) => {
        const r = attachmentPath(doc, entry.key, entry.attachment);
        return r !== null && hiddenRegions.has(r);
      });
      if (allHidden) slotsToHide.push(sIdx);
    }
    if (slotsToHide.length) {
      doc = hideSkeletonSlots(doc, slotsToHide);
    }
  }

  // 4. Compile Step 3A Continuous Soft Appendages (`back_hair`, `cape`, `ribbons`) + Bake Collision-Safe Follow-Through!
  const softParts = appendageParts.filter((p) => p.kind === 'back_hair' || p.kind === 'cape' || p.kind === 'ribbon');
  const compiledSoftRigs: SoftAppendageRig[] = [];
  // Insert `cape` first, then `back_hair`, then `ribbons` so `back_hair` renders cleanly on top of `cape`!
  const orderedSoft = [
    ...softParts.filter((p) => p.kind === 'cape'),
    ...softParts.filter((p) => p.kind === 'back_hair'),
    ...softParts.filter((p) => p.kind === 'ribbon'),
  ];

  for (const sp of orderedSoft) {
    const rig = compileSoftAppendage(
      doc,
      profile,
      sp,
      setupBones,
      idleBones,
      existingBoneNames,
      existingSlotNames,
    );
    registerTexture(sp.id, sp.croppedImage);
    compiledSoftRigs.push(rig);
  }

  bakeSoftAppendagesFollowThrough(doc, profile, compiledSoftRigs, idleBones);

  // 5. Repack Multi-Page PMA Runtime Atlas (`<= 4096px`) and serialize `.skel`!
  const repacked = repackAtlas({
    doc: parseAtlasText(input.atlasText),
    pagesPma: input.pagesPma,
    replace: atlasReplacements,
  });
  const skeletonBytes = writeSkel(doc);

  return {
    doc,
    skeletonBytes,
    atlasText: writeAtlasText(repacked.doc),
    pagesPma: repacked.doc.pages.map((page, idx) => ({ name: page.name, image: repacked.pagesPma[idx] })),
    straightAlphaImages,
    hiddenRegions,
    compiledSoftChains: compiledSoftRigs.map((r) => r.summary),
    compiledGarmentMeshes,
    weaponAlignedRegion,
  };
}
