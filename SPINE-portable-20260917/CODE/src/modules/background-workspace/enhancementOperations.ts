import type { BackgroundDocumentV2, StageSetting } from '../background-v2/documentTypes.ts';
import type { CutoutStage, ParameterSpec } from '../cutout-processing/types.ts';
import { ENHANCEMENT_STAGE_ORDER } from '../background-v2/documentValidation.ts';
import { createOrdinaryStageSetting, ordinaryStageDefinition } from '../background-v2/ordinaryStages.ts';
import {
  colorAdjustmentControls,
  createColorAdjustmentSetting,
  type ColorAdjustmentControl,
  type ColorAdjustmentKey,
} from '../background-v2/colorAdjustmentControls.ts';
import { validateStage } from '../background-v2/recipeValidation.ts';
import * as v from '../background-v2/validationPrimitives.ts';

type Stages = BackgroundDocumentV2['enhancements']['stages'];
/** Ordinary enhancement stages plus the colour-adjustments group, whose stage type is separate. */
export type EnhancementStageId = CutoutStage['id'] | 'color-adjustments';

/** Canonical product order, shared with document validation; the ordinary area never reorders it. */
export const ENHANCEMENT_ORDER: readonly string[] = ENHANCEMENT_STAGE_ORDER;
/** The same order without the colour-adjustments group, whose stage type is separate. */
const CUTOUT_ORDER: readonly CutoutStage['id'][] = ENHANCEMENT_ORDER.filter((id) => id !== 'color-adjustments') as CutoutStage['id'][];

/** Plain on/off quick controls. Semi-transparent is a mode choice, not a boolean. */
export const QUICK_ENHANCEMENT_IDS = ['edge-sharpen', 'color-quantize', 'inner-stroke'] as const;
export const SEMI_IDS = ['alpha-overlay', 'semi-transparent-solidify'] as const;
export const EXTENDED_ENHANCEMENT_IDS = [
  'residual-desaturate',
  'line-sharpen',
  'residual-to-black',
  'semi-transparent-to-black',
] as const;

export const QUICK_PALETTE_COUNTS = [32, 64, 128, 256] as const;
export const QUICK_OVERLAY_PASSES = [2, 3, 4] as const;

export type SemiTransparentMode = 'keep' | 'overlay' | 'solidify';export const SEMI_TRANSPARENT_MODES: readonly { id: SemiTransparentMode; label: string }[] = [
  { id: 'keep', label: '保持软边' },
  { id: 'overlay', label: '提高不透明度' },
  { id: 'solidify', label: '完全实化' },
];

/**
 * What each enhancement does to alpha. Ordinary users must be told when a step
 * changes transparency, so the badge is part of the contract, not decoration.
 */
const ALPHA_NOTES: Record<string, string> = {
  preserve: '保持透明度',
  delete: '可删除低透明像素',
  estimate: '估计透明度',
  sharpen: '锐化透明边缘',
  increase: '可提高透明度',
};

export type EnhancementEntry = {
  id: CutoutStage['id'];
  label: string;
  group: 'quick' | 'extended';
  alphaEffect: string;
  alphaNote: string;
  controls: readonly ParameterSpec[];
  quickValues: number[] | null;
};

function entry(id: CutoutStage['id']): EnhancementEntry {
  const definition = ordinaryStageDefinition(id);
  if (definition.section !== 'enhancement') v.invalid('BG_STAGE_LOCATION', 'enhancement.catalog');
  const group: 'quick' | 'extended' = QUICK_ENHANCEMENT_IDS.includes(id as typeof QUICK_ENHANCEMENT_IDS[number]) || SEMI_IDS.includes(id as typeof SEMI_IDS[number]) ? 'quick' : 'extended';
  const quickValues = id === 'color-quantize' ? [...QUICK_PALETTE_COUNTS]
    : id === 'alpha-overlay' ? [...QUICK_OVERLAY_PASSES]
      : null;
  return {
    id,
    label: definition.label,
    group,
    alphaEffect: definition.alphaEffect,
    alphaNote: ALPHA_NOTES[definition.alphaEffect] ?? '保持透明度',
    controls: structuredClone(definition.controls),
    quickValues,
  };
}

