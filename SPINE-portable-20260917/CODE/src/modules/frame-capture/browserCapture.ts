import * as PIXI from 'pixi.js';
import type { LoadedSpine38 } from '../spine-runtime/index.ts';
import { canonicalJson } from '../contracts/canonical.ts';
import { encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { measureRenderedLayerContributions, spineContributionLayers, type RenderedLayerEvidence } from './visibilityContribution.ts';
import { ANIMATION_SAMPLING_MODES, resolveAnimationSampleTime, type AnimationSamplingMode } from '../reskin/skel/sampleTime.ts';
import { FrameCaptureError, type CaptureArtifact, type CapturedSlot, type FrameCaptureFraming, type FrameCaptureResult, type FrameCaptureSpec, type FrameLocalBounds, type NormalizedFrameCaptureSpec, type FramePoseSnapshot, type FrameCaptureWithSnapshot } from './contracts.ts';

let activeCaptureResources = 0;

export function getActiveFrameCaptureResourceCount(): number {
  return activeCaptureResources;
}

export async function captureSpineFrame(loaded: LoadedSpine38, renderer: PIXI.Renderer, input: FrameCaptureSpec, onContributions?: (layers: RenderedLayerEvidence[], deformations: Array<{ slotIndex: number; attachmentName: string | null; vertices: number[] }>) => void): Promise<FrameCaptureResult> {
  return captureFrame(loaded, renderer, input, onContributions);
}

export async function captureSpineFrameWithSnapshot(loaded: LoadedSpine38, renderer: PIXI.Renderer, input: FrameCaptureSpec, signal?: AbortSignal): Promise<FrameCaptureWithSnapshot> {
  checkCancelled(signal);
  if (!input || input.includeSlotIdMap || !Array.isArray(input.hiddenSlotIndices) || input.hiddenSlotIndices.length) throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'full-frame snapshot requires all slots and no slot-id map');
  let snapshot: FramePoseSnapshot | undefined;
  const capture = await captureFrame(loaded, renderer, input, undefined, value => { snapshot = value; }, signal);
  checkCancelled(signal);
  if (!snapshot) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', 'missing pose snapshot');
  return { capture, snapshot };
}

