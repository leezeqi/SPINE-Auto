// Numbered visual contact sheets (`P01..PN`) + VLM response normalizer for `template-rig-calibration`.
// Renders individual part sprites into crisp labeled cells so a VLM can visually cross-check each opaque
// or misnamed slice (`h_138`, `00z_51`, `znv39`, `nan16_1`) against the assembled idle-pose reference image.
// Pure TS module: zero DOM or bare npm dependencies so Node smoke tests can run it directly.

import type {
  StaticTemplate,
  TemplateAnatomyRole,
  TemplateFacing,
  TemplateOriginalPart,
  TemplatePartKind,
  TemplatePartView,
  TemplateRigArchetype,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import type { RgbaImage, SheetSlot } from './contracts.ts';
import { createImage } from './image.ts';
import { PART_KINDS } from './partKinds.ts';
import { resizeRgba } from './resample.ts';
import type { VlmRigCalibrationPatch } from './rigProfiler.ts';
import { drawSlotLabel, sanitizeSlotLabel } from './slotLabels.ts';

export type CalibrationContactPartItem = {
  tag: string;
  sheetIndex: number;
  regionName: string;
  slotName: string;
  boneName: string;
  parentBoneName: string;
  size: string;
  activeInIdle: boolean;
  idlePos: { nx: number; ny: number } | null;
  kind: TemplatePartKind;
  anatomyRole: TemplateAnatomyRole;
  label: string;
};

export type CalibrationContactSheetsResult = {
  sheets: RgbaImage[];
  items: CalibrationContactPartItem[];
};

const SHEET_BG_HEX = '#787c82';
const SHEET_BG_RGBA: [number, number, number, number] = [120, 124, 130, 255];
const CELL_FILL_RGBA: [number, number, number, number] = [132, 136, 142, 255];
const CELL_BORDER_RGBA: [number, number, number, number] = [88, 92, 100, 255];

const VALID_ARCHETYPES = new Set<TemplateRigArchetype>(['humanoid', 'mounted_composite', 'quadruped_creature']);
const VALID_FACINGS = new Set<TemplateFacing>(['right', 'left', 'front']);
const VALID_VIEW_FACINGS = new Set<TemplateFacing | 'back'>(['right', 'left', 'front', 'back']);
const VALID_PART_VIEWS = new Set<TemplatePartView>(['front', 'side_right', 'side_left', 'back', 'local_variant']);
const VALID_KINDS = new Set<TemplatePartKind>(PART_KINDS);
const VALID_ANATOMY_ROLES = new Set<TemplateAnatomyRole>([
  'head',
  'face_swap',
  'front_hair',
  'back_hair',
  'ornament',
  'collar',
  'torso',
  'chest_armor',
  'shoulder_armor',
  'cape',
  'wing',
  'skirt',
  'leg_armor',
  'ribbon',
  'tail',
  'l_upper_arm',
  'l_forearm',
  'l_sleeve',
  'l_hand',
  'r_upper_arm',
  'r_forearm',
  'r_sleeve',
  'r_hand',
  'bracer',
  'l_thigh',
  'l_shin',
  'l_foot',
  'r_thigh',
  'r_shin',
  'r_foot',
  'weapon',
  'mount',
  'shadow_multiply',
  'effect',
  'unused',
]);

function hasNormalLikeBlend(part: TemplateOriginalPart): boolean {
  return part.attachmentUses.some((u) => u.blendMode === null || u.blendMode === 'normal');
}

function fillRectRgba(target: RgbaImage, x0: number, y0: number, w: number, h: number, color: [number, number, number, number]): void {
  const xEnd = Math.min(target.width, x0 + w);
  const yEnd = Math.min(target.height, y0 + h);
  for (let y = Math.max(0, y0); y < yEnd; y += 1) {
    for (let x = Math.max(0, x0); x < xEnd; x += 1) {
      target.rgba.set(color, (y * target.width + x) * 4);
    }
  }
}

function strokeRectRgba(target: RgbaImage, x0: number, y0: number, w: number, h: number, color: [number, number, number, number]): void {
  if (w <= 0 || h <= 0) return;
  const x1 = x0 + w - 1;
  const y1 = y0 + h - 1;
  for (let x = x0; x <= x1; x += 1) {
    if (x >= 0 && x < target.width) {
      if (y0 >= 0 && y0 < target.height) target.rgba.set(color, (y0 * target.width + x) * 4);
      if (y1 >= 0 && y1 < target.height) target.rgba.set(color, (y1 * target.width + x) * 4);
    }
  }
  for (let y = y0; y <= y1; y += 1) {
    if (y >= 0 && y < target.height) {
      if (x0 >= 0 && x0 < target.width) target.rgba.set(color, (y * target.width + x0) * 4);
      if (x1 >= 0 && x1 < target.width) target.rgba.set(color, (y * target.width + x1) * 4);
    }
  }
}

function alphaCompositeOver(target: RgbaImage, src: RgbaImage, dstX: number, dstY: number): void {
  for (let row = 0; row < src.height; row += 1) {
    const ty = dstY + row;
    if (ty < 0 || ty >= target.height) continue;
    for (let col = 0; col < src.width; col += 1) {
      const tx = dstX + col;
      if (tx < 0 || tx >= target.width) continue;
      const sIdx = (row * src.width + col) * 4;
      const sa = src.rgba[sIdx + 3] / 255;
      if (sa <= 0) continue;
      const dIdx = (ty * target.width + tx) * 4;
      if (sa >= 0.999) {
        target.rgba.set(src.rgba.subarray(sIdx, sIdx + 4), dIdx);
        continue;
      }
      const da = target.rgba[dIdx + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        target.rgba[dIdx + c] = Math.round((src.rgba[sIdx + c] * sa + target.rgba[dIdx + c] * da * (1 - sa)) / outA);
      }
      target.rgba[dIdx + 3] = Math.round(outA * 255);
    }
  }
}

export function buildCalibrationContactSheets(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  rigProfile?: TemplateRigProfile;
  pictures: ReadonlyMap<string, RgbaImage>;
  kinds?: Readonly<Record<string, TemplatePartKind>>;
  labels?: Readonly<Record<string, string>>;
  maxSheets?: number;
  cols?: number;
  rows?: number;
  sheetWidth?: number;
  sheetHeight?: number;
}): CalibrationContactSheetsResult {
  const {
    template,
    doc,
    rigProfile,
    pictures,
    kinds,
    labels,
    maxSheets = 4,
    cols = 6,
    rows = 4,
    sheetWidth = 1080,
    sheetHeight = 800,
  } = input;

  const perSheet = Math.max(1, cols * rows);
  const maxItems = Math.max(1, maxSheets * perSheet);
  const runtimeParts = template.runtimeSets[0]?.parts ?? [];

  // Keep referenced non-sequence parts that have normal-like blend and a valid sprite picture.
  // Sort character/weapon candidates ahead of mount/effect so huge mounted rigs always pack character parts first.
  const candidates = runtimeParts
    .filter((part) => {
      if (!part.attachmentUses.length || part.regionName.includes('/')) return false;
      const role = rigProfile?.partRoles?.[part.regionName];
      if (role?.isUnused || role?.multiplyShadow) return false;
      if (!hasNormalLikeBlend(part)) return false;
      const pic = pictures.get(part.regionName);
      return Boolean(pic && pic.width > 0 && pic.height > 0);
    })
    .sort((a, b) => {
      const ka = kinds?.[a.regionName] ?? rigProfile?.partRoles?.[a.regionName]?.kind ?? 'body';
      const kb = kinds?.[b.regionName] ?? rigProfile?.partRoles?.[b.regionName]?.kind ?? 'body';
      const pa = ka === 'mount' || ka === 'effect' ? 1 : 0;
      const pb = kb === 'mount' || kb === 'effect' ? 1 : 0;
      return pa - pb;
    })
    .slice(0, maxItems);

  if (!candidates.length) {
    return { sheets: [], items: [] };
  }

  const pad = 12;
  const gap = 10;
  const labelBand = 24;
  const cellW = Math.max(48, Math.floor((sheetWidth - pad * 2 - gap * (cols - 1)) / cols));
  const cellH = Math.max(64, Math.floor((sheetHeight - pad * 2 - gap * (rows - 1)) / rows));
  const boxH = Math.max(32, cellH - labelBand);

  const sheets: RgbaImage[] = [];
  const items: CalibrationContactPartItem[] = [];

  for (let idx = 0; idx < candidates.length; idx += 1) {
    const sheetIndex = Math.floor(idx / perSheet);
    if (!sheets[sheetIndex]) {
      sheets.push(createImage(sheetWidth, sheetHeight, SHEET_BG_RGBA));
    }
    const sheet = sheets[sheetIndex];
    const localIdx = idx % perSheet;
    const col = localIdx % cols;
    const row = Math.floor(localIdx / cols);
    const cellX = pad + col * (cellW + gap);
    const cellY = pad + row * (cellH + gap);
    const boxX = cellX;
    const boxY = cellY + labelBand;

    fillRectRgba(sheet, boxX, boxY, cellW, boxH, CELL_FILL_RGBA);
    strokeRectRgba(sheet, boxX, boxY, cellW, boxH, CELL_BORDER_RGBA);

    const part = candidates[idx];
    const pic = pictures.get(part.regionName)!;
    const scale = Math.min(2.2, (cellW - 10) / Math.max(1, pic.width), (boxH - 10) / Math.max(1, pic.height));
    const drawW = Math.max(1, Math.min(cellW - 4, Math.round(pic.width * scale)));
    const drawH = Math.max(1, Math.min(boxH - 4, Math.round(pic.height * scale)));
    const resized = resizeRgba(pic, drawW, drawH, false);
    const drawX = boxX + Math.floor((cellW - drawW) / 2);
    const drawY = boxY + Math.floor((boxH - drawH) / 2);
    alphaCompositeOver(sheet, resized, drawX, drawY);

    const tag = `P${String(idx + 1).padStart(2, '0')}`;
    const slotRect: SheetSlot = {
      regionName: part.regionName,
      x: boxX,
      y: boxY,
      width: cellW,
      height: boxH,
    };
    drawSlotLabel(sheet, slotRect, tag, SHEET_BG_HEX, labelBand);

    const primaryUse = part.attachmentUses[0];
    const slotObj = doc.slots[primaryUse?.slotIndex ?? -1];
    const boneIdx = slotObj?.bone ?? -1;
    const boneObj = boneIdx >= 0 ? doc.bones[boneIdx] : undefined;
    const parentObj = boneObj && boneObj.parent >= 0 ? doc.bones[boneObj.parent] : undefined;
    const role = rigProfile?.partRoles?.[part.regionName];
    const kind = kinds?.[part.regionName] ?? role?.kind ?? 'body';
    const anatomyRole = role?.anatomyRole ?? 'torso';
    const explicitLabel = labels?.[part.regionName] ? sanitizeSlotLabel(labels[part.regionName]) : '';
    const label = explicitLabel || role?.label || '';

    items.push({
      tag,
      sheetIndex: sheetIndex + 1,
      regionName: part.regionName,
      slotName: primaryUse?.slotName ?? slotObj?.name ?? '',
      boneName: boneObj?.name ?? '',
      parentBoneName: parentObj?.name ?? '',
      size: `${pic.width}x${pic.height}`,
      activeInIdle: role?.idleHint?.active ?? true,
      idlePos: role?.idleHint ? { nx: role.idleHint.nx, ny: role.idleHint.ny } : null,
      kind,
      anatomyRole,
      label,
    });
  }

  return { sheets, items };
}

