import * as PIXI from 'pixi.js';
import { captureSpineFrame, captureSpineFrameWithSnapshot } from '../../frame-capture/browserCapture';
import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { loadTemplateRuntime } from '../../template-index/staticTemplateRepository';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { idleAnimationOf, idleReferenceTimeOf } from '../core/classify.ts';
import type { RgbaImage } from '../core/contracts.ts';
import {
  buildRigPoseFrame,
  computeRigViewport,
  overlayFacelessPoseDummyHead,
  POSE_GUIDE_PAPER_HEX,
  poseGuideHeadHiddenSlots,
  renderRigMannequinGuide,
} from '../core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import type { PoseFrame } from '../core/poseGeometry.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import { weaponSlots } from '../core/weaponSkeleton.ts';
import { webglComputeMutex } from '../scheduler';
import { readSkel } from '../skel/codec.ts';
import { blobKey, getBlob } from '../storage';
import { decodePng, loadTemplateForReskin } from '../templateFiles';
import {
  freeMannequinGuideBlobKey, mannequinGuideBlobKey, persistBlob, pngBlob, poseAiGuideBlobKey, poseFrameCache,
  spineFilesOf,
} from './state.ts';
import { GUIDE_SIZE } from './types.ts';

/** The template's calibrated idle reference frame (`idleReferenceTimeOf`, defaulting to 0s) on a square picture. */
export function guideSpec(template: StaticTemplate) {
  const animName = idleAnimationOf(template);
  const animDurMicros = template.runtimeSets[0]?.animations.find((a) => a.name === animName)?.durationMicros ?? 0;
  const wantedMicros = Math.max(0, Math.round(idleReferenceTimeOf(template) * 1e6));
  const clampedMicros = animDurMicros > 0 ? Math.min(wantedMicros, animDurMicros) : 0;
  return {
    schemaVersion: 'frame-capture-spec-1', templateId: template.templateId, animationName: animName, time: { kind: 'microseconds', value: clampedMicros },
    loop: false, skinName: null, canvas: { width: GUIDE_SIZE, height: GUIDE_SIZE, padding: 48 }, includeSlotIdMap: false, framing: 'full-skeleton',
  } as const;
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

/** The template in its idle pose, so the model can see how the pieces assemble; `hiddenSlotIndices` leaves those slots out (the weapon, for weapon requests). */
export async function captureGuide(template: StaticTemplate, hiddenSlotIndices: number[] = []): Promise<Blob> {
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
    try {
      const spec = guideSpec(template);
      // The snapshot variant refuses hidden slots; the plain capture keeps the same framing.
      const color = hiddenSlotIndices.length ? (await captureSpineFrame(loaded, renderer, { ...spec, hiddenSlotIndices: [...hiddenSlotIndices] })).color : (await captureSpineFrameWithSnapshot(loaded, renderer, { ...spec, hiddenSlotIndices: [] })).capture.color;
      return new Blob([color.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    } finally { loaded.dispose(); }
  });
}

/**
 * The same first idle frame with what widening needs: which slot is in front at every pixel, and where every
 * bone is. Picture frame and pose are those of the guide, which the pose image was drawn after.
 */
export async function capturePoseFrame(template: StaticTemplate, hiddenSlotIndices: number[]): Promise<PoseFrame> {
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
    try {
      const frame = await captureSpineFrame(loaded, renderer, { ...guideSpec(template), hiddenSlotIndices: [...hiddenSlotIndices], includeSlotIdMap: true });
      const ids = decodePng(frame.slotId!.bytes), slotAt = new Uint16Array(GUIDE_SIZE * GUIDE_SIZE);
      for (let at = 0; at < slotAt.length; at += 1) if (ids.rgba[at * 4 + 3]) slotAt[at] = ids.rgba[at * 4] + ids.rgba[at * 4 + 1] * 256;
      const { x, y, width, height, scale } = frame.localBounds;
      return {
        guide: decodePng(frame.color.bytes), slotAt, animation: frame.spec.animationName, bones: frame.bones,
        active: frame.drawOrder.flatMap((entry) => (entry.visible && entry.attachmentName ? [{ slot: entry.slotIndex, attachment: entry.attachmentName }] : [])),
        worldToImage: [scale, 0, 0, scale, GUIDE_SIZE / 2 - (x + width / 2) * scale, GUIDE_SIZE / 2 - (y + height / 2) * scale],
      };
    } finally { loaded.dispose(); }
  });
}

