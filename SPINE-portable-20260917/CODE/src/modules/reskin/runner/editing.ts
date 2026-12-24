import { zipSync } from 'fflate';
import { encodeBrowserRgbaPng } from '../../image-processing/browserPngCodec';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { FixedImagePlace, SlotLocalTransform } from '../../template-index/staticTemplateRepository';
import type {
  PartPlacement, PoseVisualAudit, ReskinPartWiden, ReskinRequest, ReskinRibbonMode, ReskinRunRecord, RgbaImage,
  SheetPlan, WeaponPlacement,
} from '../core/contracts.ts';
import {
  clipImageToOutline, composePieceIntoBox, opaqueBoundsOf, pasteWorkspaceBox, tightPastePlacement,
  type ExplodedPiece, type PasteTransform,
} from '../core/explodedSlice.ts';
import { clampGrowth } from '../core/growth.ts';
import { headGauge, isHeadMirrored, type HeadFit } from '../core/headFit.ts';
import { layInto } from '../core/headPicture.ts';
import { createImage } from '../core/image.ts';
import { laidOutOriginal, type PreparedReskin } from '../core/pipeline.ts';
import { attachmentName } from '../core/poseGeometry.ts';
import { resizeRgba } from '../core/resample.ts';
import {
  ORIGINAL_VERSION, beginRepaint, cancelScope, hasPaidResult, isLegacyRun, isSheetWaveGroup,
  latestCompletedSheetGroup, latestSheetGroup, migrateLegacyRequests, pickRequest, recentlyRepainted,
  resumePlan, undoRepaint, unsendUnfinished, versionsOf,
} from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { normalizeReskinStylePresetId, sanitizeReskinStylePrompt, type ReskinStylePresetId } from '../core/stylePresets.ts';
import { fitUpload, type UploadBox, type UploadNote } from '../core/uploadPart.ts';
import {
  attachmentPath, listWeaponSlots, weaponImageAffine, weaponRegions,
} from '../core/weaponSkeleton.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { isRunLockedElsewhere, withRunLock } from '../runLocks';
import { requestConcurrencyPool } from '../scheduler';
import { readSkel, refString } from '../skel/codec.ts';
import { decoupleLinkedMeshes } from '../skel/pose.ts';
import { blobKey, getBlob, getRun, listRuns, saveRun } from '../storage';
import { decodePng } from '../templateFiles';
import { applyResult, outputOf, rebuildPage } from './outputBuilder.ts';
import {
  applyPoseGuard, baseHeadFit, gaugeOf, partExpansionOf, placedHead, poseReferenceContextOf, sharpVersion,
  shouldApplyPoseGuard, softClampRegionsOf, versionImage, versionInCurrentBox, weaponFitOf,
} from './partAssembly.ts';
import { editablePrepared, preparedForRecord, preparedOf, weaponTargetOf } from './rigPrep.ts';
import { finishWaveGeneration, stopFirstGeneration } from './generation.ts';
import {
  active, activeCompletedGroup, boxOfImage, bytesOf, cancelRequested, decodeResult, errorCode, forget,
  imageCache, isDeleted, isKnownRunRegion, newRequest, normalizeSkinName, normalizeUpload, notReady,
  persistBlob, persistRun, pngBlob, projectIdOf, regionsOf, releaseRun, requestOutlineMeta, requireRun,
  runExclusiveMutation, spineFilesOf, templateCanBeSharp, templateOf,
} from './state.ts';
import { cancelOperation, waitForRequest } from './transport.ts';
import { defaultReskinDeps, type ReskinPasteTargetInfo, type ReskinServiceDeps } from './types.ts';