function resolveRegionKey(
  rawKey: string,
  byTag: ReadonlyMap<string, string>,
  byLowerRegion: ReadonlyMap<string, string>,
): string | null {
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  const direct = byLowerRegion.get(trimmed.toLowerCase());
  if (direct) return direct;
  const upper = trimmed.toUpperCase();
  const tagHit = byTag.get(upper);
  if (tagHit) return tagHit;
  // Normalize `P1` -> `P01`, or combined `"P07: h_138"` / `"h_138 (P07)"`.
  const tagMatch = /(?:^|[\s([:])P0*(\d{1,3})(?:$|[\s)\]:-])/iu.exec(trimmed);
  if (tagMatch) {
    const canonicalTag = `P${tagMatch[1].padStart(2, '0')}`;
    const mapped = byTag.get(canonicalTag);
    if (mapped) return mapped;
  }
  for (const token of trimmed.split(/[\s:()[\],]+/u)) {
    if (!token) continue;
    const hit = byLowerRegion.get(token.toLowerCase());
    if (hit) return hit;
  }
  return null;
}

/**
 * Sanitizes and maps a raw VLM `template-rig-calibration` JSON object back onto canonical `regionName` keys,
 * accepting either `regionName` (`"h_138"`), contact-sheet `tag` (`"P17"`), or `"P17: h_138"` keys.
 */
