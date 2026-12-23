import type { SourceKey } from '../image-processing/workSource';
import type { TemplateAtlasRegion, TemplateAttachmentUse } from '../template-index/staticTemplateContracts.ts';

export type { SourceKey } from '../image-processing/workSource';
export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Matrix = { a: number; b: number; c: number; d: number; tx: number; ty: number };
export type CutSource = { key: SourceKey; rgba: Uint8ClampedArray; alphaMode: 'straight' };
export type KeepMask = { source: SourceKey; kind: 'retention'; data: Uint8Array };
export type SelectionGeometry = { source: SourceKey; kind: 'selection-geometry'; data: Uint8Array };
export type OriginalPartBinding = {
  templateId: string; templateVersion: string; originalPartId: string;
  originalRelativePath: string | null; originalBaseName: string; state: string | null;
  runtimeSetId?: string;
  region?: TemplateAtlasRegion;
  attachmentUses?: TemplateAttachmentUse[];
  blendMode?: 'normal' | 'additive' | 'multiply' | 'screen' | null;
  drawOrder?: number | null;
};
/** A null file path describes a real atlas region, never an invented images/ path. */
export function validateOriginalPartBinding(original: OriginalPartBinding): void {
  const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && !/[\u0000-\u001f]/.test(value);
  const path = (value: unknown) => text(value) && !/^(?:[\\/]|[A-Za-z]:)/.test(value) && value.replace(/\\/g, '/').split('/').every(p => p && p !== '.' && p !== '..');
  const blend = (value: unknown) => value === null || ['normal', 'additive', 'multiply', 'screen'].includes(value as string);
  const integer = (value: unknown, min: number) => Number.isSafeInteger(value) && (value as number) >= min;
  if (!original || ![original.templateId, original.templateVersion, original.originalPartId, original.originalBaseName].every(text) ||
    !(original.state === null || text(original.state)) ||
    !(original.originalRelativePath === null || path(original.originalRelativePath)) ||
    (original.blendMode !== undefined && !blend(original.blendMode)) ||
    (original.drawOrder !== undefined && original.drawOrder !== null && !integer(original.drawOrder, 0))) throw new Error('原件身份或来源无效。');
  const hasAtlas = original.runtimeSetId !== undefined || original.region !== undefined || original.attachmentUses !== undefined || original.originalRelativePath === null;
  if (!hasAtlas) return;
  const r = original.region;
  if (!text(original.runtimeSetId) || !r || !text(r.name) || !path(r.pageName) ||
    ![r.x, r.y].every(v => integer(v, 0)) ||
    ![r.width, r.height, r.packedWidth, r.packedHeight, r.originalWidth, r.originalHeight].every(v => integer(v, 1)) ||
    ![r.offsetX, r.offsetY].every(v => integer(v, 0)) || ![0, 2, 4, 6].includes(r.textureRotate) ||
    !Array.isArray(original.attachmentUses) || original.attachmentUses.some(u =>
      !u || ![u.attachmentUseId, u.skinName, u.slotName, u.attachmentName, u.attachmentPath, u.kind].every(text) ||
      !integer(u.slotIndex, 0) || !integer(u.drawOrder, 0) || !blend(u.blendMode))) throw new Error('原件必须保留完整的真实图集来源。');
  const turned = r.textureRotate === 2 || r.textureRotate === 6;
  if (r.packedWidth !== (turned ? r.height : r.width) || r.packedHeight !== (turned ? r.width : r.height) || r.offsetX + r.width > r.originalWidth || r.offsetY + r.height > r.originalHeight) throw new Error('原件图集裁边或旋转尺寸无效。');
}
export type PartBinding = {
  projectId: string; projectPartId: string; partName: string;
  state: string | null; original: OriginalPartBinding | null;
};
export type MappedPart = {
  targetSource: SourceKey; layoutSourceImageId: string; layoutVersion: number | null;
  layoutId?: string | null;
  pageId?: string | null;
  applicationId?: string;
  applicationVersion?: number;
  layoutKind?: 'manual' | 'reference-board';
  regionId: string; binding: PartBinding; relativeRect: Rect;
  referencePlacement?: { sourceSize: { width: number; height: number }; sourceToLayoutMatrix: Matrix };
};
export type Anchor = { id: string; adjacentPartId: string | null; sourcePoint: Point; confirmed: boolean };
export type CutSnapshot = {
  source: SourceKey; editRevision: number; binding: PartBinding | null;
  mask: KeepMask; cropMode: 'rect' | 'selection'; geometry: SelectionGeometry | null;
  cropRect: Rect | null; mappedPart: MappedPart | null;
  contentReview: 'unreviewed' | 'confirmed'; anchors: Anchor[];
  restoreRotation: 0 | 90 | 180 | 270;
  padding: { left: number; top: number; right: number; bottom: number };
};
export type PartOutput = {
  source: SourceKey; editRevision: number; binding: PartBinding | null;
  png: Blob; width: number; height: number; cropRect: Rect;
  cropMode: CutSnapshot['cropMode']; mappedPart: MappedPart | null;
  contentReview: CutSnapshot['contentReview']; padding: CutSnapshot['padding'];
  sourceToOutputMatrix: Matrix; anchors: Array<Anchor & { outputPoint: Point }>;
  pixelHash: string;
};
export type CropResult = { kind: 'output'; output: PartOutput } | { kind: 'no-selection' };
export type CutPurpose = 'whole-image' | 'component';
export type CutRequestKey = { draftId: string; source: SourceKey; editRevision: number };

