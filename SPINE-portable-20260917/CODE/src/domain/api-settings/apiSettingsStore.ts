import {
  API_SETTINGS_SCHEMA_VERSION,
  API_SETTINGS_STORAGE_KEY,
  LEGACY_API_SETTINGS_STORAGE_KEY,
  CAPABILITY_LABELS,
  FUNCTION_TAG_LABELS,
  MODEL_CATEGORY_LABELS,
  VIDEO_OPERATION_PROFILE_LABELS,
  audioOperationForProfile,
  audioOperationProfilesForModel,
  createInitialApiSettingsState,
  modelListContractForId,
  modelListContractIdForProviderProfile,
  defaultAudioOperationProfileForModel,
  modelOperationForFunctionTag,
  modelListContractForProviderProfile,
  reasoningAuthStrategiesForProfile,
  requiresProtocolReviewForOperation,
  videoOperationProfilesForFunctionTag,
} from './defaults';
import { BrowserProviderSecretVault, type ProviderSecretVault } from './providerSecretVault';
import type { SecretVaultErrorCode } from './providerSecretVault';
import {
  canActivateModel,
  classifyRemoteModelName,
  createModelFromCandidate,
  inferFunctionTagsForRemoteModel,
  mergeRemoteModelCandidates,
} from './remoteModelClassification';
import { findModelCapabilityProfile } from './modelCapabilityRegistry';
import { reasoningModelProtocolForRemoteModel } from './reasoningModelProtocolRegistry';
import { buildCallableEndpoint } from './providerEndpoint.ts';
import {
  DEFAULT_MODEL_ADAPTER_SUPPORT_REGISTRY,
  type ModelAdapterSupportRegistryLike,
} from './modelAdapterSupportRegistry';
import {
  BrowserModelVerificationEvidenceStore,
  isCallableVerificationState,
  providerVerificationFingerprint,
  verificationConclusion,
  type ModelVerificationEvidenceStore,
} from './modelVerificationEvidence';
import { createModelOperationVerificationRequest } from './modelOperationVerification';
import { isPlaceholderModelListBaseUrl, runProviderConnectionProbe } from './providerProbe';
import { fetchProviderModelList } from './providerModelListClient';
import { runModelConnectionProbe, runModelGroupConnectionProbe } from './modelConnectionProbe';
import { buildProviderCapabilityMatrix } from './providerCapabilityMatrix';
import {
  createImportPreview,
  createMutationPlan,
  createSanitizedExport,
  parseSanitizedImport,
  validateModelsUrl,
  validateProviderUrl,
  type ApiSettingsMutationPlan,
  type SanitizedApiSettingsExport,
} from './apiSettingsImportExport';
import type {
  AudioOperationProfileId,
  ApiSettingsLoadDiagnosticCode,
  ApiSettingsLoadDiagnostic,
  ApiSettingsLoadResult,
  ApiSettingsPersistedStateV2,
  ApiSettingsState,
  BindableIndexedModelOption,
  BindIndexedModelInput,
  CallableModelAvailability,
  CallableModelConfig,
  ManualModelInput,
  ModelListContract,
  ModelListContractId,
  ModelCategory,
  ModelConnectionState,
  ModelFunctionTag,
  ModelInvocationAuthStrategy,
  ModelOperationEndpoint,
  ModelTaskOperationEndpoint,
  ModelTaskOperationSet,
  ModelVerificationEvidence,
  ModelVerificationState,
  ProviderModelIndex,
  ProviderCardState,
  ProviderDraftInput,
  ProviderProfileId,
  ProviderSecretPresence,
  ProviderRequestErrorCode,
  ReasoningOperationProfileId,
  RemoteModelCandidate,
  RemoteModelOption,
  ToolModelRecord,
} from './types';

export type StoreVaultOperation =
  | { type: 'save'; providerId: string; apiKey: string }
  | { type: 'clear'; providerId: string };

export interface ApiSettingsAtomicMutationInput {
  expectedStateRevision?: number;
  state: ApiSettingsState;
  vaultOperations?: StoreVaultOperation[];
}

export type ApiSettingsAtomicMutationResult =
  | { ok: true; state: ApiSettingsState }
  | {
      ok: false;
      code: 'concurrent_modification' | 'rollback_failed' | 'vault_mismatch' | 'storage_denied';
      message: string;
    };

export interface ProviderRuntimeRequest {
  requestId: string;
  providerId: string;
  actionType: 'provider-connection' | 'model-index' | 'model-connection' | 'model-group-connection';
  configRevision: number;
  controller: AbortController;
}

export interface ProviderConnectionCommandResult {
  status: 'passed' | 'failed' | 'cancelled';
  providerId: string;
  modelCount: number;
  latencyMs: number;
  checkedAt: string;
  message: string;
  errorCode?: ProviderRequestErrorCode;
}

export interface ProviderModelIndexCommandResult {
  status: 'ready' | 'failed' | 'cancelled';
  providerId: string;
  modelCount: number;
  warnings: string[];
  updatedAt?: string;
  message: string;
  errorCode?: ProviderRequestErrorCode;
}

export interface ModelConnectionCommandResult {
  modelId: string;
  providerId?: string;
  requestId?: string;
  configRevision?: number;
  status: 'pass' | 'fail';
  message: string;
  errorCode?: ProviderRequestErrorCode;
}

export interface ApiSettingsRecoveryPreview {
  diagnostic: ApiSettingsLoadDiagnostic;
  canCreateSanitizedBackup: boolean;
  backup?: SanitizedApiSettingsExport;
  orphanSecretIds: string[];
  warning: string;
}

type ApiSettingsRecoveryFailureCode =
  | 'confirmation_required'
  | 'storage_denied'
  | 'migration_failed'
  | 'rollback_failed'
  | 'corrupted';

export type ApiSettingsRecoveryResult =
  | {
      ok: true;
      state: ApiSettingsState;
      diagnostic: ApiSettingsLoadDiagnostic;
      orphanSecretIds: string[];
    }
  | {
      ok: false;
      code: ApiSettingsRecoveryFailureCode;
      message: string;
    };

export class ApiSettingsStore {
  private lastLoadDiagnostic: ApiSettingsLoadDiagnostic = {
    status: 'not-loaded',
    code: 'not-loaded',
    reason: '尚未读取 API 配置。',
  };

  private runtimeSecretPresence: Record<string, ProviderSecretPresence> = {};
  private lastVaultProjectionError: SecretVaultErrorCode | undefined;
  private runtimeConnectionState: Record<
    string,
    NonNullable<ProviderCardState['connectionState']>
  > = {};
  private runtimeModelIndexState: Record<
    string,
    NonNullable<ProviderCardState['modelIndexState']>
  > = {};
  /** Raw v2 value last written/read by this Store.  A changed value means
   * another tab or an external recovery action replaced the persisted state;
   * transient runtime projections must then be discarded. */
  private lastPersistedStorageValue: string | null = null;
  private readonly activeRequests = new Map<string, ProviderRuntimeRequest>();
  private requestSequence = 0;

  constructor(
    private readonly storage: Storage = window.localStorage,
    private readonly secretVault: ProviderSecretVault = new BrowserProviderSecretVault(storage),
    private readonly adapterSupportRegistry: ModelAdapterSupportRegistryLike = DEFAULT_MODEL_ADAPTER_SUPPORT_REGISTRY,
    private readonly verificationEvidenceStore: ModelVerificationEvidenceStore = new BrowserModelVerificationEvidenceStore(
      storage,
    ),
  ) {}

  load(): ApiSettingsState {
    return this.loadWithDiagnostic().state;
  }

  loadWithDiagnostic(): ApiSettingsLoadResult {
    const occurredAt = new Date().toISOString();
    let raw: string | null = null;
    let sourceKey = API_SETTINGS_STORAGE_KEY;
    try {
      raw = this.storage.getItem(API_SETTINGS_STORAGE_KEY);
      if (!raw) {
        sourceKey = LEGACY_API_SETTINGS_STORAGE_KEY;
        raw = this.storage.getItem(LEGACY_API_SETTINGS_STORAGE_KEY);
      }
    } catch {
      const state = this.failLoad(
        'storage-read-failed',
        'API 配置读取失败，请检查当前站点的浏览器存储权限后重试。',
      );
      return {
        state,
        diagnostic: this.loadDiagnostic(),
        secretPresenceByProvider: {},
      };
    }
    if (raw !== this.lastPersistedStorageValue) {
      this.runtimeConnectionState = {};
      this.runtimeModelIndexState = {};
      this.runtimeSecretPresence = {};
      this.lastPersistedStorageValue = raw;
    }
    if (!raw) {
      const state = createInitialApiSettingsState();
      this.runtimeSecretPresence = {};
      const inspection = this.secretVault.inspect();
      if (inspection.status === 'error' && inspection.errorCode) {
        this.lastLoadDiagnostic = {
          status: 'failed',
          code: diagnosticCodeForVaultError(inspection.errorCode),
          reason:
            'API Key Vault 无法通过完整性校验，已阻断配置操作。请使用诊断恢复或重新填写 Key。',
          occurredAt,
        };
        return { state, diagnostic: this.loadDiagnostic(), secretPresenceByProvider: {} };
      }
      if (inspection.providerIds.length) {
        this.lastLoadDiagnostic = {
          status: 'warning',
          code: 'vault_mismatch',
          reason: '发现未关联当前 Provider 的本地 Key；未自动删除，请在诊断入口确认清理。',
          occurredAt,
          providerIds: inspection.providerIds,
        };
        return { state, diagnostic: this.loadDiagnostic(), secretPresenceByProvider: {} };
      }
      this.lastLoadDiagnostic = {
        status: 'loaded',
        code: 'settings-empty',
        reason: '当前站点尚未保存 API 配置。',
        occurredAt,
      };
      return { state, diagnostic: this.loadDiagnostic(), secretPresenceByProvider: {} };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const state = this.failLoad(
        'settings-parse-failed',
        'API 配置数据已损坏，无法读取。请返回 API 设置重新保存或恢复配置。',
      );
      return {
        state,
        diagnostic: this.loadDiagnostic(),
        secretPresenceByProvider: {},
      };
    }

    let normalized: ApiSettingsState;
    let vaultWarning: ApiSettingsLoadDiagnostic | undefined;
    try {
      if (!isRecord(parsed)) throw new Error('Invalid API settings root');
      normalized = normalizeState(parsed);
      normalized = this.projectSecretPresence(normalized);
      if (this.lastVaultProjectionError) {
        this.lastLoadDiagnostic = {
          status: 'failed',
          code: diagnosticCodeForVaultError(this.lastVaultProjectionError),
          reason:
            'API Key Vault 无法通过完整性校验，已阻断配置操作。请使用诊断恢复或重新填写 Key。',
          occurredAt,
          providerIds: normalized.providers.map((provider) => provider.id),
        };
        return {
          state: normalized,
          diagnostic: this.loadDiagnostic(),
          secretPresenceByProvider: { ...this.runtimeSecretPresence },
        };
      }
      const inspection = this.secretVault.inspect();
      if (inspection.status === 'error' && inspection.errorCode) {
        this.lastLoadDiagnostic = {
          status: 'failed',
          code: diagnosticCodeForVaultError(inspection.errorCode),
          reason:
            'API Key Vault 无法通过完整性校验，已阻断配置操作。请使用诊断恢复或重新填写 Key。',
          occurredAt,
          providerIds: normalized.providers.map((provider) => provider.id),
        };
        return {
          state: normalized,
          diagnostic: this.loadDiagnostic(),
          secretPresenceByProvider: { ...this.runtimeSecretPresence },
        };
      }
      const providerIdSet = new Set(normalized.providers.map((provider) => provider.id));
      const orphanSecretIds = inspection.providerIds.filter(
        (providerId) => !providerIdSet.has(providerId),
      );
      if (orphanSecretIds.length) {
        vaultWarning = {
          status: 'warning',
          code: 'vault_mismatch',
          reason: '发现未关联当前 Provider 的本地 Key；未自动删除，请在诊断入口确认清理。',
          occurredAt,
          providerIds: orphanSecretIds,
        };
      }
      normalized = this.projectAutomaticModelActivation(normalized);
      this.seedActiveModelVerificationEvidence(normalized);
    } catch (error) {
      const state = this.failLoad(
        'settings-migration-failed',
        error instanceof Error && error.message
          ? 'API 配置格式无法迁移，请保留旧数据并从诊断入口重试。'
          : 'API 配置格式无法迁移。请返回 API 设置重新保存或恢复配置。',
      );
      return {
        state,
        diagnostic: this.loadDiagnostic(),
        secretPresenceByProvider: {},
      };
    }

    const serialized = JSON.stringify(serializePersistedState(normalized));
    const requiresMigration = sourceKey !== API_SETTINGS_STORAGE_KEY || serialized !== raw;
    if (requiresMigration) {
      try {
        this.storage.setItem(API_SETTINGS_STORAGE_KEY, serialized);
        const readback = this.storage.getItem(API_SETTINGS_STORAGE_KEY);
        if (readback !== serialized) throw new Error('migration readback mismatch');
        this.lastPersistedStorageValue = readback;
        // P2 recovery contract: retain the exact v1 non-secret source for retry/rollback.
        // Vault migration has its own stricter secret lifecycle and is intentionally separate.
      } catch {
        this.lastLoadDiagnostic = {
          status: 'warning',
          code: 'settings-migration-not-persisted',
          reason: 'API 配置已读取，但 v2 迁移结果无法完成回读；旧数据仍保留。',
          occurredAt,
        };
        return {
          state: normalized,
          diagnostic: this.loadDiagnostic(),
          secretPresenceByProvider: { ...this.runtimeSecretPresence },
        };
      }
    }
    this.lastLoadDiagnostic = vaultWarning ?? {
      status: 'loaded',
      code: requiresMigration ? 'settings-migrated' : 'settings-loaded',
      reason: requiresMigration ? 'API 配置已规范化到 v2。' : 'API 配置已从当前站点恢复。',
      occurredAt,
      providerIds: normalized.providers.map((provider) => provider.id),
    };
    return {
      state: normalized,
      diagnostic: this.loadDiagnostic(),
      secretPresenceByProvider: { ...this.runtimeSecretPresence },
    };
  }

