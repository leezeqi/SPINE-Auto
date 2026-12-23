import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import type { FramePreset, TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseProductionTask, type ProductionTask } from '../role-production/contracts/production.ts';
import {
  productionPlanBasisRevision,
  productionPlanBusinessId,
  productionTaskId,
  roleProductionTaskIdempotencyKey,
  type ProductionTaskIdentityScope,
} from '../role-production/identifiers.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { GenerationBackground } from '../background-removal/generationBackground.ts';
import { parseProductionPlan, taskPromptOverrideKey, type TaskPromptOverride, type PlannedTask, type ProductionPlan } from './contracts.ts';
import { parseExactFrameInput, type ExactFrameInput } from '../role-production/contracts/frame-input.ts';
import { parseRequirementPlanInput, type RequirementPlanInput } from './requirement-inputs.ts';
import { parsePlanGenerationContext, type PlanGenerationContext } from './generation-context.ts';
import { parseWeaponImageInput, validateWeaponImageInputs, weaponImageOutputScope, type WeaponImageInput } from './weapon-image-inputs.ts';

type CompileProductionPlanInput = {
  projectId?: string;
  draftId: string;
  profile: TemplateProductionProfile;
  identityRevision: string | null;
  identityStatus: 'available' | 'failed' | 'skipped' | 'unknown';
  identityHasImage?: boolean;
  imageExecution?: 'provider' | 'local-import' | 'offline-test-adapter';
  workflowMode?: 'automatic' | 'step';
  frameSelectionRevision?: string | null;
  selectedFramePresetIds?: string[];
  projectFramePresets?: FramePreset[];
  generationBackground?: GenerationBackground;
  frameInputs?: ExactFrameInput[];
  requirementInputs?: RequirementPlanInput[];
  weaponImageInputs?: WeaponImageInput[];
  generationContext?: PlanGenerationContext;
  styleLockRevision?: string | null;
  styleReferenceCount?: number;
  styleReferenceArtifactRefs?: string[];
  identityReferenceArtifactRef?: string | null;
  taskPromptOverrides?: TaskPromptOverride[];
  overlay: {
    overlayRevision: string | null;
    enabledComponentIds: string[];
    disabledComponentIds: string[];
    addedComponentIds: string[];
  };
};