/** Shows another version of one part (-1 = the template original). Local only. */
export async function chooseReskinPartVersion(runId: string, regionName: string, requestIndex: number): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    if (!versionsOf(record.requests, regionName).includes(requestIndex) || !isKnownRunRegion(record, prepared, regionName)) throw notReady();
    if (requestIndex === ORIGINAL_VERSION && !prepared.originals.has(regionName)) throw notReady();
    active.add(runId);
    try {
      record.picks = { ...record.picks, [regionName]: requestIndex };
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/**
 * Where an upload into one part goes: the box of the picture it shows now, and that picture. Ordinary parts and widened
 * clothes keep their outline; a head keeps the fit of the head it replaces, a new-shape weapon the place it is held at now.
 */
export type UploadTarget =
  | { kind: 'part'; box: UploadBox; current: RgbaImage; outline: RgbaImage }
  | { kind: 'free'; box: UploadBox; current: RgbaImage; placement: PartPlacement }
  | { kind: 'head'; box: UploadBox; current: RgbaImage; headFit: HeadFit | null }
  | { kind: 'weapon'; box: UploadBox; current: RgbaImage; placement: WeaponPlacement };

export const inBox = (image: RgbaImage, box: UploadBox) => (image.width === box.width && image.height === box.height ? image : resizeRgba(image, box.width, box.height));

export async function uploadTargetOf(record: ReskinRunRecord, prepared: PreparedReskin, regionName: string): Promise<UploadTarget> {
  const pick = record.picks[regionName] ?? ORIGINAL_VERSION, request = pick === ORIGINAL_VERSION ? null : record.requests[pick];
  if (!prepared.originals.has(regionName) || request?.dualDomainKind) {
    const current = pick === ORIGINAL_VERSION && prepared.templateOriginals.has(regionName)
      ? prepared.templateOriginals.get(regionName)!
      : await versionImage(record.runId, pick, regionName);
    const placement: PartPlacement = { width: current.width, height: current.height, offsetX: 0, offsetY: 0 };
    return { kind: 'free', box: { width: current.width, height: current.height }, current, placement };
  }
  if (request?.kind === 'weapon' && request.weapon) {
    // The new-shape weapon in use: its own picture and box, held where it is at 100 %.
    const template = await templateOf(record), target = await weaponTargetOf(template);
    if (!target) throw notReady();
    const current = await versionImage(record.runId, pick, regionName), { fit } = await weaponFitOf(record, prepared, (await spineFilesOf(template)).skeletonBytes, target, pick);
    return { kind: 'weapon', box: { width: current.width, height: current.height }, current, placement: fit(100, 0).placement };
  }
  const redrawn = prepared.originals.get(regionName)!, box = { width: redrawn.width, height: redrawn.height }, head = prepared.heads.get(regionName);
  if (head) {
    // A head goes into the box with room around it; one shown in the template's own box (原版, an older parts sheet) is laid into it, where it stays.
    const roomy = request?.heads === true, shown = pick === ORIGINAL_VERSION ? prepared.templateOriginals.get(regionName)! : await versionImage(record.runId, pick, regionName);
    const headFit = roomy ? await baseHeadFit(record, prepared, await gaugeOf(prepared, await templateOf(record), regionName), pick, regionName) : null;
    return { kind: 'head', box, current: inBox(roomy ? shown : layInto(shown, head), box), headFit };
  }
  const freeBox = request?.freeParts?.[regionName];
  if (freeBox) {
    const raw = await versionImage(record.runId, pick, regionName);
    const guardNeeded = shouldApplyPoseGuard(record, prepared, pick, regionName);
    const template = guardNeeded ? await templateOf(record) : null;
    const poseCtx = template ? await poseReferenceContextOf(record, template, prepared) : null;
    const softClamp = template ? await softClampRegionsOf(record, template) : undefined;
    const shown = applyPoseGuard(record, prepared, pick, regionName, raw, freeBox, poseCtx, softClamp);
    return { kind: 'free', box: { width: freeBox.width, height: freeBox.height }, current: inBox(shown, { width: freeBox.width, height: freeBox.height }), placement: freeBox };
  }
  // Ordinary parts and widened clothes: the box they are redrawn in (the template's, or the widened one), and its outline.
  const shown = pick === ORIGINAL_VERSION ? laidOutOriginal(prepared, regionName) : await versionInCurrentBox(record, prepared, pick, regionName, 1);
  return { kind: 'part', box, outline: redrawn, current: inBox(shown, box) };
}

/** 下载这个部件: what the part shows now, in the box an upload goes into; twice as large while the output is. */
export async function reskinPartPicture(runId: string, regionName: string): Promise<Blob> {
  const record = await requireRun(runId);
  if (isLegacyRun(record)) throw notReady();
  const { template, prepared } = await preparedForRecord(record);
  if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
  const target = await uploadTargetOf(record, prepared, regionName), pick = record.picks[regionName] ?? ORIGINAL_VERSION;
  if (record.outputScale !== SHARP_SCALE) return pngBlob(target.current);
  // As fine as the output has it; a picture laid into a larger box (原版) has no more detail than it shows.
  if (target.kind === 'part' && pick !== ORIGINAL_VERSION) return pngBlob(await versionInCurrentBox(record, prepared, pick, regionName, SHARP_SCALE));
  const stored = pick === ORIGINAL_VERSION ? null : await versionImage(runId, pick, regionName);
  if (stored && stored.width === target.box.width && stored.height === target.box.height) {
    let sharp = await sharpVersion(record, prepared, pick, regionName);
    if (target.kind === 'free' && shouldApplyPoseGuard(record, prepared, pick, regionName)) {
      const poseCtx = await poseReferenceContextOf(record, template, prepared);
      const softClamp = await softClampRegionsOf(record, template);
      sharp = applyPoseGuard(record, prepared, pick, regionName, sharp, target.placement, poseCtx, softClamp);
    }
    return pngBlob(sharp);
  }
  return pngBlob(resizeRgba(target.current, target.box.width * SHARP_SCALE, target.box.height * SHARP_SCALE));
}

/**
 * 上传替换: the user's own picture becomes a new version of one part, where the version it replaces is (fitUpload). It is
 * recorded as a request that was received without being sent, so picking, undo, the output and the ZIP treat it like a
 * repaint. Local only.
 */
export async function uploadReskinPart(runId: string, regionName: string, file: Blob): Promise<{ record: ReskinRunRecord; notes: UploadNote[] }> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    if (isLegacyRun(record)) throw notReady();
    const prepared = await editablePrepared(record);
    if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
    active.add(runId);
    try {
      const picture = decodePng(await bytesOf(await normalizeUpload(file)));
      const target = await uploadTargetOf(record, prepared, regionName);
      const fitted = fitUpload({ picture, box: target.box, outline: target.kind === 'part' ? target.outline : null, current: target.current, scale: record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1 });
      const index = record.requests.length, group = Math.max(0, ...record.requests.map((request) => request.group)) + 1, { width, height } = target.box;
      const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
      const request: ReskinRequest = {
        ...newRequest(target.kind === 'weapon' ? 'weapon' : 'repaint', group, plan, ''), status: 'received', uploaded: true,
        ...(target.kind === 'free' ? { partMode: 'free' as const, freeParts: { [regionName]: target.placement } } : target.kind === 'part' ? requestOutlineMeta(record, prepared, [regionName]) : {}),
      };
      if (target.kind === 'weapon') request.weapon = { placement: target.placement, touchesEdge: false, fitted: true };
      if (target.kind === 'head') { request.heads = true; request.headFit = target.headFit; }
      record.requests.push(request);
      const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
      await persistBlob(versionKey, pngBlob(fitted.image)); imageCache.set(versionKey, fitted.image);
      await persistBlob(detailKey, pngBlob(fitted.detail)); imageCache.set(detailKey, fitted.detail);
      record.lastRepaint = beginRepaint(record.picks, [regionName], group);
      record.picks = pickRequest(record.picks, index, [regionName]);
      record.errorCode = null;
      await rebuildPage(record, prepared); await persistRun(record);
      if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
      return { record, notes: fitted.notes };
    } finally { releaseRun(runId); }
  });
}

/** Decodes a standalone exploded sheet Blob (transparent or raw) into RGBA pixels for slicing. */
export async function decodeExplodedSheet(blob: Blob): Promise<RgbaImage> {
  return decodeResult(blob);
}

