import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Minus,
  Plus,
  RefreshCw,
  Settings2,
  Upload,
  Wifi,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { fetchProviderModelListWithHostFallback } from './providerModelListHostFallback';
import { ensureWorkspaceNodeSession, hasWorkspaceNodeSession } from '../sessionBootstrap';
import {
  ApiSettingsStore,
  API_SECRET_INSTALL_STORAGE_KEY,
  API_SECRET_STORAGE_KEY,
  API_SECRET_V3_STORAGE_KEY,
  API_SETTINGS_STORAGE_KEY,
  FUNCTION_TAG_LABELS,
  MODEL_CATEGORY_LABELS,
  defaultAudioOperationProfileForModel,
  defaultReasoningAuthStrategy,
  defaultVideoOperationProfileForFunctionTag,
  providerVerificationFingerprint,
  reasoningModelProtocolForRemoteModel,
  type ApiSettingsState,
  type ModelCategory,
  type ModelFunctionTag,
  type ModelInvocationAuthStrategy,
  type ProviderCardState,
  type ReasoningOperationProfileId,
  type SanitizedImportPreview,
  type ToolModelRecord,
} from '../../domain/api-settings';
import { ProviderCard } from './ProviderCard';
import { ApiImportPreviewDialog, ApiToastRegion, ProviderDialog } from './ProviderDialogs';
import {
  ProviderAvailableModelsDialog,
  ProviderModelIndexDialog,
  laneIcon,
} from './ProviderModelDialogs';
import { CapabilityModelManagerDialog, ModelDetailDialog } from './ModelManagerDialogs';
import {
  CATEGORY_ORDER,
  CATEGORY_TONE,
  EMPTY_DRAFT_BY_CATEGORY,
  FUNCTION_TAG_CAPABILITIES,
  FUNCTION_TAG_CATEGORY,
  addModelBlockReason,
  chooseFunctionTagForBinding,
  clearSessionCredential,
  createEmptyAddModelDraft,
  createModelListContract,
  createProviderDraft,
  defaultFunctionTagForCategory,
  defaultProviderId,
  downloadBlob,
  isRemoteModelInIndex,
  isSameProviderOperation,
  isSupportedModelCategory,
  loadDiagnosticReason,
  modelConnectionBlockReason,
  modelDisplayName,
  modelGroupConnectionIdentity,
  parseRemoteSelectionValue,
  providerIndexFailureToast,
  providerName,
  providerPullBlockReason,
  readImportFileText,
  recommendedModelName,
  safeUiErrorMessage,
  sanitizeProbeMessage,
  saveSessionCredential,
  sumIndexedModels,
  uniqueFunctionTags,
  visibleModelState,
  type AddModelDraft,
  type ApiSettingsWorkbenchProps,
  type ApiToast,
  type ApiToastTone,
  type ModelConnectionUiState,
  type ModelGroupConnectionUiState,
  type ProviderConnectionUiState,
  type ProviderDialogDraft,
  type RemoteModelProviderGroup,
} from './workbenchHelpers';

