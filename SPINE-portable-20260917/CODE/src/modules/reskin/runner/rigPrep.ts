import type { StaticTemplate, TemplateRigProfile } from '../../template-index/staticTemplateContracts';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { ATLAS_MAX_SIDE } from '../core/atlasWrite.ts';
import { isFreeShapeCandidate, isHead, isJointAnchor } from '../core/bodyParts.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf, presetOf } from '../core/classify.ts';
import { clothChainRegions, detectClothChains, type ClothChainInfo } from '../core/clothChains.ts';
import type {
  PartPlacement, ReskinPartMode, ReskinPartWiden, ReskinRunRecord, RgbaImage, SheetPlan, WeaponTarget, WidenedPart,
} from '../core/contracts.ts';
import type { Mask } from '../core/distance.ts';
import { freePlacement } from '../core/freePart.ts';
import {
  analyzeHandTopology,
  gripHandRegionsFromTopology,
  handGripPlacement,
  type HandRegionInfo,
} from '../core/handTopology.ts';
import { anatomicalHintsFromFrame, extractFreePartsFromPose, extractPoseHeadsForRig } from '../core/growth.ts';
import { alignHeadFacingToPose } from '../core/headFit.ts';
import { headPlacement } from '../core/headPicture.ts';
import { buildRigPoseFrame, computeRigViewport, renderRigMannequinGuide, type RigViewport } from '../core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import { prepareReskin, type PreparedReskin } from '../core/pipeline.ts';
import { decomposePoseToTemplateParts } from '../core/poseDecompose.ts';
import { slotsOnHead, type PoseFrame } from '../core/poseGeometry.ts';
import { ORIGINAL_VERSION, isLegacyRun, latestSheetGroup } from '../core/revisions.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import {
  applySlotAlignmentPlacements, describeTemplateAlignmentSlots, sanitizeAndEnforceSlotAlignment,
  type SlotAlignmentPlan, type TemplateAlignmentSlotDescriptor,
} from '../core/slotAlignment.ts';
import { buildSlotLabels, type AnatomicalHint } from '../core/slotLabels.ts';
import { analyzeWeaponTarget, attachmentPath, weaponGrip } from '../core/weaponSkeleton.ts';
import { planWeaponCanvas } from '../core/weaponImage.ts';
import { partUses } from '../core/widenSkeleton.ts';
import { readSkel, refString, type SkelDoc } from '../skel/codec.ts';
import { evaluateAnimationPose } from '../skel/pose.ts';
import { blobKey, getBlob } from '../storage';
import { decodePng, loadTemplateForReskin } from '../templateFiles';
import {
  listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmSlotAlignment,
} from '../vlmClient';
import { cachedPoseFrame } from './capture.ts';
import {
  active, activeCompletedGroup, bytesOf, cachedEvenWiden, clothChainsCache, configuredRibbonMode, decodeResult,
  handTopologyCache, headExtraRegionsCache, isMannequinPoseRequest, isRedrawn, notReady, outlinesKey, poseBlob,
  poseDecomposeCache, poseHeadsCache, preparedCache, spineFilesOf, templateOf, weaponGrippingHandsCache,
} from './state.ts';
import { FACIAL_FEATURE_REGION_RE, GUIDE_SIZE, HEAD_DIRECTION_NOTE_RE } from './types.ts';

/** Builds bone-aligned mannequin guide, viewport, and screen bone targets using `frame.worldToImage`. */
export function buildAlignedMannequinData(
  template: StaticTemplate,
  doc: SkelDoc,
  frame: PoseFrame,
  originals: ReadonlyMap<string, RgbaImage>,
  transparentBackground: boolean,
): {
  rigProfile: TemplateRigProfile;
  viewport: RigViewport;
  mannequinGuide: RgbaImage;
  mannequinBoneTargets: Array<[number, number]>;
} {
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const pixiW2I: [number, number, number, number, number, number] | undefined = frame.worldToImage
    ? [frame.worldToImage[0], 0, 0, Math.abs(frame.worldToImage[3] || frame.worldToImage[0]), frame.worldToImage[4], frame.worldToImage[5]]
    : undefined;
  const viewport = computeRigViewport(template, doc, rigProfile, GUIDE_SIZE, 48, pixiW2I);
  const mannequinGuide = renderRigMannequinGuide(template, doc, {
    rigProfile,
    viewport,
    canvasSize: GUIDE_SIZE,
    transparentBackground,
    ...(transparentBackground ? {} : { backgroundHex: STUDIO_MID_GRAY_HEX }),
    originals,
  }).guide;
  const mannequinBoneTargets = viewport.bones.map((b) => viewport.toImage(b.worldX, b.worldY));
  return { rigProfile, viewport, mannequinGuide, mannequinBoneTargets };
}

/**
 * Universal live-attachment & skeleton-graph analyzer for character hands and weapon grips.
 * Splits hands into `free_hand`, `single_grip`, `dual_grip_back`, and `dual_grip_front` while filtering dead leftover attachments.
 */
