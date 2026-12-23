import { BackgroundRemovalService } from '../../src/modules/background-removal/service.ts';
import { containsCredentialMaterial } from '../../src/modules/image-generation/outputSafety.ts';
import { productionImageScope } from '../../src/modules/image-generation/production-scope.ts';
import { readAuthoredOfflineFrame } from '../role-production-v3/product-frame-fixtures.mjs';
import { generationBackgroundColor } from '../../src/modules/background-removal/generationBackground.ts';
import { parseVerifiedMaskRevision } from '../../src/modules/background-removal/contracts.ts';
import { ComponentCropService } from '../../src/modules/component-crop/service.ts';
import { parseComponentCropRevision } from '../../src/modules/component-crop/contracts.ts';
import { ComponentDetectionService } from '../../src/modules/component-detection/service.ts';
import { parseComponentDetectionRevision } from '../../src/modules/component-detection/contracts.ts';
import { extractFrameGuidedComponents, FRAME_GUIDED_EXTRACTION_POLICY } from '../../src/modules/component-detection/frameGuidedExtraction.ts';
import { ComponentPublicationService } from '../../src/modules/component-revisions/service.ts';
import { ComponentRequirementSelectionService } from '../../src/modules/component-revisions/requirement-selection.ts';
import { ComponentSegmentationService } from '../../src/modules/component-segmentation/service.ts';
import { parseComponentMaskRevision } from '../../src/modules/component-segmentation/contracts.ts';
import { buildTemplateComponentSources } from '../../src/modules/component-segmentation/templateComponentSource.ts';
import { EffectProductionService } from '../../src/modules/effect-production/service.ts';
import { parseImageExecutionRequest, parseImageTaskResult, parseProductionImage, withImageRevision } from '../../src/modules/image-generation/contracts.ts';
import { persistFailureReceipts, persistReceivedImageOutput, persistReceiptedImageResult, recoverReceiptedImageResult } from '../../src/modules/image-generation/outputReceipts.ts';
import { NormalizedImageService } from '../../src/modules/image-processing/normalizedImageService.ts';
import { parseNormalizedProductionImage } from '../../src/modules/image-processing/normalizedProductionImage.ts';
import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';
import { createThumbnailPng } from '../../src/modules/image-processing/thumbnail.ts';
import { createProductionTaskHandlerRegistry } from '../../src/modules/jobs/productionHandlers.ts';
import { ProductionTaskScheduler } from '../../src/modules/jobs/productionScheduler.ts';
import { commitProductionTaskResultEvidence, verifyProductionTaskResultEvidence } from '../../src/modules/jobs/taskResultEvidence.ts';
import { parseProjectFrameSelectionRevisionV1 } from '../../src/modules/frame-capture/persistenceContracts.ts';
import { readFrameCaptureRevision, readPlanFrameCapture, resolvePlanFrameInput } from '../../src/modules/production-planner/frame-inputs.ts';
import { readCurrentProductionPlanRecord } from '../../src/modules/production-planner/repository.ts';
import { projectFrameSelectionEntityId } from '../../src/modules/role-production/identifiers.ts';
import { RoleProductionWorkflowService } from '../../src/modules/role-production/workflow-service.ts';
import { parseProductionDraft } from '../../src/modules/role-production/contracts/production.ts';
import { routeImageTasks } from '../../src/modules/image-generation/routing.ts';
import { buildFullFramePromptSnapshot, fullFrameReferenceInstructions } from '../../src/modules/image-generation/fullFrameRequest.ts';
import { readPinnedCharacterGenerationReference } from './generation-frame-references.mjs';
import { parseStyleLock, styleLockId } from '../../src/modules/style-lock/contracts.ts';
import { SpatialRegistrationService } from '../../src/modules/spatial-registration/service.ts';
import { parseSpatialRegistrationRevision } from '../../src/modules/spatial-registration/contracts.ts';
import { SpecialPartProductionService } from '../../src/modules/special-part-production/service.ts';
import { prepareSpecialAssetArtifact } from '../../src/modules/special-part-production/artifact.ts';
import { WeaponProductionService } from '../../src/modules/weapon-production/service.ts';
import { WeaponDecisionService } from '../../src/modules/weapon-production/decision.ts';
import { commitRoleProductionRecord, commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../../src/modules/workspace-records/roleProductionRecords.ts';
import { assertNoCredentialMaterial, hashBytes, workspaceHash } from '../../src/modules/workspace-kernel/contracts.ts';

export async function executeRoleProductionOffline(input) {
  const { kernel, taskRuns, plan, profile, identitySpec, binding, capture, summaryProjector, snapshotService, directoryWriter, zipPublisher, commandId, projectId } = input;
  const trace = (phase, details = {}) => {
    if (process.env.SPINE_ROLE_PRODUCTION_PROGRESS === '1') process.stderr.write(`${JSON.stringify({ scope: 'role-production-offline', phase, projectId, ...details })}\n`);
  };
  const startedAt = Date.now();
  if (plan.projectId !== projectId || plan.draftId !== projectId || plan.templateId !== profile.templateId) fail('OFFLINE_PRODUCTION_SCOPE_INVALID');
  const styleLock = resolveExecutionStyleLock(kernel, plan);
  const capturePng = kernel.readPinnedArtifact(capture.artifacts.color);
  const sourcePng = plan.schemaVersion === 'production-plan-2' ? createThumbnailPng(capturePng, 128) : capturePng;
  if (plan.schemaVersion === 'production-plan-2') decodeStrictRgbaPng(sourcePng, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const templateComponents = plan.schemaVersion === 'production-plan-2'
    ? templateSources(kernel, profile, capture, capturePng)
    : { sources: new Map(), unavailable: new Map() };
  const clock = createClock(input.now);
  const frameSelection = commitFrameSelection(kernel, projectId, profile, binding, `${commandId}-frame-selection`, clock());
  const states = new Map();
  const bindings = createBindings({ kernel, taskRuns, plan, profile, identitySpec, styleLock, capture, frameSelection, sourcePng, templateComponents, states, commandId, clock, trace });
  const scheduler = new ProductionTaskScheduler({ kernel, plan, repository: taskRuns, handlers: createProductionTaskHandlerRegistry(bindings) });
  const preflight = scheduler.preflight();
  const unavailable = preflight.filter((entry) => entry.status !== 'ready');
  if (unavailable.length) fail('OFFLINE_PRODUCTION_HANDLER_COVERAGE_MISSING', unavailable.map((entry) => `${entry.productionTaskKind}:${entry.reasonCode}`).join(','));

  const workflow = new RoleProductionWorkflowService({ kernel, taskRuns });
  workflow.advance({ commandId: `${commandId}-start`, projectId, transitionId: 'WFT-04', now: clock() });
  trace('scheduler-start', { taskCount: plan.tasks.length, elapsedMs: Date.now() - startedAt });
  const executed = await scheduler.executeAll(`offline-${projectId.slice(-12)}`, clock());
  trace('scheduler-complete', { taskCount: executed.length, elapsedMs: Date.now() - startedAt });
  const failed = executed.filter((run) => run.state !== 'succeeded' || run.attempts.length !== 1 || !run.currentResultRef);
  if (failed.length) fail('OFFLINE_PRODUCTION_TASK_FAILED', failed.map((run) => `${run.taskKind}:${run.events.at(-1)?.type ?? run.state}`).join(','));

  workflow.advance({ commandId: `${commandId}-images`, projectId, transitionId: 'WFT-05', now: clock() });
  workflow.advance({ commandId: `${commandId}-components`, projectId, transitionId: 'WFT-06', now: clock() });
  workflow.advance({ commandId: `${commandId}-special`, projectId, transitionId: 'WFT-07', now: clock() });
  const summary = summaryProjector.project({ profile, plan, now: clock() });
  trace('summary-complete', {
    elapsedMs: Date.now() - startedAt,
    totals: summary.totals,
    incompleteEntries: summary.entries.filter((entry) => entry.status !== 'available').map((entry) => ({ componentId: entry.componentId, lane: entry.lane, requirement: entry.requirement, status: entry.status, issueCodes: entry.issueCodes })),
  });
  const deliverableEntries = summary.entries.filter((entry) => entry.requirement !== 'diagnostic-only');
  if (deliverableEntries.length === 0 || deliverableEntries.some((entry) => entry.status !== 'available')) fail('OFFLINE_PRODUCTION_RESULT_INCOMPLETE');
  workflow.advance({ commandId: `${commandId}-summary`, projectId, transitionId: 'WFT-08', now: clock() });

  const snapshot = snapshotService.freeze({
    profile,
    plan,
    summary,
    selectedComponentIds: deliverableEntries.map((entry) => entry.componentId),
    includeMasters: true,
    includeFrameReferences: true,
    provenanceRefs: [`project:${projectId}`, `profile:${profile.profileRevision}`, `plan:${plan.planRevision}`],
    now: clock(),
  });
  trace('snapshot-complete', { elapsedMs: Date.now() - startedAt });
  if (snapshot.packageStatus !== 'complete') fail('OFFLINE_PRODUCTION_SNAPSHOT_INCOMPLETE');
  const packageName = `spine-${projectId.slice(-12)}-complete-${snapshot.revision.slice(7, 15)}`;
  const directory = directoryWriter.write({ snapshot, packageName, now: clock() });
  trace('directory-complete', { elapsedMs: Date.now() - startedAt });
  const zip = zipPublisher.publish({ draftId: projectId, now: clock() });
  trace('zip-complete', { elapsedMs: Date.now() - startedAt });
  workflow.advance({ commandId: `${commandId}-exported`, projectId, transitionId: 'WFT-09', now: clock() });
  return {
    taskRuns: executed.length,
    succeeded: executed.length,
    handlerCoverageMissing: 0,
    summaryRevision: summary.revision,
    snapshotRevision: snapshot.revision,
    manifestSha256: directory.record.manifestSha256,
    receiptSha256: directory.record.receiptSha256,
    directoryTreeSha256: directory.record.directoryTreeSha256,
    zipSha256: zip.record.zipSha256,
    realOrExternalProviderRequests: 0,
  };
}

function assertExecutionPlanCurrent(kernel, plan) {
  const record = readCurrentProductionPlanRecord(kernel, plan);
  const draft = currentDraft(kernel, plan.draftId);
  if (!draft.planHead || draft.planHead.revisionId !== record.revisionId || draft.planHead.sha256 !== record.sha256) fail('PLAN_CURRENT_HEAD_STALE');
}

function planStillCurrent(kernel, plan) {
  try { assertExecutionPlanCurrent(kernel, plan); return true; }
  catch (error) { if (['PLAN_CURRENT_HEAD_STALE', 'PLAN_CURRENT_RECORD_NOT_FOUND'].includes(error?.code)) return false; throw error; }
}

export function startRoleProductionExecution(input) {
  const runtime = stagedRuntime(input);
  const opened = currentDraft(runtime.kernel, runtime.projectId);
  if (opened.currentStage === 'plan-ready') runtime.workflow.advance({ commandId: `${input.commandId}-start`, projectId: runtime.projectId, transitionId: 'WFT-04', now: runtime.clock() });
  else if (!['producing', 'processing', 'special-processing', 'result-summarizing', 'export-preparable'].includes(opened.currentStage)) fail('PRODUCTION_EXECUTION_STAGE_INVALID');
  const runs = runtime.scheduler.createReadyTaskRuns(runtime.clock()).map((run) => run.state === 'planned' ? runtime.taskRuns.queue(run.taskRunId, runtime.clock()) : run);
  return executionProjection(runs, null, currentDraft(runtime.kernel, runtime.projectId).currentStage);
}

export function adoptImportedProductionImage(input, importedImage) {
  const runtime = stagedRuntime(input), { kernel, plan, taskRuns, scheduler, workflow } = runtime;
  if (importedImage.draftId !== plan.draftId || importedImage.planRevision !== plan.planRevision || importedImage.source !== 'local-import') fail('IMAGE_IMPORT_SCOPE_INVALID');
  const runs = scheduler.createReadyTaskRuns(runtime.clock());
  const target = runs.find(run => run.taskId === importedImage.taskId);
  if (!target || target.taskKind !== 'generate-image') fail('IMAGE_PLAN_TASK_INVALID');
  const affected = new Set([target.taskId]);
  let changed = true;
  while (changed) { changed = false; for (const entry of plan.tasks) if (!affected.has(entry.task.taskId) && entry.task.dependencyIds.some(id => affected.has(id))) { affected.add(entry.task.taskId); changed = true; } }
  const downstream = runs.filter(run => run.taskId !== target.taskId && affected.has(run.taskId));
  if (target.pinnedResultRef) fail('TASKRUN_RESULT_PINNED');
  if ([target, ...downstream].some(run => run.lease || ['running', 'cancel-requested'].includes(run.state))) fail('TASKRUN_IMAGE_ADOPTION_BUSY');
  const snapshot = kernel.read('production', roleProductionAggregateId('production', plan.draftId));
  const imported = snapshot.index.recordRefs.filter(ref => ref.entityType === 'ImageTaskResult').map(ref => parseImageTaskResult(kernel.readRecord(ref).payload)).find(result => result.resultRevision === importedImage.resultRevision);
  if (!imported || imported.status !== 'succeeded' || imported.source !== 'local-import' || imported.rawArtifact.sha256 !== importedImage.rawArtifact.sha256) fail('IMAGE_IMPORT_RESULT_INVALID');
  kernel.readPinnedArtifact(imported.rawArtifact);
  const run = taskRuns.beginLocalImageAdoption(target.taskRunId, imported.resultRevision, runtime.clock());
  const { resultRevision: _oldRevision, ...resultCore } = imported;
  const result = parseImageTaskResult(withImageRevision({ ...resultCore, resultId: `image-result-${workspaceHash([run.taskRunId, run.currentAttemptId]).slice(7, 47)}`, taskRunId: run.taskRunId, attemptId: run.currentAttemptId }, 'resultRevision'));
  commitImageRevisionIfChanged(kernel, { commandId: `image-result-${result.resultRevision.slice(7, 39)}`, entityType: 'ImageTaskResult', entityId: result.resultId, scopeId: plan.draftId, payload: result, now: runtime.clock() }, 'resultRevision');
  const evidence = commitProductionTaskResultEvidence(kernel, { taskRun: run, attemptId: run.currentAttemptId, inputRevisions: [plan.planRevision, imported.resultRevision], outputRevisions: [result.resultRevision], primaryOutputRevision: result.resultRevision, now: runtime.clock() });
  taskRuns.recordSuccess(run.taskRunId, run.currentAttemptId, evidence.revision, runtime.clock());
  const { revision: _imageRevision, ...imageCore } = importedImage;
  const image = parseProductionImage(withImageRevision({ ...imageCore, taskRunId: run.taskRunId, taskRunRevisionHash: taskRuns.read(run.taskRunId).revisionHash, currentAttemptId: run.currentAttemptId, resultRevision: result.resultRevision }, 'revision'));
  commitImageRevisionIfChanged(kernel, { commandId: `production-image-${image.revision.slice(7, 39)}`, entityType: 'ProductionImage', entityId: image.imageId, scopeId: plan.draftId, payload: image, now: runtime.clock() }, 'revision');
  for (const child of downstream) taskRuns.requeueLocalForInput(child.taskRunId, image.revision, runtime.clock());
  const draft = currentDraft(kernel, plan.draftId);
  if (draft.currentStage === 'producing') {
    const producingKinds = taskKindsForStage('producing');
    const producingTaskIds = new Set(plan.tasks.filter((entry) => entry.task.status === 'planned' && producingKinds.has(entry.task.kind)).map((entry) => entry.task.taskId));
    const producingRuns = scheduler.currentRuns().filter((entry) => producingTaskIds.has(entry.taskId));
    const terminal = new Set(['succeeded', 'failed', 'unknown', 'cancelled']);
    if (producingRuns.length === producingTaskIds.size && producingRuns.every((entry) => terminal.has(entry.state))) {
      workflow.advance({ commandId: `${input.commandId}-images`, projectId: plan.draftId, transitionId: 'WFT-05', now: runtime.clock() });
    }
  }
  return { taskRunId: run.taskRunId, imageRevision: image.revision };
}

export async function stepRoleProductionExecution(input) {
  const runtime = stagedRuntime(input);
  const providerIssuedBefore = providerIssueCount(runtime.taskRuns.list().map((entry) => entry.taskRun), runtime.projectId, runtime.plan.planBasisRevision);
  let draft = currentDraft(runtime.kernel, runtime.projectId);
  if (draft.currentStage === 'plan-ready') startRoleProductionExecution(input);
  for (const entry of runtime.taskRuns.list()) {
    const run = entry.taskRun;
    if (run.scope.kind === 'production' && run.scope.production.projectId === runtime.projectId && run.scope.production.planBasisRevision === runtime.plan.planBasisRevision && run.lease) runtime.taskRuns.recoverExpired(run.taskRunId, runtime.clock());
  }
  draft = currentDraft(runtime.kernel, runtime.projectId);
  const allowedTaskKinds = input.targetTaskId ? undefined : taskKindsForStage(draft.currentStage);
  const stepped = await runtime.scheduler.executeNext(`role-step-${runtime.projectId.slice(-12)}`, runtime.clock(), input.targetTaskId, allowedTaskKinds);
  draft = currentDraft(runtime.kernel, runtime.projectId);
  if (!planStillCurrent(runtime.kernel, runtime.plan)) {
    const providerIssuedAfter = providerIssueCount(stepped.runs, runtime.projectId, runtime.plan.planBasisRevision);
    return executionProjection(stepped.runs, stepped.executed, draft.currentStage, providerIssuedAfter - providerIssuedBefore);
  }
  // A completed step must be inspectable without waiting for unrelated images.
  // Projection records missing results truthfully; it does not advance workflow.
  if (stepped.executed) runtime.summaryProjector.project({ profile: runtime.profile, plan: runtime.plan, now: runtime.clock() });
  if (!input.targetTaskId) advanceTerminalProductionStages({
    stage: draft.currentStage, tasks: runtime.plan.tasks, runs: stepped.runs,
    summarize: () => runtime.summaryProjector.project({ profile: runtime.profile, plan: runtime.plan, now: runtime.clock() }),
    advance: (transitionId) => runtime.workflow.advance({ commandId: `${input.commandId}-${({ 'WFT-05': 'images', 'WFT-06': 'components', 'WFT-07': 'special', 'WFT-08': 'summary' })[transitionId]}`, projectId: runtime.projectId, transitionId, now: runtime.clock() }).currentStage,
  });
  const providerIssuedAfter = providerIssueCount(stepped.runs, runtime.projectId, runtime.plan.planBasisRevision);
  return executionProjection(stepped.runs, stepped.executed, currentDraft(runtime.kernel, runtime.projectId).currentStage, providerIssuedAfter - providerIssuedBefore);
}

export function advanceTerminalProductionStages({ stage, tasks, runs, advance, summarize }) {
  const terminal = new Set(['succeeded', 'failed', 'unknown', 'cancelled']);
  // Only close stages whose existing tasks are terminal. This never executes
  // the next task (in particular, it cannot issue another paid image request).
  for (let remaining = 4; remaining > 0; remaining--) {
    const kinds = taskKindsForStage(stage);
    if (!kinds) return;
    const ids = new Set(tasks.filter(entry => entry.task.status === 'planned' && kinds.has(entry.task.kind)).map(entry => entry.task.taskId));
    const relevant = runs.filter(run => ids.has(run.taskId));
    if (relevant.length !== ids.size || !relevant.every(run => terminal.has(run.state))) return;
    if (stage === 'result-summarizing') summarize();
    stage = advance(({ producing: 'WFT-05', processing: 'WFT-06', 'special-processing': 'WFT-07', 'result-summarizing': 'WFT-08' })[stage]);
  }
}

function taskKindsForStage(stage) {
  if (stage === 'producing') return new Set(['frame-capture', 'image-generation']);
  if (stage === 'processing') return new Set(['normalize', 'background-removal', 'detection', 'registration', 'segmentation', 'crop', 'publish']);
  if (stage === 'special-processing') return new Set(['special-part', 'weapon', 'effect']);
  if (stage === 'result-summarizing') return new Set();
  return null;
}

function stagedRuntime(input) {
  const { kernel, taskRuns, plan, profile, identitySpec, identityMaster, binding, capture, projectId } = input;
  const stageTrace = (phase, details = {}) => { if (process.env.SPINE_ROLE_PRODUCTION_PROGRESS === '1') process.stderr.write(`${JSON.stringify({ scope: 'role-production-stage', phase, projectId, ...details })}\n`); };
  stageTrace('start');
  assertExecutionPlanCurrent(kernel, plan);
  stageTrace('plan-current');
  if (plan.projectId !== projectId || plan.draftId !== projectId || plan.templateId !== profile.templateId) fail('PRODUCTION_EXECUTION_SCOPE_INVALID');
  const imageRoutes = [...new Set(plan.tasks.flatMap((entry) => entry.imageTaskSpec ? [entry.imageTaskSpec.execution] : []))];
  if (imageRoutes.length !== 1) fail('PRODUCTION_EXECUTION_ROUTE_INVALID');
  const imageRoute = imageRoutes[0];
  const styleLock = resolveExecutionStyleLock(kernel, plan);
  stageTrace('route-style-resolved');
  const capturePng = kernel.readPinnedArtifact(capture.artifacts.color);
  const sourcePng = plan.schemaVersion === 'production-plan-2' ? createThumbnailPng(capturePng, 128) : capturePng;
  if (plan.schemaVersion === 'production-plan-2') decodeStrictRgbaPng(sourcePng, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const templateComponents = plan.schemaVersion === 'production-plan-2'
    ? templateSources(kernel, profile, capture, capturePng)
    : { sources: new Map(), unavailable: new Map() };
  stageTrace('legacy-inputs-prepared');
  const clock = createClock(input.now);
  const selectionRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'ProjectFrameSelectionRevision', entityId: projectFrameSelectionEntityId(projectId), scopeId: projectId });
  if (!selectionRecord) fail('PROJECT_FRAME_SELECTION_MISSING');
  const frameSelection = parseProjectFrameSelectionRevisionV1(selectionRecord.payload);
  if (plan.frameSelectionRevision && frameSelection.revision !== plan.frameSelectionRevision) fail('PROJECT_FRAME_SELECTION_STALE');
  const states = new Map();
  const stableCommandId = `role-execution-${projectId.slice(-12)}-${plan.planRevision.slice(7, 19)}`;
  const bindings = createBindings({ kernel, taskRuns, plan, profile, identitySpec, identityMaster, styleLock, providerSelection: input.providerSelection, feeBatch: input.feeBatch, executeProviderImage: input.executeProviderImage, imageRoute, capture, frameSelection, sourcePng, templateComponents, states, commandId: stableCommandId, clock, trace: stageTrace });
  stageTrace('bindings-created');
  const scheduler = new ProductionTaskScheduler({ kernel, plan, repository: taskRuns, handlers: createProductionTaskHandlerRegistry(bindings) });
  const unavailable = scheduler.preflight().filter((entry) => entry.status !== 'ready' && entry.status !== 'skipped');
  stageTrace('preflight-complete');
  if (unavailable.length) fail('PRODUCTION_EXECUTION_HANDLER_COVERAGE_MISSING', unavailable.map((entry) => `${entry.productionTaskKind}:${entry.reasonCode}`).join(','));
  return { ...input, kernel, taskRuns, plan, profile, projectId, clock, workflow: new RoleProductionWorkflowService({ kernel, taskRuns }), scheduler };
}

function executionProjection(runs, executed, stage, realOrExternalProviderRequests = 0) {
  const count = (state) => runs.filter((run) => run.state === state).length;
  return { stage, total: runs.length, planned: count('planned'), queued: count('queued'), running: count('running'), succeeded: count('succeeded'), failed: count('failed'), unknown: count('unknown'), cancelled: count('cancelled'), paused: runs.filter((run) => run.control === 'paused' || run.control === 'pause-requested').length, terminal: runs.filter((run) => ['succeeded','failed','unknown','cancelled'].includes(run.state)).length, executedTaskRunId: executed?.taskRunId ?? null, complete: stage === 'export-preparable', realOrExternalProviderRequests };
}

function providerIssueCount(runs, projectId, planBasisRevision) {
  return runs.filter((run) => run.scope.kind === 'production' && run.scope.production.projectId === projectId && run.scope.production.planBasisRevision === planBasisRevision)
    .reduce((total, run) => total + run.events.filter((event) => event.type === 'provider-issued').length, 0);
}

function currentDraft(kernel, projectId) {
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ProductionDraft', entityId: projectId, scopeId: projectId });
  if (!record) fail('PRODUCTION_DRAFT_MISSING');
  return parseProductionDraft(record.payload);
}

function resolveExecutionStyleLock(kernel, plan) {
  if (!plan.styleLockRevision) return null;
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'StyleLock', entityId: styleLockId(plan.draftId), scopeId: plan.draftId });
  if (!record) fail('PRODUCTION_STYLE_LOCK_MISSING');
  const styleLock = parseStyleLock(record.payload);
  if (styleLock.revision !== plan.styleLockRevision || styleLock.profileRevision !== plan.profileRevision || styleLock.templateId !== plan.templateId) fail('PRODUCTION_STYLE_LOCK_STALE');
  return styleLock;
}

