import { zipSync } from 'fflate';
import { encodeBrowserRgbaPng } from '../../image-processing/browserPngCodec';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { FixedImagePlace, SlotLocalTransform } from '../../template-index/staticTemplateRepository';
import { extractOriginalPart } from '../core/atlasPage.ts';
import type {
  PartPlacement, PoseVisualAudit, ReskinCompanionPolicy, ReskinPartWiden, ReskinRequest, ReskinRibbonMode,
  ReskinRunRecord, RgbaImage, SheetPlan, WeaponPlacement,
} from '../core/contracts.ts';
import {
  clipImageToOutline, composePieceIntoBox, opaqueBoundsOf, pasteWorkspaceBox, tightPastePlacement,
  type ExplodedPiece, type PasteTransform,
} from '../core/explodedSlice.ts';
import { clampGrowth } from '../core/growth.ts';
import { headGauge, isHeadMirrored, type HeadFit } from '../core/headFit.ts';
import { layInto } from '../core/headPicture.ts';
import { createImage } from '../core/image.ts';
import {
  fitChainStrikeHeadToRearAnchor,
  scaleCompositeGroupUnitsCoupled,
} from '../core/multiWeaponAssembly.ts';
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
import { fitWeaponInto } from '../core/weaponImage.ts';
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
import { applyResult, fitPhantomCutoutToOriginalUv, outputOf, rebuildPage } from './outputBuilder.ts';
import {
  applyPoseGuard, baseHeadFit, buildExplicitlyWidenedPartImages, gaugeOf, partExpansionOf, placedHead,
  poseReferenceContextOf, resolvePhantomAutoOuterWiden, sharpVersion, shouldApplyPoseGuard, softClampRegionsOf,
  versionImage, versionInCurrentBox, weaponFitOf,
} from './partAssembly.ts';
import {
  editablePrepared, parseVirtualLrRegionName, phantomUvBlobKey, preparedForRecord, preparedOf,
  rigidWeaponUnitsOf, templateDnaOfDoc, weaponTargetOf,
} from './rigPrep.ts';
import { finishWaveGeneration, layOutSheets, stopFirstGeneration, switchRunCompanionsToHarmonize } from './generation.ts';

export { switchRunCompanionsToHarmonize };
import {
  active, activeCompletedGroup, boxOfImage, bytesOf, cancelRequested, decodeResult, errorCode, forget,
  imageCache, isDeleted, isKnownRunRegion, newRequest, normalizeSkinName, normalizeUpload, notReady,
  persistBlob, persistRun, pngBlob, projectIdOf, regionsOf, releaseRun, requestOutlineMeta, requireRun,
  runExclusiveMutation, spineFilesOf, templateCanBeSharp, templateOf,
} from './state.ts';
import { cancelOperation, waitForRequest } from './transport.ts';
import { defaultReskinDeps, type ReskinPasteTargetInfo, type ReskinServiceDeps, type ReskinStage } from './types.ts';