export function handTopologyOfDoc(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Map<string, HandRegionInfo> {
  const key = `${template.templateId}:${template.version}`;
  const cached = handTopologyCache.get(key);
  if (cached) return cached;
  const topo = analyzeHandTopology({ template, doc });
  if (handTopologyCache.size >= 32) handTopologyCache.delete(handTopologyCache.keys().next().value!);
  handTopologyCache.set(key, topo);
  return topo;
}

/**
 * Returns character hand regions that grip a handheld weapon (`single_grip`, `dual_grip_back`, `dual_grip_front`),
 * excluding dead leftover attachments that never activate in any animation.
 */
export function weaponGrippingHandRegionsOfDoc(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Set<string> {
  const key = `${template.templateId}:${template.version}`;
  const cached = weaponGrippingHandsCache.get(key);
  if (cached) return cached;
  const gripHands = gripHandRegionsFromTopology(handTopologyOfDoc(template, doc));
  if (weaponGrippingHandsCache.size >= 32) weaponGrippingHandsCache.delete(weaponGrippingHandsCache.keys().next().value!);
  weaponGrippingHandsCache.set(key, gripHands);
  return gripHands;
}

/** Padded boxes for parts that open up their outer silhouette in free-shape mode (including hands with role-specific grip-centered padding; character lane only, skipping linked meshes). */
export async function freePartsForTemplate(template: StaticTemplate): Promise<Map<string, PartPlacement>> {
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const handTopo = handTopologyOfDoc(template, doc);
  const map = new Map<string, PartPlacement>();
  for (const part of classifyParts(template)) {
    if (part.lane !== 'character') continue;
    if (!isFreeShapeCandidate(template, part.regionName)) continue;
    if (!partUses(doc, part.regionName).length) continue;
    const orig = { width: part.region.originalWidth, height: part.region.originalHeight };
    const handInfo = handTopo.get(part.regionName);
    map.set(
      part.regionName,
      handInfo ? handGripPlacement(orig, handInfo.role) : freePlacement(orig),
    );
  }
  return map;
}

/** Reconstructs saved adaptive free-mode placement boxes from the active sheet wave's requests. */
export function savedFreePartsOf(record: ReskinRunRecord): Map<string, PartPlacement> | undefined {
  const group = record.checkpoint === 'sheets' ? latestSheetGroup(record.requests) : activeCompletedGroup(record);
  const map = new Map<string, PartPlacement>();
  for (const request of record.requests) {
    if (request.kind !== 'sheet' || request.group !== group || !request.freeParts) continue;
    for (const [regionName, placement] of Object.entries(request.freeParts)) map.set(regionName, placement);
  }
  return map.size ? map : undefined;
}

/** Detects and caches template built-in multi-bone cloth chains per template version + frame mode (`idle` or `setup`). */
export function cachedClothChains(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  frame?: Pick<PoseFrame, 'bones' | 'worldToImage' | 'active'>,
): ClothChainInfo[] {
  const key = `${template.templateId}:${template.version}:${frame ? 'idle' : 'setup'}`;
  let chains = clothChainsCache.get(key);
  if (!chains) {
    if (clothChainsCache.size >= 16) clothChainsCache.delete(clothChainsCache.keys().next().value!);
    chains = detectClothChains(template, doc, frame);
    clothChainsCache.set(key, chains);
  }
  return chains;
}

/**
 * Pure-CPU detection of redundant template head-subtree hair/beard/crown/feather/ornament child slots (`slotsOnHead`)
 * already drawn as part of the free-shape `HEAD` assembly (`daiji`/`tou`/`lian`/`00bu_0`).
 */
export function headExtraRegionsOfDoc(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Set<string> {
  const key = `${template.templateId}:${template.version}`;
  const cached = headExtraRegionsCache.get(key);
  if (cached) return cached;
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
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
  const activeRegionBySlot = new Map<number, string>();
  for (const group of doc.skins[0]?.slots ?? []) {
    const wanted = activeBySlot.get(group.slot);
    if (!wanted) continue;
    for (const entry of group.entries) {
      if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
      const rName = attachmentPath(doc, entry.key, entry.attachment);
      const keyStr = refString(doc, entry.attachment.name) ?? refString(doc, entry.key);
      if (rName && (keyStr === wanted || rName === wanted) && lanes.get(rName) === 'character') {
        activeRegionBySlot.set(group.slot, rName);
        break;
      }
    }
  }
  const onHead = slotsOnHead(doc, activeRegionBySlot, (regionName) => isHead(template, regionName));
  const slotsByRegion = new Map<string, number[]>();
  for (const [slotIdx, regionName] of activeRegionBySlot) {
    const list = slotsByRegion.get(regionName);
    if (list) list.push(slotIdx);
    else slotsByRegion.set(regionName, [slotIdx]);
  }
  const extras = new Set<string>();
  for (const [regionName, slotIndices] of slotsByRegion) {
    if (isHead(template, regionName) || FACIAL_FEATURE_REGION_RE.test(regionName)) continue;
    if (slotIndices.length > 0 && slotIndices.every((slotIdx) => onHead.has(slotIdx))) {
      extras.add(regionName);
    }
  }
  if (headExtraRegionsCache.size >= 32) headExtraRegionsCache.delete(headExtraRegionsCache.keys().next().value!);
  headExtraRegionsCache.set(key, extras);
  return extras;
}

export async function headExtraRegionsForRecord(record: ReskinRunRecord, knownTemplate?: StaticTemplate | null): Promise<Set<string>> {
  if ((record.partMode ?? 'template') !== 'free') return new Set();
  const tpl = knownTemplate ?? await templateOf(record);
  const doc = readSkel((await spineFilesOf(tpl)).skeletonBytes);
  return headExtraRegionsOfDoc(tpl, doc);
}

/** Resolves template cloth chains, preferring the cached idle `PoseFrame` when `preferIdleFrame` is true. */
export async function clothChainsOf(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  preferIdleFrame = true,
): Promise<ClothChainInfo[]> {
  const idleKey = `${template.templateId}:${template.version}:idle`;
  const cachedIdle = clothChainsCache.get(idleKey);
  if (cachedIdle) return cachedIdle;
  if (preferIdleFrame) {
    try {
      const frame = await cachedPoseFrame(template, doc);
      return cachedClothChains(template, doc, frame);
    } catch {
      // Fall back to setup pose detection when WebGL frame capture is unavailable.
    }
  }
  return cachedClothChains(template, doc);
}

export type FreeModeContext = {
  poseParts: Map<string, RgbaImage>;
  poseHeads: Map<string, RgbaImage>;
  decomposedPoseParts: Map<string, RgbaImage>;
  placements: Map<string, PartPlacement>;
  occludedMasks: Map<string, Mask>;
  absentMasks: Map<string, Mask>;
  absentRegions: Set<string>;
  labels: Map<string, string>;
  /** Non-empty when Route A template cloth-chain routing was active for this free-mode sheet/repaint layout. */
  clothChainRegions: Set<string>;
  /** Resolved VLM / local / user-edited slot alignment plan for this wave. */
  slotAlignment: SlotAlignmentPlan | null;
  /** Deterministic hand topology (free hands & single/dual-layer gripping hands). */
  handTopology?: Map<string, HandRegionInfo>;
  gripHandRegions: Set<string>;
};

/**
 * Pure-CPU extraction & caching of active idle `HEAD` cutouts from the run's approved Pose Image.
 * Used both to pre-anchor the `HEAD` slot on `free`-mode parts sheets and to enforce 1:1 Pose-vs-Head horizontal facing consistency.
 */
export async function poseHeadsOfRecord(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
): Promise<Map<string, RgbaImage>> {
  if (record.pose == null) return new Map();
  const poseReq = record.requests[record.pose];
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}`;
  let cached = poseHeadsCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
        let frame: PoseFrame;
        try {
          frame = await cachedPoseFrame(template, doc);
        } catch {
          frame = buildRigPoseFrame(template, doc, templateOriginals, { rigProfile, canvasSize: GUIDE_SIZE }).frame;
        }
        if (isMannequinPoseRequest(record, record.pose)) {
          const { mannequinGuide } = buildAlignedMannequinData(
            template,
            doc,
            frame,
            templateOriginals,
            false,
          );
          return extractPoseHeadsForRig({ template, doc, frame, pose, originals: templateOriginals, mannequinGuide });
        }
        return extractPoseHeadsForRig({ template, doc, frame, pose, originals: templateOriginals });
      } catch (error) {
        console.warn('reskin: pose-head extraction skipped', error);
        return new Map<string, RgbaImage>();
      }
    })();
    poseHeadsCache.set(key, cached);
    cached.catch(() => poseHeadsCache.delete(key));
  }
  return cached;
}

/** Ensures any model-generated active idle head matches the approved Pose Image's left/right facing direction 1:1. */
export async function orientHeadToPoseIfApplicable(
  record: ReskinRunRecord,
  template: StaticTemplate,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  headImage: RgbaImage,
): Promise<RgbaImage> {
  if (record.pose == null || requestIndex === ORIGINAL_VERSION) return headImage;
  if (!prepared.heads.has(regionName)) return headImage;
  const request = record.requests[requestIndex];
  if (!request || !request.heads || request.uploaded || request.hidden || request.fromExploded) return headImage;
  if (request.note && HEAD_DIRECTION_NOTE_RE.test(request.note)) return headImage;
  const poseHeads = await poseHeadsOfRecord(record, template, prepared.templateOriginals);
  const poseHead = poseHeads.get(regionName);
  if (!poseHead) return headImage;
  return alignHeadFacingToPose(headImage, poseHead).image;
}

export type PreparedFreeModeBase = {
  ok: boolean;
  doc?: ReturnType<typeof readSkel>;
  frame?: PoseFrame;
  decodedPose: RgbaImage | null;
  hints?: Map<string, AnatomicalHint>;
  poseParts: Map<string, RgbaImage>;
  poseHeads: Map<string, RgbaImage>;
  placements: Map<string, PartPlacement>;
  occludedMasks: Map<string, Mask>;
  absentMasks: Map<string, Mask>;
  absentRegions: Set<string>;
  activeChainMap?: Map<string, ClothChainInfo>;
  activeClothRegions: Set<string>;
  resolvedLabels?: Map<string, string>;
  slotDescriptors: TemplateAlignmentSlotDescriptor[];
  handTopology?: Map<string, HandRegionInfo>;
  gripHandRegions: Set<string>;
  currentPoseIdx: number | null;
  hasFreshPlanForPose: boolean;
};

export async function prepareFreeModeBase(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
  parts: Array<{ regionName: string; lane: string }>,
  freeParts: ReadonlyMap<string, PartPlacement>,
  explicitTargets: ReadonlySet<string> | null,
): Promise<PreparedFreeModeBase> {
  let hints: Map<string, AnatomicalHint> | undefined;
  const poseParts = new Map<string, RgbaImage>();
  let poseHeads = new Map<string, RgbaImage>();
  const placements = new Map<string, PartPlacement>(freeParts);
  const occludedMasks = new Map<string, Mask>();
  const absentMasks = new Map<string, Mask>();
  const absentRegions = new Set<string>();
  let activeChainMap: Map<string, ClothChainInfo> | undefined;
  let activeClothRegions = new Set<string>();
  let resolvedLabels: Map<string, string> | undefined;
  let handTopology: Map<string, HandRegionInfo> | undefined;
  let gripHandRegions = new Set<string>();
  const currentPoseIdx = record.pose ?? null;
  const hasFreshPlanForPose = Boolean(
    record.slotAlignment
    && record.slotAlignment.poseIndex === currentPoseIdx,
  );
  try {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    handTopology = handTopologyOfDoc(template, doc);
    gripHandRegions = gripHandRegionsFromTopology(handTopology);
    if (record.pose != null) {
      poseHeads = await poseHeadsOfRecord(record, template, templateOriginals);
    }
    let frame: PoseFrame | undefined;
    try {
      frame = await cachedPoseFrame(template, doc);
    } catch {
      frame = buildRigPoseFrame(template, doc, templateOriginals, { canvasSize: GUIDE_SIZE }).frame;
    }
    const chains = cachedClothChains(template, doc, frame);
    const allChainMap = new Map(chains.map((chain) => [chain.regionName, chain]));
    if (chains.length > 0 && configuredRibbonMode(record) !== 'off') {
      activeChainMap = allChainMap;
      activeClothRegions = clothChainRegions(chains);
    }
    for (const extraRegion of headExtraRegionsOfDoc(template, doc)) {
      if (!explicitTargets?.has(extraRegion)) absentRegions.add(extraRegion);
    }
    // Start every free-shape candidate with generous anti-clipping padding (grip-centered symmetry for gripping hands; larger for cloth chains).
    for (const regionName of freeParts.keys()) {
      const orig = templateOriginals.get(regionName);
      if (!orig) continue;
      const handInfo = handTopology.get(regionName);
      if (handInfo) {
        placements.set(regionName, handGripPlacement(orig, handInfo.role));
      } else if (isJointAnchor(template, regionName)) {
        const long = Math.max(orig.width, orig.height);
        const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
        const room = Math.min(maxSymRoom, Math.max(10, Math.ceil(0.22 * long)));
        placements.set(regionName, {
          width: orig.width + 2 * room,
          height: orig.height + 2 * room,
          offsetX: -room,
          offsetY: -room,
        });
      } else {
        const long = Math.max(orig.width, orig.height);
        const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
        const share = allChainMap.has(regionName) ? 0.40 : 0.25;
        const minPx = allChainMap.has(regionName) ? 16 : 12;
        const room = Math.min(maxSymRoom, Math.max(minPx, Math.ceil(share * long)));
        placements.set(regionName, {
          width: orig.width + 2 * room,
          height: orig.height + 2 * room,
          offsetX: -room,
          offsetY: -room,
        });
      }
    }

    let decodedPose: RgbaImage | null = null;
    if (frame && record.pose != null) {
      const poseFile = await poseBlob(record, record.pose);
      if (poseFile) {
        const pose = await decodeResult(poseFile);
        decodedPose = pose;
        const extracted = extractFreePartsFromPose(
          { template, doc, frame, pose, originals: templateOriginals },
          freeParts,
          activeChainMap ? { clothChains: activeChainMap } : undefined,
        );
        hints = extracted.hints;
        if (extracted.matched) {
          if (!explicitTargets) {
            for (const absent of extracted.absentRegions) {
              if ((extracted.coverage.get(absent) ?? 0) < 0.08) absentRegions.add(absent);
            }
          }
          // Only ever expand boxes outward when the approved pose image shows wider sleeves/bows/skirts/hair;
          // NEVER let an empty-handed pose image asymmetrically pull/decenter a weapon-gripping hand's box!
          for (const [regionName, grownBox] of extracted.placements) {
            if (gripHandRegions.has(regionName)) continue;
            const baseBox = placements.get(regionName);
            const orig = templateOriginals.get(regionName);
            if (!baseBox || !orig) continue;
            const left = Math.min(baseBox.offsetX, grownBox.offsetX);
            const top = Math.min(baseBox.offsetY, grownBox.offsetY);
            const right = Math.max(baseBox.offsetX + baseBox.width, grownBox.offsetX + grownBox.width);
            const bottom = Math.max(baseBox.offsetY + baseBox.height, grownBox.offsetY + grownBox.height);
            placements.set(regionName, {
              offsetX: left,
              offsetY: top,
              width: right - left,
              height: bottom - top,
            });
          }
        }
      }
    }
    if (!hints && frame) hints = anatomicalHintsFromFrame(template, doc, frame, templateOriginals);
    resolvedLabels = buildSlotLabels(template, parts, hints, activeChainMap, handTopology);
    const slotDescriptors = describeTemplateAlignmentSlots({
      template,
      doc,
      labels: resolvedLabels,
      hasWeaponReference: Boolean(record.hasWeaponReference),
    });
    return {
      ok: true,
      doc,
      frame,
      decodedPose,
      hints,
      poseParts,
      poseHeads,
      placements,
      occludedMasks,
      absentMasks,
      absentRegions,
      activeChainMap,
      activeClothRegions,
      resolvedLabels,
      slotDescriptors,
      handTopology,
      gripHandRegions,
      currentPoseIdx,
      hasFreshPlanForPose,
    };
  } catch (error) {
    console.warn('reskin: free-mode pose analysis skipped, falling back to base padded slots', error);
    return {
      ok: false,
      decodedPose: null,
      hints,
      poseParts,
      poseHeads,
      placements,
      occludedMasks,
      absentMasks,
      absentRegions,
      activeChainMap,
      activeClothRegions,
      resolvedLabels,
      slotDescriptors: [],
      handTopology,
      gripHandRegions,
      currentPoseIdx,
      hasFreshPlanForPose,
    };
  }
}

export async function requestFreeModeVlmAlignment(
  record: ReskinRunRecord,
  base: PreparedFreeModeBase,
  preloadedChoices?: Awaited<ReturnType<typeof listVlmModelChoices>>,
): Promise<SlotAlignmentPlan | null> {
  if (!base.ok || !base.decodedPose) return null;
  try {
    const choices = preloadedChoices ?? await listVlmModelChoices();
    if (choices.length === 0) return null;
    const preferred = record.vlmModelId || readPreferredVlmModelId();
    const chosen = (preferred && choices.find((c) => c.id === preferred || c.remoteModelId === preferred))
      || choices.find((c) => c.activeForTools)
      || choices[0];
    const designFile = record.design != null ? await getBlob(blobKey.result(record.runId, record.design)) : null;
    const designImage = designFile ? await decodeResult(designFile).catch(() => null) : null;
    const vlmRes = await requestVlmSlotAlignment({
      modelId: chosen.id,
      targetPoseImage: base.decodedPose,
      designImage,
      templateGuideImage: base.frame?.guide ?? null,
      slots: base.slotDescriptors,
      userPrompt: record.userPrompt,
      hasWeaponReference: Boolean(record.hasWeaponReference),
      poseIndex: base.currentPoseIdx,
      baselineOmitted: base.absentRegions,
      userRegionOverrides: record.slotAlignment?.userRegionOverrides,
    });
    return vlmRes.ok ? vlmRes.plan : null;
  } catch {
    return null;
  }
}

export function finalizeFreeModeContext(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
  parts: Array<{ regionName: string; lane: string }>,
  base: PreparedFreeModeBase,
  vlmPlan: SlotAlignmentPlan | null,
  explicitTargets: ReadonlySet<string> | null,
): FreeModeContext {
  let decomposedPoseParts = new Map<string, RgbaImage>();
  let placements = new Map<string, PartPlacement>(base.placements);
  let absentRegions = new Set<string>(base.absentRegions);
  let resolvedAlignment: SlotAlignmentPlan | null = vlmPlan ?? record.slotAlignment ?? null;
  if (base.ok && base.doc) {
    try {
      const { doc, frame, decodedPose, slotDescriptors, currentPoseIdx, hasFreshPlanForPose } = base;
      if (!resolvedAlignment || resolvedAlignment.poseIndex !== currentPoseIdx) {
        resolvedAlignment = sanitizeAndEnforceSlotAlignment(
          hasFreshPlanForPose ? record.slotAlignment : (record.slotAlignment?.userRegionOverrides ? { userRegionOverrides: record.slotAlignment.userRegionOverrides } : null),
          slotDescriptors,
          {
            poseIndex: currentPoseIdx,
            defaultSource: hasFreshPlanForPose && record.slotAlignment ? record.slotAlignment.source : 'local-fallback',
            baselineOmitted: absentRegions,
          },
        );
      } else {
        resolvedAlignment = sanitizeAndEnforceSlotAlignment(
          resolvedAlignment,
          slotDescriptors,
          {
            poseIndex: currentPoseIdx,
            defaultSource: resolvedAlignment.source,
            modelLabel: resolvedAlignment.modelLabel,
            baselineOmitted: resolvedAlignment.source === 'user-edited' ? undefined : absentRegions,
          },
        );
      }

      if (!explicitTargets && resolvedAlignment) {
        absentRegions = new Set(resolvedAlignment.omittedRegions);
      }
      if (resolvedAlignment) {
        const expanded = applySlotAlignmentPlacements(placements, templateOriginals, resolvedAlignment);
        placements = new Map(expanded);
      }

      if (frame && decodedPose) {
        const allSlotPlacements = new Map<string, PartPlacement>();
        for (const [regionName, orig] of templateOriginals) {
          if (isHead(template, regionName)) allSlotPlacements.set(regionName, headPlacement(orig));
          else if (placements.has(regionName)) allSlotPlacements.set(regionName, placements.get(regionName)!);
          else allSlotPlacements.set(regionName, { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 });
        }
        let mannequinGuide: RgbaImage | undefined;
        let mannequinBoneTargets: Array<[number, number]> | undefined;
        let rigViewport: RigViewport | undefined;
        if (isMannequinPoseRequest(record, record.pose)) {
          const mData = buildAlignedMannequinData(
            template,
            doc,
            frame,
            templateOriginals,
            false,
          );
          mannequinGuide = mData.mannequinGuide;
          mannequinBoneTargets = mData.mannequinBoneTargets;
          rigViewport = mData.viewport;
        }
        const absorbedSet = resolvedAlignment?.absorptions.length
          ? new Set(resolvedAlignment.absorptions.map((a) => a.hostRegion))
          : undefined;
        const decomposed = decomposePoseToTemplateParts({
          template,
          doc,
          frame,
          pose: decodedPose,
          templateOriginals,
          placements: allSlotPlacements,
          clothChains: base.activeChainMap,
          gripHandRegions: weaponGrippingHandRegionsOfDoc(template, doc),
          absorbedRegions: absorbedSet,
          poseHeads: base.poseHeads,
          mannequinGuide,
          mannequinBoneTargets,
          rigViewport,
          slotTrims: resolvedAlignment?.trims,
        });
        if (decomposed.matched) decomposedPoseParts = decomposed.decomposedParts;
      }
    } catch (error) {
      console.warn('reskin: free-mode alignment finalization skipped, falling back to base padded slots', error);
    }
  }
  return {
    poseParts: base.poseParts,
    poseHeads: base.poseHeads,
    decomposedPoseParts,
    placements,
    occludedMasks: base.occludedMasks,
    absentMasks: base.absentMasks,
    absentRegions,
    labels: base.resolvedLabels ?? buildSlotLabels(template, parts, base.hints, base.activeChainMap, base.handTopology),
    clothChainRegions: base.activeClothRegions,
    slotAlignment: resolvedAlignment,
    handTopology: base.handTopology,
    gripHandRegions: base.gripHandRegions,
  };
}

/**
 * Computes generous anti-clipping padded placements and anatomical slot labels for 1:1 original-slot free-shape sheets.
 * Never pre-stamps chopped pose cutouts onto slots (`poseParts` stays empty) and never mass-hides original template parts (`absentRegions` stays empty),
 * ensuring every template part is generated as a 100% complete, unclipped standalone piece matching the 1:1 original rig topology.
 */
export async function freeModeContext(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
  parts: Array<{ regionName: string; lane: string }>,
  freeParts: ReadonlyMap<string, PartPlacement>,
  _options?: { targetRegions?: readonly string[]; skipAutoVlmAlignment?: boolean },
): Promise<FreeModeContext> {
  const explicitTargets = _options?.targetRegions ? new Set(_options.targetRegions) : null;
  const base = await prepareFreeModeBase(record, template, templateOriginals, parts, freeParts, explicitTargets);
  let vlmPlan: SlotAlignmentPlan | null = null;
  if (
    !_options?.skipAutoVlmAlignment
    && base.ok
    && !explicitTargets
    && base.decodedPose
    && !base.hasFreshPlanForPose
    && !record.fake
    && typeof fetch === 'function'
    && readVlmAutoReviewEnabled()
  ) {
    vlmPlan = await requestFreeModeVlmAlignment(record, base);
  }
  return finalizeFreeModeContext(record, template, templateOriginals, parts, base, vlmPlan, explicitTargets);
}

/** Decomposes the run's approved Pose Image into per-slot template parts (cached per run + pose + placement signature). */
export async function decomposePoseForRecord(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: ReadonlyMap<string, RgbaImage>,
  placements: ReadonlyMap<string, PartPlacement>,
): Promise<Map<string, RgbaImage>> {
  if (record.pose == null) return new Map();
  const poseReq = record.requests[record.pose];
  const placeSig = [...placements.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, p]) => `${k}:${p.width}x${p.height}@${p.offsetX},${p.offsetY}`)
    .join(';');
  const absorbedSig = (record.slotAlignment?.absorptions ?? []).map((a) => a.hostRegion).sort().join(',');
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}:${configuredRibbonMode(record)}:${absorbedSig}:${placeSig}`;
  let cached = poseDecomposeCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const origMap = new Map(templateOriginals);
        let frame: PoseFrame;
        try {
          frame = await cachedPoseFrame(template, doc);
        } catch {
          frame = buildRigPoseFrame(template, doc, origMap, { canvasSize: GUIDE_SIZE }).frame;
        }
        const chains = cachedClothChains(template, doc, frame);
        const activeChainMap = chains.length > 0 && configuredRibbonMode(record) !== 'off'
          ? new Map(chains.map((c) => [c.regionName, c]))
          : undefined;
        const poseHeads = await poseHeadsOfRecord(record, template, origMap);
        let mannequinGuide: RgbaImage | undefined;
        let mannequinBoneTargets: Array<[number, number]> | undefined;
        let rigViewport: RigViewport | undefined;
        if (isMannequinPoseRequest(record, record.pose)) {
          const mData = buildAlignedMannequinData(
            template,
            doc,
            frame,
            origMap,
            false,
          );
          mannequinGuide = mData.mannequinGuide;
          mannequinBoneTargets = mData.mannequinBoneTargets;
          rigViewport = mData.viewport;
        }
        const absorbedSet = record.slotAlignment?.absorptions.length
          ? new Set(record.slotAlignment.absorptions.map((a) => a.hostRegion))
          : undefined;
        const res = decomposePoseToTemplateParts({
          template,
          doc,
          frame,
          pose,
          templateOriginals: origMap,
          placements,
          clothChains: activeChainMap,
          gripHandRegions: weaponGrippingHandRegionsOfDoc(template, doc),
          absorbedRegions: absorbedSet,
          poseHeads,
          mannequinGuide,
          mannequinBoneTargets,
          rigViewport,
          slotTrims: record.slotAlignment?.trims,
        });
        return res.matched ? res.decomposedParts : new Map<string, RgbaImage>();
      } catch (error) {
        console.warn('reskin: pose decomposition skipped', error);
        return new Map<string, RgbaImage>();
      }
    })();
    poseDecomposeCache.set(key, cached);
    cached.catch(() => poseDecomposeCache.delete(key));
  }
  return cached;
}

