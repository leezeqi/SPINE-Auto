import {
  buildCallableEndpoint,
  modelListPathCandidates,
  supportsProviderImageExecution,
} from '../../src/domain/api-settings/providerEndpoint.ts';
import {
  DMX_IMAGE_BINDINGS,
  DMX_IMAGE_MANIFEST_REVISION,
  resolveDmxImageBinding,
} from '../../src/domain/api-settings/dmxImageBindingManifest.ts';
import {
  IDRAW_MANIFEST_REVISION,
  IDRAW_PROVIDER_ID,
  IDRAW_PROVIDER_NAME,
  IDRAW_PROVIDER_PROFILE_ID,
  IDRAW_REQUEST_CODEC_ID,
  IDRAW_RESULT_CODEC_ID,
  idrawBindingIdFor,
  idrawLocalModelIdFor,
  idrawOperationProfileIdFor,
} from '../../src/domain/api-settings/idrawImageCatalog.ts';
import { imageDetailOptions } from '../../src/domain/api-settings/imageDetail.ts';
import { dmxapiProfileForBinding } from '../../src/modules/provider/profiles.ts';
import { hasDmxRequestCodec } from '../../src/modules/provider/requestCodec.ts';
import { hasDmxResultCodec } from '../../src/modules/provider/resultCodec.ts';
import { projectProviderStatus } from '../../src/modules/provider/status.ts';
import { createDmxHostImageAdapter } from '../../src/modules/provider/dmxHostImageAdapter.ts';
import {
  createGuardedProviderFetch,
  resolvePinnedProviderTarget,
} from '../host/provider-network-guard.mjs';

function safeError(statusCode, safeCode) {
  return Object.assign(new Error(safeCode), { statusCode, safeCode });
}

function exactBodyKeys(value, allowed, required = allowed) {
  const keys = Object.keys(value);
  if (
    keys.some((key) => !allowed.includes(key)) ||
    required.some((key) => !keys.includes(key))
  ) {
    throw safeError(400, 'REQUEST_FIELDS_INVALID');
  }
}

