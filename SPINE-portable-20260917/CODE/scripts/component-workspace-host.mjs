import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProcessSessionStore, parseCookie } from './host/session-store.mjs';
import { ResourceRegistry } from './host/resource-registry.mjs';
import { TemplateCatalogService } from './host/template-catalog-service.mjs';
import { DraftRepository } from '../src/modules/skin-drafts/repository.ts';
import { ComponentRevisionStore } from '../src/modules/skin-drafts/revisions.ts';
import { ComponentDecisionStore } from '../src/modules/skin-drafts/decisions.ts';
import { DraftMappingStore } from '../src/modules/skin-drafts/mappingStore.ts';
import { ComponentContextStore } from '../src/modules/skin-drafts/componentContexts.ts';
import { ComponentDisplayStore } from '../src/modules/skin-drafts/componentDisplays.ts';
import { CutCandidateStore } from '../src/modules/skin-drafts/cutCandidates.ts';
import { DrawingSessionStore } from '../src/modules/skin-drafts/drawingSessions.ts';
import { LocalComponentActions } from '../src/modules/skin-drafts/localActions.ts';
import { AssemblyPreviewStore } from '../src/modules/skin-drafts/assemblyPreviews.ts';
import { ComponentPackageExporter } from '../src/modules/component-export/atomicExport.ts';
import { DraftArtifactStore } from '../src/modules/skin-drafts/artifactStore.ts';
import { GenerationEvidenceStore } from '../src/modules/provider/evidence.ts';
import { extractPngRegion } from '../src/modules/provider/contextBoard.ts';
import { DMXAPI_OPERATION_PROFILES, dmxapiProfileForBinding } from '../src/modules/provider/profiles.ts';
import { buildCallableEndpoint, modelListPathCandidates, supportsDmxImageExecution } from '../src/domain/api-settings/providerEndpoint.ts';
import { DMX_IMAGE_BINDINGS, DMX_IMAGE_MANIFEST_REVISION, resolveDmxImageBinding } from '../src/domain/api-settings/dmxImageBindingManifest.ts';
import { imageDetailOptions } from '../src/domain/api-settings/imageDetail.ts';
import { hasDmxRequestCodec } from '../src/modules/provider/requestCodec.ts';
import { hasDmxResultCodec } from '../src/modules/provider/resultCodec.ts';
import { ProviderCanaryStore, projectProviderStatus } from '../src/modules/provider/status.ts';
import { DmxApiImagesAdapter } from '../src/modules/provider/adapter.ts';
import { createDmxHostImageAdapter, resolveDmxWorkflowBackground } from '../src/modules/provider/dmxHostImageAdapter.ts';
import { ProviderGenerationService } from '../src/modules/provider/generationService.ts';
import { ProductImageGenerationBridge } from '../src/modules/provider/productImageGenerationBridge.ts';
import { parseTemplateProductionProfile } from '../src/modules/role-production/contracts/profile.ts';
import { LOCAL_PRODUCT_WORKSPACE_AUTHORIZATION, TEST_BUILD_WORKSPACE_AUTHORIZATION, openProductWorkspaceForWrite } from '../src/modules/product-workspace/open.ts';
import { loadRoleProductionRuntimeInputs } from './host/role-production-runtime-inputs.mjs';
import { GeneratedMaterialLibrary } from '../src/modules/material-library/store.ts';
import { JobRepository } from '../src/modules/jobs/repository.ts';
import { JobLockManager } from '../src/modules/jobs/locks.ts';
import { RotatingJobLogger } from '../src/modules/jobs/logger.ts';
import { JobExecutor, recoverWorkspaceJobs } from '../src/modules/jobs/executor.ts';
import { normalizeImportedImage, normalizeProviderImage } from './host/image-normalizer.mjs';
import { createThumbnailPng } from '../src/modules/image-processing/thumbnail.ts';
import { createGuardedProviderFetch, resolvePinnedProviderTarget } from './host/provider-network-guard.mjs';
import { RoleProductionExportRecovery } from '../src/modules/role-production-export/recovery.ts';
import { evaluateLegacyBoundary, parseProductHostMode } from '../src/modules/role-production-host/legacyBoundary.ts';
import { createWorkspaceHealth } from '../src/modules/role-production-host/health.ts';
import { createRoleProductionApi } from './host/role-production-api.mjs';
import { ProviderConfigProjectionStore } from './host/provider-config-projection-store.mjs';
import { modelListTargetAllowed, normalizeEndpointOrigin } from './host/provider-endpoint-binding.mjs';
import { createLocalWorkflowGenerationHost } from './host-modules/localWorkflowGenerationHost.mjs';
import { createTemplateLibraryHost, TEMPLATE_LIBRARY_API, TEMPLATE_LIBRARY_MAX_BODY_BYTES } from './host-modules/templateLibraryHost.mjs';
import { createSpineProjectHost, SPINE_PROJECT_API, SPINE_PROJECT_MAX_BODY_BYTES } from './host-modules/spineProjectHost.mjs';
import { createVlmAnalysisHost, VLM_API_ANALYZE, VLM_API_CHOICES, VLM_MAX_BODY_BYTES } from './host-modules/vlmAnalysisHost.mjs';
import { createLocalInferenceHost, LOCAL_INFERENCE_MAX_BODY_BYTES } from './local-inference-host.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localInference = createLocalInferenceHost({ projectRoot });
const normalizeProviderPng = (bytes) => normalizeProviderImage(projectRoot, bytes);
const staticRoot = path.resolve(process.env.COMPONENT_WORKSPACE_STATIC_ROOT?.trim() || path.join(projectRoot, 'dist'));
const host = '127.0.0.1';
const port = Number(process.env.COMPONENT_WORKSPACE_PORT || 5178);
const expectedHost = `${host}:${port}`;
const expectedOrigin = `http://${expectedHost}`;
const DEFAULT_PROVIDER_ID = 'dmxapi-images-v1';
const bootstrapToken = process.env.COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN;
delete process.env.COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN;
const allowLocalProviderFixture = process.env.COMPONENT_WORKSPACE_ALLOW_LOCAL_PROVIDER_FIXTURE === '1';
delete process.env.COMPONENT_WORKSPACE_ALLOW_LOCAL_PROVIDER_FIXTURE;
const guardedProviderFetch = createGuardedProviderFetch({ allowLocalFixture: allowLocalProviderFixture });
const productHostMode = parseProductHostMode(process.env.COMPONENT_WORKSPACE_PRODUCT_MODE?.trim());
delete process.env.COMPONENT_WORKSPACE_PRODUCT_MODE;
const productWorkspaceTestRoot = process.env.COMPONENT_WORKSPACE_PRODUCT_ROOT?.trim() || null;
delete process.env.COMPONENT_WORKSPACE_PRODUCT_ROOT;
const roleProductionPreviewRoot = fs.realpathSync(path.resolve(projectRoot, '..', 'assets', 'backup'));
const roleProductionTemplateIds = new Set(['216火攻兵1', '217双刀兵', '222短刀兵', '500魔神张飞', '501魔神诸葛亮', '505魔神马超', '506魔神张角', '6013孙尚香', '6014蔡文姬', '6018董卓', '6019甄姬', '6020貂蝉', '6025关羽', '6028吕布', '主角1', '主角2']);
let roleProductionPreviewCaptures = new Map();

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('COMPONENT_WORKSPACE_PORT is invalid');
if (!fs.existsSync(path.join(staticRoot, 'index.html'))) throw new Error('dist/index.html is missing; run the private build first');
const staticRealRoot = fs.realpathSync(staticRoot);
const resources = ResourceRegistry.fromManifest(
  process.env.COMPONENT_WORKSPACE_RESOURCE_MANIFEST?.trim() || null,
  process.env.COMPONENT_WORKSPACE_RESOURCE_ROOT?.trim() || null,
);
delete process.env.COMPONENT_WORKSPACE_RESOURCE_MANIFEST;
delete process.env.COMPONENT_WORKSPACE_RESOURCE_ROOT;
const draftRoot = path.resolve(process.env.COMPONENT_WORKSPACE_DRAFT_ROOT?.trim() || path.resolve(projectRoot, '..', 'outputs', 'drafts'));
delete process.env.COMPONENT_WORKSPACE_DRAFT_ROOT;
const drafts = new DraftRepository(draftRoot);
const componentRevisions = new ComponentRevisionStore(drafts);
const componentDecisions = new ComponentDecisionStore(drafts);
const jobRoot = path.resolve(process.env.COMPONENT_WORKSPACE_JOB_ROOT?.trim() || path.resolve(projectRoot, '..', 'outputs', 'jobs'));
delete process.env.COMPONENT_WORKSPACE_JOB_ROOT;
const providerConfigProjectionStore = new ProviderConfigProjectionStore(path.join(jobRoot, 'provider-config-projection'));
let providerConfigProjectionState = providerConfigProjectionStore.load(parseSanitizedProviderConfigs);
const sessions = new ProcessSessionStore(bootstrapToken, providerConfigProjectionState.projection);
const localWorkflowGeneration = createLocalWorkflowGenerationHost({
  root: path.join(jobRoot, 'local-workflow-generation'), templateRoot: roleProductionPreviewRoot, normalizeOutput: normalizeProviderPng,
  validateSelection: async (sessionHash, request) => {
    const operation = request.references.length ? 'image-edit' : 'text-to-image';
    await runtimeProviderProfile(request.model, operation, sessionHash);
    const candidate = configuredProviderCandidates(sessionHash, operation).find(entry => sameRuntimeSelection(request.model, { ...request.model, providerConfigRevision: entry.choice.providerConfigRevision }) && entry.choice.providerId === request.model.providerId && entry.choice.localModelId === request.model.localModelId && entry.choice.bindingId === request.model.bindingId);
    if (!candidate || !candidate.credentialConfigured) throw safeError(409, 'PROVIDER_MODEL_UNAVAILABLE');
    if (!['fixture_verified','live_safe_verified','live_verified'].includes(candidate.choice.verificationState)) throw safeError(409, 'PROVIDER_MODEL_VERIFICATION_REQUIRED');
    return candidate.choice.capabilities;
  },
  executeProvider: async (sessionHash, input) => {
    const frozen = input.request; const operation = frozen.references.length ? 'image-edit' : 'text-to-image';
    const current = await runtimeProviderProfile(frozen.model, operation, sessionHash);
    const credential = sessions.readCredential(sessionHash, frozen.model.providerId);
    if (!credential) throw safeError(409, 'PROVIDER_CREDENTIAL_REQUIRED');
    await assertPublicProviderEndpoint(new URL(current.profile.endpoint));
    const adapter = createDmxHostImageAdapter({ binding: current.binding, profile: current.profile, credential, resolveArtifact: input.resolveArtifact, fetchImpl: createGuardedProviderFetch({ allowLocalFixture: allowLocalProviderFixture, onProviderIssued: input.markProviderIssued }), normalizePng: normalizeProviderPng, detail: { ...(frozen.parameters.resolution ? { resolution: frozen.parameters.resolution } : {}), quality: frozen.parameters.quality } });
    const background = resolveDmxWorkflowBackground(current.binding, frozen.parameters.background);
    return adapter.execute({ request: { schemaVersion: 'image-execution-request-1', requestId: frozen.operationId, draftId: frozen.projectId, source: 'provider', operation, prompt: frozen.finalPrompt, promptHash: `sha256-${crypto.createHash('sha256').update(frozen.finalPrompt).digest('hex')}`, size: frozen.parameters.size, ...(background ? { background } : {}), referenceArtifactRefs: frozen.references.map(ref => ref.artifactRef) }, onOutputReceived: input.onOutputReceived });
  },
});
// Templates the team uploaded: outside CODE\, so updating the program never touches them.
const templateLibrary = createTemplateLibraryHost({
  root: path.resolve(process.env.COMPONENT_WORKSPACE_TEMPLATE_LIBRARY_ROOT?.trim() || path.resolve(projectRoot, '..', 'assets', 'templates')),
  builtinCatalogFile: path.join(staticRealRoot, 'template-assets', 'catalog.json'), log: (fields) => logSafe('error', fields),
});
const spineProject = createSpineProjectHost({ log: (fields) => logSafe('error', fields) });
const vlmAnalysis = createVlmAnalysisHost({
  sessions,
  assertPublicProviderEndpoint,
  fetchImpl: guardedProviderFetch,
  log: (fields) => logSafe('error', fields),
});
delete process.env.COMPONENT_WORKSPACE_TEMPLATE_LIBRARY_ROOT;
const jobs = new JobRepository(jobRoot, drafts);
const jobLocks = new JobLockManager(path.join(jobRoot, 'locks'));
const jobLogger = new RotatingJobLogger(path.join(jobRoot, 'logs'));
const jobExecutor = new JobExecutor(jobs, jobLocks, jobLogger);
const providerCanaries = new ProviderCanaryStore(path.join(jobRoot, 'provider-canary'));
for (const profile of DMXAPI_OPERATION_PROFILES) providerCanaries.ensurePending(profile.profileId);
const startupRecovery = recoverWorkspaceJobs({ repository: jobs, locks: jobLocks });
const templates = new TemplateCatalogService(projectRoot);
const draftMappings = new DraftMappingStore(drafts, (templateKey, mappingRevisionId) => templates.mappingRevision(templateKey, mappingRevisionId));
const componentContexts = new ComponentContextStore(drafts);
const componentDisplays = new ComponentDisplayStore(drafts);
const cutCandidates = new CutCandidateStore(drafts);
const drawingSessions = new DrawingSessionStore(drafts);
const localActions = new LocalComponentActions(drafts);
const generationEvidence = new GenerationEvidenceStore(drafts);
const materialRoot = path.resolve(process.env.COMPONENT_WORKSPACE_MATERIAL_ROOT?.trim() || path.resolve(projectRoot, '..', 'outputs', 'material-library'));
delete process.env.COMPONENT_WORKSPACE_MATERIAL_ROOT;
const materialLibrary = new GeneratedMaterialLibrary(materialRoot);
const providerGeneration = new ProviderGenerationService({ drafts, evidence: generationEvidence, jobs, executor: jobExecutor, materials: materialLibrary, adapter: new DmxApiImagesAdapter(undefined, normalizeProviderPng), profiles: DMXAPI_OPERATION_PROFILES });
let productImageGeneration = null;
let productImageGenerationError = null;
let productImageGenerationRecoveryAction = null;
let productWorkspaceRecovery = { status: 'unavailable' };
let roleExportRecovery = { status: 'unavailable' };
let roleProductionApi = null;
try {
  const runtimeInputs = loadRoleProductionRuntimeInputs({ projectRoot, allowUnavailableCaptures: productHostMode === 'role-production-v3' });
  const foundation = runtimeInputs.gate;
  const profiles = runtimeInputs.profileArtifacts.map((artifact) => parseTemplateProductionProfile(JSON.parse(artifact.bytes.toString('utf8'))));
  roleProductionPreviewCaptures = indexRoleProductionPreviewCaptures(runtimeInputs, profiles);
  const productWorkspace = productWorkspaceTestRoot
    ? openProductWorkspaceForWrite({ mode: 'test-build', authorization: TEST_BUILD_WORKSPACE_AUTHORIZATION, root: productWorkspaceTestRoot })
    : openProductWorkspaceForWrite({ mode: 'local-product', authorization: LOCAL_PRODUCT_WORKSPACE_AUTHORIZATION });
  productWorkspaceRecovery = productWorkspace.recovery;
  const roleExportRoot = path.join(productWorkspace.root, 'packages', 'role-production');
  roleExportRecovery = new RoleProductionExportRecovery({ kernel: productWorkspace.kernel, exportRoot: roleExportRoot }).recover();
  productImageGeneration = new ProductImageGenerationBridge({
    kernel: productWorkspace.kernel,
    taskRoot: path.join(productWorkspace.root, 'execution'),
    gateRevision: foundation.gateRevision,
    profiles,
    foundationCurrent: () => {
      try { return loadRoleProductionRuntimeInputs({ projectRoot, allowUnavailableCaptures: productHostMode === 'role-production-v3' }).manifestRevision === runtimeInputs.manifestRevision; }
      catch { return false; }
    },
  });
  if (productHostMode === 'role-production-v3') roleProductionApi = createRoleProductionApi({ projectRoot, workspace: productWorkspace, foundation, taskRoot: path.join(productWorkspace.root, 'execution'), exportRoot: roleExportRoot, listLegacyDrafts: (options) => drafts.listDrafts(options), resolveProviderProjection: roleProductionProviderProjection, executeProviderImage: executeRoleProductionProviderImage });
  if (roleProductionApi?.ready) roleProductionPreviewCaptures = indexRoleProductionPreviewCaptures(roleProductionApi.runtime.runtimeInputs, profiles);
} catch (error) {
  productImageGenerationError = typeof error?.code === 'string' ? error.code : 'PRODUCT_IMAGE_RUNTIME_UNAVAILABLE';
  productImageGenerationRecoveryAction = typeof error?.recoveryAction === 'string' ? error.recoveryAction : 'rebuild-role-production-runtime-inputs';
  process.stderr.write(`${JSON.stringify({ level: 'error', event: 'product-runtime-unavailable', code: productImageGenerationError, recoveryAction: productImageGenerationRecoveryAction })}\n`);
}
// createRoleProductionApi turns its failure into an error code; report it in the log and in
// /api/health so start.ps1 can say why the host is not ready (WORKSPACE_LOCK_BUSY: a start that was
// stopped part-way still holds the workspace lock, for at most 5 minutes).
const roleProductionApiFailure = roleProductionApi && !roleProductionApi.ready
  ? { code: String(roleProductionApi.errorCode ?? 'ROLE_PRODUCTION_RUNTIME_UNAVAILABLE'), recoveryAction: roleProductionApi.errorCode === 'WORKSPACE_LOCK_BUSY' ? 'retry-after-workspace-lease-expiry' : 'restart-workspace-host' }
  : null;
