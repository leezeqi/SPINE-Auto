import type { Rect } from '../component-editor/cutSession.ts';
import { MAX_WORKING_PIXELS } from '../image-processing/workSource.ts';
import type { SliceOutputPart } from './slicePlanContracts.ts';
import type { BoardCompilation, BoardDraft, BoardItem, BoardRegion, BoardSource, BoardZone } from './referenceBoardContracts.ts';
export type * from './referenceBoardContracts.ts';

export const MAX_BOARD_ITEMS = 2000;
export const REFERENCE_BOARD_ALGORITHM_VERSION = 'reference-board-1' as const;
export const boardPageId = (layoutId: string, pageIndex: number): string => JSON.stringify([layoutId, 'page', pageIndex]);
export const boardRegionId = (layoutId: string, entryId: string): string => JSON.stringify([layoutId, 'entry', entryId]);

export function deriveBoardZone(part: Pick<SliceOutputPart, 'structurePath'>): BoardZone {
  const root = part.structurePath.split('/')[0];
  return root === 'head' || root === 'torso' || root === 'arm' || root === 'leg' ? root : 'outer';
}

export function createReferenceBoardDraft(layoutId: string, source: BoardSource, items: readonly BoardItem[], mode: BoardDraft['mode'] = 'body-expanded'): BoardDraft {
  return { layoutId, source: structuredClone(source), items: structuredClone([...items]), mode,
    width: 1024, height: 1024, view: 'front', margin: 24, gap: 16, padding: 12,
    rows: mode === 'body-expanded' ? 6 : 3, columns: mode === 'body-expanded' ? 6 : 3,
    paginationEnabled: false, selectedPageIds: [boardPageId(layoutId, 0)], regionOverrides: [] };
}

/** Proportions within the margin-inset canvas, fixed by reference-board-1. No anatomy is inferred from names. */
const ZONES: Record<string, Rect> = {
  head: { x: .32, y: .04, width: .36, height: .18 },
  torso: { x: .40, y: .25, width: .20, height: .35 },
  'arm-screen-left': { x: .15, y: .25, width: .20, height: .35 },
  'arm-screen-right': { x: .65, y: .25, width: .20, height: .35 },
  'leg-screen-left': { x: .35, y: .64, width: .13, height: .32 },
  'leg-screen-right': { x: .52, y: .64, width: .13, height: .32 },
  'outer-screen-left': { x: .02, y: .04, width: .10, height: .92 },
  'outer-screen-right': { x: .88, y: .04, width: .10, height: .92 },
};

