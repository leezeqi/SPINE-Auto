import * as PIXI from 'pixi.js';
import { captureSpineFrame, captureSpineFrameWithSnapshot } from '../../frame-capture/browserCapture';
import type { FrameLocalBounds } from '../../frame-capture/contracts';
import type { StaticTemplate, TemplateRigProfile, TemplateViewGroup } from '../../template-index/staticTemplateContracts';
import { loadTemplateRuntime } from '../../template-index/staticTemplateRepository';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { idleAnimationOf, idleReferenceTimeOf } from '../core/classify.ts';
import {
  planCompanionCaptureIsolation,
  type CompanionAssetInput,
  type CompanionCaptureIsolation,
} from '../core/companionAssembly.ts';
import type { RgbaImage } from '../core/contracts.ts';
import { cloneImage, parseHexColor } from '../core/image.ts';
import {
  buildRigPoseFrame,
  computeRigViewport,
  overlayFacelessPoseDummyHead,
  POSE_GUIDE_PAPER_HEX,
  poseGuideHeadHiddenSlots,
  protagonistHiddenSlots,
  renderRigMannequinGuide,
} from '../core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import { renderPhantomReferencePose } from '../core/phantomSplit.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import {
  buildTrackCaptureSpec,
  computeVisibleSlotsViewport,
  evaluatePoseFrameVisibility,
  viewportFromPixiCapture,
  type CanonicalTrackViewport,
  type FramingMode,
} from '../core/trackViewport.ts';
import {
  composeMultiViewPoseGuide,
  computeCompositePanelViewport,
  computeCompositePanelViewports,
  computeProtagonistFocusedViewport,
  MULTI_VIEW_PANEL_H,
  type MultiViewPanelRect,
} from '../core/viewGroups.ts';
import { attachmentPath, weaponSlots } from '../core/weaponSkeleton.ts';
import { webglComputeMutex } from '../scheduler';
import { readSkel, refString, type SkelDoc } from '../skel/codec.ts';
import { getPoseAttachmentDeform, resolveLinkedMeshParent } from '../skel/evaluator.ts';
import { meshWorldPoints } from '../skel/pose.ts';
import { evaluateSampledPose, type AnimationSamplingMode } from '../skel/sampleTime.ts';
import { blobKey, getBlob } from '../storage';
import { decodePng, loadTemplateForReskin } from '../templateFiles';
import {
  bytesOf, freeMannequinGuideBlobKey, mannequinGuideBlobKey, multiViewPoseGuideBlobKey, persistBlob, pngBlob,
  poseAiGuideBlobKey, poseFrameCache, spineFilesOf, viewPoseGuideBlobKey,
} from './state.ts';
import { GUIDE_SIZE } from './types.ts';

export interface TrackCaptureOptions {
  hiddenSlotIndices?: readonly number[];
  framing?: FramingMode;
  trackViewport?: CanonicalTrackViewport;
  fixedLocalBounds?: FrameLocalBounds;
  animationName?: string;
  timeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
  canvasSize?: number;
  padding?: number;
}

/** The template's calibrated reference frame (`idleReferenceTimeOf`, defaulting to 0s) on a square picture. */
export function guideSpec(template: StaticTemplate, options: TrackCaptureOptions = {}) {
  return buildTrackCaptureSpec(template, options, GUIDE_SIZE);
}

let sharedOffscreenRenderer: PIXI.Renderer | null = null;
export function getSharedOffscreenRenderer(width: number, height: number): PIXI.Renderer {
  if (sharedOffscreenRenderer) {
    const lost = typeof sharedOffscreenRenderer.gl?.isContextLost === 'function' && sharedOffscreenRenderer.gl.isContextLost();
    if (lost) {
      try { sharedOffscreenRenderer.destroy(); } catch { /* ignore */ }
      sharedOffscreenRenderer = null;
    }
  }
  if (!sharedOffscreenRenderer) {
    sharedOffscreenRenderer = new PIXI.Renderer({ width, height, backgroundAlpha: 0, preserveDrawingBuffer: true, antialias: true });
  } else if (sharedOffscreenRenderer.width !== width || sharedOffscreenRenderer.height !== height) {
    sharedOffscreenRenderer.resize(width, height);
  }
  return sharedOffscreenRenderer;
}

/** The template in its reference pose, so the model can see how the pieces assemble; supports `hiddenSlotIndices`, `'visible-slots'`, and frozen `'fixed-viewport'`. */
export async function captureGuide(
  template: StaticTemplate,
  hiddenSlotIndices: number[] = [],
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const mergedHidden = [...new Set<number>([...hiddenSlotIndices, ...(options.hiddenSlotIndices ?? [])])].sort((a, b) => a - b);
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const spec = guideSpec(template, options);
    const renderer = getSharedOffscreenRenderer(spec.canvas.width, spec.canvas.height);
    try {
      // The snapshot variant requires full-skeleton with zero hidden slots; otherwise use captureSpineFrame directly.
      const useSnapshot = mergedHidden.length === 0 && spec.framing === 'full-skeleton' && !spec.fixedLocalBounds;
      const color = useSnapshot
        ? (await captureSpineFrameWithSnapshot(loaded, renderer, { ...spec, hiddenSlotIndices: [] })).capture.color
        : (await captureSpineFrame(loaded, renderer, { ...spec, hiddenSlotIndices: mergedHidden })).color;
      return new Blob([color.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    } finally { loaded.dispose(); }
  });
}

/**
 * Captures the reference `PoseFrame` (`guide`, `slotAt`, `bones`, `worldToImage`, plus Spine Y-up `trackViewport`),
 * supporting `'full-skeleton'`, `'visible-slots'`, and pre-frozen `'fixed-viewport'` (`trackViewport` / `fixedLocalBounds`).
 */
export async function capturePoseFrame(
  template: StaticTemplate,
  hiddenSlotIndices: number[],
  options: TrackCaptureOptions = {},
): Promise<PoseFrame & { trackViewport: CanonicalTrackViewport }> {
  const mergedHidden = [...new Set<number>([...hiddenSlotIndices, ...(options.hiddenSlotIndices ?? [])])].sort((a, b) => a - b);
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const spec = guideSpec(template, options);
    const renderer = getSharedOffscreenRenderer(spec.canvas.width, spec.canvas.height);
    try {
      const frame = await captureSpineFrame(loaded, renderer, { ...spec, hiddenSlotIndices: mergedHidden, includeSlotIdMap: true });
      const canvasW = spec.canvas.width;
      const canvasH = spec.canvas.height;
      const ids = decodePng(frame.slotId!.bytes), slotAt = new Uint16Array(canvasW * canvasH);
      for (let at = 0; at < slotAt.length; at += 1) if (ids.rgba[at * 4 + 3]) slotAt[at] = ids.rgba[at * 4] + ids.rgba[at * 4 + 1] * 256;
      const { x, y, width, height, scale } = frame.localBounds;
      const trackViewport = viewportFromPixiCapture(frame.localBounds, spec.canvas);
      return {
        guide: decodePng(frame.color.bytes),
        slotAt,
        animation: frame.spec.animationName,
        bones: frame.bones,
        active: frame.drawOrder.flatMap((entry) => (entry.visible && entry.attachmentName ? [{ slot: entry.slotIndex, attachment: entry.attachmentName }] : [])),
        worldToImage: [scale, 0, 0, scale, canvasW / 2 - (x + width / 2) * scale, canvasH / 2 - (y + height / 2) * scale],
        trackViewport,
      };
    } finally { loaded.dispose(); }
  });
}

