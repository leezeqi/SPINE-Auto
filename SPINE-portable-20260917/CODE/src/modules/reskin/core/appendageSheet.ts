// Step 3A of the Cross-Structure Closed-Loop Pipeline:
// Continuous Soft Appendages & Weapon Sheet (`reskin-appendages`) on Neutral Studio Gray (`#808080`).
// Generates 100% UNBROKEN root-to-tip continuous PNGs for:
//   - `ext_back_hair` (`BACK HAIR`, mounted to `neck` / `head` behind torso)
//   - `ext_cape` (`CAPE`, mounted to `chest` behind torso & in front of mount)
//   - `ext_ribbon_L` / `ext_ribbon_R` (`L RIBBON` / `R RIBBON`, mounted to `pelvis`)
//   - `ext_weapon` (`WEAPON`, aligned to `TemplateRigProfile.anchors.weaponGroups[0]`)
// Completely isolates flowing appendages out of torso/limb slicing so ribbons & long hair NEVER scatter!
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type { TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import type { RgbaImage, SheetPlan, SheetSlot } from './contracts.ts';
import { drawFitted } from './designSheet.ts';
import { createImage, parseHexColor } from './image.ts';
import type { CrossStructureInventory, RigViewport } from './mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX, type NeuralMatteResult } from './neuralMatting.ts';
import { drawSlotLabel, LABEL_BAND_PX } from './slotLabels.ts';

export const APPENDAGES_SHEET_SIZE = { width: 1536, height: 1024 } as const;

export type ContinuousAppendageKind = 'back_hair' | 'cape' | 'ribbon' | 'weapon';

export type AppendageChamberSpec = {
  id: string;
  kind: ContinuousAppendageKind;
  side: 'left' | 'right' | 'center';
  label: string;
  slot: SheetSlot;
  /** Parent anatomical bone category in `TemplateRigProfile.coreBones`. */
  mountRole: 'neck' | 'head' | 'chest' | 'pelvis' | 'weapon';
  /** Desired attachment anchor in Spine world coordinates at `t_ref`. */
  anchorWorld: [number, number];
  /** Desired distal tip in Spine world coordinates at `t_ref`. */
  tipWorld: [number, number];
  /** Normalized anchor point `[u, v]` (`0..1`) inside `slot` where the root dome / weapon grip ring is drawn. */
  guideAnchorUv: [number, number];
  /** Normalized distal tip point `[u, v]` (`0..1`) inside `slot`. */
  guideTipUv: [number, number];
};

export type AppendageSheetPlan = {
  sheetPlan: SheetPlan;
  chambers: AppendageChamberSpec[];
};

export type ExtractedAppendagePart = {
  id: string;
  kind: ContinuousAppendageKind;
  side: 'left' | 'right' | 'center';
  mountRole: AppendageChamberSpec['mountRole'];
  image: RgbaImage;
  /** Tight non-transparent pixel bounding box inside `image`. */
  contentBounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number };
  /** Cropped tight straight-alpha PNG ready for `images/*.png` and medial-axis mesh compilation! */
  croppedImage: RgbaImage;
  /** Attachment root in `croppedImage` pixel coordinates. */
  rootPixel: [number, number];
  /** Distal tip in `croppedImage` pixel coordinates. */
  tipPixel: [number, number];
  anchorWorld: [number, number];
  tipWorld: [number, number];
  componentCount: number;
};

/**
 * Plans the 1-request Step 3A Continuous Soft Appendages & Weapon Sheet (`1536x1024`, Neutral Studio Gray).
 * Returns `null` (0 requests!) when `inventory` needs neither external soft appendages nor a new weapon.
 */
