import type { SelfCheckResult, WeaponTargetResult } from '../reskin/core/contracts.ts';

export type TemplateFileKind = 'skeleton' | 'atlas' | 'texture' | 'original' | 'reference' | 'unclassified' | 'spine' | 'psd';

export interface TemplateAssetFile {
  relativePath: string;
  url: string;
  sha256: string;
  byteLength: number;
  kind: TemplateFileKind;
  width: number | null;
  height: number | null;
}

export interface TemplateAttachmentUse {
  attachmentUseId: string;
  skinName: string;
  slotIndex: number;
  slotName: string;
  attachmentName: string;
  attachmentPath: string;
  kind: string;
  blendMode: 'normal' | 'additive' | 'multiply' | 'screen' | null;
  drawOrder: number;
}

/** Geometry projected from the installed Runtime's atlas region and texture frame. */
export interface TemplateAtlasRegion {
  name: string;
  pageName: string;
  x: number;
  y: number;
  packedWidth: number;
  packedHeight: number;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  offsetX: number;
  offsetY: number;
  textureRotate: number;
}

export interface TemplateOriginalPart {
  originalPartId: string;
  regionName: string;
  originalRelativePath: string | null;
  region: TemplateAtlasRegion;
  attachmentUses: TemplateAttachmentUse[];
}

export interface StaticRuntimeSet {
  runtimeSetId: string;
  skeletonPath: string;
  atlasPath: string;
  pages: Array<{ pageName: string; relativePath: string }>;
  parts: TemplateOriginalPart[];
  animations: Array<{ name: string; durationMicros: number }>;
  skins: string[];
  status: 'ready' | 'unavailable';
  issues: string[];
}

/**
 * What a part of an uploaded template is: the first four are redrawn as the character, the weapon as the weapon, the
 * rest stays as it is. Only the body may grow wider; what grows beside an ornament (an earring) belongs to others.
 */
export type TemplatePartKind = 'body' | 'head' | 'limb' | 'ornament' | 'weapon' | 'mount' | 'effect';

export type TemplateRigArchetype = 'humanoid' | 'mounted_composite' | 'quadruped_creature';

export type TemplateFacing = 'right' | 'left' | 'front';

export type TemplatePartView = 'front' | 'side_right' | 'side_left' | 'back' | 'local_variant';

export interface TemplateViewGroup {
  /** Stable identifier inside this template (e.g. 'front', 'back', 'side_right', 'side_left', 'view_2'). */
  id: string;
  /** Semantic camera view for this pose group. */
  view: TemplatePartView;
  /** Human-readable Chinese label (e.g. '正面 3/4', '右侧面', '纯背面'). */
  label: string;
  /** Character facing in this representative keyframe. */
  facing: TemplateFacing | 'back';
  /** Representative Spine animation name where this view's parts appear cleanly upright. */
  animation: string;
  /** Representative timestamp in seconds inside `animation`. */
  timeSeconds: number;
  /** 'primary' = idle/main front view; 'secondary_view' = full alternate view (side/back) needing its own reference; 'local_variant' = sparse expression/hand swaps. */
  role: 'primary' | 'secondary_view' | 'local_variant';
  /** Original atlas `regionName`s owned by this view group for decomposition and sheet partitioning. */
  coveredRegions: string[];
  /** Number of newly covered active parts when selected during co-occurrence clustering. */
  newlyCoveredCount?: number;
  /** Average visible ratio (`0..1`) across `coveredRegions` at `(animation, timeSeconds)`. */
  avgVisibility?: number;
  /** Provenance of this view group assignment. */
  source?: 'auto-cooccurrence' | 'vlm-assisted' | 'user-calibrated';
}

export type TemplateAnatomyRole =
  | 'head'
  | 'face_swap'
  | 'front_hair'
  | 'back_hair'
  | 'ornament'
  | 'collar'
  | 'torso'
  | 'chest_armor'
  | 'shoulder_armor'
  | 'cape'
  | 'wing'
  | 'skirt'
  | 'leg_armor'
  | 'ribbon'
  | 'tail'
  | 'l_upper_arm'
  | 'l_forearm'
  | 'l_sleeve'
  | 'l_hand'
  | 'r_upper_arm'
  | 'r_forearm'
  | 'r_sleeve'
  | 'r_hand'
  | 'bracer'
  | 'l_thigh'
  | 'l_shin'
  | 'l_foot'
  | 'r_thigh'
  | 'r_shin'
  | 'r_foot'
  | 'weapon'
  | 'mount'
  | 'shadow_multiply'
  | 'effect'
  | 'unused';

export interface TemplateCoreBones {
  root?: number;
  pelvis?: number;
  torso?: number;
  chest?: number;
  neck?: number;
  head?: number;
  lUpperArm?: number;
  lForearm?: number;
  lHand?: number;
  rUpperArm?: number;
  rForearm?: number;
  rHand?: number;
  lThigh?: number;
  lShin?: number;
  lFoot?: number;
  rThigh?: number;
  rShin?: number;
  rFoot?: number;
  mountRoot?: number;
  saAnchors?: {
    head?: number;
    center?: number;
    role?: number;
  };
}

