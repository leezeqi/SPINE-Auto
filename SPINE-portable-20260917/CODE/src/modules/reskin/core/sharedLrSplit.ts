// Full-lifecycle left-right shared texture (`LRshare`) handler:
// 1. Calibration (`detectSharedLrPairs`): finds atlas regions referenced by both a left-side bone/slot
//    (`z_* / zuo* / *_l / left*`) and a right-side bone/slot (`y_* / you* / *_r / right*`).
// 2. Layout (`expandSharedLrVirtualParts`): creates independent virtual part descriptors
//    (`${regionName}__LR_L`, `${regionName}__LR_R`) with distinct `LEFT ...` / `RIGHT ...` labels when
//    `policy === 'auto_dna'`, or keeps 1 shared slot when `policy === 'force_symmetric_reuse'`.
// 3. Cutout & Export Compilation (`compileSharedLrSkeletonAndAtlas`): clones the atlas region into
//    `${regionName}_L` and `${regionName}_R` via `repackAtlas`, rewrites left-side attachment `path` to
//    `${regionName}_L` and right-side attachment `path` to `${regionName}_R` in a cloned `SkelDoc`
//    (handling `region`, `mesh`, and `linkedmesh` cleanly while keeping 100% of original vertices,
//    weights, and `deform` timelines).
// Pure module: no DOM, no bare npm package imports.

import type { StaticTemplate, TemplateAtlasRegion } from '../../template-index/staticTemplateContracts.ts';
import { internString, refString, writeSkel, type SkelDoc } from '../skel/codec.ts';
import { extractOriginalPart, parseAtlasRegionRotate } from './atlasPage.ts';
import {
  parseAtlasText,
  repackAtlas,
  writeAtlasText,
  type AtlasDoc,
  type AtlasRegionEntry,
} from './atlasWrite.ts';
import { classifyParts } from './classify.ts';
import type { PartPlacement, ReskinLane, RgbaImage } from './contracts.ts';
import { createImage, premultiply, readRect, writeRect } from './image.ts';
import type { PoseBones } from './poseGeometry.ts';
import { resizeRgba } from './resample.ts';
import { labelWithPrefix, sanitizeSlotLabel, slotLabelOf } from './slotLabels.ts';
import { attachmentPath } from './weaponSkeleton.ts';
import { partUses, widenInPlace } from './widenSkeleton.ts';

export const SHARED_LR_LEFT_VIRTUAL_SUFFIX = '__LR_L';
export const SHARED_LR_RIGHT_VIRTUAL_SUFFIX = '__LR_R';
export const SHARED_LR_LEFT_ATLAS_SUFFIX = '_L';
export const SHARED_LR_RIGHT_ATLAS_SUFFIX = '_R';

export type LrSide = 'left' | 'right';
export type SharedLrPolicy = 'auto_dna' | 'force_symmetric_reuse';

export interface SharedLrAttachmentUse {
  skin: number;
  slot: number;
  slotName: string;
  bone: number;
  boneName: string;
  attachmentKey: string;
  attachmentType: 'region' | 'mesh' | 'linkedmesh';
  side: LrSide;
}

export interface SharedLrPair {
  regionName: string;
  leftVirtualRegion: string;
  rightVirtualRegion: string;
  leftAtlasRegion: string;
  rightAtlasRegion: string;
  leftSlots: number[];
  rightSlots: number[];
  leftSlotNames: string[];
  rightSlotNames: string[];
  leftUses: SharedLrAttachmentUse[];
  rightUses: SharedLrAttachmentUse[];
  neutralSlots: number[];
  baseLabel: string;
  leftLabel: string;
  rightLabel: string;
}

/** Structural duck-typed input accepted from `@dna-plan` `SharedLrPair` or minimal callers. */
export interface SharedLrPairInput {
  regionName: string;
  label?: string;
  splitByDefault?: boolean;
  leftSlots?: readonly number[];
  rightSlots?: readonly number[];
  leftSlotIndices?: readonly number[];
  rightSlotIndices?: readonly number[];
  baseLabel?: string;
  leftLabel?: string;
  rightLabel?: string;
  leftVirtualRegion?: string;
  rightVirtualRegion?: string;
  leftAtlasRegion?: string;
  rightAtlasRegion?: string;
}

export interface DetectSharedLrOptions {
  /** Lanes eligible for L/R virtual slot splitting (defaults to `['character']`; weapons use `WeaponGroup` `mirrored`). */
  lanes?: readonly ReskinLane[];
}