export function planAppendageSheet(
  inventory: CrossStructureInventory,
  viewport: RigViewport,
  rigProfile: TemplateRigProfile,
  backgroundHex = STUDIO_MID_GRAY_HEX,
): AppendageSheetPlan | null {
  const items: Array<Omit<AppendageChamberSpec, 'slot'>> = [];
  const j = viewport.joints;

  if (inventory.hasBackHair) {
    const bh = inventory.backHairPoseBounds;
    const anchorPose: [number, number] = [j.neck[0], j.neck[1] - j.headRadiusPx * 0.45];
    const minTipY = j.chest[1] + j.torsoRadiusPx * 0.9;
    const maxTipY = Math.max(minTipY + 24, j.groundY - 8);
    const measuredTipY = bh
      ? Math.max(minTipY, Math.min(maxTipY, bh.maxY))
      : Math.min(maxTipY, j.pelvis[1] + j.torsoRadiusPx * 0.5);
    const tipPose: [number, number] = bh
      ? [(bh.minX + bh.maxX) / 2, measuredTipY]
      : [j.neck[0], measuredTipY];
    const bodySpanY = Math.max(60, j.groundY - anchorPose[1]);
    const hairLengthRatio = Math.max(0.32, Math.min(0.95, (measuredTipY - anchorPose[1]) / bodySpanY));
    const guideTipV = Math.round((0.14 + hairLengthRatio * 0.72) * 100) / 100;
    items.push({
      id: 'ext_back_hair',
      kind: 'back_hair',
      side: 'center',
      label: 'BACK HAIR',
      mountRole: rigProfile.coreBones.neck !== undefined ? 'neck' : 'head',
      anchorWorld: viewport.toWorld(anchorPose[0], anchorPose[1]),
      tipWorld: viewport.toWorld(tipPose[0], tipPose[1]),
      guideAnchorUv: [0.5, 0.14],
      guideTipUv: [0.5, guideTipV],
    });
  }

  if (inventory.hasCape) {
    const cp = inventory.capePoseBounds;
    const anchorPose: [number, number] = [j.chest[0], j.chest[1] - j.torsoRadiusPx * 0.25];
    const maxTipY = Math.max(anchorPose[1] + 40, j.groundY - 4);
    const tipPose: [number, number] = cp
      ? [(cp.minX + cp.maxX) / 2, Math.min(maxTipY, Math.max(cp.maxY, j.lAnkle[1] - j.limbRadiusPx * 0.5))]
      : [j.pelvis[0], Math.min(maxTipY, j.lAnkle[1] - j.limbRadiusPx * 0.5)];
    items.push({
      id: 'ext_cape',
      kind: 'cape',
      side: 'center',
      label: 'CAPE',
      mountRole: 'chest',
      anchorWorld: viewport.toWorld(anchorPose[0], anchorPose[1]),
      tipWorld: viewport.toWorld(tipPose[0], tipPose[1]),
      guideAnchorUv: [0.5, 0.12],
      guideTipUv: [0.5, 0.90],
    });
  }

  for (const rib of inventory.ribbons.slice(0, 2)) {
    items.push({
      id: rib.id,
      kind: 'ribbon',
      side: rib.side,
      label: rib.side === 'left' ? 'L RIBBON' : 'R RIBBON',
      mountRole: 'pelvis',
      anchorWorld: rib.anchorWorld,
      tipWorld: rib.tipWorld,
      guideAnchorUv: [rib.side === 'left' ? 0.62 : 0.38, 0.14],
      guideTipUv: [rib.side === 'left' ? 0.34 : 0.66, 0.88],
    });
  }

  const weaponGroups = rigProfile.anchors.weaponGroups ?? [];
  if (inventory.needsNewWeapon && weaponGroups.length > 0) {
    const wg = weaponGroups[0];
    const rad = (wg.axisAngleDeg * Math.PI) / 180;
    const spanW = Math.max(90, (viewport.worldBounds.height || 200) * 0.55);
    const tipW: [number, number] = [
      wg.gripWorld[0] + Math.cos(rad) * spanW * 0.72,
      wg.gripWorld[1] + Math.sin(rad) * spanW * 0.72,
    ];
    items.push({
      id: 'ext_weapon',
      kind: 'weapon',
      side: 'center',
      label: 'WEAPON',
      mountRole: 'weapon',
      anchorWorld: [...wg.gripWorld],
      tipWorld: tipW,
      guideAnchorUv: [0.5, 0.66],
      guideTipUv: [0.5, 0.12],
    });
  }

  if (!items.length) return null;

  // Partition `1536x1024` into `N` clean vertical columns with generous 36px studio-gray gutters!
  const gutter = 36;
  const topY = gutter + LABEL_BAND_PX;
  const colHeight = APPENDAGES_SHEET_SIZE.height - topY - gutter;
  const colWidth = Math.floor((APPENDAGES_SHEET_SIZE.width - gutter * (items.length + 1)) / items.length);

  const chambers: AppendageChamberSpec[] = [];
  const slots: SheetSlot[] = [];

  items.forEach((item, idx) => {
    const slot: SheetSlot = {
      regionName: item.id,
      x: gutter + idx * (colWidth + gutter),
      y: topY,
      width: colWidth,
      height: colHeight,
      label: item.label,
    };
    slots.push(slot);
    chambers.push({ ...item, slot });
  });

  return {
    sheetPlan: {
      sheetIndex: 0,
      width: APPENDAGES_SHEET_SIZE.width,
      height: APPENDAGES_SHEET_SIZE.height,
      scale: 1,
      backgroundColor: backgroundHex,
      slots,
      labelBand: LABEL_BAND_PX,
      detailLossWarning: false,
    },
    chambers,
  };
}

