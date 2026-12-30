// Decomposes an approved Pose Image (同姿势图) into 1:1 template part slots for visual verification
// (Sheet 2: 姿势图拆解部件图) and renders the pure solid-color labeled silhouette sheet sent to AI
// (Sheet 3: 纯轮廓部件图), alongside the clean template-original parts comparison sheet (Sheet 1: 模板原始部件图).
// Pure module: no DOM, no bare package imports.

import type { StaticTemplate, TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { isCoreAnatomy, isHead, isJointAnchor, isOrnament } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { ClothChainInfo } from './clothChains.ts';
import type { PartPlacement, RgbaImage, SheetPlan } from './contracts.ts';
import { distanceFrom, type Mask } from './distance.ts';
import { renderGripPoseGuidePart, renderPureSilhouettePart } from './freePart.ts';
import {
  alignPose,
  cleanColours,
  dropMaskSpecks,
  extractPoseHeadsForRig,
  framePose,
  FREE_OUTSIDE_REACH_SHARE,
  limitFreeOutside,
  lineUp,
  MIN_MATCH,
  shareOut,
  shareOutWithClothPriority,
  smoothMadeUp,
  softRim,
  type Alignment,
} from './growth.ts';
import { headPlacement, layInto, polishCutoutEdges } from './headPicture.ts';
import { channelDistance, createImage, parseHexColor } from './image.ts';
import { computeRigViewport, type RigViewport } from './mannequinGuide.ts';
import { shownRegions, slotsOnHead, type PoseFrame, type PoseMap } from './poseGeometry.ts';
import { resizeRgba } from './resample.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { type SlotTrimRule } from './slotAlignment.ts';
import { drawSlotLabel } from './slotLabels.ts';

const DECOMPOSE_DETAIL = 2;
const MIN_OUTSIDE_SPECK_PX = 18;
const MIN_OUTSIDE_COMP_2X_PX = 16;

function maskOf(width: number, height: number, test: (index: number) => boolean): Mask {
  const bits = new Uint8Array(width * height);
  for (let i = 0; i < bits.length; i += 1) if (test(i)) bits[i] = 1;
  return { width, height, bits };
}

function boxOf({ width, bits }: Mask): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let at = 0; at < bits.length; at += 1) {
    if (!bits[at]) continue;
    const x = at % width, y = (at - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

function medianPaletteOf(image: RgbaImage, mask?: Uint8Array): [number, number, number] {
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  const total = image.width * image.height;
  const step = Math.max(1, Math.floor(total / 2400));
  for (let at = 0; at < total; at += step) {
    if (mask ? !mask[at] : image.rgba[at * 4 + 3] < 128) continue;
    rs.push(image.rgba[at * 4]);
    gs.push(image.rgba[at * 4 + 1]);
    bs.push(image.rgba[at * 4 + 2]);
  }
  if (!rs.length) return [110, 116, 128];
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  return [rs[mid], gs[mid], bs[mid]];
}

function tintPartWithPosePalette(part: RgbaImage, palette: [number, number, number]): RgbaImage {
  const out = createImage(part.width, part.height);
  for (let i = 0; i < part.width * part.height; i += 1) {
    const idx = i * 4;
    const a = part.rgba[idx + 3];
    if (!a) continue;
    const luma = (0.299 * part.rgba[idx] + 0.587 * part.rgba[idx + 1] + 0.114 * part.rgba[idx + 2]) / 255;
    const factor = 0.45 + 0.85 * luma;
    out.rgba[idx] = Math.max(0, Math.min(255, Math.round(palette[0] * factor)));
    out.rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(palette[1] * factor)));
    out.rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(palette[2] * factor)));
    out.rgba[idx + 3] = a;
  }
  return out;
}

function findAnchorPoseSnap(
  original: RgbaImage,
  uses: readonly PoseMap[],
  alignment: Alignment,
  drawn: Mask,
  maxRadius = 20,
): [number, number] {
  const { width: guideW, height: guideH } = drawn;
  const samples: Array<[number, number]> = [];
  const step = Math.max(1, Math.floor(Math.sqrt((original.width * original.height) / 180)));
  for (let oy = 0; oy < original.height; oy += step) {
    for (let ox = 0; ox < original.width; ox += step) {
      if (original.rgba[(oy * original.width + ox) * 4 + 3] < 96) continue;
      const [gx, gy] = uses[0].toGuide(ox + 0.5, oy + 0.5);
      const [px, py] = alignment.toPose(gx, gy);
      samples.push([px, py]);
    }
  }
  if (!samples.length) return [0, 0];
  const scoreAt = (dx: number, dy: number): number => {
    let hit = 0;
    for (const [px0, py0] of samples) {
      const px = Math.floor(px0 + dx), py = Math.floor(py0 + dy);
      if (px >= 0 && py >= 0 && px < guideW && py < guideH && drawn.bits[py * guideW + px] === 1) hit += 1;
    }
    return hit / samples.length;
  };
  const baseScore = scoreAt(0, 0);
  if (baseScore >= 0.48) return [0, 0];
  let bestScore = baseScore;
  let bestDx = 0, bestDy = 0;
  let bestDist = Infinity;
  for (let dy = -maxRadius; dy <= maxRadius; dy += 4) {
    for (let dx = -maxRadius; dx <= maxRadius; dx += 4) {
      if (dx === 0 && dy === 0) continue;
      const s = scoreAt(dx, dy);
      const d = dx * dx + dy * dy;
      if (s > bestScore + 1e-4 || (Math.abs(s - bestScore) <= 1e-4 && d < bestDist)) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
        bestDist = d;
      }
    }
  }
  return bestScore >= 0.48 && bestScore >= baseScore + 0.12 ? [bestDx, bestDy] : [0, 0];
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function invertAlignment(alignment: Alignment): (px: number, py: number) => [number, number] {
  const [t0x, t0y] = alignment.toPose(0, 0);
  const scale = alignment.scale || 1;
  return (px: number, py: number) => [(px - t0x) / scale, (py - t0y) / scale];
}

function percentileYOfMask({ width, height, bits }: Mask, quantile = 0.98): number {
  const ys: number[] = [];
  for (let y = 0; y < height; y += 2) {
    const row = y * width;
    for (let x = 0; x < width; x += 2) {
      if (bits[row + x]) ys.push(y);
    }
  }
  if (!ys.length) return height * quantile;
  return ys[Math.min(ys.length - 1, Math.floor(ys.length * quantile))];
}

function buildBodyGuideInfo(
  solid: Mask,
  frame: PoseFrame,
  onHead: ReadonlySet<number>,
): { bodyGuide: Mask; bodyMinY: number; guideFootY: number } {
  const bodyBits = new Uint8Array(solid.bits.length);
  let bodyMinY = solid.height;
  let bodyCount = 0;
  for (let at = 0; at < solid.bits.length; at += 1) {
    if (!solid.bits[at]) continue;
    const slotPlus1 = frame.slotAt[at];
    if (slotPlus1 > 0 && onHead.has(slotPlus1 - 1)) continue;
    bodyBits[at] = 1;
    bodyCount += 1;
    const y = Math.floor(at / solid.width);
    if (y < bodyMinY) bodyMinY = y;
  }
  const bodyGuide = bodyCount >= 32 ? { width: solid.width, height: solid.height, bits: bodyBits } : solid;
  if (bodyCount < 32) {
    const sBox = boxOf(solid);
    bodyMinY = sBox ? sBox.minY : 0;
  }
  return {
    bodyGuide,
    bodyMinY,
    guideFootY: percentileYOfMask(bodyGuide, 0.98),
  };
}

function buildBodyIoUScorer(bodyGuide: Mask, drawn: Mask, guideFootY: number, cx: number, cy: number) {
  const { width: guideW, height: guideH } = bodyGuide;
  const poseFootY = percentileYOfMask(drawn, 0.98);
  const bodySamples: Array<[number, number]> = [];
  for (let y = 0; y < guideH; y += 4) {
    const row = y * guideW;
    for (let x = 0; x < guideW; x += 4) {
      if (bodyGuide.bits[row + x]) bodySamples.push([x + 0.5, y + 0.5]);
    }
  }
  const drawnSamplePrefix = new Int32Array(guideH + 1);
  for (let y = 0; y < guideH; y += 1) {
    let rowHits = 0;
    if (y % 4 === 0) {
      const row = y * guideW;
      for (let x = 0; x < guideW; x += 4) {
        if (drawn.bits[row + x]) rowHits += 1;
      }
    }
    drawnSamplePrefix[y + 1] = drawnSamplePrefix[y] + rowHits;
  }
  const totalPoseSamples = drawnSamplePrefix[guideH];

  return (scale: number, dx: number, dy: number, bodyMinY: number, s0: number, withPenalties: boolean): number => {
    if (!bodySamples.length || scale <= 0) return -Infinity;
    const mappedMinY = clamp(Math.floor((bodyMinY - cy) * scale + cy + dy - 6), 0, guideH);
    const poseBelow = totalPoseSamples - drawnSamplePrefix[mappedMinY];
    let inside = 0;
    for (const [gx, gy] of bodySamples) {
      const px = Math.floor((gx - cx) * scale + cx + dx);
      const py = Math.floor((gy - cy) * scale + cy + dy);
      if (px >= 0 && py >= 0 && px < guideW && py < guideH && drawn.bits[py * guideW + px]) inside += 1;
    }
    const s2 = scale * scale;
    const mappedArea = bodySamples.length * s2;
    const inter = Math.min(poseBelow, mappedArea, inside * s2);
    const union = mappedArea + poseBelow - inter;
    const bodyIoU = union > 0 ? inter / union : 0;
    if (!withPenalties) return bodyIoU;
    const mappedFootY = (guideFootY - cy) * scale + cy + dy;
    return bodyIoU - 0.18 * Math.abs(scale / s0 - 1) - 0.004 * Math.abs(mappedFootY - poseFootY);
  };
}