export interface TemplateWeaponGroup {
  id: string;
  name: string;
  slots: number[];
  regions: string[];
  gripBone: number;
  /** Grip point in Spine world coordinates at `idleReferenceTime`. */
  gripWorld: [number, number];
  /** Primary weapon shaft direction in Spine world degrees at `idleReferenceTime`. */
  axisAngleDeg: number;
}

export interface TemplateRigAnchors {
  /** Neck/chin junction in Spine world coordinates at `idleReferenceTime`. */
  neckChinWorld?: [number, number];
  /** Estimated head radius in Spine world units. */
  headRadiusWorld?: number;
  /** Lowest foot/ground line Y in Spine world coordinates at `idleReferenceTime`. */
  groundWorldY?: number;
  /** Single-part or multi-part weapon groups with calibrated grip and shaft axis. */
  weaponGroups?: TemplateWeaponGroup[];
}

export interface TemplateSoftChain {
  id: string;
  kind: 'hair' | 'cape' | 'cloth' | 'tail';
  side: 'left' | 'right' | 'center';
  bones: number[];
  slotIndex: number;
  regions: string[];
  enabled: boolean;
}

export interface TemplatePartRoleEntry {
  kind: TemplatePartKind;
  anatomyRole: TemplateAnatomyRole;
  label: string;
  isCoreAnatomy: boolean;
  isUnused?: boolean;
  multiplyShadow?: boolean;
  sharedAdditiveGlow?: boolean;
  sharedAtlasAliasOf?: string;
  switchGroup?: string;
  handGripRole?: 'free_hand' | 'single_grip' | 'dual_grip_back' | 'dual_grip_front';
  /** Semantic camera view of this original part ('front' | 'side_right' | 'side_left' | 'back' | 'local_variant'). */
  view?: TemplatePartView;
  /** ID of the `TemplateViewGroup` that drives this part's pose decomposition & sheet grouping. */
  viewGroupId?: string;
  /** Cross-view physical structure family ID (e.g. 'slot:z_youerduo' or 'fox_ears') so omit/trim/absorption cascades cleanly across front/side/back views. */
  structureFamily?: string;
  /** Normalized idle-pose coordinates and visibility at `idleReferenceTime` for deterministic label disambiguation. */
  idleHint?: {
    nx: number;
    ny: number;
    active: boolean;
  };
}

export interface TemplateRigProfile {
  schemaVersion: 1;
  archetype: TemplateRigArchetype;
  facing: TemplateFacing;
  idleAnimation: string;
  /** Reference frame timestamp in seconds inside `idleAnimation` (avoids frame-0 blink/FX occlusion). */
  idleReferenceTime: number;
  coreBones: TemplateCoreBones;
  anchors: TemplateRigAnchors;
  softChains: TemplateSoftChain[];
  partRoles: Record<string, TemplatePartRoleEntry>;
  /** Deterministic + VLM-verified template view/pose groups derived from original parts & animation co-occurrence. */
  viewGroups?: TemplateViewGroup[];
  /** Source of the calibration ('auto-topology' | 'vlm-assisted' | 'user-calibrated'). */
  calibratedBy?: 'auto-topology' | 'vlm-assisted' | 'user-calibrated';
}

/** What the uploader said about a template, and what was found out when it was saved. Shipped templates have none: their rules are in the reskin core. */
export interface CustomTemplateInfo {
  name: string;
  code: string;
  createdAt: string;
  updatedAt: string;
  /** When true, excluded from the template picker/catalog while remaining loadable by existing runs. */
  hidden?: boolean;
  kinds: Record<string, TemplatePartKind>;
  /** Optional reviewed uppercase ASCII slot labels keyed by regionName (used by free-shape mode). */
  labels?: Record<string, string>;
  /** The animation whose first frame (or `idleReferenceTime`) is the template's pose. */
  idleAnimation: string;
  /** Optional reference time in seconds within `idleAnimation` (defaults to 0). */
  idleReferenceTime?: number;
  /** Facing of the template's idle head: 'other' represents front/symmetric or legacy uncalibrated orientation. */
  faces: 'right' | 'left' | 'other';
  /** Full structural & semantic rig calibration profile (eliminates runtime regex blind-guessing). */
  rigProfile?: TemplateRigProfile;
  selfCheck: SelfCheckResult;
  weapon: WeaponTargetResult;
}

export interface StaticTemplate {
  templateId: string;
  templateKey: string;
  version: string;
  originalDirectory: 'images' | 'images2';
  files: TemplateAssetFile[];
  runtimeSets: StaticRuntimeSet[];
  status: 'ready' | 'unavailable';
  issues: string[];
  /** Uploaded templates only. */
  custom?: CustomTemplateInfo;
}

export interface StaticTemplateCatalog {
  schemaVersion: 1;
  templates: StaticTemplate[];
}