function drawGuideLine(img: RgbaImage, p0: [number, number], p1: [number, number], tone: [number, number, number], radius: number, dashed = false): void {
  const dist = Math.max(1, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
  const steps = Math.ceil(dist);
  for (let s = 0; s <= steps; s += 1) {
    if (dashed && Math.floor(s / 10) % 2 === 1) continue;
    const t = s / steps;
    const cx = Math.round(p0[0] + (p1[0] - p0[0]) * t);
    const cy = Math.round(p0[1] + (p1[1] - p0[1]) * t);
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (dx * dx + dy * dy > radius * radius) continue;
        const px = cx + dx, py = cy + dy;
        if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
        const at = (py * img.width + px) * 4;
        img.rgba[at] = tone[0];
        img.rgba[at + 1] = tone[1];
        img.rgba[at + 2] = tone[2];
        img.rgba[at + 3] = 255;
      }
    }
  }
}

function drawGuideRing(img: RgbaImage, center: [number, number], outerR: number, innerR: number, tone: [number, number, number]): void {
  const rCeil = Math.ceil(outerR);
  for (let dy = -rCeil; dy <= rCeil; dy += 1) {
    for (let dx = -rCeil; dx <= rCeil; dx += 1) {
      const d = Math.hypot(dx, dy);
      if (d < innerR || d > outerR) continue;
      const px = Math.round(center[0] + dx), py = Math.round(center[1] + dy);
      if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
      const at = (py * img.width + px) * 4;
      img.rgba[at] = tone[0];
      img.rgba[at + 1] = tone[1];
      img.rgba[at + 2] = tone[2];
      img.rgba[at + 3] = 255;
    }
  }
}

/**
 * Renders the Step 3A Appendage Sheet Guide on Neutral Studio Gray:
 * Draws uppercase chamber labels (`BACK HAIR`, `CAPE`, `L RIBBON`, `R RIBBON`, `WEAPON`) strictly above each chamber
 * and subtle low-contrast attachment-dome + flow-axis / weapon-grip guides inside each chamber.
 */
export function renderAppendageSheetGuide(plan: AppendageSheetPlan): RgbaImage {
  const bg = parseHexColor(plan.sheetPlan.backgroundColor);
  const canvas = createImage(plan.sheetPlan.width, plan.sheetPlan.height, [...bg, 255]);
  const guideTone: [number, number, number] = [
    Math.max(40, bg[0] - 18),
    Math.max(40, bg[1] - 18),
    Math.max(44, bg[2] - 16),
  ];

  for (const ch of plan.chambers) {
    const { slot } = ch;
    if (slot.label) {
      drawSlotLabel(canvas, slot, slot.label, plan.sheetPlan.backgroundColor);
    }
    const ax = slot.x + slot.width * ch.guideAnchorUv[0];
    const ay = slot.y + slot.height * ch.guideAnchorUv[1];
    const tx = slot.x + slot.width * ch.guideTipUv[0];
    const ty = slot.y + slot.height * ch.guideTipUv[1];

    if (ch.kind === 'weapon') {
      const pommelY = Math.min(slot.y + slot.height - 28, ay + (ay - ty) * 0.36);
      drawGuideLine(canvas, [ax, pommelY], [tx, ty], guideTone, 2, false);
      drawGuideRing(canvas, [ax, ay], 18, 13, guideTone);
    } else {
      // Soft faint flow envelope + root attachment dome so AI draws ONE unbroken root-to-tip piece!
      const halfW = ch.kind === 'cape' ? slot.width * 0.28 : ch.kind === 'back_hair' ? slot.width * 0.22 : slot.width * 0.13;
      drawGuideRing(canvas, [ax, ay], Math.min(42, halfW * 0.7), Math.max(8, Math.min(36, halfW * 0.7) - 4), guideTone);
      drawGuideLine(canvas, [ax, ay], [tx, ty], guideTone, 2, true);
    }
  }
  return canvas;
}