/** Packages sliced exploded pieces as individual transparent PNGs inside a downloadable ZIP archive. */
export function buildExplodedPiecesZip(pieces: readonly ExplodedPiece[]): Blob {
  const files: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const piece of pieces) {
    const name = `piece-${String(piece.id).padStart(2, '0')}.png`;
    files[name] = [encodeBrowserRgbaPng(piece.image), { level: 0 }];
  }
  return new Blob([zipSync(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

export async function resolvePasteTarget(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin, regionName: string): Promise<ReskinPasteTargetInfo> {
  const original = prepared.templateOriginals.get(regionName)!;
  const pick = record.picks[regionName] ?? ORIGINAL_VERSION;
  const request = pick === ORIGINAL_VERSION ? null : record.requests[pick];
  const headBox = prepared.heads.get(regionName);
  if (headBox) {
    let current = original;
    let currentPlacement = boxOfImage(original);
    if (pick !== ORIGINAL_VERSION) {
      if (request?.heads === true) {
        const placed = await placedHead(record, prepared, template, pick, regionName);
        current = placed.image;
        currentPlacement = placed.widened.placement;
      } else {
        current = await versionImage(record.runId, pick, regionName);
        currentPlacement = boxOfImage(original);
      }
    }
    return { regionName, kind: 'head', original, current, currentPlacement, workspaceBox: headBox, canKeepSilhouette: true };
  }
  const target = await weaponTargetOf(template);
  if (target?.regionName === regionName) {
    let current = original;
    let currentPlacement = boxOfImage(original);
    if (pick !== ORIGINAL_VERSION) {
      if (request?.kind === 'weapon' && request.weapon) {
        const { image, fit } = await weaponFitOf(record, prepared, (await spineFilesOf(template)).skeletonBytes, target, pick);
        const at = fit(record.weaponLength ?? 100, 0);
        current = image;
        currentPlacement = at.placement;
      } else {
        current = await versionImage(record.runId, pick, regionName);
      }
    }
    const workspaceBox = pasteWorkspaceBox(original, { minBox: currentPlacement, canExpand: true, roomRatio: 0.7 });
    return { regionName, kind: 'weapon', original, current, currentPlacement, workspaceBox, canKeepSilhouette: true };
  }
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const canExpand = partUses(doc, regionName).length > 0;
  let current = original;
  let currentPlacement = boxOfImage(original);
  if (pick !== ORIGINAL_VERSION) {
    const freeBox = request?.freeParts?.[regionName];
    if (freeBox) {
      current = await versionImage(record.runId, pick, regionName);
      currentPlacement = freeBox;
    } else if (prepared.widened.get(regionName)) {
      current = await versionInCurrentBox(record, prepared, pick, regionName, 1);
      currentPlacement = prepared.widened.get(regionName)!.placement;
    } else {
      current = await versionInCurrentBox(record, prepared, pick, regionName, 1);
    }
  }
  const workspaceBox = pasteWorkspaceBox(original, { minBox: canExpand ? currentPlacement : null, canExpand });
  return { regionName, kind: canExpand ? 'free' : 'locked', original, current, currentPlacement, workspaceBox, canKeepSilhouette: canExpand };
}

/** Loads original/current images and workspace box for aligning an exploded piece onto `regionName`. */
export async function getReskinPasteTarget(runId: string, regionName: string): Promise<ReskinPasteTargetInfo> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (isLegacyRun(record) || !allowed) throw notReady();
  const { template, prepared } = await preparedForRecord(record);
  if (!prepared.originals.has(regionName)) throw notReady();
  return resolvePasteTarget(record, template, prepared, regionName);
}

/**
 * Pastes a cutout piece from a standalone exploded sheet directly onto one Spine template slot using the user's
 * scale/rotation/offset/flip transform. Expands non-linked meshes/regions cleanly when `clipToTemplate` is false,
 * writes both 1x and 2x detail blobs, rebuilds the preview/skeleton immediately, and records an undoable local version.
 */
export async function pasteExplodedPart(
  runId: string,
  input: { regionName: string; piece: RgbaImage; transform: PasteTransform; clipToTemplate?: boolean },
): Promise<ReskinRunRecord> {
  const { regionName, piece, transform, clipToTemplate = false } = input;
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || isLegacyRun(record) || !allowed) throw notReady();
  active.add(runId);
  try {
    const { template, prepared } = await preparedForRecord(record);
    if (!prepared.originals.has(regionName)) throw notReady();
    const target = await resolvePasteTarget(record, template, prepared, regionName);
    const index = record.requests.length;
    const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
    let image1x: RgbaImage;
    let detail2x: RgbaImage;
    let request: ReskinRequest;

    if (target.kind === 'head') {
      const box = target.workspaceBox;
      image1x = composePieceIntoBox(piece, box, transform, 1);
      detail2x = composePieceIntoBox(piece, box, transform, SHARP_SCALE);
      if (clipToTemplate) {
        const mask = layInto(target.original, box);
        clipImageToOutline(image1x, mask);
        clipImageToOutline(detail2x, mask);
      }
      if (!opaqueBoundsOf(image1x, 4)) throw new Error(clipToTemplate ? 'RESKIN_UPLOAD_OUTSIDE' : 'RESKIN_UPLOAD_EMPTY');
      const plan: SheetPlan = { sheetIndex: -1, width: box.width, height: box.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: box.width, height: box.height }], detailLossWarning: false };
      request = { ...newRequest('repaint', group, plan, ''), status: 'received', uploaded: true, fromExploded: true, heads: true, headFit: null };
      if (prepared.heads.size === 1) { record.headSize = 100; record.headRise = 0; record.headShift = 0; record.headTurn = 0; }
    } else if (target.kind === 'weapon' && !clipToTemplate) {
      const raw1x = composePieceIntoBox(piece, target.workspaceBox, transform, 1);
      const tight = tightPastePlacement(raw1x, target.workspaceBox, 2);
      if (!tight) throw new Error('RESKIN_UPLOAD_EMPTY');
      image1x = composePieceIntoBox(piece, tight, transform, 1);
      detail2x = composePieceIntoBox(piece, tight, transform, SHARP_SCALE);
      const plan: SheetPlan = { sheetIndex: -1, width: tight.width, height: tight.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: tight.width, height: tight.height }], detailLossWarning: false };
      request = {
        ...newRequest('weapon', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        weapon: { placement: tight, touchesEdge: false, fitted: true },
      };
      record.weaponLength = 100;
      record.weaponTurn = 0;
    } else if (target.kind === 'free' && !clipToTemplate) {
      const raw1x = composePieceIntoBox(piece, target.workspaceBox, transform, 1);
      const tight = tightPastePlacement(raw1x, target.workspaceBox, 2);
      if (!tight) throw new Error('RESKIN_UPLOAD_EMPTY');
      image1x = composePieceIntoBox(piece, tight, transform, 1);
      detail2x = composePieceIntoBox(piece, tight, transform, SHARP_SCALE);
      const plan: SheetPlan = { sheetIndex: -1, width: tight.width, height: tight.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: tight.width, height: tight.height }], detailLossWarning: false };
      request = {
        ...newRequest('repaint', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        partMode: 'free',
        freeParts: { [regionName]: tight },
      };
    } else {
      const widened = target.kind !== 'locked' ? prepared.widened.get(regionName) : undefined;
      const box = widened?.placement ?? boxOfImage(target.original);
      const outline = widened?.image ?? target.original;
      image1x = composePieceIntoBox(piece, box, transform, 1);
      detail2x = composePieceIntoBox(piece, box, transform, SHARP_SCALE);
      if (clipToTemplate) {
        clipImageToOutline(image1x, outline);
        clipImageToOutline(detail2x, outline);
      }
      if (!opaqueBoundsOf(image1x, 4)) throw new Error(clipToTemplate ? 'RESKIN_UPLOAD_OUTSIDE' : 'RESKIN_UPLOAD_EMPTY');
      const plan: SheetPlan = { sheetIndex: -1, width: box.width, height: box.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: box.width, height: box.height }], detailLossWarning: false };
      request = {
        ...newRequest('repaint', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        ...requestOutlineMeta(record, prepared, [regionName]),
      };
    }

    record.requests.push(request);
    const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
    await persistBlob(versionKey, pngBlob(image1x)); imageCache.set(versionKey, image1x);
    await persistBlob(detailKey, pngBlob(detail2x)); imageCache.set(detailKey, detail2x);
    record.lastRepaint = beginRepaint(record.picks, [regionName], group);
    record.picks = pickRequest(record.picks, index, [regionName]);
    record.errorCode = null;
    await rebuildPage(record, prepared);
    await persistRun(record);
    if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
    return record;
  } finally {
    releaseRun(runId);
  }
}

