export type SlicePresetId = 'simple' | 'standard' | 'detailed';
export type SliceSide = 'center' | 'left' | 'right';
export type SliceHeadMode = 'whole' | 'body-back' | 'body-front-back';
export type SliceTorsoMode = 'whole' | 'upper-waist' | 'chest-abdomen-pelvis';
export type SliceArmMode = 'whole' | 'upper-forearm' | 'upper-forearm-hand';
export type SliceLegMode = 'whole' | 'thigh-shin' | 'thigh-shin-foot';
export type SliceAttachmentKind = 'headwear' | 'head-accessory' | 'outerwear' | 'shoulder-armor' | 'chest-armor' | 'bracer' | 'belt' | 'shin-guard' | 'boot-shaft' | 'hem' | 'long-cape' | 'cape' | 'back-skirt' | 'ribbon' | 'accessory-group' | 'weapon';
export type SliceAttachmentMode = 'attached' | 'whole' | 'front-back' | 'left-center-right' | 'segments' | 'members' | 'excluded';
export type SliceOwner = 'head' | 'body' | 'torso' | 'chest' | 'waist' | 'pelvis' | 'upper-arm' | 'forearm' | 'hand' | 'thigh' | 'shin' | 'foot';
export type SliceAttachment = {
  /** Stable user object identity; names never determine identity. */
  objectId: string;
  kind: SliceAttachmentKind;
  name: string;
  side: SliceSide;
  owner: SliceOwner;
  layer: string;
  /** User declaration from the reference, not an automatic detection result. */
  applicability: 'enabled' | 'not-applicable';
  note: string;
  mode: SliceAttachmentMode;
  pieceCount: number;
  pieceNames: string[];
  /** Objects belonging to this layer/group. Independent outerwear excludes separately output objects; a whole accessory group cannot also output its members. */
  includesObjectIds: string[];
};
export type SliceSelectedOptions = {
  head: SliceHeadMode;
  torso: SliceTorsoMode;
  arms: { left: SliceArmMode; right: SliceArmMode };
  legs: { left: SliceLegMode; right: SliceLegMode };
  attachments: SliceAttachment[];
};
export type SliceItemOverride = { logicalKey: string; partName?: string; quantity?: number; applicable?: boolean };
export type SliceLayout = 'body-expanded' | 'spaced-grid';
export type SliceCompletionMode = 'visible-only' | 'connection-ends' | 'complete-part';
export type SlicePlanDraft = {
  planId: string;
  presetId: SlicePresetId;
  selectedOptions: SliceSelectedOptions;
  itemOverrides: SliceItemOverride[];
  layout: SliceLayout;
  completionMode: SliceCompletionMode;
};
export type SliceOutputPart = {
  logicalKey: string;
  projectPartId: string;
  partName: string;
  structurePath: string;
  side: SliceSide;
  layer: string;
  objectId: string | null;
  ordinal: number;
  condition: string | null;
  orientation: string;
  retainedLayers: string[];
  removedLayers: string[];
  original: null;
};
export type SlicePlanIssue = { code: 'invalid-input' | 'duplicate-object' | 'whole-child-conflict' | 'layer-conflict' | 'identity-conflict' | 'empty-plan'; message: string; logicalKeys: string[]; objectIds: string[] };
export type SlicePlanCompilation = { outputParts: SliceOutputPart[]; issues: SlicePlanIssue[]; ruleText: string; identities: Record<string, string> };
export type SliceCompilerContext = { projectId: string; identities?: Readonly<Record<string, string>> };
