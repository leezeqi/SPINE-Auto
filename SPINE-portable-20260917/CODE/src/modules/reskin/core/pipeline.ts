// The two pure halves of one reskin run: prepare the parts sheets, then turn the generated
// sheets into a new premultiplied atlas page. The model call happens between them.
import type { StaticTemplate, TemplatePartView } from '../../template-index/staticTemplateContracts.ts';
import type { PartPlacement, RecoveredPart, ReskinPart, ReskinPartMode, RgbaImage, SheetPlan, WidenedPart } from './contracts.ts';
import { extractOriginalPart, writePartIntoPage } from './atlasPage.ts';
import { classifyParts } from './classify.ts';
import { isHead } from './bodyParts.ts';
import type { Mask } from './distance.ts';
import { cutFreePart, freeSheetMaxCount, renderFreePlaceholder, renderFreePoseSlot } from './freePart.ts';
import { cutHead, headPlacement, layInto } from './headPicture.ts';
import { cloneImage } from './image.ts';
import { assessSheet, recoverParts } from './recover.ts';
import { resizeRgba } from './resample.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE, FREE_MIN_SHORT_SIDE, matchResult, MAX_ASPECT_ERROR, pickBackgroundColor, planSheetsByViewGroup, SHEET_MAX_COUNT, renderSheet, type SheetPartSize } from './sheet.ts';
import { LABEL_BAND_PX } from './slotLabels.ts';

export type ReskinWarning = 'aspect-mismatch' | 'detail-loss' | 'many-suspect' | 'weapon-cropped';

export type PreparedReskin = {
  parts: ReskinPart[];
  /** The picture every part is redrawn over (straight alpha): the template's, the wider one made after the pose image, or a head with room around it. Its size is the redrawn part's, and so is its outline except for heads. */
  originals: Map<string, RgbaImage>;
  /** The template's own pictures of the same parts. */
  templateOriginals: Map<string, RgbaImage>;
  widened: Map<string, WidenedPart>;
  /** The heads laid out with room around them, and their boxes; they are cut by the outline the model drew. */
  heads: Map<string, PartPlacement>;
  /** Free-shape parts (clothes/hair/ornaments in 'free' mode) laid out with padding and drawn as faint placeholders. */
  freeParts: Map<string, PartPlacement>;
  /** Regions rendered on the parts sheet as faint low-contrast silhouettes instead of template pixels. */
  placeholders: Set<string>;
  /** Default mode this preparation was laid out for. */
  partMode: ReskinPartMode;
  /** What the parts sheet shows instead of `originals`: the same pictures at more detail, and heads as the pose image has them. */
  pictures: Map<string, RgbaImage>;
  pagePma: RgbaImage;
  sheets: SheetPlan[];
  /** Optional per-sheet view metadata aligned 1:1 with `sheets` when view-isolated packing was active. */
  sheetViewMeta?: Array<{ viewGroupId?: string; viewKind?: TemplatePartView }>;
  sheetImages: RgbaImage[];
};

const isRedrawn = (part: ReskinPart) => part.lane === 'character' || part.lane === 'weapon';

/**
 * `reference` is the user's character picture: the repainted parts take its colours, so the
 * sheet background must avoid those hues as well as the template's own — and those of `avoid`
 * (the weapon picture and an approved design sheet, which also supply colours). `widened` are the parts made
 * wider after the pose image: they take the place of the template's pictures. `heads` gives heads room for their own
 * outline (off only for parts sheets laid out before that existed), `pictures` are heads taken from the pose image.
 */