if (roleProductionApiFailure) process.stderr.write(`${JSON.stringify({ level: 'error', event: 'role-production-unavailable', ...roleProductionApiFailure })}\n`);
const assemblyPreviews = new AssemblyPreviewStore(drafts);
const packageRoot = path.resolve(process.env.COMPONENT_WORKSPACE_PACKAGE_ROOT?.trim() || path.join(path.dirname(draftRoot), 'packages'));
delete process.env.COMPONENT_WORKSPACE_PACKAGE_ROOT;
const componentPackages = new ComponentPackageExporter({ packagesRoot: packageRoot, backupRoot: path.resolve(projectRoot, '..', 'assets', 'backup'), drafts });
let packageRecovery;
try { packageRecovery = componentPackages.recover(); }
catch (error) { packageRecovery = { schemaVersion: 'component-export-recovery-1', state: 'failed-closed-export-only', errorCode: typeof error?.code === 'string' ? error.code : 'component-export-recovery-failed' }; }

const requestCounters = new Map();
const thumbnailCache = new Map();
const server = http.createServer(async (request, response) => {
  const requestId = crypto.randomUUID();
  try {
    setSecurityHeaders(response);
    if (request.headers.host !== expectedHost) return json(response, 400, { error: { code: 'HOST_REJECTED', requestId } });
    const method = String(request.method ?? '').toUpperCase();
    const url = new URL(request.url ?? '/', expectedOrigin);
    if (url.origin !== expectedOrigin) return json(response, 400, { error: { code: 'REQUEST_TARGET_REJECTED', requestId } });

    if (method === 'GET' && url.pathname === '/api/health') {
      const health = createWorkspaceHealth({
        mode: productHostMode,
        legacyJobRecovery: 'completed',
        legacyPackageRecovery: packageRecovery?.state === 'failed-closed-export-only' ? 'failed' : 'completed',
        workspaceRecovery: productWorkspaceRecovery.status,
        roleExportRecovery: roleExportRecovery.status,
        bundleCurrent: roleProductionApi?.health.bundleCurrent ?? 'unavailable',
        taskRunRecovery: roleProductionApi?.health.taskRunRecovery ?? 'unavailable',
        roleProductionApiReady: roleProductionApi?.ready === true,
        recoveredJobCount: startupRecovery.recoveredJobs.length,
        runtimeInputFailure: productImageGenerationError ? { code: productImageGenerationError, recoveryAction: productImageGenerationRecoveryAction } : roleProductionApiFailure,
      });
      return json(response, health.recoveryReady ? 200 : 503, health);
    }
    if (templateLibrary.handles(url.pathname)) {
      if (!['GET', 'HEAD'].includes(method)) return json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', requestId } });
      const served = templateLibrary.serve(url.pathname);
      if (served.json) return json(response, served.status, served.json);
      response.statusCode = served.status;
      response.setHeader('Content-Type', served.contentType);
      response.setHeader('Content-Length', String(served.bytes.length));
      response.setHeader('Cache-Control', served.immutable ? 'public, max-age=31536000, immutable' : 'no-store');
      return response.end(method === 'HEAD' ? undefined : served.bytes);
    }
    if (url.pathname.startsWith('/role-production-preview-assets/')) {
      if (!['GET', 'HEAD'].includes(method)) return json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', requestId } });
      const resolved = resolveRoleProductionPreviewAsset(url.pathname);
      if (!resolved) return json(response, 404, { error: { code: 'ROLE_PRODUCTION_PREVIEW_ASSET_NOT_FOUND', requestId } });
      response.statusCode = 200;
      response.setHeader('Content-Type', 'image/png');
      response.setHeader('Content-Length', String(resolved.size));
      response.setHeader('Cache-Control', url.searchParams.get('assetRevision') === resolved.assetRevision
        ? 'private, max-age=31536000, immutable'
        : 'no-store');
      if (method === 'HEAD') return response.end();
      if (resolved.bytes) return response.end(resolved.bytes);
      return fs.createReadStream(resolved.filename).pipe(response);
    }
    if (url.pathname.startsWith('/role-production-runtime-assets/')) {
      if (!['GET', 'HEAD'].includes(method)) return json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', requestId } });
      const resolved = resolveRoleProductionRuntimeAsset(url.pathname);
      if (!resolved) return json(response, 404, { error: { code: 'ROLE_PRODUCTION_RUNTIME_ASSET_NOT_FOUND', requestId } });
      response.statusCode = 200;
      response.setHeader('Content-Type', resolved.mediaType);
      response.setHeader('Content-Length', String(resolved.size));
      response.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      if (method === 'HEAD') return response.end();
      return fs.createReadStream(resolved.filename).pipe(response);
    }
    if (method === 'GET' && url.pathname.startsWith('/api/resources/')) {
      const resourceId = decodeURIComponent(url.pathname.slice('/api/resources/'.length));
      const resolved = resources.resolve(resourceId);
      if (!resolved.ok) return json(response, resolved.status, { error: { code: resolved.code, requestId } });
      response.statusCode = 200;
      response.setHeader('Content-Type', resolved.contentType);
      response.setHeader('Cache-Control', 'no-store');
      return fs.createReadStream(resolved.filePath).pipe(response);
    }

    if (method === 'POST' && url.pathname === '/api/session/bootstrap') {
      if (validateOriginAndJson(request, response, requestId)) return;
      const body = await readJsonBody(request, 4096);
      const redeemed = sessions.redeemBootstrapToken(body.token);
      if (!redeemed.ok) return json(response, redeemed.code === 'BOOTSTRAP_TOKEN_CONSUMED' ? 409 : 401, { error: { code: redeemed.code, requestId } });
      response.setHeader('Set-Cookie', `component_workspace_session=${redeemed.cookieValue}; HttpOnly; SameSite=Strict; Path=/`);
      return json(response, 200, { schemaVersion: 'workspace-session-bootstrap-1', ok: true });
    }

    if (url.pathname.startsWith('/api/')) {
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) {
        return json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', requestId } });
      }
      const isReadRateTier = method === 'GET' || (method === 'POST' && url.pathname === '/api/local-workflow-generation/requests/batch-status');
      if (!allowApiRequest(request.socket.remoteAddress, isReadRateTier)) return json(response, 429, { error: { code: 'RATE_LIMITED', requestId } });
      if (method !== 'GET' && validateOriginAndJson(request, response, requestId)) return;
      const cookieValue = parseCookie(request.headers.cookie, 'component_workspace_session');
      const sessionHash = sessions.resolveSession(cookieValue);
      if (!sessionHash) return json(response, 401, { error: { code: 'SESSION_REQUIRED', requestId } });

      const legacyBoundary = evaluateLegacyBoundary({ mode: productHostMode, method, pathname: url.pathname });
      if (!legacyBoundary.allowed) return json(response, 409, { error: { code: legacyBoundary.errorCode, requestId }, legacyReadOnly: true });

      if (url.pathname.startsWith(TEMPLATE_LIBRARY_API)) {
        const body = method === 'POST' ? await readJsonBody(request, TEMPLATE_LIBRARY_MAX_BODY_BYTES) : null;
        const result = await templateLibrary.dispatch({ method, pathname: url.pathname, body });
        return json(response, result.status, result.body);
      }

      if (url.pathname.startsWith(SPINE_PROJECT_API)) {
        const body = method === 'POST' ? await readJsonBody(request, SPINE_PROJECT_MAX_BODY_BYTES) : null;
        const result = await spineProject.dispatch({ method, pathname: url.pathname, body });
        return json(response, result.status, result.body);
      }

      if (url.pathname.startsWith('/api/local-inference/')) {
        const body = method === 'POST' ? await readJsonBody(request, LOCAL_INFERENCE_MAX_BODY_BYTES) : null;
        const result = await localInference.dispatch({ method, pathname: url.pathname, body });
        return json(response, result.status, result.body);
      }

      if (url.pathname.startsWith('/api/local-workflow-generation')) {
        const body = method === 'POST' ? await readJsonBody(request, 48 * 1024 * 1024) : null;
        const result = await localWorkflowGeneration.dispatch({ method, pathname: url.pathname, body, sessionHash, searchParams: url.searchParams });
        if (result.binary) { response.statusCode = result.status; response.setHeader('Content-Type', result.binary.mediaType); response.setHeader('Cache-Control', 'private, no-store'); return response.end(result.binary.bytes); }
        return json(response, result.status, result.body);
      }

      if (url.pathname.startsWith('/api/role-production')) {
        if (!roleProductionApi) return json(response, 503, { error: { code: productImageGenerationError ?? 'ROLE_PRODUCTION_RUNTIME_UNAVAILABLE', recoveryAction: productImageGenerationRecoveryAction ?? 'rebuild-role-production-runtime-inputs', requestId }, realOrExternalProviderRequests: 0 });
        const body = method === 'POST' ? await readJsonBody(request, 24 * 1024 * 1024) : null;
        const result = await roleProductionApi.dispatch({ method, pathname: url.pathname, body, sessionHash, searchParams: url.searchParams });
        if (result.handled && result.binary) {
          response.statusCode = result.status;
          response.setHeader('Content-Type', result.binary.mediaType);
          response.setHeader('Content-Length', String(result.binary.bytes.length));
          response.setHeader('Cache-Control', 'private, no-store');
          response.setHeader('X-Content-Type-Options', 'nosniff');
          if (result.binary.filename) response.setHeader('Content-Disposition', `attachment; filename="${result.binary.filename}"`);
          return response.end(result.binary.bytes);
        }
        if (result.handled) return json(response, result.status, { ...result.body, requestId });
      }

      if (method === 'GET' && url.pathname === '/api/session/status') {
        return json(response, 200, { schemaVersion: 'workspace-session-status-1', ...sessions.credentialStatus(sessionHash, DEFAULT_PROVIDER_ID) });
      }
      if (method === 'GET' && url.pathname === '/api/session/provider-credentials') return json(response, 200, { schemaVersion: 'provider-credential-status-list-1', credentials: sessions.credentialStatuses(sessionHash) });
      if (method === 'GET' && url.pathname === '/api/session/provider-configs') return json(response, 200, projectSanitizedProviderConfigs(sessionHash));
      if (method === 'GET' && url.pathname === VLM_API_CHOICES) {
        const result = vlmAnalysis.listChoices(sessionHash);
        return json(response, result.status, result.body);
      }
      if (method === 'POST' && url.pathname === VLM_API_ANALYZE) {
        const body = await readJsonBody(request, VLM_MAX_BODY_BYTES);
        const result = await vlmAnalysis.analyze(sessionHash, body);
        return json(response, result.status, result.body);
      }
      if (method === 'GET' && url.pathname === '/api/provider/model-choices') return json(response, 200, projectProviderModelChoices(sessionHash, url.searchParams.get('operation')));
      if (method === 'GET' && url.pathname === '/api/provider/status') return json(response, 200, projectConfiguredProviderStatus(sessionHash));
      if (method === 'PUT' && url.pathname === '/api/session/provider-configs') {
        const body = await readJsonBody(request, 512 * 1024);
        const providerConfig = parseSanitizedProviderConfigs(body);
        const sessionResult = sessions.setProviderConfigs(sessionHash, providerConfig.providers, providerConfig.defaultProviderId);
        providerConfigProjectionState = providerConfigProjectionStore.save(providerConfig, parseSanitizedProviderConfigs);
        return json(response, 200, { schemaVersion: 'provider-config-sync-result-1', synchronized: true, source: 'browser-api-settings-owner', manifestRevision: DMX_IMAGE_MANIFEST_REVISION, projectionRevision: providerConfigProjectionState.revision, ...sessionResult });
      }
      if (method === 'PUT' && url.pathname === '/api/session/provider-credential') {
        const body = await readJsonBody(request, 16 * 1024);
        exactBodyKeys(body, ['providerId', 'credential', 'endpointOrigin'], ['credential']);
        if (typeof body.credential !== 'string' || body.credential.length < 1 || Buffer.byteLength(body.credential, 'utf8') > 8192 || /[\r\n]/u.test(body.credential)) {
          return json(response, 400, { error: { code: 'CREDENTIAL_INPUT_INVALID', requestId } });
        }
        const endpointOrigin = body.endpointOrigin === undefined ? null : normalizeEndpointOrigin(body.endpointOrigin, allowLocalProviderFixture);
        if (body.endpointOrigin !== undefined && !endpointOrigin) return json(response, 400, { error: { code: 'CREDENTIAL_ENDPOINT_INVALID', requestId } });
        const metadata = sessions.setCredential(sessionHash, body.providerId ?? DEFAULT_PROVIDER_ID, body.credential, endpointOrigin);
        return json(response, 200, { schemaVersion: 'provider-credential-status-1', ...metadata });
      }
      if (method === 'DELETE' && url.pathname === '/api/session/provider-credential') {
        const body = await readJsonBody(request, 4096);
        exactBodyKeys(body, ['providerId'], []);
        const providerId = body.providerId ?? DEFAULT_PROVIDER_ID;
        sessions.clearCredential(sessionHash, providerId);
        return json(response, 200, { schemaVersion: 'provider-credential-status-1', providerId, configured: false, length: 0 });
      }
      if (method === 'POST' && url.pathname === '/api/session/provider-selections/invalidate') {
        const body = await readJsonBody(request, 4096);
        exactBodyKeys(body, [], []);
        return json(response, 200, { schemaVersion: 'provider-selection-invalidation-1', ...sessions.invalidateProviderSelections(sessionHash) });
      }
      if (method === 'POST' && url.pathname === '/api/provider/model-list') {
        const body = await readJsonBody(request, 32 * 1024);
        const input = parseProviderModelListRequest(body);
        const endpoint = new URL(input.baseUrl);
        if (endpoint.protocol !== 'https:' && !(allowLocalProviderFixture && endpoint.protocol === 'http:')) {
          return json(response, 400, { error: { code: 'PROVIDER_MODEL_LIST_ENDPOINT_UNSUPPORTED', requestId } });
        }
        await assertPublicProviderEndpoint(endpoint);
        const credential = sessions.readCredential(sessionHash, input.providerId);
        if (!credential) return json(response, 400, { error: { code: 'PROVIDER_CREDENTIAL_REQUIRED', requestId } });
        // A key held by the Host only ever goes to the address it was supplied with.
        if (!modelListTargetAllowed(sessions.readCredentialEndpointOrigin(sessionHash, input.providerId), input.baseUrl)) {
          return json(response, 400, { error: { code: 'PROVIDER_MODEL_LIST_ENDPOINT_MISMATCH', requestId } });
        }
        const result = await fetchProviderModelListFromHost(input, credential);
        return json(response, 200, { schemaVersion: 'provider-model-list-proxy-result-1', result });
      }
      if (method === 'POST' && url.pathname === '/api/workspace/resource-check') {
        const body = await readJsonBody(request, 4096);
        const resolved = resources.resolve(body.resourceId);
        if (!resolved.ok) return json(response, resolved.status, { error: { code: resolved.code, requestId } });
        return json(response, 200, { schemaVersion: 'workspace-resource-check-1', resourceId: body.resourceId, available: true });
      }
      if (method === 'GET' && url.pathname === '/api/drafts') {
        return json(response, 200, { schemaVersion: 'draft-list-1', drafts: drafts.listDrafts({ readOnly: url.searchParams.get('readOnly') === '1' }) });
      }
      if (method === 'GET' && url.pathname === '/api/templates') {
        return json(response, 200, { schemaVersion: 'template-launch-catalog-1', templates: await templates.list() });
      }
      if (method === 'GET' && url.pathname === '/api/material-library') return json(response, 200, { schemaVersion: 'generated-material-list-1', entries: materialLibrary.list() });
      const materialImageMatch = /^\/api\/material-library\/([0-9a-f-]+)\/image$/iu.exec(url.pathname);
      if (method === 'GET' && materialImageMatch) { const material = materialLibrary.readImage(materialImageMatch[1]); response.statusCode = 200; response.setHeader('Content-Type', 'image/png'); response.setHeader('Content-Length', String(material.bytes.length)); response.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); return response.end(material.bytes); }
      if (method === 'GET' && url.pathname === '/api/template-artifact') {
        const resolved = templates.resolveArtifact(url.searchParams.get('templateKey'), url.searchParams.get('ref'));
        if (url.searchParams.get('thumbnail') === '1') {
          const requestedEdge = Number(url.searchParams.get('size') || 48);
          const thumbnailEdge = Number.isSafeInteger(requestedEdge) && requestedEdge >= 48 && requestedEdge <= 256 ? requestedEdge : 48;
          const cacheKey = `${resolved.filename}\0${fs.statSync(resolved.filename).mtimeMs}\0thumb-${thumbnailEdge}`;
          let bytes = thumbnailCache.get(cacheKey);
          if (!bytes) { bytes = Buffer.from(createThumbnailPng(fs.readFileSync(resolved.filename), thumbnailEdge)); if (thumbnailCache.size >= 512) thumbnailCache.delete(thumbnailCache.keys().next().value); thumbnailCache.set(cacheKey, bytes); }
          response.statusCode = 200; response.setHeader('Content-Type', 'image/png'); response.setHeader('Content-Length', bytes.length); response.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); return response.end(bytes);
        }
        response.statusCode = 200; response.setHeader('Content-Type', resolved.mediaType); response.setHeader('Cache-Control', 'private, max-age=31536000, immutable'); return fs.createReadStream(resolved.filename).pipe(response);
      }
      const templateManifestMatch = /^\/api\/templates\/([^/]+)\/manifest$/iu.exec(url.pathname);
      if (method === 'GET' && templateManifestMatch) {
        return json(response, 200, { schemaVersion: 'template-manifest-result-1', manifest: templates.manifest(decodeURIComponent(templateManifestMatch[1])) });
      }
      if (method === 'POST' && url.pathname === '/api/drafts') {
        const body = await readJsonBody(request, 2 * 1024 * 1024);
        exactBodyKeys(body, ['templateManifest', 'title', 'now'], ['templateManifest', 'title']);
        const created = drafts.createDraft({ templateManifest: body.templateManifest, title: body.title, now: body.now });
        return json(response, 201, { schemaVersion: 'draft-create-result-1', draft: created.draft, headHash: created.head.current.sha256 });
      }
      const draftMatch = /^\/api\/drafts\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (method === 'GET' && draftMatch) {
        const loaded = drafts.loadDraft(draftMatch[1], undefined, { readOnly: url.searchParams.get('readOnly') === '1' });
        return json(response, 200, { schemaVersion: 'draft-load-result-1', draft: loaded.draft, headHash: loaded.head.current.sha256, recovery: loaded.recovery });
      }
      const closeMatch = /^\/api\/drafts\/([0-9a-f-]+)\/close$/iu.exec(url.pathname);
      if (method === 'POST' && closeMatch) {
        const body = await readJsonBody(request, 64); exactBodyKeys(body, []);
        return json(response, 200, { schemaVersion: 'draft-close-result-1', ...drafts.closeDraft(closeMatch[1]) });
      }
      const mappingMatch = /^\/api\/drafts\/([0-9a-f-]+)\/mapping$/iu.exec(url.pathname);
      if (method === 'GET' && mappingMatch) {
        return json(response, 200, { schemaVersion: 'draft-working-mapping-1', ...(await draftMappings.read(mappingMatch[1])) });
      }
      const contextMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/context$/iu.exec(url.pathname);
      if (contextMatch && method === 'GET') {
        const draftId = contextMatch[1]; const componentId = decodeURIComponent(contextMatch[2]); const working = await draftMappings.read(draftId); const component = working.manifest.components.find((entry) => entry.componentId === componentId); if (!component) throw safeError(404, 'CONTEXT_COMPONENT_NOT_FOUND'); const defaultBounds = component.layerBounds ?? component.manualPlacement ?? { x: 0, y: 0, width: component.sourcePngWidth ?? 1, height: component.sourcePngHeight ?? 1 }; const context = componentContexts.read(draftId, componentId, { x: defaultBounds.x, y: defaultBounds.y, width: defaultBounds.width, height: defaultBounds.height }); const display = componentDisplays.read(draftId, componentId); const loaded = drafts.loadDraft(draftId).draft; const master = loaded.designMasters.find((entry) => entry.masterId === loaded.activeDesignMasterId) ?? null; const masterHash = master?.artifactRef.replace(/^artifact:/u, '') ?? null; const artifactUrl = (ref) => ref ? `/api/template-artifact?templateKey=${encodeURIComponent(working.manifest.templateKey)}&ref=${encodeURIComponent(ref)}` : null; return json(response, 200, { schemaVersion: 'component-context-result-1', componentId, context, display, templateVisibleByDefault: component.visibleByDefault, sources: { psdOriginal: { role: 'psd-component-original', available: Boolean(component.originalLayerPreviewRef), artifactRef: component.originalLayerPreviewRef, hash: hashFromRef(component.originalLayerPreviewRef), url: artifactUrl(component.originalLayerPreviewRef) }, templateComposite: { role: 'template-assembly-position', available: true, artifactRef: working.manifest.composite.artifactRef, hash: working.manifest.composite.sha256, url: artifactUrl(working.manifest.composite.artifactRef), bounds: component.layerBounds ?? component.manualPlacement }, designMaster: { role: 'new-character-full', available: Boolean(master), artifactRef: master?.artifactRef ?? null, hash: masterHash, url: masterHash ? `/api/drafts/${draftId}/artifacts/${masterHash}` : null, alignment: master?.alignment ?? null }, localReference: { role: 'new-character-local', available: Boolean(master), hash: componentContexts.localReferenceHash(masterHash, master?.alignment ?? null, componentId, context.value.localBounds), bounds: context.value.localBounds } } });
      }
      if (contextMatch && method === 'PUT') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['localBounds', 'expectedContextRevisionId', 'now'], ['localBounds', 'expectedContextRevisionId']); const result = componentContexts.save(contextMatch[1], decodeURIComponent(contextMatch[2]), body.localBounds, body.expectedContextRevisionId, body.now); return json(response, 200, { schemaVersion: 'component-context-save-result-1', ...result }); }
      const displayMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/display$/iu.exec(url.pathname);
      if (displayMatch && method === 'GET') return json(response, 200, { schemaVersion: 'component-display-result-1', display: componentDisplays.read(displayMatch[1], decodeURIComponent(displayMatch[2])) });
      if (displayMatch && method === 'PUT') { const body = await readJsonBody(request, 4096); exactBodyKeys(body, ['showHiddenOriginal', 'expectedDisplayRevisionId', 'now'], ['showHiddenOriginal', 'expectedDisplayRevisionId']); const display = componentDisplays.save(displayMatch[1], decodeURIComponent(displayMatch[2]), body.showHiddenOriginal, body.expectedDisplayRevisionId, body.now); return json(response, 200, { schemaVersion: 'component-display-save-result-1', display }); }
      if (method === 'POST' && mappingMatch) {
        const command = parseMappingCommand(await readJsonBody(request, 64 * 1024));
        return json(response, 200, { schemaVersion: 'draft-working-mapping-1', ...(await draftMappings.apply(mappingMatch[1], command)) });
      }
      const masterPromptMatch = /^\/api\/drafts\/([0-9a-f-]+)\/prompts\/master$/iu.exec(url.pathname);
      if (method === 'PUT' && masterPromptMatch) {
        const body = await readJsonBody(request, 256 * 1024); exactBodyKeys(body, ['masterPrompt', 'expectedDraftHeadHash', 'now'], ['masterPrompt']);
        const saved = drafts.saveMasterPrompt(masterPromptMatch[1], body.masterPrompt, { now: body.now, expectedCurrentHeadHash: body.expectedDraftHeadHash });
        return json(response, 200, { schemaVersion: 'draft-save-result-1', draft: saved.draft, headHash: saved.head.current.sha256 });
      }
      const componentPromptMatch = /^\/api\/drafts\/([0-9a-f-]+)\/prompts\/([^/]+)$/iu.exec(url.pathname);
      if (method === 'PUT' && componentPromptMatch) {
        const body = await readJsonBody(request, 256 * 1024); exactBodyKeys(body, ['componentPrompt', 'repairPrompt', 'expectedDraftHeadHash', 'now'], ['componentPrompt', 'repairPrompt']);
        const saved = drafts.saveComponentPrompt(componentPromptMatch[1], decodeURIComponent(componentPromptMatch[2]), body.componentPrompt, body.repairPrompt, { now: body.now, expectedCurrentHeadHash: body.expectedDraftHeadHash });
        return json(response, 200, { schemaVersion: 'draft-save-result-1', draft: saved.draft, headHash: saved.head.current.sha256 });
      }
      const importMatch = /^\/api\/drafts\/([0-9a-f-]+)\/masters\/import$/iu.exec(url.pathname);
      if (method === 'POST' && importMatch) {
        const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['sourceBase64', 'mediaType', 'userPrompt', 'expectedDraftHeadHash', 'now'], ['sourceBase64', 'mediaType']);
        if (typeof body.sourceBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(body.sourceBase64)) throw safeError(400, 'DRAFT_MASTER_BASE64_INVALID');
        const sourceBytes = Buffer.from(body.sourceBase64, 'base64'); const normalizedPngBytes = normalizeImportedImage(projectRoot, sourceBytes, body.mediaType);
        const imported = drafts.importDesignMaster(importMatch[1], { sourceBytes, sourceMediaType: body.mediaType, normalizedPngBytes, userPrompt: body.userPrompt, expectedCurrentHeadHash: body.expectedDraftHeadHash, now: body.now });
        return json(response, 201, { schemaVersion: 'draft-master-import-result-1', draft: imported.draft, headHash: imported.head.current.sha256, master: imported.master });
      }
      const masterMatch = /^\/api\/drafts\/([0-9a-f-]+)\/masters\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (method === 'GET' && masterMatch) return json(response, 200, { schemaVersion: 'draft-master-result-1', master: drafts.readMasterImport(masterMatch[1], masterMatch[2]) });
      const alignmentMatch = /^\/api\/drafts\/([0-9a-f-]+)\/masters\/([0-9a-f-]+)\/alignment$/iu.exec(url.pathname);
      if (method === 'PUT' && alignmentMatch) {
        const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['alignment', 'confirmed', 'expectedDraftHeadHash', 'now'], ['alignment', 'confirmed']);
        const saved = drafts.saveMasterAlignment(alignmentMatch[1], alignmentMatch[2], body.alignment, body.confirmed, { now: body.now, expectedCurrentHeadHash: body.expectedDraftHeadHash });
        return json(response, 200, { schemaVersion: 'draft-save-result-1', draft: saved.draft, headHash: saved.head.current.sha256 });
      }
      const artifactMatch = /^\/api\/drafts\/([0-9a-f-]+)\/artifacts\/(sha256-[a-f0-9]{64})$/iu.exec(url.pathname);
      if (method === 'GET' && artifactMatch) {
        const artifact = drafts.readArtifact(artifactMatch[1], `artifact:${artifactMatch[2]}`); response.statusCode = 200; response.setHeader('Content-Type', artifact.pointer.mediaType); response.setHeader('Content-Length', String(artifact.bytes.length)); response.setHeader('Cache-Control', 'no-store'); return response.end(artifact.bytes);
      }
      const generationPrepareMatch = /^\/api\/drafts\/([0-9a-f-]+)\/generation\/prepare$/iu.exec(url.pathname);
      const generationExecuteMatch = /^\/api\/drafts\/([0-9a-f-]+)\/generation\/execute$/iu.exec(url.pathname);
      const generationEvidenceMatch = /^\/api\/drafts\/([0-9a-f-]+)\/generation-evidence\/(sha256-[a-f0-9]{64})$/iu.exec(url.pathname);
      if (generationPrepareMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['componentId', 'size', 'quality', 'sourceAssetIds', 'providerSelection'], ['componentId', 'size', 'quality', 'providerSelection']); const preparedResult = await prepareGenerationContext(generationPrepareMatch[1], body, sessionHash); const { runtimePin, ...result } = preparedResult; sessions.pinProviderSelection(sessionHash, result.evidenceRef, runtimePin); const loaded = drafts.loadDraft(generationPrepareMatch[1]); return json(response, 201, { ...result, providerSelection: result.providerSelection, draft: loaded.draft, headHash: loaded.head.current.sha256, networkIssued: false }); }
      if (generationExecuteMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['evidenceRef', 'expectedCurrentRevisionId', 'addToLibrary', 'costAcknowledged', 'providerSelection'], ['evidenceRef', 'addToLibrary', 'costAcknowledged', 'providerSelection']); if (typeof body.evidenceRef !== 'string' || typeof body.addToLibrary !== 'boolean' || body.costAcknowledged !== true) throw safeError(400, 'PROVIDER_EXECUTION_CONFIRMATION_REQUIRED'); if (!productImageGeneration) throw safeError(503, productImageGenerationError ?? 'PRODUCT_IMAGE_RUNTIME_UNAVAILABLE'); const prepared = generationEvidence.read(generationExecuteMatch[1], body.evidenceRef); const runtimePin = sessions.readProviderSelectionPin(sessionHash, body.evidenceRef); if (!runtimePin || !runtimePin.productContext || !sameRuntimeSelection(body.providerSelection, runtimePin.selection) || runtimePin.profile.profileId !== prepared.operationProfileId) throw safeError(409, 'PROVIDER_SELECTION_STALE'); const { selection, profile } = runtimePin; const current = await runtimeProviderProfile(selection, profile.operation, sessionHash); if (!sameRuntimeSelection(current.selection, selection) || current.profile.endpoint !== profile.endpoint) throw safeError(409, 'PROVIDER_SELECTION_STALE'); await assertPublicProviderEndpoint(new URL(profile.endpoint)); const credential = sessions.readCredential(sessionHash, selection.providerId); if (!credential) throw safeError(400, 'PROVIDER_CREDENTIAL_REQUIRED'); const artifacts = new DraftArtifactStore(path.join(drafts.root, generationExecuteMatch[1], 'artifacts')); const formal = await productImageGeneration.execute({ context: runtimePin.productContext, evidence: prepared, binding: current.binding, profile, credential, resolveArtifact: (artifactRef) => { const artifact = artifacts.read(artifactRef); return { bytes: artifact.bytes, mediaType: artifact.pointer.mediaType }; }, fetchImpl: guardedProviderFetch, userActionId: `provider-${prepared.requestId}` }); if (formal.execution.run.state !== 'succeeded') throw safeError(409, `PRODUCT_IMAGE_JOB_${formal.execution.run.state.toUpperCase()}`); const result = await providerGeneration.deliverPreparedResult({ draftId: generationExecuteMatch[1], evidenceRef: body.evidenceRef, profile, providerResult: formal.decodedResult, expectedCurrentRevisionId: body.expectedCurrentRevisionId, addToLibrary: body.addToLibrary, owner: `provider-delivery-${requestId}` }); if (result.job.state !== 'succeeded' || !result.output) throw safeError(409, `PROVIDER_DELIVERY_JOB_${result.job.state.toUpperCase()}`); const loaded = drafts.loadDraft(generationExecuteMatch[1]); return json(response, result.idempotent ? 200 : 201, { schemaVersion: 'provider-generation-execution-result-2', ...result, formalTaskRun: formal.execution.run, draft: loaded.draft, headHash: loaded.head.current.sha256, networkIssued: !formal.execution.idempotent }); }
      if (generationEvidenceMatch && method === 'GET') return json(response, 200, { schemaVersion: 'generation-evidence-read-result-1', evidence: generationEvidence.read(generationEvidenceMatch[1], `generation-evidence:${generationEvidenceMatch[2]}`) });
      const previewMatch = /^\/api\/drafts\/([0-9a-f-]+)\/assembly-preview$/iu.exec(url.pathname);
      if (previewMatch && method === 'GET') return json(response, 200, { schemaVersion: 'assembly-preview-read-result-1', preview: assemblyPreviews.readCurrent(previewMatch[1]) });
      if (previewMatch && method === 'POST') { const body = await readJsonBody(request, 4096); exactBodyKeys(body, ['mode'], ['mode']); if (!['accepted-with-template-fallback', 'current-with-template-fallback'].includes(body.mode)) throw safeError(400, 'PREVIEW_MODE_INVALID'); const draftId = previewMatch[1]; const working = await draftMappings.read(draftId); const draft = drafts.loadDraft(draftId).draft; const inputHash = `sha256-${crypto.createHash('sha256').update(JSON.stringify({ templatePin: draft.templatePin, mappingRevisionId: working.revision.mappingRevisionId, mode: body.mode, componentStates: draft.componentStates })).digest('hex')}`; const created = jobs.create({ jobType: 'preview', draftId, componentId: null, idempotencyKey: `preview:${draftId}:${inputHash}`, inputHashes: [inputHash], executionKind: 'local', lockClaims: [`draft-preview:${draftId}`], timeoutMs: 120_000 }); let preview = assemblyPreviews.readCurrent(draftId); let job = created.job; if (!created.idempotent || created.job.state !== 'succeeded') job = await jobExecutor.execute(created.job.jobId, `preview-${requestId}`, async () => { preview = assemblyPreviews.render(draftId, working.manifest, (ref) => fs.readFileSync(templates.resolveArtifact(working.manifest.templateKey, ref).filename), { mode: body.mode }).preview; const { artifactRef, sha256, mediaType, byteLength } = preview.output; return { outputArtifacts: [{ artifactRef, sha256, mediaType, byteLength }] }; }); else preview = assemblyPreviews.readCurrent(draftId); if (job.state !== 'succeeded' || !preview) throw safeError(409, `PREVIEW_JOB_${job.state.toUpperCase()}`); return json(response, created.idempotent ? 200 : 201, { schemaVersion: 'assembly-preview-create-result-1', preview, job, idempotent: created.idempotent }); }
      const exportProjectionMatch = /^\/api\/drafts\/([0-9a-f-]+)\/export-projection$/iu.exec(url.pathname);
      const exportPackageMatch = /^\/api\/drafts\/([0-9a-f-]+)\/export-package$/iu.exec(url.pathname);
      if (exportProjectionMatch && method === 'GET') { const policy = url.searchParams.get('policy') || 'accepted-only'; if (!['accepted-only', 'accepted-plus-original', 'selected', 'all-revisions'].includes(policy)) throw safeError(400, 'EXPORT_POLICY_INVALID'); const selected = (url.searchParams.get('selected') || '').split(',').filter(Boolean); const working = await draftMappings.read(exportProjectionMatch[1]); const projection = componentPackages.project(exportProjectionMatch[1], working.manifest, policy, selected); return json(response, 200, { ...projection, exportHead: componentPackages.readHead(), recovery: packageRecovery }); }
      if (exportPackageMatch && method === 'POST') { const body = await readJsonBody(request, 64 * 1024); exactBodyKeys(body, ['commandId', 'packageId', 'policy', 'selectedComponentIds', 'expectedExportHead'], ['commandId', 'packageId', 'policy']); if (!['accepted-only', 'accepted-plus-original', 'selected', 'all-revisions'].includes(body.policy) || (body.selectedComponentIds !== undefined && (!Array.isArray(body.selectedComponentIds) || !body.selectedComponentIds.every((entry) => typeof entry === 'string')))) throw safeError(400, 'EXPORT_REQUEST_INVALID'); const draftId = exportPackageMatch[1]; const working = await draftMappings.read(draftId); const draft = drafts.loadDraft(draftId).draft; const inputHash = `sha256-${crypto.createHash('sha256').update(JSON.stringify({ commandId: body.commandId, packageId: body.packageId, policy: body.policy, selectedComponentIds: body.selectedComponentIds ?? [], expectedExportHead: body.expectedExportHead ?? null, draftHead: draft.updatedAt, mappingRevisionId: working.revision.mappingRevisionId })).digest('hex')}`; const created = jobs.create({ jobType: 'export', draftId, componentId: null, idempotencyKey: `export:${body.commandId}`, inputHashes: [inputHash], executionKind: 'local', lockClaims: [`draft-export:${draftId}`, 'component-package-head'], timeoutMs: 120_000 }); let result = null; let job = created.job; if (!created.idempotent || created.job.state !== 'succeeded') job = await jobExecutor.execute(created.job.jobId, `export-${requestId}`, async () => { const preview = assemblyPreviews.render(draftId, working.manifest, (ref) => fs.readFileSync(templates.resolveArtifact(working.manifest.templateKey, ref).filename), { mode: 'accepted-with-template-fallback' }).preview; result = componentPackages.exportPackage(draftId, working.manifest, (ref) => fs.readFileSync(templates.resolveArtifact(working.manifest.templateKey, ref).filename), preview, { commandId: body.commandId, packageId: body.packageId, policy: body.policy, selectedComponentIds: body.selectedComponentIds ?? [], expectedExportHead: Object.prototype.hasOwnProperty.call(body, 'expectedExportHead') ? body.expectedExportHead : undefined }); return { outputArtifacts: [] }; }); else result = { state: 'idempotent', manifest: componentPackages.reloadPackage(body.packageId), receipt: null }; if (job.state !== 'succeeded' || !result) throw safeError(409, `EXPORT_JOB_${job.state.toUpperCase()}`); return json(response, created.idempotent ? 200 : 201, { schemaVersion: 'component-package-export-result-1', ...result, job, packagePath: path.join(packageRoot, body.packageId) }); }
      const cutMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/cut$/iu.exec(url.pathname);
      const cutImportMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/cut\/import$/iu.exec(url.pathname);
      const cutPreviewMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/cut\/preview$/iu.exec(url.pathname);
      const cutCancelMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/cut\/cancel$/iu.exec(url.pathname);
      if (cutMatch && method === 'GET') { const draftId = cutMatch[1]; const componentId = decodeURIComponent(cutMatch[2]); return json(response, 200, { schemaVersion: 'component-cut-result-1', current: cutCandidates.readCurrent(draftId, componentId), revisions: cutCandidates.list(draftId, componentId) }); }
      if (cutImportMatch && method === 'POST') {
        const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['sourceBase64', 'mediaType', 'sourceRole', 'spec', 'expectedCutRevisionId', 'now'], ['sourceBase64', 'mediaType', 'sourceRole', 'spec']);
        const sourceBytes = decodeBase64(body.sourceBase64); const normalizedPngBytes = normalizeImportedImage(projectRoot, sourceBytes, body.mediaType, 'rgba'); const result = cutCandidates.importSource(cutImportMatch[1], decodeURIComponent(cutImportMatch[2]), { sourceBytes, mediaType: body.mediaType, normalizedPngBytes, sourceRole: body.sourceRole, spec: body.spec, expectedCutRevisionId: body.expectedCutRevisionId, now: body.now });
        return json(response, 201, { schemaVersion: 'component-cut-import-result-1', ...result });
      }
      if (cutPreviewMatch && method === 'POST') {
        const body = await readJsonBody(request, 2 * 1024 * 1024); exactBodyKeys(body, ['spec', 'usePsdMask', 'invertPsdMask', 'expectedCutRevisionId', 'now'], ['spec', 'usePsdMask', 'invertPsdMask', 'expectedCutRevisionId']); const draftId = cutPreviewMatch[1]; const componentId = decodeURIComponent(cutPreviewMatch[2]); let mask;
        if (body.usePsdMask) { const working = await draftMappings.read(draftId); const component = working.manifest.components.find((entry) => entry.componentId === componentId); if (!component?.originalMaskRef) throw safeError(400, 'CUT_PSD_MASK_UNAVAILABLE'); const resolved = templates.resolveArtifact(working.manifest.templateKey, component.originalMaskRef); mask = { enabled: true, inverted: body.invertPsdMask === true, normalizedPngBytes: normalizeImportedImage(projectRoot, fs.readFileSync(resolved.filename), 'image/png', 'mask-alpha'), sourceRef: component.originalMaskRef, placement: component.layerBounds ?? component.manualPlacement }; }
        else mask = { enabled: false, inverted: false, sourceRef: null, placement: null };
        const result = cutCandidates.render(draftId, componentId, { spec: body.spec, mask, expectedCutRevisionId: body.expectedCutRevisionId, now: body.now }); return json(response, 201, { schemaVersion: 'component-cut-preview-result-1', ...result });
      }
      if (cutMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['expectedCutRevisionId', 'expectedCurrentRevisionId', 'now'], ['expectedCutRevisionId']); const result = cutCandidates.confirm(cutMatch[1], decodeURIComponent(cutMatch[2]), body); return json(response, 201, { schemaVersion: 'component-cut-confirm-result-1', ...result }); }
      if (cutCancelMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['expectedCutRevisionId'], ['expectedCutRevisionId']); const current = cutCandidates.readCurrent(cutCancelMatch[1], decodeURIComponent(cutCancelMatch[2])); if ((current?.cutRevisionId ?? null) !== body.expectedCutRevisionId) throw safeError(409, 'CUT_HEAD_CONFLICT'); const componentState = drafts.loadDraft(cutCancelMatch[1]).draft.componentStates[decodeURIComponent(cutCancelMatch[2])]; return json(response, 200, { schemaVersion: 'component-cut-cancel-result-1', cancelled: true, componentState, current }); }
      const drawingMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing$/iu.exec(url.pathname);
      const drawingStartMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing\/start$/iu.exec(url.pathname);
      const drawingSaveMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing\/save$/iu.exec(url.pathname);
      const drawingImportMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing\/import-layer$/iu.exec(url.pathname);
      const drawingMaskMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing\/user-mask$/iu.exec(url.pathname);
      const drawingSubmitMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/drawing\/submit$/iu.exec(url.pathname);
      if (drawingMatch && method === 'GET') { const draftId = drawingMatch[1]; const componentId = decodeURIComponent(drawingMatch[2]); return json(response, 200, { schemaVersion: 'component-drawing-result-1', current: drawingSessions.readCurrent(draftId, componentId), revisions: drawingSessions.list(draftId, componentId) }); }
      if (drawingStartMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['baseMode', 'canvas', 'expectedDrawingRevisionId', 'now'], ['baseMode', 'canvas']); const result = drawingSessions.start(drawingStartMatch[1], decodeURIComponent(drawingStartMatch[2]), body); return json(response, 201, { schemaVersion: 'component-drawing-start-result-1', ...result }); }
      if (drawingImportMatch && method === 'POST') { const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['sourceBase64', 'mediaType', 'expectedDrawingRevisionId', 'now'], ['sourceBase64', 'mediaType', 'expectedDrawingRevisionId']); const sourceBytes = decodeBase64(body.sourceBase64); const normalizedPngBytes = normalizeImportedImage(projectRoot, sourceBytes, body.mediaType, 'rgba'); const result = drawingSessions.addImportLayer(drawingImportMatch[1], decodeURIComponent(drawingImportMatch[2]), { sourceBytes, mediaType: body.mediaType, normalizedPngBytes, expectedDrawingRevisionId: body.expectedDrawingRevisionId, now: body.now }); return json(response, 201, { schemaVersion: 'component-drawing-import-result-1', ...result }); }
      if (drawingMaskMatch && method === 'POST') { const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['sourceBase64', 'mediaType', 'placement', 'expectedDrawingRevisionId', 'now'], ['sourceBase64', 'mediaType', 'placement', 'expectedDrawingRevisionId']); const sourceBytes = decodeBase64(body.sourceBase64); const normalizedMaskPngBytes = normalizeImportedImage(projectRoot, sourceBytes, body.mediaType, 'mask-alpha'); const result = drawingSessions.setUserMask(drawingMaskMatch[1], decodeURIComponent(drawingMaskMatch[2]), { sourceBytes, mediaType: body.mediaType, normalizedMaskPngBytes, placement: body.placement, expectedDrawingRevisionId: body.expectedDrawingRevisionId, now: body.now }); return json(response, 201, { schemaVersion: 'component-drawing-mask-result-1', ...result }); }
      if (drawingSaveMatch && method === 'POST') { const body = await readJsonBody(request, 4 * 1024 * 1024); exactBodyKeys(body, ['canvas', 'baseVisible', 'imports', 'strokes', 'appliedStrokeCount', 'usePsdMask', 'invertPsdMask', 'userMask', 'expectedDrawingRevisionId', 'now'], ['canvas', 'baseVisible', 'imports', 'strokes', 'appliedStrokeCount', 'usePsdMask', 'invertPsdMask', 'userMask', 'expectedDrawingRevisionId']); const draftId = drawingSaveMatch[1]; const componentId = decodeURIComponent(drawingSaveMatch[2]); let psdMask;
        if (body.usePsdMask) { const working = await draftMappings.read(draftId); const component = working.manifest.components.find((entry) => entry.componentId === componentId); if (!component?.originalMaskRef) throw safeError(400, 'DRAWING_PSD_MASK_UNAVAILABLE'); const resolved = templates.resolveArtifact(working.manifest.templateKey, component.originalMaskRef); psdMask = { enabled: true, inverted: body.invertPsdMask === true, normalizedPngBytes: normalizeImportedImage(projectRoot, fs.readFileSync(resolved.filename), 'image/png', 'mask-alpha'), sourceRef: component.originalMaskRef, placement: component.layerBounds ?? component.manualPlacement }; } else psdMask = { enabled: false, inverted: body.invertPsdMask === true };
        const result = drawingSessions.save(draftId, componentId, { canvas: body.canvas, baseVisible: body.baseVisible, imports: body.imports, strokes: body.strokes, appliedStrokeCount: body.appliedStrokeCount, psdMask, userMask: body.userMask, expectedDrawingRevisionId: body.expectedDrawingRevisionId, now: body.now }); return json(response, 201, { schemaVersion: 'component-drawing-save-result-1', ...result }); }
      if (drawingSubmitMatch && method === 'POST') { const body = await readJsonBody(request, 16 * 1024); exactBodyKeys(body, ['expectedDrawingRevisionId', 'expectedCurrentRevisionId', 'now'], ['expectedDrawingRevisionId']); const result = drawingSessions.submit(drawingSubmitMatch[1], decodeURIComponent(drawingSubmitMatch[2]), body); return json(response, 201, { schemaVersion: 'component-drawing-submit-result-1', ...result }); }
      const localActionMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/local-action$/iu.exec(url.pathname);
      const localProjectionMatch = /^\/api\/drafts\/([0-9a-f-]+)\/local-actions\/projection$/iu.exec(url.pathname);
      const localBatchMatch = /^\/api\/drafts\/([0-9a-f-]+)\/local-actions\/batch$/iu.exec(url.pathname);
      if (localProjectionMatch && method === 'GET') return json(response, 200, { schemaVersion: 'local-action-projection-1', projection: localActions.projection(localProjectionMatch[1]) });
      if (localActionMatch && method === 'POST') { const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['action', 'sourceBase64', 'mediaType', 'expectedCurrentRevisionId', 'now'], ['action']); const draftId = localActionMatch[1]; const componentId = decodeURIComponent(localActionMatch[2]); const result = performLocalAction(draftId, componentId, body); const loaded = drafts.loadDraft(draftId); return json(response, 201, { schemaVersion: 'local-action-result-1', action: body.action, result, draft: loaded.draft, headHash: loaded.head.current.sha256, projection: localActions.projection(draftId) }); }
      if (localBatchMatch && method === 'POST') { const body = await readJsonBody(request, 44 * 1024 * 1024); exactBodyKeys(body, ['items'], ['items']); if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 200) throw safeError(400, 'LOCAL_BATCH_ITEMS_INVALID'); const results = []; for (const item of body.items) { try { exactBodyKeys(item, ['componentId', 'action', 'sourceBase64', 'mediaType', 'expectedCurrentRevisionId', 'now'], ['componentId', 'action']); results.push({ componentId: item.componentId, action: item.action, status: 'succeeded', result: performLocalAction(localBatchMatch[1], item.componentId, item) }); } catch (error) { results.push({ componentId: String(item?.componentId ?? ''), action: String(item?.action ?? ''), status: 'failed', errorCode: error?.safeCode ?? (typeof error?.code === 'string' ? error.code.toUpperCase().replace(/-/g, '_') : 'LOCAL_ACTION_FAILED') }); } } const loaded = drafts.loadDraft(localBatchMatch[1]); return json(response, 207, { schemaVersion: 'local-action-batch-result-1', results, draft: loaded.draft, headHash: loaded.head.current.sha256, projection: localActions.projection(localBatchMatch[1]) }); }
      const revisionMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/revisions$/iu.exec(url.pathname);
      if (method === 'GET' && revisionMatch) {
        const entries = componentRevisions.listComponentRevisions(revisionMatch[1], decodeURIComponent(revisionMatch[2]), { readOnly: url.searchParams.get('readOnly') === '1' });
        return json(response, 200, { schemaVersion: 'component-revision-list-1', revisions: entries });
      }
      if (method === 'POST' && revisionMatch) {
        const body = await readJsonBody(request, 32 * 1024 * 1024);
        const allowed = ['source', 'parentRevisionId', 'fullCanvasPngBase64', 'exportPngBase64', 'exportBounds', 'userPrompt', 'generationEvidenceRef', 'editEvents', 'diagnosticCodes', 'cutConfirmedByUser', 'sourceEvidenceRefs', 'expectedCurrentRevisionId', 'now'];
        exactBodyKeys(body, allowed, ['source', 'fullCanvasPngBase64', 'exportPngBase64', 'exportBounds']);
        const result = componentRevisions.createRevision(revisionMatch[1], {
          componentId: decodeURIComponent(revisionMatch[2]), source: body.source, parentRevisionId: body.parentRevisionId,
          fullCanvasBytes: decodeBase64(body.fullCanvasPngBase64), exportBytes: decodeBase64(body.exportPngBase64), exportBounds: body.exportBounds,
          userPrompt: body.userPrompt, generationEvidenceRef: body.generationEvidenceRef, editEvents: body.editEvents,
          diagnosticCodes: body.diagnosticCodes, cutConfirmedByUser: body.cutConfirmedByUser, sourceEvidenceRefs: body.sourceEvidenceRefs,
          expectedCurrentRevisionId: body.expectedCurrentRevisionId, now: body.now,
        });
        return json(response, 201, { schemaVersion: 'component-revision-create-result-1', ...result });
      }
      const decisionMatch = /^\/api\/drafts\/([0-9a-f-]+)\/components\/([^/]+)\/decision$/iu.exec(url.pathname);
      if (method === 'POST' && decisionMatch) {
        const body = await readJsonBody(request, 64 * 1024);
        exactBodyKeys(body, ['decision', 'acceptance', 'revisionId', 'expectedCurrentRevisionId', 'now'], ['decision', 'expectedCurrentRevisionId']);
        const { now, ...decision } = body;
        const result = componentDecisions.record(decisionMatch[1], decodeURIComponent(decisionMatch[2]), decision, now);
        return json(response, 200, { schemaVersion: 'component-decision-result-1', ...result, partialExport: componentDecisions.partialExportProjection(decisionMatch[1]) });
      }
      const jobMatch = /^\/api\/jobs\/([0-9a-f-]+)$/iu.exec(url.pathname);
      if (method === 'GET' && jobMatch) {
        return json(response, 200, { schemaVersion: 'workspace-job-read-result-1', ...jobs.read(jobMatch[1]) });
      }
      const jobCancelMatch = /^\/api\/jobs\/([0-9a-f-]+)\/cancel$/iu.exec(url.pathname);
      if (method === 'POST' && jobCancelMatch) {
        const body = await readJsonBody(request, 64); exactBodyKeys(body, []);
        const job = jobs.requestCancel(jobCancelMatch[1]);
        jobLogger.write({ jobId: job.jobId, draftId: job.draftId, componentId: job.componentId, state: job.state, errorCode: job.error?.code ?? null, at: job.updatedAt });
        return json(response, 200, { schemaVersion: 'workspace-job-cancel-result-1', job });
      }
      return json(response, 404, { error: { code: 'API_NOT_FOUND', requestId } });
    }

    if (!['GET', 'HEAD'].includes(method)) return json(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', requestId } });
    let staticPathname;
    try { staticPathname = decodeURIComponent(url.pathname); }
    catch { return json(response, 400, { error: { code: 'STATIC_PATH_INVALID', requestId } }); }
    if (/[\0\\]/u.test(staticPathname)) return json(response, 400, { error: { code: 'STATIC_PATH_INVALID', requestId } });
    const relativePath = staticPathname === '/' ? 'index.html' : staticPathname.replace(/^\/+/, '');
    const resolved = safeStaticPath(relativePath);
    if (!resolved) return json(response, 404, { error: { code: 'STATIC_NOT_FOUND', requestId } });
    if (!fs.existsSync(resolved) && /^(?:assets|template-assets|workflow-background-assets)\//u.test(relativePath)) return json(response, 404, { error: { code: 'STATIC_NOT_FOUND', requestId } });
    return serveStatic(request, response, resolved && fs.existsSync(resolved) ? relativePath : 'index.html');
  } catch (error) {
    const repositoryCode = typeof error?.code === 'string' && /^(?:draft|revision|decision|job|mapping|context|cut|drawing|local|image-import|provider|material|component-export)-/u.test(error.code) ? error.code.toUpperCase().replace(/-/g, '_') : null;
    const code = error?.safeCode ?? repositoryCode ?? 'UNEXPECTED_HOST_ERROR';
    logSafe('error', { event: 'request-failed', requestId, code });
    const repositoryStatus = error?.code === 'draft-not-found' ? 404 : error?.code?.includes('conflict') || error?.code?.includes('mismatch') ? 409 : 400;
    return json(response, error?.statusCode ?? (repositoryCode ? repositoryStatus : 500), { error: { code, requestId } });
  }
});

