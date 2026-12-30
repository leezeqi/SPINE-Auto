import type { StaticTemplate, TemplatePartView, TemplateRigProfile } from '../../template-index/staticTemplateContracts';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { ATLAS_MAX_SIDE } from '../core/atlasWrite.ts';
import { isFreeShapeCandidate, isHead, isJointAnchor } from '../core/bodyParts.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf, presetOf } from '../core/classify.ts';
import { clothChainRegions, detectClothChains, type ClothChainInfo } from '../core/clothChains.ts';
import {
  planCompanionCaptureIsolation,
  planCompanionPartsSheets,
  type CompanionCaptureIsolation,
  type PlannedCompanionSheets,
} from '../core/companionAssembly.ts';
import type {
  PartPlacement,
  ReskinPartMode,
  ReskinPartWiden,
  ReskinRunRecord,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  RgbaImage,
  SheetPlan,
  UserReskinConfig,
  WeaponTarget,
  WidenedPart,
} from '../core/contracts.ts';
import type { Mask } from '../core/distance.ts';
import {
  compilePreExecutionPlan,
  freezePostPoseExecutionPlan,
  summarizeExecutionPlan,
  type FrozenExecutionPlan,
  type PreExecutionPlan,
} from '../core/executionPlan.ts';
import { freePlacement } from '../core/freePart.ts';
import {
  planWeaponGroupRequests,
  resolveWeaponGroups,
  type PlannedWeaponGroupRequests,
  type ResolvedWeaponGroup,
} from '../core/multiWeaponAssembly.ts';
import {
  planAndExtractPhantomAvatar,
  type PhantomAvatarSplitPlanResult,
} from '../core/phantomSplit.ts';
import type { TargetOklchPaletteInput } from '../core/effectHarmonizer.ts';
import {
  expandSharedLrVirtualParts,
  parseVirtualLrRegionName,
  type ExpandedSharedLrLayout,
} from '../core/sharedLrSplit.ts';
import {
  applyTemplateDnaOverrides,
  buildTemplateDna,
  defaultUserReskinConfig,
  type TemplateDnaUserOverrides,
  type TemplateDnaV23,
} from '../core/templateDna.ts';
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
import { poseMaps, slotsOnHead, type PoseFrame } from '../core/poseGeometry.ts';
import { ORIGINAL_VERSION, isLegacyRun, latestSheetGroup } from '../core/revisions.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import {
  applySlotAlignmentPlacements, describeTemplateAlignmentSlots, sanitizeAndEnforceSlotAlignment,
  type SlotAlignmentPlan, type TemplateAlignmentSlotDescriptor,
} from '../core/slotAlignment.ts';
import { buildSlotLabels, type AnatomicalHint } from '../core/slotLabels.ts';
import {
  analyzeTemplateViewGroups,
  attachViewGroupsToRigProfile,
  computeCompositePanelViewports,
  computeProtagonistFocusedViewport,
  MULTI_VIEW_PANEL_H,
  renderViewGroupContactStrip,
  type TemplateViewGroupAnalysis,
} from '../core/viewGroups.ts';
import { evaluateSampledPose } from '../skel/sampleTime.ts';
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
import { cachedPoseFrame, computeCompanionCanonicalViewport, type TrackCaptureOptions } from './capture.ts';
import {
  active, activeCompletedGroup, bytesOf, cachedEvenWiden, clothChainsCache, configuredRibbonMode, decodeResult,
  handTopologyCache, headExtraRegionsCache, isMannequinPoseRequest, isRedrawn, notReady, outlinesKey, poseBlob,
  poseDecomposeCache, poseHeadsCache, preparedCache, protagonistPrimaryPoseBlob, spineFilesOf, templateOf,
  viewPoseBlob, weaponGrippingHandsCache,
} from './state.ts';
import { FACIAL_FEATURE_REGION_RE, GUIDE_SIZE, HEAD_DIRECTION_NOTE_RE } from './types.ts';

const rigProfileCache = new Map<string, TemplateRigProfile>();
const viewGroupsCache = new Map<string, TemplateViewGroupAnalysis>();