async function captureFrame(loaded: LoadedSpine38, renderer: PIXI.Renderer, input: FrameCaptureSpec, onContributions?: Parameters<typeof captureSpineFrame>[3], onSnapshot?: (snapshot: FramePoseSnapshot) => void, signal?: AbortSignal): Promise<FrameCaptureResult> {
  checkCancelled(signal);
  const animation = loaded.data.findAnimation(input.animationName);
  if (!animation) throw new FrameCaptureError('FRAME_CAPTURE_ANIMATION_NOT_FOUND', input.animationName);
  const spec = normalizeSpec(input, animation, loaded);
  let spine: ReturnType<LoadedSpine38['createSpine']> | null = null;
  let colorTexture: PIXI.RenderTexture | null = null;
  let isolateTexture: PIXI.RenderTexture | null = null;
  try {
    spine = loaded.createSpine();
    activeCaptureResources += 1;
    colorTexture = PIXI.RenderTexture.create({ width: spec.canvas.width, height: spec.canvas.height, resolution: 1 });
    activeCaptureResources += 1;
    isolateTexture = PIXI.RenderTexture.create({ width: spec.canvas.width, height: spec.canvas.height, resolution: 1 });
    activeCaptureResources += 1;
    spine.autoUpdate = false;
    if (spec.skinName) {
      const skin = loaded.data.findSkin(spec.skinName);
      if (!skin) throw new FrameCaptureError('FRAME_CAPTURE_SKIN_NOT_FOUND', spec.skinName);
      spine.skeleton.setSkin(skin);
    }
    spine.state.clearTracks();
    spine.skeleton.setToSetupPose();
    if (spec.samplingMode !== 'setup_pose') {
      const evalSeconds = spec.effectiveTimeSeconds ?? (spec.effectiveTimeMicros / 1_000_000);
      spine.state.setAnimation(0, spec.animationName, false);
      spine.state.update(evalSeconds);
      spine.state.apply(spine.skeleton);
    }
    spine.skeleton.updateWorldTransform();
    spine.update(0);
    // Keep the Runtime's attachment/skin visibility; hidden setup sprites can still exist.
    const hidden = new Set(spec.hiddenSlotIndices);
    let localBounds: FrameLocalBounds;
    if (spec.framing === 'full-skeleton') {
      const fixedBounds = fitSpine(spine as unknown as FittableSpine, spec.canvas);
      for (const [index, container] of spine.slotContainers.entries()) container.visible = container.visible && !hidden.has(index);
      localBounds = fixedBounds;
    } else if (spec.framing === 'fixed-viewport') {
      for (const [index, container] of spine.slotContainers.entries()) container.visible = container.visible && !hidden.has(index);
      localBounds = applyFixedSpineViewport(spine as unknown as FittableSpine, spec.canvas, spec.fixedLocalBounds!);
    } else {
      // 'visible-slots' (and undefined default): hide hiddenSlotIndices BEFORE fitSpine so isolated subject fills the canvas cleanly.
      for (const [index, container] of spine.slotContainers.entries()) container.visible = container.visible && !hidden.has(index);
      localBounds = fitSpine(spine as unknown as FittableSpine, spec.canvas);
    }
    drainGlErrors(renderer);
    renderer.render(spine as unknown as PIXI.DisplayObject, { renderTexture: colorTexture, clear: true });
    renderer.gl.finish();
    assertGlClean(renderer, 'color-render');
    const colorPixels = renderer.extract.pixels(colorTexture);
    assertGlClean(renderer, 'color-readback');
    onSnapshot?.(poseSnapshot(loaded, spine, renderer, colorTexture, spec.canvas));
    const metrics = pixelMetrics(colorPixels, spec.canvas.width, spec.canvas.height);
    if (onContributions) onContributions(measureRenderedLayerContributions({ renderer, root: spine as unknown as PIXI.DisplayObject, renderTexture: isolateTexture, width: spec.canvas.width, height: spec.canvas.height, layers: spineContributionLayers(spine as unknown as Parameters<typeof spineContributionLayers>[0], spec.skinName ?? 'default') }), spine.skeleton.slots.map((slot, slotIndex) => ({ slotIndex, attachmentName: slot.getAttachment()?.name ?? null, vertices: Array.from(slot.deform) })));
    const alphaPixels = new Uint8ClampedArray(colorPixels.length);
    for (let index = 0; index < colorPixels.length; index += 4) {
      alphaPixels[index] = 255;
      alphaPixels[index + 1] = 255;
      alphaPixels[index + 2] = 255;
      alphaPixels[index + 3] = colorPixels[index + 3];
    }
    const drawOrder = buildDrawOrder(spine, hidden);
    const slotIdPixels = spec.includeSlotIdMap
      ? await renderSlotIdPixels(spine, renderer, isolateTexture, drawOrder, spec.canvas.width, spec.canvas.height)
      : null;
    const [color, alpha, slotId, rgbaSha256] = await Promise.all([
      pngArtifact(colorPixels, spec.canvas.width, spec.canvas.height),
      pngArtifact(alphaPixels, spec.canvas.width, spec.canvas.height),
      slotIdPixels ? pngArtifact(slotIdPixels, spec.canvas.width, spec.canvas.height) : Promise.resolve(null),
      sha256(colorPixels),
    ]);
    checkCancelled(signal);
    const bones = spine.skeleton.bones.map((sourceBone) => {
      const bone = sourceBone as unknown as { data: { index: number; name: string }; matrix: { a: number; b: number; c: number; d: number; tx: number; ty: number } };
      return ({
      index: bone.data.index,
      name: bone.data.name,
      // Pixi Matrix stores Spine's b/c fields as c/b respectively.
      a: quantize(bone.matrix.a), b: quantize(bone.matrix.c), c: quantize(bone.matrix.b), d: quantize(bone.matrix.d),
      worldX: quantize(bone.matrix.tx), worldY: quantize(bone.matrix.ty),
      });
    });
    const evidence = {
      schemaVersion: 'frame-capture-result-1' as const,
      spec,
      color: omitBytes(color),
      alpha: omitBytes(alpha),
      slotId: slotId ? omitBytes(slotId) : null,
      pixelEvidence: { rgbaSha256, ...metrics },
      localBounds,
      bones,
      drawOrder,
    };
    const captureHash = await sha256(new TextEncoder().encode(canonicalJson(evidence)));
    checkCancelled(signal);
    return { ...evidence, color, alpha, slotId, captureHash };
  } finally {
    if (isolateTexture) { isolateTexture.destroy(true); activeCaptureResources -= 1; }
    if (colorTexture) { colorTexture.destroy(true); activeCaptureResources -= 1; }
    if (spine) { spine.destroy({ children: true }); activeCaptureResources -= 1; }
  }
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('动作帧捕获已取消。', 'AbortError');
}