const SIDE_STEM_BODY =
  '(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|shuo|zhi|wan|huwan|bi|bijia|gebo|datui|xiaotui|xia0tui|xiaoyui|tui|ku|jiao|xie|jian|jia|pijia|xiu|xiuzi|yixiu|yi|qun|qunbai|xiabai|xiaba|yibai|daba|piaodai|dai|bu|fa|erfa|erhuan|bing|zheng|pifeng|chibang|chi|zhua)';

const EXPLICIT_LEFT_RE = new RegExp(
  `(?:^|[_/\\d-])(?:zuo|zou|left)(?=[_/\\d-]|$)|(?:zuo|zou|left)${SIDE_STEM_BODY}`,
  'iu',
);
const EXPLICIT_RIGHT_RE = new RegExp(
  `(?:^|[_/\\d-])(?:you|right)(?=[_/\\d-]|$)|(?:you|yuoyi|right)${SIDE_STEM_BODY}`,
  'iu',
);
const SHORT_LEFT_RE =
  /(?:^|[_/\d-])l(?=[_/\d-]|$)|(?:^|[_/])z(?:_(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing)|(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing))|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua|chibang|chi)z\d*$/iu;
const SHORT_RIGHT_RE =
  /(?:^|[_/\d-])r(?=[_/\d-]|$)|(?:^|[_/])y(?:_(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing)|(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing))|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua|chibang|chi)y\d*$/iu;

function stripRigPrefix(raw: string): string {
  return raw
    .replace(/^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|b|bk|back|bei|c|alt|s|z_z|z|ce)_+/iu, '')
    .replace(/^xq(?=(?:lian|shenti|shangbi|xiaobi|you|zuo))/iu, '')
    .replace(/_+[abzc]$/iu, '');
}

/** Detects whether `doc` uses `y_*` explicit underscore right-side tokens (disambiguating `z_*` left vs character prefix `z_`). */
function hasPairedUnderscoreLrTokens(doc: SkelDoc): boolean {
  const hasY = (name: string | null | undefined) => Boolean(name && /(?:^|[/])y_[a-z]/iu.test(name));
  return doc.slots.some((s) => hasY(s.name)) || doc.bones.some((b) => hasY(b.name));
}

// Pass-1 explicit (`zuo/you/left/right`) + Pass-2 compact (`z_ / y_ / _l / _r`) side detection from ordered names.
export function detectLrSideFromNames(
  names: readonly (string | null | undefined)[],
  allowLeadingZUnderscore = false,
): LrSide | null {
  for (const name of names) {
    if (!name) continue;
    const base = name.split('/').at(-1) ?? name;
    for (const candidate of [base, stripRigPrefix(base)]) {
      const isL = EXPLICIT_LEFT_RE.test(candidate);
      const isR = EXPLICIT_RIGHT_RE.test(candidate);
      if (isL && !isR) return 'left';
      if (isR && !isL) return 'right';
    }
  }
  for (const name of names) {
    if (!name) continue;
    const base = name.split('/').at(-1) ?? name;
    if (allowLeadingZUnderscore) {
      if (/^z_[a-z]/iu.test(base) && !/^y_[a-z]/iu.test(base)) return 'left';
      if (/^y_[a-z]/iu.test(base) && !/^z_[a-z]/iu.test(base)) return 'right';
    }
    const stripped = stripRigPrefix(base);
    const isL = SHORT_LEFT_RE.test(stripped) || (!/^z_/iu.test(base) && SHORT_LEFT_RE.test(base));
    const isR = SHORT_RIGHT_RE.test(stripped) || SHORT_RIGHT_RE.test(base);
    if (isL && !isR) return 'left';
    if (isR && !isL) return 'right';
  }
  return null;
}

/**
 * Infers `'left' | 'right' | null` for every slot index in `doc`.
 * Combines direct slot/bone-chain naming with subtree-purity propagation so unnamed child/armor slots
 * attached to a single-sided limb bone inherit that limb's side, while central torso/pelvis/root bones
 * (which carry both left and right descendants) remain strictly `null`.
 */
