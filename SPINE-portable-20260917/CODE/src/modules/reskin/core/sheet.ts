// Parts sheets: the redrawn parts laid out at one uniform scale on a 1536×1024 or 1024×1536
// solid background, so the model can repaint them in place and we can cut them back out.
import type { TemplatePartView } from '../../template-index/staticTemplateContracts.ts';
import type { RgbaImage, SheetPlan, SheetSlot } from './contracts.ts';
import { renderFreePlaceholder } from './freePart.ts';
import { channelDistance, createImage, parseHexColor } from './image.ts';
import { resizeRgba } from './resample.ts';
import { drawSlotLabel, LABEL_BAND_PX } from './slotLabels.ts';

export const SHEET_GUTTER = 24;
export const SHEET_MIN_SCALE = 0.6;
/** Higher scale floor for free-shape mode so genuinely cramped sheets split cleanly instead of shrinking every part. */
export const FREE_MIN_SCALE = 0.75;
/** Maximum slots per free-mode parts sheet so silhouettes keep generous margin without mutual interference or tiny cramped labels. */
export const FREE_MAX_SLOTS_PER_SHEET = 16;
export const SHEET_MAX_SCALE = 4;
export const SHEET_MAX_COUNT = 3;
const MIN_SHORT_SIDE = 24;
/** Detail floor for free-shape mode (matches MIN_SHORT_SIDE so 1–2 tiny accessories do not force unnecessary splits). */
export const FREE_MIN_SHORT_SIDE = 24;
const PARTITION_GUTTER_OVERHEAD = 20;
const ELONGATED_RATIO = 8;
const THIN_SHORT_SIDE = 8;
const CANVASES: Array<[1536 | 1024, 1024 | 1536]> = [[1536, 1024], [1024, 1536]];

export type SheetPartSize = { regionName: string; width: number; height: number; weapon?: boolean };

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function hsvToHex(hue: number, saturation: number, value: number): string {
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return Math.round((value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
}

const AVOID_HUE_DISTANCE = 40;
const hueDistance = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };

const BORDER_MIN_SIDE = 64;
const BORDER_UNIFORM_DISTANCE = 24;
const BORDER_SKIP_DISTANCE = 36;

/** Detects an opaque solid studio backdrop along a reference/pose image's outer 2px rim. */
function detectSolidBorderColor(part: RgbaImage): [number, number, number] | null {
  const { width, height, rgba } = part;
  if (width < BORDER_MIN_SIDE || height < BORDER_MIN_SIDE) return null;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  let totalSamples = 0;
  const stepX = Math.max(1, Math.floor(width / 16));
  const stepY = Math.max(1, Math.floor(height / 16));
  const samplePixel = (x: number, y: number) => {
    totalSamples += 1;
    const at = (y * width + x) * 4;
    if (rgba[at + 3] < 200) return;
    rs.push(rgba[at]);
    gs.push(rgba[at + 1]);
    bs.push(rgba[at + 2]);
  };
  for (let x = 0; x < width; x += stepX) {
    samplePixel(x, 0);
    samplePixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += stepY) {
    samplePixel(0, y);
    samplePixel(width - 1, y);
  }
  if (!totalSamples || rs.length < totalSamples * 0.75) return null;
  const sRs = rs.slice().sort((a, b) => a - b);
  const sGs = gs.slice().sort((a, b) => a - b);
  const sBs = bs.slice().sort((a, b) => a - b);
  const mid = sRs.length >> 1;
  const median: [number, number, number] = [sRs[mid], sGs[mid], sBs[mid]];
  let matched = 0;
  for (let i = 0; i < rs.length; i += 1) {
    if (Math.max(Math.abs(rs[i] - median[0]), Math.abs(gs[i] - median[1]), Math.abs(bs[i] - median[2])) <= BORDER_UNIFORM_DISTANCE) {
      matched += 1;
    }
  }
  return matched >= totalSamples * 0.75 ? median : null;
}

/**
 * Picks a saturated background hue that the parts themselves barely use. `avoidHues` (degrees) are
 * colours a repaint note asks for: candidates within 40° of one are skipped, unless that skips all.
 */
export function pickBackgroundColor(parts: RgbaImage[], avoidHues: number[] = []): string {
  const bins = new Array<number>(36).fill(0);
  for (const part of parts) {
    const data = part.rgba;
    const borderBg = detectSolidBorderColor(part);
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] < 128) continue;
      if (borderBg && channelDistance(data, index, borderBg) <= BORDER_SKIP_DISTANCE) continue;
      const r = data[index], g = data[index + 1], b = data[index + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
      if (max === 0 || delta / max < 0.2) continue;
      const h = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      bins[Math.floor((h * 60) / 10) % 36] += 1;
    }
  }
  const all = [120, 300, 180, 240, 60, 0];
  const allowed = all.filter((candidate) => avoidHues.every((hue) => hueDistance(candidate, hue) >= AVOID_HUE_DISTANCE));
  let best = 120, bestCount = Infinity;
  for (const candidate of allowed.length ? allowed : all) {
    let count = 0;
    for (let offset = -3; offset <= 3; offset += 1) count += bins[(candidate / 10 + offset + 36) % 36];
    if (count < bestCount) { best = candidate; bestCount = count; }
  }
  return hsvToHex(best, 0.85, 0.85);
}