export function normalizeVlmCalibrationPatch(
  rawPatch: unknown,
  items: readonly Pick<CalibrationContactPartItem, 'tag' | 'regionName'>[] = [],
  validRegionNames?: Iterable<string>,
  viewGroupTags: readonly { tag: string; viewGroupId: string }[] = [],
): VlmRigCalibrationPatch {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) return {};
  const obj = rawPatch as Record<string, unknown>;

  const byTag = new Map<string, string>();
  const byLowerRegion = new Map<string, string>();
  for (const item of items) {
    byTag.set(item.tag.trim().toUpperCase(), item.regionName);
    byLowerRegion.set(item.regionName.toLowerCase(), item.regionName);
  }
  if (validRegionNames) {
    for (const regionName of validRegionNames) {
      byLowerRegion.set(regionName.toLowerCase(), regionName);
    }
  }
  // If neither items nor validRegionNames were supplied, allow pass-through keys so direct unit calls still work.
  const hasLookup = byLowerRegion.size > 0 || byTag.size > 0;
  const resolve = (key: string): string | null => (
    hasLookup ? resolveRegionKey(key, byTag, byLowerRegion) : key.trim() || null
  );

  const out: VlmRigCalibrationPatch = {};
  if (typeof obj.archetype === 'string' && VALID_ARCHETYPES.has(obj.archetype as TemplateRigArchetype)) {
    out.archetype = obj.archetype as TemplateRigArchetype;
  }
  if (typeof obj.facing === 'string' && VALID_FACINGS.has(obj.facing as TemplateFacing)) {
    out.facing = obj.facing as TemplateFacing;
  }

  if (obj.partRoles && typeof obj.partRoles === 'object' && !Array.isArray(obj.partRoles)) {
    const partRoles: NonNullable<VlmRigCalibrationPatch['partRoles']> = {};
    for (const [rawKey, rawVal] of Object.entries(obj.partRoles as Record<string, unknown>)) {
      if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
      const regionName = resolve(rawKey);
      if (!regionName) continue;
      const entry = rawVal as Record<string, unknown>;
      const next: {
        kind?: TemplatePartKind;
        anatomyRole?: TemplateAnatomyRole;
        label?: string;
        view?: TemplatePartView;
        viewGroupId?: string;
        structureFamily?: string;
      } = {};
      if (typeof entry.kind === 'string' && VALID_KINDS.has(entry.kind as TemplatePartKind)) {
        next.kind = entry.kind as TemplatePartKind;
      }
      if (typeof entry.anatomyRole === 'string' && VALID_ANATOMY_ROLES.has(entry.anatomyRole as TemplateAnatomyRole)) {
        next.anatomyRole = entry.anatomyRole as TemplateAnatomyRole;
      }
      if (typeof entry.label === 'string') {
        const cleaned = sanitizeSlotLabel(entry.label);
        // Reject accidental contact-sheet tag echoes (`P01`..`P999`) or raw opaque prefix echoes (`00Z 10`).
        if (cleaned && !/^P\d{1,3}$/u.test(cleaned) && !/^(?:00[A-Z]?|11Z|ZNV|NAN)\s*\d+/u.test(cleaned)) {
          next.label = cleaned;
        }
      }
      if (typeof entry.view === 'string' && VALID_PART_VIEWS.has(entry.view as TemplatePartView)) {
        next.view = entry.view as TemplatePartView;
      }
      if (typeof entry.viewGroupId === 'string' && entry.viewGroupId.trim()) {
        const rawVg = entry.viewGroupId.trim();
        const tagMatch = viewGroupTags.find((vt) => vt.tag.toUpperCase() === rawVg.toUpperCase() || vt.viewGroupId === rawVg);
        next.viewGroupId = tagMatch ? tagMatch.viewGroupId : rawVg.slice(0, 32);
      }
      if (typeof entry.structureFamily === 'string' && entry.structureFamily.trim()) {
        next.structureFamily = entry.structureFamily.trim().slice(0, 48);
      }
      if (next.kind || next.anatomyRole || next.label || next.view || next.viewGroupId || next.structureFamily) {
        partRoles[regionName] = { ...partRoles[regionName], ...next };
      }
    }
    if (Object.keys(partRoles).length > 0) {
      out.partRoles = partRoles;
    }
  }

  if (Array.isArray(obj.viewGroups)) {
    const vgMap = new Map<string, string>();
    for (const vt of viewGroupTags) {
      vgMap.set(vt.tag.toUpperCase(), vt.viewGroupId);
      vgMap.set(vt.viewGroupId.toUpperCase(), vt.viewGroupId);
    }
    const normalizedVgs: NonNullable<VlmRigCalibrationPatch['viewGroups']> = [];
    for (const rawVg of obj.viewGroups) {
      if (!rawVg || typeof rawVg !== 'object' || Array.isArray(rawVg)) continue;
      const vg = rawVg as Record<string, unknown>;
      const rawId = typeof vg.id === 'string' ? vg.id.trim() : (typeof vg.tag === 'string' ? vg.tag.trim() : '');
      if (!rawId) continue;
      const resolvedId = vgMap.get(rawId.toUpperCase()) ?? rawId;
      const view = typeof vg.view === 'string' && VALID_PART_VIEWS.has(vg.view as TemplatePartView)
        ? (vg.view as TemplatePartView)
        : null;
      if (!view) continue;
      const facing = typeof vg.facing === 'string' && VALID_VIEW_FACINGS.has(vg.facing as TemplateFacing | 'back')
        ? (vg.facing as TemplateFacing | 'back')
        : undefined;
      const label = typeof vg.label === 'string' && vg.label.trim() ? vg.label.trim().slice(0, 24) : undefined;
      const role = vg.role === 'primary' || vg.role === 'secondary_view' || vg.role === 'local_variant' ? vg.role : undefined;
      const dropAsCompanion = vg.dropAsCompanion === true ? true : undefined;
      normalizedVgs.push({
        id: resolvedId,
        view,
        ...(facing ? { facing } : {}),
        ...(label ? { label } : {}),
        ...(role ? { role } : {}),
        ...(dropAsCompanion ? { dropAsCompanion } : {}),
      });
    }
    if (normalizedVgs.length) out.viewGroups = normalizedVgs;
  }

  if (Array.isArray(obj.weaponRegions)) {
    const resolved = [...new Set(
      obj.weaponRegions
        .filter((v): v is string => typeof v === 'string')
        .map(resolve)
        .filter((v): v is string => Boolean(v)),
    )];
    if (resolved.length) out.weaponRegions = resolved;
  }

  if (Array.isArray(obj.disabledSoftChainRegions)) {
    const resolved = [...new Set(
      obj.disabledSoftChainRegions
        .filter((v): v is string => typeof v === 'string')
        .map(resolve)
        .filter((v): v is string => Boolean(v)),
    )];
    if (resolved.length) out.disabledSoftChainRegions = resolved;
  }

  return out;
}