export function ApiSettingsWorkbench({
  initialCategory,
  onSettingsChanged,
}: ApiSettingsWorkbenchProps) {
  const store = useMemo(() => new ApiSettingsStore(), []);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const initialLoad = useMemo(() => store.loadWithDiagnostic(), [store]);
  const [state, setState] = useState<ApiSettingsState>(() => initialLoad.state);
  const [loadDiagnostic, setLoadDiagnostic] = useState(() => initialLoad.diagnostic);
  const [providerDialogMode, setProviderDialogMode] = useState<'create' | 'edit' | ''>('');
  const [editingProviderId, setEditingProviderId] = useState('');
  const [providerDraft, setProviderDraft] = useState<ProviderDialogDraft>(createProviderDraft());
  const [providerDialogError, setProviderDialogError] = useState('');
  const [selectedProviderId, setSelectedProviderId] = useState(() => defaultProviderId(state));
  // Requests are allowed to run for different Providers at the same time.
  // Keep a per-Provider busy map so one request finishing cannot clear the
  // loading state of another Provider (a single shared ID caused that race).
  const [pullingProviderIds, setPullingProviderIds] = useState<Record<string, true>>({});
  const [testingProviderIds, setTestingProviderIds] = useState<Record<string, true>>({});
  const [providerConnectionTests, setProviderConnectionTests] = useState<
    Record<string, ProviderConnectionUiState>
  >({});
  const [managingProviderId, setManagingProviderId] = useState('');
  const [managingAvailableProviderId, setManagingAvailableProviderId] = useState('');
  const [managingProviderScopeId, setManagingProviderScopeId] = useState('');
  const [managingCategory, setManagingCategory] = useState<ModelCategory | ''>(
    initialCategory ?? '',
  );
  const [managerInitialView, setManagerInitialView] = useState<'added' | 'add'>('added');
  const [detailModelId, setDetailModelId] = useState('');
  const [confirmingDeleteProviderId, setConfirmingDeleteProviderId] = useState('');
  const [addDrafts, setAddDrafts] = useState<Record<ModelCategory, AddModelDraft>>({
    ...EMPTY_DRAFT_BY_CATEGORY,
  });
  const [showAllModelsByCategory, setShowAllModelsByCategory] = useState<
    Record<ModelCategory, boolean>
  >({
    image: true,
    video: false,
    audio: false,
    reasoning_multimodal: false,
  });
  const [collapsedCategories, setCollapsedCategories] = useState<Record<ModelCategory, boolean>>({
    image: false,
    video: false,
    audio: false,
    reasoning_multimodal: false,
  });
  const [toast, setToast] = useState<ApiToast | null>(null);
  const toastIdRef = useRef(0);
  const [pendingImport, setPendingImport] = useState<{
    value: unknown;
    preview: SanitizedImportPreview;
  } | null>(null);
  const [modelConnectionTests, setModelConnectionTests] = useState<
    Record<string, ModelConnectionUiState>
  >({});
  const [modelGroupConnectionTests, setModelGroupConnectionTests] = useState<
    Partial<Record<ModelCategory, ModelGroupConnectionUiState>>
  >({});
  const notify = (message: string, tone: ApiToastTone = 'info', providerId?: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message, tone, providerId });
  };

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current));
    }, 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      const secretKeyChanged = [
        API_SECRET_INSTALL_STORAGE_KEY,
        API_SECRET_V3_STORAGE_KEY,
        API_SECRET_STORAGE_KEY,
      ].includes(event.key ?? '');
      if (event.key !== API_SETTINGS_STORAGE_KEY && !secretKeyChanged) return;
      if (secretKeyChanged) {
        // The secret itself is never read into React state. Only refresh the
        // redacted presence projection so another tab's Key edit cannot leave
        // stale "已保存/缺少 Key" controls or test gates on this page.
        const loaded = store.loadWithDiagnostic();
        setState(loaded.state);
        setLoadDiagnostic(loaded.diagnostic);
        setProviderConnectionTests({});
        setModelConnectionTests({});
        return;
      }
      setLoadDiagnostic({
        status: 'warning',
        code: 'concurrent_modification',
        reason: '其它标签页已修改 API 配置，请重新加载后再保存。',
        occurredAt: new Date().toISOString(),
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [store]);

  const defaultProvider = state.providers.find((provider) => provider.isDefault);
  const selectedProvider =
    state.providers.find((provider) => provider.id === selectedProviderId) ??
    defaultProvider ??
    state.providers[0];
  const managingProvider =
    state.providers.find((provider) => provider.id === managingProviderId) ?? null;
  const managingAvailableProvider =
    state.providers.find((provider) => provider.id === managingAvailableProviderId) ?? null;
  const managingAvailableProviderModels = managingAvailableProvider
    ? (state.modelIndexes.find((index) => index.providerId === managingAvailableProvider.id)
        ?.models.filter((model) => isSupportedModelCategory(model.inferredCategory)) ?? [])
    : [];
  const managingAvailableModelIds = managingAvailableProviderModels
    .filter((model) =>
      store.isIndexedModelAvailable(
        state,
        managingAvailableProvider?.id ?? '',
        model.remoteModelId,
      ),
    )
    .map((model) => model.remoteModelId);
  const managingProviderModels = managingProvider
    ? (state.modelIndexes
        .find((index) => index.providerId === managingProvider.id)
        ?.models.filter((model) => isSupportedModelCategory(model.inferredCategory)) ?? [])
    : [];
  const managingCategoryModels = managingCategory
    ? state.models.filter(
        (model) =>
          model.category === managingCategory &&
          (!managingProviderScopeId || model.providerId === managingProviderScopeId),
      )
    : [];
  const currentModelConnectionTests = Object.fromEntries(
    Object.entries(modelConnectionTests).filter(([modelId, connectionTest]) => {
      const model = state.models.find((item) => item.id === modelId);
      const provider = model
        ? state.providers.find((item) => item.id === model.providerId)
        : undefined;
      return Boolean(
        model &&
        provider &&
        isRemoteModelInIndex(state, model) &&
        connectionTest.remoteModelId === model.remoteModelId &&
        connectionTest.providerFingerprint === providerVerificationFingerprint(provider) &&
        connectionTest.configRevision !== undefined &&
        connectionTest.configRevision === provider.configRevision,
      );
    }),
  );
  const detailModel = state.models.find((model) => model.id === detailModelId) ?? null;
  const refresh = (next: ApiSettingsState) => {
    // Runtime connection results are intentionally ephemeral.  Re-project
    // them against the committed state on every Store mutation so a provider
    // edit, Key change, disable or import cannot leave a stale “已连通” chip
    // visible while React batches the surrounding updates.
    setModelConnectionTests((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([modelId, connectionTest]) => {
          const model = next.models.find((item) => item.id === modelId);
          const provider = model
            ? next.providers.find((item) => item.id === model.providerId)
            : undefined;
          return Boolean(
            model &&
            provider &&
            isRemoteModelInIndex(next, model) &&
            connectionTest.remoteModelId === model.remoteModelId &&
            connectionTest.providerFingerprint === providerVerificationFingerprint(provider) &&
            connectionTest.configRevision !== undefined &&
            connectionTest.configRevision === provider.configRevision,
          );
        }),
      ),
    );
    // Provider connection probes are also ephemeral. Any committed provider
    // mutation (edit, Key change, enable/disable, delete, or import) must
    // invalidate the old dot; otherwise the card can keep showing a green
    // result for a configuration that has already changed.
    setProviderConnectionTests({});
    setState(next);
    setLoadDiagnostic(store.loadDiagnostic());
    setSelectedProviderId((current) => {
      if (next.providers.some((provider) => provider.id === current)) return current;
      return defaultProviderId(next);
    });
    onSettingsChanged();
  };

  const reportMutationError = (error: unknown, fallbackMessage: string, providerId?: string) => {
    notify(safeUiErrorMessage(error, fallbackMessage), 'error', providerId);
    setLoadDiagnostic(store.loadDiagnostic());
  };

  const clearOrphanSecrets = () => {
    try {
      const preview = store.createRecoveryPreview();
      if (!preview.orphanSecretIds.length) {
        notify('未发现可清理的孤立 Key。', 'info');
        setLoadDiagnostic(store.loadDiagnostic());
        return;
      }
      if (
        !window.confirm(
          `将清理 ${preview.orphanSecretIds.length} 个未关联中转站的本地 Key，是否继续？`,
        )
      ) {
        return;
      }
      const result = store.clearOrphanSecrets(preview.orphanSecretIds, true);
      if (!result.ok) {
        notify(sanitizeProbeMessage(result.message).trim(), 'error');
        setLoadDiagnostic(store.loadDiagnostic());
        return;
      }
      refresh(store.load());
      notify(`已清理 ${result.providerIds?.length ?? 0} 个孤立 Key。`, 'success');
    } catch (error) {
      notify(safeUiErrorMessage(error, '孤立 Key 清理失败。'), 'error');
      setLoadDiagnostic(store.loadDiagnostic());
    }
  };

  const runStateMutation = (
    mutation: () => ApiSettingsState,
    fallbackMessage: string,
    onCommitted?: () => void,
    providerId?: string,
  ) => {
    try {
      const next = mutation();
      onCommitted?.();
      refresh(next);
      return true;
    } catch (error) {
      reportMutationError(error, fallbackMessage, providerId);
      return false;
    }
  };

  const openCreateDialog = () => {
    setProviderDialogError('');
    setProviderDraft(createProviderDraft());
    setEditingProviderId('');
    setProviderDialogMode('create');
  };

  const openEditDialog = (provider: ProviderCardState) => {
    setProviderDialogError('');
    setProviderDraft(createProviderDraft(provider));
    setEditingProviderId(provider.id);
    setProviderDialogMode('edit');
  };

  const closeProviderDialog = () => {
    setProviderDialogError('');
    setProviderDialogMode('');
    setEditingProviderId('');
    // Drop the transient Key draft as soon as the dialog closes.
    setProviderDraft(createProviderDraft());
  };

  const saveProviderDialog = async () => {
    if (mutationsBlocked) {
      setProviderDialogError('API 配置当前不可保存，请关闭弹窗后重新加载配置。');
      return;
    }
    setProviderDialogError('');
    try {
      const credentialDraft = providerDraft.apiKeyDraft.trim();
      const input = {
        name: providerDraft.name,
        baseUrl: providerDraft.baseUrl,
        profileId: providerDraft.profileId,
        apiKeyDraft: providerDraft.apiKeyDraft,
        modelListAccountId: providerDraft.modelListUser,
        modelListContract: createModelListContract(providerDraft),
      };
      const next =
        providerDialogMode === 'edit' && editingProviderId
          ? store.updateProvider(state, editingProviderId, input)
          : store.addProvider(state, input);
      const providerId =
        providerDialogMode === 'edit'
          ? editingProviderId
          : (next.providers[next.providers.length - 1]?.id ?? '');
      const savedMessage = providerDialogMode === 'edit' ? '中转站配置已保存。' : '中转站已添加。';
      setModelConnectionTests({});
      setSelectedProviderId(providerId);
      refresh(next);
      if (
        credentialDraft &&
        providerId &&
        hasWorkspaceNodeSession() &&
        await ensureWorkspaceNodeSession()
      ) {
        try {
          await saveSessionCredential(providerId, credentialDraft);
          notify(`${savedMessage} Key 已加密保存，并同步到当前 Node 会话。`, 'success', providerId);
        } catch (error) {
          notify(safeUiErrorMessage(error, `${savedMessage} 但当前 Node 会话同步失败，请重新打开本地工作台后重试。`), 'warning', providerId);
        }
      } else {
        notify(savedMessage, 'success', providerId || undefined);
      }
      closeProviderDialog();
    } catch (error) {
      setProviderDialogError(safeUiErrorMessage(error, 'API 配置保存失败，原配置未改变。'));
      setLoadDiagnostic(store.loadDiagnostic());
      setProviderDraft((current) => ({ ...current, apiKeyDraft: '' }));
    }
  };

  const clearEditingProviderSecret = async () => {
    if (mutationsBlocked || !editingProviderId) return;
    const cleared = runStateMutation(
      () => store.clearProviderSecret(state, editingProviderId),
      'API Key 清除失败，原配置未改变。',
      () => {
        setModelConnectionTests({});
        setProviderDraft((current) => ({ ...current, apiKeyDraft: '' }));
      },
    );
    if (cleared && hasWorkspaceNodeSession() && await ensureWorkspaceNodeSession()) {
      try { await clearSessionCredential(editingProviderId); }
      catch (error) { notify(safeUiErrorMessage(error, '浏览器临时 Key 已清除，但 Node 会话 Key 清除失败。'), 'warning', editingProviderId); }
    }
  };

  const pullProviderModels = async (provider: ProviderCardState) => {
    if (mutationsBlocked) {
      notify('API 配置当前处于故障阻断状态，请先重试读取或执行恢复。', 'warning', provider.id);
      return;
    }
    setPullingProviderIds((current) => ({ ...current, [provider.id]: true }));
    try {
      // The Store persists a short-lived "syncing" state before its first
      // await. Synchronize that committed revision immediately so a CRUD
      // action in this same tab does not submit an obsolete state snapshot.
      const pending = store.pullProviderModelIndex(
        provider.id,
        undefined,
        undefined,
        fetch,
        fetchProviderModelListWithHostFallback,
      );
      const runningState = store.load();
      setState(runningState);
      setLoadDiagnostic(store.loadDiagnostic());
      const result = await pending;
      const next = store.load();
      refresh(next);
      const indexedCount =
        next.providers.find((item) => item.id === provider.id)?.remoteModelCount ?? 0;
      if (result.status === 'ready') {
        notify(
          indexedCount > 0 ? `已建立 ${indexedCount} 个模型索引` : '模型列表已更新，但没有可用模型',
          'success',
          provider.id,
        );
      } else if (result.status === 'cancelled') {
        notify('模型拉取已取消，现有索引未改变。', 'warning', provider.id);
      } else {
        notify(
          providerIndexFailureToast(provider, indexedCount, result.message, result.errorCode),
          'error',
          provider.id,
        );
      }
    } catch (error) {
      notify(
        providerIndexFailureToast(
          provider,
          store.load().providers.find((item) => item.id === provider.id)?.remoteModelCount ?? 0,
          error instanceof Error ? error.message : undefined,
        ),
        'error',
        provider.id,
      );
      setLoadDiagnostic(store.loadDiagnostic());
    } finally {
      setPullingProviderIds((current) => {
        if (!current[provider.id]) return current;
        const next = { ...current };
        delete next[provider.id];
        return next;
      });
    }
  };

  const testProviderConnection = async (provider: ProviderCardState) => {
    if (mutationsBlocked) {
      notify('API 配置当前处于故障阻断状态，请先重试读取或执行恢复。', 'warning', provider.id);
      return;
    }
    setTestingProviderIds((current) => ({ ...current, [provider.id]: true }));
    setProviderConnectionTests((current) => ({
      ...current,
      [provider.id]: { status: 'testing', message: '正在测试 Provider 连接。' },
    }));
    try {
      const pending = store.testProviderConnection(
        provider.id,
        undefined,
        undefined,
        fetch,
        fetchProviderModelListWithHostFallback,
      );
      const runningState = store.load();
      setState(runningState);
      setLoadDiagnostic(store.loadDiagnostic());
      const result = await pending;
      const capabilityMatrix = store.getProviderCapabilityMatrix(provider.id, store.load());
      const asyncProtocolSummary =
        result.status === 'passed' && capabilityMatrix?.asyncContracts.length
          ? `；${capabilityMatrix.asyncProtocolProbe.reason}`
          : '';
      const rawConnectionMessage =
        result.status === 'passed' && Number.isFinite(result.latencyMs)
          ? `${result.message}（${Math.round(result.latencyMs)} ms）${asyncProtocolSummary}`
          : result.message;
      const connectionMessage = sanitizeProbeMessage(rawConnectionMessage).trim();
      setProviderConnectionTests((current) => ({
        ...current,
        [provider.id]: {
          status: result.status,
          message: connectionMessage,
        },
      }));
      const next = store.load();
      setState(next);
      setLoadDiagnostic(store.loadDiagnostic());
      notify(
        connectionMessage,
        result.status === 'passed'
          ? 'success'
          : result.status === 'cancelled'
            ? 'warning'
            : 'error',
        provider.id,
      );
      onSettingsChanged();
    } catch (error) {
      const errorMessage = sanitizeProbeMessage(
        error instanceof Error ? error.message : 'Provider 连接测试失败，请重试。',
      ).trim();
      setProviderConnectionTests((current) => ({
        ...current,
        [provider.id]: {
          status: 'failed',
          message: errorMessage,
        },
      }));
      notify(errorMessage, 'error', provider.id);
      setLoadDiagnostic(store.loadDiagnostic());
    } finally {
      setTestingProviderIds((current) => {
        if (!current[provider.id]) return current;
        const next = { ...current };
        delete next[provider.id];
        return next;
      });
    }
  };

  const deleteProvider = (provider: ProviderCardState) => {
    if (mutationsBlocked) return;
    runStateMutation(
      () => store.deleteProvider(state, provider.id),
      'Provider 删除失败，原配置未改变。',
      () => {
        setModelConnectionTests({});
        setConfirmingDeleteProviderId('');
        setManagingProviderId((current) => (current === provider.id ? '' : current));
        void clearSessionCredential(provider.id).catch(() => undefined);
      },
      provider.id,
    );
  };

  const deleteIndexedModel = (providerId: string, remoteModelId: string) => {
    if (mutationsBlocked) return;
    runStateMutation(
      () => store.deleteIndexedModel(state, providerId, remoteModelId),
      '远端模型删除失败，原配置未改变。',
    );
  };

  const saveIndexedModelAvailabilitySelection = (
    providerId: string,
    availableRemoteModelIds: string[],
  ) => {
    if (mutationsBlocked) return 'API 配置当前不可保存，请先完成恢复。';
    try {
      const next = store.setIndexedModelAvailabilitySelection(
        state,
        providerId,
        availableRemoteModelIds,
      );
      refresh(next);
      setManagingAvailableProviderId('');
      notify('可用模型列表已保存。', 'success', providerId);
      return null;
    } catch (error) {
      setLoadDiagnostic(store.loadDiagnostic());
      return safeUiErrorMessage(error, '可用模型列表保存失败，原配置未改变。');
    }
  };

  const deleteModelBinding = (model: ToolModelRecord) => {
    if (mutationsBlocked) return;
    runStateMutation(
      () => store.deleteModelBinding(state, model.id),
      '模型绑定删除失败，原配置未改变。',
      () => setDetailModelId((current) => (current === model.id ? '' : current)),
    );
  };

  const updateModelBindingSettings = (
    model: ToolModelRecord,
    input: {
      modelName: string;
      operationProfileId?: ReasoningOperationProfileId;
      authStrategy?: ModelInvocationAuthStrategy;
    },
  ) => {
    if (mutationsBlocked) return false;
    return runStateMutation(
      () => store.updateModelBindingSettings(state, model.id, input),
      '模型配置修改失败，原配置未改变。',
      () => {
        setDetailModelId('');
        setModelConnectionTests((current) => {
          const next = { ...current };
          delete next[model.id];
          return next;
        });
        notify('模型配置已保存；协议或鉴权变化后请重新测试连通。', 'success', model.providerId);
      },
    );
  };

  const testModelConnection = async (model: ToolModelRecord) => {
    if (mutationsBlocked) return;
    const provider = state.providers.find((item) => item.id === model.providerId);
    const blockReason = modelConnectionBlockReason(provider, provider?.secretPresence === 'stored');
    if (!provider || blockReason) {
      setModelConnectionTests((current) => ({
        ...current,
        [model.id]: {
          status: 'failed',
          message: blockReason || '找不到模型所属中转站。',
          remoteModelId: model.remoteModelId,
        },
      }));
      return;
    }

    const providerFingerprint = providerVerificationFingerprint(provider);
    const connectionIdentity = {
      providerFingerprint,
      configRevision: provider.configRevision,
      remoteModelId: model.remoteModelId,
    };
    setModelConnectionTests((current) => ({
      ...current,
      [model.id]: {
        status: 'testing',
        message: '正在测试模型连通。',
        ...connectionIdentity,
      },
    }));
    try {
      const pending = store.testModelConnection(
        model.id,
        undefined,
        fetch,
        fetchProviderModelListWithHostFallback,
      );
      // The Store persists the running state before its first await. Refresh
      // immediately so a user action during the probe uses the new revision
      // instead of being mistaken for a cross-tab modification.
      const runningState = store.load();
      setState(runningState);
      setLoadDiagnostic(store.loadDiagnostic());
      const result = await pending;
      let latestState = store.load();
      setLoadDiagnostic(store.loadDiagnostic());
      if (result.status === 'pass') {
        const latestProvider = latestState.providers.find((item) => item.id === model.providerId);
        if (
          !latestProvider ||
          providerVerificationFingerprint(latestProvider) !== providerFingerprint
        ) {
          setModelConnectionTests((current) => ({
            ...current,
            [model.id]: {
              status: 'failed',
              message: '中转站配置已变化，请重新测试。',
              ...connectionIdentity,
            },
          }));
          return;
        }
        latestState = store.activateModel(latestState, model.id, true);
        setState(latestState);
        onSettingsChanged();
        setModelConnectionTests((current) => ({
          ...current,
          [model.id]: { status: 'connected', message: result.message, ...connectionIdentity },
        }));
        return;
      }
      setState(latestState);
      onSettingsChanged();
      setModelConnectionTests((current) => ({
        ...current,
        [model.id]: { status: 'failed', message: result.message, ...connectionIdentity },
      }));
    } catch (error) {
      const latestState = store.load();
      setState(latestState);
      setLoadDiagnostic(store.loadDiagnostic());
      setModelConnectionTests((current) => ({
        ...current,
        [model.id]: {
          status: 'failed',
          message: safeUiErrorMessage(error, '模型连通测试失败。'),
          ...connectionIdentity,
        },
      }));
    }
  };

  const testCategoryConnections = async (category: ModelCategory) => {
    if (mutationsBlocked) return;
    const models = state.models.filter((model) => model.category === category);
    if (!models.length) return;

    const connectionIdentity = modelGroupConnectionIdentity(state, category);
    setModelGroupConnectionTests((current) => ({
      ...current,
      [category]: {
        status: 'testing',
        successCount: 0,
        failureCount: 0,
        message: `正在测试 ${models.length} 个模型。`,
        connectionIdentity,
      },
    }));
    setModelConnectionTests((current) => ({
      ...current,
      ...Object.fromEntries(
        models.map((model) => {
          const provider = state.providers.find((item) => item.id === model.providerId);
          return [
            model.id,
            {
              status: 'testing' as const,
              message: '正在测试模型连通。',
              providerFingerprint: provider ? providerVerificationFingerprint(provider) : undefined,
              configRevision: provider?.configRevision,
              remoteModelId: model.remoteModelId,
            },
          ];
        }),
      ),
    }));

    let results: Record<
      string,
      Awaited<ReturnType<ApiSettingsStore['testModelGroupConnections']>>[string]
    >;
    try {
      const pending = store.testModelGroupConnections(
        models.map((model) => model.id),
        undefined,
        fetch,
        fetchProviderModelListWithHostFallback,
      );
      // Group testing also records its running state synchronously. Keep the
      // local command snapshot current while the free probes are in flight.
      const runningState = store.load();
      setState(runningState);
      setLoadDiagnostic(store.loadDiagnostic());
      results = await pending;
    } catch (error) {
      const message = error instanceof Error ? error.message : '模型批量连通测试失败，请重试。';
      const failedTests = Object.fromEntries(
        models.map((model) => [
          model.id,
          {
            status: 'failed' as const,
            message,
            remoteModelId: model.remoteModelId,
            providerFingerprint: state.providers.find((item) => item.id === model.providerId)
              ? providerVerificationFingerprint(
                  state.providers.find((item) => item.id === model.providerId)!,
                )
              : undefined,
            configRevision: state.providers.find((item) => item.id === model.providerId)
              ?.configRevision,
          },
        ]),
      );
      setModelConnectionTests((current) => ({ ...current, ...failedTests }));
      setModelGroupConnectionTests((current) => ({
        ...current,
        [category]: {
          status: 'complete',
          successCount: 0,
          failureCount: models.length,
          message: `0 成功 · ${models.length} 失败`,
          connectionIdentity,
        },
      }));
      notify(sanitizeProbeMessage(message).trim(), 'error');
      setLoadDiagnostic(store.loadDiagnostic());
      return;
    }
    let latestState = store.load();
    setLoadDiagnostic(store.loadDiagnostic());
    const nextTests: Record<string, ModelConnectionUiState> = {};
    let successCount = 0;

    for (const model of models) {
      const provider = state.providers.find((item) => item.id === model.providerId);
      const latestModel = latestState.models.find((item) => item.id === model.id);
      const latestProvider = latestState.providers.find((item) => item.id === model.providerId);
      const providerFingerprint = provider ? providerVerificationFingerprint(provider) : undefined;
      const identityMatches = Boolean(
        provider &&
        latestModel &&
        latestProvider &&
        latestModel.remoteModelId === model.remoteModelId &&
        providerVerificationFingerprint(latestProvider) === providerFingerprint &&
        latestProvider.configRevision === provider?.configRevision,
      );
      const result = results[model.id] ?? {
        status: 'fail' as const,
        message: '模型连通测试没有返回结果，请重试。',
      };
      const isConnected = identityMatches && result.status === 'pass';
      if (isConnected) {
        successCount += 1;
        latestState = store.activateModel(latestState, model.id, true);
      }
      nextTests[model.id] = {
        status: isConnected ? 'connected' : 'failed',
        message: identityMatches ? result.message : '中转站或模型配置已变化，请重新测试。',
        providerFingerprint,
        configRevision: provider?.configRevision,
        remoteModelId: model.remoteModelId,
      };
    }

    const failureCount = models.length - successCount;
    setState(latestState);
    onSettingsChanged();
    setModelConnectionTests((current) => ({ ...current, ...nextTests }));
    setModelGroupConnectionTests((current) => ({
      ...current,
      [category]: {
        status: 'complete',
        successCount,
        failureCount,
        message: `${successCount} 成功 · ${failureCount} 失败`,
        connectionIdentity,
      },
    }));
  };

  const updateAddDraft = (category: ModelCategory, patch: Partial<AddModelDraft>) => {
    setAddDrafts((current) => ({
      ...current,
      [category]: {
        ...current[category],
        ...patch,
      },
    }));
  };

  const addDraftContext = (category: ModelCategory, providerScopeId = managingProviderScopeId) => {
    const storedDraft = addDrafts[category];
    const providerId =
      providerScopeId ||
      storedDraft.providerId ||
      selectedProvider?.id ||
      state.providers[0]?.id ||
      '';
    const provider = state.providers.find((item) => item.id === providerId);
    const reasoningProtocol = reasoningModelProtocolForRemoteModel(storedDraft.remoteModelId);
    const operationProfileId =
      storedDraft.operationProfileId ?? reasoningProtocol.recommendedProfileId;
    const reasoningProviderChanged =
      Boolean(storedDraft.reasoningProviderProfileId) &&
      storedDraft.reasoningProviderProfileId !== provider?.profileId;
    const draft: AddModelDraft =
      category === 'reasoning_multimodal'
        ? {
            ...storedDraft,
            providerId,
            operationProfileId,
            authStrategy: operationProfileId
              ? reasoningProviderChanged || !storedDraft.authStrategy
                ? defaultReasoningAuthStrategy(operationProfileId, provider?.profileId)
                : storedDraft.authStrategy
              : undefined,
            reasoningProviderProfileId: provider?.profileId,
          }
        : category === 'video'
          ? {
              ...storedDraft,
              providerId,
              videoOperationProfileId:
                storedDraft.videoOperationProfileId ??
                defaultVideoOperationProfileForFunctionTag(
                  storedDraft.functionTag,
                  storedDraft.remoteModelId,
                ),
            }
          : category === 'audio'
            ? {
                ...storedDraft,
                providerId,
                audioOperationProfileId:
                  storedDraft.audioOperationProfileId ??
                  defaultAudioOperationProfileForModel(
                    storedDraft.functionTag,
                    storedDraft.remoteModelId,
                  ),
              }
            : { ...storedDraft, providerId };
    const providerGroups = state.providers
      .filter((provider) => !providerScopeId || provider.id === providerScopeId)
      .map(
        (provider): RemoteModelProviderGroup => ({
          provider,
          options: store.listAvailableIndexedModels(state, provider.id, category, draft.search),
        }),
      )
      .filter((group) => group.options.length > 0);
    const unfilteredRemoteCount = state.providers
      .filter((provider) => !providerScopeId || provider.id === providerScopeId)
      .reduce(
        (sum, provider) =>
          sum + store.listAvailableIndexedModels(state, provider.id, category).length,
        0,
      );
    const selectedRemote = draft.providerId
      ? store
          .listAvailableIndexedModels(state, draft.providerId, category)
          .find((model) => model.remoteModelId === draft.remoteModelId)
      : undefined;
    return {
      draft,
      providerId,
      providerGroups,
      remoteOptionCount: providerGroups.reduce((sum, group) => sum + group.options.length, 0),
      selectedRemote,
      unfilteredRemoteCount,
    };
  };

  const selectRemoteModel = (category: ModelCategory, selectionValue: string) => {
    const { draft } = addDraftContext(category);
    const selection = parseRemoteSelectionValue(selectionValue);
    if (!selection) {
      updateAddDraft(category, {
        providerId: '',
        remoteModelId: '',
        functionTag: defaultFunctionTagForCategory(category),
        modelName: '',
        featureNote: '',
        operationProfileId: undefined,
        videoOperationProfileId: undefined,
        audioOperationProfileId: undefined,
        authStrategy: undefined,
        reasoningProviderProfileId: undefined,
      });
      return;
    }
    const remote = store
      .listAvailableIndexedModels(state, selection.providerId, category)
      .find((model) => model.remoteModelId === selection.remoteModelId);
    const selectedProviderProfile = state.providers.find(
      (provider) => provider.id === selection.providerId,
    )?.profileId;
    const reasoningProtocol = reasoningModelProtocolForRemoteModel(selection.remoteModelId);
    const operationProfileId = reasoningProtocol.recommendedProfileId;
    const functionTag = chooseFunctionTagForBinding(
      category,
      draft.functionTag,
      remote,
      selection.remoteModelId,
      selection.providerId,
      state.models,
      category === 'reasoning_multimodal' ? operationProfileId : undefined,
      category === 'video'
        ? defaultVideoOperationProfileForFunctionTag(draft.functionTag, selection.remoteModelId)
        : undefined,
      category === 'audio'
        ? defaultAudioOperationProfileForModel(draft.functionTag, selection.remoteModelId)
        : undefined,
    );
    updateAddDraft(category, {
      providerId: selection.providerId,
      remoteModelId: selection.remoteModelId,
      functionTag,
      modelName: remote ? recommendedModelName(remote, functionTag) : selection.remoteModelId,
      featureNote: '',
      ...(category === 'reasoning_multimodal'
        ? {
            operationProfileId,
            authStrategy: operationProfileId
              ? defaultReasoningAuthStrategy(operationProfileId, selectedProviderProfile)
              : undefined,
            reasoningProviderProfileId: selectedProviderProfile,
          }
        : {}),
      ...(category === 'video'
        ? {
            videoOperationProfileId: defaultVideoOperationProfileForFunctionTag(
              functionTag,
              selection.remoteModelId,
            ),
          }
        : {}),
      ...(category === 'audio'
        ? {
            audioOperationProfileId: defaultAudioOperationProfileForModel(
              functionTag,
              selection.remoteModelId,
            ),
          }
        : {}),
    });
  };

  const changeFunctionTag = (category: ModelCategory, functionTag: ModelFunctionTag) => {
    const { draft, selectedRemote } = addDraftContext(category);
    updateAddDraft(category, {
      functionTag,
      modelName: selectedRemote
        ? recommendedModelName(selectedRemote, functionTag)
        : draft.modelName,
      featureNote: '',
      ...(category === 'video'
        ? {
            videoOperationProfileId: defaultVideoOperationProfileForFunctionTag(
              functionTag,
              draft.remoteModelId,
            ),
          }
        : {}),
      ...(category === 'audio'
        ? {
            audioOperationProfileId: defaultAudioOperationProfileForModel(
              functionTag,
              draft.remoteModelId,
            ),
          }
        : {}),
    });
  };

  const addModelBinding = (category: ModelCategory) => {
    if (mutationsBlocked) return false;
    const { draft, providerId, selectedRemote, unfilteredRemoteCount } = addDraftContext(category);
    if (!providerId || !draft.remoteModelId.trim()) return false;
    const bindingCategory = FUNCTION_TAG_CATEGORY[draft.functionTag];
    const duplicate = state.models.find((model) =>
      isSameProviderOperation(
        model,
        providerId,
        draft.remoteModelId,
        bindingCategory,
        draft.functionTag,
        draft.operationProfileId,
        draft.videoOperationProfileId,
        draft.audioOperationProfileId,
      ),
    );
    const currentProvider = state.providers.find((provider) => provider.id === providerId);
    const addBlockReason = addModelBlockReason(
      draft,
      providerId,
      duplicate,
      currentProvider,
      unfilteredRemoteCount,
      selectedRemote,
    );
    if (addBlockReason) {
      notify(addBlockReason, 'warning');
      return false;
    }
    try {
      const next = store.addManualModel(state, {
        providerId,
        remoteModelId: draft.remoteModelId,
        displayName: draft.modelName || draft.remoteModelId,
        modelName: draft.modelName,
        featureNote: '',
        category: bindingCategory,
        capabilities: FUNCTION_TAG_CAPABILITIES[draft.functionTag],
        functionTag: draft.functionTag,
        operationProfileId: draft.operationProfileId,
        videoOperationProfileId: draft.videoOperationProfileId,
        audioOperationProfileId: draft.audioOperationProfileId,
        authStrategy: draft.authStrategy,
        description: '',
      });
      refresh(next);
      updateAddDraft(category, createEmptyAddModelDraft(category));
      return true;
    } catch (error) {
      notify(safeUiErrorMessage(error, '模型添加被阻断。'), 'error');
      return false;
    }
  };

  const exportConfig = () => {
    try {
      const sanitized = store.exportSanitizedConfig(state);
      const blob = new Blob([JSON.stringify(sanitized, null, 2)], {
        type: 'application/json',
      });
      downloadBlob(blob, 'gifcreate-api-settings.sanitized.json');
      notify('配置已导出，密钥未写入文件。', 'success');
    } catch (error) {
      notify(safeUiErrorMessage(error, '配置导出被阻断。'), 'error');
    }
  };

  const importConfig = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await readImportFileText(file));
      const preview = store.previewSanitizedImport(parsed);
      setPendingImport({ value: parsed, preview });
      notify(
        `已生成导入预览：${preview.added} 个 Provider、${preview.modelBindings.length} 个模型绑定；确认后才会写入。`,
        'info',
      );
    } catch (error) {
      notify(safeUiErrorMessage(error, '配置导入失败。'), 'error');
    }
  };

  const confirmPendingImport = () => {
    if (mutationsBlocked || !pendingImport) return;
    try {
      const next = store.importSanitizedConfig(pendingImport.value);
      refresh(next);
      setPendingImport(null);
      notify('脱敏配置已导入；Provider 默认停用，请重新填写 Key、测试连接并拉取模型。', 'success');
    } catch (error) {
      notify(safeUiErrorMessage(error, '配置导入失败，原配置未改变。'), 'error');
    }
  };

  const openCategoryManager = (
    category: ModelCategory,
    view: 'added' | 'add',
    providerScopeId = '',
  ) => {
    setManagerInitialView(view);
    setManagingProviderScopeId(providerScopeId);
    if (providerScopeId) {
      setAddDrafts((current) => {
        const currentDraft = current[category];
        const belongsToAnotherProvider =
          (currentDraft.providerId && currentDraft.providerId !== providerScopeId) ||
          (!currentDraft.providerId && Boolean(currentDraft.remoteModelId));
        return {
          ...current,
          [category]: belongsToAnotherProvider
            ? { ...createEmptyAddModelDraft(category), providerId: providerScopeId }
            : { ...currentDraft, providerId: providerScopeId },
        };
      });
    }
    setManagingCategory(category);
  };

  const selectedProviderPullBlockReason = providerPullBlockReason(
    selectedProvider,
    Boolean(selectedProvider && pullingProviderIds[selectedProvider.id]),
  );
  const selectedProviderBusy = Boolean(
    selectedProvider &&
      (pullingProviderIds[selectedProvider.id] || testingProviderIds[selectedProvider.id]),
  );
  const mutationsBlocked =
    loadDiagnostic.status === 'failed' ||
    [
      'storage_denied',
      'corrupted',
      'migration_failed',
      'settings-parse-failed',
      'settings-migration-failed',
      'rollback_failed',
      'concurrent_modification',
    ].includes(loadDiagnostic.code);

  const showLoadDiagnostic =
    loadDiagnostic.status === 'failed' || loadDiagnostic.status === 'warning';

  return (
    <section className="api-settings-workbench" aria-label="API配置">
      <header className="api-settings-header">
        <div className="api-settings-title">
          <span className="section-kicker">CONNECTIONS</span>
          <h1>中转站与模型</h1>
          <p>配置一次，创作流程直接使用已生效的生图模型。</p>
        </div>
        <div className="api-settings-tools">
          <StatusPill label="中转站" value={state.providers.length} />
          <StatusPill label="已索引" value={sumIndexedModels(state)} />
          <StatusPill
            label="生效模型"
            value={state.models.filter(
              (model) =>
                isSupportedModelCategory(model.category) &&
                visibleModelState(
                  state.providers.find((provider) => provider.id === model.providerId),
                  model,
                ).key === 'active',
            ).length}
          />
          <button
            className="icon-tool"
            type="button"
            title={
              selectedProviderBusy
                ? '当前中转站正在执行请求'
                : selectedProviderPullBlockReason || '拉取当前中转站模型'
            }
            aria-label="拉取当前中转站模型"
            disabled={
              mutationsBlocked || selectedProviderBusy || Boolean(selectedProviderPullBlockReason)
            }
            onClick={() => {
              if (selectedProvider) void pullProviderModels(selectedProvider);
            }}
          >
            <RefreshCw size={16} />
            <span className="sr-only">拉取当前中转站模型</span>
          </button>
          <button
            className="icon-tool"
            type="button"
            title="导入脱敏配置"
            aria-label="导入脱敏配置"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={16} />
            <span className="sr-only">导入脱敏配置</span>
          </button>
          <input
            ref={importInputRef}
            aria-label="导入脱敏配置文件"
            className="sr-only"
            type="file"
            accept="application/json,.json"
            onChange={(event) => void importConfig(event)}
          />
          <button
            className="icon-tool"
            type="button"
            title="导出脱敏配置"
            aria-label="导出脱敏配置"
            disabled={mutationsBlocked}
            onClick={exportConfig}
          >
            <Download size={16} />
            <span className="sr-only">导出脱敏配置</span>
          </button>
          <button
            className="api-primary-icon"
            type="button"
            aria-label="新增中转站"
            disabled={mutationsBlocked}
            onClick={openCreateDialog}
          >
            <Plus size={17} />
            <span>新增中转站</span>
          </button>
        </div>
      </header>

      {toast ? <ApiToastRegion toast={toast} /> : null}

      {showLoadDiagnostic ? (
        <div
          className={`api-settings-diagnostic is-${loadDiagnostic.status}`}
          role={loadDiagnostic.status === 'failed' ? 'alert' : 'status'}
          aria-label="API 配置加载诊断"
        >
          <strong>
            {loadDiagnostic.status === 'failed' ? 'API 配置读取受阻' : 'API 配置需要处理'}
          </strong>
          <span>{loadDiagnosticReason(loadDiagnostic)}</span>
          {loadDiagnostic.status === 'failed' ? (
            <span className="api-settings-diagnostic-actions">
              <button
                className="text-action"
                type="button"
                onClick={() => {
                  const retried = store.loadWithDiagnostic();
                  setState(retried.state);
                  setLoadDiagnostic(retried.diagnostic);
                }}
              >
                重试读取
              </button>
              {[
                'corrupted',
                'migration_failed',
                'settings-parse-failed',
                'settings-migration-failed',
              ].includes(loadDiagnostic.code) ? (
                <button
                  className="text-action danger-link"
                  type="button"
                  onClick={() => {
                    const rebuilt = store.safeRebuild(
                      window.confirm('安全重建会丢失不可恢复的非敏感配置，是否继续？'),
                    );
                    if (rebuilt.ok) {
                      setState(rebuilt.state);
                      setLoadDiagnostic(rebuilt.diagnostic);
                      notify('已安全重建空配置；本地 Key Vault 默认保留。', 'success');
                    } else {
                      notify(sanitizeProbeMessage(rebuilt.message).trim(), 'error');
                    }
                  }}
                >
                  安全重建
                </button>
              ) : null}
            </span>
          ) : loadDiagnostic.code === 'concurrent_modification' ? (
            <span className="api-settings-diagnostic-actions">
              <button
                className="text-action"
                type="button"
                onClick={() => {
                  const loaded = store.loadWithDiagnostic();
                  if (loaded.diagnostic.status === 'failed') {
                    setLoadDiagnostic(loaded.diagnostic);
                    return;
                  }
                  setModelGroupConnectionTests({});
                  refresh(loaded.state);
                  setLoadDiagnostic(loaded.diagnostic);
                }}
              >
                重新加载配置
              </button>
            </span>
          ) : loadDiagnostic.code === 'vault_mismatch' ? (
            <span className="api-settings-diagnostic-actions">
              <button
                className="text-action danger-link"
                type="button"
                onClick={clearOrphanSecrets}
              >
                清理孤立 Key
              </button>
            </span>
          ) : null}
        </div>
      ) : null}

      {pendingImport ? (
        <ApiImportPreviewDialog
          preview={pendingImport.preview}
          mutationsBlocked={mutationsBlocked}
          onClose={() => setPendingImport(null)}
          onConfirm={confirmPendingImport}
        />
      ) : null}

      <section className="provider-strip-section" aria-label="中转站条目">
        <div className="provider-strip">
          {state.providers.length ? (
            state.providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                isConfirmingDelete={confirmingDeleteProviderId === provider.id}
                isPulling={Boolean(pullingProviderIds[provider.id])}
                isTestingConnection={Boolean(testingProviderIds[provider.id])}
                mutationsBlocked={mutationsBlocked}
                connectionTest={providerConnectionTests[provider.id]}
                isSelected={selectedProvider?.id === provider.id}
                providerModels={state.models.filter(
                  (model) =>
                    model.providerId === provider.id && isSupportedModelCategory(model.category),
                )}
                onCancelDelete={() => setConfirmingDeleteProviderId('')}
                onDelete={() => deleteProvider(provider)}
                onEdit={() => openEditDialog(provider)}
                onManageModels={() => setManagingProviderId(provider.id)}
                onManageAvailableModels={() => {
                  setSelectedProviderId(provider.id);
                  setManagingAvailableProviderId(provider.id);
                }}
                onPull={() => void pullProviderModels(provider)}
                onTestConnection={() => void testProviderConnection(provider)}
                onRequestDelete={() => setConfirmingDeleteProviderId(provider.id)}
                onSelect={() => setSelectedProviderId(provider.id)}
                onSetDefault={() => {
                  if (!mutationsBlocked) {
                    runStateMutation(
                      () => store.setDefaultProvider(state, provider.id),
                      '默认 Provider 设置失败，原配置未改变。',
                      undefined,
                      provider.id,
                    );
                  }
                }}
                onToggle={() => {
                  if (!mutationsBlocked) {
                    runStateMutation(
                      () => store.setProviderEnabled(state, provider.id, !provider.enabled),
                      'Provider 状态更新失败，原配置未改变。',
                      undefined,
                      provider.id,
                    );
                  }
                }}
                provider={provider}
              />
            ))
          ) : (
            <button
              className="provider-empty-card"
              type="button"
              disabled={mutationsBlocked}
              onClick={openCreateDialog}
            >
              <Plus size={18} />
              <span>新增第一个中转站</span>
            </button>
          )}
        </div>
      </section>

      <section className="capability-lane-stack" aria-label="模型能力卡">
        {CATEGORY_ORDER.map((category) => {
          const models = state.models.filter((model) => model.category === category);
          const categoryLabel = MODEL_CATEGORY_LABELS[category];
          const hasMoreModels = models.length > 4;
          const showsAllModels = category === 'image' || (hasMoreModels && showAllModelsByCategory[category]);
          const isCollapsed = collapsedCategories[category];
          const visibleModels = showsAllModels ? models : models.slice(0, 4);
          const effectiveModelCount = models.filter(
            (model) => visibleModelState(
              state.providers.find((provider) => provider.id === model.providerId),
              model,
            ).key === 'active',
          ).length;
          const groupConnectionTest = modelGroupConnectionTests[category];
          const currentGroupConnectionTest =
            groupConnectionTest?.connectionIdentity ===
            modelGroupConnectionIdentity(state, category)
              ? groupConnectionTest
              : undefined;
          const isTestingGroup = currentGroupConnectionTest?.status === 'testing';

          return (
            <article
              className={[
                'capability-lane',
                `lane-${CATEGORY_TONE[category]}`,
                showsAllModels ? 'is-showing-all' : '',
                isCollapsed ? 'is-collapsed' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              key={category}
            >
              <div className="capability-lane-face">
                <button
                  className="lane-summary-button"
                  type="button"
                  title={`打开${categoryLabel}`}
                  aria-label={`打开${categoryLabel}`}
                  onClick={() => openCategoryManager(category, models.length ? 'added' : 'add')}
                >
                  <span className="lane-icon" aria-hidden="true">
                    {laneIcon(category)}
                  </span>
                  <span className="lane-summary-copy">
                    <strong>{categoryLabel}</strong>
                  </span>
                </button>
                <div className="lane-header-tools">
                  {currentGroupConnectionTest ? (
                    <span
                      className={`lane-connection-summary ${
                        currentGroupConnectionTest.failureCount ? 'is-failed' : 'is-connected'
                      }`}
                      role="status"
                      title={currentGroupConnectionTest.message}
                    >
                      {isTestingGroup
                        ? '测试中'
                        : `${currentGroupConnectionTest.successCount} 成功 · ${currentGroupConnectionTest.failureCount} 失败`}
                    </span>
                  ) : null}
                  <button
                    className="icon-tool"
                    type="button"
                    title={
                      models.length
                        ? isTestingGroup
                          ? `正在测试${categoryLabel}全部模型`
                          : `测试${categoryLabel}全部模型（不发起生成）`
                        : `还没有可测试的${categoryLabel}`
                    }
                    aria-label={`测试${categoryLabel}全部模型连通`}
                    disabled={mutationsBlocked || !models.length || isTestingGroup}
                    onClick={() => void testCategoryConnections(category)}
                  >
                    {isTestingGroup ? <RefreshCw className="spin" size={15} /> : <Wifi size={15} />}
                    <span className="sr-only">测试{categoryLabel}全部模型连通</span>
                  </button>
                  {state.providers.length ? (
                    <>
                      <button
                        className="icon-tool"
                        type="button"
                        title={`添加${categoryLabel}`}
                        aria-label={`添加${categoryLabel}`}
                        disabled={mutationsBlocked}
                        onClick={() => openCategoryManager(category, 'add')}
                      >
                        <Plus size={15} />
                        <span className="sr-only">添加{categoryLabel}</span>
                      </button>
                      <button
                        className="icon-tool"
                        type="button"
                        title={`${categoryLabel}管理`}
                        aria-label={`${categoryLabel}管理`}
                        disabled={mutationsBlocked}
                        onClick={() => openCategoryManager(category, 'added')}
                      >
                        <Settings2 size={15} />
                        <span className="sr-only">{categoryLabel}管理</span>
                      </button>
                    </>
                  ) : null}
                  <span
                    className="lane-count"
                    title={`${categoryLabel}已添加 ${models.length}，生效 ${effectiveModelCount}`}
                  >
                    <small>已添加</small>
                    <strong>{models.length}</strong>
                    <small>/ 生效</small>
                    <strong>{effectiveModelCount}</strong>
                  </span>
                  <button
                    className="icon-tool lane-collapse-tool"
                    type="button"
                    title={isCollapsed ? `展开${categoryLabel}` : `收起${categoryLabel}`}
                    aria-label={isCollapsed ? `展开${categoryLabel}` : `收起${categoryLabel}`}
                    aria-controls={`capability-lane-models-${category}`}
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsedCategories((current) => ({
                        ...current,
                        [category]: !current[category],
                      }))
                    }
                  >
                    {isCollapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                    <span className="sr-only">
                      {isCollapsed ? `展开${categoryLabel}` : `收起${categoryLabel}`}
                    </span>
                  </button>
                </div>
              </div>
              <div
                className="lane-model-grid"
                id={`capability-lane-models-${category}`}
                aria-label={`${categoryLabel}已添加模型预览`}
                hidden={isCollapsed}
              >
                {visibleModels.length ? (
                  visibleModels.map((model) => {
                    const displayState = visibleModelState(
                      state.providers.find((provider) => provider.id === model.providerId),
                      model,
                    );
                    return (
                      <span
                        className={`lane-preview-chip ${displayState.key === 'active' ? 'is-active' : ''}`}
                        title={model.remoteModelId}
                        key={model.id}
                      >
                        <span className="lane-preview-title">
                          <span className="lane-preview-heading">
                            <b>{modelDisplayName(model)}</b>
                            {displayState.key === 'active' && (
                              <i className="model-active-badge" title="已激活供工具使用">
                                <CheckCircle2 size={14} />
                              </i>
                            )}
                            <i
                              className="provider-mini-tag"
                              title={providerName(state, model.providerId)}
                            >
                              {providerName(state, model.providerId)}
                            </i>
                          </span>
                        </span>
                        <span className="lane-preview-meta">
                          <span className={`model-status-chip is-${displayState.key}`}>
                            {displayState.label}
                          </span>
                          <span
                            className="lane-preview-tagline"
                            aria-label={`${modelDisplayName(model)}模型能力`}
                          >
                            {uniqueFunctionTags(model.functionTags).map((tag) => (
                              <i className="function-mini-tag model-function-tag" key={tag}>
                                {FUNCTION_TAG_LABELS[tag]}
                              </i>
                            ))}
                          </span>
                        </span>
                      </span>
                    );
                  })
                ) : (
                  <span className="lane-preview-empty">未添加模型</span>
                )}
                {hasMoreModels && category !== 'image' ? (
                  <button
                    className="lane-preview-more"
                    type="button"
                    title={
                      showsAllModels
                        ? `${categoryLabel}仅显示前 4 个`
                        : `${categoryLabel}显示其余 ${models.length - 4} 个`
                    }
                    aria-label={
                      showsAllModels
                        ? `${categoryLabel}仅显示前 4 个`
                        : `${categoryLabel}显示其余 ${models.length - 4} 个`
                    }
                    aria-expanded={showsAllModels}
                    onClick={() =>
                      setShowAllModelsByCategory((current) => ({
                        ...current,
                        [category]: !current[category],
                      }))
                    }
                  >
                    {showsAllModels ? <Minus size={14} /> : <ChevronDown size={14} />}
                    <span>
                      {showsAllModels ? `−${models.length - 4}` : `+${models.length - 4}`}
                    </span>
                  </button>
                ) : null}
              </div>
            </article>
          );
        })}
      </section>

      {providerDialogMode ? (
        <ProviderDialog
          error={providerDialogError}
          draft={providerDraft}
          hasStoredSecret={Boolean(
            editingProviderId &&
            state.providers.find((provider) => provider.id === editingProviderId)?.apiKeyStored,
          )}
          mutationsBlocked={mutationsBlocked}
          isEdit={providerDialogMode === 'edit'}
          onChange={setProviderDraft}
          onClearSecret={clearEditingProviderSecret}
          onClose={closeProviderDialog}
          onSave={saveProviderDialog}
        />
      ) : null}
      {managingProvider ? (
        <ProviderModelIndexDialog
          indexedModels={managingProviderModels}
          isPulling={Boolean(pullingProviderIds[managingProvider.id])}
          mutationsBlocked={mutationsBlocked}
          onClose={() => setManagingProviderId('')}
          onDelete={(remoteModelId) => deleteIndexedModel(managingProvider.id, remoteModelId)}
          onPull={() => void pullProviderModels(managingProvider)}
          provider={managingProvider}
        />
      ) : null}
      {managingAvailableProvider ? (
        <ProviderAvailableModelsDialog
          availableModelIds={managingAvailableModelIds}
          indexedModels={managingAvailableProviderModels}
          mutationsBlocked={mutationsBlocked}
          provider={managingAvailableProvider}
          onClose={() => setManagingAvailableProviderId('')}
          onSave={(availableRemoteModelIds) =>
            saveIndexedModelAvailabilitySelection(
              managingAvailableProvider.id,
              availableRemoteModelIds,
            )
          }
        />
      ) : null}
      {managingCategory
        ? (() => {
            const context = addDraftContext(managingCategory);
            return (
              <CapabilityModelManagerDialog
                key={`${managingCategory}:${managerInitialView}`}
                category={managingCategory}
                draft={context.draft}
                effectiveProviderId={context.providerId}
                initialView={managerInitialView}
                mutationsBlocked={mutationsBlocked}
                models={managingCategoryModels}
                providerGroups={context.providerGroups}
                providers={state.providers}
                remoteOptionCount={context.remoteOptionCount}
                selectedRemote={context.selectedRemote}
                unfilteredRemoteCount={context.unfilteredRemoteCount}
                onAdd={() => addModelBinding(managingCategory)}
                onChangeDraft={(patch) => updateAddDraft(managingCategory, patch)}
                onChangeFunctionTag={(functionTag) =>
                  changeFunctionTag(managingCategory, functionTag)
                }
                onClose={() => {
                  setManagingCategory('');
                  setManagingProviderScopeId('');
                }}
                onDelete={deleteModelBinding}
                onDetail={(model) => setDetailModelId(model.id)}
                onSelectRemote={(remoteModelId) =>
                  selectRemoteModel(managingCategory, remoteModelId)
                }
                connectionBlockReason={(model) =>
                  modelConnectionBlockReason(
                    state.providers.find((provider) => provider.id === model.providerId),
                    state.providers.find((provider) => provider.id === model.providerId)
                      ?.secretPresence === 'stored',
                  )
                }
                connectionTests={currentModelConnectionTests}
                onTestConnection={(model) => void testModelConnection(model)}
                providerName={(providerId) => providerName(state, providerId)}
              />
            );
          })()
        : null}
      {detailModel ? (
        <ModelDetailDialog
          model={detailModel}
          onClose={() => setDetailModelId('')}
          onSave={(input) => updateModelBindingSettings(detailModel, input)}
          providerName={providerName(state, detailModel.providerId)}
          providerProfileId={
            state.providers.find((provider) => provider.id === detailModel.providerId)?.profileId
          }
          mutationsBlocked={mutationsBlocked}
        />
      ) : null}
    </section>
  );
}

function StatusPill({ label, value }: { label: string; value: number }) {
  return (
    <span className="status-pill">
      <small>{label}</small>
      <strong>{value}</strong>
    </span>
  );
}