export function inferSlotSideMap(doc: SkelDoc): Map<number, LrSide> {
  const allowZUnderscore = hasPairedUnderscoreLrTokens(doc);
  const directSlotSide = new Map<number, LrSide>();
  const subtreeSides = new Map<number, Set<LrSide>>();

  const recordBoneSubtreeSide = (startBone: number, side: LrSide) => {
    for (let b = startBone, guard = 0; b > 0 && b < doc.bones.length && guard <= doc.bones.length; b = doc.bones[b].parent, guard += 1) {
      let set = subtreeSides.get(b);
      if (!set) {
        set = new Set<LrSide>();
        subtreeSides.set(b, set);
      }
      set.add(side);
    }
  };

  for (let bIdx = 1; bIdx < doc.bones.length; bIdx += 1) {
    const bSide = detectLrSideFromNames([doc.bones[bIdx]?.name], allowZUnderscore);
    if (bSide) recordBoneSubtreeSide(bIdx, bSide);
  }

  for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
    const slot = doc.slots[sIdx];
    const chainNames: Array<string | null | undefined> = [slot?.name];
    for (let b = slot?.bone ?? -1, guard = 0; b > 0 && b < doc.bones.length && guard <= doc.bones.length; b = doc.bones[b].parent, guard += 1) {
      chainNames.push(doc.bones[b]?.name);
    }
    const side = detectLrSideFromNames(chainNames, allowZUnderscore);
    if (side) {
      directSlotSide.set(sIdx, side);
      if (slot && slot.bone > 0) recordBoneSubtreeSide(slot.bone, side);
    }
  }

  const resolved = new Map<number, LrSide>(directSlotSide);
  for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
    if (resolved.has(sIdx)) continue;
    const slot = doc.slots[sIdx];
    for (let b = slot?.bone ?? -1, guard = 0; b > 0 && b < doc.bones.length && guard < 4; b = doc.bones[b].parent, guard += 1) {
      const set = subtreeSides.get(b);
      if (set && set.size === 1) {
        resolved.set(sIdx, [...set][0]);
        break;
      }
      if (set && set.size > 1) break;
    }
  }
  return resolved;
}

export function virtualLrRegionName(regionName: string, side: LrSide): string {
  return `${regionName}${side === 'left' ? SHARED_LR_LEFT_VIRTUAL_SUFFIX : SHARED_LR_RIGHT_VIRTUAL_SUFFIX}`;
}

export function compiledLrAtlasRegionName(regionName: string, side: LrSide): string {
  return `${regionName}${side === 'left' ? SHARED_LR_LEFT_ATLAS_SUFFIX : SHARED_LR_RIGHT_ATLAS_SUFFIX}`;
}

export function parseVirtualLrRegionName(regionName: string): { baseRegionName: string; side: LrSide } | null {
  if (regionName.endsWith(SHARED_LR_LEFT_VIRTUAL_SUFFIX)) {
    const base = regionName.slice(0, -SHARED_LR_LEFT_VIRTUAL_SUFFIX.length);
    return base ? { baseRegionName: base, side: 'left' } : null;
  }
  if (regionName.endsWith(SHARED_LR_RIGHT_VIRTUAL_SUFFIX)) {
    const base = regionName.slice(0, -SHARED_LR_RIGHT_VIRTUAL_SUFFIX.length);
    return base ? { baseRegionName: base, side: 'right' } : null;
  }
  return null;
}

function stripSideFromLabel(rawLabel: string): string {
  const clean = sanitizeSlotLabel(rawLabel);
  const stripped = clean.replace(/^(?:LEFT|RIGHT|L|R)\s+/u, '').trim();
  return stripped || clean || 'PART';
}

/** Builds distinct `LEFT <STEM>` / `RIGHT <STEM>` uppercase ASCII slot labels (`<= 12` chars for sheet pills). */
export function buildLrSideLabels(baseLabel: string): { baseStem: string; leftLabel: string; rightLabel: string } {
  const baseStem = stripSideFromLabel(baseLabel);
  const leftLabel = labelWithPrefix(baseStem, 'LEFT');
  const rightLabel = labelWithPrefix(baseStem, 'RIGHT');
  return { baseStem, leftLabel, rightLabel };
}

/**
 * Calibration: finds atlas regions referenced by both a left-side bone/slot (`z_* / zuo* / *_l / left*`)
 * and a right-side bone/slot (`y_* / you* / *_r / right*`).
 */