function scaledSize(part: SheetPartSize, scale: number) {
  return { width: Math.max(1, Math.round(part.width * scale)), height: Math.max(1, Math.round(part.height * scale)) };
}

/** Shelf packing by scaled height; returns slots or null when the parts do not fit. */
function pack(parts: SheetPartSize[], scale: number, canvasWidth: number, canvasHeight: number, labelBand = 0, labels?: ReadonlyMap<string, string>): SheetSlot[] | null {
  const items = parts.map((part) => ({ part, ...scaledSize(part, scale) }))
    .sort((a, b) => b.height - a.height || b.width - a.width || compareText(a.part.regionName, b.part.regionName));
  const rows: SheetSlot[][] = [];
  let currentRow: SheetSlot[] = [];
  let x = SHEET_GUTTER, y = SHEET_GUTTER + labelBand, shelf = 0;
  for (const item of items) {
    if (item.width + 2 * SHEET_GUTTER > canvasWidth) return null;
    if (x + item.width + SHEET_GUTTER > canvasWidth) {
      if (currentRow.length) rows.push(currentRow);
      currentRow = [];
      y += shelf + SHEET_GUTTER + labelBand;
      x = SHEET_GUTTER;
      shelf = 0;
    }
    if (y + item.height + SHEET_GUTTER > canvasHeight) return null;
    const label = labelBand > 0 ? labels?.get(item.part.regionName) : undefined;
    currentRow.push({ regionName: item.part.regionName, x, y, width: item.width, height: item.height, ...(label ? { label } : {}) });
    x += item.width + SHEET_GUTTER;
    shelf = Math.max(shelf, item.height);
  }
  if (currentRow.length) rows.push(currentRow);
  // Distribute unused vertical canvas slack across inter-row gaps when label bands exist so
  // neighboring rows' text labels sit well clear of the row above even under mild model drift,
  // without shrinking part scale or changing slot fill ratios.
  if (labelBand > 0 && rows.length >= 2) {
    let usedBottom = 0;
    for (const row of rows) for (const s of row) usedBottom = Math.max(usedBottom, s.y + s.height);
    const slack = canvasHeight - SHEET_GUTTER - usedBottom;
    const extraPerGap = Math.min(64, Math.floor(slack / (rows.length - 1)));
    if (extraPerGap > 0) {
      for (let r = 1; r < rows.length; r += 1) {
        const shiftY = r * extraPerGap;
        for (const s of rows[r]) s.y += shiftY;
      }
    }
  }
  return rows.flat();
}

function fitGroup(parts: SheetPartSize[], labelBand = 0, labels?: ReadonlyMap<string, string>): { width: 1536 | 1024; height: 1024 | 1536; scale: number; slots: SheetSlot[] } {
  let best: { width: 1536 | 1024; height: 1024 | 1536; scale: number; slots: SheetSlot[] } | null = null;
  for (const [width, height] of CANVASES) {
    let low = 0.01, high = SHEET_MAX_SCALE;
    if (!pack(parts, low, width, height, labelBand, labels)) continue;
    if (pack(parts, high, width, height, labelBand, labels)) low = high;
    else for (let step = 0; step < 40; step += 1) { const mid = (low + high) / 2; if (pack(parts, mid, width, height, labelBand, labels)) low = mid; else high = mid; }
    let scale = Math.floor(low * 1000) / 1000;
    let slots = pack(parts, scale, width, height, labelBand, labels);
    while (!slots && scale > 0.001) { scale = Math.round((scale - 0.001) * 1000) / 1000; slots = pack(parts, scale, width, height, labelBand, labels); }
    if (slots && (!best || scale > best.scale)) best = { width, height, scale, slots };
  }
  if (!best) throw new Error('RESKIN_SHEET_PART_TOO_LARGE');
  return best;
}