function createBindings({ kernel, taskRuns, plan, profile, identitySpec, identityMaster = null, styleLock = null, providerSelection = null, feeBatch = null, executeProviderImage = null, imageRoute = 'offline-test-adapter', capture, frameSelection, sourcePng, templateComponents = { sources: new Map(), unavailable: new Map() }, states, commandId, clock, trace }) {
  const verifier = (resultRef, taskRun) => verifyProductionTaskResultEvidence(kernel, taskRun, resultRef);
  const plannedById = new Map(plan.tasks.map((entry) => [entry.task.taskId, entry]));
  const sourcesByCapture = new Map();
  const sourcesFor = (planned) => {
    if (plan.schemaVersion === 'production-plan-2') return templateComponents;
    const selectedCapture = readPlanFrameCapture(kernel, plan, planned.task.taskId);
    if (!sourcesByCapture.has(selectedCapture.revision)) {
      const activeUseIdsByComponent = new Map();
      for (const input of plan.requirementInputs ?? []) {
        if (input.requirement.sourceStatus !== 'observable' || input.inputPins.frameCaptureRevision !== selectedCapture.revision) continue;
        const useIds = activeUseIdsByComponent.get(input.requirement.componentId) ?? new Set();
        for (const useId of input.requirement.attachmentUseRefs) useIds.add(useId);
        activeUseIdsByComponent.set(input.requirement.componentId, useIds);
      }
      const frozenActiveUseIds = freezeActiveUseIdsByComponent(activeUseIdsByComponent);
      sourcesByCapture.set(selectedCapture.revision, templateSources(kernel, profile, selectedCapture, kernel.readPinnedArtifact(selectedCapture.artifacts.color), frozenActiveUseIds));
    }
    return sourcesByCapture.get(selectedCapture.revision);
  };
  const frameCaptureFor = (planned, componentId = null) => {
    if (plan.schemaVersion !== 'production-plan-2') return readPlanFrameCapture(kernel, plan, planned.task.taskId);
    const dependencyFramePresetId = planned.task.inputRefs.find((entry) => entry.startsWith('frame-color-alpha:'))?.slice('frame-color-alpha:'.length) ?? null;
    const frame = profile.framePresets.find((entry) => entry.framePresetId === dependencyFramePresetId)
      ?? profile.framePresets.find((entry) => componentId && entry.targetComponentIds.includes(componentId));
    const selected = frame ? frameSelection.entries.find((entry) => entry.framePresetId === frame.framePresetId) : null;
    return selected ? resolveFrameCapture(kernel, plan.draftId, profile, selected.captureRevision, capture) : capture;
  };
  const guidedExtractionsFor = (planned, state, componentIds) => {
    if (!state.normalized || !state.foregroundMask) fail('FRAME_GUIDED_PIPELINE_INPUT_MISSING');
    const selectedCapture = frameCaptureFor(planned, componentIds[0] ?? null);
    const sourceSet = sourcesFor(planned);
    const locators = componentIds.flatMap((componentId) => {
      const source = sourceSet.sources.get(componentId);
      if (!source) return [];
      const componentKind = profile.weaponProfiles.some((entry) => entry.kind === 'mesh-deformed' && entry.componentIds.includes(componentId)) ? 'dynamic-mesh' : 'planar';
      return [{ componentId, componentKind, templateMaskPngBytes: source.templateMaskPngBytes, templateBounds: source.templateBounds }];
    });
    const located = locators.length > 0 ? extractFrameGuidedComponents({
      targetPngBytes: kernel.readPinnedArtifact(state.normalized.normalizedArtifact),
      foregroundMaskPngBytes: kernel.readPinnedArtifact(state.foregroundMask.maskArtifact),
      referenceFramePngBytes: kernel.readPinnedArtifact(selectedCapture.artifacts.color),
      locators,
    }) : [];
    const byComponent = new Map(located.map((entry) => [entry.componentId, entry]));
    for (const componentId of componentIds) {
      const source = sourceSet.sources.get(componentId);
      const extraction = byComponent.get(componentId) ?? {
        componentId,
        status: 'insufficient-evidence',
        maskPngBytes: null,
        maskSha256: null,
        bounds: null,
        pixelCount: 0,
        evidence: {
          algorithmId: FRAME_GUIDED_EXTRACTION_POLICY.algorithmId,
          exactReferencePixels: false,
          geometryProjectionApplied: false,
          seedPixelCount: 0,
          seedColor: null,
          boundaryPixelCount: 0,
          foregroundSharePermille: 0,
          reasonCodes: [sourceSet.unavailable.get(componentId) ?? 'TEMPLATE_COMPONENT_SOURCE_UNAVAILABLE'],
        },
      };
      state.guidedExtractions.set(componentId, { ...extraction, referenceCaptureRevision: selectedCapture.revision, sourceProvenanceRef: source?.provenanceRef ?? null });
    }
    return componentIds.map((componentId) => state.guidedExtractions.get(componentId));
  };
  let completedTaskCount = 0;
  const rootImageTask = (planned) => {
    const visited = new Set();
    const visit = (entry) => {
      if (!entry || visited.has(entry.task.taskId)) return null;
      visited.add(entry.task.taskId);
      if (entry.task.kind === 'image-generation') return entry.task.taskId;
      for (const dependencyId of entry.task.dependencyIds) {
        const found = visit(plannedById.get(dependencyId));
        if (found) return found;
      }
      return null;
    };
    return visit(planned);
  };
  const stateFor = (planned) => {
    const key = rootImageTask(planned);
    if (!key) fail('OFFLINE_PRODUCTION_IMAGE_LINEAGE_MISSING', planned.task.taskId);
    if (!states.has(key)) states.set(key, hydratePipelineState(kernel, plan, key, taskRuns));
    return states.get(key);
  };
  const bind = (execute) => ({
    handler: async (context, taskRun) => {
      assertExecutionPlanCurrent(kernel, plan);
      const planned = plannedById.get(taskRun.taskId);
      if (!planned) fail('OFFLINE_PRODUCTION_TASK_NOT_PLANNED');
      const result = await execute({ context, taskRun, planned });
      const evidence = commitProductionTaskResultEvidence(kernel, {
        taskRun,
        attemptId: context.attemptId,
        inputRevisions: [plan.planRevision, ...result.inputRevisions],
        outputRevisions: result.outputRevisions,
        primaryOutputRevision: result.primaryOutputRevision,
        now: clock(),
      });
      completedTaskCount += 1;
      if (completedTaskCount % 20 === 0 || completedTaskCount === plan.tasks.length) trace('task-progress', { completedTaskCount, taskCount: plan.tasks.length, taskKind: taskRun.taskKind });
      return { resultRef: evidence.revision };
    },
    verifyResult: verifier,
  });

  return {
    'lock-frame': bind(({ planned }) => {
      const selectedCapture = plan.schemaVersion !== 'production-plan-2' ? readPlanFrameCapture(kernel, plan, planned.task.taskId) : capture;
      return { inputRevisions: [profile.profileRevision], outputRevisions: [frameSelection.revision, selectedCapture.revision], primaryOutputRevision: selectedCapture.revision };
    }),
    'generate-image': bind(async ({ context, taskRun, planned }) => {
      trace('generate-image-handler-start', { taskId: planned.task.taskId });
      const state = stateFor(planned);
      trace('generate-image-state-hydrated', { taskId: planned.task.taskId });
      if (imageRoute === 'local-import' && state.imageRequest?.source === 'local-import' && state.imageResult?.source === 'local-import' && state.imageResult.status === 'succeeded' && state.productionImage?.source === 'local-import') {
        return { inputRevisions: [profile.profileRevision, state.imageRequest.requestRevision], outputRevisions: [state.imageResult.resultRevision, state.productionImage.revision], primaryOutputRevision: state.imageResult.resultRevision };
      }
      if (imageRoute === 'local-import') fail('PRODUCTION_LOCAL_IMAGE_REQUIRED');
      const weaponScope = planned.imageTaskSpec?.outputScope?.kind === 'full-weapon' ? planned.imageTaskSpec.outputScope : null;
      const frameInput = plan.schemaVersion === 'production-plan-2' ? null : resolvePlanFrameInput(plan, planned.task.taskId);
      const generationReference = weaponScope ? null : readPinnedCharacterGenerationReference(kernel, plan, frameInput, imageRoute === 'provider');
      if (weaponScope) kernel.readPinnedArtifact(weaponScope.referenceArtifact);
      const componentId = planned.targetComponentIds.length === 1 ? planned.targetComponentIds[0] : null;
      const templateComponent = plan.schemaVersion === 'production-plan-2' && componentId ? templateComponents.sources.get(componentId) ?? null : null;
      const framePresetIds = planned.task.inputRefs.filter((entry) => entry.startsWith('frame-color-alpha:')).map((entry) => entry.slice('frame-color-alpha:'.length));
      const frameCaptures = weaponScope ? [] : plan.schemaVersion !== 'production-plan-2' ? [readPlanFrameCapture(kernel, plan, planned.task.taskId)] : framePresetIds.map((framePresetId) => {
        const selected = frameSelection.entries.find((entry) => entry.framePresetId === framePresetId);
        if (!selected) fail('PRODUCTION_PROVIDER_FRAME_REFERENCE_MISSING');
        return resolveFrameCapture(kernel, plan.draftId, profile, selected.captureRevision, capture);
      });
      if (imageRoute === 'offline-test-adapter' && !frameCaptures.length && !templateComponent && !weaponScope) fail(templateComponents.unavailable.get(componentId) ?? 'TEMPLATE_COMPONENT_SOURCE_UNAVAILABLE');
      const referencePointers = [];
      const referenceBindings = [];
      const addReference = (artifact, role, sourceRevision, responsibility) => {
        const existingIndex = referenceBindings.findIndex((entry) => entry.artifactRef === artifact.artifactRef);
        if (existingIndex < 0) {
          referencePointers.push(artifact);
          referenceBindings.push({ artifactRef: artifact.artifactRef, sha256: artifact.sha256, role, sourceRevision, responsibility });
          return;
        }
        const existing = referenceBindings[existingIndex];
        const structureRole = weaponScope ? 'weapon-structure' : 'pose-structure';
        if ((existing.role === structureRole && role === 'style') || (existing.role === 'style' && role === structureRole)) {
          const poseRevision = existing.role === structureRole ? existing.sourceRevision : sourceRevision;
          const styleRevision = existing.role === 'style' ? existing.sourceRevision : sourceRevision;
          referenceBindings[existingIndex] = { artifactRef: artifact.artifactRef, sha256: artifact.sha256, role: weaponScope ? 'weapon-structure-style' : 'pose-structure-style', sourceRevision: poseRevision, additionalSourceRevisions: [styleRevision], responsibility: weaponScope ? 'whole-weapon-and-drawing-style' : 'pose-perspective-and-drawing-style' };
          return;
        }
        if (existing.role !== role || existing.sha256 !== artifact.sha256) fail('PRODUCTION_REFERENCE_ROLE_COLLISION');
      };
      for (const selectedCapture of frameCaptures) {
        addReference(generationReference?.artifact ?? selectedCapture.artifacts.color, 'pose-structure', generationReference?.revision ?? selectedCapture.revision, 'pose-perspective-boundary');
      }
      if (weaponScope) addReference(weaponScope.referenceArtifact, 'weapon-structure', weaponScope.referenceRevision, 'whole-weapon-boundary');
      if (identityMaster?.normalizedArtifact && planned.task.inputRefs.includes(`identity:${identityMaster.revision}`)) {
        addReference(identityMaster.normalizedArtifact, 'identity', identityMaster.revision, 'new-character-identity');
      }
      for (const styleReference of styleLock?.referenceRefs ?? []) {
        kernel.readPinnedArtifact(styleReference);
        addReference(styleReference, 'style', styleLock.revision, 'drawing-style-only');
      }
      if (referencePointers.length !== planned.imageTaskSpec.referenceCount) fail('PRODUCTION_REFERENCE_COUNT_INVALID');
      const requestSource = imageRoute;
      if (requestSource === 'provider' && (!providerSelection || providerSelection.schemaVersion !== 'provider-selection-snapshot-2' || providerSelection.selectionRevision !== feeBatch?.selectionRevision || feeBatch?.planRevision !== plan.planRevision || feeBatch?.approval.status !== 'granted' || !executeProviderImage)) fail('PRODUCTION_PROVIDER_CONTEXT_NOT_READY');
      const targetResponsibilities = planned.targetComponentIds.map((targetId) => profile.deliveryComponents.find((entry) => entry.componentId === targetId)).filter(Boolean).map((entry) => `${entry.name}${entry.semanticTags.length ? `（${entry.semanticTags.join('、')}）` : ''}`);
      const promptSnapshot = buildFullFramePromptSnapshot({ outputKind: weaponScope ? 'full-weapon' : 'full-character-frame', userPrompt: identitySpec.prompt, negativePrompt: identitySpec.negativePrompt, taskSupplement: planned.promptOverlay.taskSupplement ?? '', styleLock, poseConstraints: weaponScope ? [] : planned.promptOverlay.poseConstraints, compositionConstraints: [...(weaponScope ? ['完整装备独立入画，不裁切，不含人物、肢体或握持的手，不拆成分段'] : planned.promptOverlay.compositionConstraints), ...fullFrameReferenceInstructions(referenceBindings)], targetResponsibilities, background: plan.generationBackground ?? 'auto', negativePromptDelivery: 'merged' });
      const generationPurpose = frameInput?.origin === 'manual-project' ? 'manual' : planned.task.inputRefs.some((entry) => entry.startsWith('repair:')) ? 'repair' : 'initial';
      const requestCore = {
        schemaVersion: 'image-execution-request-2',
        requestId: `image-request-${workspaceHash([plan.draftId, planned.task.taskId, requestSource, promptSnapshot.revision]).slice(7, 47)}`,
        draftId: plan.draftId,
        planRevision: plan.planRevision,
        taskId: planned.task.taskId,
        source: requestSource,
        selectionRevision: requestSource === 'provider' ? providerSelection.selectionRevision : null,
        feeBatchRevision: requestSource === 'provider' ? feeBatch.batchRevision : null,
        imageTaskSpecHash: workspaceHash(planned.imageTaskSpec),
        operation: planned.imageTaskSpec.operation,
        size: planned.imageTaskSpec.size,
        outputFormat: 'png',
        prompt: promptSnapshot.sentPrompt,
        promptHash: hashBytes(Buffer.from(promptSnapshot.sentPrompt, 'utf8')),
        referenceArtifactRefs: referencePointers.map((entry) => entry.artifactRef).sort((left, right) => left.localeCompare(right, 'en')),
        route: requestSource === 'provider' ? routeImageTasks(plan).find((entry) => entry.taskId === planned.task.taskId)?.route ?? 'per-component' : requestSource,
        routeReasonCodes: requestSource === 'provider' ? routeImageTasks(plan).find((entry) => entry.taskId === planned.task.taskId)?.reasonCodes ?? ['ROUTE_SINGLE_COMPONENT'] : [requestSource === 'local-import' ? 'ROUTE_USER_LOCAL_IMPORT' : 'ROUTE_OFFLINE_TEST_ADAPTER'],
        outputKind: weaponScope ? 'full-weapon' : 'full-character-frame',
        sourceKind: weaponScope ? 'weapon-full' : 'frame-full',
        generationPurpose,
        repairOf: planned.task.inputRefs.find((entry) => entry.startsWith('repair:'))?.slice('repair:'.length) ?? null,
        generationBackground: plan.generationBackground ?? 'auto',
        styleLockRevision: styleLock?.revision ?? null,
        promptSnapshot,
        referenceBindings,
      };
      state.imageRequest = parseImageExecutionRequest(withImageRevision(requestCore, 'requestRevision'));
      commitImageRevisionIfChanged(kernel, {
        commandId: `image-request-${state.imageRequest.requestRevision.slice(7, 39)}`,
        entityType: 'ImageExecutionRequest', entityId: state.imageRequest.requestId,
        scopeId: plan.draftId,
        payload: state.imageRequest,
        now: clock(),
      }, 'requestRevision');
      trace('generate-image-request-committed', { taskId: planned.task.taskId });
      const recoveredReceiptResult = recoverReceiptedImageResult(kernel, { request: state.imageRequest, taskRunId: taskRun.taskRunId, attemptId: context.attemptId });
      if (recoveredReceiptResult) {
        state.imageResult = recoveredReceiptResult;
        if (state.imageResult.status !== 'succeeded') throw Object.assign(new Error(state.imageResult.errorCode ?? 'IMAGE_OUTPUTS_INVALID'), { code: state.imageResult.errorCode ?? 'IMAGE_OUTPUTS_INVALID', outcomeKnown: true, receiptsPersisted: true });
        return { inputRevisions: [profile.profileRevision, ...(generationReference ? [generationReference.revision] : []), ...(weaponScope ? [weaponScope.referenceRevision] : frameCaptures.length ? frameCaptures.map((entry) => entry.revision) : [capture.revision])], outputRevisions: [state.imageRequest.requestRevision, state.imageResult.resultRevision], primaryOutputRevision: state.imageResult.resultRevision };
      }
      let output; let providerIssued = false;
      try {
        if (requestSource === 'provider') {
          trace('generate-image-provider-calling', { taskId: planned.task.taskId });
          output = await executeProviderImage({ request: state.imageRequest, selection: providerSelection, signal: context.signal, markProviderIssued: () => { assertExecutionPlanCurrent(kernel, plan); if (!weaponScope) readPinnedCharacterGenerationReference(kernel, plan, frameInput, true); const issued = context.markProviderIssued(feeBatch.batchRevision, clock()); providerIssued = true; return issued; }, onOutputReceived: (candidate) => { persistReceivedImageOutput(kernel, { request: state.imageRequest, taskRunId: taskRun.taskRunId, attemptId: context.attemptId, candidate, now: clock() }); }, resolveArtifact: (artifactRef) => { const pointerValue = referencePointers.find((entry) => entry.artifactRef === artifactRef); if (!pointerValue) fail('PRODUCTION_PROVIDER_REFERENCE_MISSING'); return { bytes: kernel.readPinnedArtifact(pointerValue), mediaType: pointerValue.mediaType }; } });
        } else {
          const offlineSource = weaponScope ? kernel.readPinnedArtifact(weaponScope.referenceArtifact) : frameCaptures[0] ? kernel.readPinnedArtifact(generationReference?.artifact ?? frameCaptures[0].artifacts.color) : templateComponent.sourcePngBytes;
          output = { bytes: requestSource === 'offline-test-adapter' ? createOfflineGeneratedPng(offlineSource) : sourcePng, mediaType: 'image/png', additionalOutputs: [], adapterId: requestSource === 'local-import' ? 'identity-local-import-v1' : frameCaptures.length ? 'spine-frame-offline-test-v2' : 'spine-slot-component-offline-test-v2', remoteRequestId: null, sanitizedResponseBytes: null };
        }
        if (!output) fail('PRODUCTION_IMAGE_OUTPUT_INVALID');
        state.imageResult = persistReceiptedImageResult(kernel, {
          request: state.imageRequest,
          taskRunId: taskRun.taskRunId,
          attemptId: context.attemptId,
          output,
          now: clock(),
        });
        if (state.imageResult.status !== 'succeeded') throw Object.assign(new Error(state.imageResult.errorCode ?? 'IMAGE_OUTPUTS_INVALID'), { code: state.imageResult.errorCode ?? 'IMAGE_OUTPUTS_INVALID', outcomeKnown: true, receiptsPersisted: true });
      } catch (error) {
        const outcomeKnown = requestSource !== 'provider' || error?.outcomeKnown === true;
        if (error?.receiptsPersisted !== true) state.imageResult = persistFailureReceipts(kernel, {
          request: state.imageRequest,
          taskRunId: taskRun.taskRunId,
          attemptId: context.attemptId,
          error,
          status: outcomeKnown ? 'failed' : 'unknown',
          errorCode: normalizeImageAdapterErrorCode(error?.code ?? error?.safeCode),
          providerIssued,
          now: clock(),
        });
        if (state.imageResult?.status === 'succeeded') return { inputRevisions: [profile.profileRevision, ...(generationReference ? [generationReference.revision] : []), ...(weaponScope ? [weaponScope.referenceRevision] : frameCaptures.length ? frameCaptures.map((entry) => entry.revision) : [capture.revision])], outputRevisions: [state.imageRequest.requestRevision, state.imageResult.resultRevision], primaryOutputRevision: state.imageResult.resultRevision };
        throw Object.assign(error instanceof Error ? error : new Error('IMAGE_ADAPTER_FAILED'), { code: state.imageResult.errorCode ?? 'IMAGE_ADAPTER_FAILED', outcomeKnown });
      }
      return { inputRevisions: [profile.profileRevision, ...(generationReference ? [generationReference.revision] : []), ...(weaponScope ? [weaponScope.referenceRevision] : frameCaptures.length ? frameCaptures.map((entry) => entry.revision) : [capture.revision])], outputRevisions: [state.imageRequest.requestRevision, state.imageResult.resultRevision], primaryOutputRevision: state.imageResult.resultRevision };
    }),
    'normalize-image': bind(({ planned }) => {
      const state = stateFor(planned);
      const generationTaskId = rootImageTask(planned);
      const generatedRun = taskRuns.list().find((entry) => entry.taskRun.taskRunId === state.imageResult?.taskRunId);
      if (!generatedRun?.taskRun.currentAttemptId || !state.imageResult?.rawArtifact) fail('OFFLINE_PRODUCTION_IMAGE_RESULT_MISSING');
      const productionScope = productionImageScope(plan, generationTaskId);
      const productionCore = {
        ...productionScope,
        imageId: `production-image-${workspaceHash([plan.draftId, generationTaskId]).slice(7, 47)}`,
        draftId: plan.draftId,
        planRevision: plan.planRevision,
        taskId: generationTaskId,
        taskRunId: generatedRun.taskRun.taskRunId,
        taskRunRevisionHash: generatedRun.revisionHash,
        currentAttemptId: generatedRun.taskRun.currentAttemptId,
        resultRevision: state.imageResult.resultRevision,
        rawArtifact: state.imageResult.rawArtifact,
        source: state.imageResult.source,
        selection: 'automatic',
        userActionId: null,
        contentAssessment: { qualityGateApplied: false, blocksProgress: false, advisoryCodes: [] },
      };
      if (state.imageResult.source !== 'local-import' || !state.productionImage || state.productionImage.resultRevision !== state.imageResult.resultRevision) {
        state.productionImage = parseProductionImage(withImageRevision(productionCore, 'revision'));
        commitRoleProductionRecord(kernel, { commandId: `production-image-${state.productionImage.revision.slice(7, 39)}`, entityType: 'ProductionImage', entityId: state.productionImage.imageId, scopeId: plan.draftId, payload: state.productionImage, now: clock() });
      }
      const importedNormalized = state.imageResult.source === 'local-import' ? state.imageResult.additionalRawArtifacts.find((entry) => entry.mediaType === 'image/png') ?? null : null;
      state.normalized = new NormalizedImageService(kernel, { decode: ({ bytes, mediaType }) => ({ pngBytes: importedNormalized ? kernel.readPinnedArtifact(importedNormalized) : bytes, detectedMediaType: mediaType, decoderId: importedNormalized ? 'local-import-normalizer' : 'spine-frame-png-pass', decoderVersion: '1.0.0', orientationPolicy: 'exif-transpose', metadataPolicy: 'reject-sensitive-strip-all' }) }).normalize({ productionImage: state.productionImage, now: clock() }).image;
      return { inputRevisions: [state.productionImage.revision], outputRevisions: [state.normalized.revision], primaryOutputRevision: state.normalized.revision };
    }),
    'remove-background': bind(({ planned }) => {
      const state = stateFor(planned);
      const result = new BackgroundRemovalService(kernel).runAutomatic({ normalizedImage: state.normalized, backgroundColor: generationBackgroundColor(plan.generationBackground), now: clock() });
      if (result.outcome !== 'succeeded') fail(result.diagnosticCode);
      state.foregroundMask = result.mask;
      return { inputRevisions: [state.normalized.revision], outputRevisions: [state.foregroundMask.revision], primaryOutputRevision: state.foregroundMask.revision };
    }),
    'detect-components': bind(({ planned }) => {
      const state = stateFor(planned);
      const componentIds = [...planned.targetComponentIds].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
      const service = new ComponentDetectionService(kernel);
      const extractions = guidedExtractionsFor(planned, state, componentIds);
      const detection = service.detect({
        profile,
        normalizedImage: state.normalized,
        mask: state.foregroundMask,
        componentIds,
        mode: 'frame-guided',
        guided: extractions.map((entry) => ({
          componentId: entry.componentId,
          status: entry.status,
          bounds: entry.bounds,
          pixelCount: entry.pixelCount,
          maskSha256: entry.maskSha256,
          evidenceRefs: [
            `algorithm:${FRAME_GUIDED_EXTRACTION_POLICY.algorithmId}@${FRAME_GUIDED_EXTRACTION_POLICY.algorithmVersion}`,
            `frame-capture:${entry.referenceCaptureRevision}`,
            ...(entry.sourceProvenanceRef ? [entry.sourceProvenanceRef] : []),
          ].sort(),
          diagnosticCodes: entry.evidence.reasonCodes,
        })),
        now: clock(),
      });
      for (const componentId of componentIds) state.detections.set(componentId, detection);
      return { inputRevisions: [state.normalized.revision, state.foregroundMask.revision], outputRevisions: [detection.revision], primaryOutputRevision: detection.revision };
    }),
    'register-image': bind(({ planned }) => {
      const state = stateFor(planned);
      const componentId = planned.targetComponentIds[0];
      const detection = state.detections.get(componentId);
      const exactFrameInput = plan.schemaVersion !== 'production-plan-2' ? resolvePlanFrameInput(plan, planned.task.taskId) : null;
      const dependencyFramePresetId = planned.task.inputRefs.find((entry) => entry.startsWith('frame-color-alpha:'))?.slice('frame-color-alpha:'.length) ?? null;
      const framePresetId = exactFrameInput?.framePresetId ?? dependencyFramePresetId ?? profile.framePresets.find((entry) => entry.targetComponentIds.includes(componentId))?.framePresetId ?? null;
      const frame = profile.framePresets.find((entry) => entry.framePresetId === framePresetId) ?? null;
      if (!detection || !framePresetId) fail('OFFLINE_PRODUCTION_REGISTRATION_INPUT_MISSING');
      const exactRequirementAuthorized = exactFrameInput ? plan.requirementInputs?.some((entry) => entry.requirement.componentId === componentId && entry.requirement.sourceStatus === 'observable' && entry.inputPins.frameCaptureRevision === exactFrameInput.capture.revision) === true : false;
      const frozenFrameTaskAuthorized = plan.tasks.some((entry) => entry.task.kind === 'frame-capture' && entry.task.outputRefs.includes(`frame-color-alpha:${framePresetId}`) && entry.targetComponentIds.includes(componentId));
      if (exactFrameInput && !frame?.targetComponentIds.includes(componentId) && !exactRequirementAuthorized && !frozenFrameTaskAuthorized) fail('PRODUCTION_FRAME_COMPONENT_AUTHORITY_MISSING', componentId);
      const frameSources = sourcesFor(planned);
      const templateComponent = frameSources.sources.get(componentId);
      const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
      const templateBounds = templateComponent?.templateBounds ?? (plan.schemaVersion === 'production-plan-2' && imageRoute !== 'offline-test-adapter' && component ? { x: 0, y: 0, width: component.geometryPolicy.canvasWidth, height: component.geometryPolicy.canvasHeight } : null);
      if (!templateBounds) fail(frameSources.unavailable.get(componentId) ?? 'TEMPLATE_COMPONENT_SOURCE_UNAVAILABLE');
      const selectedId = detection.componentStates.find((entry) => entry.componentId === componentId)?.selectedCandidateId;
      const candidate = detection.candidates.find((entry) => entry.candidateId === selectedId);
      if (!candidate) fail('OFFLINE_PRODUCTION_REGISTRATION_CANDIDATE_MISSING');
      const extraction = state.guidedExtractions.get(componentId) ?? guidedExtractionsFor(planned, state, [componentId])[0];
      if (extraction.status !== 'extracted' || !extraction.maskPngBytes) fail(extraction.evidence.reasonCodes[0] ?? 'FRAME_GUIDED_COMPONENT_EVIDENCE_INSUFFICIENT', componentId);
      const registration = new SpatialRegistrationService(kernel).auto({ profile, detection, componentId, framePresetId, ...(exactFrameInput ? { frameEvidence: { framePresetId, frameRenderHash: exactFrameInput.capture.artifacts.color.sha256, targetComponentIds: [componentId] } } : {}), templateBounds, targetCanvas: { width: state.normalized.geometry.width, height: state.normalized.geometry.height }, thresholdPx: 0.01, thresholdRef: 'frame-guided-localization-bounds-only-no-template-mask-reuse', componentKind: 'planar', maskReuseAllowed: false, now: clock() });
      if (registration.decision !== 'usable' || registration.maskReuseAllowed) fail('OFFLINE_PRODUCTION_REGISTRATION_UNUSABLE', componentId);
      state.registrations.set(componentId, registration);
      const selectedFrame = frameSelection.entries.find((entry) => entry.framePresetId === framePresetId);
      const frameRevision = plan.schemaVersion !== 'production-plan-2' ? readPlanFrameCapture(kernel, plan, planned.task.taskId).revision : selectedFrame ? resolveFrameCapture(kernel, plan.draftId, profile, selectedFrame.captureRevision, capture).revision : capture.revision;
      return { inputRevisions: [detection.revision, frameRevision], outputRevisions: [registration.revision], primaryOutputRevision: registration.revision };
    }),
    'segment-image': bind(({ planned }) => {
      const state = stateFor(planned);
      const componentId = planned.targetComponentIds[0];
      const detection = state.detections.get(componentId);
      const registration = state.registrations.get(componentId);
      if (!detection || !registration) fail('OFFLINE_PRODUCTION_SEGMENT_INPUT_MISSING');
      const extraction = state.guidedExtractions.get(componentId) ?? guidedExtractionsFor(planned, state, [componentId])[0];
      if (extraction.status !== 'extracted' || !extraction.maskPngBytes || !extraction.maskSha256) fail(extraction.evidence.reasonCodes[0] ?? 'FRAME_GUIDED_COMPONENT_EVIDENCE_INSUFFICIENT', componentId);
      const componentMask = new ComponentSegmentationService(kernel).create({
        profile,
        detection,
        foregroundMask: state.foregroundMask,
        componentId,
        strategy: 'frame-guided',
        sourceScope: 'whole-image',
        registration,
        systemMaskPngBytes: extraction.maskPngBytes,
        systemMaskEvidenceRefs: [
          `algorithm:${FRAME_GUIDED_EXTRACTION_POLICY.algorithmId}@${FRAME_GUIDED_EXTRACTION_POLICY.algorithmVersion}`,
          `frame-capture:${extraction.referenceCaptureRevision}`,
          `mask:${extraction.maskSha256}`,
        ],
        componentKind: 'planar',
        profileStrategy: 'planar',
        now: clock(),
      });
      state.componentMasks.set(componentId, componentMask);
      return { inputRevisions: [detection.revision, state.foregroundMask.revision, registration.revision], outputRevisions: [componentMask.revision], primaryOutputRevision: componentMask.revision };
    }),
    'crop-component': bind(({ planned }) => {
      const state = stateFor(planned);
      const componentId = planned.targetComponentIds[0];
      const componentMask = state.componentMasks.get(componentId);
      if (!componentMask) fail('OFFLINE_PRODUCTION_CROP_INPUT_MISSING');
      const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
      const detection = state.detections.get(componentId);
      const selectedId = detection?.componentStates.find((entry) => entry.componentId === componentId)?.selectedCandidateId;
      const candidate = detection?.candidates.find((entry) => entry.candidateId === selectedId);
      if (!component || !candidate) fail('OFFLINE_PRODUCTION_CROP_GEOMETRY_MISSING');
      const paddedWidth = candidate.bounds.width + component.geometryPolicy.padding * 2;
      const paddedHeight = candidate.bounds.height + component.geometryPolicy.padding * 2;
      const maximumScale = Math.min(0.98, component.geometryPolicy.canvasWidth / paddedWidth * 0.98, component.geometryPolicy.canvasHeight / paddedHeight * 0.98);
      const scale = maximumScale < 1
        ? Math.floor(maximumScale * 1000) / 1000 || 1 / Math.ceil(1 / maximumScale)
        : 1;
      if (!Number.isFinite(scale) || scale <= 0) fail('OFFLINE_PRODUCTION_CROP_SCALE_INVALID');
      const service = new ComponentCropService(kernel);
      const pending = service.create({ profile, normalizedImage: state.normalized, componentMask, componentId, commands: scale < 1 ? [{ commandId: `${commandId}-scale-${workspaceHash(componentId).slice(7, 23)}`, kind: 'scale', x: scale, y: scale }] : [], now: clock() });
      const crop = service.accept(plan.draftId, state.normalized.taskId, componentId, `${commandId}-accept-${workspaceHash(componentId).slice(7, 23)}`, clock());
      state.crops.set(componentId, crop);
      return { inputRevisions: [state.normalized.revision, componentMask.revision, pending.revision], outputRevisions: [crop.revision], primaryOutputRevision: crop.revision };
    }),
    'publish-component': bind(({ planned, taskRun }) => {
      const state = stateFor(planned);
      const componentId = planned.targetComponentIds[0];
      const crop = state.crops.get(componentId);
      if (!crop) fail('OFFLINE_PRODUCTION_PUBLISH_INPUT_MISSING');
      const result = new ComponentPublicationService(kernel).publish({ profile, crop, componentId, userActionId: `${commandId}-publish-${workspaceHash(componentId).slice(7, 23)}`, requirementView: plan.schemaVersion === 'production-plan-4' && plan.componentOwners.find((entry) => entry.componentId === componentId)?.taskId !== planned.task.taskId, now: clock() });
      const candidates = plan.schemaVersion !== 'production-plan-2' && imageRoute !== 'local-import'
        ? new ComponentRequirementSelectionService(kernel).registerProductionCandidates({ draftId: plan.draftId, planRevision: plan.planRevision, publishTaskId: planned.task.taskId, publishedRevision: result.component.revision, order: { strategyOrdinal: planned.task.strategyChain[0].ordinal, taskOrdinal: plan.tasks.findIndex((entry) => entry.task.taskId === planned.task.taskId), attemptOrdinal: taskRun.attempts.find((entry) => entry.attemptId === taskRun.currentAttemptId)?.ordinal ?? -1 } }) : [];
      return { inputRevisions: [crop.revision], outputRevisions: [result.component.revision, result.coverage.revision, ...candidates.map((entry) => entry.revision)], primaryOutputRevision: result.component.revision };
    }),
    'special-asset': bind(({ planned }) => {
      const state = stateFor(planned);
      const componentId = planned.targetComponentIds[0];
      const rule = profile.specialPartRules.rules.find((entry) => entry.componentId === componentId);
      if (!rule) fail('OFFLINE_PRODUCTION_SPECIAL_RULE_MISSING');
      let artifactRevision = null;
      const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
      const result = new SpecialPartProductionService(kernel).execute({ profile, plan, ruleId: rule.ruleId, handler: ({ step }) => {
        const extraction = state.guidedExtractions.get(componentId) ?? guidedExtractionsFor(planned, state, [componentId])[0];
        if (!component || extraction.status !== 'extracted' || !extraction.maskPngBytes) return { outcome: 'failed', errorCode: extraction.evidence.reasonCodes[0] ?? 'FRAME_GUIDED_SPECIAL_COMPONENT_MISSING', evidenceRefs: [`production-image:${state.productionImage?.revision ?? 'missing'}`] };
        const isolated = isolateGeneratedComponents(kernel.readPinnedArtifact(state.normalized.normalizedArtifact), [extraction]);
        const stagedArtifact = prepareSpecialAssetArtifact(kernel, { draftId: plan.draftId, componentId, pixelOwnerId: component.pixelOwnerId, profileRevision: profile.profileRevision, planRevision: plan.planRevision, taskId: planned.task.taskId, sourceRevision: state.normalized.revision, sourceKind: 'generated-frame-guided', strategyId: step.strategyId, pngBytes: isolated.masterPngBytes, sourceBounds: isolated.bounds, evidenceRefs: [`normalized-image:${state.normalized.revision}`, `frame-guided-mask:${extraction.maskSha256}`, `route:${imageRoute}`], now: clock() });
        artifactRevision = stagedArtifact.revision;
        return { outcome: 'available', resultRevisionRef: artifactRevision.revision, evidenceRefs: [`special-asset-artifact:${artifactRevision.revision}`, `strategy:${step.strategyId}`], stagedArtifact };
      }, now: clock() });
      return { inputRevisions: [state.normalized.revision], outputRevisions: [...(artifactRevision ? [artifactRevision.revision] : []), result.revision.revision, result.coverage.revision], primaryOutputRevision: result.revision.revision };
    }),
    'weapon-asset': bind(({ planned }) => {
      const state = stateFor(planned);
      const weapon = profile.weaponProfiles.find((entry) => entry.componentIds.length === planned.targetComponentIds.length && entry.componentIds.every((componentId) => planned.targetComponentIds.includes(componentId)));
      if (!weapon) fail('OFFLINE_PRODUCTION_WEAPON_RULE_MISSING');
      const decisionService = new WeaponDecisionService(kernel);
      const reject = (issueCode) => {
        const result = decisionService.recordFailure({ profile, plan, weaponId: weapon.weaponId, issueCode, now: clock() });
        return { inputRevisions: [state.normalized.revision], outputRevisions: [result.revision.revision, result.coverage.revision], primaryOutputRevision: result.revision.revision };
      };
      if (weapon.kind === 'mesh-deformed') return reject('WEAPON_MESH_USER_SEGMENTATION_REQUIRED');
      const extractions = weapon.componentIds.map((componentId) => state.guidedExtractions.get(componentId) ?? guidedExtractionsFor(planned, state, [componentId])[0]);
      const unavailable = extractions.find((entry) => entry.status !== 'extracted' || !entry.maskPngBytes);
      if (unavailable) return reject(unavailable.evidence.reasonCodes[0] ?? 'FRAME_GUIDED_WEAPON_COMPONENT_MISSING');
      const group = isolateGeneratedComponents(kernel.readPinnedArtifact(state.normalized.normalizedArtifact), extractions);
      const evidenceRefs = [`normalized-image:${state.normalized.revision}`, ...extractions.map((entry) => `frame-guided-mask:${entry.maskSha256}`), `route:${imageRoute}`];
      const segments = ['complete', 'shared-complete'].includes(weapon.kind)
        ? [{ componentIds: weapon.componentIds, pngBytes: group.masterPngBytes, sourceRevision: state.normalized.revision, offsetX: 0, offsetY: 0, anchorX: 0, anchorY: 0, maskSource: 'component-segmentation', evidenceRefs }]
        : group.segments.map((segment) => ({ componentIds: [segment.componentId], pngBytes: segment.pngBytes, sourceRevision: state.normalized.revision, offsetX: segment.offsetX, offsetY: segment.offsetY, anchorX: 0, anchorY: 0, maskSource: 'component-segmentation', evidenceRefs }));
      const revision = new WeaponProductionService(kernel).create({ profile, plan, weaponId: weapon.weaponId, masterPngBytes: group.masterPngBytes, masterSourceRevision: state.normalized.revision, segments, userActionId: `${commandId}-weapon-frame-guided`, now: clock() });
      return { inputRevisions: [state.normalized.revision], outputRevisions: [revision.revision], primaryOutputRevision: revision.revision };
    }),
    'effect-asset': bind(({ planned }) => {
      const state = stateFor(planned);
      const rule = profile.effectRules.find((entry) => entry.componentIds.every((componentId) => planned.targetComponentIds.includes(componentId)) && planned.targetComponentIds.every((componentId) => entry.componentIds.includes(componentId)));
      if (!rule || rule.outputKind === 'none') fail('OFFLINE_PRODUCTION_EFFECT_RULE_MISSING');
      const extractions = rule.componentIds.map((componentId) => state.guidedExtractions.get(componentId) ?? guidedExtractionsFor(planned, state, [componentId])[0]);
      const usable = extractions.length > 0 && extractions.every((entry) => entry.status === 'extracted' && entry.maskPngBytes);
      const frames = usable && rule.outputKind === 'static' && rule.orderedSourceRefs.length === 1
        ? [{ sourceRef: rule.orderedSourceRefs[0], sourceRevision: state.normalized.revision, pngBytes: isolateGeneratedComponents(kernel.readPinnedArtifact(state.normalized.normalizedArtifact), extractions).masterPngBytes, durationMs: 100 }]
        : [];
      const result = new EffectProductionService(kernel).produce({ profile, plan, effectId: rule.effectId, frames, now: clock() });
      return { inputRevisions: [state.normalized.revision], outputRevisions: [result.revision.revision, ...(result.coverage ? [result.coverage.revision] : [])], primaryOutputRevision: result.revision.revision };
    }),
  };
}