/** Deterministic offline stand-in for Step 3A (`reskin-appendages`) producing 100% unbroken continuous pieces on Neutral Studio Gray. */
export function fakeAppendageSheetResult(
  plan: AppendageSheetPlan,
  characterRef: RgbaImage,
  weaponRef: RgbaImage | null = null,
): RgbaImage {
  const bg = parseHexColor(plan.sheetPlan.backgroundColor);
  const out = createImage(plan.sheetPlan.width, plan.sheetPlan.height, [...bg, 255]);

  let rSum = 0, gSum = 0, bSum = 0, count = 0;
  for (let i = 0; i < characterRef.rgba.length; i += 16) {
    if (characterRef.rgba[i + 3] >= 128) {
      rSum += characterRef.rgba[i];
      gSum += characterRef.rgba[i + 1];
      bSum += characterRef.rgba[i + 2];
      count += 1;
    }
  }
  const clothRgb: [number, number, number] = count
    ? [Math.min(235, Math.round(rSum / count) + 25), Math.min(235, Math.round(gSum / count) + 15), Math.min(240, Math.round(bSum / count) + 35)]
    : [195, 68, 96];

  for (const ch of plan.chambers) {
    const { slot } = ch;
    const ax = slot.x + slot.width * ch.guideAnchorUv[0];
    const ay = slot.y + slot.height * ch.guideAnchorUv[1];
    const tx = slot.x + slot.width * ch.guideTipUv[0];
    const ty = slot.y + slot.height * ch.guideTipUv[1];

    if (ch.kind === 'weapon' && weaponRef) {
      drawFitted(out, weaponRef, {
        x: slot.x + 24,
        y: slot.y + 24,
        width: slot.width - 48,
        height: slot.height - 48,
      });
      continue;
    }

    const rgb: [number, number, number] = ch.kind === 'back_hair'
      ? [34, 28, 48]
      : ch.kind === 'weapon'
        ? [210, 176, 84]
        : clothRgb;
    const baseHalfW = ch.kind === 'cape' ? Math.min(110, slot.width * 0.28)
      : ch.kind === 'back_hair' ? Math.min(82, slot.width * 0.22)
        : ch.kind === 'weapon' ? 18
          : Math.min(42, slot.width * 0.14);

    const steps = Math.max(24, Math.ceil(Math.hypot(tx - ax, ty - ay)));
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const wave = ch.kind === 'ribbon' ? Math.sin(t * Math.PI * 1.6) * 18 : ch.kind === 'back_hair' ? Math.sin(t * Math.PI) * 8 : 0;
      const cx = ax + (tx - ax) * t + wave;
      const cy = ay + (ty - ay) * t;
      const r = ch.kind === 'cape'
        ? baseHalfW * (0.55 + 0.6 * t)
        : ch.kind === 'back_hair'
          ? baseHalfW * (0.85 + 0.2 * Math.sin(t * Math.PI) - 0.35 * t * t)
          : ch.kind === 'weapon'
            ? (t > 0.72 ? baseHalfW * (1.5 - (t - 0.72) * 3.5) : baseHalfW * 0.52)
            : baseHalfW * (0.75 + 0.35 * Math.sin(t * Math.PI));
      const rInt = Math.max(4, Math.round(r));
      for (let dy = -rInt; dy <= rInt; dy += 1) {
        for (let dx = -rInt; dx <= rInt; dx += 1) {
          const d = Math.hypot(dx, dy);
          if (d > rInt) continue;
          const px = Math.round(cx + dx), py = Math.round(cy + dy);
          if (px < slot.x + 4 || py < slot.y + 4 || px >= slot.x + slot.width - 4 || py >= slot.y + slot.height - 4) continue;
          const at = (py * out.width + px) * 4;
          const rim = d >= rInt - 2;
          out.rgba[at] = rim ? 22 : rgb[0];
          out.rgba[at + 1] = rim ? 18 : rgb[1];
          out.rgba[at + 2] = rim ? 28 : rgb[2];
          out.rgba[at + 3] = 255;
        }
      }
    }
  }
  return out;
}

