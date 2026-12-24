import { encodeLargeRgbaPng } from '../../image-processing/browserPngCodec';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import type { RuntimeOverride } from '../../template-index/staticTemplateRepository';
import { extractAppendageSheetParts, type ExtractedAppendagePart } from '../core/appendageSheet.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from '../core/atlasWrite.ts';
import { backAccessoryRegions, type BackAccessoryAttachment } from '../core/backAccessory.ts';
import { clothChainRegions, hasSideClothChains, type ClothChainInfo } from '../core/clothChains.ts';
import { compileCrossStructureSpine } from '../core/crossStructureCompiler.ts';
import type { ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import { opaqueBoundsOf } from '../core/explodedSlice.ts';
import { createImage, premultiply, readRect, writeRect } from '../core/image.ts';
import { isNeutralStudioBackground } from '../core/neuralMatting.ts';
import { extractPaperDollParts, type ExtractedPaperDollPart } from '../core/paperDollSheet.ts';
import type { PreparedReskin } from '../core/pipeline.ts';
import type { PoseReferenceContext } from '../core/poseConsistency.ts';
import { resizeRgba } from '../core/resample.ts';
import {
  ORIGINAL_VERSION, composePage, producedRegionsOf, summarizeWarnings, versionsOf,
} from '../core/revisions.ts';
import { buildShapedOutput, type ShapedPart, type ShapedWeapon } from '../core/shapedOutput.ts';
import { canBeSharp, SHARP_SCALE, sharpenOutput } from '../core/sharpOutput.ts';
import { extractExplodedSheet } from '../core/freePart.ts';
import { fitWeaponInto, extractWeapon } from '../core/weaponImage.ts';
import { attachmentPath, expandHiddenWeaponSlots, hideSkeletonSlots } from '../core/weaponSkeleton.ts';
import { prepareCrossStructurePoseStage } from '../crossStructurePipeline';
import { matteRgbaImage, matteSheetSlots } from '../mattingClient';
import { reshapedWeaponOf } from '../requestPlan';
import { heavyComputeMutex } from '../scheduler';
import { readSkel, writeSkel } from '../skel/codec.ts';
import { blobKey, getBlob, listBlobKeys } from '../storage';
import {
  applyPoseGuard, cutResult, enlargedWeapon, neuralMattedFreeSheetOf, placedHead, placedHeadAtScale,
  poseReferenceContextOf, resolveBackAccessory, shouldApplyPoseGuard, versionImage, versionInCurrentBox,
  weaponFitOf,
} from './partAssembly.ts';
import {
  clothChainsOf, headExtraRegionsForRecord, orientHeadToPoseIfApplicable, weaponTargetOf,
} from './rigPrep.ts';
import {
  configuredRibbonMode, decodeResult, dualDomainExtractCache, errorCode, getSharpTemplateBase,
  hasRouteARoutedRequests, hasUpgradedRibbonMeta, imageCache, isDeleted, isDualDomainWaveActive, outputRevision,
  persistBlob, persistRunWith, pngBlob, poseAuditCache, resolveRibbonMode, sheetPlansOf, spineFilesOf, templateOf,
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
  for (const [regionName, index] of Object.entries(record.picks)) {
    if (index === ORIGINAL_VERSION) continue;
    const request = record.requests[index];
    if (request.kind === 'weapon') {
      shaped = { index, regionName };
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: false, touchesEdge: Boolean(request.weapon?.touchesEdge) });
      if (suspect) suspects.push(regionName);
      continue;
    }
    const freeBox = request.freeParts?.[regionName];
    const wider = prepared.widened.get(regionName), original = prepared.templateOriginals.get(regionName)!;
    // A free-shape part, a widened part or a head with its own outline does not fit its place on the template's page; the template's own version (原版) still does.
    if (request.heads && prepared.heads.has(regionName)) widened.push(await placedHead(record, prepared, template ??= await templateOf(record), index, regionName));
    else if (freeBox) {
      const raw = await versionImage(record.runId, index, regionName);
      const image = applyPoseGuard(record, prepared, index, regionName, raw, freeBox, poseCtx, softClampRegions, headExtras);
      widened.push({ regionName, original, widened: { image, placement: freeBox }, image });
    } else {
      const image = await versionInCurrentBox(record, prepared, index, regionName, 1);
      if (wider) widened.push({ regionName, original, widened: wider, image });
      else chosen.set(regionName, image);
    }
    const suspect = request.suspects.includes(regionName);
    picked.push({ suspect, aspectMismatch: request.aspectMismatch });
    if (suspect) suspects.push(regionName);
  }
  const page = composePage(prepared.pagePma, new Map(prepared.parts.map((part) => [part.regionName, part.region])), chosen);
  record.warnings = summarizeWarnings(sheetPlansOf(record), picked);
  record.suspectRegions = suspects.sort(); record.outputRules = OUTPUT_RULES;
  const placed = shaped ? record.requests[shaped.index].weapon : null;
  const wantsHiddenWeapons = Boolean(record.hiddenWeaponSlots?.length);
  if (placed || widened.length || wantsHiddenWeapons || attachedBackAcc) template ??= await templateOf(record);
  const target = template && placed ? await weaponTargetOf(template) : null;
  const region = shaped ? prepared.parts.find((part) => part.regionName === shaped.regionName)?.region : undefined;
  if (template && ((target && region) || widened.length || wantsHiddenWeapons || attachedBackAcc)) files ??= await spineFilesOf(template);
  const expandedHidden = template && files && wantsHiddenWeapons
    ? expandHiddenWeaponSlots(template, readSkel(files.skeletonBytes), record.hiddenWeaponSlots!)
    : [];
  if (template && files && ((target && region) || widened.length || expandedHidden.length || attachedBackAcc)) {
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
  try { await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); request.status = 'received'; request.errorCode = null; }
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
  const cut = cutResult(request, result, prepared);
  const neuralMap = await neuralMattedFreeSheetOf(record, index, request, prepared, result);
  let headOrientTemplate: StaticTemplate | null = null;
  for (const part of cut.parts) {
    const neuralEntry = neuralMap?.get(part.regionName);
    let finalImg = neuralEntry
      ? resizeRgba(neuralEntry.detail, part.image.width, part.image.height)
      : part.image;
    if (request.heads && prepared.heads.has(part.regionName) && record.pose != null) {
      headOrientTemplate ??= await templateOf(record);
      finalImg = await orientHeadToPoseIfApplicable(record, headOrientTemplate, prepared, index, part.regionName, finalImg);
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