function requiredScale(part: SheetPartSize, minShortSide: number): number {
  const long = Math.max(part.width, part.height), short = Math.min(part.width, part.height);
  const thinShortSide = Math.max(THIN_SHORT_SIDE, Math.floor(minShortSide / SHEET_MAX_SCALE));
  // Elongated or very thin parts (bow strings, straps) are judged by their long side:
  // no allowed scale gives them a minShortSide px short side, so splitting would only add requests.
  const thin = long / Math.max(1, short) > ELONGATED_RATIO || short <= thinShortSide;
  return minShortSide / Math.max(1, thin ? long : short);
}

function maxSingleScale(part: SheetPartSize, labelBand: number): number {
  let best = 0;
  for (const [width, height] of CANVASES) {
    best = Math.max(best, Math.min((width - 2 * SHEET_GUTTER) / part.width, (height - 2 * SHEET_GUTTER - labelBand) / part.height));
  }
  return Math.min(SHEET_MAX_SCALE, best);
}

function meetsDetail(parts: SheetPartSize[], scale: number, minShortSide = MIN_SHORT_SIDE, minScale = SHEET_MIN_SCALE): boolean {
  if (scale < minScale) return false;
  const thinShortSide = Math.max(THIN_SHORT_SIDE, Math.floor(minShortSide / SHEET_MAX_SCALE));
  return parts.every((part) => {
    const long = Math.max(part.width, part.height), short = Math.min(part.width, part.height);
    const thin = long / Math.max(1, short) > ELONGATED_RATIO || short <= thinShortSide;
    return (thin ? long : short) * scale >= minShortSide;
  });
}

/**
 * Splits parts into `count` balanced groups using greedy LPT (largest effective area first, assigned
 * to the lightest scale-compatible bin), accounting for gutter and label-band overhead.
 * Multi-part weapons are bundled as one indivisible unit so all weapon parts stay co-located on one sheet.
 */
function partition(parts: SheetPartSize[], count: number, labelBand = 0, minShortSide = MIN_SHORT_SIDE, maxSlotsPerSheet?: number): SheetPartSize[][] {
  if (count <= 1) return [parts.slice()];
  const slotCap = maxSlotsPerSheet && maxSlotsPerSheet > 0 ? Math.max(maxSlotsPerSheet, Math.ceil(parts.length / count)) : Infinity;
  const effectiveArea = (part: SheetPartSize) => (part.width + PARTITION_GUTTER_OVERHEAD) * (part.height + PARTITION_GUTTER_OVERHEAD + labelBand);
  const weapons = parts.filter((part) => part.weapon).sort((a, b) => effectiveArea(b) - effectiveArea(a) || compareText(a.regionName, b.regionName));
  const nonWeapons = parts.filter((part) => !part.weapon);
  const bundleWeapons = weapons.length > 1 && nonWeapons.length > 0;
  const units = (bundleWeapons ? nonWeapons : parts).map((part) => ({
    parts: [part],
    load: effectiveArea(part),
    key: part.regionName,
    maxScale: maxSingleScale(part, labelBand),
    minReq: requiredScale(part, minShortSide),
  }));
  if (bundleWeapons) {
    units.push({
      parts: weapons,
      load: weapons.reduce((sum, part) => sum + effectiveArea(part), 0),
      key: weapons[0].regionName,
      maxScale: Math.min(...weapons.map((part) => maxSingleScale(part, labelBand))),
      minReq: Math.max(...weapons.map((part) => requiredScale(part, minShortSide))),
    });
  }
  units.sort((a, b) => b.load - a.load || compareText(a.key, b.key));
  const groups: SheetPartSize[][] = Array.from({ length: count }, () => []);
  const loads = new Array<number>(count).fill(0);
  const maxScales = new Array<number>(count).fill(SHEET_MAX_SCALE);
  const minReqs = new Array<number>(count).fill(0);
  for (const unit of units) {
    let target = -1;
    for (let i = 0; i < count; i += 1) {
      if (groups[i].length + unit.parts.length > slotCap) continue;
      if (maxScales[i] < unit.minReq || unit.maxScale < minReqs[i]) continue;
      if (target < 0 || loads[i] < loads[target]) target = i;
    }
    if (target < 0) {
      for (let i = 0; i < count; i += 1) {
        if (groups[i].length + unit.parts.length > slotCap) continue;
        if (target < 0 || loads[i] < loads[target]) target = i;
      }
    }
    if (target < 0) {
      target = 0;
      for (let i = 1; i < count; i += 1) if (loads[i] < loads[target]) target = i;
    }
    groups[target].push(...unit.parts);
    loads[target] += unit.load;
    maxScales[target] = Math.min(maxScales[target], unit.maxScale);
    minReqs[target] = Math.max(minReqs[target], unit.minReq);
  }
  return groups.filter((group) => group.length);
}