function poseSnapshot(loaded: LoadedSpine38, spine: ReturnType<LoadedSpine38['createSpine']>, renderer: PIXI.Renderer, target: PIXI.RenderTexture, canvas: FrameCaptureSpec['canvas']): FramePoseSnapshot {
  const matrix = spine.worldTransform;
  const values: FramePoseSnapshot['worldToImageMatrix'] = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty];
  if (!values.every(Number.isFinite) || matrix.a <= 0 || matrix.d <= 0 || matrix.b !== 0 || matrix.c !== 0) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', 'capture viewport');
  const activeAttachments: FramePoseSnapshot['activeAttachments'] = [];
  for (const [drawIndex, slot] of spine.skeleton.drawOrder.entries()) {
    const attachment = slot.getAttachment(), slotIndex = slot.data.index;
    if (!attachment || !spine.slotContainers[slotIndex]?.visible) continue;
    const skins = [spine.skeleton.skin, loaded.data.defaultSkin].filter((skin, index, all) => skin && all.indexOf(skin) === index);
    let owner: { skinName: string; name: string } | undefined;
    for (const skin of skins) {
      const entries = skin!.getAttachments().filter(entry => entry.slotIndex === slotIndex && entry.attachment === attachment);
      if (entries.length === 1) { owner = { skinName: skin!.name, name: entries[0]!.name }; break; }
      if (entries.length > 1) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', 'ambiguous active attachment');
    }
    if (!owner) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', 'active attachment skin missing');
    const source = attachment as unknown as { type: number; path?: string; region?: { name?: string; page?: { name?: string } } };
    const kind = ['region', 'bounding-box', 'mesh', 'linked-mesh', 'path', 'point', 'clipping'][source.type];
    if (!kind) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', 'unsupported attachment kind');
    activeAttachments.push({ slotIndex, slotName: slot.data.name, drawIndex, skinName: owner.skinName, attachmentName: owner.name,
      attachmentPath: source.path ?? null, attachmentKind: kind, atlasRegionName: source.region?.name ?? null, atlasPageName: source.region?.page?.name ?? null });
  }
  const context = renderer.gl.getContextAttributes();
  if (!context) throw new FrameCaptureError('FRAME_CAPTURE_WEBGL_ERROR', 'context attributes unavailable');
  return { schemaVersion: 'frame-pose-snapshot-1', worldToImageMatrix: values,
    captureRect: { x: -matrix.tx / matrix.a, y: -matrix.ty / matrix.d, width: canvas.width / matrix.a, height: canvas.height / matrix.d }, activeAttachments,
    renderer: { pixiVersion: PIXI.VERSION, resolution: renderer.resolution, antialias: context.antialias ?? false, premultipliedAlpha: context.premultipliedAlpha ?? true,
      renderTextureResolution: 1, renderTextureMultisample: target.multisample, clear: true, coordinateSystem: 'pixi-y-down' } };
}

function extractRuntimeSwitchTimes(animation: { timelines?: ArrayLike<unknown> }): number[] {
  const unique = new Set<number>();
  const timelines = animation.timelines;
  if (!timelines) return [];
  for (let i = 0; i < timelines.length; i += 1) {
    const tl = timelines[i] as { attachmentNames?: unknown; drawOrders?: unknown; frames?: ArrayLike<number> } | null;
    if (!tl || (!('attachmentNames' in tl) && !('drawOrders' in tl)) || !tl.frames) continue;
    for (let j = 0; j < tl.frames.length; j += 1) {
      const t = tl.frames[j];
      if (typeof t === 'number' && Number.isFinite(t) && t >= 0) unique.add(t);
    }
  }
  return [...unique].sort((a, b) => a - b);
}

