import * as PIXI from 'pixi.js';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { loadTemplateRuntime, type RuntimeOverride } from '../../template-index/staticTemplateRepository';
import { isFreeShapeCandidate } from '../core/bodyParts.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from '../core/classify.ts';
import { clothChainRegions } from '../core/clothChains.ts';
import type { PartPlacement, PoseHead, ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import { layInto } from '../core/headPicture.ts';
import { placementOf, type PreparedReskin } from '../core/pipeline.ts';
import { auditIdleAgainstPose, type PoseAuditReport, type PoseReferenceContext } from '../core/poseConsistency.ts';
import { renderTransparentPartsSheet } from '../core/poseDecompose.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import { runReskinQaGate, type ReskinQaReport } from '../core/qaGate.ts';
import { resizeRgba } from '../core/resample.ts';
import {
  ORIGINAL_VERSION, isLegacyRun, latestDesign, latestPose, latestSheetGroup, recentlyRepainted, versionsOf,
} from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { renderSheet } from '../core/sheet.ts';
import { describeTemplateAlignmentSlots } from '../core/slotAlignment.ts';
import { buildSlotLabels } from '../core/slotLabels.ts';
import { attachmentPath, listWeaponSlots, weaponSlots } from '../core/weaponSkeleton.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { usesMannequinPoseGuide } from '../promptPreview';
import { withRunLock } from '../runLocks';
import { webglComputeMutex } from '../scheduler';
import { readSkel, refString } from '../skel/codec.ts';
import { evaluateAnimationPose } from '../skel/pose.ts';
import { blobKey, getBlob, getRun } from '../storage';
import { findRunTemplate } from '../templateLibrary';
import { cachedPoseFrame, freeMannequinGuideOf, getSharedOffscreenRenderer, guideNoWeaponOf, mannequinGuideOf, poseAiGuideOf } from './capture.ts';
import { layOutSheets } from './generation.ts';
import { rebuildPage, runtimeOf } from './outputBuilder.ts';
import {
  applyPoseGuard, drawnHead, isAutoSuppressedHeadExtra, partExpansionOf, poseReferenceContextOf,
  sheetSlotImages, shouldApplyPoseGuard, versionImage, versionInCurrentBox,
} from './partAssembly.ts';
import {
  clothChainsOf, decomposePoseForRecord, handTopologyOfDoc, headExtraRegionsOfDoc, preparedForRecord,
  weaponTargetOf,
} from './rigPrep.ts';
import {
  active, activeCompletedGroup, configuredRibbonMode, currentSheetBlobCache, errorCode, getEmptyThumb32Blob,
  imageCache, isDeleted, isDualDomainWaveActive, isRedrawn, notReady, originalPngCache, outlinesKey, outputRevision,
  partThumbBlobCache, persistBlob, persistRun, pngBlob, poseAuditCache, poseBlob, qaReportCache, refreshing,
  releaseRun, requireRun, resolveRibbonMode, runExclusiveMutation, sharpCuts, sheetPoseBlobKey,
  sheetTemplateBlobKey, spineFilesOf, templateCanBeSharp,
} from './state.ts';
import {
  OUTPUT_RULES, SHEET_LAYOUT_RULES, type ActiveRibbonStrategy, type ReskinExplodedView, type ReskinPartView,
  type ReskinRunView,
} from './types.ts';
import { straightenPoses, widenAgain } from './widen.ts';

export async function originalPng(runId: string, regionName: string, image: RgbaImage): Promise<Blob> {
  const key = `${runId}:${regionName}`;
  let blob = originalPngCache.get(key);
  if (!blob) { blob = pngBlob(image); originalPngCache.set(key, blob); }
  return blob;
}

/** ① of a run laid out by an earlier version, nothing sent yet: laid out again the way its request will now be worded, before its cost is shown. */
export async function refreshUnsentSheets(record: ReskinRunRecord, template: StaticTemplate): Promise<void> {
  const first = record.requests.findIndex((request) => request.kind === 'sheet'), rest = record.requests.slice(first);
  if (first < 0 || active.has(record.runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets' || template.version !== record.templateVersion) return;
  const needsUpgrade = rest.some((request) => request.kind === 'sheet' && (!request.heads || (request.sheetLayoutRules ?? 0) < SHEET_LAYOUT_RULES));
  if (rest.some((request) => request.operationId || request.status === 'received') || !needsUpgrade) return;
  const reference = await getBlob(blobKey.reference(record.runId));
  if (!reference) return;
  active.add(record.runId);
  try {
    record.requests = record.requests.slice(0, first);
    record.widen = await widenAgain(record, template, reference);
    await layOutSheets(record, template, reference);
  } finally { releaseRun(record.runId); }
}

/**
 * Non-destructive historical view loading rule:
 * - Completed/approved (`done`) runs that ALREADY have `outputRules >= 1` are NEVER silently recompiled on view open
 *   (users who explicitly want to recompile an older completed run call `upgradeReskinRunOutput(runId)`).
 * - Unapproved in-progress runs (`waiting` at `generated`/`preview`) automatically recompile locally (0 paid requests)
 *   whenever `OUTPUT_RULES` advances, and pre-v1 records lacking `outputRules` perform one-time initialization.
 */
export async function refreshOutput(record: ReskinRunRecord, template: StaticTemplate): Promise<boolean> {
  const runId = record.runId, finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (record.status === 'done' && record.outputRules !== undefined && record.outputRules >= 1) return false;
  if (record.outputRules !== undefined && record.outputRules >= OUTPUT_RULES) return false;
  const needsHeadRefresh = record.requests.some((request) => request.heads);
  const needsPoseRefresh = record.pose != null;
  if (isLegacyRun(record) || !finished || (!needsHeadRefresh && !needsPoseRefresh) || template.version !== record.templateVersion) return false;
  let running = refreshing.get(runId);
  if (!running) {
    if (active.has(runId)) return false;
    active.add(runId);
    running = (async () => {
      try {
        await withRunLock(runId, async () => {
          const { prepared } = await preparedForRecord(record);
          if (needsHeadRefresh) {
            for (const key of [...imageCache.keys()]) if (key.startsWith(`${runId}:head:`)) imageCache.delete(key);
            for (const key of [...sharpCuts.keys()]) if (key.startsWith(`${runId}:`)) sharpCuts.delete(key);
            for (const [index, request] of record.requests.entries()) if (request.heads && request.status === 'received') for (const { regionName } of request.plan.slots) {
              const head = prepared.heads.get(regionName);
              if (!head) continue;
              const image = resizeRgba(await drawnHead(record, prepared, index, regionName), head.width, head.height), key = blobKey.version(runId, index, regionName);
              await persistBlob(key, pngBlob(image)); imageCache.set(key, image);
            }
          }
          if (!isDeleted(runId) && JSON.stringify(await getRun(runId)) === JSON.stringify(record)) {
            if (needsPoseRefresh && record.widen && !record.widen.idle) {
              try {
                const frame = await cachedPoseFrame(template, readSkel((await spineFilesOf(template)).skeletonBytes));
                record.widen = { ...record.widen, idle: { animation: frame.animation, bones: frame.bones, active: frame.active } };
              } catch { /* rebuildPage continues without refreshed idle */ }
            }
            await rebuildPage(record, prepared);
          }
        });
      } catch (error) { if (!isDeleted(runId) && errorCode(error) !== 'RESKIN_RUN_DELETED') console.warn('reskin: output not refreshed', error); } finally { releaseRun(runId); refreshing.delete(runId); }
    })();
    refreshing.set(runId, running);
  }
  await running;
  return true;
}

/** Explicit opt-in upgrade action to recompile an older run's output under the current `OUTPUT_RULES` without silent view-load mutation. */
export async function upgradeReskinRunOutput(runId: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
    if (isLegacyRun(record) || !finished) throw notReady();
    active.add(runId);
    try {
      const { prepared } = await preparedForRecord(record);
      await rebuildPage(record, prepared);
      await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Captures a weaponless idle frame of the current reskinned runtime aligned pixel-for-pixel with `frame.worldToImage` for local pose auditing. */
export async function captureReskinnedIdleFrame(
  template: StaticTemplate,
  runtimeOverride: RuntimeOverride,
  frame: PoseFrame,
  weaponSlotNames: ReadonlySet<string>,
): Promise<RgbaImage> {
  return webglComputeMutex.run(async () => {
    const loaded = await loadTemplateRuntime(template, template.runtimeSets[0].runtimeSetId, undefined, runtimeOverride);
    const { width, height } = frame.guide;
    const renderer = getSharedOffscreenRenderer(width, height);
    let spine: ReturnType<typeof loaded.createSpine> | null = null;
    let renderTexture: PIXI.RenderTexture | null = null;
    try {
      spine = loaded.createSpine();
      renderTexture = PIXI.RenderTexture.create({ width, height, resolution: 1 });
      spine.autoUpdate = false;
      spine.state.clearTracks();
      spine.skeleton.setToSetupPose();
      spine.state.setAnimation(0, frame.animation, false);
      spine.state.update(0);
      spine.state.apply(spine.skeleton);
      if (weaponSlotNames.size) {
        for (const slot of spine.skeleton.slots) {
          if (weaponSlotNames.has(slot.data.name)) slot.setAttachment(null as never);
        }
      }
      spine.skeleton.updateWorldTransform();
      spine.update(0);
      const [scale, , , , tx, ty] = frame.worldToImage;
      spine.scale.set(scale);
      spine.position.set(tx, ty);
      renderer.render(spine as unknown as PIXI.DisplayObject, { renderTexture, clear: true });
      renderer.gl.finish();
      const pixels = renderer.extract.pixels(renderTexture);
      return { width, height, rgba: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength).slice() };
    } finally {
      renderTexture?.destroy(true);
      spine?.destroy({ children: true });
      loaded.dispose();
    }
  });
}

export async function cachedQaReport(
  record: ReskinRunRecord,
  template: StaticTemplate,
  runtime: RuntimeOverride | null,
  activeRibbonStrategy: ActiveRibbonStrategy,
): Promise<ReskinQaReport | null> {
  const pickSig = Object.entries(record.picks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',');
  const key = `${outputRevision.get(record.runId) ?? 0}|${record.templateVersion}|${record.outputScale ?? 1}|${activeRibbonStrategy}|${(record.hiddenWeaponSlots ?? []).join(',')}|${pickSig}`;
  const cached = qaReportCache.get(record.runId);
  if (cached?.key === key) return cached.report;
  try {
    const files = await spineFilesOf(template);
    const skeletonBytes = runtime?.skeleton ?? files.skeletonBytes;
    const atlasText = runtime?.atlasText ?? files.atlasText;
    const reskinnedRegions = new Set<string>();
    const hiddenRegions = new Set<string>(record.autoHiddenRegions ?? []);
    for (const [regionName, pick] of Object.entries(record.picks)) {
      if (pick === ORIGINAL_VERSION) continue;
      if (record.requests[pick]?.hidden === true) hiddenRegions.add(regionName);
      else reskinnedRegions.add(regionName);
    }
    const report = runReskinQaGate({
      template,
      skeletonBytes,
      atlasText,
      reskinnedRegions,
      hiddenRegions,
      rigProfile: template.custom?.rigProfile,
    });
    if (qaReportCache.size >= 40) {
      const oldest = qaReportCache.keys().next().value;
      if (oldest !== undefined) qaReportCache.delete(oldest);
    }
    qaReportCache.set(record.runId, { key, report });
    return report;
  } catch (error) {
    console.warn('reskin: QA gate evaluation skipped', error);
    return null;
  }
}

export async function cachedPoseAudit(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  runtime: RuntimeOverride | null,
  poseCtx: PoseReferenceContext | null,
  activeRibbonStrategy: ActiveRibbonStrategy,
): Promise<PoseAuditReport | null> {
  if (!poseCtx || !runtime || record.pose == null) return null;
  const pickSig = Object.entries(record.picks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',');
  const key = `${outputRevision.get(record.runId) ?? 0}|${record.outputRules ?? 0}|${record.pose}|${record.outputScale ?? 1}|${record.poseClamp === true}|${Boolean(record.poseFidelityBlend)}|${configuredRibbonMode(record)}|${activeRibbonStrategy}|${(record.hiddenWeaponSlots ?? []).join(',')}|${pickSig}`;
  const cached = poseAuditCache.get(record.runId);
  if (cached?.key === key) return cached.report;
  try {
    const auditHeadExtras = headExtraRegionsOfDoc(template, doc);
    const weaponSlotNames = new Set(
      weaponSlots(template, doc).map((slotIndex) => doc.slots[slotIndex]?.name).filter((name): name is string => Boolean(name)),
    );
    const hiddenRegions = new Set<string>(record.autoHiddenRegions ?? []);
    for (const [regionName, pick] of Object.entries(record.picks)) {
      if (pick !== ORIGINAL_VERSION && (
        record.requests[pick]?.hidden === true
        || isAutoSuppressedHeadExtra(record, prepared, pick, regionName, auditHeadExtras)
      )) {
        hiddenRegions.add(regionName);
      }
    }
    const renderedIdle = await captureReskinnedIdleFrame(template, runtime, poseCtx.frame, weaponSlotNames);
    const report = auditIdleAgainstPose({ renderedIdle, ctx: poseCtx, hiddenRegions });
    poseAuditCache.set(record.runId, { key, report });
    return report;
  } catch (error) {
    console.warn('reskin: local pose audit skipped', error);
    return null;
  }
}

/** Everything a step's screen shows for one run. */
export async function loadReskinRunView(runId: string): Promise<ReskinRunView> {
  let record = await requireRun(runId);
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template) throw new Error('RESKIN_TEMPLATE_CHANGED');
  await refreshUnsentSheets(record, template);
  if (await refreshOutput(record, template)) record = await requireRun(runId);
  if (record.checkpoint === 'pose') { await straightenPoses(runId, template); record = await requireRun(runId); }
  const legacy = isLegacyRun(record);
  const page = (await getBlob(blobKey.page(runId))) ?? null;
  const runtime = await runtimeOf(runId, template, page);
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const weaponSlotsList = listWeaponSlots(template, doc);
  const dualActive = isDualDomainWaveActive(record);
  const chains = await clothChainsOf(template, doc, !dualActive && record.pipelineVersion !== 2 && record.pose != null);
  const clothRegionSet = clothChainRegions(chains);
  const clothChainCount = chains.length;
  const dualSoftChambers = dualActive
    ? (record.dualDomain?.appendagePlan?.chambers.filter((ch) => ch.kind !== 'weapon') ?? [])
    : [];
  const ribbonMeta = record.pose != null && record.backAccessory && record.backAccessory.poseIndex === record.pose ? record.backAccessory : null;
  const hasRibbonRig = dualActive ? dualSoftChambers.length > 0 : Boolean(ribbonMeta && (ribbonMeta.strands ? ribbonMeta.strands.length > 0 : true));
  const hasBackAccessory = hasRibbonRig;
  const ribbonStrandCount = dualActive ? dualSoftChambers.length : (ribbonMeta ? (ribbonMeta.strands?.length || 1) : 0);
  const activeRibbonStrategy: ActiveRibbonStrategy = dualActive
    ? (dualSoftChambers.length > 0 ? 'ribbon-rig' : (clothChainCount > 0 ? 'cloth-chain' : 'off'))
    : (record.pose != null ? resolveRibbonMode({ record, chains, hasRibbonRig }) : 'off');
  const ribbonSlotCount = activeRibbonStrategy === 'ribbon-rig' ? ribbonStrandCount : 0;
  const ribbonSummary = { hasBackAccessory, clothChainCount, hasRibbonRig, ribbonStrandCount, activeRibbonStrategy, ribbonSlotCount };
  const shownDesign = record.design ?? (record.checkpoint === 'design' ? latestDesign(record.requests) : null);
  const designSheet = shownDesign === null ? null : (await getBlob(blobKey.result(runId, shownDesign))) ?? null;
  const poseMatchesDesign = record.pose != null && (record.requests[record.pose]?.design ?? null) === (record.design ?? null);
  const shownPose = record.checkpoint === 'pose'
    ? (poseMatchesDesign ? record.pose! : latestPose(record.requests, record.design))
    : (record.pose ?? null);
  const poseImage = shownPose === null ? null : (await poseBlob(record, shownPose)) ?? null;
  const drawn = async (kind: 'design' | 'pose') => {
    const list: Array<{ index: number; image: Blob; head: PoseHead | null; uploaded?: boolean }> = [];
    if (record.checkpoint === kind) for (const [index, request] of record.requests.entries()) {
      if (request.kind !== kind || request.status !== 'received' || (kind === 'pose' && (request.design ?? null) !== (record.design ?? null))) continue;
      const image = kind === 'pose' ? await poseBlob(record, index) : await getBlob(blobKey.result(runId, index));
      if (image) list.push({ index, image, head: request.head ?? null, ...(request.uploaded ? { uploaded: true } : {}) });
    }
    return list;
  };
  const [designs, poses] = [await drawn('design'), await drawn('pose')];
  const exploded: ReskinExplodedView[] = [];
  for (const [index, request] of record.requests.entries()) {
    if (request.kind !== 'exploded' || request.status !== 'received') continue;
    const raw = await getBlob(blobKey.result(runId, index));
    if (raw) exploded.push({ index, raw, transparent: (await getBlob(blobKey.exploded(runId, index))) ?? null, note: request.note, ...(request.uploaded ? { uploaded: true } : {}) });
  }
  const [poseTemplate, poseAiGuide] = record.pose != null || record.checkpoint === 'pose'
    ? (record.pipelineVersion === 2
      ? [await mannequinGuideOf(runId, template).catch(() => null), null]
      : await Promise.all([
        guideNoWeaponOf(runId, template).catch(() => null),
        (usesMannequinPoseGuide(record) ? freeMannequinGuideOf(runId, template) : poseAiGuideOf(runId, template)).catch(() => null),
      ]))
    : [null, null];
  const shownSheetGroup = record.checkpoint === 'sheets' ? latestSheetGroup(record.requests) : activeCompletedGroup(record);
  const sheetIndexes = legacy ? Array.from({ length: record.sheetCount }, (_, index) => index)
    : record.requests.flatMap((request, index) => (request.kind === 'sheet' && request.group === shownSheetGroup ? [index] : []));
  const [originals, storedTplSheets, storedPoseSheets] = await Promise.all([
    Promise.all(sheetIndexes.map((index) => getBlob(blobKey.sheet(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetTemplateBlobKey(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetPoseBlobKey(runId, index)))),
  ]);
  const tplCompareBlobs: Array<Blob | null> = storedTplSheets.map((b) => b ?? null);
  const poseCompareBlobs: Array<Blob | null> = storedPoseSheets.map((b) => b ?? null);
  const needsLazyCompare = !legacy && sheetIndexes.some((reqIdx, pos) => {
    const req = record.requests[reqIdx];
    if (!req || req.dualDomainKind || !req.plan.slots.length) return false;
    return !tplCompareBlobs[pos] || (record.pose != null && !poseCompareBlobs[pos]);
  });
  let preloadedPrepared: PreparedReskin | null = null;
  if (needsLazyCompare) {
    try {
      preloadedPrepared = (await preparedForRecord(record)).prepared;
      const tplSlotParts = new Map<string, RgbaImage>();
      const lazyPlacements = new Map<string, PartPlacement>();
      for (const reqIdx of sheetIndexes) {
        const req = record.requests[reqIdx];
        if (!req) continue;
        for (const slot of req.plan.slots) {
          const orig = preloadedPrepared.templateOriginals.get(slot.regionName);
          if (!orig) continue;
          const box = req.freeParts?.[slot.regionName]
            ?? (req.heads && preloadedPrepared.heads.has(slot.regionName) ? preloadedPrepared.heads.get(slot.regionName)! : undefined)
            ?? req.placements?.[slot.regionName]
            ?? placementOf(preloadedPrepared, slot.regionName)
            ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 };
          lazyPlacements.set(slot.regionName, box);
          tplSlotParts.set(slot.regionName, layInto(orig, box));
        }
      }
      const lazyDecomposed = record.pose != null
        ? await decomposePoseForRecord(record, template, preloadedPrepared.templateOriginals, lazyPlacements)
        : new Map<string, RgbaImage>();
      for (let pos = 0; pos < sheetIndexes.length; pos += 1) {
        const reqIdx = sheetIndexes[pos];
        const req = record.requests[reqIdx];
        if (!req || req.dualDomainKind || !req.plan.slots.length) continue;
        if (!tplCompareBlobs[pos]) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, tplSlotParts));
          tplCompareBlobs[pos] = blob;
          await persistBlob(sheetTemplateBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
        if (record.pose != null && !poseCompareBlobs[pos] && lazyDecomposed.size > 0) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, lazyDecomposed));
          poseCompareBlobs[pos] = blob;
          await persistBlob(sheetPoseBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
      }
    } catch { /* non-fatal on legacy or altered templates */ }
  }
  const viewHandTopology = handTopologyOfDoc(template, doc);
  const slotLabelsMap = buildSlotLabels(
    template,
    classifyParts(template),
    undefined,
    chains.length > 0 && configuredRibbonMode(record) !== 'off' ? new Map(chains.map((c) => [c.regionName, c])) : undefined,
    viewHandTopology,
  );
  for (const idx of sheetIndexes) {
    for (const slot of record.requests[idx]?.plan.slots ?? []) {
      if (slot.label) slotLabelsMap.set(slot.regionName, slot.label);
    }
  }
  const slotLabels = Object.fromEntries(slotLabelsMap);
  const alignmentSlots = describeTemplateAlignmentSlots({
    template,
    doc,
    labels: slotLabelsMap,
    hasWeaponReference: Boolean(record.hasWeaponReference),
  });
  const plainSheets = () => sheetIndexes.flatMap((reqIdx, pos) => (
    originals[pos]
      ? [{
          original: originals[pos]!,
          templateOriginal: tplCompareBlobs[pos],
          poseDecomposed: poseCompareBlobs[pos],
          current: null,
          plan: legacy ? undefined : record.requests[reqIdx]?.plan,
        }]
      : []
  ));
  const editable = !legacy && record.checkpoint !== 'design' && record.checkpoint !== 'pose' && record.checkpoint !== 'sheets' && Object.keys(record.picks).length > 0;
  if (!editable) return { record, template, legacy, readOnly: legacy, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, alignmentSlots };
  let prepared: PreparedReskin;
  try { prepared = preloadedPrepared ?? (await preparedForRecord(record)).prepared; }
  catch (error) {
    // The template was updated since this run: its parts may have moved, so it can be opened and downloaded, not edited.
    if (errorCode(error) !== 'RESKIN_TEMPLATE_CHANGED') throw error;
    return { record, template, legacy, readOnly: true, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, alignmentSlots };
  }
  const fresh = new Set(recentlyRepainted(record));
  const reshapable = (await weaponTargetOf(template))?.regionName ?? null;
  const needsViewPoseGuard = Object.entries(record.picks).some(([regionName, index]) => shouldApplyPoseGuard(record, prepared, index, regionName));
  const poseCtx = !dualActive && record.pipelineVersion !== 2 && record.pose != null && needsViewPoseGuard
    ? await poseReferenceContextOf(record, template, prepared)
    : null;
  const softClampRegions = activeRibbonStrategy === 'cloth-chain' && clothRegionSet.size > 0 ? clothRegionSet : undefined;
  const idleActiveRegions = (() => {
    const set = new Set<string>();
    const idleName = idleAnimationOf(template);
    const idleEval = doc.animations.some((a) => a.name === idleName)
      ? evaluateAnimationPose(doc, idleName, idleReferenceTimeOf(template))
      : null;
    const activeBySlot = new Map<number, string>();
    if (idleEval) {
      for (const activeSlot of idleEval.activeSlots) activeBySlot.set(activeSlot.slot, activeSlot.attachment);
    } else {
      doc.slots.forEach((slot, sIdx) => {
        const name = refString(doc, slot.attachment);
        if (name) activeBySlot.set(sIdx, name);
      });
    }
    for (const group of doc.skins[0]?.slots ?? []) {
      const wanted = activeBySlot.get(group.slot);
      if (!wanted) continue;
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
        const rName = attachmentPath(doc, entry.key, entry.attachment);
        const keyStr = refString(doc, entry.attachment.name) ?? refString(doc, entry.key);
        if (rName && (keyStr === wanted || rName === wanted)) set.add(rName);
      }
    }
    return set;
  })();
  const viewHeadExtras = (record.partMode ?? 'template') === 'free' ? headExtraRegionsOfDoc(template, doc) : new Set<string>();
  const isPartAutoHidden = (regionName: string): boolean => {
    const cur = record.picks[regionName] ?? ORIGINAL_VERSION;
    if (cur === ORIGINAL_VERSION) return false;
    if (record.autoHiddenRegions?.includes(regionName) && record.requests[cur]?.hidden === true) return true;
    return isAutoSuppressedHeadExtra(record, prepared, cur, regionName, viewHeadExtras);
  };
  const parts: ReskinPartView[] = [];
  const orderedParts = [...prepared.parts.filter(isRedrawn)].sort((a, b) => {
    const aRank = a.lane === 'weapon' ? 3 : isPartAutoHidden(a.regionName) ? 2 : idleActiveRegions.has(a.regionName) ? 0 : 1;
    const bRank = b.lane === 'weapon' ? 3 : isPartAutoHidden(b.regionName) ? 2 : idleActiveRegions.has(b.regionName) ? 0 : 1;
    return aRank - bRank;
  });
  for (const part of orderedParts) {
    const current = record.picks[part.regionName] ?? ORIGINAL_VERSION;
    const currentFreeBox = current !== ORIGINAL_VERSION ? record.requests[current]?.freeParts?.[part.regionName] : undefined;
    const currentIsFree = Boolean(currentFreeBox);
    const autoSuppressed = isAutoSuppressedHeadExtra(record, prepared, current, part.regionName, viewHeadExtras);
    const autoHiddenFlag = isPartAutoHidden(part.regionName);
    const overridden = !currentIsFree && Boolean(record.partWiden && part.regionName in record.partWiden);
    let thumb: Blob;
    if (current === ORIGINAL_VERSION) {
      thumb = await originalPng(runId, part.regionName, prepared.templateOriginals.get(part.regionName)!);
    } else if (autoSuppressed) {
      thumb = getEmptyThumb32Blob();
    } else if (currentFreeBox && poseCtx && shouldApplyPoseGuard(record, prepared, current, part.regionName)) {
      const guardKey = `${runId}:pthumb-guard:${part.regionName}:${current}:${record.pose ?? ''}:${Boolean(record.pose != null && record.requests[record.pose]?.head?.changed)}:${record.poseClamp === true}:${record.poseFidelityBlend ?? ''}:${activeRibbonStrategy}`;
      const cachedThumb = partThumbBlobCache.get(guardKey);
      if (cachedThumb) {
        thumb = cachedThumb;
      } else {
        const raw = await versionImage(runId, current, part.regionName);
        thumb = pngBlob(applyPoseGuard(record, prepared, current, part.regionName, raw, currentFreeBox, poseCtx, softClampRegions, viewHeadExtras));
        partThumbBlobCache.set(guardKey, thumb);
      }
    } else if (overridden) {
      const widenThumbKey = `${runId}:pthumb-widen:${part.regionName}:${current}:${outlinesKey(record)}`;
      const cachedThumb = partThumbBlobCache.get(widenThumbKey);
      if (cachedThumb) {
        thumb = cachedThumb;
      } else {
        thumb = pngBlob(await versionInCurrentBox(record, prepared, current, part.regionName, 1));
        partThumbBlobCache.set(widenThumbKey, thumb);
      }
    } else {
      thumb = (await getBlob(blobKey.version(runId, current, part.regionName)))!;
    }
    const versions = versionsOf(record.requests, part.regionName);
    parts.push({
      regionName: part.regionName, lane: part.lane as 'character' | 'weapon', width: prepared.originals.get(part.regionName)!.width, height: prepared.originals.get(part.regionName)!.height,
      suspect: !autoHiddenFlag && current !== ORIGINAL_VERSION && record.requests[current].suspects.includes(part.regionName),
      current, versions, thumb, isNew: fresh.has(part.regionName),
      reshapable: part.regionName === reshapable,
      shapedVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].kind === 'weapon'),
      freeVersions: versions.filter((index) => index !== ORIGINAL_VERSION && Boolean(record.requests[index].freeParts?.[part.regionName])),
      freeCandidate: part.lane === 'character' && isFreeShapeCandidate(template, part.regionName) && partUses(doc, part.regionName).length > 0,
      uploadedVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].uploaded === true && record.requests[index].hidden !== true && record.requests[index].fromExploded !== true),
      explodedPasteVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].fromExploded === true && record.requests[index].hidden !== true),
      hiddenVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].hidden === true),
      adjustable: current !== ORIGINAL_VERSION && record.requests[current].heads === true && prepared.heads.has(part.regionName),
      idleActive: part.lane === 'weapon' ? true : idleActiveRegions.has(part.regionName),
      ...(autoHiddenFlag ? { autoHidden: true } : {}),
      ...(clothRegionSet.has(part.regionName) ? { isClothChain: true } : {}),
      expansion: partExpansionOf(record, prepared, doc, part.regionName, current),
    });
  }
  for (const extRegion of Object.keys(record.picks).sort()) {
    if (prepared.originals.has(extRegion)) continue;
    const current = record.picks[extRegion] ?? ORIGINAL_VERSION;
    if (current === ORIGINAL_VERSION) continue;
    const thumb = await getBlob(blobKey.version(runId, current, extRegion));
    if (!thumb) continue;
    const img = await versionImage(runId, current, extRegion).catch(() => null);
    const versions = versionsOf(record.requests, extRegion).filter((index) => index !== ORIGINAL_VERSION);
    parts.push({
      regionName: extRegion,
      lane: 'character',
      width: img?.width ?? 128,
      height: img?.height ?? 128,
      suspect: record.requests[current]?.suspects.includes(extRegion) ?? false,
      current,
      versions,
      thumb,
      isNew: fresh.has(extRegion),
      reshapable: false,
      shapedVersions: [],
      freeVersions: versions,
      freeCandidate: true,
      uploadedVersions: versions.filter((index) => record.requests[index]?.uploaded === true && record.requests[index]?.hidden !== true && record.requests[index]?.fromExploded !== true),
      explodedPasteVersions: versions.filter((index) => record.requests[index]?.fromExploded === true && record.requests[index]?.hidden !== true),
      hiddenVersions: versions.filter((index) => record.requests[index]?.hidden === true),
      adjustable: false,
      ...(extRegion !== 'ext_one_piece_skirt' ? { isClothChain: true } : {}),
      expansion: { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'free' },
    });
  }
  const sheetScale: 1 | 2 = record.checkpoint === 'generated' && record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1;
  const viewOutlinesSig = outlinesKey(record);
  const viewRev = outputRevision.get(runId) ?? 0;
  const sheets = await Promise.all(sheetIndexes.map(async (index, position) => {
    const req = record.requests[index];
    let currentBlob: Blob | null;
    if (req.dualDomainKind) {
      currentBlob = (await getBlob(blobKey.result(runId, index))) ?? null;
    } else {
      const slotPicksSig = req.plan.slots
        .map((slot) => `${slot.regionName}=${record.picks[slot.regionName] ?? ORIGINAL_VERSION}`)
        .join(',');
      const sheetCurKey = `${runId}:sheet-cur:${index}:${viewRev}:${sheetScale}:${viewOutlinesSig}:${record.poseClamp === true}:${record.poseFidelityBlend ?? ''}:${activeRibbonStrategy}:${slotPicksSig}`;
      const cachedSheet = currentSheetBlobCache.get(sheetCurKey);
      if (cachedSheet) {
        currentBlob = cachedSheet;
      } else {
        currentBlob = pngBlob(renderSheet(req.plan, await sheetSlotImages(record, prepared, req.plan, sheetScale, req, poseCtx, softClampRegions)));
        currentSheetBlobCache.set(sheetCurKey, currentBlob);
      }
    }
    return {
      original: originals[position]!,
      templateOriginal: tplCompareBlobs[position],
      poseDecomposed: poseCompareBlobs[position],
      plan: req?.plan,
      current: currentBlob,
    };
  }));
  const poseAudit = await cachedPoseAudit(record, prepared, template, doc, runtime, poseCtx, activeRibbonStrategy);
  const qaReport = await cachedQaReport(record, template, runtime, activeRibbonStrategy);
  return { record, template, legacy, readOnly: false, page, canBeSharp: templateCanBeSharp(template), sheets, parts, runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit, qaReport, slotLabels, alignmentSlots };
}