/** Nine ordinary enhancement stages in canonical order, plus the five colour adjustments. */
export function enhancementCatalog(): EnhancementEntry[] {
  return ENHANCEMENT_ORDER
    .filter((id) => id !== 'color-adjustments')
    .map((id) => entry(id as CutoutStage['id']));
}
export function colorAdjustmentCatalog(): ColorAdjustmentControl[] {
  return colorAdjustmentControls();
}

/** Enforce the canonical order and reject duplicates; validation rejects a drifted list anyway. */
export function assertEnhancementOrder(stages: Stages): void {
  let previous = -1;
  const seen = new Set<string>();
  for (const setting of stages) {
    if (seen.has(setting.stage.id)) v.invalid('BG_DUPLICATE_ID', 'enhancements.stages');
    seen.add(setting.stage.id);
    const at = ENHANCEMENT_ORDER.indexOf(setting.stage.id);
    if (at < 0) v.invalid('BG_STAGE_LOCATION', 'enhancements.stages');
    if (at <= previous) v.invalid('BG_STAGE_ORDER', 'enhancements.stages');
    previous = at;
  }
}

function sorted(stages: Stages): Stages {
  return [...stages].sort((left, right) => ENHANCEMENT_ORDER.indexOf(left.stage.id) - ENHANCEMENT_ORDER.indexOf(right.stage.id));
}

function stageId(value: unknown): CutoutStage['id'] {
  return v.enumeration(value, 'enhancement.id', CUTOUT_ORDER);
}

/** Current setting, or the disabled product default when the stage is not present yet. */
export function enhancementStage(document: BackgroundDocumentV2, id: EnhancementStageId): StageSetting {
  if (id === 'color-adjustments') {
    const color = document.enhancements.stages.find((setting) => setting.stage.id === 'color-adjustments');
    return color ? structuredClone(color) : createColorAdjustmentSetting(false);
  }
  const checked = stageId(id);
  const found = document.enhancements.stages.find((setting) => setting.stage.id === checked);
  if (found) return structuredClone(found);
  return createOrdinaryStageSetting(checked, false);
}

function withStages(document: BackgroundDocumentV2, stages: Stages): BackgroundDocumentV2 {
  assertEnhancementOrder(stages);
  const next = structuredClone(document);
  next.enhancements.stages = stages;
  // Pixels are recomputed from the document; a stale result pointer must not survive a change.
  next.result = null;
  return next;
}

/** Insert or replace one stage in canonical position without disturbing the others. */
function putStage(document: BackgroundDocumentV2, setting: StageSetting): BackgroundDocumentV2 {
  const rest = document.enhancements.stages.filter((row) => row.stage.id !== setting.stage.id);
  return withStages(document, sorted([...rest, setting]));
}

function mutableStage(setting: StageSetting): Record<string, unknown> {
  return setting.stage as unknown as Record<string, unknown>;
}

export function semiTransparentMode(document: BackgroundDocumentV2): SemiTransparentMode {
  const overlay = document.enhancements.stages.find((row) => row.stage.id === 'alpha-overlay')?.stage.enabled === true;
  const solidify = document.enhancements.stages.find((row) => row.stage.id === 'semi-transparent-solidify')?.stage.enabled === true;
  return overlay ? 'overlay' : solidify ? 'solidify' : 'keep';
}