export function prepareReskin(input: {
  template: StaticTemplate;
  pagePma: RgbaImage;
  originals: Map<string, RgbaImage | null>;
  reference?: RgbaImage;
  avoid?: RgbaImage[];
  widened?: Map<string, WidenedPart>;
  heads?: boolean;
  pictures?: Map<string, RgbaImage>;
  partMode?: ReskinPartMode;
  freeParts?: Map<string, PartPlacement>;
  poseParts?: ReadonlyMap<string, RgbaImage>;
  occludedMasks?: ReadonlyMap<string, Mask>;
  absentMasks?: ReadonlyMap<string, Mask>;
  skipRegions?: ReadonlySet<string>;
  minShortSide?: number;
  minScale?: number;
  maxSlotsPerSheet?: number;
  labels?: ReadonlyMap<string, string>;
  backgroundColor?: string;
  regionViewMeta?: ReadonlyMap<string, { viewGroupId: string; view: TemplatePartView }>;
}): PreparedReskin {
  const parts = classifyParts(input.template);
  const partMode: ReskinPartMode = input.partMode ?? 'template';
  const freeParts = partMode === 'free' ? new Map(input.freeParts ?? []) : new Map<string, PartPlacement>();
  const templateOriginals = new Map<string, RgbaImage>(), widened = input.widened ?? new Map<string, WidenedPart>();
  for (const part of parts.filter(isRedrawn)) templateOriginals.set(part.regionName, input.originals.get(part.regionName) ?? extractOriginalPart(input.pagePma, part.region));
  const heads = new Map(input.heads ? [...templateOriginals].filter(([regionName]) => isHead(input.template, regionName)).map(([regionName, image]) => [regionName, headPlacement(image)]) : []);
  const originals = new Map([...templateOriginals].map(([regionName, image]) => {
    if (heads.has(regionName)) return [regionName, layInto(image, heads.get(regionName)!)];
    if (freeParts.has(regionName)) return [regionName, layInto(image, freeParts.get(regionName)!)];
    return [regionName, widened.get(regionName)?.image ?? image];
  }));
  const pictures = new Map([...widened].flatMap(([regionName, part]) => (!freeParts.has(regionName) && part.picture ? [[regionName, part.picture] as const] : [])));
  for (const [regionName, picture] of input.pictures ?? []) if (heads.has(regionName)) pictures.set(regionName, picture);
  const background = input.backgroundColor ?? pickBackgroundColor([...originals.values(), ...pictures.values(), ...(input.poseParts ? [...input.poseParts.values()] : []), ...(input.reference ? [input.reference] : []), ...(input.avoid ?? [])]);
  // In free mode, pose-matched cutouts paint visible & grown areas directly (with faint guide ONLY over truly occluded regions);
  // unseen free parts and heads without a pose-extracted head fall back to faint silhouette guides (excluding absent background areas when known).
  const placeholders = new Set<string>();
  if (partMode === 'free') {
    for (const regionName of freeParts.keys()) {
      const padded = originals.get(regionName);
      if (!padded) continue;
      const poseCutout = input.poseParts?.get(regionName);
      const occludedMask = input.occludedMasks?.get(regionName);
      const absentMask = input.absentMasks?.get(regionName);
      if (poseCutout) {
        pictures.set(regionName, renderFreePoseSlot(poseCutout, padded, background, occludedMask || absentMask ? { occludedMask, absentMask } : undefined));
      } else if (absentMask && absentMask.bits.includes(1)) {
        pictures.set(regionName, renderFreePlaceholder(padded, background, absentMask, true));
      } else {
        placeholders.add(regionName);
      }
    }
    for (const regionName of heads.keys()) if (!pictures.has(regionName)) placeholders.add(regionName);
  }
  const sheetOptions = partMode === 'free'
    ? {
        ...(input.labels?.size ? { labels: input.labels, labelBand: LABEL_BAND_PX } : {}),
        minShortSide: input.minShortSide ?? FREE_MIN_SHORT_SIDE,
        minScale: input.minScale ?? FREE_MIN_SCALE,
        maxSlotsPerSheet: input.maxSlotsPerSheet ?? FREE_MAX_SLOTS_PER_SHEET,
      }
    : (input.minShortSide != null || input.minScale != null || input.maxSlotsPerSheet != null)
      ? {
          ...(input.minShortSide != null ? { minShortSide: input.minShortSide } : {}),
          ...(input.minScale != null ? { minScale: input.minScale } : {}),
          ...(input.maxSlotsPerSheet != null ? { maxSlotsPerSheet: input.maxSlotsPerSheet } : {}),
        }
      : undefined;
  const sheetParts = parts.filter((part) => isRedrawn(part) && !input.skipRegions?.has(part.regionName));
  const maxFreeSheets = freeSheetMaxCount(sheetParts.length, input.maxSlotsPerSheet ?? FREE_MAX_SLOTS_PER_SHEET);
  const packed = planSheetsByViewGroup(
    sheetParts.map((part) => ({
      regionName: part.regionName, width: originals.get(part.regionName)!.width, height: originals.get(part.regionName)!.height, weapon: part.lane === 'weapon',
    })),
    background,
    partMode === 'free' ? maxFreeSheets : SHEET_MAX_COUNT,
    sheetOptions,
    input.regionViewMeta,
  );
  const sheets = packed.map((entry) => entry.plan);
  const sheetViewMeta = packed.some((entry) => entry.viewGroupId || entry.viewKind)
    ? packed.map((entry) => ({
        ...(entry.viewGroupId ? { viewGroupId: entry.viewGroupId } : {}),
        ...(entry.viewKind ? { viewKind: entry.viewKind } : {}),
      }))
    : undefined;
  const shown = new Map([...originals, ...pictures]);
  return {
    parts,
    originals,
    templateOriginals,
    widened,
    heads,
    freeParts,
    placeholders,
    partMode,
    pictures,
    pagePma: input.pagePma,
    sheets,
    ...(sheetViewMeta ? { sheetViewMeta } : {}),
    sheetImages: sheets.map((sheet) => renderSheet(sheet, shown, placeholders)),
  };
}