  save(state: ApiSettingsState, expectedStateRevision?: number): ApiSettingsState {
    let normalized = this.projectSecretPresence(normalizeState(state));
    if (this.lastVaultProjectionError) {
      this.lastLoadDiagnostic = {
        status: 'failed',
        code: diagnosticCodeForVaultError(this.lastVaultProjectionError),
        reason: 'API Key Vault 无法通过完整性校验，已阻断保存。',
        occurredAt: new Date().toISOString(),
      };
      throw new Error('API Key Vault 无法通过完整性校验，已阻断保存。');
    }
    normalized = this.projectAutomaticModelActivation(normalized);
    const currentRevision = this.readPersistedStateRevision();
    if (expectedStateRevision !== undefined && currentRevision !== expectedStateRevision) {
      this.lastLoadDiagnostic = {
        status: 'warning',
        code: 'concurrent_modification',
        reason: '其它标签页已修改 API 配置，请先重新加载。',
        occurredAt: new Date().toISOString(),
      };
      throw new Error('其它标签页已修改 API 配置，请先重新加载。');
    }
    normalized.stateRevision = Math.max(normalized.stateRevision ?? 0, currentRevision) + 1;
    normalized.defaultProviderId = defaultProviderIdFromState(normalized);
    const serialized = JSON.stringify(serializePersistedState(normalized));
    const storageSnapshot = {
      [API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(API_SETTINGS_STORAGE_KEY),
      [LEGACY_API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(LEGACY_API_SETTINGS_STORAGE_KEY),
    };
    try {
      this.storage.setItem(API_SETTINGS_STORAGE_KEY, serialized);
      const readback = this.storage.getItem(API_SETTINGS_STORAGE_KEY);
      if (readback !== serialized) throw new Error('settings readback mismatch');
      // Keep the v1 non-secret source read-only; only explicit recovery may remove it.
      this.lastPersistedStorageValue = serialized;
    } catch {
      const restored = this.restoreStateSnapshot(storageSnapshot);
      this.lastLoadDiagnostic = {
        status: 'failed',
        code: restored.ok ? 'storage_denied' : 'rollback_failed',
        reason: restored.ok
          ? 'API 配置保存失败，旧配置已保留；请检查当前站点的浏览器存储权限后重试。'
          : restored.message,
        occurredAt: new Date().toISOString(),
      };
      throw new Error(
        restored.ok ? 'API 配置保存失败，请检查浏览器存储权限后重试。' : restored.message,
      );
    }
    this.runtimeSecretPresence = { ...(normalized.secretPresenceByProvider ?? {}) };
    this.lastLoadDiagnostic = {
      status: 'loaded',
      code: 'settings-loaded',
      reason: 'API 配置已保存到当前站点。',
      occurredAt: new Date().toISOString(),
      providerIds: normalized.providers.map((provider) => provider.id),
    };
    this.emitSettingsChanged(normalized.stateRevision ?? 0);
    return normalized;
  }

  /** Direct mutations must compare the caller's revision at the write boundary. */
  private saveFromState(state: ApiSettingsState) {
    return this.save(state, state.stateRevision ?? 0);
  }

  loadDiagnostic(): ApiSettingsLoadDiagnostic {
    return { ...this.lastLoadDiagnostic };
  }

  createRecoveryPreview(): ApiSettingsRecoveryPreview {
    const loaded = this.loadWithDiagnostic();
    const inspection = this.secretVault.inspect();
    let diagnostic = loaded.diagnostic;
    if (inspection.status === 'error' && inspection.errorCode && diagnostic.status !== 'failed') {
      diagnostic = {
        status: 'failed',
        code: diagnosticCodeForVaultError(inspection.errorCode),
        reason: 'API Key Vault 无法通过完整性校验，已阻断配置操作。请使用诊断恢复或重新填写 Key。',
        occurredAt: new Date().toISOString(),
      };
      this.lastLoadDiagnostic = diagnostic;
    }
    const providerIds = new Set(loaded.state.providers.map((provider) => provider.id));
    const orphanSecretIds =
      inspection.status === 'ok'
        ? inspection.providerIds.filter((providerId) => !providerIds.has(providerId))
        : [];
    let backup: SanitizedApiSettingsExport | undefined;
    try {
      if (diagnostic.status !== 'failed') backup = createSanitizedExport(loaded.state);
    } catch {
      backup = undefined;
    }
    return {
      diagnostic,
      canCreateSanitizedBackup: Boolean(backup),
      ...(backup ? { backup } : {}),
      orphanSecretIds,
      warning: backup
        ? '安全重建会丢失当前非敏感配置；本地 Key Vault 默认保留。'
        : '当前配置根数据无法可靠解析，不能生成脱敏备份；安全重建会丢失非敏感配置。',
    };
  }

  safeRebuild(confirm = false): ApiSettingsRecoveryResult {
    if (!confirm) {
      return {
        ok: false,
        code: 'confirmation_required',
        message: '安全重建会删除不可恢复的非敏感配置，需要再次确认。',
      };
    }
    const snapshot: Record<string, string | null> = {
      [API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(API_SETTINGS_STORAGE_KEY),
      [LEGACY_API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(LEGACY_API_SETTINGS_STORAGE_KEY),
    };
    const empty = createInitialApiSettingsState();
    const serialized = JSON.stringify(serializePersistedState(empty));
    let failureCode: Exclude<ApiSettingsRecoveryFailureCode, 'confirmation_required'> =
      'storage_denied';
    try {
      this.storage.removeItem(API_SETTINGS_STORAGE_KEY);
      this.storage.removeItem(LEGACY_API_SETTINGS_STORAGE_KEY);
      this.storage.setItem(API_SETTINGS_STORAGE_KEY, serialized);
      if (this.storage.getItem(API_SETTINGS_STORAGE_KEY) !== serialized) {
        throw new Error('rebuild readback mismatch');
      }
      this.lastPersistedStorageValue = serialized;
      this.runtimeConnectionState = {};
      this.runtimeModelIndexState = {};
      this.runtimeSecretPresence = {};
      const loaded = this.loadWithDiagnostic();
      if (loaded.diagnostic.status === 'failed') {
        failureCode = recoveryCodeForDiagnostic(loaded.diagnostic.code);
        throw new Error(loaded.diagnostic.reason);
      }
      const inspection = this.secretVault.inspect();
      if (inspection.status === 'error') {
        failureCode = diagnosticCodeForVaultError(inspection.errorCode ?? 'corrupted');
        throw new Error('API Key Vault 仍无法通过完整性校验，安全重建未完成。');
      }
      const orphanSecretIds = inspection.status === 'ok' ? inspection.providerIds : [];
      return { ok: true, state: loaded.state, diagnostic: loaded.diagnostic, orphanSecretIds };
    } catch {
      const restored = this.restoreStateSnapshot(snapshot);
      if (!restored.ok) {
        return {
          ok: false,
          code: 'rollback_failed',
          message: restored.message,
        };
      }
      return {
        ok: false,
        code: failureCode,
        message:
          failureCode === 'corrupted'
            ? '安全重建失败，配置或 API Key Vault 仍损坏；旧配置已保留。请先修复或重新填写 Key。'
            : '安全重建失败，旧配置已保留。请检查浏览器存储权限后重试。',
      };
    }
  }

  clearOrphanSecrets(providerIds: string[], confirm = false) {
    if (!confirm) {
      return {
        ok: false as const,
        code: 'confirmation_required' as const,
        message: '清理孤立 Key 需要再次确认。',
      };
    }
    let snapshot: ReturnType<ProviderSecretVault['createSnapshot']> | undefined;
    try {
      snapshot = this.secretVault.createSnapshot();
      const inspection = this.secretVault.inspect();
      if (inspection.status === 'error') {
        throw new Error('API Key Vault 无法校验，暂不能清理孤立 Key。');
      }
      const allowed = new Set(inspection.providerIds);
      for (const providerId of providerIds) {
        if (!allowed.has(providerId)) continue;
        const result = this.secretVault.clearSecretResult(providerId);
        if (!result.ok) throw new Error(result.message);
      }
      return { ok: true as const, providerIds: providerIds.filter((id) => allowed.has(id)) };
    } catch (error) {
      if (error instanceof Error && error.message.includes('其它标签页已修改')) {
        return {
          ok: false,
          code: 'concurrent_modification',
          message: error.message,
        };
      }
      if (!snapshot) {
        return {
          ok: false as const,
          code: 'corrupted' as const,
          message: error instanceof Error ? error.message : '孤立 Key 清理失败。',
        };
      }
      const restored = this.secretVault.restore(snapshot);
      return restored.ok
        ? {
            ok: false as const,
            code: 'corrupted' as const,
            message: error instanceof Error ? error.message : '孤立 Key 清理失败。',
          }
        : { ok: false as const, code: 'rollback_failed' as const, message: restored.message };
    }
  }

  runAtomicMutation(input: ApiSettingsAtomicMutationInput): ApiSettingsAtomicMutationResult {
    const current = this.load();
    const expected = input.expectedStateRevision ?? input.state.stateRevision ?? 0;
    const actual = current.stateRevision ?? 0;
    if (expected !== actual) {
      this.lastLoadDiagnostic = {
        status: 'warning',
        code: 'concurrent_modification',
        reason: '其它标签页已修改 API 配置，请先重新加载。',
        occurredAt: new Date().toISOString(),
      };
      return {
        ok: false,
        code: 'concurrent_modification',
        message: '其它标签页已修改 API 配置，请先重新加载。',
      };
    }
    let snapshot: ReturnType<ProviderSecretVault['createSnapshot']> | undefined;
    const stateSnapshot = {
      [API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(API_SETTINGS_STORAGE_KEY),
      [LEGACY_API_SETTINGS_STORAGE_KEY]: this.safeStorageGet(LEGACY_API_SETTINGS_STORAGE_KEY),
    };
    try {
      if (this.lastLoadDiagnostic.status === 'failed') {
        return {
          ok: false,
          code: 'storage_denied',
          message: 'API 配置当前处于故障阻断状态，请先重试读取或执行恢复。',
        };
      }
      snapshot = this.secretVault.createSnapshot();
      for (const operation of input.vaultOperations ?? []) {
        const result =
          operation.type === 'save'
            ? this.secretVault.saveSecretResult(operation.providerId, operation.apiKey)
            : this.secretVault.clearSecretResult(operation.providerId);
        if (!result.ok) throw new Error(result.message);
      }
      const beforeWrite = this.readPersistedStateRevision();
      if (beforeWrite !== actual) {
        const restored = this.secretVault.restore(snapshot);
        return restored.ok
          ? {
              ok: false,
              code: 'concurrent_modification',
              message: '保存期间配置被其它标签页修改，请重新加载。',
            }
          : { ok: false, code: 'rollback_failed', message: restored.message };
      }
      return { ok: true, state: this.save(input.state, actual) };
    } catch (error) {
      if (error instanceof Error && error.message.includes('其它标签页已修改')) {
        return {
          ok: false,
          code: 'concurrent_modification',
          message: error.message,
        };
      }
      if (!snapshot) {
        return {
          ok: false,
          code: 'vault_mismatch',
          message: error instanceof Error ? error.message : 'API Key Vault 事务初始化失败。',
        };
      }
      const restoredVault = this.secretVault.restore(snapshot);
      const restoredState = this.restoreStateSnapshot(stateSnapshot);
      if (!restoredVault.ok)
        return { ok: false, code: 'rollback_failed', message: restoredVault.message };
      if (!restoredState.ok)
        return { ok: false, code: 'rollback_failed', message: restoredState.message };
      return {
        ok: false,
        code: 'vault_mismatch',
        message: error instanceof Error ? error.message : 'API 配置事务失败，已恢复旧数据。',
      };
    }
  }

  beginRequest(
    providerId: string,
    actionType: ProviderRuntimeRequest['actionType'],
    configRevision?: number,
  ): ProviderRuntimeRequest {
    // A Provider has one mutable connection/index runtime projection. Starting
    // a second request for the same Provider must cancel every older action,
    // not only the same action type; otherwise a pull and a probe can race and
    // write an older status over the newer one.
    this.cancelProviderRequests(providerId);
    const request: ProviderRuntimeRequest = {
      requestId: `api-settings-${++this.requestSequence}`,
      providerId,
      actionType,
      configRevision:
        configRevision ??
        this.load().providers.find((item) => item.id === providerId)?.configRevision ??
        0,
      controller: new AbortController(),
    };
    this.activeRequests.set(request.requestId, request);
    return request;
  }

  isCurrentRequest(request: ProviderRuntimeRequest) {
    return this.activeRequests.get(request.requestId) === request;
  }

  finishRequest(request: ProviderRuntimeRequest) {
    this.activeRequests.delete(request.requestId);
  }

  cancelProviderRequests(providerId: string, actionType?: ProviderRuntimeRequest['actionType']) {
    for (const request of this.activeRequests.values()) {
      if (request.providerId === providerId && (!actionType || request.actionType === actionType)) {
        request.controller.abort();
        this.activeRequests.delete(request.requestId);
      }
    }
  }

  async testProviderConnection(
    providerId: string,
    apiKey?: string,
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch,
    modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
  ): Promise<ProviderConnectionCommandResult> {
    const state = this.load();
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider) {
      return {
        status: 'failed',
        providerId,
        modelCount: 0,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        message: '找不到要测试的 Provider。',
        errorCode: 'INVALID_BASE_URL',
      };
    }
    if (!provider.enabled) {
      return {
        status: 'failed',
        providerId,
        modelCount: 0,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        message: 'Provider 已停用，启用后再测试连接。',
        errorCode: 'FORBIDDEN',
      };
    }
    if (signal?.aborted) {
      return {
        status: 'cancelled',
        providerId,
        modelCount: 0,
        latencyMs: 0,
        checkedAt: new Date().toISOString(),
        message: '请求已取消。',
        errorCode: 'ABORTED',
      };
    }
    const request = this.beginRequest(providerId, 'provider-connection', provider.configRevision);
    this.runtimeConnectionState[providerId] = 'running';
    const abortForwarder = () => request.controller.abort();
    signal?.addEventListener('abort', abortForwarder, { once: true });
    try {
      try {
        this.save({
          ...state,
          providers: state.providers.map((item) =>
            item.id === providerId
              ? { ...item, connectionState: 'running' as const, lastRequestError: undefined }
              : item,
          ),
        }, state.stateRevision ?? 0);
      } catch (error) {
        this.runtimeConnectionState[providerId] = 'failed';
        return {
          status: 'failed' as const,
          providerId,
          modelCount: 0,
          latencyMs: 0,
          checkedAt: new Date().toISOString(),
          message: error instanceof Error ? error.message : 'API 配置当前不可写入。',
          errorCode: 'STORAGE_DENIED' as const,
        };
      }
      const secretResult =
        apiKey !== undefined
          ? ({ ok: true, value: apiKey } as const)
          : this.secretVault.readSecretResult(providerId);
      if (!secretResult.ok) {
        const failed = {
          status: 'failed' as const,
          providerId,
          modelCount: 0,
          latencyMs: 0,
          checkedAt: new Date().toISOString(),
          message: secretResult.message,
          errorCode: 'STORAGE_DENIED' as const,
        };
        this.runtimeConnectionState[providerId] = 'failed';
        const latest = this.load();
        try {
          this.save({
            ...latest,
            providers: latest.providers.map((item) =>
              item.id === providerId
                ? {
                    ...item,
                    connectionState: 'failed' as const,
                    probeStatus: 'fail' as const,
                    probeMessage: failed.message,
                    lastRequestError: {
                      code: 'STORAGE_DENIED',
                      message: failed.message,
                      providerId,
                      configRevision: request.configRevision,
                      occurredAt: failed.checkedAt,
                    },
                  }
                : item,
            ),
          }, latest.stateRevision ?? 0);
        } catch {
          // Keep the structured command result even when the storage itself
          // is unavailable; the diagnostic banner will explain the block.
        }
        return failed;
      }
      const secret = secretResult.value;
      const result = await runProviderConnectionProbe(
        {
          ...provider,
          configRevision: request.configRevision,
        },
        secret,
        request.controller.signal,
        fetchImpl,
        modelListFetcher,
      );
      const latest = this.load();
      if (
        !this.isCurrentRequest(request) ||
        latest.providers.find((item) => item.id === providerId)?.configRevision !==
          request.configRevision
      ) {
        return {
          ...result,
          status: 'cancelled',
          message: '请求结果已过期，未覆盖新的 Provider 配置。',
        };
      }
      const next = this.save({
        ...latest,
        providers: latest.providers.map((item) =>
          item.id === providerId
            ? {
                ...item,
                connectionState:
                  result.status === 'passed'
                    ? 'passed'
                    : result.status === 'cancelled'
                      ? 'cancelled'
                      : 'failed',
                probeStatus: result.status === 'passed' ? 'pass' : 'fail',
                probeMessage: result.message,
                lastRequestError: result.errorCode
                  ? {
                      code: result.errorCode,
                      message: result.message,
                      providerId,
                      configRevision: request.configRevision,
                      occurredAt: result.checkedAt,
                    }
                  : undefined,
              }
            : item,
        ),
      }, latest.stateRevision ?? 0);
      this.runtimeConnectionState[providerId] =
        result.status === 'passed'
          ? 'passed'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'failed';
      void next;
      return result;
    } finally {
      signal?.removeEventListener('abort', abortForwarder);
      this.finishRequest(request);
    }
  }

  async pullProviderModelIndex(
    providerId: string,
    apiKey?: string,
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch,
    modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
  ): Promise<ProviderModelIndexCommandResult> {
    const state = this.load();
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider) {
      return {
        status: 'failed',
        providerId,
        modelCount: 0,
        warnings: [],
        message: '找不到要拉取模型的 Provider。',
        errorCode: 'INVALID_BASE_URL',
      };
    }
    if (!provider.enabled) {
      return {
        status: 'failed',
        providerId,
        modelCount: 0,
        warnings: [],
        message: 'Provider 已停用，启用后再拉取模型。',
        errorCode: 'FORBIDDEN',
      };
    }
    if (signal?.aborted) {
      return {
        status: 'cancelled',
        providerId,
        modelCount: 0,
        warnings: [],
        message: '请求已取消。',
        errorCode: 'ABORTED',
      };
    }
    const request = this.beginRequest(providerId, 'model-index', provider.configRevision);
    this.runtimeModelIndexState[providerId] = 'syncing';
    const abortForwarder = () => request.controller.abort();
    signal?.addEventListener('abort', abortForwarder, { once: true });
    try {
      try {
        this.save({
          ...state,
          providers: state.providers.map((item) =>
            item.id === providerId
              ? {
                  ...item,
                  modelIndexState: 'syncing' as const,
                  modelIndexStatus: 'loading' as const,
                }
              : item,
          ),
        }, state.stateRevision ?? 0);
      } catch (error) {
        this.runtimeModelIndexState[providerId] = 'failed';
        return {
          status: 'failed' as const,
          providerId,
          modelCount:
            state.modelIndexes.find((index) => index.providerId === providerId)?.models.length ?? 0,
          warnings: [],
          message: error instanceof Error ? error.message : 'API 配置当前不可写入。',
          errorCode: 'STORAGE_DENIED' as const,
        };
      }
      let resolvedApiKey = apiKey;
      if (resolvedApiKey === undefined) {
        const secretResult = this.secretVault.readSecretResult(providerId);
        if (!secretResult.ok) {
          this.runtimeModelIndexState[providerId] = 'failed';
          const latest = this.load();
          try {
            this.save({
              ...latest,
              providers: latest.providers.map((item) =>
                item.id === providerId
                  ? {
                      ...item,
                      modelIndexState: 'failed' as const,
                      modelIndexStatus: 'failed' as const,
                      lastRequestError: {
                        code: 'STORAGE_DENIED',
                        message: secretResult.message,
                        providerId,
                        configRevision: request.configRevision,
                        occurredAt: new Date().toISOString(),
                      },
                    }
                  : item,
              ),
            }, latest.stateRevision ?? 0);
          } catch {
            // The command still reports the Vault failure; the diagnostic
            // state remains the authoritative explanation when storage is
            // unavailable.
          }
          return {
            status: 'failed' as const,
            providerId,
            modelCount: 0,
            warnings: [],
            message: secretResult.message,
            errorCode: 'STORAGE_DENIED' as const,
          };
        }
        resolvedApiKey = secretResult.value;
      }
      const result = await modelListFetcher({
        providerId,
        baseUrl: provider.baseUrl,
        profileId: provider.profileId,
        modelListContract: provider.modelListContract,
        apiKey: resolvedApiKey,
        configRevision: request.configRevision,
        signal: request.controller.signal,
        fetchImpl,
      });
      const latest = this.load();
      if (
        !this.isCurrentRequest(request) ||
        latest.providers.find((item) => item.id === providerId)?.configRevision !==
          request.configRevision
      ) {
        return {
          status: 'cancelled',
          providerId,
          modelCount: 0,
          warnings: [],
          message: '请求结果已过期，未覆盖新的 Provider 配置。',
          errorCode: 'ABORTED',
        };
      }
      if (!result.ok) {
        const existing = latest.modelIndexes.find((index) => index.providerId === providerId);
        const nextIndexState =
          result.error.code === 'ABORTED'
            ? existing
              ? 'stale'
              : 'cancelled'
            : existing
              ? 'stale'
              : 'failed';
        const next = this.save({
          ...latest,
          modelIndexes: latest.modelIndexes.map((index) =>
            index.providerId === providerId
              ? {
                  ...index,
                  status: result.error.code === 'ABORTED' ? 'cancelled' : 'stale',
                  configRevision: request.configRevision,
                }
              : index,
          ),
          providers: latest.providers.map((item) =>
            item.id === providerId
              ? {
                  ...item,
                  modelIndexState: nextIndexState,
                  modelIndexStatus: result.error.code === 'ABORTED' ? 'failed' : 'failed',
                  probeMessage: result.error.message,
                  lastRequestError: result.error,
                }
              : item,
          ),
        }, latest.stateRevision ?? 0);
        this.runtimeModelIndexState[providerId] = nextIndexState;
        void next;
        return {
          status: result.error.code === 'ABORTED' ? 'cancelled' : 'failed',
          providerId,
          modelCount: existing?.models.length ?? 0,
          warnings: [],
          message: result.error.message,
          errorCode: result.error.code,
        };
      }
      const remoteIds = result.value.models.map((model) => model.remoteModelId);
      const next = this.recordRemoteModels(
        latest,
        providerId,
        remoteIds,
        new Date(result.value.receivedAt),
        request.configRevision,
      );
      this.runtimeModelIndexState[providerId] = 'ready';
      void next;
      return {
        status: 'ready',
        providerId,
        modelCount: remoteIds.length,
        warnings: result.value.warnings,
        updatedAt: result.value.receivedAt,
        message: remoteIds.length
          ? `已建立 ${remoteIds.length} 个模型索引。`
          : '已完成拉取，但没有解析到模型。',
      };
    } finally {
      signal?.removeEventListener('abort', abortForwarder);
      this.finishRequest(request);
    }
  }

  async testModelConnection(
    modelId: string,
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch,
    modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
  ): Promise<ModelConnectionCommandResult> {
    const state = this.load();
    const model = state.models.find((item) => item.id === modelId);
    const provider = model
      ? state.providers.find((item) => item.id === model.providerId)
      : undefined;
    if (!model || !provider) {
      return {
        modelId,
        status: 'fail',
        message: '找不到模型所属中转站。',
        errorCode: 'INVALID_BASE_URL',
      };
    }
    if (!provider.enabled) {
      return {
        modelId,
        providerId: provider.id,
        status: 'fail',
        message: 'Provider 已停用，启用后再测试模型连通。',
        errorCode: 'FORBIDDEN',
      };
    }
    if (provider.manualReviewRequired) {
      return {
        modelId,
        providerId: provider.id,
        status: 'fail',
        message: 'Provider 合同需要人工复核，完成复核后再测试模型连通。',
        errorCode: 'UNSAFE_TARGET',
      };
    }
    if (signal?.aborted) {
      return {
        modelId,
        providerId: provider.id,
        status: 'fail',
        message: '请求已取消。',
        errorCode: 'ABORTED',
      };
    }
    const request = this.beginRequest(provider.id, 'model-connection', provider.configRevision);
    const abortForwarder = () => request.controller.abort();
    signal?.addEventListener('abort', abortForwarder, { once: true });
    try {
      try {
        this.save({
          ...state,
          modelConnectionStates: { ...(state.modelConnectionStates ?? {}), [modelId]: 'running' },
        }, state.stateRevision ?? 0);
      } catch (error) {
        return {
          modelId,
          providerId: provider.id,
          requestId: request.requestId,
          configRevision: request.configRevision,
          status: 'fail' as const,
          message: error instanceof Error ? error.message : 'API 配置当前不可写入。',
          errorCode: 'STORAGE_DENIED' as const,
        };
      }
      const secretResult = this.secretVault.readSecretResult(provider.id);
      if (!secretResult.ok) {
        try {
          const latest = this.load();
          this.save({
            ...latest,
            modelConnectionStates: {
              ...(latest.modelConnectionStates ?? {}),
              [modelId]: 'failed',
            },
          }, latest.stateRevision ?? 0);
        } catch {
          // Preserve the structured Vault error when storage is unavailable.
        }
        return {
          modelId,
          providerId: provider.id,
          requestId: request.requestId,
          configRevision: request.configRevision,
          status: 'fail',
          message: secretResult.message,
          errorCode: 'STORAGE_DENIED',
        };
      }
      const result = await runModelConnectionProbe(
        provider,
        model,
        secretResult.value,
        fetchImpl,
        request.controller.signal,
        modelListFetcher,
      );
      const latest = this.load();
      if (
        !this.isCurrentRequest(request) ||
        latest.providers.find((item) => item.id === provider.id)?.configRevision !==
          request.configRevision
      ) {
        return {
          modelId,
          providerId: provider.id,
          requestId: request.requestId,
          configRevision: request.configRevision,
          status: 'fail',
          message: '请求结果已过期，未覆盖新的 Provider 配置。',
          errorCode: 'ABORTED',
        };
      }
      this.save({
        ...latest,
        modelConnectionStates: {
          ...(latest.modelConnectionStates ?? {}),
          [modelId]: result.status === 'pass' ? 'passed' : 'failed',
        },
      }, latest.stateRevision ?? 0);
      if (result.status === 'pass') {
        try {
          const verifiedModel = latest.models.find((item) => item.id === modelId);
          const verifiedProvider = verifiedModel
            ? latest.providers.find((item) => item.id === verifiedModel.providerId)
            : undefined;
          if (verifiedModel && verifiedProvider) {
            // A model connection probe is the only non-live user-facing
            // recovery path.  It checks the exact model endpoint without
            // submitting a generation request, then rebuilds local contract
            // evidence for the current Provider fingerprint.
            this.seedModelVerificationEvidence(verifiedModel, verifiedProvider);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : '连接证据保存失败。';
          try {
            this.verificationEvidenceStore.markModelStale(
              provider.id,
              modelId,
              new Date().toISOString(),
            );
          } catch {
            // Preserve the structured failure below if the evidence store is
            // unavailable while compensating.
          }
          try {
            const afterEvidenceFailure = this.load();
            this.save(
              {
                ...afterEvidenceFailure,
                modelConnectionStates: {
                  ...(afterEvidenceFailure.modelConnectionStates ?? {}),
                  [modelId]: 'failed',
                },
              },
              afterEvidenceFailure.stateRevision ?? 0,
            );
          } catch {
            // Preserve the structured failure below even when storage is
            // unavailable for the compensating status write.
          }
          return {
            modelId,
            providerId: provider.id,
            requestId: request.requestId,
            configRevision: request.configRevision,
            status: 'fail' as const,
            message: `模型已连通，但本地验证证据保存失败：${message}`,
            errorCode: 'STORAGE_DENIED' as const,
          };
        }
      }
      return {
        modelId,
        providerId: provider.id,
        requestId: request.requestId,
        configRevision: request.configRevision,
        ...result,
      };
    } finally {
      signal?.removeEventListener('abort', abortForwarder);
      this.finishRequest(request);
    }
  }

  async testModelGroupConnections(
    modelIds: string[],
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch,
    modelListFetcher: typeof fetchProviderModelList = fetchProviderModelList,
  ): Promise<Record<string, ModelConnectionCommandResult>> {
    const state = this.load();
    const models = modelIds
      .map((modelId) => state.models.find((model) => model.id === modelId))
      .filter((model): model is ToolModelRecord => Boolean(model));
    if (!models.length) return {};
    const requests = new Map<string, ProviderRuntimeRequest>();
    const preResults: Record<string, ModelConnectionCommandResult> = {};
    const eligibleModels: ToolModelRecord[] = [];
    const apiKeys = new Map<string, string>();
    const runningStates = { ...(state.modelConnectionStates ?? {}) };
    for (const model of models) {
      const provider = state.providers.find((item) => item.id === model.providerId);
      if (!provider) {
        preResults[model.id] = {
          modelId: model.id,
          providerId: model.providerId,
          status: 'fail',
          message: '找不到模型所属中转站。',
          errorCode: 'INVALID_BASE_URL',
        };
        continue;
      }
      if (!provider.enabled) {
        preResults[model.id] = {
          modelId: model.id,
          providerId: provider.id,
          status: 'fail',
          message: 'Provider 已停用，启用后再测试模型连通。',
          errorCode: 'FORBIDDEN',
        };
        continue;
      }
      if (provider.manualReviewRequired) {
        preResults[model.id] = {
          modelId: model.id,
          providerId: provider.id,
          status: 'fail',
          message: 'Provider 合同需要人工复核，完成复核后再测试模型连通。',
          errorCode: 'UNSAFE_TARGET',
        };
        continue;
      }
      const secretResult = this.secretVault.readSecretResult(provider.id);
      if (!secretResult.ok) {
        preResults[model.id] = {
          modelId: model.id,
          providerId: provider.id,
          status: 'fail',
          message: secretResult.message,
          errorCode: 'STORAGE_DENIED',
        };
        continue;
      }
      if (!secretResult.value) {
        preResults[model.id] = {
          modelId: model.id,
          providerId: provider.id,
          status: 'fail',
          message: 'API Key 还没有保存。',
          errorCode: 'AUTH_FAILED',
        };
        continue;
      }
      apiKeys.set(provider.id, secretResult.value);
      eligibleModels.push(model);
      runningStates[model.id] = 'running';
      const request = this.beginRequest(
        provider.id,
        'model-group-connection',
        provider.configRevision,
      );
      requests.set(provider.id, request);
    }
    if (eligibleModels.length) {
      try {
        this.save({ ...state, modelConnectionStates: runningStates }, state.stateRevision ?? 0);
      } catch (error) {
        requests.forEach((request) => {
          request.controller.abort();
          this.finishRequest(request);
        });
        for (const model of eligibleModels) {
          preResults[model.id] = {
            modelId: model.id,
            providerId: model.providerId,
            requestId: requests.get(model.providerId)?.requestId,
            configRevision: requests.get(model.providerId)?.configRevision,
            status: 'fail',
            message: error instanceof Error ? error.message : 'API 配置当前不可写入。',
            errorCode: 'STORAGE_DENIED',
          };
        }
        return preResults;
      }
    }
    const groupController = new AbortController();
    const abortForwarder = () => {
      groupController.abort();
      requests.forEach((request) => request.controller.abort());
    };
    for (const request of requests.values()) {
      request.controller.signal.addEventListener('abort', () => groupController.abort(), {
        once: true,
      });
    }
    signal?.addEventListener('abort', abortForwarder, { once: true });
    if (signal?.aborted) abortForwarder();
    try {
      if (!eligibleModels.length) {
        try {
          const latest = this.load();
          const nextStates = { ...(latest.modelConnectionStates ?? {}) };
          for (const item of Object.values(preResults)) {
            nextStates[item.modelId] = item.errorCode === 'ABORTED' ? 'cancelled' : 'failed';
          }
          this.save({ ...latest, modelConnectionStates: nextStates }, latest.stateRevision ?? 0);
        } catch {
          // Keep the structured preflight failures when persistence is blocked.
        }
        return preResults;
      }
      const rawResults = await runModelGroupConnectionProbe(
        state.providers,
        eligibleModels.map((model) => ({
          id: model.id,
          providerId: model.providerId,
          remoteModelId: model.remoteModelId,
        })),
        (providerId) => apiKeys.get(providerId),
        fetchImpl,
        groupController.signal,
        modelListFetcher,
      );
      const latest = this.load();
      const output: Record<string, ModelConnectionCommandResult> = { ...preResults };
      const nextStates = { ...(latest.modelConnectionStates ?? {}) };
      for (const item of Object.values(preResults)) {
        nextStates[item.modelId] = item.errorCode === 'ABORTED' ? 'cancelled' : 'failed';
      }
      for (const model of eligibleModels) {
        const request = requests.get(model.providerId);
        const provider = latest.providers.find((item) => item.id === model.providerId);
        const raw = rawResults[model.id] ?? {
          status: 'fail' as const,
          message: '模型连通测试失败，请重试。',
        };
        const current = Boolean(
          request &&
          this.isCurrentRequest(request) &&
          provider?.configRevision === request.configRevision,
        );
        let result = current
          ? raw
          : {
              status: 'fail' as const,
              message: '请求结果已过期，未覆盖新的 Provider 配置。',
              errorCode: 'ABORTED' as const,
            };
        if (current && result.status === 'pass' && provider) {
          const verifiedModel = latest.models.find((item) => item.id === model.id);
          if (verifiedModel) {
            try {
              this.seedModelVerificationEvidence(verifiedModel, provider);
            } catch (error) {
              try {
                this.verificationEvidenceStore.markModelStale(
                  provider.id,
                  model.id,
                  new Date().toISOString(),
                );
              } catch {
                // Preserve the structured failure if evidence compensation is
                // unavailable.
              }
              result = {
                status: 'fail' as const,
                message:
                  error instanceof Error
                    ? `模型已连通，但本地验证证据保存失败：${error.message}`
                    : '模型已连通，但本地验证证据保存失败。',
                errorCode: 'STORAGE_DENIED' as const,
              };
            }
          }
        }
        nextStates[model.id] =
          result.status === 'pass'
            ? 'passed'
            : result.errorCode === 'ABORTED'
              ? 'cancelled'
              : 'failed';
        output[model.id] = {
          modelId: model.id,
          providerId: model.providerId,
          requestId: request?.requestId,
          configRevision: request?.configRevision,
          ...result,
        };
      }
      try {
        this.save({ ...latest, modelConnectionStates: nextStates }, latest.stateRevision ?? 0);
      } catch {
        // The command result remains useful; the diagnostic state explains
        // why the runtime projection could not be persisted.
      }
      return output;
    } finally {
      signal?.removeEventListener('abort', abortForwarder);
      requests.forEach((request) => this.finishRequest(request));
    }
  }

  addProvider(state: ApiSettingsState, input: ProviderDraftInput) {
    // Persisted provider contract keeps the explicit profileId: input.profileId
    // mapping visible for the API settings audit, while the normalized value
    // below supplies the default when callers omit it.
    const profileId = input.profileId ?? inferProviderProfileId(input.modelListContract);
    const sourceContract = input.modelListContract ?? modelListContractForProviderProfile(profileId);
    const baseUrl = validateProviderUrl(
      input.baseUrl,
      sourceContract.transportPolicy ?? 'https-only',
    );
    if (sourceContract.modelsUrl?.trim()) validateModelsUrl(sourceContract.modelsUrl, baseUrl);
    const providerId = createProviderId(
      input.name,
      state.providers,
      this.vaultProviderIdsForImport(),
    );
    const modelListAccountId = normalizeControlledText(
      input.modelListAccountId ?? extractModelListAccountId(input.modelListContract),
      512,
    );
    const provider: ProviderCardState = {
      id: providerId,
      profileId,
      name: boundedProviderName(input.name),
      baseUrl,
      enabled: true,
      isDefault: state.providers.length === 0,
      apiKeyStored: false,
      secretPresence: 'missing',
      connectionState: 'idle',
      modelIndexState: 'never',
      configRevision: 1,
      modelListContract: normalizeModelListContract(
        {
          ...sourceContract,
          headers: applyModelListAccountId(
            sourceContract.headers,
            modelListAccountId,
          ),
        },
        profileId,
      ),
      modelListAccountId,
      manualReviewRequired: false,
      modelIndexStatus: 'idle',
      modelIndexUpdatedAt: undefined,
      remoteModelCount: 0,
      pendingModelCount: 0,
      probeStatus: 'idle',
      probeMessage: undefined,
    };
    const nextProviders = provider.isDefault ? [provider] : [...state.providers, provider];
    const result = this.runAtomicMutation({
      expectedStateRevision: state.stateRevision ?? 0,
      state: {
        ...state,
        providers: nextProviders,
        defaultProviderId: provider.isDefault ? provider.id : defaultProviderIdFromState(state),
      },
      vaultOperations: input.apiKeyDraft?.trim()
        ? [{ type: 'save', providerId, apiKey: input.apiKeyDraft }]
        : [],
    });
    if (!result.ok) throw new Error(result.message);
    delete this.runtimeConnectionState[providerId];
    delete this.runtimeModelIndexState[providerId];
    return result.state;
  }

  updateProvider(state: ApiSettingsState, providerId: string, input: ProviderDraftInput) {
    let connectionChanged = Boolean(input.apiKeyDraft?.trim());
    const secretResult = this.secretVault.hasSecretResult(providerId);
    if (!secretResult.ok) throw new Error(secretResult.message);
    const hasExistingSecret = secretResult.ok && secretResult.value;
    const previousProvider = state.providers.find((item) => item.id === providerId);
    const hadModelIndex = state.modelIndexes.some((index) => index.providerId === providerId);
    const nextProviders = state.providers.map((provider) => {
      if (provider.id !== providerId) return provider;

      const profileId =
        input.profileId ?? provider.profileId ?? inferProviderProfileId(input.modelListContract);
      const sourceContract = input.modelListContract ?? provider.modelListContract;
      const baseUrl = validateProviderUrl(
        input.baseUrl,
        sourceContract.transportPolicy ?? 'https-only',
      );
      if (sourceContract.modelsUrl?.trim()) validateModelsUrl(sourceContract.modelsUrl, baseUrl);
      const modelListAccountId = normalizeControlledText(
        input.modelListAccountId ??
          extractModelListAccountId(input.modelListContract) ??
          provider.modelListAccountId,
        512,
      );
      const modelListContract = normalizeModelListContract(
        {
          ...sourceContract,
          headers: applyModelListAccountId(sourceContract.headers, modelListAccountId),
        },
        profileId,
      );
      connectionChanged =
        connectionChanged ||
        providerConnectionFingerprint(provider) !==
          providerConnectionFingerprint({
            ...provider,
            profileId,
            baseUrl,
            modelListContract,
            modelListAccountId,
          });

      const nextConnectionState = connectionChanged
        ? provider.connectionState && provider.connectionState !== 'idle'
          ? 'stale'
          : 'idle'
        : (provider.connectionState ?? 'idle');
      const nextIndexState = connectionChanged
        ? hadModelIndex
          ? 'stale'
          : 'never'
        : (provider.modelIndexState ?? 'never');

      return {
        ...provider,
        name: input.name.trim() ? boundedProviderName(input.name) : provider.name,
        profileId,
        baseUrl,
        apiKeyStored: Boolean(input.apiKeyDraft?.trim()) || hasExistingSecret,
        secretPresence: (Boolean(input.apiKeyDraft?.trim()) || hasExistingSecret
          ? 'stored'
          : 'missing') as ProviderSecretPresence,
        connectionState: nextConnectionState,
        modelIndexState: nextIndexState,
        configRevision: connectionChanged
          ? (provider.configRevision ?? 0) + 1
          : (provider.configRevision ?? 0),
        modelListContract,
        modelListAccountId,
        manualReviewRequired: false,
        modelIndexStatus:
          connectionChanged && hadModelIndex
            ? 'failed'
            : connectionChanged
              ? 'idle'
              : provider.modelIndexStatus,
        modelIndexUpdatedAt: provider.modelIndexUpdatedAt,
        remoteModelCount: provider.remoteModelCount,
        pendingModelCount: connectionChanged ? 0 : provider.pendingModelCount,
        probeStatus: connectionChanged ? 'idle' : provider.probeStatus,
        probeMessage: connectionChanged
          ? '中转站配置已更新，请重新拉取模型索引。'
          : provider.probeMessage,
      };
    });

    const result = this.runAtomicMutation({
      expectedStateRevision: state.stateRevision ?? 0,
      state: {
        ...state,
        providers: nextProviders,
        pendingModels: connectionChanged
          ? state.pendingModels.filter((candidate) => candidate.providerId !== providerId)
          : state.pendingModels,
        modelIndexes: connectionChanged
          ? state.modelIndexes.map((index) =>
              index.providerId === providerId
                ? {
                    ...index,
                    status: 'stale' as const,
                    configRevision:
                      nextProviders.find((item) => item.id === providerId)?.configRevision ?? 0,
                  }
                : index,
            )
          : state.modelIndexes,
        models: state.models.map((model) =>
          connectionChanged && model.providerId === providerId
            ? { ...model, enabled: false, activeForTools: false }
            : model,
        ),
        modelConnectionStates: connectionChanged
          ? Object.fromEntries(
              Object.entries(state.modelConnectionStates ?? {}).map(([modelId, status]) => {
                const model = state.models.find((item) => item.id === modelId);
                return [modelId, model?.providerId === providerId ? 'stale' : status];
              }),
            )
          : state.modelConnectionStates,
        defaultProviderId: defaultProviderIdFromState(state),
      },
      vaultOperations: input.apiKeyDraft?.trim()
        ? [{ type: 'save', providerId, apiKey: input.apiKeyDraft }]
        : [],
    });
    if (!result.ok) throw new Error(result.message);
    if (connectionChanged) {
      this.cancelProviderRequests(providerId);
      this.runtimeConnectionState[providerId] =
        previousProvider?.connectionState && previousProvider.connectionState !== 'idle'
          ? 'stale'
          : 'idle';
      this.runtimeModelIndexState[providerId] = hadModelIndex ? 'stale' : 'never';
      this.verificationEvidenceStore.markProviderStale(providerId, new Date().toISOString());
      return this.projectCommittedState(result.state);
    }
    return result.state;
  }

  setDefaultProvider(state: ApiSettingsState, providerId: string) {
    const target = state.providers.find((provider) => provider.id === providerId);
    if (!target || !target.enabled) return state;
    return this.saveFromState({
      ...state,
      defaultProviderId: providerId,
      providers: state.providers.map((provider) => ({
        ...provider,
        isDefault: provider.id === providerId,
      })),
    });
  }

  getProviderCapabilityMatrix(providerId: string, state: ApiSettingsState = this.load()) {
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider) return null;
    return buildProviderCapabilityMatrix(provider, state.models);
  }

  reorderProviders(state: ApiSettingsState, orderedProviderIds: readonly string[]) {
    if (orderedProviderIds.length !== state.providers.length) {
      throw new Error('中转站排序必须包含全部现有中转站。');
    }
    const uniqueIds = new Set(orderedProviderIds);
    const existingIds = new Set(state.providers.map((provider) => provider.id));
    if (
      uniqueIds.size !== orderedProviderIds.length ||
      [...uniqueIds].some((providerId) => !existingIds.has(providerId))
    ) {
      throw new Error('中转站排序包含重复或未知 ID。');
    }
    const byId = new Map(state.providers.map((provider) => [provider.id, provider]));
    return this.saveFromState({
      ...state,
      providers: orderedProviderIds.map((providerId) => byId.get(providerId)!),
    });
  }

  setProviderEnabled(state: ApiSettingsState, providerId: string, enabled: boolean) {
    const target = state.providers.find((provider) => provider.id === providerId);
    if (!target) return state;
    if (enabled && target.manualReviewRequired) {
      throw new Error('Provider 合同需要人工复核，完成复核后才能启用。');
    }
    const hasConnection = Boolean(target.connectionState && target.connectionState !== 'idle');
    const hasIndex = state.modelIndexes.some((index) => index.providerId === providerId);
    const nextConnectionState = enabled
      ? (target.connectionState ?? 'idle')
      : hasConnection
        ? 'stale'
        : 'idle';
    const nextIndexState = enabled
      ? (target.modelIndexState ?? (hasIndex ? 'ready' : 'never'))
      : hasIndex
        ? 'stale'
        : 'never';
    if (!enabled) {
      this.cancelProviderRequests(providerId);
    }
    const nextProviders = state.providers.map((provider) =>
      provider.id === providerId
        ? {
            ...provider,
            enabled,
            connectionState: nextConnectionState,
            modelIndexState: nextIndexState,
            configRevision: (provider.configRevision ?? 0) + 1,
            modelIndexStatus:
              !enabled && hasIndex ? ('failed' as const) : provider.modelIndexStatus,
          }
        : provider,
    );
    const currentDefault = state.providers.find(
      (provider) =>
        provider.enabled &&
        (provider.id === state.defaultProviderId || provider.isDefault),
    );
    const defaultProviderId = enabled
      ? currentDefault?.id ?? defaultProviderIdFromProviders(nextProviders)
      : defaultProviderIdFromProviders(nextProviders);
    const next = this.saveFromState({
      ...state,
      providers: nextProviders.map((provider) => ({
        ...provider,
        isDefault: provider.id === defaultProviderId,
      })),
      defaultProviderId,
      models: enabled
        ? state.models
        : state.models.map((model) =>
            model.providerId === providerId
              ? { ...model, enabled: false, activeForTools: false }
              : model,
          ),
    });
    if (!enabled) {
      this.runtimeConnectionState[providerId] = nextConnectionState;
      this.runtimeModelIndexState[providerId] = nextIndexState;
      this.verificationEvidenceStore.markProviderStale(providerId, new Date().toISOString());
    }
    return next;
  }

  clearProviderSecret(state: ApiSettingsState, providerId: string) {
    if (!state.providers.some((provider) => provider.id === providerId)) return state;
    this.cancelProviderRequests(providerId);
    const provider = state.providers.find((item) => item.id === providerId)!;
    const hasConnectionEvidence = Boolean(
      provider.connectionState && provider.connectionState !== 'idle',
    );
    const hasIndex = state.modelIndexes.some((index) => index.providerId === providerId);
    const nextConnectionState = hasConnectionEvidence ? 'stale' : 'idle';
    const nextIndexState = hasIndex ? 'stale' : 'never';
    const result = this.runAtomicMutation({
      expectedStateRevision: state.stateRevision ?? 0,
      state: {
        ...state,
        providers: state.providers.map((provider) =>
          provider.id === providerId
            ? {
                ...provider,
                apiKeyStored: false,
                secretPresence: 'missing',
                connectionState: nextConnectionState,
                modelIndexState: nextIndexState,
                configRevision: (provider.configRevision ?? 0) + 1,
                modelIndexStatus: hasIndex ? ('failed' as const) : ('idle' as const),
                probeStatus: 'idle' as const,
                probeMessage: 'API Key 已清除，重新填写后才能拉取模型或调用。',
              }
            : provider,
        ),
        models: state.models.map((model) =>
          model.providerId === providerId
            ? { ...model, enabled: false, activeForTools: false }
            : model,
        ),
        modelConnectionStates: Object.fromEntries(
          Object.entries(state.modelConnectionStates ?? {}).map(([modelId, status]) => {
            const model = state.models.find((item) => item.id === modelId);
            return [modelId, model?.providerId === providerId ? 'stale' : status];
          }),
        ),
      },
      vaultOperations: [{ type: 'clear', providerId }],
    });
    if (!result.ok) throw new Error(result.message);
    this.runtimeConnectionState[providerId] = nextConnectionState;
    this.runtimeModelIndexState[providerId] = nextIndexState;
    this.verificationEvidenceStore.clearProvider(providerId);
    return this.projectCommittedState(result.state);
  }

  deleteProvider(state: ApiSettingsState, providerId: string) {
    const providerExists = state.providers.some((provider) => provider.id === providerId);
    if (!providerExists) return state;
    this.cancelProviderRequests(providerId);
    const result = this.runAtomicMutation({
      expectedStateRevision: state.stateRevision ?? 0,
      state: {
        ...state,
        providers: ensureProviderDefault(
          state.providers.filter((provider) => provider.id !== providerId),
        ),
        defaultProviderId: defaultProviderIdFromProviders(
          state.providers.filter((provider) => provider.id !== providerId),
        ),
        pendingModels: state.pendingModels.filter(
          (candidate) => candidate.providerId !== providerId,
        ),
        modelIndexes: state.modelIndexes.filter((index) => index.providerId !== providerId),
        models: state.models.filter((model) => model.providerId !== providerId),
      },
      vaultOperations: [{ type: 'clear', providerId }],
    });
    if (!result.ok) throw new Error(result.message);
    delete this.runtimeConnectionState[providerId];
    delete this.runtimeModelIndexState[providerId];
    this.verificationEvidenceStore.clearProvider(providerId);
    return result.state;
  }

  deleteModelBinding(state: ApiSettingsState, modelId: string) {
    const model = state.models.find((item) => item.id === modelId);
    if (!model) return state;
    const next = this.saveFromState({
      ...state,
      models: state.models.filter((model) => model.id !== modelId),
    });
    this.verificationEvidenceStore.clearModel(model.providerId, model.id);
    return next;
  }

  deleteIndexedModel(state: ApiSettingsState, providerId: string, remoteModelId: string) {
    const normalizedRemoteId = remoteModelId.trim();
    if (!normalizedRemoteId) return state;

    const nextIndexes = state.modelIndexes.map((index) =>
      index.providerId === providerId
        ? {
            ...index,
            models: index.models.filter((model) => model.remoteModelId !== normalizedRemoteId),
            updatedAt: new Date().toISOString(),
          }
        : index,
    );
    const nextModelCount =
      nextIndexes.find((index) => index.providerId === providerId)?.models.length ?? 0;
    const nextPendingModels = state.pendingModels.filter(
      (candidate) =>
        !(candidate.providerId === providerId && candidate.remoteModelId === normalizedRemoteId),
    );

    const affectedModelIds = state.models
      .filter(
        (model) => model.providerId === providerId && model.remoteModelId === normalizedRemoteId,
      )
      .map((model) => model.id);
    const next = this.saveFromState({
      ...state,
      pendingModels: nextPendingModels,
      modelIndexes: nextIndexes,
      models: state.models.map((model) =>
        affectedModelIds.includes(model.id)
          ? { ...model, enabled: false, activeForTools: false }
          : model,
      ),
      modelConnectionStates: Object.fromEntries(
        Object.entries(state.modelConnectionStates ?? {}).map(([modelId, status]) =>
          affectedModelIds.includes(modelId) ? [modelId, 'stale'] : [modelId, status],
        ),
      ),
      providers: state.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              remoteModelCount: nextModelCount,
              pendingModelCount: nextPendingModels.filter(
                (candidate) =>
                  candidate.providerId === providerId && candidate.status === 'pending',
              ).length,
              probeMessage: nextModelCount
                ? `模型索引已更新，当前 ${nextModelCount} 个模型。`
                : '模型索引已清空，可重新拉取。',
            }
          : provider,
      ),
    });
    for (const modelId of affectedModelIds) {
      this.verificationEvidenceStore.markModelStale(providerId, modelId, new Date().toISOString());
    }
    return next;
  }

  /**
   * Controls whether an indexed model is exposed to the four capability
   * managers.  The remote index remains intact so a model can be re-added
   * without another network pull.  Legacy states without a candidate record
   * are treated as available; the first toggle creates the local candidate.
   */
  setIndexedModelAvailability(
    state: ApiSettingsState,
    providerId: string,
    remoteModelId: string,
    available: boolean,
  ) {
    const normalizedRemoteId = remoteModelId.trim();
    const index = state.modelIndexes.find((item) => item.providerId === providerId);
    const indexedModel = index?.models.find((model) => model.remoteModelId === normalizedRemoteId);
    if (!indexedModel) throw new Error('模型不在当前中转站索引中。');

    const mergedCandidates = mergeRemoteModelCandidates(state.pendingModels, providerId, [
      normalizedRemoteId,
    ]);
    const nextCandidates = mergedCandidates.map((candidate) => {
      if (candidate.providerId !== providerId || candidate.remoteModelId !== normalizedRemoteId) {
        return candidate;
      }
      return {
        ...candidate,
        availableForBinding: available,
      };
    });

    return this.saveFromState({
      ...state,
      pendingModels: nextCandidates,
    });
  }

  setIndexedModelAvailabilitySelection(
    state: ApiSettingsState,
    providerId: string,
    availableRemoteModelIds: string[],
  ) {
    const index = state.modelIndexes.find((item) => item.providerId === providerId);
    if (!index) throw new Error('当前中转站还没有模型索引。');

    const indexedRemoteIds = index.models.map((model) => model.remoteModelId);
    const indexedRemoteIdSet = new Set(indexedRemoteIds);
    const availableRemoteIdSet = new Set(
      availableRemoteModelIds.map((remoteModelId) => remoteModelId.trim()).filter(Boolean),
    );
    if ([...availableRemoteIdSet].some((remoteModelId) => !indexedRemoteIdSet.has(remoteModelId))) {
      throw new Error('可用模型列表包含不属于当前中转站索引的模型。');
    }

    const mergedCandidates = mergeRemoteModelCandidates(
      state.pendingModels,
      providerId,
      indexedRemoteIds,
    );
    const nextCandidates = mergedCandidates.map((candidate) =>
      candidate.providerId === providerId && indexedRemoteIdSet.has(candidate.remoteModelId)
        ? {
            ...candidate,
            availableForBinding: availableRemoteIdSet.has(candidate.remoteModelId),
          }
        : candidate,
    );

    return this.saveFromState({
      ...state,
      pendingModels: nextCandidates,
    });
  }

  recordRemoteModels(
    state: ApiSettingsState,
    providerId: string,
    remoteModelIds: string[],
    now = new Date(),
    configRevision?: number,
  ) {
    const modelIndex = createProviderModelIndex(
      providerId,
      remoteModelIds,
      now,
      configRevision ??
        state.providers.find((provider) => provider.id === providerId)?.configRevision ??
        0,
    );
    const pendingModels = mergeRemoteModelCandidates(
      state.pendingModels,
      providerId,
      remoteModelIds,
      now,
    );
    const indexedModelCount = modelIndex.models.length;
    const remoteIdSet = new Set(modelIndex.models.map((item) => item.remoteModelId));
    const nextModels = state.models.map((model) => {
      if (model.providerId !== providerId || remoteIdSet.has(model.remoteModelId)) return model;
      return { ...model, enabled: false, activeForTools: false };
    });
    const staleModelIds = state.models
      .filter((model) => model.providerId === providerId && !remoteIdSet.has(model.remoteModelId))
      .map((model) => model.id);
    const nextModelConnectionStates: Record<string, ModelConnectionState> = Object.fromEntries(
      Object.entries(state.modelConnectionStates ?? {}).map(([modelId, status]) =>
        staleModelIds.includes(modelId) ? [modelId, 'stale'] : [modelId, status],
      ),
    );
    const next = this.saveFromState({
      ...state,
      pendingModels,
      modelIndexes: upsertModelIndex(state.modelIndexes, modelIndex),
      models: nextModels,
      modelConnectionStates: nextModelConnectionStates,
      providers: state.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              remoteModelCount: indexedModelCount,
              modelIndexStatus: 'ready',
              modelIndexState: 'ready',
              modelIndexUpdatedAt: modelIndex.updatedAt,
              pendingModelCount: pendingModels.filter(
                (candidate) =>
                  candidate.providerId === providerId && candidate.status === 'pending',
              ).length,
              probeMessage: indexedModelCount
                ? `已建立 ${indexedModelCount} 个模型索引。`
                : '已完成拉取，但没有解析到模型。',
            }
          : provider,
      ),
    });
    for (const modelId of staleModelIds) {
      this.verificationEvidenceStore.markModelStale(providerId, modelId, now.toISOString());
    }
    this.runtimeModelIndexState[providerId] = 'ready';
    return this.projectCommittedState(next);
  }

  classifyCandidate(
    state: ApiSettingsState,
    candidateId: string,
    category?: ModelCategory,
    functionTag?: ModelFunctionTag,
    now = new Date(),
  ) {
    const candidate = state.pendingModels.find((item) => item.id === candidateId);
    if (!candidate) return state;
    const provider = state.providers.find((item) => item.id === candidate.providerId);
    const targetCategory = category ?? candidate.suggestedCategory;
    const modelFromCandidate = createModelFromCandidate(
      candidate,
      targetCategory,
      functionTag,
      now,
    );
    const reasoningProtocol =
      targetCategory === 'reasoning_multimodal'
        ? reasoningModelProtocolForRemoteModel(modelFromCandidate.remoteModelId)
        : undefined;
    const model: ToolModelRecord = {
      ...modelFromCandidate,
      operation: modelOperationForFunctionTag(modelFromCandidate.operationTag, {
        providerProfileId: provider?.profileId,
        remoteModelId: modelFromCandidate.remoteModelId,
        operationProfileId: reasoningProtocol?.recommendedProfileId,
      }),
    };
    model.id = uniqueBindingId(model.id, model.remoteModelId, state.models);
    model.requiresProtocolReview =
      reasoningProtocol?.status === 'needs_confirmation' ||
      requiresProtocolReviewForOperation(model.operation);
    if (model.requiresProtocolReview) {
      model.enabled = false;
      model.activeForTools = false;
    }
    return this.saveFromState({
      ...state,
      pendingModels: state.pendingModels.map((item) =>
        item.id === candidateId ? { ...item, status: 'classified' } : item,
      ),
      models: upsertModel(state.models, model),
    });
  }

  ignoreCandidate(state: ApiSettingsState, candidateId: string) {
    return this.saveFromState({
      ...state,
      pendingModels: state.pendingModels.map((candidate) =>
        candidate.id === candidateId ? { ...candidate, status: 'ignored' } : candidate,
      ),
    });
  }

  addManualModel(state: ApiSettingsState, input: ManualModelInput, now = new Date()) {
    const remoteModelId = input.remoteModelId.trim();
    const operationProfileId =
      input.category === 'reasoning_multimodal'
        ? input.operationProfileId
        : input.category === 'video'
          ? input.videoOperationProfileId
          : input.category === 'audio'
            ? input.audioOperationProfileId
            : undefined;
    const protocolSegment = operationProfileId ? `.${slug(operationProfileId)}` : '';
    const modelId = uniqueBindingId(
      `model.${input.category}.${input.functionTag}${protocolSegment}.${input.providerId}.${identitySegment(remoteModelId)}`,
      remoteModelId,
      state.models,
    );
    const modelName = modelNameFromInput(input);
    const featureNote = '';
    const provider = state.providers.find((item) => item.id === input.providerId);
    validateManualModelInput(state, input, provider, modelId, remoteModelId, modelName);
    const operation = modelOperationForFunctionTag(input.functionTag, {
      providerProfileId: provider?.profileId,
      remoteModelId,
      operationProfileId: input.operationProfileId,
      videoOperationProfileId: input.videoOperationProfileId,
      audioOperationProfileId: input.audioOperationProfileId,
      authStrategy: input.authStrategy,
    });
    const requiresProtocolReview = requiresProtocolReviewForOperation(operation);
    const functionTags = displayFunctionTagsForModel(input.remoteModelId, input.category, [
      input.functionTag,
    ]);
    const model: ToolModelRecord = {
      id: modelId,
      providerId: input.providerId,
      remoteModelId,
      displayName: modelName,
      modelName,
      featureNote,
      category: input.category,
      capabilities: input.capabilities,
      functionTags,
      operationTag: input.functionTag,
      description: featureNote,
      enabled: true,
      activeForTools: true,
      requiresProtocolReview,
      operation,
      createdAt: now.toISOString(),
    };
    return this.saveFromState({ ...state, models: upsertModel(state.models, model) });
  }

  updateModelBindingName(state: ApiSettingsState, modelId: string, modelName: string) {
    const normalizedName = modelName.trim();
    if (!normalizedName) throw new Error('先填写模型名称');
    if (normalizedName.length > 120) throw new Error('模型名称不能超过 120 个字符');
    const existing = state.models.find((model) => model.id === modelId);
    if (!existing) throw new Error('找不到要修改的模型');
    if (existing.modelName === normalizedName && existing.displayName === normalizedName) {
      return state;
    }
    return this.saveFromState({
      ...state,
      models: state.models.map((model) =>
        model.id === modelId
          ? {
              ...model,
              modelName: normalizedName,
              displayName: normalizedName,
              chineseName: undefined,
            }
          : model,
      ),
    });
  }

  updateModelBindingSettings(
    state: ApiSettingsState,
    modelId: string,
    input: {
      modelName: string;
      operationProfileId?: ReasoningOperationProfileId;
      authStrategy?: ModelInvocationAuthStrategy;
    },
  ) {
    const modelName = input.modelName.trim();
    if (!modelName) throw new Error('先填写模型名称');
    if (modelName.length > 120 || /[\r\n]/u.test(modelName)) {
      throw new Error('模型名称不能包含换行且不能超过 120 个字符');
    }
    const existing = state.models.find((model) => model.id === modelId);
    if (!existing) throw new Error('找不到要修改的模型');
    const provider = state.providers.find((item) => item.id === existing.providerId);
    if (!provider) throw new Error('找不到模型所属中转站');

    let operation = existing.operation;
    if (existing.category === 'reasoning_multimodal') {
      const profileId = input.operationProfileId;
      const authStrategy = input.authStrategy;
      if (!profileId) throw new Error('先选择推理调用协议');
      const protocol = reasoningModelProtocolForRemoteModel(existing.remoteModelId);
      if (!protocol.allowedProfileIds.includes(profileId)) {
        throw new Error('该模型不支持所选推理调用协议');
      }
      if (!authStrategy || !reasoningAuthStrategiesForProfile(profileId).includes(authStrategy)) {
        throw new Error('所选鉴权方式与推理调用协议不匹配');
      }
      operation = modelOperationForFunctionTag('reasoning', {
        providerProfileId: provider.profileId,
        remoteModelId: existing.remoteModelId,
        operationProfileId: profileId,
        authStrategy,
      });
    }

    const operationChanged = JSON.stringify(operation) !== JSON.stringify(existing.operation);
    // Invalidate the old proof before persisting a changed invocation contract.
    // If persistence fails, leaving the proof stale is the safe failure mode.
    if (operationChanged) {
      this.verificationEvidenceStore.markModelStale(
        existing.providerId,
        existing.id,
        new Date().toISOString(),
      );
    }
    return this.saveFromState({
      ...state,
      models: state.models.map((model) =>
        model.id === modelId
          ? {
              ...model,
              modelName,
              displayName: modelName,
              chineseName: undefined,
              operation,
              requiresProtocolReview: requiresProtocolReviewForOperation(operation),
              enabled: operationChanged ? false : model.enabled,
              activeForTools: operationChanged ? false : model.activeForTools,
            }
          : model,
      ),
    });
  }

  activateModel(state: ApiSettingsState, modelId: string, active: boolean) {
    const providersById = new Map(state.providers.map((provider) => [provider.id, provider]));
    const nextModels = state.models.map((model) => {
      if (model.id !== modelId) return model;
      const provider = providersById.get(model.providerId);
      const verificationState = this.verificationStateForModel(model, provider);
      const allowed = canActivateModel(
        model,
        Boolean(provider?.enabled),
        this.hasUsableSecret(model.providerId),
        this.adapterSupportRegistry.supports(model),
        verificationState,
        provider?.manualReviewRequired,
      );
      const indexed = this.isModelIndexedInState(state, model);
      return {
        ...model,
        enabled: active && allowed && indexed,
        activeForTools: active && allowed && indexed,
      };
    });
    const targetModel = nextModels.find((item) => item.id === modelId);
    const targetProvider = targetModel
      ? providersById.get(targetModel.providerId)
      : undefined;
    const shouldSeedEvidence = Boolean(active && targetModel?.enabled && targetProvider);

    // Evidence lives in a separate local store. Seed it before committing the
    // enabled binding, and invalidate it if the settings commit fails, so a
    // failed activation cannot leave a callable evidence record behind.
    if (shouldSeedEvidence && targetModel && targetProvider) {
      try {
        this.seedModelVerificationEvidence(targetModel, targetProvider);
      } catch (error) {
        try {
          this.verificationEvidenceStore.markModelStale(
            targetProvider.id,
            targetModel.id,
            new Date().toISOString(),
          );
        } catch {
          // Preserve the original evidence-store error.
        }
        throw error;
      }
    }

    try {
      return this.saveFromState({ ...state, models: nextModels });
    } catch (error) {
      if (shouldSeedEvidence && targetModel && targetProvider) {
        try {
          this.verificationEvidenceStore.markModelStale(
            targetProvider.id,
            targetModel.id,
            new Date().toISOString(),
          );
        } catch {
          // Preserve the original storage/concurrency error. A stale marker
          // is best effort when the evidence store itself is unavailable.
        }
      }
      throw error;
    }
  }

  updateProviderProbe(
    state: ApiSettingsState,
    providerId: string,
    status: ProviderCardState['probeStatus'],
    message: string,
  ) {
    this.runtimeConnectionState[providerId] =
      status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : 'idle';
    return this.saveFromState({
      ...state,
      providers: state.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              probeStatus: status,
              connectionState: status === 'pass' ? 'passed' : status === 'fail' ? 'failed' : 'idle',
              probeMessage: message,
            }
          : provider,
      ),
    });
  }

  setProviderModelIndexStatus(
    state: ApiSettingsState,
    providerId: string,
    status: ProviderCardState['modelIndexStatus'],
    message?: string,
  ) {
    this.runtimeModelIndexState[providerId] =
      status === 'loading'
        ? 'syncing'
        : status === 'ready'
          ? 'ready'
          : status === 'failed'
            ? 'failed'
            : (this.runtimeModelIndexState[providerId] ?? 'never');
    return this.saveFromState({
      ...state,
      providers: state.providers.map((provider) =>
        provider.id === providerId
          ? {
              ...provider,
              modelIndexStatus: status,
              modelIndexState:
                status === 'loading'
                  ? 'syncing'
                  : status === 'ready'
                    ? 'ready'
                    : status === 'failed'
                      ? provider.remoteModelCount > 0
                        ? 'stale'
                        : 'failed'
                      : (provider.modelIndexState ?? 'never'),
              probeStatus: status === 'failed' ? 'fail' : provider.probeStatus,
              probeMessage: message ?? provider.probeMessage,
            }
          : provider,
      ),
    });
  }

  listIndexedModels(
    state: ApiSettingsState,
    providerId: string,
    category?: ModelCategory,
    search = '',
  ) {
    const query = search.trim().toLowerCase();
    const index = state.modelIndexes.find((item) => item.providerId === providerId);
    const models = index?.models ?? [];
    return models.filter((model) => {
      const categoryMatch =
        !category || category === 'reasoning_multimodal' || model.inferredCategory === category;
      if (!categoryMatch) return false;
      if (!query) return true;
      return remoteModelOptionSearchText(model).includes(query);
    });
  }

  isIndexedModelAvailable(state: ApiSettingsState, providerId: string, remoteModelId: string) {
    const candidate = state.pendingModels.find(
      (candidate) =>
        candidate.providerId === providerId && candidate.remoteModelId === remoteModelId.trim(),
    );
    return candidate?.availableForBinding !== false;
  }

  private isModelIndexedInState(
    state: ApiSettingsState,
    model: Pick<ToolModelRecord, 'providerId' | 'remoteModelId'>,
  ) {
    const providerIndex = state.modelIndexes.find((index) => index.providerId === model.providerId);
    // Older installations and the explicit manual-model API can contain a
    // binding before the first model-list pull.  Keep those records usable for
    // backwards compatibility.  Once a provider has an index (including an
    // intentionally empty index), the index becomes authoritative and a
    // binding that is no longer present is never callable.
    if (!providerIndex) return true;
    return providerIndex.models.some((item) => item.remoteModelId === model.remoteModelId);
  }

  listAvailableIndexedModels(
    state: ApiSettingsState,
    providerId: string,
    category?: ModelCategory,
    search = '',
  ) {
    return this.listIndexedModels(state, providerId, category, search).filter((model) =>
      this.isIndexedModelAvailable(state, providerId, model.remoteModelId),
    );
  }

  listBindableIndexedModels(
    category: Extract<ModelCategory, 'audio'>,
    state = this.load(),
  ): BindableIndexedModelOption[] {
    if (category !== 'audio') return [];
    const providers = new Set(state.providers.map((provider) => provider.id));
    return state.modelIndexes.flatMap((index) =>
      index.models.flatMap((option) => {
        if (
          !providers.has(index.providerId) ||
          option.inferredCategory !== 'audio' ||
          !this.isIndexedModelAvailable(state, index.providerId, option.remoteModelId)
        )
          return [];
        const functionTags = option.inferredTags.filter(isAudioFunctionTag);
        const operationProfileIds = Array.from(
          new Set(
            functionTags.flatMap((functionTag) =>
              audioOperationProfilesForModel(functionTag, option.remoteModelId).filter(
                (operationProfileId) =>
                  this.adapterSupportRegistry.supports(
                    createAudioBindingRecord(option, functionTag, operationProfileId),
                  ),
              ),
            ),
          ),
        );
        return operationProfileIds.length ? [{ ...option, functionTags, operationProfileIds }] : [];
      }),
    );
  }

  bindIndexedModel(state: ApiSettingsState, input: BindIndexedModelInput, now = new Date()) {
    const provider = state.providers.find((item) => item.id === input.providerId);
    if (!provider) throw new Error('先选择有效 API 配置');
    if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
      throw new Error('换成真实中转站地址后再绑定模型');
    }
    if (!provider.enabled) throw new Error('中转站已停用，启用后再绑定模型');
    if (!this.hasUsableSecret(provider.id)) throw new Error('先保存 API Key 再绑定模型');

    const option = this.listBindableIndexedModels('audio', state).find(
      (item) => item.providerId === input.providerId && item.remoteModelId === input.remoteModelId,
    );
    if (!option || !option.functionTags.includes(input.functionTag)) {
      throw new Error('当前索引模型没有已注册的音频调用协议');
    }
    const operationProfileId =
      input.operationProfileId ??
      defaultAudioOperationProfileForModel(input.functionTag, option.remoteModelId);
    const allowedProfiles = audioOperationProfilesForModel(input.functionTag, option.remoteModelId);
    if (
      !operationProfileId ||
      !allowedProfiles.includes(operationProfileId) ||
      !option.operationProfileIds.includes(operationProfileId)
    ) {
      throw new Error('当前音频调用协议与索引模型不匹配');
    }

    const existing = state.models.find(
      (model) =>
        model.providerId === provider.id &&
        model.remoteModelId === option.remoteModelId &&
        model.category === 'audio' &&
        model.operationTag === input.functionTag &&
        model.operation.profileId === operationProfileId,
    );
    const model = createAudioBindingRecord(
      option,
      input.functionTag,
      operationProfileId,
      existing,
      now,
    );
    model.id = uniqueBindingId(model.id, model.remoteModelId, state.models);
    const next = this.saveFromState({
      ...state,
      pendingModels: state.pendingModels.map((candidate) =>
        candidate.providerId === provider.id && candidate.remoteModelId === option.remoteModelId
          ? { ...candidate, status: 'classified' }
          : candidate,
      ),
      models: upsertModel(state.models, model),
    });
    return this.activateModel(next, model.id, true);
  }

  exportSanitizedConfig(state = this.load()) {
    return createSanitizedExport(state);
  }

  previewSanitizedImport(value: unknown) {
    const current = this.load();
    return createImportPreview(normalizeLegacyImportEnvelope(value), current, {
      occupiedProviderIds: this.vaultProviderIdsForImport(),
    });
  }

  createSanitizedImportPlan(value: unknown): ApiSettingsMutationPlan {
    const current = this.load();
    return createMutationPlan(normalizeLegacyImportEnvelope(value), current, {
      occupiedProviderIds: this.vaultProviderIdsForImport(),
    });
  }

  importSanitizedConfig(value: unknown) {
    const envelope = normalizeLegacyImportEnvelope(value);
    const parsed = parseSanitizedImport(envelope);
    const current = this.load();
    const preview = createImportPreview(parsed, current, {
      occupiedProviderIds: this.vaultProviderIdsForImport(),
    });
    const providers = preview.providers.map((provider) => {
      return normalizeProvider({
        ...provider,
        enabled: false,
        modelListPath: modelListContractForId(provider.modelListContractId).path,
        modelsUrl: provider.modelsUrl,
        modelListAccountId: undefined,
        transportPolicy: provider.transportPolicy,
        modelListContractId: provider.modelListContractId,
        configRevision: 1,
      });
    });
    const providerById = new Map(providers.map((provider) => [provider.id, provider]));
    const models = preview.modelBindings.flatMap((binding) => {
      const provider = providerById.get(binding.providerId);
      if (!provider) return [];
      const functionTag =
        binding.operationTag ??
        binding.functionTags[0] ??
        defaultFunctionTagForModelCategory(binding.category);
      const operation = modelOperationForFunctionTag(functionTag, {
        providerProfileId: provider.profileId,
        remoteModelId: binding.remoteModelId,
        operationProfileId:
          binding.category === 'reasoning_multimodal'
            ? (binding.operationProfileId as never)
            : undefined,
        videoOperationProfileId:
          binding.category === 'video' ? (binding.operationProfileId as never) : undefined,
        audioOperationProfileId:
          binding.category === 'audio' ? (binding.operationProfileId as never) : undefined,
      });
      return [
        normalizeModel(
          {
            id: binding.id,
            providerId: provider.id,
            remoteModelId: binding.remoteModelId,
            displayName: binding.displayName,
            modelName: binding.displayName,
            category: binding.category,
            capabilities: [],
            functionTags: binding.functionTags,
            operationTag: functionTag,
            featureNote: '',
            description: '',
            enabled: false,
            activeForTools: false,
            requiresProtocolReview: false,
            operation,
            createdAt: new Date().toISOString(),
          },
          provider.profileId,
        )!,
      ];
    });
    const nextState: ApiSettingsState = {
      ...current,
      providers: [
        ...current.providers,
        ...providers.map((provider) => ({
          ...provider,
          enabled: false,
          isDefault: false,
          apiKeyStored: false,
          secretPresence: 'missing' as ProviderSecretPresence,
          connectionState: 'idle' as const,
          modelIndexState: 'never' as const,
          modelIndexStatus: 'idle' as const,
          probeStatus: 'idle' as const,
          probeMessage: '已导入配置，需填写 API Key 后再测试连接并拉取模型。',
        })),
      ],
      models: [...current.models, ...models],
      // A sanitized import never carries a default selection. Existing
      // providers may retain their own default through normalization, but an
      // imported provider is never allowed to become the default implicitly.
      defaultProviderId: null,
    };
    const committed = this.runAtomicMutation({
      expectedStateRevision: current.stateRevision ?? 0,
      state: nextState,
      vaultOperations: [],
    });
    if (!committed.ok) throw new Error(committed.message);
    providers.forEach((provider) => {
      this.verificationEvidenceStore.clearProvider(provider.id);
    });
    return committed.state;
  }

  getModelVerificationState(modelId: string, state = this.load()): ModelVerificationState {
    const model = state.models.find((item) => item.id === modelId);
    if (!model) return 'blocked';
    const provider = state.providers.find((item) => item.id === model.providerId);
    return this.verificationStateForModel(model, provider);
  }

  getModelOperationVerificationBlockReason(modelId: string, state = this.load()) {
    const model = state.models.find((item) => item.id === modelId);
    if (!model) return '找不到要验证的模型。';
    const provider = state.providers.find((item) => item.id === model.providerId);
    if (!provider) return '模型所属中转站不存在。';
    if (!provider.enabled) return '先启用模型所属中转站。';
    if (provider.manualReviewRequired) return 'Provider 合同需要人工复核，不能准备真实验证。';
    if (model.requiresProtocolReview) return '模型调用协议待确认，不能准备真实验证。';
    if (!this.hasUsableSecret(provider.id)) return '先保存中转站 API Key。';
    if (!this.adapterSupportRegistry.supports(model)) return '当前 operation 缺少正式 Adapter。';
    const verificationState = this.verificationStateForModel(model, provider);
    if (!['fixture_verified', 'live_safe_verified', 'live_verified'].includes(verificationState)) {
      return '当前 operation 尚未通过本地调用合同验证。';
    }
    return '';
  }

  prepareModelOperationVerificationRequest(
    state: ApiSettingsState,
    modelId: string,
    now = new Date(),
  ) {
    const blockReason = this.getModelOperationVerificationBlockReason(modelId, state);
    if (blockReason) throw new Error(blockReason);
    const model = state.models.find((item) => item.id === modelId)!;
    const provider = state.providers.find((item) => item.id === model.providerId)!;
    return createModelOperationVerificationRequest(provider, model, { now });
  }

  recordModelVerificationEvidence(
    state: ApiSettingsState,
    modelId: string,
    nextState: ModelVerificationState,
    now = new Date(),
  ): ModelVerificationEvidence {
    const model = state.models.find((item) => item.id === modelId);
    if (!model) throw new Error('找不到要记录验证证据的模型。');
    const provider = state.providers.find((item) => item.id === model.providerId);
    if (!provider) throw new Error('找不到要记录验证证据的中转站。');
    if (
      !this.adapterSupportRegistry.supports(model) &&
      !['documented', 'indexed', 'stale', 'blocked'].includes(nextState)
    ) {
      throw new Error('当前模型没有已注册 Adapter，不能提升验证状态。');
    }

    const evidence: ModelVerificationEvidence = {
      providerId: provider.id,
      providerFingerprint: providerVerificationFingerprint(provider),
      localModelId: model.id,
      remoteModelId: model.remoteModelId,
      operationProfileId: model.operation.profileId,
      state: nextState,
      checkedAt: now.toISOString(),
      conclusion: verificationConclusion(nextState),
    };
    this.verificationEvidenceStore.save(evidence);
    return evidence;
  }

  getCallableModelConfig(modelId: string, state = this.load()): CallableModelConfig | null {
    const model = state.models.find(
      (item) => item.id === modelId && item.enabled && item.activeForTools,
    );
    if (!model) return null;
    if (!this.isModelIndexedInState(state, model)) return null;
    const provider = state.providers.find((item) => item.id === model.providerId && item.enabled);
    if (!provider) return null;
    const secretResult = this.secretVault.readSecretResult(provider.id);
    if (!secretResult.ok || !secretResult.value) return null;
    const apiKey = secretResult.value;
    if (
      !canActivateModel(
        model,
        provider.enabled,
        true,
        this.adapterSupportRegistry.supports(model),
        this.verificationStateForModel(model, provider),
        provider.manualReviewRequired,
      )
    ) {
      return null;
    }
    return {
      endpoint: buildCallableEndpoint(provider.baseUrl, model.operation.path, provider.profileId),
      taskEndpoints: model.operation.task
        ? buildCallableTaskEndpoints(provider, model.operation.task)
        : undefined,
      apiKey,
      modelId: model.remoteModelId,
      providerId: provider.id,
      localModelId: model.id,
      lane: model.category,
      operation: model.operation,
    };
  }

  listCallableModels(
    category?: ModelCategory,
    functionTag?: ModelFunctionTag,
    state = this.load(),
  ) {
    const providersById = new Map(state.providers.map((provider) => [provider.id, provider]));
    return state.models.filter((model) => {
      const provider = providersById.get(model.providerId);
      return Boolean(
        model.enabled &&
        model.activeForTools &&
        provider &&
        this.isModelIndexedInState(state, model) &&
        canActivateModel(
          model,
          provider.enabled,
          this.hasUsableSecret(provider.id),
          this.adapterSupportRegistry.supports(model),
          this.verificationStateForModel(model, provider),
          provider.manualReviewRequired,
        ) &&
        (!category || model.category === category) &&
        (!functionTag || modelSupportsCallableFunctionTag(model, functionTag)),
      );
    });
  }

  getCallableModelAvailability(
    category: ModelCategory,
    functionTag: ModelFunctionTag,
    state = this.load(),
  ): CallableModelAvailability {
    const loadDiagnostic = this.loadDiagnostic();
    if (loadDiagnostic.status === 'failed') {
      return {
        available: false,
        code: 'settings-load-failed',
        reason: loadDiagnostic.reason,
      };
    }
    if (this.listCallableModels(category, functionTag, state).length) {
      return { available: true, code: 'available', reason: '已有可调用模型。' };
    }
    if (!state.providers.length) {
      return { available: false, code: 'provider-missing', reason: '尚未添加中转站。' };
    }
    const categoryModels = state.models.filter((model) => model.category === category);
    if (!categoryModels.length) {
      return { available: false, code: 'model-missing', reason: '尚未添加该类型模型。' };
    }
    const operationModels = categoryModels.filter((model) =>
      modelSupportsCallableFunctionTag(model, functionTag),
    );
    if (!operationModels.length) {
      return {
        available: false,
        code: 'operation-missing',
        reason: '已添加模型，但没有模型绑定当前操作。',
      };
    }
    const providerById = new Map(state.providers.map((provider) => [provider.id, provider]));
    let candidates = operationModels.filter(
      (model) =>
        providerById.has(model.providerId) && this.isModelIndexedInState(state, model),
    );
    if (!candidates.length) {
      return { available: false, code: 'provider-missing', reason: '模型所属中转站不存在。' };
    }
    candidates = candidates.filter((model) => providerById.get(model.providerId)?.enabled === true);
    if (!candidates.length) {
      return { available: false, code: 'provider-disabled', reason: '模型所属中转站已停用。' };
    }
    candidates = candidates.filter((model) => !model.requiresProtocolReview);
    if (!candidates.length) {
      return {
        available: false,
        code: 'operation-profile-review',
        reason: '模型调用协议待确认，当前不能用于生产。',
      };
    }
    candidates = candidates.filter((model) => {
      const provider = providerById.get(model.providerId);
      return Boolean(
        provider &&
          canActivateModel(
            model,
            true,
            true,
            true,
            'fixture_verified',
            provider.manualReviewRequired,
          ),
      );
    });
    if (!candidates.length) {
      return {
        available: false,
        code: 'operation-profile-invalid',
        reason: '模型 Profile 与当前操作不兼容。',
      };
    }
    candidates = candidates.filter((model) => this.adapterSupportRegistry.supports(model));
    if (!candidates.length) {
      return { available: false, code: 'adapter-missing', reason: '当前模型缺少正式 Adapter。' };
    }
    candidates = candidates.filter((model) => this.hasUsableSecret(model.providerId));
    if (!candidates.length) {
      return { available: false, code: 'api-key-missing', reason: '中转站尚未保存 API Key。' };
    }
    candidates = candidates.filter((model) => {
      const provider = providerById.get(model.providerId);
      return Boolean(
        provider &&
        ['fixture_verified', 'live_safe_verified', 'live_verified'].includes(
          this.verificationStateForModel(model, provider),
        ),
      );
    });
    if (!candidates.length) {
      return {
        available: false,
        code: 'verification-incomplete',
        reason: '模型合同尚未达到可调用状态。',
      };
    }
    candidates = candidates.filter((model) => model.enabled);
    if (!candidates.length) {
      return { available: false, code: 'model-disabled', reason: '匹配模型尚未启用。' };
    }
    candidates = candidates.filter((model) => model.activeForTools);
    if (!candidates.length) {
      return {
        available: false,
        code: 'model-inactive',
        reason: '匹配模型尚未允许在工具中使用。',
      };
    }
    return {
      available: false,
      code: 'operation-profile-invalid',
      reason: '模型状态与当前操作不兼容。',
    };
  }

  private failLoad(
    code: Extract<
      ApiSettingsLoadDiagnostic['code'],
      'storage-read-failed' | 'settings-parse-failed' | 'settings-migration-failed'
    >,
    reason: string,
  ) {
    this.runtimeSecretPresence = {};
    this.lastLoadDiagnostic = {
      status: 'failed',
      code,
      reason,
      occurredAt: new Date().toISOString(),
    };
    return createInitialApiSettingsState();
  }

  /**
   * Projects Vault state into the in-memory view.  The projection is never
   * serialized by `serializePersistedState`, so a boolean cannot accidentally
   * become a persisted credential surrogate.
   */
  private projectSecretPresence(state: ApiSettingsState): ApiSettingsState {
    this.lastVaultProjectionError = undefined;
    const presenceByProvider: Record<string, ProviderSecretPresence> = {};
    const providers = state.providers.map((provider) => {
      const result = this.secretVault.hasSecretResult(provider.id);
      const presence: ProviderSecretPresence = result.ok
        ? result.value
          ? 'stored'
          : 'missing'
        : 'error';
      if (!result.ok) this.lastVaultProjectionError = result.code;
      presenceByProvider[provider.id] = presence;
      return {
        ...provider,
        apiKeyStored: result.ok && result.value,
        secretPresence: presence as ProviderSecretPresence,
      };
    });
    this.runtimeSecretPresence = presenceByProvider;

    const indexByProvider = new Map(state.modelIndexes.map((index) => [index.providerId, index]));
    const pendingByProvider = new Map<string, number>();
    for (const candidate of state.pendingModels) {
      if (candidate.status !== 'pending') continue;
      pendingByProvider.set(
        candidate.providerId,
        (pendingByProvider.get(candidate.providerId) ?? 0) + 1,
      );
    }
    const projectedProviders = providers.map((provider) => {
      const index = indexByProvider.get(provider.id);
      // The persisted index DTO is authoritative for a ready/stale index;
      // ProviderCard runtime fields are intentionally stripped from v2.
      const indexState =
        this.runtimeModelIndexState[provider.id] ??
        index?.status ??
        provider.modelIndexState ??
        modelIndexStateFromLegacy(provider.modelIndexStatus, index);
      const indexCount = index?.models.length ?? provider.remoteModelCount ?? 0;
      return {
        ...provider,
        connectionState: this.runtimeConnectionState[provider.id] ?? provider.connectionState,
        remoteModelCount: indexCount,
        pendingModelCount: pendingByProvider.get(provider.id) ?? 0,
        modelIndexState: indexState,
        modelIndexStatus: legacyModelIndexStatus(indexState, provider.modelIndexStatus),
        configRevision: provider.configRevision ?? index?.configRevision ?? 0,
      };
    });
    const next: ApiSettingsState = {
      ...state,
      schemaVersion: API_SETTINGS_SCHEMA_VERSION,
      providers: projectedProviders,
      defaultProviderId: defaultProviderIdFromProviders(
        projectedProviders,
        state.defaultProviderId ?? projectedProviders.find((provider) => provider.isDefault)?.id,
      ),
      secretPresenceByProvider: presenceByProvider,
    };
    return {
      ...next,
      providers: next.providers.map((provider) => ({
        ...provider,
        isDefault: provider.id === next.defaultProviderId,
      })),
    };
  }

  /**
   * Rebuilds the in-memory projection after a committed mutation has updated
   * a runtime-only status map.  `save()` necessarily runs before some of
   * those maps can be changed (so a failed transaction cannot leak a new
   * projection); callers must refresh the returned state afterwards.
   */
  private projectCommittedState(state: ApiSettingsState): ApiSettingsState {
    return this.projectAutomaticModelActivation(
      this.projectSecretPresence(normalizeState(state)),
    );
  }

  private hasUsableSecret(providerId: string) {
    const result = this.secretVault.hasSecretResult(providerId);
    return result.ok && result.value;
  }

  /**
   * Model activation is derived from the callable contract instead of being
   * a second user-managed switch. This also migrates older valid bindings
   * that were saved before automatic activation was introduced.
   */
  private projectAutomaticModelActivation(state: ApiSettingsState): ApiSettingsState {
    const providersById = new Map(state.providers.map((provider) => [provider.id, provider]));
    let changed = false;
    const models = state.models.map((model) => {
      const provider = providersById.get(model.providerId);
      const active = Boolean(
        provider &&
          this.isModelIndexedInState(state, model) &&
          canActivateModel(
            model,
            provider.enabled,
            this.hasUsableSecret(provider.id),
            this.adapterSupportRegistry.supports(model),
            this.verificationStateForModel(model, provider),
            provider.manualReviewRequired,
          ),
      );
      if (model.enabled === active && model.activeForTools === active) return model;
      changed = true;
      return { ...model, enabled: active, activeForTools: active };
    });
    return changed ? { ...state, models } : state;
  }

  /**
   * Import IDs must also avoid orphaned Vault entries.  Otherwise an imported
   * record with the same ID as an old local Key would appear authenticated
   * even though the sanitized file contains no credential.  Inspection is
   * fail-closed: a damaged Vault blocks preview/commit instead of guessing.
   */
  private vaultProviderIdsForImport() {
    const providerIds = this.secretVault.listProviderIdsResult();
    if (!providerIds.ok) {
      throw new Error('API Key Vault 无法校验，暂不能预览或导入脱敏配置。');
    }
    return providerIds.value;
  }

  private readPersistedStateRevision() {
    try {
      const raw = this.storage.getItem(API_SETTINGS_STORAGE_KEY);
      if (!raw) return 0;
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) &&
        Number.isInteger(parsed.stateRevision) &&
        Number(parsed.stateRevision) >= 0
        ? Number(parsed.stateRevision)
        : 0;
    } catch {
      return 0;
    }
  }

  private safeStorageGet(key: string) {
    try {
      return this.storage.getItem(key);
    } catch {
      return null;
    }
  }

  private restoreStateSnapshot(snapshot: Record<string, string | null>) {
    try {
      for (const [key, value] of Object.entries(snapshot)) {
        if (value === null) this.storage.removeItem(key);
        else this.storage.setItem(key, value);
      }
      for (const [key, value] of Object.entries(snapshot)) {
        if (this.storage.getItem(key) !== value) {
          return {
            ok: false as const,
            message: 'API 配置回滚回读失败，请停止保存并重新加载页面。',
          };
        }
      }
      this.lastPersistedStorageValue = snapshot[API_SETTINGS_STORAGE_KEY] ?? null;
      return { ok: true as const };
    } catch {
      return { ok: false as const, message: 'API 配置回滚失败，请停止保存并重新加载页面。' };
    }
  }

  private emitSettingsChanged(stateRevision: number) {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(
      new CustomEvent('gct:api-settings-changed', {
        detail: { stateRevision },
      }),
    );
  }

  private seedActiveModelVerificationEvidence(state: ApiSettingsState) {
    const providersById = new Map(state.providers.map((provider) => [provider.id, provider]));
    for (const model of state.models) {
      if (!model.enabled || !model.activeForTools) continue;
      const provider = providersById.get(model.providerId);
      if (provider) this.seedModelVerificationEvidence(model, provider);
    }
  }

  private seedModelVerificationEvidence(model: ToolModelRecord, provider: ProviderCardState) {
    const support = this.adapterSupportRegistry.find(model);
    if (!support) return;
    const fingerprint = providerVerificationFingerprint(provider);
    const currentEvidence = this.verificationEvidenceStore.find(
      provider.id,
      fingerprint,
      model.id,
      model.operation.profileId,
    );
    // Keep already callable evidence, but allow a stale/blocked record for
    // the same fingerprint to be rebuilt after the free exact-model probe.
    // `updateProvider` can invalidate evidence without changing the
    // fingerprint (for example when only the Key changes).
    if (currentEvidence && isCallableVerificationState(currentEvidence.state)) return;

    const checkedAt = new Date().toISOString();
    const targetIndex = MODEL_VERIFICATION_PROGRESS.indexOf(support.verificationState);
    for (const verificationState of MODEL_VERIFICATION_PROGRESS.slice(0, targetIndex + 1)) {
      this.verificationEvidenceStore.save({
        providerId: provider.id,
        providerFingerprint: fingerprint,
        localModelId: model.id,
        remoteModelId: model.remoteModelId,
        operationProfileId: model.operation.profileId,
        state: verificationState,
        checkedAt,
        conclusion: verificationConclusion(verificationState),
      });
    }
  }

  private verificationStateForModel(
    model: ToolModelRecord,
    provider?: ProviderCardState,
  ): ModelVerificationState {
    const support = this.adapterSupportRegistry.find(model);
    if (!support || !provider) return 'blocked';
    const fingerprint = providerVerificationFingerprint(provider);
    const current = this.verificationEvidenceStore.find(
      provider.id,
      fingerprint,
      model.id,
      model.operation.profileId,
    );
    if (current) return current.state;
    // A changed Provider fingerprint intentionally has no current evidence.
    // If an older evidence record exists for the same exact binding, expose
    // `stale` instead of silently falling back to the adapter's optimistic
    // state.  This keeps the activation gate honest until the free model
    // connection test rebuilds evidence for the new fingerprint.
    const hasHistoricalEvidence = this.verificationEvidenceStore.list().some(
      (item) =>
        item.providerId === provider.id &&
        item.localModelId === model.id &&
        item.operationProfileId === model.operation.profileId,
    );
    if (hasHistoricalEvidence) return 'stale';
    // A provider edit invalidates old evidence.  The operation contract is
    // still locally known and non-live safe; a fresh free model-connection
    // test can rebuild the current-fingerprint evidence without requiring a
    // paid Provider call.
    return support.verificationState;
  }
}