server.on('error', (error) => {
  logSafe('error', { event: 'host-start-failed', code: error.code ?? 'HOST_START_FAILED' });
  process.exitCode = 18;
});
server.listen(port, host, () => logSafe('info', { event: 'workspace-ready', host, port }));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void localInference.shutdown().finally(() => server.close(() => process.exit(0))); });

function performLocalAction(draftId, componentId, body) {
  const common = { expectedCurrentRevisionId: body.expectedCurrentRevisionId, now: body.now };
  if (body.action === 'blank') return localActions.blank(draftId, componentId, common);
  if (body.action === 'skip') return localActions.skip(draftId, componentId, common);
  if (body.action === 'original') { const draft = drafts.loadDraft(draftId).draft; const resolved = templates.resolveComponentSource(draft.templatePin.templateKey, componentId); const sourceBytes = fs.readFileSync(resolved.filename); const normalizedPngBytes = normalizeImportedImage(projectRoot, sourceBytes, 'image/png', 'rgba'); return localActions.original(draftId, componentId, { ...common, normalizedPngBytes, sourceEvidenceRef: resolved.sourceEvidenceRef }); }
  if (body.action === 'imported') { if (typeof body.mediaType !== 'string') throw safeError(400, 'LOCAL_IMPORT_MEDIA_TYPE_REQUIRED'); const sourceBytes = decodeBase64(body.sourceBase64); const normalizedPngBytes = normalizeImportedImage(projectRoot, sourceBytes, body.mediaType, 'rgba'); const sourceHash = `sha256-${crypto.createHash('sha256').update(sourceBytes).digest('hex')}`; return localActions.imported(draftId, componentId, { ...common, normalizedPngBytes, originalEvidenceRef: `user-import:${sourceHash}` }); }
  throw safeError(400, 'LOCAL_ACTION_INVALID');
}

