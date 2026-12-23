import path from 'node:path';
import { createSelectionSnapshot, runGenerationPreflight, createFeeBatch, authorizeLiveFeeBatch } from '../generation-preflight/service.ts';
import { GenerationPreflightRepository } from '../generation-preflight/repository.ts';
import type { FeeBatch, ProviderSelectionSnapshotV2 } from '../generation-preflight/contracts.ts';
import { IdentityRepository } from '../identity/repository.ts';
import { IdentityService } from '../identity/service.ts';
import { ImageGenerationService } from '../image-generation/service.ts';
import { RoleProductionTaskRunRepository } from '../jobs/taskRunRepository.ts';
import { compileProductionPlan } from '../production-planner/compiler.ts';
import { parseProductionPlan, type ProductionPlan } from '../production-planner/contracts.ts';
import { ProductionPlanRepository } from '../production-planner/repository.ts';
import type { TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { WorkspaceProductionProjectRepository } from '../role-production/project-repository.ts';
import { ProjectProfileRegistry, RoleProductionProjectService } from '../role-production/project-service.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import { createDmxHostImageAdapter } from './dmxHostImageAdapter.ts';
import type { DmxImageBinding } from './dmxImageContract.ts';
import type { GenerationRequestEvidence, ProviderOperationProfile } from './contracts.ts';
import type { DecodedProviderResult } from './resultCodec.ts';

export type ProductProviderExecutionContext = {
  plan: ProductionPlan;
  taskId: string;
  selection: ProviderSelectionSnapshotV2;
  feeBatch: FeeBatch;
};

export class ProductImageGenerationBridge {
  private readonly kernel: WorkspaceKernel;
  private readonly projects: RoleProductionProjectService;
  private readonly profiles = new Map<string, TemplateProductionProfile>();
  private readonly preflight: GenerationPreflightRepository;
  private readonly images: ImageGenerationService;

  constructor(input: {
    kernel: WorkspaceKernel;
    taskRoot: string;
    gateRevision: string;
    foundationCurrent: () => boolean;
    profiles: TemplateProductionProfile[];
  }) {
    this.kernel = input.kernel;
    for (const profile of input.profiles) this.profiles.set(profile.templateId, profile);
    const bindings = input.profiles.map((profile) => ({ templateId: profile.templateId, displayName: profile.displayName, profileRevision: profile.profileRevision, assetFingerprint: profile.assetFingerprint.fingerprint, status: 'ready' as const }));
    const pins = input.profiles.map((profile) => ({ templateId: profile.templateId, profileRevision: profile.profileRevision, assetFingerprint: profile.assetFingerprint.fingerprint }));
    this.projects = new RoleProductionProjectService(
      new WorkspaceProductionProjectRepository(input.kernel),
      new ProjectProfileRegistry({ status: 'current', gateRevision: input.gateRevision, profilePins: pins, verifyCurrent: input.foundationCurrent }, bindings, input.profiles.length),
    );
    this.preflight = new GenerationPreflightRepository(input.kernel);
    this.images = new ImageGenerationService(input.kernel, new RoleProductionTaskRunRepository(path.join(input.taskRoot, 'image-generation')));
  }

  prepare(input: {
    commandId: string;
    templateId: string;
    prompt: string;
    operation: 'text-to-image' | 'image-edit';
    size: '1024x1024' | '1536x1024' | '1024x1536';
    referenceCount: number;
    binding: DmxImageBinding;
    providerSelection: {
      providerId: string;
      providerProfileId: string;
      providerConfigRevision: number;
      remoteModelId: string;
      manifestRevision: string;
      bindingId: string;
      requestCodecId: string;
      resultCodecId: string;
    };
  }): ProductProviderExecutionContext {
    const profile = this.profiles.get(input.templateId);
    if (!profile) throw bridgeError('PRODUCT_IMAGE_TEMPLATE_PROFILE_MISSING');
    const project = this.projects.createProject({ commandId: `${input.commandId}-project`, templateId: input.templateId, mode: 'automatic' });
    const identity = new IdentityService(new IdentityRepository(this.kernel)).createPromptOnly({ commandId: `${input.commandId}-identity`, draftId: project.draft.draftId, prompt: input.prompt || 'provider image generation', negativePrompt: '' });
    const compiled = compileProductionPlan({ draftId: project.draft.draftId, profile, identityRevision: identity.master.revision, identityStatus: identity.master.status, identityHasImage: false, overlay: { overlayRevision: null, enabledComponentIds: [], disabledComponentIds: [], addedComponentIds: [] } });
    const plan = singleImagePlan(compiled, input.operation, input.size, input.referenceCount);
    new ProductionPlanRepository(this.kernel).commit(`${input.commandId}-plan`, plan);
    const selection = createSelectionSnapshot({
      requestMode: 'live',
      providerId: input.providerSelection.providerId,
      providerProfileId: input.providerSelection.providerProfileId,
      providerConfigRevision: input.providerSelection.providerConfigRevision,
      exactRemoteModelId: input.providerSelection.remoteModelId,
      bindingId: input.providerSelection.bindingId,
      manifestRevision: input.providerSelection.manifestRevision,
      operation: input.operation,
      requestCodecId: input.providerSelection.requestCodecId,
      resultCodecId: input.providerSelection.resultCodecId,
      adapterStatus: 'implemented',
      capabilities: {
        operations: [input.operation],
        maxReferenceCount: input.binding.maxReferenceCount,
        supportsMask: false,
        supportsAlpha: null,
        supportedSizes: input.binding.supportedSizes
          .filter((size) => ['1024x1024', '1024x1536', '1536x1024'].includes(size))
          .sort() as Array<'1024x1024' | '1024x1536' | '1536x1024'>,
        supportedOutputFormats: ['png'],
        maxBatchCount: 1,
      },
      pricing: { pricePerRequestMicros: null, currency: null, pricingRevision: null },
    });
    if (selection.schemaVersion !== 'provider-selection-snapshot-2') throw bridgeError('PRODUCT_IMAGE_SELECTION_VERSION_INVALID');
    const preflight = runGenerationPreflight({ draftId: plan.draftId, plan, selection });
    if (preflight.status !== 'ready') throw bridgeError(`PRODUCT_IMAGE_PREFLIGHT_BLOCKED:${preflight.taskChecks.flatMap((entry) => entry.reasonCodes).join(',')}`);
    const feeBatch = createFeeBatch({ draftId: plan.draftId, plan, preflight, selection });
    this.preflight.commitSelection(`${input.commandId}-selection`, plan.draftId, selection);
    this.preflight.commitPreflight(`${input.commandId}-preflight`, preflight);
    this.preflight.commitFeeBatch(`${input.commandId}-fee-pending`, feeBatch);
    return { plan, taskId: plan.tasks[0]!.task.taskId, selection, feeBatch };
  }

  async execute(input: {
    context: ProductProviderExecutionContext;
    evidence: GenerationRequestEvidence;
    binding: DmxImageBinding;
    profile: ProviderOperationProfile;
    credential: string;
    resolveArtifact: (artifactRef: string) => { bytes: Uint8Array; mediaType: string };
    fetchImpl?: typeof fetch;
    userActionId: string;
  }) {
    const currentFeeBatch = this.preflight.readFeeBatch(input.context.plan.draftId);
    const alreadyGranted = currentFeeBatch?.approval.status === 'granted';
    if (alreadyGranted && currentFeeBatch.approval.userActionId !== input.userActionId) {
      throw bridgeError('PRODUCT_IMAGE_FEE_ACTION_STALE');
    }
    const granted = alreadyGranted
      ? currentFeeBatch
      : input.context.feeBatch.approval.status === 'granted'
        ? input.context.feeBatch
        : authorizeLiveFeeBatch(input.context.feeBatch, input.userActionId);
    if (!alreadyGranted) this.preflight.commitFeeBatch(`${input.userActionId}-fee-granted`, granted);
    const prepared = this.images.prepare({ plan: input.context.plan, taskId: input.context.taskId, source: 'provider', selection: input.context.selection, feeBatch: granted, prompt: input.evidence.sentPrompt, referenceArtifactRefs: input.evidence.references.map((entry) => entry.requestArtifactRef) });
    let decodedResult: DecodedProviderResult | null = null;
    const adapter = createDmxHostImageAdapter({ binding: input.binding, profile: input.profile, credential: input.credential, resolveArtifact: input.resolveArtifact, fetchImpl: input.fetchImpl, onDecodedResult: (result) => { decodedResult = result; } });
    const execution = await this.images.executeProvider(prepared, adapter, input.context.selection, granted);
    return { execution, decodedResult };
  }
}

function singleImagePlan(compiled: ProductionPlan, operation: 'text-to-image' | 'image-edit', size: '1024x1024' | '1536x1024' | '1024x1536', referenceCount: number): ProductionPlan {
  const candidate = compiled.tasks.find((entry) => entry.imageTaskSpec);
  if (!candidate) throw bridgeError('PRODUCT_IMAGE_PLAN_TASK_MISSING');
  const planned = {
    ...candidate,
    task: { ...candidate.task, dependencyIds: [], inputRefs: [], feeClass: 'provider-paid' as const, status: 'planned' as const },
    imageTaskSpec: { schemaVersion: 'image-task-spec-1' as const, operation, referenceCount, requiresMask: false, requiresAlpha: false, size, outputFormat: 'png' as const, batchCount: 1, execution: 'provider' as const },
    identityDependent: false,
    promptOverlay: { identityRef: null, poseConstraints: [], compositionConstraints: [] },
  };
  const { planRevision: _old, ...compiledCore } = compiled;
  const core = { ...compiledCore, tasks: [planned], referenceOutputRefs: [], componentOwners: planned.targetComponentIds.map((componentId) => ({ componentId, taskId: planned.task.taskId })).sort((left, right) => left.componentId.localeCompare(right.componentId)) };
  return parseProductionPlan({ ...core, planRevision: workspaceHash(core) });
}

function bridgeError(code: string) { return Object.assign(new Error(code), { code }); }