const MODEL_VERIFICATION_PROGRESS: readonly ModelVerificationState[] = [
  'documented',
  'indexed',
  'fixture_verified',
];

export function remoteModelOptionSearchText(model: RemoteModelOption) {
  const tagText = model.inferredTags
    .flatMap((tag) => [tag, FUNCTION_TAG_LABELS[tag]])
    .filter(Boolean)
    .join(' ');
  const capabilityText = model.inferredCapabilities
    .flatMap((capability) => [capability, CAPABILITY_LABELS[capability]])
    .filter(Boolean)
    .join(' ');
  return [
    model.remoteModelId,
    model.displayName,
    model.inferredCategory,
    MODEL_CATEGORY_LABELS[model.inferredCategory],
    tagText,
    capabilityText,
  ]
    .join(' ')
    .toLowerCase();
}

export function normalizeBaseUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, '');
  return trimmed;
}

export { buildCallableEndpoint } from './providerEndpoint.ts';

function buildCallableTaskEndpoints(
  provider: ProviderCardState,
  task: ModelTaskOperationSet,
): NonNullable<CallableModelConfig['taskEndpoints']> {
  const endpoint = (operation: ModelTaskOperationEndpoint) =>
    buildCallableEndpoint(provider.baseUrl, operation.path, provider.profileId);
  return {
    query: endpoint(task.query),
    ...(task.result ? { result: endpoint(task.result) } : {}),
    ...(task.download ? { download: endpoint(task.download) } : {}),
    ...(task.cancel ? { cancel: endpoint(task.cancel) } : {}),
    ...(task.uploads?.length ? { uploads: task.uploads.map(endpoint) } : {}),
  };
}