function normalizeSpec(input: FrameCaptureSpec, animation: { duration: number; timelines?: ArrayLike<unknown> }, loaded: LoadedSpine38): NormalizedFrameCaptureSpec {
  const durationSeconds = Number.isFinite(animation.duration) && animation.duration > 0 ? animation.duration : 0;
  const durationMicros = Math.round(durationSeconds * 1_000_000);
  if (!input || input.schemaVersion !== 'frame-capture-spec-1' || input.templateId !== loaded.index.templateId || typeof input.animationName !== 'string') {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'identity');
  }
  const { width, height, padding } = input.canvas ?? {};
  if (![width, height, padding].every(Number.isSafeInteger) || width < 16 || height < 16 || width > 4096 || height > 4096 || padding < 0 || padding * 2 >= Math.min(width, height)) {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'canvas');
  }
  if (!Array.isArray(input.hiddenSlotIndices) || new Set(input.hiddenSlotIndices).size !== input.hiddenSlotIndices.length || input.hiddenSlotIndices.some((value) => !Number.isSafeInteger(value) || value < 0 || value >= loaded.data.slots.length)) {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'hiddenSlotIndices');
  }
  if (typeof input.loop !== 'boolean' || typeof input.includeSlotIdMap !== 'boolean' || (input.skinName !== null && (typeof input.skinName !== 'string' || !input.skinName.trim()))) {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'options');
  }
  if (
    input.framing !== undefined
    && input.framing !== 'full-skeleton'
    && input.framing !== 'visible-slots'
    && input.framing !== 'fixed-viewport'
  ) {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'framing');
  }
  let normalizedFixedBounds: FrameLocalBounds | undefined;
  if (input.framing === 'fixed-viewport') {
    const fb = input.fixedLocalBounds;
    if (
      !fb
      || typeof fb !== 'object'
      || ![fb.x, fb.y, fb.width, fb.height, fb.scale].every(Number.isFinite)
      || fb.width <= 0
      || fb.height <= 0
      || fb.scale <= 0
    ) {
      throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'fixedLocalBounds');
    }
    normalizedFixedBounds = {
      x: quantize(fb.x),
      y: quantize(fb.y),
      width: quantize(fb.width),
      height: quantize(fb.height),
      scale: quantize(fb.scale),
    };
  } else if (input.fixedLocalBounds !== undefined) {
    throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'fixedLocalBounds');
  }
  const framingFields: { framing?: FrameCaptureFraming; fixedLocalBounds?: FrameLocalBounds } = {
    ...(input.framing ? { framing: input.framing } : {}),
    ...(normalizedFixedBounds ? { fixedLocalBounds: normalizedFixedBounds } : {}),
  };
  const sortedHidden = [...input.hiddenSlotIndices].sort((a, b) => a - b);

  if (input.time && typeof input.time === 'object' && input.time.kind === 'setup-pose') {
    return {
      schemaVersion: input.schemaVersion,
      templateId: input.templateId,
      animationName: input.animationName,
      requestedTimeMicros: 0,
      effectiveTimeMicros: 0,
      animationDurationMicros: durationMicros,
      effectiveTimeSeconds: 0,
      samplingMode: 'setup_pose',
      boundaryState: 'setup_pose_unanimated',
      loop: input.loop,
      skinName: input.skinName,
      hiddenSlotIndices: sortedHidden,
      canvas: { width, height, padding },
      includeSlotIdMap: input.includeSlotIdMap,
      ...framingFields,
    };
  }

  if (input.time && typeof input.time === 'object' && input.time.kind === 'seconds') {
    if (!Number.isFinite(input.time.value)) throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'time');
    if (input.time.samplingMode !== undefined && !(ANIMATION_SAMPLING_MODES as readonly string[]).includes(input.time.samplingMode)) {
      throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'samplingMode');
    }
    if (input.time.clampToDuration !== undefined && typeof input.time.clampToDuration !== 'boolean') {
      throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'clampToDuration');
    }
    const mode: AnimationSamplingMode = input.time.samplingMode ?? 'at_key';
    if (!input.time.clampToDuration) {
      if (input.time.value < 0 || (!input.loop && mode !== 'animation_end' && mode !== 'setup_pose' && input.time.value > durationSeconds + 1e-6)) {
        throw new FrameCaptureError('FRAME_CAPTURE_TIME_OUT_OF_RANGE', String(input.time.value));
      }
    }
    let sourceSeconds = input.time.value;
    if (input.loop && durationSeconds > 0 && mode !== 'setup_pose' && mode !== 'animation_end') {
      sourceSeconds = ((sourceSeconds % durationSeconds) + durationSeconds) % durationSeconds;
    } else if (input.time.clampToDuration || (sourceSeconds > durationSeconds && sourceSeconds <= durationSeconds + 1e-6)) {
      sourceSeconds = Math.min(Math.max(0, sourceSeconds), durationSeconds);
    }
    const resolved = resolveAnimationSampleTime(
      { animation: input.animationName, sourceTimeSeconds: sourceSeconds, samplingMode: mode },
      { durationSeconds, switchTimes: extractRuntimeSwitchTimes(animation) },
    );
    const requestedTimeMicros = safeMicros(Math.max(0, Math.round(Math.max(0, input.time.value) * 1_000_000)));
    return {
      schemaVersion: input.schemaVersion,
      templateId: input.templateId,
      animationName: input.animationName,
      requestedTimeMicros,
      effectiveTimeMicros: resolved.effectiveTimeMicros,
      animationDurationMicros: durationMicros,
      effectiveTimeSeconds: resolved.effectiveTimeSeconds,
      samplingMode: resolved.effectiveMode,
      boundaryState: resolved.boundaryState,
      loop: input.loop,
      skinName: input.skinName,
      hiddenSlotIndices: sortedHidden,
      canvas: { width, height, padding },
      includeSlotIdMap: input.includeSlotIdMap,
      ...framingFields,
    };
  }

  const requestedTimeMicros = timeToMicros(input.time);
  if (requestedTimeMicros < 0 || (!input.loop && requestedTimeMicros > durationMicros)) {
    throw new FrameCaptureError('FRAME_CAPTURE_TIME_OUT_OF_RANGE', String(requestedTimeMicros));
  }
  const effectiveTimeMicros = input.loop && durationMicros > 0 ? requestedTimeMicros % durationMicros : requestedTimeMicros;
  return {
    schemaVersion: input.schemaVersion,
    templateId: input.templateId,
    animationName: input.animationName,
    requestedTimeMicros,
    effectiveTimeMicros,
    animationDurationMicros: durationMicros,
    loop: input.loop,
    skinName: input.skinName,
    hiddenSlotIndices: sortedHidden,
    canvas: { width, height, padding },
    includeSlotIdMap: input.includeSlotIdMap,
    ...framingFields,
  };
}

