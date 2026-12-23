import type {BackgroundDocumentV2, MaskRef, ProfessionalRecipe, Scope} from '../background-v2/documentTypes.ts';
import type {ColorSample, CutoutRecipe, CutoutStage, PixelPoint, Raster, RGB} from '../cutout-processing/types.ts';
import type {SourceKey} from '../image-processing/workSource.ts';
import type {ValidatedBackgroundDocument} from '../background-v2/documentValidation.ts';
import type {HistoryResourceBundle} from '../background-v2/historyResources.ts';
import {
  legacyAlgorithmCatalog,
  legacyComboCatalog,
  legacyStepControls,
  type LegacyAlgorithmCatalogEntry,
  type LegacyComboCatalogEntry,
} from '../background-v2/legacyCatalog.ts';
import {
  LEGACY_PROFESSIONAL_VERSION,
  describeLegacyOrder,
  requireLegacyReady,
  type LegacyOrderRow,
} from '../background-v2/legacyExecution.ts';
import {buildBrushCoverage} from '../background-v2/brushCoverage.ts';
import {validateSourceKey,validateScopeShape,validateMaskRef} from '../background-v2/documentResources.ts';
import {hashBytes} from '../background-v2/snapshots.ts';
import {canonicalInput, inputHash} from '../background-v2/planCompiler.ts';
import {validateStage} from '../background-v2/recipeValidation.ts';
import * as v from '../background-v2/validationPrimitives.ts';

export type ProfessionalBranchKind = 'algorithm' | 'stages-only';
export type ProfessionalScopeKind = 'roi' | 'keep' | 'remove';
export const PROFESSIONAL_SCOPE_KINDS: readonly ProfessionalScopeKind[] = ['roi', 'keep', 'remove'];
export const PROFESSIONAL_SCOPE_LABELS: Record<ProfessionalScopeKind, string> = {roi: '处理范围', keep: '保留范围', remove: '删除范围'};

/** The 19 professional modes come from the shared product catalogue, never a local copy. */
export function professionalCatalog(size: {width: number; height: number}): LegacyAlgorithmCatalogEntry[] {
  return legacyAlgorithmCatalog(size);
}
export function professionalCombinations(size: {width: number; height: number}): LegacyComboCatalogEntry[] {
  return legacyComboCatalog(size);
}
/** Full parameter specs for one legacy step, including the algorithm's real 0..255 cutoff range. */
export function professionalStepControls(id: CutoutStage['id']) {
  return legacyStepControls(id);
}

export type ProfessionalState = {
  active: boolean;
  branch: ProfessionalBranchKind | null;
  algorithmId: string | null;
  combinationName: string | null;
  recipeStages: number;
  combinationStages: number;
  backgroundColors: RGB[];
  secondSource: SourceKey | null;
  /** roi is a scope (whole image or mask); keep and remove are always coverage masks. */
  scopes: {roi: Scope | null; keep: MaskRef | null; remove: MaskRef | null};
  /** The old execution order, including repeats and disabled rows, for display and replay. */
  order: LegacyOrderRow[];
  /** Blocking reasons, mirroring the kernel so the page never offers a rejected action. */
  reasons: string[];
};

function configOf(document: BackgroundDocumentV2): ProfessionalRecipe | null {
  return document.professional.config;
}

function combinationNameFor(stages: CutoutStage[], combinations: LegacyComboCatalogEntry[]): string | null {
  const wanted = canonicalInput(stages.map((stage) => stage.id));
  for (const combo of combinations) if (canonicalInput(combo.stages.map((stage) => stage.id)) === wanted) return combo.name;
  return null;
}

/**
 * Reasons the professional branch cannot run, mirroring requireLegacyReady and the two
 * branch input requirements in validateLegacyProfessional. Kept in one place so the
 * page, the enable switch and the tests agree with the kernel instead of guessing.
 */