function normalizeState(value: unknown): ApiSettingsState {
  if (!isRecord(value)) throw new Error('Invalid API settings root');
  if (value.providers !== undefined && !Array.isArray(value.providers)) {
    throw new Error('Invalid API settings providers');
  }
  const rawProviders = Array.isArray(value.providers) ? value.providers : [];
  const rawProviderIds = new Set<string>();
  for (const rawProvider of rawProviders) {
    if (!isRecord(rawProvider) || typeof rawProvider.id !== 'string' || !rawProvider.id.trim()) {
      throw new Error('Invalid API settings provider');
    }
    const providerId = rawProvider.id.trim();
    if (rawProviderIds.has(providerId)) throw new Error('Duplicate API settings provider id');
    rawProviderIds.add(providerId);
  }
  const legacyHeaderProviderIds = new Set(
    rawProviders
      .filter(isRecord)
      .filter((provider) => providerHasLegacyDmxModelListHeader(provider.modelListContract))
      .map((provider) => String(provider.id ?? ''))
      .filter(Boolean),
  );
  const providers = rawProviders.map(normalizeProvider);
  const providersById = new Map(providers.map((provider) => [provider.id, provider]));
  const normalizedState: ApiSettingsState = {
    schemaVersion: API_SETTINGS_SCHEMA_VERSION,
    providers,
    defaultProviderId: typeof value.defaultProviderId === 'string' ? value.defaultProviderId : null,
    pendingModels: Array.isArray(value.pendingModels)
      ? value.pendingModels
          .map((candidate) => normalizeRemoteModelCandidate(candidate))
          .filter(isRemoteModelCandidate)
      : [],
    modelIndexes: Array.isArray(value.modelIndexes)
      ? value.modelIndexes.map(normalizeModelIndex)
      : [],
    models: Array.isArray(value.models)
      ? value.models
          .map((model) => normalizeModel(model, providersById.get(model.providerId)?.profileId))
          .filter(isModelRecord)
      : [],
    stateRevision:
      Number.isInteger(value.stateRevision) && Number(value.stateRevision) >= 0
        ? Number(value.stateRevision)
        : 0,
    secretPresenceByProvider: {},
    modelConnectionStates: {},
  };
  const providerIds = new Set(providers.map((provider) => provider.id));
  if (normalizedState.modelIndexes.some((index) => !providerIds.has(index.providerId))) {
    throw new Error('Dangling API settings model index provider');
  }
  if (normalizedState.pendingModels.some((candidate) => !providerIds.has(candidate.providerId))) {
    throw new Error('Dangling API settings pending model provider');
  }
  if (normalizedState.models.some((model) => !providerIds.has(model.providerId))) {
    throw new Error('Dangling API settings model provider');
  }
  if (
    new Set(normalizedState.modelIndexes.map((index) => index.providerId)).size !==
    normalizedState.modelIndexes.length
  ) {
    throw new Error('Duplicate API settings model index');
  }
  if (
    new Set(normalizedState.models.map((model) => model.id)).size !== normalizedState.models.length
  ) {
    throw new Error('Duplicate API settings model id');
  }
  const next = invalidatePlaceholderProviderState(
    invalidateProviderConnectionState(
      normalizedState,
      legacyHeaderProviderIds,
      'DMXAPI 模型列表请求头已迁移，请重新拉取模型索引。',
    ),
  );
  const defaultProviderId = defaultProviderIdFromState(next);
  return {
    ...next,
    defaultProviderId,
    providers: next.providers.map((provider) => ({
      ...provider,
      isDefault: provider.id === defaultProviderId,
    })),
  };
}