/** Pure planning. Unselected pages remain in the plan; a disabled pagination switch arranges only page zero. */
export function compileReferenceBoard(draft: BoardDraft): BoardCompilation {
  const result: BoardCompilation = { algorithmVersion: REFERENCE_BOARD_ALGORITHM_VERSION,
    width: draft?.width, height: draft?.height, mappingAvailable: false, pages: [], regions: [], pageCount: 0,
    selectedPageIds: [], unarranged: [], duplicateBindings: [], issues: [] };
  if (!validDraft(draft)) {
    result.issues.push({ code: 'invalid-input', message: '排板输入无效；请检查清单身份、尺寸、分页和数值设置（最多 2000 件）。' });
    return result;
  }
  const items = new Map(draft.items.map(item => [item.entryId, item]));
  if (draft.mode === 'list-only') { result.unarranged = draft.items.map(item => item.entryId); return result; }
  const capacity = draft.rows * draft.columns;
  result.pageCount = Math.ceil(draft.items.length / capacity);
  for (let pageIndex = 0; pageIndex < result.pageCount; pageIndex++) {
    const batch = draft.items.slice(pageIndex * capacity, (pageIndex + 1) * capacity);
    const pageId = boardPageId(draft.layoutId, pageIndex), arranged = draft.paginationEnabled || pageIndex === 0;
    result.pages.push({ pageId, pageIndex, entryIds: batch.map(item => item.entryId), regionIds: [], arranged });
    if (!arranged) continue;
    const placements = draft.mode === 'spaced-grid'
      ? batch.map((item, i) => ({ item, rect: gridCell({ x: draft.margin, y: draft.margin, width: draft.width - 2 * draft.margin, height: draft.height - 2 * draft.margin }, draft.rows, draft.columns, draft.gap, i) }))
      : bodyPlacements(draft, batch);
    for (const { item, rect } of placements) result.regions.push(makeRegion(boardRegionId(draft.layoutId, item.entryId), pageId, item, rect, draft));
  }
  const knownPages = new Map(result.pages.map(page => [page.pageId, page]));
  result.selectedPageIds = draft.paginationEnabled
    ? result.pages.filter(page => draft.selectedPageIds.includes(page.pageId)).map(page => page.pageId)
    : result.pages.slice(0, 1).map(page => page.pageId);
  if (draft.paginationEnabled && draft.selectedPageIds.some(id => !knownPages.has(id))) {
    result.issues.push({ code: 'invalid-input', message: '所选页已不在当前分页内，请重新选择本次页码。' });
  }
  const allDefaultIds = new Set(draft.items.map(item => boardRegionId(draft.layoutId, item.entryId)));
  const regions = new Map(result.regions.map(region => [region.regionId, region]));
  for (const override of draft.regionOverrides) {
    const existing = regions.get(override.regionId);
    // Overrides on disabled later pages remain saved in the draft and resume when pagination is enabled.
    if (!existing && allDefaultIds.has(override.regionId)) continue;
    if (override.removed) { regions.delete(override.regionId); continue; }
    const pageId = override.pageId ?? existing?.pageId;
    if (!pageId || !knownPages.has(pageId)) {
      result.issues.push({ code: 'invalid-input', message: '区域需要当前布局中的有效页码。', regionId: override.regionId }); continue;
    }
    if (!knownPages.get(pageId)!.arranged) { regions.delete(override.regionId); continue; }
    const rect = override.rect ?? existing?.rect;
    if (!rect) { result.issues.push({ code: 'invalid-geometry', message: '新增占位区域需要像素矩形。', regionId: override.regionId }); continue; }
    const entryId = override.entryId === undefined ? existing?.entryId ?? null : override.entryId;
    if (entryId !== null && !items.has(entryId)) {
      result.issues.push({ code: 'unknown-binding', message: '区域关联的部件不在本次清单中。', regionId: override.regionId }); continue;
    }
    regions.set(override.regionId, makeRegion(override.regionId, pageId, entryId === null ? null : items.get(entryId)!, roundRect(rect), draft));
  }
  result.regions = [...regions.values()];
  const placed = new Set<string>(), bindings = new Map<string, string[]>();
  for (const region of result.regions) {
    knownPages.get(region.pageId)!.regionIds.push(region.regionId);
    if (!validRect(region.rect, draft.width, draft.height) || !inside(region.imageRect, region.rect)) {
      result.issues.push({ code: 'invalid-geometry', message: '区域或内留白没有有效像素空间，请调整尺寸、格距或容量。', regionId: region.regionId });
    }
    if (region.entryId !== null) {
      placed.add(region.entryId);
      const partId = items.get(region.entryId)!.projectPartId;
      const list = bindings.get(partId) ?? []; list.push(region.regionId); bindings.set(partId, list);
    }
  }
  result.unarranged = draft.items.filter(item => !placed.has(item.entryId)).map(item => item.entryId);
  result.duplicateBindings = [...bindings].filter(([, ids]) => ids.length > 1).map(([projectPartId, regionIds]) => ({ projectPartId, regionIds }));
  result.mappingAvailable = result.issues.length === 0 && result.regions.some(region => region.entryId !== null);
  return result;
}

function makeRegion(regionId: string, pageId: string, item: BoardItem | null, rect: Rect, draft: BoardDraft): BoardRegion {
  const imageRect = roundRect({ x: rect.x + draft.padding, y: rect.y + draft.padding, width: rect.width - draft.padding * 2, height: rect.height - draft.padding * 2 });
  const source = item?.reference?.source;
  const scale = source ? Math.min(imageRect.width / source.width, imageRect.height / source.height) : 0;
  return { regionId, pageId, entryId: item?.entryId ?? null, rect: { ...rect },
    relativeRect: { x: rect.x / draft.width, y: rect.y / draft.height, width: rect.width / draft.width, height: rect.height / draft.height },
    imageRect, reference: item?.reference ? structuredClone(item.reference) : null,
    sourceToLayoutMatrix: source ? { a: scale, b: 0, c: 0, d: scale, tx: imageRect.x + (imageRect.width - source.width * scale) / 2, ty: imageRect.y + (imageRect.height - source.height * scale) / 2 } : null };
}