async function prepareGenerationContext(draftId, body, sessionHash) {
  if (!productImageGeneration) throw safeError(503, productImageGenerationError ?? 'PRODUCT_IMAGE_RUNTIME_UNAVAILABLE');
  const componentId = body.componentId === null ? null : String(body.componentId); const loaded = drafts.loadDraft(draftId).draft; const textToImage = componentId === null;
  const { selection, profile, binding } = await runtimeProviderProfile(body.providerSelection, textToImage ? 'text-to-image' : 'image-edit', sessionHash);
  const references = []; let mask = null;
  if (componentId !== null) {
    const working = await draftMappings.read(draftId); const component = working.manifest.components.find((entry) => entry.componentId === componentId); if (!component) throw safeError(404, 'PROVIDER_COMPONENT_NOT_FOUND'); const store = new DraftArtifactStore(path.join(drafts.root, draftId, 'artifacts'));
    const copyTemplate = (artifactRef, role) => { if (!artifactRef) return; const resolved = templates.resolveArtifact(working.manifest.templateKey, artifactRef); const original = store.put(fs.readFileSync(resolved.filename), resolved.mediaType); references.push({ role, originalArtifactRef: original.artifactRef }); };
    copyTemplate(component.originalLayerPreviewRef, 'template-component'); copyTemplate(working.manifest.composite.artifactRef, 'template-full-highlight');
    const master = loaded.designMasters.find((entry) => entry.masterId === loaded.activeDesignMasterId) ?? null;
    if (master) { references.push({ role: 'design-master', originalArtifactRef: master.artifactRef }); const fallback = component.layerBounds ?? component.manualPlacement ?? { x: 0, y: 0, width: component.sourcePngWidth ?? 1, height: component.sourcePngHeight ?? 1 }; const context = componentContexts.read(draftId, componentId, { x: fallback.x, y: fallback.y, width: fallback.width, height: fallback.height }); const local = store.put(extractPngRegion(store.read(master.artifactRef).bytes, context.value.localBounds), 'image/png'); references.push({ role: 'design-master-local', originalArtifactRef: local.artifactRef }); }
    const requestedSourceIds = body.sourceAssetIds === undefined ? [] : body.sourceAssetIds;
    if (!Array.isArray(requestedSourceIds) || requestedSourceIds.some((entry) => typeof entry !== 'string') || new Set(requestedSourceIds).size !== requestedSourceIds.length) throw safeError(400, 'PROVIDER_SOURCE_REFERENCE_IDS_INVALID');
    for (const sourceAssetId of requestedSourceIds) { const source = working.revision.sourceAssets.find((entry) => entry.sourceAssetId === sourceAssetId); if (!source) throw safeError(404, 'PROVIDER_SOURCE_REFERENCE_NOT_FOUND'); const resolved = templates.resolveSourceAsset(working.manifest.templateKey, source.sourceAssetId); const sourceBytes = fs.readFileSync(resolved.filename); const original = store.put(sourceBytes, resolved.mediaType); const requestSource = store.put(normalizeImportedImage(projectRoot, sourceBytes, resolved.mediaType, 'rgba'), 'image/png'); references.push({ role: 'user-added', originalArtifactRef: original.artifactRef, requestSourceArtifactRef: requestSource.artifactRef }); }
    if (component.originalMaskRef) { const resolved = templates.resolveArtifact(working.manifest.templateKey, component.originalMaskRef); const localMask = store.put(fs.readFileSync(resolved.filename), resolved.mediaType); mask = { artifactRef: localMask.artifactRef, usage: 'context-visual-only' }; }
  }
  const prompt = textToImage ? loaded.masterPrompt : loaded.componentPromptDrafts[componentId]?.componentPrompt ?? '';
  const legacyPrepared = generationEvidence.prepare({ draftId, componentId, profile, userPrompt: prompt, size: body.size, quality: body.quality, references, mask, technicalText: null, technicalTextEnabledByUser: false });
  const preparedEvidence = generationEvidence.read(draftId, legacyPrepared.evidenceRef);
  const productContext = productImageGeneration.prepare({ commandId: `legacy-${preparedEvidence.requestId}`, templateId: loaded.templatePin.templateKey, prompt: preparedEvidence.sentPrompt, operation: profile.operation, size: preparedEvidence.technicalParameters.size, referenceCount: preparedEvidence.references.length, binding, providerSelection: selection });
  return { ...legacyPrepared, providerSelection: selection, runtimePin: { selection, profile, productContext } };
}