export type PlanSheetsOptions = {
  labels?: ReadonlyMap<string, string>;
  labelBand?: number;
  minShortSide?: number;
  minScale?: number;
  maxSlotsPerSheet?: number;
};

export function planSheets(parts: SheetPartSize[], backgroundColor: string, maxSheets = SHEET_MAX_COUNT, options?: PlanSheetsOptions): SheetPlan[] {
  if (!parts.length) return [];
  const labels = options?.labels;
  const labelBand = labels?.size ? (options?.labelBand ?? LABEL_BAND_PX) : 0;
  const minShortSide = options?.minShortSide ?? MIN_SHORT_SIDE;
  const minScale = options?.minScale ?? SHEET_MIN_SCALE;
  const maxAllowed = Math.min(maxSheets, parts.length);
  const minCount = options?.maxSlotsPerSheet && options.maxSlotsPerSheet > 0
    ? Math.min(maxAllowed, Math.max(1, Math.ceil(parts.length / options.maxSlotsPerSheet)))
    : 1;
  let plans: SheetPlan[] = [];
  for (let count = minCount; count <= maxAllowed; count += 1) {
    const groups = partition(parts, count, labelBand, minShortSide, options?.maxSlotsPerSheet);
    const fitted = groups.map((group) => ({ group, fit: fitGroup(group, labelBand, labels) }));
    plans = fitted.map(({ group, fit }, sheetIndex) => ({
      sheetIndex, width: fit.width, height: fit.height, scale: fit.scale, backgroundColor, slots: fit.slots,
      ...(labelBand > 0 ? { labelBand } : {}),
      detailLossWarning: !meetsDetail(group, fit.scale, minShortSide, minScale),
    }));
    if (plans.every((plan) => !plan.detailLossWarning)) return plans;
  }
  return plans;
}

export type PlannedViewSheet = {
  plan: SheetPlan;
  viewGroupId?: string;
  viewKind?: TemplatePartView;
};

/**
 * Packs parts into view-isolated sheets whenever a template has 2+ distinct active camera views (`front`, `back`, `side_right`, `side_left`),
 * so back-view and side-view parts are NEVER mixed onto front-view sheets.
 * Sparse `local_variant` parts (e.g. expressions) stay bundled with the primary `'front'` view bucket to avoid wasting extra sheets.
 */