function invalidateProviderConnectionState(
  state: ApiSettingsState,
  providerIds: Set<string>,
  message: string,
): ApiSettingsState {
  if (!providerIds.size) return state;
  return {
    ...state,
    providers: ensureProviderDefault(
      state.providers.map((provider) =>
        providerIds.has(provider.id)
          ? {
              ...provider,
              modelIndexStatus: 'idle',
              modelIndexState: 'stale',
              modelIndexUpdatedAt: undefined,
              remoteModelCount: 0,
              pendingModelCount: 0,
              probeStatus: 'idle',
              probeMessage: message,
            }
          : provider,
      ),
    ),
    pendingModels: state.pendingModels.filter(
      (candidate) => !providerIds.has(candidate.providerId),
    ),
    modelIndexes: state.modelIndexes.filter((index) => !providerIds.has(index.providerId)),
    models: state.models.map((model) =>
      providerIds.has(model.providerId)
        ? { ...model, enabled: false, activeForTools: false }
        : model,
    ),
  };
}

function invalidatePlaceholderProviderState(state: ApiSettingsState): ApiSettingsState {
  const placeholderProviderIds = new Set(
    state.providers
      .filter((provider) => isPlaceholderModelListBaseUrl(provider.baseUrl))
      .map((provider) => provider.id),
  );

  if (!placeholderProviderIds.size) return state;

  return {
    ...state,
    providers: ensureProviderDefault(
      state.providers.map((provider) =>
        placeholderProviderIds.has(provider.id)
          ? {
              ...provider,
              modelIndexStatus: 'failed',
              modelIndexState: 'failed',
              modelIndexUpdatedAt: undefined,
              remoteModelCount: 0,
              pendingModelCount: 0,
              probeStatus: 'fail',
              probeMessage: '当前是示例中转站地址，换成真实中转站地址后再拉取模型。',
            }
          : provider,
      ),
    ),
    pendingModels: state.pendingModels.filter(
      (candidate) => !placeholderProviderIds.has(candidate.providerId),
    ),
    modelIndexes: state.modelIndexes.filter(
      (index) => !placeholderProviderIds.has(index.providerId),
    ),
    models: state.models.filter((model) => !placeholderProviderIds.has(model.providerId)),
  };
}

