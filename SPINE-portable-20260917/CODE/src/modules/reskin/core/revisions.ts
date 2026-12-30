// Step-by-step reskin: which version of each part is shown, how a repaint of chosen parts is laid
// out, and how a run is resumed. Pure module: no DOM, no bare package imports.
import type {
  ReskinLastRepaint, ReskinRequest, ReskinRunRecord, RgbaImage, SheetPlan, TemplateAtlasRegion,
} from './contracts.ts';
import { writePartIntoPage } from './atlasPage.ts';
import { cloneImage } from './image.ts';
import type { ReskinWarning } from './pipeline.ts';
import { pickBackgroundColor, planSheets, type PlanSheetsOptions, type SheetPartSize } from './sheet.ts';

/** The template's own picture of a part. */
export const ORIGINAL_VERSION = -1;

export const producedRegionsOf = (request: ReskinRequest): string[] => (
  request.producedRegions ?? request.plan.slots.map((slot) => slot.regionName)
);

const hasRegion = (request: ReskinRequest, regionName: string) => (
  request.producedRegions
    ? request.producedRegions.includes(regionName)
    : request.plan.slots.some((slot) => slot.regionName === regionName)
);
/** Received and usable as a version: a weapon request only when a weapon was cut out of it. */
const usable = (request: ReskinRequest) => request.status === 'received' && (request.kind !== 'weapon' || Boolean(request.weapon));
const inFlight = (request: ReskinRequest) => request.status === 'pending' || request.status === 'sent';

/** The last design request that came back, or null: the design sheet the user would approve. */
export function latestDesign(requests: ReskinRequest[]): number | null {
  for (let index = requests.length - 1; index >= 0; index -= 1) if (requests[index].kind === 'design' && requests[index].status === 'received') return index;
  return null;
}

/** The last protagonist pose image (`trackRole !== 'companion-pose'`) that came back for this design sheet (or without one when `design` is null), or null. */
export function latestPose(requests: readonly ReskinRequest[], design: number | null | undefined): number | null {
  const target = design ?? null;
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const req = requests[index];
    const isStandaloneSecondaryView = Boolean(req.viewKind && req.viewKind !== 'front' && !req.multiViewPanels?.length);
    if (
      req.kind === 'pose'
      && req.trackRole !== 'companion-pose'
      && !isStandaloneSecondaryView
      && req.status === 'received'
      && (req.design ?? null) === target
    ) {
      return index;
    }
  }
  return null;
}

/** The last companion pose image (`trackRole === 'companion-pose'`) for `assetId` (and optional `design`), or null. */
export function latestCompanionPose(
  requests: readonly ReskinRequest[],
  assetId: string,
  design?: number | null,
): number | null;
export function latestCompanionPose(
  requests: readonly ReskinRequest[],
  design: number | null | undefined,
  assetId: string,
): number | null;
export function latestCompanionPose(
  requests: readonly ReskinRequest[],
  arg2: string | number | null | undefined,
  arg3?: string | number | null,
): number | null {
  const assetFirst = typeof arg2 === 'string';
  const assetId = assetFirst ? arg2 : (arg3 as string);
  const filterByDesign = assetFirst ? arg3 !== undefined : true;
  const targetDesign = assetFirst ? (arg3 as number | null | undefined ?? null) : (arg2 ?? null);
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const req = requests[index];
    if (
      req.kind === 'pose'
      && req.trackRole === 'companion-pose'
      && req.trackEntityId === assetId
      && req.status === 'received'
      && (!filterByDesign || (req.design ?? null) === targetDesign)
    ) {
      return index;
    }
  }
  return null;
}

/** Group number of the latest `kind === 'sheet'` wave (0 when no sheets exist yet or single-round run). */
export function latestSheetGroup(requests: ReskinRequest[]): number {
  let latest = -1;
  for (const request of requests) if (request.kind === 'sheet' && request.group > latest) latest = request.group;
  return latest < 0 ? 0 : latest;
}

/** Group number of the latest `kind === 'sheet'` wave whose sheets all succeeded, or null if none completed yet. */
export function latestCompletedSheetGroup(requests: ReskinRequest[]): number | null {
  const groups = [...new Set(requests.filter((request) => request.kind === 'sheet').map((request) => request.group))].sort((a, b) => b - a);
  for (const group of groups) {
    const sheets = requests.filter((request) => request.kind === 'sheet' && request.group === group);
    if (sheets.length > 0 && sheets.every((request) => request.status === 'received')) return group;
  }
  return null;
}

/** True when `group` belongs to a full-sheet generation wave (has at least one `sheet` request in that group). */
export function isSheetWaveGroup(requests: ReskinRequest[], group: number): boolean {
  return requests.some((request) => request.kind === 'sheet' && request.group === group);
}