function computeMatchedCoverage(solid: Mask, bodyGuide: Mask, drawn: Mask, toPose: (x: number, y: number) => [number, number]): number {
  const { width, height } = solid;
  let sAll = 0, sHit = 0, bAll = 0, bHit = 0;
  for (let y = 0; y < height; y += 2) {
    const row = y * width;
    for (let x = 0; x < width; x += 2) {
      const at = row + x;
      const inSolid = solid.bits[at] === 1;
      const inBody = bodyGuide.bits[at] === 1;
      if (!inSolid && !inBody) continue;
      const [px, py] = toPose(x + 0.5, y + 0.5).map(Math.floor);
      const hit = px >= 0 && py >= 0 && px < width && py < height && drawn.bits[py * width + px] === 1;
      if (inSolid) {
        sAll += 1;
        if (hit) sHit += 1;
      }
      if (inBody) {
        bAll += 1;
        if (hit) bHit += 1;
      }
    }
  }
  const solidMatched = sAll ? sHit / sAll : 0;
  const bodyMatched = bAll ? bHit / bAll : 0;
  return bodyMatched >= 0.48 ? Math.max(solidMatched, bodyMatched * 0.92) : solidMatched;
}

function solveBoneAnchoredAlignment(
  frame: PoseFrame,
  rigProfile: TemplateRigProfile,
  solid: Mask,
  bodyGuide: Mask,
  bodyMinY: number,
  guideFootY: number,
  drawn: Mask,
  mannequinBoneTargets: ReadonlyArray<[number, number] | null>,
): Alignment | null {
  const sBox = boxOf(solid);
  if (!sBox) return null;
  const cx = (sBox.minX + sBox.maxX + 1) / 2;
  const cy = (sBox.minY + sBox.maxY + 1) / 2;
  const [w0, w1, w2, w3, w4, w5] = frame.worldToImage;

  const core = rigProfile.coreBones;
  const preferredBodyIndices = new Set<number>(
    [
      core.pelvis, core.torso, core.chest, core.neck,
      core.lUpperArm, core.lForearm, core.rUpperArm, core.rForearm,
      core.lThigh, core.lShin, core.rThigh, core.rShin,
    ].filter((idx): idx is number => typeof idx === 'number' && idx >= 0),
  );

  const collectPairs = (indices: Iterable<number>): Array<[number, number, number, number]> => {
    const out: Array<[number, number, number, number]> = [];
    for (const i of indices) {
      if (i < 0 || i >= frame.bones.length || i >= mannequinBoneTargets.length) continue;
      const target = mannequinBoneTargets[i];
      if (!target) continue;
      const b = frame.bones[i];
      if (!b || !Number.isFinite(b.worldX) || !Number.isFinite(b.worldY)) continue;
      const gx = w0 * b.worldX + w2 * b.worldY + w4;
      const gy = w1 * b.worldX + w3 * b.worldY + w5;
      out.push([gx, gy, target[0], target[1]]);
    }
    return out;
  };

  let pairs = collectPairs(preferredBodyIndices);
  if (pairs.length < 3) {
    pairs = collectPairs(frame.bones.keys());
  }
  if (pairs.length < 2) return null;

  let mgx = 0, mgy = 0, mtx = 0, mty = 0;
  for (const [gx, gy, tx, ty] of pairs) {
    mgx += gx; mgy += gy; mtx += tx; mty += ty;
  }
  mgx /= pairs.length; mgy /= pairs.length;
  mtx /= pairs.length; mty /= pairs.length;

  let num = 0, den = 0;
  for (const [gx, gy, tx, ty] of pairs) {
    num += (gx - mgx) * (tx - mtx) + (gy - mgy) * (ty - mty);
    den += (gx - mgx) * (gx - mgx) + (gy - mgy) * (gy - mgy);
  }
  const s0 = den > 1e-4 ? clamp(num / den, 0.72, 1.4) : 1;
  const dx0 = mtx - cx - (mgx - cx) * s0;
  const dy0 = mty - cy - (mgy - cy) * s0;

  const evalScore = buildBodyIoUScorer(bodyGuide, drawn, guideFootY, cx, cy);
  let best = { scale: s0, dx: dx0, dy: dy0, score: evalScore(s0, dx0, dy0, bodyMinY, s0, true) };

  for (const sm of [0.92, 0.96, 1.0, 1.04, 1.08]) {
    const s = clamp(s0 * sm, 0.72, 1.4);
    for (let dyo = -24; dyo <= 24; dyo += 6) {
      for (let dxo = -24; dxo <= 24; dxo += 6) {
        const sc = evalScore(s, dx0 + dxo, dy0 + dyo, bodyMinY, s0, true);
        if (sc > best.score) best = { scale: s, dx: dx0 + dxo, dy: dy0 + dyo, score: sc };
      }
    }
  }
  const cBest = { ...best };
  for (const sm of [0.98, 1.0, 1.02]) {
    const s = clamp(cBest.scale * sm, 0.72, 1.4);
    for (let dyo = -4; dyo <= 4; dyo += 2) {
      for (let dxo = -4; dxo <= 4; dxo += 2) {
        const sc = evalScore(s, cBest.dx + dxo, cBest.dy + dyo, bodyMinY, s0, true);
        if (sc > best.score) best = { scale: s, dx: cBest.dx + dxo, dy: cBest.dy + dyo, score: sc };
      }
    }
  }

  const toPose = (x: number, y: number): [number, number] => [(x - cx) * best.scale + cx + best.dx, (y - cy) * best.scale + cy + best.dy];
  const matched = computeMatchedCoverage(solid, bodyGuide, drawn, toPose);
  return { scale: best.scale, dx: best.dx, dy: best.dy, matched, toPose };
}

type ColorCentroid = { r: number; g: number; b: number; count: number };

const ARM_OR_SLEEVE_ROLES = new Set([
  'l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_sleeve', 'r_sleeve', 'l_shoulder', 'r_shoulder',
]);
const COMPACT_SANITY_ROLES = new Set([
  'torso', 'collar', 'chest_armor',
  'l_upper_arm', 'r_upper_arm', 'l_forearm', 'r_forearm', 'l_sleeve', 'r_sleeve', 'bracer',
  'l_hand', 'r_hand', 'l_thigh', 'r_thigh', 'l_shin', 'r_shin', 'l_foot', 'r_foot',
]);
const PROTECTED_EXTREMITY_ROLES = new Set(['l_hand', 'r_hand', 'l_foot', 'r_foot']);

function isBrightSkinRgb(r: number, g: number, b: number): boolean {
  return r > 155 && g > 115 && r > g && g > b - 4 && r - b >= 14;
}

function addColorSample(centroids: ColorCentroid[], r: number, g: number, b: number, maxClusters: number, mergeDist = 32): void {
  for (const c of centroids) {
    const dist = Math.hypot(r - c.r, g - c.g, b - c.b);
    if (dist <= mergeDist) {
      const next = c.count + 1;
      c.r = (c.r * c.count + r) / next;
      c.g = (c.g * c.count + g) / next;
      c.b = (c.b * c.count + b) / next;
      c.count = next;
      return;
    }
  }
  if (centroids.length < maxClusters * 2) {
    centroids.push({ r, g, b, count: 1 });
  }
}

function minCentroidDist(rgba: Uint8Array | Uint8ClampedArray, pixIdx: number, centroids: readonly ColorCentroid[]): number {
  if (!centroids.length) return Infinity;
  const r = rgba[pixIdx * 4], g = rgba[pixIdx * 4 + 1], b = rgba[pixIdx * 4 + 2];
  let best = Infinity;
  for (const c of centroids) {
    const d = Math.hypot(r - c.r, g - c.g, b - c.b);
    if (d < best) best = d;
  }
  return best;
}