/** What a parts sheet of this run shows for every part. */
export const sheetPictures = (prepared: PreparedReskin): Map<string, RgbaImage> => new Map([...prepared.originals, ...prepared.pictures]);

/** The box a part is redrawn in, in its template picture's pixels: larger than the picture for widened parts, free-shape parts and heads. */
export const placementOf = (prepared: PreparedReskin, regionName: string): PartPlacement | null => prepared.heads.get(regionName) ?? prepared.freeParts.get(regionName) ?? prepared.widened.get(regionName)?.placement ?? null;

/** The template's own picture of a part, laid out in the part's slot: with empty space around it where that is larger. */
export function laidOutOriginal(prepared: PreparedReskin, regionName: string): RgbaImage {
  const placement = placementOf(prepared, regionName), original = prepared.templateOriginals.get(regionName)!;
  return placement ? layInto(original, placement) : original;
}

/** The parts and sizes a run on this template lays out when nothing is widened (or with free-shape padded boxes), to state its cost beforehand. */
export function sheetSizes(
  template: StaticTemplate,
  freeParts?: ReadonlyMap<string, PartPlacement>,
  skipRegions?: ReadonlySet<string>,
): SheetPartSize[] {
  return classifyParts(template)
    .filter((part) => isRedrawn(part) && !skipRegions?.has(part.regionName))
    .map((part) => {
      const size = { width: part.region.originalWidth, height: part.region.originalHeight };
      const box = isHead(template, part.regionName) ? headPlacement(size) : freeParts?.get(part.regionName) ?? size;
      return { regionName: part.regionName, width: box.width, height: box.height, weapon: part.lane === 'weapon' };
    });
}

/** What a head's slot showed, at its original's size. */
function shownAt(regionName: string, originals: Map<string, RgbaImage>, pictures: Map<string, RgbaImage>): RgbaImage {
  const original = originals.get(regionName)!, picture = pictures.get(regionName);
  return picture ? resizeRgba(picture, original.width, original.height) : original;
}

