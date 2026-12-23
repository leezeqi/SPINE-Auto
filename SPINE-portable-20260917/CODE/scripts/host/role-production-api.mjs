import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { IdentityRepository } from '../../src/modules/identity/repository.ts';
import { IdentityService } from '../../src/modules/identity/service.ts';
import { parseIdentitySpec } from '../../src/modules/identity/contracts.ts';
import { RoleProductionTaskRunRepository, roleProductionTaskRunProviderReauthorizationRequired, roleProductionTaskRunRecoveryActions, roleProductionTaskRunRetryAvailable } from '../../src/modules/jobs/taskRunRepository.ts';
import { compileProductionPlan } from '../../src/modules/production-planner/compiler.ts';
import { parseProductionPlan, taskPromptOverrideKey } from '../../src/modules/production-planner/contracts.ts';
import { parseWeaponImageInput } from '../../src/modules/production-planner/weapon-image-inputs.ts';
import { productionImageScope } from '../../src/modules/image-generation/production-scope.ts';
import { ProductionPlanRepository } from '../../src/modules/production-planner/repository.ts';
import { readFrameCaptureRevision, resolvePlanFrameInput } from '../../src/modules/production-planner/frame-inputs.ts';
import { GenerationPreflightRepository } from '../../src/modules/generation-preflight/repository.ts';
import { parseFeeBatch } from '../../src/modules/generation-preflight/contracts.ts';
import { assertSelectionFresh, authorizeLiveFeeBatch, createFeeBatch, createSelectionSnapshot, reauthorizeLiveFeeBatch, runGenerationPreflight } from '../../src/modules/generation-preflight/service.ts';
import { resolveDefaultGenerationRoute } from '../../src/modules/generation-preflight/defaultRoute.ts';
import { RoleProductionHost } from '../../src/modules/role-production-host/host.ts';
import { RoleProductionWorkflowService } from '../../src/modules/role-production/workflow-service.ts';
import { parseCharacterIdentityMaster, parseDeliveryScopeOverlay, parseProductionDraft } from '../../src/modules/role-production/contracts/production.ts';
import { frameCaptureRevisionEntityId, productionPlanEntityId, profileFrameBindingEntityId, projectFrameSelectionEntityId, templateProductionProfileScopeId } from '../../src/modules/role-production/identifiers.ts';
import { parseProfileFrameBindingRevisionV1, parseProjectFrameCaptureRevisionV2, parseProjectFrameSelectionRevisionV1, parseTemplateFrameCaptureRevisionV2, withCaptureSpecHash } from '../../src/modules/frame-capture/persistenceContracts.ts';
import { ResultSummaryProjector } from '../../src/modules/result-summary/projector.ts';
import { SpecialPartProductionService } from '../../src/modules/special-part-production/service.ts';
import { prepareSpecialAssetArtifact } from '../../src/modules/special-part-production/artifact.ts';
import { ComponentDetectionService } from '../../src/modules/component-detection/service.ts';
import { ComponentSegmentationService } from '../../src/modules/component-segmentation/service.ts';
import { ComponentCropService } from '../../src/modules/component-crop/service.ts';
import { ComponentPublicationService } from '../../src/modules/component-revisions/service.ts';
import { ComponentRequirementSelectionService } from '../../src/modules/component-revisions/requirement-selection.ts';
import { parsePublishedComponentRevision } from '../../src/modules/component-revisions/contracts.ts';
import { StyleLockService } from '../../src/modules/style-lock/service.ts';
import { readProductionDependencyState } from '../../src/modules/dependency-graph/production-records.ts';
import { RepairPlanService } from '../../src/modules/repair-plan/service.ts';
import { ComponentDiagnosticService } from '../../src/modules/result-diagnostics/service.ts';
import { parseComponentCoverageRevision } from '../../src/modules/component-revisions/contracts.ts';
import { parseComponentMaskRevision } from '../../src/modules/component-segmentation/contracts.ts';
import { parseVerifiedMaskRevision } from '../../src/modules/background-removal/contracts.ts';
import { parseNormalizedProductionImage } from '../../src/modules/image-processing/normalizedProductionImage.ts';
import { decodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';
import { automaticFrameCanvas, satisfiesStructuralReference } from '../../src/modules/frame-coverage/structuralReference.ts';
import { WeaponProductionService } from '../../src/modules/weapon-production/service.ts';
import { WeaponDecisionService } from '../../src/modules/weapon-production/decision.ts';
import { EffectProductionService } from '../../src/modules/effect-production/service.ts';
import { ImageGenerationService } from '../../src/modules/image-generation/service.ts';
import { parseImageTaskResult, parseProductionImage } from '../../src/modules/image-generation/contracts.ts';
import { RoleProductionDirectoryWriter } from '../../src/modules/role-production-export/directory-writer.ts';
import { ExportSnapshotService } from '../../src/modules/role-production-export/snapshot.ts';
import { RoleProductionZipPublisher } from '../../src/modules/role-production-export/zip-publisher.ts';
import { RUNTIME_PROFILE_BUNDLE_SCOPE_ID } from '../../src/modules/runtime-profile-bundle/contracts.ts';
import { compileFinalRuntimeProfileBundle } from '../../src/modules/runtime-profile-bundle/finalCompiler.ts';
import { installTemplateCaptureBatches } from '../../src/modules/runtime-profile-bundle/finalInstaller.ts';
import { installCurrentRuntimeProfileProjections, installRuntimeProfileBundle, readCurrentRuntimeProfileBundle } from '../../src/modules/runtime-profile-bundle/installer.ts';
import { hashBytes, workspaceHash } from '../../src/modules/workspace-kernel/contracts.ts';
import { commitRoleProductionRecord, commitRoleProductionRecords, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../../src/modules/workspace-records/roleProductionRecords.ts';
import { normalizeImportedImage } from './image-normalizer.mjs';
import { adoptImportedProductionImage, executeRoleProductionOffline, startRoleProductionExecution, stepRoleProductionExecution } from './role-production-offline-executor.mjs';
import { RoleProductionCommandJournal } from './role-production-command-journal.mjs';
import { loadRoleProductionRuntimeInputs } from './role-production-runtime-inputs.mjs';
import { parseProjectMetadataV1, projectMetadataEntityId } from '../../src/modules/project-metadata/contracts.ts';
import { GENERATION_BACKGROUNDS } from '../../src/modules/background-removal/generationBackground.ts';
import { frameVisibilityEvidenceId, parseProjectFrameVisibilityEvidence } from '../../src/modules/frame-capture/visibilityEvidenceContracts.ts';
import { VISIBILITY_CONTRIBUTION_ALGORITHM } from '../../src/modules/frame-capture/visibilityContributionMath.ts';
import { createProjectFrameCatalog, parseProjectFrameCatalog, projectFrameCatalogEntityId, measuredProjectFrameCandidates, frameSearchRequirementsRevision } from '../../src/modules/frame-coverage/projectFrames.ts';
import { RENDERED_VISIBILITY_VERSION } from '../../src/modules/frame-capture/visibilityContributionMath.ts';
import { compileFrameCoveragePlan } from '../../src/modules/frame-coverage/planner.ts';
import { parseTemplateFrameCoverageCatalog } from '../../src/modules/frame-coverage/templateCoverageCatalog.ts';
import { frameRequirementAppliesAt } from '../../src/modules/frame-coverage/calibratedState.ts';
import { requirementInputRevision } from '../../src/modules/component-revisions/requirement-selection-contracts.ts';
import { prepareGenerationFrameReferences, readGenerationFrameReferences } from './generation-frame-references.mjs';
import { templateReferenceObjects } from '../../src/modules/template-profiles/referenceObjects.ts';
import { ComponentStructureService } from '../../src/modules/template-profiles/componentStructureService.ts';
import { installReviewedComponentStructures } from './component-structure-catalog.mjs';
import { parseGenerationFrameReferences } from '../../src/modules/frame-capture/generationReferences.ts';
import { commitImageCleanup, planImageCleanup, projectImageLibrary, recoverImageRetirements, restoreProjectImages } from './production-image-library.mjs';

const API_PREFIX = '/api/role-production';

export function createRoleProductionApi({ projectRoot, workspace, foundation, taskRoot, exportRoot, listLegacyDrafts = () => [], resolveProviderProjection = () => null, executeProviderImage = null }) {
  try {
    const runtime = ensureFinalRuntimeBundle({ projectRoot, workspace, foundation });
    installCurrentRuntimeProfileProjections(workspace.kernel, { now: new Date().toISOString() });
    installReviewedComponentStructures(workspace.kernel, projectRoot, runtime.current.profiles);
    return new RoleProductionApi({ projectRoot, workspace, runtime, taskRoot, exportRoot, listLegacyDrafts, resolveProviderProjection, executeProviderImage });
  } catch (error) {
    return new UnavailableRoleProductionApi(errorCode(error, 'ROLE_PRODUCTION_RUNTIME_UNAVAILABLE'));
  }
}

class RoleProductionApi {
  constructor({ projectRoot, workspace, runtime, taskRoot, exportRoot, listLegacyDrafts, resolveProviderProjection, executeProviderImage }) {
    this.projectRoot = path.resolve(projectRoot);
    this.workspace = workspace;
    this.kernel = workspace.kernel;
    this.runtime = runtime;
    this.host = new RoleProductionHost(this.kernel);
    this.identityRepository = new IdentityRepository(this.kernel);
    this.identity = new IdentityService(this.identityRepository);
    this.planRepository = new ProductionPlanRepository(this.kernel);
    this.preflightRepository = new GenerationPreflightRepository(this.kernel);
    this.taskRuns = new RoleProductionTaskRunRepository(taskRoot);
    this.commands = new RoleProductionCommandJournal(taskRoot);
    this.summary = new ResultSummaryProjector(this.kernel);
    this.snapshots = new ExportSnapshotService(this.kernel);
    this.directoryWriter = new RoleProductionDirectoryWriter({ kernel: this.kernel, exportRoot });
    this.zipPublisher = new RoleProductionZipPublisher({ kernel: this.kernel, exportRoot });
    this.exportRoot = path.resolve(exportRoot);
    this.profiles = new Map(runtime.current.profiles.map((profile) => [profile.templateId, profile]));
    this.frameCoverageByTemplate = loadTemplateFrameCoverageCatalog(this.profiles, runtime.runtimeInputs.frameCoverageCatalog);
    this.preparedGenerationReferences = preparedGenerationReferences(runtime.runtimeInputs, this.profiles, this.frameCoverageByTemplate);
    this.listLegacyDrafts = listLegacyDrafts;
    this.resolveProviderProjection = resolveProviderProjection;
    this.executeProviderImage = executeProviderImage;
    this.ready = true;
    this.errorCode = null;
    this.health = Object.freeze({
      bundleCurrent: 'current',
      taskRunRecovery: workspace.recovery.status === 'recovered' ? 'recovered' : 'clean',
      bundleRevision: runtime.current.bundle.bundleRevision,
      bootstrapAction: runtime.action,
      templateCount: 16,
      realOrExternalProviderRequests: 0,
    });
  }

  async dispatch({ method, pathname, body = null, sessionHash = null, searchParams = null }) {
    if (!pathname.startsWith(API_PREFIX)) return { handled: false };
    try {
      if (method === 'GET' && pathname === `${API_PREFIX}/catalog`) return ok(this.catalog(searchParams));
      if (method === 'POST' && pathname === `${API_PREFIX}/projects`) return created(this.createProject(body));
      const artifactMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/artifacts/(sha256-[a-f0-9]{64})$`, 'u').exec(pathname);
      if (method === 'GET' && artifactMatch) return this.artifact(decodeProjectId(artifactMatch[1]), artifactMatch[2]);
      const identityImageMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/identity/current\\.png$`, 'u').exec(pathname);
      if (method === 'GET' && identityImageMatch) return this.identityImage(decodeProjectId(identityImageMatch[1]));
      const frameCaptureMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/frame-captures/(sha256-[a-f0-9]{64})\\.png$`, 'u').exec(pathname);
      if (method === 'GET' && frameCaptureMatch) return this.frameCaptureImage(decodeProjectId(frameCaptureMatch[1]), frameCaptureMatch[2]);
      const weaponReferenceMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/template-weapons/(sha256-[a-f0-9]{64})$`, 'u').exec(pathname);
      if (method === 'GET' && weaponReferenceMatch) return { handled: true, status: 200, binary: { bytes: this.templateWeaponReference(decodeProjectId(weaponReferenceMatch[1]), weaponReferenceMatch[2]).bytes, mediaType: 'image/png', filename: null } };
      const zipMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/exports/current\\.zip$`, 'u').exec(pathname);
      if (method === 'GET' && zipMatch) return this.zip(decodeProjectId(zipMatch[1]));
      const projectMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)$`, 'u').exec(pathname);
      if (method === 'GET' && projectMatch) return ok(this.project(decodeProjectId(projectMatch[1]), searchParams));
      const imageSourcesMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/image-sources$`, 'u').exec(pathname);
      if (method === 'GET' && imageSourcesMatch) return ok(this.imageSources(decodeProjectId(imageSourcesMatch[1]), searchParams));
      const commandMatch = new RegExp(`^${API_PREFIX}/projects/([^/]+)/commands$`, 'u').exec(pathname);
      if (method === 'POST' && commandMatch) return ok(await this.command(decodeProjectId(commandMatch[1]), body, sessionHash));
      return { handled: true, status: 404, body: { error: publicError('ROLE_PRODUCTION_ROUTE_NOT_FOUND'), realOrExternalProviderRequests: 0 } };
    } catch (error) {
      return apiFailure(error);
    }
  }

  catalog(searchParams = null) {
    const readOnly = searchParams?.get?.('readOnly') === '1';
    const listed = this.host.listProjects({ readOnly });
    const entries = listed.projection.entries.map((entry) => ({ entry, metadata: this.readProjectMetadata(entry.projectId) })).filter(({ metadata }) => !metadata?.deletedAt);
    const snapshot = this.host.readCatalogProjects(entries.map(({ entry }) => entry.projectId));
    const templates = snapshot.templates.map((binding) => this.templateView(binding));
    const projects = entries.map(({ entry, metadata }, index) => {
      const opened = snapshot.projects[index];
      const binding = snapshot.templates.find((candidate) => candidate.templateId === entry.templateId);
      const blocker = opened.binding.status === 'stale'
        ? { code: opened.binding.reasonCodes[0] ?? 'PROFILE_BINDING_STALE', maskedDetail: '模板资料已变化，需要恢复到当前模板版本并重新编译生产计划。' }
        : entry.status === 'blocked'
          ? { code: 'PROJECT_BLOCKED', maskedDetail: '项目存在尚未处理的技术阻断。' }
          : null;
      return {
        ...entry,
        projectVersion: workspaceHash({ draftHead: opened.recordRevisionId, metadataRevision: metadata?.revision ?? null }),
        displayName: metadata?.displayName ?? `${binding?.displayName ?? entry.templateId} 项目`,
        updatedAt: metadata && metadata.createdAt > entry.updatedAt ? metadata.createdAt : entry.updatedAt,
        previewUrl: previewUrl(entry.templateId, this.profiles.get(entry.templateId)?.profileRevision),
        blocker,
        recoveryActions: blocker ? ['recover-profile-binding'] : entry.status === 'cancelled' ? [] : ['open-project'],
      };
    });
    const legacyDrafts = this.listLegacyDrafts({ readOnly }).map((draft) => ({
      draftId: draft.draftId,
      title: draft.title,
      templateId: draft.templatePin.templateKey,
      updatedAt: draft.updatedAt,
      recovery: draft.recovery,
      readOnly: true,
    }));
    return {
      schemaVersion: 'role-production-catalog-response-1',
      cacheStatus: listed.cacheStatus,
      queryFingerprint: listed.projection.queryFingerprint,
      bundleRevision: this.runtime.current.bundle.bundleRevision,
      templates,
      projects,
      legacyDrafts,
      realOrExternalProviderRequests: 0,
    };
  }

  createProject(body) {
    exactBody(body, Object.hasOwn(body ?? {}, 'displayName') ? ['commandId', 'displayName', 'expectedCatalogFingerprint', 'mode', 'templateId'] : ['commandId', 'expectedCatalogFingerprint', 'mode', 'templateId']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const current = this.host.listProjects().projection.queryFingerprint;
    if (body.expectedCatalogFingerprint !== current) fail('QUERY_FINGERPRINT_CHANGED');
    if (!['automatic', 'step'].includes(body.mode)) fail('PROJECT_MODE_INVALID');
    if (typeof body.templateId !== 'string' || !this.profiles.has(body.templateId)) fail('PROJECT_TEMPLATE_NOT_READY');
    const displayName = body.displayName ?? `${this.profiles.get(body.templateId).displayName} 项目`;
    projectDisplayName(displayName);
    const result = this.host.createProject({ commandId: body.commandId, templateId: body.templateId, mode: body.mode });
    this.commitProjectMetadata(result.draft.draftId, displayName, `${body.commandId}-metadata`);
    const profile = this.profiles.get(body.templateId);
    this.ensureFrameSelection(result.draft.draftId, profile, `${body.commandId}-defaults`);
    this.installPreparedGenerationReferences(result.draft.draftId, profile, `${body.commandId}-prepared-references`);
    return { schemaVersion: 'role-production-project-mutation-1', project: this.projectView(this.host.openProject(result.draft.draftId)), catalogStatus: result.catalogStatus, realOrExternalProviderRequests: 0 };
  }

  project(projectId, searchParams = null) {
    if (this.readProjectMetadata(projectId)?.deletedAt) fail('PROJECT_NOT_FOUND');
    let opened = this.host.openProject(projectId);
    const profile = this.profiles.get(opened.draft.templateId);
    if (searchParams?.get?.('readOnly') !== '1' && profile && opened.draft.status !== 'cancelled') {
      this.ensureFrameSelection(projectId, profile, `open-${projectId}-defaults`);
      this.installPreparedGenerationReferences(projectId, profile, `open-${projectId}-prepared-references`);
      opened = this.host.openProject(projectId);
    }
    return { schemaVersion: 'role-production-project-response-1', project: this.projectView(opened), realOrExternalProviderRequests: 0 };
  }

  imageSources(projectId, searchParams = null) {
    if (searchParams?.get?.('readOnly') !== '1') recoverImageRetirements(this.kernel, projectId);
    const opened = this.host.openProject(projectId);
    const dependencies = readProductionDependencyState(this.kernel, { draftId: projectId, templateId: opened.draft.templateId });
    const freshness = (entityType, revision) => {
      const reasons = dependencies.stale.stale.find((entry) => entry.entityType === entityType && entry.revisionId === revision)?.reasons ?? [];
      return { stale: reasons.length > 0, staleReasons: reasons };
    };
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const records = (snapshot.index?.recordRefs ?? []).map((ref) => ({ ref, payload: this.kernel.readRecord(ref).payload }));
    const plans = records.filter(({ ref }) => ref.entityType === 'ProductionPlan').map(({ payload }) => parseProductionPlan(payload));
    const normalized = records.filter(({ ref }) => ref.entityType === 'NormalizedProductionImage').map(({ payload }) => parseNormalizedProductionImage(payload));
    const masks = records.filter(({ ref }) => ref.entityType === 'ComponentMaskRevision').map(({ payload }) => parseComponentMaskRevision(payload));
    const option = (name, fallback = null) => searchParams?.get?.(name) ?? fallback;
    const allLibrary = projectImageLibrary(this.kernel, this.taskRuns, projectId, { lifecycle: 'all', _all: true, currentPlanRevision: opened.draft.planHead?.revisionId ?? null });
    const library = projectImageLibrary(this.kernel, this.taskRuns, projectId, { kind: option('kind', 'all'), lifecycle: option('lifecycle', 'active'), planRevision: option('plan'), cursor: option('cursor'), limit: option('limit') ? Number(option('limit')) : 50, currentPlanRevision: opened.draft.planHead?.revisionId ?? null });
    const readableArtifact = (artifact) => {
      try { this.kernel.readPinnedArtifact(artifact); return true; }
      catch (error) { if (['ENOENT', 'WORKSPACE_CAS_HASH_MISMATCH'].includes(error?.code)) return false; throw error; }
    };
    const seen = new Set();
    const images = records.filter(({ ref }) => ref.entityType === 'ProductionImage').flatMap(({ ref, payload }) => {
      const image = parseProductionImage(payload);
      if (seen.has(image.revision)) return []; seen.add(image.revision);
      if (image.draftId !== projectId) fail('IMAGE_SOURCE_SCOPE_MISMATCH');
      if (allLibrary.items.some((item) => item.resultRevision === image.resultRevision && item.rawSha256 === image.rawArtifact.sha256 && item.lifecycle === 'purged')) return [];
      if (!readableArtifact(image.rawArtifact)) return [];
      const plan = plans.find((entry) => entry.planRevision === image.planRevision);
      if (!plan) fail('IMAGE_PLAN_SOURCE_MISSING');
      if (image.schemaVersion === 'production-image-2') {
        const expected = productionImageScope(plan, image.taskId);
        if (workspaceHash(image.outputScope) !== workspaceHash(expected.outputScope) || image.generationBackground !== expected.generationBackground) fail('IMAGE_SOURCE_SCOPE_MISMATCH');
        if (image.outputScope.kind === 'full-weapon' && !readableArtifact(image.outputScope.referenceArtifact)) return [];
      }
      const normalizations = normalized.filter((entry) => entry.inputHead.productionImageRevision === image.revision).flatMap((entry) => {
        if (entry.draftId !== projectId || entry.taskId !== image.taskId || entry.planRevision !== image.planRevision || entry.inputHead.rawArtifactSha256 !== image.rawArtifact.sha256) fail('IMAGE_SOURCE_SCOPE_MISMATCH');
        if (!readableArtifact(entry.normalizedArtifact)) return [];
        return [{ revision: entry.revision, artifact: entry.normalizedArtifact, geometry: entry.geometry, alphaStats: entry.pixels.alphaStats ?? null, ...freshness('NormalizedProductionImage', entry.revision) }];
      });
      return [{ revision: image.revision, imageId: image.imageId, taskId: image.taskId, planRevision: image.planRevision, current: snapshot.index.currentRecordHeads.some((head) => head.revisionId === ref.revisionId && head.entityId === ref.entityId), source: image.source, outputScope: image.outputScope ?? null, generationBackground: image.generationBackground ?? null, rawArtifact: image.rawArtifact, normalizations, ...freshness('ProductionImage', image.revision), requirementIds: plan?.tasks.find((entry) => entry.task.taskId === image.taskId)?.requirementIds ?? [], manualMasks: masks.filter((entry) => entry.manualSource?.productionImageRevision === image.revision).map((entry) => ({ revision: entry.revision, componentId: entry.componentId, maskArtifact: entry.maskArtifact, source: entry.manualSource, ...freshness('ComponentMaskRevision', entry.revision) })) }];
    });
    return { schemaVersion: 'production-image-sources-1', projectId, images, library, realOrExternalProviderRequests: 0 };
  }

  async command(projectId, body, sessionHash) {
    if (body?.type === 'manage-project') return this.manageProject(projectId, body);
    if (this.readProjectMetadata(projectId)?.deletedAt) fail('PROJECT_NOT_FOUND');
    if (body?.type === 'rename-project') return this.renameProject(projectId, body);
    if (body?.type === 'pause-project' || body?.type === 'resume-project' || body?.type === 'cancel-project') return this.controlProject(projectId, body);
    if (body?.type === 'reopen-project') return this.reopenProject(projectId, body);
    if (body?.type === 'recover-profile-binding') return this.recoverProfileBinding(projectId, body, sessionHash);
    if (body?.type === 'recompile-plan' || body?.type === 'preflight-plan') return this.recompilePlan(projectId, body, sessionHash);
    if (body?.type === 'set-frame-selection' || body?.type === 'change-frame') return this.setFrameSelection(projectId, body, sessionHash);
    if (body?.type === 'set-frame-plan') return this.setFramePlan(projectId, body, sessionHash);
    if (body?.type === 'save-generation-references') return this.saveGenerationReferences(projectId, body, sessionHash);
    if (body?.type === 'select-separated-weapon-reference') return this.selectSeparatedWeaponReference(projectId, body, sessionHash);
    if (body?.type === 'save-manual-frame') return this.saveManualFrame(projectId, body, sessionHash);
    if (body?.type === 'save-verified-manual-frame') return this.saveVerifiedManualFrame(projectId, body, sessionHash);
    if (body?.type === 'save-automatic-frame') return this.saveVerifiedManualFrame(projectId, body, sessionHash);
    if (body?.type === 'complete-automatic-frame-search') return this.completeAutomaticFrameSearch(projectId, body, sessionHash);
    if (body?.type === 'set-mode') return this.setMode(projectId, body, sessionHash);
    if (body?.type === 'update-overlay') return this.updateOverlay(projectId, body, sessionHash);
    if (body?.type === 'set-execution-route') return this.setExecutionRoute(projectId, body, sessionHash);
    if (body?.type === 'set-generation-background') return this.setGenerationBackground(projectId, body, sessionHash);
    if (body?.type === 'set-task-prompt') return this.setTaskPrompt(projectId, body, sessionHash);
    if (body?.type === 'set-provider-selection') return this.setProviderSelection(projectId, body, sessionHash);
    if (body?.type === 'authorize-provider-fee' || body?.type === 'authorize-fee-batch') return this.authorizeProviderFee(projectId, body, sessionHash);
    if (body?.type === 'authorize-provider-retry') return this.authorizeProviderRetry(projectId, body, sessionHash);
    if (body?.type === 'regenerate-image') return this.regenerateProductionImage(projectId, body, sessionHash);
    if (body?.type === 'start-production' || body?.type === 'start-tasks') return this.startProduction(projectId, body, sessionHash);
    if (body?.type === 'step-production') return this.stepProduction(projectId, body, sessionHash);
    if (body?.type === 'control-task') return this.controlTask(projectId, body);
    if (['pause-task', 'resume-task', 'cancel-task', 'retry-task', 'skip-task'].includes(body?.type)) return this.controlTaskAlias(projectId, body);
    if (body?.type === 'import-image' || body?.type === 'replace-image') return this.importProductionImage(projectId, body);
    if (body?.type === 'plan-image-cleanup') return this.planImageCleanup(projectId, body);
    if (body?.type === 'commit-image-cleanup') return this.commitImageCleanup(projectId, body);
    if (body?.type === 'restore-images') return this.restoreImages(projectId, body);
    if (body?.type === 'save-manual-mask-source') return this.saveManualMaskSource(projectId, body);
    if (body?.type === 'add-weapon-image-reference') return this.addWeaponImageReference(projectId, body, sessionHash);
    if (body?.type === 'select-template-weapon-reference') {
      exactBody(body, ['type', 'commandId', 'expectedDraftHead', 'componentId']);
      const source = this.templateWeaponReference(projectId, body.componentId);
      const plan = currentPlan(this.kernel, this.host.openProject(projectId));
      const requirementIds = (plan.requirementInputs ?? []).filter((entry) => source.weapon.componentIds.includes(entry.requirement.componentId)).map((entry) => entry.requirement.requirementId);
      return this.addWeaponImageReference(projectId, { type: 'add-weapon-image-reference', commandId: body.commandId, expectedDraftHead: body.expectedDraftHead, weaponId: source.weapon.weaponId, requirementIds, sourceBase64: source.bytes.toString('base64'), mediaType: 'image/png', sourceLabel: `模板完整参考：${source.name}` }, sessionHash);
    }
    if (body?.type === 'pin-revision' || body?.type === 'unpin-revision') return this.pinTaskRevision(projectId, body);
    if (['keep-whole-image', 'select-candidate', 'skip-component', 'import-mask', 'apply-mask-edit', 'replace-component'].includes(body?.type)) return this.componentCommand(projectId, body);
    if (['import-special', 'replace-special', 'select-special', 'skip-special', 'replace-weapon-segment', 'skip-weapon', 'import-effect-frames', 'replace-effect-frames', 'skip-effect'].includes(body?.type)) return this.specialAssetCommand(projectId, body);
    if (body?.type === 'export-results') return this.exportResults(projectId, body);
    if (body?.type === 'recompute-summary') return this.recomputeSummary(projectId, body);
    if (['freeze-export', 'revalidate-export', 'publish-directory', 'publish-zip'].includes(body?.type)) return this.exportCommandAlias(projectId, body);
    if (body?.type === 'resolve-current-exception' || body?.type === 'skip-current-exception') return this.resolveCurrentException(projectId, body);
    if (body?.type === 'start-offline-production') return this.startOfflineProduction(projectId, body);
    if (body?.type === 'upload-identity' || body?.type === 'replace-identity') return this.uploadIdentity(projectId, body, sessionHash);
    if (body?.type === 'retry-identity') return this.retryIdentity(projectId, body, sessionHash);
    if (body?.type === 'skip-identity') return this.skipIdentity(projectId, body, sessionHash);
    exactBody(body, ['commandId', 'expectedDraftHead', 'negativePrompt', 'prompt', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (body.type !== 'confirm-identity') fail('PROJECT_COMMAND_TYPE_INVALID');
    text(body.prompt, 1, 4000, 'IDENTITY_PROMPT_INVALID');
    text(body.negativePrompt, 0, 2000, 'IDENTITY_NEGATIVE_PROMPT_INVALID');
    const opened = this.host.openProject(projectId);
    const existingSpecRecord = this.identityRepository.readSpec(projectId);
    const existingPlanRecord = savedPlanRecord(this.kernel, projectId);
    const replaying = opened.recordRevisionId !== body.expectedDraftHead;
    if (replaying && !existingSpecRecord) fail('STALE_INPUT_HEAD');
    let identityResult;
    if (existingSpecRecord) {
      const existingSpec = parseIdentitySpec(existingSpecRecord.payload);
      const sameText = existingSpec.prompt === body.prompt && existingSpec.negativePrompt === body.negativePrompt;
      if (sameText && existingPlanRecord && opened.draft.planHead) return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, dependencyChange: null, realOrExternalProviderRequests: 0 };
      if (replaying) fail('COMMAND_ID_INPUT_MISMATCH');
      if (!sameText || !existingPlanRecord) identityResult = existingSpec.sourceMode === 'local-import' ? this.identity.updateTextAtomic({ commandId: `${body.commandId}-identity`, draftId: projectId, prompt: body.prompt, negativePrompt: body.negativePrompt }) : this.identity.replacePromptOnlyAtomic({ commandId: `${body.commandId}-identity`, draftId: projectId, prompt: body.prompt, negativePrompt: body.negativePrompt });
    } else {
      if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
      identityResult = this.identity.replacePromptOnlyAtomic({ commandId: `${body.commandId}-identity`, draftId: projectId, prompt: body.prompt, negativePrompt: body.negativePrompt });
    }
    const plan = this.commitSelectedImagePlan(projectId, body.commandId, this.initialOrCurrentImageExecution(existingPlanRecord, sessionHash), sessionHash);
    this.reprojectAfterIdentityChange(projectId, plan, identityResult?.dependencyChange ?? null);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, dependencyChange: identityResult?.dependencyChange ?? null, realOrExternalProviderRequests: 0 };
  }

  renameProject(projectId, body) {
    exactBody(body, ['commandId', 'displayName', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); projectDisplayName(body.displayName);
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const metadata = this.commitProjectMetadata(projectId, body.displayName, body.commandId);
    this.commands.complete(projectId, body, metadata.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: metadata.revision });
  }

  manageProject(projectId, body) {
    exactBody(body, ['commandId', 'expectedProjectVersion', 'action', 'type', ...(body.action === 'rename' ? ['displayName'] : [])]);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['rename', 'delete', 'restore'].includes(body.action)) fail('PROJECT_CONTROL_INVALID');
    if (body.action === 'rename') projectDisplayName(body.displayName);
    const opened = this.host.openProject(projectId);
    const current = this.readProjectMetadata(projectId);
    const version = workspaceHash({ draftHead: opened.recordRevisionId, metadataRevision: current?.revision ?? null });
    const result = () => ({ projectId, projectVersion: workspaceHash({ draftHead: opened.recordRevisionId, metadataRevision: this.readProjectMetadata(projectId)?.revision ?? null }), deleted: Boolean(this.readProjectMetadata(projectId)?.deletedAt), realOrExternalProviderRequests: 0 });
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') {
      if (current?.revision !== replay.resultRef) fail('STALE_INPUT_HEAD');
      return { ...result(), replayed: true };
    }
    // A crash after the metadata commit can be completed without repeating the edit.
    const committed = replay?.status === 'claimed' && current && workspaceHash({ draftHead: opened.recordRevisionId, metadataRevision: current.parentRevision }) === body.expectedProjectVersion
      && (body.action === 'rename' ? current.displayName === body.displayName : Boolean(current.deletedAt) === (body.action === 'delete'));
    if (committed) { this.commands.complete(projectId, body, current.revision); return { ...result(), replayed: true }; }
    if (version !== body.expectedProjectVersion) fail('STALE_INPUT_HEAD');
    if (body.action === 'restore' ? !current?.deletedAt : current?.deletedAt) fail('PROJECT_CONTROL_INVALID');
    if (body.action === 'delete' && this.taskRuns.list().some(({ taskRun: run }) => run.scope.kind === 'production' && run.scope.production.projectId === projectId && !['succeeded', 'failed', 'cancelled'].includes(run.state))) fail('PROJECT_DELETE_ACTIVE_TASKS');
    this.commands.claim(projectId, body);
    const displayName = body.action === 'rename' ? body.displayName : current?.displayName ?? `${opened.draft.templateId} 项目`;
    const metadata = this.commitProjectMetadata(projectId, displayName, body.commandId, body.action === 'delete' ? new Date().toISOString() : null);
    this.commands.complete(projectId, body, metadata.revision);
    return { ...result(), replayed: false };
  }

  readProjectMetadata(projectId) {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProjectMetadata', entityId: projectMetadataEntityId(projectId), scopeId: projectId });
    return record ? parseProjectMetadataV1(record.payload) : null;
  }

  commitProjectMetadata(projectId, displayName, commandId, deletedAt = undefined) {
    const current = this.readProjectMetadata(projectId);
    const nextDeletedAt = deletedAt === undefined ? current?.deletedAt : deletedAt;
    if (current?.displayName === displayName && current?.deletedAt === nextDeletedAt) return current;
    const core = { schemaVersion: 'project-metadata-1', metadataId: projectMetadataEntityId(projectId), parentRevision: current?.revision ?? null, projectId, displayName, createdAt: new Date().toISOString(), ...(nextDeletedAt !== undefined ? { deletedAt: nextDeletedAt } : {}) };
    const metadata = parseProjectMetadataV1({ ...core, revision: workspaceHash(core) });
    commitRoleProductionRecord(this.kernel, { commandId, entityType: 'ProjectMetadata', entityId: metadata.metadataId, scopeId: projectId, payload: metadata, now: metadata.createdAt });
    return metadata;
  }

  uploadIdentity(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'mediaType', 'negativePrompt', 'prompt', 'responsibilities', 'sourceBase64', 'sourceLabel', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    text(body.prompt, 1, 4000, 'IDENTITY_PROMPT_INVALID');
    text(body.negativePrompt, 0, 2000, 'IDENTITY_NEGATIVE_PROMPT_INVALID');
    text(body.sourceLabel, 1, 160, 'IDENTITY_SOURCE_LABEL_INVALID');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(body.mediaType)) fail('IDENTITY_MEDIA_TYPE_UNSUPPORTED');
    if (!Array.isArray(body.responsibilities) || body.responsibilities.length < 1 || body.responsibilities.length > 5 || new Set(body.responsibilities).size !== body.responsibilities.length || body.responsibilities.some((entry) => !['identity','material','pose','style','weapon'].includes(entry))) fail('IDENTITY_RESPONSIBILITIES_INVALID');
    const sourceBytes = decodeBase64(body.sourceBase64, 16 * 1024 * 1024);
    const opened = this.host.openProject(projectId);
    const existing = this.identityRepository.readSpec(projectId);
    const same = existing ? identityUploadMatches(parseIdentitySpec(existing.payload), body, sourceBytes) : false;
    if (opened.recordRevisionId !== body.expectedDraftHead) {
      if (same && opened.draft.planHead) return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, dependencyChange: null, realOrExternalProviderRequests: 0 };
      fail(existing ? 'COMMAND_ID_INPUT_MISMATCH' : 'STALE_INPUT_HEAD');
    }
    const normalizedPngBytes = normalizeImportedImage(this.projectRoot, sourceBytes, body.mediaType, 'rgba');
    const result = this.identity.importImageAtomic({ commandId: `${body.commandId}-identity`, draftId: projectId, prompt: body.prompt, negativePrompt: body.negativePrompt, sourceBytes, mediaType: body.mediaType, normalizedPngBytes, sourceLabel: body.sourceLabel, responsibilities: body.responsibilities, now: new Date().toISOString() });
    const existingPlanRecord = savedPlanRecord(this.kernel, projectId);
    const plan = this.commitSelectedImagePlan(projectId, body.commandId, this.initialOrCurrentImageExecution(existingPlanRecord, sessionHash), sessionHash);
    this.reprojectAfterIdentityChange(projectId, plan, result.dependencyChange);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, dependencyChange: result.dependencyChange, realOrExternalProviderRequests: 0 };
  }

  skipIdentity(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'negativePrompt', 'prompt', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); text(body.prompt, 0, 4000, 'IDENTITY_PROMPT_INVALID'); text(body.negativePrompt, 0, 2000, 'IDENTITY_NEGATIVE_PROMPT_INVALID');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const result = this.identity.skipAtomic({ commandId: `${body.commandId}-identity`, draftId: projectId, prompt: body.prompt, negativePrompt: body.negativePrompt, now: new Date().toISOString() });
    const existingPlanRecord = savedPlanRecord(this.kernel, projectId);
    const plan = this.commitSelectedImagePlan(projectId, body.commandId, this.initialOrCurrentImageExecution(existingPlanRecord, sessionHash), sessionHash);
    this.reprojectAfterIdentityChange(projectId, plan, result.dependencyChange);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, dependencyChange: result.dependencyChange, realOrExternalProviderRequests: 0 };
  }

  retryIdentity(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body); if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (!this.identityRepository.readSpec(projectId) || !this.identityRepository.readMaster(projectId)) fail('IDENTITY_RETRY_SOURCE_MISSING');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const existingPlanRecord = savedPlanRecord(this.kernel, projectId);
    const plan = this.commitPlan(projectId, body.commandId, this.initialOrCurrentImageExecution(existingPlanRecord, sessionHash), sessionHash);
    this.commands.complete(projectId, body, plan.planRevision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, planRevision: plan.planRevision });
  }

  reprojectAfterIdentityChange(projectId, plan, dependencyChange) {
    if (!dependencyChange || !plan) return null;
    const profile = this.profiles.get(plan.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    return this.summary.project({ profile, plan, now: new Date().toISOString() });
  }

  commitSelectedImagePlan(projectId, commandId, imageExecution, sessionHash) {
    const opened = this.host.openProject(projectId);
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const selection = this.ensureFrameSelection(projectId, profile, commandId);
    // Identity and mode remain saveable with no selected images, including unavailable
    // template presets. Do not compile a zero-image plan or revive old images.
    if (selection.entries.length === 0 && !(selection.selectedWeaponReferenceRevisions?.length)) return null;
    return this.commitPlan(projectId, commandId, imageExecution, sessionHash);
  }

  setMode(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'mode', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['automatic', 'step'].includes(body.mode)) fail('PROJECT_MODE_INVALID');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const execution = currentProjectExecution(this.kernel, opened);
    const result = this.host.setMode({ commandId: `${body.commandId}-mode`, projectId, mode: body.mode, now: new Date().toISOString() });
    const plan = this.commitSelectedImagePlan(projectId, body.commandId, execution, sessionHash);
    return { ...commandResult(body.commandId, this.project(projectId).project, { planRevision: plan?.planRevision ?? null }), replayed: result.replayed };
  }

  controlProject(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const action = body.type === 'pause-project' ? 'pause' : body.type === 'resume-project' ? 'resume' : 'cancel';
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { action }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const plan = opened.draft.planHead ? currentPlan(this.kernel, opened) : null;
    const runs = this.taskRuns.list().map((entry) => entry.taskRun).filter((run) => plan && run.scope.kind === 'production' && run.scope.production.projectId === projectId && run.scope.production.planBasisRevision === plan.planBasisRevision);
    for (const current of runs) {
      let run = current;
      if (action === 'pause' && !['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state) && run.control === 'active') { if (run.state === 'planned') run = this.taskRuns.queue(run.taskRunId); this.taskRuns.requestPause(run.taskRunId); }
      if (action === 'resume' && run.control !== 'active') this.taskRuns.resume(run.taskRunId);
      if (action === 'cancel' && !['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state)) this.taskRuns.requestCancel(run.taskRunId);
    }
    const result = this.host.controlProject({ commandId: `${body.commandId}-project`, projectId, action, now: new Date().toISOString() });
    this.commands.complete(projectId, body, result.recordRevisionId);
    return commandResult(body.commandId, this.project(projectId).project, { action });
  }

  reopenProject(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { action: 'reopen' }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const result = this.host.reopenProject({ commandId: `${body.commandId}-project`, projectId, now: new Date().toISOString() });
    this.commands.complete(projectId, body, result.recordRevisionId);
    return commandResult(body.commandId, this.project(projectId).project, { action: 'reopen' });
  }

  recoverProfileBinding(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type, planRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (!replay && opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.binding.status === 'current' && !(replay?.status === 'claimed' && opened.draft.planHead === null)) fail('PROJECT_PROFILE_BINDING_CURRENT');
    const previousPlan = opened.draft.planHead ? currentPlan(this.kernel, opened) : null;
    const imageExecution = this.initialOrCurrentImageExecution(previousPlan ? { payload: previousPlan } : savedPlanRecord(this.kernel, projectId), sessionHash);
    const claim = replay ?? this.commands.claim(projectId, body).record;
    if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type, planRevision: claim.resultRef }), replayed: true };
    if (opened.binding.status === 'stale') {
      if (previousPlan) {
        const runs = this.taskRuns.list().map((entry) => entry.taskRun).filter((run) => run.scope.kind === 'production' && run.scope.production.projectId === projectId && run.scope.production.planBasisRevision === previousPlan.planBasisRevision);
        for (const run of runs) if (!['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state)) this.taskRuns.requestCancel(run.taskRunId);
      }
      this.host.recoverProfileBinding({ commandId: `${body.commandId}-profile`, projectId, now: new Date().toISOString() });
    }
    const recovered = this.host.openProject(projectId);
    const plan = recovered.draft.identityMasterHead ? this.commitPlan(projectId, body.commandId, imageExecution, sessionHash) : null;
    const resultRef = plan?.planRevision ?? recovered.recordRevisionId;
    this.commands.complete(projectId, body, resultRef);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, planRevision: plan?.planRevision ?? null });
  }

  recompilePlan(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { planRevision: replay.resultRef, operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (!replay) this.commands.claim(projectId, body);
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash);
    this.commands.complete(projectId, body, plan.planRevision);
    return commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision, operation: body.type });
  }

  setFrameSelection(projectId, body, sessionHash) {
    exactBody(body, ['captureRevision', 'commandId', 'expectedDraftHead', 'framePresetId', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.framePresetId, 'FRAME_PRESET_ID_INVALID');
    if (!/^sha256-[a-f0-9]{64}$/u.test(body.captureRevision)) fail('FRAME_CAPTURE_REVISION_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { framePresetId: body.framePresetId }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    if (!profile.framePresets.some((entry) => entry.framePresetId === body.framePresetId)) fail('FRAME_PRESET_NOT_PROFILED');
    const { binding } = this.resolveFrameSource(profile);
    const allowed = binding.entries.some((entry) => entry.framePresetId === body.framePresetId && entry.selectedCaptureRevision === body.captureRevision);
    if (!allowed) fail('FRAME_CAPTURE_NOT_BOUND');
    const current = this.ensureFrameSelection(projectId, profile, body.commandId);
    const entries = current.entries.map((entry) => entry.framePresetId === body.framePresetId ? { ...entry, source: 'project-override', captureRevision: body.captureRevision } : entry);
    const core = projectFrameSelectionV2Core({ current, projectId, profile, entries, referenceMode: 'manual', selectionOrigin: 'user', recommendationRevision: frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements) });
    const selection = parseProjectFrameSelectionRevisionV1({ ...core, revision: workspaceHash(core) });
    const claim = replay ?? this.commands.claim(projectId, body).record; if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { framePresetId: body.framePresetId }), replayed: true };
    this.commitFrameSelection(projectId, `${body.commandId}-frame-selection-override`, selection);
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash);
    this.commands.complete(projectId, body, selection.revision);
    return commandResult(body.commandId, this.project(projectId).project, { framePresetId: body.framePresetId, frameSelectionRevision: selection.revision, planRevision: plan.planRevision });
  }

  saveGenerationReferences(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'sourceCaptureRevision', 'bundle', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, {}), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const selection = this.ensureFrameSelection(projectId, profile, body.commandId);
    if (!selection.entries.some((entry) => entry.captureRevision === body.sourceCaptureRevision)) fail('GENERATION_REFERENCE_FRAME_NOT_SELECTED');
    const capture = readFrameCaptureRevision(this.kernel, { projectId, templateId: profile.templateId, revision: body.sourceCaptureRevision });
    const prepared = prepareGenerationFrameReferences({ kernel: this.kernel, profile, projectId, capture, bundle: body.bundle });
    const claim = this.commands.claim(projectId, body).record;
    if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, {}), replayed: true };
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    commitRoleProductionRecords(this.kernel, { commandId: `${body.commandId}-references`, scopeId: projectId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null,
      records: [{ entityType: 'GenerationFrameReferences', entityId: prepared.value.bundleId, payload: prepared.value },
        ...(opened.draft.planHead ? [{ entityType: 'ProductionDraft', entityId: projectId, payload: parseProductionDraft({ ...opened.draft, planHead: null, currentStage: opened.draft.identityMasterHead ? 'identity-resolved' : 'created', status: 'active', workspaceRevision: snapshot.current.workspaceRootSha256 }) }] : [])], artifacts: prepared.artifacts });
    this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash);
    this.commands.complete(projectId, body, prepared.value.revision);
    return commandResult(body.commandId, this.project(projectId).project, { referenceRevision: prepared.value.revision });
  }

  selectSeparatedWeaponReference(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'sourceCaptureRevision', 'objectId', 'type']);
    const opened = this.host.openProject(projectId), profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const capture = readFrameCaptureRevision(this.kernel, { projectId, templateId: profile.templateId, revision: body.sourceCaptureRevision });
    const bundle = readGenerationFrameReferences(this.kernel, projectId, capture);
    const reference = bundle?.weapons.find((entry) => entry.objectId === body.objectId);
    if (!reference?.artifact || reference.missingComponentIds.length || bundle.profileRevision !== profile.profileRevision) fail('GENERATION_REFERENCE_WEAPON_UNAVAILABLE');
    const plan = currentPlan(this.kernel, opened);
    const requirementIds = (plan.requirementInputs ?? []).filter((entry) => reference.componentIds.includes(entry.requirement.componentId)).map((entry) => entry.requirement.requirementId);
    return this.addWeaponImageReference(projectId, { type: 'add-weapon-image-reference', commandId: body.commandId, expectedDraftHead: body.expectedDraftHead, weaponId: reference.weaponId, requirementIds,
      sourceBase64: Buffer.from(this.kernel.readPinnedArtifact(reference.artifact)).toString('base64'), mediaType: 'image/png', sourceLabel: `${reference.name} · ${capture.captureSpec.animationName} ${(capture.captureSpec.timeMicros / 1000000).toFixed(3)}s 独立分层参考` }, sessionHash);
  }

  setFramePlan(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'selectedFramePresetIds', 'type', ...(body.selectedWeaponReferenceRevisions !== undefined ? ['selectedWeaponReferenceRevisions'] : [])]);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    stringArray(body.selectedFramePresetIds, 0, 200, 'FRAME_PLAN_SELECTION_INVALID');
    if (new Set(body.selectedFramePresetIds).size !== body.selectedFramePresetIds.length) fail('FRAME_PLAN_SELECTION_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { frameSelectionRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const current = this.ensureFrameSelection(projectId, profile, body.commandId);
    const selected = new Set(body.selectedFramePresetIds);
    const { binding } = this.resolveFrameSource(profile);
    const frameCatalog = currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision);
    const projectFrames = projectFramePresets(frameCatalog);
    const allFramePresets = [...profile.framePresets, ...projectFrames];
    const boundFrameIds = new Set(binding.entries.map((entry) => entry.framePresetId));
    const overrideFrameIds = new Set([...(frameCatalog?.candidates ?? []).filter((entry) => entry.captureRevision).map((entry) => entry.candidateId), ...current.entries.filter((entry) => entry.source === 'project-override').map((entry) => entry.framePresetId)]);
    const availableFrameIds = new Set([...boundFrameIds, ...overrideFrameIds]);
    const productionFrameIds = new Set(allFramePresets.filter((preset) => availableFrameIds.has(preset.framePresetId) && (preset.strategy === 'verified-manual-project-frame' || preset.targetComponentIds.some((componentId) => profile.deliveryComponents.some((component) => component.componentId === componentId && component.requirement !== 'diagnostic-only')))).map((entry) => entry.framePresetId));
    if ([...selected].some((framePresetId) => !productionFrameIds.has(framePresetId))) fail('FRAME_PRESET_NOT_PROFILED');
    const selectedWeaponReferenceRevisions = [...(body.selectedWeaponReferenceRevisions
      ?? (current.schemaVersion === 'project-frame-selection-revision-2'
        ? current.selectedWeaponReferenceRevisions
        : (savedPlanRecord(this.kernel, projectId)?.payload.weaponImageInputs ?? []).map((entry) => entry.revision)))];
    if (selectedWeaponReferenceRevisions.length > 200 || new Set(selectedWeaponReferenceRevisions).size !== selectedWeaponReferenceRevisions.length || selectedWeaponReferenceRevisions.some((id) => typeof id !== 'string')) fail('PLAN_WEAPON_SELECTION_INVALID');
    selectedWeaponReferenceRevisions.sort((left, right) => left.localeCompare(right, 'en'));
    const availableWeaponReferences = savedWeaponImageReferences(this.kernel, projectId, profile.profileRevision);
    const weaponImageInputs = selectedWeaponReferenceRevisions.map((revision) => availableWeaponReferences.find((entry) => entry.revision === revision));
    if (weaponImageInputs.some((entry) => !entry)) fail('PLAN_WEAPON_REFERENCE_NOT_FOUND');
    const currentByPreset = new Map(current.entries.map((entry) => [entry.framePresetId, entry]));
    const bindingByPreset = new Map(binding.entries.map((entry) => [entry.framePresetId, entry]));
    const entries = body.selectedFramePresetIds.map((framePresetId) => {
      const currentEntry = currentByPreset.get(framePresetId);
      if (currentEntry) return currentEntry;
      const projectFrame = frameCatalog?.candidates.find((entry) => entry.candidateId === framePresetId && entry.captureRevision);
      if (projectFrame) return { framePresetId, source: 'project-override', captureRevision: projectFrame.captureRevision };
      const bound = bindingByPreset.get(framePresetId);
      if (!bound) fail('FRAME_CAPTURE_NOT_BOUND');
      return { framePresetId, source: 'template', captureRevision: bound.selectedCaptureRevision };
    }).sort((left, right) => left.framePresetId.localeCompare(right.framePresetId, 'en'));
    const core = projectFrameSelectionV2Core({ current, projectId, profile, entries, referenceMode: current.schemaVersion === 'project-frame-selection-revision-2' ? current.referenceMode : current.entries.some((entry) => entry.source === 'project-override') ? 'manual' : 'system', selectionOrigin: 'user', recommendationRevision: frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements), selectedWeaponReferenceRevisions });
    const selection = parseProjectFrameSelectionRevisionV1({ ...core, revision: workspaceHash(core) });
    const claim = replay ?? this.commands.claim(projectId, body).record;
    if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { frameSelectionRevision: claim.resultRef }), replayed: true };
    this.commitFrameSelection(projectId, `${body.commandId}-frame-plan`, selection);
    if (selection.entries.length === 0 && selection.selectedWeaponReferenceRevisions.length === 0) {
      this.commands.complete(projectId, body, selection.revision);
      return commandResult(body.commandId, this.project(projectId).project, { frameSelectionRevision: selection.revision, planRevision: null });
    }
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash, null, undefined, undefined, weaponImageInputs);
    this.commands.complete(projectId, body, selection.revision);
    return commandResult(body.commandId, this.project(projectId).project, { frameSelectionRevision: selection.revision, planRevision: plan.planRevision });
  }

  saveManualFrame(projectId, body, sessionHash) {
    exactBody(body, ['animationName', 'colorBase64', 'commandId', 'expectedDraftHead', 'framePresetId', 'timeMicros', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.framePresetId, 'FRAME_PRESET_ID_INVALID');
    text(body.animationName, 1, 200, 'FRAME_ANIMATION_INVALID');
    if (!Number.isSafeInteger(body.timeMicros) || body.timeMicros < 0 || body.timeMicros > 3_600_000_000) fail('FRAME_TIME_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { captureRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const preset = profile.framePresets.find((entry) => entry.framePresetId === body.framePresetId);
    if (!preset || !preset.targetComponentIds.some((componentId) => profile.deliveryComponents.some((component) => component.componentId === componentId && component.requirement !== 'diagnostic-only'))) fail('FRAME_PRESET_NOT_PROFILED');
    const colorBytes = decodeBase64(body.colorBase64, 8 * 1024 * 1024);
    const decoded = decodeStrictRgbaPng(colorBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    const { captureSpecHash: _templateCaptureSpecHash, ...baseCaptureSpec } = this.resolveFrameCaptureSpec(profile);
    const captureSpec = withCaptureSpecHash({
      ...baseCaptureSpec,
      animationName: body.animationName,
      timeMicros: body.timeMicros,
      loop: false,
      canvas: { width: decoded.width, height: decoded.height, padding: 0 },
      visibilityMode: 'full-frame',
      hiddenSlotIndices: [],
      isolationTarget: null,
      requiredArtifacts: ['color'],
      captureAlgorithmVersion: 'role-production-manual-player-1',
    });
    const pointer = { artifactRef: `cas:${hashBytes(colorBytes)}`, sha256: hashBytes(colorBytes), mediaType: 'image/png', byteLength: colorBytes.byteLength };
    let alphaPixels = 0; let edgePixels = 0;
    for (let y = 0; y < decoded.height; y += 1) for (let x = 0; x < decoded.width; x += 1) {
      if (!decoded.rgba[(y * decoded.width + x) * 4 + 3]) continue;
      alphaPixels += 1;
      if (x < 2 || y < 2 || x >= decoded.width - 2 || y >= decoded.height - 2) edgePixels += 1;
    }
    if (alphaPixels < 1) fail('FRAME_CAPTURE_EMPTY');
    const now = new Date().toISOString();
    const captureCore = {
      schemaVersion: 'frame-capture-revision-2',
      captureRevisionId: frameCaptureRevisionEntityId('production', projectId, captureSpec.captureSpecHash),
      ownerKind: 'production',
      scopeId: projectId,
      captureSpec,
      taskRunScopeKey: workspaceHash({ schemaVersion: 'project-manual-frame-scope-1', projectId, framePresetId: body.framePresetId, captureSpecHash: captureSpec.captureSpecHash }),
      validationPass: 'screening',
      attemptId: randomUUID(),
      artifacts: { color: pointer, alpha: pointer, slotId: null, targetAlpha: null },
      pixelEvidence: { rgbaSha256: decoded.rgbaHash, alphaPixels, edgePixels },
      completedAt: now,
    };
    const captureRevision = parseProjectFrameCaptureRevisionV2({ ...captureCore, revision: workspaceHash(captureCore) });
    const claim = replay ?? this.commands.claim(projectId, body).record;
    if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { captureRevision: claim.resultRef }), replayed: true };
    const current = this.ensureFrameSelection(projectId, profile, `${body.commandId}-selection-base`);
    const entries = [...current.entries.filter((entry) => entry.framePresetId !== body.framePresetId), { framePresetId: body.framePresetId, source: 'project-override', captureRevision: captureRevision.revision }]
      .sort((left, right) => left.framePresetId.localeCompare(right.framePresetId, 'en'));
    const selectionCore = projectFrameSelectionV2Core({ current, projectId, profile, entries, referenceMode: 'manual', selectionOrigin: 'user', recommendationRevision: frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements) });
    const frameSelection = parseProjectFrameSelectionRevisionV1({ ...selectionCore, revision: workspaceHash(selectionCore) });
    this.commitFrameSelection(projectId, `${body.commandId}-selection`, frameSelection, { revision: captureRevision, bytes: colorBytes });
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash);
    this.commands.complete(projectId, body, captureRevision.revision);
    return commandResult(body.commandId, this.project(projectId).project, { captureRevision: captureRevision.revision, frameSelectionRevision: frameSelection.revision, planRevision: plan.planRevision });
  }

  saveVerifiedManualFrame(projectId, body, sessionHash) {
    const hasPendingSelection = body.expectedSelectionRevision !== undefined || body.pendingSelectedFramePresetIds !== undefined || body.pendingSelectedWeaponReferenceRevisions !== undefined;
    exactBody(body, ['alphaBase64', 'animationName', 'colorBase64', 'commandId', 'expectedDraftHead', 'framePresetId', 'layers', 'mode', 'requestedComponentIds', 'slotIdBase64', 'timeMicros', 'type', ...(body.canvasPadding !== undefined ? ['canvasPadding'] : []), ...(hasPendingSelection ? ['expectedSelectionRevision', 'pendingSelectedFramePresetIds', 'pendingSelectedWeaponReferenceRevisions'] : [])]);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.framePresetId, 'FRAME_PRESET_ID_INVALID');
    text(body.animationName, 1, 200, 'FRAME_ANIMATION_INVALID');
    stringArray(body.requestedComponentIds, 0, 200, 'FRAME_VISIBILITY_COMPONENTS_INVALID');
    if (hasPendingSelection) {
      if (typeof body.expectedSelectionRevision !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(body.expectedSelectionRevision)) fail('FRAME_SELECTION_DRAFT_INVALID');
      stringArray(body.pendingSelectedFramePresetIds, 0, 200, 'FRAME_SELECTION_DRAFT_INVALID');
      stringArray(body.pendingSelectedWeaponReferenceRevisions, 0, 200, 'FRAME_SELECTION_DRAFT_INVALID');
      if (new Set(body.pendingSelectedFramePresetIds).size !== body.pendingSelectedFramePresetIds.length || new Set(body.pendingSelectedWeaponReferenceRevisions).size !== body.pendingSelectedWeaponReferenceRevisions.length) fail('FRAME_SELECTION_DRAFT_INVALID');
    }
    if (!['append','replace'].includes(body.mode) || !Number.isSafeInteger(body.timeMicros) || body.timeMicros < 0 || body.timeMicros > 3_600_000_000 || body.canvasPadding !== undefined && (!Number.isSafeInteger(body.canvasPadding) || body.canvasPadding < 0) || !Array.isArray(body.layers) || !body.layers.length) fail('FRAME_VISIBILITY_INPUT_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { captureRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const current = this.ensureFrameSelection(projectId, profile, `${body.commandId}-selection-base`);
    if (hasPendingSelection && current.revision !== body.expectedSelectionRevision) fail('FRAME_SELECTION_CONFLICT');
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const currentFrameCatalog = currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision);
    const automatic = body.type === 'save-automatic-frame';
    if (automatic && body.mode !== 'append') fail('AUTOMATIC_FRAME_MODE_INVALID');
    const coverageProfile = profileWithCoverageTargets(profile, this.frameCoverageByTemplate.get(profile.templateId), currentFrameCatalog);
    const preset = body.mode === 'replace' ? [...coverageProfile.framePresets, ...projectFramePresets(currentFrameCatalog)].find((entry) => entry.framePresetId === body.framePresetId) : null;
    const allowedComponents = new Set(profile.deliveryComponents.filter((entry) => entry.requirement !== 'diagnostic-only').map((entry) => entry.componentId));
    if (body.requestedComponentIds.some((componentId) => !allowedComponents.has(componentId)) || body.mode === 'replace' && !preset) fail('FRAME_PRESET_NOT_PROFILED');
    const colorBytes = decodeBase64(body.colorBase64, 8 * 1024 * 1024); const alphaBytes = decodeBase64(body.alphaBase64, 8 * 1024 * 1024); const slotIdBytes = decodeBase64(body.slotIdBase64, 8 * 1024 * 1024);
    const color = decodeStrictRgbaPng(colorBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    const alpha = decodeStrictRgbaPng(alphaBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    const slotId = decodeStrictRgbaPng(slotIdBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
    if (color.width !== alpha.width || color.height !== alpha.height || color.width !== slotId.width || color.height !== slotId.height) fail('FRAME_CAPTURE_DIMENSIONS_MISMATCH');
    if (body.canvasPadding !== undefined && body.canvasPadding * 2 >= Math.min(color.width, color.height)) fail('FRAME_VISIBILITY_INPUT_INVALID');
    let alphaPixels = 0; let edgePixels = 0;
    for (let y = 0; y < color.height; y += 1) for (let x = 0; x < color.width; x += 1) {
      const offset = (y * color.width + x) * 4;
      if (color.rgba[offset + 3] !== alpha.rgba[offset + 3]) fail('FRAME_CAPTURE_ALPHA_MISMATCH');
      if (!color.rgba[offset + 3]) continue;
      alphaPixels += 1; if (x < 2 || y < 2 || x >= color.width - 2 || y >= color.height - 2) edgePixels += 1;
    }
    if (!alphaPixels) fail('FRAME_CAPTURE_EMPTY');
    if (automatic && !satisfiesStructuralReference(profile.templateId, { animation: body.animationName, timeMicros: body.timeMicros, colorSha256: hashBytes(colorBytes) })) fail('AUTOMATIC_FRAME_STRUCTURE_UNCALIBRATED');
    const { captureSpecHash: _captureSpecHash, ...baseCaptureSpec } = this.resolveFrameCaptureSpec(profile);
    const captureSpec = withCaptureSpecHash({ ...baseCaptureSpec, animationName: body.animationName, timeMicros: body.timeMicros, loop: false, canvas: { width: color.width, height: color.height, padding: automatic ? automaticFrameCanvas(profile.templateId).padding : body.canvasPadding ?? 30 }, visibilityMode: 'full-frame', hiddenSlotIndices: [], isolationTarget: null, requiredArtifacts: ['alpha', 'color', 'slot-id'], captureAlgorithmVersion: automatic ? 'role-production-automatic-player-1' : 'role-production-manual-player-2' });
    const pointer = (bytes) => ({ artifactRef: `cas:${hashBytes(bytes)}`, sha256: hashBytes(bytes), mediaType: 'image/png', byteLength: bytes.byteLength });
    const now = new Date().toISOString();
    const effectiveFramePresetId = `${automatic ? 'automatic' : 'manual'}-${workspaceHash([projectId, body.animationName, body.timeMicros, hashBytes(colorBytes), [...body.requestedComponentIds].sort()]).slice(7, 47)}`;
    const captureCore = { schemaVersion: 'frame-capture-revision-2', captureRevisionId: frameCaptureRevisionEntityId('production', projectId, captureSpec.captureSpecHash), ownerKind: 'production', scopeId: projectId, captureSpec, taskRunScopeKey: workspaceHash({ schemaVersion: 'project-verified-manual-frame-scope-1', projectId, framePresetId: effectiveFramePresetId, captureSpecHash: captureSpec.captureSpecHash }), validationPass: 'screening', attemptId: randomUUID(), artifacts: { color: pointer(colorBytes), alpha: pointer(alphaBytes), slotId: pointer(slotIdBytes), targetAlpha: null }, pixelEvidence: { rgbaSha256: color.rgbaHash, alphaPixels, edgePixels }, completedAt: now };
    const captureRevision = parseProjectFrameCaptureRevisionV2({ ...captureCore, revision: workspaceHash(captureCore) });
    const requestedComponentIds = [...body.requestedComponentIds].sort((a, b) => a.localeCompare(b, 'en'));
    const layerInputs = body.layers.map((entry, drawIndex) => {
      exactBody(entry, ['activeAttachmentRef','alphaPixels','blendMode','contributionAlphaSum','drawIndex','edgePixels','reasonCode','slotIndex','sourceAlphaSum','status','visibleRatio']);
      if (!Number.isSafeInteger(entry.slotIndex) || entry.slotIndex < 0
        || entry.activeAttachmentRef !== null && (typeof entry.activeAttachmentRef !== 'string' || !entry.activeAttachmentRef)
        || !['normal','add','multiply','screen','unsupported'].includes(entry.blendMode) || !['measured','unknown','invalid'].includes(entry.status)
        || !Number.isSafeInteger(entry.alphaPixels) || entry.alphaPixels < 0 || !Number.isSafeInteger(entry.edgePixels) || entry.edgePixels < 0 || entry.edgePixels > entry.alphaPixels
        || !Number.isFinite(entry.sourceAlphaSum) || entry.sourceAlphaSum < entry.alphaPixels / 255 - 1e-9 || entry.sourceAlphaSum > entry.alphaPixels + 1e-9
        || entry.visibleRatio !== null && (!Number.isFinite(entry.visibleRatio) || entry.visibleRatio < 0 || entry.visibleRatio > 1)) fail('FRAME_VISIBILITY_CONTRIBUTION_INVALID');
      if (entry.drawIndex !== drawIndex) fail('FRAME_VISIBILITY_LAYER_ORDER_INVALID');
      if (entry.activeAttachmentRef !== null && Number(entry.activeAttachmentRef.split('/')[1]) !== entry.slotIndex) fail('FRAME_VISIBILITY_ATTACHMENT_SLOT_MISMATCH');
      if (entry.status === 'measured' && (!(entry.contributionAlphaSum >= 0 && entry.contributionAlphaSum <= entry.sourceAlphaSum) || entry.visibleRatio === null || entry.sourceAlphaSum === 0 || Math.abs(entry.visibleRatio - entry.contributionAlphaSum / entry.sourceAlphaSum) > 1e-9)) fail('FRAME_VISIBILITY_CONTRIBUTION_INVALID');
      return entry;
    });
    const labeledSlots = new Set();
    for (let offset = 0; offset < slotId.rgba.length; offset += 4) {
      if (!slotId.rgba[offset + 3]) continue;
      const encoded = slotId.rgba[offset] | (slotId.rgba[offset + 1] << 8) | (slotId.rgba[offset + 2] << 16);
      if (encoded > 0) labeledSlots.add(encoded - 1);
    }
    if (new Set(layerInputs.map((entry) => entry.slotIndex)).size !== layerInputs.length) fail('FRAME_VISIBILITY_LAYER_ORDER_INVALID');
    if ([...labeledSlots].some((slotIndex) => !layerInputs.some((entry) => entry.slotIndex === slotIndex))) fail('FRAME_CAPTURE_SLOT_ID_UNMAPPED');
    const coveredComponentIds = requestedComponentIds.filter((componentId) => {
      const component = profile.deliveryComponents.find((entry) => entry.componentId === componentId);
      return layerInputs.some((layer) => layer.status === 'measured' && layer.blendMode === 'normal' && typeof layer.visibleRatio === 'number' && layer.visibleRatio >= 0.8 && layer.sourceAlphaSum > 0 && layer.alphaPixels > 0 && layer.edgePixels === 0 && component.useIds.includes(layer.activeAttachmentRef));
    });
    const evidenceCore = { schemaVersion: 'project-frame-visibility-evidence-1', evidenceId: frameVisibilityEvidenceId(projectId, captureRevision.revision), projectId, profileRevision: profile.profileRevision, framePresetId: effectiveFramePresetId, captureRevision: captureRevision.revision, captureSpecHash: captureSpec.captureSpecHash, algorithmVersion: VISIBILITY_CONTRIBUTION_ALGORITHM, layers: layerInputs, requestedComponentIds, coveredComponentIds, createdAt: now };
    const visibilityEvidence = parseProjectFrameVisibilityEvidence({ ...evidenceCore, revision: workspaceHash(evidenceCore) });
    if (automatic && coveredComponentIds.length !== requestedComponentIds.length) fail('MANUAL_FRAME_COVERAGE_INCOMPLETE');
    const claim = replay ?? this.commands.claim(projectId, body).record;
    if (claim.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { captureRevision: claim.resultRef }), replayed: true };
    const pendingFramePresetIds = hasPendingSelection ? body.pendingSelectedFramePresetIds : current.entries.map((entry) => entry.framePresetId);
    const { binding } = this.resolveFrameSource(profile);
    const bindingByPreset = new Map(binding.entries.map((entry) => [entry.framePresetId, entry]));
    const currentByPreset = new Map(current.entries.map((entry) => [entry.framePresetId, entry]));
    const projectByPreset = new Map((currentFrameCatalog?.candidates ?? []).filter((entry) => entry.captureRevision).map((entry) => [entry.candidateId, entry]));
    const availableFrameIds = new Set([...bindingByPreset.keys(), ...projectByPreset.keys()]);
    if (pendingFramePresetIds.some((id) => !availableFrameIds.has(id))) fail('FRAME_PRESET_NOT_PROFILED');
    const pendingEntries = pendingFramePresetIds.map((framePresetId) => {
      const selected = currentByPreset.get(framePresetId); if (selected) return selected;
      const projectFrame = projectByPreset.get(framePresetId); if (projectFrame) return { framePresetId, source: 'project-override', captureRevision: projectFrame.captureRevision };
      return { framePresetId, source: 'template', captureRevision: bindingByPreset.get(framePresetId).selectedCaptureRevision };
    });
    const activePlanWeapons = opened.draft.planHead ? (currentPlan(this.kernel, opened).weaponImageInputs ?? []).map((entry) => entry.revision) : [];
    const pendingWeaponRevisions = hasPendingSelection
      ? [...body.pendingSelectedWeaponReferenceRevisions]
      : current.schemaVersion === 'project-frame-selection-revision-2' && current.selectedWeaponReferenceRevisions.length
        ? [...current.selectedWeaponReferenceRevisions]
        : activePlanWeapons;
    const availableWeaponReferences = savedWeaponImageReferences(this.kernel, projectId, profile.profileRevision);
    const weaponImageInputs = pendingWeaponRevisions.map((revision) => availableWeaponReferences.find((entry) => entry.revision === revision));
    if (weaponImageInputs.some((entry) => !entry)) fail('PLAN_WEAPON_REFERENCE_NOT_FOUND');
    const entries = [...pendingEntries.filter((entry) => entry.framePresetId !== effectiveFramePresetId && !(body.mode === 'replace' && entry.framePresetId === body.framePresetId)), { framePresetId: effectiveFramePresetId, source: 'project-override', captureRevision: captureRevision.revision }].sort((left, right) => left.framePresetId.localeCompare(right.framePresetId, 'en'));
    const selectionCore = projectFrameSelectionV2Core({ current, projectId, profile, entries, referenceMode: automatic ? 'system' : 'manual', selectionOrigin: 'user', recommendationRevision: frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements), selectedWeaponReferenceRevisions: pendingWeaponRevisions });
    const frameSelection = parseProjectFrameSelectionRevisionV1({ ...selectionCore, revision: workspaceHash(selectionCore) });
    const currentCatalog = currentFrameCatalog;
    const coverageTemplate = this.frameCoverageByTemplate.get(profile.templateId);
    const measurements = coverageTemplate.requirements.filter((entry) => requestedComponentIds.includes(entry.requirement.componentId)).flatMap((entry) => {
      if (!frameRequirementAppliesAt({ ...entry.requirement, calibratedFrames: entry.calibratedFrames }, { animation: body.animationName, timeMicros: body.timeMicros, colorSha256: hashBytes(colorBytes) })) return [];
      const match = layerInputs.filter((layer) => entry.requirement.attachmentUseRefs.includes(layer.activeAttachmentRef)).sort((a, b) => (b.visibleRatio ?? -1) - (a.visibleRatio ?? -1))[0];
      return match ? [{ requirementId: entry.requirement.requirementId, viewKey: entry.requirement.viewKey, stateKey: entry.requirement.stateKey, activeAttachmentUseRefs: match.activeAttachmentRef ? [match.activeAttachmentRef] : [], status: match.status, visibleRatio: match.visibleRatio, sourceAlphaSum: match.sourceAlphaSum, contributionAlphaSum: match.contributionAlphaSum, edgePixels: match.edgePixels, canvasClipped: Boolean(match.edgePixels), blendMode: match.blendMode }] : [];
    });
    const catalogCandidate = { candidateId: effectiveFramePresetId, origin: automatic ? 'system' : 'manual-project', animation: body.animationName, timeMicros: body.timeMicros, captureRevision: captureRevision.revision, equivalenceKey: hashBytes(colorBytes), renderable: true, sourceStatus: 'observable', deformationScore: null, requestedComponentIds, coveredComponentIds, measurements };
    const catalog = createProjectFrameCatalog({ projectId, profileRevision: profile.profileRevision, previous: currentCatalog, candidate: catalogCandidate, replaceCandidateId: effectiveFramePresetId });
    this.commitFrameSelection(projectId, `${body.commandId}-selection`, frameSelection, { revision: captureRevision, artifacts: [{ bytes: colorBytes, mediaType: 'image/png' }, { bytes: alphaBytes, mediaType: 'image/png' }, { bytes: slotIdBytes, mediaType: 'image/png' }] }, [{ entityType: 'ProjectFrameVisibilityEvidence', entityId: visibilityEvidence.evidenceId, payload: visibilityEvidence }, { entityType: 'ProjectFrameCatalog', entityId: projectFrameCatalogEntityId(projectId), payload: catalog }]);
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash, null, undefined, undefined, weaponImageInputs);
    this.commands.complete(projectId, body, captureRevision.revision);
    return commandResult(body.commandId, this.project(projectId).project, { framePresetId: effectiveFramePresetId, captureRevision: captureRevision.revision, visibilityEvidenceRevision: visibilityEvidence.revision, frameSelectionRevision: frameSelection.revision, planRevision: plan.planRevision });
  }

  completeAutomaticFrameSearch(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'requirementsRevision', 'samples', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { searchRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const previous = currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision);
    if (body.requirementsRevision !== frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements)) fail('AUTOMATIC_FRAME_REQUIREMENTS_STALE');
    const core = { schemaVersion: 'project-frame-catalog-1', projectId, profileRevision: profile.profileRevision, parentRevision: previous?.revision ?? null, visibilityVersion: RENDERED_VISIBILITY_VERSION, candidates: measuredProjectFrameCandidates(previous), automaticSearch: { algorithmVersion: 'adaptive-frame-sampling-1', finiteSampling: true, requirementsRevision: body.requirementsRevision, samples: body.samples } };
    const catalog = parseProjectFrameCatalog({ ...core, revision: workspaceHash(core) });
    const templateCoverage = this.frameCoverageByTemplate.get(profile.templateId);
    const ids = new Set(templateCoverage.requirements.map((entry) => entry.requirement.requirementId));
    if (catalog.automaticSearch.samples.some((sample) => sample.coveredRequirementIds.some((id) => !ids.has(id)))) fail('AUTOMATIC_FRAME_REQUIREMENT_INVALID');
    this.commands.claim(projectId, body);
    const current = this.ensureFrameSelection(projectId, profile, `${body.commandId}-selection-base`);
    const available = new Set([...this.resolveFrameSource(profile).binding.entries.map((entry) => entry.framePresetId), ...catalog.candidates.filter((entry) => entry.captureRevision).map((entry) => entry.candidateId)]);
    const recommendation = selectedFrameCoverage(templateCoverage, catalog, available, true).plan;
    const entries = recommendation.selectedCandidateIds.map((id) => {
      const candidate = catalog.candidates.find((entry) => entry.candidateId === id);
      return candidate ? { framePresetId: id, source: 'project-override', captureRevision: candidate.captureRevision } : { framePresetId: id, source: 'template', captureRevision: this.resolveFrameSource(profile).binding.entries.find((entry) => entry.framePresetId === id).selectedCaptureRevision };
    });
    const selectionCore = projectFrameSelectionV2Core({ current, projectId, profile, entries: entries.sort((a, b) => a.framePresetId.localeCompare(b.framePresetId, 'en')), referenceMode: 'system', selectionOrigin: 'user', recommendationRevision: body.requirementsRevision });
    this.commitFrameSelection(projectId, `${body.commandId}-selection`, parseProjectFrameSelectionRevisionV1({ ...selectionCore, revision: workspaceHash(selectionCore) }), null, [{ entityType: 'ProjectFrameCatalog', entityId: projectFrameCatalogEntityId(projectId), payload: catalog }]);
    const plan = this.commitPlan(projectId, body.commandId, currentProjectExecution(this.kernel, opened), sessionHash);
    this.commands.complete(projectId, body, catalog.revision);
    return commandResult(body.commandId, this.project(projectId).project, { searchRevision: catalog.revision, planRevision: plan.planRevision });
  }

  updateOverlay(projectId, body, sessionHash) {
    exactBody(body, ['addedComponentIds', 'commandId', 'disabledComponentIds', 'enabledComponentIds', 'expectedDraftHead', 'reason', 'source', 'type', 'variantIds']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['user', 'automatic-policy', 'migration'].includes(body.source)) fail('PROJECT_OVERLAY_SOURCE_INVALID');
    text(body.reason, 1, 400, 'PROJECT_OVERLAY_REASON_INVALID');
    for (const key of ['addedComponentIds', 'disabledComponentIds', 'enabledComponentIds', 'variantIds']) stringArray(body[key], 0, 400, 'PROJECT_OVERLAY_IDS_INVALID');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const execution = currentProjectExecution(this.kernel, opened);
    const result = this.host.updateOverlay({ commandId: `${body.commandId}-overlay`, projectId, addedComponentIds: body.addedComponentIds, enabledComponentIds: body.enabledComponentIds, disabledComponentIds: body.disabledComponentIds, variantIds: body.variantIds, reason: body.reason, source: body.source, now: new Date().toISOString() });
    const plan = this.commitPlan(projectId, body.commandId, execution, sessionHash);
    return { ...commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision }), replayed: result.replayed };
  }

  setExecutionRoute(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'route', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['local-import', 'offline-test-adapter', 'provider'].includes(body.route)) fail('IMAGE_EXECUTION_ROUTE_INVALID');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (!opened.draft.identityMasterHead) fail('IDENTITY_MASTER_MISSING');
    const plan = this.commitPlan(projectId, body.commandId, body.route, sessionHash);
    return commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision });
  }

  setGenerationBackground(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'background', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!GENERATION_BACKGROUNDS.includes(body.background)) fail('GENERATION_BACKGROUND_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { planRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const current = currentPlan(this.kernel, opened);
    this.commands.claim(projectId, body);
    const plan = this.commitPlan(projectId, body.commandId, currentImageExecution({ payload: current }), sessionHash, null, body.background);
    this.commands.complete(projectId, body, plan.planRevision);
    return commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision });
  }

  setTaskPrompt(projectId, body, sessionHash) {
    const weapon = Object.hasOwn(body, 'weaponReferenceRevision');
    const target = weapon ? { weaponReferenceRevision: body.weaponReferenceRevision } : { framePresetId: body.framePresetId };
    exactBody(body, ['commandId', 'expectedDraftHead', weapon ? 'weaponReferenceRevision' : 'framePresetId', 'taskSupplement', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(weapon ? body.weaponReferenceRevision : body.framePresetId, weapon ? 'WEAPON_REFERENCE_INVALID' : 'FRAME_PRESET_ID_INVALID');
    text(body.taskSupplement, 0, 2000, 'TASK_PROMPT_SUPPLEMENT_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { planRevision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const current = currentPlan(this.kernel, opened);
    const ownsFrame = current.tasks.some((entry) => entry.task.kind === 'image-generation' && (weapon ? entry.imageTaskSpec?.outputScope?.kind === 'full-weapon' && entry.imageTaskSpec.outputScope.referenceRevision === body.weaponReferenceRevision : resolvePlanFrameInput(current, entry.task.taskId)?.framePresetId === body.framePresetId));
    if (!ownsFrame) fail('TASK_PROMPT_FRAME_INVALID');
    const overrides = (current.taskPromptOverrides ?? []).filter((entry) => taskPromptOverrideKey(entry) !== taskPromptOverrideKey(target));
    if (body.taskSupplement) overrides.push({ ...target, taskSupplement: body.taskSupplement });
    overrides.sort((left, right) => taskPromptOverrideKey(left).localeCompare(taskPromptOverrideKey(right), 'en'));
    this.commands.claim(projectId, body);
    const plan = this.commitPlan(projectId, body.commandId, currentImageExecution({ payload: current }), sessionHash, null, undefined, overrides);
    this.commands.complete(projectId, body, plan.planRevision);
    return commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision, ...target });
  }

  setProviderSelection(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'exactRemoteModelId', 'expectedDraftHead', 'providerId', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    for (const value of [body.providerId, body.exactRemoteModelId]) if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\r\n]/u.test(value)) fail('PROVIDER_SELECTION_INVALID');
    if (!sessionHash) fail('SESSION_REQUIRED');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const current = currentPlan(this.kernel, opened);
    if (currentImageExecution({ payload: current }) !== 'provider') fail('PROVIDER_SELECTION_ROUTE_INVALID');
    const requestedSelection = { providerId: body.providerId.trim(), exactRemoteModelId: body.exactRemoteModelId.trim() };
    if (!this.resolveProviderProjection(sessionHash, providerOperation(current), requestedSelection)) fail('PROVIDER_SELECTION_UNAVAILABLE');
    const plan = this.commitPlan(projectId, body.commandId, 'provider', sessionHash, requestedSelection);
    return commandResult(body.commandId, this.project(projectId).project, { planRevision: plan.planRevision, providerId: requestedSelection.providerId, exactRemoteModelId: requestedSelection.exactRemoteModelId });
  }

  authorizeProviderFee(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type', 'userActionId']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.userActionId, 'PROVIDER_USER_ACTION_INVALID');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened);
    const selection = this.preflightRepository.readSelection(projectId);
    const batch = this.preflightRepository.readFeeBatch(projectId);
    if (!selection || !batch || batch.planRevision !== plan.planRevision || batch.selectionRevision !== selection.selectionRevision) fail('PROVIDER_FEE_BATCH_STALE');
    if (!sessionHash) fail('SESSION_REQUIRED');
    const projection = this.resolveProviderProjection(sessionHash, providerOperation(plan), providerSelectionKey(selection));
    if (!projection) fail('PROVIDER_SELECTION_MISSING');
    assertSelectionFresh(selection, projection);
    const authorized = authorizeLiveFeeBatch(batch, body.userActionId);
    this.preflightRepository.commitFeeBatch(`${body.commandId}-fee`, authorized);
    return commandResult(body.commandId, this.project(projectId).project, { feeBatchRevision: authorized.batchRevision });
  }

  authorizeProviderRetry(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'taskRunId', 'type', 'userActionId']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.taskRunId, 'TASKRUN_ID_INVALID'); identifier(body.userActionId, 'PROVIDER_USER_ACTION_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') {
      const result = this.replayedTaskCommand(projectId, body, replay);
      return { ...result, feeBatchRevision: this.preflightRepository.readFeeBatch(projectId)?.batchRevision ?? null };
    }
    if (replay) fail('COMMAND_INCOMPLETE');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.draft.status !== 'active') fail('PROJECT_NOT_ACTIVE');
    const plan = currentPlan(this.kernel, opened);
    const stored = this.taskRuns.read(body.taskRunId).taskRun;
    if (stored.scope.kind !== 'production' || stored.scope.production.projectId !== projectId || stored.scope.production.planBasisRevision !== plan.planBasisRevision) fail('TASKRUN_OWNER_MISMATCH');
    if (!roleProductionTaskRunProviderReauthorizationRequired(stored)) fail('TASKRUN_PROVIDER_RETRY_AUTHORIZATION_REQUIRED');
    const selection = this.preflightRepository.readSelection(projectId);
    const preflight = this.preflightRepository.readPreflight(projectId);
    const batch = this.preflightRepository.readFeeBatch(projectId);
    if (!selection || !preflight || !batch || batch.planRevision !== plan.planRevision || batch.preflightRevision !== preflight.preflightRevision || batch.selectionRevision !== selection.selectionRevision) fail('PROVIDER_FEE_BATCH_STALE');
    if (!batch.taskIds.includes(stored.taskId)) fail('PROVIDER_FEE_TASK_OUTSIDE_BATCH');
    if (!sessionHash) fail('SESSION_REQUIRED');
    const projection = this.resolveProviderProjection(sessionHash, providerOperation(plan), providerSelectionKey(selection));
    if (!projection) fail('PROVIDER_SELECTION_MISSING');
    assertSelectionFresh(selection, projection);
    const authorized = reauthorizeLiveFeeBatch(batch, body.userActionId);
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    commitRoleProductionRecord(this.kernel, { commandId: `${body.commandId}-fee`, entityType: 'FeeBatch', entityId: `${projectId}-fee-batch`, scopeId: projectId, payload: authorized });
    const run = this.taskRuns.retryWithProviderAuthorization(stored.taskRunId, authorized.batchRevision);
    this.commands.complete(projectId, body, run.taskRunId);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, taskRun: { taskRunId: run.taskRunId, state: run.state, control: run.control, attemptCount: run.attempts.length, maxAttempts: run.maxAttempts }, feeBatchRevision: authorized.batchRevision, realOrExternalProviderRequests: 0 };
  }

  async regenerateProductionImage(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'taskId', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.taskId, 'TASK_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return this.replayedTaskCommand(projectId, body, replay);
    if (replay) fail('COMMAND_INCOMPLETE');
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.draft.status !== 'active') fail('PROJECT_NOT_ACTIVE');
    const plan = currentPlan(this.kernel, opened), task = plan.tasks.find(entry => entry.task.taskId === body.taskId && entry.imageTaskSpec?.execution === 'provider');
    if (!task) fail('IMAGE_PLAN_TASK_INVALID');
    const runs = this.taskRuns.list().map(entry => entry.taskRun).filter(run => run.scope.kind === 'production' && run.scope.production.projectId === projectId && run.scope.production.planBasisRevision === plan.planBasisRevision);
    const run = runs.find(entry => entry.taskId === body.taskId && entry.scope.production.nodeSemanticKey === task.task.scope.nodeSemanticKey);
    if (!run || !['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state) || run.lease) fail('TASKRUN_IMAGE_REGENERATION_INVALID');
    if (run.pinnedResultRef) fail('TASKRUN_RESULT_PINNED');
    const affected = new Set([body.taskId]); let changed = true;
    while (changed) { changed = false; for (const entry of plan.tasks) if (!affected.has(entry.task.taskId) && entry.task.dependencyIds.some(id => affected.has(id))) { affected.add(entry.task.taskId); changed = true; } }
    const downstream = runs.filter(entry => entry.taskId !== body.taskId && affected.has(entry.taskId));
    if (downstream.some(entry => entry.lease || ['running', 'cancel-requested'].includes(entry.state))) fail('TASKRUN_IMAGE_ADOPTION_BUSY');
    const selection = this.preflightRepository.readSelection(projectId), preflight = this.preflightRepository.readPreflight(projectId), batch = this.preflightRepository.readFeeBatch(projectId);
    if (!selection || !preflight || !batch || batch.planRevision !== plan.planRevision || preflight.preflightRevision !== batch.preflightRevision || selection.selectionRevision !== batch.selectionRevision || !preflight.taskChecks.some(entry => entry.taskId === body.taskId && entry.decision === 'accepted' && entry.requestCount === 1)) fail('PROVIDER_FEE_BATCH_STALE');
    if (!sessionHash) fail('SESSION_REQUIRED');
    const projection = this.resolveProviderProjection(sessionHash, providerOperation(plan), providerSelectionKey(selection));
    if (!projection) fail('PROVIDER_SELECTION_MISSING'); assertSelectionFresh(selection, projection);
    const { batchRevision: _batchRevision, ...core } = reauthorizeLiveFeeBatch(batch, body.commandId);
    const feeCore = { ...core, taskIds: [body.taskId], maxRequestCount: 1, estimatedCostMicros: selection.pricing.pricePerRequestMicros, currency: selection.pricing.pricePerRequestMicros === null ? null : selection.pricing.currency };
    const fee = parseFeeBatch({ ...feeCore, batchRevision: workspaceHash(feeCore) });
    if (fee.budgetLimitMicros !== null && (fee.estimatedCostMicros === null || fee.estimatedCostMicros > fee.budgetLimitMicros)) fail('PROVIDER_FEE_BUDGET_EXCEEDED');
    if (!this.commands.claim(projectId, body).fresh) fail('COMMAND_INCOMPLETE');
    commitRoleProductionRecord(this.kernel, { commandId: `${body.commandId}-fee`, entityType: 'FeeBatch', entityId: `${projectId}-fee-batch`, scopeId: projectId, payload: fee });
    this.taskRuns.regenerateImage(run.taskRunId, fee.batchRevision);
    const execution = await stepRoleProductionExecution({ ...this.executionInput(projectId, body.commandId, this.host.openProject(projectId), sessionHash), targetTaskId: body.taskId });
    if (execution.executedTaskRunId !== run.taskRunId) fail('IMAGE_REGENERATION_NOT_EXECUTED');
    const completed = this.taskRuns.read(run.taskRunId).taskRun;
    if (completed.state === 'succeeded') for (const child of downstream) this.taskRuns.requeueLocalForInput(child.taskRunId, completed.currentResultRef);
    this.commands.complete(projectId, body, run.taskRunId);
    return commandResult(body.commandId, this.project(projectId).project, { taskRunId: run.taskRunId, feeBatchRevision: fee.batchRevision, externalRequestDelta: 1 });
  }

  startProduction(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay) return this.replayedExecutionCommand(projectId, body, replay);
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.draft.status !== 'active') fail('PROJECT_NOT_ACTIVE');
    const input = this.executionInput(projectId, body.commandId, opened, sessionHash);
    const preflight = this.preflightRepository.readPreflight(projectId);
    const safePartialLocalStart = preflight?.status === 'blocked' && preflight.summary.localTasks > 0 && preflight.summary.rejectedProviderTasks > 0;
    if (!preflight || preflight.planRevision !== input.plan.planRevision || (preflight.status !== 'ready' && !safePartialLocalStart) || !executionCanStart(input.plan, preflight, input.identityMaster, input.feeBatch)) fail('PRODUCTION_PREFLIGHT_NOT_READY');
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) return this.replayedExecutionCommand(projectId, body, claim.record);
    const execution = startRoleProductionExecution(input);
    this.commands.complete(projectId, body, execution.executedTaskRunId);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, execution, realOrExternalProviderRequests: execution.realOrExternalProviderRequests };
  }

  async stepProduction(projectId, body, sessionHash) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay) return this.replayedExecutionCommand(projectId, body, replay);
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.draft.status !== 'active') fail('PROJECT_NOT_ACTIVE');
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) return this.replayedExecutionCommand(projectId, body, claim.record);
    const executionInput = this.executionInput(projectId, body.commandId, opened, sessionHash);
    let execution = await stepRoleProductionExecution(executionInput);
    let providerRequests = execution.realOrExternalProviderRequests;
    if (opened.draft.mode === 'automatic') {
      const maxAutomaticSteps = execution.total + 8;
      for (let ordinal = 1; ordinal < maxAutomaticSteps && !execution.complete; ordinal += 1) {
        const nextOpened = this.host.openProject(projectId);
        if (nextOpened.draft.status !== 'active' || nextOpened.draft.mode !== 'automatic' || !nextOpened.draft.planHead || currentPlan(this.kernel, nextOpened).planRevision !== executionInput.plan.planRevision) break;
        const projected = this.project(projectId).project;
        const current = projected.production.currentObject;
        if (current?.providerReauthorizationRequired || current?.control === 'paused' || current?.control === 'pause-requested' || (projected.plan?.executionRoute === 'local-import' && ['generate-image', 'image-generation'].includes(current?.taskKind))) break;
        const next = await stepRoleProductionExecution(this.executionInput(projectId, `${body.commandId}-automatic-${ordinal}`, nextOpened, sessionHash));
        providerRequests += next.realOrExternalProviderRequests;
        const madeProgress = next.executedTaskRunId !== null || next.stage !== execution.stage || next.terminal !== execution.terminal;
        execution = { ...next, realOrExternalProviderRequests: providerRequests };
        if (!madeProgress) break;
      }
    }
    this.commands.complete(projectId, body, execution.executedTaskRunId);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, execution, realOrExternalProviderRequests: execution.realOrExternalProviderRequests };
  }

  controlTask(projectId, body) {
    exactBody(body, ['action', 'commandId', 'expectedDraftHead', 'taskRunId', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['pause', 'resume', 'cancel', 'retry'].includes(body.action)) fail('TASKRUN_CONTROL_ACTION_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay) return this.replayedTaskCommand(projectId, body, replay);
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened);
    const stored = this.taskRuns.read(body.taskRunId).taskRun;
    if (stored.scope.kind !== 'production' || stored.scope.production.projectId !== projectId || stored.scope.production.planBasisRevision !== plan.planBasisRevision) fail('TASKRUN_OWNER_MISMATCH');
    const claim = this.commands.claim(projectId, body);
    if (!claim.fresh) return this.replayedTaskCommand(projectId, body, claim.record);
    let run = stored;
    if (body.action === 'pause') { if (run.state === 'planned') run = this.taskRuns.queue(run.taskRunId); run = this.taskRuns.requestPause(run.taskRunId); }
    else if (body.action === 'resume') { if (run.control !== 'active') run = this.taskRuns.resume(run.taskRunId); }
    else if (body.action === 'cancel') run = this.taskRuns.requestCancel(run.taskRunId);
    else if (['failed', 'unknown'].includes(run.state)) run = this.taskRuns.retry(run.taskRunId);
    else fail('TASKRUN_RETRY_STATE_INVALID');
    this.commands.complete(projectId, body, run.taskRunId);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, taskRun: { taskRunId: run.taskRunId, state: run.state, control: run.control, attemptCount: run.attempts.length }, realOrExternalProviderRequests: 0 };
  }

  controlTaskAlias(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'taskRunId', 'type']);
    const action = body.type === 'pause-task' ? 'pause' : body.type === 'resume-task' ? 'resume' : body.type === 'retry-task' ? 'retry' : 'cancel';
    return this.controlTask(projectId, { action, commandId: body.commandId, expectedDraftHead: body.expectedDraftHead, taskRunId: body.taskRunId, type: 'control-task' });
  }

  addWeaponImageReference(projectId, body, sessionHash) {
    exactBody(body, ['type', 'commandId', 'expectedDraftHead', 'weaponId', 'requirementIds', 'sourceBase64', 'mediaType', 'sourceLabel']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); domainIdentifier(body.weaponId, 'WEAPON_ID_INVALID'); text(body.sourceLabel, 1, 160, 'IMAGE_SOURCE_LABEL_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: replay.resultRef }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened);
    if (plan.schemaVersion !== 'production-plan-4') fail('PLAN_WEAPON_FROZEN_REQUIREMENTS_REQUIRED');
    const profile = this.profiles.get(opened.draft.templateId);
    const weapon = profile?.weaponProfiles.find((entry) => entry.weaponId === body.weaponId);
    if (!weapon || !Array.isArray(body.requirementIds) || !body.requirementIds.length || new Set(body.requirementIds).size !== body.requirementIds.length
      || body.requirementIds.some((id) => !plan.requirementInputs.some((entry) => entry.requirement.requirementId === id && weapon.componentIds.includes(entry.requirement.componentId)))) fail('PLAN_WEAPON_COMPONENT_MISMATCH');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(body.mediaType)) fail('IMAGE_MEDIA_TYPE_UNSUPPORTED');
    const bytes = decodeBase64(body.sourceBase64, 16 * 1024 * 1024);
    // Validate the actual imported image; do not accept a client CAS pointer or
    // an arbitrary foreign-project source revision as ownership evidence.
    normalizeImportedImage(this.projectRoot, bytes, body.mediaType, 'rgba');
    const sha256 = hashBytes(bytes);
    const core = { schemaVersion: 'weapon-image-input-1', draftId: projectId, profileRevision: profile.profileRevision, weaponId: weapon.weaponId,
      requirementIds: [...body.requirementIds].sort(), referenceArtifact: { artifactRef: `cas:${sha256}`, sha256, mediaType: body.mediaType, byteLength: bytes.byteLength }, sourceLabel: body.sourceLabel, userActionId: body.commandId };
    const reference = parseWeaponImageInput({ ...core, revision: workspaceHash(core) });
    const inputs = [...(plan.weaponImageInputs ?? []), reference];
    if (inputs.filter((entry) => entry.weaponId === reference.weaponId && entry.referenceArtifact.sha256 === sha256 && workspaceHash(entry.requirementIds) === workspaceHash(reference.requirementIds)).length > 1) fail('PLAN_WEAPON_REFERENCE_DUPLICATE');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    this.commitPlan(projectId, body.commandId, currentImageExecution({ payload: plan }), sessionHash, null, undefined, undefined, inputs, [{ bytes, mediaType: body.mediaType }]);
    this.commands.complete(projectId, body, reference.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: reference.revision });
  }

  templateWeaponReference(projectId, componentId) {
    const profile = this.profiles.get(this.host.openProject(projectId).draft.templateId);
    const candidate = templateWeaponReferenceCandidates(profile).find((entry) => entry.componentId === componentId);
    if (!candidate) fail('PLAN_WEAPON_REFERENCE_NOT_FOUND');
    const root = path.resolve(this.projectRoot, '..', 'assets', 'backup');
    const target = path.resolve(root, candidate.assetPath);
    const relative = path.relative(root, target);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) fail('PLAN_WEAPON_REFERENCE_INVALID');
    const bytes = fs.readFileSync(target);
    if (hashBytes(bytes) !== candidate.sha256) fail('PLAN_WEAPON_REFERENCE_STALE');
    return { ...candidate, bytes, weapon: profile.weaponProfiles.find((entry) => entry.weaponId === candidate.weaponId) };
  }

  async importProductionImage(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'mediaType', 'sourceBase64', 'sourceLabel', 'taskId', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.taskId, 'TASK_ID_INVALID'); text(body.sourceLabel, 1, 160, 'IMAGE_SOURCE_LABEL_INVALID');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(body.mediaType)) fail('IMAGE_MEDIA_TYPE_UNSUPPORTED');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: replay.resultRef }), replayed: true };
    if (replay) fail('COMMAND_INCOMPLETE');
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened);
    const task = plan.tasks.find((entry) => entry.task.taskId === body.taskId && entry.task.kind === 'image-generation'); if (!task) fail('IMAGE_PLAN_TASK_INVALID');
    const affected = new Set([body.taskId]);
    let changed = true;
    while (changed) { changed = false; for (const entry of plan.tasks) if (!affected.has(entry.task.taskId) && entry.task.dependencyIds.some(id => affected.has(id))) { affected.add(entry.task.taskId); changed = true; } }
    const affectedRuns = this.taskRuns.list().map(entry => entry.taskRun).filter(run => affected.has(run.taskId) && run.scope.kind === 'production' && run.scope.production.projectId === projectId && run.scope.production.planBasisRevision === plan.planBasisRevision);
    if (affectedRuns.some(run => run.taskId === body.taskId && run.pinnedResultRef)) fail('TASKRUN_RESULT_PINNED');
    if (affectedRuns.some(run => run.lease || ['running', 'cancel-requested'].includes(run.state))) fail('TASKRUN_IMAGE_ADOPTION_BUSY');
    const sourceBytes = decodeBase64(body.sourceBase64, 16 * 1024 * 1024);
    const normalizedPngBytes = normalizeImportedImage(this.projectRoot, sourceBytes, body.mediaType, 'rgba');
    if (!this.commands.claim(projectId, body).fresh) fail('COMMAND_INCOMPLETE');
    const service = new ImageGenerationService(this.kernel, this.taskRuns);
    const prepared = service.prepare({ plan, taskId: body.taskId, source: 'local-import', selection: null, feeBatch: null, prompt: '', referenceArtifactRefs: [], localSourceSha256: hashBytes(sourceBytes), now: new Date().toISOString() });
    const executed = await service.importLocal(prepared, { bytes: sourceBytes, mediaType: body.mediaType, normalizedPngBytes, now: new Date().toISOString() });
    if (!executed.current || executed.run.state !== 'succeeded') fail('IMAGE_LOCAL_IMPORT_FAILED');
    const advanced = adoptImportedProductionImage(this.executionInput(projectId, `${body.commandId}-bind-import`, this.host.openProject(projectId)), executed.current);
    this.commands.complete(projectId, body, executed.current.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: advanced.imageRevision, taskRunId: executed.run.taskRunId, boundTaskRunId: advanced.taskRunId });
  }

  planImageCleanup(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'imageKeys', 'operation', 'scope', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['trash', 'purge'].includes(body.operation) || !['selected', 'all-project'].includes(body.scope) || !Array.isArray(body.imageKeys) || body.imageKeys.some((key) => !/^sha256-[a-f0-9]{64}$/u.test(key))) fail('IMAGE_CLEANUP_INPUT_INVALID');
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = planImageCleanup(this.kernel, this.taskRuns, { projectId, operation: body.operation, scope: body.scope, imageKeys: body.imageKeys, commandId: body.commandId, expectedDraftHead: body.expectedDraftHead, now: new Date().toISOString() });
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, cleanupPlan: plan });
  }

  commitImageCleanup(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'planRevision', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!/^sha256-[a-f0-9]{64}$/u.test(body.planRevision)) fail('IMAGE_CLEANUP_PLAN_INVALID');
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    recoverImageRetirements(this.kernel, projectId);
    try {
      const result = commitImageCleanup(this.kernel, this.taskRuns, { projectId, planRevision: body.planRevision, commandId: body.commandId, expectedDraftHead: body.expectedDraftHead, now: new Date().toISOString() });
      return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, cleanup: result });
    } catch (error) {
      if (error?.code === 'IMAGE_CLEANUP_PLAN_STALE') throw error;
      throw error;
    }
  }

  restoreImages(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'imageKeys', 'scope', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['selected', 'all-project'].includes(body.scope) || !Array.isArray(body.imageKeys) || body.imageKeys.some((key) => !/^sha256-[a-f0-9]{64}$/u.test(key))) fail('IMAGE_CLEANUP_INPUT_INVALID');
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const result = restoreProjectImages(this.kernel, this.taskRuns, { projectId, scope: body.scope, imageKeys: body.imageKeys, commandId: body.commandId, now: new Date().toISOString() });
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, cleanup: result });
  }

  componentCommand(projectId, body) {
    const keySets = {
      'keep-whole-image': ['commandId', 'componentId', 'expectedDraftHead', 'expectedRevision', 'taskId', 'type'],
      'select-candidate': ['candidateId', 'commandId', 'componentId', 'expectedDraftHead', 'expectedRevision', 'taskId', 'type'],
      'skip-component': ['commandId', 'componentId', 'expectedDraftHead', 'expectedRevision', 'taskId', 'type'],
      'import-mask': ['commandId', 'componentId', 'expectedDraftHead', 'expectedRevision', 'maskBase64', 'taskId', 'type'],
      'apply-mask-edit': ['appliedCommandCount', 'baseRevision', 'commandId', 'commands', 'componentId', 'expectedCurrentRevision', 'expectedDraftHead', 'taskId', 'type'],
      'replace-component': ['commandId', 'componentId', 'expectedCurrentRevision', 'expectedDraftHead', 'taskId', 'type'],
    };
    exactBody(body, keySets[body.type]); identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (body.taskId !== null) identifier(body.taskId, 'TASK_ID_INVALID');
    else if (body.type !== 'skip-component' || body.expectedRevision !== null) fail('TASK_ID_INVALID');
    if (!/^sha256-[a-f0-9]{64}$/u.test(body.componentId)) fail('COMPONENT_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened); const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const component = profile.deliveryComponents.find((entry) => entry.componentId === body.componentId); if (!component || component.lane !== 'character' || profile.specialPartRules.rules.some((entry) => entry.componentId === body.componentId)) fail('COMPONENT_NOT_ORDINARY');
    const taskId = body.taskId ?? plan.tasks.find((entry) => entry.task.kind === 'detection' && entry.targetComponentIds.includes(body.componentId))?.task.taskId;
    if (!taskId) fail('DETECTION_TASK_NOT_FOUND');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const detectionService = new ComponentDetectionService(this.kernel);
    let revision;
    if (body.type === 'select-candidate') revision = detectionService.select({ draftId: projectId, taskId, componentId: body.componentId, candidateId: body.candidateId, expectedRevision: body.expectedRevision, userActionId: body.commandId });
    else if (body.type === 'keep-whole-image') revision = detectionService.keepWhole({ draftId: projectId, taskId, componentId: body.componentId, expectedRevision: body.expectedRevision, userActionId: body.commandId });
    else if (body.type === 'skip-component') {
      if (body.expectedRevision === null) {
        if (detectionService.readCurrent(projectId, taskId)) fail('DETECTION_HEAD_CONFLICT');
        revision = this.commitSkippedCoverage(profile, projectId, body.componentId, workspaceHash({ schemaVersion: 'component-missing-skip-action-1', projectId, taskId, componentId: body.componentId, userActionId: body.commandId }), null);
      } else {
        revision = detectionService.skip({ draftId: projectId, taskId, componentId: body.componentId, expectedRevision: body.expectedRevision, userActionId: body.commandId });
        this.commitSkippedCoverage(profile, projectId, body.componentId, revision.revision);
      }
    } else if (body.type === 'import-mask') {
      const detection = detectionService.readCurrent(projectId, taskId); if (!detection || detection.revision !== body.expectedRevision) fail('DETECTION_HEAD_CONFLICT');
      const foreground = this.findProjectRevision(projectId, 'MaskRevision', detection.inputHeads.maskRevision, parseVerifiedMaskRevision);
      const bytes = decodeBase64(body.maskBase64, 8 * 1024 * 1024); decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
      revision = new ComponentSegmentationService(this.kernel).importUserMask({ profile, detection, foregroundMask: foreground, componentId: body.componentId, maskPngBytes: bytes, userActionId: body.commandId, componentKind: 'planar', profileStrategy: 'planar' });
    } else if (body.type === 'apply-mask-edit') {
      if (!Array.isArray(body.commands) || !Number.isSafeInteger(body.appliedCommandCount)) fail('SEGMENTATION_EDIT_INPUT_INVALID');
      revision = new ComponentSegmentationService(this.kernel).edit({ draftId: projectId, taskId, componentId: body.componentId, baseRevision: body.baseRevision, commands: body.commands, appliedCommandCount: body.appliedCommandCount, expectedCurrentRevision: body.expectedCurrentRevision });
    } else {
      const segmentation = new ComponentSegmentationService(this.kernel); const mask = segmentation.readCurrent(projectId, taskId, body.componentId);
      if (!mask || mask.revision !== body.expectedCurrentRevision) fail('SEGMENTATION_HEAD_CONFLICT');
      const acceptedMask = segmentation.accept(projectId, taskId, body.componentId, body.commandId);
      const normalized = this.currentRecordForTask(projectId, 'NormalizedProductionImage', taskId, parseNormalizedProductionImage);
      const cropCommands = componentCropFitCommands(this.kernel, component, acceptedMask, body.commandId);
      const crops = new ComponentCropService(this.kernel); const crop = crops.create({ profile, normalizedImage: normalized, componentMask: acceptedMask, componentId: body.componentId, commands: cropCommands });
      const accepted = crops.accept(projectId, taskId, body.componentId, body.commandId);
      revision = new ComponentPublicationService(this.kernel).publish({ profile, crop: accepted, componentId: body.componentId, userActionId: body.commandId }).component;
    }
    this.summary.project({ profile, plan, now: new Date().toISOString() });
    this.commands.complete(projectId, body, revision.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: revision.revision });
  }

  saveManualMaskSource(projectId, body) {
    exactBody(body, ['type', 'commandId', 'expectedDraftHead', 'taskId', 'normalizedImageRevision', 'requirementId', 'expectedSelectionRevision', 'expectedMaskRevision', 'maskBase64']);
    identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.taskId, 'TASK_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const maskPngBytes = decodeBase64(body.maskBase64, 8 * 1024 * 1024);
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const mask = new ComponentSegmentationService(this.kernel).saveManualSource({ draftId: projectId, taskId: body.taskId, normalizedImageRevision: body.normalizedImageRevision, requirementId: body.requirementId, expectedSelectionRevision: body.expectedSelectionRevision, expectedMaskRevision: body.expectedMaskRevision, maskPngBytes, userActionId: body.commandId });
    this.commands.complete(projectId, body, mask.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: mask.revision, manualSource: mask.manualSource });
  }

  specialAssetCommand(projectId, body) {
    const keySets = {
      'import-special': ['commandId', 'componentId', 'expectedDraftHead', 'pngBase64', 'type'],
      'replace-special': ['commandId', 'componentId', 'expectedDraftHead', 'pngBase64', 'type'],
      'select-special': ['commandId', 'componentId', 'expectedDraftHead', 'resultRevisionRef', 'type'],
      'skip-special': ['commandId', 'componentId', 'expectedDraftHead', 'type'],
      'replace-weapon-segment': ['anchorX', 'anchorY', 'commandId', 'componentIds', 'evidenceRefs', 'expectedCurrentRevision', 'expectedDraftHead', 'maskSource', 'offsetX', 'offsetY', 'ordinal', 'pngBase64', 'sourceRevision', 'type', 'weaponId'],
      'skip-weapon': ['commandId', 'expectedDraftHead', 'type', 'weaponId'],
      'import-effect-frames': ['commandId', 'effectId', 'expectedDraftHead', 'frames', 'type'],
      'replace-effect-frames': ['commandId', 'effectId', 'expectedDraftHead', 'frames', 'type'],
      'skip-effect': ['commandId', 'effectId', 'expectedDraftHead', 'type'],
    };
    exactBody(body, keySets[body.type]); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened); const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    let revision; let artifactRevision = null;
    if (['import-special', 'replace-special', 'select-special', 'skip-special'].includes(body.type)) {
      if (!/^sha256-[a-f0-9]{64}$/u.test(body.componentId)) fail('COMPONENT_ID_INVALID');
      const component = profile.deliveryComponents.find((entry) => entry.componentId === body.componentId);
      const rule = profile.specialPartRules.rules.find((entry) => entry.componentId === body.componentId);
      const task = plan.tasks.find((entry) => entry.task.kind === 'special-part' && entry.targetComponentIds.includes(body.componentId));
      if (!component || !rule || !task) fail('SPECIAL_TASK_NOT_FOUND');
      const service = new SpecialPartProductionService(this.kernel);
      if (body.type === 'skip-special') revision = service.skip({ profile, plan, componentId: body.componentId, userActionId: body.commandId }).revision;
      else if (body.type === 'select-special') {
        if (!/^sha256-[a-f0-9]{64}$/u.test(body.resultRevisionRef)) fail('SPECIAL_PART_RESULT_REVISION_INVALID');
        const artifact = this.findProjectRevision(projectId, 'SpecialAssetArtifactRevision', body.resultRevisionRef, (value) => value);
        if (artifact.componentId !== body.componentId) fail('SPECIAL_PART_COMPONENT_MISMATCH');
        revision = service.override({ profile, plan, componentId: body.componentId, kind: 'select', resultRevisionRef: body.resultRevisionRef, userActionId: body.commandId, provenanceRefs: [`special-artifact:${body.resultRevisionRef}`] }).revision;
      } else {
        const bytes = decodeBase64(body.pngBase64, 16 * 1024 * 1024); const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
        const staged = prepareSpecialAssetArtifact(this.kernel, { draftId: projectId, componentId: body.componentId, pixelOwnerId: component.pixelOwnerId, profileRevision: profile.profileRevision, planRevision: plan.planRevision, taskId: task.task.taskId, sourceRevision: hashBytes(bytes), sourceKind: 'user-import', strategyId: 'user-import', pngBytes: bytes, sourceBounds: { x: 0, y: 0, width: decoded.width, height: decoded.height }, evidenceRefs: [`user-action:${body.commandId}`] });
        artifactRevision = staged.revision.revision;
        revision = service.override({ profile, plan, componentId: body.componentId, kind: body.type === 'import-special' ? 'import' : 'edit', resultRevisionRef: staged.revision.revision, userActionId: body.commandId, provenanceRefs: [`user-import:${staged.revision.artifact.sha256}`], stagedArtifact: staged }).revision;
      }
    } else if (body.type === 'replace-weapon-segment') {
      domainIdentifier(body.weaponId, 'WEAPON_ID_INVALID');
      if (!Number.isSafeInteger(body.ordinal) || !Array.isArray(body.componentIds) || !Array.isArray(body.evidenceRefs) || !['direct-complete', 'component-segmentation'].includes(body.maskSource) || !/^sha256-[a-f0-9]{64}$/u.test(body.sourceRevision)) fail('WEAPON_SEGMENT_INPUT_INVALID');
      for (const value of [body.offsetX, body.offsetY, body.anchorX, body.anchorY]) if (typeof value !== 'number' || !Number.isFinite(value)) fail('WEAPON_SEGMENT_INPUT_INVALID');
      const bytes = decodeBase64(body.pngBase64, 16 * 1024 * 1024); decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
      revision = new WeaponProductionService(this.kernel).replaceSegment({ profile, plan, weaponId: body.weaponId, ordinal: body.ordinal, segment: { componentIds: body.componentIds, pngBytes: bytes, sourceRevision: body.sourceRevision, offsetX: body.offsetX, offsetY: body.offsetY, anchorX: body.anchorX, anchorY: body.anchorY, maskSource: body.maskSource, evidenceRefs: body.evidenceRefs }, expectedCurrentRevision: body.expectedCurrentRevision, userActionId: body.commandId });
    } else if (body.type === 'skip-weapon') {
      domainIdentifier(body.weaponId, 'WEAPON_ID_INVALID');
      revision = new WeaponDecisionService(this.kernel).skip({ profile, plan, weaponId: body.weaponId, userActionId: body.commandId }).revision;
    } else if (body.type === 'skip-effect') {
      domainIdentifier(body.effectId, 'EFFECT_ID_INVALID');
      revision = new EffectProductionService(this.kernel).skip({ profile, plan, effectId: body.effectId, userActionId: body.commandId }).revision;
    } else {
      domainIdentifier(body.effectId, 'EFFECT_ID_INVALID');
      if (!Array.isArray(body.frames) || body.frames.length < 1 || body.frames.length > 120) fail('EFFECT_FRAME_LIST_INVALID');
      const frames = body.frames.map((entry) => {
        exactBody(entry, ['durationMs', 'pngBase64', 'sourceRef', 'sourceRevision']);
        if (typeof entry.sourceRef !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(entry.sourceRevision) || !Number.isSafeInteger(entry.durationMs) || entry.durationMs < 1 || entry.durationMs > 60_000) fail('EFFECT_FRAME_METADATA_INVALID');
        const pngBytes = decodeBase64(entry.pngBase64, 8 * 1024 * 1024); decodeStrictRgbaPng(pngBytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
        return { sourceRef: entry.sourceRef, sourceRevision: entry.sourceRevision, durationMs: entry.durationMs, pngBytes };
      });
      revision = new EffectProductionService(this.kernel).produce({ profile, plan, effectId: body.effectId, frames, decision: { kind: body.type === 'import-effect-frames' ? 'import' : 'replace', userActionId: body.commandId, provenanceRefs: [`user-action:${body.commandId}`] } }).revision;
    }
    const summary = this.summary.project({ profile, plan, now: new Date().toISOString() });
    this.commands.complete(projectId, body, revision.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, revision: revision.revision, artifactRevision, summaryRevision: summary.revision });
  }

  recomputeSummary(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body); if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened); const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const summary = this.summary.project({ profile, plan, now: new Date().toISOString() });
    this.commands.complete(projectId, body, summary.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, summaryRevision: summary.revision });
  }

  exportCommandAlias(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    const replay = this.commands.lookup(projectId, body); if (replay?.status === 'completed') return { ...commandResult(body.commandId, this.project(projectId).project, { operation: body.type }), replayed: true };
    const opened = this.host.openProject(projectId); if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened); const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const now = new Date().toISOString(); let summary = this.summary.readCurrent(projectId);
    if (!summary || summary.inputHeads.planRevision !== plan.planRevision) summary = this.summary.project({ profile, plan, now });
    let snapshot = this.snapshots.readCurrent(projectId);
    if (!snapshot || snapshot.inputHeads.planRevision !== plan.planRevision || snapshot.inputHeads.summaryRevision !== summary.revision) snapshot = this.snapshots.freeze({ profile, plan, summary, selectedComponentIds: deliverableComponentIds(summary), includeMasters: true, includeFrameReferences: true, provenanceRefs: [`project:${projectId}`, `export-command:${body.commandId}`], now });
    let details = { snapshotRevision: snapshot.revision, directoryTreeSha256: null, zipSha256: null };
    if (body.type === 'revalidate-export') {
      for (const entry of snapshot.artifacts) if (hashBytes(this.kernel.readPinnedArtifact(entry.artifact)) !== entry.artifact.sha256) fail('PROJECT_ARTIFACT_INTEGRITY_INVALID');
    } else if (body.type === 'publish-directory' || body.type === 'publish-zip') {
      const packageName = `spine-${projectId.slice(-12)}-${snapshot.packageStatus}-${snapshot.revision.slice(7, 15)}`;
      const existing = this.directoryWriter.readCurrent(projectId);
      const directory = existing?.snapshotRevision === snapshot.revision
        ? { record: existing }
        : this.directoryWriter.write({ snapshot, packageName, now });
      const zipped = body.type === 'publish-zip' ? this.zipPublisher.publish({ draftId: projectId, now }) : null;
      details = { snapshotRevision: snapshot.revision, directoryTreeSha256: directory.record.directoryTreeSha256, zipSha256: zipped?.record.zipSha256 ?? null };
    }
    const refreshed = this.host.openProject(projectId);
    if (body.type === 'publish-zip' && snapshot.packageStatus === 'complete' && refreshed.draft.currentStage === 'export-preparable') {
      new RoleProductionWorkflowService({ kernel: this.kernel, taskRuns: this.taskRuns }).advance({ commandId: `${body.commandId}-exported`, projectId, transitionId: 'WFT-09', now });
    }
    this.commands.complete(projectId, body, snapshot.revision);
    return commandResult(body.commandId, this.project(projectId).project, { operation: body.type, ...details });
  }

  findProjectRevision(projectId, entityType, revision, parser) {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== entityType) continue;
      const value = parser(this.kernel.readRecord(ref).payload);
      if (value?.revision === revision) return value;
    }
    fail(`${entityType.replace(/([a-z])([A-Z])/gu, '$1_$2').toUpperCase()}_REVISION_NOT_FOUND`);
  }

  currentRecordForTask(projectId, entityType, taskId, parser) {
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    for (const ref of snapshot.index?.currentRecordHeads ?? []) {
      if (ref.entityType !== entityType) continue;
      const value = parser(this.kernel.readRecord(ref).payload);
      if (value?.taskId === taskId) return value;
    }
    fail(`${entityType.replace(/([a-z])([A-Z])/gu, '$1_$2').toUpperCase()}_NOT_FOUND`);
  }

  commitSkippedCoverage(profile, projectId, componentId, triggerRevision, skippedRevision = triggerRevision) {
    const entityId = `component-coverage-${workspaceHash(projectId).slice(7, 47)}`;
    const currentRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ComponentCoverageRevision', entityId, scopeId: projectId });
    const current = currentRecord ? parseComponentCoverageRevision(currentRecord.payload) : null;
    const existing = new Map((current?.profileRevision === profile.profileRevision ? current.entries : []).map((entry) => [entry.componentId, entry]));
    const entries = profile.deliveryComponents.map((component) => component.componentId === componentId ? { componentId, requirement: component.requirement, status: 'skipped', revisionId: skippedRevision } : existing.get(component.componentId) ?? { componentId: component.componentId, requirement: component.requirement, status: 'missing', revisionId: null }).sort((left, right) => left.componentId.localeCompare(right.componentId, 'en'));
    const core = { schemaVersion: 'component-coverage-revision-1', coverageId: entityId, parentRevision: current?.revision ?? null, draftId: projectId, profileRevision: profile.profileRevision, triggerComponentRevision: triggerRevision, entries, counts: { available: entries.filter((entry) => entry.status === 'available').length, failed: entries.filter((entry) => entry.status === 'failed').length, skipped: entries.filter((entry) => entry.status === 'skipped').length, missing: entries.filter((entry) => entry.status === 'missing').length, stale: entries.filter((entry) => entry.status === 'stale').length }, staleObjectRefs: current ? [`result-summary:${projectId}`, `export-snapshot:${projectId}`].sort() : [], createdAt: new Date().toISOString() };
    const coverage = parseComponentCoverageRevision({ ...core, revision: workspaceHash(core) });
    commitRoleProductionRecord(this.kernel, { commandId: `component-skip-${coverage.revision.slice(7, 39)}`, entityType: 'ComponentCoverageRevision', entityId, scopeId: projectId, payload: coverage, now: coverage.createdAt });
    return coverage;
  }

  pinTaskRevision(projectId, body) {
    const keys = body.type === 'pin-revision'
      ? ['commandId', 'expectedDraftHead', 'resultRef', 'taskRunId', 'type']
      : ['commandId', 'expectedDraftHead', 'taskRunId', 'type'];
    exactBody(body, keys); identifier(body.commandId, 'COMMAND_ID_INVALID'); identifier(body.taskRunId, 'TASKRUN_ID_INVALID');
    if (body.type === 'pin-revision' && !/^sha256-[a-f0-9]{64}$/u.test(body.resultRef)) fail('TASKRUN_RESULT_REF_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return this.replayedTaskCommand(projectId, body, replay);
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const plan = currentPlan(this.kernel, opened);
    const stored = this.taskRuns.read(body.taskRunId).taskRun;
    if (stored.scope.kind !== 'production' || stored.scope.production.projectId !== projectId || stored.scope.production.planBasisRevision !== plan.planBasisRevision) fail('TASKRUN_OWNER_MISMATCH');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const run = body.type === 'pin-revision' ? this.taskRuns.pinResult(body.taskRunId, body.resultRef) : this.taskRuns.unpinResult(body.taskRunId);
    this.commands.complete(projectId, body, run.taskRunId);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, taskRun: { taskRunId: run.taskRunId, state: run.state, control: run.control, attemptCount: run.attempts.length }, realOrExternalProviderRequests: 0 };
  }

  replayedExecutionCommand(projectId, body, receipt) {
    const project = this.project(projectId).project;
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project, execution: executionFromProject(project, receipt.resultRef), realOrExternalProviderRequests: 0 };
  }

  replayedTaskCommand(projectId, body, receipt) {
    const run = this.taskRuns.read(receipt.resultRef ?? body.taskRunId).taskRun;
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, taskRun: { taskRunId: run.taskRunId, state: run.state, control: run.control, attemptCount: run.attempts.length }, realOrExternalProviderRequests: 0 };
  }

  exportResults(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'format', 'type']); identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (!['directory', 'directory-and-zip'].includes(body.format)) fail('EXPORT_FORMAT_INVALID');
    const replay = this.commands.lookup(projectId, body);
    if (replay?.status === 'completed') return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, export: this.project(projectId).project.delivery, realOrExternalProviderRequests: 0 };
    const opened = this.host.openProject(projectId);
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (!['plan-ready', 'producing', 'processing', 'special-processing', 'result-summarizing', 'export-preparable', 'exported'].includes(opened.draft.currentStage)) fail('EXPORT_STAGE_INVALID');
    const plan = currentPlan(this.kernel, opened); const profile = this.profiles.get(opened.draft.templateId); if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const claim = this.commands.claim(projectId, body); if (!claim.fresh) fail('COMMAND_INCOMPLETE');
    const now = new Date().toISOString();
    const summary = this.summary.project({ profile, plan, now });
    const snapshot = this.snapshots.freeze({ profile, plan, summary, selectedComponentIds: deliverableComponentIds(summary), includeMasters: true, includeFrameReferences: true, provenanceRefs: [`project:${projectId}`, `bundle:${this.runtime.current.bundle.bundleRevision}`, `export-command:${body.commandId}`], now });
    const packageName = `spine-${projectId.slice(-12)}-${snapshot.packageStatus}-${snapshot.revision.slice(7, 15)}`;
    const directory = this.directoryWriter.write({ snapshot, packageName, now });
    const zipped = body.format === 'directory-and-zip' ? this.zipPublisher.publish({ draftId: projectId, now }) : null;
    const refreshed = this.host.openProject(projectId);
    if (snapshot.packageStatus === 'complete' && refreshed.draft.currentStage === 'export-preparable') new RoleProductionWorkflowService({ kernel: this.kernel, taskRuns: this.taskRuns }).advance({ commandId: `${body.commandId}-exported`, projectId, transitionId: 'WFT-09', now });
    this.commands.complete(projectId, body, snapshot.revision);
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, export: { packageStatus: snapshot.packageStatus, format: body.format, directoryTreeSha256: directory.record.directoryTreeSha256, zipAvailable: Boolean(zipped?.record.zipSha256) }, realOrExternalProviderRequests: 0 };
  }

  executionInput(projectId, commandId, opened = this.host.openProject(projectId), sessionHash = null) {
    const plan = currentPlan(this.kernel, opened);
    const identitySpecRecord = this.identityRepository.readSpec(projectId);
    if (!identitySpecRecord) fail('IDENTITY_SPEC_MISSING');
    const identityMasterRecord = this.identityRepository.readMaster(projectId);
    if (!identityMasterRecord) fail('IDENTITY_MASTER_MISSING');
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const frame = this.resolveFrameSource(profile);
    const capture = frame.capture ?? plan.frameInputs?.[0]?.capture;
    if (!capture) fail('PROFILE_FRAME_CAPTURE_MISSING');
    return { kernel: this.kernel, taskRuns: this.taskRuns, plan, identitySpec: parseIdentitySpec(identitySpecRecord.payload), identityMaster: parseCharacterIdentityMaster(identityMasterRecord.payload), providerSelection: this.preflightRepository.readSelection(projectId), feeBatch: this.preflightRepository.readFeeBatch(projectId), executeProviderImage: sessionHash && this.executeProviderImage ? (providerInput) => this.executeProviderImage(sessionHash, providerInput) : null, profile, binding: frame.binding, capture, summaryProjector: this.summary, snapshotService: this.snapshots, directoryWriter: this.directoryWriter, zipPublisher: this.zipPublisher, commandId, projectId, now: new Date().toISOString() };
  }

  async startOfflineProduction(projectId, body) {
    exactBody(body, ['commandId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    const opened = this.host.openProject(projectId);
    const currentSnapshot = this.snapshots.readCurrent(projectId);
    if (opened.draft.currentStage === 'exported' && currentSnapshot?.packageStatus === 'complete') return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, execution: null, realOrExternalProviderRequests: 0 };
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    if (opened.draft.currentStage !== 'plan-ready') fail('OFFLINE_PRODUCTION_STAGE_INVALID');
    const planRecord = opened.draft.planHead ? readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionPlan', entityId: opened.draft.planHead.entityId, scopeId: projectId }) : null;
    if (!planRecord) fail('PRODUCTION_PLAN_NOT_FOUND');
    const plan = parseProductionPlan(planRecord.payload);
    const identitySpecRecord = this.identityRepository.readSpec(projectId);
    if (!identitySpecRecord) fail('IDENTITY_SPEC_MISSING');
    const identitySpec = parseIdentitySpec(identitySpecRecord.payload);
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const frame = this.resolveFrameSource(profile);
    const execution = await executeRoleProductionOffline({
      kernel: this.kernel,
      taskRuns: this.taskRuns,
      plan,
      identitySpec,
      profile,
      binding: frame.binding,
      capture: frame.capture,
      summaryProjector: this.summary,
      snapshotService: this.snapshots,
      directoryWriter: this.directoryWriter,
      zipPublisher: this.zipPublisher,
      commandId: body.commandId,
      projectId,
      now: new Date().toISOString(),
    });
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, execution, realOrExternalProviderRequests: 0 };
  }

  resolveCurrentException(projectId, body) {
    exactBody(body, ['commandId', 'componentId', 'expectedDraftHead', 'type']);
    identifier(body.commandId, 'COMMAND_ID_INVALID');
    if (typeof body.componentId !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(body.componentId)) fail('COMPONENT_ID_INVALID');
    const opened = this.host.openProject(projectId);
    const currentSnapshot = this.snapshots.readCurrent(projectId);
    if (opened.draft.currentStage === 'exported' && currentSnapshot?.packageStatus === 'complete') return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: true, project: this.project(projectId).project, realOrExternalProviderRequests: 0 };
    if (opened.recordRevisionId !== body.expectedDraftHead) fail('STALE_INPUT_HEAD');
    const planRecord = opened.draft.planHead ? readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionPlan', entityId: opened.draft.planHead.entityId, scopeId: projectId }) : null;
    if (!planRecord) fail('PRODUCTION_PLAN_NOT_FOUND');
    const plan = parseProductionPlan(planRecord.payload);
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const summary = this.summary.readCurrent(projectId);
    const attention = summary?.entries.find((entry) => entry.componentId === body.componentId && entry.status !== 'available');
    if (!summary || !attention) fail('RESULT_ATTENTION_NOT_FOUND');
    const task = plan.tasks.find((entry) => entry.task.kind === 'special-part' && entry.targetComponentIds.includes(body.componentId));
    if (!task) fail('SPECIAL_TASK_NOT_FOUND');
    const now = new Date().toISOString();
    const service = new SpecialPartProductionService(this.kernel);
    if (body.type === 'skip-current-exception') service.skip({ profile, plan, componentId: body.componentId, userActionId: body.commandId, now });
    else fail('SPECIAL_RESULT_REPLACEMENT_REQUIRED');
    const projectedSummary = this.summary.project({ profile, plan, now });
    const snapshot = this.snapshots.freeze({ profile, plan, summary: projectedSummary, selectedComponentIds: deliverableComponentIds(projectedSummary), includeMasters: true, includeFrameReferences: true, provenanceRefs: [`project:${projectId}`, `bundle:${this.runtime.current.bundle.bundleRevision}`], now });
    if (body.type === 'resolve-current-exception' && snapshot.packageStatus !== 'complete') fail('RESULT_STILL_PARTIAL');
    if (body.type === 'skip-current-exception' && snapshot.packageStatus !== 'partial') fail('SKIPPED_RESULT_MUST_REMAIN_PARTIAL');
    const packageName = `spine-${projectId.slice(-12)}-${snapshot.packageStatus}-${snapshot.revision.slice(7, 15)}`;
    const existing = this.directoryWriter.readCurrent(projectId);
    if (!existing || existing.snapshotRevision !== snapshot.revision) this.directoryWriter.write({ snapshot, packageName, now });
    const zipped = this.zipPublisher.publish({ draftId: projectId, now });
    const refreshed = this.host.openProject(projectId);
    if (snapshot.packageStatus === 'complete' && refreshed.draft.currentStage === 'export-preparable') new RoleProductionWorkflowService({ kernel: this.kernel, taskRuns: this.taskRuns }).advance({ commandId: `${body.commandId}-exported`, projectId, transitionId: 'WFT-09', now });
    return { schemaVersion: 'role-production-command-result-1', commandId: body.commandId, replayed: false, project: this.project(projectId).project, export: { packageStatus: zipped.record.packageStatus, zipAvailable: Boolean(zipped.record.zipSha256) }, realOrExternalProviderRequests: 0 };
  }

  resolveFrameCapture(profile) {
    const capture = this.resolveFrameSource(profile).capture;
    if (!capture) fail('PROFILE_FRAME_CAPTURE_MISSING');
    return capture;
  }

  resolveFrameCaptureSpec(profile) {
    const capture = this.resolveFrameSource(profile).capture;
    if (capture) return capture.captureSpec;
    const source = this.runtime.runtimeInputs.captureSource.templates.find((entry) => entry.templateId === profile.templateId);
    const spec = source?.captures[0]?.captureSpec ?? source?.manualFrames[0]?.captureSpec;
    if (!spec) fail('PROFILE_FRAME_CAPTURE_SPEC_MISSING');
    return spec; // Verified package metadata, not a substitute image or capture.
  }

  resolveFrameSource(profile) {
    const scopeId = templateProductionProfileScopeId(profile.templateId);
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProfileFrameBindingRevision', entityId: profileFrameBindingEntityId(profile.templateId, profile.profileRevision), scopeId: RUNTIME_PROFILE_BUNDLE_SCOPE_ID });
    if (!record) fail('PROFILE_FRAME_BINDING_MISSING');
    const binding = parseProfileFrameBindingRevisionV1(record.payload);
    const selected = binding.entries[0]?.selectedCaptureRevision;
    if (!selected) return { binding, capture: null };
    const aggregate = this.kernel.read('template', roleProductionAggregateId('template', scopeId));
    const ref = aggregate.index?.recordRefs.find((entry) => entry.entityType === 'TemplateFrameCaptureRevision' && this.kernel.readRecord(entry).payload.revision === selected);
    if (!ref) fail('PROFILE_FRAME_CAPTURE_MISSING');
    return { binding, capture: parseTemplateFrameCaptureRevisionV2(this.kernel.readRecord(ref).payload) };
  }

  artifact(projectId, sha256) {
    const opened = this.host.openProject(projectId);
    const imageLibrary = projectImageLibrary(this.kernel, this.taskRuns, projectId, { lifecycle: 'all', _all: true });
    const matchingImages = imageLibrary.items.filter((item) => [item.rawSha256, item.normalizedSha256].includes(sha256));
    if (matchingImages.some((item) => item.lifecycle === 'purged') && !matchingImages.some((item) => item.lifecycle !== 'purged' && item.readable)) fail('IMAGE_PURGED');
    const snapshot = this.snapshots.readCurrent(projectId);
    const exported = snapshot?.artifacts.find((entry) => entry.artifact.sha256 === sha256 && entry.artifact.mediaType === 'image/png')?.artifact ?? null;
    const plan = opened.draft.planHead ? currentPlan(this.kernel, opened) : null;
    const current = this.currentProjectPreviewArtifact(projectId, snapshot, plan?.planRevision ?? null)?.artifact ?? null;
    const summary = this.summary.readCurrent(projectId);
    let artifact = exported ?? (current?.sha256 === sha256 ? current : null);
    if (!artifact) artifact = new StyleLockService(this.kernel).read(projectId)?.referenceRefs.find((entry) => entry.sha256 === sha256) ?? null;
    if (!artifact) {
      const projectSnapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
      for (const ref of projectSnapshot.index?.recordRefs ?? []) {
        if (ref.entityType !== 'GenerationFrameReferences') continue;
        const references = parseGenerationFrameReferences(this.kernel.readRecord(ref).payload);
        if (references.projectId !== projectId || references.templateId !== opened.draft.templateId) continue;
        artifact = [references.character.artifact, ...references.weapons.flatMap((entry) => entry.artifact ? [entry.artifact] : [])].find((entry) => entry.sha256 === sha256) ?? null;
        if (artifact) break;
      }
    }
    if (!artifact && plan) {
      const projectSnapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
      for (const ref of projectSnapshot.index?.currentRecordHeads ?? []) {
        if (ref.entityType !== 'ImageTaskResult') continue;
        const result = parseImageTaskResult(this.kernel.readRecord(ref).payload);
        if (result.draftId === projectId && result.planRevision === plan.planRevision && result.status === 'succeeded' && result.rawArtifact?.sha256 === sha256 && plan.tasks.some((entry) => entry.task.taskId === result.taskId && entry.imageTaskSpec)) { artifact = result.rawArtifact; break; }
      }
    }
    if (!artifact) {
      const profileRevision = plan?.profileRevision ?? this.profiles.get(opened.draft.templateId)?.profileRevision;
      if (profileRevision) artifact = savedWeaponImageReferences(this.kernel, projectId, profileRevision).find((entry) => entry.referenceArtifact.sha256 === sha256)?.referenceArtifact ?? null;
    }
    if (!artifact && summary && summary.inputHeads.planRevision === plan?.planRevision) {
      for (const entry of summary.entries) {
        artifact = this.componentArtifacts(projectId, entry).find((item) => item.artifact.sha256 === sha256)?.artifact ?? null;
        if (!artifact) {
          const evidence = this.componentEvidenceSources(projectId, entry);
          artifact = [evidence?.normalized?.sourceArtifact, evidence?.mask?.maskArtifact].find((item) => item?.sha256 === sha256) ?? null;
        }
        if (artifact) break;
      }
    }
    if (!artifact) {
      const library = projectImageLibrary(this.kernel, this.taskRuns, projectId, { lifecycle: 'all', _all: true });
      const readable = library.items.find((item) => item.lifecycle !== 'purged' && item.readable && [item.rawArtifact, item.normalizedArtifact].some((entry) => entry?.sha256 === sha256));
      if (readable) artifact = [readable.rawArtifact, readable.normalizedArtifact].find((entry) => entry?.sha256 === sha256) ?? null;
      else if (library.items.some((item) => item.lifecycle === 'purged' && [item.rawSha256, item.normalizedSha256].includes(sha256))) fail('IMAGE_PURGED');
    }
    if (!artifact) fail('PROJECT_ARTIFACT_NOT_FOUND');
    const bytes = this.kernel.readPinnedArtifact(artifact);
    return { handled: true, status: 200, binary: { bytes, mediaType: artifact.mediaType, filename: null } };
  }

  identityImage(projectId) {
    this.host.openProject(projectId);
    const record = this.identityRepository.readMaster(projectId);
    const master = record ? parseCharacterIdentityMaster(record.payload) : null;
    if (!master?.normalizedArtifact || master.referenceResponsibility !== 'user-reference') fail('IDENTITY_IMAGE_NOT_FOUND');
    const bytes = this.kernel.readPinnedArtifact(master.normalizedArtifact);
    if (hashBytes(bytes) !== master.normalizedArtifact.sha256) fail('IDENTITY_IMAGE_INTEGRITY_INVALID');
    return { handled: true, status: 200, binary: { bytes, mediaType: 'image/png', filename: null } };
  }

  frameCaptureImage(projectId, revision) {
    this.host.openProject(projectId);
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const match = (snapshot.index?.recordRefs ?? [])
      .filter((entry) => entry.entityType === 'ProjectFrameCaptureRevision')
      .map((entry) => this.kernel.readRecord(entry).payload)
      .find((entry) => entry.revision === revision);
    if (!match) fail('PROJECT_FRAME_CAPTURE_NOT_FOUND');
    const capture = parseProjectFrameCaptureRevisionV2(match);
    const bytes = this.kernel.readPinnedArtifact(capture.artifacts.color);
    if (hashBytes(bytes) !== capture.artifacts.color.sha256) fail('PROJECT_FRAME_CAPTURE_INTEGRITY_INVALID');
    return { handled: true, status: 200, binary: { bytes, mediaType: 'image/png', filename: null } };
  }

  zip(projectId) {
    this.host.openProject(projectId);
    const record = this.directoryWriter.readCurrent(projectId);
    if (!record?.zipSha256 || !record.zipByteLength) fail('PROJECT_ZIP_NOT_FOUND');
    const target = path.resolve(this.exportRoot, `${record.packageName}.zip`);
    const relative = path.relative(this.exportRoot, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(target) || fs.lstatSync(target).isSymbolicLink()) fail('PROJECT_ZIP_NOT_FOUND');
    const bytes = fs.readFileSync(target);
    if (bytes.length !== record.zipByteLength || hashBytes(bytes) !== record.zipSha256) fail('PROJECT_ZIP_INTEGRITY_INVALID');
    return { handled: true, status: 200, binary: { bytes, mediaType: 'application/zip', filename: `${record.packageName}.zip` } };
  }

  commitPlan(projectId, commandId, imageExecution = 'offline-test-adapter', sessionHash = null, requestedProviderSelection = null, generationBackground = undefined, requestedTaskPromptOverrides = undefined, requestedWeaponImageInputs = undefined, referenceArtifacts = []) {
    const opened = this.host.openProject(projectId);
    const previousPlan = savedPlanRecord(this.kernel, projectId);
    const background = generationBackground ?? previousPlan?.payload.generationBackground ?? (previousPlan ? 'auto' : 'transparent');
    const taskPromptOverrides = requestedTaskPromptOverrides ?? previousPlan?.payload.taskPromptOverrides ?? [];
    const weaponImageInputs = requestedWeaponImageInputs ?? previousPlan?.payload.weaponImageInputs;
    const masterRecord = this.identityRepository.readMaster(projectId);
    if (!masterRecord) fail('IDENTITY_MASTER_MISSING');
    const master = parseCharacterIdentityMaster(masterRecord.payload);
    const profile = this.profiles.get(opened.draft.templateId);
    if (!profile) fail('PROJECT_TEMPLATE_NOT_READY');
    const frame = this.ensureFrameSelection(projectId, profile, commandId);
    const frameCatalog = currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision);
    const manualFramePresets = projectFramePresets(frameCatalog).filter((entry) => !profile.framePresets.some((preset) => preset.framePresetId === entry.framePresetId));
    const coverageProfile = profileWithCoverageTargets(profile, this.frameCoverageByTemplate.get(profile.templateId), frameCatalog);
    const overlay = currentOverlay(this.kernel, opened);
    // Existing v2/v3 projects retain their schema without implicit migration.
    const exactFrames = !previousPlan || previousPlan.payload.schemaVersion !== 'production-plan-2';
    const frozenRequirements = !previousPlan || previousPlan.payload.schemaVersion === 'production-plan-4';
    const requirementService = new ComponentRequirementSelectionService(this.kernel);
    const structures = new ComponentStructureService(this.kernel);
    const frameInputs = exactFrames ? frame.entries.map((entry) => {
      const capture = readFrameCaptureRevision(this.kernel, { projectId, templateId: profile.templateId, revision: entry.captureRevision });
      const generationReferences = readGenerationFrameReferences(this.kernel, projectId, capture);
      return { framePresetId: entry.framePresetId, profileRevision: profile.profileRevision, origin: capture.ownerKind === 'template' ? 'template' : frameCatalog?.candidates.find((candidate) => candidate.candidateId === entry.framePresetId)?.origin === 'system' ? 'system-project' : 'manual-project', sourceKind: 'frame-full', capture, ...(generationReferences?.profileRevision === profile.profileRevision ? { generationReferences } : {}) };
    }) : null;
    const operation = exactFrames || Boolean(master.normalizedArtifact) ? 'image-edit' : 'text-to-image';
    const selectedProjection = imageExecution === 'provider' && sessionHash ? this.resolveProviderProjection(sessionHash, operation, requestedProviderSelection ?? providerSelectionKey(this.preflightRepository.readSelection(projectId))) : null;
    const selection = selectedProjection ? createSelectionSnapshot(selectedProjection) : null;
    const generationContext = { execution: imageExecution, providerSelectionRevision: selection?.selectionRevision ?? null };
    const styles = new StyleLockService(this.kernel);
    // Initialize only during an explicit plan write; later poses and identity
    // edits retain this exact project reference and drawing policy.
    const styleLock = styles.read(projectId) ?? (frameInputs?.length ? styles.configure({ draftId: projectId, profile, expectedRevision: null, userOverrides: [], referenceRefs: [frameInputs[0].capture.artifacts.color] }) : null);
    const styleLockRevision = styleLock?.revision ?? null;
    if (frozenRequirements) {
      const existingRequirementIds = new Set(requirementService.list(projectId).map((entry) => entry.requirement.requirementId));
      const coverageRequirements = this.frameCoverageByTemplate.get(profile.templateId).requirements;
      for (const row of coverageRequirements.filter((entry) => !existingRequirementIds.has(entry.requirement.requirementId))) {
        const frameInput = frameInputs.find((entry) => entry.framePresetId === row.recommendedFramePresetId);
        requirementService.configure({
          draftId: projectId,
          profile,
          requirement: row.requirement,
          expectedSelectionRevision: null,
          inputPins: {
            profileRevision: profile.profileRevision,
            identityRevision: master.revision,
            styleLockRevision,
            frameCaptureRevision: frameInput?.capture.revision ?? null,
            generationBackground: background ?? 'auto',
            generationContextRevision: workspaceHash(generationContext),
          },
        });
      }
    }
    const requirementInputs = frozenRequirements ? requirementService.planInputs({ draftId: projectId, profileRevision: profile.profileRevision, identityRevision: master.revision, styleLockRevision, generationBackground: background ?? 'auto', generationContextRevision: workspaceHash(generationContext), frameInputs, previousPlan: previousPlan?.payload ?? null }) : null;
    for (const input of requirementInputs ?? []) {
      const structure = structures.read(profile.templateId, input.requirement.componentId);
      if (structure?.status !== 'reviewed' || structure.profileRevision !== profile.profileRevision) continue;
      structures.requireCurrent(profile, input.requirement, structure.revision);
      input.inputPins = { ...input.inputPins, componentStructureRevision: structure.revision };
      input.inputRevision = requirementInputRevision(input.requirement, input.inputPins);
    }
    if (requirementInputs && frameCatalog) {
      const templateCoverage = this.frameCoverageByTemplate.get(profile.templateId);
      const coverage = selectedFrameCoverage(templateCoverage, frameCatalog, new Set(frame.entries.map((entry) => entry.framePresetId))).plan;
      for (const input of requirementInputs) {
        const currentDefinition = templateCoverage.requirements.find((entry) => entry.requirement.requirementId === input.requirement.requirementId)?.requirement;
        if (!currentDefinition) continue;
        const owners = coverage.responsibilities.filter((entry) => entry.requirementIds.includes(input.requirement.requirementId));
        const owner = owners.find((entry) => frameInputs.some((frame) => frame.framePresetId === entry.candidateId && frame.capture.revision === input.inputPins.frameCaptureRevision)) ?? owners[0];
        const reference = frameInputs.find((entry) => entry.framePresetId === owner?.candidateId);
        // Project-local observation: do not rewrite the shared template requirement definition.
        input.requirement = currentDefinition;
        if (reference) {
          const { revision: _revision, ...definition } = currentDefinition;
          const observed = { ...definition, sourceStatus: 'observable', evidenceRefs: [...new Set([...definition.evidenceRefs, `project-frame:${reference.capture.revision}`])].sort() };
          input.requirement = { ...observed, revision: workspaceHash(observed) };
        }
        input.inputPins = { ...input.inputPins, frameCaptureRevision: reference?.capture.revision ?? null };
        input.inputRevision = requirementInputRevision(input.requirement, input.inputPins);
      }
    }
    const plan = compileProductionPlan({
      projectId,
      draftId: projectId,
      profile: coverageProfile,
      identityRevision: master.revision,
      identityStatus: master.status,
      identityHasImage: Boolean(master.normalizedArtifact),
      imageExecution,
      generationContext,
      styleLockRevision,
      styleReferenceCount: styleLock?.referenceRefs.length ?? 0,
      styleReferenceArtifactRefs: styleLock?.referenceRefs.map((entry) => entry.artifactRef) ?? [],
      identityReferenceArtifactRef: master.normalizedArtifact?.artifactRef ?? null,
      taskPromptOverrides: taskPromptOverrides.filter((entry) => entry.weaponReferenceRevision ? weaponImageInputs?.some((reference) => reference.revision === entry.weaponReferenceRevision) : frame.entries.some((selected) => selected.framePresetId === entry.framePresetId)),
      ...(weaponImageInputs ? { weaponImageInputs } : {}),
      workflowMode: opened.draft.mode,
      frameSelectionRevision: frame.revision,
      selectedFramePresetIds: frame.entries.map((entry) => entry.framePresetId),
      projectFramePresets: manualFramePresets,
      ...(frameInputs ? { frameInputs } : {}),
      ...(requirementInputs ? { requirementInputs } : {}),
      ...(background !== undefined ? { generationBackground: background } : {}),
      overlay,
    });
    if (previousPlan?.payload.planRevision === plan.planRevision && opened.draft.planHead) return plan;
    const preflight = runGenerationPreflight({ draftId: projectId, plan, selection });
    const feeBatch = selection && preflight.status === 'ready' && preflight.summary.providerTasks > 0 ? createFeeBatch({ draftId: projectId, plan, preflight, selection }) : null;
    this.planRepository.commit(`${commandId}-plan`, plan, undefined, requirementService.planSelectionUpdates(plan), { selection, preflight, feeBatch }, referenceArtifacts);
    if (!frozenRequirements) requirementService.synchronizePlan(plan, profile, previousPlan?.payload ?? null);
    return plan;
  }

  initialOrCurrentImageExecution(existingPlanRecord, sessionHash) {
    const projection = sessionHash ? this.resolveProviderProjection(sessionHash, 'image-edit') : null;
    return resolveDefaultGenerationRoute({
      discovery: sessionHash ? 'complete' : 'failed',
      candidates: projection ? [{ providerId: projection.providerId, exactRemoteModelId: projection.exactRemoteModelId, callable: projection.adapterStatus === 'implemented' }] : [],
      existing: existingPlanRecord ? { route: currentImageExecution(existingPlanRecord) } : null,
    }).route;
  }

  ensureFrameSelection(projectId, profile, commandId) {
    const current = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProjectFrameSelectionRevision', entityId: projectFrameSelectionEntityId(projectId), scopeId: projectId });
    const { binding } = this.resolveFrameSource(profile);
    const boundFrameIds = new Set(binding.entries.map((entry) => entry.framePresetId));
    const manualFrames = projectFramePresets(currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision));
    const manualFrameIds = new Set(manualFrames.map((entry) => entry.framePresetId));
    const relevantFrameIds = new Set([...profile.framePresets, ...manualFrames].filter((preset) => preset.strategy === 'verified-manual-project-frame' || preset.targetComponentIds.some((componentId) => profile.deliveryComponents.some((component) => component.componentId === componentId && component.requirement !== 'diagnostic-only'))).map((entry) => entry.framePresetId));
    if (current) {
      const parsed = parseProjectFrameSelectionRevisionV1(current.payload);
      if (parsed.profileRevision === profile.profileRevision && parsed.entries.every((entry) => relevantFrameIds.has(entry.framePresetId) && (entry.source === 'project-override' && (manualFrameIds.has(entry.framePresetId) || profile.framePresets.some((preset) => preset.framePresetId === entry.framePresetId)) || boundFrameIds.has(entry.framePresetId)))) return parsed;
    }
    const catalog = currentProjectFrameCatalog(this.kernel, projectId, profile.profileRevision);
    const recommended = new Set(this.frameCoverageByTemplate.get(profile.templateId).selectedFramePresetIds);
    const projectEntries = (catalog?.candidates ?? []).filter((entry) => entry.captureRevision && entry.coveredComponentIds?.length).map((entry) => ({ framePresetId: entry.candidateId, source: 'project-override', captureRevision: entry.captureRevision }));
    const overridden = new Set(projectEntries.map((entry) => entry.framePresetId));
    const core = projectFrameSelectionV2Core({ current: null, projectId, profile, entries: [...binding.entries.filter((entry) => relevantFrameIds.has(entry.framePresetId) && recommended.has(entry.framePresetId) && !overridden.has(entry.framePresetId)).map((entry) => ({ framePresetId: entry.framePresetId, source: 'template', captureRevision: entry.selectedCaptureRevision })), ...projectEntries].sort((a, b) => a.framePresetId.localeCompare(b.framePresetId, 'en')), referenceMode: 'system', selectionOrigin: 'default', recommendationRevision: frameSearchRequirementsRevision(this.frameCoverageByTemplate.get(profile.templateId).requirements) });
    const selection = parseProjectFrameSelectionRevisionV1({ ...core, revision: workspaceHash(core) });
    this.commitFrameSelection(projectId, `${commandId}-frame-selection`, selection);
    return selection;
  }

  installPreparedGenerationReferences(projectId, profile, commandId) {
    const selected = this.frameCoverageByTemplate.get(profile.templateId).selectedFramePresetIds;
    const { binding } = this.resolveFrameSource(profile);
    const records = [];
    const artifacts = new Map();
    const missingFramePresetIds = [];
    for (const framePresetId of selected) {
      const bound = binding.entries.find((entry) => entry.framePresetId === framePresetId);
      const bundle = this.preparedGenerationReferences.get(`${profile.templateId}\0${framePresetId}`);
      if (!bound || !bundle) {
        missingFramePresetIds.push(framePresetId);
        continue;
      }
      const capture = readFrameCaptureRevision(this.kernel, { projectId, templateId: profile.templateId, revision: bound.selectedCaptureRevision });
      const prepared = prepareGenerationFrameReferences({ kernel: this.kernel, profile, projectId, capture, bundle });
      const current = readCurrentRoleProductionRecord(this.kernel, { entityType: 'GenerationFrameReferences', entityId: prepared.value.bundleId, scopeId: projectId });
      if (current?.payload.revision === prepared.value.revision) continue;
      records.push({ entityType: 'GenerationFrameReferences', entityId: prepared.value.bundleId, payload: prepared.value });
      for (const artifact of prepared.artifacts) artifacts.set(hashBytes(artifact.bytes), artifact);
    }
    if (!records.length) return { installed: 0, missingFramePresetIds, realOrExternalProviderRequests: 0 };
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    commitRoleProductionRecords(this.kernel, { commandId, scopeId: projectId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, records, artifacts: [...artifacts.values()], now: new Date().toISOString() });
    return { installed: records.length, missingFramePresetIds, realOrExternalProviderRequests: 0 };
  }

  commitFrameSelection(projectId, commandId, selection, capture = null, extraRecords = []) {
    const current = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProjectFrameSelectionRevision', entityId: selection.selectionId, scopeId: projectId });
    const opened = this.host.openProject(projectId);
    if (opened.draft.status === 'cancelled') fail('PROJECT_FRAME_NOT_ACTIVE');
    if (!capture && !extraRecords.length && current?.payload.revision === selection.revision) return;
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const draft = opened.draft;
    // A saved input is recoverable even if subsequent plan compilation fails.
    // It must never leave the old plan authorized to run against new inputs.
    commitRoleProductionRecords(this.kernel, { commandId, scopeId: projectId, expectedHeadRevisionId: snapshot.head?.headRevisionId ?? null, records: [
      ...(capture ? [{ entityType: 'ProjectFrameCaptureRevision', entityId: capture.revision.captureRevisionId, payload: capture.revision }] : []),
      ...extraRecords,
      { entityType: 'ProjectFrameSelectionRevision', entityId: selection.selectionId, payload: selection },
      ...(draft.planHead ? [{ entityType: 'ProductionDraft', entityId: projectId, payload: parseProductionDraft({ ...draft, planHead: null, currentStage: draft.identityMasterHead ? 'identity-resolved' : 'created', status: 'active', workspaceRevision: snapshot.current.workspaceRootSha256 }) }] : []),
    ], artifacts: capture ? (capture.artifacts ?? [{ bytes: capture.bytes, mediaType: 'image/png' }]) : [], now: new Date().toISOString() });
  }

  projectView(opened) {
    const draft = opened.draft;
    const specRecord = this.identityRepository.readSpec(draft.draftId);
    const masterRecord = this.identityRepository.readMaster(draft.draftId);
    const planRecord = draft.planHead ? readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProductionPlan', entityId: draft.planHead.entityId, scopeId: draft.draftId }) : null;
    const spec = specRecord ? parseIdentitySpec(specRecord.payload) : null;
    const master = masterRecord ? parseCharacterIdentityMaster(masterRecord.payload) : null;
    const plan = planRecord ? parseProductionPlan(planRecord.payload) : null;
    const currentPreflight = plan ? this.preflightRepository.readPreflight(draft.draftId) : null;
    const preflight = currentPreflight?.planRevision === plan?.planRevision ? currentPreflight : null;
    const currentSelection = plan ? this.preflightRepository.readSelection(draft.draftId) : null;
    const selection = preflight?.selectionRevision && currentSelection?.selectionRevision === preflight.selectionRevision ? currentSelection : null;
    const currentFee = plan ? this.preflightRepository.readFeeBatch(draft.draftId) : null;
    const fee = selection && currentFee?.planRevision === plan?.planRevision && currentFee.selectionRevision === selection.selectionRevision ? currentFee : null;
    const profile = this.profiles.get(draft.templateId);
    const runs = this.taskRuns.list().map((entry) => entry.taskRun).filter((run) => plan && run.scope.kind === 'production' && run.scope.production.projectId === draft.draftId && run.scope.production.draftId === draft.draftId && run.scope.production.planBasisRevision === plan.planBasisRevision);
    const currentSummary = this.summary.readCurrent(draft.draftId);
    const summary = plan && currentSummary?.inputHeads.planRevision === plan.planRevision ? currentSummary : null;
    const deliverableSummaryEntries = summary?.entries.filter((entry) => entry.requirement !== 'diagnostic-only') ?? [];
    const deliverableSummaryTotals = summary ? countSummaryEntries(deliverableSummaryEntries) : null;
    const currentSnapshot = this.snapshots.readCurrent(draft.draftId);
    const snapshot = summary && currentSnapshot?.inputHeads.planRevision === plan?.planRevision && currentSnapshot.inputHeads.summaryRevision === summary.revision ? currentSnapshot : null;
    const exportRecord = this.directoryWriter.readCurrent(draft.draftId);
    const structures = new ComponentStructureService(this.kernel);
    const componentNames = new Map((profile?.deliveryComponents ?? []).map((entry) => {
      const reviewed = structures.read(profile.templateId, entry.componentId);
      return [entry.componentId, reviewed?.status === 'reviewed' && reviewed.profileRevision === profile.profileRevision ? reviewed.meaning.part : entry.name];
    }));
    const frameSelectionRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ProjectFrameSelectionRevision', entityId: projectFrameSelectionEntityId(draft.draftId), scopeId: draft.draftId });
    const frameSelection = frameSelectionRecord ? parseProjectFrameSelectionRevisionV1(frameSelectionRecord.payload) : null;
    const frameCatalog = profile ? currentProjectFrameCatalog(this.kernel, draft.draftId, profile.profileRevision) : null;
    const frameWorkspace = profile ? frameWorkspaceView(profile, frameSelection, draft.draftId, this.resolveFrameSource(profile).binding, frameCatalog, this.frameCoverageByTemplate.get(profile.templateId)) : null;
    if (frameWorkspace) {
      for (const component of frameWorkspace.components) component.name = componentNames.get(component.componentId) ?? component.name;
      for (const frame of [...frameWorkspace.presets, ...frameWorkspace.unavailablePresets]) frame.targetComponentNames = frame.targetComponentIds.map((id) => componentNames.get(id) ?? id);
      const records = this.kernel.read('production', roleProductionAggregateId('production', draft.draftId)).index?.recordRefs ?? [];
      for (const frame of frameWorkspace.presets.filter((entry) => entry.source === 'project-override')) {
        const source = records.filter((ref) => ref.entityType === 'ProjectFrameCaptureRevision').map((ref) => this.kernel.readRecord(ref).payload).find((payload) => payload.revision === frame.captureRevision);
        if (source) { frame.animation = source.captureSpec.animationName; frame.timeMicros = source.captureSpec.timeMicros; frame.displayTimeMs = source.captureSpec.timeMicros / 1000; }
      }
    }
    const componentRequirements = new ComponentRequirementSelectionService(this.kernel).project(draft.draftId);
    const diagnostics = new ComponentDiagnosticService(this.kernel).list(draft.draftId);
    const repairPlans = new RepairPlanService(this.kernel).list(draft.draftId);
    const componentByRequirement = new Map(componentRequirements.entries.map((entry) => [entry.requirementId, entry.componentId]));
    const inspectedComponents = new Map((profile?.deliveryComponents ?? []).map((component) => [component.componentId, { componentId: component.componentId, name: componentNames.get(component.componentId) ?? component.name, requirement: component.requirement, status: 'missing', issueCodes: [], actions: [] }]));
    for (const entry of summary?.entries ?? []) inspectedComponents.set(entry.componentId, { ...entry, name: componentNames.get(entry.componentId) ?? entry.componentId });
    const components = [...inspectedComponents.values()].map((entry) => ({
      componentId: entry.componentId, name: entry.name, requirement: entry.requirement, status: entry.status, issueCodes: entry.issueCodes, actions: entry.actions,
      resultRevision: entry.current?.revisionId ?? null,
      sharedResult: ['WeaponRevision', 'EffectRevision'].includes(entry.current?.entityType),
      previews: this.componentArtifacts(draft.draftId, entry).map((item) => ({ path: item.relativePath, sha256: item.artifact.sha256, url: `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${item.artifact.sha256}` })),
      framePresetIds: frameWorkspace?.presets.filter((frame) => frame.targetComponentIds.includes(entry.componentId)).map((frame) => frame.framePresetId) ?? [],
      evidence: this.componentEvidence(draft.draftId, entry, componentRequirements.entries),
    }));
    const basePlanView = plan ? planView(plan, profile, preflight, selection, fee) : null;
    const projectedPlan = basePlanView;
    if (frameWorkspace) {
      frameWorkspace.referenceObjects = templateReferenceObjects(profile);
      frameWorkspace.referenceComponents = profile.deliveryComponents.map(({ componentId, useIds }) => ({ componentId, useIds }));
      for (const frame of frameWorkspace.presets) {
        const image = plan?.tasks.find((entry) => entry.imageTaskSpec?.outputScope?.kind === 'full-character-frame' && resolvePlanFrameInput(plan, entry.task.taskId)?.framePresetId === frame.framePresetId);
        if (image) frame.characterTargetComponentIds = [...image.targetComponentIds];
      }
      for (const frame of frameWorkspace.presets.filter((entry) => entry.captureRevision)) {
        const capture = readFrameCaptureRevision(this.kernel, { projectId: draft.draftId, templateId: profile.templateId, revision: frame.captureRevision });
        const references = readGenerationFrameReferences(this.kernel, draft.draftId, capture);
        frame.captureSpec = capture.captureSpec;
        frame.generationReference = references?.profileRevision === profile.profileRevision ? { revision: references.revision,
          previewUrl: `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${references.character.artifact.sha256}`,
          weapons: references.weapons.map((weapon) => ({ ...weapon, previewUrl: weapon.artifact ? `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${weapon.artifact.sha256}` : null })) } : null;
      }
      const preparedSources = this.runtime.runtimeInputs.captureSource.templates.find((entry) => entry.templateId === profile.templateId)?.captures ?? [];
      frameWorkspace.resourceIssues = frameWorkspace.presets.flatMap((frame) => {
        const source = preparedSources.find((entry) => entry.framePresetId === frame.framePresetId);
        if (!source || frame.source === 'project-override') return [];
        if (!frame.available) return [{ framePresetId: frame.framePresetId, reasonCode: 'PREPARED_CAPTURE_UNAVAILABLE' }];
        return source.generationReferences && !frame.generationReference ? [{ framePresetId: frame.framePresetId, reasonCode: 'PREPARED_GENERATION_REFERENCE_UNAVAILABLE' }] : [];
      });
      // The active plan is authoritative immediately after a new weapon image is
      // added. The next explicit frame-plan save folds the same revisions into
      // ProjectFrameSelectionRevision; a cleared plan falls back to that saved
      // selection so historical images remain visible but unselected.
      const selectedWeapons = new Set(plan
        ? (plan.weaponImageInputs ?? []).map((entry) => entry.revision)
        : frameSelection?.schemaVersion === 'project-frame-selection-revision-2'
          ? frameSelection.selectedWeaponReferenceRevisions
          : []);
      frameWorkspace.weaponObjects = templateReferenceObjects(profile).map((weapon) => ({ objectId: weapon.objectId, weaponId: weapon.weaponId, name: weapon.name, requirementIds: (plan?.requirementInputs ?? []).filter((entry) => weapon.componentIds.includes(entry.requirement.componentId)).map((entry) => entry.requirement.requirementId) }));
      frameWorkspace.templateWeaponReferences = templateWeaponReferenceCandidates(profile).map(({ assetPath: _assetPath, ...entry }) => ({ ...entry, previewUrl: `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/template-weapons/${entry.componentId}`, alreadyAdded: savedWeaponImageReferences(this.kernel, draft.draftId, profile.profileRevision).some((reference) => reference.weaponId === entry.weaponId && reference.referenceArtifact.sha256 === entry.sha256) }));
      frameWorkspace.weaponReferences = savedWeaponImageReferences(this.kernel, draft.draftId, profile.profileRevision).map((entry) => ({ revision: entry.revision, weaponId: entry.weaponId, sourceLabel: entry.sourceLabel, requirementIds: entry.requirementIds, selected: selectedWeapons.has(entry.revision), previewUrl: `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${entry.referenceArtifact.sha256}` }));
    }
    const previewArtifact = this.currentProjectPreviewArtifact(draft.draftId, snapshot, plan?.planRevision ?? null);
    const metadata = this.readProjectMetadata(draft.draftId);
    const styleLock = new StyleLockService(this.kernel).read(draft.draftId);
    const runViews = runs.map((run) => ({
      taskRunId: run.taskRunId,
      taskId: run.taskId,
      taskKind: run.taskKind,
      state: run.state,
      control: run.control,
      attemptCount: run.attempts.length,
      maxAttempts: run.maxAttempts,
      retryAvailable: roleProductionTaskRunRetryAvailable(run),
      providerReauthorizationRequired: roleProductionTaskRunProviderReauthorizationRequired(run),
      recoveryActions: roleProductionTaskRunRecoveryActions(run),
      providerIssued: run.events.some((event) => event.type === 'provider-issued'),
      quarantinedCount: run.quarantinedResults.length,
      lateResult: run.events.some((event) => event.type === 'late-result-quarantined'),
      unknownObserved: run.events.some((event) => event.type === 'unknown'),
      currentResultRef: run.currentResultRef,
      pinnedResultRef: run.pinnedResultRef,
      updatedAt: run.updatedAt,
      generationInput: generationInputView(plan, plan?.tasks.find((entry) => entry.task.taskId === run.taskId) ?? null, profile, spec, master, styleLock, selection),
    })).sort((left, right) => left.taskId.localeCompare(right.taskId, 'en'));
    return {
      projectId: draft.draftId,
      draftHead: opened.recordRevisionId,
      templateId: draft.templateId,
      displayName: metadata?.displayName ?? `${profile?.displayName ?? draft.templateId} 项目`,
      updatedAt: latestTime(metadata?.createdAt, this.host.findCatalogEntry(draft.draftId)?.updatedAt),
      previewUrl: previewUrl(draft.templateId, profile?.profileRevision),
      mode: draft.mode,
      status: draft.status,
      currentStage: draft.currentStage,
      currentTaskKey: taskForStage(draft.currentStage),
      binding: {
        ...opened.binding,
        maskedDetail: opened.binding.status === 'stale' ? '模板资料与项目固定版本不一致。' : null,
        recoveryActions: opened.binding.status === 'stale' ? ['recover-profile-binding'] : [],
      },
      identity: {
        status: master?.status ?? 'not-created',
        prompt: spec?.prompt ?? '',
        negativePrompt: spec?.negativePrompt ?? '',
        templateStructureReference: true,
        templateStyleReference: true,
        localReference: Boolean(master?.normalizedArtifact),
        localPreviewUrl: master?.normalizedArtifact && master.referenceResponsibility === 'user-reference' ? `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/identity/current.png` : null,
        sourceMode: spec?.sourceMode ?? 'none',
        sourceLabel: spec?.references[0]?.provenance.sourceLabel ?? null,
        responsibilities: spec?.references[0]?.responsibilities ?? [],
        identityRevision: master?.revision ?? null,
        modelReferenceCapability: 'unknown',
        actuallySentToModel: runs.some((run) => run.taskKind === 'generate-image' && run.events.some((event) => event.type === 'provider-issued')),
      },
      plan: projectedPlan ? { ...projectedPlan, sourceBindingStatus: plan.schemaVersion !== 'production-plan-2' ? 'exact-capture' : 'legacy-unverified', requirementBindingStatus: plan.schemaVersion === 'production-plan-4' ? 'frozen' : 'legacy-unfrozen', requirementOwners: plan.requirementOwners ?? [], frameInputs: (plan.frameInputs ?? []).map((entry) => ({ framePresetId: entry.framePresetId, captureRevision: entry.capture.revision, captureSpecHash: entry.capture.captureSpec.captureSpecHash, colorSha256: entry.capture.artifacts.color.sha256, origin: entry.origin, sourceKind: entry.sourceKind, generationReference: entry.generationReferences ? { revision: entry.generationReferences.revision, characterSha256: entry.generationReferences.character.artifact.sha256, sourceColorSha256: entry.generationReferences.sourceColorSha256 } : null })), generationBackground: plan.generationBackground ?? 'auto', frameSelection: frameSelection ? { revision: frameSelection.revision, entries: frameSelection.entries, ...(frameSelection.schemaVersion === 'project-frame-selection-revision-2' ? { referenceMode: frameSelection.referenceMode, selectionOrigin: frameSelection.selectionOrigin, recommendationRevision: frameSelection.recommendationRevision, selectedWeaponReferenceRevisions: frameSelection.selectedWeaponReferenceRevisions } : {}) } : null } : null,
      frameWorkspace,
      components,
      componentRequirements,
      styleLock: { ...new StyleLockService(this.kernel).project(draft.draftId), referencePreviews: (styleLock?.referenceRefs ?? []).map((entry) => ({ sha256: entry.sha256, previewUrl: `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${entry.sha256}` })) },
      diagnostics: {
        status: diagnostics.length ? 'current' : 'not-available',
        entries: diagnostics.map((entry) => ({
          diagnosticId: entry.diagnosticId,
          requirementId: entry.requirementId,
          componentId: componentByRequirement.get(entry.requirementId) ?? null,
          revision: entry.revision,
          fact: entry.fact,
          decision: entry.decision,
          reasonCode: entry.reasonCode,
          recommendation: entry.recommendation,
          blocking: false,
          userCorrected: Boolean(entry.userCorrection),
        })),
      },
      repairPlans: { executionBinding: 'module-validated', diagnosticBinding: diagnostics.length ? 'current' : 'not-available', entries: repairPlans },
      production: {
        taskRuns: runViews,
        total: runViews.length,
        queued: runViews.filter((run) => run.state === 'planned' || run.state === 'queued').length,
        running: runViews.filter((run) => run.state === 'running').length,
        succeeded: runViews.filter((run) => run.state === 'succeeded').length,
        failed: runViews.filter((run) => run.state === 'failed').length,
        cancelled: runViews.filter((run) => run.state === 'cancelled').length,
        terminal: runViews.filter((run) => ['succeeded', 'failed', 'unknown', 'cancelled'].includes(run.state)).length,
        paused: runViews.filter((run) => run.control === 'paused' || run.control === 'pause-requested').length,
        unknown: runViews.filter((run) => run.state === 'unknown' || run.unknownObserved).length,
        late: runViews.filter((run) => run.lateResult || run.quarantinedCount > 0).length,
        currentObject: ['export-preparable', 'exported'].includes(draft.currentStage) ? null : currentProductionTask(plan, runViews),
        imageTasks: this.imageTaskViews(draft.draftId, plan, runs),
        previewUrl: previewArtifact ? `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/artifacts/${previewArtifact.artifact.sha256}` : previewUrl(draft.templateId, profile?.profileRevision),
        previewSource: previewArtifact?.source ?? 'template-reference-fallback',
        previewIsFallback: !previewArtifact,
        previewIsStale: previewArtifact?.stale ?? false,
      },
      results: summary ? {
        status: deliverableSummaryEntries.every((entry) => entry.status === 'available') ? 'complete' : 'partial',
        totals: deliverableSummaryTotals,
        attention: deliverableSummaryEntries.filter((entry) => entry.status !== 'available').map((entry) => ({ componentId: entry.componentId, name: componentNames.get(entry.componentId) ?? '未命名部件', status: entry.status, issueCodes: entry.issueCodes, actions: entry.actions, operation: this.objectOperationView(draft.draftId, entry.componentId, profile) })),
        details: { revision: summary.revision, coverageRevision: summary.inputHeads.coverageRevision },
      } : null,
      delivery: snapshot ? {
        packageStatus: snapshot.packageStatus,
        counts: snapshot.counts,
        zipAvailable: Boolean(exportRecord?.zipSha256),
        zipUrl: exportRecord?.zipSha256 ? `${API_PREFIX}/projects/${encodeURIComponent(draft.draftId)}/exports/current.zip` : null,
        directoryPickerSupported: null,
        details: { snapshotRevision: snapshot.revision, manifestSha256: exportRecord?.manifestSha256 ?? null, receiptSha256: exportRecord?.receiptSha256 ?? null, directoryTreeSha256: exportRecord?.directoryTreeSha256 ?? null, zipSha256: exportRecord?.zipSha256 ?? null },
      } : null,
      unavailableFields: [],
    };
  }

  imageTaskViews(projectId, plan, runs) {
    if (!plan) return [];
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const results = (snapshot.index?.currentRecordHeads ?? []).filter((ref) => ref.entityType === 'ImageTaskResult').map((ref) => parseImageTaskResult(this.kernel.readRecord(ref).payload));
    const normalizedImages = (snapshot.index?.currentRecordHeads ?? []).filter((ref) => ref.entityType === 'NormalizedProductionImage').map((ref) => parseNormalizedProductionImage(this.kernel.readRecord(ref).payload));
    return plan.tasks.filter((entry) => entry.imageTaskSpec).map((entry) => {
      const frame = resolvePlanFrameInput(plan, entry.task.taskId);
      const run = runs.find((value) => value.taskId === entry.task.taskId && value.scope.production.nodeSemanticKey === entry.task.scope.nodeSemanticKey);
      const result = results.find((value) => value.taskId === entry.task.taskId && value.planRevision === plan.planRevision && value.taskRunId === run?.taskRunId && value.attemptId === run?.currentAttemptId && (!run.pinnedResultRef || run.pinnedResultRef === run.currentResultRef));
      const artifact = result?.status === 'succeeded' ? result.rawArtifact : null;
      if (artifact) this.kernel.readPinnedArtifact(artifact);
      const normalized = artifact ? normalizedImages.find((image) => image.taskId === entry.task.taskId && image.planRevision === plan.planRevision && image.inputHead.rawArtifactSha256 === artifact.sha256) : null;
      const history = results.filter(value => value.taskId === entry.task.taskId && value.planRevision === plan.planRevision && value.taskRunId === run?.taskRunId && value.status === 'succeeded' && value.rawArtifact).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).map(value => {
        this.kernel.readPinnedArtifact(value.rawArtifact);
        return { resultRevision: value.resultRevision, sha256: value.rawArtifact.sha256, source: value.source, receivedAt: value.receivedAt, current: value.resultRevision === result?.resultRevision, previewUrl: `${API_PREFIX}/projects/${encodeURIComponent(projectId)}/artifacts/${value.rawArtifact.sha256}` };
      });
      return { taskId: entry.task.taskId, framePresetId: frame?.framePresetId ?? null, animation: frame?.capture.captureSpec.animationName ?? null, timeMicros: frame?.capture.captureSpec.timeMicros ?? null,
        taskRunId: run?.taskRunId ?? null, history,
        outputKind: entry.imageTaskSpec.outputScope?.kind === 'full-weapon' ? 'full-weapon' : 'full-character-frame', state: run?.state ?? 'planned', resultRevision: result?.resultRevision ?? null,
        source: result?.source ?? null, adapterId: result?.responseMetadata.adapterId ?? null, resultSha256: artifact?.sha256 ?? null,
        generationBackground: plan.generationBackground ?? 'auto', alphaStats: normalized?.pixels.alphaStats ?? null,
        previewUrl: artifact ? `${API_PREFIX}/projects/${encodeURIComponent(projectId)}/artifacts/${artifact.sha256}` : null,
        referenceSha256: frame?.generationReferences?.character.artifact.sha256 ?? frame?.capture.artifacts.color.sha256 ?? entry.imageTaskSpec.outputScope?.referenceArtifact?.sha256 ?? null };
    });
  }

  currentProjectPreviewArtifact(projectId, snapshot, planRevision) {
    const projectSnapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const priorities = [
      ['ProductionImage', 'production-image'],
      ['PublishedComponentRevision', 'component-result'],
      ['SpecialAssetArtifactRevision', 'special-result'],
      ['WeaponRevision', 'weapon-result'],
      ['EffectRevision', 'effect-result'],
    ];
    for (const [entityType, source] of priorities) {
      const heads = [...(projectSnapshot.index?.currentRecordHeads ?? [])].filter((ref) => ref.entityType === entityType);
      heads.sort((a, b) => Number(payloadBelongsToPlan(this.kernel.readRecord(b).payload, planRevision)) - Number(payloadBelongsToPlan(this.kernel.readRecord(a).payload, planRevision)));
      for (const ref of heads) {
        if (ref.entityType !== entityType) continue;
        const payload = this.kernel.readRecord(ref).payload;
        // ProductionImage also contains reference pointers in outputScope. They
        // are input evidence, never candidates for the current result preview.
        const normalized = entityType === 'ProductionImage' && payload.rawArtifact?.mediaType !== 'image/png'
          ? projectSnapshot.index.currentRecordHeads.filter((entry) => entry.entityType === 'NormalizedProductionImage').map((entry) => parseNormalizedProductionImage(this.kernel.readRecord(entry).payload)).find((entry) => entry.inputHead.productionImageRevision === payload.revision)
          : null;
        const found = entityType === 'ProductionImage' ? firstPngArtifact(normalized?.normalizedArtifact ?? payload.rawArtifact) : firstPngArtifact(payload);
        if (found) {
          const templateId = this.host.openProject(projectId).draft.templateId;
          const stale = !planRevision || readProductionDependencyState(this.kernel, { draftId: projectId, templateId }).stale.stale.some((entry) => entry.entityType === entityType && entry.revisionId === payload.revision);
          return { artifact: found, source, stale };
        }
      }
    }
    const exported = snapshot?.inputHeads?.planRevision === planRevision ? snapshot.artifacts.find((entry) => entry.sourceEntityType !== 'TemplateFrameCaptureRevision' && entry.artifact.mediaType === 'image/png') : null;
    return exported ? { artifact: exported.artifact, source: 'export-result' } : null;
  }

  componentArtifacts(projectId, entry) {
    if (entry.status !== 'available' || !entry.current?.revisionId) return [];
    return this.snapshots.artifactsFor(projectId, entry.componentId, entry.current.entityType, entry.current.entityId, entry.current.revisionId, false).filter((item) => item.artifact.mediaType === 'image/png');
  }

  componentEvidenceSources(projectId, entry) {
    if (entry.current?.entityType !== 'PublishedComponentRevision' || !entry.current.entityId) return null;
    const publishedRecord = readCurrentRoleProductionRecord(this.kernel, { entityType: 'PublishedComponentRevision', entityId: entry.current.entityId, scopeId: projectId });
    if (!publishedRecord) return null;
    const published = parsePublishedComponentRevision(publishedRecord.payload);
    const snapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const findByRevision = (entityType, revision) => (snapshot.index?.currentRecordHeads ?? [])
      .filter((ref) => ref.entityType === entityType)
      .map((ref) => this.kernel.readRecord(ref).payload)
      .find((payload) => payload.revision === revision) ?? null;
    const normalizedPayload = findByRevision('NormalizedProductionImage', published.sourceHeads.normalizedImageRevision);
    const maskPayload = findByRevision('ComponentMaskRevision', published.sourceHeads.componentMaskRevision);
    return {
      normalized: normalizedPayload ? parseNormalizedProductionImage(normalizedPayload) : null,
      mask: maskPayload ? parseComponentMaskRevision(maskPayload) : null,
    };
  }

  componentEvidence(projectId, entry, requirementEntries) {
    const selectionRows = requirementEntries.filter((row) => row.componentId === entry.componentId);
    const selectionState = selectionRows.some((row) => row.pinnedRevision) ? 'user-pinned' : 'current-unreviewed';
    if (entry.current?.entityType !== 'PublishedComponentRevision' || !entry.current.entityId) {
      const hasSpecialResult = Boolean(entry.current?.entityType);
      return { status: hasSpecialResult ? 'not-applicable' : 'unavailable', selectionState: hasSpecialResult ? 'not-applicable' : selectionState, requirementIds: selectionRows.map((row) => row.requirementId), sourceImage: null, mask: null };
    }
    const { normalized, mask } = this.componentEvidenceSources(projectId, entry) ?? {};
    const artifactUrl = (sha256) => `${API_PREFIX}/projects/${encodeURIComponent(projectId)}/artifacts/${sha256}`;
    return {
      status: normalized && mask ? 'linked' : 'partial',
      selectionState,
      requirementIds: selectionRows.map((row) => row.requirementId),
      sourceImage: normalized ? { taskId: normalized.taskId, revision: normalized.revision, sha256: normalized.sourceArtifact.sha256, mediaType: normalized.sourceArtifact.mediaType, url: artifactUrl(normalized.sourceArtifact.sha256) } : null,
      mask: mask ? { revision: mask.revision, sha256: mask.maskArtifact.sha256, strategy: mask.strategy, url: artifactUrl(mask.maskArtifact.sha256) } : null,
    };
  }

  objectOperationView(projectId, componentId, profile) {
    const projectSnapshot = this.kernel.read('production', roleProductionAggregateId('production', projectId));
    const special = profile?.specialPartRules.rules.find((entry) => entry.componentId === componentId);
    const weapon = profile?.weaponProfiles.find((entry) => entry.componentIds.includes(componentId));
    const effect = profile?.effectRules.find((entry) => entry.componentIds.includes(componentId));
    const result = {
      kind: weapon ? 'weapon' : effect ? 'effect' : special ? 'special' : 'ordinary',
      objectId: weapon?.weaponId ?? effect?.effectId ?? componentId,
      componentIds: weapon?.componentIds ?? effect?.componentIds ?? [componentId],
      frameSourceRefs: effect?.orderedSourceRefs ?? [],
      taskId: null, detectionRevision: null, candidateIds: [], selectedCandidateId: null, maskRevision: null, cropRevision: null, resultEntityType: null, resultRevision: null,
      segments: [],
    };
    for (const ref of projectSnapshot.index?.currentRecordHeads ?? []) {
      const payload = this.kernel.readRecord(ref).payload;
      if (ref.entityType === 'ComponentDetectionRevision') {
        const state = payload.componentStates?.find?.((entry) => entry.componentId === componentId);
        if (state) { result.taskId = payload.taskId; result.detectionRevision = payload.revision; result.candidateIds = state.candidateIds; result.selectedCandidateId = state.selectedCandidateId; }
      }
      if (ref.entityType === 'ComponentMaskRevision' && payload.componentId === componentId) { result.taskId = payload.taskId; result.maskRevision = payload.revision; }
      if (ref.entityType === 'ComponentCropRevision' && payload.componentId === componentId) { result.taskId = payload.taskId; result.cropRevision = payload.revision; }
      const ownsComponent = payload.componentId === componentId || payload.componentIds?.includes?.(componentId);
      if (ownsComponent && ['PublishedComponentRevision', 'SpecialPartRevision', 'WeaponRevision', 'WeaponDecisionRevision', 'EffectRevision'].includes(ref.entityType)) { result.resultEntityType = ref.entityType; result.resultRevision = payload.revision; }
      if (ref.entityType === 'WeaponSegmentRevision' && payload.weaponId === result.objectId) result.segments.push({ ordinal: payload.ordinal, componentIds: payload.componentIds, sourceRevision: payload.sourceRevision, maskSource: payload.maskSource, offsetX: payload.placement.offsetX, offsetY: payload.placement.offsetY, anchorX: payload.placement.anchorX, anchorY: payload.placement.anchorY });
    }
    result.segments.sort((left, right) => left.ordinal - right.ordinal);
    return result;
  }

  templateView(binding) {
    const templateId = binding.templateId;
    const profile = this.profiles.get(templateId);
    return {
      templateId,
      displayName: binding?.displayName ?? templateId,
      status: binding?.status ?? 'unavailable',
      profileRevision: binding?.profileRevision ?? null,
      previewUrl: previewUrl(templateId, profile?.profileRevision),
      previewSource: 'verified-spine-runtime-frame',
      componentCount: profile?.deliveryComponents?.filter((entry) => entry.requirement !== 'diagnostic-only').length ?? 0,
      weaponCount: profile?.weaponProfiles?.length ?? 0,
      effectCount: profile?.effectProfiles?.length ?? 0,
    };
  }
}

class UnavailableRoleProductionApi {
  constructor(code) {
    this.ready = false;
    this.errorCode = code;
    this.health = Object.freeze({ bundleCurrent: 'unavailable', taskRunRecovery: 'unavailable', bundleRevision: null, bootstrapAction: 'failed', templateCount: 0, realOrExternalProviderRequests: 0 });
  }
  async dispatch({ pathname }) {
    if (!pathname.startsWith(API_PREFIX)) return { handled: false };
    return { handled: true, status: 503, body: { error: publicError(this.errorCode), realOrExternalProviderRequests: 0 } };
  }
}

function ensureFinalRuntimeBundle({ projectRoot, workspace, foundation }) {
  const runtimeInputs = loadRoleProductionRuntimeInputs({ projectRoot, allowUnavailableCaptures: true });
  if (runtimeInputs.gate.gateRevision !== foundation.gateRevision) fail('BUNDLE_SEED_FOUNDATION_STALE');
  let current = null;
  try { current = readCurrentRuntimeProfileBundle(workspace.kernel); } catch (error) { if (errorCode(error) !== 'BUNDLE_CURRENT_MISSING') throw error; }
  const { gate, captureSource, profileArtifacts, captureArtifacts } = runtimeInputs;
  // Already installed, hash-verified template evidence remains a readable
  // alternative when its package copy is unavailable. Do not overwrite it.
  const availableHashes = new Set(captureArtifacts.map((entry) => entry.sha256));
  if (current?.bundle.foundationGateRevision === foundation.gateRevision) {
    for (const missing of runtimeInputs.unavailableCaptureArtifacts) {
      const ref = current.bundle.finalizationArtifacts?.find((entry) => entry.sha256 === missing.sha256 && entry.mediaType === 'image/png');
      if (ref) { captureArtifacts.push({ sha256: ref.sha256, bytes: workspace.kernel.readPinnedArtifact(ref), mediaType: 'image/png' }); availableHashes.add(ref.sha256); }
    }
  }
  const baseHashes = new Set(captureSource.templates.flatMap((template) => template.captures.flatMap((capture) => Object.values(capture.artifacts).map((artifact) => artifact.sha256))));
  const unavailableCaptureHashes = runtimeInputs.unavailableCaptureArtifacts.filter((entry) => baseHashes.has(entry.sha256) && !availableHashes.has(entry.sha256)).map((entry) => entry.sha256);
  const compiled = compileFinalRuntimeProfileBundle({ foundationGate: gate, profileArtifacts, captureSource, captureArtifacts, unavailableCaptureHashes });
  if (current?.bundle.bundleRevision === compiled.bundle.bundleRevision) return { action: 'reused-current', current, runtimeInputs };
  installTemplateCaptureBatches(workspace.kernel, compiled);
  const installed = installRuntimeProfileBundle(workspace.kernel, compiled, { now: new Date().toISOString() });
  return { action: current ? 'updated-current' : 'installed-current', current: installed, runtimeInputs };
}

export function currentProductionTask(plan, runViews) {
  if (!plan) return null;
  const byTaskId = new Map(runViews.map((run) => [run.taskId, run]));
  const byPlanTaskId = new Map(plan.tasks.map((entry) => [entry.task.taskId, entry]));
  const ordered = [];
  const visited = new Set();
  const visit = (taskId) => {
    if (visited.has(taskId)) return;
    const entry = byPlanTaskId.get(taskId);
    if (!entry) fail('PRODUCTION_PLAN_DEPENDENCY_MISSING');
    for (const dependencyId of entry.task.dependencyIds) visit(dependencyId);
    visited.add(taskId);
    ordered.push(taskId);
  };
  for (const entry of plan.tasks) visit(entry.task.taskId);
  const orderedRuns = ordered.map((taskId) => byTaskId.get(taskId)).filter(Boolean);
  for (const run of orderedRuns) {
    if (['succeeded', 'cancelled'].includes(run.state)) continue;
    if (['failed', 'unknown'].includes(run.state)) {
      // A terminal local failure remains in results; it must not trap the main
      // workflow in retries instead of letting dependent tasks settle/other images run.
      if (!run.providerReauthorizationRequired) continue;
    }
    return run;
  }
  return null;
}

function deliverableComponentIds(summary) {
  const ids = summary.entries.filter((entry) => entry.requirement !== 'diagnostic-only').map((entry) => entry.componentId);
  if (ids.length === 0) fail('DELIVERABLE_COMPONENTS_MISSING');
  return ids;
}

function countSummaryEntries(entries) {
  const count = (status) => entries.filter((entry) => entry.status === status).length;
  return { available: count('available'), failed: count('failed'), skipped: count('skipped'), missing: count('missing'), stale: count('stale'), unknown: count('unknown'), total: entries.length };
}

function planView(plan, profile, preflight, selection, fee) {
  const counts = {};
  for (const entry of plan.tasks) counts[entry.task.kind] = (counts[entry.task.kind] ?? 0) + 1;
  const imageTasks = plan.tasks.filter((entry) => entry.task.kind === 'image-generation').length;
  const specialTasks = plan.tasks.filter((entry) => ['special-part', 'weapon', 'effect'].includes(entry.task.kind)).length;
  const routeCounts = { provider: 0, 'local-import': 0, 'offline-test-adapter': 0 };
  for (const entry of plan.tasks) if (entry.imageTaskSpec) routeCounts[entry.imageTaskSpec.execution] += 1;
  const route = Object.entries(routeCounts).find(([, count]) => count > 0)?.[0] ?? 'none';
  return {
    status: preflight?.status ?? 'blocked',
    taskCount: plan.tasks.length,
    imageCount: imageTasks,
    characterImageCount: plan.tasks.filter((entry) => entry.task.kind === 'image-generation' && entry.imageTaskSpec?.outputScope?.kind !== 'full-weapon').length,
    weaponImageCount: plan.tasks.filter((entry) => entry.task.kind === 'image-generation' && entry.imageTaskSpec?.outputScope?.kind === 'full-weapon').length,
    componentCount: profile?.deliveryComponents?.filter((entry) => entry.requirement !== 'diagnostic-only').length ?? 0,
    specialObjectCount: specialTasks,
    workflowMode: plan.workflowMode ?? null,
    executionRoute: route,
    executionMode: preflight?.executionBoundary.requestMode ?? 'unavailable',
    feeStatus: route !== 'provider' ? 'no-fee' : fee?.approval.status ?? (preflight?.status === 'ready' ? 'pending' : 'unavailable'),
    blocked: preflight?.status !== 'ready',
    canAutoStart: preflight?.executionBoundary.canAutoStart ?? false,
    requiresUserStart: preflight?.executionBoundary.requiresUserStart ?? false,
    routeCounts,
    provider: selection ? { providerId: selection.providerId, exactRemoteModelId: selection.schemaVersion === 'provider-selection-snapshot-2' ? selection.exactRemoteModelId : selection.remoteModelId, operation: selection.schemaVersion === 'provider-selection-snapshot-2' ? selection.operation : null } : null,
    preflight: preflight ? { plannedTasks: preflight.summary.plannedTasks, localTasks: preflight.summary.localTasks, localImportTasks: preflight.summary.localImportTasks, providerTasks: preflight.summary.providerTasks, maxRequestCount: preflight.summary.maxRequestCount, costStatus: preflight.summary.costStatus, estimatedCostMicros: preflight.summary.estimatedCostMicros, currency: preflight.summary.currency, reasonCodes: [...new Set(preflight.taskChecks.flatMap((entry) => entry.reasonCodes))].sort() } : null,
    details: { taskKinds: counts, dependencyCount: plan.tasks.reduce((sum, entry) => sum + entry.task.dependencyIds.length, 0), planRevision: plan.planRevision, basisRevision: plan.planBasisRevision, frameSelectionRevision: plan.frameSelectionRevision ?? null },
  };
}

function generationInputView(plan, planned, profile, identitySpec, identityMaster, styleLock, selection) {
  if (!plan || !planned?.imageTaskSpec || !profile || !identitySpec) return null;
  const frame = plan.schemaVersion === 'production-plan-2' ? null : resolvePlanFrameInput(plan, planned.task.taskId);
  const weapon = planned.imageTaskSpec.outputScope?.kind === 'full-weapon' ? planned.imageTaskSpec.outputScope : null;
  if (!frame && !weapon) return null;
  const references = new Map();
  const add = (artifact, responsibility, sourceRevision) => {
    if (!artifact) return;
    const current = references.get(artifact.artifactRef) ?? { artifactRef: artifact.artifactRef, sha256: artifact.sha256, responsibilities: [], sourceRevisions: [], sameSourceForMultipleResponsibilities: false };
    if (!current.responsibilities.includes(responsibility)) current.responsibilities.push(responsibility);
    if (!current.sourceRevisions.includes(sourceRevision)) current.sourceRevisions.push(sourceRevision);
    current.responsibilities.sort(); current.sourceRevisions.sort(); current.sameSourceForMultipleResponsibilities = current.responsibilities.length > 1;
    references.set(artifact.artifactRef, current);
  };
  if (frame) add(frame.capture.artifacts.color, 'pose-perspective-boundary', frame.capture.revision);
  if (weapon) add(weapon.referenceArtifact, 'whole-weapon-boundary', weapon.referenceRevision);
  if (identityMaster?.normalizedArtifact && planned.task.inputRefs.includes(`identity:${identityMaster.revision}`)) add(identityMaster.normalizedArtifact, 'new-character-identity', identityMaster.revision);
  for (const artifact of styleLock?.referenceRefs ?? []) add(artifact, 'drawing-style-only', styleLock.revision);
  return {
    framePresetId: frame?.framePresetId ?? null,
    ...(weapon ? { weaponReferenceRevision: weapon.referenceRevision } : {}),
    targetComponents: planned.targetComponentIds.map((componentId) => ({ componentId, name: profile.deliveryComponents.find((entry) => entry.componentId === componentId)?.name ?? componentId })),
    inheritedPrompt: identitySpec.prompt,
    inheritedNegativePrompt: identitySpec.negativePrompt,
    taskSupplement: planned.promptOverlay.taskSupplement ?? '',
    operation: planned.imageTaskSpec.operation,
    size: planned.imageTaskSpec.size,
    provider: selection ? { providerId: selection.providerId, exactRemoteModelId: selection.exactRemoteModelId ?? selection.remoteModelId } : null,
    references: [...references.values()].sort((left, right) => left.artifactRef.localeCompare(right.artifactRef, 'en')),
  };
}

function frameWorkspaceView(profile, frameSelection, projectId, binding, frameCatalog = null, templateCoverage) {
  const componentNames = new Map(profile.deliveryComponents.map((entry) => [entry.componentId, entry.name]));
  const selectedByPreset = new Map((frameSelection?.entries ?? []).map((entry) => [entry.framePresetId, entry]));
  const useStoredSelection = Boolean(frameSelection);
  const bindingByPreset = new Map(binding.entries.map((entry) => [entry.framePresetId, entry]));
  const availableFrameIds = new Set([
    ...bindingByPreset.keys(),
    ...(frameCatalog?.candidates ?? []).filter((entry) => entry.captureRevision).map((entry) => entry.candidateId),
    ...(frameSelection?.entries ?? []).filter((entry) => entry.source === 'project-override').map((entry) => entry.framePresetId),
  ]);
  const coverageProfile = profileWithCoverageTargets(profile, templateCoverage, frameCatalog);
  const recommended = selectedFrameCoverage(templateCoverage, frameCatalog, availableFrameIds, true).plan;
  const projectOnlyFrames = projectFramePresets(frameCatalog).filter((entry) => !profile.framePresets.some((preset) => preset.framePresetId === entry.framePresetId));
  const relevantFrames = [...coverageProfile.framePresets, ...projectOnlyFrames].filter((preset) => preset.strategy === 'verified-manual-project-frame' || preset.targetComponentIds.some((componentId) => profile.deliveryComponents.some((component) => component.componentId === componentId && component.requirement !== 'diagnostic-only')));
  const presets = relevantFrames.map((preset) => {
    const selected = useStoredSelection ? selectedByPreset.has(preset.framePresetId) : true;
    const selection = selectedByPreset.get(preset.framePresetId) ?? null;
    const available = availableFrameIds.has(preset.framePresetId);
    const requirementIds = selectedFrameCoverage(templateCoverage, frameCatalog, new Set([preset.framePresetId])).plan.coveredRequirementIds;
    const projectCandidate = frameCatalog?.candidates.find((entry) => entry.candidateId === preset.framePresetId);
    return {
      framePresetId: preset.framePresetId,
      animation: preset.animation,
      timeMicros: preset.timeMicros,
      displayTimeMs: preset.displayTimeMs,
      purpose: preset.purpose,
      targetComponentIds: preset.targetComponentIds,
      targetComponentNames: preset.targetComponentIds.map((componentId) => componentNames.get(componentId) ?? componentId),
      requirementIds,
      systemRecommended: recommended.selectedCandidateIds.includes(preset.framePresetId),
      available,
      selected: selected && available,
      source: projectCandidate ? 'project-override' : selection?.source ?? 'template',
      captureRevision: projectCandidate?.captureRevision ?? selection?.captureRevision ?? bindingByPreset.get(preset.framePresetId)?.selectedCaptureRevision ?? null,
      previewUrl: !available ? null : projectCandidate?.captureRevision || selection?.source === 'project-override' && selection.captureRevision
        ? `/api/role-production/projects/${encodeURIComponent(projectId)}/frame-captures/${encodeURIComponent(projectCandidate?.captureRevision ?? selection.captureRevision)}.png`
        : `/role-production-preview-assets/${encodeURIComponent(profile.templateId)}/frame/${encodeURIComponent(preset.framePresetId)}`,
    };
  });
  const selectedIds = new Set(presets.filter((entry) => entry.selected).map((entry) => entry.framePresetId));
  const coverage = selectedFrameCoverage(templateCoverage, frameCatalog, selectedIds);
  const components = profile.deliveryComponents
    .filter((entry) => entry.requirement !== 'diagnostic-only')
    .map((component) => {
      const framePresetIds = relevantFrames.filter((preset) => preset.targetComponentIds.includes(component.componentId)).map((preset) => preset.framePresetId);
      const requirementIds = templateCoverage.requirements.filter((entry) => entry.requirement.componentId === component.componentId).map((entry) => entry.requirement.requirementId);
      const coveredRequirementCount = requirementIds.filter((id) => coverage.plan.coveredRequirementIds.includes(id)).length;
      return { componentId: component.componentId, name: component.name, lane: component.lane, requirement: component.requirement, framePresetIds, requirementIds, requirementCount: requirementIds.length, coveredRequirementCount, gapRequirementCount: requirementIds.length - coveredRequirementCount, covered: coveredRequirementCount > 0 };
    });
  return {
    schemaVersion: 'role-production-frame-workspace-1',
    projectId,
    templateId: profile.templateId,
    selection: frameSelection ? {
      revision: frameSelection.revision,
      schemaVersion: frameSelection.schemaVersion,
      referenceMode: frameSelection.schemaVersion === 'project-frame-selection-revision-2' ? frameSelection.referenceMode : 'system',
      selectionOrigin: frameSelection.schemaVersion === 'project-frame-selection-revision-2' ? frameSelection.selectionOrigin : 'default',
      recommendationRevision: frameSelection.schemaVersion === 'project-frame-selection-revision-2' ? frameSelection.recommendationRevision : null,
      selectedWeaponReferenceRevisions: frameSelection.schemaVersion === 'project-frame-selection-revision-2' ? frameSelection.selectedWeaponReferenceRevisions : [],
    } : null,
    automaticDiscovery: {
      status: frameCatalog && frameCatalog.visibilityVersion !== RENDERED_VISIBILITY_VERSION ? 'stale' : 'completed',
      profileRevision: profile.profileRevision,
      requirementsRevision: frameSearchRequirementsRevision(templateCoverage.requirements),
      sampledFrameCount: frameCatalog?.automaticSearch?.samples.length ?? templateCoverage.candidates.length,
      preparedFrameCount: templateCoverage.candidates.length,
      preparationMode: 'development-preset',
      userRuntimeScanCount: 0,
      userRuntimeReferenceRenderCount: 0,
      finiteSampling: true,
      uncalibratedStateStatus: 'unknown',
      requirements: templateCoverage.requirements.map((entry) => ({ ...entry.requirement, ...(entry.calibratedFrames ? { calibratedFrames: entry.calibratedFrames } : {}) })),
candidates: [...templateCoverage.candidates.filter((entry) => !frameCatalog?.candidates.some((candidate) => candidate.candidateId === entry.candidateId)), ...measuredProjectFrameCandidates(frameCatalog)].map((entry) => ({ ...calibratedCoverageCandidate(templateCoverage, entry), captureRevision: availableFrameIds.has(entry.candidateId) ? frameCatalog?.candidates.find((candidate) => candidate.candidateId === entry.candidateId)?.captureRevision ?? bindingByPreset.get(entry.candidateId)?.selectedCaptureRevision ?? null : null })),
      gaps: templateCoverage.requirements.filter((entry) => !recommended.coveredRequirementIds.includes(entry.requirement.requirementId)).map((entry) => ({ requirementId: entry.requirement.requirementId, componentId: entry.requirement.componentId, viewKey: entry.requirement.viewKey, stateKey: entry.requirement.stateKey, reasonCode: entry.requirement.stateKey === 'deformation-unclassified' ? 'DEFORMATION_STATE_CALIBRATION_REQUIRED' : frameCatalog?.automaticSearch ? 'NO_QUALIFIED_FRAME_IN_FINITE_SAMPLES' : entry.reasonCode ?? 'CAPTURE_UNAVAILABLE' })),
    },
    runtimeAssets: {
      skeletonUrl: `/role-production-runtime-assets/${encodeURIComponent(profile.templateId)}/skeleton`,
      atlasUrl: `/role-production-runtime-assets/${encodeURIComponent(profile.templateId)}/atlas`,
      textureUrl: `/role-production-runtime-assets/${encodeURIComponent(profile.templateId)}/texture`,
    },
    presets,
    components,
    selectedImageCount: presets.filter((entry) => entry.selected).length,
    recommendedImageCount: recommended.imageCount,
    requirementCount: templateCoverage.requirements.length,
    coveredRequirementCount: coverage.plan.coveredRequirementIds.length,
    uncoveredRequirementCount: coverage.plan.uncoveredRequirementIds.length,
    requiredUncoveredRequirementCount: coverage.requiredUncoveredRequirementIds.length,
    coveredComponentCount: components.filter((entry) => entry.covered).length,
    uncoveredComponentCount: components.filter((entry) => !entry.covered).length,
    unavailablePresets: relevantFrames.filter((entry) => !availableFrameIds.has(entry.framePresetId)).map((entry) => ({ framePresetId: entry.framePresetId, animation: entry.animation, timeMicros: entry.timeMicros, targetComponentIds: entry.targetComponentIds, targetComponentNames: entry.targetComponentIds.map((componentId) => componentNames.get(componentId) ?? componentId), reason: 'capture-unavailable' })),
  };
}

function currentProjectFrameCatalog(kernel, projectId, profileRevision) {
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ProjectFrameCatalog', entityId: projectFrameCatalogEntityId(projectId), scopeId: projectId });
  if (!record) return null;
  const catalog = parseProjectFrameCatalog(record.payload);
  return catalog.projectId === projectId && catalog.profileRevision === profileRevision ? catalog : null;
}

function savedWeaponImageReferences(kernel, projectId, profileRevision) {
  const refs = kernel.read('production', roleProductionAggregateId('production', projectId)).index?.recordRefs ?? [];
  const inputs = refs.filter((ref) => ref.entityType === 'ProductionPlan').flatMap((ref) => kernel.readRecord(ref).payload.weaponImageInputs ?? []).filter((entry) => entry.draftId === projectId && entry.profileRevision === profileRevision).map((entry) => parseWeaponImageInput(entry));
  return [...new Map(inputs.map((entry) => [entry.revision, entry])).values()].sort((a, b) => a.revision.localeCompare(b.revision, 'en'));
}

function templateWeaponReferenceCandidates(profile) {
  return profile.weaponProfiles.filter((weapon) => ['complete', 'shared-complete', 'projectile'].includes(weapon.kind)).flatMap((weapon) => profile.deliveryComponents.filter((component) => weapon.componentIds.includes(component.componentId) && component.pixelOwnerId === weapon.pixelOwnerId).flatMap((component) => {
    const source = component.evidenceRefs.map((ref) => /^asset:\/\/(.+\.png)#(sha256-[a-f0-9]{64})$/u.exec(ref)).find(Boolean);
    return source ? [{ componentId: component.componentId, weaponId: weapon.weaponId, name: component.name, assetPath: source[1], sha256: source[2] }] : [];
  }));
}

function projectFramePresets(catalog) {
  return (catalog?.candidates ?? []).filter((entry) => entry.captureRevision).map((entry) => ({
    schemaVersion: 'frame-preset-2', framePresetId: entry.candidateId, animation: entry.animation, timeMicros: entry.timeMicros, displayTimeMs: Math.round(entry.timeMicros / 1000), purpose: 'manual-project-coverage', targetComponentIds: [...(entry.requestedComponentIds ?? entry.coveredComponentIds)].sort((a, b) => a.localeCompare(b, 'en')), visibility: 'visible', renderHash: entry.equivalenceKey, scoreEvidence: { coverageCount: entry.coveredComponentIds?.length ?? 0, alphaPixelCount: Math.round((entry.measurements ?? []).reduce((sum, item) => sum + item.sourceAlphaSum, 0)), occlusionScore: 1 - Math.min(1, ...((entry.measurements ?? []).map((item) => item.visibleRatio ?? 0))), tieBreak: `manual;animation=${entry.animation};timeMicros=${entry.timeMicros};candidate=${entry.candidateId}` }, strategy: 'verified-manual-project-frame', fallback: 'manual-reselect', algorithmVersion: VISIBILITY_CONTRIBUTION_ALGORITHM,
  })).sort((a, b) => a.framePresetId.localeCompare(b.framePresetId, 'en'));
}

function loadTemplateFrameCoverageCatalog(profiles, catalogInput) {
  const catalog = parseTemplateFrameCoverageCatalog(catalogInput);
  const byTemplate = new Map(catalog.templates.map((entry) => [entry.templateId, entry]));
  if (byTemplate.size !== profiles.size || [...profiles].some(([templateId, profile]) => byTemplate.get(templateId)?.profileRevision !== profile.profileRevision)) fail('TEMPLATE_FRAME_COVERAGE_PROFILE_STALE');
  return byTemplate;
}

function preparedGenerationReferences(runtimeInputs, profiles, coverageByTemplate) {
  const bytesByHash = new Map(runtimeInputs.captureArtifacts.map((entry) => [entry.sha256, Buffer.from(entry.bytes)]));
  const result = new Map();
  const restoreCapture = (source) => {
    if (!source || typeof source !== 'object') fail('PREPARED_GENERATION_REFERENCE_INVALID');
    const restored = { ...source };
    for (const kind of ['color', 'alpha', 'slotId']) {
      const artifact = source[kind];
      const bytes = bytesByHash.get(artifact?.sha256);
      if (!bytes || bytes.length !== artifact.byteLength || hashBytes(bytes) !== artifact.sha256) fail('PREPARED_GENERATION_REFERENCE_DRIFT');
      const { relativePath: _relativePath, ...metadata } = artifact;
      restored[kind] = { ...metadata, bytes: bytes.toString('base64') };
    }
    return restored;
  };
  for (const template of runtimeInputs.captureSource.templates) {
    const profile = profiles.get(template.templateId);
    const coverage = coverageByTemplate.get(template.templateId);
    if (!profile || !coverage) fail('PREPARED_GENERATION_REFERENCE_TEMPLATE_INVALID');
    for (const framePresetId of coverage.selectedFramePresetIds) {
      const source = template.captures.find((entry) => entry.framePresetId === framePresetId)?.generationReferences;
      if (!source) continue;
      // An incomplete reference bundle is not usable generation evidence. Keep
      // the project and other prepared bundles available without rebuilding it.
      const required = [source.structure, source.character, ...source.weapons.flatMap((entry) => entry.capture ? [entry.capture] : [])].flatMap((capture) => ['color', 'alpha', 'slotId'].map((kind) => capture[kind]));
      if (required.some((artifact) => !bytesByHash.has(artifact.sha256))) continue;
      result.set(`${template.templateId}\0${framePresetId}`, {
        structure: restoreCapture(source.structure),
        character: restoreCapture(source.character),
        weapons: source.weapons.map((entry) => ({ ...entry, capture: entry.capture ? restoreCapture(entry.capture) : null })),
      });
    }
  }
  return result;
}

function selectedFrameCoverage(templateCoverage, frameCatalog, selectedIds, systemOnly = false) {
  const projectCandidates = measuredProjectFrameCandidates(frameCatalog).filter((entry) => !systemOnly || entry.origin === 'system');
  const overrides = new Map(projectCandidates.map((entry) => [entry.candidateId, entry]));
  const candidates = [
    ...templateCoverage.candidates.filter((entry) => selectedIds.has(entry.candidateId) && !overrides.has(entry.candidateId)),
    ...projectCandidates.filter((entry) => selectedIds.has(entry.candidateId)),
  ].map((candidate) => calibratedCoverageCandidate(templateCoverage, candidate));
  const requirements = templateCoverage.requirements.map((entry) => entry.requirement);
  const plan = compileFrameCoveragePlan({ requirements, candidates, minimumVisibleRatio: 0.8 });
  const required = new Set(templateCoverage.requirements.filter((entry) => entry.status === 'covered').map((entry) => entry.requirement.requirementId));
  return { plan, requiredUncoveredRequirementIds: plan.uncoveredRequirementIds.filter((id) => required.has(id)) };
}

function calibratedCoverageCandidate(templateCoverage, candidate) {
  if (!satisfiesStructuralReference(templateCoverage.templateId, { animation: candidate.animation, timeMicros: candidate.timeMicros, colorSha256: candidate.equivalenceKey })) return { ...candidate, measurements: [] };
  return { ...candidate, measurements: candidate.measurements.filter((measurement) => {
    const entry = templateCoverage.requirements.find((entry) => entry.requirement.requirementId === measurement.requirementId);
    return entry && frameRequirementAppliesAt({ ...entry.requirement, calibratedFrames: entry.calibratedFrames }, { animation: candidate.animation, timeMicros: candidate.timeMicros, colorSha256: candidate.equivalenceKey });
  }) };
}

function profileWithCoverageTargets(profile, templateCoverage, frameCatalog) {
  const overrides = new Map((frameCatalog?.candidates ?? []).map((entry) => [entry.candidateId, entry]));
  return { ...profile, framePresets: profile.framePresets.map((preset) => {
    const override = overrides.get(preset.framePresetId);
    const targetComponentIds = override?.requestedComponentIds ?? override?.coveredComponentIds ?? [...new Set(templateCoverage.requirements.filter((entry) => entry.coveringFramePresetIds.includes(preset.framePresetId)).map((entry) => entry.requirement.componentId))].sort((a, b) => a.localeCompare(b, 'en'));
    return { ...preset, targetComponentIds };
  }) };
}

function currentImageExecution(record) {
  if (!record) return 'offline-test-adapter';
  const plan = parseProductionPlan(record.payload);
  const routes = [...new Set(plan.tasks.flatMap((entry) => entry.imageTaskSpec ? [entry.imageTaskSpec.execution] : []))];
  if (routes.length > 1) fail('PLAN_IMAGE_EXECUTION_MIXED');
  return routes[0] ?? 'offline-test-adapter';
}

function executionCanStart(plan, preflight, identityMaster, feeBatch) {
  const routes = [...new Set(plan.tasks.flatMap((entry) => entry.imageTaskSpec ? [entry.imageTaskSpec.execution] : []))];
  if (routes.length !== 1) return false;
  if (routes[0] === 'offline-test-adapter') return preflight.executionBoundary.canAutoStart;
  if (routes[0] === 'local-import') return true;
  return routes[0] === 'provider' && (feeBatch?.planRevision === plan.planRevision && feeBatch.approval.status === 'granted' || preflight.summary.localTasks > 0 && preflight.summary.rejectedProviderTasks > 0);
}

function currentProjectExecution(kernel, opened) {
  return currentImageExecution(savedPlanRecord(kernel, opened.draft.draftId));
}

// Saved settings survive a cleared Draft.planHead; this does not authorize execution.
function savedPlanRecord(kernel, draftId) {
  return readCurrentRoleProductionRecord(kernel, { entityType: 'ProductionPlan', entityId: productionPlanEntityId(draftId), scopeId: draftId });
}

function currentPlan(kernel, opened) {
  if (!opened.draft.planHead) fail('PRODUCTION_PLAN_NOT_FOUND');
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'ProductionPlan', entityId: opened.draft.planHead.entityId, scopeId: opened.draft.draftId });
  if (!record) fail('PRODUCTION_PLAN_NOT_FOUND');
  return parseProductionPlan(record.payload);
}

function currentOverlay(kernel, opened) {
  if (!opened.draft.overlayHead) return { overlayRevision: null, enabledComponentIds: [], disabledComponentIds: [], addedComponentIds: [] };
  const record = readCurrentRoleProductionRecord(kernel, { entityType: 'DeliveryScopeOverlay', entityId: opened.draft.overlayHead.entityId, scopeId: opened.draft.draftId });
  if (!record || record.revisionId !== opened.draft.overlayHead.revisionId || record.sha256 !== opened.draft.overlayHead.sha256) fail('PROJECT_OVERLAY_HEAD_STALE');
  const overlay = parseDeliveryScopeOverlay(record.payload);
  return { overlayRevision: overlay.overlayRevision, enabledComponentIds: overlay.enabledComponentIds, disabledComponentIds: overlay.disabledComponentIds, addedComponentIds: overlay.addedComponentIds };
}

function providerOperation(plan) {
  const operations = [...new Set(plan.tasks.flatMap((entry) => entry.imageTaskSpec?.execution === 'provider' ? [entry.imageTaskSpec.operation] : []))];
  if (operations.length !== 1) fail(operations.length ? 'PROVIDER_PLAN_MIXED_OPERATIONS_UNSUPPORTED' : 'PROVIDER_TASKS_MISSING');
  return operations[0];
}

function providerSelectionKey(selection) {
  if (!selection) return null;
  return {
    providerId: selection.providerId,
    exactRemoteModelId: selection.schemaVersion === 'provider-selection-snapshot-2' ? selection.exactRemoteModelId : selection.remoteModelId,
  };
}

function componentCropFitCommands(kernel, component, mask, commandId) {
  const decoded = decodeStrictRgbaPng(kernel.readPinnedArtifact(mask.maskArtifact), { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  let minX = decoded.width;
  let minY = decoded.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < decoded.height; y += 1) {
    for (let x = 0; x < decoded.width; x += 1) {
      if (decoded.rgba[(y * decoded.width + x) * 4 + 3] === 0) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX) fail('CROP_MASK_EMPTY');
  const paddedWidth = maxX - minX + 1 + component.geometryPolicy.padding * 2;
  const paddedHeight = maxY - minY + 1 + component.geometryPolicy.padding * 2;
  const maximumScale = Math.min(0.98, component.geometryPolicy.canvasWidth / paddedWidth * 0.98, component.geometryPolicy.canvasHeight / paddedHeight * 0.98);
  const scale = maximumScale < 1 ? Math.floor(maximumScale * 1000) / 1000 || 1 / Math.ceil(1 / maximumScale) : 1;
  if (!Number.isFinite(scale) || scale <= 0) fail('CROP_SCALE_INVALID');
  return scale < 1 ? [{ commandId: `${commandId}-auto-fit`, kind: 'scale', x: scale, y: scale }] : [];
}

function projectFrameSelectionV2Core({ current, projectId, profile, entries, referenceMode, selectionOrigin, recommendationRevision, selectedWeaponReferenceRevisions }) {
  return {
    schemaVersion: 'project-frame-selection-revision-2',
    selectionId: current?.selectionId ?? projectFrameSelectionEntityId(projectId),
    projectId,
    draftId: projectId,
    profileRevision: profile.profileRevision,
    referenceMode,
    selectionOrigin,
    recommendationRevision,
    selectedWeaponReferenceRevisions: [...(selectedWeaponReferenceRevisions ?? (current?.schemaVersion === 'project-frame-selection-revision-2' ? current.selectedWeaponReferenceRevisions : []))]
      .sort((left, right) => left.localeCompare(right, 'en')),
    entries,
  };
}

function commandResult(commandId, project, details) {
  return { schemaVersion: 'role-production-command-result-1', commandId, replayed: false, project, details, realOrExternalProviderRequests: 0 };
}

function executionFromProject(project, executedTaskRunId) {
  return { stage: project.currentStage, total: project.production.total, planned: project.production.taskRuns.filter((run) => run.state === 'planned').length, queued: project.production.queued, running: project.production.running, succeeded: project.production.succeeded, failed: project.production.failed, unknown: project.production.unknown, cancelled: project.production.cancelled, paused: project.production.paused, terminal: project.production.terminal, executedTaskRunId, complete: project.currentStage === 'export-preparable', realOrExternalProviderRequests: 0 };
}

function previewUrl(templateId, assetRevision) {
  const base = `/role-production-preview-assets/${encodeURIComponent(templateId)}/runtime`;
  return assetRevision ? `${base}?assetRevision=${encodeURIComponent(assetRevision)}` : base;
}
function taskForStage(stage) {
  if (['created', 'identity-processing'].includes(stage)) return 'identity';
  if (['identity-resolved', 'plan-ready'].includes(stage)) return 'plan';
  if (stage === 'producing') return 'image-tasks';
  if (stage === 'processing') return 'components';
  if (stage === 'special-processing') return 'special-assets';
  return 'review-export';
}
function ok(body) { return { handled: true, status: 200, body }; }
function created(body) { return { handled: true, status: 201, body }; }
function exactBody(body, keys) { if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join('\0') !== [...keys].sort().join('\0')) fail('REQUEST_FIELDS_INVALID'); }
function identifier(value, code) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,160}$/u.test(value)) fail(code); }
function domainIdentifier(value, code) { if (typeof value !== 'string' || value.length < 1 || value.length > 200 || /[\\/\u0000-\u001f\u007f]/u.test(value) || value === '.' || value === '..' || value.includes('..')) fail(code); }
function projectDisplayName(value) { if (typeof value !== 'string' || value.length < 1 || value.length > 80 || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) fail('PROJECT_DISPLAY_NAME_INVALID'); }
function latestTime(...values) { return values.filter((value) => typeof value === 'string').sort().at(-1) ?? null; }
function text(value, min, max, code) { if (typeof value !== 'string' || value.length < min || value.length > max) fail(code); }
function stringArray(value, min, max, code) { if (!Array.isArray(value) || value.length < min || value.length > max || value.some((entry) => typeof entry !== 'string' || entry.length < 1 || entry.length > 200) || new Set(value).size !== value.length) fail(code); }
function decodeBase64(value, maxBytes) { if (typeof value !== 'string' || value.length < 4 || value.length % 4 !== 0 || value.length > Math.ceil((maxBytes + 1) / 3) * 4 + 4 || /[^A-Za-z0-9+/=]/u.test(value) || value.slice(0, -2).includes('=')) fail('IDENTITY_BASE64_INVALID'); const bytes = Buffer.from(value, 'base64'); if (bytes.length < 1 || bytes.length > maxBytes || bytes.toString('base64') !== value) fail(bytes.length > maxBytes ? 'IDENTITY_IMAGE_TOO_LARGE' : 'IDENTITY_BASE64_INVALID'); return bytes; }
function identityUploadMatches(spec, body, bytes) { const reference = spec.references[0]; return spec.sourceMode === 'local-import' && spec.prompt === body.prompt && spec.negativePrompt === body.negativePrompt && reference?.originalArtifact.sha256 === hashBytes(bytes) && reference.provenance.sourceLabel === path.basename(body.sourceLabel).replace(/[\u0000-\u001f]/gu, '').slice(0, 160) && JSON.stringify(reference.responsibilities) === JSON.stringify([...body.responsibilities].sort()); }
function decodeProjectId(value) { let decoded; try { decoded = decodeURIComponent(value); } catch { fail('PROJECT_ID_INVALID'); } if (!/^production-[a-f0-9]{32}$/u.test(decoded)) fail('PROJECT_ID_INVALID'); return decoded; }
function apiFailure(error) {
  const code = errorCode(error, 'ROLE_PRODUCTION_COMMAND_FAILED');
  const status = code.includes('NOT_FOUND') ? 404 : code.includes('STALE') || code.includes('CONFLICT') || code.includes('MISMATCH') || code.includes('COLLISION') || code.includes('ALREADY') || code === 'QUERY_FINGERPRINT_CHANGED' ? 409 : 400;
  return { handled: true, status, body: { error: publicError(code), realOrExternalProviderRequests: 0 } };
}
function errorCode(error, fallback = null) {
  if (typeof error?.code === 'string') return error.code;
  if (typeof error?.message === 'string' && /^[A-Z][A-Z0-9_]{2,120}$/u.test(error.message)) return error.message;
  return fallback;
}
function fail(code) { throw Object.assign(new Error(code), { code }); }

function firstPngArtifact(value) {
  if (!value || typeof value !== 'object') return null;
  if (!Array.isArray(value) && value.mediaType === 'image/png' && /^sha256-[a-f0-9]{64}$/u.test(value.sha256) && value.artifactRef === `cas:${value.sha256}` && Number.isSafeInteger(value.byteLength) && value.byteLength > 0) return value;
  for (const child of Array.isArray(value) ? value : Object.values(value)) { const found = firstPngArtifact(child); if (found) return found; }
  return null;
}

function payloadBelongsToPlan(value, planRevision) {
  return Boolean(value && typeof value === 'object' && (value.planRevision === planRevision || value.inputHeads?.planRevision === planRevision));
}

function publicError(code) {
  const stale = code.includes('STALE') || code.includes('CONFLICT') || code === 'QUERY_FINGERPRINT_CHANGED';
  const provider = code.includes('PROVIDER') || code.includes('FEE') || code.includes('SELECTION');
  const security = code.includes('SESSION') || code.includes('PATH') || code.includes('INTEGRITY') || code.includes('BASE64') || code.includes('MEDIA_TYPE') || code.includes('TOO_LARGE') || code.includes('CREDENTIAL');
  return {
    code,
    featureId: featureForError(code),
    objectRef: null,
    stage: stageForError(code),
    retryable: stale || code.includes('BUSY') || code.includes('UNKNOWN'),
    feeState: provider ? 'not-issued' : 'not-applicable',
    fallbackTried: provider ? ['local-import'] : [],
    maskedDetail: security ? '请求未通过本地安全校验，未写入项目。' : stale ? '项目状态已经变化，请重新读取当前任务后再试。' : '操作未完成，请重新读取项目状态，检查已保存的输入和历史结果。',
    evidenceRefs: [],
  };
}

function featureForError(code) {
  if (code.includes('IDENTITY')) return 'F03';
  if (code.includes('COMPONENT') || code.includes('SEGMENT') || code.includes('DETECTION') || code.includes('MASK') || code.includes('CROP')) return 'F06';
  if (code.includes('SPECIAL') || code.includes('WEAPON') || code.includes('EFFECT')) return 'F07';
  if (code.includes('EXPORT') || code.includes('RESULT') || code.includes('ZIP')) return 'F08';
  if (code.includes('TASK') || code.includes('IMAGE') || code.includes('PROVIDER') || code.includes('FEE')) return 'F05';
  if (code.includes('PLAN') || code.includes('PREFLIGHT') || code.includes('FRAME')) return 'F04';
  return 'F02';
}

function stageForError(code) {
  const feature = featureForError(code);
  return ({ F03: 'identity', F04: 'plan', F05: 'image-tasks', F06: 'components', F07: 'special-assets', F08: 'review-export' })[feature] ?? 'project';
}
