import textProfileValue from './profiles/dmxapi-gpt-image-2-text-v1.json' with { type: 'json' };
import editProfileValue from './profiles/dmxapi-gpt-image-2-edit-v1.json' with { type: 'json' };
import { parseProviderOperationProfile, type ProviderOperationProfile } from './contracts.ts';
import type { DmxImageBinding } from './dmxImageContract.ts';

export const DMXAPI_TEXT_PROFILE = parseProviderOperationProfile(textProfileValue);
export const DMXAPI_EDIT_PROFILE = parseProviderOperationProfile(editProfileValue);
export const DMXAPI_OPERATION_PROFILES: readonly ProviderOperationProfile[] = Object.freeze([DMXAPI_TEXT_PROFILE, DMXAPI_EDIT_PROFILE]);
export function dmxapiProfile(operation: ProviderOperationProfile['operation']) { return operation === 'text-to-image' ? DMXAPI_TEXT_PROFILE : DMXAPI_EDIT_PROFILE; }

export function dmxapiProfileForBinding(binding: DmxImageBinding, input: { providerId: string; endpoint: string }): ProviderOperationProfile {
  if (!binding.productOperation) throw new Error('provider-binding-not-product-operation');
  return parseProviderOperationProfile({
    schemaVersion: 'provider-operation-profile-1',
    profileId: binding.bindingId,
    providerId: input.providerId,
    endpoint: input.endpoint,
    remoteModelId: binding.exactRemoteModelId,
    operation: binding.productOperation,
    requestCodecId: binding.requestCodecId,
    resultCodecId: binding.resultCodecId,
    authStrategy: binding.authStrategy,
    limits: {
      supportsTextToImage: binding.productOperation === 'text-to-image',
      supportsImageEdit: binding.productOperation === 'image-edit',
      supportsMask: false,
      supportsMultipleReferences: binding.maxReferenceCount > 1,
      supportsReferenceStrength: false,
      maxReferenceCount: binding.productOperation === 'image-edit' ? binding.maxReferenceCount : 0,
      maxReferenceBytes: binding.productOperation === 'image-edit' ? 30 * 1024 * 1024 : 0,
      supportedInputFormats: binding.productOperation === 'image-edit' ? ['image/png', 'image/jpeg', 'image/webp'] : [],
      supportedOutputFormats: ['image/png'],
      supportedSizes: [...binding.supportedSizes],
      supportsCancellation: true,
    },
    enabled: binding.disposition === 'product-target',
  });
}
