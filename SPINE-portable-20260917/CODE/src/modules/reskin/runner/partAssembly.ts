import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { ATLAS_MAX_SIDE } from '../core/atlasWrite.ts';
import { extractBackAccessory, type BackAccessoryAttachment, type RibbonStrand } from '../core/backAccessory.ts';
import { clothChainRegions } from '../core/clothChains.ts';
import type {
  PartPlacement, ReskinBackAccessoryMeta, ReskinRequest, ReskinRibbonStrandMeta, ReskinRunRecord, RgbaImage,
  SheetPlan, WeaponPlacement, WeaponTarget, WeaponTurn,
} from '../core/contracts.ts';
import { distanceFrom } from '../core/distance.ts';
import { EVEN_GROWTH, GROWTH_LIMIT, placePartVersion } from '../core/growth.ts';
import { adjustHead, fitHead, headGauge, headShiftInImage, headTurnInImage, placeHead, type HeadFit, type HeadGauge } from '../core/headFit.ts';
import { layInto, polishCutoutEdges } from '../core/headPicture.ts';
import { cloneImage, createImage, readRect, writeRect } from '../core/image.ts';
import { buildRigPoseFrame } from '../core/mannequinGuide.ts';
import { isNeutralStudioBackground } from '../core/neuralMatting.ts';
import { cutRequest, drawnHeadOf, laidOutOriginal, type PreparedReskin } from '../core/pipeline.ts';
import { blendVisiblePosePixels, buildPoseReferenceContext, clampPartToPoseSilhouette, type PoseReferenceContext } from '../core/poseConsistency.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import { resizeRgba } from '../core/resample.ts';
import { ORIGINAL_VERSION } from '../core/revisions.ts';
import type { ShapedPart } from '../core/shapedOutput.ts';
import { enlargeOutline, SHARP_SCALE } from '../core/sharpOutput.ts';
import { matchResult } from '../core/sheet.ts';
import { extractWeapon, fitWeaponInto, weaponFitter } from '../core/weaponImage.ts';
import { weaponGrip } from '../core/weaponSkeleton.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { matteSheetSlots } from '../mattingClient';
import { readSkel } from '../skel/codec.ts';
import { blobKey, deleteBlob, getBlob } from '../storage';
import { decodePng } from '../templateFiles';
import { cachedPoseFrame } from './capture.ts';
import {
  buildAlignedMannequinData, clothChainsOf, headExtraRegionsForRecord, orientHeadToPoseIfApplicable,
  parseVirtualLrRegionName, protagonistPoseFramingOf,
} from './rigPrep.ts';
import {
  activeCompletedGroup, backAccessoryBlobKey, backAccessoryOutsideMaskCache, backAccessoryStrandBlobKey,
  boxOfImage, bytesOf, cachedEvenWiden, decodeResult, errorCode, freeNeuralMatteCache, hasUpgradedRibbonMeta,
  imageCache, isDeleted, isMannequinPoseRequest, persistBlob, pngBlob, poseBlob, poseCacheKey, poseRefCtxCache,
  resolveRibbonMode, sharpCuts, slotRegionsOf, spineFilesOf, staleBackAccessoryBlobs, templateOf, versionPlacementOf,
} from './state.ts';
import { GUIDE_SIZE, type ActiveRibbonStrategy, type ReskinPartExpansion } from './types.ts';

