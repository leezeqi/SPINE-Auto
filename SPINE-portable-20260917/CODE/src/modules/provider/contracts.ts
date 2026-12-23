import { IMAGE_QUALITIES, IMAGE_RESOLUTIONS, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail.ts';
import { hashCanonical, sha256Bytes } from '../contracts/canonical.ts';
import { arrayOf, bool, enumeration, exactKeys, finite, hash, integer, isoUtc, nullableText, record, schema, stringArray, text, uuidOrHash, uuidV4 } from '../contracts/validation.ts';

export type ProviderCapability = {
  supportsTextToImage: boolean;
  supportsImageEdit: boolean;
  supportsMask: boolean;
  supportsMultipleReferences: boolean;
  supportsReferenceStrength: boolean;
  maxReferenceCount: number;
  maxReferenceBytes: number;
  supportedInputFormats: string[];
  supportedOutputFormats: string[];
  supportedSizes: string[];
  supportsCancellation: boolean;
};
export type ProviderOperationProfile = {
  schemaVersion: 'provider-operation-profile-1';
  profileId: string;
  providerId: string;
  endpoint: string;
  remoteModelId: string;
  operation: 'text-to-image' | 'image-edit';
  requestCodecId: string;
  resultCodecId: string;
  authStrategy: 'bearer' | 'raw-authorization' | 'x-goog-api-key';
  limits: ProviderCapability;
  enabled: boolean;
};
export type GenerationRequestEvidence = {
  schemaVersion: 'generation-request-evidence-1';
  requestId: string;
  draftId: string;
  componentId: string | null;
  operationProfileId: string;
  userPrompt: string;
  userPromptHash: string;
  technicalParameters: {
    /** The picture's shape; `resolution` says how many pixels it is drawn in (left out: what each model was always asked for). */
    size: '1024x1024' | '1536x1024' | '1024x1536';
    resolution?: ImageResolution;
    quality: ImageQuality;
    outputFormat: 'png';
    referenceStrength: number | null;
    background?: 'transparent' | 'opaque';
  };
  technicalText: string | null;
  technicalTextEnabledByUser: boolean;
  sentPrompt: string;
  sentPromptHash: string;
  references: Array<{
    role: 'template-full-highlight' | 'template-component' | 'design-master' | 'design-master-local' | 'adjacent-component' | 'accepted-component' | 'cut-candidate' | 'user-added';
    originalArtifactRef: string;
    requestArtifactRef: string;
    order: number;
    originalHash: string;
    requestHash: string;
    composedIntoContextBoard: boolean;
  }>;
  mask: null | {
    artifactRef: string;
    artifactHash: string;
    usage: 'local-preprocess' | 'local-postprocess' | 'provider-mask' | 'context-visual-only';
  };
  remoteProviderRequestId: string | null;
  startedAt: string;
  completedAt: string | null;
  responseCodecId: string | null;
  sanitizedResponseRef: string | null;
  sanitizedResponseHash: string | null;
  outputArtifacts: Array<{ artifactRef: string; artifactHash: string }>;
  status: 'prepared' | 'sent' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
};

export function parseProviderOperationProfile(value: unknown): ProviderOperationProfile {
  const source = record(value, '$');
  schema(source, 'provider-operation-profile-1', '$');
  exactKeys(source, ['schemaVersion', 'profileId', 'providerId', 'endpoint', 'remoteModelId', 'operation', 'requestCodecId', 'resultCodecId', 'authStrategy', 'limits', 'enabled'], '$');
  const endpoint = text(source.endpoint, '$.endpoint');
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('contract-provider-endpoint-invalid at $.endpoint');
  const limits = parseProviderCapability(source.limits, '$.limits');
  const operation = enumeration(source.operation, ['text-to-image', 'image-edit'] as const, '$.operation');
  if (operation === 'text-to-image' && (!limits.supportsTextToImage || limits.supportsImageEdit)) throw new Error('contract-provider-capability-operation-mismatch at $.limits');
  if (operation === 'image-edit' && (!limits.supportsImageEdit || limits.supportsTextToImage)) throw new Error('contract-provider-capability-operation-mismatch at $.limits');
  return {
    schemaVersion: 'provider-operation-profile-1',
    profileId: text(source.profileId, '$.profileId'),
    providerId: text(source.providerId, '$.providerId'),
    endpoint,
    remoteModelId: text(source.remoteModelId, '$.remoteModelId'),
    operation,
    requestCodecId: text(source.requestCodecId, '$.requestCodecId'),
    resultCodecId: text(source.resultCodecId, '$.resultCodecId'),
    authStrategy: enumeration(source.authStrategy, ['bearer', 'raw-authorization', 'x-goog-api-key'] as const, '$.authStrategy'),
    limits,
    enabled: bool(source.enabled, '$.enabled'),
  };
}

export function parseGenerationRequestEvidence(value: unknown): GenerationRequestEvidence {
  const source = record(value, '$');
  schema(source, 'generation-request-evidence-1', '$');
  exactKeys(source, ['schemaVersion', 'requestId', 'draftId', 'componentId', 'operationProfileId', 'userPrompt', 'userPromptHash', 'technicalParameters', 'technicalText', 'technicalTextEnabledByUser', 'sentPrompt', 'sentPromptHash', 'references', 'mask', 'remoteProviderRequestId', 'startedAt', 'completedAt', 'responseCodecId', 'sanitizedResponseRef', 'sanitizedResponseHash', 'outputArtifacts', 'status'], '$');
  const technical = record(source.technicalParameters, '$.technicalParameters');
  const hasBackground = Object.hasOwn(technical, 'background'), hasResolution = Object.hasOwn(technical, 'resolution');
  exactKeys(technical, ['size', 'quality', 'outputFormat', 'referenceStrength', ...(hasBackground ? ['background'] : []), ...(hasResolution ? ['resolution'] : [])], '$.technicalParameters');
  const enabled = bool(source.technicalTextEnabledByUser, '$.technicalTextEnabledByUser');
  const technicalText = nullableText(source.technicalText, '$.technicalText');
  const userPrompt = text(source.userPrompt, '$.userPrompt', true);
  const sentPrompt = text(source.sentPrompt, '$.sentPrompt', true);
  if (!enabled && sentPrompt !== userPrompt) throw new Error('contract-hidden-prompt-rewrite at $.sentPrompt');
  if (enabled && (!technicalText || sentPrompt !== `${userPrompt}\n\n${technicalText}`)) throw new Error('contract-technical-prompt-confirmation-invalid at $.sentPrompt');
  const references = arrayOf(source.references, '$.references', parseReference);
  if (new Set(references.map((entry) => entry.order)).size !== references.length) throw new Error('contract-reference-order-duplicate at $.references');
  if (references.some((entry, index) => entry.order !== index)) throw new Error('contract-reference-order-invalid at $.references');
  return {
    schemaVersion: 'generation-request-evidence-1',
    requestId: uuidV4(source.requestId, '$.requestId'),
    draftId: uuidV4(source.draftId, '$.draftId'),
    componentId: source.componentId === null ? null : uuidOrHash(source.componentId, '$.componentId'),
    operationProfileId: text(source.operationProfileId, '$.operationProfileId'),
    userPrompt,
    userPromptHash: hash(source.userPromptHash, '$.userPromptHash'),
    technicalParameters: {
      size: enumeration(technical.size, ['1024x1024', '1536x1024', '1024x1536'] as const, '$.technicalParameters.size'),
      ...(hasResolution ? { resolution: enumeration(technical.resolution, IMAGE_RESOLUTIONS, '$.technicalParameters.resolution') } : {}),
      quality: enumeration(technical.quality, IMAGE_QUALITIES, '$.technicalParameters.quality'),
      outputFormat: enumeration(technical.outputFormat, ['png'] as const, '$.technicalParameters.outputFormat'),
      referenceStrength: technical.referenceStrength === null ? null : parseReferenceStrength(technical.referenceStrength),
      ...(hasBackground ? { background: enumeration(technical.background, ['transparent', 'opaque'] as const, '$.technicalParameters.background') } : {}),
    },
    technicalText,
    technicalTextEnabledByUser: enabled,
    sentPrompt,
    sentPromptHash: hash(source.sentPromptHash, '$.sentPromptHash'),
    references,
    mask: source.mask === null ? null : parseMask(source.mask, '$.mask'),
    remoteProviderRequestId: nullableText(source.remoteProviderRequestId, '$.remoteProviderRequestId'),
    startedAt: isoUtc(source.startedAt, '$.startedAt'),
    completedAt: source.completedAt === null ? null : isoUtc(source.completedAt, '$.completedAt'),
    responseCodecId: nullableText(source.responseCodecId, '$.responseCodecId'),
    sanitizedResponseRef: nullableText(source.sanitizedResponseRef, '$.sanitizedResponseRef'),
    sanitizedResponseHash: source.sanitizedResponseHash === null ? null : hash(source.sanitizedResponseHash, '$.sanitizedResponseHash'),
    outputArtifacts: arrayOf(source.outputArtifacts, '$.outputArtifacts', parseOutputArtifact),
    status: enumeration(source.status, ['prepared', 'sent', 'succeeded', 'failed', 'cancelled', 'unknown'] as const, '$.status'),
  };
}

export async function verifyGenerationPromptHashes(evidence: GenerationRequestEvidence) {
  const userPromptHash = await sha256Bytes(new TextEncoder().encode(evidence.userPrompt));
  const sentPromptHash = await sha256Bytes(new TextEncoder().encode(evidence.sentPrompt));
  if (userPromptHash !== evidence.userPromptHash || sentPromptHash !== evidence.sentPromptHash) throw new Error('contract-generation-prompt-hash-mismatch');
  return true;
}
export async function providerProfileHash(profile: ProviderOperationProfile) { return hashCanonical(profile); }

function parseProviderCapability(value: unknown, path: string): ProviderCapability {
  const source = record(value, path);
  exactKeys(source, ['supportsTextToImage', 'supportsImageEdit', 'supportsMask', 'supportsMultipleReferences', 'supportsReferenceStrength', 'maxReferenceCount', 'maxReferenceBytes', 'supportedInputFormats', 'supportedOutputFormats', 'supportedSizes', 'supportsCancellation'], path);
  return {
    supportsTextToImage: bool(source.supportsTextToImage, `${path}.supportsTextToImage`),
    supportsImageEdit: bool(source.supportsImageEdit, `${path}.supportsImageEdit`),
    supportsMask: bool(source.supportsMask, `${path}.supportsMask`),
    supportsMultipleReferences: bool(source.supportsMultipleReferences, `${path}.supportsMultipleReferences`),
    supportsReferenceStrength: bool(source.supportsReferenceStrength, `${path}.supportsReferenceStrength`),
    maxReferenceCount: integer(source.maxReferenceCount, `${path}.maxReferenceCount`, 0),
    maxReferenceBytes: integer(source.maxReferenceBytes, `${path}.maxReferenceBytes`, 0),
    supportedInputFormats: stringArray(source.supportedInputFormats, `${path}.supportedInputFormats`),
    supportedOutputFormats: stringArray(source.supportedOutputFormats, `${path}.supportedOutputFormats`),
    supportedSizes: stringArray(source.supportedSizes, `${path}.supportedSizes`),
    supportsCancellation: bool(source.supportsCancellation, `${path}.supportsCancellation`),
  };
}
function parseReferenceStrength(value: unknown) {
  const parsed = finite(value, '$.technicalParameters.referenceStrength');
  if (parsed < 0 || parsed > 1) throw new Error('contract-reference-strength-invalid at $.technicalParameters.referenceStrength');
  return parsed;
}
function parseReference(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['role', 'originalArtifactRef', 'requestArtifactRef', 'order', 'originalHash', 'requestHash', 'composedIntoContextBoard'], path);
  return {
    role: enumeration(source.role, ['template-full-highlight', 'template-component', 'design-master', 'design-master-local', 'adjacent-component', 'accepted-component', 'cut-candidate', 'user-added'] as const, `${path}.role`),
    originalArtifactRef: text(source.originalArtifactRef, `${path}.originalArtifactRef`), requestArtifactRef: text(source.requestArtifactRef, `${path}.requestArtifactRef`), order: integer(source.order, `${path}.order`, 0),
    originalHash: hash(source.originalHash, `${path}.originalHash`), requestHash: hash(source.requestHash, `${path}.requestHash`), composedIntoContextBoard: bool(source.composedIntoContextBoard, `${path}.composedIntoContextBoard`),
  };
}
function parseMask(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['artifactRef', 'artifactHash', 'usage'], path);
  return { artifactRef: text(source.artifactRef, `${path}.artifactRef`), artifactHash: hash(source.artifactHash, `${path}.artifactHash`), usage: enumeration(source.usage, ['local-preprocess', 'local-postprocess', 'provider-mask', 'context-visual-only'] as const, `${path}.usage`) };
}
function parseOutputArtifact(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['artifactRef', 'artifactHash'], path);
  return { artifactRef: text(source.artifactRef, `${path}.artifactRef`), artifactHash: hash(source.artifactHash, `${path}.artifactHash`) };
}