export type Outlines = { widened: Map<string, WidenedPart>; pictures: Map<string, RgbaImage> };
export type PrepareFreeCtx = {
  freeParts?: ReadonlyMap<string, PartPlacement>;
  placements?: ReadonlyMap<string, PartPlacement>;
  poseParts?: ReadonlyMap<string, RgbaImage>;
  poseHeads?: ReadonlyMap<string, RgbaImage>;
  occludedMasks?: ReadonlyMap<string, Mask>;
  absentMasks?: ReadonlyMap<string, Mask>;
  skipRegions?: ReadonlySet<string>;
  labels?: ReadonlyMap<string, string>;
};

export async function prepareRun(template: StaticTemplate, reference: Blob, outlines: Outlines | null, avoid: RgbaImage[] = [], heads = true, partWiden?: Record<string, ReskinPartWiden>, partMode: ReskinPartMode = 'template', freeCtx?: PrepareFreeCtx): Promise<PreparedReskin> {
  const loaded = await loadTemplateForReskin(template);
  const freeParts = partMode === 'free' ? await freePartsForTemplate(template) : new Map<string, PartPlacement>();
  if (partMode === 'free') {
    const adaptive = freeCtx?.placements ?? freeCtx?.freeParts;
    if (adaptive) for (const [regionName, placement] of adaptive) if (freeParts.has(regionName)) freeParts.set(regionName, placement);
  }
  let effective = outlines;
  if (partWiden && Object.keys(partWiden).length) {
    const widened = new Map(outlines?.widened ?? []), pictures = new Map(outlines?.pictures ?? []);
    const partRegions = new Map(template.runtimeSets[0].parts.map((part) => [part.regionName, part.region]));
    for (const [regionName, entry] of Object.entries(partWiden)) {
      if ((heads && isHead(template, regionName)) || freeParts.has(regionName)) continue;
      if (entry.limit <= 0) { widened.delete(regionName); pictures.delete(regionName); continue; }
      const region = partRegions.get(regionName);
      if (!region) continue;
      const original = loaded.originals.get(regionName) ?? extractOriginalPart(loaded.pagePma, region);
      const grown = cachedEvenWiden(template, regionName, original, entry.limit);
      pictures.delete(regionName);
      if (grown) widened.set(regionName, grown); else widened.delete(regionName);
    }
    effective = { widened, pictures };
  }
  if (freeCtx?.poseHeads?.size) {
    const pictures = new Map(effective?.pictures ?? []);
    for (const [regionName, headPic] of freeCtx.poseHeads) pictures.set(regionName, headPic);
    effective = { widened: new Map(effective?.widened ?? []), pictures };
  }
  const refDecoded = decodePng(await bytesOf(reference));
  return prepareReskin({
    template, pagePma: loaded.pagePma, originals: loaded.originals, reference: refDecoded,
    avoid, heads, partMode, freeParts, poseParts: freeCtx?.poseParts, occludedMasks: freeCtx?.occludedMasks,
    absentMasks: freeCtx?.absentMasks, skipRegions: freeCtx?.skipRegions, labels: freeCtx?.labels,
    ...(effective ?? {}),
  });
}