/** One head of a generated sheet as large as the model drew it. */
export function drawnHeadOf(plan: SheetPlan, result: RgbaImage, regionName: string, originals: Map<string, RgbaImage>, pictures: Map<string, RgbaImage>): RgbaImage {
  const { plan: sizedPlan, result: sized } = matchResult(plan, result);
  return cutHead(sizedPlan.slots.find((slot) => slot.regionName === regionName)!, sized, assessSheet(sizedPlan, sized).background, shownAt(regionName, originals, pictures)).detail;
}

/**
 * Cuts the parts of one generated sheet back out, `heads` by the outline the model drew (`pictures` is what the sheet
 * showed for them); a result whose aspect is off by more than 2 % is flagged and resized. The parts come back in the size of
 * `originals`: larger ones cut the same parts finer.
 */
export function cutRequest(sent: SheetPlan, received: RgbaImage, originals: Map<string, RgbaImage>, heads: Map<string, PartPlacement> = new Map(), pictures: Map<string, RgbaImage> = new Map(), freeParts: Map<string, PartPlacement> = new Map()): { parts: RecoveredPart[]; aspectMismatch: boolean } {
  const expected = sent.width / sent.height, actual = received.width / received.height;
  const aspectMismatch = Math.abs(actual - expected) / expected > MAX_ASPECT_ERROR;
  const { plan, result: sized } = matchResult(sent, received);
  const freeSet = { has: (name: string) => heads.has(name) || freeParts.has(name) };
  const locked = new Map(recoverParts(plan, sized, originals, freeSet).map((part) => [part.regionName, part]));
  const { background, layoutOk } = assessSheet(plan, sized);
  // A sheet that did not follow the layout is as unreliable for free/head pieces as for every other piece.
  const lockedBroken = !layoutOk || (locked.size > 0 && [...locked.values()].every((part) => part.suspect));
  const rawParts = plan.slots.map((slot) => {
    const part = locked.get(slot.regionName);
    if (part) return part;
    const cutout = freeParts.has(slot.regionName)
      ? cutFreePart(slot, sized, background, shownAt(slot.regionName, originals, pictures))
      : cutHead(slot, sized, background, shownAt(slot.regionName, originals, pictures));
    return lockedBroken ? { ...cutout, suspect: true } : cutout;
  });
  // When >= half of a multi-slot free-shape sheet is clipped or missing (e.g. model rearranged rows),
  // flag the entire sheet so unclipped neighbor fragments are not silently trusted.
  const freeMajorityBroken = !lockedBroken
    && plan.slots.length >= 4
    && rawParts.filter((part) => part.suspect).length * 2 >= plan.slots.length;
  return {
    parts: freeMajorityBroken ? rawParts.map((part) => ({ ...part, suspect: true })) : rawParts,
    aspectMismatch,
  };
}

export function finishReskin(prepared: PreparedReskin, results: RgbaImage[]): { pagePma: RgbaImage; parts: RecoveredPart[]; warnings: ReskinWarning[] } {
  if (results.length !== prepared.sheets.length) throw new Error('RESKIN_RESULT_COUNT_MISMATCH');
  const warnings = new Set<ReskinWarning>();
  if (prepared.sheets.some((sheet) => sheet.detailLossWarning)) warnings.add('detail-loss');
  const recovered: RecoveredPart[] = [];
  prepared.sheets.forEach((sheet, index) => {
    const cut = cutRequest(sheet, results[index], prepared.originals);
    if (cut.aspectMismatch) warnings.add('aspect-mismatch');
    recovered.push(...cut.parts);
  });
  if (recovered.filter((part) => part.suspect).length * 2 > recovered.length) warnings.add('many-suspect');
  const pagePma = cloneImage(prepared.pagePma);
  const regions = new Map(prepared.parts.map((part) => [part.regionName, part.region]));
  for (const part of recovered) writePartIntoPage(pagePma, regions.get(part.regionName)!, part.image);
  return { pagePma, parts: recovered, warnings: [...warnings] };
}