/** Captures (and caches per template version, framing & reference pose) the weaponless PoseFrame shared across pose-aware steps. */
export function cachedPoseFrame(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  options: TrackCaptureOptions = {},
): Promise<PoseFrame & { trackViewport?: CanonicalTrackViewport }> {
  const baseHidden = options.framing === 'visible-slots' && !options.hiddenSlotIndices
    ? protagonistHiddenSlots(template, doc)
    : weaponSlots(template, doc);
  const hidden = [...new Set<number>([...baseHidden, ...(options.hiddenSlotIndices ?? [])])].sort((a, b) => a - b);
  const anim = options.animationName ?? idleAnimationOf(template);
  const refT = options.timeSeconds ?? idleReferenceTimeOf(template);
  const sampKey = options.samplingMode ?? 'default';
  const sizeW = options.trackViewport?.canvasWidth ?? options.canvasSize ?? GUIDE_SIZE;
  const sizeH = options.trackViewport?.canvasHeight ?? options.canvasSize ?? GUIDE_SIZE;
  const padKey = options.trackViewport?.padding ?? options.padding ?? 48;
  const framingKey = options.trackViewport
    ? `fixed:${options.trackViewport.worldToImage.join(',')}`
    : options.fixedLocalBounds
      ? `bounds:${options.fixedLocalBounds.x},${options.fixedLocalBounds.y},${options.fixedLocalBounds.width},${options.fixedLocalBounds.height},${options.fixedLocalBounds.scale ?? ''}`
      : (options.framing ?? 'full-skeleton');
  const key = `${template.templateId}:${template.version}:${anim}:${refT}:${sampKey}:${sizeW}x${sizeH}:p${padKey}:${framingKey}:${hidden.join(',')}`;
  let cached = poseFrameCache.get(key) as Promise<PoseFrame & { trackViewport?: CanonicalTrackViewport }> | undefined;
  if (!cached) {
    if (poseFrameCache.size >= 16) poseFrameCache.delete(poseFrameCache.keys().next().value!);
    cached = capturePoseFrame(template, hidden, options);
    poseFrameCache.set(key, cached);
    cached.catch(() => poseFrameCache.delete(key));
  }
  return cached;
}

/** Pure-CPU textured template pose fallback when WebGL offscreen capture is unavailable (e.g. headless Node tests). */
export async function cpuTemplateGuideOf(
  template: StaticTemplate,
  hideWeapon: boolean,
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const [loaded, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const baseHidden = options.framing === 'visible-slots' && !options.hiddenSlotIndices
    ? protagonistHiddenSlots(template, doc, rigProfile)
    : hideWeapon
      ? weaponSlots(template, doc)
      : [];
  const hiddenSlotIndices = new Set<number>([...baseHidden, ...(options.hiddenSlotIndices ?? [])]);
  const { frame } = buildRigPoseFrame(template, doc, templateOriginals, {
    rigProfile,
    canvasSize: options.canvasSize ?? GUIDE_SIZE,
    padding: options.padding,
    framing: options.framing,
    trackViewport: options.trackViewport,
    hiddenSlotIndices,
    animationName: options.animationName,
    referenceTime: options.timeSeconds,
  });
  return pngBlob(frame.guide);
}

export async function guideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  let guide = await getBlob(blobKey.guide(runId));
  if (!guide) {
    try {
      guide = await captureGuide(template);
    } catch (error) {
      if (typeof document === 'undefined') guide = await cpuTemplateGuideOf(template, false);
      else throw error;
    }
    await persistBlob(blobKey.guide(runId), guide);
  }
  return guide;
}

/** The guide with the template weapon hidden, for weapon requests and UI pose comparison. */
export async function guideNoWeaponOf(runId: string, template: StaticTemplate): Promise<Blob> {
  let guide = await getBlob(blobKey.guideNoWeapon(runId));
  if (!guide) {
    try {
      guide = await captureGuide(template, weaponSlots(template, readSkel((await spineFilesOf(template)).skeletonBytes)));
    } catch (error) {
      if (typeof document === 'undefined') guide = await cpuTemplateGuideOf(template, true);
      else throw error;
    }
    await persistBlob(blobKey.guideNoWeapon(runId), guide);
  }
  return guide;
}

/**
 * Captures the weaponless template body pose with 100% of the template character's head/face/eyes/hair/horns/mask
 * slots hidden and replaced by a cool-stone Faceless 3D Loomis Mannequin Head (3/4 facial cross-lines + nose wedge)
 * so multimodal models lock exact head tilt & facing direction while never copying the template character's face.
 */
export async function captureFacelessPoseGuide(
  template: StaticTemplate,
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loadedTpl.originals.get(part.regionName) ?? extractOriginalPart(loadedTpl.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const baseHidden = options.framing === 'visible-slots' && !options.hiddenSlotIndices
    ? protagonistHiddenSlots(template, doc, rigProfile)
    : weaponSlots(template, doc);
  const preHeadHidden = [...new Set<number>([...baseHidden, ...(options.hiddenSlotIndices ?? [])])].sort((a, b) => a - b);
  const frozenOptions: TrackCaptureOptions = options.framing === 'visible-slots' && !options.trackViewport
    ? {
        ...options,
        framing: 'fixed-viewport',
        trackViewport: computeRigViewport(
          template,
          doc,
          rigProfile,
          options.canvasSize ?? GUIDE_SIZE,
          options.padding ?? 48,
          undefined,
          {
            framing: 'visible-slots',
            hiddenSlotIndices: preHeadHidden,
            originals: templateOriginals,
            animationName: options.animationName,
            referenceTime: options.timeSeconds,
          },
        ).trackViewport,
      }
    : options;
  const hiddenSlots = [...new Set<number>([
    ...preHeadHidden,
    ...(rigProfile.archetype === 'quadruped_creature' ? [] : poseGuideHeadHiddenSlots(template, doc, rigProfile)),
  ])].sort((a, b) => a - b);

  try {
    const spec = guideSpec(template, frozenOptions);
    const captured = await webglComputeMutex.run(async () => {
      const runtime = template.runtimeSets[0];
      const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
      const renderer = getSharedOffscreenRenderer(spec.canvas.width, spec.canvas.height);
      try {
        return await captureSpineFrame(loaded, renderer, {
          ...spec,
          hiddenSlotIndices: hiddenSlots,
        });
      } finally {
        loaded.dispose();
      }
    });
    const headlessImg = decodePng(captured.color.bytes);
    const { x, y, width, height, scale } = captured.localBounds;
    const pixiWorldToImage: [number, number, number, number, number, number] = [
      scale,
      0,
      0,
      scale,
      spec.canvas.width / 2 - (x + width / 2) * scale,
      spec.canvas.height / 2 - (y + height / 2) * scale,
    ];
    return pngBlob(
      overlayFacelessPoseDummyHead(headlessImg, {
        template,
        doc,
        originals: templateOriginals,
        rigProfile,
        pixiWorldToImage,
        backgroundHex: POSE_GUIDE_PAPER_HEX,
      }),
    );
  } catch (error) {
    if (typeof document !== 'undefined') throw error;
    const { frame, viewport } = buildRigPoseFrame(template, doc, templateOriginals, {
      rigProfile,
      canvasSize: frozenOptions.canvasSize ?? GUIDE_SIZE,
      padding: frozenOptions.padding,
      framing: frozenOptions.framing,
      trackViewport: frozenOptions.trackViewport,
      hiddenSlotIndices: new Set<number>(hiddenSlots),
      animationName: frozenOptions.animationName,
      referenceTime: frozenOptions.timeSeconds,
    });
    const pixiWorldToImage: [number, number, number, number, number, number] = [
      viewport.scale,
      0,
      0,
      viewport.scale,
      viewport.worldToImage[4],
      viewport.worldToImage[5],
    ];
    return pngBlob(
      overlayFacelessPoseDummyHead(frame.guide, {
        template,
        doc,
        originals: templateOriginals,
        rigProfile,
        pixiWorldToImage,
        backgroundHex: POSE_GUIDE_PAPER_HEX,
      }),
    );
  }
}

export async function poseAiGuideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  const key = poseAiGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    guide = await captureFacelessPoseGuide(template);
    await persistBlob(key, guide);
  }
  return guide;
}

