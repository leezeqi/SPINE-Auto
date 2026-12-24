import { useCallback, useEffect, useRef, useState } from 'react';
import * as PIXI from 'pixi.js';
import { captureSpineFrameWithSnapshot } from '../frame-capture/browserCapture';
import type { FrameCaptureWithSnapshot } from '../frame-capture/contracts';
import type { LoadedSpine38 } from '../spine-runtime/contracts';
import type { StaticRuntimeSet, StaticTemplate } from '../template-index/staticTemplateContracts';
import { loadTemplateRuntime, type FixedImagePlace, type RuntimeOverride, type SlotLocalTransform } from '../template-index/staticTemplateRepository';

type Spine = ReturnType<LoadedSpine38['createSpine']>;
type Frame = { animation: string; skin: string; micros: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Player = {
  loaded: LoadedSpine38; app: PIXI.Application; spine: Spine; debugOverlay: PIXI.Graphics; scale: number;
  /** The point of the character that is in the middle of the window. */
  center: { x: number; y: number };
  /** The size is the one that fits the window, not one chosen with the zoom buttons. */
  fitted: boolean;
};
type Props = {
  compact?: boolean;
  template: StaticTemplate;
  runtime: StaticRuntimeSet;
  onCapture?: (result: FrameCaptureWithSnapshot, signal: AbortSignal) => Promise<void>;
  onCaptureStateChange?: (capturing: boolean) => void;
  /** Plays a one-click reskin instead of the template's files (pages, or a rewritten skeleton and atlas); reloads when the object changes. */
  runtimeOverride?: RuntimeOverride;
  /** Moves fixed images of the loaded skeleton at once, without loading it again; the character stays where it is as long as everything is in the window. */
  imagePlaces?: FixedImagePlace[] | null;
  /** Applies live bone-local delta affine transforms to region or mesh slots (e.g. head sliders while dragging) without reloading textures. */
  slotTransforms?: readonly SlotLocalTransform[] | null;
  /** When set, the player follows this animation / play state (side-by-side previews). */
  syncAnimation?: string;
  syncPlaying?: boolean;
  onAnimationChange?: (name: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  /** Slot names temporarily hidden in this preview (e.g. weaponless comparison) without reloading textures. */
  hiddenSlotNames?: readonly string[];
  /** Live bone skeleton overlay for Step 3 rig & follow-through inspection. */
  showBones?: boolean;
  /** Live deformed triangle mesh wireframe overlay for Step 3 skinning inspection. */
  showMeshWireframe?: boolean;
  /** Optional 1:1 approved Pose Master image URL for 45%-opacity backdrop alignment check. */
  poseOverlayUrl?: string | null;
  showPoseOverlay?: boolean;
  title?: string;
};

/** The preview is drawn in the screen's own pixels: at 150 % Windows scaling one CSS pixel is 1.5 of them, and a canvas with fewer looks blurred. One that frames are captured from stays at 1. */
const screenPixels = (capturing: boolean) => (capturing ? 1 : Math.min(3, Math.max(1, window.devicePixelRatio || 1)));

const overrideIds = new WeakMap<object, number>();
let nextOverrideId = 1;
const overrideIdentity = (overrides?: object) => {
  if (!overrides) return 0;
  let id = overrideIds.get(overrides);
  if (!id) { id = nextOverrideId++; overrideIds.set(overrides, id); }
  return id;
};

const scratchMatrix = new PIXI.Matrix();

function applySlotTransforms(spine: Spine, slotTransforms?: readonly SlotLocalTransform[] | null) {
  if (!slotTransforms?.length) return;
  const slots = spine.skeleton.slots as unknown as Array<{
    getAttachment: () => { name?: string } | null;
    bone: { matrix: PIXI.Matrix };
    currentSprite?: PIXI.Sprite | null;
    currentMesh?: PIXI.SimpleMesh | null;
  }>;
  for (const { slot: slotIndex, attachment: wantedName, affine: [m0, m1, m2, m3, m4, m5] } of slotTransforms) {
    const slot = slots[slotIndex];
    const container = spine.slotContainers[slotIndex] as unknown as { transform: { setFromMatrix: (matrix: PIXI.Matrix) => void } } | undefined;
    if (!slot || !container || slot.getAttachment()?.name !== wantedName) continue;
    const { a: ba, b: bb, c: bc, d: bd, tx: btx, ty: bty } = slot.bone.matrix;
    const c0 = ba * m0 + bc * m3, c1 = ba * m1 + bc * m4, c2 = ba * m2 + bc * m5 + btx;
    const c3 = bb * m0 + bd * m3, c4 = bb * m1 + bd * m4, c5 = bb * m2 + bd * m5 + bty;
    if (slot.currentMesh && slot.currentMesh.visible !== false && slot.currentMesh.renderable !== false) {
      const det = ba * bd - bc * bb;
      if (!Number.isFinite(det) || Math.abs(det) < 1e-8) continue;
      const i0 = bd / det, i1 = -bc / det, i2 = (bc * bty - bd * btx) / det;
      const i3 = -bb / det, i4 = ba / det, i5 = (bb * btx - ba * bty) / det;
      const w0 = c0 * i0 + c1 * i3, w1 = c0 * i1 + c1 * i4, w2 = c0 * i2 + c1 * i5 + c2;
      const w3 = c3 * i0 + c4 * i3, w4 = c3 * i1 + c4 * i4, w5 = c3 * i2 + c4 * i5 + c5;
      const verts = slot.currentMesh.vertices;
      if (verts) {
        for (let idx = 0; idx + 1 < verts.length; idx += 2) {
          const vx = verts[idx], vy = verts[idx + 1];
          verts[idx] = w0 * vx + w1 * vy + w2;
          verts[idx + 1] = w3 * vx + w4 * vy + w5;
        }
        slot.currentMesh.geometry.getBuffer('aVertexPosition').update();
      }
    } else if (slot.currentSprite) {
      scratchMatrix.set(c0, c3, c1, c4, c2, c5);
      container.transform.setFromMatrix(scratchMatrix);
    }
  }
}

function pose(spine: Spine, frame: Frame, duration: number, hiddenSlots?: ReadonlySet<string>, slotTransforms?: readonly SlotLocalTransform[] | null) {
  spine.state.clearTracks(); if (frame.skin) spine.skeleton.setSkinByName(frame.skin);
  spine.skeleton.setToSetupPose(); spine.state.setAnimation(0, frame.animation, false); spine.state.update(Math.max(0, Math.min(frame.micros / 1e6, duration)));
  spine.state.apply(spine.skeleton);
  if (hiddenSlots?.size) {
    for (const slot of spine.skeleton.slots) {
      if (hiddenSlots.has(slot.data.name)) slot.setAttachment(null as never);
    }
  }
  spine.skeleton.updateWorldTransform(); spine.update(0);
  applySlotTransforms(spine, slotTransforms);
}
/** The box the posed character fills, in its own units. */
function poseBox(spine: Spine): Box | null {
  // pixi measures bending parts (meshes) the way they were last drawn, unless it is told that they have changed.
  for (const slot of spine.skeleton.slots as unknown as Array<{ currentMesh?: PIXI.SimpleMesh | null }>) slot.currentMesh?.geometry.getBuffer('aVertexPosition').update();
  spine.scale.set(1); spine.position.set(0);
  const { left, top, right, bottom } = spine.getLocalBounds();
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}
/** The box that holds the character all through the animation. Leaves the character posed at its end. */
function animationBox(spine: Spine, frame: Frame, duration: number, slotTransforms?: readonly SlotLocalTransform[] | null): Box | null {
  const steps = Math.max(1, Math.min(60, Math.ceil(duration * 30)));
  let whole: Box | null = null;
  for (let step = 0; step <= steps; step += 1) {
    pose(spine, { ...frame, micros: duration * 1e6 * step / steps }, duration, undefined, slotTransforms);
    const box = poseBox(spine);
    if (box) whole = whole ? { left: Math.min(whole.left, box.left), top: Math.min(whole.top, box.top), right: Math.max(whole.right, box.right), bottom: Math.max(whole.bottom, box.bottom) } : box;
  }
  return whole;
}
function isCutOff({ app, scale, center }: Player, box: Box) {
  const halfWidth = app.screen.width / 2 / scale, halfHeight = app.screen.height / 2 / scale;
  return box.left < center.x - halfWidth || box.right > center.x + halfWidth || box.top < center.y - halfHeight || box.bottom > center.y + halfHeight;
}

const captureMessage = (reason: unknown) => {
  const code = reason && typeof reason === 'object' && 'code' in reason ? String(reason.code) : '';
  if (code === 'revision-conflict') return '其它页面已更新这个项目。请读取最新状态后再截取。';
  if (code === 'storage-quota') return '浏览器存储空间不足，当前帧没有保存。释放空间后可重试。';
  if (code === 'storage-failure') return '浏览器存储操作失败，当前帧没有保存。请重试。';
  if (code.startsWith('FRAME_CAPTURE_')) return '当前画面未能完整截取，请检查资源后重试。';
  return reason instanceof Error && reason.message ? reason.message : '当前帧未能保存，请重试。';
};

export function TemplateSpinePlayer({ template, runtime, onCapture, onCaptureStateChange, compact = false, runtimeOverride, imagePlaces, slotTransforms, syncAnimation, syncPlaying, onAnimationChange, onPlayingChange, hiddenSlotNames, showBones = false, showMeshWireframe = false, poseOverlayUrl = null, showPoseOverlay = false, title = '原角色预览' }: Props) {
  const canvas = useRef<HTMLCanvasElement | null>(null), stage = useRef<HTMLDivElement | null>(null), player = useRef<Player | null>(null);
  const cursor = useRef({ animation: '', skin: '', micros: 0 }), playingRef = useRef(false), lifetime = useRef<AbortSignal | null>(null);
  const captureAbort = useRef<AbortController | null>(null), capturePromise = useRef<Promise<void> | null>(null), captureSequence = useRef(0);
  const onCaptureRef = useRef(onCapture), onCaptureStateRef = useRef(onCaptureStateChange);
  onCaptureRef.current = onCapture; onCaptureStateRef.current = onCaptureStateChange;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading'), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [animation, setAnimation] = useState(''), [skin, setSkin] = useState(''), [micros, setMicros] = useState(0), [seconds, setSeconds] = useState('0.000000');
  const [timeError, setTimeError] = useState(''), [playing, setPlaying] = useState(false), [zoom, setZoom] = useState(1), [background, setBackground] = useState('checker');
  const [capturing, setCapturing] = useState(false), [captureError, setCaptureError] = useState(''), [captureNotice, setCaptureNotice] = useState('');
  const duration = runtime.animations.find(item => item.name === animation)?.durationMicros ?? 0;
  const canvasIdentity = `${template.templateId}:${runtime.runtimeSetId}:${retry}:${overrideIdentity(runtimeOverride)}`;
  const runtimeOverrideRef = useRef(runtimeOverride); runtimeOverrideRef.current = runtimeOverride;
  const hiddenSlotsKey = hiddenSlotNames?.length ? hiddenSlotNames.join('\0') : '';
  const hiddenSlotsRef = useRef<ReadonlySet<string>>(new Set());
  hiddenSlotsRef.current = hiddenSlotNames?.length ? new Set(hiddenSlotNames) : new Set();
  const slotTransformsRef = useRef<readonly SlotLocalTransform[] | null>(null);
  slotTransformsRef.current = slotTransforms ?? null;
  const overlayFlagsRef = useRef({ showBones, showMeshWireframe });
  overlayFlagsRef.current = { showBones, showMeshWireframe };

  // The camera is set for a whole animation and then stands still. Centring every frame by its own outline made the
  // character drift about: an arm or a ribbon going out to one side pushed everything else to the other.
  const render = useCallback((fit: boolean | 'when-cut-off' = false, scale?: number) => {
    const current = player.current; if (!current) return;
    const { loaded, app, spine } = current, frame = cursor.current, track = loaded.data.findAnimation(frame.animation); if (!track) return;
    let box = fit === true || (fit && current.fitted) ? animationBox(spine, frame, track.duration, slotTransformsRef.current) : null;
    if (box && fit === 'when-cut-off' && !isCutOff(current, box)) box = null;
    pose(spine, frame, track.duration, hiddenSlotsRef.current, slotTransformsRef.current);
    if (box) {
      const fitting = Math.min((app.screen.width - 48) / (box.right - box.left), (app.screen.height - 48) / (box.bottom - box.top));
      // Only ever smaller while something is being adjusted: a picture that grows and shrinks with every step is hard to look at.
      current.scale = fit === true ? fitting : Math.min(current.scale, fitting);
    }
    if (scale !== undefined) {
      current.scale = scale;
      // Zooming goes to where the character is now: in an animation that travels, the middle of it may be empty.
      box = poseBox(spine);
    }
    if (fit === true || scale !== undefined) current.fitted = scale === undefined;
    if (box) current.center = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    current.scale = Math.max(.01, Math.min(8, current.scale)); spine.scale.set(current.scale);
    spine.position.set(app.screen.width / 2 - current.center.x * current.scale, app.screen.height / 2 - current.center.y * current.scale);
    const { debugOverlay } = current;
    debugOverlay.clear();
    debugOverlay.position.copyFrom(spine.position);
    debugOverlay.scale.set(current.scale);
    const invScale = 1 / Math.max(0.05, current.scale);
    if (overlayFlagsRef.current.showMeshWireframe) {
      debugOverlay.lineStyle(1 * invScale, 0x22d3ee, 0.62);
      const slotsAny = spine.skeleton.slots as unknown as Array<{ data: { index: number }; currentMesh?: { vertices?: Float32Array; indices?: Uint16Array; visible?: boolean } | null }>;
      for (const sl of slotsAny) {
        if (!spine.slotContainers[sl.data.index]?.visible) continue;
        const cm = sl.currentMesh;
        const verts = cm?.vertices;
        const indices = cm?.indices;
        if (!cm || cm.visible === false || !verts || !indices) continue;
        for (let t = 0; t + 2 < indices.length; t += 3) {
          const i0 = indices[t] * 2, i1 = indices[t + 1] * 2, i2 = indices[t + 2] * 2;
          debugOverlay.moveTo(verts[i0], verts[i0 + 1]);
          debugOverlay.lineTo(verts[i1], verts[i1 + 1]);
          debugOverlay.lineTo(verts[i2], verts[i2 + 1]);
          debugOverlay.lineTo(verts[i0], verts[i0 + 1]);
        }
      }
    }
    if (overlayFlagsRef.current.showBones) {
      const bonesAny = spine.skeleton.bones as unknown as Array<{ data: { length: number }; matrix: { a: number; b: number; tx: number; ty: number } }>;
      for (const b of bonesAny) {
        const x0 = b.matrix.tx, y0 = b.matrix.ty;
        const len = Math.max(4, b.data.length || 0);
        const x1 = x0 + b.matrix.a * len;
        const y1 = y0 + b.matrix.b * len;
        debugOverlay.lineStyle(1.4 * invScale, 0xfbbf24, 0.88);
        debugOverlay.moveTo(x0, y0);
        debugOverlay.lineTo(x1, y1);
        debugOverlay.beginFill(0xfef08a, 0.92);
        debugOverlay.drawCircle(x0, y0, 2.4 * invScale);
        debugOverlay.endFill();
      }
    }
    app.renderer.render(app.stage, { clear: true }); setZoom(current.scale);
  }, []);

  useEffect(() => {
    const controller = new AbortController(); let owned: Player | null = null, observer: ResizeObserver | null = null, disposed = false;
    lifetime.current = controller.signal; setStatus('loading'); setError(''); setCaptureError(''); setCaptureNotice(''); setPlaying(false); playingRef.current = false;
    const dispose = () => {
      if (disposed) return; disposed = true;
      if (owned) { if (player.current === owned) player.current = null; owned.debugOverlay.destroy(); owned.spine.destroy({ children: true }); owned.app.destroy(false, { children: false, texture: false, baseTexture: false }); owned.loaded.dispose(); }
    };
    const open = async () => {
      const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId, controller.signal, runtimeOverrideRef.current); if (controller.signal.aborted) { loaded.dispose(); return; }
      let app: PIXI.Application | null = null;
      try {
        const width = Math.max(1, stage.current?.clientWidth ?? 720), height = Math.max(1, stage.current?.clientHeight ?? 500);
        app = new PIXI.Application({ view: canvas.current!, width, height, antialias: true, backgroundAlpha: 0, preserveDrawingBuffer: true, resolution: screenPixels(Boolean(onCaptureRef.current)) }); app.stop();
        const spine = loaded.createSpine(); spine.autoUpdate = false;
        const inert = spine as unknown as { eventMode: string; interactiveChildren: boolean; isInteractive: () => boolean };
        inert.eventMode = 'none'; inert.interactiveChildren = false; inert.isInteractive = () => false; app.stage.eventMode = 'none'; app.stage.interactiveChildren = false;
        const debugOverlay = new PIXI.Graphics();
        app.stage.addChild(spine as unknown as PIXI.DisplayObject);
        app.stage.addChild(debugOverlay);
        owned = { loaded, app, spine, debugOverlay, scale: 1, center: { x: 0, y: 0 }, fitted: true }; player.current = owned;
        const firstAnimation = loaded.index.animations[0]?.name ?? '', firstSkin = loaded.index.skins[0]?.name ?? ''; if (!firstAnimation) throw new Error('运行资源没有可播放的动作。');
        cursor.current = { animation: firstAnimation, skin: firstSkin, micros: 0 }; setAnimation(firstAnimation); setSkin(firstSkin); setMicros(0); setSeconds('0.000000'); setTimeError(''); render(true); setStatus('ready');
        observer = new ResizeObserver(() => { if (controller.signal.aborted || !owned || !stage.current || stage.current.clientWidth < 1 || stage.current.clientHeight < 1) return; owned.app.renderer.resolution = screenPixels(Boolean(onCaptureRef.current)); owned.app.renderer.resize(stage.current.clientWidth, stage.current.clientHeight); render(true); });
        if (stage.current) observer.observe(stage.current);
      } catch (reason) {
        if (owned) { owned.spine.destroy({ children: true }); player.current = null; owned = null; }
        app?.destroy(false, { children: false, texture: false, baseTexture: false }); loaded.dispose(); throw reason;
      }
    };
    void open().catch(reason => { if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : '原角色未能加载。'); setStatus('error'); } });
    return () => {
      controller.abort(); observer?.disconnect(); playingRef.current = false; captureSequence.current += 1; captureAbort.current?.abort(); onCaptureStateRef.current?.(false);
      const pending = capturePromise.current; if (pending) void pending.then(dispose, dispose); else dispose();
    };
  }, [canvasIdentity, render]);

  useEffect(() => {
    if (!playing || status !== 'ready') return;
    let frame = 0, last = performance.now(); playingRef.current = true;
    const tick = (now: number) => {
      if (!playingRef.current) return;
      const elapsed = Math.min(100_000, Math.round((now - last) * 1000)); last = now;
      const length = runtime.animations.find(item => item.name === cursor.current.animation)?.durationMicros ?? 0;
      cursor.current.micros = length > 0 ? (cursor.current.micros + elapsed) % length : 0; setMicros(cursor.current.micros); setSeconds((cursor.current.micros / 1e6).toFixed(6)); setTimeError(''); render(); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { playingRef.current = false; cancelAnimationFrame(frame); };
  }, [playing, status, runtime, render]);

  useEffect(() => {
    const current = player.current; if (status !== 'ready' || !current || !imagePlaces) return;
    const { loaded, spine } = current;
    for (const { skin: skinIndex, slot, attachment: name, ...place } of imagePlaces) {
      const attachment = loaded.data.skins[skinIndex]?.getAttachment(slot, name);
      if (attachment && 'rotation' in attachment) Object.assign(attachment, place);
    }
    // pixi-spine places the sprite of a fixed image only when it shows another image: this makes it look again.
    for (const slot of spine.skeleton.slots as unknown as Array<{ sprites?: Record<string, { attachment: unknown }> }>) for (const sprite of Object.values(slot.sprites ?? {})) sprite.attachment = null;
    render('when-cut-off');
  }, [imagePlaces, status, render]);

  useEffect(() => {
    if (status !== 'ready') return;
    render('when-cut-off');
  }, [slotTransforms, hiddenSlotsKey, showBones, showMeshWireframe, status, render]);

  useEffect(() => {
    if (status !== 'ready' || !syncAnimation || syncAnimation === cursor.current.animation || !runtime.animations.some(item => item.name === syncAnimation)) return;
    seek({ animation: syncAnimation, micros: 0 }, true);
  }, [syncAnimation, status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (status === 'ready' && syncPlaying !== undefined && duration > 0) setPlaying(syncPlaying); }, [syncPlaying, status, duration]);

  function seek(next: Partial<typeof cursor.current>, fit = false) {
    playingRef.current = false; setPlaying(false); cursor.current = { ...cursor.current, ...next }; setMicros(cursor.current.micros); setSeconds((cursor.current.micros / 1e6).toFixed(6));
    setAnimation(cursor.current.animation); setSkin(cursor.current.skin); setTimeError(''); setCaptureNotice(''); render(fit);
  }
  function setExactSeconds(value: string, valid: boolean) {
    setSeconds(value); setCaptureNotice(''); const parsed = Number(value), exactMicros = Math.round(parsed * 1e6);
    if (!value || !valid || !Number.isFinite(parsed) || !Number.isSafeInteger(exactMicros) || parsed < 0 || exactMicros > duration) {
      setTimeError(`请输入 0 到 ${(duration / 1e6).toFixed(6)} 秒之间的时间。`); playingRef.current = false; setPlaying(false); return;
    }
    playingRef.current = false; setPlaying(false); setTimeError(''); cursor.current.micros = exactMicros; setMicros(exactMicros); render();
  }
  async function captureCurrentFrame() {
    const current = player.current, save = onCaptureRef.current, ownerSignal = lifetime.current;
    if (!current || !save || status !== 'ready' || timeError || capturing || ownerSignal?.aborted) return;
    if (!(current.app.renderer instanceof PIXI.Renderer)) { setCaptureError('当前浏览器未能提供截帧所需的 WebGL 渲染器。'); return; }
    const renderer = current.app.renderer;
    playingRef.current = false; setPlaying(false); const frozen = { ...cursor.current }, controller = new AbortController(), sequence = ++captureSequence.current;
    captureAbort.current = controller; setCapturing(true); setCaptureError(''); setCaptureNotice(''); onCaptureStateRef.current?.(true);
    const pending = (async () => {
      const result = await captureSpineFrameWithSnapshot(current.loaded, renderer, {
        schemaVersion: 'frame-capture-spec-1', templateId: template.templateId, animationName: frozen.animation,
        time: { kind: 'microseconds', value: frozen.micros }, loop: false, skinName: frozen.skin || null, hiddenSlotIndices: [],
        canvas: { width: 1024, height: 1024, padding: 48 }, includeSlotIdMap: false, framing: 'full-skeleton',
      }, controller.signal);
      controller.signal.throwIfAborted(); await save(result, controller.signal); controller.signal.throwIfAborted();
    })();
    capturePromise.current = pending;
    try { await pending; if (sequence === captureSequence.current && !ownerSignal?.aborted) setCaptureNotice('当前帧已保存。'); }
    catch (reason) { if (sequence === captureSequence.current && !ownerSignal?.aborted && !(reason instanceof DOMException && reason.name === 'AbortError')) setCaptureError(captureMessage(reason)); }
    finally {
      if (capturePromise.current === pending) capturePromise.current = null; if (captureAbort.current === controller) captureAbort.current = null;
      if (sequence === captureSequence.current && !ownerSignal?.aborted) { setCapturing(false); onCaptureStateRef.current?.(false); }
    }
  }

  return <section className={`tl-player${compact ? " wf-compact-player" : ""}`} data-template-player={status} data-capture-state={capturing ? 'capturing' : 'idle'}>
    <div className="tl-player-main"><div className="tl-toolbar">
      <span className="tl-player-title">{title}</span>
      <label>动作<select aria-label="模板动作" value={animation} disabled={status !== 'ready' || capturing} onChange={event => { seek({ animation: event.target.value, micros: 0 }, true); onAnimationChange?.(event.target.value); }}>{runtime.animations.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
      <label>皮肤<select aria-label="模板皮肤" value={skin} disabled={status !== 'ready' || capturing} onChange={event => seek({ skin: event.target.value }, true)}>{runtime.skins.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      <button className="lp-button" disabled={status !== 'ready' || duration === 0 || capturing} onClick={() => { const next = !playing; setPlaying(next); onPlayingChange?.(next); }}>{playing ? '暂停' : '播放'}</button>
      <label>背景<select aria-label="模板预览背景" value={background} onChange={event => setBackground(event.target.value)}><option value="checker">棋盘</option><option value="white">白色</option><option value="black">黑色</option></select></label>
    </div><div ref={stage} className={`tl-player-stage is-${background}`}><canvas key={canvasIdentity} ref={canvas} aria-label="原角色动作画布" />
      {showPoseOverlay && poseOverlayUrl && <img src={poseOverlayUrl} alt="1:1 同姿势母版叠印" className="tl-pose-ref-overlay" data-reskin-pose-overlay />}
      {status === 'loading' && <p className="tl-player-notice" role="status">正在加载原角色…</p>}
      {status === 'error' && <div className="tl-player-notice" role="alert"><p>此运行资源未能播放</p><p>{error}</p><button className="lp-button" onClick={() => setRetry(value => value + 1)}>重新加载角色</button></div>}
    </div><div className="tl-timeline">
      <label>时间<input type="range" aria-label="模板动作时间" min={0} max={Math.max(1, duration)} step={1000} value={micros} disabled={status !== 'ready' || capturing} onChange={event => seek({ micros: Number(event.target.value) })} /></label>
      <label className="tl-exact-time">动作时间（秒）<input type="number" aria-label="动作时间（秒）" min={0} max={duration / 1e6} step="0.000001" value={seconds} disabled={status !== 'ready' || capturing} aria-invalid={timeError ? true : undefined} onChange={event => setExactSeconds(event.target.value, event.currentTarget.validity.valid)} /></label>
      <output>{(micros / 1e6).toFixed(6)} / {(duration / 1e6).toFixed(6)} s</output>
    </div>{timeError && <p className="tl-time-error" role="alert">{timeError}</p>}
    <div className="wf-sample-controls"><button className="lp-button" disabled={status !== 'ready' || capturing} onClick={() => seek({ micros: Math.max(0, Math.round((Math.round(micros * 30 / 1e6) - 1) * 1e6 / 30)) })}>上一帧</button><label>采样帧（30 fps）<input type="number" aria-label="采样帧（30 fps）" min={0} max={Math.round(duration * 30 / 1e6)} value={Math.round(micros * 30 / 1e6)} disabled={status !== 'ready' || capturing} onChange={event => { const n=Number(event.target.value); if(Number.isFinite(n)) seek({micros:Math.max(0,Math.min(duration,Math.round(Math.round(n)*1e6/30))) }); }} /></label><button className="lp-button" disabled={status !== 'ready' || capturing} onClick={() => seek({ micros: Math.min(duration, Math.round((Math.round(micros * 30 / 1e6) + 1) * 1e6 / 30)) })}>下一帧</button></div><div className="tl-player-zoom"><button className="lp-button" aria-label="缩小角色" disabled={status !== 'ready' || capturing} onClick={() => render(false, zoom / 1.25)}>−</button><button className="lp-button" disabled={status !== 'ready' || capturing} onClick={() => render(false, 1)}>100%</button><button className="lp-button" aria-label="放大角色" disabled={status !== 'ready' || capturing} onClick={() => render(false, zoom * 1.25)}>＋</button><button className="lp-button" disabled={status !== 'ready' || capturing} onClick={() => render(true)}>适合窗口</button><output>{Math.round(zoom * 100)}%</output></div>
    {onCapture && <div className="tfr-capture-row"><button className="lp-button lp-primary" type="button" disabled={status !== 'ready' || capturing || !!timeError} onClick={() => void captureCurrentFrame()}>{capturing ? '正在截取并保存…' : compact ? '加入当前帧' : '截取当前帧'}</button><p>截取仅保存当前画面，不发送生图请求。</p></div>}
    {captureError && <p className="lp-error" role="alert">{captureError}</p>}{captureNotice && <p className="tfr-success" role="status">{captureNotice}</p>}
    </div><aside className="tl-player-details"><h2>{title}</h2><p>{template.templateKey}</p><dl><dt>骨骼版本</dt><dd>Spine 3.8.75</dd><dt>动作</dt><dd>{runtime.animations.length} 个</dd><dt>皮肤</dt><dd>{runtime.skins.length} 个</dd><dt>图集页</dt><dd>{runtime.pages.length} 页</dd><dt>原件</dt><dd>{runtime.parts.length} 个</dd></dl><p>{onCapture ? '选择动作、皮肤和精确时间，再保存当前画面。' : '这里的播放时间只用于浏览。生成参考帧需在项目中单独选择并保存。'}</p>{runtime.issues.length > 0 && <p className="tl-error">{runtime.issues.join('；')}</p>}</aside>
  </section>;
}
