// Unified Barrel & Pure End-to-End Compilation Pipeline for Reskin Stages 2–6 (v2.3).
// Pure CPU module: zero DOM/WebGL imports and zero bare npm package specifiers.

import type { StaticTemplate, TemplateAtlasRegion } from '../../template-index/staticTemplateContracts.ts';
import { readSkel, writeSkel, type SkelDoc } from '../skel/codec.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from './atlasWrite.ts';
import {
  compileCompanionOutputs,
  type CompiledCompanionAssetSummary,
  type CompanionAssetInput,
} from './companionAssembly.ts';
import type {
  PartPlacement,
  ReskinCompanionPolicy,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  RgbaImage,
} from './contracts.ts';
import { runDifferentialReskinQa, type DifferentialReskinQaReport } from './differentialQa.ts';
import {
  extractDominantOklchPalette,
  harmonizeTextureOklab,
  type HarmonizeTextureOklabOptions,
  type TargetOklchPaletteInput,
} from './effectHarmonizer.ts';
import { cloneImage, premultiply } from './image.ts';
import {
  assembleWeaponGroups,
  type AppliedWeaponUnitSummary,
  type ReshapedWeaponUnitInput,
  type WeaponGroupInput,
} from './multiWeaponAssembly.ts';
import { compilePhantomTexturesIntoAtlas } from './phantomSplit.ts';
import {
  compileSharedLrSkeletonAndAtlas,
  extractRegionFromAtlasDoc,
  type CompiledSharedLrPairSummary,
  type SharedLrPairInput,
} from './sharedLrSplit.ts';
import { buildTemplateDna, type TemplateDnaUserOverrides, type TemplateDnaV23 } from './templateDna.ts';

export * from './contracts.ts';
export * from './trackViewport.ts';
export * from './templateDna.ts';
export * from './executionPlan.ts';
export {
  buildLrSideLabels,
  compiledLrAtlasRegionName,
  compileSharedLrSkeletonAndAtlas,
  detectLrSideFromNames,
  detectSharedLrPairs,
  expandSharedLrVirtualParts,
  extractRegionFromAtlasDoc,
  inferSlotSideMap,
  parseVirtualLrRegionName,
  SHARED_LR_LEFT_ATLAS_SUFFIX,
  SHARED_LR_LEFT_VIRTUAL_SUFFIX,
  SHARED_LR_RIGHT_ATLAS_SUFFIX,
  SHARED_LR_RIGHT_VIRTUAL_SUFFIX,
  virtualLrRegionName,
  type CompiledSharedLrPairSummary,
  type CompileSharedLrInput,
  type CompileSharedLrResult,
  type DetectSharedLrOptions,
  type ExpandedSharedLrLayout,
  type ExpandSharedLrOptions,
  type LrSide,
  type SharedLrAttachmentUse,
  type SharedLrPair as CalibratedSharedLrPair,
  type SharedLrPairInput,
  type SharedLrPolicy,
  type VirtualLrPartDescriptor,
} from './sharedLrSplit.ts';
export {
  analyzeWeaponGroups,
  assembleWeaponGroups,
  auditWeaponUnitRigidity,
  collectOrderedWeaponUses,
  extractDualChamberWeapons,
  fitChainStrikeHeadToRearAnchor,
  planDualChamberWeaponCanvas,
  planWeaponGroupRequests,
  renderDualChamberWeaponCanvas,
  resolveWeaponGroups,
  scaleCompositeGroupUnitsCoupled,
  type AppliedWeaponUnitSummary,
  type AssembleWeaponGroupsInput,
  type AssembleWeaponGroupsResult,
  type DualChamberWeaponPlan,
  type PlannedWeaponGroupRequests,
  type ReshapedWeaponUnitInput,
  type ResolvedWeaponGroup,
  type ResolvedWeaponUnit,
  type WeaponGroupInput,
  type WeaponPolicy,
  type WeaponUnitInput,
  type WeaponUnitRigidityReport,
} from './multiWeaponAssembly.ts';
export {
  analyzeCompanionRegionLifecycle,
  buildIsolatedCompanionSkeleton,
  compileCompanionOutputs,
  discoverCompanionAssets,
  evaluateIsolatedCompanionPose,
  planCompanionCaptureIsolation,
  planCompanionPartsSheets,
  resolveCompanionAsset,
  selectOptimalCompanionReferenceFrame,
  type CompanionAssetInput,
  type CompanionCaptureIsolation,
  type CompanionHarmonizeHook,
  type CompanionInstanceInput,
  type CompanionPolicy,
  type CompanionPresenceMode,
  type CompanionReferenceFrame,
  type CompileCompanionOutputsInput,
  type CompileCompanionOutputsResult,
  type CompiledCompanionAssetSummary,
  type PlannedCompanionSheets,
  type ResolvedCompanionAsset,
  type ResolvedCompanionInstance,
} from './companionAssembly.ts';
export * from './phantomSplit.ts';
export * from './effectHarmonizer.ts';
export * from './differentialQa.ts';