export function detectSharedLrPairs(
  template: StaticTemplate,
  doc: SkelDoc,
  options?: DetectSharedLrOptions,
): SharedLrPair[] {
  const allowedLanes = new Set<ReskinLane>(options?.lanes ?? ['character']);
  const partsByName = new Map(classifyParts(template).map((part) => [part.regionName, part]));
  const slotSides = inferSlotSideMap(doc);

  const grouped = new Map<string, {
    leftUses: SharedLrAttachmentUse[];
    rightUses: SharedLrAttachmentUse[];
    neutralSlots: Set<number>;
  }>();

  doc.skins.forEach((skin, skinIndex) => {
    for (const group of skin.slots) {
      const slot = doc.slots[group.slot];
      if (!slot) continue;
      const side = slotSides.get(group.slot) ?? null;
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (!regionName) continue;
        const part = partsByName.get(regionName);
        if (!part || !allowedLanes.has(part.lane)) continue;

        let bucket = grouped.get(regionName);
        if (!bucket) {
          bucket = { leftUses: [], rightUses: [], neutralSlots: new Set<number>() };
          grouped.set(regionName, bucket);
        }
        const attachmentKey = refString(doc, entry.key) ?? refString(doc, att.name) ?? regionName;
        if (side === 'left') {
          bucket.leftUses.push({
            skin: skinIndex,
            slot: group.slot,
            slotName: slot.name ?? '',
            bone: slot.bone,
            boneName: doc.bones[slot.bone]?.name ?? '',
            attachmentKey,
            attachmentType: att.type,
            side: 'left',
          });
        } else if (side === 'right') {
          bucket.rightUses.push({
            skin: skinIndex,
            slot: group.slot,
            slotName: slot.name ?? '',
            bone: slot.bone,
            boneName: doc.bones[slot.bone]?.name ?? '',
            attachmentKey,
            attachmentType: att.type,
            side: 'right',
          });
        } else {
          bucket.neutralSlots.add(group.slot);
        }
      }
    }
  });

  const pairs: SharedLrPair[] = [];
  for (const [regionName, bucket] of [...grouped.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!bucket.leftUses.length || !bucket.rightUses.length) continue;
    const leftSlots = [...new Set(bucket.leftUses.map((u) => u.slot))].sort((a, b) => a - b);
    const rightSlots = [...new Set(bucket.rightUses.map((u) => u.slot))].sort((a, b) => a - b);
    const rawBaseLabel = slotLabelOf(template, regionName, 'character');
    const { baseStem, leftLabel, rightLabel } = buildLrSideLabels(rawBaseLabel);
    pairs.push({
      regionName,
      leftVirtualRegion: virtualLrRegionName(regionName, 'left'),
      rightVirtualRegion: virtualLrRegionName(regionName, 'right'),
      leftAtlasRegion: compiledLrAtlasRegionName(regionName, 'left'),
      rightAtlasRegion: compiledLrAtlasRegionName(regionName, 'right'),
      leftSlots,
      rightSlots,
      leftSlotNames: leftSlots.map((idx) => doc.slots[idx]?.name ?? ''),
      rightSlotNames: rightSlots.map((idx) => doc.slots[idx]?.name ?? ''),
      leftUses: bucket.leftUses,
      rightUses: bucket.rightUses,
      neutralSlots: [...bucket.neutralSlots].sort((a, b) => a - b),
      baseLabel: baseStem,
      leftLabel,
      rightLabel,
    });
  }
  return pairs;
}

export type VirtualLrPartDescriptor<T extends { regionName: string }> = T & {
  regionName: string;
  sourceRegionName: string;
  lrSide: LrSide | null;
  targetAtlasRegion: string;
  label?: string;
};

export interface ExpandSharedLrOptions {
  baseLabels?: ReadonlyMap<string, string>;
  originals?: ReadonlyMap<string, RgbaImage>;
  placements?: ReadonlyMap<string, PartPlacement>;
}

export interface ExpandedSharedLrLayout<T extends { regionName: string }> {
  policy: SharedLrPolicy;
  parts: Array<VirtualLrPartDescriptor<T>>;
  labels: Map<string, string>;
  originals: Map<string, RgbaImage>;
  placements: Map<string, PartPlacement>;
  virtualToPair: Map<string, { regionName: string; side: LrSide; targetAtlasRegion: string; label: string }>;
  splitRegionCount: number;
}

/**
 * Layout: expands shared L/R parts into `${regionName}__LR_L` and `${regionName}__LR_R` with distinct
 * `LEFT ...` and `RIGHT ...` labels when `policy === 'auto_dna'`, or preserves 1 shared slot per part
 * when `policy === 'force_symmetric_reuse'`.
 */