function timeToMicros(time: FrameCaptureSpec['time']): number {
  if (!time || typeof time !== 'object') throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'time');
  if (time.kind === 'microseconds' && Number.isSafeInteger(time.value)) return time.value;
  if (time.kind === 'milliseconds' && Number.isFinite(time.value)) return safeMicros(Math.round(time.value * 1_000));
  if (time.kind === 'frame' && Number.isSafeInteger(time.frameIndex) && time.frameIndex >= 0 && Number.isSafeInteger(time.fps) && time.fps > 0 && time.fps <= 240) {
    return safeMicros(Math.round(time.frameIndex * 1_000_000 / time.fps));
  }
  throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'time');
}

function safeMicros(value: number): number {
  if (!Number.isSafeInteger(value)) throw new FrameCaptureError('FRAME_CAPTURE_SPEC_INVALID', 'time-overflow');
  return value;
}

type FittableSpine = { scale: { set(value: number): void }; position: { set(x: number, y?: number): void }; getLocalBounds(): { x: number; y: number; width: number; height: number } };

function fitSpine(spine: FittableSpine, canvas: { width: number; height: number; padding: number }): FrameLocalBounds {
  spine.scale.set(1);
  spine.position.set(0);
  const bounds = spine.getLocalBounds();
  if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) {
    throw new FrameCaptureError('FRAME_CAPTURE_BOUNDS_INVALID', JSON.stringify(bounds));
  }
  const scale = Math.min((canvas.width - canvas.padding * 2) / bounds.width, (canvas.height - canvas.padding * 2) / bounds.height);
  spine.scale.set(scale);
  spine.position.set(canvas.width / 2 - (bounds.x + bounds.width / 2) * scale, canvas.height / 2 - (bounds.y + bounds.height / 2) * scale);
  return { x: quantize(bounds.x), y: quantize(bounds.y), width: quantize(bounds.width), height: quantize(bounds.height), scale: quantize(scale) };
}

function applyFixedSpineViewport(
  spine: FittableSpine,
  canvas: { width: number; height: number; padding: number },
  fixedBounds: FrameLocalBounds,
): FrameLocalBounds {
  if (
    ![fixedBounds.x, fixedBounds.y, fixedBounds.width, fixedBounds.height, fixedBounds.scale].every(Number.isFinite)
    || fixedBounds.width <= 0
    || fixedBounds.height <= 0
    || fixedBounds.scale <= 0
  ) {
    throw new FrameCaptureError('FRAME_CAPTURE_BOUNDS_INVALID', JSON.stringify(fixedBounds));
  }
  const scale = fixedBounds.scale;
  spine.scale.set(scale);
  spine.position.set(
    canvas.width / 2 - (fixedBounds.x + fixedBounds.width / 2) * scale,
    canvas.height / 2 - (fixedBounds.y + fixedBounds.height / 2) * scale,
  );
  return {
    x: quantize(fixedBounds.x),
    y: quantize(fixedBounds.y),
    width: quantize(fixedBounds.width),
    height: quantize(fixedBounds.height),
    scale: quantize(scale),
  };
}