function markCapsule(
  mask: Uint8Array,
  width: number,
  height: number,
  a: [number, number],
  b: [number, number],
  radius: number,
): void {
  const minX = Math.max(0, Math.floor(Math.min(a[0], b[0]) - radius));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(a[0], b[0]) + radius));
  const minY = Math.max(0, Math.floor(Math.min(a[1], b[1]) - radius));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(a[1], b[1]) + radius));
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const abLenSq = abx * abx + aby * aby;
  const rSq = radius * radius;
  for (let y = minY; y <= maxY; y += 1) {
    const row = y * width;
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
      const t = abLenSq > 1e-4 ? clamp((px * abx + py * aby) / abLenSq, 0, 1) : 0;
      const dx = px - t * abx, dy = py - t * aby;
      if (dx * dx + dy * dy <= rSq) mask[row + x] = 1;
    }
  }
}

function detectBelowChinLongHairMask(input: {
  rigProfile: TemplateRigProfile;
  rigViewport?: RigViewport;
  frame: PoseFrame;
  clean: RgbaImage;
  drawn: Mask;
  solid: Mask;
  maps: readonly PoseMap[];
  alignment: Alignment;
  headMaskPose: Uint8Array | null;
  guideW: number;
  guideH: number;
  charBox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}): Uint8Array | null {
  const { rigProfile, rigViewport, frame, clean, drawn, solid, maps, alignment, headMaskPose, guideW, guideH, charBox } = input;
  if (!headMaskPose) return null;

  let headMinX = guideW, headMaxX = -1, headMinY = guideH, headMaxY = -1, headCount = 0;
  for (let at = 0; at < headMaskPose.length; at += 1) {
    if (!headMaskPose[at]) continue;
    const x = at % guideW, y = (at - x) / guideW;
    headCount += 1;
    if (x < headMinX) headMinX = x;
    if (x > headMaxX) headMaxX = x;
    if (y < headMinY) headMinY = y;
    if (y > headMaxY) headMaxY = y;
  }
  if (!headCount) return null;

  const headW = Math.max(1, headMaxX - headMinX + 1);
  const headH = Math.max(1, headMaxY - headMinY + 1);
  const headCx = (headMinX + headMaxX) / 2;
  const charW = charBox ? Math.max(1, charBox.maxX - charBox.minX + 1) : 256;
  const charHeight = charBox ? Math.max(1, charBox.maxY - charBox.minY + 1) : 512;

  const neckPoseY = rigViewport
    ? alignment.toPose(rigViewport.joints.neck[0], rigViewport.joints.neck[1])[1]
    : headMinY + 0.78 * headH;
  const chinY = Math.round(Math.min(headMaxY, Math.max(neckPoseY, headMinY + 0.65 * headH)));

  const hairCandidates: ColorCentroid[] = [];
  for (let y = Math.max(0, Math.floor(headMinY + 0.35 * headH)); y <= headMaxY; y += 1) {
    const row = y * guideW;
    for (let x = headMinX; x <= headMaxX; x += 1) {
      const at = row + x;
      if (!headMaskPose[at]) continue;
      if (Math.abs(x - headCx) < 0.22 * headW) continue;
      const r = clean.rgba[at * 4], g = clean.rgba[at * 4 + 1], b = clean.rgba[at * 4 + 2];
      if (isBrightSkinRgb(r, g, b)) continue;
      if (r > 235 && g > 235 && b > 235) continue;
      addColorSample(hairCandidates, r, g, b, 3, 32);
    }
  }
  const hairColors = hairCandidates
    .filter((c) => c.count >= 12)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);
  if (!hairColors.length) return null;

  const torsoCenterX = rigViewport
    ? alignment.toPose(rigViewport.joints.torso[0], rigViewport.joints.torso[1])[0]
    : (charBox ? (charBox.minX + charBox.maxX) / 2 : headCx);

  const torsoCandidates: ColorCentroid[] = [];
  const torsoSampleHalfW = rigViewport
    ? Math.min(0.08 * charW, Math.max(12, rigViewport.joints.torsoRadiusPx * 0.55 * (alignment.scale || 1)))
    : 0.08 * charW;
  const torsoYMin = Math.max(0, Math.round(chinY + 0.05 * charHeight));
  const torsoYMax = Math.min(guideH - 1, Math.round(chinY + 0.34 * charHeight));
  const torsoXMin = Math.max(0, Math.floor(torsoCenterX - torsoSampleHalfW));
  const torsoXMax = Math.min(guideW - 1, Math.ceil(torsoCenterX + torsoSampleHalfW));
  let torsoTotalSamples = 0;
  for (let y = torsoYMin; y <= torsoYMax; y += 1) {
    const row = y * guideW;
    for (let x = torsoXMin; x <= torsoXMax; x += 1) {
      const at = row + x;
      if (drawn.bits[at] !== 1 || headMaskPose[at]) continue;
      torsoTotalSamples += 1;
      addColorSample(torsoCandidates, clean.rgba[at * 4], clean.rgba[at * 4 + 1], clean.rgba[at * 4 + 2], 3, 32);
    }
  }
  const torsoColors = torsoCandidates
    .filter((c) => {
      if (c.count < 8) return false;
      const matchesHair = hairColors.some((h) => Math.hypot(c.r - h.r, c.g - h.g, c.b - h.b) <= 28);
      return !matchesHair || c.count > torsoTotalSamples * 0.45;
    })
    .sort((a, b) => b.count - a.count)
    .slice(0, 3);

  const protectedMask = new Uint8Array(guideW * guideH);
  const armCapsuleMask = new Uint8Array(guideW * guideH);
  const chestColHalfW = rigViewport
    ? Math.min(0.13 * charW, Math.max(18, rigViewport.joints.torsoRadiusPx * 0.85 * (alignment.scale || 1)))
    : 0.13 * charW;
  const chestStartY = Math.max(0, Math.round(chinY + 0.02 * charHeight));
  for (let y = chestStartY; y < guideH; y += 1) {
    const row = y * guideW;
    const cx0 = Math.max(0, Math.floor(torsoCenterX - chestColHalfW));
    const cx1 = Math.min(guideW - 1, Math.ceil(torsoCenterX + chestColHalfW));
    for (let x = cx0; x <= cx1; x += 1) protectedMask[row + x] = 1;
  }

  if (rigViewport) {
    const j = rigViewport.joints;
    const rad = Math.max(12, j.limbRadiusPx * 0.85 * (alignment.scale || 1));
    const handRad = Math.max(10, j.limbRadiusPx * 0.7 * (alignment.scale || 1));
    const armSegments: Array<[[number, number], [number, number]]> = [
      [alignment.toPose(...j.lShoulder), alignment.toPose(...j.lElbow)],
      [alignment.toPose(...j.lElbow), alignment.toPose(...j.lWrist)],
      [alignment.toPose(...j.lWrist), alignment.toPose(...j.lHandTip)],
      [alignment.toPose(...j.rShoulder), alignment.toPose(...j.rElbow)],
      [alignment.toPose(...j.rElbow), alignment.toPose(...j.rWrist)],
      [alignment.toPose(...j.rWrist), alignment.toPose(...j.rHandTip)],
    ];
    for (const [a, b] of armSegments) markCapsule(armCapsuleMask, guideW, guideH, a, b, rad);
    for (const [a, b] of [
      [alignment.toPose(...j.lWrist), alignment.toPose(...j.lHandTip)],
      [alignment.toPose(...j.rWrist), alignment.toPose(...j.rHandTip)],
    ] as Array<[[number, number], [number, number]]>) {
      markCapsule(protectedMask, guideW, guideH, a, b, handRad);
    }
  }

  const protectedSlots = new Set<number>();
  for (const map of maps) {
    const role = rigProfile.partRoles[map.regionName]?.anatomyRole;
    if (role && PROTECTED_EXTREMITY_ROLES.has(role)) protectedSlots.add(map.slot + 1);
  }
  if (protectedSlots.size > 0) {
    for (let at = 0; at < solid.bits.length; at += 1) {
      if (!solid.bits[at] || !protectedSlots.has(frame.slotAt[at])) continue;
      const gx = at % guideW, gy = (at - gx) / guideW;
      const [px0, py0] = alignment.toPose(gx + 0.5, gy + 0.5);
      const px = Math.floor(px0), py = Math.floor(py0);
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = px + ox, ny = py + oy;
          if (nx >= 0 && ny >= 0 && nx < guideW && ny < guideH) protectedMask[ny * guideW + nx] = 1;
        }
      }
    }
  }

  const maxHairY = Math.min(guideH - 1, chinY + Math.round(0.48 * charHeight));
  const minSeedY = Math.max(0, chinY - 12);
  const toGuide = invertAlignment(alignment);
  const hairBits = new Uint8Array(guideW * guideH);
  const queue: number[] = [];

  const canJoinHair = (at: number): boolean => {
    if (drawn.bits[at] !== 1 || headMaskPose[at] || protectedMask[at]) return false;
    const x = at % guideW, y = (at - x) / guideW;
    if (y > maxHairY || y < minSeedY) return false;
    const dHair = minCentroidDist(clean.rgba, at, hairColors);
    if (dHair > 44) return false;
    const dTorso = minCentroidDist(clean.rgba, at, torsoColors);
    const [gx, gy] = toGuide(x + 0.5, y + 0.5);
    const ix = Math.floor(gx), iy = Math.floor(gy);
    const inSolid = ix >= 0 && iy >= 0 && ix < guideW && iy < guideH && solid.bits[iy * guideW + ix] === 1;
    if (!inSolid) return torsoColors.length === 0 || dHair <= dTorso + 8;
    if (armCapsuleMask[at]) return false;
    return dHair <= 36 && dHair + 12 < dTorso;
  };

  for (let y = minSeedY; y <= Math.min(guideH - 1, headMaxY + 2); y += 1) {
    const row = y * guideW;
    for (let x = 0; x < guideW; x += 1) {
      const at = row + x;
      if (hairBits[at] || !canJoinHair(at)) continue;
      let touchesHead = false;
      for (const next of [x ? at - 1 : -1, x + 1 < guideW ? at + 1 : -1, y ? at - guideW : -1, y + 1 < guideH ? at + guideW : -1]) {
        if (next >= 0 && headMaskPose[next]) {
          touchesHead = true;
          break;
        }
      }
      if (touchesHead) {
        hairBits[at] = 1;
        queue.push(at);
      }
    }
  }

  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % guideW, y = (at - x) / guideW;
    for (const next of [x ? at - 1 : -1, x + 1 < guideW ? at + 1 : -1, y ? at - guideW : -1, y + 1 < guideH ? at + guideW : -1]) {
      if (next >= 0 && !hairBits[next] && canJoinHair(next)) {
        hairBits[next] = 1;
        queue.push(next);
      }
    }
  }

  // Second pass: bridge hair islands temporarily split from `headMaskPose` by foreground shoulders/pauldron/sleeves.
  const bridgeMaxY = Math.min(maxHairY, chinY + Math.round(0.38 * charHeight));
  const bMinX = Math.max(0, Math.floor(headMinX - 0.35 * charW));
  const bMaxX = Math.min(guideW - 1, Math.ceil(headMaxX + 0.35 * charW));
  const bMinY = Math.max(0, minSeedY - 40);
  const bMaxY = Math.max(bMinY, bridgeMaxY);
  const cropW = bMaxX - bMinX + 1;
  const cropH = bMaxY - bMinY + 1;
  if (cropW > 0 && cropH > 0) {
    const cropSeedBits = new Uint8Array(cropW * cropH);
    for (let cy = 0; cy < cropH; cy += 1) {
      const gRow = (bMinY + cy) * guideW;
      const cRow = cy * cropW;
      for (let cx = 0; cx < cropW; cx += 1) {
        const gAt = gRow + bMinX + cx;
        if (headMaskPose[gAt] || hairBits[gAt]) cropSeedBits[cRow + cx] = 1;
      }
    }
    const distToSeed = distanceFrom({ width: cropW, height: cropH, bits: cropSeedBits });
    const bridgeQueue: number[] = [];
    const canBridgeHair = (at: number): boolean => {
      if (drawn.bits[at] !== 1 || headMaskPose[at] || hairBits[at] || protectedMask[at]) return false;
      const x = at % guideW, y = (at - x) / guideW;
      if (x < bMinX || x > bMaxX || y < minSeedY || y > bridgeMaxY) return false;
      const dHair = minCentroidDist(clean.rgba, at, hairColors);
      if (dHair > 30) return false;
      const dTorso = minCentroidDist(clean.rgba, at, torsoColors);
      if (torsoColors.length > 0 && !(dHair + 10 < dTorso)) return false;
      const [gx, gy] = toGuide(x + 0.5, y + 0.5);
      const ix = Math.floor(gx), iy = Math.floor(gy);
      if (ix >= 0 && iy >= 0 && ix < guideW && iy < guideH && solid.bits[iy * guideW + ix] === 1) return false;
      return true;
    };
    for (let cy = minSeedY - bMinY; cy < cropH; cy += 1) {
      if (cy < 0) continue;
      const gRow = (bMinY + cy) * guideW;
      const cRow = cy * cropW;
      for (let cx = 0; cx < cropW; cx += 1) {
        const gAt = gRow + bMinX + cx;
        if (distToSeed[cRow + cx] <= 56 && canBridgeHair(gAt)) {
          hairBits[gAt] = 1;
          bridgeQueue.push(gAt);
        }
      }
    }
    for (let head = 0; head < bridgeQueue.length; head += 1) {
      const at = bridgeQueue[head], x = at % guideW, y = (at - x) / guideW;
      for (const next of [x ? at - 1 : -1, x + 1 < guideW ? at + 1 : -1, y ? at - guideW : -1, y + 1 < guideH ? at + guideW : -1]) {
        if (next >= 0 && canBridgeHair(next)) {
          hairBits[next] = 1;
          bridgeQueue.push(next);
        }
      }
    }
  }

  // 1px morphological closing on interior micro-gaps so highlights inside locks don't punch pinholes.
  const closed = hairBits.slice();
  for (let y = minSeedY; y <= maxHairY; y += 1) {
    const row = y * guideW;
    for (let x = 1; x < guideW - 1; x += 1) {
      const at = row + x;
      if (hairBits[at] || drawn.bits[at] !== 1 || headMaskPose[at] || protectedMask[at]) continue;
      const nb = hairBits[at - 1] + hairBits[at + 1] + (y > 0 ? hairBits[at - guideW] : 0) + (y + 1 < guideH ? hairBits[at + guideW] : 0);
      if (nb >= 3) closed[at] = 1;
    }
  }

  const cleanedHair = dropMaskSpecks({ width: guideW, height: guideH, bits: closed }, 24);
  let hairCount = 0;
  let drawnCount = 0;
  for (let at = 0; at < cleanedHair.bits.length; at += 1) {
    if (cleanedHair.bits[at]) hairCount += 1;
    if (drawn.bits[at]) drawnCount += 1;
  }
  if (!hairCount || hairCount > 0.38 * Math.max(1, drawnCount)) return null;
  return cleanedHair.bits;
}

