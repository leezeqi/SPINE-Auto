import {
  ApiSettingsStore,
  API_SETTINGS_STORAGE_KEY,
  BrowserProviderSecretVault,
  DMX_IMAGE_MANIFEST_REVISION,
  IDRAW_PROVIDER_PROFILE_ID,
  LEGACY_API_SETTINGS_STORAGE_KEY,
  resolveDmxImageBinding,
  supportsProviderImageExecution,
  type ApiSettingsState,
  type DmxProductOperation,
  type ProviderProfileId,
} from '../../domain/api-settings';
import { IMAGE_QUALITIES, IMAGE_RESOLUTIONS, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import { inspectWorkspaceNodeSession } from '../../workbench/sessionBootstrap';

export type GenerationProviderProfileId = ProviderProfileId | typeof IDRAW_PROVIDER_PROFILE_ID;

export type GenerationProviderSelection = {
  providerId: string;
  providerProfileId: GenerationProviderProfileId;
  localModelId: string;
  remoteModelId: string;
  providerConfigRevision: number;
  manifestRevision: string;
  operationProfileId: string;
  bindingId: string;
  requestCodecId: string;
  resultCodecId: string;
};

export type GenerationModelChoice = GenerationProviderSelection & {
  id: string;
  label: string;
};

export type HostGenerationModelChoice = GenerationModelChoice & {
  providerName: string;
  modelName: string;
  credentialConfigured: boolean;
  capabilities: { maxReferenceCount: number; supportedSizes: string[]; supportsAlpha: boolean | null; maxBatchCount: number; resolutions?: ImageResolution[]; qualities?: ImageQuality[] };
  verificationState: string;
};

export type UnavailableGenerationModel = {
  providerId: string; providerName: string; localModelId: string;
  remoteModelId: string; modelName: string; reason: string;
};

export function listGenerationModelChoices(scope: 'master' | 'component'): GenerationModelChoice[] {
  const productOperation: DmxProductOperation = scope === 'master' ? 'text-to-image' : 'image-edit';

  let state: ApiSettingsState;
  let store: ApiSettingsStore;
  try {
    store = new ApiSettingsStore();
    state = store.load();
  } catch {
    return [];
  }
  const providers = new Map(state.providers.map((provider) => [provider.id, provider]));
  const configured = state.models.flatMap((model) => {
    const provider = providers.get(model.providerId);
    if (!provider?.enabled || !supportsProviderImageExecution(provider.profileId, provider.baseUrl) || model.category !== 'image' || !model.enabled || !model.activeForTools) return [];
    if (!['fixture_verified', 'live_safe_verified', 'live_verified'].includes(store.getModelVerificationState(model.id, state))) return [];
    const binding = resolveDmxImageBinding(model.remoteModelId, productOperation, model.operation?.profileId);
    if (!binding || binding.disposition !== 'product-target' || !supportsProviderImageExecution(provider.profileId, provider.baseUrl, binding.requestCodecId)) return [];
    const providerConfigRevision = provider.configRevision ?? 0;
    if (!Number.isSafeInteger(providerConfigRevision) || providerConfigRevision < 0) return [];
    if (!state.modelIndexes.some((index) => index.providerId === model.providerId && index.models.some((candidate) => candidate.remoteModelId === model.remoteModelId))) return [];
    return [{
      id: `${provider.id}:${providerConfigRevision}:${DMX_IMAGE_MANIFEST_REVISION}:${binding.bindingId}:${model.id}`,
      label: `${model.displayName || model.remoteModelId} · ${provider.name}`,
      providerId: provider.id,
      providerProfileId: provider.profileId,
      localModelId: model.id,
      remoteModelId: model.remoteModelId,
      providerConfigRevision,
      manifestRevision: DMX_IMAGE_MANIFEST_REVISION,
      operationProfileId: binding.apiOperationProfileId,
      bindingId: binding.bindingId,
      requestCodecId: binding.requestCodecId,
      resultCodecId: binding.resultCodecId,
      isDefault: provider.isDefault,
    }];
  }).sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.label.localeCompare(right.label));
  return configured.map(({ isDefault: _isDefault, ...choice }) => choice);
}

let apiSettingsSyncQueue: Promise<unknown> = Promise.resolve();

