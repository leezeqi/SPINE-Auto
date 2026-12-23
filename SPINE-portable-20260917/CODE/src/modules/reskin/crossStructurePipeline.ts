// Cohesive End-to-End Closed-Loop Cross-Structure Reskin Orchestrator
// Modularly bridges Phases 1-6 without adding bloat to `runner.ts`:
//   - Calibrated `TemplateRigProfile` + `renderRigMannequinGuide` (Step 2)
//   - Neutral Studio Gray + ONNX `matteRgbaImage` / `matteSheetSlots` (Phase 3)
//   - Dual-Domain `planAppendageSheet` (Step 3A) + `planPaperDollSheets` (Step 3B)
//   - `compileCrossStructureSpine` (Phase 5)
//   - `runReskinQaGate` (Phase 6) + `buildCleanSingleSkinEditorBundle` (Phase 1 Option-B 2x `.spine` export)

import type { StaticTemplate, TemplateRigProfile } from '../template-index/staticTemplateContracts.ts';
import {
  extractAppendageSheetParts,
  planAppendageSheet,
  renderAppendageSheetGuide,
  type AppendageSheetPlan,
  type ExtractedAppendagePart,
} from './core/appendageSheet.ts';
import type { RgbaImage } from './core/contracts.ts';
import { compileCrossStructureSpine, type CrossStructureCompileOutput } from './core/crossStructureCompiler.ts';
import {
  analyzeCrossStructureInventory,
  renderRigMannequinGuide,
  type CrossStructureInventory,
  type RigViewport,
  type VlmCrossStructureHint,
} from './core/mannequinGuide.ts';
import { pickStudioGrayBackground, STUDIO_MID_GRAY_HEX } from './core/neuralMatting.ts';
import {
  extractPaperDollParts,
  planPaperDollSheets,
  renderPaperDollSheetGuide,
  type ExtractedPaperDollPart,
  type PaperDollPlanBundle,
} from './core/paperDollSheet.ts';
import { runReskinQaGate, type ReskinQaReport } from './core/qaGate.ts';
import { buildTemplateRigProfile } from './core/rigProfiler.ts';
import { matteRgbaImage, matteSheetSlots } from './mattingClient.ts';
import { readSkel } from './skel/codec.ts';
import { buildCleanSingleSkinEditorBundle } from './spineBundle.ts';

export type PreparedDualDomainStage = {
  rigProfile: TemplateRigProfile;
  viewport: RigViewport;
  mannequinGuide: RgbaImage;
  backgroundHex: string;
};

export type PlannedDualDomainSheets = {
  poseMasterMatted: RgbaImage;
  mattingBackend: import('./mattingClient.ts').NeuralMattingBackendKind;
  mattingFallbackReason: string | null;
  inventory: CrossStructureInventory;
  appendagePlan: AppendageSheetPlan | null;
  appendageGuide: RgbaImage | null;
  paperDollBundle: PaperDollPlanBundle;
  paperDollGuides: RgbaImage[];
};

export type ClosedLoopCompileBundle = {
  compiled: CrossStructureCompileOutput;
  qaReport: ReskinQaReport;
  editorSkelBytes: Uint8Array;
  editorImages: Array<{ regionName: string; image: RgbaImage }>;
};

/** Step 2 Prep: Resolves `TemplateRigProfile` and renders the costume-free Anatomical Rig Mannequin Guide on Neutral Studio Gray. */
export function prepareCrossStructurePoseStage(input: {
  template: StaticTemplate;
  skelBytes: Uint8Array;
  referenceImages?: readonly RgbaImage[];
  canvasSize?: number;
}): PreparedDualDomainStage {
  const doc = readSkel(input.skelBytes);
  const rigProfile = input.template.custom?.rigProfile ?? buildTemplateRigProfile({ template: input.template, doc });
  const backgroundHex = input.referenceImages?.length
    ? pickStudioGrayBackground(input.referenceImages)
    : STUDIO_MID_GRAY_HEX;
  const { guide: mannequinGuide, viewport } = renderRigMannequinGuide(input.template, doc, {
    rigProfile,
    canvasSize: input.canvasSize,
    backgroundHex,
  });
  return { rigProfile, viewport, mannequinGuide, backgroundHex };
}