export function expandSharedLrVirtualParts<T extends { regionName: string; label?: string }>(
  parts: readonly T[],
  pairs: readonly SharedLrPairInput[],
  policy: SharedLrPolicy = 'auto_dna',
  options?: ExpandSharedLrOptions,
): ExpandedSharedLrLayout<T> {
  const pairByRegion = new Map(pairs.map((p) => [p.regionName, p]));
  const labels = new Map<string, string>();
  const originals = new Map<string, RgbaImage>();
  const placements = new Map<string, PartPlacement>();
  const virtualToPair = new Map<string, { regionName: string; side: LrSide; targetAtlasRegion: string; label: string }>();

  if (options?.originals) {
    for (const [k, v] of options.originals) originals.set(k, v);
  }
  if (options?.placements) {
    for (const [k, v] of options.placements) placements.set(k, v);
  }
  if (options?.baseLabels) {
    for (const [k, v] of options.baseLabels) labels.set(k, v);
  }

  const out: Array<VirtualLrPartDescriptor<T>> = [];
  let splitRegionCount = 0;

  for (const part of parts) {
    const rawPair = policy === 'auto_dna' ? pairByRegion.get(part.regionName) : undefined;
    const pair = rawPair && rawPair.splitByDefault !== false ? rawPair : undefined;
    if (!pair) {
      const existingLabel = part.label ?? options?.baseLabels?.get(part.regionName);
      if (existingLabel) labels.set(part.regionName, existingLabel);
      out.push({
        ...part,
        sourceRegionName: part.regionName,
        lrSide: null,
        targetAtlasRegion: part.regionName,
        ...(existingLabel ? { label: existingLabel } : {}),
      });
      continue;
    }

    splitRegionCount += 1;
    const seedBase = pair.baseLabel ?? pair.label ?? part.label ?? options?.baseLabels?.get(part.regionName) ?? part.regionName;
    const builtLabels = buildLrSideLabels(seedBase);
    const leftLabel = pair.leftLabel && pair.leftLabel.startsWith('LEFT')
      ? sanitizeSlotLabel(pair.leftLabel)
      : builtLabels.leftLabel;
    const rightLabel = pair.rightLabel && pair.rightLabel.startsWith('RIGHT')
      ? sanitizeSlotLabel(pair.rightLabel)
      : builtLabels.rightLabel;

    const leftVirtual = pair.leftVirtualRegion ?? virtualLrRegionName(part.regionName, 'left');
    const rightVirtual = pair.rightVirtualRegion ?? virtualLrRegionName(part.regionName, 'right');
    const leftAtlas = pair.leftAtlasRegion ?? compiledLrAtlasRegionName(part.regionName, 'left');
    const rightAtlas = pair.rightAtlasRegion ?? compiledLrAtlasRegionName(part.regionName, 'right');

    labels.set(leftVirtual, leftLabel);
    labels.set(rightVirtual, rightLabel);

    const origImg = options?.originals?.get(part.regionName);
    if (origImg) {
      originals.set(leftVirtual, origImg);
      originals.set(rightVirtual, origImg);
    }
    const basePlacement = options?.placements?.get(part.regionName);
    if (basePlacement) {
      placements.set(leftVirtual, { ...basePlacement });
      placements.set(rightVirtual, { ...basePlacement });
    }

    virtualToPair.set(leftVirtual, {
      regionName: part.regionName,
      side: 'left',
      targetAtlasRegion: leftAtlas,
      label: leftLabel,
    });
    virtualToPair.set(rightVirtual, {
      regionName: part.regionName,
      side: 'right',
      targetAtlasRegion: rightAtlas,
      label: rightLabel,
    });

    out.push(
      {
        ...part,
        regionName: leftVirtual,
        sourceRegionName: part.regionName,
        lrSide: 'left',
        targetAtlasRegion: leftAtlas,
        label: leftLabel,
      },
      {
        ...part,
        regionName: rightVirtual,
        sourceRegionName: part.regionName,
        lrSide: 'right',
        targetAtlasRegion: rightAtlas,
        label: rightLabel,
      },
    );
  }

  return {
    policy,
    parts: out,
    labels,
    originals,
    placements,
    virtualToPair,
    splitRegionCount,
  };
}

function parseFieldTuple(lines: readonly string[], key: string): [number, number] | null {
  const line = lines.find((entry) => entry.trimStart().startsWith(`${key}:`));
  if (!line) return null;
  const nums = line.slice(line.indexOf(':') + 1).split(',').map((s) => Number(s.trim()));
  return nums.length >= 2 && Number.isFinite(nums[0]) && Number.isFinite(nums[1]) ? [nums[0], nums[1]] : null;
}