export function professionalReasons(document: BackgroundDocumentV2): string[] {
  const config = configOf(document);
  if (!config) return ['先载入一种专业算法或旧组合，再启用专业分支。'];
  const reasons: string[] = [];
  if (config.algorithmVersion !== LEGACY_PROFESSIONAL_VERSION) reasons.push('这个处理版本在当前运行时不可用，只能查看已保存的结果。');
  if (config.legacyModels.some((model) => model.enabled)) reasons.push('旧专业模型需要先准备资源；本地模型在高级的模型页单独接入。');
  const stagesOnly = config.execution?.kind === 'stages-only';
  const execution = config.execution;
  if (execution?.kind === 'stages-only' && !execution.backgroundColors.length && config.legacyStages.some((stage) => stage.enabled && (stage.id === 'residual-to-black' || stage.id === 'residual-desaturate'))) {
    reasons.push('残色转黑与残色去饱和需要至少一个组合背景色。');
  }
  if (!stagesOnly && config.recipe?.mode === 'double-background' && !config.secondSourceKey) reasons.push('双背景模式需要先绑定第二图，尺寸必须与主图一致。');
  if (!stagesOnly && config.recipe?.mode === 'local-color-region' && !config.roi) reasons.push('局部色区模式需要先绘制处理范围。');
  return reasons;
}

/** Reasons that block loading one candidate mode, so the page can explain before writing anything. */
export function candidateReasons(document: BackgroundDocumentV2, mode: string, hasSecondSource: boolean, hasRoi: boolean): string[] {
  const reasons: string[] = [];
  if (mode === 'double-background' && !hasSecondSource) reasons.push('双背景模式需要先导入第二图 PNG，并且尺寸与主图一致。');
  if (mode === 'local-color-region' && !hasRoi) reasons.push('局部色区模式需要先绘制处理范围。');
  const config = configOf(document);
  if (config && config.legacyModels.some((model) => model.enabled)) reasons.push('旧专业模型需要先准备资源。');
  return reasons;
}

export function professionalState(document: BackgroundDocumentV2, size: {width: number; height: number}): ProfessionalState {
  const config = configOf(document);
  const combinations = professionalCombinations(size);
  const stagesOnly = config?.execution?.kind === 'stages-only';
  return {
    active: document.professional.active,
    branch: config ? (stagesOnly ? 'stages-only' : 'algorithm') : null,
    algorithmId: config?.recipe ? `${config.recipe.engineId}/${config.recipe.mode}` : null,
    combinationName: config ? (stagesOnly ? combinationNameFor(config.legacyStages, combinations) : null) : null,
    recipeStages: config?.recipe?.stages.length ?? 0,
    combinationStages: config?.legacyStages.length ?? 0,
    backgroundColors: config?.execution?.kind === 'stages-only' ? structuredClone(config.execution.backgroundColors) : [],
    secondSource: config?.secondSourceKey ? structuredClone(config.secondSourceKey) : null,
    scopes: {roi: config?.roi ?? null, keep: config?.keep ?? null, remove: config?.remove ?? null},
    order: config ? describeLegacyOrder(config) : [],
    reasons: professionalReasons(document),
  };
}

/** Loading writes a complete typed branch and always leaves the branch disabled. */
function branch(config: ProfessionalRecipe): BackgroundDocumentV2['professional'] {
  return {active: false, config};
}

function replaceBranch(document: BackgroundDocumentV2, config: ProfessionalRecipe): BackgroundDocumentV2 {
  requireLegacyShape(config);
  const next = structuredClone(document);
  next.professional = branch(config);
  next.result = null;
  return next;
}

function requireLegacyShape(config: ProfessionalRecipe): void {
  v.enumeration(config.algorithmVersion, 'professional.algorithmVersion', [LEGACY_PROFESSIONAL_VERSION]);
  v.array(config.legacyStages, 'professional.legacyStages');
  v.array(config.legacyModels, 'professional.legacyModels');
  v.array(config.legacyManual, 'professional.legacyManual');
}