function normalizeProvider(value: unknown): ProviderCardState {
  const provider = isRecord(value) ? value : {};
  const rawContract = isRecord(provider.modelListContract)
    ? (provider.modelListContract as unknown as ModelListContract)
    : undefined;
  const rawContractId = isModelListContractId(provider.modelListContractId)
    ? provider.modelListContractId
    : rawContract?.contractId;
  const inferredProfile = rawContract
    ? inferProviderProfileId(rawContract)
    : rawContractId
      ? profileIdForModelListContractId(rawContractId)
      : 'dmxapi';
  const profileId = isProviderProfileId(provider.profileId) ? provider.profileId : inferredProfile;
  const contractId = rawContractId ?? modelListContractIdForProviderProfile(profileId);
  const builtInContract = modelListContractForId(contractId);
  const contractProfileMismatch = contractId !== modelListContractIdForProviderProfile(profileId);
  const legacyContractUnsafe = Boolean(
    contractProfileMismatch ||
    (rawContract && !isSafeLegacyModelListContract(rawContract, builtInContract)),
  );
  const modelListAccountId = normalizeControlledText(
    provider.modelListAccountId ?? extractModelListAccountId(rawContract),
    512,
  );
  const modelListPath = normalizeControlledPath(provider.modelListPath ?? rawContract?.path);
  const requestedModelsUrl = normalizeControlledUrlValue(
    provider.modelsUrl ?? rawContract?.modelsUrl,
  );
  const modelsUrl =
    requestedModelsUrl && isSameOriginModelsUrl(String(provider.baseUrl ?? ''), requestedModelsUrl)
      ? requestedModelsUrl
      : undefined;
  const unsafeModelsUrl = Boolean(requestedModelsUrl && !modelsUrl);
  const contract = normalizeModelListContract(
    {
      ...builtInContract,
      path: modelListPath || builtInContract.path,
      modelsUrl,
      transportPolicy:
        provider.transportPolicy === 'allow-local-http' ||
        rawContract?.transportPolicy === 'allow-local-http'
          ? 'allow-local-http'
          : 'https-only',
      headers: applyModelListAccountId(builtInContract.headers, modelListAccountId),
    },
    profileId,
  );
  const configRevision =
    Number.isInteger(provider.configRevision) && Number(provider.configRevision) >= 0
      ? Number(provider.configRevision)
      : 0;
  return {
    id: String(provider.id ?? ''),
    profileId,
    name: String(provider.name ?? ''),
    baseUrl: String(provider.baseUrl ?? ''),
    enabled: provider.enabled !== false && !legacyContractUnsafe && !unsafeModelsUrl,
    isDefault: provider.isDefault === true,
    apiKeyStored: provider.apiKeyStored === true,
    secretPresence: 'unknown',
    connectionState: isProviderConnectionState(provider.connectionState)
      ? provider.connectionState
      : provider.probeStatus === 'pass'
        ? 'passed'
        : provider.probeStatus === 'fail'
          ? 'failed'
          : 'idle',
    modelIndexState: isProviderModelIndexState(provider.modelIndexState)
      ? provider.modelIndexState
      : modelIndexStateFromLegacy(
          provider.modelIndexStatus === 'loading' ||
            provider.modelIndexStatus === 'ready' ||
            provider.modelIndexStatus === 'failed'
            ? provider.modelIndexStatus
            : 'idle',
        ),
    configRevision,
    lastRequestError: isProviderRequestError(provider.lastRequestError)
      ? provider.lastRequestError
      : undefined,
    modelListAccountId,
    manualReviewRequired:
      legacyContractUnsafe || unsafeModelsUrl || provider.manualReviewRequired === true,
    modelListContract: contract,
    modelIndexStatus:
      provider.modelIndexStatus === 'loading' ||
      provider.modelIndexStatus === 'ready' ||
      provider.modelIndexStatus === 'failed'
        ? provider.modelIndexStatus
        : 'idle',
    modelIndexUpdatedAt:
      typeof provider.modelIndexUpdatedAt === 'string' ? provider.modelIndexUpdatedAt : undefined,
    remoteModelCount: Number(provider.remoteModelCount) || 0,
    pendingModelCount: Number(provider.pendingModelCount) || 0,
    probeStatus:
      provider.probeStatus === 'pass' || provider.probeStatus === 'fail'
        ? provider.probeStatus
        : 'idle',
    probeMessage:
      legacyContractUnsafe || unsafeModelsUrl
        ? '模型列表合同或地址未通过安全校验，已停用；请重新选择服务类型并检查地址后保存。'
        : typeof provider.probeMessage === 'string'
          ? provider.probeMessage
          : undefined,
  };
}