/** Lazily computes (and caches per template version) deterministic multi-view groups & cross-view structure families so all 300+ custom templates gain view awareness with 0 upfront cost. */
export function viewGroupsOfDoc(
  template: StaticTemplate,
  doc: SkelDoc,
  originals?: ReadonlyMap<string, RgbaImage | null>,
): TemplateViewGroupAnalysis {
  const key = `${template.templateId}:${template.version}:${originals && originals.size > 0 ? 'px' : 'geo'}`;
  const cached = viewGroupsCache.get(key);
  if (cached) return cached;
  const profile = rigProfileOfDoc(template, doc);
  const dna = templateDnaOfDoc(template, doc);
  const companionRegions = new Set<string>(dna.companions.flatMap((c) => c.regions));
  const analysis = analyzeTemplateViewGroups({
    template,
    doc,
    originals,
    rigProfile: profile,
    companionRegions,
    sampleHz: 10,
  });
  // If the template already has VLM-verified or user-calibrated `viewGroups`, honor their semantic labels/views while preserving protagonist slot indices & families.
  if (profile.viewGroups?.some((g) => g.source === 'vlm-assisted' || g.source === 'user-calibrated')) {
    const calibratedMajor = profile.viewGroups.filter((g) => g.role !== 'local_variant');
    const rToVg: Record<string, string> = { ...analysis.regionToViewGroupId };
    const rToV: Record<string, TemplateViewGroupAnalysis['regionToView'][string]> = { ...analysis.regionToView };
    const rToFam: Record<string, string> = { ...analysis.regionToStructureFamily };
    for (const g of profile.viewGroups) {
      for (const r of g.coveredRegions) {
        rToVg[r] = g.id;
        rToV[r] = g.view;
      }
    }
    for (const [rn, role] of Object.entries(profile.partRoles)) {
      if (role.viewGroupId) rToVg[rn] = role.viewGroupId;
      if (role.view) rToV[rn] = role.view;
      if (role.structureFamily) rToFam[rn] = role.structureFamily;
    }
    const merged: TemplateViewGroupAnalysis = {
      ...analysis,
      viewGroups: profile.viewGroups.map((g) => ({ ...g, coveredRegions: [...g.coveredRegions] })),
      majorViewGroups: calibratedMajor.map((g) => ({ ...g, coveredRegions: [...g.coveredRegions] })),
      regionToViewGroupId: rToVg,
      regionToView: rToV,
      regionToStructureFamily: rToFam,
    };
    if (viewGroupsCache.size >= 32) viewGroupsCache.delete(viewGroupsCache.keys().next().value!);
    viewGroupsCache.set(key, merged);
    return merged;
  }
  if (viewGroupsCache.size >= 32) viewGroupsCache.delete(viewGroupsCache.keys().next().value!);
  viewGroupsCache.set(key, analysis);
  return analysis;
}

/** Resolves a `TemplateRigProfile` guaranteed to carry `viewGroups` and per-part `view` / `viewGroupId` / `structureFamily`. */
export function rigProfileWithViewGroupsOfDoc(
  template: StaticTemplate,
  doc: SkelDoc,
  originals?: ReadonlyMap<string, RgbaImage | null>,
): TemplateRigProfile {
  const base = rigProfileOfDoc(template, doc);
  if (base.viewGroups?.length) return base;
  const analysis = viewGroupsOfDoc(template, doc, originals);
  return attachViewGroupsToRigProfile(base, analysis);
}

/** Resolves (and caches per template version) the calibrated `TemplateRigProfile` for BOTH shipped presets and custom templates. */
export function rigProfileOfDoc(template: StaticTemplate, doc: SkelDoc): TemplateRigProfile {
  if (template.custom?.rigProfile) return template.custom.rigProfile;
  const key = `${template.templateId}:${template.version}`;
  let profile = rigProfileCache.get(key);
  if (!profile) {
    if (rigProfileCache.size >= 32) rigProfileCache.delete(rigProfileCache.keys().next().value!);
    profile = buildTemplateRigProfile({ template, doc });
    rigProfileCache.set(key, profile);
  }
  return profile;
}

/** Returns a lightweight template view carrying `rigProfile` so `detectClothChains` and `buildSlotLabels` share one single source of truth on shipped & custom templates alike. */
export function templateWithRigProfile(template: StaticTemplate, doc: SkelDoc): StaticTemplate {
  if (template.custom?.rigProfile) return template;
  const rigProfile = rigProfileOfDoc(template, doc);
  return {
    ...template,
    custom: {
      ...(template.custom ?? {}),
      rigProfile,
    } as StaticTemplate['custom'],
  };
}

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
  const rigProfile = rigProfileOfDoc(template, doc);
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
  const topo = analyzeHandTopology({ template, doc, rigProfile: rigProfileOfDoc(template, doc) });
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

