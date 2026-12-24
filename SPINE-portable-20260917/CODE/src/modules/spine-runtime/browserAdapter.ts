import { installPixiCspUniformSync } from './pixiCspUniformSync';
import { AtlasAttachmentLoader, SkeletonBinary, Spine, TextureAtlas, type SkeletonData } from '@pixi-spine/all-3.8';
import type { BaseTexture } from 'pixi.js';
import { EXPECTED_3875_DIAGNOSTIC, SPINE_38_RUNTIME_SOURCE } from './source.ts';
import { SpineRuntimeError, type LoadedSpine38, type LoadSpine38Input, type SpineRuntimeIndex, type SpineRuntimeDiagnostic } from './contracts.ts';

installPixiCspUniformSync();

export async function loadSpine38(input: LoadSpine38Input): Promise<LoadedSpine38> {
  validateInput(input);
  validateAtlasBounds(input.atlasText);
  const textures: BaseTexture[] = [];
  let atlas: TextureAtlas | null = null;
  try {
    atlas = await loadAtlas(input.atlasText, async (pageName) => {
      let texture: BaseTexture;
      try {
        texture = await input.resolveTexture(pageName);
      } catch (error) {
        throw new SpineRuntimeError('SPINE_ATLAS_TEXTURE_MISSING', pageName, error);
      }
      if (!texture?.valid || texture.width <= 0 || texture.height <= 0) {
        throw new SpineRuntimeError('SPINE_ATLAS_TEXTURE_INVALID', pageName);
      }
      textures.push(texture);
      return texture;
    });
    const { data, diagnostics } = parseBinary(input.skeletonBinary, atlas);
    if (data.version !== SPINE_38_RUNTIME_SOURCE.supportedSkeletonVersion) {
      throw new SpineRuntimeError('SPINE_RUNTIME_VERSION_UNSUPPORTED', data.version || '<missing>');
    }
    const index = buildRuntimeIndex(input.templateId, data, atlas);
    let disposed = false;
    return {
      data,
      atlas,
      index,
      diagnostics,
      createSpine: () => {
        if (disposed) throw new SpineRuntimeError('SPINE_INPUT_INVALID', 'runtime already disposed');
        return new Spine(data);
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        atlas?.dispose();
        for (const texture of textures) if (!texture.destroyed) texture.destroy();
      },
    };
  } catch (error) {
    atlas?.dispose();
    for (const texture of textures) if (!texture.destroyed) texture.destroy();
    if (error instanceof SpineRuntimeError) throw error;
    throw new SpineRuntimeError('SPINE_BINARY_PARSE_FAILED', messageOf(error), error);
  }
}

function validateInput(input: LoadSpine38Input): void {
  if (!input || typeof input.templateId !== 'string' || !input.templateId.trim()) throw new SpineRuntimeError('SPINE_INPUT_INVALID', 'templateId');
  if (!(input.skeletonBinary instanceof Uint8Array) || input.skeletonBinary.byteLength === 0) throw new SpineRuntimeError('SPINE_INPUT_INVALID', 'skeletonBinary');
  if (typeof input.atlasText !== 'string' || !input.atlasText.trim()) throw new SpineRuntimeError('SPINE_INPUT_INVALID', 'atlasText');
  if (typeof input.resolveTexture !== 'function') throw new SpineRuntimeError('SPINE_INPUT_INVALID', 'resolveTexture');
}

async function loadAtlas(atlasText: string, resolveTexture: (pageName: string) => Promise<BaseTexture>): Promise<TextureAtlas> {
  return await new Promise<TextureAtlas>((resolve, reject) => {
    let settled = false;
    const finish = (value: TextureAtlas | null, error?: unknown) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else if (!value) reject(new SpineRuntimeError('SPINE_ATLAS_PARSE_FAILED', 'empty atlas'));
      else resolve(value);
    };
    try {
      new TextureAtlas(
        atlasText,
        (pageName, callback) => {
          resolveTexture(pageName).then((texture) => callback(texture as never), (error) => finish(null, error));
        },
        (loadedAtlas) => finish(loadedAtlas ?? null),
      );
    } catch (error) {
      finish(null, error instanceof SpineRuntimeError ? error : new SpineRuntimeError('SPINE_ATLAS_PARSE_FAILED', messageOf(error), error));
    }
  });
}

function parseBinary(binary: Uint8Array, atlas: TextureAtlas): { data: SkeletonData; diagnostics: SpineRuntimeDiagnostic[] } {
  const diagnostics: SpineRuntimeDiagnostic[] = [];
  const unexpectedConsoleErrors: string[] = [];
  const originalError = console.error;
  console.error = (...values: unknown[]) => {
    const message = values.map((value) => String(value)).join(' ');
    if (message === EXPECTED_3875_DIAGNOSTIC) {
      diagnostics.push({ code: 'RUNTIME_3875_EXPECTED_DIAGNOSTIC', level: 'diagnostic', message });
      return;
    }
    unexpectedConsoleErrors.push(message);
    originalError(...values);
  };
  try {
    const parser = new SkeletonBinary(new AtlasAttachmentLoader(atlas));
    const data = parser.readSkeletonData(binary);
    if (unexpectedConsoleErrors.length) throw new SpineRuntimeError('SPINE_BINARY_PARSE_FAILED', unexpectedConsoleErrors.join(' | '));
    return { data, diagnostics };
  } catch (error) {
    if (error instanceof SpineRuntimeError) throw error;
    throw new SpineRuntimeError('SPINE_BINARY_PARSE_FAILED', messageOf(error), error);
  } finally {
    console.error = originalError;
  }
}