export type DecomposePoseInput = {
  template: StaticTemplate;
  doc: SkelDoc;
  frame: PoseFrame;
  pose: RgbaImage;
  templateOriginals: ReadonlyMap<string, RgbaImage>;
  placements: ReadonlyMap<string, PartPlacement>;
  targetRegions?: ReadonlySet<string>;
  clothChains?: ReadonlyMap<string, ClothChainInfo>;
  gripHandRegions?: ReadonlySet<string>;
  absorbedRegions?: ReadonlySet<string>;
  slotTrims?: readonly SlotTrimRule[];
  poseHeads?: ReadonlyMap<string, RgbaImage>;
  mannequinGuide?: RgbaImage;
  mannequinBoneTargets?: ReadonlyArray<[number, number] | null>;
  rigViewport?: RigViewport;
};

export type DecomposePoseResult = {
  matched: boolean;
  /** Every sheet part decomposed from the approved Pose Image, sized for its slot's placement aspect. */
  decomposedParts: Map<string, RgbaImage>;
};

/**
 * Decomposes an approved Pose Image (`同姿势图`) into per-slot part cutouts matching the template's parts:
 * - Active idle `HEAD` uses the 3-tier Pose-Head extractor (`extractPoseHeadsForRig`).
 * - Active idle garment, cloth-chain, limb, hand, and foot parts slice their visible + outside-grown pixels
 *   from the aligned Pose Image, trim away empty pose background (`drawn === 0`) so narrower outfits/limbs
 *   follow the new skin's silhouette, and smoothly propagate each part's own pose colors across occluded joint
 *   overlap areas so every decomposed part is complete and hole-free without foreground ghosting.
 */