function bodyPlacements(draft: BoardDraft, batch: BoardItem[]): Array<{ item: BoardItem; rect: Rect }> {
  const grouped = new Map<string, BoardItem[]>(); let centerOuter = 0;
  for (const item of batch) {
    let key: string = item.zone;
    if (item.zone === 'arm' || item.zone === 'leg' || item.zone === 'outer') {
      const zone = item.side === 'center' ? 'outer' : item.zone;
      const left = item.side === 'center' ? centerOuter++ % 2 === 0 : (item.side === 'left') === (draft.view === 'back');
      key = `${zone}-screen-${left ? 'left' : 'right'}`;
    }
    const list = grouped.get(key) ?? []; list.push(item); grouped.set(key, list);
  }
  const locations = new Map<string, Rect>();
  for (const [key, items] of grouped) {
    const zone = ZONES[key]!;
    const frame = roundRect({ x: draft.margin + zone.x * (draft.width - 2 * draft.margin), y: draft.margin + zone.y * (draft.height - 2 * draft.margin),
      width: zone.width * (draft.width - 2 * draft.margin), height: zone.height * (draft.height - 2 * draft.margin) });
    // Torso and limb segments keep their anatomical top-to-bottom order.
    const verticalSegments = key === 'torso' || key.startsWith('arm-') || key.startsWith('leg-');
    const columns = verticalSegments ? 1 : Math.min(items.length, Math.max(1, Math.ceil(Math.sqrt(items.length * frame.width / frame.height))));
    const rows = Math.ceil(items.length / columns);
    items.forEach((item, i) => locations.set(item.entryId, gridCell(frame, rows, columns, draft.gap, i)));
  }
  return batch.map(item => ({ item, rect: locations.get(item.entryId)! }));
}

function gridCell(frame: Rect, rows: number, columns: number, gap: number, index: number): Rect {
  const w = (frame.width - (columns - 1) * gap) / columns, h = (frame.height - (rows - 1) * gap) / rows;
  return roundRect({ x: frame.x + index % columns * (w + gap), y: frame.y + Math.floor(index / columns) * (h + gap), width: w, height: h });
}
function roundRect(rect: Rect): Rect {
  const x = Math.round(rect.x), y = Math.round(rect.y);
  return { x, y, width: Math.round(rect.x + rect.width) - x, height: Math.round(rect.y + rect.height) - y };
}
function validRect(rect: Rect, width: number, height: number): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 && rect.x + rect.width <= width && rect.y + rect.height <= height;
}
function inside(inner: Rect, outer: Rect): boolean {
  return inner.width > 0 && inner.height > 0 && inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 4096 && !value.includes('\0');
const integer = (value: unknown, min = 0, max = 16_000_000): value is number => Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
function validDraft(draft: BoardDraft): boolean {
  if (!draft || !text(draft.layoutId) || !draft.source || !integer(draft.source.version, 1)
    || (draft.source.kind === 'slice' ? !text(draft.source.planId) : draft.source.kind !== 'export' || !text(draft.source.manifestId))) return false;
  if (!['body-expanded', 'spaced-grid', 'list-only'].includes(draft.mode) || !['front', 'back'].includes(draft.view)
    || !integer(draft.width, 1) || !integer(draft.height, 1) || draft.width * draft.height > MAX_WORKING_PIXELS
    || !integer(draft.margin) || !integer(draft.gap) || !integer(draft.padding) || !integer(draft.rows, 1, 2000) || !integer(draft.columns, 1, 2000)
    || typeof draft.paginationEnabled !== 'boolean' || !Array.isArray(draft.selectedPageIds) || !draft.selectedPageIds.every(text) || new Set(draft.selectedPageIds).size !== draft.selectedPageIds.length) return false;
  if (!Array.isArray(draft.items) || draft.items.length > MAX_BOARD_ITEMS || new Set(draft.items.map(item => item?.entryId)).size !== draft.items.length) return false;
  if (!draft.items.every(item => item && text(item.entryId) && text(item.projectPartId) && text(item.partName)
    && ['head', 'torso', 'arm', 'leg', 'outer'].includes(item.zone) && ['center', 'left', 'right'].includes(item.side)
    && (item.structurePath === null || text(item.structurePath)) && (item.original === null || typeof item.original === 'object')
    && (item.reference === null || validSource(item.reference?.source)))) return false;
  return Array.isArray(draft.regionOverrides) && draft.regionOverrides.length <= MAX_BOARD_ITEMS * 2
    && new Set(draft.regionOverrides.map(override => override?.regionId)).size === draft.regionOverrides.length
    && draft.regionOverrides.every(override => override && text(override.regionId) && (override.pageId === undefined || text(override.pageId))
      && (override.entryId === undefined || override.entryId === null || text(override.entryId)) && (override.removed === undefined || typeof override.removed === 'boolean')
      && (override.rect === undefined || !!override.rect && [override.rect.x, override.rect.y, override.rect.width, override.rect.height].every(Number.isFinite)));
}
function validSource(source: unknown): boolean {
  if (!source || typeof source !== 'object') return false;
  const value = source as Record<string, unknown>;
  return text(value.imageId) && typeof value.pixelHash === 'string' && /^sha256-[a-f0-9]{64}$/.test(value.pixelHash)
    && integer(value.width, 1) && integer(value.height, 1) && value.width * value.height <= MAX_WORKING_PIXELS;
}