/** Shows another version of one part (-1 = the template original). Local only. */
export async function chooseReskinPartVersion(runId: string, regionName: string, requestIndex: number): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    if (!versionsOf(record.requests, regionName).includes(requestIndex) || !(await isEditableRegionOfRun(record, prepared, regionName))) throw notReady();
    if (requestIndex === ORIGINAL_VERSION && !prepared.originals.has(regionName) && !parseVirtualLrRegionName(regionName)) {
      const tpl = await templateOf(record);
      if (!tpl.runtimeSets[0]?.parts.some((p) => p.regionName === regionName)) throw notReady();
    }
    active.add(runId);
    try {
      const prevPick = record.picks[regionName] ?? ORIGINAL_VERSION;
      const prevReq = prevPick === ORIGINAL_VERSION ? null : record.requests[prevPick];
      const targetReq = requestIndex === ORIGINAL_VERSION ? null : record.requests[requestIndex];
      if (targetReq?.hidden === true && prevPick !== requestIndex) {
        const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
        targetReq.group = group;
        record.lastRepaint = beginRepaint(record.picks, [regionName], group);
      } else if (
        prevReq?.hidden === true
        && targetReq?.hidden !== true
        && record.lastRepaint
        && Object.keys(record.lastRepaint.before).length === 1
        && regionName in record.lastRepaint.before
      ) {
        record.lastRepaint = null;
      }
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

async function isEditableRegionOfRun(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  regionName: string,
  preloaded?: { template: StaticTemplate; doc: ReturnType<typeof readSkel> },
): Promise<boolean> {
  if (isKnownRunRegion(record, prepared, regionName)) return true;
  const template = preloaded?.template ?? await templateOf(record);
  const doc = preloaded?.doc ?? readSkel((await spineFilesOf(template)).skeletonBytes);
  const baseName = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
  const dna = templateDnaOfDoc(template, doc);
  return dna.companions.some((c) => c.regions.includes(baseName));
}

export async function uploadTargetOf(record: ReskinRunRecord, prepared: PreparedReskin, regionName: string): Promise<UploadTarget> {
  const pick = record.picks[regionName] ?? ORIGINAL_VERSION, request = pick === ORIGINAL_VERSION ? null : record.requests[pick];
  const widenOverride = record.partWiden?.[regionName];
  const widenLimit = widenOverride?.limit ?? 0;
  const parsedLr = parseVirtualLrRegionName(regionName);
  const baseName = parsedLr?.baseRegionName ?? regionName;
  const preloadedTpl = await templateOf(record);
  const preloadedSkelBytes = (await spineFilesOf(preloadedTpl)).skeletonBytes;
  const preloadedDoc = readSkel(preloadedSkelBytes);
  const preloadedDna = templateDnaOfDoc(preloadedTpl, preloadedDoc);
  const isTrackCompanionOrPhantom = Boolean(
    parsedLr
    || request?.trackRole === 'phantom-completion'
    || request?.trackRole === 'companion-sheet'
    || preloadedDna.companions.some((c) => c.regions.includes(baseName)),
  );
  if (!prepared.originals.has(regionName) || request?.dualDomainKind || isTrackCompanionOrPhantom) {
    if (request?.dualDomainKind) {
      const current = pick === ORIGINAL_VERSION && prepared.templateOriginals.has(regionName)
        ? prepared.templateOriginals.get(regionName)!
        : await versionImage(record.runId, pick, regionName);
      const placement: PartPlacement = { width: current.width, height: current.height, offsetX: 0, offsetY: 0 };
      return { kind: 'free', box: { width: current.width, height: current.height }, current, placement };
    }
    const template = preloadedTpl;
    const tplPart = template.runtimeSets[0]?.parts.find((p) => p.regionName === baseName);
    const origImg = prepared.templateOriginals.get(baseName)
      ?? (tplPart ? extractOriginalPart(prepared.pagePma, tplPart.region) : null);
    const doc = preloadedDoc;
    const canWidenMesh = Boolean(origImg && partUses(doc, baseName).length > 0);

    if (pick === ORIGINAL_VERSION) {
      if (!origImg) throw notReady();
      if (canWidenMesh && widenLimit > 0) {
        const built = buildExplicitlyWidenedPartImages({
          origImg,
          sourceImg: origImg,
          sourceBox: boxOfImage(origImg),
          limit: widenLimit,
          fill: Boolean(widenOverride?.fill),
        });
        return {
          kind: 'free',
          box: { width: built.targetBox.width, height: built.targetBox.height },
          current: built.finalTex,
          placement: built.targetBox,
        };
      }
      const placement: PartPlacement = { width: origImg.width, height: origImg.height, offsetX: 0, offsetY: 0 };
      return { kind: 'free', box: { width: origImg.width, height: origImg.height }, current: origImg, placement };
    }
    const raw = await versionImage(record.runId, pick, regionName).catch(async () => {
      const uvBlob = await getBlob(phantomUvBlobKey(record.runId, regionName));
      if (uvBlob) return decodeResult(uvBlob);
      if (origImg) return origImg;
      throw notReady();
    });
    const dna = templateDnaOfDoc(template, doc);
    const isPhantomRegion = request?.trackRole === 'phantom-completion'
      || dna.companions.some((c) => c.kind === 'phantom_avatar' && c.regions.includes(baseName));
    const freeBox = request?.freeParts?.[regionName];
    const isUnshiftedSingleUpload = Boolean(
      request?.uploaded === true
      && origImg
      && freeBox
      && freeBox.offsetX === 0
      && freeBox.offsetY === 0
      && (freeBox.width !== origImg.width || freeBox.height !== origImg.height),
    );

    if (canWidenMesh && widenLimit > 0 && origImg) {
      const hasPositionedFree = Boolean(freeBox && !isUnshiftedSingleUpload);
      const sourceBox: PartPlacement = hasPositionedFree ? freeBox! : boxOfImage(origImg);
      const sourceImg = hasPositionedFree
        ? inBox(raw, { width: freeBox!.width, height: freeBox!.height })
        : fitWeaponInto(raw, origImg.width, origImg.height);
      const built = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg,
        sourceBox,
        limit: widenLimit,
        fill: Boolean(widenOverride?.fill),
      });
      return {
        kind: 'free',
        box: { width: built.targetBox.width, height: built.targetBox.height },
        current: built.finalTex,
        placement: built.targetBox,
      };
    }

    if (isPhantomRegion && tplPart) {
      if (canWidenMesh && origImg && request) {
        const autoWide = resolvePhantomAutoOuterWiden({
          record,
          request,
          regionName,
          origImg,
          raw,
          freeBox,
        });
        if (autoWide) {
          return {
            kind: 'free',
            box: { width: autoWide.placement.width, height: autoWide.placement.height },
            current: autoWide.sizedRaw,
            placement: autoWide.placement,
          };
        }
      }
      const fitted = fitPhantomCutoutToOriginalUv(
        raw,
        tplPart.region.originalWidth,
        tplPart.region.originalHeight,
        freeBox,
        1,
        isUnshiftedSingleUpload,
      );
      const placement: PartPlacement = { width: fitted.width, height: fitted.height, offsetX: 0, offsetY: 0 };
      return { kind: 'free', box: { width: fitted.width, height: fitted.height }, current: fitted, placement };
    }
    const placement: PartPlacement = freeBox ?? { width: raw.width, height: raw.height, offsetX: 0, offsetY: 0 };
    const sized = inBox(raw, { width: placement.width, height: placement.height });
    return { kind: 'free', box: { width: placement.width, height: placement.height }, current: sized, placement };
  }
  if (request?.kind === 'weapon' && request.weapon) {
    // The new-shape weapon in use: its own picture and box, held where it is at 100 %.
    const template = await templateOf(record);
    const skelBytes = (await spineFilesOf(template)).skeletonBytes;
    const singleTarget = await weaponTargetOf(template);
    const target = singleTarget?.regionName === regionName
      ? singleTarget
      : (await rigidWeaponUnitsOf(template, readSkel(skelBytes))).get(regionName)?.target ?? null;
    if (!target) throw notReady();
    const current = await versionImage(record.runId, pick, regionName), { fit } = await weaponFitOf(record, prepared, skelBytes, target, pick);
    return { kind: 'weapon', box: { width: current.width, height: current.height }, current, placement: fit(100, 0).placement };
  }
  const redrawn = prepared.originals.get(regionName)!, box = { width: redrawn.width, height: redrawn.height }, head = prepared.heads.get(regionName);
  if (head) {
    // A head goes into the box with room around it; one shown in the template's own box (原版, an older parts sheet) is laid into it, where it stays.
    const roomy = request?.heads === true, shown = pick === ORIGINAL_VERSION ? prepared.templateOriginals.get(regionName)! : await versionImage(record.runId, pick, regionName);
    const headFit = roomy ? await baseHeadFit(record, prepared, await gaugeOf(prepared, await templateOf(record), regionName), pick, regionName) : null;
    const effHead = request?.placements?.[regionName] ?? head;
    return { kind: 'head', box: { width: effHead.width, height: effHead.height }, current: inBox(roomy ? shown : layInto(shown, effHead), { width: effHead.width, height: effHead.height }), headFit };
  }
  const freeBox = request?.freeParts?.[regionName];
  if (freeBox) {
    const raw = await versionImage(record.runId, pick, regionName);
    const guardNeeded = shouldApplyPoseGuard(record, prepared, pick, regionName);
    const template = guardNeeded ? await templateOf(record) : null;
    const poseCtx = template ? await poseReferenceContextOf(record, template, prepared) : null;
    const softClamp = template ? await softClampRegionsOf(record, template) : undefined;
    const shown = inBox(applyPoseGuard(record, prepared, pick, regionName, raw, freeBox, poseCtx, softClamp), { width: freeBox.width, height: freeBox.height });
    if (widenLimit > 0 && prepared.templateOriginals.has(regionName)) {
      const origImg = prepared.templateOriginals.get(regionName)!;
      const built = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: shown,
        sourceBox: freeBox,
        limit: widenLimit,
        fill: Boolean(widenOverride?.fill),
      });
      return {
        kind: 'free',
        box: { width: built.targetBox.width, height: built.targetBox.height },
        current: built.finalTex,
        placement: built.targetBox,
      };
    }
    return { kind: 'free', box: { width: freeBox.width, height: freeBox.height }, current: shown, placement: freeBox };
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
  if (!(await isEditableRegionOfRun(record, prepared, regionName, { template, doc: readSkel((await spineFilesOf(template)).skeletonBytes) }))) throw notReady();
  const target = await uploadTargetOf(record, prepared, regionName), pick = record.picks[regionName] ?? ORIGINAL_VERSION;
  if (record.outputScale !== SHARP_SCALE) return pngBlob(target.current);
  // As fine as the output has it; a picture laid into a larger box (原版) has no more detail than it shows.
  if (target.kind === 'part' && pick !== ORIGINAL_VERSION) return pngBlob(await versionInCurrentBox(record, prepared, pick, regionName, SHARP_SCALE));
  const widenOverride = record.partWiden?.[regionName];
  if (target.kind === 'free' && widenOverride && widenOverride.limit > 0) {
    const baseName = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
    const tplPart = template.runtimeSets[0]?.parts.find((p) => p.regionName === baseName);
    const origImg = prepared.templateOriginals.get(baseName)
      ?? (tplPart ? extractOriginalPart(prepared.pagePma, tplPart.region) : null);
    if (origImg) {
      const req = pick === ORIGINAL_VERSION ? null : record.requests[pick];
      const freeBox = req?.freeParts?.[regionName];
      const isUnshiftedSingle = Boolean(
        req?.uploaded === true && freeBox && freeBox.offsetX === 0 && freeBox.offsetY === 0
        && (freeBox.width !== origImg.width || freeBox.height !== origImg.height),
      );
      const hasPosFree = Boolean(freeBox && !isUnshiftedSingle);
      const sourceBox: PartPlacement = hasPosFree ? freeBox! : boxOfImage(origImg);
      let source2x: RgbaImage;
      if (pick === ORIGINAL_VERSION) {
        source2x = resizeRgba(origImg, origImg.width * SHARP_SCALE, origImg.height * SHARP_SCALE);
      } else {
        let sharpRaw = await sharpVersion(record, prepared, pick, regionName);
        if (hasPosFree && shouldApplyPoseGuard(record, prepared, pick, regionName)) {
          const poseCtx = await poseReferenceContextOf(record, template, prepared);
          const softClamp = await softClampRegionsOf(record, template);
          sharpRaw = applyPoseGuard(record, prepared, pick, regionName, sharpRaw, freeBox!, poseCtx, softClamp);
        }
        source2x = hasPosFree
          ? inBox(sharpRaw, { width: freeBox!.width * SHARP_SCALE, height: freeBox!.height * SHARP_SCALE })
          : fitWeaponInto(sharpRaw, origImg.width * SHARP_SCALE, origImg.height * SHARP_SCALE);
      }
      const built2x = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: source2x,
        sourceBox,
        limit: widenOverride.limit,
        fill: Boolean(widenOverride.fill),
        scale: SHARP_SCALE,
      });
      return pngBlob(built2x.finalTex);
    }
  }
  const stored = pick === ORIGINAL_VERSION ? null : await versionImage(runId, pick, regionName).catch(() => null);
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
    if (!(await isEditableRegionOfRun(record, prepared, regionName))) throw notReady();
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
  const skelBytes = (await spineFilesOf(template)).skeletonBytes;
  const doc = readSkel(skelBytes);
  const singleTarget = await weaponTargetOf(template);
  const target = singleTarget?.regionName === regionName
    ? singleTarget
    : (await rigidWeaponUnitsOf(template, doc)).get(regionName)?.target ?? null;
  if (target?.regionName === regionName) {
    let current = original;
    let currentPlacement = boxOfImage(original);
    if (pick !== ORIGINAL_VERSION) {
      if (request?.kind === 'weapon' && request.weapon) {
        const { image, fit } = await weaponFitOf(record, prepared, skelBytes, target, pick);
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
    if (!(await isEditableRegionOfRun(record, prepared, regionName))) throw notReady();
    const currentPick = record.picks[regionName] ?? ORIGINAL_VERSION;
    if (currentPick !== ORIGINAL_VERSION && record.requests[currentPick]?.hidden === true) return record;
    active.add(runId);
    try {
      const target = await uploadTargetOf(record, prepared, regionName);
      const { width, height } = target.box;
      const blank = createImage(width, height);
      const detail = record.outputScale === SHARP_SCALE ? createImage(width * SHARP_SCALE, height * SHARP_SCALE) : blank;
      const existingIndex = record.requests.findIndex(
        (req) => req.hidden === true && req.status === 'received' && req.plan.slots.length === 1 && req.plan.slots[0]?.regionName === regionName,
      );
      const index = existingIndex >= 0 ? existingIndex : record.requests.length;
      const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
      const request: ReskinRequest = {
        ...newRequest(target.kind === 'weapon' ? 'weapon' : 'repaint', group, plan, ''), status: 'received', uploaded: true, hidden: true,
        ...(target.kind === 'free' ? { partMode: 'free' as const, freeParts: { [regionName]: target.placement } } : target.kind === 'part' ? requestOutlineMeta(record, prepared, [regionName]) : {}),
      };
      if (target.kind === 'weapon') request.weapon = { placement: target.placement, touchesEdge: false, fitted: true };
      if (target.kind === 'head') { request.heads = true; request.headFit = target.headFit; }
      if (existingIndex >= 0) record.requests[existingIndex] = request;
      else record.requests.push(request);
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

/** Where the new-shape weapon(s) in use go at any size and turn, so the preview follows sliders at 60fps across single & multi-weapon templates. */
export async function weaponPlacesOf(runId: string): Promise<((size: number, turn: number) => FixedImagePlace[]) | null> {
  const record = await requireRun(runId);
  const pickedWeaponEntries = Object.entries(record.picks).filter(
    ([, pick]) => pick !== ORIGINAL_VERSION && record.requests[pick]?.kind === 'weapon' && Boolean(record.requests[pick]?.weapon),
  );
  const { template, prepared } = await preparedForRecord(record);
  const { skeletonBytes } = await spineFilesOf(template);
  const doc = readSkel(skeletonBytes);
  const output = await outputOf(runId);
  const liveDoc = output ? readSkel(output.skeleton) : doc;
  const slotShift = Math.max(0, liveDoc.slots.length - doc.slots.length);
  const skinShift = Math.max(0, liveDoc.skins.length - doc.skins.length);

  // Fast legacy single-weapon path (100% bit-exact with single-weapon tests)
  const singleTarget = await weaponTargetOf(template);
  if (
    singleTarget
    && pickedWeaponEntries.length === 1
    && pickedWeaponEntries[0][0] === singleTarget.regionName
    && record.requests[pickedWeaponEntries[0][1]]?.trackRole !== 'multi-weapon'
  ) {
    const index = pickedWeaponEntries[0][1];
    const original = prepared.templateOriginals.get(singleTarget.regionName)!;
    const { fit } = await weaponFitOf(record, prepared, skeletonBytes, singleTarget, index);
    return (size, turn) => {
      const at = fit(size, turn);
      return weaponRegions(doc, singleTarget, original, at.placement, at.turn).map(({ x, y, rotation, width, height }, use) => ({
        skin: singleTarget.uses[use].skin + skinShift,
        slot: singleTarget.uses[use].slot + slotShift,
        attachment: singleTarget.uses[use].attachment,
        x, y, rotation, width, height,
      }));
    };
  }

  const rigidMap = await rigidWeaponUnitsOf(template, doc);
  if (rigidMap.size === 0) return null;

  // Multi-weapon (`independent`, `chain`, `composite`, `mirrored`): preload picked weapon images & fitters
  const compositeGroupsSeen = new Set<string>();
  const unitSolvers: Array<(size: number, turn: number) => FixedImagePlace[]> = [];

  for (const [regionName, desc] of rigidMap) {
    if (desc.relation === 'composite' && desc.groupUnits.every((u) => u.strategy === 'rigid_free_reshape')) {
      if (compositeGroupsSeen.has(desc.groupId)) continue;
      const anyActiveInGroup = desc.groupUnits.some((u) => {
        const p = record.picks[u.regionName];
        return p !== undefined && p !== ORIGINAL_VERSION;
      });
      if (!anyActiveInGroup) continue;
      compositeGroupsSeen.add(desc.groupId);
      const basePlacements = new Map<string, WeaponPlacement>();
      for (const u of desc.groupUnits) {
        const p = record.picks[u.regionName];
        const w = p !== undefined && p !== ORIGINAL_VERSION ? record.requests[p]?.weapon : null;
        basePlacements.set(u.regionName, w?.placement ?? {
          width: u.originalSize.width,
          height: u.originalSize.height,
          offsetX: 0,
          offsetY: 0,
        });
      }
      unitSolvers.push((size, turn) => {
        const coupled = scaleCompositeGroupUnitsCoupled(desc.groupUnits, basePlacements, size / 100, turn);
        const places: FixedImagePlace[] = [];
        for (const u of desc.groupUnits) {
          const c = coupled.get(u.regionName);
          if (!c) continue;
          const uTarget = { regionName: u.regionName, uses: u.uses };
          weaponRegions(doc, uTarget, u.originalSize, c.placement, c.turn).forEach(({ x, y, rotation, width, height }, useIdx) => {
            places.push({
              skin: u.uses[useIdx].skin + skinShift,
              slot: u.uses[useIdx].slot + slotShift,
              attachment: u.uses[useIdx].attachment,
              x, y, rotation, width, height,
            });
          });
        }
        return places;
      });
      continue;
    }

    const pickIdx = record.picks[regionName];
    if (pickIdx === undefined || pickIdx === ORIGINAL_VERSION) continue;
    const req = record.requests[pickIdx];
    if (req?.kind !== 'weapon' || !req.weapon) continue;
    const original = prepared.templateOriginals.get(regionName);
    if (!original) continue;

    if (desc.relation === 'chain' && desc.unit.grip) {
      const wImg = await versionImage(record.runId, pickIdx, regionName);
      const anchor = desc.unit.unclampedBoneOriginPx ?? { x: desc.unit.grip.x, y: desc.unit.grip.y };
      const direction: [number, number] = [desc.unit.grip.dirX, desc.unit.grip.dirY];
      const basePlacement = req.weapon.placement;
      const isFitted = req.weapon.fitted === true;
      unitSolvers.push((size, turn) => {
        const at = fitChainStrikeHeadToRearAnchor({
          original,
          image: wImg,
          placement: basePlacement,
          anchor,
          direction,
          sizePercent: size,
          turnDegrees: turn,
          bySpan: record.weaponBySpan === true,
          fitted: isFitted,
        });
        return weaponRegions(doc, desc.target, original, at.placement, at.turn.degrees ? at.turn : null).map(({ x, y, rotation, width, height }, useIdx) => ({
          skin: desc.target.uses[useIdx].skin + skinShift,
          slot: desc.target.uses[useIdx].slot + slotShift,
          attachment: desc.target.uses[useIdx].attachment,
          x, y, rotation, width, height,
        }));
      });
    } else {
      const { fit } = await weaponFitOf(record, prepared, skeletonBytes, desc.target, pickIdx);
      unitSolvers.push((size, turn) => {
        const at = fit(size, turn);
        return weaponRegions(doc, desc.target, original, at.placement, at.turn).map(({ x, y, rotation, width, height }, useIdx) => ({
          skin: desc.target.uses[useIdx].skin + skinShift,
          slot: desc.target.uses[useIdx].slot + slotShift,
          attachment: desc.target.uses[useIdx].attachment,
          x, y, rotation, width, height,
        }));
      });
    }
  }

  if (!unitSolvers.length) return null;
  return (size, turn) => unitSolvers.flatMap((solve) => solve(size, turn));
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
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const currentPrepared = await editablePrepared(record);
    const template = await templateOf(record);
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    if (!(await isEditableRegionOfRun(record, currentPrepared, regionName, { template, doc }))) throw notReady();
    const baseName = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
    if (!partUses(doc, baseName).length) throw new Error('RESKIN_WIDEN_UNSUPPORTED');
    const dna = templateDnaOfDoc(template, doc);
    const isCompanionOrPhantom = dna.companions.some((c) => c.regions.includes(baseName));
    const pickIdx = record.picks[regionName] ?? ORIGINAL_VERSION;
    const state = partExpansionOf(record, currentPrepared, doc, regionName, pickIdx, isCompanionOrPhantom);
    if (!state.canExpand) throw new Error(state.reason === 'linked' ? 'RESKIN_WIDEN_UNSUPPORTED' : 'RESKIN_RUN_NOT_READY');
    const nextLimit = change.limit === undefined ? state.limit : (!Number.isFinite(change.limit) || Math.round(change.limit * 100) <= 0 ? 0 : clampGrowth(change.limit));
    const nextFill = nextLimit <= 0 ? false : Boolean(change.fill ?? (state.source === 'part' ? state.fill : false));
    const stepOneHas = Boolean(record.widen?.enabled && regionName in record.widen.parts);
    const hasAutoFreeBox = Boolean(
      pickIdx !== ORIGINAL_VERSION
      && record.requests[pickIdx]?.freeParts?.[regionName]
      && isCompanionOrPhantom,
    );
    const needsExplicitZero = stepOneHas || hasAutoFreeBox;
    const existingEntry = record.partWiden?.[regionName];
    const alreadyZero = needsExplicitZero ? existingEntry?.limit === 0 : !existingEntry;
    const same = (state.source === 'none' && nextLimit === 0 && alreadyZero)
      || (state.source === 'part' && state.limit === nextLimit && state.fill === nextFill);
    if (same) return record;
    const previous = record.partWiden ? { ...record.partWiden } : undefined;
    const nextMap: Record<string, ReskinPartWiden> = { ...(record.partWiden ?? {}) };
    if (nextLimit <= 0 && !needsExplicitZero) delete nextMap[regionName];
    else nextMap[regionName] = nextLimit <= 0 ? { limit: 0 } : { limit: nextLimit, ...(nextFill ? { fill: true } : {}) };
    record.partWiden = Object.keys(nextMap).length ? nextMap : undefined;
    active.add(runId);
    try {
      const reference = await getBlob(blobKey.reference(runId));
      if (!reference) throw new Error('RESKIN_TEMPLATE_CHANGED');
      const prepared = await preparedOf(record, template, reference);
      await rebuildPage(record, prepared);
      await persistRun(record);
      return record;
    } catch (error) {
      record.partWiden = previous;
      forget(runId);
      throw error;
    } finally { releaseRun(runId); }
  });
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

/** Updates non-destructive metadata (`skinName`, `autoAdvance`, `stylePresetId`, `stylePrompt`, `companionPolicies`) on a run. */
export async function setReskinMeta(
  runId: string,
  patch: {
    skinName?: string;
    autoAdvance?: boolean;
    stylePresetId?: ReskinStylePresetId | null;
    stylePrompt?: string | null;
    companionPolicies?: Record<string, ReskinCompanionPolicy>;
    switchCompanionsToHarmonize?: boolean;
  },
): Promise<ReskinRunRecord | undefined> {
  if (patch.switchCompanionsToHarmonize) {
    return switchRunCompanionsToHarmonize(runId);
  }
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
  if (patch.companionPolicies) {
    record.companionPolicies = { ...(record.companionPolicies ?? {}), ...patch.companionPolicies };
    if (record.userConfig) {
      record.userConfig = {
        ...record.userConfig,
        companionPolicies: { ...(record.userConfig.companionPolicies ?? {}), ...patch.companionPolicies },
      };
    }
    if (record.errorCode === 'RESKIN_BUDGET_CAP_EXCEEDED') {
      record.errorCode = null;
    }
    if (record.status === 'waiting' && record.checkpoint === 'sheets' && !active.has(runId)) {
      const template = await templateOf(record).catch(() => null);
      const reference = await getBlob(blobKey.reference(runId));
      if (template && reference) {
        active.add(runId);
        try {
          await layOutSheets(record, template, reference);
          return record;
        } finally {
          releaseRun(runId);
        }
      }
    }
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

export type ResumePendingRunHooks = {
  onStart?: (record: ReskinRunRecord) => void;
  onProgress?: (record: ReskinRunRecord, stage: ReskinStage, detail?: { sheet: number; of: number }) => void;
  onFinish?: (record: ReskinRunRecord, meta: { recoveredCount: number; interruptedUnsentCount: number }) => void;
};

/** Picks up runs interrupted by a reload: receives what was already sent concurrently, skipping runs actively owned by sibling tabs. Never sends anything new. */
export async function resumePendingRuns(
  deps: ReskinServiceDeps = defaultReskinDeps,
  hooks?: ResumePendingRunHooks,
): Promise<ReskinRunRecord[]> {
  const pending = (await listRuns()).filter((run) => ['preparing', 'generating', 'processing'].includes(run.status) && !active.has(run.runId));
  const updated: ReskinRunRecord[] = [];
  await Promise.all(pending.map(async (initial) => {
    if (isDeleted(initial.runId) || active.has(initial.runId)) return;
    if (await isRunLockedElsewhere(initial.runId)) return;
    await withRunLock(initial.runId, async () => {
      const record = await getRun(initial.runId);
      if (!record || isDeleted(record.runId) || active.has(record.runId) || !['preparing', 'generating', 'processing'].includes(record.status)) return;
      active.add(record.runId);
      let recoveredCount = 0;
      let interruptedUnsentCount = 0;
      hooks?.onStart?.(structuredClone(record));
      try {
        if (record.status === 'preparing') {
          interruptedUnsentCount += 1;
          record.status = 'failed';
          record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
          await persistRun(record);
          return;
        }
        let loaded;
        try { loaded = await preparedForRecord(record); }
        catch (error) {
          if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return;
          record.status = 'failed'; record.errorCode = 'RESKIN_TEMPLATE_CHANGED'; record.checkpoint = null; await persistRun(record); return;
        }
        const { prepared } = loaded;
        if (isLegacyRun(record)) { record.requests = migrateLegacyRequests(record, prepared.sheets); record.checkpoint = 'generated'; await persistRun(record); }
        if (!record.requests.length) {
          interruptedUnsentCount += 1;
          record.status = 'failed';
          record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
          await persistRun(record);
          return;
        }
        const stored = new Set<number>();
        for (let index = 0; index < record.requests.length; index += 1) if (await getBlob(blobKey.result(record.runId, index))) stored.add(index);
        const plan = resumePlan(record.requests, (index) => stored.has(index));
        const applyOne = async (index: number) => {
          await applyResult(record, index, prepared);
          const request = record.requests[index];
          if (request.status === 'received') recoveredCount += 1;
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
        const receiveList = stopped ? [] : plan.receive;
        for (const [pos, index] of receiveList.entries()) {
          if (isDeleted(record.runId)) { stopped = true; break; }
          const receiveStage: ReskinStage = record.requests[index]?.kind === 'repaint' ? 'repainting' : 'generating';
          hooks?.onProgress?.(record, receiveStage, { sheet: pos + 1, of: receiveList.length });
          const outcome = await waitForRequest(record, index, deps);
          if (isDeleted(record.runId)) { stopped = true; break; }
          if (outcome.outcome === 'received') {
            hooks?.onProgress?.(record, 'processing', { sheet: pos + 1, of: receiveList.length });
            if (await unreadable(index)) { stopped = true; break; }
            continue;
          }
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
        for (const index of plan.unsentRepaints) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; repaintStopped = true; interruptedUnsentCount += 1; }
        for (const index of plan.unsentExploded) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; interruptedUnsentCount += 1; }
        for (const index of plan.unsentWeapons) {
          const request = record.requests[index];
          // Never sent: a repaint's weapon fails like the rest of that repaint; a sheet wave's falls back
          // to the sheet version — unless sheets are unsent too, then 开始生成 sends it with them.
          const isWaveWeapon = isSheetWaveGroup(record.requests, request.group);
          if (isWaveWeapon && plan.unsentSheets.length) continue;
          request.status = 'failed'; request.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
          interruptedUnsentCount += 1;
          if (!isWaveWeapon) repaintStopped = true;
        }
        for (const index of [...plan.unsentDesigns, ...plan.unsentPoses]) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; interruptedUnsentCount += 1; }
        // At the design or pose step (either before sheets exist or during a secondary edit): wait there with its reason.
        if (record.checkpoint === 'design' || record.checkpoint === 'pose' || !record.requests.some((request) => request.kind === 'sheet')) {
          const step = record.checkpoint === 'design' || record.checkpoint === 'pose' ? record.checkpoint : (record.design != null ? 'pose' : 'design');
          const last = record.requests.filter((request) => request.kind === step).at(-1);
          record.status = 'waiting'; record.checkpoint = step;
          record.errorCode = last && last.status !== 'received' ? last.errorCode ?? 'RESKIN_FAILED' : null;
          await persistRun(record); return;
        }
        if (plan.unsentSheets.length) {
          interruptedUnsentCount += plan.unsentSheets.length;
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
        if (!wasDeleted) {
          updated.push(record);
          hooks?.onFinish?.(structuredClone(record), { recoveredCount, interruptedUnsentCount });
        }
      }
    });
  }));
  return updated;
}