/** Switching the mode is one command: the two semi stages can never be enabled together. */
export function setSemiTransparentMode(document: BackgroundDocumentV2, mode: SemiTransparentMode): BackgroundDocumentV2 {
  const chosen = v.enumeration(mode, 'enhancement.semiMode', SEMI_TRANSPARENT_MODES.map((row) => row.id));
  const overlay = enhancementStage(document, 'alpha-overlay');
  const solidify = enhancementStage(document, 'semi-transparent-solidify');
  overlay.stage.enabled = chosen === 'overlay';
  solidify.stage.enabled = chosen === 'solidify';
  return withStages(document, sorted([...document.enhancements.stages.filter((row) => row.stage.id !== 'alpha-overlay' && row.stage.id !== 'semi-transparent-solidify'), overlay, solidify]));
}

export function setEnhancementEnabled(document: BackgroundDocumentV2, id: CutoutStage['id'], enabled: boolean): BackgroundDocumentV2 {
  const checked = stageId(id);
  const wanted = v.bool(enabled, 'enhancement.enabled');
  if (checked === 'alpha-overlay' || checked === 'semi-transparent-solidify') {
    return setSemiTransparentMode(document, wanted ? (checked === 'alpha-overlay' ? 'overlay' : 'solidify') : 'keep');
  }
  const setting = enhancementStage(document, checked);
  setting.stage.enabled = wanted;
  return putStage(document, setting);
}

/** Full parameter range is kept; reset restores the product default and preserves on/off state. */
export function resetEnhancementStage(document: BackgroundDocumentV2, id: CutoutStage['id']): BackgroundDocumentV2 {
  const checked = stageId(id);
  const current = enhancementStage(document, checked);
  return putStage(document, createOrdinaryStageSetting(checked, current.stage.enabled));
}

/** Write one real stage parameter with the algorithm's accepted range, never a UI-truncated one. */
export function setEnhancementParameter(document: BackgroundDocumentV2, id: CutoutStage['id'], key: string, value: unknown): BackgroundDocumentV2 {
  const checked = stageId(id);
  const setting = enhancementStage(document, checked);
  const spec = ordinaryStageDefinition(checked).controls.find((control) => control.key === key);
  if (!spec) v.invalid('BG_ENUM_INVALID', 'enhancement.parameter.key');
  mutableStage(setting)[key] = structuredClone(value);
  validateStage(setting.stage, { width: 1, height: 1 });
  return putStage(document, setting);
}

export function setQuickPaletteCount(document: BackgroundDocumentV2, colors: number): BackgroundDocumentV2 {
  const next = setEnhancementParameter(document, 'color-quantize', 'colors', v.integer(colors, 'enhancement.palette', 2, 256));
  const setting = enhancementStage(next, 'color-quantize');
  setting.stage.enabled = true;
  return putStage(next, setting);
}

export function setQuickOverlayPasses(document: BackgroundDocumentV2, passes: number): BackgroundDocumentV2 {
  const next = setEnhancementParameter(document, 'alpha-overlay', 'passes', v.integer(passes, 'enhancement.passes', 1, 8));
  return setSemiTransparentMode(next, 'overlay');
}

function colorStage(document: BackgroundDocumentV2): StageSetting {
  const found = document.enhancements.stages.find((row) => row.stage.id === 'color-adjustments');
  return found ? structuredClone(found) : createColorAdjustmentSetting(false);
}

function replaceColorAdjustments(document: BackgroundDocumentV2, setting: StageSetting): BackgroundDocumentV2 {
  return putStage(document, setting);
}

export function setColorAdjustmentEnabled(document: BackgroundDocumentV2, enabled: boolean): BackgroundDocumentV2 {
  const setting = colorStage(document);
  setting.stage.enabled = v.bool(enabled, 'enhancement.colorAdjustments.enabled');
  return replaceColorAdjustments(document, setting);
}

export function setColorAdjustmentParameter(document: BackgroundDocumentV2, key: ColorAdjustmentKey, value: number): BackgroundDocumentV2 {
  const setting = colorStage(document);
  const stage = setting.stage as Record<string, unknown>;
  const spec = colorAdjustmentControls().find((control) => control.key === key);
  if (!spec) v.invalid('BG_COLOR_CONTROL_UNKNOWN', 'enhancement.colorAdjustments.key');
  const checked = v.number(value, 'enhancement.colorAdjustments.value', spec.minimum, spec.maximum, spec.step);
  stage[key] = checked;
  validateStage(setting.stage, { width: 1, height: 1 });
  return replaceColorAdjustments(document, setting);
}