/**
 * 隐藏此部件: stores a fully transparent local version so unwanted template armor/accessories vanish cleanly
 * without Photoshop or paid image requests. Reversible via 撤销 or version buttons.
 */
export async function hideReskinPart(runId: string, regionName: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    if (isLegacyRun(record)) throw notReady();
    const prepared = await editablePrepared(record);
    if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
    active.add(runId);
    try {
      const target = await uploadTargetOf(record, prepared, regionName);
      const { width, height } = target.box;
      const blank = createImage(width, height);
      const detail = record.outputScale === SHARP_SCALE ? createImage(width * SHARP_SCALE, height * SHARP_SCALE) : blank;
      const index = record.requests.length, group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
      const request: ReskinRequest = {
        ...newRequest(target.kind === 'weapon' ? 'weapon' : 'repaint', group, plan, ''), status: 'received', uploaded: true, hidden: true,
        ...(target.kind === 'free' ? { partMode: 'free' as const, freeParts: { [regionName]: target.placement } } : target.kind === 'part' ? requestOutlineMeta(record, prepared, [regionName]) : {}),
      };
      if (target.kind === 'weapon') request.weapon = { placement: target.placement, touchesEdge: false, fitted: true };
      if (target.kind === 'head') { request.heads = true; request.headFit = target.headFit; }
      record.requests.push(request);
      const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
      await persistBlob(versionKey, pngBlob(blank)); imageCache.set(versionKey, blank);
      await persistBlob(detailKey, pngBlob(detail)); imageCache.set(detailKey, detail);
      record.lastRepaint = beginRepaint(record.picks, [regionName], group);
      record.picks = pickRequest(record.picks, index, [regionName]);
      record.errorCode = null;
      await rebuildPage(record, prepared); await persistRun(record);
      if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
      return record;
    } finally { releaseRun(runId); }
  });
}

/**
 * 直接替换整张部件版结果 (② ③): cuts a locally uploaded parts-sheet image by the same layout as sheet `sheetPosition`,
 * records all parts as a new undoable uploaded repaint version, and rebuilds the page/preview. Sends nothing.
 */
export async function uploadReskinSheet(runId: string, sheetPosition: number, file: Blob): Promise<ReskinRunRecord> {
  const initial = await requireRun(runId);
  if (isLegacyRun(initial)) throw notReady();
  await editablePrepared(initial);
  const picture = await normalizeUpload(file);
  const decoded = decodePng(await bytesOf(picture));
  let hasOpaque = false;
  for (let i = 3; i < decoded.rgba.length; i += 4) if (decoded.rgba[i] > 10) { hasOpaque = true; break; }
  if (!hasOpaque) throw new Error('RESKIN_UPLOAD_EMPTY');
  const record = await requireRun(runId);
  if (isLegacyRun(record)) throw notReady();
  const prepared = await editablePrepared(record);
  const sheetGroup = activeCompletedGroup(record);
  const sheetReq = record.requests.filter((request) => request.kind === 'sheet' && request.group === sheetGroup)[sheetPosition];
  if (!sheetReq) throw notReady();
  active.add(runId);
  try {
    const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
    const index = record.requests.length;
    const request: ReskinRequest = {
      ...newRequest('repaint', group, structuredClone(sheetReq.plan), ''),
      status: 'pending',
      uploaded: true,
      fromStep: true,
      ...(sheetReq.heads ? { heads: true } : {}),
      ...(sheetReq.partMode ? { partMode: sheetReq.partMode } : {}),
      ...(sheetReq.freeParts ? { freeParts: structuredClone(sheetReq.freeParts) } : {}),
      ...(sheetReq.placements ? { placements: structuredClone(sheetReq.placements) } : {}),
      ...(sheetReq.widenLimits ? { widenLimits: { ...sheetReq.widenLimits } } : {}),
      ...(sheetReq.dualDomainKind ? {
        dualDomainKind: sheetReq.dualDomainKind,
        dualDomainSheetIndex: sheetReq.dualDomainSheetIndex,
        ...(sheetReq.producedRegions ? { producedRegions: [...sheetReq.producedRegions] } : {}),
      } : {}),
    };
    record.requests.push(request);
    await persistBlob(blobKey.result(runId, index), picture);
    await applyResult(record, index, prepared);
    const regions = regionsOf(request);
    record.lastRepaint = beginRepaint(record.picks, regions, group);
    record.picks = pickRequest(record.picks, index, regions);
    record.errorCode = null;
    await rebuildPage(record, prepared);
    await persistRun(record);
    return record;
  } finally { releaseRun(runId); }
}

