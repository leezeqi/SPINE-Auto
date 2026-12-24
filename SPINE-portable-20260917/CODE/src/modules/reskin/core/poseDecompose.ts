// Decomposes an approved Pose Image (同姿势图) into 1:1 template part slots for visual verification
// (Sheet 2: 姿势图拆解部件图) and renders the pure solid-color labeled silhouette sheet sent to AI
// (Sheet 3: 纯轮廓部件图), alongside the clean template-original parts comparison sheet (Sheet 1: 模板原始部件图).
// Pure module: no DOM, no bare package imports.

import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { isCoreAnatomy, isHead, isJointAnchor, isOrnament } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { ClothChainInfo } from './clothChains.ts';
import type { PartPlacement, RgbaImage, SheetPlan } from './contracts.ts';
import { distanceFrom, type Mask } from './distance.ts';
import { renderPureSilhouettePart } from './freePart.ts';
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
import { shownRegions, slotsOnHead, type PoseFrame, type PoseMap } from './poseGeometry.ts';
import { resizeRgba } from './resample.ts';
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
  for (let dy = -20; dy <= 20; dy += 4) {
    for (let dx = -20; dx <= 20; dx += 4) {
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
  poseHeads?: ReadonlyMap<string, RgbaImage>;
  mannequinGuide?: RgbaImage;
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

  const lined = lineUp({ template, doc, frame, pose: framedPose, originals: origMap });
  const { pose, maps, solid, character, drawn } = lined;
  let { alignment } = lined;

  if (input.mannequinGuide && alignment.matched < MIN_MATCH) {
    const mg = input.mannequinGuide.width === guideW && input.mannequinGuide.height === guideH
      ? input.mannequinGuide
      : resizeRgba(input.mannequinGuide, guideW, guideH);
    const bg: [number, number, number] = [mg.rgba[0], mg.rgba[1], mg.rgba[2]];
    const mMask = maskOf(guideW, guideH, (at) => channelDistance(mg.rgba, at * 4, bg) > 14);
    const mAlign = alignPose(mMask, drawn);
    if (mAlign.matched >= 0.48 && mAlign.matched > alignment.matched) {
      alignment = mAlign;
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

  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (name) => isHead(template, name));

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

  const charBox = boxOf(character);
  const charHeight = charBox ? Math.max(1, charBox.maxY - charBox.minY + 1) : 512;
  const anyOutside = maskOf(guideW, guideH, (at) => {
    if (solid.bits[at]) return false;
    const [px, py] = alignment.toPose((at % guideW) + 0.5, Math.floor(at / guideW) + 0.5).map(Math.floor);
    if (px < 0 || py < 0 || px >= guideW || py >= guideH || drawn.bits[py * guideW + px] !== 1) return false;
    if (headMaskPose && headMaskPose[py * guideW + px] === 1) return false;
    return true;
  });
  const outside = limitFreeOutside(
    dropMaskSpecks(anyOutside, MIN_OUTSIDE_SPECK_PX),
    solid,
    Math.max(12, Math.round(FREE_OUTSIDE_REACH_SHARE * charHeight)),
  );

  const gripSet = input.gripHandRegions ?? new Set<string>();
  const absorbedSet = input.absorbedRegions ?? new Set<string>();
  const skippedOutsideSlots = new Set(
    maps
      .filter((map) => (
        isHead(template, map.regionName)
        || (isOrnament(template, map.regionName) && !absorbedSet.has(map.regionName))
        || gripSet.has(map.regionName)
      ))
      .map((map) => map.slot + 1),
  );
  const owner = input.clothChains && input.clothChains.size > 0 && charBox
    ? shareOutWithClothPriority(outside, solid, frame, maps, skippedOutsideSlots, input.clothChains, charBox)
    : shareOut(outside, solid, frame.slotAt, skippedOutsideSlots);

  const clean = cleanColours(pose, drawn, 2);
  const bodyDrawnMask = new Uint8Array(guideW * guideH);
  for (let at = 0; at < bodyDrawnMask.length; at += 1) {
    if (drawn.bits[at] === 1 && (!headMaskPose || headMaskPose[at] === 0)) bodyDrawnMask[at] = 1;
  }
  const fallbackBodyPalette = medianPaletteOf(clean, bodyDrawnMask);
  const primaryHeadPalette = heads.size > 0 ? medianPaletteOf([...heads.values()][0]) : fallbackBodyPalette;

  const lanes = new Map(classifyParts(template).map((p) => [p.regionName, p.lane]));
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
    const [snapDx, snapDy] = isAnchor ? findAnchorPoseSnap(orig, uses, alignment, drawn) : [0, 0];

    const w = placement.width * DECOMPOSE_DETAIL;
    const h = placement.height * DECOMPOSE_DETAIL;
    const total = w * h;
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
          const isFront = inOrig && frame.slotAt[gIdx] === mine;
          const isOwnedOutside = !isGripHand && !solid.bits[gIdx] && owner[gIdx] === mine;
          if (!exclHead && (isFront || isOwnedOutside)) {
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
        const maxAnchorDist = absorbedSet.has(regionName)
          ? 26 * DECOMPOSE_DETAIL
          : Boolean(input.clothChains?.has(regionName))
            ? 14 * DECOMPOSE_DETAIL
            : 4 * DECOMPOSE_DETAIL;
        if (comp.length < MIN_OUTSIDE_COMP_2X_PX || minDist > maxAnchorDist) {
          for (const at of comp) {
            state[at] = 0;
            rgb.fill(0, at * 3, at * 3 + 3);
          }
        }
      }
    }

    // Coverage & cohesion guard: ensure hands, feet, and core limbs never vanish or shatter into floating crumbs.
    let activeCount = 0;
    for (let at = 0; at < total; at += 1) if (state[at] > 0) activeCount += 1;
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
  },
): RgbaImage {
  const [br, bg, bb] = parseHexColor(plan.backgroundColor);
  const sheet = createImage(plan.width, plan.height, [br, bg, bb, 255]);
  for (const slot of plan.slots) {
    const src = sourceParts.get(slot.regionName) ?? options?.fallbackParts?.get(slot.regionName);
    if (!src) throw new Error(`RESKIN_SHEET_ORIGINAL_MISSING:${slot.regionName}`);
    const resized = src.width === slot.width && src.height === slot.height
      ? src
      : resizeRgba(src, slot.width, slot.height);
    const silhouette = renderPureSilhouettePart(resized, plan.backgroundColor, false);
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