export interface UnifiedV23CompileInput {
  template: StaticTemplate;
  skelBytes: Uint8Array;
  atlasText: string;
  pagesPma: readonly RgbaImage[];
  dna?: TemplateDnaV23 | null;
  dnaOverrides?: TemplateDnaUserOverrides | null;
  originals?: ReadonlyMap<string, RgbaImage>;
  /** Virtual L/R split policy & cutout images (`${region}__LR_L`, `${region}__LR_R`). */
  sharedLRPolicy?: ReskinSharedLrPolicy;
  sharedLrPairs?: readonly SharedLrPairInput[];
  virtualLrImages?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  /** Multi-weapon group assembly inputs. */
  weaponPolicy?: ReskinWeaponPolicy;
  weaponGroups?: readonly WeaponGroupInput[];
  reshapedWeapons?: readonly ReshapedWeaponUnitInput[] | ReadonlyMap<string, ReshapedWeaponUnitInput>;
  repaintedWeaponTextures?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  compositeWeaponTransform?: { sizePercent?: number; turnDegrees?: number };
  /** Phantom avatar UV-extracted + completion-sheet textures (0 mesh vertex/deform edits). */
  phantomTextures?: ReadonlyMap<string, RgbaImage>;
  /** Articulated / multi-instance companion policies & redesigned textures. */
  companions?: readonly CompanionAssetInput[];
  companionPolicies?: Readonly<Record<string, ReskinCompanionPolicy>>;
  companionTextures?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  companionWidenedPlacements?: ReadonlyMap<string, PartPlacement>;
  /** Local OKLab effect & occluded backup harmonization. */
  harmonizeEffects?: boolean;
  paletteSourceImages?: readonly RgbaImage[];
  targetPalette?: TargetOklchPaletteInput | null;
  harmonizeOptions?: HarmonizeTextureOklabOptions;
  extraHarmonizeRegions?: readonly string[];
  /** Optional differential QA verification against baseline `baseSkelBytes` / `baseAtlasText`. */
  runDifferentialQa?: boolean;
  baseSkelBytes?: Uint8Array;
  baseAtlasText?: string;
}

export interface UnifiedV23CompileResult {
  dna: TemplateDnaV23;
  doc: SkelDoc;
  skeletonBytes: Uint8Array;
  atlasText: string;
  pagesPma: RgbaImage[];
  compiledLrPairs: CompiledSharedLrPairSummary[];
  appliedWeapons: AppliedWeaponUnitSummary[];
  companionSummaries: CompiledCompanionAssetSummary[];
  harmonizedRegions: string[];
  differentialQa?: DifferentialReskinQaReport;
}

/**
 * Pure end-to-end Stage 2–6 compilation pipeline chaining:
 *   1. `compileSharedLrSkeletonAndAtlas` (`LRshare` virtual `_L` / `_R` split),
 *   2. `assembleWeaponGroups` (`independent`, `mirrored`, `chain`, `composite`, `state_swap`, `articulated`),
 *   3. `compilePhantomTexturesIntoAtlas` (2D hybrid UV/completion phantom textures, 0 mesh/deform edits),
 *   4. `compileCompanionOutputs` (single-instance capture -> multi-instance shared texture remount / harmonize / hide),
 *   5. `harmonizeTextureOklab` (OKLab / OKLCh perceptual effect & occluded slice color harmonization),
 *   6. Optional `runDifferentialReskinQa` verification.
 */
