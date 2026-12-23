import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { createThumbnailPng } from '../image-processing/thumbnail.ts';
import type { TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';

export type TemplateComponentSource = {
  componentId: string;
  originalSourcePngBytes: Uint8Array;
  sourcePngBytes: Uint8Array;
  templateMaskPngBytes: Uint8Array;
  templateBounds: { x: number; y: number; width: number; height: number };
  slotIndices: number[];
  sourcePixelHash: string;
  maskPixelHash: string;
};

export type TemplateComponentSourceResult = {
  sources: Map<string, TemplateComponentSource>;
  unavailable: Map<string, 'TEMPLATE_COMPONENT_SLOT_AMBIGUOUS' | 'TEMPLATE_COMPONENT_SLOT_INVALID' | 'TEMPLATE_COMPONENT_SLOT_NOT_VISIBLE'>;
};

export type TemplateComponentGroupSource = {
  pngBytes: Uint8Array;
  bounds: { x: number; y: number; width: number; height: number };
  rgbaHash: string;
  segments: Array<{ componentId: string; pngBytes: Uint8Array; offsetX: number; offsetY: number }>;
};

export function buildTemplateComponentSources(input: {
  profile: TemplateProductionProfile;
  colorPngBytes: Uint8Array;
  slotIdPngBytes: Uint8Array;
  activeUseIdsByComponent?: ReadonlyMap<string, readonly string[]>;
  maxEdge?: number;
}): TemplateComponentSourceResult {
  const color = decodeStrictRgbaPng(input.colorPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const slotId = decodeStrictRgbaPng(input.slotIdPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  if (color.width !== slotId.width || color.height !== slotId.height) throw sourceError('TEMPLATE_COMPONENT_CAPTURE_DIMENSIONS_MISMATCH');

  const slotsByComponent = new Map<string, number[]>();
  const ownersBySlot = new Map<number, Set<string>>();
  const invalidComponents = new Set<string>();
  for (const component of input.profile.deliveryComponents) {
    const activeUseIds = input.activeUseIdsByComponent?.get(component.componentId);
    const useIds = activeUseIds ?? component.useIds;
    if (activeUseIds && (activeUseIds.length === 0 || activeUseIds.some((useId) => !component.useIds.includes(useId)))) {
      invalidComponents.add(component.componentId);
      slotsByComponent.set(component.componentId, []);
      continue;
    }
    const slots = new Set<number>();
    for (const useId of useIds) {
      const match = /^[^/]+\/(\d+)\/.+$/u.exec(useId);
      if (!match) { invalidComponents.add(component.componentId); continue; }
      const slotIndex = Number(match[1]);
      if (!Number.isSafeInteger(slotIndex) || slotIndex < 0 || slotIndex > 0xfffffe) { invalidComponents.add(component.componentId); continue; }
      slots.add(slotIndex);
      const owners = ownersBySlot.get(slotIndex) ?? new Set<string>();
      owners.add(component.componentId);
      ownersBySlot.set(slotIndex, owners);
    }
    slotsByComponent.set(component.componentId, [...slots].sort((left, right) => left - right));
  }

  const sources = new Map<string, TemplateComponentSource>();
  const unavailable = new Map<string, TemplateComponentSourceResult['unavailable'] extends Map<string, infer Reason> ? Reason : never>();
  for (const component of input.profile.deliveryComponents) {
    const slots = slotsByComponent.get(component.componentId) ?? [];
    if (invalidComponents.has(component.componentId) || slots.length === 0) {
      unavailable.set(component.componentId, 'TEMPLATE_COMPONENT_SLOT_INVALID');
      continue;
    }
    if (slots.some((slotIndex) => (ownersBySlot.get(slotIndex)?.size ?? 0) !== 1)) {
      unavailable.set(component.componentId, 'TEMPLATE_COMPONENT_SLOT_AMBIGUOUS');
      continue;
    }
    const wanted = new Set(slots);
    let minX = color.width; let minY = color.height; let maxX = -1; let maxY = -1;
    for (let y = 0; y < color.height; y += 1) for (let x = 0; x < color.width; x += 1) {
      const offset = (y * color.width + x) * 4;
      if (!slotId.rgba[offset + 3] || !color.rgba[offset + 3]) continue;
      const encoded = slotId.rgba[offset]! | (slotId.rgba[offset + 1]! << 8) | (slotId.rgba[offset + 2]! << 16);
      if (!wanted.has(encoded - 1)) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    if (maxX < minX || maxY < minY) {
      unavailable.set(component.componentId, 'TEMPLATE_COMPONENT_SLOT_NOT_VISIBLE');
      continue;
    }
    const width = maxX - minX + 1; const height = maxY - minY + 1;
    const rgba = new Uint8Array(width * height * 4);
    const mask = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
      const sourceOffset = ((minY + y) * color.width + minX + x) * 4;
      const targetOffset = (y * width + x) * 4;
      const encoded = slotId.rgba[sourceOffset]! | (slotId.rgba[sourceOffset + 1]! << 8) | (slotId.rgba[sourceOffset + 2]! << 16);
      const owned = Boolean(slotId.rgba[sourceOffset + 3] && color.rgba[sourceOffset + 3] && wanted.has(encoded - 1));
      if (owned) rgba.set(color.rgba.subarray(sourceOffset, sourceOffset + 4), targetOffset);
      mask[targetOffset] = 255; mask[targetOffset + 1] = 255; mask[targetOffset + 2] = 255; mask[targetOffset + 3] = owned ? color.rgba[sourceOffset + 3]! : 0;
    }
    const fullSource = encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
    const templateMaskPngBytes = encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba: mask });
    const sourcePngBytes = createThumbnailPng(fullSource, input.maxEdge ?? 128);
    const decodedSource = decodeStrictRgbaPng(sourcePngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    sources.set(component.componentId, {
      componentId: component.componentId,
      originalSourcePngBytes: fullSource,
      sourcePngBytes,
      templateMaskPngBytes,
      templateBounds: { x: minX, y: minY, width, height },
      slotIndices: slots,
      sourcePixelHash: decodedSource.rgbaHash,
      maskPixelHash: hashBytes(mask),
    });
  }
  return { sources, unavailable };
}

export function buildTemplateComponentGroupSource(sources: Map<string, TemplateComponentSource>, componentIds: string[]): TemplateComponentGroupSource {
  const components = componentIds.map((componentId) => sources.get(componentId));
  if (components.some((entry) => !entry) || components.length === 0) throw sourceError('TEMPLATE_COMPONENT_GROUP_SOURCE_UNAVAILABLE');
  const minX = Math.min(...components.map((entry) => entry!.templateBounds.x));
  const minY = Math.min(...components.map((entry) => entry!.templateBounds.y));
  const maxX = Math.max(...components.map((entry) => entry!.templateBounds.x + entry!.templateBounds.width));
  const maxY = Math.max(...components.map((entry) => entry!.templateBounds.y + entry!.templateBounds.height));
  const width = maxX - minX; const height = maxY - minY; const rgba = new Uint8Array(width * height * 4);
  const segments = components.map((entry) => {
    const decoded = decodeStrictRgbaPng(entry!.originalSourcePngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    const offsetX = entry!.templateBounds.x - minX; const offsetY = entry!.templateBounds.y - minY;
    for (let y = 0; y < decoded.height; y += 1) for (let x = 0; x < decoded.width; x += 1) {
      const sourceOffset = (y * decoded.width + x) * 4; if (!decoded.rgba[sourceOffset + 3]) continue;
      rgba.set(decoded.rgba.subarray(sourceOffset, sourceOffset + 4), ((offsetY + y) * width + offsetX + x) * 4);
    }
    return { componentId: entry!.componentId, pngBytes: entry!.originalSourcePngBytes, offsetX, offsetY };
  });
  const pngBytes = encodeStrictRgbaPng({ width, height, alphaMode: 'straight', rgba });
  return { pngBytes, bounds: { x: minX, y: minY, width, height }, rgbaHash: hashBytes(rgba), segments };
}

function sourceError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