/** Keeps ONLY the primary largest connected foreground component so stray detached droplets never scatter an appendage! */
function retainPrimaryConnectedComponent(img: RgbaImage): { componentCount: number } {
  const { width, height, rgba } = img;
  const total = width * height;
  const labels = new Int32Array(total).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];

  for (let start = 0; start < total; start += 1) {
    if (labels[start] !== -1 || rgba[start * 4 + 3] < 48) continue;
    const id = sizes.length;
    let size = 0;
    labels[start] = id;
    stack.push(start);
    while (stack.length) {
      const cur = stack.pop()!;
      size += 1;
      const x = cur % width;
      const y = (cur - x) / width;
      for (let oy = -1; oy <= 1; oy += 1) {
        const ny = y + oy;
        if (ny < 0 || ny >= height) continue;
        for (let ox = -1; ox <= 1; ox += 1) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          if (nx < 0 || nx >= width) continue;
          const nb = ny * width + nx;
          if (labels[nb] === -1 && rgba[nb * 4 + 3] >= 48) {
            labels[nb] = id;
            stack.push(nb);
          }
        }
      }
    }
    sizes.push(size);
  }

  if (sizes.length <= 1) return { componentCount: sizes.length };
  let bestId = 0;
  for (let i = 1; i < sizes.length; i += 1) {
    if (sizes[i] > sizes[bestId]) bestId = i;
  }
  for (let i = 0; i < total; i += 1) {
    if (labels[i] !== bestId) {
      // Clear secondary disconnected fragments and their 2px soft fringe
      let nearMain = false;
      const x = i % width;
      const y = (i - x) / width;
      for (let oy = -2; oy <= 2 && !nearMain; oy += 1) {
        for (let ox = -2; ox <= 2; ox += 1) {
          const nx = x + ox, ny = y + oy;
          if (nx >= 0 && ny >= 0 && nx < width && ny < height && labels[ny * width + nx] === bestId) {
            nearMain = true;
            break;
          }
        }
      }
      if (!nearMain) {
        rgba[i * 4] = 0;
        rgba[i * 4 + 1] = 0;
        rgba[i * 4 + 2] = 0;
        rgba[i * 4 + 3] = 0;
      }
    }
  }
  return { componentCount: 1 };
}

/**
 * Extracts and neural-mattes every chamber of the Step 3A Appendage Sheet into 100% unbroken,
 * tightly-cropped Straight-Alpha PNGs with root & tip locators ready for medial-axis rigging!
 */