export function decomposePoseToTemplateParts(input: DecomposePoseInput): DecomposePoseResult {
  const { template, doc, frame, templateOriginals, placements } = input;
  const { width: guideW, height: guideH } = frame.guide;
  const origMap = new Map(templateOriginals);
  const framedPose = Math.abs((input.pose.width / input.pose.height) * (guideH / guideW) - 1) <= 0.02
    ? input.pose
    : framePose(input.pose, guideW, guideH);

  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const lined = lineUp({ template, doc, frame, pose: framedPose, originals: origMap });
  const { pose, maps, solid, character, drawn } = lined;
  let { alignment } = lined;
  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (name) => isHead(template, name));
  const { bodyGuide, bodyMinY, guideFootY } = buildBodyGuideInfo(solid, frame, onHead);

  if (input.mannequinBoneTargets?.length) {
    const boneAlign = solveBoneAnchoredAlignment(
      frame,
      rigProfile,
      solid,
      bodyGuide,
      bodyMinY,
      guideFootY,
      drawn,
      input.mannequinBoneTargets,
    );
    if (boneAlign && boneAlign.matched >= 0.38) {
      alignment = boneAlign;
    }
  } else if (input.mannequinGuide && alignment.matched < MIN_MATCH) {
    const mg = input.mannequinGuide.width === guideW && input.mannequinGuide.height === guideH
      ? input.mannequinGuide
      : resizeRgba(input.mannequinGuide, guideW, guideH);
    const bg: [number, number, number] = [mg.rgba[0], mg.rgba[1], mg.rgba[2]];
    const bgTransparent = mg.rgba[3] < 128;
    const mMask = maskOf(guideW, guideH, (at) => (bgTransparent ? mg.rgba[at * 4 + 3] >= 128 : channelDistance(mg.rgba, at * 4, bg) > 14));
    const mAlign = alignPose(mMask, drawn);
    if (mAlign.matched >= 0.48 && mAlign.matched > alignment.matched) {
      alignment = mAlign;
    }
  } else {
    const solidBox = boxOf(solid);
    const poseBox = boxOf(drawn);
    if (solidBox && poseBox) {
      const solidH = Math.max(1, solidBox.maxY - solidBox.minY + 1);
      const poseH = poseBox.maxY - poseBox.minY + 1;
      // Only trigger legacy body-only fallback when the existing `lineUp` alignment left the top of the pose character
      // substantially uncovered (never clobber a landmark/core-aligned `lineUp` result!).
      const mappedTopY = alignment.toPose(0, solidBox.minY)[1];
      const topUncoveredShare = Math.max(0, mappedTopY - poseBox.minY) / poseH;
      if (poseH / solidH > 1.12 && poseBox.minY < solidBox.minY - 0.08 * solidH && topUncoveredShare > 0.18) {
        const neckPoseY = Math.round(poseBox.maxY - (solidBox.maxY - bodyMinY) * (poseH / solidH) * 1.02);
        const drawnBody = maskOf(guideW, guideH, (at) => drawn.bits[at] === 1 && Math.floor(at / guideW) >= neckPoseY);
        const bAlign = alignPose(bodyGuide, drawnBody);
        const cx = (solidBox.minX + solidBox.maxX + 1) / 2;
        const cy = (solidBox.minY + solidBox.maxY + 1) / 2;
        const evalBodyScore = buildBodyIoUScorer(bodyGuide, drawn, guideFootY, cx, cy);
        const baseScore = evalBodyScore(alignment.scale, alignment.dx, alignment.dy, bodyMinY, 1, false);
        const [b0x, b0y] = bAlign.toPose(0, 0);
        const candScore = evalBodyScore(
          bAlign.scale,
          b0x + cx * bAlign.scale - cx,
          b0y + cy * bAlign.scale - cy,
          bodyMinY,
          1,
          false,
        );
        if (bAlign.scale >= 0.90 && candScore > baseScore + 0.01) {
          alignment = {
            ...bAlign,
            matched: computeMatchedCoverage(solid, bodyGuide, drawn, bAlign.toPose),
          };
        }
      }
    }
  }

  const decomposedParts = new Map<string, RgbaImage>();
  if (alignment.matched < 0.38) {
    return { matched: false, decomposedParts };
  }

  const heads = input.poseHeads && input.poseHeads.size > 0
    ? new Map(input.poseHeads)
    : extractPoseHeadsForRig({
        template,
        doc,
        frame,
        pose: framedPose,
        originals: origMap,
        ...(input.mannequinGuide ? { mannequinGuide: input.mannequinGuide } : {}),
      });

  // Project extracted HEAD pixels back into 1024×1024 pose space so hanging hair/ponytails already inside HEAD
  // are never duplicated onto shoulders, upper arms, or torso.
  let headMaskPose: Uint8Array | null = null;
  for (const map of maps) {
    if (!isHead(template, map.regionName)) continue;
    const headPic = heads.get(map.regionName);
    const headOrig = origMap.get(map.regionName);
    if (!headPic || !headOrig) continue;
    const hp = headPlacement(headOrig);
    const scaleX = headPic.width / Math.max(1, hp.width);
    const scaleY = headPic.height / Math.max(1, hp.height);
    headMaskPose ??= new Uint8Array(guideW * guideH);
    for (let py = 0; py < headPic.height; py += 1) {
      for (let px = 0; px < headPic.width; px += 1) {
        if (headPic.rgba[(py * headPic.width + px) * 4 + 3] < 128) continue;
        const u = (px + 0.5) / scaleX + hp.offsetX;
        const v = (py + 0.5) / scaleY + hp.offsetY;
        const [gx, gy] = map.toGuide(u, v);
        const [ox, oy] = alignment.toPose(gx, gy).map(Math.floor);
        if (ox >= 0 && oy >= 0 && ox < guideW && oy < guideH) {
          headMaskPose[oy * guideW + ox] = 1;
        }
      }
    }
  }

  let rigViewport = input.rigViewport;
  if (!rigViewport) {
    try {
      const pixiW2I: [number, number, number, number, number, number] | undefined = frame.worldToImage
        ? [frame.worldToImage[0], 0, 0, Math.abs(frame.worldToImage[3] || frame.worldToImage[0]), frame.worldToImage[4], frame.worldToImage[5]]
        : undefined;
      rigViewport = computeRigViewport(template, doc, rigProfile, guideW, 48, pixiW2I);
    } catch {
      rigViewport = undefined;
    }
  }

  const clean = cleanColours(pose, drawn, 2);
  const charBox = boxOf(character);
  const charHeight = charBox ? Math.max(1, charBox.maxY - charBox.minY + 1) : 512;
  const longHairMask = detectBelowChinLongHairMask({
    rigProfile,
    rigViewport,
    frame,
    clean,
    drawn,
    solid,
    maps,
    alignment,
    headMaskPose,
    guideW,
    guideH,
    charBox,
  });

  const classifiedParts = classifyParts(template);
  const backHairRegions = new Set<string>();
  for (const p of classifiedParts) {
    if (p.lane !== 'character') continue;
    const role = rigProfile.partRoles[p.regionName]?.anatomyRole;
    const label = rigProfile.partRoles[p.regionName]?.label ?? '';
    if (role === 'back_hair' || /houfa|fahou|back hair/iu.test(label)) {
      backHairRegions.add(p.regionName);
    }
  }
  const hasActiveBackHairSlot = maps.some((m) => backHairRegions.has(m.regionName));
  const hasSeparateArms = maps.some((m) => ARM_OR_SLEEVE_ROLES.has(rigProfile.partRoles[m.regionName]?.anatomyRole ?? ''));

  const anyOutside = maskOf(guideW, guideH, (at) => {
    if (solid.bits[at]) return false;
    const [px, py] = alignment.toPose((at % guideW) + 0.5, Math.floor(at / guideW) + 0.5).map(Math.floor);
    if (px < 0 || py < 0 || px >= guideW || py >= guideH || drawn.bits[py * guideW + px] !== 1) return false;
    if (headMaskPose && headMaskPose[py * guideW + px] === 1) return false;
    if (longHairMask && longHairMask[py * guideW + px] === 1) return false;
    return true;
  });
  const outside = limitFreeOutside(
    dropMaskSpecks(anyOutside, MIN_OUTSIDE_SPECK_PX),
    solid,
    Math.max(12, Math.round(FREE_OUTSIDE_REACH_SHARE * charHeight)),
  );

  const gripSet = input.gripHandRegions ?? new Set<string>();
  const absorbedSet = input.absorbedRegions ?? new Set<string>();
  const trimByRegion = new Map((input.slotTrims ?? []).map((rule) => [rule.regionName, rule]));
  const protectedCoreBoneSet = new Set<number>(
    Object.values(rigProfile.coreBones).filter((idx): idx is number => typeof idx === 'number' && idx >= 0),
  );
  const hasSkirtSlots = maps.some((m) => rigProfile.partRoles[m.regionName]?.anatomyRole === 'skirt');
  const skippedOutsideSlots = new Set(
    maps
      .filter((map) => {
        const role = rigProfile.partRoles[map.regionName]?.anatomyRole;
        return (
          isHead(template, map.regionName)
          || (isOrnament(template, map.regionName) && !absorbedSet.has(map.regionName))
          || gripSet.has(map.regionName)
          || (hasSeparateArms && role === 'torso' && !absorbedSet.has(map.regionName))
          || (hasSkirtSlots && (role === 'l_shin' || role === 'r_shin' || role === 'l_thigh' || role === 'r_thigh') && !absorbedSet.has(map.regionName))
        );
      })
      .map((map) => map.slot + 1),
  );
  const owner = input.clothChains && input.clothChains.size > 0 && charBox
    ? shareOutWithClothPriority(outside, solid, frame, maps, skippedOutsideSlots, input.clothChains, charBox)
    : shareOut(outside, solid, frame.slotAt, skippedOutsideSlots);

  const bodyDrawnMask = new Uint8Array(guideW * guideH);
  for (let at = 0; at < bodyDrawnMask.length; at += 1) {
    if (drawn.bits[at] === 1 && (!headMaskPose || headMaskPose[at] === 0)) bodyDrawnMask[at] = 1;
  }
  const fallbackBodyPalette = medianPaletteOf(clean, bodyDrawnMask);
  const primaryHeadPalette = heads.size > 0 ? medianPaletteOf([...heads.values()][0]) : fallbackBodyPalette;

  const lanes = new Map(classifiedParts.map((p) => [p.regionName, p.lane]));
  const regions = input.targetRegions ? [...input.targetRegions] : [...origMap.keys()];
  const deferredSwitchRegions: string[] = [];

  for (const regionName of regions) {
    const orig = origMap.get(regionName);
    if (!orig) continue;
    const lane = lanes.get(regionName) ?? 'character';
    const placement = placements.get(regionName)
      ?? (isHead(template, regionName)
        ? headPlacement(orig)
        : { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 });

    if (lane === 'weapon') {
      decomposedParts.set(regionName, layInto(orig, placement));
      continue;
    }

    if (isHead(template, regionName)) {
      const headPic = heads.get(regionName);
      if (headPic) {
        const targetW = placement.width * DECOMPOSE_DETAIL;
        const targetH = placement.height * DECOMPOSE_DETAIL;
        const sized = Math.abs(headPic.width / headPic.height - placement.width / placement.height) <= 0.03
          ? headPic
          : resizeRgba(headPic, targetW, targetH);
        decomposedParts.set(regionName, sized);
      } else {
        decomposedParts.set(regionName, tintPartWithPosePalette(layInto(orig, placement), primaryHeadPalette));
      }
      continue;
    }

    const uses = maps.filter((map) => map.regionName === regionName);
    if (!uses.length) {
      deferredSwitchRegions.push(regionName);
      continue;
    }

    const isGripHand = gripSet.has(regionName);
    const isAnchor = isJointAnchor(template, regionName);
    const isCore = isCoreAnatomy(template, regionName);
    const partRole = rigProfile.partRoles[regionName]?.anatomyRole;
    const isBackHairSlot = backHairRegions.has(regionName);
    const isClothSlot = Boolean(input.clothChains?.has(regionName));
    const isAbsorbed = absorbedSet.has(regionName);
    const isCompactLimbOrCore = isCore || isAnchor || (partRole ? COMPACT_SANITY_ROLES.has(partRole) : false);
    const isExtremityOrShin = PROTECTED_EXTREMITY_ROLES.has(partRole ?? '')
      || partRole === 'l_shin'
      || partRole === 'r_shin';
    const [snapDx, snapDy] = (isAnchor || isExtremityOrShin)
      ? findAnchorPoseSnap(orig, uses, alignment, drawn, isExtremityOrShin ? 36 : 20)
      : [0, 0];

    const w = placement.width * DECOMPOSE_DETAIL;
    const h = placement.height * DECOMPOSE_DETAIL;
    const total = w * h;
    const trimRule = (!isGripHand && !isAnchor) ? trimByRegion.get(regionName) : undefined;
    let trimKeepBounds: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
    if (trimRule) {
      let minGx = Infinity;
      let maxGx = -Infinity;
      let minGy = Infinity;
      let maxGy = -Infinity;
      const primaryUse = uses[0];
      for (let oy = 0; oy < orig.height; oy += 1) {
        for (let ox = 0; ox < orig.width; ox += 1) {
          if (orig.rgba[(oy * orig.width + ox) * 4 + 3] < 64) continue;
          const [gx, gy] = primaryUse.toGuide(ox + 0.5, oy + 0.5);
          if (gx < minGx) minGx = gx;
          if (gx > maxGx) maxGx = gx;
          if (gy < minGy) minGy = gy;
          if (gy > maxGy) maxGy = gy;
        }
      }
      if (maxGx >= minGx && maxGy >= minGy) {
        const slotBoneIdx = doc.slots[primaryUse.slot]?.bone;
        const [w0, w1, w2, w3, w4, w5] = frame.worldToImage;
        const protPts: Array<[number, number]> = [];
        const pushBonePt = (bIdx: number | undefined) => {
          if (typeof bIdx !== 'number' || bIdx < 0 || bIdx >= frame.bones.length) return;
          const b = frame.bones[bIdx];
          if (!b || !Number.isFinite(b.worldX) || !Number.isFinite(b.worldY)) return;
          protPts.push([w0 * b.worldX + w2 * b.worldY + w4, w1 * b.worldX + w3 * b.worldY + w5]);
        };
        pushBonePt(slotBoneIdx);
        if (typeof slotBoneIdx === 'number' && slotBoneIdx >= 0) {
          doc.bones.forEach((b, bIdx) => {
            if (b.parent === slotBoneIdx && protectedCoreBoneSet.has(bIdx)) {
              pushBonePt(bIdx);
            }
          });
        }
        const jointMargin = 14;
        const minSpan = 28;
        const minProtX = protPts.length ? Math.min(...protPts.map((p) => p[0])) : null;
        const maxProtX = protPts.length ? Math.max(...protPts.map((p) => p[0])) : null;
        const minProtY = protPts.length ? Math.min(...protPts.map((p) => p[1])) : null;
        const maxProtY = protPts.length ? Math.max(...protPts.map((p) => p[1])) : null;
        let cutMinX = minGx - 1;
        let cutMaxX = maxGx + 1;
        let cutMinY = minGy - 1;
        let cutMaxY = maxGy + 1;
        const spanX = maxGx - minGx;
        const spanY = maxGy - minGy;
        for (const edge of trimRule.trimEdges) {
          if (edge === 'bottom') {
            const target = maxGy - trimRule.trimRatio * spanY;
            cutMaxY = Math.max(minGy + minSpan, maxProtY !== null ? Math.max(target, maxProtY + jointMargin) : target);
          } else if (edge === 'top') {
            const target = minGy + trimRule.trimRatio * spanY;
            cutMinY = Math.min(maxGy - minSpan, minProtY !== null ? Math.min(target, minProtY - jointMargin) : target);
          } else if (edge === 'left') {
            const target = minGx + trimRule.trimRatio * spanX;
            cutMinX = Math.min(maxGx - minSpan, minProtX !== null ? Math.min(target, minProtX - jointMargin) : target);
          } else if (edge === 'right') {
            const target = maxGx - trimRule.trimRatio * spanX;
            cutMaxX = Math.max(minGx + minSpan, maxProtX !== null ? Math.max(target, maxProtX + jointMargin) : target);
          }
        }
        trimKeepBounds = { minX: cutMinX, maxX: cutMaxX, minY: cutMinY, maxY: cutMaxY };
      }
    }
    // state: 0 = empty background, 1 = direct visible/grown pose pixel, 2 = occluded inside pose character
    const state = new Uint8Array(total);
    const inOrigBits = new Uint8Array(total);
    const rgb = new Uint8Array(total * 3);
    const fallbackRgb = new Uint8Array(total * 3);
    let origSolidCount = 0;

    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const at = y * w + x;
        const u = (x + 0.5) / DECOMPOSE_DETAIL + placement.offsetX;
        const v = (y + 0.5) / DECOMPOSE_DETAIL + placement.offsetY;
        if (trimKeepBounds) {
          const [tGx, tGy] = uses[0].toGuide(u, v);
          if (tGx < trimKeepBounds.minX || tGx > trimKeepBounds.maxX || tGy < trimKeepBounds.minY || tGy > trimKeepBounds.maxY) {
            continue;
          }
        }
        const ox = Math.floor(u), oy = Math.floor(v);
        const inOrig = ox >= 0 && oy >= 0 && ox < orig.width && oy < orig.height
          && orig.rgba[(oy * orig.width + ox) * 4 + 3] >= 64;
        if (inOrig) {
          inOrigBits[at] = 1;
          origSolidCount += 1;
        }

        let gotDirect = false;
        let gotOccluded = false;
        for (const map of uses) {
          const [gx, gy] = map.toGuide(u, v);
          const ix = Math.floor(gx), iy = Math.floor(gy);
          if (ix < 0 || iy < 0 || ix >= guideW || iy >= guideH) continue;
          const gIdx = iy * guideW + ix;
          const mine = map.slot + 1;
          const [px0, py0] = alignment.toPose(gx, gy);
          const px = Math.floor(px0 + snapDx), py = Math.floor(py0 + snapDy);
          const clampedPx = Math.max(0, Math.min(guideW - 1, px));
          const clampedPy = Math.max(0, Math.min(guideH - 1, py));
          const cIdx = (clampedPy * guideW + clampedPx) * 4;
          if (!gotDirect && !gotOccluded) {
            fallbackRgb.set(clean.rgba.subarray(cIdx, cIdx + 3), at * 3);
          }
          const inPose = px >= 0 && py >= 0 && px < guideW && py < guideH && drawn.bits[py * guideW + px] === 1;
          if (!inPose) continue;
          const exclHead = !onHead.has(map.slot) && headMaskPose !== null && headMaskPose[py * guideW + px] === 1;
          const exclHair = !isBackHairSlot && longHairMask !== null && longHairMask[py * guideW + px] === 1;
          const isFront = inOrig && frame.slotAt[gIdx] === mine;
          const isOwnedOutside = !isGripHand && !solid.bits[gIdx] && owner[gIdx] === mine;
          const isOwnedHair = isBackHairSlot && hasActiveBackHairSlot && longHairMask !== null && longHairMask[py * guideW + px] === 1 && (!solid.bits[gIdx] || frame.slotAt[gIdx] === mine);
          if (!exclHead && !exclHair && (isFront || isOwnedOutside || isOwnedHair)) {
            const pIdx = (py * guideW + px) * 4;
            rgb.set(clean.rgba.subarray(pIdx, pIdx + 3), at * 3);
            gotDirect = true;
            break;
          }
          if (inOrig) {
            gotOccluded = true;
          }
        }
        if (gotDirect) state[at] = 1;
        else if (gotOccluded) state[at] = 2;
      }
    }

    // Drop tiny disconnected outside-growth specks on state === 1 that do not connect near `inOrigBits`.
    if (origSolidCount > 0) {
      const nearOrig = distanceFrom({ width: w, height: h, bits: inOrigBits });
      const seen = new Uint8Array(total);
      for (let start = 0; start < total; start += 1) {
        if (state[start] !== 1 || seen[start]) continue;
        const comp = [start];
        seen[start] = 1;
        let minDist = nearOrig[start];
        for (let head = 0; head < comp.length; head += 1) {
          const at = comp[head], x = at % w, y = (at - x) / w;
          if (nearOrig[at] < minDist) minDist = nearOrig[at];
          for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
            if (next >= 0 && state[next] === 1 && !seen[next]) {
              seen[next] = 1;
              comp.push(next);
            }
          }
        }
        const maxAnchorDist = isAbsorbed
          ? 26 * DECOMPOSE_DETAIL
          : isBackHairSlot
            ? 18 * DECOMPOSE_DETAIL
            : isClothSlot
              ? 14 * DECOMPOSE_DETAIL
              : hasSeparateArms && partRole === 'torso'
                ? 3 * DECOMPOSE_DETAIL
                : 4 * DECOMPOSE_DETAIL;
        if (comp.length < MIN_OUTSIDE_COMP_2X_PX || minDist > maxAnchorDist) {
          for (const at of comp) {
            state[at] = 0;
            rgb.fill(0, at * 3, at * 3 + 3);
          }
        }
      }
    }

    // Coverage & cohesion guard: ensure hands, feet, shins, and core limbs never lose their toes/fingers or shatter into stubs!
    let activeCount = 0;
    for (let at = 0; at < total; at += 1) if (state[at] > 0) activeCount += 1;
    // Extremities (`l_hand`/`r_hand`/`l_foot`/`r_foot`) and shins (`l_shin`/`r_shin`, which frequently include the shoe/boot)
    // must NEVER have their toes or fingertips chopped off by slight stance offsets (`drawn === 0`) when untrimmed.
    if (isExtremityOrShin && !trimKeepBounds && origSolidCount > 0) {
      for (let at = 0; at < total; at += 1) {
        if (inOrigBits[at] && state[at] === 0) state[at] = 2;
      }
      activeCount = 0;
      for (let at = 0; at < total; at += 1) if (state[at] > 0) activeCount += 1;
    }
    const minKeepShare = isGripHand ? 0.65 : (isCore || isAnchor) ? 0.32 : 0.14;
    if (origSolidCount > 0 && activeCount < origSolidCount * minKeepShare) {
      for (let at = 0; at < total; at += 1) {
        if (inOrigBits[at] && state[at] === 0) state[at] = 2;
      }
      activeCount = 0;
      for (let at = 0; at < total; at += 1) if (state[at] > 0) activeCount += 1;
    }

    // Prune tiny detached minor islands (< 8% of active pixels) so every slot silhouette stays clean and cohesive.
    if (activeCount > 0) {
      const seen = new Uint8Array(total);
      const comps: number[][] = [];
      for (let start = 0; start < total; start += 1) {
        if (!state[start] || seen[start]) continue;
        const comp = [start];
        seen[start] = 1;
        for (let head = 0; head < comp.length; head += 1) {
          const at = comp[head], x = at % w, y = (at - x) / w;
          for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
            if (next >= 0 && state[next] > 0 && !seen[next]) {
              seen[next] = 1;
              comp.push(next);
            }
          }
        }
        comps.push(comp);
      }
      if (comps.length > 1) {
        comps.sort((a, b) => b.length - a.length);
        const largest = comps[0].length;
        // Count original connected components so legitimate multi-piece regions (e.g. dual tassels) aren't collapsed,
        // while accidental severed slivers are cleaned up or bridged.
        const origSeen = new Uint8Array(total);
        let origCompCount = 0;
        for (let start = 0; start < total; start += 1) {
          if (!inOrigBits[start] || origSeen[start]) continue;
          origCompCount += 1;
          const q = [start];
          origSeen[start] = 1;
          for (let hIdx = 0; hIdx < q.length; hIdx += 1) {
            const at = q[hIdx], x = at % w, y = (at - x) / w;
            for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
              if (next >= 0 && inOrigBits[next] && !origSeen[next]) {
                origSeen[next] = 1;
                q.push(next);
              }
            }
          }
        }
        if (comps.length > origCompCount && largest / activeCount < 0.78 && (isCore || isAnchor || origCompCount === 1)) {
          // Heal internal bridges inside `inOrigBits` so a belt or shadow doesn't slice a single garment/limb in two.
          for (let at = 0; at < total; at += 1) {
            if (inOrigBits[at] && state[at] === 0) state[at] = 2;
          }
        } else {
          for (let i = Math.max(1, origCompCount); i < comps.length; i += 1) {
            if (comps[i].length < Math.max(24, activeCount * 0.08)) {
              for (const at of comps[i]) {
                state[at] = 0;
                rgb.fill(0, at * 3, at * 3 + 3);
              }
            }
          }
        }
      }
    }

    // Close tiny enclosed interior pinholes (state === 0 not reaching the 2x slot border) so collar/beard seams
    // and matting micro-gaps never leave pinholes inside decomposed parts or pure silhouettes.
    {
      const outsideZero = new Uint8Array(total);
      const zq: number[] = [];
      for (let x = 0; x < w; x += 1) {
        if (!state[x]) { outsideZero[x] = 1; zq.push(x); }
        const bot = (h - 1) * w + x;
        if (!state[bot] && !outsideZero[bot]) { outsideZero[bot] = 1; zq.push(bot); }
      }
      for (let y = 1; y < h - 1; y += 1) {
        const left = y * w, right = left + w - 1;
        if (!state[left] && !outsideZero[left]) { outsideZero[left] = 1; zq.push(left); }
        if (!state[right] && !outsideZero[right]) { outsideZero[right] = 1; zq.push(right); }
      }
      for (let head = 0; head < zq.length; head += 1) {
        const at = zq[head], x = at % w, y = (at - x) / w;
        for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
          if (next >= 0 && !state[next] && !outsideZero[next]) {
            outsideZero[next] = 1;
            zq.push(next);
          }
        }
      }
      const holeSeen = new Uint8Array(total);
      for (let start = 0; start < total; start += 1) {
        if (state[start] || outsideZero[start] || holeSeen[start]) continue;
        const hole = [start];
        holeSeen[start] = 1;
        for (let head = 0; head < hole.length; head += 1) {
          const at = hole[head], x = at % w, y = (at - x) / w;
          for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
            if (next >= 0 && !state[next] && !outsideZero[next] && !holeSeen[next]) {
              holeSeen[next] = 1;
              hole.push(next);
            }
          }
        }
        if (hole.length <= 64) {
          for (const at of hole) state[at] = 2;
        }
      }
    }

    // Per-slot Silhouette Sanity Gate: never ship broken/mangled limbs/torsos or runaway-bloated non-cloth cutouts.
    if (origSolidCount > 0) {
      let directCount = 0;
      let directInsideOrig = 0;
      let totalActive = 0;
      for (let at = 0; at < total; at += 1) {
        const st = state[at];
        if (st > 0) totalActive += 1;
        if (st === 1) {
          directCount += 1;
          if (inOrigBits[at]) directInsideOrig += 1;
        }
      }
      const origCoverage = directInsideOrig / origSolidCount;
      const areaRatio = totalActive / origSolidCount;
      if (!isAbsorbed && isCompactLimbOrCore && origCoverage < 0.22 && directCount < origSolidCount * 0.35) {
        for (let at = 0; at < total; at += 1) {
          if (inOrigBits[at]) {
            if (state[at] !== 1) state[at] = 2;
          } else {
            state[at] = 0;
            rgb.fill(0, at * 3, at * 3 + 3);
          }
        }
      } else if (!isAbsorbed && !isClothSlot && areaRatio > 2.25) {
        const nearOrig = distanceFrom({ width: w, height: h, bits: inOrigBits });
        const maxBloatDist = 6 * DECOMPOSE_DETAIL;
        for (let at = 0; at < total; at += 1) {
          if (inOrigBits[at]) {
            if (!state[at]) state[at] = 2;
          } else if (nearOrig[at] > maxBloatDist) {
            state[at] = 0;
            rgb.fill(0, at * 3, at * 3 + 3);
          }
        }
      }
    }

    // Fill `state === 2` (occluded joint/body overlap) smoothly from this part's own `state === 1` pose pixels
    // (or from clamped pose colors when 100% occluded in the idle pose).
    const queue: number[] = [];
    const filled = new Uint8Array(total);
    for (let at = 0; at < total; at += 1) {
      if (state[at] === 1) {
        filled[at] = 1;
        queue.push(at);
      }
    }
    if (queue.length > 0) {
      for (let head = 0; head < queue.length; head += 1) {
        const at = queue[head], x = at % w, y = (at - x) / w;
        for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
          if (next >= 0 && state[next] === 2 && !filled[next]) {
            filled[next] = 1;
            rgb.copyWithin(next * 3, at * 3, at * 3 + 3);
            queue.push(next);
          }
        }
      }
      // Any disconnected state===2 island not reached by BFS falls back to nearby pose color.
      for (let at = 0; at < total; at += 1) {
        if (state[at] === 2 && !filled[at]) {
          filled[at] = 1;
          rgb.set(fallbackRgb.subarray(at * 3, at * 3 + 3), at * 3);
        }
      }
      smoothMadeUp(rgb, w, h, (at) => state[at] > 0, (at) => state[at] === 2, 6);
    } else {
      for (let at = 0; at < total; at += 1) {
        if (state[at] === 2) rgb.set(fallbackRgb.subarray(at * 3, at * 3 + 3), at * 3);
      }
      smoothMadeUp(rgb, w, h, (at) => state[at] > 0, (at) => state[at] === 2, 4);
    }

    const out = createImage(w, h);
    for (let at = 0; at < total; at += 1) {
      if (!state[at]) continue;
      const to = at * 4;
      out.rgba[to] = rgb[at * 3];
      out.rgba[to + 1] = rgb[at * 3 + 1];
      out.rgba[to + 2] = rgb[at * 3 + 2];
      out.rgba[to + 3] = 255;
    }
    polishCutoutEdges(out);
    softRim(out);
    decomposedParts.set(regionName, out);
  }

  // Handle non-idle switch-frame character attachments (`uses.length === 0`, e.g. turnaround `b_*` / `c_*`).
  for (const regionName of deferredSwitchRegions) {
    const orig = origMap.get(regionName);
    if (!orig) continue;
    const placement = placements.get(regionName) ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 };
    const stem = regionName.replace(/^(?:b|c|back|hou|alt)_|_[bc]$/iu, '');
    const sibling = stem !== regionName ? decomposedParts.get(stem) : undefined;
    const palette = sibling ? medianPaletteOf(sibling) : fallbackBodyPalette;
    decomposedParts.set(regionName, tintPartWithPosePalette(layInto(orig, placement), palette));
  }

  return { matched: true, decomposedParts };
}