function retainedInputs(config: ProfessionalRecipe | null) {
  return {
    secondSourceKey: config?.secondSourceKey ? structuredClone(config.secondSourceKey) : null,
    roi: config?.roi ? structuredClone(config.roi) : null,
    keep: config?.keep ? structuredClone(config.keep) : null,
    remove: config?.remove ? structuredClone(config.remove) : null,
    legacyModels: structuredClone(config?.legacyModels ?? []),
    legacyManual: structuredClone(config?.legacyManual ?? []),
  };
}

/**
 * Two catalogue defaults declare an optional parameter as explicit undefined (for example
 * frameronin double-background backgroundColor). A stored contribution walks every own
 * property and rejects undefined, so a loaded recipe carries only parameters it defines.
 * Absent keeps the engine's own default; it does not invent a value.
 */
function definedParameters(recipe: CutoutRecipe): CutoutRecipe {
  const parameters = recipe.parameters as unknown as Record<string, unknown>;
  for (const key of Object.keys(parameters)) if (parameters[key] === undefined) delete parameters[key];
  return recipe;
}

export function loadAlgorithm(document: BackgroundDocumentV2, entry: LegacyAlgorithmCatalogEntry): BackgroundDocumentV2 {
  const previous = configOf(document);
  return replaceBranch(document, {
    algorithmVersion: LEGACY_PROFESSIONAL_VERSION,
    execution: {kind: 'algorithm'},
    recipe: definedParameters(structuredClone(entry.recipe)),
    legacyStages: [],
    ...retainedInputs(previous),
  });
}

export function loadCombination(document: BackgroundDocumentV2, entry: LegacyComboCatalogEntry, backgroundColors: RGB[]): BackgroundDocumentV2 {
  const previous = configOf(document);
  const colors = backgroundColors.length ? backgroundColors : [[255, 255, 255]] as RGB[];
  return replaceBranch(document, {
    algorithmVersion: LEGACY_PROFESSIONAL_VERSION,
    execution: {kind: 'stages-only', backgroundColors: structuredClone(colors)},
    recipe: null,
    legacyStages: structuredClone(entry.stages),
    ...retainedInputs(previous),
  });
}

export function setProfessionalActive(document: BackgroundDocumentV2, active: boolean, size: {width: number; height: number}): BackgroundDocumentV2 {
  const wanted = v.bool(active, 'professional.active');
  if (wanted) {
    const config = configOf(document);
    if (!config) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.config');
    requireLegacyReady(config);
    const reasons = professionalReasons(document);
    if (reasons.length) v.invalid('BG_PROFESSIONAL_NOT_READY', 'professional.reasons');
    v.integer(size.width, 'professional.size.width', 1);
    v.integer(size.height, 'professional.size.height', 1);
  }
  const next = structuredClone(document);
  next.professional.active = wanted;
  next.result = null;
  return next;
}

/** Mark a compatible recipe as user-owned while keeping every stage and its order. */
export function copyAsCustom(document: BackgroundDocumentV2): BackgroundDocumentV2 {
  const config = configOf(document);
  if (!config?.recipe) v.invalid('BG_KERNEL_OPERATION_MISMATCH', 'professional.recipe');
  const next = structuredClone(document);
  (next.professional.config!.recipe as {preset: string}).preset = 'custom';
  next.result = null;
  return next;
}

export function clearProfessional(document: BackgroundDocumentV2): BackgroundDocumentV2 {
  const next = structuredClone(document);
  next.professional = {active: false, config: null};
  next.result = null;
  return next;
}

function settable(document: BackgroundDocumentV2): ProfessionalRecipe {
  const config = configOf(document);
  if (!config) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.config');
  return config;
}