/** What the pose image changes about the parts sheets: the parts shown and cut wider than the template has them (none when 衣服跟着变宽 is off), and the heads as it shows them. */
export async function outlinesOf(record: ReskinRunRecord): Promise<Outlines> {
  const parts = new Map<string, WidenedPart>(), pictures = new Map<string, RgbaImage>();
  const pictureOf = async (regionName: string) => { const blob = await getBlob(blobKey.picture(record.runId, regionName)); return blob ? decodePng(await bytesOf(blob)) : undefined; };
  for (const regionName of record.widen?.heads ?? []) { const picture = await pictureOf(regionName); if (picture) pictures.set(regionName, picture); }
  if (record.widen?.enabled) for (const [regionName, placement] of Object.entries(record.widen.parts)) {
    const blob = await getBlob(blobKey.widened(record.runId, regionName));
    if (!blob) throw new Error(`RESKIN_VERSION_MISSING:${regionName}`);
    parts.set(regionName, { image: decodePng(await bytesOf(blob)), placement, picture: await pictureOf(regionName) });
  }
  return { widened: parts, pictures };
}

/** Pictures besides the character picture whose colours the new parts may take: the weapon picture and the approved design sheet and pose image. */
export async function colourPictures(record: ReskinRunRecord): Promise<RgbaImage[]> {
  const pictures: RgbaImage[] = [];
  const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null;
  if (weapon) pictures.push(decodePng(await bytesOf(weapon)));
  const design = record.design != null ? await getBlob(blobKey.result(record.runId, record.design)) : null;
  if (design) pictures.push(await decodeResult(design));
  const pose = record.pose != null ? await poseBlob(record, record.pose) : null;
  if (pose) pictures.push(await decodeResult(pose));
  return pictures;
}