/**
 * Scheme A (`partMode === 'free'`): renders the costume-free Anatomical Rig Mannequin Guide on a transparent canvas
 * aligned 1:1 to `captureSpineFrame`'s `pixiWorldToImage` viewport (with calibrated Q-chibi head scale & tilt),
 * eliminating 100% of old template costume, hip armor, and claw-hand bleed while keeping downstream `poseDecompose` 1:1!
 */
export async function captureAlignedRigMannequinGuide(
  template: StaticTemplate,
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loadedTpl.originals.get(part.regionName) ?? extractOriginalPart(loadedTpl.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  if (rigProfile.archetype === 'quadruped_creature') {
    return captureFacelessPoseGuide(template, options);
  }
  const canvasSize = options.trackViewport?.canvasWidth ?? options.canvasSize ?? GUIDE_SIZE;
  const padding = options.trackViewport?.padding ?? options.padding ?? 48;
  let pixiWorldToImage: [number, number, number, number, number, number] | undefined;
  if (!options.trackViewport) {
    try {
      const frame = await cachedPoseFrame(template, doc, options);
      if (frame.worldToImage) {
        pixiWorldToImage = [
          frame.worldToImage[0],
          0,
          0,
          Math.abs(frame.worldToImage[3] || frame.worldToImage[0]),
          frame.worldToImage[4],
          frame.worldToImage[5],
        ];
      }
    } catch (error) {
      if (typeof document !== 'undefined') throw error;
    }
  }
  const viewport = computeRigViewport(template, doc, rigProfile, canvasSize, padding, pixiWorldToImage, {
    framing: options.framing,
    hiddenSlotIndices: options.hiddenSlotIndices,
    trackViewport: options.trackViewport,
    originals: templateOriginals,
    animationName: options.animationName,
    referenceTime: options.timeSeconds,
  });
  const { guide } = renderRigMannequinGuide(template, doc, {
    rigProfile,
    viewport,
    canvasSize,
    transparentBackground: false,
    backgroundHex: STUDIO_MID_GRAY_HEX,
    originals: templateOriginals,
  });
  return pngBlob(guide);
}

export async function freeMannequinGuideOf(
  runId: string,
  template: StaticTemplate,
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const hasCustomViewport = Boolean(
    options.framing
    || options.trackViewport
    || (options.hiddenSlotIndices && options.hiddenSlotIndices.length > 0),
  );
  if (hasCustomViewport) {
    return captureAlignedRigMannequinGuide(template, options);
  }
  const key = freeMannequinGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    guide = await captureAlignedRigMannequinGuide(template);
    await persistBlob(key, guide);
  }
  return guide;
}

/** Costume-free Anatomical Rig Mannequin Guide, rendered purely on CPU without old costume pollution. */
export async function mannequinGuideOf(
  runId: string,
  template: StaticTemplate,
  backgroundHex?: string,
  options: TrackCaptureOptions = {},
): Promise<Blob> {
  const hasCustomViewport = Boolean(
    options.framing
    || options.trackViewport
    || (options.hiddenSlotIndices && options.hiddenSlotIndices.length > 0),
  );
  const key = mannequinGuideBlobKey(runId);
  const existing = !hasCustomViewport ? await getBlob(key) : null;
  if (existing && !backgroundHex) return existing;
  const files = await spineFilesOf(template);
  const doc = readSkel(files.skeletonBytes);
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const { guide } = renderRigMannequinGuide(template, doc, {
    rigProfile,
    canvasSize: options.canvasSize ?? GUIDE_SIZE,
    padding: options.padding,
    framing: options.framing,
    trackViewport: options.trackViewport,
    hiddenSlotIndices: options.hiddenSlotIndices,
    backgroundHex: backgroundHex ?? STUDIO_MID_GRAY_HEX,
  });
  const blob = pngBlob(guide);
  if (!hasCustomViewport) await persistBlob(key, blob);
  return blob;
}

// ============================================================================
// Multi-Entity Isolated Protagonist & Companion / Phantom Track Guides (v2.3)
// ============================================================================

export const protagonistGuideBlobKey = (runId: string) => `${runId}:guide-protagonist:v1`;
export const protagonistPoseAiGuideBlobKey = (runId: string) => `${runId}:pose-ai-guide-protagonist:v1`;
export const companionGuideBlobKey = (runId: string, assetId: string) => `${runId}:guide-companion:v1:${assetId}`;
export const companionPoseAiGuideBlobKey = (runId: string, assetId: string) => `${runId}:pose-ai-guide-companion:v2:${assetId}`;

function buildAllTemplateOriginals(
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
 * Captures ONLY the protagonist (hiding weapons, effects, shadows, AND all separate companion/phantom subtrees
 * such as `502` phantom or `211 祝融` mount/falcons) using `framing: 'visible-slots'` so Step 2's left comparison
 * image matches the right protagonist pose 1:1.
 */
export async function protagonistTemplateGuideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  const key = protagonistGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const hidden = protagonistHiddenSlots(template, doc);
    try {
      guide = await captureGuide(template, hidden, { framing: 'visible-slots', hiddenSlotIndices: hidden });
    } catch (error) {
      if (typeof document === 'undefined') {
        guide = await cpuTemplateGuideOf(template, true, { framing: 'visible-slots', hiddenSlotIndices: hidden });
      } else {
        throw error;
      }
    }
    await persistBlob(key, guide);
  }
  return guide;
}

/** Protagonist-isolated faceless plaster pose guide (`framing: 'visible-slots'`) for multi-entity templates. */
export async function protagonistPoseAiGuideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  const key = protagonistPoseAiGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const hidden = protagonistHiddenSlots(template, doc);
    guide = await captureFacelessPoseGuide(template, { framing: 'visible-slots', hiddenSlotIndices: hidden });
    await persistBlob(key, guide);
  }
  return guide;
}

/**
 * Computes the frozen `CanonicalTrackViewport` and `CompanionCaptureIsolation` for a companion asset at its
 * optimal `referenceFrame.sampleTime` (`framing: 'visible-slots'`, hiding protagonist, weapons, effects, other
 * companions, AND secondary clone instances such as `211 祝融`'s 2nd falcon `142:niao2zx2`).
 * Shared identically by `companionTemplateGuideOf`, `companionAiPoseGuideOf`, and `planAndExtractPhantomAvatar`!
 */
export function computeCompanionCanonicalViewport(
  template: StaticTemplate,
  doc: SkelDoc,
  comp: CompanionAssetInput,
  originals?: ReadonlyMap<string, RgbaImage>,
  canvasSize: number | { width: number; height: number } = GUIDE_SIZE,
): {
  isolation: CompanionCaptureIsolation;
  viewport: CanonicalTrackViewport;
  pose: ReturnType<typeof evaluateSampledPose>['pose'];
} {
  const isolation = planCompanionCaptureIsolation({ template, doc, targetAsset: comp });
  const st = isolation.referenceFrame.sampleTime;
  const { pose } = evaluateSampledPose(doc, {
    animation: st.animation,
    sourceTimeSeconds: st.sourceTimeSeconds,
    samplingMode: st.samplingMode,
  });
  const canvasWidth = typeof canvasSize === 'number' ? canvasSize : canvasSize.width;
  const canvasHeight = typeof canvasSize === 'number' ? canvasSize : canvasSize.height;
  const scaledPadding = Math.round(48 * (Math.min(canvasWidth, canvasHeight) / GUIDE_SIZE));
  const viewport = computeVisibleSlotsViewport(
    doc,
    pose,
    isolation.visibleSlotIndices,
    { width: canvasWidth, height: canvasHeight, padding: scaledPadding },
    scaledPadding,
    originals,
  );
  return { isolation, viewport, pose };
}