export async function syncApiSettingsToHost(state?: ApiSettingsState) {
  // Explicit callers own their snapshot. Do not silently substitute storage or
  // let a later caller mutation change a request while it waits in the queue.
  const requestedState = state === undefined ? undefined : structuredClone(state);
  const run = apiSettingsSyncQueue.then(() => {
    // Hold the same lock through config AND credential synchronization. Tabs
    // participating in this protocol read storage only after acquiring it.
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('spine:api-settings-host-sync', { mode: 'exclusive' }, () =>
        executeApiSettingsSync(requestedState),
      );
    }
    return executeApiSettingsSync(requestedState);
  });
  // A caller still receives its rejection; subsequent callers get a fresh turn.
  apiSettingsSyncQueue = run.catch(() => undefined);
  return run;
}

async function executeApiSettingsSync(state?: ApiSettingsState) {
  if (typeof window !== 'undefined') {
    const session = await inspectWorkspaceNodeSession();
    if (session !== 'established') {
      return { schemaVersion: 'provider-config-sync-skipped-1', synchronized: false, reason: session === 'missing' ? 'workspace-session-unavailable' : 'workspace-host-unavailable' };
    }
  }
  const store = new ApiSettingsStore();
  const loaded = store.loadWithDiagnostic();
  // Orphan Vault IDs are a warning, not a failed read. All other non-loaded
  // states (including a migration that could not persist) must fail closed.
  if (loaded.diagnostic.status !== 'loaded' && !(loaded.diagnostic.status === 'warning' && loaded.diagnostic.code === 'vault_mismatch')) {
    throw new Error(`API_SETTINGS_LOAD_${loaded.diagnostic.code.toUpperCase().replaceAll('-', '_')}`);
  }
  const browserSettingsPresent = hasAuthoritativeBrowserSettings();
  if (browserSettingsPresent && loaded.diagnostic.code === 'settings-empty') {
    throw new Error('API_SETTINGS_LOAD_SETTINGS_PARSE_FAILED');
  }
  if (state === undefined && !browserSettingsPresent) return readHostProviderConfigProjection();
  if (state !== undefined && browserSettingsPresent && (state.stateRevision ?? 0) !== (loaded.state.stateRevision ?? 0)) {
    throw new Error('API_SETTINGS_SYNC_STATE_STALE');
  }
  const current = state ?? loaded.state;
  // Validate/read the complete Vault snapshot before the first Host write;
  // a credential read failure must not leave a new config already installed.
  const stagedCredentials = stageProviderCredentials(current);
  const indexed = new Set(
    current.modelIndexes.flatMap((index) =>
      index.models.map((model) => `${index.providerId}\0${model.remoteModelId}`),
    ),
  );
  const providers = current.providers.map((provider) => ({
    providerId: provider.id,
    profileId: provider.profileId,
    name: provider.name,
    baseUrl: provider.baseUrl,
    enabled: provider.enabled,
    configRevision: provider.configRevision ?? 0,
    models: current.models
      .filter((model) => model.providerId === provider.id)
      .map((model) => ({
        localModelId: model.id,
        remoteModelId: model.remoteModelId,
        displayName: model.displayName || model.remoteModelId,
        enabled: model.enabled,
        activeForTools: model.activeForTools,
        indexed: indexed.has(`${provider.id}\0${model.remoteModelId}`),
        verificationState: store.getModelVerificationState(model.id, current),
        category: model.category,
        requiresProtocolReview: model.requiresProtocolReview === true,
        ...(model.category === 'reasoning_multimodal' && model.operation?.profileId
          ? {
              operationProfileId: model.operation.profileId,
              authStrategy: model.operation.authStrategy,
            }
          : model.category === 'image' && model.operation?.profileId
            ? {
                operationProfileId: model.operation.profileId,
              }
            : {}),
      })),
  }));
  const response = await fetch('/api/session/provider-configs', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      defaultProviderId: current.defaultProviderId ?? current.providers.find((provider) => provider.isDefault)?.id ?? null,
      providers,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.code ?? `HTTP_${response.status}`);
  const credentialSync = await syncProviderCredentialsToHost(stagedCredentials);
  return { ...payload, credentialSync };
}

export async function listGenerationModelChoicesFromHost(scope: 'master' | 'component'): Promise<HostGenerationModelChoice[]> {
  return (await listGenerationModelCatalogFromHost(scope)).choices;
}