/**
 * Sheet 1 (模板原始部件图) & Sheet 2 (姿势图拆解部件图):
 * Renders each slot's RGBA image onto a clean transparent `plan.width × plan.height` canvas at the exact
 * `plan.slots` coordinates so all 3 comparison sheets align 1:1 pixel-for-pixel.
 */
export function renderTransparentPartsSheet(
  plan: SheetPlan,
  parts: ReadonlyMap<string, RgbaImage>,
): RgbaImage {
  const sheet = createImage(plan.width, plan.height);
  for (const slot of plan.slots) {
    const part = parts.get(slot.regionName);
    if (!part) continue;
    const resized = part.width === slot.width && part.height === slot.height
      ? part
      : resizeRgba(part, slot.width, slot.height);
    for (let y = 0; y < slot.height; y += 1) {
      for (let x = 0; x < slot.width; x += 1) {
        const from = (y * slot.width + x) * 4;
        const alpha = resized.rgba[from + 3];
        if (!alpha) continue;
        const to = ((slot.y + y) * plan.width + (slot.x + x)) * 4;
        sheet.rgba.set(resized.rgba.subarray(from, from + 4), to);
      }
    }
  }
  return sheet;
}

/**
 * Sheet 3 (即将发送给AI生图的纯轮廓部件图):
 * Converts EVERY slot's pose-decomposed part (`sourceParts`, falling back to `fallbackParts` if a slot is missing)
 * into a 100% uniform pure solid-color silhouette (`轮廓纯色`) on `plan.backgroundColor`, and annotates every
 * silhouette strictly above its slot with its body-part label (`slot.label`).
 */