/** Builds and caches the aligned pose-reference context for silhouette clamping, visible-pixel blending, and idle auditing. */
export async function poseReferenceContextOf(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin): Promise<PoseReferenceContext | null> {
  if (record.pose == null) return null;
  const poseReq = record.requests[record.pose];
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}:v23`;
  let cached = poseRefCtxCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return null;
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const framingOpts = protagonistPoseFramingOf(template, doc);
        let frame: PoseFrame;
        try {
          frame = await cachedPoseFrame(template, doc, framingOpts);
        } catch (err) {
          if (typeof document !== 'undefined') throw err;
          frame = buildRigPoseFrame(template, doc, prepared.templateOriginals, { canvasSize: GUIDE_SIZE, ...framingOpts }).frame;
        }
        let mannequinBoneTargets: Array<[number, number]> | undefined;
        if (isMannequinPoseRequest(record, record.pose)) {
          mannequinBoneTargets = buildAlignedMannequinData(
            template,
            doc,
            frame,
            prepared.templateOriginals,
            false,
          ).mannequinBoneTargets;
        }
        return buildPoseReferenceContext({ template, doc, frame, pose, originals: prepared.templateOriginals, mannequinBoneTargets });
      } catch (error) {
        console.warn('reskin: pose reference context skipped', error);
        return null;
      }
    })();
    poseRefCtxCache.set(key, cached);
    cached.catch(() => poseRefCtxCache.delete(key));
  }
  return cached;
}

/** True when a picked part version is a model-drawn free-mode character part eligible for pose silhouette clamping or fidelity blending. */
export function isPoseGuardCandidate(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string): boolean {
  if (record.pose == null || requestIndex === ORIGINAL_VERSION) return false;
  const request = record.requests[requestIndex];
  if (!request) return false;
  if (request.kind === 'weapon' || request.uploaded === true || request.hidden === true || request.fromExploded === true) return false;
  if (prepared.heads.has(regionName)) return false;
  return Boolean(request.freeParts?.[regionName]);
}

export function hasPoseExtractedHead(record: ReskinRunRecord, prepared: PreparedReskin): boolean {
  for (const headRegion of prepared.heads.keys()) {
    const pick = record.picks[headRegion];
    if (pick !== undefined && pick !== ORIGINAL_VERSION && record.requests[pick]?.heads === true) return true;
  }
  return false;
}

/**
 * True when `regionName` is an extra head-bone hair/beard/hat/feather/ornament child slot (`slotsOnHead`)
 * that is already absorbed into the pose-extracted `HEAD` in free-shape mode, and was not explicitly
 * uploaded or targeted by a small manual repaint.
 */
export function isAutoSuppressedHeadExtra(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  headExtras?: ReadonlySet<string> | null,
): boolean {
  if ((record.partMode ?? 'template') !== 'free' || requestIndex === ORIGINAL_VERSION) return false;
  if (!headExtras?.has(regionName)) return false;
  if (!hasPoseExtractedHead(record, prepared)) return false;
  const request = record.requests[requestIndex];
  if (!request || request.uploaded === true || request.fromExploded === true || request.hidden === true) return false;
  if (request.kind === 'repaint' && request.plan.slots.length <= 6) return false;
  return true;
}

export function shouldApplyPoseGuard(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string): boolean {
  const allowBlend = (record.partMode ?? 'template') !== 'free' && record.poseFidelityBlend === true;
  return isPoseGuardCandidate(record, prepared, requestIndex, regionName) && (
    record.poseClamp === true
    || allowBlend
  );
}

export function applyPoseGuard(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  image: RgbaImage,
  placement: PartPlacement,
  poseCtx: PoseReferenceContext | null,
  softClampRegions?: ReadonlySet<string>,
  headExtras?: ReadonlySet<string> | null,
): RgbaImage {
  if (isAutoSuppressedHeadExtra(record, prepared, requestIndex, regionName, headExtras ?? poseCtx?.headExtraRegions)) {
    return createImage(image.width, image.height);
  }
  if (!poseCtx || !shouldApplyPoseGuard(record, prepared, requestIndex, regionName)) return image;
  let out = image;
  if (record.poseClamp === true) {
    out = clampPartToPoseSilhouette({
      image: out,
      placement,
      regionName,
      ctx: poseCtx,
      ...(softClampRegions?.size ? { softClampRegions } : {}),
    }).image;
  }
  if ((record.partMode ?? 'template') !== 'free' && record.poseFidelityBlend === true) {
    out = blendVisiblePosePixels({ image: out, placement, regionName, ctx: poseCtx }).image;
  }
  return out;
}

/** Resolves soft silhouette-clamp regions for Route A cloth-chain parts so AI-completed waist roots are preserved cleanly. */
export async function softClampRegionsOf(
  record: ReskinRunRecord,
  template: StaticTemplate,
  activeStrategy?: ActiveRibbonStrategy,
): Promise<ReadonlySet<string> | undefined> {
  if (record.pose == null || record.poseClamp !== true) return undefined;
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const chains = await clothChainsOf(template, doc, true);
  if (!chains.length) return undefined;
  const strategy = activeStrategy ?? resolveRibbonMode({
    record,
    chains,
    hasRibbonRig: hasUpgradedRibbonMeta(record),
  });
  return strategy === 'cloth-chain' ? clothChainRegions(chains) : undefined;
}

/** Extracts and caches per-side Route B procedural ribbon strands (plus composite fallback) for the run's approved pose image. */
export async function extractAndCacheBackAccessory(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
): Promise<BackAccessoryAttachment | null> {
  if (record.pose == null) return null;
  const compositeKey = backAccessoryBlobKey(record.runId);
  try {
    const poseFile = await poseBlob(record, record.pose);
    if (!poseFile) return null;
    const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
    const doc = readSkel(files.skeletonBytes);
    const framingOpts = protagonistPoseFramingOf(template, doc);
    let frame: PoseFrame;
    try {
      frame = await cachedPoseFrame(template, doc, framingOpts);
    } catch (err) {
      if (typeof document !== 'undefined') throw err;
      frame = buildRigPoseFrame(template, doc, templateOriginals, { canvasSize: GUIDE_SIZE, ...framingOpts }).frame;
    }
    const extracted = extractBackAccessory({ template, doc, frame, pose, originals: templateOriginals });
    backAccessoryOutsideMaskCache.set(poseCacheKey(record), extracted ? extracted.outsideMask : null);
    if (!extracted || !extracted.strands.length) {
      record.backAccessory = null;
      const stale = await staleBackAccessoryBlobs(record.runId);
      for (const [key] of stale) {
        imageCache.delete(key);
        await deleteBlob(key).catch(() => undefined);
      }
      return null;
    }
    const compactFrame: Pick<PoseFrame, 'bones' | 'worldToImage'> & { animation?: string } = {
      bones: frame.bones,
      worldToImage: frame.worldToImage,
      animation: frame.animation,
    };
    const strandMetas: ReskinRibbonStrandMeta[] = extracted.strands.map((strand) => ({
      id: strand.id,
      regionName: strand.regionName,
      guideBounds: strand.guideBounds,
      anchorGuide: strand.anchorGuide,
      tipGuide: strand.tipGuide,
      pixelCount: strand.pixelCount,
      side: strand.side,
    }));
    const meta: ReskinBackAccessoryMeta = {
      regionName: extracted.regionName,
      guideBounds: extracted.guideBounds,
      pixelCount: extracted.pixelCount,
      shareOfCharacter: extracted.shareOfCharacter,
      boneIndex: extracted.boneIndex,
      poseIndex: record.pose,
      frame: compactFrame,
      strands: strandMetas,
      groundY: extracted.groundY,
    };
    record.backAccessory = meta;
    const keepKeys = new Set<string>([compositeKey]);
    await persistBlob(compositeKey, pngBlob(extracted.image));
    imageCache.set(compositeKey, extracted.image);
    for (const strand of extracted.strands) {
      const strandKey = backAccessoryStrandBlobKey(record.runId, strand.regionName);
      keepKeys.add(strandKey);
      await persistBlob(strandKey, pngBlob(strand.image));
      imageCache.set(strandKey, strand.image);
    }
    const stale = await staleBackAccessoryBlobs(record.runId, keepKeys);
    for (const [key] of stale) {
      imageCache.delete(key);
      await deleteBlob(key).catch(() => undefined);
    }
    return {
      image: extracted.image,
      regionName: meta.regionName,
      guideBounds: meta.guideBounds,
      frame: compactFrame,
      boneIndex: meta.boneIndex,
      template,
      strands: extracted.strands,
      groundY: extracted.groundY,
    };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: back-accessory extraction skipped', error);
    return null;
  }
}

/** Resolves the cached multi-strand Route B ribbon rig for the run's current pose, re-extracting lazily for legacy/missing entries. */
export async function resolveBackAccessory(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin): Promise<BackAccessoryAttachment | null> {
  if (record.pose == null) return null;
  if (record.backAccessory === null) return null;
  const meta = record.backAccessory;
  if (meta && meta.poseIndex === record.pose && Array.isArray(meta.strands) && meta.strands.length > 0 && meta.groundY !== undefined) {
    const readCachedImage = async (key: string): Promise<RgbaImage | null> => {
      let image = imageCache.get(key);
      if (!image) {
        const blob = await getBlob(key);
        if (blob) {
          image = decodePng(await bytesOf(blob));
          imageCache.set(key, image);
        }
      }
      return image ?? null;
    };
    const composite = await readCachedImage(backAccessoryBlobKey(record.runId));
    const strands: RibbonStrand[] = [];
    let allStrandsPresent = true;
    for (const strandMeta of meta.strands) {
      const strandImage = await readCachedImage(backAccessoryStrandBlobKey(record.runId, strandMeta.regionName));
      if (!strandImage) { allStrandsPresent = false; break; }
      strands.push({ ...strandMeta, image: strandImage });
    }
    if (allStrandsPresent && strands.length > 0) {
      return {
        image: composite ?? strands[0].image,
        regionName: meta.regionName,
        guideBounds: meta.guideBounds,
        frame: meta.frame,
        template,
        ...(meta.boneIndex !== undefined ? { boneIndex: meta.boneIndex } : {}),
        strands,
        groundY: meta.groundY,
      };
    }
  }
  return extractAndCacheBackAccessory(record, template, prepared.templateOriginals);
}

/** An uploaded part as the user gave it (fitUpload's detail), or null when that is not stored. */
export async function uploadDetail(record: ReskinRunRecord, index: number): Promise<RgbaImage | null> {
  const key = blobKey.upload(record.runId, index), cached = imageCache.get(key);
  if (cached) return cached;
  const blob = await getBlob(key);
  if (!blob) return null;
  const image = decodePng(await bytesOf(blob));
  imageCache.set(key, image);
  return image;
}

export async function versionImage(runId: string, requestIndex: number, regionName: string): Promise<RgbaImage> {
  const key = blobKey.version(runId, requestIndex, regionName);
  const cached = imageCache.get(key);
  if (cached) return cached;
  const blob = await getBlob(key);
  if (!blob) throw new Error(`RESKIN_VERSION_MISSING:${regionName}`);
  const image = decodePng(await bytesOf(blob));
  imageCache.set(key, image);
  return image;
}

/**
 * Returns one picked version fitted into the part's current target box (`prepared.widened` or template original), applying
 * the part's `fill` choice when expanded after generation (② ③). Heads and reshaped weapons are returned unchanged.
 */
export async function versionInCurrentBox(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string, scale: 1 | 2): Promise<RgbaImage> {
  const raw = scale === 1 ? await versionImage(record.runId, requestIndex, regionName) : await sharpVersion(record, prepared, requestIndex, regionName);
  if (prepared.heads.has(regionName) || record.requests[requestIndex]?.kind === 'weapon' || record.requests[requestIndex]?.freeParts?.[regionName]) return raw;
  const stored = scale === 1 ? raw : await versionImage(record.runId, requestIndex, regionName);
  const original = prepared.templateOriginals.get(regionName)!, from = versionPlacementOf(record, prepared, requestIndex, regionName, stored);
  const targetWidened = prepared.widened.get(regionName);
  const to = targetWidened?.placement ?? boxOfImage(original), targetShape = targetWidened?.image ?? original;
  const fill = record.partWiden?.[regionName]?.fill === true && record.requests[requestIndex]?.widenLimits?.[regionName] !== record.partWiden[regionName].limit;
  return placePartVersion({ image: raw, from, to, targetShape, scale, fill });
}

/**
 * What every redrawn part shows now, laid out like the template: its picked version, or the template
 * original. A new-shape weapon has another size, so it is shrunk to fit the old weapon's box (②'s
 * 当前结果 and the repaint style reference then show the weapon actually used).
 */
export async function currentImages(record: ReskinRunRecord, prepared: PreparedReskin, scale: 1 | 2 = 1, poseCtx: PoseReferenceContext | null = null, softClampRegions?: ReadonlySet<string>): Promise<Map<string, RgbaImage>> {
  const images = new Map<string, RgbaImage>();
  // The new parts may come in twice the template's pixels: drawn onto a sheet they are then about as fine as it is.
  const versionAt = (pick: number, regionName: string) => (scale === 1 ? versionImage(record.runId, pick, regionName) : sharpVersion(record, prepared, pick, regionName));
  const headExtras = await headExtraRegionsForRecord(record);
  // Parts sheets laid out before heads had room around them keep the head's own box.
  const sheetGroup = activeCompletedGroup(record);
  const roomy = record.requests.find((request) => request.kind === 'sheet' && request.group === sheetGroup)?.heads === true;
  for (const [regionName, original] of prepared.originals) {
    const pick = record.picks[regionName] ?? ORIGINAL_VERSION;
    const baseHead = prepared.heads.get(regionName);
    const head = baseHead
      ? ((pick !== ORIGINAL_VERSION ? record.requests[pick]?.placements?.[regionName] : undefined) ?? baseHead)
      : undefined;
    if (head) {
      const tplOrig = prepared.templateOriginals.get(regionName)!, version = pick === ORIGINAL_VERSION ? tplOrig : await versionAt(pick, regionName), by = pick === ORIGINAL_VERSION ? 1 : scale;
      const box: PartPlacement = { width: head.width * by, height: head.height * by, offsetX: head.offsetX * by, offsetY: head.offsetY * by };
      const withRoom = pick !== ORIGINAL_VERSION && record.requests[pick].heads === true;
      images.set(regionName, withRoom === roomy ? version : roomy ? layInto(version, box) : readRect(version, -box.offsetX, -box.offsetY, tplOrig.width * by, tplOrig.height * by));
      continue;
    }
    const shaped = pick !== ORIGINAL_VERSION && record.requests[pick]?.kind === 'weapon';
    const pickedDualDomain = pick !== ORIGINAL_VERSION && Boolean(record.requests[pick]?.dualDomainKind);
    if (pickedDualDomain) {
      images.set(regionName, fitWeaponInto(await versionAt(pick, regionName), original.width * scale, original.height * scale));
      continue;
    }
    const pickedFree = pick !== ORIGINAL_VERSION ? record.requests[pick]?.freeParts?.[regionName] : undefined;
    if (shaped) { images.set(regionName, fitWeaponInto(await versionAt(pick, regionName), original.width * scale, original.height * scale)); continue; }
    if (pickedFree && !prepared.freeParts.has(regionName)) {
      const raw = await versionAt(pick, regionName);
      const guardRegion = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
      const guarded = applyPoseGuard(record, prepared, pick, guardRegion, raw, pickedFree, poseCtx, softClampRegions, headExtras);
      images.set(regionName, fitWeaponInto(guarded, original.width * scale, original.height * scale));
      continue;
    }
    if (pickedFree) {
      const raw = await versionAt(pick, regionName);
      const guardRegion = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
      images.set(regionName, applyPoseGuard(record, prepared, pick, guardRegion, raw, pickedFree, poseCtx, softClampRegions, headExtras));
      continue;
    }
    if (pick !== ORIGINAL_VERSION && !pickedFree && prepared.freeParts.has(regionName)) {
      const base = await versionAt(pick, regionName), freeBox = prepared.freeParts.get(regionName)!;
      const scaledBox: PartPlacement = { width: freeBox.width * scale, height: freeBox.height * scale, offsetX: freeBox.offsetX * scale, offsetY: freeBox.offsetY * scale };
      images.set(regionName, base.width === scaledBox.width && base.height === scaledBox.height ? base : layInto(fitWeaponInto(base, prepared.templateOriginals.get(regionName)!.width * scale, prepared.templateOriginals.get(regionName)!.height * scale), scaledBox));
      continue;
    }
    images.set(regionName, pick === ORIGINAL_VERSION ? laidOutOriginal(prepared, regionName) : await versionInCurrentBox(record, prepared, pick, regionName, scale));
  }
  return images;
}

/** Ensures every slot of a specific sheet plan has an image matching its slot box aspect (used for comparison sheets and style anchors). */
export async function sheetSlotImages(record: ReskinRunRecord, prepared: PreparedReskin, plan: SheetPlan, scale: 1 | 2, request?: ReskinRequest, poseCtx: PoseReferenceContext | null = null, softClampRegions?: ReadonlySet<string>): Promise<Map<string, RgbaImage>> {
  const effectivePrepared = await ensurePreparedTrackOriginalsForPlan(record, plan, prepared, request);
  const images = await currentImages(record, effectivePrepared, scale, poseCtx, softClampRegions);
  const slotFree = request?.freeParts;
  for (const slot of plan.slots) {
    const regionName = slot.regionName;
    if (effectivePrepared.heads.has(regionName)) continue;
    const expectedFree = slotFree?.[regionName];
    const current = images.get(regionName);
    if (!current) continue;
    const targetBox = expectedFree ? { width: expectedFree.width * scale, height: expectedFree.height * scale } : { width: effectivePrepared.templateOriginals.get(regionName)!.width * scale, height: effectivePrepared.templateOriginals.get(regionName)!.height * scale };
    if (current.width === targetBox.width && current.height === targetBox.height) continue;
    images.set(regionName, fitWeaponInto(current, targetBox.width, targetBox.height));
  }
  return images;
}

/** The new weapon as request `index` drew it, and where it goes at any size and turn (weaponFitter). */
export async function weaponFitOf(record: ReskinRunRecord, prepared: PreparedReskin, skelBytes: Uint8Array, target: WeaponTarget, index: number): Promise<{ image: RgbaImage; fit: (size: number, turn: number) => { placement: WeaponPlacement; turn: WeaponTurn } }> {
  const original = prepared.templateOriginals.get(target.regionName)!, image = await versionImage(record.runId, index, target.regionName), { weapon } = record.requests[index];
  return { image, fit: weaponFitter({ original, image, placement: weapon!.placement, grip: weaponGrip(readSkel(skelBytes), target, original), bySpan: record.weaponBySpan === true, fitted: weapon!.fitted === true }) };
}

/** A weapon shown `scale` times as large as its stored picture: cut finer from the request's result again, so it does not blur; the stored one when that is not there any more. */
export async function enlargedWeapon(record: ReskinRunRecord, index: number, image: RgbaImage, scale: number): Promise<RgbaImage> {
  const { plan } = record.requests[index], detail = Math.ceil(scale * 4) / 4;
  if (scale <= 1.05 || detail <= 1) return image;
  const key = `${record.runId}:weapon:${index}:${detail}`;
  let finer = imageCache.get(key);
  if (!finer) {
    try {
      // An upload has no result to cut again: the picture as the user gave it, as fine as it is (like extractWeapon), and never
      // larger than an atlas page takes.
      if (record.requests[index].uploaded) {
        const upload = await uploadDetail(record, index);
        const fine = upload ? Math.min(detail, upload.width / image.width, upload.height / image.height, ATLAS_MAX_SIDE / Math.max(image.width, image.height)) : 1;
        finer = fine > 1 ? resizeRgba(upload!, Math.round(image.width * fine), Math.round(image.height * fine)) : image;
      }
      else { const result = await getBlob(blobKey.result(record.runId, index)); finer = result ? extractWeapon(plan, await decodeResult(result), detail)?.image : undefined; }
    } catch { /* the stored picture serves */ }
    imageCache.set(key, finer ??= image);
  }
  return finer;
}

/** The result of one request cut into its parts, `scale` times as large as the template has them. */
export function cutResult(request: ReskinRequest, result: RgbaImage, prepared: PreparedReskin, scale: 1 | 2 = 1, overrides?: Map<string, { image: RgbaImage; picture?: RgbaImage }>) {
  const reqFree = new Map(Object.entries(request.freeParts ?? {}));
  const scaledFree = new Map<string, PartPlacement>();
  const originals = new Map(slotRegionsOf(request).map((regionName) => {
    const freeBox = reqFree.get(regionName);
    if (freeBox) {
      scaledFree.set(regionName, { width: freeBox.width * scale, height: freeBox.height * scale, offsetX: freeBox.offsetX * scale, offsetY: freeBox.offsetY * scale });
      const padded = layInto(prepared.templateOriginals.get(regionName)!, freeBox);
      return [regionName, scale === 1 ? padded : enlargeOutline(padded, scale)];
    }
    const custom = overrides?.get(regionName);
    if (custom) return [regionName, scale === 1 ? custom.image : custom.picture ? resizeRgba(custom.picture, custom.image.width * scale, custom.image.height * scale) : enlargeOutline(custom.image, scale)];
    // Sheets laid out before heads had room around them are cut by the template's outlines, heads included.
    // A template-mode repaint inside a free-mode run uses the template original outline, not the padded box.
    const useTemplate = (!request.heads && prepared.heads.has(regionName)) || (!reqFree.has(regionName) && prepared.freeParts.has(regionName));
    const image = (useTemplate ? prepared.templateOriginals : prepared.originals).get(regionName)!;
    const picture = useTemplate ? undefined : prepared.widened.get(regionName)?.picture;
    return [regionName, scale === 1 ? image : picture ? resizeRgba(picture, image.width * scale, image.height * scale) : enlargeOutline(image, scale)];
  }));
  return cutRequest(request.plan, result, originals, request.heads ? prepared.heads : new Map(), prepared.pictures, scaledFree);
}

/** Outlines each slot of `request` was originally laid out with, for cutting older requests after `partWiden` changed `prepared`. */
export async function requestCutOverrides(record: ReskinRunRecord, prepared: PreparedReskin, request: ReskinRequest): Promise<Map<string, { image: RgbaImage; picture?: RgbaImage }> | undefined> {
  if (!record.partWiden || !Object.keys(record.partWiden).length) return undefined;
  const overrides = new Map<string, { image: RgbaImage; picture?: RgbaImage }>();
  let template: StaticTemplate | null = null;
  for (const regionName of slotRegionsOf(request)) {
    if (prepared.heads.has(regionName)) continue;
    if (request.widenLimits && regionName in request.widenLimits) {
      const limit = request.widenLimits[regionName], original = prepared.templateOriginals.get(regionName)!;
      if (limit <= 0) overrides.set(regionName, { image: original });
      else {
        template ??= await templateOf(record);
        overrides.set(regionName, { image: cachedEvenWiden(template, regionName, original, limit)?.image ?? original });
      }
      continue;
    }
    if (regionName in record.partWiden) {
      if (record.widen?.enabled && regionName in record.widen.parts) {
        const blob = await getBlob(blobKey.widened(record.runId, regionName));
        const pictureBlob = await getBlob(blobKey.picture(record.runId, regionName));
        if (blob) { overrides.set(regionName, { image: decodePng(await bytesOf(blob)), picture: pictureBlob ? decodePng(await bytesOf(pictureBlob)) : undefined }); continue; }
      }
      overrides.set(regionName, { image: prepared.templateOriginals.get(regionName)! });
    }
  }
  return overrides.size ? overrides : undefined;
}

/**
 * Neural-mattes a studio-gray `free`-mode parts sheet using Bundled ONNX ISNet-1024 + linear-sRGB unmixing + `polishCutoutEdges`.
 * Cached per `(runId, requestIndex)` so `applyResult`, `sharpVersion` (`2x`), and `drawnHead` all share the exact burr-free full-res cutouts.
 */
export function neuralMattedFreeSheetOf(
  record: ReskinRunRecord,
  index: number,
  request: ReskinRequest,
  prepared: PreparedReskin,
  decodedResult?: RgbaImage,
): Promise<Map<string, { detail: RgbaImage; suspect: boolean }> | null> {
  if (request.partMode !== 'free' || !isNeutralStudioBackground(request.plan.backgroundColor)) {
    return Promise.resolve(null);
  }
  const key = `${record.runId}:neural-free:${index}`;
  let cached = freeNeuralMatteCache.get(key);
  if (!cached) {
    cached = (async () => {
      const raw = decodedResult ?? await (async () => {
        const blob = await getBlob(blobKey.result(record.runId, index));
        return blob ? decodeResult(blob) : null;
      })();
      if (!raw) return null;
      const { plan: sizedPlan, result: sized } = matchResult(request.plan, raw);
      const matted = await matteSheetSlots(sized, sizedPlan.slots, sizedPlan.backgroundColor);
      if (!matted.size) return null;
      const out = new Map<string, { detail: RgbaImage; suspect: boolean }>();
      for (const slot of sizedPlan.slots) {
        const regionName = slot.regionName;
        const isFreeOrHead = Boolean(request.freeParts?.[regionName]) || (Boolean(request.heads) && prepared.heads.has(regionName));
        if (!isFreeOrHead) continue;
        const entry = matted.get(regionName);
        if (!entry) continue;
        const detail = cloneImage(entry.image);
        polishCutoutEdges(detail);
        let onRim = 0;
        for (let x = 0; x < detail.width; x += 1) {
          if (detail.rgba[x * 4 + 3] >= 128) onRim += 1;
          if (detail.rgba[((detail.height - 1) * detail.width + x) * 4 + 3] >= 128) onRim += 1;
        }
        for (let y = 1; y < detail.height - 1; y += 1) {
          if (detail.rgba[(y * detail.width) * 4 + 3] >= 128) onRim += 1;
          if (detail.rgba[(y * detail.width + detail.width - 1) * 4 + 3] >= 128) onRim += 1;
        }
        const freeBox = request.freeParts?.[regionName];
        const expectedImg = freeBox
          ? layInto(prepared.templateOriginals.get(regionName)!, freeBox)
          : prepared.originals.get(regionName)!;
        let expectedCount = 0;
        for (let a = 3; a < expectedImg.rgba.length; a += 4) if (expectedImg.rgba[a] > 128) expectedCount += 1;
        const scaledExpected = expectedCount * ((detail.width * detail.height) / Math.max(1, expectedImg.width * expectedImg.height));
        let drawnOpaque = 0;
        for (let a = 3; a < detail.rgba.length; a += 4) if (detail.rgba[a] > 128) drawnOpaque += 1;
        const tooSmall = scaledExpected > 0 ? drawnOpaque < scaledExpected * 0.08 : drawnOpaque === 0;
        const clipped = onRim > 0.025 * (slot.width + slot.height);
        out.set(regionName, { detail, suspect: tooSmall || clipped });
      }
      return out.size ? out : null;
    })().catch(() => null);
    freeNeuralMatteCache.set(key, cached);
  }
  return cached;
}

/** Ensures `prepared` includes `templateOriginals` / `originals` (and `freeParts` / expanded head boxes) for any virtual L/R, companion, or phantom slot on `plan` / `request` without mutating cached `prepared`. */
export async function ensurePreparedTrackOriginalsForPlan(
  record: ReskinRunRecord,
  plan: SheetPlan,
  prepared: PreparedReskin,
  request?: ReskinRequest,
): Promise<PreparedReskin> {
  const freeBoxOf = (regionName: string): PartPlacement | undefined => {
    if (request) return request.freeParts?.[regionName];
    const pick = record.picks[regionName];
    return pick !== undefined && pick !== ORIGINAL_VERSION ? record.requests[pick]?.freeParts?.[regionName] : undefined;
  };
  const missingSlots = plan.slots.filter((s) => (
    !prepared.templateOriginals.has(s.regionName)
    || !prepared.originals.has(s.regionName)
    || (Boolean(freeBoxOf(s.regionName)) && !prepared.freeParts.has(s.regionName))
  ));
  const expandedHeads = request?.heads
    ? plan.slots.filter((s) => prepared.heads.has(s.regionName) && Boolean(request.placements?.[s.regionName]))
    : [];
  if (!missingSlots.length && !expandedHeads.length) return prepared;

  const template = await templateOf(record);
  const partMap = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));
  const nextTplOriginals = new Map(prepared.templateOriginals);
  const nextOriginals = new Map(prepared.originals);
  const nextFreeParts = new Map(prepared.freeParts);
  const nextHeads = expandedHeads.length ? new Map(prepared.heads) : prepared.heads;

  for (const slot of missingSlots) {
    const baseName = request?.virtualLrMap?.[slot.regionName]?.baseRegion
      ?? parseVirtualLrRegionName(slot.regionName)?.baseRegionName
      ?? slot.regionName;
    let baseOrig = nextTplOriginals.get(slot.regionName) ?? nextTplOriginals.get(baseName);
    if (!baseOrig) {
      const meta = partMap.get(baseName);
      baseOrig = meta ? extractOriginalPart(prepared.pagePma, meta.region) : createImage(slot.width, slot.height);
    }
    nextTplOriginals.set(slot.regionName, baseOrig);
    const freeBox = freeBoxOf(slot.regionName);
    if (freeBox) {
      nextFreeParts.set(slot.regionName, freeBox);
      nextOriginals.set(slot.regionName, layInto(baseOrig, freeBox));
    } else {
      nextOriginals.set(slot.regionName, baseOrig);
    }
  }

  for (const slot of expandedHeads) {
    const headPlace = request?.placements?.[slot.regionName];
    const baseOrig = nextTplOriginals.get(slot.regionName);
    if (headPlace && baseOrig) {
      nextHeads.set(slot.regionName, headPlace);
      nextOriginals.set(slot.regionName, layInto(baseOrig, headPlace));
    }
  }

  return {
    ...prepared,
    templateOriginals: nextTplOriginals,
    originals: nextOriginals,
    freeParts: nextFreeParts,
    heads: nextHeads,
  };
}

/** Ensures `prepared` includes `templateOriginals` / `originals` for any virtual L/R, companion, or phantom slot on `request`. */
export async function ensurePreparedTrackOriginals(
  record: ReskinRunRecord,
  request: ReskinRequest,
  prepared: PreparedReskin,
): Promise<PreparedReskin> {
  return ensurePreparedTrackOriginalsForPlan(record, request.plan, prepared, request);
}

/** One version of a part in SHARP_SCALE times the pixels, cut from the request's result again; its stored version enlarged when that is not there any more. */
export async function sharpVersion(record: ReskinRunRecord, prepared: PreparedReskin, index: number, regionName: string): Promise<RgbaImage> {
  const key = `${record.runId}:${index}`, request = record.requests[index], stored = await versionImage(record.runId, index, regionName);
  const enlarged = (image: RgbaImage) => resizeRgba(image, stored.width * SHARP_SCALE, stored.height * SHARP_SCALE);
  if (request.kind === 'weapon') return enlarged(await enlargedWeapon(record, index, stored, SHARP_SCALE));
  // A single-part upload stores its own detail blob; a whole-sheet upload stores a result blob and cuts at SHARP_SCALE below.
  if (request.uploaded) {
    const detail = await uploadDetail(record, index);
    if (detail) return resizeRgba(detail, stored.width * SHARP_SCALE, stored.height * SHARP_SCALE);
    if (!(await getBlob(blobKey.result(record.runId, index)))) return enlarged(stored);
  }
  let cuts = sharpCuts.get(key);
  if (!cuts) {
    cuts = (async () => {
      const result = await getBlob(blobKey.result(record.runId, index));
      if (!result) return new Map<string, RgbaImage>();
      const decoded = await decodeResult(result);
      const cutPrep = await ensurePreparedTrackOriginals(record, request, prepared);
      const neuralMap = await neuralMattedFreeSheetOf(record, index, request, cutPrep, decoded);
      const overrides = await requestCutOverrides(record, cutPrep, request);
      const baseCuts = new Map(cutResult(request, decoded, cutPrep, SHARP_SCALE, overrides).parts.map((part) => [part.regionName, part.image]));
      if (neuralMap) {
        for (const [name, { detail }] of neuralMap) {
          const targetBox = request.freeParts?.[name]
            ?? (request.heads && cutPrep.heads.has(name) ? (request.placements?.[name] ?? cutPrep.heads.get(name)) : undefined)
            ?? cutPrep.templateOriginals.get(name);
          if (targetBox) {
            baseCuts.set(name, resizeRgba(detail, targetBox.width * SHARP_SCALE, targetBox.height * SHARP_SCALE));
          }
        }
      }
      if (request.heads && record.pose != null) {
        let tpl: StaticTemplate | null = null;
        for (const [name, cutImg] of baseCuts) {
          if (!cutPrep.heads.has(name)) continue;
          tpl ??= await templateOf(record);
          baseCuts.set(name, await orientHeadToPoseIfApplicable(record, tpl, cutPrep, index, name, cutImg));
        }
      }
      return baseCuts;
    })().catch(() => new Map<string, RgbaImage>());
    sharpCuts.set(key, cuts);
  }
  return (await cuts).get(regionName) ?? enlarged(stored);
}

/** A head as large as the model drew it, cut from the request's result again; its stored version when that is not there any more. */
export async function drawnHead(record: ReskinRunRecord, prepared: PreparedReskin, index: number, regionName: string): Promise<RgbaImage> {
  const key = `${record.runId}:head:${index}:${regionName}`, cached = imageCache.get(key);
  if (cached) return cached;
  let image: RgbaImage | undefined;
  // A single-part uploaded head is as large as the user gave it; a whole-sheet upload cuts from its stored result.
  if (record.requests[index].uploaded) image = (await uploadDetail(record, index)) ?? undefined;
  if (!image) try {
    const neuralMap = await neuralMattedFreeSheetOf(record, index, record.requests[index], prepared);
    const neuralHead = neuralMap?.get(regionName);
    if (neuralHead) image = neuralHead.detail;
    else {
      const result = await getBlob(blobKey.result(record.runId, index));
      if (result) image = drawnHeadOf(record.requests[index].plan, await decodeResult(result), regionName, prepared.originals, prepared.pictures);
    }
  } catch { /* the stored version serves */ }
  image ??= await versionImage(record.runId, index, regionName);
  image = await orientHeadToPoseIfApplicable(record, await templateOf(record), prepared, index, regionName, image);
  imageCache.set(key, image);
  return image;
}

/** The template head's size and chin, which a new head is fitted to (headFit.ts); null when its skeleton does not say. */
export async function gaugeOf(prepared: PreparedReskin, template: StaticTemplate, regionName: string): Promise<HeadGauge | null> {
  return headGauge(template, readSkel((await spineFilesOf(template)).skeletonBytes), regionName, prepared.templateOriginals.get(regionName)!);
}

/** How a head version is made as big as the template's and put on its neck, before the sliders: measured on its picture, or for an upload kept from the head it replaced. */
export async function baseHeadFit(record: ReskinRunRecord, prepared: PreparedReskin, gauge: HeadGauge | null, index: number, regionName: string): Promise<HeadFit | null> {
  const request = record.requests[index];
  if (request.uploaded) return request.headFit ?? null;
  const placement = request.placements?.[regionName] ?? prepared.heads.get(regionName)!;
  return gauge && fitHead(
    await versionImage(record.runId, index, regionName),
    placement,
    gauge,
    record.pose != null ? { poseAligned: true } : undefined,
  );
}

/** Where a new head goes: as big as the template's and on its neck (headFit.ts), then as the four sliders say. */
export async function placedHeadAtScale(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  template: StaticTemplate,
  index: number,
  regionName: string,
  detailScale: 1 | 2 = 1,
): Promise<ShapedPart> {
  const original = prepared.templateOriginals.get(regionName)!;
  const placement = record.requests[index]?.placements?.[regionName] ?? prepared.heads.get(regionName)!;
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const gauge = headGauge(template, doc, regionName, original);
  const turn = headTurnInImage(doc, regionName, original, record.headTurn ?? 0);
  const shift = headShiftInImage(doc, regionName, original, record.headShift ?? 0);
  const fit = adjustHead(
    await baseHeadFit(record, prepared, gauge, index, regionName),
    gauge?.chin ?? [original.width / 2, original.height],
    original,
    record.headSize ?? 100,
    record.headRise ?? 0,
    turn,
    shift,
  );
  if (fit) {
    const placed = placeHead(await drawnHead(record, prepared, index, regionName), placement, fit, detailScale);
    return { regionName, original, widened: placed, image: placed.image };
  }
  const image = detailScale === 1
    ? await versionImage(record.runId, index, regionName)
    : resizeRgba(await drawnHead(record, prepared, index, regionName), placement.width * detailScale, placement.height * detailScale);
  return { regionName, original, widened: { image, placement }, image };
}

export async function placedHead(record: ReskinRunRecord, prepared: PreparedReskin, template: StaticTemplate, index: number, regionName: string): Promise<ShapedPart> {
  return placedHeadAtScale(record, prepared, template, index, regionName, 1);
}

export function partExpansionOf(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  doc: ReturnType<typeof readSkel>,
  regionName: string,
  current: number,
  isCompanionRegion = false,
): ReskinPartExpansion {
  const curReq = current !== ORIGINAL_VERSION ? record.requests[current] : undefined;
  const isCompTrack = isCompanionRegion || curReq?.trackRole === 'phantom-completion' || curReq?.trackRole === 'companion-sheet';
  if (!isCompTrack && prepared.heads.has(regionName)) return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'head' };
  if (curReq?.kind === 'weapon') return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'weapon' };
  const baseRegionName = parseVirtualLrRegionName(regionName)?.baseRegionName ?? regionName;
  if (prepared.parts.some((p) => p.regionName === baseRegionName && p.lane === 'weapon') && curReq?.freeParts?.[regionName]) {
    return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'weapon' };
  }
  if (!partUses(doc, baseRegionName).length) return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'linked' };
  const override = record.partWiden?.[regionName];
  if (override) return override.limit <= 0 ? { canExpand: true, source: 'none', limit: 0, fill: false } : { canExpand: true, source: 'part', limit: override.limit, fill: Boolean(override.fill) };
  const hasFreeBox = Boolean(curReq?.freeParts?.[regionName]);
  if (!hasFreeBox && record.widen?.enabled && regionName in record.widen.parts) {
    return record.widen.mode === 'even'
      ? { canExpand: true, source: 'even', limit: record.widen.limit ?? EVEN_GROWTH, fill: false }
      : { canExpand: true, source: 'pose', limit: record.widen.limit ?? GROWTH_LIMIT, fill: false };
  }
  return { canExpand: true, source: 'none', limit: 0, fill: false };
}

/** Uniform all-round pixel padding (`>= 2px`) for a part of size `origW × origH` expanded by `limit` (`0.01..1.0`). */
export function computeUniformWidenPad(origW: number, origH: number, limit: number): number {
  return Math.max(2, Math.round(Math.sqrt(origW * origH) * limit));
}

/** Uniform all-round `PartPlacement` box around `(0, 0, origW, origH)` for `limit` (`0.01..1.0`). */
export function computeUniformWidenBox(origW: number, origH: number, limit: number): PartPlacement {
  const pad = computeUniformWidenPad(origW, origH, limit);
  return {
    offsetX: -pad,
    offsetY: -pad,
    width: origW + pad * 2,
    height: origH + pad * 2,
  };
}

/** Bounding union of two `PartPlacement` boxes in 1x template-original coordinates. */
export function unionPartPlacements(a: PartPlacement, b: PartPlacement): PartPlacement {
  const left = Math.min(a.offsetX, b.offsetX);
  const top = Math.min(a.offsetY, b.offsetY);
  const right = Math.max(a.offsetX + a.width, b.offsetX + b.width);
  const bottom = Math.max(a.offsetY + a.height, b.offsetY + b.height);
  return {
    offsetX: left,
    offsetY: top,
    width: right - left,
    height: bottom - top,
  };
}

/**
 * Builds a 1x target shape mask (`targetBox.width × targetBox.height`) by placing `origImg` at
 * `(-targetBox.offsetX, -targetBox.offsetY)` and dilating its opaque silhouette outward by `pad` pixels
 * (plus unioning any opaque pixels of `placedTex`), so `widenInPlace` (`grownPixels` -> `ringOf`)
 * pushes the `SkelMesh` outer ring outward by `pad` pixels even when `fill === false`.
 */
export function buildDilatedShapeMask(
  origImg: RgbaImage,
  pad: number,
  targetBox: PartPlacement,
  placedTex?: RgbaImage | null,
): RgbaImage {
  const w = targetBox.width;
  const h = targetBox.height;
  const seedBits = new Uint8Array(w * h);
  let hasSeed = false;
  for (let y = 0; y < origImg.height; y += 1) {
    const ty = y - targetBox.offsetY;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < origImg.width; x += 1) {
      const tx = x - targetBox.offsetX;
      if (tx < 0 || tx >= w) continue;
      if (origImg.rgba[(y * origImg.width + x) * 4 + 3] >= 16) {
        seedBits[ty * w + tx] = 1;
        hasSeed = true;
      }
    }
  }
  if (!hasSeed) {
    for (let y = 0; y < origImg.height; y += 1) {
      const ty = y - targetBox.offsetY;
      if (ty < 0 || ty >= h) continue;
      for (let x = 0; x < origImg.width; x += 1) {
        const tx = x - targetBox.offsetX;
        if (tx < 0 || tx >= w) continue;
        seedBits[ty * w + tx] = 1;
      }
    }
  }
  const dist = distanceFrom({ width: w, height: h, bits: seedBits });
  const maskImg = createImage(w, h);
  for (let p = 0; p < w * h; p += 1) {
    const fromPlaced = Boolean(placedTex && placedTex.width === w && placedTex.height === h && placedTex.rgba[p * 4 + 3] >= 16);
    if (dist[p] <= pad || fromPlaced) {
      const idx = p * 4;
      maskImg.rgba[idx] = 255;
      maskImg.rgba[idx + 1] = 255;
      maskImg.rgba[idx + 2] = 255;
      maskImg.rgba[idx + 3] = 255;
    }
  }
  return maskImg;
}

/**
 * Places (and optionally edge-fills when `fill === true`) a part's texture (`sourceImg` at `sourceBox`)
 * into `union(sourceBox, widenBox)` alongside its dilated 1x `shapeMaskImg` for `widenInPlace`.
 */
export function buildExplicitlyWidenedPartImages(input: {
  origImg: RgbaImage;
  sourceImg: RgbaImage;
  sourceBox: PartPlacement;
  limit: number;
  fill: boolean;
  scale?: 1 | 2;
  precomputedShapeMask1x?: RgbaImage;
}): {
  pad: number;
  widenBox: PartPlacement;
  targetBox: PartPlacement;
  shapeMaskImg: RgbaImage;
  finalTex: RgbaImage;
} {
  const { origImg, sourceImg, sourceBox, limit, fill, scale = 1, precomputedShapeMask1x } = input;
  const pad = computeUniformWidenPad(origImg.width, origImg.height, limit);
  const widenBox = computeUniformWidenBox(origImg.width, origImg.height, limit);
  const targetBox = unionPartPlacements(sourceBox, widenBox);
  const expW = Math.max(1, Math.round(sourceBox.width * scale));
  const expH = Math.max(1, Math.round(sourceBox.height * scale));
  const sizedSource = (sourceImg.width === expW && sourceImg.height === expH)
    ? sourceImg
    : resizeRgba(sourceImg, expW, expH);

  let shapeMaskImg = precomputedShapeMask1x;
  if (!shapeMaskImg) {
    const source1x = scale === 1
      ? sizedSource
      : resizeRgba(sizedSource, sourceBox.width, sourceBox.height);
    const placed1x = createImage(targetBox.width, targetBox.height);
    writeRect(placed1x, source1x, sourceBox.offsetX - targetBox.offsetX, sourceBox.offsetY - targetBox.offsetY);
    shapeMaskImg = buildDilatedShapeMask(origImg, pad, targetBox, placed1x);
  }

  const finalTex = placePartVersion({
    image: sizedSource,
    from: sourceBox,
    to: targetBox,
    targetShape: shapeMaskImg,
    scale,
    fill,
  });

  return { pad, widenBox, targetBox, shapeMaskImg, finalTex };
}

/**
 * Scheme A Case 2: detects whether a picked phantom request with `freeBox` (from Step 3 `涂鸦扩展 / 四周扩框`,
 * Step 4 `'free'`-mode local repaint, or an enlarged single-part upload) contains genuine opaque pixels
 * extending outside `origImg` so its `SkelMesh` outer ring should automatically widen via `widenInPlace`.
 */
export function resolvePhantomAutoOuterWiden(input: {
  record: ReskinRunRecord;
  request: ReskinRequest;
  regionName: string;
  origImg: RgbaImage;
  raw: RgbaImage;
  freeBox?: PartPlacement;
}): { placement: PartPlacement; sizedRaw: RgbaImage } | null {
  const { record, request, regionName, origImg, raw, freeBox } = input;
  if (!freeBox) return null;
  if (record.partWiden?.[regionName]?.limit === 0) return null;
  const origW = origImg.width;
  const origH = origImg.height;
  const isAutoUvBatch = request.kind === 'repaint'
    && request.uploaded === true
    && request.trackRole === 'phantom-completion'
    && request.plan.sheetIndex === -1;
  if (isAutoUvBatch) return null;

  const hasExplicitIntent = Boolean(
    record.customSheetPartOverrides?.[regionName]
    || record.customSheetPartBoxes?.[regionName]
    || request.kind === 'repaint'
    || request.uploaded === true,
  );
  if (!hasExplicitIntent) return null;

  const isUnshiftedSingleUpload = request.uploaded === true
    && freeBox.offsetX === 0
    && freeBox.offsetY === 0
    && (freeBox.width !== origW || freeBox.height !== origH);
  if (isUnshiftedSingleUpload && raw.width <= origW && raw.height <= origH) {
    return null;
  }
  const effBox: PartPlacement = isUnshiftedSingleUpload
    ? {
        offsetX: -Math.floor((freeBox.width - origW) / 2),
        offsetY: -Math.floor((freeBox.height - origH) / 2),
        width: freeBox.width,
        height: freeBox.height,
      }
    : freeBox;

  const sizedRaw = (raw.width === effBox.width && raw.height === effBox.height)
    ? raw
    : resizeRgba(raw, effBox.width, effBox.height);

  let outsideRectPixels = 0;
  for (let y = 0; y < sizedRaw.height; y += 1) {
    const oy = y + effBox.offsetY;
    for (let x = 0; x < sizedRaw.width; x += 1) {
      if (sizedRaw.rgba[(y * sizedRaw.width + x) * 4 + 3] < 16) continue;
      const ox = x + effBox.offsetX;
      if (ox < 0 || oy < 0 || ox >= origW || oy >= origH) {
        outsideRectPixels += 1;
      }
    }
  }
  if (outsideRectPixels >= 12) {
    return { placement: effBox, sizedRaw };
  }

  // Also cover Step 3 doodle extensions painted into transparent interior headroom of `origImg` (>= 4px outside `origImg` silhouette).
  if (record.customSheetPartOverrides?.[regionName] || record.customSheetPartBoxes?.[regionName]) {
    const w = effBox.width;
    const h = effBox.height;
    const seedBits = new Uint8Array(w * h);
    let hasOrigOpaque = false;
    for (let y = 0; y < origH; y += 1) {
      const ty = y - effBox.offsetY;
      if (ty < 0 || ty >= h) continue;
      for (let x = 0; x < origW; x += 1) {
        const tx = x - effBox.offsetX;
        if (tx < 0 || tx >= w) continue;
        if (origImg.rgba[(y * origW + x) * 4 + 3] >= 16) {
          seedBits[ty * w + tx] = 1;
          hasOrigOpaque = true;
        }
      }
    }
    if (hasOrigOpaque) {
      const dist = distanceFrom({ width: w, height: h, bits: seedBits });
      let farOutsideHullPixels = 0;
      for (let p = 0; p < w * h; p += 1) {
        if (sizedRaw.rgba[p * 4 + 3] >= 16 && dist[p] >= 4) {
          farOutsideHullPixels += 1;
        }
      }
      if (farOutsideHullPixels >= 24) {
        return { placement: effBox, sizedRaw };
      }
    }
  }

  return null;
}