/** 武器大小 (30–300 % of the automatic size) and 武器旋转 (−180…180° clockwise), both in steps of 5 and about the grip. Local only. */
export async function setReskinWeapon(runId: string, change: { size?: number; turn?: number }): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    active.add(runId);
    try {
      if (change.size !== undefined) record.weaponLength = Math.min(300, Math.max(30, Math.round(change.size / 5) * 5));
      if (change.turn !== undefined) record.weaponTurn = Math.min(180, Math.max(-180, Math.round(change.turn / 5) * 5));
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Where the new-shape weapon in use goes at any size and turn, so the preview can follow the sliders at once; null while the weapon has the template's shape. */
export async function weaponPlacesOf(runId: string): Promise<((size: number, turn: number) => FixedImagePlace[]) | null> {
  const record = await requireRun(runId), index = Object.values(record.picks).find((pick) => pick !== ORIGINAL_VERSION && record.requests[pick]?.kind === 'weapon' && record.requests[pick].weapon);
  if (index === undefined) return null;
  const { template, prepared } = await preparedForRecord(record), target = await weaponTargetOf(template);
  if (!target) return null;
  const { skeletonBytes } = await spineFilesOf(template), doc = readSkel(skeletonBytes), original = prepared.templateOriginals.get(target.regionName)!, { fit } = await weaponFitOf(record, prepared, skeletonBytes, target, index);
  const output = await outputOf(runId);
  const liveDoc = output ? readSkel(output.skeleton) : doc;
  const slotShift = Math.max(0, liveDoc.slots.length - doc.slots.length);
  const skinShift = Math.max(0, liveDoc.skins.length - doc.skins.length);
  return (size, turn) => {
    const at = fit(size, turn);
    return weaponRegions(doc, target, original, at.placement, at.turn).map(({ x, y, rotation, width, height }, use) => ({
      skin: target.uses[use].skin + skinShift, slot: target.uses[use].slot + slotShift, attachment: target.uses[use].attachment, x, y, rotation, width, height,
    }));
  };
}

export type Affine2x3 = [number, number, number, number, number, number];

export function mulAffine2x3([a0, b0, c0, d0, e0, f0]: Affine2x3, [a1, b1, c1, d1, e1, f1]: Affine2x3): Affine2x3 {
  return [
    a0 * a1 + b0 * d1,
    a0 * b1 + b0 * e1,
    a0 * c1 + b0 * f1 + c0,
    d0 * a1 + e0 * d1,
    d0 * b1 + e0 * e1,
    d0 * c1 + e0 * f1 + f0,
  ];
}

export function invAffine2x3([a, b, c, d, e, f]: Affine2x3): Affine2x3 | null {
  const det = a * e - b * d;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;
  return [
    e / det,
    -b / det,
    (b * f - c * e) / det,
    -d / det,
    a / det,
    (c * d - a * f) / det,
  ];
}

export function headSliderAffine(
  chin: [number, number],
  sizeOrHeight: number | { width: number; height: number },
  size: number,
  rise: number,
  turnInImg: number,
  shiftInImg = 0,
): Affine2x3 {
  const width = typeof sizeOrHeight === 'number' ? sizeOrHeight : sizeOrHeight.width;
  const height = typeof sizeOrHeight === 'number' ? sizeOrHeight : sizeOrHeight.height;
  const by = size / 100;
  const vx = (width * shiftInImg) / 100;
  const vy = -(height * rise) / 100;
  const rad = (turnInImg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const a = by * cos, b = -by * sin;
  const d = by * sin, e = by * cos;
  return [
    a, b, chin[0] + vx - a * chin[0] - b * chin[1],
    d, e, chin[1] + vy - d * chin[0] - e * chin[1],
  ];
}

/** Live bone-local delta transforms for adjustable head attachments (`region` and `mesh`) so preview follows sliders at 60fps while dragging. */
export async function headPlacesOf(runId: string): Promise<((size: number, rise: number, shift: number, turn: number) => SlotLocalTransform[] | null) | null> {
  const record = await requireRun(runId);
  const { template, prepared } = await preparedForRecord(record);
  const pickedHeads = [...prepared.heads.keys()].filter((regionName) => {
    const pick = record.picks[regionName] ?? ORIGINAL_VERSION;
    return pick !== ORIGINAL_VERSION && record.requests[pick]?.heads === true;
  });
  if (!pickedHeads.length) return null;
  const { skeletonBytes } = await spineFilesOf(template);
  const doc = readSkel(skeletonBytes);
  for (const regionName of pickedHeads) decoupleLinkedMeshes(doc, regionName);
  const output = await outputOf(runId);
  const liveDoc = output ? readSkel(output.skeleton) : doc;
  const slotShift = Math.max(0, liveDoc.slots.length - doc.slots.length);
  const baseSize = record.headSize ?? 100, baseRise = record.headRise ?? 0, baseShift = record.headShift ?? 0, baseTurn = record.headTurn ?? 0;

  type PreparedHeadUse = {
    slot: number;
    attachment: string;
    chin: [number, number];
    width: number;
    height: number;
    mirrored: boolean;
    invBase: Affine2x3;
    imgToBone: Affine2x3;
    boneToImg: Affine2x3;
  };
  const uses: PreparedHeadUse[] = [];
  const seen = new Set<string>();
  for (const regionName of pickedHeads) {
    const original = prepared.templateOriginals.get(regionName)!;
    const gauge = headGauge(template, doc, regionName, original);
    const chin: [number, number] = gauge?.chin ?? [original.width / 2, original.height];
    const width = original.width;
    const height = original.height;
    const mirrored = isHeadMirrored(doc, regionName, original);
    const invBase = invAffine2x3(headSliderAffine(chin, original, baseSize, baseRise, mirrored ? -baseTurn : baseTurn, mirrored ? -baseShift : baseShift));
    if (!invBase) continue;
    for (const [skinIndex, skin] of doc.skins.entries()) {
      for (const group of skin.slots) {
        for (const entry of group.entries) {
          const att = entry.attachment;
          if ((att.type !== 'region' && att.type !== 'mesh') || attachmentPath(doc, entry.key, att) !== regionName) continue;
          const entryKey = refString(doc, entry.key);
          const runtimeAttName = attachmentName(doc, entry.key, att);
          if (!entryKey || !runtimeAttName) continue;
          const liveSlot = group.slot + slotShift;
          const dedup = `${liveSlot}\0${runtimeAttName}`;
          if (seen.has(dedup)) continue;
          const imgToBone = weaponImageAffine(doc, { skin: skinIndex, slot: group.slot, attachment: entryKey, kind: att.type }, original) as Affine2x3;
          const boneToImg = invAffine2x3(imgToBone);
          if (!boneToImg) continue;
          seen.add(dedup);
          uses.push({ slot: liveSlot, attachment: runtimeAttName, chin, width, height, mirrored, invBase, imgToBone, boneToImg });
        }
      }
    }
  }
  if (!uses.length) return null;
  return (size, rise, shift, turn) => {
    if (size === baseSize && rise === baseRise && shift === baseShift && turn === baseTurn) return null;
    return uses.map((use) => {
      const draft = headSliderAffine(use.chin, { width: use.width, height: use.height }, size, rise, use.mirrored ? -turn : turn, use.mirrored ? -shift : shift);
      const deltaImg = mulAffine2x3(draft, use.invBase);
      const affine = mulAffine2x3(use.imgToBone, mulAffine2x3(deltaImg, use.boneToImg));
      return { slot: use.slot, attachment: use.attachment, affine };
    });
  };
}

/** 头部大小 (60–160 % in steps of 5), 头部高低 (−30…30 % of the template head's height, upwards), 头部左右 (−30…30 % of the template head's width, rightwards) and 头部旋转 (−45…45° clockwise), on top of the automatic fit. Local only. */
export async function setReskinHead(runId: string, change: { size?: number; rise?: number; shift?: number; turn?: number }): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    active.add(runId);
    try {
      if (change.size !== undefined) record.headSize = Math.min(160, Math.max(60, Math.round(change.size / 5) * 5));
      if (change.rise !== undefined) record.headRise = Math.min(30, Math.max(-30, Math.round(change.rise)));
      if (change.shift !== undefined) record.headShift = Math.min(30, Math.max(-30, Math.round(change.shift)));
      if (change.turn !== undefined) record.headTurn = Math.min(45, Math.max(-45, Math.round(change.turn)));
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/**
 * Per-part mesh expansion after generation (② ③): 0 = template outline (overriding any step ① widening on that part),
 * 0.01–1 = uniform all-round growth of √(width·height) from the template original. `fill = false` (default) leaves newly
 * expanded space transparent; `fill = true` fills it with smoothed edge colours. Local only: sends nothing.
 */
export async function setReskinPartWiden(runId: string, regionName: string, change: { limit?: number; fill?: boolean }): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const currentPrepared = await editablePrepared(record);
  if (!currentPrepared.originals.has(regionName)) throw notReady();
  const template = await templateOf(record), doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const state = partExpansionOf(record, currentPrepared, doc, regionName, record.picks[regionName] ?? ORIGINAL_VERSION);
  if (!state.canExpand) throw new Error(state.reason === 'linked' ? 'RESKIN_WIDEN_UNSUPPORTED' : 'RESKIN_RUN_NOT_READY');
  const nextLimit = change.limit === undefined ? state.limit : (!Number.isFinite(change.limit) || Math.round(change.limit * 100) <= 0 ? 0 : clampGrowth(change.limit));
  const nextFill = nextLimit <= 0 ? false : Boolean(change.fill ?? (state.source === 'part' ? state.fill : false));
  const same = (state.source === 'none' && nextLimit === 0) || (state.source === 'part' && state.limit === nextLimit && state.fill === nextFill);
  if (same) return record;
  const previous = record.partWiden ? { ...record.partWiden } : undefined;
  const nextMap: Record<string, ReskinPartWiden> = { ...(record.partWiden ?? {}) };
  const stepOneHas = Boolean(record.widen?.enabled && regionName in record.widen.parts);
  if (nextLimit <= 0 && !stepOneHas) delete nextMap[regionName];
  else nextMap[regionName] = nextLimit <= 0 ? { limit: 0 } : { limit: nextLimit, ...(nextFill ? { fill: true } : {}) };
  record.partWiden = Object.keys(nextMap).length ? nextMap : undefined;
  active.add(runId);
  try {
    const reference = await getBlob(blobKey.reference(runId));
    if (!reference) throw new Error('RESKIN_TEMPLATE_CHANGED');
    const prepared = await preparedOf(record, template, reference);
    await rebuildPage(record, prepared);
    return record;
  } catch (error) {
    record.partWiden = previous;
    forget(runId);
    throw error;
  } finally { releaseRun(runId); }
}

/** 成品清晰度: the output in the template's own pixels, or in twice as many each way. Also for a finished run; nothing is drawn again. Local only. */
export async function setReskinSharp(runId: string, sharp: boolean): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId), finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
    if (active.has(runId) || !finished || isLegacyRun(record)) throw notReady();
    active.add(runId);
    try {
      const { template, prepared } = await preparedForRecord(record);
      if (sharp && !templateCanBeSharp(template)) throw notReady();
      record.outputScale = sharp ? SHARP_SCALE : 1;
      await rebuildPage(record, prepared);
      if (sharp && record.outputScale !== SHARP_SCALE) throw new Error('RESKIN_SHARP_FAILED');
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Local pose-guard & ribbon strategy options (轮廓防膨胀 / 同姿势高保真 / 飘带处理): rebuilds output locally with 0 paid requests. */
export async function setReskinPoseOptions(
  runId: string,
  options: { poseClamp?: boolean; poseFidelityBlend?: boolean; ribbonMode?: ReskinRibbonMode; backAccessoryEnabled?: boolean },
): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || !allowed || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const { prepared } = await preparedForRecord(record);
    if (options.poseClamp !== undefined) record.poseClamp = options.poseClamp;
    if (options.poseFidelityBlend !== undefined) record.poseFidelityBlend = options.poseFidelityBlend;
    if (options.ribbonMode !== undefined) {
      record.ribbonMode = options.ribbonMode;
      record.backAccessoryEnabled = options.ribbonMode !== 'off';
    } else if (options.backAccessoryEnabled !== undefined) {
      record.backAccessoryEnabled = options.backAccessoryEnabled;
      record.ribbonMode = options.backAccessoryEnabled ? 'auto' : 'off';
    }
    await rebuildPage(record, prepared);
    return record;
  } finally { releaseRun(runId); }
}

