import type { BaseTexture } from 'pixi.js';
import type { SkeletonData, Spine, TextureAtlas } from '@pixi-spine/all-3.8';

export type SpineRuntimeDiagnostic = {
  code: 'RUNTIME_3875_EXPECTED_DIAGNOSTIC';
  level: 'diagnostic';
  message: string;
};

export type SpineRuntimeIndex = {
  schemaVersion: 'spine-runtime-index-1';
  templateId: string;
  skeletonVersion: '3.8.75';
  skeletonHash: string;
  bounds: { x: number; y: number; width: number; height: number };
  bones: Array<{ index: number; name: string; parentName: string | null }>;
  slots: Array<{ index: number; name: string; boneName: string; setupAttachmentName: string | null }>;
  skins: Array<{ name: string; attachmentCount: number }>;
  attachments: Array<{ attachmentId: string; skinName: string; slotIndex: number; slotName: string; name: string; path: string; kind: string }>;
  animations: Array<{ name: string; durationMicros: number; timelineCount: number; keyframeCount: number; timelineKinds: Record<string, number> }>;
  texturePages: Array<{ name: string; width: number; height: number }>;
  atlasRegions: Array<{ name: string; pageName: string; width: number; height: number }>;
  constraints: { ik: number; transform: number; path: number };
};

export type LoadSpine38Input = {
  templateId: string;
  skeletonBinary: Uint8Array;
  atlasText: string;
  resolveTexture: (pageName: string) => Promise<BaseTexture>;
};

export type LoadedSpine38 = {
  data: SkeletonData;
  atlas: TextureAtlas;
  index: SpineRuntimeIndex;
  diagnostics: SpineRuntimeDiagnostic[];
  createSpine: () => Spine;
  dispose: () => void;
};

export type SpineRuntimeErrorCode =
  | 'SPINE_INPUT_INVALID'
  | 'SPINE_ATLAS_PARSE_FAILED'
  | 'SPINE_ATLAS_TEXTURE_MISSING'
  | 'SPINE_ATLAS_TEXTURE_INVALID'
  | 'SPINE_ATLAS_REGION_OUT_OF_BOUNDS'
  | 'SPINE_BINARY_PARSE_FAILED'
  | 'SPINE_RUNTIME_VERSION_UNSUPPORTED';

export class SpineRuntimeError extends Error {
  readonly code: SpineRuntimeErrorCode;
  readonly detail: string;

  constructor(code: SpineRuntimeErrorCode, detail: string, cause?: unknown) {
    super(`${code}: ${detail}`, { cause });
    this.name = 'SpineRuntimeError';
    this.code = code;
    this.detail = detail;
  }
}
