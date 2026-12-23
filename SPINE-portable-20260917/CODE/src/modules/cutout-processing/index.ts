import {
  applyRemoveMask,
  restoreProtection,
  sampledAverage,
  validateMask,
  validateRaster,
  validateSameSize,
} from './core.ts';
import { processFrameKit } from './framekit.ts';
import { processFrameRonin } from './frameronin.ts';
import { processHuajing } from './huajing.ts';
import { applyCutoutStages } from './stages.ts';
import { processTimesheet } from './timesheet.ts';
import { processSoftMatte } from './softMatte.ts';
import { referenceAiGif, referenceSpriteChroma, referenceSpriteLuma } from './referenceRoutes.ts';
import type { ProcessCutoutInput, ProcessCutoutResult, RGB } from './types.ts';

export function processCutout(input: ProcessCutoutInput): ProcessCutoutResult {
  const pixels = validateRaster(input.source, 'source');
  validateMask(input.keepMask, pixels, 'keepMask');
  validateMask(input.removeMask, pixels, 'removeMask');
  validateMask(input.roiMask, pixels, 'roiMask');
  if (!input.recipe || !Array.isArray(input.recipe.stages)) {
    throw Object.assign(new Error('A complete cutout recipe is required.'), { code: 'CUTOUT_RECIPE_INVALID' });
  }
  if (input.secondary) validateSameSize(input.source, input.secondary);

  let engineResult;
  switch (input.recipe.engineId) {
    case 'foreground-unmix':
      engineResult = referenceAiGif(input.source, input.recipe.parameters);
      break;
    case 'linear-chroma':
      engineResult = referenceSpriteChroma(input.source, input.recipe.parameters);
      break;
    case 'linear-luma':
      engineResult = referenceSpriteLuma(input.source, input.recipe.parameters);
      break;
    case 'soft-channel-matte':
      engineResult = processSoftMatte(input.source, input.recipe.mode, input.recipe.parameters);
      break;
    case 'framekit-chroma':
      engineResult = processFrameKit(input.source, input.recipe.mode, input.recipe.parameters);
      break;
    case 'timesheet-chroma':
      engineResult = processTimesheet(input.source, input.recipe.mode, input.recipe.parameters);
      break;
    case 'huajing-region-matte':
      engineResult = processHuajing(
        input.source,
        input.recipe.mode,
        input.recipe.parameters,
        input.keepMask,
        input.removeMask,
        input.roiMask,
      );
      break;
    case 'frameronin-image-matte':
      engineResult = processFrameRonin(input.source, input.secondary, input.recipe.mode, input.recipe.parameters);
      break;
  }

  if (input.roiMask) restoreOutsideRoi(engineResult.rgba, input.source.rgba, input.roiMask);
  applyRemoveMask(engineResult.rgba, input.removeMask, input.keepMask);
  restoreProtection(engineResult.rgba, input.source.rgba, input.keepMask);

  const staged = applyCutoutStages({
    source: engineResult,
    stages: input.recipe.stages,
    backgroundColors: backgroundColors(input),
    keepMask: input.keepMask,
    removeMask: input.removeMask,
    roiMask: input.roiMask,
  });
  applyRemoveMask(staged.rgba, input.removeMask, input.keepMask);
  const protectedPixels = restoreProtection(staged.rgba, input.source.rgba, input.keepMask);
  let removedPixels = 0;
  let partiallyTransparentPixels = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const alpha = staged.rgba[pixel * 4 + 3]!;
    if (alpha === 0) removedPixels += 1;
    else if (alpha < 255) partiallyTransparentPixels += 1;
  }
  return {
    width: staged.width,
    height: staged.height,
    rgba: staged.rgba,
    diagnostics: {
      engineId: input.recipe.engineId,
      mode: input.recipe.mode,
      stagesApplied: staged.stagesApplied,
      removedPixels,
      partiallyTransparentPixels,
      protectedPixels,
    },
  };
}

function backgroundColors(input: ProcessCutoutInput): RGB[] {
  const { recipe } = input;
  if (recipe.engineId === 'foreground-unmix' || recipe.engineId === 'linear-luma') return [recipe.parameters.backgroundColor];
  if (recipe.engineId === 'linear-chroma') return recipe.parameters.backgroundColors;
  if (recipe.engineId === 'soft-channel-matte') return [recipe.parameters.backgroundColor];
  if (recipe.engineId === 'framekit-chroma') return recipe.parameters.samples.map((sample) => sample.color);
  if (recipe.engineId === 'timesheet-chroma') {
    return [recipe.parameters.backgroundColor ?? sampledAverage(input.source, recipe.parameters.sample, recipe.parameters.sampleRadius)];
  }
  if (recipe.engineId === 'huajing-region-matte') {
    return [recipe.parameters.backgroundColor, recipe.parameters.interiorBackgroundColor];
  }
  if (recipe.mode === 'white-erode') return [[255, 255, 255]];
  if (recipe.mode === 'double-background') return [[0, 0, 0], [255, 255, 255]];
  if (recipe.parameters.backgroundColor) return [recipe.parameters.backgroundColor];
  const point = recipe.parameters.sample ?? { x: 0, y: 0 };
  const offset = (point.y * input.source.width + point.x) * 4;
  return [[input.source.rgba[offset]!, input.source.rgba[offset + 1]!, input.source.rgba[offset + 2]!]];
}

function restoreOutsideRoi(output: Uint8ClampedArray, source: Uint8ClampedArray, roi: Uint8Array | Uint8ClampedArray): void {
  for (let pixel = 0; pixel < roi.length; pixel += 1) {
    if (roi[pixel]! > 0) continue;
    const offset = pixel * 4;
    output[offset] = source[offset]!;
    output[offset + 1] = source[offset + 1]!;
    output[offset + 2] = source[offset + 2]!;
    output[offset + 3] = source[offset + 3]!;
  }
}

export { applyCutoutStages } from './stages.ts';
export {
  ENGINE_DESCRIPTORS,
  RECIPE_PRESET_DESCRIPTORS,
  getDefaultRecipe,
  getDefaultStages,
  getParameterSpecs,
  getRecipePreset,
  getStageParameterSpecs,
} from './presets.ts';
export { createCutoutProcessingClient } from './client.ts';
export type { CutoutProcessingClient, CutoutProcessingOperation } from './client.ts';
export { CUTOUT_PROCESSING_POLICY } from './types.ts';
export type * from './types.ts';