export function compileProductionPlan(input: CompileProductionPlanInput): ProductionPlan {
  if (input.profile.status !== 'ready') throw planError('PLAN_PROFILE_NOT_READY');
  if (input.styleReferenceCount !== undefined && (!Number.isSafeInteger(input.styleReferenceCount) || input.styleReferenceCount < 0)) throw planError('PLAN_STYLE_REFERENCE_COUNT_INVALID');
  const disabled = new Set(input.overlay.disabledComponentIds);
  const enabled = new Set(input.overlay.enabledComponentIds);
  const included = input.profile.deliveryComponents.filter((component) => (
    component.requirement !== 'diagnostic-only'
    && !disabled.has(component.componentId)
    && (component.condition.kind !== 'overlay-enabled' || enabled.has(component.componentId))
  ));
  const allowedComponentIds = new Set([...included.map((entry) => entry.componentId), ...input.overlay.addedComponentIds]);
  const weaponComponentIds = new Set(input.profile.weaponProfiles.flatMap((entry) => entry.componentIds));
  const allFramePresets = [...input.profile.framePresets, ...(input.projectFramePresets ?? [])];
  if (new Set(allFramePresets.map((entry) => entry.framePresetId)).size !== allFramePresets.length) throw planError('PLAN_FRAME_PRESET_DUPLICATE');
  const selectedFramePresetIds = input.selectedFramePresetIds === undefined
    ? new Set(input.profile.framePresets.filter((entry) => entry.targetComponentIds.some((componentId) => allowedComponentIds.has(componentId))).map((entry) => entry.framePresetId))
    : new Set(input.selectedFramePresetIds);
  if (selectedFramePresetIds.size !== (input.selectedFramePresetIds?.length ?? selectedFramePresetIds.size)
    || selectedFramePresetIds.size === 0 && !(input.weaponImageInputs?.length)) throw planError('PLAN_FRAME_SELECTION_INVALID');
  if ([...selectedFramePresetIds].some((framePresetId) => !allFramePresets.some((entry) => entry.framePresetId === framePresetId))) throw planError('PLAN_FRAME_SELECTION_INVALID');
  const selectedFramePresets = allFramePresets.filter((entry) => selectedFramePresetIds.has(entry.framePresetId));
  const taskPromptOverrides = input.taskPromptOverrides?.map((entry) => ({ ...entry })).sort((left, right) => compareUnicodeCodePoints(taskPromptOverrideKey(left), taskPromptOverrideKey(right)));
  if (taskPromptOverrides && (new Set(taskPromptOverrides.map(taskPromptOverrideKey)).size !== taskPromptOverrides.length || taskPromptOverrides.some((entry) => Boolean(entry.framePresetId) === Boolean(entry.weaponReferenceRevision) || (entry.weaponReferenceRevision ? !input.weaponImageInputs?.some((reference) => reference.revision === entry.weaponReferenceRevision) : !selectedFramePresetIds.has(entry.framePresetId!)) || typeof entry.taskSupplement !== 'string' || !entry.taskSupplement || entry.taskSupplement.length > 2000 || entry.taskSupplement.includes('\u0000')))) throw planError('PLAN_TASK_PROMPT_OVERRIDES_INVALID');
  const frameInputs = input.frameInputs?.map((entry) => parseExactFrameInput(entry)).sort((left, right) => compareUnicodeCodePoints(left.framePresetId, right.framePresetId));
  const requirementInputs = input.requirementInputs?.map((entry) => parseRequirementPlanInput(entry)).sort((a, b) => compareUnicodeCodePoints(a.requirement.requirementId, b.requirement.requirementId));
  if (requirementInputs && !frameInputs) throw planError('PLAN_REQUIREMENT_EXACT_FRAMES_REQUIRED');
  for (const entry of requirementInputs ?? []) {
    const component = input.profile.deliveryComponents.find((item) => item.componentId === entry.requirement.componentId);
    if (!component || entry.requirement.pixelOwnerKey !== component.pixelOwnerId || entry.requirement.attachmentUseRefs.some((ref) => !component.useIds.includes(ref))) throw planError('PLAN_REQUIREMENT_COMPONENT_INVALID');
  }
  const projectId = input.projectId ?? input.draftId;
  if (frameInputs?.some((entry) => entry.generationReferences && entry.generationReferences.projectId !== projectId)) throw planError('PLAN_GENERATION_REFERENCE_PROJECT_MISMATCH');
  const weaponImageInputs = input.weaponImageInputs?.map((entry) => parseWeaponImageInput(entry)).sort((a, b) => compareUnicodeCodePoints(a.revision, b.revision));
  if (weaponImageInputs && !requirementInputs) throw planError('PLAN_WEAPON_FROZEN_REQUIREMENTS_REQUIRED');
  const generationContext = input.generationContext ? parsePlanGenerationContext(input.generationContext) : undefined;
  const planBasisRevision = productionPlanBasisRevision({
    projectId,
    draftId: input.draftId,
    templateId: input.profile.templateId,
    profileRevision: input.profile.profileRevision,
    identityRevision: input.identityRevision,
    overlayRevision: input.overlay.overlayRevision,
    ...(frameInputs ? { frameInputsHash: workspaceHash(frameInputs) } : {}),
    ...(requirementInputs ? { requirementInputsHash: workspaceHash(requirementInputs) } : {}),
    ...(weaponImageInputs ? { weaponImageInputsHash: workspaceHash(weaponImageInputs) } : {}),
    ...(generationContext ? { generationContextHash: workspaceHash(generationContext) } : {}),
    ...(input.styleLockRevision !== undefined ? { styleLockRevision: input.styleLockRevision } : {}),
    ...(taskPromptOverrides ? { taskPromptOverridesHash: workspaceHash(taskPromptOverrides) } : {}),
    ...(input.generationBackground !== undefined ? { generationBackground: input.generationBackground } : {}),
    ...(input.workflowMode !== undefined || input.frameSelectionRevision !== undefined ? { workflowMode: input.workflowMode ?? 'automatic', frameSelectionRevision: input.frameSelectionRevision ?? null } : {}),
  });
  const scopeBase = { projectId, draftId: input.draftId, planBasisRevision };
  const identityUsable = input.identityStatus === 'available' || input.identityStatus === 'unknown';
  const frameTasks = selectedFramePresets.map((preset) => plannedTask({
    scopeBase,
    nodeSemanticKey: `frame-capture:${preset.framePresetId}`,
    kind: 'frame-capture',
    inputs: [`profile:${input.profile.profileRevision}`, `preset:${preset.framePresetId}`, ...(frameInputs ? [`capture:${frameInputs.find((entry) => entry.framePresetId === preset.framePresetId)?.capture.revision ?? 'missing'}`] : [])],
    outputs: [`frame-color-alpha:${preset.framePresetId}`],
    dependencies: [],
    capability: 'spine-runtime-3.8',
    feeClass: 'local',
    strategy: [{ strategyId: 'exact-frame-capture', ordinal: 0, capability: 'spine-runtime-3.8', fallbackTo: null }],
    fallback: null,
    status: 'planned',
    targets: preset.targetComponentIds,
    identityDependent: false,
    identityRevision: input.identityRevision,
    imageTaskSpec: null,
    profile: input.profile,
  }));
  const frameTaskByPreset = new Map(selectedFramePresets.map((preset, index) => [preset.framePresetId, frameTasks[index]!]));
  const owners = new Map<string, string>();
  const requirementPublications = new Map<string, string>();
  const productionTasks: PlannedTask[] = [];
  const framePipelines = new Map<string, { frame: PlannedTask; generated: PlannedTask; normalized: PlannedTask; background: PlannedTask; detection: PlannedTask }>();

  const appendTask = (taskInput: Parameters<typeof plannedTask>[0]): PlannedTask => {
    const task = plannedTask(taskInput);
    productionTasks.push(task);
    return task;
  };

  function addSpecialGroup(
    tag: string,
    kind: 'special-part' | 'weapon' | 'effect',
    componentIds: string[],
    presetIds: string[],
    strategy: ProductionTask['strategyChain'],
    identityDependent = true,
  ): void {
    const targets = componentIds.filter((id) => allowedComponentIds.has(id) && !owners.has(id) && (kind === 'weapon' || !weaponComponentIds.has(id))).sort(compareUnicodeCodePoints);
    if (!targets.length) return;
    const pipelines = presetIds.map((presetId) => framePipelines.get(presetId)?.detection).filter((entry): entry is PlannedTask => Boolean(entry));
    const productionSources = pipelines;
    const capability = `local-${kind}`;
    const task = appendTask({
      scopeBase,
      nodeSemanticKey: `${kind}:${tag}`,
      kind,
      inputs: [`profile:${input.profile.profileRevision}`, ...productionSources.flatMap((entry) => entry.task.outputRefs), ...(identityDependent && input.identityRevision ? [`identity:${input.identityRevision}`] : [])],
      outputs: [`production:${tag}:${workspaceHash(targets)}`],
      dependencies: productionSources.map((entry) => entry.task.taskId),
      capability,
      feeClass: 'local',
      strategy: strategy.length ? strategy : [{ strategyId: tag, ordinal: 0, capability, fallbackTo: null }],
      fallback: 'record-missing-and-continue',
      status: productionSources.length > 0 && (!identityDependent || identityUsable) ? 'planned' : 'skipped',
      targets,
      identityDependent,
      identityRevision: identityDependent ? input.identityRevision : null,
      imageTaskSpec: null,
      profile: input.profile,
    });
    for (const target of targets) owners.set(target, task.task.taskId);
  }

  function addOrdinaryPipeline(componentId: string, presetId?: string | null): void {
    const preset = presetId === null ? null : presetId !== undefined ? selectedFramePresets.find((entry) => entry.framePresetId === presetId) ?? null : [...selectedFramePresets]
      .filter((entry) => entry.targetComponentIds.includes(componentId))
      .sort((left, right) => compareUnicodeCodePoints(left.framePresetId, right.framePresetId))[0] ?? null;
    const pipeline = preset ? framePipelines.get(preset.framePresetId) ?? null : null;
    const status: ProductionTask['status'] = identityUsable ? 'planned' : 'skipped';
    const tag = `ordinary-${componentId}${requirementInputs && preset ? `-frame-${preset.framePresetId}` : ''}`;
    if (!pipeline) {
      const unavailable = appendTask({
        scopeBase,
        nodeSemanticKey: `publish:uncovered-${componentId}`,
        kind: 'publish',
        inputs: [`profile:${input.profile.profileRevision}`],
        outputs: [`missing-component:${componentId}`],
        dependencies: [],
        capability: 'local-publish',
        feeClass: 'local',
        strategy: [{ strategyId: 'manual-frame-required', ordinal: 0, capability: 'local-publish', fallbackTo: null }],
        fallback: 'manual-frame-required',
        status: 'skipped',
        targets: [componentId],
        identityDependent: true,
        identityRevision: input.identityRevision,
        imageTaskSpec: null,
        profile: input.profile,
      });
      owners.set(componentId, unavailable.task.taskId);
      return;
    }
    const registrationDependencies = [pipeline.detection, pipeline.frame];
    const registration = appendLocalStep('registration', `registration:${tag}`, registrationDependencies, [`spatial-registration:${tag}`], [componentId], status);
    const segmentation = appendLocalStep('segmentation', `segmentation:${tag}`, [pipeline.background, pipeline.detection, registration], [`component-mask:${tag}`], [componentId], status);
    const crop = appendLocalStep('crop', `crop:${tag}`, [segmentation], [`component-crop:${tag}`], [componentId], status);
    const published = appendLocalStep('publish', `publish:${tag}`, [crop], [`published-component:${tag}`], [componentId], status);
    if (!owners.has(componentId)) owners.set(componentId, published.task.taskId);
    if (frameInputs) requirementPublications.set(`${componentId}/${frameInputs.find((entry) => entry.framePresetId === preset!.framePresetId)!.capture.revision}`, published.task.taskId);
  }

  function appendLocalStep(
    kind: 'normalize' | 'background-removal' | 'detection' | 'registration' | 'segmentation' | 'crop' | 'publish',
    nodeSemanticKey: string,
    dependencies: PlannedTask[],
    outputs: string[],
    targets: string[],
    status: ProductionTask['status'],
  ): PlannedTask {
    const capability = `local-${kind}`;
    return appendTask({
      scopeBase,
      nodeSemanticKey,
      kind,
      inputs: [`profile:${input.profile.profileRevision}`, ...dependencies.flatMap((entry) => entry.task.outputRefs)],
      outputs,
      dependencies: dependencies.map((entry) => entry.task.taskId),
      capability,
      feeClass: 'local',
      strategy: [{ strategyId: `${kind}-v1`, ordinal: 0, capability, fallbackTo: null }],
      fallback: 'record-missing-and-continue',
      status,
      targets,
      identityDependent: true,
      identityRevision: input.identityRevision,
      imageTaskSpec: null,
      profile: input.profile,
    });
  }

  for (const preset of selectedFramePresets) {
    const frame = frameTaskByPreset.get(preset.framePresetId)!;
    const forcedSpecialTargets = [
      ...input.profile.effectRules.filter((rule) => rule.outputKind !== 'none' && rule.framePresetIds.includes(preset.framePresetId)).flatMap((rule) => rule.componentIds),
      ...input.profile.specialPartRules.rules.filter((rule) => rule.framePresetIds.includes(preset.framePresetId)).map((rule) => rule.componentId),
    ];
    const targets = [...new Set([...preset.targetComponentIds, ...forcedSpecialTargets])].filter((componentId) => allowedComponentIds.has(componentId) && !weaponComponentIds.has(componentId)).sort(compareUnicodeCodePoints);
    // A selected frame still requests one full character image even when its
    // current locating clues only cover a weapon. Clues are not output pixels.
    const tag = `frame-${preset.framePresetId}`;
    const status: ProductionTask['status'] = identityUsable ? 'planned' : 'skipped';
    const sourceFrame = frameInputs?.find((entry) => entry.framePresetId === preset.framePresetId);
    const frameArtifactRef = sourceFrame?.generationReferences?.character.artifact.artifactRef ?? sourceFrame?.capture.artifacts.color.artifactRef;
    const exactReferenceRefs = frameArtifactRef && input.styleReferenceArtifactRefs
      ? [frameArtifactRef, ...(input.identityHasImage && input.identityReferenceArtifactRef ? [input.identityReferenceArtifactRef] : []), ...input.styleReferenceArtifactRefs]
      : null;
    const referenceCount = exactReferenceRefs ? new Set(exactReferenceRefs).size : 1 + (input.identityHasImage && input.identityRevision ? 1 : 0) + (input.styleReferenceCount ?? 0);
    const generated = appendTask({
      scopeBase,
      nodeSemanticKey: `image-generation:${tag}`,
      kind: 'image-generation',
      inputs: [`profile:${input.profile.profileRevision}`, ...frame.task.outputRefs, ...(input.identityRevision ? [`identity:${input.identityRevision}`] : []), ...(input.styleLockRevision ? [`style-lock:${input.styleLockRevision}`] : [])],
      outputs: [`production-image:${tag}`],
      dependencies: [frame.task.taskId],
      capability: 'image-generation',
      feeClass: input.imageExecution === 'provider' || input.imageExecution === undefined ? 'unknown' : 'local',
      strategy: [{ strategyId: 'generate-frame-guided-character-image', ordinal: 0, capability: 'image-generation', fallbackTo: null }],
      fallback: 'record-missing-and-continue',
      status,
      targets,
      identityDependent: true,
      identityRevision: input.identityRevision,
      imageTaskSpec: {
        schemaVersion: 'image-task-spec-2',
        outputScope: { kind: 'full-character-frame' },
        operation: 'image-edit',
        referenceCount,
        requiresMask: false,
        requiresAlpha: false,
        size: imageSize(input.profile, targets),
        outputFormat: 'png',
        batchCount: 1,
        execution: input.imageExecution ?? 'provider',
      },
      ...(taskPromptOverrides ? { taskSupplement: taskPromptOverrides.find((entry) => entry.framePresetId === preset.framePresetId)?.taskSupplement ?? '' } : {}),
      profile: input.profile,
    });
    const normalized = appendLocalStep('normalize', `normalize:${tag}`, [generated], [`normalized-image:${tag}`], targets, status);
    const background = appendLocalStep('background-removal', `background-removal:${tag}`, [normalized], [`foreground-mask:${tag}`], targets, status);
    const detection = appendLocalStep('detection', `detection:${tag}`, [background], [`component-detection:${tag}`], targets, status);
    framePipelines.set(preset.framePresetId, { frame, generated, normalized, background, detection });
  }

  const weaponImageTasks = new Map<string, PlannedTask[]>();
  for (const reference of weaponImageInputs ?? []) {
    const targets = [...new Set(reference.requirementIds.map((id) => requirementInputs!.find((entry) => entry.requirement.requirementId === id)?.requirement.componentId))];
    const weapon = input.profile.weaponProfiles.find((entry) => entry.weaponId === reference.weaponId);
    if (!weapon || targets.some((id) => !id || !weapon.componentIds.includes(id) || !allowedComponentIds.has(id))) throw planError('PLAN_WEAPON_COMPONENT_MISMATCH');
    const componentIds = targets as string[];
    const tag = `weapon-${reference.revision.slice(7)}`;
    const status = identityUsable ? 'planned' as const : 'skipped' as const;
    const generated = appendTask({
      scopeBase, nodeSemanticKey: `image-generation:${tag}`, kind: 'image-generation',
      inputs: [`profile:${input.profile.profileRevision}`, `weapon-reference:${reference.revision}`, ...(input.identityRevision ? [`identity:${input.identityRevision}`] : []), ...(input.styleLockRevision ? [`style-lock:${input.styleLockRevision}`] : [])],
      outputs: [`production-image:${tag}`], dependencies: [], capability: 'image-generation',
      feeClass: input.imageExecution === 'provider' || input.imageExecution === undefined ? 'unknown' : 'local',
      strategy: [{ strategyId: 'generate-reference-guided-weapon-image', ordinal: 0, capability: 'image-generation', fallbackTo: null }],
      fallback: 'record-missing-and-continue', status, targets: componentIds, identityDependent: true, identityRevision: input.identityRevision,
      imageTaskSpec: { schemaVersion: 'image-task-spec-2', outputScope: weaponImageOutputScope(reference), operation: 'image-edit',
        referenceCount: new Set([reference.referenceArtifact.artifactRef, ...(input.identityHasImage && input.identityReferenceArtifactRef ? [input.identityReferenceArtifactRef] : []), ...(input.styleReferenceArtifactRefs ?? [])]).size,
        requiresMask: false, requiresAlpha: false, size: imageSize(input.profile, componentIds), outputFormat: 'png', batchCount: 1, execution: input.imageExecution ?? 'provider' },
      ...(taskPromptOverrides ? { taskSupplement: taskPromptOverrides.find((entry) => entry.weaponReferenceRevision === reference.revision)?.taskSupplement ?? '' } : {}),
      profile: input.profile,
    });
    const normalized = appendLocalStep('normalize', `normalize:${tag}`, [generated], [`normalized-image:${tag}`], componentIds, status);
    const foreground = appendLocalStep('background-removal', `background-removal:${tag}`, [normalized], [`foreground-mask:${tag}`], componentIds, status);
    weaponImageTasks.set(reference.revision, [generated, normalized, foreground]);
  }

  for (const effect of input.profile.effectRules.filter((entry) => entry.outputKind !== 'none')) {
    addSpecialGroup(`effect-${effect.effectId}`, 'effect', effect.componentIds, effect.framePresetIds, effect.strategyChain, false);
  }
  for (const weapon of input.profile.weaponProfiles) {
    // The legacy extractor consumes a role-frame state. Keep it unavailable
    // until TASK 12 binds independent weapon images; never fall back to roles.
    addSpecialGroup(`weapon-${weapon.weaponId}`, 'weapon', weapon.componentIds, [], weapon.strategyChain);
  }
  for (const rule of input.profile.specialPartRules.rules) {
    addSpecialGroup(`special-${rule.ruleId}`, 'special-part', [rule.componentId], rule.framePresetIds, rule.strategyChain);
  }
  for (const componentId of included.map((entry) => entry.componentId).sort(compareUnicodeCodePoints)) {
    const declared = requirementInputs?.filter((entry) => entry.requirement.componentId === componentId);
    if (owners.has(componentId)) {
      if (!declared?.length || !input.profile.specialPartRules.rules.some((rule) => rule.componentId === componentId)) continue;
      const presets = selectedFramePresets.filter((preset) => preset.targetComponentIds.includes(componentId) && declared.some((entry) => entry.requirement.sourceStatus === 'observable' && entry.inputPins.frameCaptureRevision === frameInputs!.find((frame) => frame.framePresetId === preset.framePresetId)?.capture.revision));
      for (const preset of presets) addOrdinaryPipeline(componentId, preset.framePresetId);
      continue;
    }
    if (!declared?.length) { addOrdinaryPipeline(componentId); continue; }
    const presets = selectedFramePresets.filter((preset) => preset.targetComponentIds.includes(componentId) && declared.some((entry) => entry.requirement.sourceStatus === 'observable' && entry.inputPins.frameCaptureRevision === frameInputs!.find((frame) => frame.framePresetId === preset.framePresetId)?.capture.revision));
    if (!presets.length) addOrdinaryPipeline(componentId, null);
    for (const preset of presets) addOrdinaryPipeline(componentId, preset.framePresetId);
  }
  for (const componentId of [...input.overlay.addedComponentIds].sort(compareUnicodeCodePoints)) {
    if (owners.has(componentId)) continue;
    if (frameInputs) { addOrdinaryPipeline(componentId); continue; }
    const status: ProductionTask['status'] = identityUsable ? 'planned' : 'skipped';
    const task = appendTask({
      scopeBase,
      nodeSemanticKey: `image-generation:overlay-${componentId}`,
      kind: 'image-generation',
      inputs: [`profile:${input.profile.profileRevision}`, ...(input.identityRevision ? [`identity:${input.identityRevision}`] : [])],
      outputs: [`production:overlay-${componentId}:${workspaceHash(componentId)}`],
      dependencies: [],
      capability: 'image-generation',
      feeClass: input.imageExecution === 'provider' || input.imageExecution === undefined ? 'unknown' : 'local',
      strategy: [{ strategyId: 'user-overlay-local-or-provider', ordinal: 0, capability: 'image-generation', fallbackTo: null }],
      fallback: 'record-missing-and-continue',
      status,
      targets: [componentId],
      identityDependent: true,
      identityRevision: input.identityRevision,
      imageTaskSpec: {
        schemaVersion: 'image-task-spec-1',
        operation: input.identityHasImage && input.identityRevision ? 'image-edit' : 'text-to-image',
        referenceCount: input.identityHasImage && input.identityRevision ? 1 : 0,
        requiresMask: false,
        requiresAlpha: false,
        size: '1024x1024',
        outputFormat: 'png',
        batchCount: 1,
        execution: input.imageExecution ?? 'provider',
      },
      profile: input.profile,
    });
    owners.set(componentId, task.task.taskId);
  }

  const tasks = [...frameTasks, ...productionTasks].sort((left, right) => compareUnicodeCodePoints(left.task.taskId, right.task.taskId));
  const requirementOwners = requirementInputs?.map((entry) => ({ requirementId: entry.requirement.requirementId, taskId: entry.requirement.sourceStatus === 'observable' ? requirementPublications.get(`${entry.requirement.componentId}/${entry.inputPins.frameCaptureRevision}`) ?? null : null }));
  if (requirementInputs) {
    for (const task of tasks) task.requirementIds = [];
    // Image responsibility is not a published component or a satisfied need.
    for (const reference of weaponImageInputs ?? []) for (const task of weaponImageTasks.get(reference.revision)!) task.requirementIds = [...reference.requirementIds];
    for (const owner of requirementOwners!) {
      const visit = (taskId: string) => { const entry = tasks.find((task) => task.task.taskId === taskId)!; if (entry.requirementIds!.includes(owner.requirementId)) return; entry.requirementIds!.push(owner.requirementId); entry.task.dependencyIds.forEach(visit); };
      if (owner.taskId) visit(owner.taskId);
    }
    for (const entry of tasks) {
      entry.requirementIds!.sort(compareUnicodeCodePoints);
      entry.task = parseProductionTask({ ...entry.task, inputRefs: [...entry.task.inputRefs, ...entry.requirementIds!.map((id) => `requirement:${requirementInputs.find((row) => row.requirement.requirementId === id)!.inputRevision}`)].sort(compareUnicodeCodePoints) });
    }
  }
  const componentOwners = [...owners].map(([componentId, taskId]) => ({ componentId, taskId }))
    .sort((left, right) => compareUnicodeCodePoints(left.componentId, right.componentId));
  const core = {
    schemaVersion: requirementInputs ? 'production-plan-4' as const : frameInputs ? 'production-plan-3' as const : 'production-plan-2' as const,
    planId: productionPlanBusinessId(planBasisRevision),
    planBasisRevision,
    projectId,
    draftId: input.draftId,
    templateId: input.profile.templateId,
    profileRevision: input.profile.profileRevision,
    identityRevision: input.identityRevision,
    overlayRevision: input.overlay.overlayRevision,
    ...(frameInputs ? { frameInputs } : {}),
    ...(requirementInputs ? { requirementInputs, requirementOwners } : {}),
    ...(weaponImageInputs ? { weaponImageInputs } : {}),
    ...(generationContext ? { generationContext } : {}),
    ...(input.styleLockRevision !== undefined ? { styleLockRevision: input.styleLockRevision } : {}),
    ...(taskPromptOverrides ? { taskPromptOverrides } : {}),
    ...(input.generationBackground !== undefined ? { generationBackground: input.generationBackground } : {}),
    ...(input.workflowMode !== undefined || input.frameSelectionRevision !== undefined ? { workflowMode: input.workflowMode ?? 'automatic', frameSelectionRevision: input.frameSelectionRevision ?? null } : {}),
    tasks,
    referenceOutputRefs: frameTasks.flatMap((entry) => entry.task.outputRefs).sort(compareUnicodeCodePoints),
    componentOwners,
    status: 'ready' as const,
  };
  return validateProductionPlan(
    parseProductionPlan({ ...core, planRevision: workspaceHash(core) }),
    input.profile,
    included.map((entry) => entry.componentId).concat(input.overlay.addedComponentIds),
  );
}