export function parseSanitizedProviderConfigs(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
  exactBodyKeys(body, ['defaultProviderId', 'providers'], ['providers']);
  if (!Array.isArray(body.providers) || body.providers.length > 64) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
  const providerIds = new Set();
  const providers = body.providers.map((provider) => {
    if (!provider || typeof provider !== 'object' || Array.isArray(provider)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
    const keys = ['providerId', 'profileId', 'name', 'baseUrl', 'enabled', 'configRevision', 'models'];
    exactBodyKeys(provider, keys, keys);
    for (const key of ['providerId', 'profileId', 'name', 'baseUrl']) {
      if (typeof provider[key] !== 'string' || provider[key].length > (key === 'baseUrl' ? 2048 : 200) || /[\r\n]/u.test(provider[key])) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
    }
    const providerId = provider.providerId.trim();
    if (
      !providerId ||
      providerIds.has(providerId) ||
      !['dmxapi', 'openai-compatible', 'gemini', 'custom'].includes(provider.profileId) ||
      typeof provider.enabled !== 'boolean' ||
      !Number.isSafeInteger(provider.configRevision) ||
      provider.configRevision < 0 ||
      !Array.isArray(provider.models) ||
      provider.models.length > 1000
    ) {
      throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
    }
    providerIds.add(providerId);
    const modelIds = new Set();
    const models = provider.models.map((model) => {
      if (!model || typeof model !== 'object' || Array.isArray(model)) throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      const modelKeys = ['localModelId', 'remoteModelId', 'enabled', 'activeForTools', 'indexed'];
      exactBodyKeys(model, [...modelKeys, 'displayName', 'verificationState', 'category', 'requiresProtocolReview', 'operationProfileId', 'authStrategy'], modelKeys);
      for (const key of ['localModelId', 'remoteModelId']) {
        if (typeof model[key] !== 'string' || !model[key].trim() || model[key].length > 200 || /[\r\n]/u.test(model[key])) {
          throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
        }
      }
      if (model.displayName !== undefined && (typeof model.displayName !== 'string' || model.displayName.length > 200 || /[\r\n]/u.test(model.displayName))) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      if (modelIds.has(model.localModelId) || typeof model.enabled !== 'boolean' || typeof model.activeForTools !== 'boolean' || typeof model.indexed !== 'boolean') {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      modelIds.add(model.localModelId);
      if (model.verificationState !== undefined && (typeof model.verificationState !== 'string' || model.verificationState.length > 100)) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      if (model.category !== undefined && !['image', 'reasoning_multimodal', 'video', 'audio'].includes(model.category)) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      if (model.requiresProtocolReview !== undefined && typeof model.requiresProtocolReview !== 'boolean') {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      if (model.operationProfileId !== undefined && (typeof model.operationProfileId !== 'string' || model.operationProfileId.length > 120 || /[\r\n]/u.test(model.operationProfileId))) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
      if (model.authStrategy !== undefined && (typeof model.authStrategy !== 'string' || model.authStrategy.length > 80 || /[\r\n]/u.test(model.authStrategy))) {
        throw safeError(400, 'PROVIDER_CONFIG_SYNC_INVALID');
      }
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
  const defaultProviderId = body.defaultProviderId === undefined || body.defaultProviderId === null
    ? null
    : typeof body.defaultProviderId === 'string'
      ? body.defaultProviderId.trim()
      : '';
  if (defaultProviderId !== null && (!defaultProviderId || !providerIds.has(defaultProviderId))) throw safeError(400, 'PROVIDER_DEFAULT_SELECTION_INVALID');
  return { defaultProviderId, providers };
}

export function createProviderConfigProjectionHost({
  sessions,
  providerCanaries,
  getProjectionState,
  guardedProviderFetch,
  allowLocalProviderFixture,
  normalizeProviderPng,
  idrawClient = null,
}) {
  async function runtimeProviderProfile(value, operation, sessionHash) {
    const selection = value;
    if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw safeError(400, 'PROVIDER_SELECTION_INVALID');
    const selectionKeys = ['providerId', 'providerProfileId', 'localModelId', 'remoteModelId', 'providerConfigRevision', 'manifestRevision', 'operationProfileId', 'bindingId', 'requestCodecId', 'resultCodecId'];
    exactBodyKeys(selection, selectionKeys, selectionKeys);
    for (const key of selectionKeys.filter((key) => key !== 'providerConfigRevision')) {
      if (typeof selection[key] !== 'string' || !selection[key].trim() || selection[key].length > 200 || /[\r\n]/u.test(selection[key])) {
        throw safeError(400, 'PROVIDER_SELECTION_INVALID');
      }
    }
    if (!Number.isSafeInteger(selection.providerConfigRevision) || selection.providerConfigRevision < 0) throw safeError(400, 'PROVIDER_SELECTION_INVALID');
    if (selection.providerProfileId.trim() === IDRAW_PROVIDER_PROFILE_ID) {
      if (!idrawClient) throw safeError(409, 'PROVIDER_MODEL_UNAVAILABLE');
      if (selection.providerId.trim() !== IDRAW_PROVIDER_ID || selection.providerConfigRevision !== 1) throw safeError(409, 'PROVIDER_CONFIG_STALE');
      if (selection.manifestRevision.trim() !== IDRAW_MANIFEST_REVISION) throw safeError(409, 'PROVIDER_MANIFEST_STALE');
      const idrawModel = idrawClient.findModel(selection.remoteModelId.trim());
      if (!idrawModel || !idrawModel.ready || idrawModel.disabledOnServer || !idrawClient.isModelEnabled(idrawModel.remoteModelId) || !idrawModel.operations.includes(operation)) {
        throw safeError(400, 'PROVIDER_MODEL_BINDING_UNAVAILABLE');
      }
      if (
        selection.localModelId.trim() !== idrawLocalModelIdFor(idrawModel.remoteModelId)
        || selection.bindingId.trim() !== idrawBindingIdFor(idrawModel.remoteModelId, operation)
        || selection.operationProfileId.trim() !== idrawOperationProfileIdFor(idrawModel.family)
        || selection.requestCodecId.trim() !== IDRAW_REQUEST_CODEC_ID
        || selection.resultCodecId.trim() !== IDRAW_RESULT_CODEC_ID
      ) {
        throw safeError(400, 'PROVIDER_SELECTION_OPERATION_MISMATCH');
      }
      const normalized = {
        providerId: IDRAW_PROVIDER_ID,
        providerProfileId: IDRAW_PROVIDER_PROFILE_ID,
        localModelId: selection.localModelId.trim(),
        remoteModelId: idrawModel.remoteModelId,
        providerConfigRevision: 1,
        manifestRevision: IDRAW_MANIFEST_REVISION,
        operationProfileId: idrawOperationProfileIdFor(idrawModel.family),
        bindingId: idrawBindingIdFor(idrawModel.remoteModelId, operation),
        requestCodecId: IDRAW_REQUEST_CODEC_ID,
        resultCodecId: IDRAW_RESULT_CODEC_ID,
      };
      return { kind: 'idraw', selection: normalized, idrawModel };
    }
    if (selection.manifestRevision !== DMX_IMAGE_MANIFEST_REVISION) throw safeError(409, 'PROVIDER_MANIFEST_STALE');
    const binding = resolveDmxImageBinding(selection.remoteModelId.trim(), operation, selection.operationProfileId);
    if (!binding || binding.bindingId !== selection.bindingId || binding.disposition !== 'product-target') throw safeError(400, 'PROVIDER_MODEL_BINDING_UNAVAILABLE');
    if (selection.operationProfileId !== binding.apiOperationProfileId || selection.requestCodecId !== binding.requestCodecId || selection.resultCodecId !== binding.resultCodecId) {
      throw safeError(400, 'PROVIDER_SELECTION_OPERATION_MISMATCH');
    }
    if (!hasDmxRequestCodec(binding.requestCodecId) || !hasDmxResultCodec(binding.resultCodecId)) throw safeError(400, 'PROVIDER_MODEL_CODEC_UNAVAILABLE');
    const provider = sessions.readProviderConfig(sessionHash, selection.providerId);
    if (!provider || !provider.enabled || !supportsProviderImageExecution(provider.profileId, provider.baseUrl, binding.requestCodecId) || provider.profileId !== selection.providerProfileId || provider.configRevision !== selection.providerConfigRevision) {
      throw safeError(409, 'PROVIDER_CONFIG_STALE');
    }
    const model = provider.models.find((entry) => entry.localModelId === selection.localModelId);
    if (!model || model.remoteModelId !== binding.exactRemoteModelId || !model.enabled || !model.activeForTools || !model.indexed) {
      throw safeError(409, 'PROVIDER_MODEL_CONFIG_STALE');
    }
    let endpoint;
    const expectedPath = binding.path.replace('{model}', binding.exactRemoteModelId);
    try { endpoint = new URL(buildCallableEndpoint(provider.baseUrl, expectedPath, provider.profileId)); } catch { throw safeError(400, 'PROVIDER_CONFIG_ENDPOINT_INVALID'); }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !endpoint.pathname.endsWith(expectedPath)) {
      throw safeError(400, 'PROVIDER_CONFIG_ENDPOINT_UNSUPPORTED');
    }
    const normalized = {
      providerId: selection.providerId.trim(),
      providerProfileId: selection.providerProfileId.trim(),
      localModelId: selection.localModelId.trim(),
      remoteModelId: selection.remoteModelId.trim(),
      providerConfigRevision: selection.providerConfigRevision,
      manifestRevision: selection.manifestRevision.trim(),
      operationProfileId: selection.operationProfileId.trim(),
      bindingId: selection.bindingId.trim(),
      requestCodecId: selection.requestCodecId.trim(),
      resultCodecId: selection.resultCodecId.trim(),
    };
    return { selection: normalized, binding, profile: dmxapiProfileForBinding(binding, { providerId: normalized.providerId, endpoint: endpoint.toString() }) };
  }

  function sameRuntimeSelection(left, right) {
    if (!left || typeof left !== 'object' || Array.isArray(left)) return false;
    const keys = ['providerId', 'providerProfileId', 'localModelId', 'remoteModelId', 'providerConfigRevision', 'manifestRevision', 'operationProfileId', 'bindingId', 'requestCodecId', 'resultCodecId'];
    return Object.keys(left).length === keys.length && keys.every((key) => Object.hasOwn(left, key) && left[key] === right[key]);
  }

  function projectSanitizedProviderConfigs(sessionHash) {
    const providerConfigProjectionState = getProjectionState();
    const providers = sessions.providerConfigs(sessionHash);
    const source = ['loaded', 'saved'].includes(providerConfigProjectionState.status)
      ? 'durable-sanitized-projection'
      : providers.length
        ? 'process-session'
        : 'empty';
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
      if (!supportsProviderImageExecution(provider.profileId, provider.baseUrl)) return [];
      const credential = sessions.credentialStatus(sessionHash, provider.providerId);
      return provider.models.flatMap((model) => DMX_IMAGE_BINDINGS
        .filter((binding) => binding.exactRemoteModelId === model.remoteModelId && binding.productOperation !== null && supportsProviderImageExecution(provider.profileId, provider.baseUrl, binding.requestCodecId))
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
          status: projectProviderStatus({
            canary: providerCanaries.ensurePending(binding.bindingId),
            credentialConfigured: credential.configured,
            userDisabled: !provider.enabled || !model.enabled || !model.activeForTools || !model.indexed || binding.disposition !== 'product-target',
          }),
        })));
    });
    return { schemaVersion: 'provider-status-list-2', manifestRevision: DMX_IMAGE_MANIFEST_REVISION, profiles, canaryIsAdvisory: true, realRequestIssued: false };
  }

  function projectProviderModelChoices(sessionHash, operation) {
    const providerConfigProjectionState = getProjectionState();
    if (!['text-to-image', 'image-edit'].includes(operation)) throw safeError(400, 'PROVIDER_OPERATION_UNSUPPORTED');
    const choices = configuredProviderCandidates(sessionHash, operation).map((candidate) => candidate.choice);
    const available = new Set(choices.map((choice) => `${choice.providerId}\0${choice.localModelId}`));
    const unavailable = sessions.providerConfigs(sessionHash).flatMap((provider) => provider.models.flatMap((model) => {
      const binding = resolveDmxImageBinding(model.remoteModelId, operation, model.operationProfileId);
      if (model.category !== 'image' && !(model.category === undefined && binding)) return [];
      if (available.has(`${provider.providerId}\0${model.localModelId}`)) return [];
      const reason = !provider.enabled ? '中转站已停用'
        : binding?.disposition === 'blocking-conflict' ? '调用协议存在适配冲突'
        : model.requiresProtocolReview ? '调用协议待确认'
        : !supportsProviderImageExecution(provider.profileId, provider.baseUrl, binding?.requestCodecId)
          ? (provider.profileId === 'gemini' ? 'Gemini 官方接口仅支持 Gemini 生图模型' : '当前中转站尚未接入生图执行')
        : !binding || binding.disposition !== 'product-target' ? '尚未适配当前生成方式'
        : !model.indexed ? '模型索引未确认'
        : !model.enabled || !model.activeForTools ? '尚未生效，请在 API 与模型中检查' : '当前不可选';
      return [{
        providerId: provider.providerId,
        providerName: provider.name,
        localModelId: model.localModelId,
        remoteModelId: model.remoteModelId,
        modelName: model.displayName || model.remoteModelId,
        reason,
      }];
    }));
    const idrawUnavailable = idrawClient?.getStatus().loggedIn
      ? idrawClient.listModels()
          .filter((model) => !model.ready || model.disabledOnServer || !model.enabled || !model.operations.includes(operation))
          .map((model) => ({
            providerId: IDRAW_PROVIDER_ID,
            providerName: IDRAW_PROVIDER_NAME,
            localModelId: idrawLocalModelIdFor(model.remoteModelId),
            remoteModelId: model.remoteModelId,
            modelName: model.displayName,
            reason: model.disabledOnServer
              ? '小绘已下架该模型'
              : !model.ready
                ? (model.pendingNote ?? '小绘该型号尚未完成协议适配')
                : !model.operations.includes(operation)
                  ? '不支持当前生成方式'
                  : '未在公司小绘模型管理中启用',
          }))
      : [];
    return {
      schemaVersion: 'provider-model-choices-1',
      operation,
      source: ['loaded', 'saved'].includes(providerConfigProjectionState.status) ? 'durable-sanitized-projection' : 'process-session',
      choices,
      unavailable: [...unavailable, ...idrawUnavailable],
      realRequestIssued: false,
    };
  }

  function configuredIdrawCandidates(operation) {
    if (!idrawClient) return [];
    const loggedIn = Boolean(idrawClient.getStatus().loggedIn);
    return idrawClient.listEnabledReadyModels(operation).map((model) => {
      const localModelId = idrawLocalModelIdFor(model.remoteModelId);
      const bindingId = idrawBindingIdFor(model.remoteModelId, operation);
      const operationProfileId = idrawOperationProfileIdFor(model.family);
      const projection = {
        requestMode: 'live',
        providerId: IDRAW_PROVIDER_ID,
        providerProfileId: IDRAW_PROVIDER_PROFILE_ID,
        providerConfigRevision: 1,
        exactRemoteModelId: model.remoteModelId,
        bindingId,
        manifestRevision: IDRAW_MANIFEST_REVISION,
        operation,
        requestCodecId: IDRAW_REQUEST_CODEC_ID,
        resultCodecId: IDRAW_RESULT_CODEC_ID,
        adapterStatus: 'implemented',
        capabilities: {
          operations: [operation],
          maxReferenceCount: model.maxReferenceCount,
          supportsMask: false,
          supportsAlpha: model.supportsAlpha,
          supportedSizes: model.supportedSizes.filter((size) => ['1024x1024', '1536x1024', '1024x1536'].includes(size)).sort(),
          supportedOutputFormats: ['png'],
          maxBatchCount: 1,
        },
        pricing: { pricePerRequestMicros: null, currency: null, pricingRevision: null },
      };
      return {
        projection,
        choice: {
          id: `${IDRAW_PROVIDER_ID}:1:${IDRAW_MANIFEST_REVISION}:${bindingId}:${localModelId}`,
          label: `${model.displayName} · ${IDRAW_PROVIDER_NAME}`,
          providerId: IDRAW_PROVIDER_ID,
          providerProfileId: IDRAW_PROVIDER_PROFILE_ID,
          providerName: IDRAW_PROVIDER_NAME,
          modelName: model.displayName,
          localModelId,
          remoteModelId: model.remoteModelId,
          providerConfigRevision: 1,
          manifestRevision: IDRAW_MANIFEST_REVISION,
          operationProfileId,
          bindingId,
          requestCodecId: IDRAW_REQUEST_CODEC_ID,
          resultCodecId: IDRAW_RESULT_CODEC_ID,
          credentialConfigured: loggedIn,
          capabilities: {
            maxReferenceCount: model.maxReferenceCount,
            supportedSizes: model.supportedSizes.filter((size) => ['auto', '1024x1024', '1536x1024', '1024x1536'].includes(size)).sort(),
            supportsAlpha: model.supportsAlpha,
            maxBatchCount: 1,
            resolutions: [...model.resolutions],
            qualities: [...model.qualities],
          },
          verificationState: 'live_verified',
        },
        credentialConfigured: loggedIn,
        defaultProvider: false,
      };
    });
  }

  function configuredProviderCandidates(sessionHash, operation) {
    if (!['text-to-image', 'image-edit'].includes(operation)) throw safeError(400, 'PROVIDER_OPERATION_UNSUPPORTED');
    const defaultProviderId = sessions.defaultProviderId(sessionHash);
    const configured = sessions.providerConfigs(sessionHash).flatMap((provider) => {
      if (!provider.enabled || !supportsProviderImageExecution(provider.profileId, provider.baseUrl)) return [];
      return provider.models.flatMap((model) => {
        if (!model.enabled || !model.activeForTools || !model.indexed) return [];
        if (model.requiresProtocolReview || (model.category !== undefined && model.category !== 'image')) return [];
        const binding = resolveDmxImageBinding(model.remoteModelId, operation, model.operationProfileId);
        if (!binding || binding.disposition !== 'product-target' || !supportsProviderImageExecution(provider.profileId, provider.baseUrl, binding.requestCodecId)) return [];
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
            capabilities: {
              maxReferenceCount: binding.maxReferenceCount,
              supportedSizes: binding.supportedSizes.filter((size) => ['auto', '1024x1024', '1536x1024', '1024x1536'].includes(size)).sort(),
              supportsAlpha: provider.profileId === 'gemini' ? null : binding.supportsAlpha,
              maxBatchCount: 1,
              ...imageDetailOptions(binding.exactRemoteModelId),
            },
            verificationState: model.verificationState ?? 'unverified',
          },
          credentialConfigured,
          defaultProvider: provider.providerId === defaultProviderId,
        }];
      });
    });
    return [...configured, ...configuredIdrawCandidates(operation)].sort((left, right) => Number(right.defaultProvider) - Number(left.defaultProvider)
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
    const snapshot = input.selection;
    let phase = 'selection';
    try {
      if (snapshot.providerProfileId === IDRAW_PROVIDER_PROFILE_ID) {
        phase = 'credential';
        if (!idrawClient || !idrawClient.getStatus().loggedIn) {
          throw Object.assign(new Error('PROVIDER_CREDENTIAL_REQUIRED'), { code: 'PROVIDER_CREDENTIAL_REQUIRED' });
        }
        phase = 'adapter';
        return idrawClient.createHostImageAdapter({
          remoteModelId: snapshot.exactRemoteModelId,
          resolveArtifact: input.resolveArtifact,
          normalizePng: normalizeProviderPng,
          markProviderIssued: input.markProviderIssued,
        });
      }
      phase = 'provider-config';
      const provider = sessions.readProviderConfig(sessionHash, snapshot.providerId);
      const model = provider?.models.find((entry) => entry.remoteModelId === snapshot.exactRemoteModelId && entry.enabled && entry.activeForTools && entry.indexed);
      const expectedBinding = resolveDmxImageBinding(snapshot.exactRemoteModelId, snapshot.operation, model?.operationProfileId);
      if (!provider || !provider.enabled || !supportsProviderImageExecution(provider.profileId, provider.baseUrl, expectedBinding?.requestCodecId) || provider.profileId !== snapshot.providerProfileId || provider.configRevision !== snapshot.providerConfigRevision || !model) {
        throw Object.assign(new Error('PROVIDER_CONFIG_STALE'), { code: 'PROVIDER_CONFIG_STALE' });
      }
      const runtimeSelection = {
        providerId: snapshot.providerId,
        providerProfileId: snapshot.providerProfileId,
        localModelId: model.localModelId,
        remoteModelId: snapshot.exactRemoteModelId,
        providerConfigRevision: snapshot.providerConfigRevision,
        manifestRevision: snapshot.manifestRevision,
        operationProfileId: expectedBinding?.apiOperationProfileId ?? '',
        bindingId: snapshot.bindingId,
        requestCodecId: snapshot.requestCodecId,
        resultCodecId: snapshot.resultCodecId,
      };
      phase = 'runtime-profile';
      const current = await runtimeProviderProfile(runtimeSelection, snapshot.operation, sessionHash);
      phase = 'credential';
      const credential = sessions.readCredential(sessionHash, snapshot.providerId);
      if (!credential) throw Object.assign(new Error('PROVIDER_CREDENTIAL_REQUIRED'), { code: 'PROVIDER_CREDENTIAL_REQUIRED' });
      phase = 'endpoint-guard';
      await assertPublicProviderEndpoint(new URL(current.profile.endpoint));
      phase = 'adapter';
      return createDmxHostImageAdapter({
        binding: current.binding,
        profile: current.profile,
        providerProfileId: snapshot.providerProfileId,
        credential,
        resolveArtifact: input.resolveArtifact,
        fetchImpl: createGuardedProviderFetch({ allowLocalFixture: allowLocalProviderFixture, onProviderIssued: input.markProviderIssued }),
        normalizePng: normalizeProviderPng,
      });
    } catch (error) {
      const code = typeof error?.code === 'string'
        ? error.code
        : typeof error?.safeCode === 'string'
          ? error.safeCode
          : `PROVIDER_CONTEXT_${phase.replaceAll('-', '_').toUpperCase()}_FAILED`;
      throw Object.assign(error instanceof Error ? error : new Error(code), {
        code,
        outcomeKnown: true,
        diagnosticPhase: phase,
        diagnosticName: error instanceof Error ? error.name.slice(0, 80) : typeof error,
        diagnosticMessage: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240),
      });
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
    for (const candidatePath of modelListPathCandidates(input.baseUrl, input.modelListContract)) {
      result = await fetchProviderModelListPath({ ...input, modelListContract: { ...input.modelListContract, path: candidatePath } }, credential);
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
    const isGeminiModelList = input.modelListContract.contractId === 'gemini-model-list-v1' || input.profileId === 'gemini';
    const maxPages = isGeminiModelList ? 5 : 1;
    const seenTokens = new Set();
    const mergedModels = new Map();
    const mergedWarnings = [];
    let pageToken = '';
    let pageCount = 0;

    while (pageCount < maxPages) {
      pageCount += 1;
      let pageUrl = requestedUrl;
      if (isGeminiModelList) {
        const nextUrl = new URL(requestedUrl);
        nextUrl.searchParams.set('pageSize', '1000');
        if (pageToken) nextUrl.searchParams.set('pageToken', pageToken);
        pageUrl = nextUrl.toString();
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const upstream = await guardedProviderFetch(pageUrl, {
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
        for (const item of parsed.models) {
          if (!mergedModels.has(item.remoteModelId)) mergedModels.set(item.remoteModelId, item);
        }
        mergedWarnings.push(...parsed.warnings);
        const nextToken = isGeminiModelList && payload && typeof payload === 'object' && typeof payload.nextPageToken === 'string'
          ? payload.nextPageToken.trim()
          : '';
        if (!nextToken || seenTokens.has(nextToken)) break;
        seenTokens.add(nextToken);
        pageToken = nextToken;
      } catch (error) {
        const unsafe = error?.safeCode?.startsWith('PROVIDER_SELECTION_ENDPOINT_') || error?.safeCode === 'PROVIDER_REDIRECT_POLICY_INVALID';
        return hostModelListFailure(input, unsafe ? 'UNSAFE_TARGET' : error?.name === 'AbortError' ? 'TIMEOUT' : 'BROWSER_NETWORK_BLOCKED', error?.name === 'AbortError' ? '请求超过 15 秒限制。' : unsafe ? 'Provider 地址未通过安全校验。' : '宿主未收到 Provider 响应。', requestedUrl);
      } finally { clearTimeout(timeout); }
    }
    const models = Array.from(mergedModels.values()).sort((left, right) => left.remoteModelId.localeCompare(right.remoteModelId));
    return { ok: true, value: { providerId: input.providerId, configRevision: input.configRevision, requestedUrl, models, warnings: mergedWarnings, receivedAt: new Date().toISOString(), latencyMs: Math.max(0, Date.now() - startedAt) } };
  }

  async function assertPublicProviderEndpoint(endpoint) {
    await resolvePinnedProviderTarget(endpoint, { allowLocalFixture: allowLocalProviderFixture });
  }

  return {
    parseSanitizedProviderConfigs,
    runtimeProviderProfile,
    sameRuntimeSelection,
    projectSanitizedProviderConfigs,
    projectConfiguredProviderStatus,
    projectProviderModelChoices,
    configuredProviderCandidates,
    roleProductionProviderProjection,
    executeRoleProductionProviderImage,
    prepareRoleProductionProviderAdapter,
    parseProviderModelListRequest,
    fetchProviderModelListFromHost,
    assertPublicProviderEndpoint,
  };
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
    let remoteModelId = '';
    let displayName = '';
    if (typeof record === 'string') {
      remoteModelId = record.trim();
    } else if (record && typeof record === 'object') {
      if (typeof record.id === 'string' && record.id.trim()) {
        remoteModelId = record.id.trim();
        displayName = typeof record.displayName === 'string' && record.displayName.trim()
          ? record.displayName.trim()
          : typeof record.name === 'string' && record.name.trim()
            ? record.name.trim()
            : '';
      } else if (shape === 'array' && typeof record.name === 'string' && record.name.trim()) {
        remoteModelId = record.name.trim().replace(/^models\//u, '');
        displayName = typeof record.displayName === 'string' && record.displayName.trim()
          ? record.displayName.trim()
          : '';
      }
    }
    if (!remoteModelId || remoteModelId.length > 512 || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(remoteModelId)) {
      warnings.push('发现无效模型 ID，已忽略。');
      continue;
    }
    if (seen.has(remoteModelId)) continue;
    seen.add(remoteModelId);
    models.push(displayName ? { remoteModelId, displayName } : { remoteModelId });
  }
  if (records.length > 0 && models.length === 0) return { ok: false, message: 'Provider 返回结构中没有有效模型 ID。' };
  models.sort((left, right) => left.remoteModelId.localeCompare(right.remoteModelId));
  return { ok: true, models, warnings };
}

function hostModelListFailure(input, code, message, requestedUrl = input.baseUrl, status) {
  let parsed;
  try { parsed = new URL(requestedUrl); } catch { parsed = null; }
  return {
    ok: false,
    error: {
      code,
      message: String(message).slice(0, 240),
      providerId: input.providerId,
      configRevision: input.configRevision,
      ...(status === undefined ? {} : { status }),
      ...(parsed ? { origin: parsed.origin, path: parsed.pathname } : {}),
      occurredAt: new Date().toISOString(),
    },
  };
}
