// Pure 2D canvas viewport fed by the single shared WebGL renderer (no per-viewport WebGL context).
import { useEffect, useRef, useState } from 'react';
import type { RigProfile } from '../../core/rig/types.ts';
import { computeAnimationBounds, loadStudioSpine, poseSpineAt, type LoadedStudioSpine } from '../spine/runtime.ts';
import { renderSpineToContext2D } from '../spine/sharedRenderer.ts';

type Props = {
  title: string;
  skelBytes: Uint8Array | null;
  atlasText: string;
  pages: Record<string, Blob>;
  animationName: string;
  rig: RigProfile | null;
  showOverlay: boolean;
  timeSec: number;
  loop: boolean;
  onDuration?: (dur: number) => void;
};

export function SpineViewport({
  title,
  skelBytes,
  atlasText,
  pages,
  animationName,
  rig,
  showOverlay,
  timeSec,
  loop,
  onDuration,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedRef = useRef<{ loaded: LoadedStudioSpine; spine: ReturnType<LoadedStudioSpine['createSpine']> } | null>(null);
  const boundsRef = useRef<{ left: number; top: number; right: number; bottom: number }>({ left: -100, top: -180, right: 100, bottom: 20 });
  const animRef = useRef(animationName);
  const rigRef = useRef(rig);
  const overlayRef = useRef(showOverlay);
  const loopRef = useRef(loop);
  const timeRef = useRef(timeSec);
  const onDurationRef = useRef(onDuration);
  animRef.current = animationName;
  rigRef.current = rig;
  overlayRef.current = showOverlay;
  loopRef.current = loop;
  timeRef.current = timeSec;
  onDurationRef.current = onDuration;

  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const drawFrame = (t: number) => {
    const inst = loadedRef.current;
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!inst || !host || !canvas) return;
    const w = Math.max(120, host.clientWidth || 420);
    const h = Math.max(120, host.clientHeight || 360);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const animName = animRef.current;
    const animData = inst.loaded.data.findAnimation(animName);
    const dur = Math.max(0.05, animData?.duration ?? 0.05);
    const wrapped = loopRef.current && dur > 0.05 ? ((t % dur) + dur) % dur : Math.max(0, Math.min(dur, t));
    poseSpineAt(inst.spine, animName, wrapped, dur);

    const b = boundsRef.current;
    const pad = 28;
    const scale = Math.max(0.05, Math.min(6, Math.min((w - pad * 2) / Math.max(10, b.right - b.left), (h - pad * 2) / Math.max(10, b.bottom - b.top))));
    const cx = (b.left + b.right) / 2;
    const cy = (b.top + b.bottom) / 2;

    inst.spine.scale.set(scale);
    inst.spine.position.set(w / 2 - cx * scale, h / 2 - cy * scale);
    try {
      renderSpineToContext2D(inst.spine, ctx, w, h, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }

    const r = rigRef.current;
    if (overlayRef.current && r) {
      const sx = (wx: number) => w / 2 + (wx - cx) * scale;
      const sy = (wy: number) => h / 2 + (-wy - cy) * scale;
      const gy = sy(r.groundY);

      ctx.save();
      ctx.strokeStyle = 'rgba(45,212,191,0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
      ctx.setLineDash([]);

      const gLabel = `groundY=${r.groundY.toFixed(0)}`;
      ctx.font = '11px ui-monospace, monospace';
      const gWidth = ctx.measureText(gLabel).width + 8;
      ctx.fillStyle = 'rgba(15,23,42,0.84)';
      ctx.fillRect(8, Math.max(8, gy - 19), gWidth, 16);
      ctx.fillStyle = '#5eead4';
      ctx.fillText(gLabel, 12, Math.max(20, gy - 7));

      const bones = inst.spine.skeleton.bones;
      ctx.strokeStyle = 'rgba(96,165,250,0.72)';
      ctx.lineWidth = 1.3;
      for (const bone of bones) {
        if (!bone.parent || r.hiddenBoneIndices.includes(bone.data.index)) continue;
        ctx.beginPath();
        ctx.moveTo(sx(bone.parent.worldX), sy(bone.parent.worldY));
        ctx.lineTo(sx(bone.worldX), sy(bone.worldY));
        ctx.stroke();
      }

      const core = new Set(Object.values(r.roles).filter((v): v is number => typeof v === 'number'));
      for (const bone of bones) {
        if (r.hiddenBoneIndices.includes(bone.data.index)) continue;
        const anchor = r.anchors.find((a) => a.boneIndex === bone.data.index);
        if (!core.has(bone.data.index) && !anchor) continue;
        const px = sx(bone.worldX);
        const py = sy(bone.worldY);
        ctx.fillStyle = anchor ? '#f43f5e' : '#38bdf8';
        ctx.beginPath();
        ctx.arc(px, py, anchor ? 4.5 : 2.8, 0, Math.PI * 2);
        ctx.fill();
        if (anchor) {
          ctx.font = '10px ui-monospace, monospace';
          const tw = ctx.measureText(anchor.name).width + 8;
          ctx.fillStyle = 'rgba(15,23,42,0.84)';
          ctx.fillRect(px + 6, py - 8, tw, 15);
          ctx.fillStyle = '#fda4af';
          ctx.fillText(anchor.name, px + 10, py + 3);
        }
      }
      ctx.restore();
    }
  };

  useEffect(() => {
    if (!skelBytes || !atlasText || !Object.keys(pages).length) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    const disposePrev = () => {
      if (loadedRef.current) {
        loadedRef.current.spine.destroy({ children: true });
        loadedRef.current.loaded.dispose();
        loadedRef.current = null;
      }
    };
    disposePrev();

    loadStudioSpine(skelBytes, atlasText, pages)
      .then((loaded) => {
        if (cancelled) {
          loaded.dispose();
          return;
        }
        const spine = loaded.createSpine();
        spine.autoUpdate = false;
        loadedRef.current = { loaded, spine };
        const anim = loaded.data.findAnimation(animRef.current) ?? loaded.data.animations[0];
        if (anim) {
          boundsRef.current = computeAnimationBounds(spine, anim.name, Math.max(0.05, anim.duration));
          onDurationRef.current?.(anim.duration);
        }
        drawFrame(timeRef.current);
        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      });

    const ro = new ResizeObserver(() => drawFrame(timeRef.current));
    if (hostRef.current) ro.observe(hostRef.current);

    return () => {
      cancelled = true;
      ro.disconnect();
      disposePrev();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skelBytes, atlasText, pages]);

  useEffect(() => {
    const inst = loadedRef.current;
    if (!inst) return;
    const anim = inst.loaded.data.findAnimation(animationName);
    if (anim) {
      boundsRef.current = computeAnimationBounds(inst.spine, anim.name, Math.max(0.05, anim.duration));
      onDurationRef.current?.(anim.duration);
    }
    drawFrame(timeSec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animationName, showOverlay, rig, loop]);

  useEffect(() => {
    drawFrame(timeSec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeSec]);

  return (
    <div className="ms-viewport">
      <div className="ms-viewport-head">
        <span>{title}</span>
        <span className="ms-badge-muted">{animationName || '—'}</span>
      </div>
      <div className="ms-canvas-wrap" ref={hostRef}>
        <canvas ref={canvasRef} className="ms-canvas" />
        {loading && <div className="ms-canvas-tip">正在加载骨架…</div>}
        {error && <div className="ms-canvas-err">{error}</div>}
        {!loading && !error && !skelBytes && <div className="ms-canvas-tip">等待加载角色</div>}
      </div>
    </div>
  );
}