/** Per-slot weapon visibility override: hides chosen weapon slots across all Spine animations locally (0 paid requests). */
export async function setReskinHiddenWeaponSlots(runId: string, slotIndices: number[]): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || !allowed || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const { template, prepared } = await preparedForRecord(record);
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const validSlots = new Set(listWeaponSlots(template, doc).map((entry) => entry.slotIndex));
    const normalized = [...new Set(slotIndices.filter((slot) => Number.isInteger(slot) && slot >= 0 && slot < doc.slots.length && (!validSlots.size || validSlots.has(slot))))].sort((a, b) => a - b);
    record.hiddenWeaponSlots = normalized.length ? normalized : undefined;
    await rebuildPage(record, prepared);
    return record;
  } finally { releaseRun(runId); }
}

/** Puts the parts of the latest repaint back to what they showed before it. Local only. */
export async function undoReskinRepaint(runId: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    if (!record.lastRepaint) throw notReady();
    active.add(runId);
    try {
      record.picks = undoRepaint(record.picks, record.lastRepaint); record.lastRepaint = null;
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Updates non-destructive metadata (`skinName`, `autoAdvance`, `stylePresetId`, `stylePrompt`) on a run without blocking parallel work. */
export async function setReskinMeta(
  runId: string,
  patch: {
    skinName?: string;
    autoAdvance?: boolean;
    stylePresetId?: ReskinStylePresetId | null;
    stylePrompt?: string | null;
  },
): Promise<ReskinRunRecord | undefined> {
  const record = await getRun(runId);
  if (!record || isDeleted(runId)) return undefined;
  if ('skinName' in patch) {
    const cleaned = normalizeSkinName(patch.skinName);
    if (cleaned) record.skinName = cleaned;
    else delete record.skinName;
  }
  if ('autoAdvance' in patch) {
    if (patch.autoAdvance) record.autoAdvance = true;
    else delete record.autoAdvance;
  }
  if ('stylePresetId' in patch) {
    const preset = normalizeReskinStylePresetId(patch.stylePresetId, 'none');
    if (preset === 'none') {
      delete record.stylePresetId;
      delete record.stylePrompt;
    } else {
      record.stylePresetId = preset;
      if (preset !== 'custom') delete record.stylePrompt;
    }
  }
  if ('stylePrompt' in patch) {
    const cleaned = sanitizeReskinStylePrompt(patch.stylePrompt);
    if (cleaned && record.stylePresetId === 'custom') record.stylePrompt = cleaned;
    else delete record.stylePrompt;
  }
  await persistRun(record);
  return record;
}

/** Persists a post-generation visual QA audit onto a received pose request without disturbing active picks. */
export async function savePoseVisualAudit(
  runId: string,
  requestIndex: number,
  audit: PoseVisualAudit,
): Promise<ReskinRunRecord | undefined> {
  const locked = await withRunLock(runId, async () => {
    const record = await getRun(runId);
    if (!record || isDeleted(runId)) return undefined;
    const req = record.requests[requestIndex];
    if (!req || req.kind !== 'pose') return undefined;
    req.poseVisualAudit = audit;
    await persistRun(record);
    return record;
  });
  return locked.acquired ? locked.value : undefined;
}

/** Cancel during the first generation stops it (what was paid for is kept, see stopFirstGeneration); during a repaint only that repaint. */
export async function cancelReskinRun(runId: string, deps: ReskinServiceDeps = defaultReskinDeps): Promise<ReskinRunRecord | undefined> {
  // Decided once, up front: a run worked on in this tab records the outcome itself, even if its loop
  // finishes while this cancel is still waiting on the Host. Writing here then would overwrite that result.
  const wasActive = active.has(runId);
  cancelRequested.add(runId);
  requestConcurrencyPool.cancelQueued(runId);
  const record = await getRun(runId);
  if (!record || ['done', 'waiting', 'failed', 'unknown', 'cancelled'].includes(record.status)) { if (!wasActive) cancelRequested.delete(runId); return record; }
  const scope = cancelScope(record.requests);
  const lastGroup = Math.max(0, ...record.requests.map((request) => request.group));
  const targets = record.requests.map((request, index) => ({ request, index }))
    .filter(({ request }) => request.status !== 'received' && (scope === 'run' || request.group === lastGroup));
  for (const { request, index } of targets) {
    if (request.operationId && !(await getBlob(blobKey.result(runId, index)))) await cancelOperation(request.operationId, projectIdOf(runId), deps);
  }
  if (wasActive) return record;
  // Not worked on in this tab (e.g. stuck after a paused receive): read it again, since a resume may have moved it on.
  const fresh = await getRun(runId);
  if (!fresh || active.has(runId) || isDeleted(runId) || !['generating', 'processing'].includes(fresh.status)) { cancelRequested.delete(runId); return fresh; }
  const indexes = new Set(targets.map(({ index }) => index));
  fresh.requests.forEach((request, index) => { if (indexes.has(index) && request.status !== 'received') request.status = 'cancelled'; });
  if (scope === 'run' && hasPaidResult(fresh.requests) && fresh.requests.some((request) => request.kind === 'sheet')) { unsendUnfinished(fresh.requests); fresh.status = 'waiting'; fresh.checkpoint = 'sheets'; fresh.errorCode = 'RESKIN_GENERATION_CANCELLED'; }
  else if (scope === 'run') { fresh.status = 'cancelled'; fresh.checkpoint = null; }
  else {
    fresh.status = fresh.checkpoint === null && fresh.requests.some((request) => request.kind === 'sheet' && request.status === 'received') ? 'done' : 'waiting';
    if (!fresh.requests.some((request) => request.group === lastGroup && request.status === 'received')) fresh.lastRepaint = null;
  }
  if (!isDeleted(runId)) await saveRun(fresh);
  cancelRequested.delete(runId);
  return fresh;
}

/** Picks up runs interrupted by a reload: receives what was already sent concurrently, skipping runs actively owned by sibling tabs. Never sends anything new. */
export async function resumePendingRuns(deps: ReskinServiceDeps = defaultReskinDeps): Promise<ReskinRunRecord[]> {
  const pending = (await listRuns()).filter((run) => ['preparing', 'generating', 'processing'].includes(run.status) && !active.has(run.runId));
  const updated: ReskinRunRecord[] = [];
  await Promise.all(pending.map(async (initial) => {
    if (isDeleted(initial.runId) || active.has(initial.runId)) return;
    if (await isRunLockedElsewhere(initial.runId)) return;
    await withRunLock(initial.runId, async () => {
      const record = await getRun(initial.runId);
      if (!record || isDeleted(record.runId) || active.has(record.runId) || !['preparing', 'generating', 'processing'].includes(record.status)) return;
      active.add(record.runId);
      try {
        if (record.status === 'preparing') { record.status = 'failed'; record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; await persistRun(record); return; }
        let loaded;
        try { loaded = await preparedForRecord(record); }
        catch (error) {
          if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return;
          record.status = 'failed'; record.errorCode = 'RESKIN_TEMPLATE_CHANGED'; record.checkpoint = null; await persistRun(record); return;
        }
        const { prepared } = loaded;
        if (isLegacyRun(record)) { record.requests = migrateLegacyRequests(record, prepared.sheets); record.checkpoint = 'generated'; await persistRun(record); }
        if (!record.requests.length) { record.status = 'failed'; record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; await persistRun(record); return; }
        const stored = new Set<number>();
        for (let index = 0; index < record.requests.length; index += 1) if (await getBlob(blobKey.result(record.runId, index))) stored.add(index);
        const plan = resumePlan(record.requests, (index) => stored.has(index));
        const applyOne = async (index: number) => {
          await applyResult(record, index, prepared);
          const request = record.requests[index];
          // Sheet-wave results are picked when the wave finishes; a repaint's take effect at once.
          if (request.kind === 'repaint' || (request.kind === 'weapon' && !isSheetWaveGroup(record.requests, request.group) && request.weapon)) { record.picks = pickRequest(record.picks, index, regionsOf(request)); await rebuildPage(record, prepared); }
          await persistRun(record);
        };
        let stopped = false, repaintStopped = false;
        /** True when the result was no picture: a parts sheet stops the first generation, anything else is reported as before. */
        const unreadable = async (index: number): Promise<boolean> => {
          try { await applyOne(index); return false; }
          catch (error) {
            if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
            if (errorCode(error) !== 'RESKIN_RESULT_UNREADABLE' || record.requests[index].kind !== 'sheet') throw error;
            await stopFirstGeneration(record, index, 'failed', 'RESKIN_RESULT_UNREADABLE'); return true;
          }
        };
        for (const index of plan.apply) if (!stopped) stopped = await unreadable(index);
        for (const index of stopped ? [] : plan.receive) {
          if (isDeleted(record.runId)) { stopped = true; break; }
          const outcome = await waitForRequest(record, index, deps);
          if (isDeleted(record.runId)) { stopped = true; break; }
          if (outcome.outcome === 'received') { if (await unreadable(index)) { stopped = true; break; } continue; }
          if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); stopped = true; break; }
          const request = record.requests[index];
          if (request.kind === 'sheet') { await stopFirstGeneration(record, index, outcome.outcome, outcome.errorCode); stopped = true; break; }
          request.status = outcome.outcome; request.errorCode = outcome.errorCode;
          // A wave's weapon request falling through just keeps the sheet version of the weapon;
          // a design or pose request that did not come back leaves the run at that step with its reason.
          if ((request.kind === 'weapon' && isSheetWaveGroup(record.requests, request.group)) || request.kind === 'design' || request.kind === 'pose' || request.kind === 'exploded') { await persistRun(record); continue; }
          repaintStopped = true; await persistRun(record);
        }
        if (stopped || isDeleted(record.runId)) return;
        for (const index of plan.unsentRepaints) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; repaintStopped = true; }
        for (const index of plan.unsentExploded) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; }
        for (const index of plan.unsentWeapons) {
          const request = record.requests[index];
          // Never sent: a repaint's weapon fails like the rest of that repaint; a sheet wave's falls back
          // to the sheet version — unless sheets are unsent too, then 开始生成 sends it with them.
          const isWaveWeapon = isSheetWaveGroup(record.requests, request.group);
          if (isWaveWeapon && plan.unsentSheets.length) continue;
          request.status = 'failed'; request.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
          if (!isWaveWeapon) repaintStopped = true;
        }
        for (const index of [...plan.unsentDesigns, ...plan.unsentPoses]) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; }
        // At the design or pose step (either before sheets exist or during a secondary edit): wait there with its reason.
        if (record.checkpoint === 'design' || record.checkpoint === 'pose' || !record.requests.some((request) => request.kind === 'sheet')) {
          const step = record.checkpoint === 'design' || record.checkpoint === 'pose' ? record.checkpoint : (record.design != null ? 'pose' : 'design');
          const last = record.requests.filter((request) => request.kind === step).at(-1);
          record.status = 'waiting'; record.checkpoint = step;
          record.errorCode = last && last.status !== 'received' ? last.errorCode ?? 'RESKIN_FAILED' : null;
          await persistRun(record); return;
        }
        if (plan.unsentSheets.length) {
          record.status = 'waiting'; record.checkpoint = 'sheets'; record.errorCode = 'RESKIN_GENERATION_INTERRUPTED'; await persistRun(record); return;
        }
        const activeWave = latestSheetGroup(record.requests);
        const waveApplied = record.requests.some((request, index) => request.group === activeWave && request.kind === 'sheet' && Object.values(record.picks).includes(index));
        if (!Object.keys(record.picks).length || (record.checkpoint === 'generated' && !waveApplied && latestCompletedSheetGroup(record.requests) === activeWave)) {
          await finishWaveGeneration(record, prepared, activeWave); return;
        }
        if (record.status === 'processing') await rebuildPage(record, prepared);
        if (record.lastRepaint && !recentlyRepainted(record).length) record.lastRepaint = null;
        record.status = 'waiting'; record.checkpoint ??= 'generated'; record.errorCode = repaintStopped ? 'RESKIN_REPAINT_INTERRUPTED' : null;
        await persistRun(record);
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return;
        record.errorCode = errorCode(error); await persistRun(record).catch(() => undefined);
      } finally {
        const wasDeleted = isDeleted(record.runId);
        releaseRun(record.runId);
        if (!wasDeleted) updated.push(record);
      }
    });
  }));
  return updated;
}