/** Resetting one colour control keeps the other four, matching the panel's per-item reset. */
export function resetColorAdjustmentParameter(document: BackgroundDocumentV2, key: ColorAdjustmentKey): BackgroundDocumentV2 {
  return setColorAdjustmentParameter(document, key, 0);
}

export function resetAllColorAdjustments(document: BackgroundDocumentV2): BackgroundDocumentV2 {
  return replaceColorAdjustments(document, createColorAdjustmentSetting(colorStage(document).stage.enabled));
}

export type EnhancementSummary = {  enabledCount: number;
  colorAdjustmentActive: boolean;
  semiMode: SemiTransparentMode;
  /** Enabled steps that change transparency, with the note the panel must show. */
  alphaNotices: { id: CutoutStage['id']; label: string; note: string }[];
  totalStages: number;
};

/** Projection for the panel notice: ordinary users are told which enabled steps move alpha. */
export function enhancementSummary(document: BackgroundDocumentV2): EnhancementSummary {
  const enabled = document.enhancements.stages.filter((row) => row.stage.enabled && row.stage.id !== 'color-adjustments');
  const alphaNotices = enabled
    .filter((row) => ordinaryStageDefinition(row.stage.id as CutoutStage['id']).alphaEffect !== 'preserve')
    .map((row) => {
      const definition = ordinaryStageDefinition(row.stage.id as CutoutStage['id']);
      return { id: row.stage.id as CutoutStage['id'], label: definition.label, note: ALPHA_NOTES[definition.alphaEffect] ?? '保持透明度' };
    });
  const color = colorStage(document);
  const stage = color.stage as unknown as Record<string, number>;
  const colorAdjustmentActive = color.stage.enabled && ['brightness', 'contrast', 'saturation', 'hue', 'vibrance'].some((key) => stage[key] !== 0);
  return { enabledCount: enabled.length + (colorAdjustmentActive ? 1 : 0), colorAdjustmentActive, semiMode: semiTransparentMode(document), alphaNotices, totalStages: ENHANCEMENT_ORDER.length };
}

/** The four quick choices own three plain stages plus the semi-transparent pair. */
export const QUICK_STAGE_IDS = ['edge-sharpen', 'color-quantize', 'inner-stroke', ...SEMI_IDS] as const;
/** The full-parameter section keeps the stages the four quick choices do not surface. */
export const EXTENDED_SECTION_IDS = ['residual-desaturate', 'line-sharpen', 'residual-to-black', 'semi-transparent-to-black'] as const;

/**
 * Coupled bounds for the alpha pair, or null when the control is independent. Publishing
 * alphaMin and alphaMax as independent 0-255 controls lets an ordinary user pick a
 * combination the validator rejects, so each is bounded by the other's current value.
 * Independent controls keep the algorithm's own range untouched.
 */
export function enhancementControlBounds(id: CutoutStage['id'], key: string, stage: CutoutStage): {minimum: number; maximum: number} | null {
  if (id === 'semi-transparent-to-black' || id === 'semi-transparent-solidify') {
    const alpha = stage as unknown as {alphaMin: number; alphaMax: number};
    if (key === 'alphaMin') return {minimum: 0, maximum: alpha.alphaMax};
    if (key === 'alphaMax') return {minimum: alpha.alphaMin, maximum: 255};
  }
  return null;
}

/**
 * Session edits mutate the draft document in place. Only the enhancement group and
 * the result pointer can change here, so the frozen source identity is untouched.
 */
export function applyEnhancementChange(document: BackgroundDocumentV2, change: (draft: BackgroundDocumentV2) => BackgroundDocumentV2): void {
  const next = change(document);
  document.enhancements = next.enhancements;
  document.result = null;
}