function atlasEntryToTemplateRegion(pageName: string, entry: AtlasRegionEntry): TemplateAtlasRegion {
  const [width, height] = parseFieldTuple(entry.lines, 'size') ?? [entry.packedWidth, entry.packedHeight];
  const [originalWidth, originalHeight] = parseFieldTuple(entry.lines, 'orig') ?? [width, height];
  const [offsetX, offsetY] = parseFieldTuple(entry.lines, 'offset') ?? [0, 0];
  const textureRotate = parseAtlasRegionRotate(entry.lines);
  return {
    name: entry.name,
    pageName,
    x: entry.x,
    y: entry.y,
    packedWidth: entry.packedWidth,
    packedHeight: entry.packedHeight,
    width,
    height,
    originalWidth,
    originalHeight,
    offsetX,
    offsetY,
    textureRotate,
  };
}

/** Extracts an untrimmed straight-alpha `(origWidth × origHeight)` image of `regionName` directly from `(atlasDoc, pagesPma)`. */
export function extractRegionFromAtlasDoc(
  atlasDoc: AtlasDoc,
  pagesPma: readonly RgbaImage[],
  regionName: string,
): RgbaImage | null {
  for (let pageIdx = 0; pageIdx < atlasDoc.pages.length; pageIdx += 1) {
    const page = atlasDoc.pages[pageIdx];
    const entry = page.regions.find((r) => r.name === regionName);
    if (!entry || !pagesPma[pageIdx]) continue;
    return extractOriginalPart(pagesPma[pageIdx], atlasEntryToTemplateRegion(page.name, entry));
  }
  return null;
}

function lookupImage(
  store: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>,
  keys: readonly string[],
): RgbaImage | undefined {
  for (const key of keys) {
    const found = store instanceof Map ? store.get(key) : (store as Readonly<Record<string, RgbaImage>>)[key];
    if (found) return found;
  }
  return undefined;
}

function lookupPlacement(
  store: ReadonlyMap<string, PartPlacement> | Readonly<Record<string, PartPlacement>> | undefined,
  keys: readonly string[],
): PartPlacement | undefined {
  if (!store) return undefined;
  for (const key of keys) {
    const found = store instanceof Map ? store.get(key) : (store as Readonly<Record<string, PartPlacement>>)[key];
    if (found) return found;
  }
  return undefined;
}

export interface CompileSharedLrInput {
  doc: SkelDoc;
  atlasDoc: AtlasDoc | string;
  pagesPma: readonly RgbaImage[];
  pairs: readonly SharedLrPairInput[];
  /** Virtual cutout images keyed by `${regionName}__LR_L` / `${regionName}__LR_R` (or `${regionName}_L` / `${regionName}_R`). */
  virtualImages: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  /** Optional `'free'`-mode padded `PartPlacement` boxes keyed by virtual or base region name (`{ width, height, offsetX, offsetY }`). */
  virtualPlacements?: ReadonlyMap<string, PartPlacement> | Readonly<Record<string, PartPlacement>>;
  /** Optional template straight-alpha original images keyed by base `regionName`. */
  originals?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  /** Optional reference pose bones used when widening virtual `_L` / `_R` meshes in place. */
  idlePose?: PoseBones | null;
  /** Set true only if `virtualImages` are already premultiplied; defaults to `false` (straight alpha). */
  virtualImagesArePma?: boolean;
  /** Optional max atlas page side passed through to `repackAtlas`. */
  maxSide?: number;
}

export interface CompiledSharedLrPairSummary {
  regionName: string;
  leftAtlasRegion: string;
  rightAtlasRegion: string;
  leftRewrittenAttachments: number;
  rightRewrittenAttachments: number;
  removedOriginalRegion: boolean;
}

export interface CompileSharedLrResult {
  doc: SkelDoc;
  skeletonBytes: Uint8Array;
  atlasDoc: AtlasDoc;
  atlasText: string;
  pagesPma: RgbaImage[];
  compiledPairs: CompiledSharedLrPairSummary[];
}

/**
 * Cutout & Export Compilation:
 * Clones each split region into `${regionName}_L` and `${regionName}_R` via `repackAtlas`, and rewrites
 * left-side attachment `path` to `${regionName}_L` and right-side attachment `path` to `${regionName}_R`
 * in a cloned `SkelDoc` (handling `region`, `mesh`, and `linkedmesh` cleanly while keeping 100% of
 * original attachment keys, vertices, bone weights, and `deform` timelines intact).
 */