export async function listGenerationModelCatalogFromHost(scope: 'master' | 'component'): Promise<{ choices: HostGenerationModelChoice[]; unavailable: UnavailableGenerationModel[] }> {
  // A direct workflow visit must restore the same configuration and session
  // credentials as the API page before reading the Host's model catalog.
  const synchronized = await syncApiSettingsToHost();
  if (synchronized?.synchronized === false) throw new Error(synchronized.reason === 'workspace-host-unavailable' ? 'WORKSPACE_HOST_UNAVAILABLE' : 'WORKSPACE_SESSION_UNAVAILABLE');
  const operation = scope === 'master' ? 'text-to-image' : 'image-edit';
  const response = await fetch(`/api/provider/model-choices?operation=${encodeURIComponent(operation)}`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 401 ? 'WORKSPACE_SESSION_UNAVAILABLE' : payload?.error?.code ?? `HTTP_${response.status}`);
  if (payload?.schemaVersion !== 'provider-model-choices-1' || payload?.operation !== operation || !Array.isArray(payload?.choices)) throw new Error('HOST_PROVIDER_MODEL_CHOICES_INVALID');
  if (payload.unavailable !== undefined && !Array.isArray(payload.unavailable)) throw new Error('HOST_PROVIDER_MODEL_CHOICES_INVALID');
  const unavailable = (payload.unavailable ?? []).map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('HOST_PROVIDER_MODEL_CHOICES_INVALID');
    const source = value as Record<string, unknown>;
    const fields = ['providerId', 'providerName', 'localModelId', 'remoteModelId', 'modelName', 'reason'] as const;
    for (const field of fields) if (typeof source[field] !== 'string' || !String(source[field]).trim() || String(source[field]).length > 512 || /[\r\n]/u.test(String(source[field]))) throw new Error('HOST_PROVIDER_MODEL_CHOICES_INVALID');
    return Object.fromEntries(fields.map(field => [field, source[field]])) as UnavailableGenerationModel;
  });
  return { choices: payload.choices.map(parseHostGenerationModelChoice), unavailable };
}

async function readHostProviderConfigProjection() {
  const response = await fetch('/api/session/provider-configs', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.code ?? `HTTP_${response.status}`);
  if (payload?.schemaVersion !== 'provider-config-projection-1' || payload?.synchronized !== true || !Number.isSafeInteger(payload?.providerCount) || payload.providerCount < 0 || !Array.isArray(payload?.providers)) throw new Error('HOST_PROVIDER_CONFIG_PROJECTION_INVALID');
  return { ...payload, credentialSync: { schemaVersion: 'provider-credential-session-sync-1', synchronized: 0, cleared: 0 } };
}

function hasAuthoritativeBrowserSettings() {
  try {
    return window.localStorage.getItem(API_SETTINGS_STORAGE_KEY) !== null || window.localStorage.getItem(LEGACY_API_SETTINGS_STORAGE_KEY) !== null;
  } catch {
    throw new Error('API_SETTINGS_LOAD_STORAGE_READ_FAILED');
  }
}

function parseHostGenerationModelChoice(value: unknown): HostGenerationModelChoice {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('HOST_PROVIDER_MODEL_CHOICE_INVALID');
  const source = value as Record<string, unknown>;
  const stringFields = ['id', 'label', 'providerId', 'providerProfileId', 'providerName', 'modelName', 'localModelId', 'remoteModelId', 'manifestRevision', 'operationProfileId', 'bindingId', 'requestCodecId', 'resultCodecId'] as const;
  for (const field of stringFields) if (typeof source[field] !== 'string' || !String(source[field]).trim() || String(source[field]).length > 512 || /[\r\n]/u.test(String(source[field]))) throw new Error('HOST_PROVIDER_MODEL_CHOICE_INVALID');
  if (!Number.isSafeInteger(source.providerConfigRevision) || Number(source.providerConfigRevision) < 0 || typeof source.credentialConfigured !== 'boolean') throw new Error('HOST_PROVIDER_MODEL_CHOICE_INVALID');
  return {
    id: String(source.id),
    label: String(source.label),
    providerId: String(source.providerId),
    providerProfileId: String(source.providerProfileId) as GenerationProviderProfileId,
    providerName: String(source.providerName),
    modelName: String(source.modelName),
    localModelId: String(source.localModelId),
    remoteModelId: String(source.remoteModelId),
    providerConfigRevision: Number(source.providerConfigRevision),
    manifestRevision: String(source.manifestRevision),
    operationProfileId: String(source.operationProfileId),
    bindingId: String(source.bindingId),
    requestCodecId: String(source.requestCodecId),
    resultCodecId: String(source.resultCodecId),
    credentialConfigured: Boolean(source.credentialConfigured),
    capabilities: parseCapabilities(source.capabilities),
    verificationState: typeof source.verificationState === 'string' ? source.verificationState : 'unverified',
  };
}

