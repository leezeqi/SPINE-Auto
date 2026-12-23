import { CUTOUT_CHOICES } from '../cutout-workspace/cutoutChoices.ts'
import {
  getDefaultRecipe,
  getDefaultStages,
  getParameterSpecs,
  getStageParameterSpecs,
} from '../cutout-processing/presets.ts'
import type {
  CutoutEngineId,
  CutoutRecipe,
  CutoutStage,
  ParameterSpec,
  RasterSize,
  StagePresetId,
} from '../cutout-processing/types.ts'
import * as v from './validationPrimitives.ts'

const MAX_PIXELS = 16_000_000

const COMBO_NAMES: readonly StagePresetId[] = Object.freeze([
  '透明度增强与散点清理',
  '逐层收缩',
  '内描边',
  '背景残色转黑',
  '背景残色去色',
  '半透明转黑',
  '半透明实化',
  '线条清理',
])

const LEGACY_STAGE_IDS: readonly CutoutStage['id'][] = Object.freeze([
  'edge-color-to-alpha',
  'chroma-edge-despill',
  'edge-sharpen',
  'alpha-overlay',
  'low-alpha-cleanup',
  'island-cleanup',
  'layered-edge-erosion',
  'inner-stroke',
  'residual-to-black',
  'residual-desaturate',
  'semi-transparent-to-black',
  'semi-transparent-solidify',
  'line-alpha-cutoff',
  'line-sharpen',
  'color-quantize',
])

export type LegacyAlgorithmCatalogEntry = {
  id: string
  engineId: CutoutEngineId
  mode: CutoutRecipe['mode']
  label: string
  group: string
  recipe: CutoutRecipe
  controls: ParameterSpec[]
}

export type LegacyComboCatalogEntry = {
  name: StagePresetId
  stages: CutoutStage[]
}

function validateSize(value: RasterSize): RasterSize {
  const size = v.object(value, 'legacyCatalog.size', ['width', 'height'])
  const width = v.integer(size.width, 'legacyCatalog.size.width', 1, MAX_PIXELS)
  const height = v.integer(size.height, 'legacyCatalog.size.height', 1, MAX_PIXELS)
  if (width * height > MAX_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'legacyCatalog.size')
  return { width, height }
}

function cloneControls(controls: readonly ParameterSpec[]): ParameterSpec[] {
  return structuredClone(controls) as ParameterSpec[]
}

export function legacyAlgorithmCatalog(
  size: RasterSize = { width: 1, height: 1 },
): LegacyAlgorithmCatalogEntry[] {
  const context = validateSize(size)
  return CUTOUT_CHOICES.map(choice => ({
    id: `${choice.engineId}/${choice.mode}`,
    engineId: choice.engineId,
    mode: choice.mode,
    label: choice.label,
    group: choice.group,
    recipe: structuredClone(getDefaultRecipe(choice.engineId, choice.mode, context)),
    controls: cloneControls(getParameterSpecs(choice.engineId, choice.mode)),
  }))
}

export function legacyComboCatalog(
  size: RasterSize = { width: 1, height: 1 },
): LegacyComboCatalogEntry[] {
  const context = validateSize(size)
  return COMBO_NAMES.map(name => ({
    name,
    stages: structuredClone(getDefaultStages(name, context)),
  }))
}

export function legacyStepControls(id: CutoutStage['id']): ParameterSpec[] {
  const stageId = v.enumeration(id, 'legacyCatalog.stageId', LEGACY_STAGE_IDS)
  const controls = cloneControls(getStageParameterSpecs(stageId))
  if (stageId === 'line-alpha-cutoff') {
    // The retained UI stopped at 80, but the legacy runtime accepts 0..255 and
    // the frozen repeated-stage case already uses 200. The professional editor
    // must expose the full valid range instead of silently narrowing it.
    controls[0]!.maximum = 255
  }
  return controls
}