function writeRecipeParameter(config: ProfessionalRecipe, key: string, value: unknown): void {
  const recipe = config.recipe;
  if (!recipe) v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH', 'professional.recipe');
  const controls = legacyAlgorithmCatalog({width: 1, height: 1}).find((row) => row.engineId === recipe.engineId && row.mode === recipe.mode)?.controls;
  const spec = controls?.find((control) => control.key === key);
  if (!spec) v.invalid('BG_ENUM_INVALID', 'professional.recipe.parameters');
  (recipe.parameters as unknown as Record<string, unknown>)[key] = structuredClone(value);
}

export function setRecipeParameter(document: BackgroundDocumentV2, key: string, value: unknown): BackgroundDocumentV2 {
  const next = structuredClone(document);
  writeRecipeParameter(settable(next), key, value);
  next.result = null;
  return next;
}

/** Recipe steps keep their original order and repeats; editing never reorders or de-duplicates. */
export function setRecipeStage(document: BackgroundDocumentV2, index: number, key: string, value: unknown): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const stages = settable(next).recipe?.stages;
  const stage = stages?.[v.integer(index, 'professional.recipe.stageIndex', 0, (stages?.length ?? 0) - 1)];
  if (!stage) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.recipe.stages');
  (stage as unknown as Record<string, unknown>)[key] = structuredClone(value);
  validateStage(stage, {width: 1, height: 1});
  next.result = null;
  return next;
}

export function setCombinationStage(document: BackgroundDocumentV2, index: number, key: string, value: unknown): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const config = settable(next);
  const stage = config.legacyStages[v.integer(index, 'professional.legacyStageIndex', 0, config.legacyStages.length - 1)];
  if (!stage) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.legacyStages');
  (stage as unknown as Record<string, unknown>)[key] = structuredClone(value);
  validateStage(stage, {width: 1, height: 1});
  next.result = null;
  return next;
}

export function setCombinationBackgroundColor(document: BackgroundDocumentV2, index: number, color: RGB): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const execution = settable(next).execution;
  if (execution?.kind !== 'stages-only') v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH', 'professional.execution');
  v.rgb(color, 'professional.backgroundColors');
  execution.backgroundColors[v.integer(index, 'professional.backgroundColorIndex', 0, execution.backgroundColors.length - 1)] = structuredClone(color);
  next.result = null;
  return next;
}

export function addCombinationBackgroundColor(document: BackgroundDocumentV2, color: RGB = [255, 255, 255]): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const execution = settable(next).execution;
  if (execution?.kind !== 'stages-only') v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH', 'professional.execution');
  v.rgb(color, 'professional.backgroundColors');
  execution.backgroundColors.push(structuredClone(color));
  next.result = null;
  return next;
}

export function removeCombinationBackgroundColor(document: BackgroundDocumentV2, index: number): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const execution = settable(next).execution;
  if (execution?.kind !== 'stages-only') v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH', 'professional.execution');
  const at = v.integer(index, 'professional.backgroundColorIndex', 0, execution.backgroundColors.length - 1);
  execution.backgroundColors.splice(at, 1);
  next.result = null;
  return next;
}

export function setSecondSource(document: BackgroundDocumentV2, key: SourceKey | null, size: {width: number; height: number}): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const config = settable(next);
  if (key === null) config.secondSourceKey = null;
  else {
    validateSourceKey(key, 'professional.secondSourceKey');
    if (key.width !== size.width || key.height !== size.height) v.invalid('BG_SECOND_SOURCE_DIMENSIONS', 'professional.secondSourceKey');
    config.secondSourceKey = structuredClone(key);
  }
  next.result = null;
  return next;
}

export function setProfessionalScope(document: BackgroundDocumentV2, which: ProfessionalScopeKind, value: Scope | MaskRef | null): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const config = settable(next);
  v.enumeration(which, 'professional.scope', PROFESSIONAL_SCOPE_KINDS);
  const config2 = config as unknown as Record<ProfessionalScopeKind, unknown>;
  if (value === null) config2[which] = null;
  else if (which === 'roi') { validateScopeShape(value as Scope, 'professional.roi'); config2.roi = structuredClone(value as Scope); }
  else { validateMaskRef(value as MaskRef, 'professional.' + which); config2[which] = structuredClone(value as MaskRef); }
  next.result = null;
  return next;
}

