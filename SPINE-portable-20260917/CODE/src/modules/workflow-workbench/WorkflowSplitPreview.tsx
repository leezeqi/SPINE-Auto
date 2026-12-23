import { useEffect, useRef } from 'react';
import type { PixelCandidate, PixelSource } from '../workflow-pixels';

/** Compose actual candidate masks in source coordinates; source alpha is applied once. */
export function WorkflowSplitPreview({ source, candidates, showWhole = false }: { source: PixelSource; candidates: PixelCandidate[]; showWhole?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const { width, height } = source.sourceKey;
    node.width = width; node.height = height;
    const rgba = new Uint8ClampedArray(source.rgba);
    const mask = new Uint8Array(width * height);
    for (const candidate of candidates) {
      for (let y = 0; y < candidate.rect.height; y++) for (let x = 0; x < candidate.rect.width; x++) {
        const target = (y + candidate.rect.y) * width + x + candidate.rect.x;
        mask[target] = Math.max(mask[target], candidate.mask.data[y * candidate.rect.width + x]);
      }
    }
    if (!showWhole) for (let i = 0; i < mask.length; i++) rgba[i * 4 + 3] = Math.round(rgba[i * 4 + 3] * mask[i] / 255);
    node.getContext('2d')?.putImageData(new ImageData(rgba, width, height), 0, 0);
  }, [source, candidates, showWhole]);
  return <canvas ref={canvas} aria-label="去背拆分实际像素预览" />;
}