/**
 * Isolated unobstructed template comparison image for one companion asset (`phantom_avatar`, `mount`, `pet_bird`, etc.),
 * evaluated at `comp.activation.referenceFrame.sampleTime` (e.g. `skill_charge2` for `主角召唤` warhorse, `idle` for `502`
 * phantom & `211 祝融`) with strictly ONE primary representative instance visible.
 */
export async function companionTemplateGuideOf(
  runId: string,
  template: StaticTemplate,
  comp: CompanionAssetInput,
): Promise<Blob> {
  const key = companionGuideBlobKey(runId, comp.assetId);
  let guide = await getBlob(key);
  if (!guide) {
    const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
    const doc = readSkel(files.skeletonBytes);
    const allOriginals = buildAllTemplateOriginals(template, loadedTpl);
    const { isolation, viewport } = computeCompanionCanonicalViewport(template, doc, comp, allOriginals, GUIDE_SIZE);
    const st = isolation.referenceFrame.sampleTime;
    try {
      guide = await captureGuide(template, isolation.hiddenSlotIndices, {
        framing: 'fixed-viewport',
        trackViewport: viewport,
        hiddenSlotIndices: isolation.hiddenSlotIndices,
        animationName: st.animation,
        timeSeconds: st.effectiveTimeSeconds,
        samplingMode: st.applyAnimation ? 'continuous' : 'setup_pose',
        canvasSize: GUIDE_SIZE,
      });
    } catch (error) {
      if (typeof document === 'undefined') {
        const rendered = renderPhantomReferencePose(doc, allOriginals, {
          phantomSlots: isolation.visibleSlotIndices,
          animation: st.applyAnimation ? st.animation : '',
          timeSeconds: st.effectiveTimeSeconds,
          canvasWidth: GUIDE_SIZE,
          canvasHeight: GUIDE_SIZE,
          viewport,
        });
        guide = pngBlob(rendered.image);
      } else {
        throw error;
      }
    }
    await persistBlob(key, guide);
  }
  return guide;
}

const PHANTOM_HEAD_FACE_TOKEN_RE = /(?:^|[_/\d-])(?:kl_tou|tou|head|skull|lian|face|mian|yan|eye|zui|mouth|mei|brow)(?:$|[_/\d-])/iu;
const PHANTOM_EARRING_OR_FACIAL_TOKEN_RE =
  /(?:^|[_/\d-])(?:erhuan|erzhui|ershi|earring|yan|eye|zui|mouth|mei|brow|bizi|nose|huzi|beard|mianju|mask)(?:$|[_/\d-])/iu;
const PHANTOM_NON_HEAD_STRIP_RE =
  /(?:^|[_/-])(?:kl_fa\d*|fa\d+|moshe\d*|houfa|z_houfa|yidai\d*|piaodai\d*|pifeng\d*|zuoyixiu\d*|yuoyixiu\d*|youyixiu\d*|xiu\d*|shenti|torso|body|xiong)(?:$|[_/-])/iu;

export type ProjectedPhantomBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
};

export interface PhantomHeadMaskPlan {
  headBone: number;
  headSlotIndices: number[];
  earringSlotIndices: number[];
  hiddenSlotIndices: number[];
  headBox: ProjectedPhantomBox;
  earringBoxes: ProjectedPhantomBox[];
}

function isPhantomBoneInSubtree(doc: SkelDoc, bone: number, rootBone: number): boolean {
  for (let at = bone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    if (at === rootBone) return true;
  }
  return false;
}

/**
 * Identifies the phantom avatar's head/face attachment(s) AND side earring / facial-feature child attachment(s)
 * both by semantic token match (`kl_tou`, `head`, `face`, `earring`, ...) AND by anatomical upper-midline bone-tree
 * topology above the shoulder/arm fork (e.g. `502 魔神司马懿` & `502-tx`: `38:bone195 -> 39:bone196 -> 82:bone197 -> 83:bone198 -> 84:bone199`
 * owning head/face `kl_3` + side jagged hook earrings `kl_33` & `kl_34`, while excluding back/side hair locks `kl_fa*`,
 * `z_houfa`, `kl_31..32`, `kl_35..42`, `kl_51..54`, spread arms `kl_7..13`, torso `kl_4`, and lower flame strips `yidai1..4`).
 */
