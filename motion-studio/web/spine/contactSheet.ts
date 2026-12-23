// Dual-layer contact-sheet renderer reusing the single shared WebGL renderer.
import type { RigProfile } from '../../core/rig/types.ts';
import { computeAnimationBounds, loadStudioSpine, poseSpineAt, type LoadedStudioSpine } from './runtime.ts';
import { renderSpineToContext2D } from './sharedRenderer.ts';

export type ContactSheetRequest = {
  skelBytes: Uint8Array;
  atlasText: string;
  pages: Record<string, Blob>;
  animationName: string;
  rig: RigProfile;
  frameCount?: number;
  title?: string;
  compareLabel?: string;
  compareSkel?: { skelBytes: Uint8Array; atlasText: string; pages: Record<string, Blob>; animationName: string; rig: RigProfile };
  compareVideoFrames?: Array<{ time: number; dataUrl: string }>;
};

async function drawImageFromUrl(ctx: CanvasRenderingContext2D, url: string, x: number, y: number, w: number, h: number): Promise<void> {
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error('对比图加载失败'));
    img.src = url;
  });
  const scale = Math.min(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function renderCellFrames(
  loaded: LoadedStudioSpine,
  animName: string,
  frameCount: number,
  cellW: number,
  cellH: number,
  rig: RigProfile,
  drawOverlay: boolean,
): { cells: Array<{ time: number; canvas: HTMLCanvasElement }>; duration: number } {
  const animData = loaded.data.findAnimation(animName);
  const duration = Math.max(0.05, animData?.duration ?? 0.05);
  const spine = loaded.createSpine();
  spine.autoUpdate = false;

  const bounds = computeAnimationBounds(spine, animName, duration);
  const pad = 20;
  const scale = Math.max(0.05, Math.min((cellW - pad * 2) / (bounds.right - bounds.left), (cellH - pad * 2) / (bounds.bottom - bounds.top)));
  const cx = (bounds.left + bounds.right) / 2;
  const cy = (bounds.top + bounds.bottom) / 2;

  const weaponIdx = rig.roles.weapon_tip ?? rig.roles.weapon_root;
  const weaponTrail: Array<{ x: number; y: number }> = [];
  const cells: Array<{ time: number; canvas: HTMLCanvasElement }> = [];

  const scratch = document.createElement('canvas');
  scratch.width = cellW;
  scratch.height = cellH;
  const scratchCtx = scratch.getContext('2d')!;

  try {
    for (let i = 0; i < frameCount; i += 1) {
      const t = frameCount === 1 ? 0 : (duration * i) / (frameCount - 1);
      poseSpineAt(spine, animName, t, duration);
      spine.scale.set(scale);
      spine.position.set(cellW / 2 - cx * scale, cellH / 2 - cy * scale);
      renderSpineToContext2D(spine, scratchCtx, cellW, cellH, true);

      const out = document.createElement('canvas');
      out.width = cellW;
      out.height = cellH;
      const ctx = out.getContext('2d')!;
      ctx.fillStyle = drawOverlay ? '#111622' : '#1b2230';
      ctx.fillRect(0, 0, cellW, cellH);

      const toScreenX = (wx: number) => cellW / 2 + (wx - cx) * scale;
      const toScreenY = (wy: number) => cellH / 2 + (-wy - cy) * scale;
      const groundSY = toScreenY(rig.groundY);
      ctx.strokeStyle = drawOverlay ? '#2dd4bf' : 'rgba(148,163,184,0.3)';
      ctx.lineWidth = drawOverlay ? 1.5 : 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(0, groundSY);
      ctx.lineTo(cellW, groundSY);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.drawImage(scratch, 0, 0);

      if (drawOverlay) {
        const bones = spine.skeleton.bones;
        if (weaponIdx !== undefined && bones[weaponIdx]) {
          const wb = bones[weaponIdx];
          weaponTrail.push({ x: toScreenX(wb.worldX), y: toScreenY(wb.worldY) });
        }
        if (weaponTrail.length >= 2) {
          ctx.strokeStyle = '#f59e0b';
          ctx.lineWidth = 2;
          ctx.beginPath();
          weaponTrail.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(96,165,250,0.85)';
        ctx.lineWidth = 1.5;
        for (const b of bones) {
          if (!b.parent || rig.hiddenBoneIndices.includes(b.data.index)) continue;
          ctx.beginPath();
          ctx.moveTo(toScreenX(b.parent.worldX), toScreenY(b.parent.worldY));
          ctx.lineTo(toScreenX(b.worldX), toScreenY(b.worldY));
          ctx.stroke();
        }
        const coreSet = new Set(Object.values(rig.roles).filter((v): v is number => typeof v === 'number'));
        for (const b of bones) {
          if (rig.hiddenBoneIndices.includes(b.data.index)) continue;
          const isAnchor = rig.anchors.some((a) => a.boneIndex === b.data.index);
          if (!coreSet.has(b.data.index) && !isAnchor) continue;
          ctx.fillStyle = isAnchor ? '#f43f5e' : '#38bdf8';
          ctx.beginPath();
          ctx.arc(toScreenX(b.worldX), toScreenY(b.worldY), isAnchor ? 4 : 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(15,23,42,0.82)';
        ctx.fillRect(4, Math.max(24, groundSY - 16), 74, 14);
        ctx.fillStyle = '#5eead4';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(`groundY=${rig.groundY.toFixed(0)}`, 7, Math.max(34, groundSY - 6));
      }

      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(4, 4, 88, 17);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText(`#${i + 1} ${t.toFixed(2)}s`, 9, 16);
      cells.push({ time: t, canvas: out });
    }
  } finally {
    spine.destroy({ children: true });
  }
  return { cells, duration };
}

export async function renderDiagnosticContactSheet(req: ContactSheetRequest): Promise<string> {
  const frameCount = Math.max(4, Math.min(8, req.frameCount ?? 6));
  const cellW = 200;
  const cellH = 220;
  const headerH = 28;
  const hasCompare = Boolean(req.compareSkel || req.compareVideoFrames?.length);
  const rows = hasCompare ? 3 : 2;
  const canvas = document.createElement('canvas');
  canvas.width = frameCount * cellW;
  canvas.height = rows * (cellH + headerH);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b101a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const mainLoaded = await loadStudioSpine(req.skelBytes, req.atlasText, req.pages);
  try {
    const clean = renderCellFrames(mainLoaded, req.animationName, frameCount, cellW, cellH, req.rig, false);
    const diag = renderCellFrames(mainLoaded, req.animationName, frameCount, cellW, cellH, req.rig, true);

    const drawRowHeader = (rowIdx: number, text: string, color: string) => {
      const y = rowIdx * (cellH + headerH);
      ctx.fillStyle = '#141b2b';
      ctx.fillRect(0, y, canvas.width, headerH);
      ctx.fillStyle = color;
      ctx.font = 'bold 13px system-ui, sans-serif';
      ctx.fillText(text, 10, y + 19);
    };

    let row = 0;
    if (req.compareSkel) {
      drawRowHeader(row, `对照：${req.compareLabel || req.compareSkel.animationName}`, '#a78bfa');
      const cmpLoaded = await loadStudioSpine(req.compareSkel.skelBytes, req.compareSkel.atlasText, req.compareSkel.pages);
      try {
        const cmp = renderCellFrames(cmpLoaded, req.compareSkel.animationName, frameCount, cellW, cellH, req.compareSkel.rig, false);
        cmp.cells.forEach((c, i) => ctx.drawImage(c.canvas, i * cellW, row * (cellH + headerH) + headerH));
      } finally {
        cmpLoaded.dispose();
      }
      row += 1;
    } else if (req.compareVideoFrames?.length) {
      drawRowHeader(row, `参考视频关键帧：${req.compareLabel || ''}`, '#f472b6');
      for (let i = 0; i < frameCount; i += 1) {
        const vf = req.compareVideoFrames[Math.min(req.compareVideoFrames.length - 1, Math.round((i / Math.max(1, frameCount - 1)) * (req.compareVideoFrames.length - 1)))];
        const x = i * cellW;
        const y = row * (cellH + headerH) + headerH;
        await drawImageFromUrl(ctx, vf.dataUrl, x, y, cellW, cellH);
        ctx.fillStyle = 'rgba(0,0,0,0.68)';
        ctx.fillRect(x + 4, y + 4, 80, 17);
        ctx.fillStyle = '#f9a8d4';
        ctx.font = '11px ui-monospace, monospace';
        ctx.fillText(`v ${vf.time.toFixed(2)}s`, x + 9, y + 16);
      }
      row += 1;
    }

    drawRowHeader(row, `${req.title || req.animationName} · 纯角色渲染 (${clean.duration.toFixed(2)}s)`, '#38bdf8');
    clean.cells.forEach((c, i) => ctx.drawImage(c.canvas, i * cellW, row * (cellH + headerH) + headerH));
    row += 1;

    drawRowHeader(row, `诊断叠加层（青虚线=地面 / 蓝线=骨骼 / 蓝点=核心骨 / 红点=SA挂点 / 橙线=武器轨迹）`, '#2dd4bf');
    diag.cells.forEach((c, i) => ctx.drawImage(c.canvas, i * cellW, row * (cellH + headerH) + headerH));
  } finally {
    mainLoaded.dispose();
  }

  return canvas.toDataURL('image/jpeg', 0.86);
}