async function runtimeProviderProfile(value, operation, sessionHash) {
  const selection = value;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw safeError(400, 'PROVIDER_SELECTION_INVALID');
  const selectionKeys = ['providerId', 'providerProfileId', 'localModelId', 'remoteModelId', 'providerConfigRevision', 'manifestRevision', 'operationProfileId', 'bindingId', 'requestCodecId', 'resultCodecId'];
  exactBodyKeys(selection, selectionKeys, selectionKeys);
  for (const key of selectionKeys.filter((key) => key !== 'providerConfigRevision')) if (typeof selection[key] !== 'string' || !selection[key].trim() || selection[key].length > 200 || /[\r\n]/u.test(selection[key])) throw safeError(400, 'PROVIDER_SELECTION_INVALID');
  if (!Number.isSafeInteger(selection.providerConfigRevision) || selection.providerConfigRevision < 0) throw safeError(400, 'PROVIDER_SELECTION_INVALID');
  if (selection.manifestRevision !== DMX_IMAGE_MANIFEST_REVISION) throw safeError(409, 'PROVIDER_MANIFEST_STALE');
  const binding = resolveDmxImageBinding(selection.remoteModelId.trim(), operation);
  if (!binding || binding.bindingId !== selection.bindingId || binding.disposition !== 'product-target') throw safeError(400, 'PROVIDER_MODEL_BINDING_UNAVAILABLE');
  if (selection.operationProfileId !== binding.apiOperationProfileId || selection.requestCodecId !== binding.requestCodecId || selection.resultCodecId !== binding.resultCodecId) throw safeError(400, 'PROVIDER_SELECTION_OPERATION_MISMATCH');
  if (!hasDmxRequestCodec(binding.requestCodecId) || !hasDmxResultCodec(binding.resultCodecId)) throw safeError(400, 'PROVIDER_MODEL_CODEC_UNAVAILABLE');
  const provider = sessions.readProviderConfig(sessionHash, selection.providerId);
  if (!provider || !provider.enabled || !supportsDmxImageExecution(provider.profileId, provider.baseUrl) || provider.profileId !== selection.providerProfileId || provider.configRevision !== selection.providerConfigRevision) throw safeError(409, 'PROVIDER_CONFIG_STALE');
  const model = provider.models.find((entry) => entry.localModelId === selection.localModelId);
  if (!model || model.remoteModelId !== binding.exactRemoteModelId || !model.enabled || !model.activeForTools || !model.indexed) throw safeError(409, 'PROVIDER_MODEL_CONFIG_STALE');
  let endpoint;
  const expectedPath = binding.path.replace('{model}', binding.exactRemoteModelId);
  try { endpoint = new URL(buildCallableEndpoint(provider.baseUrl, expectedPath, provider.profileId)); } catch { throw safeError(400, 'PROVIDER_CONFIG_ENDPOINT_INVALID'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith(expectedPath)) throw safeError(400, 'PROVIDER_CONFIG_ENDPOINT_UNSUPPORTED');
  const normalized = { providerId: selection.providerId.trim(), providerProfileId: selection.providerProfileId.trim(), localModelId: selection.localModelId.trim(), remoteModelId: selection.remoteModelId.trim(), providerConfigRevision: selection.providerConfigRevision, manifestRevision: selection.manifestRevision.trim(), operationProfileId: selection.operationProfileId.trim(), bindingId: selection.bindingId.trim(), requestCodecId: selection.requestCodecId.trim(), resultCodecId: selection.resultCodecId.trim() };
  return { selection: normalized, binding, profile: dmxapiProfileForBinding(binding, { providerId: normalized.providerId, endpoint: endpoint.toString() }) };
}

function sameRuntimeSelection(left, right) {
  if (!left || typeof left !== 'object' || Array.isArray(left)) return false;
  const keys = ['providerId', 'providerProfileId', 'localModelId', 'remoteModelId', 'providerConfigRevision', 'manifestRevision', 'operationProfileId', 'bindingId', 'requestCodecId', 'resultCodecId'];
  return Object.keys(left).length === keys.length && keys.every((key) => Object.hasOwn(left, key) && left[key] === right[key]);
}

function parseSanitizedProviderConfigs(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
  exactBodyKeys(body, ['defaultProviderId', 'providers'], ['providers']);
  if (!Array.isArray(body.providers) || body.providers.length > 64) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
  const providerIds = new Set();
  const providers = body.providers.map((provider) => {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
    const keys = ['providerId', 'profileId', 'name', 'baseUrl', 'enabled', 'configRevision', 'models'];
    exactBodyKeys(provider, keys, keys);
    for (const key of ['providerId', 'profileId', 'name', 'baseUrl']) if (typeof provider[key] !== 'string' || provider[key].length > (key === 'baseUrl' ? 2048 : 200) || /[\r\n]/u.test(provider[key])) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
    const providerId = provider.providerId.trim();
    if (!providerId || providerIds.has(providerId) || !['dmxapi', 'openai-compatible', 'gemini', 'custom'].includes(provider.profileId) || typeof provider.enabled !== 'boolean' || !Number.isSafeInteger(provider.configRevision) || provider.configRevision < 0 || !Array.isArray(provider.models) || provider.models.length > 1000) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
    providerIds.add(providerId);
      const modelIds = new Set();
      const models = provider.models.map((model) => {
        if (!model || typeof model !== 'object' || Array.isArray(model)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        const modelKeys = ['localModelId', 'remoteModelId', 'enabled', 'activeForTools', 'indexed'];
        exactBodyKeys(model, [...modelKeys, 'displayName', 'verificationState', 'category', 'requiresProtocolReview', 'operationProfileId', 'authStrategy'], modelKeys);
        for (const key of ['localModelId', 'remoteModelId']) if (typeof model[key] !== 'string' || !model[key].trim() || model[key].length > 200 || /[\r\n]/u.test(model[key])) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (model.displayName !== undefined && (typeof model.displayName !== 'string' || model.displayName.length > 200 || /[\r\n]/u.test(model.displayName))) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (modelIds.has(model.localModelId) || typeof model.enabled !== 'boolean' || typeof model.activeForTools !== 'boolean' || typeof model.indexed !== 'boolean') throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        modelIds.add(model.localModelId);
        if (model.verificationState !== undefined && (typeof model.verificationState !== 'string' || model.verificationState.length > 100)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (model.category !== undefined && !['image', 'reasoning_multimodal', 'video', 'audio'].includes(model.category)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (model.requiresProtocolReview !== undefined && typeof model.requiresProtocolReview !== 'boolean') throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (model.operationProfileId !== undefined && (typeof model.operationProfileId !== 'string' || model.operationProfileId.length > 120 || /[\r\n]/u.test(model.operationProfileId))) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        if (model.authStrategy !== undefined && (typeof model.authStrategy !== 'string' || model.authStrategy.length > 80 || /[\r\n]/u.test(model.authStrategy))) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        return {
          localModelId: model.localModelId.trim(),
          remoteModelId: model.remoteModelId.trim(),
          displayName: model.displayName?.trim() || model.remoteModelId.trim(),
          enabled: model.enabled,
          activeForTools: model.activeForTools,
          indexed: model.indexed,
          ...(model.verificationState === undefined ? {} : { verificationState: model.verificationState }),
          ...(model.category === undefined ? {} : { category: model.category }),
          ...(model.requiresProtocolReview === undefined ? {} : { requiresProtocolReview: model.requiresProtocolReview }),
          ...(model.operationProfileId === undefined ? {} : { operationProfileId: model.operationProfileId.trim() }),
          ...(model.authStrategy === undefined ? {} : { authStrategy: model.authStrategy.trim() }),
        };
      });
    return { providerId, profileId: provider.profileId, name: provider.name.trim(), baseUrl: provider.baseUrl.trim(), enabled: provider.enabled, configRevision: provider.configRevision, models };
  });
  const defaultProviderId = body.defaultProviderId === undefined || body.defaultProviderId === null ? null : typeof body.defaultProviderId === 'string' ? body.defaultProviderId.trim() : '';
  if (defaultProviderId !== null && (!defaultProviderId || !providerIds.has(defaultProviderId))) throw safeError(400, 'PROVIDER_DEFAULT_SELECTION_INVALID');
  return { defaultProviderId, providers };
}

function projectSanitizedProviderConfigs(sessionHash) {
  const providers = sessions.providerConfigs(sessionHash);
  const source = ['loaded', 'saved'].includes(providerConfigProjectionState.status) ? 'durable-sanitized-projection' : providers.length ? 'process-session' : 'empty';
  return {
    schemaVersion: 'provider-config-projection-1',
    synchronized: true,
    source,
    projectionRevision: providerConfigProjectionState.revision,
    manifestRevision: DMX_IMAGE_MANIFEST_REVISION,
    providerCount: providers.length,
    defaultProviderId: sessions.defaultProviderId(sessionHash),
    providers,
  };
}

function projectConfiguredProviderStatus(sessionHash) {
  const profiles = sessions.providerConfigs(sessionHash).flatMap((provider) => {
    if (!supportsDmxImageExecution(provider.profileId, provider.baseUrl)) return [];
    const credential = sessions.credentialStatus(sessionHash, provider.providerId);
    return provider.models.flatMap((model) => DMX_IMAGE_BINDINGS
      .filter((binding) => binding.exactRemoteModelId === model.remoteModelId && binding.productOperation !== null)
      .map((binding) => ({
        providerId: provider.providerId,
        localModelId: model.localModelId,
        exactRemoteModelId: model.remoteModelId,
        bindingId: binding.bindingId,
        manifestRevision: DMX_IMAGE_MANIFEST_REVISION,
        requestCodecId: binding.requestCodecId,
        resultCodecId: binding.resultCodecId,
        fixtureState: hasDmxRequestCodec(binding.requestCodecId) && hasDmxResultCodec(binding.resultCodecId) ? 'fixture_verified' : 'blocked',
        liveState: 'not_observed',
        status: projectProviderStatus({ canary: providerCanaries.ensurePending(binding.bindingId), credentialConfigured: credential.configured, userDisabled: !provider.enabled || !model.enabled || !model.activeForTools || !model.indexed || binding.disposition !== 'product-target' }),
      })));
  });
  return { schemaVersion: 'provider-status-list-2', manifestRevision: DMX_IMAGE_MANIFEST_REVISION, profiles, canaryIsAdvisory: true, realRequestIssued: false };
}

function projectProviderModelChoices(sessionHash, operation) {
  if (!['text-to-image', 'image-edit'].includes(operation)) throw safeError(400, 'PROVIDER_OPERATION_UNSUPPORTED');
  const choices = configuredProviderCandidates(sessionHash, operation).map((candidate) => candidate.choice);
  const available = new Set(choices.map(choice => `${choice.providerId}\0${choice.localModelId}`));
  const unavailable = sessions.providerConfigs(sessionHash).flatMap(provider => provider.models.flatMap(model => {
    // Legacy projections lack category: only an exact image binding identifies
    // those safely. New projections include unadapted image models as well.
    const binding = resolveDmxImageBinding(model.remoteModelId, operation);
    if (model.category !== 'image' && !(model.category === undefined && binding)) return [];
    if (available.has(`${provider.providerId}\0${model.localModelId}`)) return [];
    const reason = !provider.enabled ? '中转站已停用'
      : binding?.disposition === 'blocking-conflict' ? '调用协议存在适配冲突'
      : model.requiresProtocolReview ? '调用协议待确认'
      : !supportsDmxImageExecution(provider.profileId, provider.baseUrl) ? '当前中转站尚未接入生图执行'
      : !binding || binding.disposition !== 'product-target' ? '尚未适配当前生成方式'
      : !model.indexed ? '模型索引未确认'
      : !model.enabled || !model.activeForTools ? '尚未生效，请在 API 与模型中检查' : '当前不可选';
    return [{ providerId: provider.providerId, providerName: provider.name, localModelId: model.localModelId, remoteModelId: model.remoteModelId, modelName: model.displayName || model.remoteModelId, reason }];
  }));
  return {
    schemaVersion: 'provider-model-choices-1',
    operation,
    source: ['loaded', 'saved'].includes(providerConfigProjectionState.status) ? 'durable-sanitized-projection' : 'process-session',
    choices,
    unavailable,
    realRequestIssued: false,
  };
}

function configuredProviderCandidates(sessionHash, operation) {
  if (!['text-to-image', 'image-edit'].includes(operation)) throw safeError(400, 'PROVIDER_OPERATION_UNSUPPORTED');
  const defaultProviderId = sessions.defaultProviderId(sessionHash);
  return sessions.providerConfigs(sessionHash).flatMap((provider) => {
    if (!provider.enabled || !supportsDmxImageExecution(provider.profileId, provider.baseUrl)) return [];
    return provider.models.flatMap((model) => {
      if (!model.enabled || !model.activeForTools || !model.indexed) return [];
      if (model.requiresProtocolReview || (model.category !== undefined && model.category !== 'image')) return [];
      const binding = resolveDmxImageBinding(model.remoteModelId, operation);
      if (!binding || binding.disposition !== 'product-target') return [];
      const codecReady = hasDmxRequestCodec(binding.requestCodecId) && hasDmxResultCodec(binding.resultCodecId);
      const credentialConfigured = sessions.credentialStatus(sessionHash, provider.providerId).configured;
      const projection = {
        requestMode: 'live',
        providerId: provider.providerId,
        providerProfileId: provider.profileId,
        providerConfigRevision: provider.configRevision,
        exactRemoteModelId: binding.exactRemoteModelId,
        bindingId: binding.bindingId,
        manifestRevision: DMX_IMAGE_MANIFEST_REVISION,
        operation,
        requestCodecId: binding.requestCodecId,
        resultCodecId: binding.resultCodecId,
        adapterStatus: codecReady ? 'implemented' : 'unsupported',
        capabilities: {
          operations: [operation],
          maxReferenceCount: binding.maxReferenceCount,
          supportsMask: false,
          // The legacy production adapter does not forward background selection.
          supportsAlpha: null,
          supportedSizes: binding.supportedSizes.filter((size) => ['1024x1024', '1536x1024', '1024x1536'].includes(size)).sort(),
          supportedOutputFormats: ['png'],
          maxBatchCount: 1,
        },
        pricing: { pricePerRequestMicros: null, currency: null, pricingRevision: null },
      };
      return [{
        projection,
        choice: {
          id: `${provider.providerId}:${provider.configRevision}:${DMX_IMAGE_MANIFEST_REVISION}:${binding.bindingId}:${model.localModelId}`,
          label: `${model.displayName || model.remoteModelId} · ${provider.name}`,
          providerId: provider.providerId,
          providerProfileId: provider.profileId,
          providerName: provider.name,
          modelName: model.displayName || model.remoteModelId,
          localModelId: model.localModelId,
          remoteModelId: model.remoteModelId,
          providerConfigRevision: provider.configRevision,
          manifestRevision: DMX_IMAGE_MANIFEST_REVISION,
          operationProfileId: binding.apiOperationProfileId,
          bindingId: binding.bindingId,
          requestCodecId: binding.requestCodecId,
          resultCodecId: binding.resultCodecId,
          credentialConfigured,
          capabilities: { maxReferenceCount: binding.maxReferenceCount, supportedSizes: binding.supportedSizes.filter((size) => ['auto', '1024x1024', '1536x1024', '1024x1536'].includes(size)).sort(), supportsAlpha: binding.supportsAlpha, maxBatchCount: 1, ...imageDetailOptions(binding.exactRemoteModelId) },
          verificationState: model.verificationState ?? 'unverified',
        },
        credentialConfigured,
        defaultProvider: provider.providerId === defaultProviderId,
      }];
    });
  }).sort((left, right) => Number(right.defaultProvider) - Number(left.defaultProvider)
    || left.projection.providerId.localeCompare(right.projection.providerId, 'en')
    || left.projection.exactRemoteModelId.localeCompare(right.projection.exactRemoteModelId, 'en')
    || left.choice.localModelId.localeCompare(right.choice.localModelId, 'en'));
}

function roleProductionProviderProjection(sessionHash, operation, requestedSelection = null) {
  const candidates = configuredProviderCandidates(sessionHash, operation).filter((candidate) => candidate.credentialConfigured);
  if (requestedSelection !== null) {
    if (!requestedSelection || typeof requestedSelection !== 'object' || Array.isArray(requestedSelection)) return null;
    const keys = Object.keys(requestedSelection);
    if (keys.length !== 2 || !keys.includes('providerId') || !keys.includes('exactRemoteModelId')) return null;
    const matches = candidates.filter((candidate) => candidate.projection.providerId === requestedSelection.providerId && candidate.projection.exactRemoteModelId === requestedSelection.exactRemoteModelId);
    return matches.length === 1 ? matches[0].projection : null;
  }
  return candidates[0]?.projection ?? null;
}

async function executeRoleProductionProviderImage(sessionHash, input) {
  const adapter = await prepareRoleProductionProviderAdapter(sessionHash, input);
  return adapter.execute({ request: input.request, signal: input.signal, onOutputReceived: input.onOutputReceived });
}

async function prepareRoleProductionProviderAdapter(sessionHash, input) {
  const snapshot = input.selection; let phase = 'selection';
  try {
    phase = 'provider-config';
    const provider = sessions.readProviderConfig(sessionHash, snapshot.providerId);
    const model = provider?.models.find((entry) => entry.remoteModelId === snapshot.exactRemoteModelId && entry.enabled && entry.activeForTools && entry.indexed);
    if (!provider || !provider.enabled || !supportsDmxImageExecution(provider.profileId, provider.baseUrl) || provider.profileId !== snapshot.providerProfileId || provider.configRevision !== snapshot.providerConfigRevision || !model) throw Object.assign(new Error('PROVIDER_CONFIG_STALE'), { code: 'PROVIDER_CONFIG_STALE' });
    const runtimeSelection = { providerId: snapshot.providerId, providerProfileId: snapshot.providerProfileId, localModelId: model.localModelId, remoteModelId: snapshot.exactRemoteModelId, providerConfigRevision: snapshot.providerConfigRevision, manifestRevision: snapshot.manifestRevision, operationProfileId: resolveDmxImageBinding(snapshot.exactRemoteModelId, snapshot.operation)?.apiOperationProfileId ?? '', bindingId: snapshot.bindingId, requestCodecId: snapshot.requestCodecId, resultCodecId: snapshot.resultCodecId };
    phase = 'runtime-profile';
    const current = await runtimeProviderProfile(runtimeSelection, snapshot.operation, sessionHash);
    phase = 'credential';
    const credential = sessions.readCredential(sessionHash, snapshot.providerId);
    if (!credential) throw Object.assign(new Error('PROVIDER_CREDENTIAL_REQUIRED'), { code: 'PROVIDER_CREDENTIAL_REQUIRED' });
    phase = 'endpoint-guard';
    await assertPublicProviderEndpoint(new URL(current.profile.endpoint));
    phase = 'adapter';
    return createDmxHostImageAdapter({ binding: current.binding, profile: current.profile, credential, resolveArtifact: input.resolveArtifact, fetchImpl: createGuardedProviderFetch({ allowLocalFixture: allowLocalProviderFixture, onProviderIssued: input.markProviderIssued }), normalizePng: normalizeProviderPng });
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : typeof error?.safeCode === 'string' ? error.safeCode : `PROVIDER_CONTEXT_${phase.replaceAll('-', '_').toUpperCase()}_FAILED`;
    throw Object.assign(error instanceof Error ? error : new Error(code), { code, outcomeKnown: true, diagnosticPhase: phase, diagnosticName: error instanceof Error ? error.name.slice(0, 80) : typeof error, diagnosticMessage: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240) });
  }
}

function parseProviderModelListRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  exactBodyKeys(body, ['providerId', 'baseUrl', 'profileId', 'modelListContract', 'configRevision'], ['providerId', 'baseUrl', 'profileId', 'modelListContract', 'configRevision']);
  if (typeof body.providerId !== 'string' || !body.providerId.trim() || body.providerId.length > 200 || /[\r\n]/u.test(body.providerId)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  if (typeof body.baseUrl !== 'string' || !body.baseUrl.trim() || body.baseUrl.length > 2048 || /[\r\n]/u.test(body.baseUrl)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  if (!['dmxapi', 'openai-compatible', 'gemini', 'custom'].includes(body.profileId)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  if (!Number.isSafeInteger(body.configRevision) || body.configRevision < 0) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  const contract = body.modelListContract;
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  exactBodyKeys(contract, ['contractId', 'method', 'path', 'modelsUrl', 'authStrategy', 'headers', 'responseShape', 'transportPolicy'], ['method', 'path', 'authStrategy', 'headers', 'responseShape']);
  if (!['GET', 'POST'].includes(contract.method) || typeof contract.path !== 'string' || contract.path.length > 2048 || !Array.isArray(contract.headers) || contract.headers.length > 16) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  for (const header of contract.headers) {
    if (!header || typeof header !== 'object' || Array.isArray(header)) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
    exactBodyKeys(header, ['name', 'valueSource', 'value'], ['name', 'valueSource']);
    if (typeof header.name !== 'string' || header.name.length > 200 || typeof header.valueSource !== 'string' || (header.value !== undefined && (typeof header.value !== 'string' || header.value.length > 512 || /[\r\n]/u.test(header.value)))) throw safeError(400, 'PROVIDER_MODEL_LIST_INPUT_INVALID');
  }
  return {
    providerId: body.providerId.trim(),
    baseUrl: body.baseUrl.trim(),
    profileId: body.profileId,
    modelListContract: contract,
    configRevision: body.configRevision,
  };
}

async function fetchProviderModelListFromHost(input, credential) {
  let result;
  // Same order as the browser client: on a missing path or a web page, try the next candidate.
  for (const path of modelListPathCandidates(input.baseUrl, input.modelListContract)) {
    result = await fetchProviderModelListPath({ ...input, modelListContract: { ...input.modelListContract, path } }, credential);
    if (result.ok || !(result.error.code === 'INVALID_JSON' || [404, 405].includes(result.error.status))) break;
  }
  return result;
}

async function fetchProviderModelListPath(input, credential) {
  const startedAt = Date.now();
  let requestedUrl;
  try { requestedUrl = resolveProviderModelListUrl(input.baseUrl, input.modelListContract); }
  catch (error) { return hostModelListFailure(input, 'UNSAFE_TARGET', error instanceof Error ? error.message : '模型列表地址无效。'); }
  let headers;
  try { headers = buildProviderModelListHeaders(input.modelListContract.headers, credential); }
  catch (error) { return hostModelListFailure(input, 'UNSAFE_TARGET', error instanceof Error ? error.message : '模型列表请求头无效。', requestedUrl); }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const upstream = await guardedProviderFetch(requestedUrl, {
      method: input.modelListContract.method,
      headers,
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    if (!upstream.ok) {
      const code = upstream.status === 401 ? 'AUTH_FAILED' : upstream.status === 403 ? 'FORBIDDEN' : upstream.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR';
      return hostModelListFailure(input, code, `Provider 返回 HTTP ${upstream.status}。`, requestedUrl, upstream.status);
    }
    const declared = Number(upstream.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > 2 * 1024 * 1024) return hostModelListFailure(input, 'RESPONSE_TOO_LARGE', '模型列表响应超过 2 MB。', requestedUrl);
    const bytes = new Uint8Array(await upstream.arrayBuffer());
    if (bytes.byteLength > 2 * 1024 * 1024) return hostModelListFailure(input, 'RESPONSE_TOO_LARGE', '模型列表响应超过 2 MB。', requestedUrl);
    let payload;
    try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { return hostModelListFailure(input, 'INVALID_JSON', 'Provider 返回的内容不是合法 JSON。', requestedUrl); }
    const parsed = parseProviderModelListPayload(payload, input.modelListContract.responseShape);
    if (!parsed.ok) return hostModelListFailure(input, 'INVALID_RESPONSE_SHAPE', parsed.message, requestedUrl);
    return { ok: true, value: { providerId: input.providerId, configRevision: input.configRevision, requestedUrl, models: parsed.models, warnings: parsed.warnings, receivedAt: new Date().toISOString(), latencyMs: Math.max(0, Date.now() - startedAt) } };
  } catch (error) {
    const unsafe = error?.safeCode?.startsWith('PROVIDER_SELECTION_ENDPOINT_') || error?.safeCode === 'PROVIDER_REDIRECT_POLICY_INVALID';
    return hostModelListFailure(input, unsafe ? 'UNSAFE_TARGET' : error?.name === 'AbortError' ? 'TIMEOUT' : 'BROWSER_NETWORK_BLOCKED', error?.name === 'AbortError' ? '请求超过 15 秒限制。' : unsafe ? 'Provider 地址未通过安全校验。' : '宿主未收到 Provider 响应。', requestedUrl);
  } finally { clearTimeout(timeout); }
}

function resolveProviderModelListUrl(baseUrl, contract) {
  const base = new URL(baseUrl);
  const explicit = typeof contract.modelsUrl === 'string' ? contract.modelsUrl.trim() : '';
  if (explicit) {
    const target = new URL(explicit, base);
    if (target.origin !== base.origin || target.username || target.password || target.search || target.hash) throw new Error('模型列表地址必须与中转站同源。');
    return target.toString().replace(/\/$/u, '');
  }
  const pathValue = contract.path.trim() || '/models';
  const controlledPath = pathValue.startsWith('/') ? pathValue : `/${pathValue}`;
  const basePath = base.pathname.replace(/\/+$/u, '');
  const baseVersion = basePath.match(/^(.*?)(\/v\d+(?:beta)?)(?:\/.*)?$/iu);
  const pathVersion = controlledPath.match(/^(\/v\d+(?:beta)?)(\/.*)?$/iu);
  const pathname = pathVersion
    ? baseVersion
      ? `${baseVersion[1]}${controlledPath}`
      : `${basePath}${controlledPath}`
    : baseVersion
      ? `${baseVersion[1]}${baseVersion[2]}${controlledPath}`
      : `${basePath}${controlledPath}`;
  const target = new URL(base.toString());
  target.pathname = pathname.replace(/\/{2,}/gu, '/') || '/';
  target.search = '';
  target.hash = '';
  return target.toString().replace(/\/$/u, '');
}

function buildProviderModelListHeaders(templates, credential) {
  const headers = {};
  for (const template of templates) {
    const name = template.name.trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u.test(name) || /^(?:cookie|set-cookie|proxy-authorization)$/iu.test(name)) throw new Error('模型列表合同包含不允许的请求头。');
    if (!['api-key', 'bearer-api-key', 'user-input', 'static'].includes(template.valueSource)) throw new Error('模型列表合同包含未知请求头来源。');
    const value = template.valueSource === 'api-key' ? credential : template.valueSource === 'bearer-api-key' ? `Bearer ${credential}` : String(template.value ?? '');
    if (/^[\r\n]|[\r\n]/u.test(value)) throw new Error('模型列表请求头不能包含换行。');
    if (value) headers[name] = value;
  }
  return headers;
}

function parseProviderModelListPayload(payload, shape) {
  let records = null;
  if (shape === 'openai-model-list') records = payload && typeof payload === 'object' && !Array.isArray(payload) && Array.isArray(payload.data) ? payload.data : null;
  else if (shape === 'array') records = Array.isArray(payload) ? payload : payload && typeof payload === 'object' && Array.isArray(payload.models) ? payload.models : null;
  else if (shape === 'custom') records = payload && typeof payload === 'object' && Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : null;
  if (!records) return { ok: false, message: 'Provider 返回结构不符合模型列表合同。' };
  const warnings = [];
  const seen = new Set();
  const models = [];
  for (const record of records) {
    const remoteModelId = typeof record === 'string' ? record.trim() : record && typeof record === 'object' && typeof record.id === 'string' ? record.id.trim() : '';
    if (!remoteModelId || remoteModelId.length > 512 || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(remoteModelId)) { warnings.push('发现无效模型 ID，已忽略。'); continue; }
    if (seen.has(remoteModelId)) continue;
    seen.add(remoteModelId);
    const displayName = record && typeof record === 'object' && typeof record.name === 'string' ? record.name.trim() : '';
    models.push(displayName ? { remoteModelId, displayName } : { remoteModelId });
  }
  if (records.length > 0 && models.length === 0) return { ok: false, message: 'Provider 返回结构中没有有效模型 ID。' };
  models.sort((left, right) => left.remoteModelId.localeCompare(right.remoteModelId));
  return { ok: true, models, warnings };
}

function hostModelListFailure(input, code, message, requestedUrl = input.baseUrl, status) {
  let parsed;
  try { parsed = new URL(requestedUrl); } catch { parsed = null; }
  return { ok: false, error: { code, message: String(message).slice(0, 240), providerId: input.providerId, configRevision: input.configRevision, ...(status === undefined ? {} : { status }), ...(parsed ? { origin: parsed.origin, path: parsed.pathname } : {}), occurredAt: new Date().toISOString() } };
}

async function assertPublicProviderEndpoint(endpoint) {
  await resolvePinnedProviderTarget(endpoint, { allowLocalFixture: allowLocalProviderFixture });
}

function validateOriginAndJson(request, response, requestId) {
  if (request.headers.origin !== expectedOrigin) {
    json(response, 403, { error: { code: 'ORIGIN_REJECTED', requestId } }); return true;
  }
  const contentType = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    json(response, 415, { error: { code: 'CONTENT_TYPE_REJECTED', requestId } }); return true;
  }
  return false;
}

function parseMappingCommand(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.command !== 'string') throw safeError(400, 'MAPPING_COMMAND_INVALID');
  const common = ['command', 'expectedMappingRevisionId'];
  const fields = {
    'classify-source': [...common, 'sourceAssetId', 'kind'],
    'confirm-mapping': [...common, 'componentId', 'sourceAssetId'],
    'set-source-placement': [...common, 'componentId', 'placement', 'confirmed'],
    'set-component-semantic-group': [...common, 'componentId', 'label'],
    'rename-semantic-group': [...common, 'semanticGroupId', 'label'],
    'set-export-file-name': [...common, 'componentId', 'exportFileName'],
  }[body.command];
  if (!fields) throw safeError(400, 'MAPPING_COMMAND_INVALID');
  exactBodyKeys(body, fields, fields);
  return body;
}

function hashFromRef(value) { const match = /([a-f0-9]{64})(?:\.png)?$/iu.exec(String(value ?? '')); return match ? `sha256-${match[1].toLowerCase()}` : null; }

async function readJsonBody(request, maxBytes) {
  const declared = Number(request.headers['content-length'] ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw safeError(413, 'BODY_TOO_LARGE');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw safeError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw safeError(400, 'JSON_INVALID'); }
}

function safeStaticPath(relativePath) {
  const resolved = path.resolve(staticRealRoot, relativePath);
  const relative = path.relative(staticRealRoot, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    const realRelative = path.relative(staticRealRoot, real);
    if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
    return real;
  }
  return resolved;
}

function resolveRoleProductionPreviewAsset(pathname) {
  const match = /^\/role-production-preview-assets\/([^/]+)\/(runtime|component-shoulder|frame\/([^/]+))$/u.exec(pathname);
  if (!match) return null;
  let templateId;
  try { templateId = decodeURIComponent(match[1]); }
  catch { return null; }
  if (!roleProductionTemplateIds.has(templateId)) return null;
  if (match[2] === 'runtime') return roleProductionPreviewCaptures.get(templateId)?.runtime ?? null;
  if (match[3]) {
    let framePresetId;
    try { framePresetId = decodeURIComponent(match[3]); }
    catch { return null; }
    return roleProductionPreviewCaptures.get(templateId)?.frames.get(framePresetId) ?? null;
  }
  if (match[2] === 'component-shoulder' && templateId !== '主角2') return null;
  const relativeSegments = ['images', 'ctm_xiongjia.png'];
  const templateRoot = path.resolve(roleProductionPreviewRoot, templateId);
  const filename = path.resolve(templateRoot, ...relativeSegments);
  const relative = path.relative(templateRoot, filename);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(filename)) return null;
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink()) return null;
  const real = fs.realpathSync(filename);
  const realRelative = path.relative(roleProductionPreviewRoot, real);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
  return { filename: real, size: stat.size, assetRevision: null };
}

function resolveRoleProductionRuntimeAsset(pathname) {
  const match = /^\/role-production-runtime-assets\/([^/]+)\/(skeleton|atlas|texture)$/u.exec(pathname);
  if (!match) return null;
  let templateId;
  try { templateId = decodeURIComponent(match[1]); }
  catch { return null; }
  if (!roleProductionTemplateIds.has(templateId)) return null;
  const exportRoot = path.resolve(roleProductionPreviewRoot, templateId, 'export');
  if (!fs.existsSync(exportRoot) || fs.lstatSync(exportRoot).isSymbolicLink()) return null;
  const suffix = match[2] === 'skeleton' ? '.skel.bytes' : match[2] === 'atlas' ? '.atlas.txt' : '.png';
  const candidates = fs.readdirSync(exportRoot, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith(suffix));
  if (candidates.length !== 1) return null;
  const filename = path.resolve(exportRoot, candidates[0].name);
  const relative = path.relative(exportRoot, filename);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  const real = fs.realpathSync(filename);
  const realRelative = path.relative(roleProductionPreviewRoot, real);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) return null;
  const stat = fs.lstatSync(real);
  return {
    filename: real,
    size: stat.size,
    mediaType: match[2] === 'skeleton' ? 'application/octet-stream' : match[2] === 'atlas' ? 'text/plain; charset=utf-8' : 'image/png',
  };
}

