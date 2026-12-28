import { Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { fetchProviderModelListWithHostFallback } from './providerModelListHostFallback';
import { ensureWorkspaceNodeSession, hasWorkspaceNodeSession } from '../sessionBootstrap';
import {
  ApiSettingsStore,
  API_SECRET_INSTALL_STORAGE_KEY,
  API_SECRET_STORAGE_KEY,
  API_SECRET_V3_STORAGE_KEY,
  API_SETTINGS_STORAGE_KEY,
  defaultReasoningAuthStrategy,
  findModelCapabilityProfile,
  inferReasoningProtocolForProvider,
  isCustomReskinImageProfileId,
  pickRecommendedRemoteModelsForSlot,
  readLocalProviderFingerprints,
  reskinModelIssue,
  resolveSourceIdentity,
  suggestDistinctProviderName,
  supportsProviderImageExecution,
  type ApiSettingsState,
  type ImageOperationProfileId,
  type ModelInvocationAuthStrategy,
  type ProviderCardState,
  type ReasoningOperationProfileId,
  type SanitizedImportPreview,
  type ToolModelRecord,
} from '../../domain/api-settings';
import { IDRAW_PROVIDER_ID } from '../../domain/api-settings/idrawImageCatalog';
import { saveIdrawEnabledModels, type IdrawAccountStatus } from './idrawClient';
import { ProviderCard } from './ProviderCard';
import { ApiImportPreviewDialog, ApiToastRegion, ProviderDialog } from './ProviderDialogs';
import { CapabilityModelManagerDialog } from './ModelManagerDialogs';
import {
  FUNCTION_TAG_CAPABILITIES,
  clearSessionCredential,
  createModelListContract,
  createProviderDraft,
  downloadBlob,
  loadDiagnosticReason,
  modelDisplayName,
  providerIndexFailureToast,
  providerName,
  readImportFileText,
  safeUiErrorMessage,
  sanitizeProbeMessage,
  saveSessionCredential,
  visibleModelState,
  type ApiSettingsWorkbenchProps,
  type ApiToast,
  type ApiToastTone,
  type ProviderDialogDraft,
  type SupportedModelCategory,
} from './workbenchHelpers';

export interface EnhancedApiSettingsWorkbenchProps extends ApiSettingsWorkbenchProps {
  idrawStatus?: IdrawAccountStatus | null;
  activePrimaryImageKey?: string;
  activePrimaryVlmKey?: string;
  vlmMasterEnabled?: boolean;
  onToggleVlmMaster?: (enabled: boolean) => void;
  onPickPrimaryImageModel?: (providerId: string, remoteModelId: string, displayName: string) => void;
  onPickPrimaryVlmModel?: (providerId: string, localModelId: string, displayName: string) => void;
}

export function ApiSettingsWorkbench({
  initialCategory,
  idrawStatus,
  activePrimaryImageKey = '',
  activePrimaryVlmKey = '',
  vlmMasterEnabled = true,
  onToggleVlmMaster,
  onPickPrimaryImageModel,
  onPickPrimaryVlmModel,
  onSettingsChanged,
}: EnhancedApiSettingsWorkbenchProps) {
  const store = useMemo(() => new ApiSettingsStore(), []);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const initialLoad = useMemo(() => store.loadWithDiagnostic(), [store]);
  const [state, setState] = useState<ApiSettingsState>(() => initialLoad.state);
  const [loadDiagnostic, setLoadDiagnostic] = useState(() => initialLoad.diagnostic);
  const [fingerprints, setFingerprints] = useState<Record<string, string>>(() =>
    readLocalProviderFingerprints(initialLoad.state.providers.map((p) => p.id)),
  );

  const [providerDialogMode, setProviderDialogMode] = useState<'create' | 'edit' | ''>('');
  const [editingProviderId, setEditingProviderId] = useState('');
  const [providerDraft, setProviderDraft] = useState<ProviderDialogDraft>(createProviderDraft());
  const [providerDialogError, setProviderDialogError] = useState('');
  const [savingProvider, setSavingProvider] = useState(false);

  const [pullingProviderIds, setPullingProviderIds] = useState<Record<string, true>>({});
  const [managingCategory, setManagingCategory] = useState<SupportedModelCategory | ''>(
    initialCategory ?? '',
  );
  const [managingProviderFilter, setManagingProviderFilter] = useState<string>('all');
  const [confirmingDeleteProviderId, setConfirmingDeleteProviderId] = useState('');

  const [toast, setToast] = useState<ApiToast | null>(null);
  const toastIdRef = useRef(0);
  const [pendingImport, setPendingImport] = useState<{
    value: unknown;
    preview: SanitizedImportPreview;
  } | null>(null);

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

  const refreshFingerprints = (nextState: ApiSettingsState) => {
    setFingerprints(readLocalProviderFingerprints(nextState.providers.map((p) => p.id)));
  };

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      const secretKeyChanged = [
        API_SECRET_INSTALL_STORAGE_KEY,
        API_SECRET_V3_STORAGE_KEY,
        API_SECRET_STORAGE_KEY,
      ].includes(event.key ?? '');
      if (event.key !== API_SETTINGS_STORAGE_KEY && !secretKeyChanged) return;
      if (secretKeyChanged) {
        const loaded = store.loadWithDiagnostic();
        setState(loaded.state);
        setLoadDiagnostic(loaded.diagnostic);
        refreshFingerprints(loaded.state);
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

  const refresh = (next: ApiSettingsState) => {
    setState(next);
    setLoadDiagnostic(store.loadDiagnostic());
    refreshFingerprints(next);
    onSettingsChanged();
  };

  const reportMutationError = (error: unknown, fallbackMessage: string, providerId?: string) => {
    notify(safeUiErrorMessage(error, fallbackMessage), 'error', providerId);
    setLoadDiagnostic(store.loadDiagnostic());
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
          `将清理 ${preview.orphanSecretIds.length} 个未关联配置通道的本地 Key，是否继续？`,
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

  const openCreateDialog = (presetProfile: 'dmxapi' | 'gemini' = 'dmxapi') => {
    setProviderDialogError('');
    const baseDraft = createProviderDraft(undefined, presetProfile);
    const distinctName = suggestDistinctProviderName(
      presetProfile === 'gemini' ? 'Gemini 官方直连' : 'DMXAPI 中转',
      state.providers,
    );
    setProviderDraft({ ...baseDraft, name: distinctName });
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
    setSavingProvider(false);
    setProviderDraft(createProviderDraft());
  };

  const autoOnboardAndReactivateProvider = (
    latestState: ApiSettingsState,
    providerId: string,
  ): { nextState: ApiSettingsState; autoAddedNames: string[] } => {
    let working = store.reactivateProviderModels(latestState, providerId);
    const provider = working.providers.find((p) => p.id === providerId);
    const index = working.modelIndexes.find((idx) => idx.providerId === providerId);
    if (!provider || !provider.enabled || !index || !index.models.length) {
      return { nextState: working, autoAddedNames: [] };
    }
    const indexedIds = index.models.map((m) => m.remoteModelId);
    const autoAddedNames: string[] = [];

    const hasProviderImage = working.models.some(
      (m) => m.providerId === providerId && m.category === 'image',
    );
    if (!hasProviderImage && supportsProviderImageExecution(provider.profileId, provider.baseUrl)) {
      const compatibleIds = indexedIds.filter((id) => {
        if (reskinModelIssue(id) !== null) return false;
        if (provider.profileId === 'gemini') {
          const low = id.toLowerCase();
          return low.startsWith('gemini-') || low.includes('banana');
        }
        return true;
      });
      const recommendedImgIds = pickRecommendedRemoteModelsForSlot('reskin_image', compatibleIds, 1);
      const chosenImgId = recommendedImgIds[0] ?? compatibleIds[0];
      if (chosenImgId) {
        const displayName = findModelCapabilityProfile(chosenImgId)?.displayName || chosenImgId;
        try {
          working = store.addManualModel(working, {
            providerId,
            remoteModelId: chosenImgId,
            displayName,
            modelName: displayName,
            category: 'image',
            capabilities: FUNCTION_TAG_CAPABILITIES.image_edit,
            functionTag: 'image_edit',
            description: '',
          });
          autoAddedNames.push(displayName);
        } catch {
          // Ignore edge constraints
        }
      }
    }

    const hasAnyActiveVlm = working.models.some(
      (m) => m.category === 'reasoning_multimodal' && m.enabled,
    );
    if (!hasAnyActiveVlm) {
      const recommendedVlmIds = pickRecommendedRemoteModelsForSlot('vlm_analysis', indexedIds, 1);
      const chosenVlmId = recommendedVlmIds[0];
      if (chosenVlmId) {
        const prof = inferReasoningProtocolForProvider(chosenVlmId, provider.profileId);
        const auth = defaultReasoningAuthStrategy(prof, provider.profileId);
        try {
          working = store.addManualModel(working, {
            providerId,
            remoteModelId: chosenVlmId,
            displayName: chosenVlmId,
            modelName: chosenVlmId,
            category: 'reasoning_multimodal',
            capabilities: FUNCTION_TAG_CAPABILITIES.reasoning,
            functionTag: 'reasoning',
            operationProfileId: prof,
            authStrategy: auth,
            description: '',
          });
          autoAddedNames.push(chosenVlmId);
        } catch {
          // Ignore
        }
      }
    }

    return { nextState: working, autoAddedNames };
  };

  const pullProviderModels = async (
    provider: ProviderCardState,
    options?: { silentStart?: boolean; autoOnboard?: boolean },
  ) => {
    if (mutationsBlocked) {
      notify('API 配置当前处于故障阻断状态，请先重试读取或执行恢复。', 'warning', provider.id);
      return;
    }
    setPullingProviderIds((current) => ({ ...current, [provider.id]: true }));
    try {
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
      let next = store.load();

      if (result.status === 'ready') {
        const onboarded = autoOnboardAndReactivateProvider(next, provider.id);
        next = onboarded.nextState;
        refresh(next);
        const indexedCount =
          next.providers.find((item) => item.id === provider.id)?.remoteModelCount ?? 0;
        if (options?.autoOnboard && onboarded.autoAddedNames.length > 0) {
          notify(
            `「${provider.name}」已连接，自动启用：${onboarded.autoAddedNames.join('、')}`,
            'success',
            provider.id,
          );
        } else {
          notify(
            indexedCount > 0
              ? `「${provider.name}」已同步 ${indexedCount} 款模型`
              : '模型列表已更新，但未返回可用模型',
            'success',
            provider.id,
          );
        }
      } else if (result.status === 'cancelled') {
        refresh(next);
        if (!options?.silentStart) notify('模型同步已取消。', 'warning', provider.id);
      } else {
        refresh(next);
        const indexedCount =
          next.providers.find((item) => item.id === provider.id)?.remoteModelCount ?? 0;
        notify(
          providerIndexFailureToast(provider, indexedCount, result.message, result.errorCode),
          'error',
          provider.id,
        );
      }
    } catch (error) {
      const latest = store.load();
      refresh(latest);
      notify(
        providerIndexFailureToast(
          provider,
          latest.providers.find((item) => item.id === provider.id)?.remoteModelCount ?? 0,
          error instanceof Error ? error.message : undefined,
        ),
        'error',
        provider.id,
      );
    } finally {
      setPullingProviderIds((current) => {
        if (!current[provider.id]) return current;
        const copy = { ...current };
        delete copy[provider.id];
        return copy;
      });
    }
  };

  const saveProviderDialog = async () => {
    if (mutationsBlocked || savingProvider) {
      setProviderDialogError('配置当前不可保存，请关闭弹窗后重试。');
      return;
    }
    setProviderDialogError('');
    setSavingProvider(true);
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
      const isEdit = providerDialogMode === 'edit' && Boolean(editingProviderId);
      const next = isEdit
        ? store.updateProvider(state, editingProviderId, input)
        : store.addProvider(state, input);
      const providerId = isEdit
        ? editingProviderId
        : (next.providers[next.providers.length - 1]?.id ?? '');
      const savedProvider = next.providers.find((p) => p.id === providerId);

      refresh(next);

      if (
        credentialDraft &&
        providerId &&
        hasWorkspaceNodeSession() &&
        (await ensureWorkspaceNodeSession())
      ) {
        try {
          await saveSessionCredential(providerId, credentialDraft);
        } catch {
          // Host sync will retry via ApiSettingsPage synchronize()
        }
      }

      closeProviderDialog();

      if (savedProvider && savedProvider.enabled && savedProvider.apiKeyStored) {
        notify(`已保存「${savedProvider.name}」，正在同步模型…`, 'info', providerId);
        void pullProviderModels(savedProvider, { silentStart: true, autoOnboard: true });
      } else {
        notify(
          isEdit ? `「${savedProvider?.name ?? '通道'}」已保存。` : '通道已添加，填入 Key 后即可同步模型。',
          'success',
          providerId || undefined,
        );
      }
    } catch (error) {
      setSavingProvider(false);
      setProviderDialogError(safeUiErrorMessage(error, '配置保存失败，原配置未改变。'));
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
        setProviderDraft((current) => ({ ...current, apiKeyDraft: '' }));
      },
    );
    if (cleared && hasWorkspaceNodeSession() && (await ensureWorkspaceNodeSession())) {
      try {
        await clearSessionCredential(editingProviderId);
      } catch (error) {
        notify(
          safeUiErrorMessage(error, '浏览器 Key 已清除，但当前会话 Key 清除失败。'),
          'warning',
          editingProviderId,
        );
      }
    }
  };

  const deleteProvider = (provider: ProviderCardState) => {
    if (mutationsBlocked) return;
    runStateMutation(
      () => store.deleteProvider(state, provider.id),
      '通道删除失败，原配置未改变。',
      () => {
        setConfirmingDeleteProviderId('');
        void clearSessionCredential(provider.id).catch(() => undefined);
      },
      provider.id,
    );
  };

  const deleteModelBinding = (model: ToolModelRecord) => {
    if (mutationsBlocked) return;
    runStateMutation(() => store.deleteModelBinding(state, model.id), '移除模型失败。');
  };

  const toggleCatalogModel = (
    category: SupportedModelCategory,
    input: {
      providerId: string;
      remoteModelId: string;
      displayName: string;
      enable: boolean;
    },
  ) => {
    if (mutationsBlocked) return;
    const lowerTarget = input.remoteModelId.trim().toLowerCase();
    const existingMatches = state.models.filter(
      (m) =>
        m.category === category &&
        m.providerId === input.providerId &&
        m.remoteModelId.trim().toLowerCase() === lowerTarget,
    );

    if (!input.enable) {
      if (!existingMatches.length) return;
      runStateMutation(() => {
        let working = state;
        for (const m of existingMatches) {
          working = store.deleteModelBinding(working, m.id);
        }
        return working;
      }, '取消启用模型失败。');
      return;
    }

    if (existingMatches.length > 0) {
      runStateMutation(
        () => store.activateModel(state, existingMatches[0].id, true),
        '启用模型失败。',
      );
      return;
    }

    const provider = state.providers.find((p) => p.id === input.providerId);
    if (!provider) return;

    const ok = runStateMutation(() => {
      if (category === 'image') {
        return store.addManualModel(state, {
          providerId: provider.id,
          remoteModelId: input.remoteModelId,
          displayName: input.displayName,
          modelName: input.displayName,
          category: 'image',
          capabilities: FUNCTION_TAG_CAPABILITIES.image_edit,
          functionTag: 'image_edit',
          description: '',
        });
      }
      const prof = inferReasoningProtocolForProvider(input.remoteModelId, provider.profileId);
      const auth = defaultReasoningAuthStrategy(prof, provider.profileId);
      return store.addManualModel(state, {
        providerId: provider.id,
        remoteModelId: input.remoteModelId,
        displayName: input.displayName,
        modelName: input.displayName,
        category: 'reasoning_multimodal',
        capabilities: FUNCTION_TAG_CAPABILITIES.reasoning,
        functionTag: 'reasoning',
        operationProfileId: prof,
        authStrategy: auth,
        description: '',
      });
    }, '启用模型失败。');

    if (ok && category === 'image' && !activePrimaryImageKey) {
      onPickPrimaryImageModel?.(provider.id, input.remoteModelId, input.displayName);
    }
  };

  const addCustomMappedModel = (
    category: SupportedModelCategory,
    input: {
      providerId: string;
      remoteModelId: string;
      displayName: string;
      imageOperationProfileId?: ImageOperationProfileId;
      reasoningOperationProfileId?: ReasoningOperationProfileId;
      authStrategy?: ModelInvocationAuthStrategy;
    },
  ): boolean => {
    if (mutationsBlocked) return false;
    const provider = state.providers.find((p) => p.id === input.providerId);
    if (!provider) return false;
    const lowerTarget = input.remoteModelId.trim().toLowerCase();

    let addedModelId = '';
    const ok = runStateMutation(() => {
      let working = state;
      for (const old of working.models.filter(
        (m) =>
          m.category === category &&
          m.providerId === provider.id &&
          m.remoteModelId.trim().toLowerCase() === lowerTarget,
      )) {
        working = store.deleteModelBinding(working, old.id);
      }

      if (category === 'image') {
        const next = store.addManualModel(working, {
          providerId: provider.id,
          remoteModelId: input.remoteModelId,
          displayName: input.displayName,
          modelName: input.displayName,
          category: 'image',
          capabilities: FUNCTION_TAG_CAPABILITIES.image_edit,
          functionTag: 'image_edit',
          imageOperationProfileId: input.imageOperationProfileId,
          description: '',
        });
        addedModelId =
          next.models.find(
            (m) =>
              m.category === 'image' &&
              m.providerId === provider.id &&
              m.remoteModelId.trim().toLowerCase() === lowerTarget,
          )?.id ?? '';
        return next;
      }

      const prof =
        input.reasoningOperationProfileId ??
        inferReasoningProtocolForProvider(input.remoteModelId, provider.profileId);
      const auth = input.authStrategy ?? defaultReasoningAuthStrategy(prof, provider.profileId);
      const next = store.addManualModel(working, {
        providerId: provider.id,
        remoteModelId: input.remoteModelId,
        displayName: input.displayName,
        modelName: input.displayName,
        category: 'reasoning_multimodal',
        capabilities: FUNCTION_TAG_CAPABILITIES.reasoning,
        functionTag: 'reasoning',
        operationProfileId: prof,
        authStrategy: auth,
        description: '',
      });
      addedModelId =
        next.models.find(
          (m) =>
            m.category === 'reasoning_multimodal' &&
            m.providerId === provider.id &&
            m.remoteModelId.trim().toLowerCase() === lowerTarget,
        )?.id ?? '';
      return next;
    }, '自定义型号接入失败。');

    if (ok) {
      notify(`已接入「${input.displayName}」（${provider.name}）`, 'success', provider.id);
      if (category === 'image') {
        onPickPrimaryImageModel?.(provider.id, input.remoteModelId, input.displayName);
      } else if (addedModelId) {
        onPickPrimaryVlmModel?.(provider.id, addedModelId, input.displayName);
      }
    }
    return ok;
  };

  const exportConfig = () => {
    try {
      const sanitized = store.exportSanitizedConfig(state);
      const blob = new Blob([JSON.stringify(sanitized, null, 2)], {
        type: 'application/json',
      });
      downloadBlob(blob, 'spine-studio-api-template.sanitized.json');
      notify('已导出脱敏配置模板（不含个人 API Key）。', 'success');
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
    } catch (error) {
      notify(safeUiErrorMessage(error, '配置模板导入失败。'), 'error');
    }
  };

  const confirmPendingImport = () => {
    if (mutationsBlocked || !pendingImport) return;
    try {
      const next = store.importSanitizedConfig(pendingImport.value);
      refresh(next);
      setPendingImport(null);
      notify('模板已导入，点击通道「填写 Key」即可启用。', 'success');
    } catch (error) {
      notify(safeUiErrorMessage(error, '配置导入失败，原配置未改变。'), 'error');
    }
  };

  const openAddModelModal = (category: SupportedModelCategory, providerFilter = 'all') => {
    setManagingProviderFilter(providerFilter);
    setManagingCategory(category);
  };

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

  // Deduplicated external models per category
  const externalImageModels = useMemo(() => {
    const seen = new Set<string>();
    return state.models.filter((m) => {
      if (m.category !== 'image') return false;
      const k = `${m.providerId}::${m.remoteModelId.trim().toLowerCase()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [state.models]);

  const externalVlmModels = useMemo(() => {
    const seen = new Set<string>();
    return state.models.filter((m) => {
      if (m.category !== 'reasoning_multimodal') return false;
      const k = `${m.providerId}::${m.remoteModelId.trim().toLowerCase()}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [state.models]);

  const idrawReadyModels = useMemo(
    () =>
      idrawStatus?.loggedIn
        ? (idrawStatus.models ?? []).filter((m) => m.ready && !m.disabledOnServer && m.enabled)
        : [],
    [idrawStatus],
  );

  const disableIdrawModel = async (remoteModelId: string, displayName: string) => {
    if (!idrawStatus) return;
    const nextIds = idrawStatus.enabledModelIds.filter((id) => id !== remoteModelId);
    const res = await saveIdrawEnabledModels(nextIds);
    if (!res.ok) {
      notify(res.message, 'error');
      return;
    }
    notify(`已移出小绘模型「${displayName}」（可在上方「管理模型」重新启用）`, 'info');
    onSettingsChanged();
  };

  // Unified image rows (iDraw enabled when logged in + external API enabled)
  const imageRows = useMemo(() => {
    const rows: Array<{
      rowKey: string;
      selectionKey: string;
      providerId: string;
      remoteModelId: string;
      displayName: string;
      sourceKind: 'idraw' | 'official' | 'relay' | 'custom';
      sourceText: string;
      builtin: boolean;
      selectable: boolean;
      warnNote?: string;
      record?: ToolModelRecord;
    }> = [];

    for (const m of idrawReadyModels) {
      const refNote = m.maxReferenceCount > 0 && m.maxReferenceCount < 4
        ? `最多 ${m.maxReferenceCount} 图`
        : undefined;
      rows.push({
        rowKey: `idraw::${m.remoteModelId}`,
        selectionKey: `${IDRAW_PROVIDER_ID}/${m.remoteModelId}`,
        providerId: IDRAW_PROVIDER_ID,
        remoteModelId: m.remoteModelId,
        displayName: m.displayName,
        sourceKind: 'idraw',
        sourceText: idrawStatus?.account ? `公司小绘 · ${idrawStatus.account}` : '公司小绘',
        builtin: true,
        selectable: true,
        warnNote: refNote,
      });
    }

    for (const model of externalImageModels) {
      const prov = state.providers.find((p) => p.id === model.providerId);
      const displayState = visibleModelState(prov, model);
      const idMeta = resolveSourceIdentity({
        providerId: model.providerId,
        providerName: prov?.name ?? providerName(state, model.providerId),
        providerProfileId: prov?.profileId,
        baseUrl: prov?.baseUrl,
        fingerprints,
      });
      const isCustomImage =
        reskinModelIssue(model.remoteModelId) !== null &&
        isCustomReskinImageProfileId(model.operation?.profileId);
      const issue = !isCustomImage ? reskinModelIssue(model.remoteModelId) : null;
      const selectable = displayState.key === 'active' && !issue;
      rows.push({
        rowKey: model.id,
        selectionKey: `${model.providerId}/${model.remoteModelId}`,
        providerId: model.providerId,
        remoteModelId: model.remoteModelId,
        displayName: modelDisplayName(model),
        sourceKind: idMeta.kind,
        sourceText: `${idMeta.alias}${idMeta.credentialHint ? ` (${idMeta.credentialHint})` : ''}`,
        builtin: false,
        selectable,
        warnNote: !selectable ? (issue || displayState.label) : undefined,
        record: model,
      });
    }

    return rows;
  }, [idrawReadyModels, idrawStatus?.account, externalImageModels, state, fingerprints]);

  const vlmRows = useMemo(() => {
    return externalVlmModels.map((model) => {
      const prov = state.providers.find((p) => p.id === model.providerId);
      const displayState = visibleModelState(prov, model);
      const idMeta = resolveSourceIdentity({
        providerId: model.providerId,
        providerName: prov?.name ?? providerName(state, model.providerId),
        providerProfileId: prov?.profileId,
        baseUrl: prov?.baseUrl,
        fingerprints,
      });
      const selectable = displayState.key === 'active';
      return {
        rowKey: model.id,
        selectionKey: `${model.providerId}:${model.id}`,
        providerId: model.providerId,
        localModelId: model.id,
        remoteModelId: model.remoteModelId,
        displayName: modelDisplayName(model),
        sourceKind: idMeta.kind,
        sourceText: `${idMeta.alias}${idMeta.credentialHint ? ` (${idMeta.credentialHint})` : ''}`,
        selectable,
        warnNote: !selectable ? displayState.label : undefined,
        record: model,
      };
    });
  }, [externalVlmModels, state, fingerprints]);

  const effectivePrimaryImageKey = useMemo(() => {
    const selectable = imageRows.filter((r) => r.selectable);
    if (selectable.some((r) => r.selectionKey === activePrimaryImageKey)) {
      return activePrimaryImageKey;
    }
    return selectable[0]?.selectionKey ?? '';
  }, [imageRows, activePrimaryImageKey]);

  const effectivePrimaryVlmKey = useMemo(() => {
    const selectable = vlmRows.filter((r) => r.selectable);
    const exact = selectable.find(
      (r) => r.selectionKey === activePrimaryVlmKey || r.remoteModelId === activePrimaryVlmKey,
    );
    return exact?.selectionKey ?? selectable[0]?.selectionKey ?? '';
  }, [vlmRows, activePrimaryVlmKey]);

  return (
    <div className="st-workbench-clean" aria-label="API 通道与模型管理">
      {toast ? <ApiToastRegion toast={toast} /> : null}

      {showLoadDiagnostic ? (
        <div
          className={`api-settings-diagnostic is-${loadDiagnostic.status}`}
          role={loadDiagnostic.status === 'failed' ? 'alert' : 'status'}
          aria-label="API 配置加载诊断"
        >
          <strong>
            {loadDiagnostic.status === 'failed' ? 'API 配置读取受阻' : 'API 配置提示'}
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
                  refreshFingerprints(retried.state);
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
                      window.confirm('安全重建会重置非敏感配置列表（本地保存的 Key 默认保留），是否继续？'),
                    );
                    if (rebuilt.ok) {
                      setState(rebuilt.state);
                      setLoadDiagnostic(rebuilt.diagnostic);
                      refreshFingerprints(rebuilt.state);
                      notify('已安全重建配置。', 'success');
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
                  refresh(loaded.state);
                  setLoadDiagnostic(loaded.diagnostic);
                }}
              >
                重新加载配置
              </button>
            </span>
          ) : loadDiagnostic.code === 'vault_mismatch' ? (
            <span className="api-settings-diagnostic-actions">
              <button className="text-action danger-link" type="button" onClick={clearOrphanSecrets}>
                清理未关联的旧 Key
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

      {/* LAYER 2: API Channels (Clean Flat List) */}
      <section className="st-flat-section" aria-label="API 通道">
        <header className="st-sec-bar">
          <div className="st-sec-title-group">
            <h2>API 通道</h2>
            <span className="st-sec-caption">支持生图与 VLM 视觉审稿</span>
          </div>

          <div className="st-sec-actions">
            <button
              className="st-quiet-btn"
              type="button"
              title="导入同事分享的脱敏通道模板"
              onClick={() => importInputRef.current?.click()}
            >
              导入
            </button>
            <input
              ref={importInputRef}
              aria-label="导入脱敏配置文件"
              className="sr-only"
              type="file"
              accept="application/json,.json"
              onChange={(event) => void importConfig(event)}
            />
            {state.providers.length > 0 && (
              <button
                className="st-quiet-btn"
                type="button"
                title="导出脱敏通道模板（不含个人 Key）"
                disabled={mutationsBlocked}
                onClick={exportConfig}
              >
                导出
              </button>
            )}
            <button
              className="st-outline-btn"
              type="button"
              aria-label="添加 API 通道"
              disabled={mutationsBlocked}
              onClick={() => openCreateDialog('dmxapi')}
            >
              <Plus size={13} />
              <span>添加通道</span>
            </button>
          </div>
        </header>

        <div className="st-list-card" aria-label="已配置的 API 通道列表">
          {state.providers.length ? (
            state.providers.map((provider) => (
              <ProviderCard
                key={provider.id}
                provider={provider}
                keyFingerprint={fingerprints[provider.id]}
                isConfirmingDelete={confirmingDeleteProviderId === provider.id}
                isPulling={Boolean(pullingProviderIds[provider.id])}
                mutationsBlocked={mutationsBlocked}
                onCancelDelete={() => setConfirmingDeleteProviderId('')}
                onDelete={() => deleteProvider(provider)}
                onEdit={() => openEditDialog(provider)}
                onPull={() => void pullProviderModels(provider, { autoOnboard: true })}
                onRequestDelete={() => setConfirmingDeleteProviderId(provider.id)}
                onToggle={() => {
                  if (!mutationsBlocked) {
                    runStateMutation(
                      () => store.setProviderEnabled(state, provider.id, !provider.enabled),
                      '通道状态更新失败。',
                      undefined,
                      provider.id,
                    );
                  }
                }}
              />
            ))
          ) : (
            <div className="st-list-empty">
              <span>暂未添加外部 API 通道（已登录上方小绘时可直接生图换皮）</span>
              <button
                type="button"
                className="st-outline-btn"
                disabled={mutationsBlocked}
                onClick={() => openCreateDialog('dmxapi')}
              >
                <Plus size={13} />
                <span>添加 API 通道</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {/* LAYER 3: Image Models & AI VLM Review (Dual-Column Radio Lists) */}
      <section className="st-dual-panels" aria-label="生图与视觉审稿模型">
        {/* Left Column: Image Models */}
        <div className="st-flat-section" aria-label="生图模型">
          <header className="st-sec-bar">
            <div className="st-sec-title-group">
              <h2>生图模型</h2>
              <span className="st-count-pill">{imageRows.length}</span>
            </div>

            <button
              type="button"
              className="st-outline-btn"
              disabled={mutationsBlocked}
              onClick={() => openAddModelModal('image')}
            >
              <Plus size={13} />
              <span>添加模型</span>
            </button>
          </header>

          <div className="st-list-card" role="radiogroup" aria-label="默认生图模型选择">
            {imageRows.length > 0 ? (
              imageRows.map((row) => {
                const isSelected = row.selectable && effectivePrimaryImageKey === row.selectionKey;
                const pick = () => {
                  if (!row.selectable) return;
                  onPickPrimaryImageModel?.(row.providerId, row.remoteModelId, row.displayName);
                  notify(`默认生图模型已切换为 ${row.displayName}`, 'success');
                };
                return (
                  <div
                    key={row.rowKey}
                    role={row.selectable ? 'radio' : undefined}
                    aria-checked={row.selectable ? isSelected : undefined}
                    tabIndex={row.selectable ? 0 : undefined}
                    className={[
                      'st-model-row',
                      row.selectable ? 'is-selectable' : 'is-disabled',
                      isSelected ? 'is-selected' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={pick}
                    onKeyDown={(e) => {
                      if (row.selectable && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        pick();
                      }
                    }}
                  >
                    <div className="st-model-row-main">
                      <span
                        className="st-ui-radio"
                        data-checked={isSelected}
                        aria-hidden="true"
                      />
                      <div className="st-model-row-copy">
                        <div className="st-model-row-title">
                          <strong>{row.displayName}</strong>
                          {isSelected && <span className="st-default-label">默认</span>}
                        </div>
                        <div className="st-model-row-sub">
                          <span
                            className={`st-source-dot is-${row.sourceKind}`}
                            aria-hidden="true"
                          />
                          <span className="st-truncate">{row.sourceText}</span>
                          {row.warnNote && (
                            <span className="is-warn-text">· {row.warnNote}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="st-model-row-tail" onClick={(e) => e.stopPropagation()}>
                      {row.builtin ? (
                        <>
                          <span className="st-builtin-label">小绘</span>
                          <button
                            type="button"
                            className="st-mini-icon-btn is-danger-hover"
                            title="移出启用列表"
                            aria-label={`移出小绘模型${row.displayName}`}
                            onClick={() => void disableIdrawModel(row.remoteModelId, row.displayName)}
                          >
                            <X size={13} />
                          </button>
                        </>
                      ) : row.record ? (
                        <button
                          type="button"
                          className="st-mini-icon-btn is-danger-hover"
                          title="移出启用列表"
                          aria-label={`移除${row.displayName}`}
                          disabled={mutationsBlocked}
                          onClick={() => deleteModelBinding(row.record!)}
                        >
                          <X size={13} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="st-list-empty">
                <span>尚未启用生图模型</span>
                <button
                  type="button"
                  className="st-outline-btn"
                  disabled={mutationsBlocked}
                  onClick={() => openAddModelModal('image')}
                >
                  <Plus size={13} />
                  <span>从通道添加模型</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: AI Vision Review & Topology Analysis (VLM) */}
        <div className="st-flat-section" aria-label="AI 视觉审稿与拓扑分析 (VLM)">
          <header className="st-sec-bar">
            <div className="st-sec-title-group">
              <h2>AI 视觉审稿与拓扑分析 (VLM)</h2>
              {onToggleVlmMaster && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={vlmMasterEnabled}
                  aria-label="开启或关闭 AI 视觉审稿与拓扑分析"
                  title={vlmMasterEnabled ? '关闭自动视觉审稿' : '开启自动视觉审稿'}
                  className="st-ui-switch"
                  data-on={vlmMasterEnabled}
                  onClick={() => onToggleVlmMaster(!vlmMasterEnabled)}
                >
                  <span className="st-ui-switch-thumb" aria-hidden="true" />
                </button>
              )}
            </div>

            {vlmMasterEnabled && (
              <button
                type="button"
                className="st-outline-btn"
                disabled={mutationsBlocked}
                onClick={() => openAddModelModal('reasoning_multimodal')}
              >
                <Plus size={13} />
                <span>添加模型</span>
              </button>
            )}
          </header>

          <div className="st-list-card" role="radiogroup" aria-label="默认 VLM 模型选择">
            {!vlmMasterEnabled ? (
              <div className="st-list-quiet-note">
                自动视觉审稿已关闭，换皮将直接生成图像。
              </div>
            ) : vlmRows.length > 0 ? (
              vlmRows.map((row) => {
                const isSelected = row.selectable && effectivePrimaryVlmKey === row.selectionKey;
                const pick = () => {
                  if (!row.selectable) return;
                  onPickPrimaryVlmModel?.(row.providerId, row.localModelId, row.displayName);
                  notify(`默认 VLM 模型已切换为 ${row.displayName}`, 'success');
                };
                return (
                  <div
                    key={row.rowKey}
                    role={row.selectable ? 'radio' : undefined}
                    aria-checked={row.selectable ? isSelected : undefined}
                    tabIndex={row.selectable ? 0 : undefined}
                    className={[
                      'st-model-row',
                      row.selectable ? 'is-selectable' : 'is-disabled',
                      isSelected ? 'is-selected' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={pick}
                    onKeyDown={(e) => {
                      if (row.selectable && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        pick();
                      }
                    }}
                  >
                    <div className="st-model-row-main">
                      <span
                        className="st-ui-radio"
                        data-checked={isSelected}
                        aria-hidden="true"
                      />
                      <div className="st-model-row-copy">
                        <div className="st-model-row-title">
                          <strong>{row.displayName}</strong>
                          {isSelected && <span className="st-default-label">默认</span>}
                        </div>
                        <div className="st-model-row-sub">
                          <span
                            className={`st-source-dot is-${row.sourceKind}`}
                            aria-hidden="true"
                          />
                          <span className="st-truncate">{row.sourceText}</span>
                          {row.warnNote && (
                            <span className="is-warn-text">· {row.warnNote}</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="st-model-row-tail" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="st-mini-icon-btn is-danger-hover"
                        title="移出启用列表"
                        aria-label={`移除${row.displayName}`}
                        disabled={mutationsBlocked}
                        onClick={() => deleteModelBinding(row.record)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="st-list-empty">
                <span>暂未添加视觉审稿模型（可选）</span>
                <button
                  type="button"
                  className="st-outline-btn"
                  disabled={mutationsBlocked}
                  onClick={() => openAddModelModal('reasoning_multimodal')}
                >
                  <Plus size={13} />
                  <span>添加 VLM 模型</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </section>

      {providerDialogMode ? (
        <ProviderDialog
          error={providerDialogError}
          draft={providerDraft}
          existingProviders={state.providers}
          editingProviderId={editingProviderId}
          hasStoredSecret={Boolean(
            editingProviderId &&
              state.providers.find((provider) => provider.id === editingProviderId)?.apiKeyStored,
          )}
          mutationsBlocked={mutationsBlocked}
          isEdit={providerDialogMode === 'edit'}
          isSaving={savingProvider}
          onChange={setProviderDraft}
          onClearSecret={() => void clearEditingProviderSecret()}
          onClose={closeProviderDialog}
          onSave={() => void saveProviderDialog()}
        />
      ) : null}

      {managingCategory ? (
        <CapabilityModelManagerDialog
          category={managingCategory}
          initialProviderFilter={managingProviderFilter}
          providers={state.providers}
          modelIndexes={state.modelIndexes}
          enabledModels={state.models.filter((m) => m.category === managingCategory)}
          fingerprints={fingerprints}
          pullingProviderIds={pullingProviderIds}
          mutationsBlocked={mutationsBlocked}
          onClose={() => setManagingCategory('')}
          onRequestAddProvider={() => openCreateDialog('dmxapi')}
          onPullProvider={(prov) => void pullProviderModels(prov, { autoOnboard: false })}
          onToggleCatalogModel={(input) => toggleCatalogModel(managingCategory, input)}
          onAddCustomMappedModel={(input) => addCustomMappedModel(managingCategory, input)}
        />
      ) : null}
    </div>
  );
}