/** Next unused request group number (0 for the very first sheet wave when no sheet/weapon/repaint/exploded exists, else max + 1). */
export function nextSheetWaveGroup(requests: ReskinRequest[]): number {
  if (!requests.some((request) => request.kind === 'sheet' || request.kind === 'repaint' || request.kind === 'weapon' || request.kind === 'exploded')) return 0;
  return Math.max(0, ...requests.map((request) => request.group)) + 1;
}

/** True when a non-legacy run already has a completed sheet wave and picked parts, so earlier steps can be re-edited non-destructively. */
export function hasCompletedGeneration(record: Pick<ReskinRunRecord, 'requests' | 'picks' | 'sheetCount'>): boolean {
  return !isLegacyRun(record as ReskinRunRecord) && Object.keys(record.picks).length > 0 && latestCompletedSheetGroup(record.requests) !== null;
}

/** [-1, …indexes of received requests that drew this part], ascending. */
export function versionsOf(requests: ReskinRequest[], regionName: string): number[] {
  const versions = [ORIGINAL_VERSION];
  requests.forEach((request, index) => { if (usable(request) && hasRegion(request, regionName)) versions.push(index); });
  return versions;
}

/** Every drawn part shows its latest usable version (a new-shape weapon comes after the sheets, so it wins when there is one). */
export function defaultPicks(requests: ReskinRequest[]): Record<string, number> {
  const picks: Record<string, number> = {};
  requests.forEach((request, index) => {
    if (usable(request)) for (const regionName of producedRegionsOf(request)) picks[regionName] = index;
  });
  return picks;
}

export function pickRequest(picks: Record<string, number>, requestIndex: number, regions: string[]): Record<string, number> {
  const next = { ...picks };
  for (const region of regions) next[region] = requestIndex;
  return next;
}

/** Remembers what the chosen parts showed before a repaint, so it can be undone as one step. */
export function beginRepaint(picks: Record<string, number>, regions: string[], group: number): ReskinLastRepaint {
  return { group, before: Object.fromEntries(regions.map((region) => [region, picks[region] ?? ORIGINAL_VERSION])) };
}

export function undoRepaint(picks: Record<string, number>, last: ReskinLastRepaint): Record<string, number> {
  return { ...picks, ...last.before };
}

/** Parts that currently show a version from the latest repaint. */
export function recentlyRepainted(record: Pick<ReskinRunRecord, 'requests' | 'picks' | 'lastRepaint'>): string[] {
  const last = record.lastRepaint;
  if (!last) return [];
  return Object.keys(last.before).filter((region) => record.requests[record.picks[region]]?.group === last.group);
}

/** Colour words a note may ask for, with their hue in degrees; several words share a hue. */
const HUE_WORDS: Array<[string, number]> = [
  ['红', 0], ['橙', 30], ['棕', 30], ['褐', 30], ['金', 45], ['黄', 60], ['绿', 120], ['青', 180], ['蓝', 220], ['紫', 280], ['粉', 330],
];

export function hueWordsIn(note: string): number[] {
  const hues: number[] = [];
  for (const [word, hue] of HUE_WORDS) if (note.includes(word) && !hues.includes(hue)) hues.push(hue);
  return hues;
}

/**
 * Lays out only the chosen parts. The background avoids the parts' current colours, the user's
 * picture and any colour the note asks for, so a repaint into that colour is not cut away.
 */
export function planRepaint(input: { sizes: SheetPartSize[]; selected: string[]; avoidImages: RgbaImage[]; note: string; maxSheets?: number; sheetOptions?: PlanSheetsOptions; backgroundColor?: string }): { background: string; plans: SheetPlan[] } {
  const selected = new Set(input.selected);
  const background = input.backgroundColor ?? pickBackgroundColor(input.avoidImages, hueWordsIn(input.note));
  return { background, plans: planSheets(input.sizes.filter((size) => selected.has(size.regionName)), background, input.maxSheets, input.sheetOptions) };
}

/**
 * The style reference for a repaint: the first-generation sheet holding most of the chosen parts,
 * with those parts left out so the model cannot copy the version the user rejected.
 * Null when nothing would be left on it.
 */
export function anchorPlan(sheetPlans: SheetPlan[], selected: string[], background: string): SheetPlan | null {
  const chosen = new Set(selected);
  // Only sheets with something left on them can show the style; a fully chosen sheet is skipped.
  let best: { plan: SheetPlan; count: number; slots: SheetPlan['slots'] } | null = null;
  for (const plan of sheetPlans) {
    const slots = plan.slots.filter((slot) => !chosen.has(slot.regionName));
    const count = plan.slots.length - slots.length;
    if (slots.length && (!best || count > best.count)) best = { plan, count, slots };
  }
  return best ? { ...best.plan, backgroundColor: background, slots: best.slots } : null;
}

