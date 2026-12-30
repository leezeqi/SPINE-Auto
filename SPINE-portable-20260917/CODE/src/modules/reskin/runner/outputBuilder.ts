import { encodeLargeRgbaPng } from '../../image-processing/browserPngCodec';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { RuntimeOverride } from '../../template-index/staticTemplateRepository';
import { extractAppendageSheetParts, type ExtractedAppendagePart } from '../core/appendageSheet.ts';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from '../core/atlasWrite.ts';
import { backAccessoryRegions, type BackAccessoryAttachment } from '../core/backAccessory.ts';
import { clothChainRegions, hasSideClothChains, type ClothChainInfo } from '../core/clothChains.ts';
import { compileCrossStructureSpine } from '../core/crossStructureCompiler.ts';
import type { PartPlacement, ReskinRequest, ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import { extractDominantOklchPalette, harmonizeTextureOklab } from '../core/effectHarmonizer.ts';
import { opaqueBoundsOf } from '../core/explodedSlice.ts';
import { extractExplodedSheet } from '../core/freePart.ts';
import { placePartVersion } from '../core/growth.ts';
import { layInto } from '../core/headPicture.ts';
import { createImage, premultiply, readRect, writeRect } from '../core/image.ts';
import { compileUnifiedV23SpineOutput } from '../core/index.ts';
import type { ReshapedWeaponUnitInput } from '../core/multiWeaponAssembly.ts';
import { isNeutralStudioBackground } from '../core/neuralMatting.ts';
import { extractPaperDollParts, type ExtractedPaperDollPart } from '../core/paperDollSheet.ts';
import type { PreparedReskin } from '../core/pipeline.ts';
import type { PoseReferenceContext } from '../core/poseConsistency.ts';
import { resizeRgba } from '../core/resample.ts';
import {
  ORIGINAL_VERSION, composePage, latestCompletedSheetGroup, producedRegionsOf, summarizeWarnings, versionsOf,
} from '../core/revisions.ts';
import { buildShapedOutput, type ShapedPart, type ShapedWeapon } from '../core/shapedOutput.ts';
import { canBeSharp, SHARP_SCALE, sharpBase, sharpenOutput } from '../core/sharpOutput.ts';
import { fitWeaponInto, extractWeapon } from '../core/weaponImage.ts';
import { attachmentPath, expandHiddenWeaponSlots, hideSkeletonSlots } from '../core/weaponSkeleton.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { prepareCrossStructurePoseStage } from '../crossStructurePipeline';
import { matteRgbaImage, matteSheetSlots } from '../mattingClient';
import { reshapedWeaponOf } from '../requestPlan';
import { heavyComputeMutex } from '../scheduler';
import { readSkel, writeSkel } from '../skel/codec.ts';
import { blobKey, getBlob, listBlobKeys } from '../storage';
import {
  applyPoseGuard, buildExplicitlyWidenedPartImages, cutResult, enlargedWeapon, neuralMattedFreeSheetOf,
  placedHead, placedHeadAtScale, poseReferenceContextOf, resolveBackAccessory, resolvePhantomAutoOuterWiden,
  sharpVersion, shouldApplyPoseGuard, versionImage, versionInCurrentBox, weaponFitOf,
} from './partAssembly.ts';
import {
  clothChainsOf, colourPictures, headExtraRegionsForRecord, orientHeadToPoseIfApplicable,
  parseVirtualLrRegionName, phantomUvBlobKey, resolveRunUserConfig, templateDnaOfDoc, weaponTargetOf,
} from './rigPrep.ts';
import {
  configuredRibbonMode, decodeResult, dualDomainExtractCache, errorCode, getSharpTemplateBase,
  hasRouteARoutedRequests, hasUpgradedRibbonMeta, imageCache, isDeleted, isDualDomainWaveActive, outputRevision,
  persistBlob, persistRunWith, pngBlob, poseAuditCache, resolveRibbonMode, sheetPlansOf, spineFilesOf, templateOf,
  boxOfImage,
} from './state.ts';
import {
  extraPages, GUIDE_SIZE, OUTPUT_RULES, type ActiveRibbonStrategy,
} from './types.ts';

/**
 * Writes the output the picks describe: the template page with the picked versions, and — while a new-shape
 * weapon or a version of a widened part is picked — the rewritten skeleton, atlas and any extra page.
 * Refreshes the warnings, and saves the record with the output it describes.
 */
export async function rebuildPage(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  return heavyComputeMutex.run(() => rebuildPageInner(record, prepared));
}

export async function extractDualDomainWaveParts(
  record: ReskinRunRecord,
  template: StaticTemplate,
  skelBytes: Uint8Array,
  waveGroup: number,
): Promise<{ appendageParts: ExtractedAppendagePart[]; paperDollParts: ExtractedPaperDollPart[] }> {
  const meta = record.dualDomain!;
  const waveSheetIndices = record.requests
    .map((req, idx) => ({ req, idx }))
    .filter(({ req }) => req.kind === 'sheet' && req.group === waveGroup && Boolean(req.dualDomainKind));
  const sig = `${record.runId}:${waveGroup}:${waveSheetIndices.map(({ req, idx }) => `${idx}:${req.dualDomainKind}:${req.status}`).join(',')}`;
  const cached = dualDomainExtractCache.get(sig);
  if (cached) return cached;

  const task = (async () => {
    const stage = { ...prepareCrossStructurePoseStage({ template, skelBytes, canvasSize: GUIDE_SIZE }), backgroundHex: meta.backgroundHex };
    const appReq = waveSheetIndices.find(({ req }) => req.dualDomainKind === 'appendages');
    let appendageParts: ExtractedAppendagePart[] = [];
    if (appReq && meta.appendagePlan) {
      const appBlob = await getBlob(blobKey.result(record.runId, appReq.idx));
      if (appBlob) {
        appendageParts = await extractAppendageSheetParts(
          meta.appendagePlan,
          await decodeResult(appBlob),
          (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
        );
      }
    }

    const pdReqs = waveSheetIndices
      .filter(({ req }) => req.dualDomainKind === 'paperdoll')
      .sort((a, b) => (a.req.dualDomainSheetIndex ?? 0) - (b.req.dualDomainSheetIndex ?? 0));
    const pdResults: RgbaImage[] = [];
    for (const entry of pdReqs) {
      const blob = await getBlob(blobKey.result(record.runId, entry.idx));
      if (!blob) throw new Error(`PAPERDOLL_SHEET_RESULT_MISSING:${entry.idx}`);
      pdResults.push(await decodeResult(blob));
    }
    const paperDollParts = await extractPaperDollParts(
      meta.paperDollBundle,
      pdResults,
      stage.viewport,
      (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
    );
    return { appendageParts, paperDollParts };
  })();

  dualDomainExtractCache.set(sig, task);
  task.catch(() => dualDomainExtractCache.delete(sig));
  return task;
}

export async function rebuildDualDomainOutput(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  const template = await templateOf(record);
  const files = await spineFilesOf(template);
  const meta = record.dualDomain!;
  const waveGroup = meta.waveGroup;
  const stage = {
    ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
    backgroundHex: meta.backgroundHex,
  };
  const { appendageParts, paperDollParts } = await extractDualDomainWaveParts(record, template, files.skeletonBytes, waveGroup);

  const compiled = compileCrossStructureSpine({
    template,
    skelBytes: files.skeletonBytes,
    atlasText: files.atlasText,
    pagesPma: [prepared.pagePma],
    rigProfile: stage.rigProfile,
    viewport: stage.viewport,
    inventory: meta.inventory,
    paperDollParts,
    appendageParts,
    supersededTemplateRegions: meta.paperDollBundle.supersededTemplateRegions,
  });

  // Sync exact compiled straight-alpha part textures into each wave request's version blobs so thumbnails & 2x `.spine` export match 1:1.
  const waveReqs = record.requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => request.kind === 'sheet' && request.group === waveGroup && request.status === 'received' && Boolean(request.dualDomainKind));
  for (const { request, index } of waveReqs) {
    for (const regionName of producedRegionsOf(request)) {
      const exact = compiled.straightAlphaImages.get(regionName);
      if (!exact) continue;
      const vKey = blobKey.version(record.runId, index, regionName);
      const cur = imageCache.get(vKey);
      if (!cur || cur.width !== exact.width || cur.height !== exact.height) {
        await persistBlob(vKey, pngBlob(exact));
        imageCache.set(vKey, exact);
      }
    }
  }

  const effectiveStraightImages = new Map(compiled.straightAlphaImages);
  const extraReplacements = new Map<string, RgbaImage>();
  const userHiddenRegions = new Set<string>();
  const pickedStats: Array<{ suspect: boolean; aspectMismatch: boolean }> = [];
  const suspects: string[] = [];

  for (const [regionName, pick] of Object.entries(record.picks)) {
    if (pick === ORIGINAL_VERSION) {
      if (compiled.hiddenRegions.has(regionName)) continue;
      const orig = prepared.templateOriginals.get(regionName);
      if (orig) {
        effectiveStraightImages.set(regionName, orig);
        extraReplacements.set(regionName, premultiply(orig));
      } else {
        userHiddenRegions.add(regionName);
      }
      continue;
    }
    const req = record.requests[pick];
    if (!req) continue;
    const suspect = req.suspects.includes(regionName);
    pickedStats.push({ suspect, aspectMismatch: req.aspectMismatch });
    if (suspect) suspects.push(regionName);

    if (req.dualDomainKind && req.group === waveGroup) continue;
    if (req.hidden === true) {
      userHiddenRegions.add(regionName);
      const base = effectiveStraightImages.get(regionName) ?? prepared.templateOriginals.get(regionName);
      if (base) {
        const blank = createImage(base.width, base.height);
        effectiveStraightImages.set(regionName, blank);
        extraReplacements.set(regionName, blank);
      }
      continue;
    }
    const overrideImg = await versionImage(record.runId, pick, regionName);
    const base = compiled.straightAlphaImages.get(regionName) ?? prepared.templateOriginals.get(regionName);
    const fitted = base && (overrideImg.width !== base.width || overrideImg.height !== base.height)
      ? fitWeaponInto(overrideImg, base.width, base.height)
      : overrideImg;
    effectiveStraightImages.set(regionName, fitted);
    extraReplacements.set(regionName, premultiply(fitted));
  }

  let finalDoc = compiled.doc;
  const slotsToHide = new Set<number>();
  if (record.hiddenWeaponSlots?.length) {
    const baseDoc = readSkel(files.skeletonBytes);
    const expanded = expandHiddenWeaponSlots(template, baseDoc, record.hiddenWeaponSlots);
    const wantedSlotNames = new Set(expanded.map((idx) => baseDoc.slots[idx]?.name).filter(Boolean));
    for (let sIdx = 0; sIdx < finalDoc.slots.length; sIdx += 1) {
      if (wantedSlotNames.has(finalDoc.slots[sIdx]?.name)) slotsToHide.add(sIdx);
    }
  }
  if (userHiddenRegions.size > 0) {
    for (let sIdx = 0; sIdx < finalDoc.slots.length; sIdx += 1) {
      const group = finalDoc.skins[0]?.slots.find((g) => g.slot === sIdx);
      if (!group || !group.entries.length) continue;
      const allHidden = group.entries.every((entry) => {
        const r = attachmentPath(finalDoc, entry.key, entry.attachment);
        return r !== null && userHiddenRegions.has(r);
      });
      if (allHidden) slotsToHide.add(sIdx);
    }
  }
  const finalSkelBytes = slotsToHide.size > 0 ? writeSkel(hideSkeletonSlots(finalDoc, [...slotsToHide])) : compiled.skeletonBytes;

  let finalAtlasText = compiled.atlasText;
  let finalPagesPma = compiled.pagesPma;
  if (extraReplacements.size > 0) {
    const repacked = repackAtlas({
      doc: parseAtlasText(compiled.atlasText),
      pagesPma: compiled.pagesPma.map((p) => p.image),
      replace: [...extraReplacements.entries()].map(([name, image]) => ({ name, image })),
    });
    finalAtlasText = writeAtlasText(repacked.doc);
    finalPagesPma = repacked.doc.pages.map((p, idx) => ({ name: p.name, image: repacked.pagesPma[idx] }));
  }

  record.warnings = summarizeWarnings(sheetPlansOf(record), pickedStats);
  record.suspectRegions = suspects.sort();
  record.outputRules = OUTPUT_RULES;

  if (record.outputScale === SHARP_SCALE) {
    const sharpEligible = canBeSharp(finalPagesPma.map((p) => ({ width: p.image.width, height: p.image.height })));
    if (sharpEligible) {
      try {
        const pictures = new Map<string, RgbaImage>();
        for (const [regionName, img] of effectiveStraightImages) {
          pictures.set(regionName, resizeRgba(img, img.width * SHARP_SCALE, img.height * SHARP_SCALE));
        }
        const sharpBaseForTemplate = getSharpTemplateBase(`${template.templateId}:${template.version}`, files.atlasText, prepared.pagePma);
        const sharp = sharpenOutput({
          atlasText: finalAtlasText,
          pages: finalPagesPma.map((p) => p.image),
          base: sharpBaseForTemplate,
          pictures,
        });
        const sharpPages: Blob[] = [];
        for (const { image } of sharp.pagesPma) {
          sharpPages.push(new Blob([await encodeLargeRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
        }
        await saveOutput(record, { pages: sharpPages, skeleton: finalSkelBytes, atlasText: sharp.atlasText });
        return;
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
        console.warn('reskin: dual-domain sharp output kept at native 2K scale', error);
      }
    }
    record.outputScale = 1;
  }

  await saveOutput(record, {
    pages: finalPagesPma.map((entry) => pngBlob(entry.image)),
    skeleton: finalSkelBytes,
    atlasText: finalAtlasText,
  });
}

/**
 * Maps a `phantom_avatar` cutout (`raw`) back into its fixed original Spine UV envelope (`origW * scale × origH * scale`)
 * without skeleton modifications:
 * - When `freeBox` (`request.freeParts?.[regionName]`) was laid out via `layInto(orig, freeBox)`, accurately reverses
 *   `layInto` by resizing `raw` to `(freeBox.width * scale, freeBox.height * scale)` if needed and extracting
 *   `readRect(scaled, -freeBox.offsetX * scale, -freeBox.offsetY * scale, origW * scale, origH * scale)` with ZERO
 *   `fitWeaponInto` margin shrinkage or UV root-joint drift!
 */
export function fitPhantomCutoutToOriginalUv(
  raw: RgbaImage,
  origW: number,
  origH: number,
  freeBox?: PartPlacement,
  scale: 1 | 2 = 1,
  isUploadedSinglePart = false,
): RgbaImage {
  const targetOrigW = origW * scale;
  const targetOrigH = origH * scale;
  if (freeBox && !isUploadedSinglePart) {
    const boxW = Math.max(1, Math.round(freeBox.width * scale));
    const boxH = Math.max(1, Math.round(freeBox.height * scale));
    const sized = (raw.width === boxW && raw.height === boxH)
      ? raw
      : resizeRgba(raw, boxW, boxH);
    return readRect(
      sized,
      Math.round(-freeBox.offsetX * scale),
      Math.round(-freeBox.offsetY * scale),
      targetOrigW,
      targetOrigH,
    );
  }
  return (raw.width !== targetOrigW || raw.height !== targetOrigH)
    ? fitWeaponInto(raw, targetOrigW, targetOrigH)
    : raw;
}

export async function rebuildPageInner(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  if (isDualDomainWaveActive(record)) return rebuildDualDomainOutput(record, prepared);
  const chosen = new Map<string, RgbaImage>();
  const picked: Array<{ suspect: boolean; aspectMismatch: boolean; touchesEdge?: boolean }> = [];
  const suspects: string[] = [];
  const widened: ShapedPart[] = [];
  let shaped: { index: number; regionName: string } | null = null, template: StaticTemplate | null = null;
  let files: Awaited<ReturnType<typeof spineFilesOf>> | null = null;
  let output: ReturnType<typeof buildShapedOutput> | null = null, sharpWeapon: { regionName: string; picture: () => Promise<RgbaImage> } | null = null;

  // Resolve Route A (template multi-bone cloth chains) vs Route B (procedural 3-bone ribbon rig) up front so
  // both soft cloth-chain clamping and skeleton attachment agree on the exact active strategy.
  let chains: ClothChainInfo[] = [];
  let resolvedBackAcc: BackAccessoryAttachment | null = null;
  let activeStrategy: ActiveRibbonStrategy = 'off';
  if (record.pose != null) {
    template ??= await templateOf(record);
    files ??= await spineFilesOf(template);
    const doc = readSkel(files.skeletonBytes);
    chains = await clothChainsOf(template, doc, true);
    const mode = configuredRibbonMode(record);
    const hasCachedRig = hasUpgradedRibbonMeta(record);
    const needsRigCheck = mode === 'ribbon-rig'
      || (mode === 'auto' && (record.partMode ?? 'template') !== 'free' && (!hasSideClothChains(chains) || !hasRouteARoutedRequests(record) || record.backAccessory === undefined));
    if (needsRigCheck) {
      resolvedBackAcc = await resolveBackAccessory(record, template, prepared);
    }
    activeStrategy = resolveRibbonMode({
      record,
      chains,
      hasRibbonRig: Boolean(resolvedBackAcc && (resolvedBackAcc.strands?.length ?? 1) > 0) || hasCachedRig,
    });
    if (activeStrategy === 'ribbon-rig' && !resolvedBackAcc) {
      resolvedBackAcc = await resolveBackAccessory(record, template, prepared);
      if (!resolvedBackAcc) activeStrategy = 'off';
    }
  }
  const attachedBackAcc = activeStrategy === 'ribbon-rig' ? resolvedBackAcc : null;
  const softClampRegions = activeStrategy === 'cloth-chain' && chains.length > 0 ? clothChainRegions(chains) : undefined;

  const headExtras = await headExtraRegionsForRecord(record, template);
  const needsPoseGuard = Object.entries(record.picks).some(([regionName, index]) => shouldApplyPoseGuard(record, prepared, index, regionName));
  const poseCtx = needsPoseGuard ? await poseReferenceContextOf(record, template ??= await templateOf(record), prepared) : null;

  // Detect whether multi-weapon / virtual L/R / companion / phantom / OKLab v2.3 layers are active on this record.
  template ??= await templateOf(record);
  files ??= await spineFilesOf(template);
  const baseDoc = readSkel(files.skeletonBytes);
  const dna = templateDnaOfDoc(template, baseDoc);
  const runConfig = resolveRunUserConfig(record, dna);
  const phantomRegionSet = new Set(
    dna.companions.filter((c) => c.kind === 'phantom_avatar').flatMap((c) => c.regions),
  );
  const companionRegionSet = new Set(
    dna.companions.filter((c) => c.kind !== 'phantom_avatar').flatMap((c) => c.regions),
  );

  const weaponPickEntries = Object.entries(record.picks).filter(
    ([, index]) => index !== ORIGINAL_VERSION && record.requests[index]?.kind === 'weapon' && Boolean(record.requests[index]?.weapon),
  );
  const hasCompositeRigidGroup = dna.weaponGroups.some(
    (g) => g.relation === 'composite' && g.units.length > 0 && g.units.every((u) => u.strategy === 'rigid_free_reshape'),
  );
  const hasCustomCompositeTransform = hasCompositeRigidGroup
    && ((record.weaponLength !== undefined && record.weaponLength !== 100)
      || (record.weaponTurn !== undefined && record.weaponTurn !== 0));
  const useMultiWeaponLayer = weaponPickEntries.length > 1
    || weaponPickEntries.some(([, idx]) => record.requests[idx]?.trackRole === 'multi-weapon')
    || runConfig.weaponPolicy === 'hide'
    || hasCustomCompositeTransform;

  const virtualLrImages = new Map<string, RgbaImage>();
  const pendingFreeLrEntries: Array<{
    virtualName: string;
    baseRegionName: string;
    pickIndex: number;
    freeBox: PartPlacement;
    image: RgbaImage;
    sourceBox?: PartPlacement;
    shapeMaskImg?: RgbaImage;
    widenFill?: boolean;
  }> = [];
  const multiWeaponReshaped: ReshapedWeaponUnitInput[] = [];
  const multiWeaponRepainted = new Map<string, RgbaImage>();
  const companionTextures = new Map<string, RgbaImage>();
  const companionWidenedPlacements = new Map<string, PartPlacement>();
  const phantomTextures = new Map<string, RgbaImage>();
  const pickedPhantomRequests = new Map<string, number>();
  const widenedPhantomRegions = new Set<string>();
  const widenedCompanionRegions = new Set<string>();
  const activeCompletedWaveGroup = latestCompletedSheetGroup(record.requests);

  const allOriginals = new Map<string, RgbaImage>(prepared.templateOriginals);
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    if (!allOriginals.has(part.regionName)) {
      allOriginals.set(part.regionName, extractOriginalPart(prepared.pagePma, part.region));
    }
  }
  const companionByRegion = new Map<string, (typeof dna.companions)[number]>();
  for (const comp of dna.companions) {
    for (const rName of comp.regions) companionByRegion.set(rName, comp);
  }
  let cachedPaletteSources: RgbaImage[] | null = null;
  const loadPaletteSources = async (): Promise<RgbaImage[]> => {
    if (cachedPaletteSources) return cachedPaletteSources;
    const refBlob = await getBlob(blobKey.reference(record.runId));
    const refDecoded = refBlob ? await decodeResult(refBlob).catch(() => null) : null;
    const refImages = refDecoded ? [refDecoded] : [];
    cachedPaletteSources = [...(await colourPictures(record)), ...refImages];
    return cachedPaletteSources;
  };

  type CustomWidenedTrackEntry = {
    regionName: string;
    pickIndex: number;
    fromUvBlob: boolean;
    origImg: RgbaImage;
    baseSource1x: RgbaImage;
    sourceBox: PartPlacement;
    targetBox: PartPlacement;
    shapeMaskImg: RgbaImage;
    fill: boolean;
    isUnshiftedSingleUpload: boolean;
    applyProtagonistPoseGuard: boolean;
  };
  const customWidenedEntries = new Map<string, CustomWidenedTrackEntry>();

  for (const [regionName, index] of Object.entries(record.picks)) {
    if (index === ORIGINAL_VERSION) continue;
    const request = record.requests[index];
    if (!request) continue;

    // Virtual L/R split slot (`${base}__LR_L`, `${base}__LR_R`)
    const parsedLr = parseVirtualLrRegionName(regionName);
    if (parsedLr) {
      let lrImg = await versionImage(record.runId, index, regionName);
      const lrFreeBox = request.freeParts?.[regionName];
      const lrOrig = allOriginals.get(parsedLr.baseRegionName);
      const lrWiden = record.partWiden?.[regionName];
      const canWidenLr = Boolean(lrOrig && partUses(baseDoc, parsedLr.baseRegionName).length > 0);
      if (lrFreeBox) {
        lrImg = applyPoseGuard(record, prepared, index, parsedLr.baseRegionName, lrImg, lrFreeBox, poseCtx, softClampRegions, headExtras);
        if (canWidenLr && lrOrig && lrWiden && lrWiden.limit > 0 && request.hidden !== true) {
          const built = buildExplicitlyWidenedPartImages({
            origImg: lrOrig,
            sourceImg: lrImg,
            sourceBox: lrFreeBox,
            limit: lrWiden.limit,
            fill: Boolean(lrWiden.fill),
          });
          pendingFreeLrEntries.push({
            virtualName: regionName,
            baseRegionName: parsedLr.baseRegionName,
            pickIndex: index,
            freeBox: built.targetBox,
            image: built.finalTex,
            sourceBox: lrFreeBox,
            shapeMaskImg: built.shapeMaskImg,
            widenFill: Boolean(lrWiden.fill),
          });
        } else {
          pendingFreeLrEntries.push({
            virtualName: regionName,
            baseRegionName: parsedLr.baseRegionName,
            pickIndex: index,
            freeBox: lrFreeBox,
            image: lrImg,
          });
        }
      } else if (canWidenLr && lrOrig && lrWiden && lrWiden.limit > 0 && request.hidden !== true) {
        const srcBox = boxOfImage(lrOrig);
        const built = buildExplicitlyWidenedPartImages({
          origImg: lrOrig,
          sourceImg: lrImg,
          sourceBox: srcBox,
          limit: lrWiden.limit,
          fill: Boolean(lrWiden.fill),
        });
        pendingFreeLrEntries.push({
          virtualName: regionName,
          baseRegionName: parsedLr.baseRegionName,
          pickIndex: index,
          freeBox: built.targetBox,
          image: built.finalTex,
          sourceBox: srcBox,
          shapeMaskImg: built.shapeMaskImg,
          widenFill: Boolean(lrWiden.fill),
        });
      } else {
        virtualLrImages.set(regionName, lrImg);
      }
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: request.aspectMismatch });
      if (suspect) suspects.push(regionName);
      continue;
    }

    // Phantom UV / completion / locally repainted or uploaded phantom part
    if (request.trackRole === 'phantom-completion' || phantomRegionSet.has(regionName)) {
      if (
        request.kind === 'sheet'
        && request.trackRole === 'phantom-completion'
        && activeCompletedWaveGroup !== null
        && request.group < activeCompletedWaveGroup
        && Boolean(await getBlob(phantomUvBlobKey(record.runId, regionName)))
      ) {
        continue;
      }
      const origPart = template.runtimeSets[0]?.parts.find((p) => p.regionName === regionName);
      const origImg = allOriginals.get(regionName);
      const origW = origImg?.width ?? origPart?.region.originalWidth ?? 32;
      const origH = origImg?.height ?? origPart?.region.originalHeight ?? 32;
      const canWidenMesh = Boolean(origImg && partUses(baseDoc, regionName).length > 0);
      const widenOverride = record.partWiden?.[regionName];
      const widenLimit = widenOverride?.limit ?? 0;

      if (request.hidden === true) {
        phantomTextures.set(regionName, createImage(origW, origH));
        pickedPhantomRequests.set(regionName, index);
      } else {
        const raw = await versionImage(record.runId, index, regionName);
        const freeBox = request.freeParts?.[regionName];
        const isUploadedSinglePart = request.uploaded === true && Boolean(
          freeBox && freeBox.offsetX === 0 && freeBox.offsetY === 0 && (freeBox.width !== origW || freeBox.height !== origH),
        );

        if (canWidenMesh && widenLimit > 0 && origImg) {
          const hasPositionedFree = Boolean(freeBox && !isUploadedSinglePart);
          const sourceBox: PartPlacement = hasPositionedFree ? freeBox! : { offsetX: 0, offsetY: 0, width: origW, height: origH };
          const sourceImg = hasPositionedFree
            ? (raw.width === freeBox!.width && raw.height === freeBox!.height ? raw : resizeRgba(raw, freeBox!.width, freeBox!.height))
            : fitWeaponInto(raw, origW, origH);
          const built = buildExplicitlyWidenedPartImages({
            origImg,
            sourceImg,
            sourceBox,
            limit: widenLimit,
            fill: Boolean(widenOverride?.fill),
          });
          widened.push({
            regionName,
            original: origImg,
            widened: { image: built.shapeMaskImg, placement: built.targetBox },
            image: built.finalTex,
          });
          widenedPhantomRegions.add(regionName);
          customWidenedEntries.set(regionName, {
            regionName,
            pickIndex: index,
            fromUvBlob: false,
            origImg,
            baseSource1x: sourceImg,
            sourceBox,
            targetBox: built.targetBox,
            shapeMaskImg: built.shapeMaskImg,
            fill: Boolean(widenOverride?.fill),
            isUnshiftedSingleUpload: isUploadedSinglePart,
            applyProtagonistPoseGuard: false,
          });
        } else {
          const autoOuter = canWidenMesh && origImg
            ? resolvePhantomAutoOuterWiden({
                record,
                request,
                regionName,
                origImg,
                raw,
                freeBox,
              })
            : null;
          if (autoOuter && origImg) {
            widened.push({
              regionName,
              original: origImg,
              widened: { image: autoOuter.sizedRaw, placement: autoOuter.placement },
              image: autoOuter.sizedRaw,
            });
            widenedPhantomRegions.add(regionName);
            customWidenedEntries.set(regionName, {
              regionName,
              pickIndex: index,
              fromUvBlob: false,
              origImg,
              baseSource1x: autoOuter.sizedRaw,
              sourceBox: autoOuter.placement,
              targetBox: autoOuter.placement,
              shapeMaskImg: autoOuter.sizedRaw,
              fill: false,
              isUnshiftedSingleUpload: false,
              applyProtagonistPoseGuard: false,
            });
          } else {
            const fitted = origPart
              ? fitPhantomCutoutToOriginalUv(raw, origW, origH, freeBox, 1, isUploadedSinglePart)
              : raw;
            phantomTextures.set(regionName, fitted);
            pickedPhantomRequests.set(regionName, index);
          }
        }
      }
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: request.aspectMismatch });
      if (suspect) suspects.push(regionName);
      continue;
    }

    // Companion sheet / locally repainted or uploaded companion part
    if (request.trackRole === 'companion-sheet' || companionRegionSet.has(regionName)) {
      const origPart = template.runtimeSets[0]?.parts.find((p) => p.regionName === regionName);
      const origImg = allOriginals.get(regionName);
      const origW = origImg?.width ?? origPart?.region.originalWidth ?? 32;
      const origH = origImg?.height ?? origPart?.region.originalHeight ?? 32;
      const canWidenMesh = Boolean(origImg && partUses(baseDoc, regionName).length > 0);
      const widenOverride = record.partWiden?.[regionName];
      const widenLimit = widenOverride?.limit ?? 0;

      if (request.hidden === true) {
        companionTextures.set(regionName, createImage(origW, origH));
      } else {
        const raw = await versionImage(record.runId, index, regionName);
        const freeBox = request.freeParts?.[regionName];
        const isUploadedSinglePart = request.uploaded === true && Boolean(
          freeBox && freeBox.offsetX === 0 && freeBox.offsetY === 0 && (freeBox.width !== origW || freeBox.height !== origH),
        );
        if (canWidenMesh && widenLimit > 0 && origImg) {
          const hasPositionedFree = Boolean(freeBox && !isUploadedSinglePart);
          const sourceBox: PartPlacement = hasPositionedFree ? freeBox! : { offsetX: 0, offsetY: 0, width: origW, height: origH };
          const sourceImg = hasPositionedFree
            ? (raw.width === freeBox!.width && raw.height === freeBox!.height ? raw : resizeRgba(raw, freeBox!.width, freeBox!.height))
            : fitWeaponInto(raw, origW, origH);
          const built = buildExplicitlyWidenedPartImages({
            origImg,
            sourceImg,
            sourceBox,
            limit: widenLimit,
            fill: Boolean(widenOverride?.fill),
          });
          widened.push({
            regionName,
            original: origImg,
            widened: { image: built.shapeMaskImg, placement: built.targetBox },
            image: built.finalTex,
          });
          widenedCompanionRegions.add(regionName);
          customWidenedEntries.set(regionName, {
            regionName,
            pickIndex: index,
            fromUvBlob: false,
            origImg,
            baseSource1x: sourceImg,
            sourceBox,
            targetBox: built.targetBox,
            shapeMaskImg: built.shapeMaskImg,
            fill: Boolean(widenOverride?.fill),
            isUnshiftedSingleUpload: isUploadedSinglePart,
            applyProtagonistPoseGuard: false,
          });
        } else {
          companionTextures.set(regionName, raw);
          if (freeBox) companionWidenedPlacements.set(regionName, freeBox);
        }
      }
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: request.aspectMismatch });
      if (suspect) suspects.push(regionName);
      continue;
    }

    if (request.kind === 'weapon') {
      if (useMultiWeaponLayer) {
        if (request.weapon) {
          const wImg = await versionImage(record.runId, index, regionName);
          multiWeaponReshaped.push({
            regionName,
            image: wImg,
            placement: request.weapon.placement,
            fitted: request.weapon.fitted,
            sizePercent: record.weaponLength ?? 100,
            turnDegrees: record.weaponTurn ?? 0,
            bySpan: record.weaponBySpan === true,
            touchesEdge: request.weapon.touchesEdge,
          });
        }
      } else {
        shaped = { index, regionName };
      }
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: false, touchesEdge: Boolean(request.weapon?.touchesEdge) });
      if (suspect) suspects.push(regionName);
      continue;
    }

    const original = prepared.templateOriginals.get(regionName);
    if (!original) continue;
    const freeBox = request.freeParts?.[regionName];
    const wider = prepared.widened.get(regionName);
    const widenOverride = record.partWiden?.[regionName];
    const widenLimit = widenOverride?.limit ?? 0;
    // A free-shape part, a widened part or a head with its own outline does not fit its place on the template's page; the template's own version (原版) still does.
    if (request.heads && prepared.heads.has(regionName)) widened.push(await placedHead(record, prepared, template ??= await templateOf(record), index, regionName));
    else if (freeBox) {
      const raw = await versionImage(record.runId, index, regionName);
      const image = applyPoseGuard(record, prepared, index, regionName, raw, freeBox, poseCtx, softClampRegions, headExtras);
      if (widenLimit > 0 && request.hidden !== true && partUses(baseDoc, regionName).length > 0) {
        const built = buildExplicitlyWidenedPartImages({
          origImg: original,
          sourceImg: image,
          sourceBox: freeBox,
          limit: widenLimit,
          fill: Boolean(widenOverride?.fill),
        });
        widened.push({
          regionName,
          original,
          widened: { image: built.shapeMaskImg, placement: built.targetBox },
          image: built.finalTex,
        });
        customWidenedEntries.set(regionName, {
          regionName,
          pickIndex: index,
          fromUvBlob: false,
          origImg: original,
          baseSource1x: image,
          sourceBox: freeBox,
          targetBox: built.targetBox,
          shapeMaskImg: built.shapeMaskImg,
          fill: Boolean(widenOverride?.fill),
          isUnshiftedSingleUpload: false,
          applyProtagonistPoseGuard: true,
        });
      } else {
        widened.push({ regionName, original, widened: { image, placement: freeBox }, image });
      }
    } else {
      const image = await versionInCurrentBox(record, prepared, index, regionName, 1);
      if (wider) widened.push({ regionName, original, widened: wider, image });
      else {
        chosen.set(regionName, image);
        if (useMultiWeaponLayer) multiWeaponRepainted.set(regionName, image);
      }
    }
    const suspect = request.suspects.includes(regionName);
    picked.push({ suspect, aspectMismatch: request.aspectMismatch });
    if (suspect) suspects.push(regionName);
  }

  // Pre-widen base shared L/R regions in `widened` when `'free'`-mode padded `__LR_L` / `__LR_R` cutouts are picked,
  // so `buildShapedOutput` widens both L and R attachments via `widenInPlace` and `compileSharedLrSkeletonAndAtlas`
  // maps the full padded cutouts 1:1 with ZERO `resizeRgba` squish!
  const freeLrByBase = new Map<string, typeof pendingFreeLrEntries>();
  for (const entry of pendingFreeLrEntries) {
    const list = freeLrByBase.get(entry.baseRegionName) ?? [];
    list.push(entry);
    freeLrByBase.set(entry.baseRegionName, list);
  }
  const unwidenedFreeLrBases = new Set<string>();
  for (const [baseName, entries] of freeLrByBase) {
    const baseOrig = prepared.templateOriginals.get(baseName)
      ?? (() => {
        const part = template!.runtimeSets[0]?.parts.find((p) => p.regionName === baseName);
        return part ? extractOriginalPart(prepared.pagePma, part.region) : undefined;
      })();
    if (!baseOrig) {
      for (const e of entries) virtualLrImages.set(e.virtualName, e.image);
      continue;
    }
    if (partUses(baseDoc, baseName).length > 0 && !widened.some((w) => w.regionName === baseName)) {
      let left = 0;
      let top = 0;
      let right = baseOrig.width;
      let bottom = baseOrig.height;
      for (const e of entries) {
        left = Math.min(left, e.freeBox.offsetX);
        top = Math.min(top, e.freeBox.offsetY);
        right = Math.max(right, e.freeBox.offsetX + e.freeBox.width);
        bottom = Math.max(bottom, e.freeBox.offsetY + e.freeBox.height);
      }
      const unionPlacement: PartPlacement = {
        offsetX: left,
        offsetY: top,
        width: right - left,
        height: bottom - top,
      };
      const unionMask = createImage(unionPlacement.width, unionPlacement.height);
      for (const e of entries) {
        const maskSrc = e.shapeMaskImg ?? e.image;
        writeRect(unionMask, maskSrc, e.freeBox.offsetX - unionPlacement.offsetX, e.freeBox.offsetY - unionPlacement.offsetY);
      }
      const placeholder = createImage(unionPlacement.width, unionPlacement.height);
      widened.push({
        regionName: baseName,
        original: baseOrig,
        widened: { image: unionMask, placement: unionPlacement },
        image: placeholder,
      });
    } else {
      unwidenedFreeLrBases.add(baseName);
    }
  }

  // Load any stored UV-extracted phantom textures (`${runId}:phantom-uv:${regionName}`) not overridden by completion sheets or explicitly reset to ORIGINAL_VERSION.
  const phantomUvPrefix = phantomUvBlobKey(record.runId, '');
  for (const key of await listBlobKeys(record.runId)) {
    if (!key.startsWith(phantomUvPrefix)) continue;
    const rName = key.slice(phantomUvPrefix.length);
    if (!rName || widenedPhantomRegions.has(rName) || phantomTextures.has(rName) || record.picks[rName] === ORIGINAL_VERSION) continue;
    const blob = await getBlob(key);
    if (!blob) continue;
    let uvImg: RgbaImage;
    try {
      uvImg = await decodeResult(blob);
    } catch {
      continue;
    }
    const origImg = allOriginals.get(rName);
    const widenOverride = record.partWiden?.[rName];
    if (origImg && widenOverride && widenOverride.limit > 0 && partUses(baseDoc, rName).length > 0) {
      const sourceBox = boxOfImage(origImg);
      const sizedUv = uvImg.width === origImg.width && uvImg.height === origImg.height
        ? uvImg
        : fitWeaponInto(uvImg, origImg.width, origImg.height);
      const built = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: sizedUv,
        sourceBox,
        limit: widenOverride.limit,
        fill: Boolean(widenOverride.fill),
      });
      widened.push({
        regionName: rName,
        original: origImg,
        widened: { image: built.shapeMaskImg, placement: built.targetBox },
        image: built.finalTex,
      });
      widenedPhantomRegions.add(rName);
      customWidenedEntries.set(rName, {
        regionName: rName,
        pickIndex: ORIGINAL_VERSION,
        fromUvBlob: true,
        origImg,
        baseSource1x: sizedUv,
        sourceBox,
        targetBox: built.targetBox,
        shapeMaskImg: built.shapeMaskImg,
        fill: Boolean(widenOverride.fill),
        isUnshiftedSingleUpload: false,
        applyProtagonistPoseGuard: false,
      });
    } else {
      phantomTextures.set(rName, uvImg);
    }
  }

  // Also apply explicit `record.partWiden` overrides (`limit > 0`) on `ORIGINAL_VERSION` or unpicked `'harmonize'` regions!
  if (record.partWiden) {
    for (const [rName, widenOverride] of Object.entries(record.partWiden)) {
      if (!widenOverride || widenOverride.limit <= 0) continue;
      if (customWidenedEntries.has(rName) || chosen.has(rName) || widened.some((w) => w.regionName === rName)) continue;
      const parsedLr = parseVirtualLrRegionName(rName);
      if (parsedLr) {
        if (virtualLrImages.has(rName) || pendingFreeLrEntries.some((e) => e.virtualName === rName)) continue;
        const baseOrig = allOriginals.get(parsedLr.baseRegionName);
        if (!baseOrig || !partUses(baseDoc, parsedLr.baseRegionName).length) continue;
        const srcBox = boxOfImage(baseOrig);
        const built = buildExplicitlyWidenedPartImages({
          origImg: baseOrig,
          sourceImg: baseOrig,
          sourceBox: srcBox,
          limit: widenOverride.limit,
          fill: Boolean(widenOverride.fill),
        });
        pendingFreeLrEntries.push({
          virtualName: rName,
          baseRegionName: parsedLr.baseRegionName,
          pickIndex: ORIGINAL_VERSION,
          freeBox: built.targetBox,
          image: built.finalTex,
          sourceBox: srcBox,
          shapeMaskImg: built.shapeMaskImg,
          widenFill: Boolean(widenOverride.fill),
        });
        const list = freeLrByBase.get(parsedLr.baseRegionName) ?? [];
        list.push(pendingFreeLrEntries.at(-1)!);
        freeLrByBase.set(parsedLr.baseRegionName, list);
        continue;
      }
      const origImg = allOriginals.get(rName);
      const compOwner = companionByRegion.get(rName);
      if (!origImg || (!compOwner && prepared.heads.has(rName)) || !partUses(baseDoc, rName).length) continue;
      if (compOwner && runConfig.companionPolicies[compOwner.assetId] === 'hide') continue;
      let baseSource1x = origImg;
      if (compOwner && runConfig.companionPolicies[compOwner.assetId] === 'harmonize') {
        const palSources = await loadPaletteSources();
        if (palSources.length > 0) {
          baseSource1x = harmonizeTextureOklab(origImg, extractDominantOklchPalette(palSources));
        }
      }
      const sourceBox = boxOfImage(origImg);
      const built = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: baseSource1x,
        sourceBox,
        limit: widenOverride.limit,
        fill: Boolean(widenOverride.fill),
      });
      widened.push({
        regionName: rName,
        original: origImg,
        widened: { image: built.shapeMaskImg, placement: built.targetBox },
        image: built.finalTex,
      });
      if (phantomRegionSet.has(rName)) widenedPhantomRegions.add(rName);
      else if (companionRegionSet.has(rName)) widenedCompanionRegions.add(rName);
      customWidenedEntries.set(rName, {
        regionName: rName,
        pickIndex: ORIGINAL_VERSION,
        fromUvBlob: false,
        origImg,
        baseSource1x,
        sourceBox,
        targetBox: built.targetBox,
        shapeMaskImg: built.shapeMaskImg,
        fill: Boolean(widenOverride.fill),
        isUnshiftedSingleUpload: false,
        applyProtagonistPoseGuard: false,
      });
    }
  }

  const page = composePage(prepared.pagePma, new Map(prepared.parts.map((part) => [part.regionName, part.region])), chosen);
  record.warnings = summarizeWarnings(sheetPlansOf(record), picked);
  record.suspectRegions = suspects.sort(); record.outputRules = OUTPUT_RULES;
  const placed = shaped ? record.requests[shaped.index].weapon : null;
  const wantsHiddenWeapons = Boolean(record.hiddenWeaponSlots?.length);
  const effectiveCompanionPolicies = runConfig.companionPolicies;
  const wantsHarmonizeEffects = Boolean(
    runConfig.harmonizeEffects
    && (dna.effectRegions.length > 0 || dna.visibility.sampledOccludedRegions.length > 0),
  );
  const hasV23Layer = virtualLrImages.size > 0
    || pendingFreeLrEntries.length > 0
    || useMultiWeaponLayer
    || phantomTextures.size > 0
    || widenedPhantomRegions.size > 0
    || companionTextures.size > 0
    || widenedCompanionRegions.size > 0
    || Object.keys(effectiveCompanionPolicies).length > 0
    || wantsHarmonizeEffects;

  const target = placed ? await weaponTargetOf(template) : null;
  const region = shaped ? prepared.parts.find((part) => part.regionName === shaped.regionName)?.region : undefined;
  const expandedHidden = wantsHiddenWeapons
    ? expandHiddenWeaponSlots(template, baseDoc, record.hiddenWeaponSlots!)
    : [];
  if ((target && region) || widened.length || expandedHidden.length || attachedBackAcc) {
    const build = (weapon: ShapedWeapon | null) => buildShapedOutput({
      skelBytes: files!.skeletonBytes, atlasText: files!.atlasText, pagesPma: [page], weapon, widened, idle: record.widen?.idle ?? null,
      ...(expandedHidden.length ? { hiddenWeaponSlots: expandedHidden } : {}),
      ...(attachedBackAcc ? { backAccessory: attachedBackAcc } : {}),
    });
    if (shaped && placed && target && region) {
      try {
        const { image, fit } = await weaponFitOf(record, prepared, files.skeletonBytes, target, shaped.index), at = fit(record.weaponLength ?? 100, record.weaponTurn ?? 0);
        const { index, regionName } = shaped, size = at.placement.width / image.width, weapon = await enlargedWeapon(record, index, image, size);
        output = build({ target, original: { width: region.originalWidth, height: region.originalHeight }, image: weapon, ...at });
        sharpWeapon = { regionName, picture: async () => resizeRgba(await enlargedWeapon(record, index, image, size * SHARP_SCALE), weapon.width * SHARP_SCALE, weapon.height * SHARP_SCALE) };
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
        // The new-shape weapon cannot be built into the skeleton: it stops being a version, and the weapon
        // falls back to its latest other version (the sheet's in the first generation).
        const request = record.requests[shaped.index];
        request.status = 'failed'; request.errorCode = errorCode(error); request.weapon = null;
        record.picks = { ...record.picks, [shaped.regionName]: versionsOf(record.requests, shaped.regionName).at(-1) ?? ORIGINAL_VERSION };
        return rebuildPageInner(record, prepared);
      }
    } else output = build(null);
  }

  if (hasV23Layer) {
    // Finalize `'free'`-mode padded `__LR_L` / `__LR_R` cutouts into the exact `output.boxes.get(baseName)` canvas
    // (or crop the inner `(0, 0, origW, origH)` window if the base region is a non-widenable linked mesh) — NEVER squishing!
    for (const [baseName, entries] of freeLrByBase) {
      const widenedBox = !unwidenedFreeLrBases.has(baseName) ? output?.boxes.get(baseName) : undefined;
      const baseOrig = prepared.templateOriginals.get(baseName)
        ?? (() => {
          const part = template!.runtimeSets[0]?.parts.find((p) => p.regionName === baseName);
          return part ? extractOriginalPart(prepared.pagePma, part.region) : undefined;
        })();
      for (const e of entries) {
        if (widenedBox) {
          if (
            e.freeBox.offsetX === widenedBox.offsetX
            && e.freeBox.offsetY === widenedBox.offsetY
            && e.image.width === widenedBox.width
            && e.image.height === widenedBox.height
          ) {
            virtualLrImages.set(e.virtualName, e.image);
          } else {
            const canvasImg = createImage(widenedBox.width, widenedBox.height);
            writeRect(canvasImg, e.image, e.freeBox.offsetX - widenedBox.offsetX, e.freeBox.offsetY - widenedBox.offsetY);
            virtualLrImages.set(e.virtualName, canvasImg);
          }
        } else if (baseOrig) {
          const scaledImg = (e.image.width === e.freeBox.width && e.image.height === e.freeBox.height)
            ? e.image
            : resizeRgba(e.image, e.freeBox.width, e.freeBox.height);
          virtualLrImages.set(
            e.virtualName,
            readRect(scaledImg, -e.freeBox.offsetX, -e.freeBox.offsetY, baseOrig.width, baseOrig.height),
          );
        } else {
          virtualLrImages.set(e.virtualName, e.image);
        }
      }
    }

    const paletteSources = (wantsHarmonizeEffects || Object.values(effectiveCompanionPolicies).includes('harmonize'))
      ? await loadPaletteSources()
      : [];
    const extraOccluded = wantsHarmonizeEffects
      ? dna.visibility.sampledOccludedRegions.filter((r) => (!(r in record.picks) || record.picks[r] === ORIGINAL_VERSION) && !customWidenedEntries.has(r))
      : [];
    const allWidenedCompRegions = new Set([...widenedPhantomRegions, ...widenedCompanionRegions]);
    const filteredCompanions = allWidenedCompRegions.size > 0
      ? dna.companions.map((comp) => {
          const policy = effectiveCompanionPolicies[comp.assetId] ?? 'redesign';
          if (policy !== 'harmonize' || !comp.regions.some((r) => allWidenedCompRegions.has(r))) return comp;
          return {
            ...comp,
            regions: comp.regions.filter((r) => !allWidenedCompRegions.has(r)),
            activeRegions: comp.activeRegions.filter((r) => !allWidenedCompRegions.has(r)),
          };
        })
      : undefined;

    const v23Compiled = compileUnifiedV23SpineOutput({
      template,
      skelBytes: output?.skeleton ?? files.skeletonBytes,
      atlasText: output?.atlasText ?? files.atlasText,
      pagesPma: output ? output.pagesPma.map((p) => p.image) : [page],
      dna,
      originals: allOriginals,
      sharedLRPolicy: virtualLrImages.size > 0 ? 'auto_dna' : runConfig.sharedLRPolicy,
      virtualLrImages,
      weaponPolicy: useMultiWeaponLayer ? runConfig.weaponPolicy : undefined,
      reshapedWeapons: multiWeaponReshaped,
      repaintedWeaponTextures: multiWeaponRepainted,
      ...(hasCompositeRigidGroup && (useMultiWeaponLayer || multiWeaponReshaped.length > 0 || multiWeaponRepainted.size > 0)
        ? {
            compositeWeaponTransform: {
              sizePercent: record.weaponLength ?? 100,
              turnDegrees: record.weaponTurn ?? 0,
            },
          }
        : {}),
      phantomTextures,
      ...(filteredCompanions ? { companions: filteredCompanions } : {}),
      companionPolicies: effectiveCompanionPolicies,
      companionTextures,
      companionWidenedPlacements,
      harmonizeEffects: wantsHarmonizeEffects,
      paletteSourceImages: paletteSources,
      extraHarmonizeRegions: extraOccluded,
    });

    const renderCustomWidened2x = async (entry: CustomWidenedTrackEntry, box: PartPlacement): Promise<RgbaImage> => {
      let source2x: RgbaImage;
      if (entry.pickIndex !== ORIGINAL_VERSION && record.requests[entry.pickIndex]) {
        const req = record.requests[entry.pickIndex];
        if (req.hidden === true) {
          source2x = createImage(entry.sourceBox.width * SHARP_SCALE, entry.sourceBox.height * SHARP_SCALE);
        } else {
          const augPrep = await augmentPreparedForTrackCutout(record, req, prepared);
          let raw2x = await sharpVersion(record, augPrep, entry.pickIndex, entry.regionName);
          if (entry.isUnshiftedSingleUpload) {
            raw2x = fitWeaponInto(raw2x, entry.origImg.width * SHARP_SCALE, entry.origImg.height * SHARP_SCALE);
          } else {
            const expW = entry.sourceBox.width * SHARP_SCALE;
            const expH = entry.sourceBox.height * SHARP_SCALE;
            if (raw2x.width !== expW || raw2x.height !== expH) {
              raw2x = resizeRgba(raw2x, expW, expH);
            }
          }
          if (entry.applyProtagonistPoseGuard) {
            raw2x = applyPoseGuard(record, prepared, entry.pickIndex, entry.regionName, raw2x, entry.sourceBox, poseCtx, softClampRegions, headExtras);
          }
          source2x = raw2x;
        }
      } else if (entry.fromUvBlob) {
        const uvBlob = await getBlob(phantomUvBlobKey(record.runId, entry.regionName));
        const uvImg = uvBlob ? await decodeResult(uvBlob).catch(() => entry.baseSource1x) : entry.baseSource1x;
        source2x = resizeRgba(uvImg, entry.sourceBox.width * SHARP_SCALE, entry.sourceBox.height * SHARP_SCALE);
      } else {
        source2x = resizeRgba(entry.baseSource1x, entry.sourceBox.width * SHARP_SCALE, entry.sourceBox.height * SHARP_SCALE);
      }
      const drawn2x = placePartVersion({
        image: source2x,
        from: entry.sourceBox,
        to: entry.targetBox,
        targetShape: entry.shapeMaskImg,
        scale: SHARP_SCALE,
        fill: entry.fill,
      });
      const picture = createImage(box.width * SHARP_SCALE, box.height * SHARP_SCALE);
      writeRect(
        picture,
        drawn2x,
        (entry.targetBox.offsetX - box.offsetX) * SHARP_SCALE,
        (entry.targetBox.offsetY - box.offsetY) * SHARP_SCALE,
      );
      return picture;
    };

    if (record.outputScale === SHARP_SCALE) {
      const sharpEligible = canBeSharp(v23Compiled.pagesPma.map((img) => ({ width: img.width, height: img.height })));
      if (sharpEligible) {
        try {
          const pictures = new Map<string, RgbaImage>();
          for (const rName of chosen.keys()) {
            pictures.set(rName, await versionInCurrentBox(record, prepared, record.picks[rName], rName, SHARP_SCALE));
          }
          for (const { regionName, widened: { placement } } of widened) {
            if (freeLrByBase.has(regionName)) continue;
            const box = output?.boxes.get(regionName);
            if (!box) continue;
            const customEntry = customWidenedEntries.get(regionName);
            if (customEntry) {
              pictures.set(regionName, await renderCustomWidened2x(customEntry, box));
              continue;
            }
            const index = record.picks[regionName];
            if (index === undefined || index === ORIGINAL_VERSION) continue;
            const picture = createImage(box.width * SHARP_SCALE, box.height * SHARP_SCALE);
            const isHeadPart = record.requests[index].heads === true && prepared.heads.has(regionName);
            let drawn = isHeadPart
              ? (await placedHeadAtScale(record, prepared, template, index, regionName, SHARP_SCALE)).image
              : await versionInCurrentBox(record, prepared, index, regionName, SHARP_SCALE);
            if (!isHeadPart) {
              drawn = applyPoseGuard(record, prepared, index, regionName, drawn, placement, poseCtx, softClampRegions, headExtras);
            }
            writeRect(picture, drawn, (placement.offsetX - box.offsetX) * SHARP_SCALE, (placement.offsetY - box.offsetY) * SHARP_SCALE);
            pictures.set(regionName, picture);
          }
          if (sharpWeapon) pictures.set(sharpWeapon.regionName, await sharpWeapon.picture());
          if (attachedBackAcc) {
            for (const reg of backAccessoryRegions(attachedBackAcc)) {
              pictures.set(reg.name, resizeRgba(reg.image, reg.image.width * SHARP_SCALE, reg.image.height * SHARP_SCALE));
            }
          }
          for (const pair of v23Compiled.compiledLrPairs) {
            const widenedBox = !unwidenedFreeLrBases.has(pair.regionName) ? output?.boxes.get(pair.regionName) : undefined;
            for (const [vKey, atlasKey] of [
              [`${pair.regionName}__LR_L`, pair.leftAtlasRegion],
              [`${pair.regionName}__LR_R`, pair.rightAtlasRegion],
            ] as const) {
              const pickIdx = record.picks[vKey];
              const baseImg = virtualLrImages.get(vKey);
              const pendingLr = pendingFreeLrEntries.find((e) => e.virtualName === vKey);
              if (pendingLr?.shapeMaskImg && pendingLr.sourceBox && widenedBox) {
                let src2x: RgbaImage;
                if (pickIdx !== undefined && pickIdx !== ORIGINAL_VERSION && record.requests[pickIdx]) {
                  const reqForLr = record.requests[pickIdx];
                  const augPrep = await augmentPreparedForTrackCutout(record, reqForLr, prepared);
                  src2x = await sharpVersion(record, augPrep, pickIdx, vKey);
                  if (reqForLr.freeParts?.[vKey]) {
                    src2x = applyPoseGuard(record, prepared, pickIdx, pair.regionName, src2x, reqForLr.freeParts[vKey], poseCtx, softClampRegions, headExtras);
                  }
                } else {
                  const baseOrig = allOriginals.get(pair.regionName)!;
                  src2x = resizeRgba(baseOrig, baseOrig.width * SHARP_SCALE, baseOrig.height * SHARP_SCALE);
                }
                const expW = pendingLr.sourceBox.width * SHARP_SCALE;
                const expH = pendingLr.sourceBox.height * SHARP_SCALE;
                if (src2x.width !== expW || src2x.height !== expH) src2x = resizeRgba(src2x, expW, expH);
                const filled2x = placePartVersion({
                  image: src2x,
                  from: pendingLr.sourceBox,
                  to: pendingLr.freeBox,
                  targetShape: pendingLr.shapeMaskImg,
                  scale: SHARP_SCALE,
                  fill: Boolean(pendingLr.widenFill),
                });
                const sharpCanvas = createImage(widenedBox.width * SHARP_SCALE, widenedBox.height * SHARP_SCALE);
                writeRect(
                  sharpCanvas,
                  filled2x,
                  (pendingLr.freeBox.offsetX - widenedBox.offsetX) * SHARP_SCALE,
                  (pendingLr.freeBox.offsetY - widenedBox.offsetY) * SHARP_SCALE,
                );
                pictures.set(atlasKey, sharpCanvas);
                continue;
              }
              if (pickIdx !== undefined && pickIdx !== ORIGINAL_VERSION && record.requests[pickIdx]) {
                const reqForLr = record.requests[pickIdx];
                const augPrep = await augmentPreparedForTrackCutout(record, reqForLr, prepared);
                let sharpLr = await sharpVersion(record, augPrep, pickIdx, vKey);
                const freeBox = reqForLr.freeParts?.[vKey];
                if (freeBox && widenedBox) {
                  sharpLr = applyPoseGuard(record, prepared, pickIdx, pair.regionName, sharpLr, freeBox, poseCtx, softClampRegions, headExtras);
                  const sharpCanvas = createImage(widenedBox.width * SHARP_SCALE, widenedBox.height * SHARP_SCALE);
                  writeRect(
                    sharpCanvas,
                    sharpLr,
                    (freeBox.offsetX - widenedBox.offsetX) * SHARP_SCALE,
                    (freeBox.offsetY - widenedBox.offsetY) * SHARP_SCALE,
                  );
                  pictures.set(atlasKey, sharpCanvas);
                  continue;
                }
                if (!freeBox) {
                  pictures.set(atlasKey, sharpLr);
                  continue;
                }
              }
              if (baseImg) {
                pictures.set(atlasKey, resizeRgba(baseImg, baseImg.width * SHARP_SCALE, baseImg.height * SHARP_SCALE));
              }
            }
          }
          for (const [rName, img] of phantomTextures) {
            const pickIdx = pickedPhantomRequests.get(rName);
            const reqForPh = pickIdx !== undefined ? record.requests[pickIdx] : undefined;
            const origPart = template.runtimeSets[0]?.parts.find((p) => p.regionName === rName);
            if (reqForPh && origPart) {
              const origW = origPart.region.originalWidth;
              const origH = origPart.region.originalHeight;
              if (reqForPh.hidden === true) {
                pictures.set(rName, createImage(origW * SHARP_SCALE, origH * SHARP_SCALE));
                continue;
              }
              const hasSheetResult = !reqForPh.uploaded || Boolean(await getBlob(blobKey.result(record.runId, pickIdx!)));
              if (hasSheetResult) {
                const augPrep = await augmentPreparedForTrackCutout(record, reqForPh, prepared);
                const sharpRaw = await sharpVersion(record, augPrep, pickIdx!, rName);
                const freeBox = reqForPh.freeParts?.[rName];
                const isUploadedSingle = reqForPh.uploaded === true && Boolean(
                  freeBox && freeBox.offsetX === 0 && freeBox.offsetY === 0 && (freeBox.width !== origW || freeBox.height !== origH),
                );
                pictures.set(
                  rName,
                  fitPhantomCutoutToOriginalUv(sharpRaw, origW, origH, freeBox, SHARP_SCALE, isUploadedSingle),
                );
                continue;
              }
            }
            pictures.set(rName, resizeRgba(img, img.width * SHARP_SCALE, img.height * SHARP_SCALE));
          }
          for (const [rName, img] of companionTextures) {
            pictures.set(rName, resizeRgba(img, img.width * SHARP_SCALE, img.height * SHARP_SCALE));
          }
          // Ensure every 2x override matches `v23Compiled.atlasText`'s `orig` geometry; repacked/reshaped union boxes fall back cleanly to `v23SharpBase`.
          const parsedV23Atlas = parseAtlasText(v23Compiled.atlasText);
          const expectedSharpSize = new Map<string, { w: number; h: number }>();
          for (const p of parsedV23Atlas.pages) {
            for (const reg of p.regions) {
              const nums = (k: string) => (reg.lines.find((line) => line.trimStart().startsWith(`${k}:`))?.split(':')[1].split(',') ?? []).map(Number);
              const [sw, sh] = nums('size');
              const [ow, oh] = nums('orig');
              expectedSharpSize.set(reg.name, { w: (ow ?? sw) * SHARP_SCALE, h: (oh ?? sh) * SHARP_SCALE });
            }
          }
          for (const [rName, pic] of [...pictures.entries()]) {
            const exp = expectedSharpSize.get(rName);
            if (!exp || pic.width !== exp.w || pic.height !== exp.h) {
              pictures.delete(rName);
            }
          }
          // Build the 2x base directly from `v23Compiled.pagesPma` (NEVER the unharmonized template page!) so OKLab-harmonized effects & companions survive 2x sharpening!
          const v23SharpBase = sharpBase(v23Compiled.atlasText, v23Compiled.pagesPma);
          const sharp = sharpenOutput({
            atlasText: v23Compiled.atlasText,
            pages: v23Compiled.pagesPma,
            base: v23SharpBase,
            pictures,
          });
          const sharpPages: Blob[] = [];
          for (const { image } of sharp.pagesPma) {
            sharpPages.push(new Blob([await encodeLargeRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
          }
          await saveOutput(record, { pages: sharpPages, skeleton: v23Compiled.skeletonBytes, atlasText: sharp.atlasText });
          return;
        } catch (error) {
          if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
          console.warn('reskin: v2.3 sharp output kept at 1x template scale', error);
          record.outputScale = 1;
        }
      } else {
        record.outputScale = 1;
      }
    }

    await saveOutput(record, {
      pages: v23Compiled.pagesPma.map((img) => pngBlob(img)),
      skeleton: v23Compiled.skeletonBytes,
      atlasText: v23Compiled.atlasText,
    });
    return;
  }

  if (record.outputScale === SHARP_SCALE) {
    try { return await saveOutput(record, await sharpOutputOf(record, prepared, template ?? await templateOf(record), { page, output, chosen: [...chosen.keys()], widened, weapon: sharpWeapon, poseCtx, softClampRegions, backAccessory: attachedBackAcc })); }
    catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
      console.warn('reskin: output kept at the size of the template', error);
      record.outputScale = 1;
      if (!record.warnings.includes('sharp-output-fallback')) record.warnings = [...record.warnings, 'sharp-output-fallback'];
    }
  }
  await saveOutput(record, output ? { pages: output.pagesPma.map((entry) => pngBlob(entry.image)), skeleton: output.skeleton, atlasText: output.atlasText } : { pages: [pngBlob(page)], skeleton: null, atlasText: null });
}

export type SavedOutput = { pages: Blob[]; /** Null: the template's own go with it. */ skeleton: Uint8Array | null; atlasText: string | null };

export async function saveOutput(record: ReskinRunRecord, { pages, skeleton, atlasText }: SavedOutput): Promise<void> {
  const runId = record.runId;
  const pagePrefix = `${runId}:page:`;
  const existingExtraKeys = (await listBlobKeys(runId)).filter((k) => k.startsWith(pagePrefix));
  const keepCount = pages.length;
  const staleDeletes: Array<[string, null]> = [];
  const clearedIndices = new Set<number>();
  for (const index of extraPages) {
    if (index >= keepCount) {
      staleDeletes.push([blobKey.pageAt(runId, index), null]);
      clearedIndices.add(index);
    }
  }
  for (const key of existingExtraKeys) {
    const idx = Number(key.slice(pagePrefix.length));
    if (Number.isInteger(idx) && idx >= keepCount && !clearedIndices.has(idx)) {
      staleDeletes.push([key, null]);
    }
  }
  const extraWrites: Array<[string, Blob]> = pages.slice(1).map((blob, offset) => [blobKey.pageAt(runId, offset + 1), blob]);
  await persistRunWith(record, [
    [blobKey.page(runId), pages[0]],
    ...extraWrites,
    ...staleDeletes,
    [blobKey.skeleton(runId), skeleton && new Blob([skeleton as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' })],
    [blobKey.atlas(runId), atlasText === null ? null : new Blob([atlasText], { type: 'text/plain' })],
  ]);
  outputRevision.set(runId, (outputRevision.get(runId) ?? 0) + 1);
  poseAuditCache.delete(runId);
}

/** The same output in SHARP_SCALE times the pixels: `page` or `output` is the one at the template's size, whose skeleton serves as it is. */
export async function sharpOutputOf(record: ReskinRunRecord, prepared: PreparedReskin, template: StaticTemplate, at: { page: RgbaImage; output: ReturnType<typeof buildShapedOutput> | null; chosen: string[]; widened: ShapedPart[]; weapon: { regionName: string; picture: () => Promise<RgbaImage> } | null; poseCtx: PoseReferenceContext | null; softClampRegions?: ReadonlySet<string>; backAccessory: BackAccessoryAttachment | null }): Promise<SavedOutput> {
  const { output } = at, files = await spineFilesOf(template), key = `${template.templateId}:${template.version}`, pictures = new Map<string, RgbaImage>();
  const headExtras = await headExtraRegionsForRecord(record, template);
  for (const regionName of at.chosen) pictures.set(regionName, await versionInCurrentBox(record, prepared, record.picks[regionName], regionName, SHARP_SCALE));
  for (const { regionName, widened: { placement } } of at.widened) {
    const box = output!.boxes.get(regionName)!, index = record.picks[regionName], picture = createImage(box.width * SHARP_SCALE, box.height * SHARP_SCALE);
    const widenOverride = record.partWiden?.[regionName];
    if (index === ORIGINAL_VERSION && widenOverride && widenOverride.limit > 0) {
      const origImg = prepared.templateOriginals.get(regionName)!;
      const src2x = resizeRgba(origImg, origImg.width * SHARP_SCALE, origImg.height * SHARP_SCALE);
      const built2x = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: src2x,
        sourceBox: boxOfImage(origImg),
        limit: widenOverride.limit,
        fill: Boolean(widenOverride.fill),
        scale: SHARP_SCALE,
      });
      writeRect(picture, built2x.finalTex, (built2x.targetBox.offsetX - box.offsetX) * SHARP_SCALE, (built2x.targetBox.offsetY - box.offsetY) * SHARP_SCALE);
      pictures.set(regionName, picture);
      continue;
    }
    const req = record.requests[index];
    const reqFreeBox = req?.freeParts?.[regionName];
    if (reqFreeBox && widenOverride && widenOverride.limit > 0 && req.hidden !== true) {
      const origImg = prepared.templateOriginals.get(regionName)!;
      let raw2x = await sharpVersion(record, prepared, index, regionName);
      const expW = reqFreeBox.width * SHARP_SCALE, expH = reqFreeBox.height * SHARP_SCALE;
      if (raw2x.width !== expW || raw2x.height !== expH) raw2x = resizeRgba(raw2x, expW, expH);
      raw2x = applyPoseGuard(record, prepared, index, regionName, raw2x, reqFreeBox, at.poseCtx, at.softClampRegions, headExtras);
      const built2x = buildExplicitlyWidenedPartImages({
        origImg,
        sourceImg: raw2x,
        sourceBox: reqFreeBox,
        limit: widenOverride.limit,
        fill: Boolean(widenOverride.fill),
        scale: SHARP_SCALE,
      });
      writeRect(picture, built2x.finalTex, (built2x.targetBox.offsetX - box.offsetX) * SHARP_SCALE, (built2x.targetBox.offsetY - box.offsetY) * SHARP_SCALE);
      pictures.set(regionName, picture);
      continue;
    }
    // A head with its own outline was moved and enlarged to fit the neck: it is taken as large as it was drawn.
    const isHeadPart = record.requests[index].heads === true && prepared.heads.has(regionName);
    let drawn = isHeadPart ? (await placedHeadAtScale(record, prepared, template, index, regionName, SHARP_SCALE)).image : await versionInCurrentBox(record, prepared, index, regionName, SHARP_SCALE);
    if (!isHeadPart) drawn = applyPoseGuard(record, prepared, index, regionName, drawn, placement, at.poseCtx, at.softClampRegions, headExtras);
    writeRect(picture, drawn, (placement.offsetX - box.offsetX) * SHARP_SCALE, (placement.offsetY - box.offsetY) * SHARP_SCALE);
    pictures.set(regionName, picture);
  }
  if (at.weapon) pictures.set(at.weapon.regionName, await at.weapon.picture());
  if (at.backAccessory) {
    for (const region of backAccessoryRegions(at.backAccessory)) {
      pictures.set(region.name, resizeRgba(region.image, region.image.width * SHARP_SCALE, region.image.height * SHARP_SCALE));
    }
  }
  const sharpBaseForTemplate = getSharpTemplateBase(key, files.atlasText, prepared.pagePma);
  const sharp = sharpenOutput({ atlasText: output?.atlasText ?? files.atlasText, pages: output ? output.pagesPma.map((entry) => entry.image) : [at.page], base: sharpBaseForTemplate, pictures });
  const pages: Blob[] = [];
  for (const { image } of sharp.pagesPma) pages.push(new Blob([await encodeLargeRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
  return { pages, skeleton: output?.skeleton ?? files.skeletonBytes, atlasText: sharp.atlasText };
}

/** A design sheet or pose image is shown and sent as it is: it only has to be a readable picture. */
export async function applyPictureResult(record: ReskinRunRecord, index: number): Promise<void> {
  const request = record.requests[index];
  try {
    await decodeResult((await getBlob(blobKey.result(record.runId, index)))!);
    request.status = 'received';
    request.errorCode = null;
    if (request.kind === 'pose' && request.trackRole === 'companion-pose' && request.trackEntityId) {
      record.companionPoses = { ...(record.companionPoses ?? {}), [request.trackEntityId]: index };
    }
  }
  catch (error) { if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error; request.status = 'failed'; request.errorCode = errorCode(error); }
}

/** A standalone exploded free-parts sheet: keeps raw result and writes a background-keyed or neural-matted transparent PNG. */
export async function applyExplodedResult(record: ReskinRunRecord, index: number): Promise<void> {
  const request = record.requests[index];
  try {
    const raw = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!);
    const transparent = isNeutralStudioBackground(request.plan.backgroundColor)
      ? (await matteRgbaImage(raw, { expectedBackgroundHex: request.plan.backgroundColor, minSpeckShare: 0 })).image
      : extractExplodedSheet(raw, request.plan.backgroundColor);
    await persistBlob(blobKey.exploded(record.runId, index), pngBlob(transparent));
    request.status = 'received'; request.errorCode = null;
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    request.status = 'failed'; request.errorCode = errorCode(error);
  }
}

/** Cuts one received result into part versions and stores them; a weapon result becomes one new-shape weapon (or nothing). */
export async function applyResult(record: ReskinRunRecord, index: number, prepared: PreparedReskin): Promise<void> {
  const request = record.requests[index];
  if (request.kind === 'design' || request.kind === 'pose') return applyPictureResult(record, index);
  if (request.kind === 'exploded') return applyExplodedResult(record, index);
  if (request.dualDomainKind === 'appendages' && record.dualDomain?.appendagePlan) {
    let result: RgbaImage;
    try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
    catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
    const template = await templateOf(record);
    const files = await spineFilesOf(template);
    const stage = prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE });
    const primaryWeaponRegion = stage.rigProfile.anchors.weaponGroups?.[0]?.regions[0] ?? reshapedWeaponOf(template) ?? null;
    const extracted = await extractAppendageSheetParts(
      record.dualDomain.appendagePlan,
      result,
      (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
    );
    const written = new Set<string>();
    for (const part of extracted) {
      const targetRegion = part.kind === 'weapon' ? primaryWeaponRegion : part.id;
      if (!targetRegion) continue;
      const key = blobKey.version(record.runId, index, targetRegion);
      await persistBlob(key, pngBlob(part.croppedImage));
      imageCache.set(key, part.croppedImage);
      written.add(targetRegion);
    }
    const suspects: string[] = [];
    for (const regionName of producedRegionsOf(request)) {
      if (written.has(regionName)) continue;
      const blank = createImage(32, 32);
      const key = blobKey.version(record.runId, index, regionName);
      await persistBlob(key, pngBlob(blank));
      imageCache.set(key, blank);
      suspects.push(regionName);
    }
    request.suspects = suspects;
    request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  if (request.dualDomainKind === 'paperdoll' && record.dualDomain) {
    let result: RgbaImage;
    try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
    catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
    const template = await templateOf(record);
    const files = await spineFilesOf(template);
    const stage = {
      ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
      backgroundHex: record.dualDomain.backgroundHex,
    };
    const shIdx = request.dualDomainSheetIndex ?? 0;
    const sh = record.dualDomain.paperDollBundle.sheets[shIdx];
    const extracted = sh
      ? await extractPaperDollParts(
        { sheets: [sh], allParts: sh.parts, supersededTemplateRegions: record.dualDomain.paperDollBundle.supersededTemplateRegions },
        [result],
        stage.viewport,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      )
      : [];
    const written = new Set<string>();
    const suspects: string[] = [];
    for (const part of extracted) {
      const targetRegion = part.spec.id === 'skirt' && !part.spec.targetRegions.length
        ? 'ext_one_piece_skirt'
        : part.spec.targetRegions[0] ?? null;
      if (!targetRegion) continue;
      const bounds = opaqueBoundsOf(part.poseAlignedImage, 12);
      let stored = part.poseAlignedImage;
      if (bounds) {
        const pad = 2;
        const minX = Math.max(0, bounds.x - pad), minY = Math.max(0, bounds.y - pad);
        const maxX = Math.min(stored.width - 1, bounds.x + bounds.width - 1 + pad);
        const maxY = Math.min(stored.height - 1, bounds.y + bounds.height - 1 + pad);
        stored = readRect(stored, minX, minY, maxX - minX + 1, maxY - minY + 1);
      }
      const key = blobKey.version(record.runId, index, targetRegion);
      await persistBlob(key, pngBlob(stored));
      imageCache.set(key, stored);
      written.add(targetRegion);
      if (part.opaquePixels < 16) suspects.push(targetRegion);
    }
    for (const regionName of producedRegionsOf(request)) {
      if (written.has(regionName)) continue;
      const blank = createImage(32, 32);
      const key = blobKey.version(record.runId, index, regionName);
      await persistBlob(key, pngBlob(blank));
      imageCache.set(key, blank);
      suspects.push(regionName);
    }
    request.suspects = suspects;
    request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  if (request.kind === 'weapon') {
    // A weapon result that cannot be read or cut out fails only the weapon request: the run goes on with the sheet version.
    const regionName = request.plan.slots[0].regionName;
    let extracted: ReturnType<typeof extractWeapon>;
    try {
      extracted = extractWeapon(request.plan, await decodeResult((await getBlob(blobKey.result(record.runId, index)))!));
      if (extracted) {
        const key = blobKey.version(record.runId, index, regionName);
        await persistBlob(key, pngBlob(extracted.image));
        imageCache.set(key, extracted.image);
      }
    } catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
      request.weapon = null; request.suspects = []; request.aspectMismatch = false;
      request.status = 'failed'; request.errorCode = errorCode(error);
      return;
    }
    request.weapon = extracted ? { placement: extracted.placement, touchesEdge: extracted.touchesEdge } : null;
    // Cut off by the canvas edge: flagged like a part that may be drawn wrong, so 「可能画错的」 selects it.
    request.suspects = extracted?.touchesEdge ? [regionName] : []; request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  let result: RgbaImage;
  try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
  catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
  const cutPrepared = await augmentPreparedForTrackCutout(record, request, prepared);
  const cut = cutResult(request, result, cutPrepared);
  const neuralMap = await neuralMattedFreeSheetOf(record, index, request, cutPrepared, result);
  let headOrientTemplate: StaticTemplate | null = null;
  for (const part of cut.parts) {
    const neuralEntry = neuralMap?.get(part.regionName);
    let finalImg = neuralEntry
      ? resizeRgba(neuralEntry.detail, part.image.width, part.image.height)
      : part.image;
    if (request.heads && cutPrepared.heads.has(part.regionName) && record.pose != null) {
      headOrientTemplate ??= await templateOf(record);
      finalImg = await orientHeadToPoseIfApplicable(record, headOrientTemplate, cutPrepared, index, part.regionName, finalImg);
    }
    if (neuralEntry) part.suspect = neuralEntry.suspect;
    const key = blobKey.version(record.runId, index, part.regionName);
    await persistBlob(key, pngBlob(finalImg));
    imageCache.set(key, finalImg);
  }
  request.suspects = cut.parts.filter((part) => part.suspect).map((part) => part.regionName);
  request.aspectMismatch = cut.aspectMismatch;
  request.status = 'received'; request.errorCode = null;
}

/** Ensures `prepared.templateOriginals` and `prepared.originals` include any virtual L/R (`__LR_L`/`__LR_R`), companion (`mount`), or phantom completion slot on `request`. */
async function augmentPreparedForTrackCutout(
  record: ReskinRunRecord,
  request: ReskinRequest,
  prepared: PreparedReskin,
): Promise<PreparedReskin> {
  const missingSlots = request.plan.slots.filter((s) => !prepared.templateOriginals.has(s.regionName));
  if (!missingSlots.length) return prepared;

  const template = await templateOf(record);
  const partMap = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));
  const nextTplOriginals = new Map(prepared.templateOriginals);
  const nextOriginals = new Map(prepared.originals);
  const nextFreeParts = new Map(prepared.freeParts);

  for (const slot of missingSlots) {
    const baseName = request.virtualLrMap?.[slot.regionName]?.baseRegion
      ?? parseVirtualLrRegionName(slot.regionName)?.baseRegionName
      ?? slot.regionName;
    let baseOrig = nextTplOriginals.get(baseName);
    if (!baseOrig) {
      const meta = partMap.get(baseName);
      baseOrig = meta ? extractOriginalPart(prepared.pagePma, meta.region) : createImage(slot.width, slot.height);
    }
    nextTplOriginals.set(slot.regionName, baseOrig);
    const freeBox = request.freeParts?.[slot.regionName];
    if (freeBox) {
      nextFreeParts.set(slot.regionName, freeBox);
      nextOriginals.set(slot.regionName, layInto(baseOrig, freeBox));
    } else {
      nextOriginals.set(slot.regionName, baseOrig);
    }
  }

  return {
    ...prepared,
    templateOriginals: nextTplOriginals,
    originals: nextOriginals,
    freeParts: nextFreeParts,
  };
}

/** The run's own output: page blobs by name, plus the rewritten skeleton and atlas while a new-shape weapon is picked. */
export async function outputOf(runId: string): Promise<{ skeleton: Uint8Array; atlasText: string; pages: Array<{ name: string; blob: Blob }> } | null> {
  const [skeleton, atlas, page] = await Promise.all([getBlob(blobKey.skeleton(runId)), getBlob(blobKey.atlas(runId)), getBlob(blobKey.page(runId))]);
  if (!skeleton || !atlas || !page) return null;
  const atlasText = await atlas.text();
  const pages: Array<{ name: string; blob: Blob }> = [];
  for (const [index, entry] of parseAtlasText(atlasText).pages.entries()) {
    const blob = index === 0 ? page : await getBlob(blobKey.pageAt(runId, index));
    if (!blob) return null;
    pages.push({ name: entry.name, blob });
  }
  return { skeleton: new Uint8Array(await skeleton.arrayBuffer()), atlasText, pages };
}

export async function runtimeOf(runId: string, template: StaticTemplate, page: Blob | null): Promise<RuntimeOverride | null> {
  const output = await outputOf(runId);
  if (output) return { pages: Object.fromEntries(output.pages.map((entry) => [entry.name, entry.blob])), skeleton: output.skeleton, atlasText: output.atlasText };
  return page ? { pages: { [template.runtimeSets[0].pages[0].pageName]: page } } : null;
}