function createOfflineGeneratedPng(sourceBytes) {
  const authored = readAuthoredOfflineFrame(sourceBytes);
  if (authored) return authored;
  const source = decodeStrictRgbaPng(sourceBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const rgba = new Uint8Array(source.rgba);
  for (let offset = 0; offset < rgba.length; offset += 4) {
    if (rgba[offset + 3] === 0) continue;
    rgba[offset] = Math.min(255, rgba[offset] + 12);
    rgba[offset + 1] = Math.max(0, rgba[offset + 1] - 8);
    rgba[offset + 2] = Math.min(255, rgba[offset + 2] + 4);
  }
  return encodeStrictRgbaPng({ width: source.width, height: source.height, rgba, alphaMode: 'straight' });
}

function resolveFrameCapture(kernel, projectId, profile, revision, currentCapture) {
  if (currentCapture.revision === revision) return currentCapture;
  return readFrameCaptureRevision(kernel, { projectId, templateId: profile.templateId, revision });
}

function commitImageRevisionIfChanged(kernel, input, revisionField) {
  const current = readCurrentRoleProductionRecord(kernel, {
    entityType: input.entityType,
    entityId: input.entityId,
    scopeId: input.scopeId,
  });
  if (current?.payload?.[revisionField] === input.payload[revisionField]) return current;
  return commitRoleProductionRecord(kernel, input);
}

function commitFrameSelection(kernel, projectId, profile, binding, commandId, now) {
  const core = {
    schemaVersion: 'project-frame-selection-revision-1',
    selectionId: projectFrameSelectionEntityId(projectId),
    projectId,
    draftId: projectId,
    profileRevision: profile.profileRevision,
    entries: binding.entries.map((entry) => ({ framePresetId: entry.framePresetId, source: 'template', captureRevision: entry.selectedCaptureRevision })),
  };
  const selection = parseProjectFrameSelectionRevisionV1({ ...core, revision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, { commandId, entityType: 'ProjectFrameSelectionRevision', entityId: selection.selectionId, scopeId: projectId, payload: selection, now });
  return selection;
}

function hydratePipelineState(kernel, plan, rootTaskId, taskRuns) {
  const state = { imageRequest: null, imageResult: null, productionImage: null, normalized: null, foregroundMask: null, guidedExtractions: new Map(), detections: new Map(), registrations: new Map(), componentMasks: new Map(), crops: new Map() };
  const aggregate = kernel.read('production', roleProductionAggregateId('production', plan.draftId));
  const results = [];
  for (const ref of aggregate.index?.currentRecordHeads ?? []) {
    const payload = kernel.readRecord(ref).payload;
    if (payload.planRevision !== plan.planRevision && payload.inputHeads?.planRevision !== plan.planRevision) continue;
    try {
      if (ref.entityType === 'ImageExecutionRequest') { const value = parseImageExecutionRequest(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.imageRequest = value; }
      else if (ref.entityType === 'ImageTaskResult') { const value = parseImageTaskResult(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) results.push(value); }
      else if (ref.entityType === 'ProductionImage') { const value = parseProductionImage(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.productionImage = value; }
      else if (ref.entityType === 'NormalizedProductionImage') { const value = parseNormalizedProductionImage(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.normalized = value; }
      else if (ref.entityType === 'MaskRevision') { const value = parseVerifiedMaskRevision(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.foregroundMask = value; }
      else if (ref.entityType === 'ComponentDetectionRevision') { const value = parseComponentDetectionRevision(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) for (const componentId of value.expectedComponentIds) state.detections.set(componentId, value); }
      else if (ref.entityType === 'SpatialRegistrationRevision') { const value = parseSpatialRegistrationRevision(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.registrations.set(value.componentId, value); }
      else if (ref.entityType === 'ComponentMaskRevision') { const value = parseComponentMaskRevision(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId) state.componentMasks.set(value.componentId, value); }
      else if (ref.entityType === 'ComponentCropRevision') { const value = parseComponentCropRevision(payload); if (value.planRevision === plan.planRevision && value.taskId === rootTaskId && value.decision.status === 'accepted') state.crops.set(value.componentId, value); }
    } catch (error) { if (typeof error?.code === 'string') throw error; }
  }
  const planned = plan.tasks.find(entry => entry.task.taskId === rootTaskId);
  const run = taskRuns.list().map(entry => entry.taskRun).find(entry => entry.taskId === rootTaskId && entry.scope.kind === 'production' && entry.scope.production.nodeSemanticKey === planned?.task.scope.nodeSemanticKey && entry.scope.production.planBasisRevision === plan.planBasisRevision);
  state.imageResult = results.find(entry => entry.taskRunId === run?.taskRunId && entry.attemptId === run?.currentAttemptId)
    ?? (state.productionImage ? results.find(entry => entry.resultRevision === state.productionImage.resultRevision) : null)
    ?? results.sort((left, right) => left.receivedAt.localeCompare(right.receivedAt, 'en')).at(-1) ?? null;
  if (state.imageResult) state.imageRequest = (aggregate.index?.recordRefs ?? [])
    .filter((ref) => ref.entityType === 'ImageExecutionRequest')
    .map((ref) => kernel.readRecord(ref).payload)
    .filter((payload) => payload.planRevision === plan.planRevision)
    .map((payload) => parseImageExecutionRequest(payload))
    .find((request) => request.requestRevision === state.imageResult.requestRevision) ?? null;
  return state;
}

function templateSources(kernel, profile, capture, colorPngBytes, activeUseIdsByComponent = null) {
  if (!capture.artifacts.slotId) {
    return { sources: new Map(), unavailable: new Map(profile.deliveryComponents.map((entry) => [entry.componentId, 'TEMPLATE_COMPONENT_SLOT_INVALID'])) };
  }
  const slotIdPngBytes = kernel.readPinnedArtifact(capture.artifacts.slotId);
  const result = buildTemplateComponentSources({ profile, colorPngBytes, slotIdPngBytes, ...(activeUseIdsByComponent ? { activeUseIdsByComponent } : {}), maxEdge: 128 });
  for (const [componentId, source] of result.sources) {
    const activeUseIds = activeUseIdsByComponent?.get(componentId);
    const provenanceRef = activeUseIds
      ? `template-slot-active-requirement:${profile.templateId}:${componentId}:${workspaceHash([...activeUseIds].sort())}`
      : `template-slot-exact:${profile.templateId}:${componentId}`;
    result.sources.set(componentId, { ...source, provenanceRef });
  }
  const ambiguous = retainAmbiguousTemplateSources(profile, colorPngBytes, slotIdPngBytes, result.unavailable, 128, activeUseIdsByComponent);
  for (const [componentId, source] of ambiguous) {
    result.sources.set(componentId, source);
    result.unavailable.delete(componentId);
  }
  return result;
}

function retainAmbiguousTemplateSources(profile, colorPngBytes, slotIdPngBytes, unavailable, maxEdge, activeUseIdsByComponent = null) {
  const retained = new Map();
  for (const component of profile.deliveryComponents) {
    if (unavailable.get(component.componentId) !== 'TEMPLATE_COMPONENT_SLOT_AMBIGUOUS') continue;
    const isolated = buildTemplateComponentSources({ profile: { ...profile, deliveryComponents: [component] }, colorPngBytes, slotIdPngBytes, ...(activeUseIdsByComponent ? { activeUseIdsByComponent } : {}), maxEdge }).sources.get(component.componentId);
    if (isolated) {
      const activeUseIds = activeUseIdsByComponent?.get(component.componentId);
      const provenanceRef = activeUseIds
        ? `template-slot-active-requirement-retained:${profile.templateId}:${component.componentId}:${workspaceHash([...activeUseIds].sort())}`
        : `template-slot-ambiguous-retained:${profile.templateId}:${component.componentId}`;
      retained.set(component.componentId, { ...isolated, provenanceRef });
    }
  }
  return retained;
}

export function freezeActiveUseIdsByComponent(activeUseIdsByComponent) {
  return new Map([...activeUseIdsByComponent].map(([componentId, useIds]) => [componentId, Object.freeze([...new Set(useIds)].sort())]));
}

function isolateGeneratedComponents(imagePngBytes, extractions) {
  const image = decodeStrictRgbaPng(imagePngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  const resolved = extractions.map((entry) => {
    if (entry.status !== 'extracted' || !entry.maskPngBytes || !entry.bounds) fail('FRAME_GUIDED_COMPONENT_EVIDENCE_INSUFFICIENT', entry.componentId);
    const mask = decodeStrictRgbaPng(entry.maskPngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    if (mask.width !== image.width || mask.height !== image.height) fail('FRAME_GUIDED_MASK_DIMENSIONS_MISMATCH', entry.componentId);
    return { componentId: entry.componentId, bounds: entry.bounds, mask };
  });
  if (resolved.length === 0) fail('FRAME_GUIDED_COMPONENT_EVIDENCE_INSUFFICIENT');
  const minX = Math.min(...resolved.map((entry) => entry.bounds.x));
  const minY = Math.min(...resolved.map((entry) => entry.bounds.y));
  const maxX = Math.max(...resolved.map((entry) => entry.bounds.x + entry.bounds.width));
  const maxY = Math.max(...resolved.map((entry) => entry.bounds.y + entry.bounds.height));
  const bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  const render = (targetBounds, masks) => {
    const rgba = new Uint8Array(targetBounds.width * targetBounds.height * 4);
    for (let y = 0; y < targetBounds.height; y += 1) for (let x = 0; x < targetBounds.width; x += 1) {
      const sourceIndex = (targetBounds.y + y) * image.width + targetBounds.x + x;
      const alpha = Math.max(...masks.map((mask) => mask.rgba[sourceIndex * 4 + 3]));
      if (alpha === 0) continue;
      const targetOffset = (y * targetBounds.width + x) * 4;
      const sourceOffset = sourceIndex * 4;
      rgba[targetOffset] = image.rgba[sourceOffset]; rgba[targetOffset + 1] = image.rgba[sourceOffset + 1]; rgba[targetOffset + 2] = image.rgba[sourceOffset + 2]; rgba[targetOffset + 3] = Math.min(image.rgba[sourceOffset + 3], alpha);
    }
    return encodeStrictRgbaPng({ width: targetBounds.width, height: targetBounds.height, alphaMode: 'straight', rgba });
  };
  return {
    bounds,
    masterPngBytes: render(bounds, resolved.map((entry) => entry.mask)),
    segments: resolved.map((entry) => ({ componentId: entry.componentId, pngBytes: render(entry.bounds, [entry.mask]), offsetX: entry.bounds.x - bounds.x, offsetY: entry.bounds.y - bounds.y })),
  };
}

function pointer(bytes, mediaType) { const sha256 = hashBytes(bytes); return { artifactRef: `cas:${sha256}`, sha256, mediaType, byteLength: bytes.byteLength }; }
export function readProviderFailureEvidence(error) {
  const evidence = error && typeof error === 'object' ? error.failureEvidence : null;
  if (!evidence || typeof evidence !== 'object' || !(evidence.sanitizedResponseBytes instanceof Uint8Array) || !Array.isArray(evidence.candidateArtifacts)) return null;
  const responseBytes = new Uint8Array(evidence.sanitizedResponseBytes);
  if (responseBytes.byteLength < 1 || responseBytes.byteLength > 2 * 1024 * 1024 || evidence.candidateArtifacts.length < 1 || evidence.candidateArtifacts.length > 15) return null;
  let manifest;
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(responseBytes));
    assertNoCredentialMaterial(manifest);
  } catch { return null; }
  if (!manifest || manifest.schemaVersion !== 'dmxapi-failure-evidence-1' || !Array.isArray(manifest.candidates) || manifest.candidates.length !== evidence.candidateArtifacts.length) return null;
  const seenOrdinals = new Set();
  const candidateArtifacts = [];
  let totalBytes = 0;
  for (const candidate of evidence.candidateArtifacts) {
    if (!candidate || typeof candidate !== 'object' || !Number.isInteger(candidate.ordinal) || candidate.ordinal < 0 || seenOrdinals.has(candidate.ordinal) || !(candidate.bytes instanceof Uint8Array) || candidate.mediaType !== 'application/octet-stream') return null;
    const bytes = new Uint8Array(candidate.bytes);
    totalBytes += bytes.byteLength;
    const sha256 = hashBytes(bytes);
    const manifestCandidate = manifest.candidates.find((entry) => entry?.ordinal === candidate.ordinal);
    if (bytes.byteLength < 1 || totalBytes > 64 * 1024 * 1024 || candidate.byteLength !== bytes.byteLength || candidate.sha256 !== sha256 || manifestCandidate?.sourceArtifact?.artifactRef !== `cas:${sha256}` || manifestCandidate.sourceArtifact.sha256 !== sha256 || manifestCandidate.sourceArtifact.byteLength !== bytes.byteLength || manifestCandidate.sourceArtifact.mediaType !== 'application/octet-stream') return null;
    if (containsCredentialMaterial(bytes)) return null;
    seenOrdinals.add(candidate.ordinal);
    candidateArtifacts.push({ bytes, mediaType: 'application/octet-stream' });
  }
  return { responseArtifact: pointer(responseBytes, 'application/json'), artifacts: [{ bytes: responseBytes, mediaType: 'application/json' }, ...candidateArtifacts] };
}
function normalizeImageAdapterErrorCode(value) { const normalized = typeof value === 'string' ? value.trim().toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '') : ''; return /^[A-Z][A-Z0-9_]{2,120}$/u.test(normalized) ? normalized : 'IMAGE_ADAPTER_FAILED'; }
function createClock(value) { let ordinal = 0; const base = value ? Date.parse(value) : Date.now(); if (!Number.isFinite(base)) fail('OFFLINE_PRODUCTION_TIME_INVALID'); return () => new Date(base + ordinal++).toISOString(); }
function fail(code, detail = '') { throw Object.assign(new Error(detail ? `${code}:${detail}` : code), { code }); }