export function detectPhantomHeadMaskPlan(
  doc: SkelDoc,
  pose: ReturnType<typeof evaluateSampledPose>['pose'],
  comp: CompanionAssetInput,
  slotIndices: readonly number[],
  viewport: CanonicalTrackViewport,
): PhantomHeadMaskPlan | null {
  const activeBySlot = new Map(pose.activeSlots.map((s) => [s.slot, s.attachment]));
  const skin = doc.skins[0];
  if (!skin) return null;
  const [scale, , , , tx, ty] = viewport.worldToImage;
  const toImg = (wx: number, wy: number): [number, number] => [scale * wx + tx, -scale * wy + ty];

  type ProjectedSlotInfo = ProjectedPhantomBox & {
    slotIdx: number;
    slotName: string;
    rName: string;
    bone: number;
    w: number;
    h: number;
  };
  const slotInfos: ProjectedSlotInfo[] = [];
  let pMinX = Infinity;
  let pMinY = Infinity;
  let pMaxX = -Infinity;
  let pMaxY = -Infinity;

  for (const slotIdx of slotIndices) {
    const wanted = activeBySlot.get(slotIdx);
    if (!wanted) continue;
    const slot = doc.slots[slotIdx];
    const bw = slot ? pose.bones[slot.bone] : undefined;
    if (!slot || !bw) continue;
    const group = skin.slots.find((g) => g.slot === slotIdx);
    if (!group) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const rName = attachmentPath(doc, entry.key, att) ?? '';
      const keyStr = refString(doc, att.name) ?? refString(doc, entry.key);
      if (keyStr !== wanted && rName !== wanted) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const includeWorld = (wx: number, wy: number) => {
        const [ix, iy] = toImg(wx, wy);
        if (!Number.isFinite(ix) || !Number.isFinite(iy)) return;
        if (ix < minX) minX = ix;
        if (ix > maxX) maxX = ix;
        if (iy < minY) minY = iy;
        if (iy > maxY) maxY = iy;
      };
      if (att.type === 'region') {
        const hw = (att.width * att.scaleX) * 0.5;
        const hh = (att.height * att.scaleY) * 0.5;
        const rad = (att.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        for (const [cx, cy] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as const) {
          const lx = att.x + cx * cos - cy * sin;
          const ly = att.y + cx * sin + cy * cos;
          includeWorld(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
        }
      } else {
        const parentInfo = att.type === 'linkedmesh' ? resolveLinkedMeshParent(doc, slotIdx, 0, att) : null;
        const mesh = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
        if (!mesh) continue;
        const deform = getPoseAttachmentDeform(doc, pose, slotIdx, wanted);
        for (const [wx, wy] of meshWorldPoints(mesh, slot.bone, pose.bones, deform)) {
          includeWorld(wx, wy);
        }
      }
      if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
        if (minX < pMinX) pMinX = minX;
        if (maxX > pMaxX) pMaxX = maxX;
        if (minY < pMinY) pMinY = minY;
        if (maxY > pMaxY) pMaxY = maxY;
        slotInfos.push({
          slotIdx,
          slotName: slot.name ?? '',
          rName,
          bone: slot.bone,
          minX,
          minY,
          maxX,
          maxY,
          w: maxX - minX,
          h: maxY - minY,
        });
      }
    }
  }
  if (!slotInfos.length) return null;

  const phantomW = pMaxX - pMinX;
  const phantomH = pMaxY - pMinY;
  const primaryRoots = (comp.instances ?? [])
    .filter((inst) => inst.isPrimary || inst.isPrimaryRepresentative)
    .map((inst) => inst.rootBone);
  if (!primaryRoots.length && comp.instances?.[0]) {
    primaryRoots.push(comp.instances[0].rootBone);
  }
  const inPhantomSubtree = (bIdx: number) => (
    primaryRoots.length > 0
      ? primaryRoots.some((rb) => isPhantomBoneInSubtree(doc, bIdx, rb))
      : bIdx > 0
  );

  // 1. Token match on slot, region, or bone name
  let headSlots = slotInfos.filter((s) => (
    !PHANTOM_NON_HEAD_STRIP_RE.test(s.rName)
    && !PHANTOM_NON_HEAD_STRIP_RE.test(s.slotName)
    && (
      PHANTOM_HEAD_FACE_TOKEN_RE.test(s.rName)
      || PHANTOM_HEAD_FACE_TOKEN_RE.test(s.slotName)
      || PHANTOM_HEAD_FACE_TOKEN_RE.test(doc.bones[s.bone]?.name ?? '')
    )
  ));
  let headBone = headSlots.length > 0 ? headSlots[0].bone : -1;

  // 2. Anatomical bone-tree & upper-midline topology above the shoulder/arm fork
  if (headBone < 0 && phantomW > 16 && phantomH > 16) {
    const forkCandidates: Array<{
      bone: number;
      bx: number;
      by: number;
      children: number[];
      localLateral: Set<number>;
    }> = [];
    for (let b = 1; b < doc.bones.length; b += 1) {
      if (!inPhantomSubtree(b)) continue;
      if (PHANTOM_NON_HEAD_STRIP_RE.test(doc.bones[b]?.name ?? '')) continue;
      const bw = pose.bones[b];
      if (!bw) continue;
      const [bx, by] = toImg(bw.worldX, bw.worldY);
      if (by < pMinY + phantomH * 0.25 || by > pMinY + phantomH * 0.68) continue;
      const children = doc.bones
        .map((_, idx) => idx)
        .filter((idx) => idx > 0 && doc.bones[idx].parent === b && !PHANTOM_NON_HEAD_STRIP_RE.test(doc.bones[idx]?.name ?? ''));
      if (children.length < 3) continue;

      const localLateral = new Set<number>();
      let hasPureLeftArm = false;
      let hasPureRightArm = false;
      for (const ch of children) {
        let minCx = bx;
        let maxCx = bx;
        for (let d = 1; d < doc.bones.length; d += 1) {
          if (!isPhantomBoneInSubtree(doc, d, ch)) continue;
          if (PHANTOM_NON_HEAD_STRIP_RE.test(doc.bones[d]?.name ?? '')) continue;
          const dbw = pose.bones[d];
          if (!dbw) continue;
          const [dx] = toImg(dbw.worldX, dbw.worldY);
          if (dx < minCx) minCx = dx;
          if (dx > maxCx) maxCx = dx;
        }
        const spanL = bx - minCx;
        const spanR = maxCx - bx;
        if (spanL >= phantomW * 0.22 && spanR < phantomW * 0.10) {
          hasPureLeftArm = true;
          localLateral.add(ch);
        }
        if (spanR >= phantomW * 0.22 && spanL < phantomW * 0.10) {
          hasPureRightArm = true;
          localLateral.add(ch);
        }
      }
      if (hasPureLeftArm && hasPureRightArm) {
        forkCandidates.push({ bone: b, bx, by, children, localLateral });
      }
    }

    forkCandidates.sort((a, b) => a.by - b.by);
    for (const fork of forkCandidates) {
      for (const ch of fork.children) {
        if (fork.localLateral.has(ch)) continue;
        const cbw = pose.bones[ch];
        if (!cbw) continue;
        const [cx, cy] = toImg(cbw.worldX, cbw.worldY);
        if (cy < fork.by - phantomH * 0.04 && Math.abs(cx - fork.bx) <= phantomW * 0.18) {
          let cur = ch;
          for (let step = 0; step < 5; step += 1) {
            const directHeadSlot = slotInfos.find((s) => (
              s.bone === cur
              && !PHANTOM_NON_HEAD_STRIP_RE.test(s.rName)
              && !PHANTOM_NON_HEAD_STRIP_RE.test(s.slotName)
              && s.w / s.h >= 0.45
              && s.w / s.h <= 2.2
              && s.w <= phantomW * 0.35
            ));
            if (directHeadSlot) {
              headBone = cur;
              break;
            }
            const subChildren = doc.bones
              .map((_, idx) => idx)
              .filter((idx) => idx > 0 && doc.bones[idx].parent === cur && !PHANTOM_NON_HEAD_STRIP_RE.test(doc.bones[idx]?.name ?? ''));
            const curY = toImg(pose.bones[cur].worldX, pose.bones[cur].worldY)[1];
            const upwardMid = subChildren.filter((sc) => {
              const sbw = pose.bones[sc];
              if (!sbw) return false;
              const [sx, sy] = toImg(sbw.worldX, sbw.worldY);
              return sy < curY && Math.abs(sx - fork.bx) <= phantomW * 0.18;
            });
            if (upwardMid.length === 1) {
              cur = upwardMid[0];
              continue;
            }
            headBone = cur;
            break;
          }
          if (headBone >= 0) break;
        }
      }
      if (headBone >= 0) break;
    }
  }

  if (headBone >= 0 && !headSlots.length) {
    headSlots = slotInfos.filter((s) => (
      s.bone === headBone
      && !PHANTOM_NON_HEAD_STRIP_RE.test(s.rName)
      && !PHANTOM_NON_HEAD_STRIP_RE.test(s.slotName)
      && s.w / s.h >= 0.45
      && s.w / s.h <= 2.2
    ));
  }
  if (!headSlots.length) return null;

  const headBox: ProjectedPhantomBox = {
    minX: Math.min(...headSlots.map((s) => s.minX)),
    minY: Math.min(...headSlots.map((s) => s.minY)),
    maxX: Math.max(...headSlots.map((s) => s.maxX)),
    maxY: Math.max(...headSlots.map((s) => s.maxY)),
  };
  const headW = headBox.maxX - headBox.minX;
  const headH = headBox.maxY - headBox.minY;

  // 3. Detect side earrings & facial-feature child attachments under `headBone`
  const earringAndFaceExtraSlots = slotInfos.filter((s) => {
    if (headSlots.includes(s)) return false;
    if (PHANTOM_NON_HEAD_STRIP_RE.test(s.rName) || PHANTOM_NON_HEAD_STRIP_RE.test(s.slotName)) return false;
    if (headBone >= 0 && !isPhantomBoneInSubtree(doc, s.bone, headBone)) return false;
    if (PHANTOM_EARRING_OR_FACIAL_TOKEN_RE.test(s.rName) || PHANTOM_EARRING_OR_FACIAL_TOKEN_RE.test(s.slotName)) {
      return true;
    }
    let depth = 0;
    for (let b = s.bone; b >= 0 && b !== headBone && depth <= 6; b = doc.bones[b].parent) {
      depth += 1;
    }
    if (depth > 4) return false;
    const isCompact = s.w <= headW * 0.42 && s.h <= headH * 0.42;
    const inEarJawZone = s.minY >= headBox.minY + headH * 0.45
      && s.maxY <= headBox.maxY + headH * 0.30
      && s.minX >= headBox.minX - headW * 0.22
      && s.maxX <= headBox.maxX + headW * 0.22;
    return isCompact && inEarJawZone;
  });

  const headSlotIndices = headSlots.map((s) => s.slotIdx);
  const earringSlotIndices = earringAndFaceExtraSlots.map((s) => s.slotIdx);
  return {
    headBone,
    headSlotIndices,
    earringSlotIndices,
    hiddenSlotIndices: [...new Set<number>([...headSlotIndices, ...earringSlotIndices])].sort((a, b) => a - b),
    headBox,
    earringBoxes: earringAndFaceExtraSlots.map((s) => ({
      minX: s.minX,
      minY: s.minY,
      maxX: s.maxX,
      maxY: s.maxY,
    })),
  };
}