/** In-place applier for the session edit and gesture callbacks, which own the draft document. */
export function applyProfessionalChange(document: BackgroundDocumentV2, change: (draft: BackgroundDocumentV2) => BackgroundDocumentV2): void {
  const next = change(document);
  document.professional = next.professional;
  document.result = null;
}

/** Which holder a canvas point pick writes into. */
export type PointPickTarget = {branch: 'recipe-parameters' | 'recipe-stage' | 'combination-stage'; stageIndex: number; key: string; replaceSample?: number};

/**
 * Write one picked canvas point into the exact control that asked for it. The workspace
 * owns this because the advanced page is unmounted while the pick happens.
 */
export function applyPointPick(document: BackgroundDocumentV2, target: PointPickTarget, sample: ColorSample): BackgroundDocumentV2 {
  const next = structuredClone(document);
  const config = next.professional.config;
  if (!config) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.config');
  if (target.branch === 'recipe-parameters') {
    const parameters = config.recipe?.parameters as unknown as Record<string, unknown> | undefined;
    if (!parameters) v.invalid('BG_LEGACY_BRANCH_RECIPE_MISMATCH', 'professional.recipe');
    parameters[target.key] = mergePoint(parameters[target.key], sample, target.replaceSample);
    next.result = null;
    return next;
  }
  const list = target.branch === 'recipe-stage' ? config.recipe?.stages : config.legacyStages;
  const stage = list?.[target.stageIndex];
  if (!stage) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.stage');
  const holder = stage as unknown as Record<string, unknown>;
  holder[target.key] = mergePoint(holder[target.key], sample, target.replaceSample);
  next.result = null;
  return next;
}

/** Replacing one sample keeps every other sample and its order; appending adds one at the end. */
function mergePoint(current: unknown, sample: ColorSample, replaceSample?: number): unknown {
  if (replaceSample === undefined) return {x: sample.x, y: sample.y};
  const list = Array.isArray(current) ? (current as ColorSample[]).slice() : [];
  list[replaceSample] = sample;
  for (let at = 0; at < list.length; at += 1) if (list[at] === undefined) v.invalid('BG_ARRAY_INVALID', 'professional.samples');
  return list;
}

export type PreparedProfessionalChange = {document: BackgroundDocumentV2; resources: HistoryResourceBundle};

function emptyResources(blobs: HistoryResourceBundle['blobs'] = [], sources: HistoryResourceBundle['sources'] = []): HistoryResourceBundle {
  return {blobs, pngs: [], sources};
}

/**
 * A drawn scope becomes a source-bound coverage mask carried with the same edit, exactly
 * like the compensation masks, so B14 persists mask and document in one transaction.
 */