function parseCapabilities(value: unknown): HostGenerationModelChoice['capabilities'] {
  if (!value || typeof value !== 'object') return { maxReferenceCount: 0, supportedSizes: [], supportsAlpha: null, maxBatchCount: 1 };
  const source = value as Record<string, unknown>;
  if (!Number.isSafeInteger(source.maxReferenceCount) || Number(source.maxReferenceCount) < 0 || !Array.isArray(source.supportedSizes) || !source.supportedSizes.every(size => typeof size === 'string') || ![true,false,null].includes(source.supportsAlpha as boolean | null) || source.maxBatchCount !== 1) throw new Error('HOST_PROVIDER_CAPABILITIES_INVALID');
  // Exactly what the Host said goes back with every request, so nothing is added for one that does not say it.
  const known = (list: unknown, all: readonly string[]) => { if (!Array.isArray(list) || !list.every((entry) => all.includes(entry))) throw new Error('HOST_PROVIDER_CAPABILITIES_INVALID'); return list; };
  const detail = source.resolutions === undefined ? {} : { resolutions: known(source.resolutions, IMAGE_RESOLUTIONS) as ImageResolution[], qualities: known(source.qualities, IMAGE_QUALITIES) as ImageQuality[] };
  return { maxReferenceCount: Number(source.maxReferenceCount), supportedSizes: source.supportedSizes as string[], supportsAlpha: source.supportsAlpha as boolean | null, maxBatchCount: 1, ...detail };
}

function stageProviderCredentials(state: ApiSettingsState) {
  const vault = new BrowserProviderSecretVault(window.localStorage);
  return state.providers.map((provider) => {
    const result = vault.readSecretResult(provider.id);
    if (!result.ok) throw new Error(`PROVIDER_CREDENTIAL_VAULT_${result.code.toUpperCase()}`);
    return { providerId: provider.id, credential: result.value };
  });
}

async function syncProviderCredentialsToHost(staged: ReturnType<typeof stageProviderCredentials>) {
  const statusResponse = await fetch('/api/session/provider-credentials', {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const statusPayload = await statusResponse.json().catch(() => ({}));
  if (!statusResponse.ok) {
    if (statusResponse.status === 401) window.sessionStorage.removeItem('spine.workspaceNodeSession');
    throw new Error(statusPayload?.error?.code ?? `HTTP_${statusResponse.status}`);
  }
  const configuredProviderIds = new Set<string>(
    Array.isArray(statusPayload?.credentials)
      ? statusPayload.credentials
        .filter((entry: unknown) => entry && typeof entry === 'object' && (entry as { configured?: unknown }).configured === true)
        .map((entry: unknown) => String((entry as { providerId?: unknown }).providerId ?? ''))
        .filter(Boolean)
      : [],
  );
  const currentProviderIds = new Set(staged.map((entry) => entry.providerId));
  let synchronized = 0;
  let cleared = 0;
  for (const entry of staged) {
    if (entry.credential) {
      await mutateProviderCredential('PUT', entry.providerId, entry.credential);
      synchronized += 1;
    } else if (configuredProviderIds.has(entry.providerId)) {
      await mutateProviderCredential('DELETE', entry.providerId);
      cleared += 1;
    }
  }
  for (const providerId of configuredProviderIds) {
    if (currentProviderIds.has(providerId)) continue;
    await mutateProviderCredential('DELETE', providerId);
    cleared += 1;
  }
  if (synchronized || cleared) window.dispatchEvent(new CustomEvent('spine:provider-credentials-changed'));
  return {
    schemaVersion: 'provider-credential-session-sync-1',
    synchronized,
    cleared,
  };
}

async function mutateProviderCredential(method: 'PUT' | 'DELETE', providerId: string, credential?: string) {
  const response = await fetch('/api/session/provider-credential', {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credential ? { providerId, credential } : { providerId }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.error?.code ?? `HTTP_${response.status}`);
}