function blendPhantomMannequinOverPx(
  img: RgbaImage,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const srcA = Math.min(1, alpha);
  const at = (y * img.width + x) * 4;
  const dstA = img.rgba[at + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 1e-5) return;
  const dstW = dstA * (1 - srcA);
  img.rgba[at] = Math.round((rgb[0] * srcA + img.rgba[at] * dstW) / outA);
  img.rgba[at + 1] = Math.round((rgb[1] * srcA + img.rgba[at + 1] * dstW) / outA);
  img.rgba[at + 2] = Math.round((rgb[2] * srcA + img.rgba[at + 2] * dstW) / outA);
  img.rgba[at + 3] = Math.min(255, Math.round(outA * 255));
}

function drawPhantomMannequinCapsule(
  img: RgbaImage,
  p0: [number, number],
  p1: [number, number],
  r0: number,
  r1: number,
  fillRgb: [number, number, number],
  rimRgb: [number, number, number],
  alpha = 1,
): void {
  const minX = Math.max(0, Math.floor(Math.min(p0[0] - r0, p1[0] - r1) - 2));
  const maxX = Math.min(img.width - 1, Math.ceil(Math.max(p0[0] + r0, p1[0] + r1) + 2));
  const minY = Math.max(0, Math.floor(Math.min(p0[1] - r0, p1[1] - r1) - 2));
  const maxY = Math.min(img.height - 1, Math.ceil(Math.max(p0[1] + r0, p1[1] + r1) + 2));
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const lenSq = vx * vx + vy * vy;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - p0[0]) * vx + (y - p0[1]) * vy) / lenSq)) : 0;
      const cx = p0[0] + vx * t;
      const cy = p0[1] + vy * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1.1) continue;
      const cov = d <= r - 0.8 ? 1 : Math.max(0, (r + 1.1 - d) / 1.9);
      const isRim = d >= r - 2.2;
      const shade = isRim ? 0 : Math.max(0, 1 - (d / Math.max(1, r)) * 0.24);
      const rgb: [number, number, number] = isRim
        ? rimRgb
        : [
            Math.min(255, Math.round(fillRgb[0] * (0.85 + 0.19 * shade))),
            Math.min(255, Math.round(fillRgb[1] * (0.85 + 0.19 * shade))),
            Math.min(255, Math.round(fillRgb[2] * (0.85 + 0.19 * shade))),
          ];
      blendPhantomMannequinOverPx(img, x, y, rgb, cov * alpha);
    }
  }
}

/**
 * Desaturates an isolated companion render to a cool plaster-gray monochrome sketch (`|R - B| <= 6`, zero hue bleed)
 * on `POSE_GUIDE_PAPER_HEX`, and for `phantom_avatar` (`502`) masks/replaces the old face interior & side earrings with
 * an unmistakable smooth featureless sculptural mannequin head dome + 3/4 orientation cross-lines so the AI locks 100%
 * of the giant spread-arm silhouette, torso/hair volume, and hand pose while NEVER copying old purple hues, face, or earrings!
 */
export function buildNeutralizedCompanionPoseGuide(
  rawCompanionGuide: RgbaImage,
  options: {
    kind: CompanionAssetInput['kind'];
    phantomHeadBox?: ProjectedPhantomBox | null;
    phantomEarringBoxes?: readonly ProjectedPhantomBox[] | null;
    facing?: 'left' | 'right' | 'front';
    backgroundHex?: string;
  },
): RgbaImage {
  const out = cloneImage(rawCompanionGuide);
  const { width, height, rgba } = out;
  const total = width * height;

  // 1. Desaturate 100% of foreground pixels to neutral cool-plaster gray (`|R - B| <= 6`).
  for (let i = 0; i < total; i += 1) {
    const at = i * 4;
    if (rgba[at + 3] === 0) continue;
    const luma = 0.299 * rgba[at] + 0.587 * rgba[at + 1] + 0.114 * rgba[at + 2];
    const v = luma <= 52
      ? Math.round(46 + (luma / 52) * 34)
      : Math.round(80 + Math.pow((luma - 52) / 203, 0.56) * 134);
    rgba[at] = Math.max(0, Math.min(255, v - 2));
    rgba[at + 1] = Math.max(0, Math.min(255, v));
    rgba[at + 2] = Math.max(0, Math.min(255, v + 4));
  }

  // 2. For `phantom_avatar`, smooth any unhidden earring boxes from neighboring pixels and draw a solid sculptural mannequin head dome + 3/4 cross-lines.
  if (options.kind === 'phantom_avatar' && options.phantomHeadBox) {
    if (options.phantomEarringBoxes?.length) {
      for (const eb of options.phantomEarringBoxes) {
        const ex0 = Math.max(0, Math.floor(eb.minX));
        const ex1 = Math.min(width - 1, Math.ceil(eb.maxX));
        const ey0 = Math.max(0, Math.floor(eb.minY));
        const ey1 = Math.min(height - 1, Math.ceil(eb.maxY));
        const span = Math.max(1, ex1 - ex0 + 1);
        for (let y = ey0; y <= ey1; y += 1) {
          const lAt = (y * width + Math.max(0, ex0 - 1)) * 4;
          const rAt = (y * width + Math.min(width - 1, ex1 + 1)) * 4;
          for (let x = ex0; x <= ex1; x += 1) {
            const t = (x - ex0 + 0.5) / span;
            const at = (y * width + x) * 4;
            rgba[at] = Math.round(rgba[lAt] * (1 - t) + rgba[rAt] * t);
            rgba[at + 1] = Math.round(rgba[lAt + 1] * (1 - t) + rgba[rAt + 1] * t);
            rgba[at + 2] = Math.round(rgba[lAt + 2] * (1 - t) + rgba[rAt + 2] * t);
            rgba[at + 3] = Math.round(rgba[lAt + 3] * (1 - t) + rgba[rAt + 3] * t);
          }
        }
      }
    }

    const hb = options.phantomHeadBox;
    const bw = hb.maxX - hb.minX;
    const bh = hb.maxY - hb.minY;
    if (bw >= 12 && bh >= 12) {
      const faceDir = options.facing === 'left' ? -1 : options.facing === 'right' ? 1 : 0;
      const cx = hb.minX + bw * (0.50 + faceDir * 0.04);
      const craniumCenterY = hb.minY + bh * 0.44;
      const chinY = hb.minY + bh * 0.89;
      const craniumR = Math.max(10, Math.min(bw, bh) * 0.35);
      const jawR = craniumR * 0.58;

      const stoneFill: [number, number, number] = [198, 200, 203];
      const stoneEar: [number, number, number] = [176, 178, 181];
      const stoneWedge: [number, number, number] = [220, 222, 225];
      const stoneRim: [number, number, number] = [70, 72, 75];
      const crossInk: [number, number, number] = [58, 60, 63];

      if (faceDir !== 0) {
        drawPhantomMannequinCapsule(
          out,
          [cx - faceDir * craniumR * 0.92, craniumCenterY + craniumR * 0.02],
          [cx - faceDir * craniumR * 0.86, craniumCenterY + craniumR * 0.44],
          Math.max(3.2, craniumR * 0.20),
          Math.max(2.8, craniumR * 0.17),
          stoneEar,
          stoneRim,
          1,
        );
      }
      drawPhantomMannequinCapsule(
        out,
        [cx, craniumCenterY],
        [cx + faceDir * craniumR * 0.12, chinY - jawR],
        craniumR,
        jawR,
        stoneFill,
        stoneRim,
        1,
      );

      const meridianX = cx + faceDir * craniumR * 0.32;
      const browY = craniumCenterY + craniumR * 0.16;
      const lineR = Math.max(1.8, craniumR * 0.046);
      drawPhantomMannequinCapsule(
        out,
        [meridianX, craniumCenterY - craniumR * 0.78],
        [cx + faceDir * craniumR * 0.18, chinY - craniumR * 0.14],
        lineR,
        lineR,
        crossInk,
        crossInk,
        0.94,
      );
      drawPhantomMannequinCapsule(
        out,
        [cx - craniumR * 0.62, browY],
        [cx + craniumR * 0.76, browY],
        lineR,
        lineR,
        crossInk,
        crossInk,
        0.94,
      );
      if (faceDir !== 0) {
        drawPhantomMannequinCapsule(
          out,
          [meridianX + faceDir * craniumR * 0.04, browY + craniumR * 0.04],
          [meridianX + faceDir * craniumR * 0.42, browY + craniumR * 0.26],
          Math.max(2.0, craniumR * 0.12),
          Math.max(1.5, craniumR * 0.07),
          stoneWedge,
          stoneRim,
          1,
        );
      }
    }
  }

  // 3. Composite onto neutral light studio paper `POSE_GUIDE_PAPER_HEX`.
  const [bgR, bgG, bgB] = parseHexColor(options.backgroundHex ?? POSE_GUIDE_PAPER_HEX);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 255) continue;
    if (a === 0) {
      rgba[i] = bgR;
      rgba[i + 1] = bgG;
      rgba[i + 2] = bgB;
      rgba[i + 3] = 255;
    } else {
      const alpha = a / 255;
      rgba[i] = Math.round(rgba[i] * alpha + bgR * (1 - alpha));
      rgba[i + 1] = Math.round(rgba[i + 1] * alpha + bgG * (1 - alpha));
      rgba[i + 2] = Math.round(rgba[i + 2] * alpha + bgB * (1 - alpha));
      rgba[i + 3] = 255;
    }
  }
  return out;
}