export function validateProductionPlan(plan: ProductionPlan, profile: TemplateProductionProfile, requiredComponentIds?: string[]): ProductionPlan {
  validateWeaponImageInputs(plan, profile);
  for (const input of plan.frameInputs ?? []) {
    if (!input.capture.captureSpec.assetFingerprints.includes(profile.assetFingerprint.fingerprint)) throw planError('PLAN_FRAME_ASSET_MISMATCH');
  }
  const required = (requiredComponentIds ?? profile.deliveryComponents.filter((entry) => entry.requirement === 'expected').map((entry) => entry.componentId)).sort(compareUnicodeCodePoints);
  const owners = new Map(plan.componentOwners.map((entry) => [entry.componentId, entry.taskId]));
  const tasks = new Map(plan.tasks.map((entry) => [entry.task.taskId, entry]));
  for (const componentId of required) {
    const taskId = owners.get(componentId);
    if (!taskId || !tasks.get(taskId)?.targetComponentIds.includes(componentId)) throw planError('PLAN_COMPONENT_OWNER_MISSING');
  }
  if (new Set(plan.componentOwners.map((entry) => entry.componentId)).size !== plan.componentOwners.length) throw planError('PLAN_COMPONENT_OWNER_DUPLICATE');
  for (const entry of plan.tasks) {
    for (const dependencyId of entry.task.dependencyIds) {
      const dependency = tasks.get(dependencyId);
      if (!dependency || !dependency.task.outputRefs.some((ref) => entry.task.inputRefs.includes(ref))) throw planError('PLAN_DEPENDENCY_OUTPUT_NOT_CONSUMED');
    }
  }
  return plan;
}

