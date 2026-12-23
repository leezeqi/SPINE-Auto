import * as PIXI from 'pixi.js';
import { measureNormalSourceOverContributions, type AlphaLayer, type ContributionBlendMode, type VisibilityContribution } from './visibilityContributionMath.ts';

export { measureNormalSourceOverContribution, VISIBILITY_CONTRIBUTION_ALGORITHM } from './visibilityContributionMath.ts';
export type { AlphaLayer, ContributionBlendMode, VisibilityContribution } from './visibilityContributionMath.ts';

export type RenderedContributionLayer = {
  layerId: string;
  drawIndex: number;
  displayObject: PIXI.DisplayObject;
  blendMode: ContributionBlendMode;
  activeAttachmentRef: string | null;
};

export type RenderedLayerEvidence = {
  layerId: string;
  drawIndex: number;
  activeAttachmentRef: string | null;
  blendMode: ContributionBlendMode;
  alphaPixels: number;
  edgePixels: number;
  pixelBounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  contribution: VisibilityContribution;
};

/** Reads each already-positioned layer through the actual PIXI renderer. */
export function measureRenderedLayerContributions(input: {
  renderer: PIXI.Renderer;
  root: PIXI.DisplayObject;
  renderTexture: PIXI.RenderTexture;
  width: number;
  height: number;
  layers: RenderedContributionLayer[];
}): RenderedLayerEvidence[] {
  if (input.width < 1 || input.height < 1 || input.layers.some((entry, index) => entry.drawIndex !== index)) throw new Error('VISIBILITY_RENDER_INPUT_INVALID');
  const visibility = input.layers.map((entry) => entry.displayObject.visible);
  const alphaLayers: AlphaLayer[] = [];
  try {
    for (const layer of input.layers) layer.displayObject.visible = false;
    for (const [index, layer] of input.layers.entries()) {
      const alpha = new Uint8ClampedArray(input.width * input.height);
      if (!visibility[index]) {
        alphaLayers.push({ blendMode: layer.blendMode, alpha });
        continue;
      }
      layer.displayObject.visible = true;
      input.renderer.render(input.root, { renderTexture: input.renderTexture, clear: true });
      input.renderer.gl.finish();
      const pixels = input.renderer.extract.pixels(input.renderTexture);
      for (let offset = 3, pixel = 0; offset < pixels.length; offset += 4, pixel += 1) alpha[pixel] = pixels[offset]!;
      alphaLayers.push({ blendMode: layer.blendMode, alpha });
      layer.displayObject.visible = false;
    }
  } finally {
    input.layers.forEach((entry, index) => { entry.displayObject.visible = visibility[index]!; });
  }
  const contributions = measureNormalSourceOverContributions(alphaLayers);
  return input.layers.map((layer, index) => {
    const metrics = alphaMetrics(alphaLayers[index]!.alpha, input.width, input.height);
    return {
      layerId: layer.layerId,
      drawIndex: layer.drawIndex,
      activeAttachmentRef: layer.activeAttachmentRef,
      blendMode: layer.blendMode,
      ...metrics,
      contribution: contributions[index]!,
    };
  });
}

export function spineContributionLayers(spine: { skeleton: { drawOrder: Array<{ data: { name: string; index: number; blendMode?: unknown }; getAttachment(): { name?: string } | null }> }; slotContainers: PIXI.Container[] }, skinName = 'default'): RenderedContributionLayer[] {
  return spine.skeleton.drawOrder.map((slot, drawIndex) => {
    const slotIndex = slot.data.index;
    const attachment = slot.getAttachment();
    return {
      layerId: `slot:${slotIndex}`,
      drawIndex,
      displayObject: spine.slotContainers[slotIndex]!,
      blendMode: spineBlendMode(slot.data.blendMode),
      activeAttachmentRef: attachment?.name ? `${skinName}/${slotIndex}/${attachment.name}` : null,
    };
  });
}

function spineBlendMode(value: unknown): ContributionBlendMode {
  if (value === undefined || value === 0 || value === 'normal') return 'normal';
  if (value === 1 || value === 'additive' || value === 'add') return 'add';
  if (value === 2 || value === 'multiply') return 'multiply';
  if (value === 3 || value === 'screen') return 'screen';
  return 'unsupported';
}

function alphaMetrics(alpha: Uint8Array | Uint8ClampedArray, width: number, height: number) {
  let alphaPixels = 0; let edgePixels = 0; let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!alpha[y * width + x]) continue;
    alphaPixels += 1;
    if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) edgePixels += 1;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { alphaPixels, edgePixels, pixelBounds: alphaPixels ? { minX, minY, maxX, maxY } : null };
}