function indexRoleProductionPreviewCaptures(runtimeInputs, profiles) {
  const bytesByHash = new Map(runtimeInputs.captureArtifacts.map((artifact) => [artifact.sha256, artifact.bytes]));
  const sourceByTemplate = new Map(runtimeInputs.captureSource.templates.map((entry) => [entry.templateId, entry]));
  const indexed = new Map();
  for (const profile of profiles) {
    const source = sourceByTemplate.get(profile.templateId);
    const capture = source?.captures.find((entry) => profile.framePresets.some((frame) => frame.framePresetId === entry.framePresetId && frame.visibility === 'visible') && bytesByHash.has(entry.artifacts.color.sha256));
    const bytes = capture ? bytesByHash.get(capture.artifacts.color.sha256) : null;
    if (!bytes && productHostMode !== 'role-production-v3') throw new Error(`ROLE_PRODUCTION_PREVIEW_CAPTURE_MISSING:${profile.templateId}`);
    const frames = new Map();
    for (const preset of profile.framePresets) {
      const frameCapture = source?.captures.find((entry) => entry.framePresetId === preset.framePresetId);
      const frameBytes = frameCapture ? bytesByHash.get(frameCapture.artifacts.color.sha256) : null;
      if (frameCapture && frameBytes) frames.set(preset.framePresetId, { bytes: frameBytes, size: frameBytes.length, assetRevision: frameCapture.captureSpec.captureSpecHash });
    }
    indexed.set(profile.templateId, { runtime: bytes ? { bytes, size: bytes.length, assetRevision: profile.profileRevision } : null, frames });
  }
  return indexed;
}