export function compileUnifiedV23SpineOutput(input: UnifiedV23CompileInput): UnifiedV23CompileResult {
  let workingDoc = readSkel(input.skelBytes);
  const dna = input.dna ?? buildTemplateDna(input.template, workingDoc, {
    rigProfile: input.template.custom?.rigProfile,
    overrides: input.dnaOverrides ?? null,
  });

  let workingAtlasText = input.atlasText;
  let workingPages: RgbaImage[] = input.pagesPma.map((p) => cloneImage(p));

  let resolvedTargetPalette: TargetOklchPaletteInput | null = input.targetPalette ?? null;
  const ensureTargetPalette = (): TargetOklchPaletteInput | null => {
    if (resolvedTargetPalette) return resolvedTargetPalette;
    if (input.paletteSourceImages && input.paletteSourceImages.length > 0) {
      resolvedTargetPalette = extractDominantOklchPalette(input.paletteSourceImages);
      return resolvedTargetPalette;
    }
    return null;
  };

  // 1. Full-lifecycle `LRshare` virtual slot split (`_L` / `_R`)
  let compiledLrPairs: CompiledSharedLrPairSummary[] = [];
  const lrPairs = input.sharedLrPairs ?? dna.sharedLrPairs.filter((p) => p.splitByDefault);
  const hasVirtualLrImages = input.virtualLrImages
    ? (input.virtualLrImages instanceof Map
      ? input.virtualLrImages.size > 0
      : Object.keys(input.virtualLrImages).length > 0)
    : false;
  if ((input.sharedLRPolicy ?? 'auto_dna') === 'auto_dna' && hasVirtualLrImages && lrPairs.length > 0) {
    const lrRes = compileSharedLrSkeletonAndAtlas({
      doc: workingDoc,
      atlasDoc: workingAtlasText,
      pagesPma: workingPages,
      pairs: lrPairs,
      virtualImages: input.virtualLrImages!,
    });
    workingDoc = lrRes.doc;
    workingAtlasText = lrRes.atlasText;
    workingPages = lrRes.pagesPma;
    compiledLrPairs = lrRes.compiledPairs;
  }

  // 2. Multi-Weapon Group Assembly (`independent`, `mirrored`, `chain`, `composite`, `state_swap`, `articulated`)
  let appliedWeapons: AppliedWeaponUnitSummary[] = [];
  const hasReshapedWeapons = input.reshapedWeapons
    ? ('size' in input.reshapedWeapons
      ? input.reshapedWeapons.size > 0
      : input.reshapedWeapons.length > 0)
    : false;
  const hasRepaintedWeapons = input.repaintedWeaponTextures
    ? (input.repaintedWeaponTextures instanceof Map
      ? input.repaintedWeaponTextures.size > 0
      : Object.keys(input.repaintedWeaponTextures).length > 0)
    : false;
  if (
    input.weaponPolicy === 'hide'
    || hasReshapedWeapons
    || hasRepaintedWeapons
    || Boolean(input.compositeWeaponTransform)
  ) {
    const wpnRes = assembleWeaponGroups({
      template: input.template,
      doc: workingDoc,
      atlasDoc: workingAtlasText,
      pagesPma: workingPages,
      groups: input.weaponGroups ?? dna.weaponGroups,
      weaponPolicy: input.weaponPolicy ?? 'custom_ref',
      originals: input.originals,
      reshapedUnits: input.reshapedWeapons,
      repaintedTextures: input.repaintedWeaponTextures,
      compositeGroupTransform: input.compositeWeaponTransform,
    });
    workingDoc = wpnRes.doc;
    workingAtlasText = wpnRes.atlasText;
    workingPages = wpnRes.pagesPma;
    appliedWeapons = wpnRes.appliedUnits;
  }

  // 3. Phantom Avatar UV / Completion Textures (0 skeleton mesh/deform modifications)
  if (input.phantomTextures && input.phantomTextures.size > 0) {
    const regionsByName = new Map<string, TemplateAtlasRegion>(
      (input.template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p.region]),
    );
    const phRes = compilePhantomTexturesIntoAtlas({
      atlasText: workingAtlasText,
      pagesPma: workingPages,
      textures: input.phantomTextures,
      regionsByName,
    });
    workingAtlasText = phRes.atlasText;
    workingPages = phRes.pagesPma;
  }

  // 4. Articulated & Multi-Instance Companion Assembly (`redesign` / `harmonize` / `hide`)
  let companionSummaries: CompiledCompanionAssetSummary[] = [];
  const rawCompanions = input.companions ?? dna.companions;
  const hasCompanionTextures = input.companionTextures
    ? (input.companionTextures instanceof Map
      ? input.companionTextures.size > 0
      : Object.keys(input.companionTextures).length > 0)
    : false;
  const hasExplicitCompanionPolicy = Boolean(
    input.companionPolicies && Object.keys(input.companionPolicies).length > 0,
  );
  if (rawCompanions.length > 0 && (hasCompanionTextures || hasExplicitCompanionPolicy)) {
    const targetCompanions = rawCompanions.filter((comp) => {
      const policy = input.companionPolicies?.[comp.assetId] ?? 'redesign';
      if (comp.kind === 'phantom_avatar' && policy === 'redesign' && input.phantomTextures?.size) {
        return false;
      }
      return true;
    });
    if (targetCompanions.length > 0) {
      const palette = ensureTargetPalette();
      const compRes = compileCompanionOutputs({
        template: input.template,
        doc: workingDoc,
        atlasDoc: workingAtlasText,
        pagesPma: workingPages,
        companions: targetCompanions,
        companionPolicies: input.companionPolicies,
        redesignedTextures: input.companionTextures,
        widenedPlacements: input.companionWidenedPlacements,
        originals: input.originals,
        ...(palette
          ? {
              harmonizeHook: (_regionName, origImg) => harmonizeTextureOklab(origImg, palette, input.harmonizeOptions),
            }
          : {}),
      });
      workingDoc = compRes.doc;
      workingAtlasText = compRes.atlasText;
      workingPages = compRes.pagesPma;
      companionSummaries = compRes.summaries;
    }
  }

  // 5. Perceptual OKLab / OKLCh Effect & Occluded Backup Harmonization
  const harmonizedRegions: string[] = [];
  if (input.harmonizeEffects) {
    const palette = ensureTargetPalette();
    if (palette) {
      const targetRegions = new Set<string>([
        ...dna.effectRegions,
        ...(input.extraHarmonizeRegions ?? []),
      ]);
      if (targetRegions.size > 0) {
        const parsedAtlas = parseAtlasText(workingAtlasText);
        const replacements: Array<{ name: string; image: RgbaImage }> = [];
        for (const regionName of targetRegions) {
          const orig = input.originals?.get(regionName) ?? extractRegionFromAtlasDoc(parsedAtlas, workingPages, regionName);
          if (!orig) continue;
          const shifted = harmonizeTextureOklab(orig, palette, input.harmonizeOptions);
          replacements.push({ name: regionName, image: premultiply(shifted) });
          harmonizedRegions.push(regionName);
        }
        if (replacements.length > 0) {
          const repacked = repackAtlas({
            doc: parsedAtlas,
            pagesPma: workingPages,
            replace: replacements,
          });
          workingAtlasText = writeAtlasText(repacked.doc);
          workingPages = repacked.pagesPma;
        }
      }
    }
  }

  const skeletonBytes = writeSkel(workingDoc);

  // 6. Optional Differential QA Gate
  let differentialQa: DifferentialReskinQaReport | undefined;
  if (input.runDifferentialQa) {
    differentialQa = runDifferentialReskinQa({
      template: input.template,
      baseSkelBytes: input.baseSkelBytes ?? input.skelBytes,
      outputSkelBytes: skeletonBytes,
      baseAtlasText: input.baseAtlasText ?? input.atlasText,
      outputAtlasText: workingAtlasText,
      baseImages: input.originals,
    });
  }

  return {
    dna,
    doc: workingDoc,
    skeletonBytes,
    atlasText: workingAtlasText,
    pagesPma: workingPages,
    compiledLrPairs,
    appliedWeapons,
    companionSummaries,
    harmonizedRegions,
    ...(differentialQa ? { differentialQa } : {}),
  };
}