function normalizeModel(
  model: ToolModelRecord,
  providerProfileId?: ProviderProfileId,
): ToolModelRecord | null {
  if (!model || !model.id || !model.remoteModelId) return null;
  const persistedModelName =
    model.modelName || model.displayName || model.chineseName || model.remoteModelId;
  const classified = classifyRemoteModelName(model.remoteModelId);
  const inferredCapabilities =
    classified.category === model.category ? classified.capabilities : [];
  const functionTags = displayFunctionTagsForModel(
    model.remoteModelId,
    model.category,
    Array.isArray(model.functionTags) && model.functionTags.length
      ? model.functionTags
      : defaultFunctionTagsForModel(model.category),
  );
  const operationTag = normalizeOperationTag(model, functionTags);
  const modelName = normalizeGeneratedWan27ModelName(
    model.remoteModelId,
    operationTag,
    persistedModelName,
  );
  const persistedAudioProfile = isAudioOperationProfileId(model.operation?.profileId)
    ? model.operation.profileId
    : undefined;
  const allowedAudioProfiles =
    model.category === 'audio'
      ? audioOperationProfilesForModel(operationTag, model.remoteModelId)
      : [];
  const audioOperationProfileId =
    persistedAudioProfile && allowedAudioProfiles.includes(persistedAudioProfile)
      ? persistedAudioProfile
      : defaultAudioOperationProfileForModel(operationTag, model.remoteModelId);
  const fallbackOperation = modelOperationForFunctionTag(operationTag, {
    providerProfileId,
    remoteModelId: model.remoteModelId,
    audioOperationProfileId,
  });
  const persistedOperation = model.operation ?? fallbackOperation;
  const unregisteredImageContract =
    model.category === 'image' && requiresProtocolReviewForOperation(fallbackOperation);
  const staleImageContract =
    model.category === 'image' &&
    !unregisteredImageContract &&
    !requiresProtocolReviewForOperation(fallbackOperation) &&
    operationContractMismatch(persistedOperation, fallbackOperation);
  // An unresolved legacy placeholder can be replaced by the now registered
  // exact contract. A nonempty, different endpoint still needs review.
  const unresolvedLegacyImageContract =
    staleImageContract && requiresProtocolReviewForOperation(persistedOperation);
  const unsafeLegacyReasoningContract =
    model.category === 'reasoning_multimodal' &&
    (!model.operation || !isReasoningOperation(model.operation));
  const legacyAudioContract =
    model.category === 'audio' &&
    (!model.operation || model.operation.profileId === 'dmx.music.generate.v1');
  const unregisteredAudioContract = model.category === 'audio' && !audioOperationProfileId;
  const staleAudioContract =
    model.category === 'audio' &&
    !legacyAudioContract &&
    !unregisteredAudioContract &&
    audioOperationContractMismatch(persistedOperation, fallbackOperation);
  const operation =
    unsafeLegacyReasoningContract ||
    staleImageContract ||
    unregisteredImageContract ||
    legacyAudioContract ||
    staleAudioContract ||
    unregisteredAudioContract
      ? fallbackOperation
      : persistedOperation;
  // Image review is derived from the current exact contract. Keeping an old
  // boolean forever would disable models even after their adapter was added.
  const requiresProtocolReview =
    (model.requiresProtocolReview === true && model.category !== 'image') ||
    unsafeLegacyReasoningContract ||
    unregisteredImageContract ||
    (staleImageContract && !unresolvedLegacyImageContract) ||
    staleAudioContract ||
    unregisteredAudioContract ||
    requiresProtocolReviewForOperation(operation);
  const featureNote = '';
  return {
    id: model.id,
    providerId: model.providerId,
    remoteModelId: model.remoteModelId,
    displayName: modelName,
    modelName,
    featureNote,
    category: model.category,
    capabilities:
      model.category === 'image' || model.category === 'audio'
        ? inferredCapabilities
        : Array.from(
            new Set([
              ...(Array.isArray(model.capabilities) ? model.capabilities : []),
              ...inferredCapabilities,
            ]),
          ),
    functionTags,
    operationTag,
    description: featureNote,
    enabled: model.enabled === true && !requiresProtocolReview,
    activeForTools: model.activeForTools === true && !requiresProtocolReview,
    requiresProtocolReview,
    operation: {
      profileId: operation.profileId ?? fallbackOperation.profileId,
      executionMode: operation.executionMode ?? fallbackOperation.executionMode,
      method: 'POST',
      path: operation.path,
      authStrategy: operation.authStrategy ?? 'bearer',
      contentType: operation.contentType ?? 'application/json',
      requestBodyType: operation.requestBodyType ?? 'openai_images_json',
      responseType: operation.responseType ?? 'image_url_or_b64',
      requestDefaults: operation.requestDefaults,
      task: operation.task ? normalizeTaskOperationSet(operation.task) : undefined,
    },
    createdAt: model.createdAt || new Date().toISOString(),
  };
}

function normalizeTaskOperationSet(value: unknown): ModelTaskOperationSet | undefined {
  if (!isRecord(value)) return undefined;
  const query = normalizeTaskOperationEndpoint(value.query ?? value.poll);
  if (!query) return undefined;
  const result = normalizeTaskOperationEndpoint(value.result);
  const download = normalizeTaskOperationEndpoint(value.download);
  const cancel = normalizeTaskOperationEndpoint(value.cancel);
  const uploads = Array.isArray(value.uploads)
    ? value.uploads.map(normalizeTaskOperationEndpoint).filter(isTaskOperationEndpoint)
    : [];
  return {
    query,
    ...(result ? { result } : {}),
    ...(download ? { download } : {}),
    ...(cancel ? { cancel } : {}),
    ...(uploads.length ? { uploads } : {}),
  };
}

function normalizeTaskOperationEndpoint(value: unknown): ModelTaskOperationEndpoint | undefined {
  if (
    !isRecord(value) ||
    (value.method !== 'GET' && value.method !== 'POST') ||
    typeof value.path !== 'string' ||
    typeof value.authStrategy !== 'string' ||
    (value.contentType !== 'application/json' && value.contentType !== 'multipart/form-data') ||
    typeof value.requestBodyType !== 'string' ||
    typeof value.responseType !== 'string'
  ) {
    return undefined;
  }
  return {
    method: value.method,
    path: value.path,
    authStrategy: value.authStrategy as ModelTaskOperationEndpoint['authStrategy'],
    contentType: value.contentType,
    requestBodyType: value.requestBodyType as ModelTaskOperationEndpoint['requestBodyType'],
    responseType: value.responseType as ModelTaskOperationEndpoint['responseType'],
  };
}

function isTaskOperationEndpoint(
  value: ModelTaskOperationEndpoint | undefined,
): value is ModelTaskOperationEndpoint {
  return value !== undefined;
}

function isModelRecord(model: ToolModelRecord | null): model is ToolModelRecord {
  return model !== null;
}

function defaultFunctionTagsForModel(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image') return ['text_to_image'];
  if (category === 'video') return ['text_to_video'];
  if (category === 'audio') return ['music_generation'];
  return ['reasoning'];
}

function upsertModel(models: ToolModelRecord[], model: ToolModelRecord) {
  return models.some((item) => item.id === model.id)
    ? models.map((item) => (item.id === model.id ? model : item))
    : [...models, model];
}

function upsertModelIndex(indexes: ProviderModelIndex[], modelIndex: ProviderModelIndex) {
  return indexes.some((item) => item.providerId === modelIndex.providerId)
    ? indexes.map((item) => (item.providerId === modelIndex.providerId ? modelIndex : item))
    : [...indexes, modelIndex];
}

function ensureProviderDefault(providers: ProviderCardState[]) {
  if (!providers.length) return providers;
  if (providers.some((provider) => provider.isDefault)) return providers;
  return providers.map((provider, index) => ({
    ...provider,
    isDefault: index === 0,
  }));
}

function createProviderModelIndex(
  providerId: string,
  remoteModelIds: string[],
  now = new Date(),
  configRevision = 0,
): ProviderModelIndex {
  return {
    providerId,
    updatedAt: now.toISOString(),
    status: 'ready',
    configRevision,
    models: Array.from(new Set(remoteModelIds.map((value) => value.trim()).filter(Boolean))).map(
      (remoteModelId) => {
        const classified = classifyRemoteModelName(remoteModelId);
        return {
          id: remoteModelOptionId(providerId, remoteModelId),
          providerId,
          remoteModelId,
          displayName: recommendedRemoteDisplayName(remoteModelId),
          inferredCategory: classified.category,
          inferredTags: tagsForModelIdentity(remoteModelId, classified.category),
          inferredCapabilities: classified.capabilities,
        };
      },
    ),
  };
}

function normalizeModelIndex(modelIndex: ProviderModelIndex): ProviderModelIndex {
  return {
    providerId: modelIndex.providerId,
    updatedAt: modelIndex.updatedAt || new Date().toISOString(),
    status: modelIndex.status ?? 'ready',
    configRevision: Number.isInteger(modelIndex.configRevision) ? modelIndex.configRevision : 0,
    models: Array.isArray(modelIndex.models)
      ? modelIndex.models
          .map((option) => normalizeRemoteModelOption(option, modelIndex.providerId))
          .filter(isRemoteModelOption)
      : [],
  };
}

function normalizeRemoteModelOption(
  option: unknown,
  providerId: string,
): RemoteModelOption | null {
  if (!isRecord(option)) return null;
  if (
    typeof option.providerId === 'string' &&
    option.providerId.trim() &&
    option.providerId.trim() !== providerId
  ) {
    // Never let a malformed child option escape its enclosing Provider index.
    return null;
  }
  const remoteModelId = normalizeRemoteModelId(option.remoteModelId);
  if (!remoteModelId) return null;
  const classified = classifyRemoteModelName(remoteModelId);
  return {
    id: remoteModelOptionId(providerId, remoteModelId),
    providerId,
    remoteModelId,
    displayName:
      typeof option.displayName === 'string' && option.displayName.trim()
        ? option.displayName.trim()
        : recommendedRemoteDisplayName(remoteModelId),
    inferredCategory: classified.category,
    inferredTags: displayFunctionTagsForModel(
      remoteModelId,
      classified.category,
      Array.isArray(option.inferredTags) && option.inferredTags.length
        ? option.inferredTags.filter(isModelFunctionTag)
        : tagsForCategory(classified.category),
    ),
    inferredCapabilities: classified.capabilities,
  };
}

function normalizeRemoteModelCandidate(value: unknown): RemoteModelCandidate | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' ? value.id.trim() : '';
  const providerId = typeof value.providerId === 'string' ? value.providerId.trim() : '';
  const remoteModelId = normalizeRemoteModelId(value.remoteModelId);
  if (!id || !providerId || !remoteModelId) return null;
  const suggestedCategory = isModelCategory(value.suggestedCategory)
    ? value.suggestedCategory
    : classifyRemoteModelName(remoteModelId).category;
  const status = isRemoteModelCandidateStatus(value.status) ? value.status : 'pending';
  const now = new Date().toISOString();
  return {
    id,
    providerId,
    remoteModelId,
    displayName:
      typeof value.displayName === 'string' && value.displayName.trim()
        ? value.displayName.trim()
        : recommendedRemoteDisplayName(remoteModelId),
    status,
    ...(typeof value.availableForBinding === 'boolean'
      ? { availableForBinding: value.availableForBinding }
      : {}),
    suggestedCategory,
    suggestedCapabilities: Array.isArray(value.suggestedCapabilities)
      ? value.suggestedCapabilities.filter(isModelCapability)
      : classifyRemoteModelName(remoteModelId).capabilities,
    firstSeenAt: typeof value.firstSeenAt === 'string' ? value.firstSeenAt : now,
    lastSeenAt: typeof value.lastSeenAt === 'string' ? value.lastSeenAt : now,
  };
}

function isRemoteModelCandidate(candidate: RemoteModelCandidate | null): candidate is RemoteModelCandidate {
  return candidate !== null;
}

function isRemoteModelCandidateStatus(value: unknown): value is RemoteModelCandidate['status'] {
  return value === 'pending' || value === 'classified' || value === 'ignored' || value === 'conflict';
}

function isModelCategory(value: unknown): value is ModelCategory {
  return value === 'image' || value === 'video' || value === 'audio' || value === 'reasoning_multimodal';
}

function isModelCapability(value: unknown): value is ToolModelRecord['capabilities'][number] {
  return typeof value === 'string' && value.length > 0;
}

function normalizeRemoteModelId(value: unknown) {
  if (typeof value !== 'string') return '';
  const normalized = value.trim();
  if (!normalized || normalized.length > 512 || hasUnsafeRemoteModelIdCharacters(normalized)) {
    return '';
  }
  return normalized;
}

function hasUnsafeRemoteModelIdCharacters(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0xd800 && code <= 0xdfff) ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

function isRemoteModelOption(option: RemoteModelOption | null): option is RemoteModelOption {
  return option !== null;
}

function tagsForCategory(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image') return ['text_to_image'];
  if (category === 'video') return ['text_to_video'];
  if (category === 'audio') return ['music_generation'];
  return ['reasoning'];
}

function tagsForModelIdentity(remoteModelId: string, category: ModelCategory): ModelFunctionTag[] {
  return displayFunctionTagsForModel(remoteModelId, category, tagsForCategory(category));
}

function displayFunctionTagsForModel(
  remoteModelId: string,
  category: ModelCategory,
  currentTags: ModelFunctionTag[],
): ModelFunctionTag[] {
  const allowed = new Set(tagsAllowedForCategory(category));
  const profile = findModelCapabilityProfile(remoteModelId);
  if (profile?.category === category) {
    return profile.functionTags.filter((tag) => allowed.has(tag));
  }
  if (category === 'image' || category === 'audio') return [];
  return Array.from(
    new Set([...currentTags, ...inferFunctionTagsForRemoteModel(remoteModelId, category)]),
  ).filter((tag) => allowed.has(tag));
}

function tagsAllowedForCategory(category: ModelCategory): ModelFunctionTag[] {
  if (category === 'image')
    return ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'];
  if (category === 'video')
    return [
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'subject_control_video',
      'multi_shot_image_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
      'storyboard_grid_video',
      'multi_subject_reference_video',
    ];
  if (category === 'audio') return ['music_generation', 'lyric_generation'];
  return ['reasoning'];
}

function modelSupportsCallableFunctionTag(model: ToolModelRecord, functionTag: ModelFunctionTag) {
  return model.operationTag === functionTag;
}

function normalizeOperationTag(
  model: ToolModelRecord,
  functionTags: ModelFunctionTag[],
): ModelFunctionTag {
  if (
    isModelFunctionTag(model.operationTag) &&
    (model.category === 'image' ||
      model.category === 'audio' ||
      functionTags.includes(model.operationTag))
  ) {
    return model.operationTag;
  }
  const boundTag = boundFunctionTagFromModelId(model.id);
  if (boundTag && functionTags.includes(boundTag)) return boundTag;
  return functionTags[0] ?? defaultFunctionTagForModelCategory(model.category);
}

function defaultFunctionTagForModelCategory(category: ModelCategory): ModelFunctionTag {
  if (category === 'image') return 'text_to_image';
  if (category === 'video') return 'text_to_video';
  if (category === 'audio') return 'music_generation';
  return 'reasoning';
}

function modelNameFromInput(input: ManualModelInput) {
  return (
    input.modelName?.trim() ||
    input.chineseName?.trim() ||
    input.displayName.trim() ||
    input.remoteModelId.trim()
  );
}

function createAudioBindingRecord(
  option: RemoteModelOption,
  functionTag: Extract<ModelFunctionTag, 'music_generation' | 'lyric_generation'>,
  operationProfileId: AudioOperationProfileId,
  existing?: ToolModelRecord,
  now = new Date(),
): ToolModelRecord {
  const modelName =
    existing?.modelName || existing?.displayName || option.displayName || option.remoteModelId;
  return {
    id:
      existing?.id ??
      `model.audio.${functionTag}.${slug(operationProfileId)}.${option.providerId}.${identitySegment(option.remoteModelId)}`,
    providerId: option.providerId,
    remoteModelId: option.remoteModelId,
    displayName: modelName,
    modelName,
    featureNote: '',
    category: 'audio',
    capabilities: option.inferredCapabilities,
    functionTags: option.inferredTags.filter(isAudioFunctionTag),
    operationTag: functionTag,
    description: '',
    enabled: false,
    activeForTools: false,
    requiresProtocolReview: false,
    operation: audioOperationForProfile(operationProfileId),
    createdAt: existing?.createdAt || now.toISOString(),
  };
}

function isAudioFunctionTag(
  value: ModelFunctionTag,
): value is Extract<ModelFunctionTag, 'music_generation' | 'lyric_generation'> {
  return value === 'music_generation' || value === 'lyric_generation';
}

function isAudioOperationProfileId(value: unknown): value is AudioOperationProfileId {
  return [
    'dmx.music-2.0.generate.sync.v1',
    'dmx.music-2.0.generate.stream.v1',
    'dmx.music-2.5.generate.sync.v1',
    'dmx.music-2.5.generate.stream.v1',
    'dmx.music-2.6.generate.sync.v1',
    'dmx.lyrics.generate.v1',
  ].includes(String(value));
}