function validateAtlasBounds(atlasText: string): void {
  type Page = { name: string; width: number | null; height: number | null };
  type Region = { name: string; x: number | null; y: number | null; width: number | null; height: number | null; rotated: boolean };
  let page: Page | null = null;
  let region: Region | null = null;
  let afterBlank = true;
  const finishRegion = () => {
    if (!page || !region || page.width === null || page.height === null || region.x === null || region.y === null || region.width === null || region.height === null) return;
    const packedWidth = region.rotated ? region.height : region.width;
    const packedHeight = region.rotated ? region.width : region.height;
    if (region.x < 0 || region.y < 0 || packedWidth <= 0 || packedHeight <= 0 || region.x + packedWidth > page.width || region.y + packedHeight > page.height) {
      throw new SpineRuntimeError('SPINE_ATLAS_REGION_OUT_OF_BOUNDS', `${page.name}/${region.name}`);
    }
  };
  for (const rawLine of atlasText.split(/\r\n|\r|\n/u)) {
    const line = rawLine.trim();
    if (!line) {
      finishRegion();
      region = null;
      page = null;
      afterBlank = true;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 0) {
      if (afterBlank || !page) {
        finishRegion();
        page = { name: line, width: null, height: null };
        region = null;
      } else {
        finishRegion();
        region = { name: line, x: null, y: null, width: null, height: null, rotated: false };
      }
      afterBlank = false;
      continue;
    }
    const key = line.slice(0, colon).trim();
    const values = line.slice(colon + 1).split(',').map((value) => value.trim());
    if (!region && page && key === 'size') {
      page.width = Number(values[0]);
      page.height = Number(values[1]);
    } else if (region && key === 'xy') {
      region.x = Number(values[0]);
      region.y = Number(values[1]);
    } else if (region && key === 'size') {
      region.width = Number(values[0]);
      region.height = Number(values[1]);
    } else if (region && key === 'rotate') {
      region.rotated = values[0]?.toLowerCase() !== 'false' && values[0] !== '0';
    }
    afterBlank = false;
  }
  finishRegion();
}

function buildRuntimeIndex(templateId: string, data: SkeletonData, atlas: TextureAtlas): SpineRuntimeIndex {
  const attachments = data.skins.flatMap((skin) => skin.getAttachments().map((entry) => ({
    attachmentId: `${skin.name}/${entry.slotIndex}/${entry.name}`,
    skinName: skin.name,
    slotIndex: entry.slotIndex,
    slotName: data.slots[entry.slotIndex]?.name ?? `slot-${entry.slotIndex}`,
    name: entry.name,
    path: String((entry.attachment as { path?: string }).path ?? entry.name),
    kind: entry.attachment?.constructor?.name ?? 'unknown',
  }))).sort((left, right) => left.attachmentId.localeCompare(right.attachmentId, 'en'));
  const animations = data.animations.map((animation) => {
    const timelineKinds: Record<string, number> = {};
    let keyframeCount = 0;
    for (const timeline of animation.timelines) {
      const kind = timeline?.constructor?.name ?? 'unknown';
      timelineKinds[kind] = (timelineKinds[kind] ?? 0) + 1;
      keyframeCount += Number((timeline as { getFrameCount?: () => number })?.getFrameCount?.() ?? 0);
    }
    return {
      name: animation.name,
      durationMicros: Math.round(animation.duration * 1_000_000),
      timelineCount: animation.timelines.length,
      keyframeCount,
      timelineKinds: Object.fromEntries(Object.entries(timelineKinds).sort(([left], [right]) => left.localeCompare(right, 'en'))),
    };
  });
  return {
    schemaVersion: 'spine-runtime-index-1',
    templateId,
    skeletonVersion: '3.8.75',
    skeletonHash: data.hash,
    bounds: { x: data.x, y: data.y, width: data.width, height: data.height },
    bones: data.bones.map((bone) => ({ index: bone.index, name: bone.name, parentName: bone.parent?.name ?? null })),
    slots: data.slots.map((slot) => ({ index: slot.index, name: slot.name, boneName: slot.boneData.name, setupAttachmentName: slot.attachmentName ?? null })),
    skins: data.skins.map((skin) => ({ name: skin.name, attachmentCount: skin.getAttachments().length })),
    attachments,
    animations,
    texturePages: atlas.pages.map((page) => ({ name: page.name, width: page.width, height: page.height })),
    atlasRegions: atlas.regions.map((region) => ({ name: region.name, pageName: region.page.name, width: region.width, height: region.height })),
    constraints: { ik: data.ikConstraints.length, transform: data.transformConstraints.length, path: data.pathConstraints.length },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