export async function prepareProfessionalScope(
  validated: ValidatedBackgroundDocument,
  request: {which: ProfessionalScopeKind; points: PixelPoint[]; radius: number; hardness: number; opacity: number; sourceSnapshotId?: string},
): Promise<PreparedProfessionalChange> {
  const captured = structuredClone(request);
  v.object(captured, 'professional.scope', ['which', 'points', 'radius', 'hardness', 'opacity'], ['sourceSnapshotId']);
  const which = v.enumeration(captured.which, 'professional.scope.which', PROFESSIONAL_SCOPE_KINDS);
  const document = validated.document, resources = validated.resources;
  if (!document.professional.config) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.config');
  const sourceSnapshotId = v.text(captured.sourceSnapshotId ?? document.repairs.brush.sourceSnapshotId, 'professional.scope.sourceSnapshotId');
  resources.assertSameFrame([document.sourceSnapshotId, sourceSnapshotId], 'professional.scope.sourceSnapshotId');
  const metadata = resources.snapshot(sourceSnapshotId);
  const coverage = buildBrushCoverage(metadata.width, metadata.height, {
    points: captured.points, radius: captured.radius as number, hardness: captured.hardness as number, opacity: captured.opacity as number,
  }, undefined);
  const bytes = coverage.slice(), sha256 = await hashBytes(bytes);
  const stamp = await inputHash({which, sourceSnapshotId, width: metadata.width, height: metadata.height, sha256, points: captured.points});
  const mask: MaskRef = {blobId: 'bg-professional-mask-' + stamp.slice(7), sha256, byteLength: bytes.length, format: 'u8-coverage', width: metadata.width, height: metadata.height, snapshotId: sourceSnapshotId};
  // roi is a Scope in the contract; keep and remove are bare coverage masks.
  const written = which === 'roi' ? {kind: 'mask' as const, mask} : mask;
  const next = setProfessionalScope(document, which, written);
  return {document: next, resources: emptyResources([{ref: mask, bytes}])};
}

/**
 * Import a second image as a real source the pipeline can read as the secondary input.
 * The key must be the stored image's own key so the durable save can resolve it again.
 */
export async function prepareSecondSource(
  validated: ValidatedBackgroundDocument,
  request: {imageId: string; raster: Raster; key?: SourceKey},
): Promise<PreparedProfessionalChange & {key: SourceKey}> {
  const captured = structuredClone(request);
  v.object(captured, 'professional.secondSource', ['imageId', 'raster'], ['key']);
  const imageId = v.text(captured.imageId, 'professional.secondSource.imageId');
  const document = validated.document;
  if (!document.professional.config) v.invalid('BG_LEGACY_STAGE_REQUIRED', 'professional.config');
  const main = validated.resources.snapshot(document.sourceSnapshotId);
  const raster: Raster = captured.raster as Raster;
  v.integer(raster.width, 'professional.secondSource.width', 1);
  v.integer(raster.height, 'professional.secondSource.height', 1);
  if (!(raster.rgba instanceof Uint8ClampedArray) || raster.rgba.length !== raster.width * raster.height * 4) v.invalid('BG_PIPELINE_RASTER_INVALID', 'professional.secondSource');
  if (raster.width !== main.width || raster.height !== main.height) v.invalid('BG_SECOND_SOURCE_DIMENSIONS', 'professional.secondSource');
  const bytes = new Uint8Array(raster.rgba);
  let key: SourceKey;
  if (captured.key === undefined) key = {imageId, pixelHash: await hashBytes(bytes), width: raster.width, height: raster.height};
  else {
    key = structuredClone(captured.key) as SourceKey;
    // The bound identity must describe these exact pixels, not a neighbouring revision.
    if (key.imageId !== imageId || key.width !== raster.width || key.height !== raster.height) v.invalid('BG_SECOND_SOURCE_IDENTITY', 'professional.secondSource.key');
    if (key.pixelHash !== await hashBytes(bytes)) v.invalid('BG_SECOND_SOURCE_HASH_MISMATCH', 'professional.secondSource.key');
  }
  validateSourceKey(key, 'professional.secondSource.key');
  const next = structuredClone(document);
  next.professional.config!.secondSourceKey = structuredClone(key);
  next.result = null;
  return {document: next, resources: emptyResources([], [{key: structuredClone(key), raster: {width: raster.width, height: raster.height, rgba: new Uint8ClampedArray(bytes)}}]), key};
}

export function canLoadAlgorithm(entry: LegacyAlgorithmCatalogEntry, document: BackgroundDocumentV2, size: {width: number; height: number}): string[] {
  const config = configOf(document);
  const state = professionalState(document, size);
  return candidateReasons(document, entry.mode, state.secondSource !== null, config?.roi !== null && config?.roi !== undefined);
}

export type ProfessionalScope = Scope;