export function renderPureSilhouetteSheet(
  plan: SheetPlan,
  sourceParts: ReadonlyMap<string, RgbaImage>,
  options?: {
    fallbackParts?: ReadonlyMap<string, RgbaImage>;
    labels?: ReadonlyMap<string, string>;
    gripGuideParts?: ReadonlyMap<string, RgbaImage>;
  },
): RgbaImage {
  const [br, bg, bb] = parseHexColor(plan.backgroundColor);
  const sheet = createImage(plan.width, plan.height, [br, bg, bb, 255]);
  for (const slot of plan.slots) {
    const gripGuideSrc = options?.gripGuideParts?.get(slot.regionName);
    const src = gripGuideSrc ?? sourceParts.get(slot.regionName) ?? options?.fallbackParts?.get(slot.regionName);
    if (!src) throw new Error(`RESKIN_SHEET_ORIGINAL_MISSING:${slot.regionName}`);
    const resized = src.width === slot.width && src.height === slot.height
      ? src
      : resizeRgba(src, slot.width, slot.height);
    const silhouette = gripGuideSrc
      ? renderGripPoseGuidePart(resized, plan.backgroundColor, false)
      : renderPureSilhouettePart(resized, plan.backgroundColor, false);
    for (let y = 0; y < slot.height; y += 1) {
      for (let x = 0; x < slot.width; x += 1) {
        const from = (y * slot.width + x) * 4;
        const to = ((slot.y + y) * plan.width + (slot.x + x)) * 4;
        sheet.rgba.set(silhouette.rgba.subarray(from, from + 4), to);
      }
    }
    const label = slot.label ?? options?.labels?.get(slot.regionName);
    if (label && plan.labelBand) {
      drawSlotLabel(sheet, slot, label, plan.backgroundColor, plan.labelBand);
    }
  }
  return sheet;
}