export function planSheetsByViewGroup(
  parts: SheetPartSize[],
  backgroundColor: string,
  maxSheetsTotal = SHEET_MAX_COUNT,
  options?: PlanSheetsOptions,
  regionViewMeta?: ReadonlyMap<string, { viewGroupId: string; view: TemplatePartView }>,
): PlannedViewSheet[] {
  if (!parts.length) return [];
  if (!regionViewMeta || regionViewMeta.size === 0) {
    return planSheets(parts, backgroundColor, maxSheetsTotal, options).map((plan) => ({ plan }));
  }

  const buckets = new Map<string, { viewGroupId: string; viewKind: TemplatePartView; parts: SheetPartSize[] }>();
  const primaryId = [...regionViewMeta.values()].find((v) => v.view === 'front')?.viewGroupId ?? 'front';

  for (const part of parts) {
    const meta = regionViewMeta.get(part.regionName);
    const effectiveView: TemplatePartView = !meta || meta.view === 'local_variant' ? 'front' : meta.view;
    const effectiveId = !meta || meta.view === 'local_variant' ? primaryId : meta.viewGroupId;
    const existing = buckets.get(effectiveId);
    if (existing) {
      existing.parts.push(part);
    } else {
      buckets.set(effectiveId, { viewGroupId: effectiveId, viewKind: effectiveView, parts: [part] });
    }
  }

  // Only a single active view bucket -> keep identical single-pool packing with zero extra sheet overhead.
  if (buckets.size <= 1) {
    const only = [...buckets.values()][0];
    return planSheets(parts, backgroundColor, maxSheetsTotal, options).map((plan) => ({
      plan,
      ...(only ? { viewGroupId: only.viewGroupId, viewKind: only.viewKind } : {}),
    }));
  }

  // Deterministic view order: front first, then side_right, side_left, back, then others.
  const viewRank = (v: TemplatePartView) => (v === 'front' ? 0 : v === 'side_right' ? 1 : v === 'side_left' ? 2 : v === 'back' ? 3 : 4);
  const orderedBuckets = [...buckets.values()].sort(
    (a, b) => viewRank(a.viewKind) - viewRank(b.viewKind) || compareText(a.viewGroupId, b.viewGroupId),
  );

  const out: PlannedViewSheet[] = [];
  let nextSheetIndex = 0;
  for (const bucket of orderedBuckets) {
    const bucketMax = Math.max(1, Math.min(maxSheetsTotal, bucket.parts.length));
    const bucketPlans = planSheets(bucket.parts, backgroundColor, bucketMax, options);
    for (const plan of bucketPlans) {
      out.push({
        plan: { ...plan, sheetIndex: nextSheetIndex },
        viewGroupId: bucket.viewGroupId,
        viewKind: bucket.viewKind,
      });
      nextSheetIndex += 1;
    }
  }
  return out;
}

export function renderSheet(plan: SheetPlan, originals: Map<string, RgbaImage>, placeholders?: Set<string>): RgbaImage {
  const [br, bg, bb] = parseHexColor(plan.backgroundColor);
  const sheet = createImage(plan.width, plan.height, [br, bg, bb, 255]);
  for (const slot of plan.slots) {
    const original = originals.get(slot.regionName);
    if (!original) throw new Error(`RESKIN_SHEET_ORIGINAL_MISSING:${slot.regionName}`);
    const resized = resizeRgba(original, slot.width, slot.height);
    const part = placeholders?.has(slot.regionName) ? renderFreePlaceholder(resized, plan.backgroundColor) : resized;
    for (let y = 0; y < slot.height; y += 1) for (let x = 0; x < slot.width; x += 1) {
      const from = (y * slot.width + x) * 4, to = ((slot.y + y) * plan.width + slot.x + x) * 4, alpha = part.rgba[from + 3];
      sheet.rgba[to] = Math.round((part.rgba[from] * alpha + br * (255 - alpha)) / 255);
      sheet.rgba[to + 1] = Math.round((part.rgba[from + 1] * alpha + bg * (255 - alpha)) / 255);
      sheet.rgba[to + 2] = Math.round((part.rgba[from + 2] * alpha + bb * (255 - alpha)) / 255);
    }
    if (slot.label && plan.labelBand) drawSlotLabel(sheet, slot, slot.label, plan.backgroundColor, plan.labelBand);
  }
  return sheet;
}

/** A result whose sides are off by more than this has another shape than the sheet that was sent. */
export const MAX_ASPECT_ERROR = 0.02;

/**
 * The plan and the result at one size. A result in more pixels than the sheet that was sent (2K, 4K) keeps them all, and the plan
 * is enlarged to it; one that is smaller or has another shape is brought to the plan's size.
 */
export function matchResult(plan: SheetPlan, result: RgbaImage): { plan: SheetPlan; result: RgbaImage } {
  const kx = result.width / plan.width, ky = result.height / plan.height;
  if (kx === 1 && ky === 1) return { plan, result };
  if (kx < 1 || ky < 1 || Math.abs(kx / ky - 1) > MAX_ASPECT_ERROR) return { plan, result: resizeRgba(result, plan.width, plan.height) };
  const slots = plan.slots.map((slot) => {
    const x = Math.round(slot.x * kx), y = Math.round(slot.y * ky);
    return { ...slot, x, y, width: Math.round((slot.x + slot.width) * kx) - x, height: Math.round((slot.y + slot.height) * ky) - y };
  });
  const labelBand = plan.labelBand ? Math.round(plan.labelBand * ky) : undefined;
  return { plan: { ...plan, width: result.width, height: result.height, ...(labelBand ? { labelBand } : {}), slots }, result };
}