const WEAPON_CLAUSE_PATTERN = /武器|手持|手里拿|手上拿|拿着|握着|持着|佩剑|配剑|剑鞘|刀鞘|武器图|毛笔|拂尘|盾牌|匕首|法宝|短刀|大刀|双刀|长刀|长枪|长矛|长剑|短剑|重剑|巨剑|弓箭|方天画戟|法杖|木杖|铁棍|长棍|折扇|团扇|扇子|(?<!眉)刀(?!眉)|剑(?!眉)|枪|矛|戟|斧|锤|鞭|杖|棍|弓|盾|\b(?:weapon|sword|blade|scabbard|sheath|dagger|spear|lance|halberd|axe|hammer|whip|staff|bow|arrow|fan|brush|shield)s?\b/iu;
const FOLLOW_UP_NEGATION_PATTERN = /^(?:不是|改成|换成|不要|别用|别画|去掉这个|替换这个|instead\b|not\b)/iu;
const IMAGE_INDEX_REF_PATTERN = /(?:第\s*[一二三四两1-4]\s*张|图\s*[一二三四1-4]|(?:左|右|上|下)(?:边|侧)?(?:那|这)?一张|(?:左|右|上|下)(?:边|侧)?(?:那|这)张|(?:左|右)图|\b(?:first|second|third|fourth)\s+(?:image|pic|picture)\b|\bimage\s*[1-4]\b)/iu;
const CHARACTER_KEEP_PATTERN = /袖|衣|裙|袍|裤|鞋|靴|帽|冠|发|脸|眼|眉|嘴|鼻|胡|疤|肤|色|肩|甲|腰|饰|头|身|手|脚|表情|笑|爪|飘带|符|hair|face|eye|brow|mouth|nose|beard|scar|skin|cloth|robe|sleeve|armor|armour|belt|shoe|boot|hat|expression|smile|claw/iu;

/** Keeps non-weapon appearance notes from the approved design sheet when prompting the weaponless pose step, dropping cross-step image-index references ("第一张/第二张") whose meaning flips when the template becomes Image 1. */
export function poseDesignNote(designNote: string): string {
  const trimmed = designNote.trim();
  if (!trimmed) return '';
  const sentences = trimmed.split(/[。！？；;\n]+/u).map((part) => part.trim()).filter(Boolean);
  const kept: string[] = [];
  for (const sentence of sentences) {
    const clauses = sentence.split(/[，,]+/u).map((part) => part.trim()).filter(Boolean);
    let droppedPrev = false;
    for (const clause of clauses) {
      const isWeapon = WEAPON_CLAUSE_PATTERN.test(clause);
      const isImageIndex = IMAGE_INDEX_REF_PATTERN.test(clause);
      const isWeaponFollowUp = droppedPrev && FOLLOW_UP_NEGATION_PATTERN.test(clause) && !CHARACTER_KEEP_PATTERN.test(clause);
      if (isWeapon || isImageIndex || isWeaponFollowUp) { droppedPrev = true; continue; }
      droppedPrev = false;
      kept.push(clause);
    }
  }
  return kept.join('，');
}

export function repaintPrompt(userPrompt: string, note: string): string {
  const change = note.trim() ? `这次只重画这几个部件，修改要求：${note.trim()}` : '这次只重画这几个部件，按原来的要求再画一次。';
  return [userPrompt.trim(), change].filter(Boolean).join(' ');
}

/** The template page with each chosen part written in; every other region keeps the template's pixels. */
export function composePage(pagePma: RgbaImage, regions: Map<string, TemplateAtlasRegion>, chosen: Map<string, RgbaImage>): RgbaImage {
  const page = cloneImage(pagePma);
  for (const [regionName, image] of chosen) {
    const region = regions.get(regionName);
    if (!region) throw new Error(`RESKIN_REGION_MISSING:${regionName}`);
    writePartIntoPage(page, region, image);
  }
  return page;
}

export function summarizeWarnings(sheetPlans: SheetPlan[], picked: Array<{ suspect: boolean; aspectMismatch: boolean; touchesEdge?: boolean }>): ReskinWarning[] {
  const warnings: ReskinWarning[] = [];
  if (sheetPlans.some((plan) => plan.detailLossWarning)) warnings.push('detail-loss');
  if (picked.some((part) => part.aspectMismatch)) warnings.push('aspect-mismatch');
  if (picked.filter((part) => part.suspect).length * 2 > picked.length) warnings.push('many-suspect');
  if (picked.some((part) => part.touchesEdge)) warnings.push('weapon-cropped');
  return warnings;
}