/** The weapon that can take a new shape (the preset says whether; the skeleton itself is checked again), or null. */
export async function weaponTargetOf(template: StaticTemplate): Promise<WeaponTarget | null> {
  if (!presetOf(template)?.weapon.ok) return null;
  const result = analyzeWeaponTarget(template, (await spineFilesOf(template)).skeletonBytes);
  return result.ok ? result.target : null;
}

/** The weapon request's canvas: room for a longer weapon around where the template holds it. */
export async function weaponCanvasOf(template: StaticTemplate, target: WeaponTarget, original: RgbaImage, background: string): Promise<SheetPlan> {
  const grip = weaponGrip(readSkel((await spineFilesOf(template)).skeletonBytes), target, original);
  return planWeaponCanvas(target.regionName, original, background, grip);
}

/** Template page, originals and sheet plans of a run, loaded once per tab and choice of outlines. */
export function preparedOf(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<PreparedReskin> {
  const runId = record.runId, key = outlinesKey(record);
  let cached = preparedCache.get(runId);
  if (cached?.key !== key) {
    const isFree = (record.partMode ?? 'template') === 'free';
    const savedFree = isFree ? savedFreePartsOf(record) : undefined;
    cached = {
      key,
      prepared: (async () => {
        const outlines = await outlinesOf(record);
        let poseHeads: Map<string, RgbaImage> | undefined;
        if (isFree && record.pose != null) {
          const loaded = await loadTemplateForReskin(template);
          const templateOriginals = new Map<string, RgbaImage>();
          for (const part of classifyParts(template).filter(isRedrawn)) {
            templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
          }
          poseHeads = await poseHeadsOfRecord(record, template, templateOriginals);
        }
        const freeCtx: PrepareFreeCtx | undefined = (savedFree || poseHeads?.size)
          ? { ...(savedFree ? { freeParts: savedFree } : {}), ...(poseHeads?.size ? { poseHeads } : {}) }
          : undefined;
        const prep = await prepareRun(template, reference, outlines, [], !isLegacyRun(record), record.partWiden, record.partMode ?? 'template', freeCtx);
        if (isFree) {
          for (const headRegion of prep.heads.keys()) prep.placeholders.add(headRegion);
        }
        return prep;
      })(),
    };
    preparedCache.set(runId, cached);
    cached.prepared.catch(() => preparedCache.delete(runId));
  }
  return cached!.prepared;
}

export async function preparedForRecord(record: ReskinRunRecord): Promise<{ template: StaticTemplate; reference: Blob; prepared: PreparedReskin }> {
  const template = await templateOf(record);
  const reference = await getBlob(blobKey.reference(record.runId));
  if (!reference) throw new Error('RESKIN_TEMPLATE_CHANGED');
  return { template, reference, prepared: await preparedOf(record, template, reference) };
}

export async function editablePrepared(record: ReskinRunRecord): Promise<PreparedReskin> {
  if (active.has(record.runId) || record.status !== 'waiting' || (record.checkpoint !== 'generated' && record.checkpoint !== 'preview')) throw notReady();
  return (await preparedForRecord(record)).prepared;
}