/**
 * Isolated AI assembly pose guide (`reskin-assembly-guide`) for a companion/phantom track:
 * neutralized to cool plaster gray on `POSE_GUIDE_PAPER_HEX` (with the phantom's old face & side earrings hidden
 * and replaced by a smooth featureless sculptural mannequin head dome + 3/4 cross-lines on `phantom_avatar`).
 */
export async function companionAiPoseGuideOf(
  runId: string,
  template: StaticTemplate,
  comp: CompanionAssetInput,
): Promise<Blob> {
  const key = companionPoseAiGuideBlobKey(runId, comp.assetId);
  let guide = await getBlob(key);
  if (!guide) {
    const [loadedTpl, files] = await Promise.all([
      loadTemplateForReskin(template),
      spineFilesOf(template),
    ]);
    const doc = readSkel(files.skeletonBytes);
    const allOriginals = buildAllTemplateOriginals(template, loadedTpl);
    const { isolation, viewport, pose } = computeCompanionCanonicalViewport(
      template,
      doc,
      comp,
      allOriginals,
      GUIDE_SIZE,
    );
    const phantomHeadPlan = comp.kind === 'phantom_avatar'
      ? detectPhantomHeadMaskPlan(doc, pose, comp, isolation.visibleSlotIndices, viewport)
      : null;

    let rawImg: RgbaImage;
    let slotsPreHidden = false;
    if (comp.kind === 'phantom_avatar' && phantomHeadPlan && phantomHeadPlan.hiddenSlotIndices.length > 0) {
      slotsPreHidden = true;
      const st = isolation.referenceFrame.sampleTime;
      const mergedHidden = [...new Set<number>([...isolation.hiddenSlotIndices, ...phantomHeadPlan.hiddenSlotIndices])].sort((a, b) => a - b);
      const hiddenSet = new Set<number>(phantomHeadPlan.hiddenSlotIndices);
      const headlessVisibleSlots = isolation.visibleSlotIndices.filter((s) => !hiddenSet.has(s));
      try {
        const headlessBlob = await captureGuide(template, mergedHidden, {
          framing: 'fixed-viewport',
          trackViewport: viewport,
          hiddenSlotIndices: mergedHidden,
          animationName: st.animation,
          timeSeconds: st.effectiveTimeSeconds,
          samplingMode: st.applyAnimation ? 'continuous' : 'setup_pose',
          canvasSize: GUIDE_SIZE,
        });
        rawImg = decodePng(await bytesOf(headlessBlob));
      } catch (error) {
        if (typeof document === 'undefined') {
          const rendered = renderPhantomReferencePose(doc, allOriginals, {
            phantomSlots: headlessVisibleSlots,
            animation: st.applyAnimation ? st.animation : '',
            timeSeconds: st.effectiveTimeSeconds,
            canvasWidth: GUIDE_SIZE,
            canvasHeight: GUIDE_SIZE,
            viewport,
          });
          rawImg = rendered.image;
        } else {
          throw error;
        }
      }
    } else {
      const tplGuideBlob = await companionTemplateGuideOf(runId, template, comp);
      rawImg = decodePng(await bytesOf(tplGuideBlob));
    }

    const scaleX = rawImg.width / viewport.canvasWidth;
    const scaleY = rawImg.height / viewport.canvasHeight;
    const scaleBox = (b: ProjectedPhantomBox): ProjectedPhantomBox => ({
      minX: b.minX * scaleX,
      minY: b.minY * scaleY,
      maxX: b.maxX * scaleX,
      maxY: b.maxY * scaleY,
    });
    const facing = template.custom?.rigProfile?.facing ?? (template.custom?.faces === 'left' ? 'left' : 'right');
    const neutralized = buildNeutralizedCompanionPoseGuide(rawImg, {
      kind: comp.kind,
      phantomHeadBox: phantomHeadPlan ? scaleBox(phantomHeadPlan.headBox) : null,
      phantomEarringBoxes: !slotsPreHidden && phantomHeadPlan ? phantomHeadPlan.earringBoxes.map(scaleBox) : null,
      facing,
      backgroundHex: POSE_GUIDE_PAPER_HEX,
    });
    guide = pngBlob(neutralized);
    await persistBlob(key, guide);
  }
  return guide;
}

/** Desaturates a rendered RGBA pose image into a neutral cool-gray sculpting pose guide on `POSE_GUIDE_PAPER_HEX` so template colors never bleed into generated views. */
function desaturatePoseGuideToPaper(src: RgbaImage, bgHex = POSE_GUIDE_PAPER_HEX): RgbaImage {
  const bg = parseHexColor(bgHex);
  const out: RgbaImage = { width: src.width, height: src.height, rgba: new Uint8Array(src.width * src.height * 4) };
  for (let i = 0; i < src.width * src.height; i += 1) {
    const idx = i * 4;
    const a = src.rgba[idx + 3] / 255;
    if (a <= 0.02) {
      out.rgba[idx] = bg[0];
      out.rgba[idx + 1] = bg[1];
      out.rgba[idx + 2] = bg[2];
      out.rgba[idx + 3] = 255;
      continue;
    }
    const luma = 0.299 * src.rgba[idx] + 0.587 * src.rgba[idx + 1] + 0.114 * src.rgba[idx + 2];
    const gray = Math.max(36, Math.min(228, Math.round(48 + (luma / 255) * 168)));
    out.rgba[idx] = Math.round(gray * a + bg[0] * (1 - a));
    out.rgba[idx + 1] = Math.round(gray * a + bg[1] * (1 - a));
    out.rgba[idx + 2] = Math.round(Math.min(234, gray + 4) * a + bg[2] * (1 - a));
    out.rgba[idx + 3] = 255;
  }
  return out;
}

/**
 * Renders a single template view group's core-body-focused desaturated pose guide (`GUIDE_SIZE x GUIDE_SIZE`,
 * or `MULTI_VIEW_PANEL_H x MULTI_VIEW_PANEL_H` centered for `compositePanelW` when composing Mode A multi-view sheets).
 * - Companion entities (mounts, phantoms, floating lanterns) are strictly excluded via `protagonistSlotIndices`.
 * - Both `'front'` AND `'side_right'`/`'side_left'` views hide old template head/face slots and overlay a crisp
 *   faceless 3D Loomis dummy head pointing in the exact view direction so Gemini locks scale & facing with 0 face bleed.
 * - `'back'` view renders a clean desaturated back-of-head silhouette (no frontal crosshairs!).
 */