function buildDrawOrder(spine: ReturnType<LoadedSpine38['createSpine']>, hidden: Set<number>): CapturedSlot[] {
  return spine.skeleton.drawOrder.map((slot, drawIndex) => {
    const slotIndex = spine.skeleton.slots.indexOf(slot);
    const attachment = slot.getAttachment();
    return {
      drawIndex,
      slotIndex,
      slotName: slot.data.name,
      attachmentName: attachment?.name ?? null,
      attachmentKind: attachment?.constructor?.name ?? null,
      visible: Boolean(attachment) && !hidden.has(slotIndex),
      slotIdColor: attachment && !hidden.has(slotIndex) ? slotColor(slotIndex) : null,
    };
  });
}

async function renderSlotIdPixels(spine: ReturnType<LoadedSpine38['createSpine']>, renderer: PIXI.Renderer, target: PIXI.RenderTexture, drawOrder: CapturedSlot[], width: number, height: number): Promise<Uint8ClampedArray> {
  const result = new Uint8ClampedArray(width * height * 4);
  for (const container of spine.slotContainers) container.visible = false;
  for (const item of drawOrder) {
    if (!item.visible || !item.slotIdColor) continue;
    spine.slotContainers[item.slotIndex].visible = true;
    renderer.render(spine as unknown as PIXI.DisplayObject, { renderTexture: target, clear: true });
    renderer.gl.finish();
    assertGlClean(renderer, `slot-id-render:${item.slotIndex}`);
    const pixels = renderer.extract.pixels(target);
    assertGlClean(renderer, `slot-id-readback:${item.slotIndex}`);
    const [red, green, blue] = item.slotIdColor;
    for (let index = 0; index < pixels.length; index += 4) {
      if (!pixels[index + 3]) continue;
      result[index] = red;
      result[index + 1] = green;
      result[index + 2] = blue;
      result[index + 3] = 255;
    }
    spine.slotContainers[item.slotIndex].visible = false;
  }
  for (const item of drawOrder) spine.slotContainers[item.slotIndex].visible = item.visible;
  return result;
}

function slotColor(slotIndex: number): [number, number, number] {
  const id = slotIndex + 1;
  return [id & 255, (id >>> 8) & 255, (id >>> 16) & 255];
}

function pixelMetrics(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number) {
  let alphaPixels = 0;
  let edgePixels = 0;
  let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!pixels[(y * width + x) * 4 + 3]) continue;
    alphaPixels += 1;
    if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) edgePixels += 1;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { alphaPixels, edgePixels, pixelBounds: alphaPixels ? { minX, minY, maxX, maxY } : null };
}

async function pngArtifact(pixels: Uint8Array | Uint8ClampedArray, width: number, height: number): Promise<CaptureArtifact> {
  const bytes = encodeBrowserRgbaPng({ width, height, rgba: new Uint8ClampedArray(pixels) });
  return { mimeType: 'image/png', byteLength: bytes.byteLength, sha256: await sha256(bytes), bytes };
}

async function sha256(bytes: Uint8Array | Uint8ClampedArray): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return `sha256-${[...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function omitBytes(artifact: CaptureArtifact) {
  return { mimeType: artifact.mimeType, byteLength: artifact.byteLength, sha256: artifact.sha256 };
}

function quantize(value: number): number {
  if (!Number.isFinite(value)) throw new FrameCaptureError('FRAME_CAPTURE_TRANSFORM_INVALID', String(value));
  return Math.round(value * 1_000_000) / 1_000_000;
}

function drainGlErrors(renderer: PIXI.Renderer): void {
  for (let index = 0; index < 32; index += 1) if (renderer.gl.getError() === renderer.gl.NO_ERROR) return;
  throw new FrameCaptureError('FRAME_CAPTURE_WEBGL_ERROR', 'error queue did not drain');
}

function assertGlClean(renderer: PIXI.Renderer, stage: string): void {
  const code = renderer.gl.getError();
  if (code !== renderer.gl.NO_ERROR) throw new FrameCaptureError('FRAME_CAPTURE_WEBGL_ERROR', `${stage}:${code}`);
}