function validateManualModelInput(
  state: ApiSettingsState,
  input: ManualModelInput,
  provider: ProviderCardState | undefined,
  modelId: string,
  remoteModelId: string,
  modelName: string,
) {
  if (!provider) throw new Error('先选择有效 API 配置');
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
    throw new Error('换成真实中转站地址后再添加模型');
  }
  if (!provider.enabled) throw new Error('中转站已停用，启用后再添加模型');
  if (!remoteModelId) throw new Error('先填写模型 ID');
  if (!modelName) throw new Error('先填写模型名称');
  if (input.category === 'reasoning_multimodal') {
    if (!input.operationProfileId) throw new Error('先选择推理调用协议');
    if (!input.authStrategy) throw new Error('先选择推理鉴权方式');
    const protocolResolution = reasoningModelProtocolForRemoteModel(remoteModelId);
    if (
      protocolResolution.status === 'registered' &&
      !protocolResolution.allowedProfileIds.includes(input.operationProfileId)
    ) {
      throw new Error('当前推理调用协议与精确模型登记不匹配');
    }
    if (!reasoningAuthStrategiesForProfile(input.operationProfileId).includes(input.authStrategy)) {
      throw new Error('当前鉴权方式与推理协议不匹配');
    }
  }
  if (input.category === 'video') {
    const allowedProfiles = videoOperationProfilesForFunctionTag(input.functionTag, remoteModelId);
    if (!allowedProfiles.length) throw new Error('当前视频用途还没有已注册调用协议');
    if (!input.videoOperationProfileId) throw new Error('先选择视频调用协议');
    if (!allowedProfiles.includes(input.videoOperationProfileId)) {
      throw new Error('当前视频调用协议与用途不匹配');
    }
  }
  if (input.category === 'audio') {
    const allowedProfiles = audioOperationProfilesForModel(input.functionTag, remoteModelId);
    if (!allowedProfiles.length) throw new Error('当前音频用途还没有已注册调用协议');
    if (!input.audioOperationProfileId) throw new Error('先选择音频调用协议');
    if (!allowedProfiles.includes(input.audioOperationProfileId)) {
      throw new Error('当前音频调用协议与用途不匹配');
    }
  }
  if (state.models.some((model) => model.id === modelId)) {
    throw new Error(`${FUNCTION_TAG_LABELS[input.functionTag]}已添加`);
  }
}

function recommendedRemoteDisplayName(remoteModelId: string) {
  return findModelCapabilityProfile(remoteModelId)?.displayName || remoteModelId;
}

function normalizeGeneratedWan27ModelName(
  remoteModelId: string,
  operationTag: ModelFunctionTag,
  currentName: string,
) {
  const isLegacyI2vName =
    remoteModelId === 'wan2.7-i2v-2026-04-25' &&
    currentName.trim() === 'Wan 2.7 首帧生视频' &&
    operationTag !== 'image_to_video';
  const isLegacyR2vName =
    remoteModelId === 'wan2.7-r2v-2026-06-12' &&
    currentName.trim() === 'Wan 2.7 宫格故事板' &&
    operationTag === 'multi_subject_reference_video';
  if (!isLegacyI2vName && !isLegacyR2vName) {
    return currentName;
  }
  const [profileId] = videoOperationProfilesForFunctionTag(operationTag, remoteModelId);
  const profileLabel = profileId ? VIDEO_OPERATION_PROFILE_LABELS[profileId] : undefined;
  return profileLabel?.replace(/^DMXAPI\s+/, '') || currentName;
}

function boundFunctionTagFromModelId(modelId: string): ModelFunctionTag | null {
  const [, , functionTag] = modelId.split('.');
  return isModelFunctionTag(functionTag) ? functionTag : null;
}

function isModelFunctionTag(value: string | undefined): value is ModelFunctionTag {
  return Boolean(
    value &&
    [
      'text_to_image',
      'image_edit',
      'image_fusion',
      'image_variation',
      'text_to_video',
      'image_to_video',
      'first_last_frame_video',
      'subject_control_video',
      'multi_shot_image_video',
      'reference_to_video',
      'video_edit',
      'video_extend',
      'storyboard_grid_video',
      'multi_subject_reference_video',
      'music_generation',
      'lyric_generation',
      'reasoning',
    ].includes(value),
  );
}

function normalizeModelListContract(
  contract?: ModelListContract,
  profileId?: ProviderProfileId,
): ModelListContract {
  const source = contract ?? modelListContractForProviderProfile(profileId ?? 'dmxapi');
  const contractId = isModelListContractId(source.contractId)
    ? source.contractId
    : modelListContractIdForProviderProfile(profileId ?? inferProviderProfileId(source));
  const fallback = modelListContractForId(contractId);
  const accountId = extractModelListAccountId(source);
  return {
    contractId,
    method: fallback.method,
    path: normalizeControlledPath(source.path) || fallback.path,
    modelsUrl: normalizeControlledUrlValue(source.modelsUrl),
    authStrategy: fallback.authStrategy,
    headers: applyModelListAccountId(fallback.headers, accountId),
    responseShape: fallback.responseShape,
    transportPolicy:
      source.transportPolicy === 'allow-local-http' ? 'allow-local-http' : 'https-only',
  };
}

function extractModelListAccountId(contract?: ModelListContract): string | undefined {
  if (!contract || !Array.isArray(contract.headers)) return undefined;
  const header = contract.headers.find((item) => isDmxModelListUserHeader(String(item.name ?? '')));
  return normalizeControlledText(header?.value, 512);
}

function applyModelListAccountId(headers: ModelListContract['headers'], accountId?: string) {
  return headers.map((header) =>
    isDmxModelListUserHeader(header.name) ? { ...header, value: accountId ?? '' } : { ...header },
  );
}

function normalizeControlledText(value: unknown, maxLength: number) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || /[\r\n]/.test(normalized)) return undefined;
  return normalized;
}

function normalizeControlledPath(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (
    !normalized ||
    !normalized.startsWith('/') ||
    normalized.includes('?') ||
    normalized.includes('#')
  ) {
    return undefined;
  }
  return normalized;
}

function normalizeControlledUrlValue(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized || /[\r\n]/.test(normalized)) return undefined;
  if (normalized.startsWith('/')) {
    return normalized.includes('?') || normalized.includes('#') ? undefined : normalized;
  }
  try {
    const url = new URL(normalized);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return undefined;
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    return undefined;
  }
}

function isSameOriginModelsUrl(baseUrl: string, modelsUrl: string) {
  if (modelsUrl.startsWith('/')) return true;
  try {
    return new URL(baseUrl).origin === new URL(modelsUrl).origin;
  } catch {
    return false;
  }
}

function isSafeLegacyModelListContract(raw: ModelListContract, fallback: ModelListContract) {
  if (
    raw.method !== fallback.method ||
    raw.authStrategy !== fallback.authStrategy ||
    raw.responseShape !== fallback.responseShape ||
    !normalizeControlledPath(raw.path)
  ) {
    return false;
  }
  const rawHeaders = normalizeModelListHeaderTemplates(raw.headers);
  const expected = fallback.headers.map(
    (item) => `${normalizeModelListHeaderName(item.name).toLowerCase()}|${item.valueSource}`,
  );
  const actual = rawHeaders.map(
    (item) => `${normalizeModelListHeaderName(item.name).toLowerCase()}|${item.valueSource}`,
  );
  return (
    expected.length === actual.length && expected.every((item, index) => item === actual[index])
  );
}

function normalizeModelListHeaderTemplates(headers: ModelListContract['headers']) {
  if (!Array.isArray(headers)) return [];
  return headers
    .map((header) => ({
      name: normalizeModelListHeaderName(String(header.name || '').trim()),
      valueSource: header.valueSource || 'static',
      value: header.value ?? '',
    }))
    .filter((header) => header.name);
}

function providerConnectionFingerprint(
  provider: Pick<ProviderCardState, 'baseUrl' | 'profileId' | 'modelListContract'> &
    Partial<Pick<ProviderCardState, 'modelListAccountId'>>,
) {
  const contract = normalizeModelListContract(provider.modelListContract, provider.profileId);
  return JSON.stringify({
    baseUrl: normalizeBaseUrl(provider.baseUrl),
    profileId: provider.profileId,
    modelListAccountId: provider.modelListAccountId ?? extractModelListAccountId(contract) ?? '',
    modelListContract: {
      method: contract.method,
      path: contract.path,
      modelsUrl: contract.modelsUrl ?? '',
      authStrategy: contract.authStrategy,
      responseShape: contract.responseShape,
      headers: contract.headers.map((header) => ({
        name: header.name.trim().toLowerCase(),
        valueSource: header.valueSource,
        value:
          header.valueSource === 'api-key' || header.valueSource === 'bearer-api-key'
            ? ''
            : (header.value ?? ''),
      })),
    },
  });
}

function inferProviderProfileId(contract?: ModelListContract): ProviderProfileId {
  if (!contract) return 'dmxapi';
  if (contract.headers.some((header) => isDmxModelListUserHeader(header.name))) {
    return 'dmxapi';
  }
  if (contract.headers.some((header) => header.name.toLowerCase() === 'x-goog-api-key')) {
    return 'gemini';
  }
  if (contract.authStrategy === 'bearer') return 'openai-compatible';
  return 'custom';
}

function serializePersistedState(state: ApiSettingsState): ApiSettingsPersistedStateV2 {
  const providers = state.providers.map((provider) => {
    const contract = normalizeModelListContract(provider.modelListContract, provider.profileId);
    const contractId =
      contract.contractId ?? modelListContractIdForProviderProfile(provider.profileId);
    return {
      id: provider.id,
      profileId: provider.profileId,
      name: provider.name,
      baseUrl: provider.baseUrl,
      enabled: provider.enabled,
      transportPolicy: contract.transportPolicy ?? 'https-only',
      modelListContractId: contractId,
      modelListPath: contract.path,
      ...(contract.modelsUrl ? { modelsUrl: contract.modelsUrl } : {}),
      ...(provider.modelListAccountId
        ? { modelListAccountId: provider.modelListAccountId }
        : extractModelListAccountId(contract)
          ? { modelListAccountId: extractModelListAccountId(contract) }
          : {}),
      ...(provider.manualReviewRequired ? { manualReviewRequired: true } : {}),
      ...(provider.connectionState && provider.connectionState !== 'running'
        ? { connectionState: provider.connectionState }
        : {}),
      ...(provider.lastRequestError
        ? { lastRequestError: sanitizePersistedRequestError(provider.lastRequestError) }
        : {}),
      configRevision:
        Number.isInteger(provider.configRevision) && (provider.configRevision ?? 0) >= 0
          ? provider.configRevision!
          : 0,
    };
  });

  const indexes = state.modelIndexes.map((index) => ({
    providerId: index.providerId,
    updatedAt: index.updatedAt,
    status: index.status,
    configRevision: index.configRevision,
    models: index.models.map((model) => ({
      id: model.id,
      providerId: model.providerId,
      remoteModelId: model.remoteModelId,
      displayName: model.displayName,
      inferredCategory: model.inferredCategory,
      inferredTags: [...model.inferredTags],
      inferredCapabilities: [...model.inferredCapabilities],
    })),
  }));

  return {
    schemaVersion: API_SETTINGS_SCHEMA_VERSION,
    providers,
    defaultProviderId: defaultProviderIdFromProviders(providers, state.defaultProviderId),
    pendingModels: state.pendingModels.map((candidate) => ({ ...candidate })),
    modelIndexes: indexes,
    models: state.models.map((model) => clonePersistedModel(model)),
    stateRevision:
      Number.isInteger(state.stateRevision) && (state.stateRevision ?? 0) >= 0
        ? state.stateRevision!
        : 0,
  };
}

function sanitizePersistedRequestError(error: NonNullable<ProviderCardState['lastRequestError']>) {
  return {
    code: error.code,
    message: error.message.slice(0, 240),
    providerId: error.providerId,
    configRevision: error.configRevision,
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.origin ? { origin: error.origin } : {}),
    ...(error.path ? { path: error.path } : {}),
    occurredAt: error.occurredAt,
  };
}

function clonePersistedModel(model: ToolModelRecord): ToolModelRecord {
  return {
    ...model,
    capabilities: [...model.capabilities],
    functionTags: [...model.functionTags],
    operation: {
      ...model.operation,
      requestDefaults: model.operation.requestDefaults
        ? { ...model.operation.requestDefaults }
        : undefined,
      task: model.operation.task
        ? {
            ...model.operation.task,
            query: { ...model.operation.task.query },
            result: model.operation.task.result ? { ...model.operation.task.result } : undefined,
            download: model.operation.task.download
              ? { ...model.operation.task.download }
              : undefined,
            cancel: model.operation.task.cancel ? { ...model.operation.task.cancel } : undefined,
            uploads: model.operation.task.uploads
              ? model.operation.task.uploads.map((operation) => ({ ...operation }))
              : undefined,
          }
        : undefined,
    },
  };
}

function defaultProviderIdFromState(
  state: Pick<ApiSettingsState, 'providers' | 'defaultProviderId'>,
) {
  return defaultProviderIdFromProviders(
    state.providers,
    state.defaultProviderId ?? state.providers.find((provider) => provider.isDefault)?.id,
  );
}

function defaultProviderIdFromProviders(
  providers: Array<Pick<ProviderCardState, 'id' | 'enabled'> & { isDefault?: boolean }>,
  preferredId?: string | null,
) {
  const preferred = preferredId
    ? providers.find((provider) => provider.id === preferredId)
    : undefined;
  if (preferred?.enabled) return preferred.id;
  const marked = providers.find((provider) => provider.isDefault && provider.enabled);
  if (marked) return marked.id;
  return providers.find((provider) => provider.enabled)?.id ?? null;
}

function modelIndexStateFromLegacy(
  status: ProviderCardState['modelIndexStatus'],
  index?: ProviderModelIndex,
): ProviderCardState['modelIndexState'] {
  if (index?.status) return index.status;
  if (status === 'loading') return 'syncing';
  if (status === 'ready') return 'ready';
  if (status === 'failed') return index?.models.length ? 'stale' : 'failed';
  return index?.models.length ? 'ready' : 'never';
}

function legacyModelIndexStatus(
  state: ProviderCardState['modelIndexState'],
  fallback: ProviderCardState['modelIndexStatus'],
): ProviderCardState['modelIndexStatus'] {
  if (state === 'syncing') return 'loading';
  if (state === 'ready') return 'ready';
  if (state === 'failed' || state === 'cancelled' || state === 'stale') return 'failed';
  return fallback === 'ready' ? 'ready' : 'idle';
}

function isReasoningOperation(operation: ModelOperationEndpoint) {
  return (
    [
      'openai_chat_completions_json',
      'openai_responses_reasoning_json',
      'gemini_reasoning_json',
      'anthropic_messages_json',
    ].includes(operation.requestBodyType) &&
    [
      'openai_chat_message',
      'openai_response_output_text',
      'gemini_text_parts',
      'anthropic_content_blocks',
    ].includes(operation.responseType)
  );
}

function providerHasLegacyDmxModelListHeader(contract: unknown) {
  if (!isRecord(contract) || !Array.isArray(contract.headers)) return false;
  return contract.headers.some(
    (header) =>
      isRecord(header) &&
      String(header.name ?? '')
        .trim()
        .toLowerCase() === 'rix-api-user',
  );
}

function normalizeModelListHeaderName(name: string) {
  return name.trim().toLowerCase() === 'rix-api-user' ? 'Dmx-Api-User' : name;
}

function isDmxModelListUserHeader(name: string) {
  const normalized = name.trim().toLowerCase();
  return normalized === 'dmx-api-user' || normalized === 'rix-api-user';
}

function operationContractMismatch(
  operation: ModelOperationEndpoint,
  fallbackOperation: ModelOperationEndpoint,
) {
  const operationProfileId = operation.profileId ?? fallbackOperation.profileId;
  return (
    operationProfileId !== fallbackOperation.profileId ||
    operation.path !== fallbackOperation.path ||
    operation.authStrategy !== fallbackOperation.authStrategy ||
    operation.requestBodyType !== fallbackOperation.requestBodyType ||
    operation.responseType !== fallbackOperation.responseType ||
    operation.contentType !== fallbackOperation.contentType
  );
}

function audioOperationContractMismatch(
  operation: ModelOperationEndpoint,
  fallbackOperation: ModelOperationEndpoint,
) {
  return (
    operationContractMismatch(operation, fallbackOperation) ||
    operation.executionMode !== fallbackOperation.executionMode ||
    operation.method !== fallbackOperation.method ||
    operation.authStrategy !== fallbackOperation.authStrategy
  );
}

function createProviderId(
  name: string,
  providers: ProviderCardState[],
  reservedProviderIds: Iterable<string> = [],
) {
  const base = slug(name) || 'provider';
  const reserved = new Set(reservedProviderIds);
  let next = base;
  let index = 2;
  while (providers.some((provider) => provider.id === next) || reserved.has(next)) {
    next = `${base}-${index++}`;
  }
  return next;
}

function boundedProviderName(value: string) {
  const normalized = value.trim() || 'DMXAPI 中转站';
  if (normalized.length > 120 || /[\r\n]/.test(normalized)) {
    throw new Error('Provider 名称不能超过 120 个字符，且不能包含换行。');
  }
  return normalized;
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function identitySegment(value: string) {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') ||
    encodeURIComponent(value.trim()).replace(/%/g, '_') ||
    'model'
  );
}

function uniqueBindingId(baseId: string, remoteModelId: string, models: ToolModelRecord[]) {
  const conflict = models.find(
    (model) => model.id === baseId && model.remoteModelId !== remoteModelId,
  );
  if (!conflict) return baseId;
  let next = `${baseId}.${identityHash(remoteModelId)}`;
  let suffix = 2;
  while (models.some((model) => model.id === next && model.remoteModelId !== remoteModelId)) {
    next = `${baseId}.${identityHash(remoteModelId)}-${suffix++}`;
  }
  return next;
}

function identityHash(value: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function remoteModelOptionId(providerId: string, remoteModelId: string) {
  return `remote.${providerId}.${encodeURIComponent(remoteModelId.trim())}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLegacyImportEnvelope(value: unknown): SanitizedApiSettingsExport {
  if (
    !isRecord(value) ||
    value.schema !== 'gifcreate.api-settings.sanitized' ||
    value.version !== 2
  ) {
    throw new Error('只接受 Schema v2 脱敏 API 配置文件。');
  }
  return value as unknown as SanitizedApiSettingsExport;
}

function isModelListContractId(value: unknown): value is ModelListContractId {
  return (
    value === 'dmx-model-list-v1' ||
    value === 'openai-model-list-v1' ||
    value === 'gemini-model-list-v1' ||
    value === 'custom-model-list-v1'
  );
}

function profileIdForModelListContractId(value: ModelListContractId): ProviderProfileId {
  if (value === 'dmx-model-list-v1') return 'dmxapi';
  if (value === 'openai-model-list-v1') return 'openai-compatible';
  if (value === 'gemini-model-list-v1') return 'gemini';
  return 'custom';
}

function isProviderProfileId(value: unknown): value is ProviderProfileId {
  return (
    value === 'dmxapi' || value === 'openai-compatible' || value === 'gemini' || value === 'custom'
  );
}

function isProviderRequestError(
  value: unknown,
): value is NonNullable<ProviderCardState['lastRequestError']> {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    typeof value.message === 'string' &&
    typeof value.providerId === 'string' &&
    Number.isInteger(value.configRevision) &&
    typeof value.occurredAt === 'string'
  );
}

function diagnosticCodeForVaultError(
  code: SecretVaultErrorCode,
): Exclude<ApiSettingsRecoveryFailureCode, 'confirmation_required'> {
  if (code === 'storage_denied') return 'storage_denied';
  if (code === 'migration_failed') return 'migration_failed';
  if (code === 'rollback_failed') return 'rollback_failed';
  return 'corrupted';
}

function recoveryCodeForDiagnostic(
  code: ApiSettingsLoadDiagnosticCode,
): Exclude<ApiSettingsRecoveryFailureCode, 'confirmation_required'> {
  if (code === 'storage-read-failed' || code === 'storage_denied') return 'storage_denied';
  if (code === 'settings-migration-failed' || code === 'migration_failed')
    return 'migration_failed';
  if (code === 'rollback_failed') return 'rollback_failed';
  return 'corrupted';
}

function isProviderConnectionState(
  value: unknown,
): value is NonNullable<ProviderCardState['connectionState']> {
  return (
    value === 'idle' ||
    value === 'running' ||
    value === 'passed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'stale'
  );
}

function isProviderModelIndexState(
  value: unknown,
): value is NonNullable<ProviderCardState['modelIndexState']> {
  return (
    value === 'never' ||
    value === 'syncing' ||
    value === 'ready' ||
    value === 'stale' ||
    value === 'failed' ||
    value === 'cancelled'
  );
}