/** Step 3A + 3B Plan: Neural-mattes the 2K Pose Master, computes `CrossStructureInventory`, and builds Dual-Domain Sheet Guides. */
export async function planDualDomainFromPoseMaster(input: {
  template: StaticTemplate;
  skelBytes: Uint8Array;
  stage: PreparedDualDomainStage;
  rawPoseMaster: RgbaImage;
  hasWeaponReference?: boolean;
  userPrompt?: string;
  vlmHint?: VlmCrossStructureHint | null;
  signal?: AbortSignal;
}): Promise<PlannedDualDomainSheets> {
  const doc = readSkel(input.skelBytes);
  const matted = await matteRgbaImage(
    input.rawPoseMaster,
    { expectedBackgroundHex: input.stage.backgroundHex, minSpeckShare: 0.002 },
    input.signal,
  );
  const inventory = analyzeCrossStructureInventory(
    matted.image,
    input.stage.viewport,
    input.stage.rigProfile,
    {
      hasWeaponReference: input.hasWeaponReference,
      userPrompt: input.userPrompt,
      vlmHint: input.vlmHint,
    },
  );

  const appendagePlan = planAppendageSheet(
    inventory,
    input.stage.viewport,
    input.stage.rigProfile,
    input.stage.backgroundHex,
  );
  const appendageGuide = appendagePlan ? renderAppendageSheetGuide(appendagePlan) : null;

  const paperDollBundle = planPaperDollSheets(
    input.template,
    doc,
    input.stage.viewport,
    inventory,
    {
      rigProfile: input.stage.rigProfile,
      backgroundHex: input.stage.backgroundHex,
      poseMasterMatted: matted.image,
    },
  );
  const paperDollGuides = paperDollBundle.sheets.map((sh) => (
    renderPaperDollSheetGuide(sh, matted.image, input.stage.viewport, input.stage.rigProfile.facing)
  ));

  return {
    poseMasterMatted: matted.image,
    mattingBackend: matted.backend,
    mattingFallbackReason: matted.fallbackReason,
    inventory,
    appendagePlan,
    appendageGuide,
    paperDollBundle,
    paperDollGuides,
  };
}

/** Step 4 Compile + QA + Option-B Single-Skin 2x Spine 3.8 Bundle Export. */
export async function compileAndAuditDualDomainResults(input: {
  template: StaticTemplate;
  skelBytes: Uint8Array;
  atlasText: string;
  pagesPma: RgbaImage[];
  stage: PreparedDualDomainStage;
  planned: PlannedDualDomainSheets;
  appendageResult: RgbaImage | null;
  paperDollResults: readonly RgbaImage[];
  outputScale?: 1 | 2;
  signal?: AbortSignal;
}): Promise<ClosedLoopCompileBundle> {
  const appendageParts: ExtractedAppendagePart[] = input.planned.appendagePlan && input.appendageResult
    ? await extractAppendageSheetParts(
      input.planned.appendagePlan,
      input.appendageResult,
      (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex, {}, input.signal),
    )
    : [];

  const paperDollParts: ExtractedPaperDollPart[] = await extractPaperDollParts(
    input.planned.paperDollBundle,
    input.paperDollResults,
    input.stage.viewport,
    (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex, {}, input.signal),
  );

  const compiled = compileCrossStructureSpine({
    template: input.template,
    skelBytes: input.skelBytes,
    atlasText: input.atlasText,
    pagesPma: input.pagesPma,
    rigProfile: input.stage.rigProfile,
    viewport: input.stage.viewport,
    inventory: input.planned.inventory,
    paperDollParts,
    appendageParts,
    supersededTemplateRegions: input.planned.paperDollBundle.supersededTemplateRegions,
  });

  const qaReport = runReskinQaGate({
    template: input.template,
    skeletonBytes: compiled.skeletonBytes,
    atlasText: compiled.atlasText,
    pageDimensions: compiled.pagesPma.map((p) => ({ name: p.name, width: p.image.width, height: p.image.height })),
    reskinnedRegions: new Set(compiled.straightAlphaImages.keys()),
    hiddenRegions: compiled.hiddenRegions,
    rigProfile: input.stage.rigProfile,
  });

  const b0 = input.stage.viewport.bones[0];
  const editorBundle = buildCleanSingleSkinEditorBundle({
    skeletonBytes: compiled.skeletonBytes,
    atlasText: compiled.atlasText,
    pagesPma: compiled.pagesPma,
    directStraightParts: compiled.straightAlphaImages,
    hiddenRegions: compiled.hiddenRegions,
    outputScale: input.outputScale ?? 1,
    poseReference: {
      image: input.planned.poseMasterMatted,
      worldToImage: [
        input.stage.viewport.scale,
        0,
        0,
        input.stage.viewport.scale,
        input.stage.viewport.worldToImage[4],
        input.stage.viewport.worldToImage[5],
      ],
      rootBoneWorld: { ...b0, c: -b0.c, d: -b0.d, worldY: -b0.worldY },
      guideSize: input.stage.viewport.canvasSize,
    },
  });

  return {
    compiled,
    qaReport,
    editorSkelBytes: editorBundle.editorSkelBytes,
    editorImages: editorBundle.images,
  };
}
