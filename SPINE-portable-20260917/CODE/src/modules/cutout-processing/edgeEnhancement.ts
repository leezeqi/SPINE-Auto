import { inRange, integerInRange, regionEnabled, validateColor } from './core.ts';
import { nearTransparentAlpha } from './morphology.ts';
import type { ApplyCutoutStagesInput, CutoutStage, Raster } from './types.ts';

type Enhancement = Extract<CutoutStage, { id: 'chroma-edge-despill' | 'edge-sharpen' }>;

/** Necessary pure-pixel ports; source functions and active callers are frozen in assets/project/cutout-edge-sources. */
export function applyEdgeEnhancement(output: Raster, stage: Enhancement, input: ApplyCutoutStagesInput): void {
  if (stage.id === 'edge-sharpen') {
    const factor = inRange(stage.factor, 0, 10, 'edge-sharpen.factor');
    if (!factor) return;
    // miniPaint ImageFilters.Sharpen -> ConvolutionFilter: preserveAlpha=true,
    // center-coordinate border clamping, truncation after the complete RGB sum.
    const matrix = [-factor / 16, -factor / 8, -factor / 16, -factor / 8, factor * .75 + 1, -factor / 8, -factor / 16, -factor / 8, -factor / 16];
    const before = new Uint8ClampedArray(output.rgba);
    for (let y = 0; y < output.height; y++) for (let x = 0; x < output.width; x++) {
      const p = y * output.width + x, offset = p * 4;
      if (!regionEnabled(input.roiMask, p) || input.keepMask?.[p]) continue;
      for (let c = 0; c < 3; c++) {
        let sum = 0, k = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const sy = y + dy < 0 || y + dy >= output.height ? y : y + dy;
          const sx = x + dx < 0 || x + dx >= output.width ? x : x + dx;
          sum += matrix[k++]! * before[(sy * output.width + sx) * 4 + c]!;
        }
        output.rgba[offset + c] = Math.max(0, Math.min(255, Math.trunc(sum)));
      }
    }
    return;
  }
  validateColor(stage.color, 'chroma-edge-despill.color');
  integerInRange(stage.boundaryRadius, 1, 16, 'chroma-edge-despill.boundaryRadius');
  integerInRange(stage.luminanceLimit, 0, 255, 'chroma-edge-despill.luminanceLimit');
  integerInRange(stage.strength, 0, 100, 'chroma-edge-despill.strength');
  const [kr, kg, kb] = stage.color;
  const magenta = kr >= kg + 60 && kb >= kg + 60;
  const green = kg >= Math.max(kr, kb) + 60;
  if ((!magenta && !green) || !stage.strength) return;
  // spritebrew despillChromaEdges: Chebyshev ring, luminance gate, visible
  // alpha (including partially transparent pixels), then excess subtraction.
  const boundary = nearTransparentAlpha(output.rgba, output.width, output.height, stage.boundaryRadius);
  const strength = stage.strength / 100;
  for (let p = 0; p < boundary.length; p++) {
    const i = p * 4;
    if (!boundary[p] || !output.rgba[i + 3] || !regionEnabled(input.roiMask, p) || input.keepMask?.[p]) continue;
    const r = output.rgba[i]!, g = output.rgba[i + 1]!, b = output.rgba[i + 2]!;
    if (.299 * r + .587 * g + .114 * b > stage.luminanceLimit) continue;
    if (magenta) {
      const excess = Math.max(0, Math.min(r, b) - g) * strength;
      output.rgba[i] = r - excess; output.rgba[i + 2] = b - excess;
    } else output.rgba[i + 1] = g - Math.max(0, g - Math.max(r, b)) * strength;
  }
}