/**
 * Patches a single edited slot (`regionName`) onto an existing Step 3 pose-decomposed sheet (Panel ②)
 * and pure-silhouette sheet (Panel ③) without touching any sibling slots or the label band above the slot.
 */
export function patchSingleSlotOnSheets(
  plan: SheetPlan,
  poseSheet: RgbaImage | null,
  silhouetteSheet: RgbaImage,
  regionName: string,
  slotImage: RgbaImage,
): { poseSheet: RgbaImage; silhouetteSheet: RgbaImage } | null {
  const slot = plan.slots.find((item) => item.regionName === regionName);
  if (!slot) return null;
  const resized = slotImage.width === slot.width && slotImage.height === slot.height
    ? slotImage
    : resizeRgba(slotImage, slot.width, slot.height);
  const nextPose: RgbaImage = poseSheet
    ? { width: poseSheet.width, height: poseSheet.height, rgba: new Uint8Array(poseSheet.rgba) }
    : createImage(plan.width, plan.height);
  const nextSilhouette: RgbaImage = {
    width: silhouetteSheet.width,
    height: silhouetteSheet.height,
    rgba: new Uint8Array(silhouetteSheet.rgba),
  };
  const silhouette = renderPureSilhouettePart(resized, plan.backgroundColor, false);

  for (let y = 0; y < slot.height; y += 1) {
    const dstY = slot.y + y;
    if (dstY < 0) continue;
    for (let x = 0; x < slot.width; x += 1) {
      const dstX = slot.x + x;
      if (dstX < 0) continue;
      const from = (y * slot.width + x) * 4;
      if (dstX < nextPose.width && dstY < nextPose.height) {
        const toPose = (dstY * nextPose.width + dstX) * 4;
        nextPose.rgba.set(resized.rgba.subarray(from, from + 4), toPose);
      }
      if (dstX < nextSilhouette.width && dstY < nextSilhouette.height) {
        const toSil = (dstY * nextSilhouette.width + dstX) * 4;
        nextSilhouette.rgba.set(silhouette.rgba.subarray(from, from + 4), toSil);
      }
    }
  }
  return { poseSheet: nextPose, silhouetteSheet: nextSilhouette };
}