export function compileSharedLrSkeletonAndAtlas(input: CompileSharedLrInput): CompileSharedLrResult {
  const nextDoc = structuredClone(input.doc);
  const parsedAtlas = typeof input.atlasDoc === 'string'
    ? parseAtlasText(input.atlasDoc)
    : structuredClone(input.atlasDoc);
  const workingPages = input.pagesPma.map((page) => ({
    width: page.width,
    height: page.height,
    rgba: page.rgba.slice(),
  }));

  const inferredSides = inferSlotSideMap(nextDoc);
  const replaceEntries: Array<{ name: string; image: RgbaImage }> = [];
  const retireOriginalRegions = new Set<string>();
  const compiledPairs: CompiledSharedLrPairSummary[] = [];

  for (const pair of input.pairs) {
    const { regionName } = pair;
    const leftVirtual = pair.leftVirtualRegion ?? virtualLrRegionName(regionName, 'left');
    const rightVirtual = pair.rightVirtualRegion ?? virtualLrRegionName(regionName, 'right');
    const leftAtlasRegion = pair.leftAtlasRegion ?? compiledLrAtlasRegionName(regionName, 'left');
    const rightAtlasRegion = pair.rightAtlasRegion ?? compiledLrAtlasRegionName(regionName, 'right');

    const rawLeft = lookupImage(input.virtualImages, [leftVirtual, leftAtlasRegion]);
    const rawRight = lookupImage(input.virtualImages, [rightVirtual, rightAtlasRegion]);
    if (!rawLeft && !rawRight) continue;

    const fallbackOriginal = extractRegionFromAtlasDoc(parsedAtlas, workingPages, regionName)
      ?? (input.originals ? lookupImage(input.originals, [regionName]) ?? null : null);
    let leftImg = rawLeft ?? fallbackOriginal;
    let rightImg = rawRight ?? fallbackOriginal;
    if (!leftImg || !rightImg) continue;

    const explicitLeft = new Set<number>(pair.leftSlots ?? pair.leftSlotIndices ?? []);
    const explicitRight = new Set<number>(pair.rightSlots ?? pair.rightSlotIndices ?? []);

    let leftRewritten = 0;
    let rightRewritten = 0;
    let neutralRemaining = 0;

    for (const skin of nextDoc.skins) {
      for (const group of skin.slots) {
        const slotSide: LrSide | null = explicitLeft.has(group.slot)
          ? 'left'
          : explicitRight.has(group.slot)
            ? 'right'
            : inferredSides.get(group.slot) ?? null;

        for (const entry of group.entries) {
          const att = entry.attachment;
          if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
          if (attachmentPath(nextDoc, entry.key, att) !== regionName) continue;

          if (slotSide === 'left') {
            att.path = internString(nextDoc, leftAtlasRegion);
            leftRewritten += 1;
          } else if (slotSide === 'right') {
            att.path = internString(nextDoc, rightAtlasRegion);
            rightRewritten += 1;
          } else {
            neutralRemaining += 1;
          }
        }
      }
    }

    if (leftRewritten === 0 && rightRewritten === 0) continue;

    // Fit each side's cutout cleanly without EVER squishing `'free'`-mode padded `freePlacement` / `adaptiveFreePlacement` boxes into `origW × origH`!
    const fitSideCutout = (
      sideImg: RgbaImage,
      sideVirtual: string,
      sideAtlasRegion: string,
      rewrittenCount: number,
    ): RgbaImage => {
      if (!fallbackOriginal || rewrittenCount === 0) return sideImg;
      const origW = fallbackOriginal.width;
      const origH = fallbackOriginal.height;
      if (sideImg.width === origW && sideImg.height === origH) return sideImg;

      const explicitPlace = lookupPlacement(input.virtualPlacements, [sideVirtual, sideAtlasRegion, regionName]);
      let paddedPlace: PartPlacement | null = null;
      if (explicitPlace && explicitPlace.width === sideImg.width && explicitPlace.height === sideImg.height) {
        paddedPlace = explicitPlace;
      } else if (sideImg.width >= origW && sideImg.height >= origH) {
        const dw = sideImg.width - origW;
        const dh = sideImg.height - origH;
        // Symmetric `freePlacement` / `adaptiveFreePlacement` padding around `(origW, origH)` (including ATLAS_MAX_SIDE-capped sides)
        if ((dw > 0 || dh > 0) && dw % 2 === 0 && dh % 2 === 0 && (dw === dh || sideImg.width >= 2046 || sideImg.height >= 2046)) {
          paddedPlace = {
            width: sideImg.width,
            height: sideImg.height,
            offsetX: -dw / 2,
            offsetY: -dh / 2,
          };
        }
      }

      if (paddedPlace) {
        if (partUses(nextDoc, sideAtlasRegion).length > 0) {
          try {
            const canvas = widenInPlace(
              nextDoc,
              sideAtlasRegion,
              fallbackOriginal,
              { image: sideImg, placement: paddedPlace },
              input.idlePose ?? null,
            );
            const canvasImg = createImage(canvas.width, canvas.height);
            writeRect(canvasImg, sideImg, paddedPlace.offsetX - canvas.offsetX, paddedPlace.offsetY - canvas.offsetY);
            return canvasImg;
          } catch {
            // Fall through to exact 1:1 inner window crop when widening is unsupported (e.g. `linkedmesh`).
          }
        }
        return readRect(sideImg, -paddedPlace.offsetX, -paddedPlace.offsetY, origW, origH);
      }

      // If an upstream `widenInPlace` pass already expanded `fallbackOriginal` by a small symmetric `RING_MARGIN` (1..8px/side)
      // beyond `sideImg`'s `freePlacement` box, center `sideImg` inside `(origW × origH)` at 1:1 scale without stretching.
      const shrinkW = origW - sideImg.width;
      const shrinkH = origH - sideImg.height;
      if (shrinkW >= 0 && shrinkH >= 0 && shrinkW === shrinkH && shrinkW % 2 === 0 && shrinkW <= 16) {
        const centered = createImage(origW, origH);
        writeRect(centered, sideImg, shrinkW / 2, shrinkH / 2);
        return centered;
      }

      return resizeRgba(sideImg, origW, origH);
    };

    leftImg = fitSideCutout(leftImg, leftVirtual, leftAtlasRegion, leftRewritten);
    rightImg = fitSideCutout(rightImg, rightVirtual, rightAtlasRegion, rightRewritten);

    const removedOriginalRegion = neutralRemaining === 0;
    if (removedOriginalRegion) retireOriginalRegions.add(regionName);

    replaceEntries.push(
      { name: leftAtlasRegion, image: input.virtualImagesArePma ? leftImg : premultiply(leftImg) },
      { name: rightAtlasRegion, image: input.virtualImagesArePma ? rightImg : premultiply(rightImg) },
    );
    compiledPairs.push({
      regionName,
      leftAtlasRegion,
      rightAtlasRegion,
      leftRewrittenAttachments: leftRewritten,
      rightRewrittenAttachments: rightRewritten,
      removedOriginalRegion,
    });
  }

  if (!replaceEntries.length) {
    return {
      doc: nextDoc,
      skeletonBytes: writeSkel(nextDoc),
      atlasDoc: parsedAtlas,
      atlasText: writeAtlasText(parsedAtlas),
      pagesPma: workingPages,
      compiledPairs: [],
    };
  }

  // Reclaim pixel space of retired shared regions before repacking `${regionName}_L` and `${regionName}_R`.
  if (retireOriginalRegions.size > 0) {
    for (let pageIdx = 0; pageIdx < parsedAtlas.pages.length; pageIdx += 1) {
      const page = parsedAtlas.pages[pageIdx];
      const stays = page.regions.filter((r) => !retireOriginalRegions.has(r.name));
      const isRectSharedWithStaying = (old: AtlasRegionEntry) =>
        stays.some((r) => r.x === old.x && r.y === old.y && r.packedWidth === old.packedWidth && r.packedHeight === old.packedHeight);
      for (const old of page.regions) {
        if (retireOriginalRegions.has(old.name) && !isRectSharedWithStaying(old) && workingPages[pageIdx]) {
          writeRect(workingPages[pageIdx], createImage(old.packedWidth, old.packedHeight), old.x, old.y);
        }
      }
      page.regions = stays;
    }
  }

  const repacked = repackAtlas({
    doc: parsedAtlas,
    pagesPma: workingPages,
    replace: replaceEntries,
    ...(input.maxSide !== undefined ? { maxSide: input.maxSide } : {}),
  });

  return {
    doc: nextDoc,
    skeletonBytes: writeSkel(nextDoc),
    atlasDoc: repacked.doc,
    atlasText: writeAtlasText(repacked.doc),
    pagesPma: repacked.pagesPma,
    compiledPairs,
  };
}