export function sameSource(a: SourceKey, b: SourceKey): boolean {
  return (a.kind ?? 'image') === (b.kind ?? 'image')
    && (a.kind !== 'working-version' || (b.kind === 'working-version' && a.documentId === b.documentId && a.workingVersionId === b.workingVersionId))
    && a.imageId === b.imageId && a.pixelHash === b.pixelHash && a.width === b.width && a.height === b.height;
}

/** Clone before yielding to a worker or storage; the editor retains its own arrays. */
export function cloneCutSnapshot(snapshot: CutSnapshot): CutSnapshot {
  return structuredClone(snapshot);
}

export function createCutSnapshot(source: SourceKey, purpose: CutPurpose): CutSnapshot {
  const whole = purpose === 'whole-image';
  return {
    source: { ...source }, editRevision: 0, binding: null,
    mask: { source: { ...source }, kind: 'retention', data: new Uint8Array(source.width * source.height).fill(whole ? 255 : 0) },
    cropMode: whole ? 'rect' : 'selection',
    geometry: whole ? null : { source: { ...source }, kind: 'selection-geometry', data: new Uint8Array(source.width * source.height) },
    cropRect: whole ? { x: 0, y: 0, width: source.width, height: source.height } : null,
    mappedPart: null, contentReview: 'unreviewed', anchors: [], restoreRotation: 0,
    padding: { left: 0, top: 0, right: 0, bottom: 0 },
  };
}

/** Start an independent component draft while retaining only the work source. */
export function createNextCutSnapshot(
  current: CutSnapshot,
  targetBinding: PartBinding | null = null,
): CutSnapshot {
  const next = createCutSnapshot(current.source, 'component');
  next.binding = targetBinding ? structuredClone(targetBinding) : null;
  return next;
}

export function sameCutRequest(left: CutRequestKey, right: CutRequestKey): boolean {
  return left.draftId === right.draftId
    && left.editRevision === right.editRevision
    && sameSource(left.source, right.source);
}

export function setCutRectangle(snapshot: CutSnapshot, rect: Rect, baseline: KeepMask): CutSnapshot {
  if (!sameSource(snapshot.source, baseline.source) || baseline.kind !== 'retention' || baseline.data.length !== snapshot.source.width * snapshot.source.height) throw new Error('底稿与当前图片不匹配。');
  const { width, height } = snapshot.source;
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) || rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1 || rect.x + rect.width > width || rect.y + rect.height > height) throw new Error('裁框必须位于图片内，宽高至少为1像素。');
  const data = new Uint8Array(width * height);
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    const start = y * width + rect.x;
    data.set(baseline.data.subarray(start, start + rect.width), start);
  }
  return { ...snapshot, editRevision: snapshot.editRevision + 1, cropMode: 'rect', geometry: null, cropRect: { ...rect }, mask: { source: { ...snapshot.source }, kind: 'retention', data } };
}

export function clearCutSelection(snapshot: CutSnapshot): CutSnapshot {
  const empty = createCutSnapshot(snapshot.source, 'component');
  return { ...snapshot, mask: empty.mask, geometry: empty.geometry, cropMode: 'selection', cropRect: null, editRevision: snapshot.editRevision + 1 };
}

/** Whole-image saves use the same editable mask on the complete source canvas. */
export function snapshotForPurpose(snapshot: CutSnapshot, purpose: CutPurpose): CutSnapshot {
  const copy = cloneCutSnapshot(snapshot);
  if (purpose === 'whole-image') {
    copy.cropMode = 'rect'; copy.geometry = null;
    copy.cropRect = { x: 0, y: 0, width: copy.source.width, height: copy.source.height };
  }
  return copy;
}