/** Captures (and caches per template version) the weaponless idle PoseFrame shared across pose-aware steps. */
export function cachedPoseFrame(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Promise<PoseFrame> {
  const key = `${template.templateId}:${template.version}`;
  let cached = poseFrameCache.get(key);
  if (!cached) {
    if (poseFrameCache.size >= 4) poseFrameCache.delete(poseFrameCache.keys().next().value!);
    cached = capturePoseFrame(template, weaponSlots(template, doc));
    poseFrameCache.set(key, cached);
    cached.catch(() => poseFrameCache.delete(key));
  }
  return cached;
}

/** Pure-CPU textured template idle pose fallback when WebGL offscreen capture is unavailable (e.g. headless Node tests). */
export async function cpuTemplateGuideOf(template: StaticTemplate, hideWeapon: boolean): Promise<Blob> {
  const [loaded, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const hiddenSlotIndices = hideWeapon ? new Set<number>(weaponSlots(template, doc)) : new Set<number>();
  const { frame } = buildRigPoseFrame(template, doc, templateOriginals, {
    rigProfile,
    canvasSize: GUIDE_SIZE,
    hiddenSlotIndices,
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
export async function captureFacelessPoseGuide(template: StaticTemplate): Promise<Blob> {
  const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loadedTpl.originals.get(part.regionName) ?? extractOriginalPart(loadedTpl.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const hiddenSlots = [...new Set<number>([
    ...weaponSlots(template, doc),
    ...(rigProfile.archetype === 'quadruped_creature' ? [] : poseGuideHeadHiddenSlots(template, doc, rigProfile)),
  ])].sort((a, b) => a - b);

  try {
    const captured = await webglComputeMutex.run(async () => {
      const runtime = template.runtimeSets[0];
      const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
      const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
      try {
        return await captureSpineFrame(loaded, renderer, {
          ...guideSpec(template),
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
      GUIDE_SIZE / 2 - (x + width / 2) * scale,
      GUIDE_SIZE / 2 - (y + height / 2) * scale,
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
    const { frame } = buildRigPoseFrame(template, doc, templateOriginals, {
      rigProfile,
      canvasSize: GUIDE_SIZE,
      hiddenSlotIndices: new Set<number>(hiddenSlots),
    });
    return pngBlob(
      overlayFacelessPoseDummyHead(frame.guide, {
        template,
        doc,
        originals: templateOriginals,
        rigProfile,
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
export async function captureAlignedRigMannequinGuide(template: StaticTemplate): Promise<Blob> {
  const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loadedTpl.originals.get(part.regionName) ?? extractOriginalPart(loadedTpl.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  if (rigProfile.archetype === 'quadruped_creature') {
    return captureFacelessPoseGuide(template);
  }
  let pixiWorldToImage: [number, number, number, number, number, number] | undefined;
  try {
    const frame = await cachedPoseFrame(template, doc);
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
  const viewport = computeRigViewport(template, doc, rigProfile, GUIDE_SIZE, 48, pixiWorldToImage);
  const { guide } = renderRigMannequinGuide(template, doc, {
    rigProfile,
    viewport,
    canvasSize: GUIDE_SIZE,
    transparentBackground: false,
    backgroundHex: STUDIO_MID_GRAY_HEX,
    originals: templateOriginals,
  });
  return pngBlob(guide);
}

export async function freeMannequinGuideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  const key = freeMannequinGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    guide = await captureAlignedRigMannequinGuide(template);
    await persistBlob(key, guide);
  }
  return guide;
}

/** Costume-free Anatomical Rig Mannequin Guide, rendered purely on CPU without old costume pollution. */
export async function mannequinGuideOf(runId: string, template: StaticTemplate, backgroundHex?: string): Promise<Blob> {
  const key = mannequinGuideBlobKey(runId);
  const existing = await getBlob(key);
  if (existing && !backgroundHex) return existing;
  const files = await spineFilesOf(template);
  const doc = readSkel(files.skeletonBytes);
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const { guide } = renderRigMannequinGuide(template, doc, {
    rigProfile,
    canvasSize: GUIDE_SIZE,
    backgroundHex: backgroundHex ?? STUDIO_MID_GRAY_HEX,
  });
  const blob = pngBlob(guide);
  await persistBlob(key, blob);
  return blob;
}
