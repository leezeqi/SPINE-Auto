import { createHash } from 'node:crypto';
import type { ImageDetail } from '../../domain/api-settings/imageDetail.ts';
import { canonicalJson } from '../contracts/canonical.ts';
import type { HostImageAdapter } from '../image-generation/service.ts';
import { DmxApiImagesAdapter } from './adapter.ts';
import type { GenerationRequestEvidence, ProviderOperationProfile } from './contracts.ts';
import type { DmxImageBinding } from './dmxImageContract.ts';
import type { ProviderArtifactResolver } from './requestCodec.ts';
import type { ProviderPngNormalizer } from './resultCodec.ts';
import type { ReceivedImageOutput } from '../image-generation/outputReceipts.ts';

export function createDmxHostImageAdapter(input: {
  binding: DmxImageBinding;
  profile: ProviderOperationProfile;
  providerProfileId?: string;
  credential: string;
  resolveArtifact: ProviderArtifactResolver;
  /** 画质 as the user chose it; left out, the model is asked for what it always was. */
  detail?: ImageDetail;
  fetchImpl?: typeof fetch;
  normalizePng?: ProviderPngNormalizer;
  onDecodedResult?: (result: Awaited<ReturnType<DmxApiImagesAdapter['execute']>>) => void;
}): HostImageAdapter {
  const adapter = new DmxApiImagesAdapter(input.fetchImpl, input.normalizePng);
  return {
    async execute({ request, signal, onOutputReceived }) {
      if (request.source !== 'provider' || request.operation !== input.binding.productOperation || input.profile.profileId !== input.binding.bindingId) throw hostAdapterError('IMAGE_PROVIDER_BINDING_STALE');
      if (request.schemaVersion === 'image-execution-request-2' && request.promptSnapshot.negativePromptDelivery === 'separate') throw hostAdapterError('IMAGE_PROVIDER_SEPARATE_NEGATIVE_UNSUPPORTED');
      const evidence = requestEvidence(request, input.binding, input.detail);
      const result = await adapter.execute({ profile: input.profile, evidence, credential: input.credential, resolveArtifact: input.resolveArtifact, providerProfileId: input.providerProfileId, signal, onOutputReceived: (entry) => onOutputReceived?.(providerOutput(entry)) });
      input.onDecodedResult?.(result);
      return {
        bytes: result.outputBytes,
        mediaType: 'image/png',
        additionalOutputs: result.outputs.slice(1).map((entry) => ({ bytes: entry.outputBytes, mediaType: 'image/png' as const })),
        receivedOutputs: result.receivedOutputs.map((entry) => ({ outputIndex: entry.outputIndex, bytes: entry.rawBytes, mediaType: entry.mediaType, ...(entry.normalizedPngBytes ? { inspectionPngBytes: entry.normalizedPngBytes } : {}), errorCode: entry.errorCode })),
        adapterId: `dmxapi:${input.binding.bindingId}`,
        remoteRequestId: result.remoteRequestId,
        sanitizedResponseBytes: new TextEncoder().encode(`${canonicalJson(result.sanitizedResponse)}\n`),
      };
    },
  };
}

export function resolveDmxWorkflowBackground(binding: DmxImageBinding, background: string): 'transparent' | 'opaque' | undefined {
  if (!['white', 'transparent', 'solid'].includes(background)) throw hostAdapterError('IMAGE_PROVIDER_BACKGROUND_INVALID');
  if (background === 'transparent' && binding.supportsAlpha !== true) throw hostAdapterError('IMAGE_PROVIDER_TRANSPARENCY_UNSUPPORTED');
  if (binding.supportsAlpha !== true) return undefined;
  return background === 'transparent' ? 'transparent' : 'opaque';
}

function providerOutput(entry: Parameters<NonNullable<Parameters<DmxApiImagesAdapter['execute']>[0]['onOutputReceived']>>[0]): ReceivedImageOutput {
  return { outputIndex: entry.outputIndex, bytes: entry.rawBytes, mediaType: entry.mediaType, errorCode: entry.errorCode };
}

function requestEvidence(request: Parameters<HostImageAdapter['execute']>[0]['request'], binding: DmxImageBinding, detail: ImageDetail = { quality: 'auto' }): GenerationRequestEvidence {
  const fullFrameBindings = request.schemaVersion === 'image-execution-request-2' ? new Map(request.referenceBindings.map((entry) => [entry.artifactRef, entry])) : null;
  const references = request.referenceArtifactRefs.map((artifactRef, order) => ({
    role: request.schemaVersion !== 'image-execution-request-2' ? 'user-added' as const : ['pose-structure','pose-structure-style'].includes(fullFrameBindings!.get(artifactRef)?.role ?? '') ? 'template-full-highlight' as const : fullFrameBindings!.get(artifactRef)?.role === 'identity' ? 'design-master-local' as const : 'user-added' as const,
    originalArtifactRef: artifactRef,
    requestArtifactRef: artifactRef,
    order,
    originalHash: fullFrameBindings?.get(artifactRef)?.sha256 ?? artifactRef.replace(/^(?:artifact|cas):/u, ''),
    requestHash: fullFrameBindings?.get(artifactRef)?.sha256 ?? artifactRef.replace(/^(?:artifact|cas):/u, ''),
    composedIntoContextBoard: false,
  }));
  const userPrompt = request.schemaVersion === 'image-execution-request-2' ? request.promptSnapshot.userPrompt : request.prompt;
  const technicalText = request.schemaVersion === 'image-execution-request-2' ? request.prompt.slice(`${userPrompt}\n\n`.length) : null;
  return {
    schemaVersion: 'generation-request-evidence-1',
    requestId: request.requestId,
    draftId: request.draftId,
    componentId: null,
    operationProfileId: binding.bindingId,
    userPrompt,
    userPromptHash: request.schemaVersion === 'image-execution-request-2' ? hashText(userPrompt) : request.promptHash,
    technicalParameters: { size: request.size, ...(detail.resolution ? { resolution: detail.resolution } : {}), quality: detail.quality, outputFormat: 'png', referenceStrength: null, ...(request.background ? { background: request.background } : {}) },
    technicalText,
    technicalTextEnabledByUser: technicalText !== null,
    sentPrompt: request.prompt,
    sentPromptHash: request.promptHash,
    references,
    mask: null,
    remoteProviderRequestId: null,
    startedAt: new Date(0).toISOString(),
    completedAt: null,
    responseCodecId: null,
    sanitizedResponseRef: null,
    sanitizedResponseHash: null,
    outputArtifacts: [],
    status: 'prepared',
  };
}

function hostAdapterError(code: string) { return Object.assign(new Error(code), { code, outcomeKnown: true }); }
function hashText(value: string) { return `sha256-${createHash('sha256').update(value, 'utf8').digest('hex')}`; }
