import * as PIXI from 'pixi.js';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { loadTemplateRuntime, type RuntimeOverride } from '../../template-index/staticTemplateRepository';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { isFreeShapeCandidate } from '../core/bodyParts.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from '../core/classify.ts';
import { clothChainRegions } from '../core/clothChains.ts';
import type { PartPlacement, PoseHead, ReskinRequest, ReskinRunRecord, RgbaImage } from '../core/contracts.ts';
import { extractDominantOklchPalette, harmonizeTextureOklab } from '../core/effectHarmonizer.ts';
import { layInto } from '../core/headPicture.ts';
import { createImage } from '../core/image.ts';
import { protagonistHiddenSlots } from '../core/mannequinGuide.ts';
import { placementOf, type PreparedReskin } from '../core/pipeline.ts';
import { auditIdleAgainstPose, type PoseAuditReport, type PoseReferenceContext } from '../core/poseConsistency.ts';
import { renderTransparentPartsSheet } from '../core/poseDecompose.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import { runReskinQaGate, type ReskinQaReport } from '../core/qaGate.ts';
import { resizeRgba } from '../core/resample.ts';
import {
  ORIGINAL_VERSION, isLegacyRun, latestDesign, latestSheetGroup, recentlyRepainted, versionsOf,
} from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { renderSheet } from '../core/sheet.ts';
import { describeTemplateAlignmentSlots } from '../core/slotAlignment.ts';
import {
  buildCompanionSlotLabels,
  buildSlotLabels,
  isGenericFallbackSlotLabel,
  sanitizeSlotLabel,
} from '../core/slotLabels.ts';
import type { CompanionAsset } from '../core/templateDna.ts';
import { attachmentPath, listWeaponSlots, weaponSlots } from '../core/weaponSkeleton.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { usesMannequinPoseGuide } from '../promptPreview';
import { withRunLock } from '../runLocks';
import { webglComputeMutex } from '../scheduler';
import { readSkel, refString } from '../skel/codec.ts';
import { evaluateAnimationPose } from '../skel/pose.ts';
import { blobKey, getBlob, getRun } from '../storage';
import { findRunTemplate } from '../templateLibrary';
import {
  cachedPoseFrame, companionAiPoseGuideOf, companionTemplateGuideOf, freeMannequinGuideOf,
  getSharedOffscreenRenderer, guideNoWeaponOf, mannequinGuideOf, multiViewPoseGuideOf, poseAiGuideOf,
  protagonistPoseAiGuideOf, protagonistTemplateGuideOf, selectCompositePoseViewGroups, viewGroupAiPoseGuideOf,
} from './capture.ts';
import { layOutSheets } from './generation.ts';
import { rebuildPage, runtimeOf } from './outputBuilder.ts';
import {
  applyPoseGuard, buildExplicitlyWidenedPartImages, drawnHead, isAutoSuppressedHeadExtra, partExpansionOf,
  poseReferenceContextOf, sheetSlotImages, shouldApplyPoseGuard, versionImage, versionInCurrentBox,
} from './partAssembly.ts';
import {
  clothChainsOf, colourPictures, decomposePoseForRecord, handTopologyOfDoc, headExtraRegionsOfDoc,
  parseVirtualLrRegionName, phantomUvBlobKey, preparedForRecord, protagonistPoseFramingOf,
  resolveRunUserConfig, rigProfileWithViewGroupsOfDoc, rigidWeaponUnitsOf, templateDnaOfDoc,
  viewGroupsOfDoc, weaponTargetOf,
} from './rigPrep.ts';
import {
  active, activeCompletedGroup, boxOfImage, configuredRibbonMode, currentSheetBlobCache, decodeResult,
  ensureMultiViewPanelsSliced, errorCode,
  getEmptyThumb32Blob, imageCache, isDeleted, isDualDomainWaveActive, isRedrawn, notReady, originalPngCache,
  outlinesKey, outputRevision, partThumbBlobCache, persistBlob, persistRun, pngBlob, poseAuditCache, poseBlob,
  qaReportCache, refreshing, releaseRun, requireRun, resolveRibbonMode, runExclusiveMutation, sharpCuts,
  sheetPoseBlobKey, sheetTemplateBlobKey, spineFilesOf, templateCanBeSharp, viewPoseBlob,
} from './state.ts';
import {
  OUTPUT_RULES, SHEET_LAYOUT_RULES, type ActiveRibbonStrategy, type ReskinExplodedView,
  type ReskinMultiViewPosePanelView, type ReskinPartView,
  type ReskinPoseTrackView, type ReskinRunView, type ReskinTemplateViewGroupSummary,
} from './types.ts';
import { straightenPoses, widenAgain } from './widen.ts';

function latestProtagonistPoseInView(requests: readonly ReskinRequest[], design: number | null | undefined): number | null {
  const target = design ?? null;
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const req = requests[index];
    const isStandaloneSecondaryView = Boolean(req.viewKind && req.viewKind !== 'front' && !req.multiViewPanels?.length);
    if (req.kind === 'pose' && req.trackRole !== 'companion-pose' && !isStandaloneSecondaryView && req.status === 'received' && (req.design ?? null) === target) {
      return index;
    }
  }
  return null;
}

function latestCompanionPoseInView(requests: readonly ReskinRequest[], design: number | null | undefined, assetId: string): number | null {
  const target = design ?? null;
  for (let index = requests.length - 1; index >= 0; index -= 1) {
    const req = requests[index];
    if (
      req.kind === 'pose'
      && req.trackRole === 'companion-pose'
      && req.trackEntityId === assetId
      && req.status === 'received'
      && (req.design ?? null) === target
    ) {
      return index;
    }
  }
  return null;
}