export async function extractAppendageSheetParts(
  plan: AppendageSheetPlan,
  sheetResult: RgbaImage,
  matteSlotsFn: (sheet: RgbaImage, slots: readonly SheetSlot[], backgroundHex: string) => Promise<ReadonlyMap<string, NeuralMatteResult>>,
): Promise<ExtractedAppendagePart[]> {
  const scaleX = sheetResult.width / plan.sheetPlan.width;
  const scaleY = sheetResult.height / plan.sheetPlan.height;
  const scaledSlots: SheetSlot[] = plan.chambers.map((ch) => {
    const sx = Math.max(0, Math.round(ch.slot.x * scaleX));
    const sy = Math.max(0, Math.round(ch.slot.y * scaleY));
    return {
      regionName: ch.id,
      x: sx,
      y: sy,
      width: Math.min(sheetResult.width - sx, Math.round(ch.slot.width * scaleX)),
      height: Math.min(sheetResult.height - sy, Math.round(ch.slot.height * scaleY)),
    };
  });
  const mattedBySlot = await matteSlotsFn(sheetResult, scaledSlots, plan.sheetPlan.backgroundColor);
  const out: ExtractedAppendagePart[] = [];

  for (let idx = 0; idx < plan.chambers.length; idx += 1) {
    const ch = plan.chambers[idx];
    const scaledSlot = scaledSlots[idx];
    const sw = scaledSlot.width;
    const sh = scaledSlot.height;
    const matted = mattedBySlot.get(ch.id);
    if (!matted) continue;
    const cleaned = matted.image;
    const { componentCount } = retainPrimaryConnectedComponent(cleaned);

    let minX = sw, minY = sh, maxX = -1, maxY = -1;
    for (let y = 0; y < sh; y += 1) {
      for (let x = 0; x < sw; x += 1) {
        if (cleaned.rgba[(y * sw + x) * 4 + 3] >= 16) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || componentCount === 0) continue;

    // Add 4px transparent safety margin around tight crop for clean Spine mesh triangulation & mipmaps!
    const pad = 4;
    const cw = maxX - minX + 1 + pad * 2;
    const chH = maxY - minY + 1 + pad * 2;
    const croppedImage = createImage(cw, chH);
    for (let y = minY; y <= maxY; y += 1) {
      const srcRow = (y * sw + minX) * 4;
      const dstRow = ((y - minY + pad) * cw + pad) * 4;
      croppedImage.rgba.set(cleaned.rgba.subarray(srcRow, srcRow + (maxX - minX + 1) * 4), dstRow);
    }

    // Locate attachment root & distal tip inside `croppedImage` along the guide anchor -> tip direction!
    const dirX = ch.guideTipUv[0] - ch.guideAnchorUv[0];
    const dirY = ch.guideTipUv[1] - ch.guideAnchorUv[1];
    let minProj = Infinity;
    let maxProj = -Infinity;
    const rootPts: Array<[number, number]> = [];
    const tipPts: Array<[number, number]> = [];

    for (let y = 0; y < chH; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        if (croppedImage.rgba[(y * cw + x) * 4 + 3] < 128) continue;
        const proj = x * dirX + y * dirY;
        if (proj < minProj) minProj = proj;
        if (proj > maxProj) maxProj = proj;
      }
    }
    const spanProj = Math.max(1, maxProj - minProj);
    for (let y = 0; y < chH; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        if (croppedImage.rgba[(y * cw + x) * 4 + 3] < 128) continue;
        const proj = x * dirX + y * dirY;
        if (proj <= minProj + spanProj * 0.08) rootPts.push([x, y]);
        if (proj >= maxProj - spanProj * 0.08) tipPts.push([x, y]);
      }
    }

    const avgPt = (pts: Array<[number, number]>, fallback: [number, number]): [number, number] => {
      if (!pts.length) return fallback;
      let xs = 0, ys = 0;
      for (const [px, py] of pts) { xs += px; ys += py; }
      return [xs / pts.length, ys / pts.length];
    };

    const rootPixel: [number, number] = ch.kind === 'weapon'
      ? [
        Math.max(pad, Math.min(cw - pad, sw * ch.guideAnchorUv[0] - minX + pad)),
        Math.max(pad, Math.min(chH - pad, sh * ch.guideAnchorUv[1] - minY + pad)),
      ]
      : avgPt(rootPts, [cw / 2, pad + 4]);
    const tipPixel: [number, number] = avgPt(tipPts, [cw / 2, chH - pad - 4]);

    out.push({
      id: ch.id,
      kind: ch.kind,
      side: ch.side,
      mountRole: ch.mountRole,
      image: cleaned,
      contentBounds: { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 },
      croppedImage,
      rootPixel,
      tipPixel,
      anchorWorld: ch.anchorWorld,
      tipWorld: ch.tipWorld,
      componentCount,
    });
  }

  return out;
}