function plannedTask(input: {
  scopeBase: Omit<ProductionTaskIdentityScope, 'nodeSemanticKey'>;
  nodeSemanticKey: string;
  kind: ProductionTask['kind'];
  inputs: string[];
  outputs: string[];
  dependencies: string[];
  capability: string;
  feeClass: ProductionTask['feeClass'];
  strategy: ProductionTask['strategyChain'];
  fallback: string | null;
  status: ProductionTask['status'];
  targets: string[];
  identityDependent: boolean;
  identityRevision: string | null;
  imageTaskSpec: PlannedTask['imageTaskSpec'];
  taskSupplement?: string;
  profile: TemplateProductionProfile;
}): PlannedTask {
  const scope = { ...input.scopeBase, nodeSemanticKey: input.nodeSemanticKey };
  return {
    task: parseProductionTask({
      schemaVersion: 'production-task-2',
      taskId: productionTaskId(scope),
      scope: { kind: 'production', ...scope },
      kind: input.kind,
      inputRefs: [...input.inputs].sort(compareUnicodeCodePoints),
      outputRefs: [...input.outputs].sort(compareUnicodeCodePoints),
      dependencyIds: [...new Set(input.dependencies)].sort(compareUnicodeCodePoints),
      capability: input.capability,
      feeClass: input.feeClass,
      idempotencyKey: roleProductionTaskIdempotencyKey({ kind: 'production', production: scope }),
      strategyChain: input.strategy,
      fallback: input.fallback,
      status: input.status,
    }),
    targetComponentIds: [...input.targets].sort(compareUnicodeCodePoints),
    identityDependent: input.identityDependent,
    imageTaskSpec: input.imageTaskSpec,
    promptOverlay: {
      identityRef: input.identityRevision,
      poseConstraints: [...input.profile.promptPolicy.poseConstraints],
      compositionConstraints: [...input.profile.promptPolicy.compositionConstraints],
      ...(input.taskSupplement !== undefined ? { taskSupplement: input.taskSupplement } : {}),
    },
    failurePolicy: { onFailure: 'record-and-continue', onIdentityUnavailable: 'skip-dependent-task' },
  };
}

function imageSize(profile: TemplateProductionProfile, targets: string[]): '1024x1024' | '1536x1024' | '1024x1536' {
  const components = profile.deliveryComponents.filter((entry) => targets.includes(entry.componentId));
  const width = Math.max(1, ...components.map((entry) => entry.geometryPolicy.canvasWidth));
  const height = Math.max(1, ...components.map((entry) => entry.geometryPolicy.canvasHeight));
  return width / height > 1.2 ? '1536x1024' : height / width > 1.2 ? '1024x1536' : '1024x1024';
}

function planError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