function formatCompanionTrackLabel(comp: CompanionAsset, ordinalWithinKind = 1, totalOfKind = 1): string {
  if (/[\u4e00-\u9fff]/u.test(comp.label) && !comp.label.includes(':')) {
    return comp.label;
  }
  const suffix = totalOfKind > 1 ? ` ${ordinalWithinKind}` : '';
  const multiInst = comp.instances.length > 1 ? `（×${comp.instances.length}）` : '';
  switch (comp.kind) {
    case 'phantom_avatar':
      return `魔神法相 / 守护魂体${suffix}`;
    case 'mount':
      return `骑乘坐骑${suffix}${multiInst}`;
    case 'pet_bird':
      return `伴生灵禽${suffix}${multiInst}`;
    case 'floating_construct':
      return `悬浮机关${suffix}${multiInst}`;
    case 'pure_creature':
      return `独立生物${suffix}`;
  }
}

export async function originalPng(runId: string, regionName: string, image: RgbaImage): Promise<Blob> {
  const key = `${runId}:${regionName}`;
  let blob = originalPngCache.get(key);
  if (!blob) { blob = pngBlob(image); originalPngCache.set(key, blob); }
  return blob;
}

const refreshingSheets = new Map<string, Promise<boolean>>();

/** ① of a run laid out by an earlier version, nothing sent yet: laid out again the way its request will now be worded, before its cost is shown. */
export async function refreshUnsentSheets(record: ReskinRunRecord, template: StaticTemplate): Promise<boolean> {
  const runId = record.runId;
  const inflight = refreshingSheets.get(runId);
  if (inflight) return inflight;
  const first = record.requests.findIndex((request) => request.kind === 'sheet');
  if (first < 0 || active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets' || template.version !== record.templateVersion) return false;
  const rest = record.requests.slice(first);
  const needsUpgrade = rest.some((request) => {
    if (request.kind !== 'sheet' || request.status === 'cancelled') return false;
    if ((request.sheetLayoutRules ?? 0) < SHEET_LAYOUT_RULES) return true;
    // Companion/phantom/dual-domain sheets deliberately omit protagonist `heads: true`.
    if (!request.trackRole && !request.dualDomainKind && !request.heads) return true;
    return false;
  });
  if (rest.some((request) => request.operationId || request.status === 'received') || !needsUpgrade) return false;
  active.add(runId);
  const work = (async () => {
    try {
      const reference = await getBlob(blobKey.reference(runId));
      if (!reference) return false;
      record.requests = record.requests.slice(0, first);
      record.widen = await widenAgain(record, template, reference);
      await layOutSheets(record, template, reference);
      return true;
    } finally {
      releaseRun(runId);
      refreshingSheets.delete(runId);
    }
  })();
  refreshingSheets.set(runId, work);
  return work;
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
                const refreshDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
                const frame = await cachedPoseFrame(template, refreshDoc, protagonistPoseFramingOf(template, refreshDoc));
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
      const refTime = Math.max(0, idleReferenceTimeOf(template));
      spine.autoUpdate = false;
      spine.state.clearTracks();
      spine.skeleton.setToSetupPose();
      spine.state.setAnimation(0, frame.animation, false);
      spine.state.update(refTime);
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
    const framingOpts = protagonistPoseFramingOf(template, doc);
    const hiddenIndicesForAudit = framingOpts.framing === 'visible-slots'
      ? protagonistHiddenSlots(template, doc)
      : weaponSlots(template, doc);
    const weaponSlotNames = new Set(
      hiddenIndicesForAudit.map((slotIndex) => doc.slots[slotIndex]?.name).filter((name): name is string => Boolean(name)),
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
  if (await refreshUnsentSheets(record, template)) record = await requireRun(runId);
  if (await refreshOutput(record, template)) record = await requireRun(runId);
  if (record.checkpoint === 'pose') { await straightenPoses(runId, template); record = await requireRun(runId); }
  const legacy = isLegacyRun(record);
  const page = (await getBlob(blobKey.page(runId))) ?? null;
  const runtime = await runtimeOf(runId, template, page);
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const dna = templateDnaOfDoc(template, doc);
  const vgAnalysis = viewGroupsOfDoc(template, doc);
  const rigProfileWithVg = rigProfileWithViewGroupsOfDoc(template, doc);
  const calibratedTemplate: StaticTemplate = {
    ...template,
    custom: {
      ...(template.custom ?? {}),
      rigProfile: rigProfileWithVg,
    } as StaticTemplate['custom'],
  };
  const majorViewGroups: ReskinTemplateViewGroupSummary[] = vgAnalysis.majorViewGroups.map((g) => ({
    id: g.id,
    view: g.view,
    label: g.label,
    partCount: g.coveredRegions.length,
  }));
  const runConfig = resolveRunUserConfig(record, dna);
  const hasCompanionEntities = dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist';
  const redesignCompanions = dna.companions.filter((c) => runConfig.companionPolicies[c.assetId] === 'redesign');
  const activeCompanions = dna.companions.filter((c) => {
    const p = runConfig.companionPolicies[c.assetId];
    return p === 'redesign' || p === 'harmonize';
  });
  const companionAllRegionsSet = new Set(dna.companions.flatMap((c) => c.regions));
  const companionByRegion = new Map<string, CompanionAsset>();
  for (const comp of dna.companions) {
    for (const rName of comp.regions) companionByRegion.set(rName, comp);
  }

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
  const poseMatchesDesign = record.pose != null
    && record.requests[record.pose]?.trackRole !== 'companion-pose'
    && (record.requests[record.pose]?.design ?? null) === (record.design ?? null);
  const shownPose = record.checkpoint === 'pose'
    ? (poseMatchesDesign ? record.pose! : latestProtagonistPoseInView(record.requests, record.design))
    : (record.pose ?? null);
  const poseImage = shownPose === null ? null : (await poseBlob(record, shownPose)) ?? null;

  const collectTrackPoses = async (companionAssetId: string | null) => {
    const list: Array<{ index: number; image: Blob; head: PoseHead | null; uploaded?: boolean }> = [];
    for (const [index, request] of record.requests.entries()) {
      if (request.kind !== 'pose' || request.status !== 'received' || (request.design ?? null) !== (record.design ?? null)) continue;
      if (companionAssetId === null) {
        const isStandaloneSecondaryView = Boolean(request.viewKind && request.viewKind !== 'front' && !request.multiViewPanels?.length);
        if (request.trackRole === 'companion-pose' || isStandaloneSecondaryView) continue;
      } else {
        if (request.trackRole !== 'companion-pose' || request.trackEntityId !== companionAssetId) continue;
      }
      const image = await poseBlob(record, index);
      if (image) list.push({ index, image, head: request.head ?? null, ...(request.uploaded ? { uploaded: true } : {}) });
    }
    return list;
  };

  const designs: Array<{ index: number; image: Blob; uploaded?: boolean }> = [];
  if (record.checkpoint === 'design') {
    for (const [index, request] of record.requests.entries()) {
      if (request.kind !== 'design' || request.status !== 'received') continue;
      const image = await getBlob(blobKey.result(runId, index));
      if (image) designs.push({ index, image, ...(request.uploaded ? { uploaded: true } : {}) });
    }
  }
  const allProtagonistPoses = (record.checkpoint === 'pose' || record.pose != null || redesignCompanions.length > 0)
    ? await collectTrackPoses(null)
    : [];
  const poses = record.checkpoint === 'pose' ? allProtagonistPoses : [];

  const exploded: ReskinExplodedView[] = [];
  for (const [index, request] of record.requests.entries()) {
    if (request.kind !== 'exploded' || request.status !== 'received') continue;
    const raw = await getBlob(blobKey.result(runId, index));
    if (raw) exploded.push({ index, raw, transparent: (await getBlob(blobKey.exploded(runId, index))) ?? null, note: request.note, ...(request.uploaded ? { uploaded: true } : {}) });
  }
  const hasPoseStage = record.pose != null
    || record.checkpoint === 'pose'
    || Boolean(record.companionPoses && Object.keys(record.companionPoses).length > 0)
    || record.requests.some((r) => r.kind === 'pose');
  const useCompositeMultiViewGuide = Boolean(
    hasPoseStage
    && record.multiViewPoseMode === 'composite'
    && record.pipelineVersion !== 2
    && !usesMannequinPoseGuide(record)
    && dna.primaryEntity.entityKind !== 'pure_creature'
    && vgAnalysis.majorViewGroups.length >= 2,
  );
  const [poseTemplate, poseAiGuide] = hasPoseStage
    ? (useCompositeMultiViewGuide
      ? await multiViewPoseGuideOf(
        runId,
        template,
        doc,
        rigProfileWithVg,
        selectCompositePoseViewGroups(vgAnalysis.majorViewGroups),
        vgAnalysis.protagonistSlotIndices,
      ).then(({ blob }) => [blob, blob] as [Blob | null, Blob | null]).catch(() => [null, null] as [Blob | null, Blob | null])
      : record.pipelineVersion === 2
        ? [await mannequinGuideOf(runId, template).catch(() => null), null]
        : hasCompanionEntities
          ? await Promise.all([
            protagonistTemplateGuideOf(runId, template).catch(() => null),
            (usesMannequinPoseGuide(record)
              ? freeMannequinGuideOf(runId, template, { framing: 'visible-slots' })
              : protagonistPoseAiGuideOf(runId, template)).catch(() => null),
          ])
          : await Promise.all([
            guideNoWeaponOf(runId, template).catch(() => null),
            (usesMannequinPoseGuide(record) ? freeMannequinGuideOf(runId, template) : poseAiGuideOf(runId, template)).catch(() => null),
          ]))
    : [null, null];

  let multiViewPosePanels: ReskinMultiViewPosePanelView[] | undefined;
  if (hasPoseStage && vgAnalysis.majorViewGroups.length >= 2 && record.pipelineVersion !== 2 && dna.primaryEntity.entityKind !== 'pure_creature') {
    const selectedGroups = selectCompositePoseViewGroups(vgAnalysis.majorViewGroups);
    if (shownPose !== null && record.requests[shownPose]?.multiViewPanels?.length) {
      await ensureMultiViewPanelsSliced(record, shownPose).catch(() => undefined);
    }
    multiViewPosePanels = await Promise.all(selectedGroups.map(async (g): Promise<ReskinMultiViewPosePanelView> => {
      const reqIdx = record.viewPoses?.[g.id] ?? null;
      const reqObj = reqIdx !== null ? record.requests[reqIdx] : undefined;
      const [guideBlob, slicedOrOwnPose] = await Promise.all([
        viewGroupAiPoseGuideOf(runId, template, doc, rigProfileWithVg, g, vgAnalysis.protagonistSlotIndices).catch(() => null),
        viewPoseBlob(record, g.id).then((b) => b ?? null).catch(() => null),
      ]);
      return {
        viewGroupId: g.id,
        view: g.view,
        label: g.label,
        guideBlob,
        poseBlob: slicedOrOwnPose,
        requestIndex: reqIdx,
        isStandalone: Boolean(reqObj && reqObj.viewGroupId === g.id && !reqObj.multiViewPanels?.length),
      };
    }));
  }

  let poseTracks: ReskinPoseTrackView[] | undefined;
  if (hasPoseStage) {
    const kindTotals = new Map<CompanionAsset['kind'], number>();
    for (const c of redesignCompanions) kindTotals.set(c.kind, (kindTotals.get(c.kind) ?? 0) + 1);
    const kindSeen = new Map<CompanionAsset['kind'], number>();

    const companionTrackViews = await Promise.all(redesignCompanions.map(async (comp): Promise<ReskinPoseTrackView> => {
      const ord = (kindSeen.get(comp.kind) ?? 0) + 1;
      kindSeen.set(comp.kind, ord);
      const label = formatCompanionTrackLabel(comp, ord, kindTotals.get(comp.kind) ?? 1);
      const compPoses = await collectTrackPoses(comp.assetId);
      const storedIdx = record.companionPoses?.[comp.assetId];
      const validStored = storedIdx !== undefined
        && record.requests[storedIdx]?.kind === 'pose'
        && record.requests[storedIdx]?.trackRole === 'companion-pose'
        && record.requests[storedIdx]?.trackEntityId === comp.assetId
        && record.requests[storedIdx]?.status === 'received'
        && (record.requests[storedIdx]?.design ?? null) === (record.design ?? null)
        ? storedIdx
        : null;
      const chosenCompIdx = validStored ?? latestCompanionPoseInView(record.requests, record.design, comp.assetId);
      const [compTemplate, compAiGuide, compPoseImage] = await Promise.all([
        companionTemplateGuideOf(runId, template, comp).catch(() => null),
        companionAiPoseGuideOf(runId, template, comp).catch(() => null),
        chosenCompIdx !== null ? poseBlob(record, chosenCompIdx).then((b) => b ?? null) : Promise.resolve(null),
      ]);
      return {
        trackId: comp.assetId,
        entityId: comp.assetId,
        label,
        kind: comp.kind,
        poseTemplate: compTemplate,
        poseAiGuide: compAiGuide,
        poseImage: compPoseImage,
        chosenIndex: chosenCompIdx,
        poses: compPoses,
      };
    }));

    poseTracks = [
      {
        trackId: 'protagonist',
        entityId: null,
        label: hasCompanionEntities ? '本体角色' : '角色同姿势',
        kind: 'protagonist',
        poseTemplate,
        poseAiGuide: poseAiGuide ?? null,
        poseImage,
        chosenIndex: shownPose,
        poses: allProtagonistPoses,
      },
      ...companionTrackViews,
    ];
  }
  const shownSheetGroup = record.checkpoint === 'sheets' ? latestSheetGroup(record.requests) : activeCompletedGroup(record);
  const sheetIndexes = legacy ? Array.from({ length: record.sheetCount }, (_, index) => index)
    : record.requests.flatMap((request, index) => (request.kind === 'sheet' && request.group === shownSheetGroup ? [index] : []));
  const [originals, storedTplSheets, storedPoseSheets] = await Promise.all([
    Promise.all(sheetIndexes.map((index) => getBlob(blobKey.sheet(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetTemplateBlobKey(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetPoseBlobKey(runId, index)))),
  ]);
  const tplCompareBlobs: Array<Blob | null> = storedTplSheets.map((b) => b ?? null);
  const poseCompareBlobs: Array<Blob | null> = storedPoseSheets.map((b, pos) => {
    const req = !legacy ? record.requests[sheetIndexes[pos]] : undefined;
    if (req?.trackRole === 'phantom-completion' || req?.trackRole === 'companion-sheet') return null;
    return b ?? null;
  });
  const needsLazyCompare = !legacy && sheetIndexes.some((reqIdx, pos) => {
    const req = record.requests[reqIdx];
    if (!req || req.dualDomainKind || !req.plan.slots.length) return false;
    const isCompSheet = req.trackRole === 'phantom-completion' || req.trackRole === 'companion-sheet';
    return !tplCompareBlobs[pos] || (!isCompSheet && record.pose != null && !poseCompareBlobs[pos]);
  });
  const runtimePartMapForView = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));
  const augmentPreparedForViewSheets = (basePrep: PreparedReskin): PreparedReskin => {
    let copied = false;
    let nextTplOriginals = basePrep.templateOriginals;
    let nextOriginals = basePrep.originals;
    let nextFreeParts = basePrep.freeParts;
    const ensureMutable = () => {
      if (copied) return;
      nextTplOriginals = new Map(basePrep.templateOriginals);
      nextOriginals = new Map(basePrep.originals);
      nextFreeParts = new Map(basePrep.freeParts);
      copied = true;
    };
    for (const reqIdx of sheetIndexes) {
      const req = record.requests[reqIdx];
      if (!req || req.dualDomainKind) continue;
      for (const slot of req.plan.slots) {
        if (nextTplOriginals.has(slot.regionName) && nextOriginals.has(slot.regionName)) continue;
        ensureMutable();
        const baseName = req.virtualLrMap?.[slot.regionName]?.baseRegion
          ?? parseVirtualLrRegionName(slot.regionName)?.baseRegionName
          ?? slot.regionName;
        let origImg = nextTplOriginals.get(baseName);
        if (!origImg) {
          const meta = runtimePartMapForView.get(baseName);
          origImg = meta ? extractOriginalPart(basePrep.pagePma, meta.region) : createImage(slot.width, slot.height);
        }
        nextTplOriginals.set(slot.regionName, origImg);
        const freeBox = req.freeParts?.[slot.regionName];
        if (freeBox) {
          nextFreeParts.set(slot.regionName, freeBox);
          nextOriginals.set(slot.regionName, layInto(origImg, freeBox));
        } else {
          nextOriginals.set(slot.regionName, origImg);
        }
      }
    }
    return copied
      ? { ...basePrep, templateOriginals: nextTplOriginals, originals: nextOriginals, freeParts: nextFreeParts }
      : basePrep;
  };

  let preloadedPrepared: PreparedReskin | null = null;
  if (needsLazyCompare) {
    try {
      preloadedPrepared = augmentPreparedForViewSheets((await preparedForRecord(record)).prepared);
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
        const isCompReq = req.trackRole === 'phantom-completion' || req.trackRole === 'companion-sheet';
        if (!tplCompareBlobs[pos]) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, tplSlotParts));
          tplCompareBlobs[pos] = blob;
          await persistBlob(sheetTemplateBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
        if (record.pose != null && !isCompReq && !poseCompareBlobs[pos] && lazyDecomposed.size > 0) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, lazyDecomposed));
          poseCompareBlobs[pos] = blob;
          await persistBlob(sheetPoseBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
      }
    } catch { /* non-fatal on legacy or altered templates */ }
  }
  const viewHandTopology = handTopologyOfDoc(template, doc);
  const activeChainsForLabels = chains.length > 0 && configuredRibbonMode(record) !== 'off'
    ? new Map(chains.map((c) => [c.regionName, c]))
    : undefined;
  const defaultSlotLabelsMap = buildSlotLabels(
    calibratedTemplate,
    classifyParts(calibratedTemplate),
    undefined,
    activeChainsForLabels,
    viewHandTopology,
  );
  const slotLabelsMap = buildSlotLabels(
    calibratedTemplate,
    classifyParts(calibratedTemplate),
    undefined,
    activeChainsForLabels,
    viewHandTopology,
    record.customSlotLabels,
  );
  const extFallbacks: Record<string, string> = {
    ext_one_piece_skirt: 'SKIRT',
    back_hair: 'BACK HAIR',
    cape: 'CAPE',
    l_ribbon: 'L RIBBON',
    r_ribbon: 'R RIBBON',
    ribbon: 'RIBBON',
  };
  for (const extRegion of Object.keys(record.picks)) {
    const extDefault = extFallbacks[extRegion];
    if (extDefault && !defaultSlotLabelsMap.has(extRegion)) defaultSlotLabelsMap.set(extRegion, extDefault);
    const customExt = record.customSlotLabels?.[extRegion];
    if (customExt) slotLabelsMap.set(extRegion, customExt);
    else if (extDefault && !slotLabelsMap.has(extRegion)) slotLabelsMap.set(extRegion, extDefault);
  }
  const companionDefaultLabelsMap = buildCompanionSlotLabels(template, doc, dna.companions);
  const companionSlotLabelsMap = buildCompanionSlotLabels(template, doc, dna.companions, record.customSlotLabels);
  for (const comp of dna.companions) {
    for (const rName of comp.regions) {
      const compDef = companionDefaultLabelsMap.get(rName) ?? (sanitizeSlotLabel(rName) || 'COMPANION');
      defaultSlotLabelsMap.set(rName, compDef);
      if (record.customSlotLabels?.[rName]) {
        slotLabelsMap.set(rName, sanitizeSlotLabel(record.customSlotLabels[rName]) || compDef);
      } else {
        slotLabelsMap.set(rName, companionSlotLabelsMap.get(rName) ?? compDef);
      }
    }
  }
  for (const idx of sheetIndexes) {
    for (const slot of record.requests[idx]?.plan.slots ?? []) {
      if (slot.label) {
        const existingDef = defaultSlotLabelsMap.get(slot.regionName);
        if (existingDef && !isGenericFallbackSlotLabel(existingDef, slot.regionName) && isGenericFallbackSlotLabel(slot.label, slot.regionName)) {
          continue;
        }
        defaultSlotLabelsMap.set(slot.regionName, slot.label);
        if (!record.customSlotLabels?.[slot.regionName]) {
          slotLabelsMap.set(slot.regionName, slot.label);
        }
      }
    }
  }
  for (const [regionName, pickIdx] of Object.entries(record.picks)) {
    if (pickIdx === ORIGINAL_VERSION || record.customSlotLabels?.[regionName]) continue;
    const pickedSlot = record.requests[pickIdx]?.plan?.slots?.find((s) => s.regionName === regionName);
    if (pickedSlot?.label) {
      const existingCur = slotLabelsMap.get(regionName);
      if (existingCur && !isGenericFallbackSlotLabel(existingCur, regionName) && isGenericFallbackSlotLabel(pickedSlot.label, regionName)) {
        continue;
      }
      slotLabelsMap.set(regionName, pickedSlot.label);
    }
  }
  const slotLabels = Object.fromEntries(slotLabelsMap);
  const defaultSlotLabels = Object.fromEntries(defaultSlotLabelsMap);
  const alignmentSlots = describeTemplateAlignmentSlots({
    template: calibratedTemplate,
    doc,
    rigProfile: rigProfileWithVg,
    labels: slotLabelsMap,
    hasWeaponReference: Boolean(record.hasWeaponReference),
  });
  const phantomCompletionSlotSetByEntity = new Map<string, Set<string>>();
  for (const reqIdx of sheetIndexes) {
    const req = record.requests[reqIdx];
    if (req?.trackRole !== 'phantom-completion') continue;
    const key = req.trackEntityId ?? '__phantom__';
    let set = phantomCompletionSlotSetByEntity.get(key);
    if (!set) {
      set = new Set<string>();
      phantomCompletionSlotSetByEntity.set(key, set);
    }
    for (const sl of req.plan.slots) set.add(sl.regionName);
  }
  const sheetTrackMetaOf = (req: ReskinRequest | undefined) => {
    if (!req) return {};
    let uvDirectCount: number | undefined;
    if (req.trackRole === 'phantom-completion') {
      const comp = (req.trackEntityId ? dna.companions.find((c) => c.assetId === req.trackEntityId) : undefined)
        ?? dna.companions.find((c) => c.kind === 'phantom_avatar');
      if (comp) {
        const onSheet = phantomCompletionSlotSetByEntity.get(req.trackEntityId ?? '__phantom__') ?? new Set<string>();
        const count = comp.activeRegions.filter((r) => !onSheet.has(r)).length;
        if (count > 0) uvDirectCount = count;
      }
    }
    return {
      ...(req.trackRole ? { trackRole: req.trackRole } : {}),
      ...(req.trackEntityId ? { trackEntityId: req.trackEntityId } : {}),
      ...(uvDirectCount !== undefined ? { uvDirectCount } : {}),
      ...(req.viewGroupId ? { viewGroupId: req.viewGroupId } : {}),
      ...(req.viewKind ? { viewKind: req.viewKind } : {}),
    };
  };
  const plainSheets = () => sheetIndexes.flatMap((reqIdx, pos) => (
    originals[pos]
      ? [{
          original: originals[pos]!,
          templateOriginal: tplCompareBlobs[pos],
          poseDecomposed: poseCompareBlobs[pos],
          current: null,
          plan: legacy ? undefined : record.requests[reqIdx]?.plan,
          ...(legacy ? {} : sheetTrackMetaOf(record.requests[reqIdx])),
        }]
      : []
  ));
  const editable = !legacy && record.checkpoint !== 'design' && record.checkpoint !== 'pose' && record.checkpoint !== 'sheets' && Object.keys(record.picks).length > 0;
  if (!editable) return { record, template: calibratedTemplate, legacy, readOnly: legacy, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, ...(poseTracks ? { poseTracks } : {}), majorViewGroups, ...(multiViewPosePanels ? { multiViewPosePanels } : {}), weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, defaultSlotLabels, alignmentSlots };
  let prepared: PreparedReskin;
  try { prepared = augmentPreparedForViewSheets(preloadedPrepared ?? (await preparedForRecord(record)).prepared); }
  catch (error) {
    // The template was updated since this run: its parts may have moved, so it can be opened and downloaded, not edited.
    if (errorCode(error) !== 'RESKIN_TEMPLATE_CHANGED') throw error;
    return { record, template: calibratedTemplate, legacy, readOnly: true, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, ...(poseTracks ? { poseTracks } : {}), majorViewGroups, ...(multiViewPosePanels ? { multiViewPosePanels } : {}), weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, defaultSlotLabels, alignmentSlots };
  }
  const fresh = new Set(recentlyRepainted(record));
  const singleReshapable = (await weaponTargetOf(template))?.regionName ?? null;
  const rigidWeaponMap = await rigidWeaponUnitsOf(template, doc);
  const isReshapableWeaponRegion = (regionName: string) =>
    regionName === singleReshapable || rigidWeaponMap.has(regionName);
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
  const splitLrBaseRegions = new Set<string>();
  for (const rKey of Object.keys(record.picks)) {
    const parsed = parseVirtualLrRegionName(rKey);
    if (parsed) splitLrBaseRegions.add(parsed.baseRegionName);
  }
  const orderedParts = [...prepared.parts.filter((part) => (
    isRedrawn(part)
    && !companionAllRegionsSet.has(part.regionName)
    && !splitLrBaseRegions.has(part.regionName)
  ))].sort((a, b) => {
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
    const partWidenOverride = record.partWiden?.[part.regionName];
    const hasExplicitWiden = Boolean(partWidenOverride && partWidenOverride.limit > 0 && !prepared.heads.has(part.regionName) && partUses(doc, part.regionName).length > 0);
    const overridden = !currentIsFree && Boolean(record.partWiden && part.regionName in record.partWiden);
    let partWidth = prepared.originals.get(part.regionName)!.width;
    let partHeight = prepared.originals.get(part.regionName)!.height;
    let thumb: Blob;
    if (autoSuppressed) {
      thumb = getEmptyThumb32Blob();
    } else if (hasExplicitWiden && (current === ORIGINAL_VERSION || currentIsFree)) {
      const tplOrig = prepared.templateOriginals.get(part.regionName)!;
      const srcBox = currentFreeBox ?? boxOfImage(tplOrig);
      const freeWidenKey = `${runId}:pthumb-freewiden:${part.regionName}:${current}:${partWidenOverride!.limit}:${Boolean(partWidenOverride!.fill)}:${record.pose ?? ''}:${record.poseClamp === true}:${record.poseFidelityBlend ?? ''}:${activeRibbonStrategy}`;
      const cachedThumb = partThumbBlobCache.get(freeWidenKey);
      if (cachedThumb) {
        thumb = cachedThumb;
        const builtMeta = buildExplicitlyWidenedPartImages({
          origImg: tplOrig,
          sourceImg: tplOrig,
          sourceBox: srcBox,
          limit: partWidenOverride!.limit,
          fill: false,
        });
        partWidth = builtMeta.targetBox.width;
        partHeight = builtMeta.targetBox.height;
      } else {
        let srcImg: RgbaImage;
        if (current === ORIGINAL_VERSION) {
          srcImg = tplOrig;
        } else {
          const raw = await versionImage(runId, current, part.regionName);
          srcImg = currentFreeBox && poseCtx && shouldApplyPoseGuard(record, prepared, current, part.regionName)
            ? applyPoseGuard(record, prepared, current, part.regionName, raw, currentFreeBox, poseCtx, softClampRegions, viewHeadExtras)
            : raw;
        }
        const built = buildExplicitlyWidenedPartImages({
          origImg: tplOrig,
          sourceImg: srcImg,
          sourceBox: srcBox,
          limit: partWidenOverride!.limit,
          fill: Boolean(partWidenOverride!.fill),
        });
        partWidth = built.targetBox.width;
        partHeight = built.targetBox.height;
        thumb = pngBlob(built.finalTex);
        partThumbBlobCache.set(freeWidenKey, thumb);
      }
    } else if (current === ORIGINAL_VERSION) {
      thumb = await originalPng(runId, part.regionName, prepared.templateOriginals.get(part.regionName)!);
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
      const widenThumbKey = `${runId}:pthumb-widen:${part.regionName}:${current}:${outlinesKey(record)}:${Boolean(partWidenOverride?.fill)}`;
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
      regionName: part.regionName, lane: part.lane as 'character' | 'weapon', width: partWidth, height: partHeight,
      suspect: !autoHiddenFlag && current !== ORIGINAL_VERSION && record.requests[current].suspects.includes(part.regionName),
      current, versions, thumb, isNew: fresh.has(part.regionName),
      reshapable: isReshapableWeaponRegion(part.regionName),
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
  const shownPartSet = new Set(parts.map((p) => p.regionName));
  const extraCandidateSet = new Set<string>(Object.keys(record.picks));
  for (const comp of activeCompanions) {
    for (const rName of comp.activeRegions) extraCandidateSet.add(rName);
  }
  const runtimePartByName = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));
  let harmonizePaletteCache: ReturnType<typeof extractDominantOklchPalette> | null | undefined;
  const loadHarmonizePalette = async () => {
    if (harmonizePaletteCache !== undefined) return harmonizePaletteCache;
    const refBlob = await getBlob(blobKey.reference(runId));
    const refImg = refBlob ? await decodeResult(refBlob).catch(() => null) : null;
    const sources = [...(await colourPictures(record)), ...(refImg ? [refImg] : [])];
    harmonizePaletteCache = sources.length ? extractDominantOklchPalette(sources) : null;
    return harmonizePaletteCache;
  };

  for (const extRegion of [...extraCandidateSet].sort()) {
    if (shownPartSet.has(extRegion)) continue;
    const compOwner = companionByRegion.get(extRegion);
    const parsedLr = parseVirtualLrRegionName(extRegion);
    if (prepared.originals.has(extRegion) && !compOwner && !parsedLr) continue;

    const current = record.picks[extRegion] ?? ORIGINAL_VERSION;
    const tplMeta = runtimePartByName.get(parsedLr?.baseRegionName ?? extRegion);
    const canWiden = Boolean(tplMeta && partUses(doc, tplMeta.regionName).length > 0);
    const extWidenOverride = record.partWiden?.[extRegion];
    const hasExtExplicitWiden = Boolean(canWiden && extWidenOverride && extWidenOverride.limit > 0);
    let thumb: Blob | undefined;
    let width = tplMeta?.region.originalWidth ?? 128;
    let height = tplMeta?.region.originalHeight ?? 128;

    if (hasExtExplicitWiden && tplMeta) {
      const origImg = prepared.templateOriginals.get(tplMeta.regionName)
        ?? extractOriginalPart(prepared.pagePma, tplMeta.region);
      const curReq = current !== ORIGINAL_VERSION ? record.requests[current] : undefined;
      const freeBox = curReq?.freeParts?.[extRegion];
      const isUnshiftedSingle = Boolean(
        curReq?.uploaded === true
        && freeBox
        && freeBox.offsetX === 0
        && freeBox.offsetY === 0
        && (freeBox.width !== origImg.width || freeBox.height !== origImg.height),
      );
      const hasPosFree = Boolean(freeBox && !isUnshiftedSingle && curReq?.hidden !== true);
      const sourceBox: PartPlacement = hasPosFree ? freeBox! : boxOfImage(origImg);
      const compPolicy = compOwner ? (runConfig.companionPolicies[compOwner.assetId] ?? '') : '';
      const extWidenKey = `${runId}:pthumb-extwiden:${extRegion}:${current}:${extWidenOverride!.limit}:${Boolean(extWidenOverride!.fill)}:${compPolicy}`;
      const cachedExtThumb = partThumbBlobCache.get(extWidenKey);
      if (cachedExtThumb) {
        thumb = cachedExtThumb;
        const builtMeta = buildExplicitlyWidenedPartImages({
          origImg,
          sourceImg: origImg,
          sourceBox,
          limit: extWidenOverride!.limit,
          fill: false,
        });
        width = builtMeta.targetBox.width;
        height = builtMeta.targetBox.height;
      } else if (curReq?.hidden === true) {
        const builtMeta = buildExplicitlyWidenedPartImages({
          origImg,
          sourceImg: origImg,
          sourceBox,
          limit: extWidenOverride!.limit,
          fill: false,
        });
        width = builtMeta.targetBox.width;
        height = builtMeta.targetBox.height;
        thumb = getEmptyThumb32Blob();
      } else {
        let srcImg: RgbaImage | null = null;
        if (current !== ORIGINAL_VERSION) {
          srcImg = await versionImage(runId, current, extRegion).catch(() => null);
          if (!srcImg && compOwner?.kind === 'phantom_avatar') {
            const uvBlob = await getBlob(phantomUvBlobKey(runId, extRegion));
            if (uvBlob) srcImg = await decodeResult(uvBlob).catch(() => null);
          }
        }
        if (!srcImg) {
          if (current === ORIGINAL_VERSION && compOwner && compPolicy === 'harmonize') {
            const pal = await loadHarmonizePalette();
            srcImg = pal ? harmonizeTextureOklab(origImg, pal) : origImg;
          } else {
            srcImg = origImg;
          }
        }
        const built = buildExplicitlyWidenedPartImages({
          origImg,
          sourceImg: srcImg,
          sourceBox,
          limit: extWidenOverride!.limit,
          fill: Boolean(extWidenOverride!.fill),
        });
        width = built.targetBox.width;
        height = built.targetBox.height;
        thumb = pngBlob(built.finalTex);
        partThumbBlobCache.set(extWidenKey, thumb);
      }
    }

    if (!thumb && current !== ORIGINAL_VERSION) {
      thumb = await getBlob(blobKey.version(runId, current, extRegion));
      if (thumb) {
        const img = await versionImage(runId, current, extRegion).catch(() => null);
        if (img) {
          width = img.width;
          height = img.height;
        }
      }
    }
    if (!thumb && compOwner) {
      if (compOwner.kind === 'phantom_avatar' && current !== ORIGINAL_VERSION) {
        const uvBlob = await getBlob(phantomUvBlobKey(runId, extRegion));
        if (uvBlob) thumb = uvBlob;
      }
      if (!thumb && tplMeta) {
        const origImg = extractOriginalPart(prepared.pagePma, tplMeta.region);
        width = origImg.width;
        height = origImg.height;
        if (current === ORIGINAL_VERSION && runConfig.companionPolicies[compOwner.assetId] === 'harmonize') {
          const pal = await loadHarmonizePalette();
          thumb = pal ? pngBlob(harmonizeTextureOklab(origImg, pal)) : await originalPng(runId, extRegion, origImg);
        } else {
          thumb = await originalPng(runId, extRegion, origImg);
        }
      }
    }
    if (!thumb && parsedLr && tplMeta) {
      const origImg = prepared.templateOriginals.get(parsedLr.baseRegionName)
        ?? extractOriginalPart(prepared.pagePma, tplMeta.region);
      width = origImg.width;
      height = origImg.height;
      thumb = await originalPng(runId, extRegion, origImg);
    }
    if (!thumb) continue;

    const versions = compOwner || tplMeta
      ? versionsOf(record.requests, extRegion)
      : versionsOf(record.requests, extRegion).filter((index) => index !== ORIGINAL_VERSION);
    const isExtDual = !compOwner && !parsedLr && !tplMeta;
    const extExpansion = isExtDual
      ? { canExpand: false, source: 'none' as const, limit: 0, fill: false, reason: 'free' as const }
      : !canWiden
        ? { canExpand: false, source: 'none' as const, limit: 0, fill: false, reason: 'linked' as const }
        : extWidenOverride && extWidenOverride.limit > 0
          ? { canExpand: true, source: 'part' as const, limit: extWidenOverride.limit, fill: Boolean(extWidenOverride.fill) }
          : { canExpand: true, source: 'none' as const, limit: 0, fill: false };
    parts.push({
      regionName: extRegion,
      lane: 'character',
      ...(compOwner ? { trackEntityId: compOwner.assetId, trackKind: compOwner.kind } : {}),
      width,
      height,
      suspect: current !== ORIGINAL_VERSION && (record.requests[current]?.suspects.includes(extRegion) ?? false),
      current,
      versions,
      thumb,
      isNew: fresh.has(extRegion),
      reshapable: false,
      shapedVersions: [],
      freeVersions: versions.filter((index) => index !== ORIGINAL_VERSION && (isExtDual || Boolean(record.requests[index]?.freeParts?.[extRegion]))),
      freeCandidate: isExtDual || canWiden,
      uploadedVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index]?.uploaded === true && record.requests[index]?.hidden !== true && record.requests[index]?.fromExploded !== true),
      explodedPasteVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index]?.fromExploded === true && record.requests[index]?.hidden !== true),
      hiddenVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index]?.hidden === true),
      adjustable: false,
      idleActive: idleActiveRegions.has(parsedLr?.baseRegionName ?? extRegion),
      ...(clothRegionSet.has(parsedLr?.baseRegionName ?? extRegion) || (isExtDual && extRegion !== 'ext_one_piece_skirt') ? { isClothChain: true } : {}),
      expansion: extExpansion,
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
      ...sheetTrackMetaOf(req),
    };
  }));
  const poseAudit = await cachedPoseAudit(record, prepared, template, doc, runtime, poseCtx, activeRibbonStrategy);
  const qaReport = await cachedQaReport(record, template, runtime, activeRibbonStrategy);
  return { record, template: calibratedTemplate, legacy, readOnly: false, page, canBeSharp: templateCanBeSharp(template), sheets, parts, runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, ...(poseTracks ? { poseTracks } : {}), majorViewGroups, ...(multiViewPosePanels ? { multiViewPosePanels } : {}), weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit, qaReport, slotLabels, defaultSlotLabels, alignmentSlots };
}