function serveStatic(request, response, relativePath) {
  const filePath = safeStaticPath(relativePath);
  if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return json(response, 404, { error: { code: 'STATIC_NOT_FOUND' } });
  const extension = path.extname(filePath).toLowerCase();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
  response.statusCode = 200;
  response.setHeader('Content-Type', types[extension] || 'application/octet-stream');
  response.setHeader('Cache-Control', /^assets\/[^/]+-[A-Za-z0-9_-]+\.(?:js|css)$/u.test(relativePath.replaceAll('\\', '/')) ? 'public, max-age=31536000, immutable' : extension === '.html' ? 'no-store' : 'no-cache');
  if (request.method === 'HEAD') return response.end();
  return fs.createReadStream(filePath).pipe(response);
}

function setSecurityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

function json(response, statusCode, value) {
  if (response.headersSent) return response.destroy();
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

function safeError(statusCode, safeCode) { return Object.assign(new Error(safeCode), { statusCode, safeCode }); }
function exactBodyKeys(value, allowed, required = allowed) { const keys = Object.keys(value); if (keys.some((key) => !allowed.includes(key)) || required.some((key) => !keys.includes(key))) throw safeError(400, 'REQUEST_FIELDS_INVALID'); }
function decodeBase64(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) throw safeError(400, 'IMAGE_BASE64_INVALID'); return Buffer.from(value, 'base64'); }
function logSafe(level, fields) { process.stdout.write(`${JSON.stringify({ level, ...fields })}\n`); }
function allowApiRequest(remoteAddress, isRead) {
  if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress)) return false;
  const bucket = Math.floor(Date.now() / 60_000);
  const tier = isRead ? 'read' : 'write';
  const limit = isRead ? 600 : 240;
  const key = `${remoteAddress}:${tier}:${bucket}`;
  const count = (requestCounters.get(key) ?? 0) + 1;
  for (const existing of requestCounters.keys()) if (!existing.endsWith(`:${bucket}`)) requestCounters.delete(existing);
  requestCounters.set(key, count);
  return count <= limit;
}
