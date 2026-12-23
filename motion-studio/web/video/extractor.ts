// Pure browser <video> + <canvas> frame extractor (zero ffmpeg dependency).
export type ExtractedVideoFrame = {
  time: number; // relative to clip start (seconds)
  dataUrl: string;
};

export type VideoExtractResult = {
  duration: number;
  clipDuration: number;
  frames: ExtractedVideoFrame[];
  contactSheetDataUrl: string;
};

async function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  if (Math.abs(video.currentTime - timeSec) < 0.01) return;
  await new Promise<void>((resolve, reject) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      resolve();
    };
    const onErr = () => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      reject(new Error('视频寻帧失败'));
    };
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onErr);
    video.currentTime = Math.max(0, Math.min(video.duration, timeSec));
  });
}

export async function extractVideoFrames(
  file: File,
  options: { startSec?: number; endSec?: number; sampleCount?: number } = {},
): Promise<VideoExtractResult> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('浏览器无法解码此视频格式，请使用 MP4 (H.264) 或 WebM'));
    });

    const totalDur = Math.max(0.1, video.duration || 1);
    const startSec = Math.max(0, Math.min(totalDur - 0.1, options.startSec ?? 0));
    const endSec = Math.max(startSec + 0.1, Math.min(totalDur, options.endSec ?? Math.min(totalDur, startSec + 6)));
    const clipDuration = endSec - startSec;
    const sampleCount = Math.max(4, Math.min(12, options.sampleCount ?? 8));

    const maxW = 280;
    const scale = Math.min(1, maxW / Math.max(1, video.videoWidth));
    const w = Math.max(64, Math.round(video.videoWidth * scale));
    const h = Math.max(64, Math.round(video.videoHeight * scale));
    const grab = document.createElement('canvas');
    grab.width = w;
    grab.height = h;
    const gctx = grab.getContext('2d')!;

    const frames: ExtractedVideoFrame[] = [];
    for (let i = 0; i < sampleCount; i += 1) {
      const rel = sampleCount === 1 ? 0 : (clipDuration * i) / (sampleCount - 1);
      await seekVideo(video, startSec + rel);
      gctx.drawImage(video, 0, 0, w, h);
      frames.push({ time: Number(rel.toFixed(2)), dataUrl: grab.toDataURL('image/jpeg', 0.82) });
    }

    // Compose 4-column timestamped contact sheet for gpt-6.3-astra vision analysis.
    const cols = Math.min(4, frames.length);
    const rows = Math.ceil(frames.length / cols);
    const sheet = document.createElement('canvas');
    sheet.width = cols * w;
    sheet.height = rows * h;
    const sctx = sheet.getContext('2d')!;
    sctx.fillStyle = '#090d16';
    sctx.fillRect(0, 0, sheet.width, sheet.height);

    for (let i = 0; i < frames.length; i += 1) {
      const img = new Image();
      await new Promise<void>((res) => { img.onload = () => res(); img.src = frames[i].dataUrl; });
      const cx = (i % cols) * w;
      const cy = Math.floor(i / cols) * h;
      sctx.drawImage(img, cx, cy, w, h);
      sctx.fillStyle = 'rgba(0,0,0,0.72)';
      sctx.fillRect(cx + 4, cy + 4, 86, 18);
      sctx.fillStyle = '#fde68a';
      sctx.font = 'bold 11px ui-monospace, monospace';
      sctx.fillText(`#${i + 1} ${frames[i].time.toFixed(2)}s`, cx + 9, cy + 17);
    }

    return {
      duration: totalDur,
      clipDuration,
      frames,
      contactSheetDataUrl: sheet.toDataURL('image/jpeg', 0.84),
    };
  } finally {
    video.src = '';
    URL.revokeObjectURL(url);
  }
}