/** Detects and caches template built-in multi-bone cloth chains per template version + frame viewport & reference pose. */
export function cachedClothChains(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  frame?: Pick<PoseFrame, 'bones' | 'worldToImage' | 'active'>,
  framingKey = 'full-skeleton',
): ClothChainInfo[] {
  const frameSig = frame
    ? `idle:${idleAnimationOf(template)}@${idleReferenceTimeOf(template)}:${frame.worldToImage ? frame.worldToImage.map((v) => Math.round(v * 1e4)).join(',') : framingKey}`
    : 'setup';
  const key = `${template.templateId}:${template.version}:${frameSig}`;
  let chains = clothChainsCache.get(key);
  if (!chains) {
    if (clothChainsCache.size >= 16) clothChainsCache.delete(clothChainsCache.keys().next().value!);
    chains = detectClothChains(templateWithRigProfile(template, doc), doc, frame);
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

/** Resolves template cloth chains, preferring the cached idle `PoseFrame` (with protagonist `visible-slots` framing on multi-entity rigs) when `preferIdleFrame` is true. */
export async function clothChainsOf(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  preferIdleFrame = true,
): Promise<ClothChainInfo[]> {
  if (preferIdleFrame) {
    const framingOpts = protagonistPoseFramingOf(template, doc);
    try {
      const frame = await cachedPoseFrame(template, doc, framingOpts);
      return cachedClothChains(template, doc, frame, framingOpts.framing ?? 'full-skeleton');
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

/** Framing options for the primary protagonist track: isolates protagonist (`visible-slots`) when companion entities exist. */
export function protagonistPoseFramingOf(template: StaticTemplate, doc: SkelDoc): TrackCaptureOptions {
  const dna = templateDnaOfDoc(template, doc);
  return dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist'
    ? { framing: 'visible-slots' }
    : {};
}

/**
 * Pure-CPU extraction & caching of active idle `HEAD` cutouts from the run's approved Pose Image.
 * Used both to pre-anchor the `HEAD` slot on `free`-mode parts sheets and to enforce 1:1 Pose-vs-Head horizontal facing consistency.
 */
/**
 * Resolves the exact `PoseFrame` matching the run's approved primary pose image:
 * - For a Mode A multi-view composite pose (`multiViewPanels.length >= 2`), builds the exact `976×976` square frame
 *   whose viewport matches the sliced front panel 1:1 (`scale = 1.00×`, zero tail-shrink mismatch!).
 * - Otherwise uses the cached idle `PoseFrame`.
 */
export async function primaryPoseFrameForRecord(
  record: ReskinRunRecord,
  template: StaticTemplate,
  doc: SkelDoc,
  origMap: ReadonlyMap<string, RgbaImage>,
): Promise<PoseFrame> {
  const poseReq = record.pose != null ? record.requests[record.pose] : undefined;
  const panels = poseReq?.multiViewPanels;
  if (panels && panels.length >= 2) {
    const vgAnalysis = viewGroupsOfDoc(template, doc, origMap);
    const rigProfile = rigProfileWithViewGroupsOfDoc(template, doc, origMap);
    const primaryPanel = panels.find((p) => p.view === 'front') ?? panels[0];
    const panelGroups = panels
      .map((p) => vgAnalysis.majorViewGroups.find((g) => g.id === p.viewGroupId))
      .filter((g): g is NonNullable<typeof g> => Boolean(g));
    const primaryGroup = panelGroups.find((g) => g.id === primaryPanel.viewGroupId) ?? vgAnalysis.majorViewGroups[0];
    if (primaryGroup) {
      const protagonistSet = new Set<number>(vgAnalysis.protagonistSlotIndices);
      const synced = computeCompositePanelViewports(
        doc,
        panelGroups.length >= 2 ? panelGroups : [primaryGroup],
        protagonistSet,
        rigProfile,
        origMap,
        MULTI_VIEW_PANEL_H,
      );
      const entry = synced.byGroupId.get(primaryGroup.id);
      if (entry) {
        return buildRigPoseFrame(template, doc, origMap, {
          rigProfile,
          canvasSize: MULTI_VIEW_PANEL_H,
          animationName: primaryGroup.animation,
          referenceTime: primaryGroup.timeSeconds,
          samplingMode: 'at_key',
          trackViewport: entry.viewport,
          visibleSlotIndices: entry.focusedSlots,
        }).frame;
      }
    }
  }
  const framingOpts = protagonistPoseFramingOf(template, doc);
  const rigProfile = rigProfileOfDoc(template, doc);
  try {
    return await cachedPoseFrame(template, doc, framingOpts);
  } catch {
    return buildRigPoseFrame(template, doc, origMap, { rigProfile, canvasSize: GUIDE_SIZE, ...framingOpts }).frame;
  }
}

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
        const poseFile = await protagonistPrimaryPoseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const frame = await primaryPoseFrameForRecord(record, template, doc, templateOriginals);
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
  templateViewStripImage?: RgbaImage | null;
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
    const frame: PoseFrame | undefined = await primaryPoseFrameForRecord(record, template, doc, templateOriginals).catch(() => undefined);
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
    let extractedPoseInfo: ReturnType<typeof extractFreePartsFromPose> | null = null;
    const vgAnalysis = viewGroupsOfDoc(template, doc, templateOriginals);
    const enrichedProfile = rigProfileWithViewGroupsOfDoc(template, doc, templateOriginals);
    const calibratedTemplate: StaticTemplate = {
      ...template,
      custom: {
        ...(template.custom ?? {}),
        rigProfile: enrichedProfile,
      } as StaticTemplate['custom'],
    };
    if (frame && record.pose != null) {
      const poseFile = await protagonistPrimaryPoseBlob(record, record.pose);
      if (poseFile) {
        const pose = await decodeResult(poseFile);
        decodedPose = pose;
        const extracted = extractFreePartsFromPose(
          { template: calibratedTemplate, doc, frame, pose, originals: templateOriginals },
          freeParts,
          activeChainMap ? { clothChains: activeChainMap } : undefined,
        );
        extractedPoseInfo = extracted;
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
    if (!hints && frame) hints = anatomicalHintsFromFrame(calibratedTemplate, doc, frame, templateOriginals);
    resolvedLabels = buildSlotLabels(calibratedTemplate, parts, hints, activeChainMap, handTopology, record.customSlotLabels);
    const slotDescriptors = describeTemplateAlignmentSlots({
      template: calibratedTemplate,
      doc,
      rigProfile: enrichedProfile,
      labels: resolvedLabels,
      hasWeaponReference: Boolean(record.hasWeaponReference),
    });

    // Full-footprint pose-presence pruning ONLY for genuinely detachable anatomical extras & floating props
    // (fox tails, wings, animal ears, floating ground talismans/clouds):
    // Measures TRUE overlap against `drawn.bits === 1` across the part's full projected footprint (completely immune
    // to Spine draw-order occlusion!) so occluded sleeves (`z_zuoyixiu2`, `z_youyixiu2`), rear/lower dress layers
    // (`z_zhenghoubai`, `z_zuohoubai`, `z_dang`), and limbs are NEVER mistakenly amputated!
    if (!explicitTargets && frame && extractedPoseInfo?.matched) {
      const maps = poseMaps(doc, frame, templateOriginals);
      const mapsByRegion = new Map<string, typeof maps>();
      for (const m of maps) {
        const list = mapsByRegion.get(m.regionName);
        if (list) list.push(m);
        else mapsByRegion.set(m.regionName, [m]);
      }
      const { drawn, alignment } = extractedPoseInfo;
      const dw = drawn.width, dh = drawn.height;
      const fullPoseHitRate = (regionName: string): number | null => {
        const orig = templateOriginals.get(regionName);
        const uses = mapsByRegion.get(regionName);
        if (!orig || !uses?.length) return null;
        let total = 0, hits = 0;
        const step = Math.max(1, Math.floor(Math.max(orig.width, orig.height) / 80));
        for (let y = 0; y < orig.height; y += step) {
          for (let x = 0; x < orig.width; x += step) {
            if (orig.rgba[(y * orig.width + x) * 4 + 3] < 128) continue;
            total += 1;
            for (const map of uses) {
              const [gx, gy] = map.toGuide(x + 0.5, y + 0.5);
              const [px, py] = alignment.toPose(gx, gy);
              const ix = Math.floor(px), iy = Math.floor(py);
              if (ix >= 0 && iy >= 0 && ix < dw && iy < dh && drawn.bits[iy * dw + ix] === 1) {
                hits += 1;
                break;
              }
            }
          }
        }
        return total > 0 ? hits / total : null;
      };

      // Guard `extracted.absentRegions`: never let visible-only occlusion drop real garments/sleeves whose full
      // footprint actually sits solidly inside the new character's pose silhouette (`fullPoseHitRate >= 0.45`).
      for (const regionName of [...absentRegions]) {
        const desc = slotDescriptors.find((d) => d.regionName === regionName);
        if (!desc) continue;
        if (desc.anatomyRole === 'skirt' || desc.anatomyRole === 'l_sleeve' || desc.anatomyRole === 'r_sleeve') {
          const hit = fullPoseHitRate(regionName);
          if (hit !== null && hit >= 0.45) {
            absentRegions.delete(regionName);
          }
        }
      }

      const DETACHABLE_EXTRA_RE = /(?:weiba|tail|wing|chibang|erduo|errongmao|lingjian|fuzhi|talisman|^z_yun$|_yun$)/iu;
      const tailDescs: TemplateAlignmentSlotDescriptor[] = [];
      let absentOuterTails = 0;
      for (const desc of slotDescriptors) {
        if (!desc.idleActive || !desc.canOmit) continue;
        const isTail = desc.anatomyRole === 'tail' || /(?:weiba|tail)/iu.test(desc.regionName);
        const isWing = desc.anatomyRole === 'wing' || /(?:chibang|wing)/iu.test(desc.regionName);
        const isExtra = isTail || isWing || DETACHABLE_EXTRA_RE.test(desc.regionName);
        if (isTail) tailDescs.push(desc);
        if (!isExtra) continue;
        const hit = fullPoseHitRate(desc.regionName);
        if (hit !== null && hit < 0.22) {
          absentRegions.add(desc.regionName);
          if (isTail) absentOuterTails += 1;
        }
      }
      // Whole-tail-family consistency: when >= 2 outer tails on a multi-tail template (e.g. `570` 6 fox tails) land
      // on empty pose background, also omit buried inner tail root stumps (`z_weiba2`, `z_weiba6`) so hidden stumps
      // never pop out during animations!
      if (tailDescs.length >= 3 && absentOuterTails >= 2) {
        for (const td of tailDescs) {
          if (td.canOmit) absentRegions.add(td.regionName);
        }
      }
    }
    const templateViewStripImage = vgAnalysis.majorViewGroups.length >= 2
      ? renderViewGroupContactStrip({
        doc,
        rigProfile: enrichedProfile,
        viewGroups: vgAnalysis.viewGroups,
        protagonistSlotIndices: vgAnalysis.protagonistSlotIndices,
        originals: templateOriginals,
        cellSize: 280,
      })?.image ?? null
      : null;
    return {
      ok: true,
      doc,
      frame,
      decodedPose,
      templateViewStripImage,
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
      templateViewStripImage: base.templateViewStripImage ?? null,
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
    labels: base.resolvedLabels ?? buildSlotLabels(base.doc ? templateWithRigProfile(template, base.doc) : template, parts, base.hints, base.activeChainMap, base.handTopology, record.customSlotLabels),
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

/**
 * Decomposes any secondary view pose panels (back / side_right / side_left from Mode A composite pose or Mode B
 * per-view poses) onto their exact template keyframe viewports, replacing idle-tinted fallbacks with genuine 1:1
 * pose cutouts for back/side parts.
 */
export async function decomposeSecondaryViewsForRecord(input: {
  record: ReskinRunRecord;
  template: StaticTemplate;
  doc: SkelDoc;
  rigProfile: TemplateRigProfile;
  vgAnalysis: TemplateViewGroupAnalysis;
  templateOriginals: ReadonlyMap<string, RgbaImage>;
  placements: ReadonlyMap<string, PartPlacement>;
  baseDecomposed: Map<string, RgbaImage>;
  clothChains?: ReadonlyMap<string, ClothChainInfo>;
  gripHandRegions?: ReadonlySet<string>;
  absorbedRegions?: ReadonlySet<string>;
}): Promise<Map<string, RgbaImage>> {
  const {
    record, template, doc, rigProfile, vgAnalysis, templateOriginals, placements, baseDecomposed,
    clothChains, gripHandRegions, absorbedRegions,
  } = input;
  if (!record.viewPoses || vgAnalysis.majorViewGroups.length < 2) return baseDecomposed;
  const protagonistSet = new Set<number>(vgAnalysis.protagonistSlotIndices);
  for (const group of vgAnalysis.majorViewGroups) {
    if (group.role === 'primary' || group.view === 'front') continue;
    const viewPoseFile = await viewPoseBlob(record, group.id);
    if (!viewPoseFile) continue;
    const assignedRegions = Object.entries(vgAnalysis.regionToViewGroupId)
      .filter(([, gid]) => gid === group.id)
      .map(([regionName]) => regionName);
    if (assignedRegions.length === 0) continue;
    try {
      const viewPoseImg = await decodeResult(viewPoseFile);
      const sampled = evaluateSampledPose(doc, {
        animation: group.animation,
        sourceTimeSeconds: group.timeSeconds,
        samplingMode: 'at_key',
      });
      const srcReqIdx = record.viewPoses[group.id];
      const srcPanels = srcReqIdx !== undefined ? record.requests[srcReqIdx]?.multiViewPanels : undefined;
      const fromComposite = Boolean(srcPanels && srcPanels.length >= 2 && srcPanels.some((p) => p.viewGroupId === group.id));
      const rasterSize = fromComposite ? MULTI_VIEW_PANEL_H : GUIDE_SIZE;
      let viewport;
      let focusedSlots;
      if (fromComposite) {
        const panelGroups = srcPanels!
          .map((p) => vgAnalysis.majorViewGroups.find((g) => g.id === p.viewGroupId))
          .filter((g): g is NonNullable<typeof g> => Boolean(g));
        const synced = computeCompositePanelViewports(
          doc,
          panelGroups.length >= 2 ? panelGroups : [group],
          protagonistSet,
          rigProfile,
          templateOriginals,
          rasterSize,
        );
        const entry = synced.byGroupId.get(group.id);
        if (entry) {
          viewport = entry.viewport;
          focusedSlots = entry.focusedSlots;
        }
      }
      if (!viewport || !focusedSlots) {
        const res = computeProtagonistFocusedViewport(
          doc,
          sampled.pose,
          protagonistSet,
          rigProfile,
          rasterSize,
          48,
          templateOriginals,
        );
        viewport = res.viewport;
        focusedSlots = res.focusedSlots;
      }
      const { frame: viewFrame } = buildRigPoseFrame(template, doc, templateOriginals, {
        rigProfile,
        canvasSize: rasterSize,
        animationName: group.animation,
        referenceTime: group.timeSeconds,
        samplingMode: 'at_key',
        trackViewport: viewport,
        visibleSlotIndices: focusedSlots,
      });
      const subRes = decomposePoseToTemplateParts({
        template,
        doc,
        frame: viewFrame,
        pose: viewPoseImg,
        templateOriginals,
        placements,
        targetRegions: new Set(assignedRegions),
        clothChains,
        gripHandRegions,
        absorbedRegions,
        slotTrims: record.slotAlignment?.trims,
      });
      if (subRes.matched) {
        for (const rName of assignedRegions) {
          const cut = subRes.decomposedParts.get(rName);
          if (cut) baseDecomposed.set(rName, cut);
        }
      }
    } catch (error) {
      console.warn(`reskin: secondary view decomposition skipped for ${group.id}`, error);
    }
  }
  return baseDecomposed;
}

/** Decomposes the run's approved Pose Image (plus any secondary view poses) into per-slot template parts. */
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
  const trimsSig = (record.slotAlignment?.trims ?? [])
    .map((t) => `${t.regionName}:${[...t.trimEdges].sort().join('')}:${Math.round(t.trimRatio * 100)}`)
    .sort()
    .join(',');
  const viewPosesSig = record.viewPoses
    ? Object.entries(record.viewPoses).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(',')
    : '';
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}:${configuredRibbonMode(record)}:${absorbedSig}:${trimsSig}:${viewPosesSig}:${placeSig}`;
  let cached = poseDecomposeCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await protagonistPrimaryPoseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const origMap = new Map(templateOriginals);
        const frame = await primaryPoseFrameForRecord(record, template, doc, origMap);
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
        const gripHands = weaponGrippingHandRegionsOfDoc(template, doc);
        const res = decomposePoseToTemplateParts({
          template,
          doc,
          frame,
          pose,
          templateOriginals: origMap,
          placements,
          clothChains: activeChainMap,
          gripHandRegions: gripHands,
          absorbedRegions: absorbedSet,
          poseHeads,
          mannequinGuide,
          mannequinBoneTargets,
          rigViewport,
          slotTrims: record.slotAlignment?.trims,
        });
        const merged = res.matched ? new Map(res.decomposedParts) : new Map<string, RgbaImage>();
        const vgAnalysis = viewGroupsOfDoc(template, doc, origMap);
        if (vgAnalysis.majorViewGroups.length >= 2 && record.viewPoses) {
          const rigProfile = rigProfileWithViewGroupsOfDoc(template, doc, origMap);
          await decomposeSecondaryViewsForRecord({
            record,
            template,
            doc,
            rigProfile,
            vgAnalysis,
            templateOriginals: origMap,
            placements,
            baseDecomposed: merged,
            clothChains: activeChainMap,
            gripHandRegions: gripHands,
            absorbedRegions: absorbedSet,
          });
        }
        return merged;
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
  regionViewMeta?: ReadonlyMap<string, { viewGroupId: string; view: TemplatePartView }>;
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
    regionViewMeta: freeCtx?.regionViewMeta,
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

/** Pictures besides the character picture whose colours the new parts may take: the weapon picture, any companion reference pictures, and the approved design sheet and pose image. */
export async function colourPictures(record: ReskinRunRecord): Promise<RgbaImage[]> {
  const pictures: RgbaImage[] = [];
  const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null;
  if (weapon) pictures.push(decodePng(await bytesOf(weapon)));
  for (const assetId of record.companionReferenceAssetIds ?? []) {
    const compRef = await getBlob(blobKey.companionReference(record.runId, assetId));
    if (compRef) pictures.push(decodePng(await bytesOf(compRef)));
  }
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

// ============================================================================
// Stage 2–6 Unified Runner Helpers (DNA v2.3, Two-Stage Plan, LRshare, Multi-Entity)
// ============================================================================

export { parseVirtualLrRegionName, summarizeExecutionPlan };

const templateDnaCache = new Map<string, TemplateDnaV23>();

export const phantomUvBlobKey = (runId: string, regionName: string): string =>
  `${runId}:phantom-uv:${regionName}`;

/** Computes (and caches per template version + overrides) the objective `TemplateDnaV23` profile. */
export function templateDnaOfDoc(template: StaticTemplate, doc: SkelDoc): TemplateDnaV23 {
  const customInfo = template.custom as (StaticTemplate['custom'] & {
    templateDna?: TemplateDnaV23 | null;
    templateDnaOverrides?: TemplateDnaUserOverrides | null;
  }) | undefined;
  const overrides = customInfo?.templateDnaOverrides ?? null;
  const ovSig = overrides ? JSON.stringify(overrides) : '';
  const key = `${template.templateId}:${template.version}:${ovSig}`;
  const cached = templateDnaCache.get(key);
  if (cached) return cached;

  let dna: TemplateDnaV23;
  const presetDna = presetOf(template)?.templateDna;
  if (customInfo?.templateDna) {
    dna = overrides && !customInfo.templateDna.overrides
      ? applyTemplateDnaOverrides(customInfo.templateDna, overrides)
      : customInfo.templateDna;
  } else if (presetDna) {
    dna = overrides && !presetDna.overrides
      ? applyTemplateDnaOverrides(presetDna, overrides)
      : presetDna;
  } else {
    dna = buildTemplateDna(template, doc, {
      rigProfile: rigProfileOfDoc(template, doc),
      overrides,
    });
  }
  if (templateDnaCache.size >= 24) {
    const firstKey = templateDnaCache.keys().next().value;
    if (firstKey !== undefined) templateDnaCache.delete(firstKey);
  }
  templateDnaCache.set(key, dna);
  return dna;
}

export async function templateDnaOf(template: StaticTemplate): Promise<TemplateDnaV23> {
  const files = await spineFilesOf(template);
  return templateDnaOfDoc(template, readSkel(files.skeletonBytes));
}

/** Extracts straight-alpha originals across ALL runtime parts (including `mount` companions and `effect` sequences). */
export function allTemplateOriginalsOf(
  template: StaticTemplate,
  loaded: { pagePma: RgbaImage; originals: ReadonlyMap<string, RgbaImage | null> },
): Map<string, RgbaImage> {
  const out = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    out.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
  }
  return out;
}

/**
 * Resolves `UserReskinConfig` for a `ReskinRunRecord`.
 * - Multi-entity templates (`dna.companions.length > 0`) default each companion to `c.defaultPolicy` (`'redesign'`),
 *   `harmonizeEffects` to `true`, and `sharedLRPolicy` to `'auto_dna'` when `dna.sharedLrPairs.some(p => p.splitByDefault)`.
 * - Legacy single-entity records omitting `userConfig` & `sharedLRPolicy` preserve `'force_symmetric_reuse'`.
 */
export function resolveRunUserConfig(
  record: Pick<
    ReskinRunRecord,
    | 'partMode'
    | 'design'
    | 'pose'
    | 'requests'
    | 'hasWeaponReference'
    | 'autoBudgetCap'
    | 'userConfig'
    | 'weaponPolicy'
    | 'companionPolicies'
    | 'sharedLRPolicy'
    | 'harmonizeEffects'
  >,
  dna?: TemplateDnaV23 | null,
): UserReskinConfig {
  const hasCompanions = Boolean(dna && dna.companions.length > 0);
  const explicitLr: ReskinSharedLrPolicy | undefined = record.sharedLRPolicy ?? record.userConfig?.sharedLRPolicy;
  const explicitCompanions = record.companionPolicies ?? record.userConfig?.companionPolicies;
  const explicitWeapon: ReskinWeaponPolicy | undefined = record.weaponPolicy ?? record.userConfig?.weaponPolicy;
  const explicitHarmonize = record.harmonizeEffects ?? record.userConfig?.harmonizeEffects;
  const withDesign = Boolean(
    record.userConfig?.withDesign
    ?? (record.design != null || record.requests.some((r) => r.kind === 'design' || r.kind === 'pose')),
  );
  const hasWeaponReference = Boolean(record.hasWeaponReference);
  const defaultLr: ReskinSharedLrPolicy =
    dna?.sharedLrPairs.some((p) => p.splitByDefault)
      ? 'auto_dna'
      : 'force_symmetric_reuse';
  return defaultUserReskinConfig(dna, {
    partMode: record.partMode ?? record.userConfig?.partMode ?? 'template',
    withDesign,
    hasWeaponReference,
    weaponPolicy: explicitWeapon ?? (hasWeaponReference ? 'custom_ref' : 'keep_original'),
    ...(explicitCompanions ? { companionPolicies: { ...explicitCompanions } } : {}),
    sharedLRPolicy: explicitLr ?? defaultLr,
    harmonizeEffects: explicitHarmonize ?? (hasCompanions ? true : false),
    autoBudgetCap: record.autoBudgetCap ?? record.userConfig?.autoBudgetCap ?? null,
  });
}

/** Compiles Stage A `PreExecutionPlan` for a `ReskinRunRecord`. */
export async function compileRunPreExecutionPlan(
  record: ReskinRunRecord,
  template: StaticTemplate,
  doc?: SkelDoc,
  backgroundHex?: string,
): Promise<{ dna: TemplateDnaV23; config: UserReskinConfig; prePlan: PreExecutionPlan }> {
  const resolvedDoc = doc ?? readSkel((await spineFilesOf(template)).skeletonBytes);
  const dna = templateDnaOfDoc(template, resolvedDoc);
  const config = resolveRunUserConfig(record, dna);
  const hasOwnDesign = Boolean(record.design != null && record.requests[record.design]?.uploaded);
  const hasOwnPose = Boolean(record.pose != null && record.requests[record.pose]?.uploaded);
  const prePlan = compilePreExecutionPlan({
    template,
    dna,
    config: { ...config, hasOwnDesign, hasOwnPose },
    ...(backgroundHex ? { backgroundHex } : {}),
  });
  return { dna, config, prePlan };
}

/** Freezes Stage B `FrozenExecutionPlan` after Pose / Phantom visibility evaluation. */
export function freezeRunPostPosePlan(
  record: Pick<ReskinRunRecord, 'requests'>,
  prePlan: PreExecutionPlan,
  actualCompletionRegions: readonly string[],
): FrozenExecutionPlan {
  const consumedSoFar = record.requests.filter(
    (req) => !req.uploaded && (req.status === 'received' || req.status === 'sent' || (req.status === 'unknown' && Boolean(req.operationId))),
  ).length;
  return freezePostPoseExecutionPlan(prePlan, actualCompletionRegions, consumedSoFar);
}

/** Resolves all `WeaponGroup`s on `template` via `multiWeaponAssembly.ts` + `TemplateDnaV23`. */
export async function weaponGroupsOf(template: StaticTemplate, doc?: SkelDoc): Promise<ResolvedWeaponGroup[]> {
  const resolvedDoc = doc ?? readSkel((await spineFilesOf(template)).skeletonBytes);
  const dna = templateDnaOfDoc(template, resolvedDoc);
  return resolveWeaponGroups(template, resolvedDoc, dna.weaponGroups);
}

export interface RigidWeaponUnitDescriptor {
  target: WeaponTarget;
  groupId: string;
  relation: ResolvedWeaponGroup['relation'];
  groupUnits: ResolvedWeaponGroup['units'];
  unit: ResolvedWeaponGroup['units'][number];
}

/**
 * Returns every rigid reshapable weapon unit (`strategy === 'rigid_free_reshape'`) across both legacy
 * single-weapon `weaponTargetOf` and multi-weapon `dna.weaponGroups` (`228 庞德`, `206 樊稠`, `201 张宝`, `233 华佗`, `6011 郭嘉`).
 */
export async function rigidWeaponUnitsOf(
  template: StaticTemplate,
  doc?: SkelDoc,
): Promise<Map<string, RigidWeaponUnitDescriptor>> {
  const resolvedDoc = doc ?? readSkel((await spineFilesOf(template)).skeletonBytes);
  const dna = templateDnaOfDoc(template, resolvedDoc);
  const groups = resolveWeaponGroups(template, resolvedDoc, dna.weaponGroups);
  const map = new Map<string, RigidWeaponUnitDescriptor>();
  for (const g of groups) {
    for (const u of g.units) {
      if (u.strategy === 'rigid_free_reshape' && u.uses.length > 0) {
        map.set(u.regionName, {
          target: { regionName: u.regionName, uses: u.uses },
          groupId: g.groupId,
          relation: g.relation,
          groupUnits: g.units,
          unit: u,
        });
      }
    }
  }
  const single = await weaponTargetOf(template);
  if (single && !map.has(single.regionName)) {
    const matchedGroup = groups.find((g) => g.units.some((u) => u.regionName === single.regionName));
    const matchedUnit = matchedGroup?.units.find((u) => u.regionName === single.regionName);
    if (matchedGroup && matchedUnit) {
      map.set(single.regionName, {
        target: single,
        groupId: matchedGroup.groupId,
        relation: matchedGroup.relation,
        groupUnits: matchedGroup.units,
        unit: matchedUnit,
      });
    }
  }
  return map;
}

/**
 * Plans dedicated multi-weapon rigid canvases (e.g. `228 庞德` `00z_7` + `dun`, `206 樊稠` `tieqiu`, `201 张宝` `shanzi + shanzi1`)
 * when the template has multi-part weapon groups not handled by legacy single-part `weaponTargetOf`.
 */
export async function multiWeaponPlansOf(
  template: StaticTemplate,
  doc: SkelDoc,
  dna: TemplateDnaV23,
  config: UserReskinConfig,
  originals: ReadonlyMap<string, RgbaImage>,
  backgroundColor: string,
): Promise<PlannedWeaponGroupRequests | null> {
  const active = (config.weaponPolicy === 'custom_ref' && config.hasWeaponReference)
    || config.weaponPolicy === 'auto_theme';
  if (!active) return null;
  const groups = resolveWeaponGroups(template, doc, dna.weaponGroups);
  if (!groups.some((g) => g.units.some((u) => u.strategy === 'rigid_free_reshape'))) return null;
  return planWeaponGroupRequests({
    groups,
    originals,
    backgroundColor,
    independentMode: 'per-unit',
  });
}

/** Expands shared L/R parts into `${region}__LR_L` and `${region}__LR_R` descriptors when `policy === 'auto_dna'`. */
export function expandedLrLayoutOf<T extends { regionName: string; label?: string }>(
  dna: TemplateDnaV23,
  parts: readonly T[],
  policy: ReskinSharedLrPolicy,
  options?: {
    baseLabels?: ReadonlyMap<string, string>;
    originals?: ReadonlyMap<string, RgbaImage>;
    placements?: ReadonlyMap<string, PartPlacement>;
  },
): ExpandedSharedLrLayout<T> {
  return expandSharedLrVirtualParts(parts, dna.sharedLrPairs, policy, options);
}

/**
 * Plans companion capture isolations & parts sheets / phantom 2D hybrid split for configured `'redesign'` companions.
 * - Uses each companion's own matted transparent RGBA `companion-pose` image from `companionPoseImages` (NEVER the protagonist's `record.pose`!).
 * - When `comp.kind === 'phantom_avatar'` has a matted companion pose image, aligns UV back-projection to the phantom's
 *   exact `CanonicalTrackViewport`; when the pose step was skipped (`!companionPoseImages.has(comp.assetId)`), routes all
 *   active phantom regions to `planCompanionPartsSheets` (`phantomFallbackSheets`) so direct sheet-only runs also redraw the phantom!
 */
export function planCompanionAndPhantomTracks(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  dna: TemplateDnaV23;
  config: UserReskinConfig;
  originals: ReadonlyMap<string, RgbaImage>;
  companionPoseImages: ReadonlyMap<string, RgbaImage>;
  targetPalette?: TargetOklchPaletteInput | null;
  companionPalettes?: ReadonlyMap<string, TargetOklchPaletteInput> | null;
  backgroundColor: string;
  customSlotLabels?: Readonly<Record<string, string>> | null;
}): {
  companionSheets: Array<{ assetId: string; kind: TemplateDnaV23['companions'][number]['kind']; isolation: CompanionCaptureIsolation; planned: PlannedCompanionSheets }>;
  phantomSplits: Array<{ assetId: string; split: PhantomAvatarSplitPlanResult }>;
  actualCompletionRegions: string[];
} {
  const companionSheets: Array<{ assetId: string; kind: TemplateDnaV23['companions'][number]['kind']; isolation: CompanionCaptureIsolation; planned: PlannedCompanionSheets }> = [];
  const phantomSplits: Array<{ assetId: string; split: PhantomAvatarSplitPlanResult }> = [];
  const actualCompletionRegions: string[] = [];

  for (const comp of input.dna.companions) {
    const policy = input.config.companionPolicies[comp.assetId];
    if (policy !== 'redesign' || comp.activeRegions.length === 0) continue;

    const isolation = planCompanionCaptureIsolation({
      template: input.template,
      doc: input.doc,
      targetAsset: comp,
    });

    if (comp.kind === 'phantom_avatar') {
      const phantomPose = input.companionPoseImages.get(comp.assetId);
      if (phantomPose) {
        const { viewport } = computeCompanionCanonicalViewport(
          input.template,
          input.doc,
          comp,
          input.originals,
          { width: phantomPose.width, height: phantomPose.height },
        );
        const split = planAndExtractPhantomAvatar({
          doc: input.doc,
          template: input.template,
          originals: input.originals,
          phantomPoseImage: phantomPose,
          phantomRegions: comp.activeRegions,
          phantomSlots: isolation.visibleSlotIndices,
          phantomRootBone: comp.subtreeRootBone,
          referenceAnimation: isolation.referenceFrame.sampleTime.animation,
          referenceTimeSeconds: isolation.referenceFrame.sampleTime.effectiveTimeSeconds,
          viewport,
          sheetBackgroundHex: input.backgroundColor,
          targetPalette: input.companionPalettes?.get(comp.assetId) ?? input.targetPalette ?? null,
          slotLabels: input.customSlotLabels ?? null,
        });
        phantomSplits.push({ assetId: comp.assetId, split });
        actualCompletionRegions.push(...split.completionRegions);
      } else {
        // Pose step was skipped (`withDesign === false`): route all active phantom regions to direct completion/parts sheets!
        const planned = planCompanionPartsSheets({
          template: input.template,
          doc: input.doc,
          asset: comp,
          backgroundColor: input.backgroundColor,
          partMode: input.config.partMode,
          customLabels: input.customSlotLabels ?? null,
        });
        if (planned.sheets.length > 0) {
          companionSheets.push({ assetId: comp.assetId, kind: comp.kind, isolation, planned });
          for (const sh of planned.sheets) {
            for (const sl of sh.slots) actualCompletionRegions.push(sl.regionName);
          }
        }
      }
    } else {
      const planned = planCompanionPartsSheets({
        template: input.template,
        doc: input.doc,
        asset: comp,
        backgroundColor: input.backgroundColor,
        partMode: input.config.partMode,
      });
      if (planned.sheets.length > 0) {
        companionSheets.push({ assetId: comp.assetId, kind: comp.kind, isolation, planned });
      }
    }
  }

  return {
    companionSheets,
    phantomSplits,
    actualCompletionRegions: [...new Set(actualCompletionRegions)],
  };
}