/**
 * Cancelling before the active sheet wave is complete stops that wave; afterwards only the repaint. On the
 * design and pose steps only the request in flight stops once a design sheet was drawn: it was paid for.
 */
export function cancelScope(requests: ReskinRequest[]): 'run' | 'repaint' {
  const activeWave = latestSheetGroup(requests);
  return requests.some((request) => (request.kind === 'sheet' && request.group === activeWave && request.status !== 'received' && request.status !== 'cancelled')
    || (request.kind === 'weapon' && request.group === activeWave && isSheetWaveGroup(requests, activeWave) && inFlight(request))
    || (request.kind === 'design' && inFlight(request) && latestDesign(requests) === null)) ? 'run' : 'repaint';
}

/** Something already came back (and was paid for), or the user gave a picture for a step: a later request that fails or is cancelled must not end the run. */
export function hasPaidResult(requests: ReskinRequest[]): boolean {
  return requests.some((request) => request.status === 'received');
}

/** The active sheet wave's requests that have no result, as if never sent: 开始生成 sends just these. Returns their indexes. */
export function unsendUnfinished(requests: ReskinRequest[]): number[] {
  const activeWave = latestSheetGroup(requests);
  const waveHasSheets = isSheetWaveGroup(requests, activeWave);
  return requests.flatMap((request, index) => {
    if (request.status === 'received' || request.group !== activeWave || !(request.kind === 'sheet' || (request.kind === 'weapon' && waveHasSheets))) return [];
    request.status = 'pending'; request.operationId = null; request.finalPrompt = null; request.errorCode = null;
    return [index];
  });
}

/**
 * What a reload finds: requests whose result is stored but not yet applied, requests still at the
 * Host, and requests that were never sent (and so must not be sent by resuming).
 */
export function resumePlan(requests: ReskinRequest[], hasResult: (index: number) => boolean): { apply: number[]; receive: number[]; unsentSheets: number[]; unsentRepaints: number[]; unsentWeapons: number[]; unsentDesigns: number[]; unsentPoses: number[]; unsentExploded: number[] } {
  const plan = { apply: [] as number[], receive: [] as number[], unsentSheets: [] as number[], unsentRepaints: [] as number[], unsentWeapons: [] as number[], unsentDesigns: [] as number[], unsentPoses: [] as number[], unsentExploded: [] as number[] };
  requests.forEach((request, index) => {
    const sent = request.status === 'sent' || (request.status === 'pending' && request.operationId !== null);
    if (sent) (hasResult(index) ? plan.apply : plan.receive).push(index);
    else if (request.status === 'pending') ({ sheet: plan.unsentSheets, weapon: plan.unsentWeapons, design: plan.unsentDesigns, pose: plan.unsentPoses, repaint: plan.unsentRepaints, exploded: plan.unsentExploded })[request.kind].push(index);
  });
  return plan;
}

/** A stored record as read back: records made before step-by-step confirmation lack the newer fields. */
export type StoredReskinRunRecord = Omit<ReskinRunRecord, 'checkpoint' | 'requests' | 'picks' | 'lastRepaint'>
  & Partial<Pick<ReskinRunRecord, 'checkpoint' | 'requests' | 'picks' | 'lastRepaint'>>;

export function normalizeRun(record: StoredReskinRunRecord): ReskinRunRecord {
  return { ...record, checkpoint: record.checkpoint ?? null, requests: record.requests ?? [], picks: record.picks ?? {}, lastRepaint: record.lastRepaint ?? null };
}

/** Made before requests were recorded: it can be opened and downloaded, not edited. */
export function isLegacyRun(record: ReskinRunRecord): boolean {
  return record.requests.length === 0 && record.sheetCount > 0;
}

/**
 * Rebuilds the request list of a legacy run that was still receiving when the page changed.
 * Every sent sheet comes back as 'sent', also ones the legacy run had received: their stored result
 * still has to be cut into part versions, which resumePlan's apply list does.
 */
export function migrateLegacyRequests(record: ReskinRunRecord, sheetPlans: SheetPlan[]): ReskinRequest[] {
  return sheetPlans.map((plan, index) => {
    const operationId = record.operationIds?.[index] || null;
    return {
      kind: 'sheet', group: 0, plan, note: '', operationId, finalPrompt: record.finalPrompts?.[index] ?? null,
      status: operationId ? 'sent' : 'pending', errorCode: null, suspects: [], aspectMismatch: false,
    };
  });
}