export async function viewGroupAiPoseGuideOf(
  runId: string,
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile: TemplateRigProfile,
  viewGroup: TemplateViewGroup,
  protagonistSlotIndices: readonly number[],
  originals?: ReadonlyMap<string, RgbaImage | null>,
  options?: { compositePanelW?: number; uniformScale?: number; precomputed?: { viewport: CanonicalTrackViewport; focusedSlots: Set<number> } },
): Promise<Blob> {
  const compositePanelW = options?.compositePanelW;
  const scaleTag = options?.uniformScale ? `:s${Math.round(options.uniformScale * 1000)}` : '';
  const cacheId = compositePanelW ? `${viewGroup.id}:cw${compositePanelW}${scaleTag}` : viewGroup.id;
  if (!compositePanelW && (viewGroup.role === 'primary' || viewGroup.view === 'front')) {
    return protagonistPoseAiGuideOf(runId, template);
  }
  const key = viewPoseGuideBlobKey(runId, cacheId);
  const existing = await getBlob(key);
  if (existing) return existing;

  let origMap = originals;
  if (!origMap) {
    const loaded = await loadTemplateForReskin(template);
    const built = new Map<string, RgbaImage>();
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      built.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
    }
    origMap = built;
  }
  const nonNullOrigMap = new Map<string, RgbaImage>();
  for (const [k, v] of origMap) if (v) nonNullOrigMap.set(k, v);

  const sampled = evaluateSampledPose(doc, {
    animation: viewGroup.animation,
    sourceTimeSeconds: viewGroup.timeSeconds,
    samplingMode: 'at_key',
  });
  const protagonistSet = new Set<number>(protagonistSlotIndices);
  const rasterSize = compositePanelW ? MULTI_VIEW_PANEL_H : GUIDE_SIZE;
  const { viewport, focusedSlots } = options?.precomputed
    ?? (compositePanelW
      ? computeCompositePanelViewport(doc, sampled.pose, protagonistSet, rigProfile, compositePanelW, rasterSize, origMap, options?.uniformScale)
      : computeProtagonistFocusedViewport(doc, sampled.pose, protagonistSet, rigProfile, rasterSize, 48, origMap));

  const wantsFacelessHead = rigProfile.archetype !== 'quadruped_creature'
    && (viewGroup.view === 'front' || viewGroup.view === 'side_right' || viewGroup.view === 'side_left');
  const headHiddenSet = wantsFacelessHead
    ? new Set<number>(poseGuideHeadHiddenSlots(template, doc, rigProfile))
    : new Set<number>();
  const renderVisibleSlots = new Set<number>();
  for (const sIdx of focusedSlots) {
    if (!headHiddenSet.has(sIdx)) renderVisibleSlots.add(sIdx);
  }

  const rendered = evaluatePoseFrameVisibility(doc, sampled.pose, origMap, {
    viewport,
    visibleSlots: renderVisibleSlots,
    compositeColor: true,
  });
  const colorImg = rendered.compositeImage ?? { width: rasterSize, height: rasterSize, rgba: new Uint8Array(rasterSize * rasterSize * 4) };
  let finalGuide: RgbaImage;
  if (wantsFacelessHead) {
    const viewFacing: 'right' | 'left' | 'front' = viewGroup.view === 'side_left'
      ? 'left'
      : viewGroup.view === 'side_right'
        ? 'right'
        : rigProfile.facing;
    const viewRigProfile: TemplateRigProfile = { ...rigProfile, facing: viewFacing };
    const pixiWorldToImage: [number, number, number, number, number, number] = [
      viewport.scale,
      0,
      0,
      viewport.scale,
      viewport.worldToImage[4],
      viewport.worldToImage[5],
    ];
    finalGuide = overlayFacelessPoseDummyHead(colorImg, {
      template,
      doc,
      originals: nonNullOrigMap,
      rigProfile: viewRigProfile,
      pixiWorldToImage,
      trackViewport: viewport,
      visibleSlotIndices: focusedSlots,
      animationName: viewGroup.animation,
      referenceTime: viewGroup.timeSeconds,
      samplingMode: 'at_key',
      profileMode: (viewGroup.view === 'side_right' || viewGroup.view === 'side_left') ? 'side_profile' : 'three_quarter',
      backgroundHex: POSE_GUIDE_PAPER_HEX,
    });
  } else {
    finalGuide = desaturatePoseGuideToPaper(colorImg, POSE_GUIDE_PAPER_HEX);
  }
  const blob = pngBlob(finalGuide);
  await persistBlob(key, blob);
  return blob;
}

/**
 * Composes 2–3 template view groups (`front` + `back` + optional `side_*`) into one `1536x1024` horizontal multi-panel
 * grayscale pose guide for Mode A 1-shot multi-view pose generation, with large (~76% height) uniform core-body framing.
 */
export async function multiViewPoseGuideOf(
  runId: string,
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile: TemplateRigProfile,
  viewGroups: readonly TemplateViewGroup[],
  protagonistSlotIndices: readonly number[],
  originals?: ReadonlyMap<string, RgbaImage | null>,
): Promise<{ blob: Blob; panels: MultiViewPanelRect[] }> {
  const chosen = selectCompositePoseViewGroups(viewGroups);
  let origMap = originals;
  if (!origMap) {
    const loaded = await loadTemplateForReskin(template);
    const built = new Map<string, RgbaImage>();
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      built.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
    }
    origMap = built;
  }
  const protagonistSet = new Set<number>(protagonistSlotIndices);
  const synced = computeCompositePanelViewports(doc, chosen, protagonistSet, rigProfile, origMap, MULTI_VIEW_PANEL_H);
  const panelInputs: Array<{ viewGroupId: string; view: TemplateViewGroup['view']; label: string; guide: RgbaImage }> = [];
  for (const g of chosen) {
    const pre = synced.byGroupId.get(g.id);
    const b = await viewGroupAiPoseGuideOf(
      runId,
      template,
      doc,
      rigProfile,
      g,
      protagonistSlotIndices,
      origMap,
      {
        compositePanelW: synced.panelW,
        uniformScale: synced.sharedScale,
        ...(pre ? { precomputed: { viewport: pre.viewport, focusedSlots: pre.focusedSlots } } : {}),
      },
    );
    panelInputs.push({
      viewGroupId: g.id,
      view: g.view,
      label: g.label,
      guide: decodePng(await bytesOf(b)),
    });
  }
  const composed = composeMultiViewPoseGuide(panelInputs, POSE_GUIDE_PAPER_HEX);
  const sig = chosen.map((g) => `${g.id}:${g.animation}@${g.timeSeconds}`).join('|');
  const blob = pngBlob(composed.image);
  await persistBlob(multiViewPoseGuideBlobKey(runId, sig), blob);
  return { blob, panels: composed.panels };
}

/** Selects up to 3 most informative views (`primary` front + first `back` + first `side_*`, else top 3) for a crisp 1536x1024 composite pose guide. */
export function selectCompositePoseViewGroups(viewGroups: readonly TemplateViewGroup[]): TemplateViewGroup[] {
  const major = viewGroups.filter((g) => g.role !== 'local_variant');
  if (major.length <= 3) return major.slice();
  const primary = major.find((g) => g.role === 'primary') ?? major[0];
  const back = major.find((g) => g !== primary && g.view === 'back');
  const side = major.find((g) => g !== primary && g !== back && (g.view === 'side_right' || g.view === 'side_left'));
  const picked: TemplateViewGroup[] = [primary];
  if (side) picked.push(side);
  if (back) picked.push(back);
  for (const g of major) {
    if (picked.length >= 3) break;
    if (!picked.includes(g)) picked.push(g);
  }
  return picked;
}
