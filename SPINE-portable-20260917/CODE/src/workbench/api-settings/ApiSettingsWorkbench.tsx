import {
  BrainCircuit,
  Boxes,
  ChevronDown,
  ChevronUp,
  Check,
  CheckCircle2,
  Download,
  DownloadCloud,
  Image as ImageIcon,
  KeyRound,
  List,
  Minus,
  Plus,
  Power,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { SecretInput } from './SecretInput';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import { fetchProviderModelListWithHostFallback } from './providerModelListHostFallback';
import { ensureWorkspaceNodeSession, hasWorkspaceNodeSession } from '../sessionBootstrap';
import {
  ApiSettingsStore,
  API_SECRET_INSTALL_STORAGE_KEY,
  API_SECRET_STORAGE_KEY,
  API_SECRET_V3_STORAGE_KEY,
  API_SETTINGS_STORAGE_KEY,
  AUDIO_OPERATION_PROFILE_LABELS,
  FUNCTION_TAG_LABELS,
  MODEL_AUTH_STRATEGY_LABELS,
  MODEL_CATEGORY_LABELS,
  PROVIDER_PROFILE_LABELS,
  REASONING_OPERATION_PROFILE_LABELS,
  VIDEO_OPERATION_PROFILE_LABELS,
  cloneModelListContract,
  audioOperationProfilesForModel,
  defaultAudioOperationProfileForModel,
  defaultReasoningAuthStrategy,
  defaultVideoOperationProfileForFunctionTag,
  findModelCapabilityProfile,
  isPlaceholderModelListBaseUrl,
  missingModelListContractInputs,
  modelListContractForProviderProfile,
  inferFunctionTagsForRemoteModel,
  providerVerificationFingerprint,
  reasoningAuthStrategiesForProfile,
  reasoningModelProtocolForRemoteModel,
  reasoningProtocolSummaryForProfile,
  reskinModelIssue,
  videoOperationForProfile,
  videoOperationProfilesForFunctionTag,
  remoteModelOptionSearchText,
  type ApiSettingsState,
  type ApiSettingsLoadDiagnostic,
  type AudioOperationProfileId,
  type ModelCapability,
  type ModelCategory,
  type ModelFunctionTag,
  type ModelInvocationAuthStrategy,
  type ModelListContract,
  type ProviderCardState,
  type ProviderProfileId,
  type ProviderRequestErrorCode,
  type ReasoningOperationProfileId,
  type VideoOperationProfileId,
  type RemoteModelOption,
  type ToolModelRecord,
  type SanitizedImportPreview,
} from '../../domain/api-settings';

interface ApiSettingsWorkbenchProps {
  initialCategory?: SupportedModelCategory;
  onSettingsChanged: () => void;
}

interface ProviderDialogDraft {
  name: string;
  baseUrl: string;
  apiKeyDraft: string;
  profileId: ProviderProfileId;
  modelListPath: string;
  modelsUrl: string;
  modelListUser: string;
}

interface AddModelDraft {
  providerId: string;
  search: string;
  remoteModelId: string;
  functionTag: ModelFunctionTag;
  modelName: string;
  featureNote: string;
  operationProfileId?: ReasoningOperationProfileId;
  videoOperationProfileId?: VideoOperationProfileId;
  audioOperationProfileId?: AudioOperationProfileId;
  authStrategy?: ModelInvocationAuthStrategy;
  reasoningProviderProfileId?: ProviderProfileId;
}

interface RemoteModelProviderGroup {
  provider: ProviderCardState;
  options: RemoteModelOption[];
}

interface ModelConnectionUiState {
  status: 'testing' | 'connected' | 'failed';
  message: string;
  providerFingerprint?: string;
  configRevision?: number;
  remoteModelId?: string;
}

interface ProviderConnectionUiState {
  status: 'testing' | 'passed' | 'failed' | 'cancelled';
  message: string;
}

type VisibleModelState = {
  key: 'active' | 'review' | 'pending' | 'disabled';
  label: '生效' | '待确认协议' | '未适配' | '未生效' | '停用';
};

function visibleModelState(
  provider: ProviderCardState | undefined,
  model: ToolModelRecord,
): VisibleModelState {
  // An image model's protocol cannot be confirmed by hand: the app either knows how to call it or not.
  if (model.requiresProtocolReview) return { key: 'review', label: model.category === 'image' ? '未适配' : '待确认协议' };
  if (!provider?.enabled) return { key: 'disabled', label: '停用' };
  if (model.enabled && model.activeForTools) return { key: 'active', label: '生效' };
  return { key: 'pending', label: '未生效' };
}

/** Whether one-click reskin can use an image model, in words; '' for other kinds of models. */
function reskinNote(category: ModelCategory, remoteModelId: string) {
  if (category !== 'image' || !remoteModelId.trim()) return '';
  const issue = reskinModelIssue(remoteModelId);
  return issue === null ? '可换皮' : `不能换皮：${issue}`;
}

type ApiToastTone = 'info' | 'success' | 'warning' | 'error';

interface ApiToast {
  id: number;
  message: string;
  tone: ApiToastTone;
  /** Provider-scoped feedback is rendered inside that card instead of a global viewport toast. */
  providerId?: string;
}

interface ModelGroupConnectionUiState {
  status: 'testing' | 'complete';
  successCount: number;
  failureCount: number;
  message: string;
  connectionIdentity: string;
}

type SupportedModelCategory = Extract<ModelCategory, 'reasoning_multimodal' | 'image'>;

const CATEGORY_ORDER: SupportedModelCategory[] = ['reasoning_multimodal', 'image'];
const SUPPORTED_CATEGORY_SET = new Set<ModelCategory>(CATEGORY_ORDER);

const CATEGORY_TONE: Record<ModelCategory, string> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  reasoning_multimodal: 'reasoning',
};

const REMOTE_CATEGORY_CONTEXT_LABELS: Record<ModelCategory, string> = {
  image: '图像类',
  video: '视频类',
  audio: '音频类',
  reasoning_multimodal: '推理类',
};

const FUNCTION_TAG_CATEGORY: Record<ModelFunctionTag, ModelCategory> = {
  text_to_image: 'image',
  image_edit: 'image',
  image_fusion: 'image',
  image_variation: 'image',
  text_to_video: 'video',
  image_to_video: 'video',
  first_last_frame_video: 'video',
  subject_control_video: 'video',
  multi_shot_image_video: 'video',
  reference_to_video: 'video',
  video_edit: 'video',
  video_extend: 'video',
  storyboard_grid_video: 'video',
  multi_subject_reference_video: 'video',
  music_generation: 'audio',
  lyric_generation: 'audio',
  reasoning: 'reasoning_multimodal',
};

const FUNCTION_TAGS_BY_CATEGORY: Record<ModelCategory, ModelFunctionTag[]> = {
  image: ['text_to_image', 'image_edit', 'image_fusion', 'image_variation'],
  video: [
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
  ],
  audio: ['music_generation', 'lyric_generation'],
  reasoning_multimodal: ['reasoning'],
};

const FUNCTION_TAG_CAPABILITIES: Record<ModelFunctionTag, ModelCapability[]> = {
  text_to_image: ['text_to_image', 'transparent'],
  image_edit: ['image_edit'],
  image_fusion: ['multi_image', 'image_to_image'],
  image_variation: ['image_to_image'],
  text_to_video: ['text_to_video'],
  image_to_video: ['image_to_video'],
  first_last_frame_video: ['first_last_frame_video', 'image_to_video'],
  subject_control_video: ['subject_control_video', 'image_to_video'],
  multi_shot_image_video: ['multi_shot_image_video', 'image_to_video'],
  reference_to_video: ['reference_to_video'],
  video_edit: ['video_edit'],
  video_extend: ['video_extend'],
  storyboard_grid_video: ['storyboard_grid_video'],
  multi_subject_reference_video: ['multi_subject_reference_video'],
  music_generation: ['music_generation', 'instrumental_music'],
  lyric_generation: ['lyric_generation'],
  reasoning: ['text_reasoning', 'prompt_optimize', 'structured_json'],
};

const EMPTY_DRAFT_BY_CATEGORY: Record<ModelCategory, AddModelDraft> = {
  image: createEmptyAddModelDraft('image'),
  video: createEmptyAddModelDraft('video'),
  audio: createEmptyAddModelDraft('audio'),
  reasoning_multimodal: createEmptyAddModelDraft('reasoning_multimodal'),
};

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

function ApiToastRegion({ toast }: { toast: ApiToast }) {
  return (
    <div
      className={`api-toast-region is-api-scoped is-${toast.tone}`}
      aria-live="polite"
      aria-atomic="true"
    >
      <p
        className="api-toast"
        role={toast.tone === 'error' ? 'alert' : 'status'}
        title={toast.message}
      >
        {toast.message}
      </p>
    </div>
  );
}

function ApiImportPreviewDialog({
  preview,
  mutationsBlocked,
  onClose,
  onConfirm,
}: {
  preview: SanitizedImportPreview;
  mutationsBlocked: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useApiDialogFocusTrap<HTMLDivElement>(onClose);
  return (
    <div
      ref={dialogRef}
      className="api-settings-import-preview"
      role="dialog"
      aria-modal="true"
      aria-label="脱敏配置导入预览"
      tabIndex={-1}
    >
      <strong>确认导入脱敏配置</strong>
      <span>
        将新增 {preview.added} 个停用 Provider、替换 {preview.replaced} 个、丢弃{' '}
        {preview.dropped} 个冲突绑定，并写入 {preview.modelBindings.length} 个模型绑定；Provider ID
        重映射 {preview.remappedProviderIds.length} 个，需要重新填写 Key {preview.needsKeyCount}{' '}
        个，过期绑定 {preview.staleBindingCount} 个。
      </span>
      <div>
        <button data-dialog-initial-focus className="secondary-action" type="button" onClick={onClose}>
          取消
        </button>
        <button
          className="api-primary-icon"
          type="button"
          disabled={mutationsBlocked}
          onClick={onConfirm}
        >
          <Check size={15} />
          <span>确认导入</span>
        </button>
      </div>
    </div>
  );
}

function ProviderCard({
  provider,
  providerModels,
  isPulling,
  isTestingConnection,
  connectionTest,
  isSelected,
  isConfirmingDelete,
  mutationsBlocked,
  onSelect,
  onPull,
  onTestConnection,
  onSetDefault,
  onToggle,
  onEdit,
  onManageModels,
  onManageAvailableModels,
  onRequestDelete,
  onDelete,
  onCancelDelete,
}: {
  provider: ProviderCardState;
  providerModels: ToolModelRecord[];
  isPulling: boolean;
  isTestingConnection: boolean;
  connectionTest?: ProviderConnectionUiState;
  isSelected: boolean;
  isConfirmingDelete: boolean;
  mutationsBlocked: boolean;
  onSelect: () => void;
  onPull: () => void;
  onTestConnection: () => void;
  onSetDefault: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onManageModels: () => void;
  onManageAvailableModels: () => void;
  onRequestDelete: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
}) {
  const status = providerHealthStatus(
    provider,
    providerModels,
    connectionTest,
    isTestingConnection,
  );
  const pullBlockReason = providerPullBlockReason(provider, isPulling);
  const modelCountState = providerModelCountState(provider, isPulling);
  return (
    <article
      className={`provider-strip-card ${provider.isDefault ? 'is-default' : ''} ${
        isSelected ? 'is-selected' : ''
      } ${provider.enabled ? '' : 'is-disabled'} ${status.className}`}
      aria-label={`${provider.name}中转站`}
      data-status={status.badgeClass.replace(/^is-/, '')}
      title={status.title}
    >
      <div className="provider-card-heading">
        <button
          className="provider-card-main"
          type="button"
          aria-label={`选择${provider.name}中转站`}
          onClick={onSelect}
        >
          <span className="provider-card-check">
            <KeyRound size={14} />
          </span>
          <span className="provider-card-copy">
            <strong>{provider.name}</strong>
            <small title={provider.baseUrl}>{provider.baseUrl || '未填写地址'}</small>
          </span>
        </button>
        <div className="provider-card-top-status" aria-label={`${provider.name}状态`}>
          <span
            className={`provider-status-light ${status.badgeClass}`}
            role="img"
            tabIndex={0}
            aria-label={status.label}
          >
            <span className="status-dot" aria-hidden="true" />
          </span>
        </div>
      </div>
      <div className="provider-card-metrics">
        <span className={`provider-state-badge ${provider.apiKeyStored ? 'is-key' : 'is-warning'}`}>
          {provider.apiKeyStored ? 'Vault 已保存' : '缺少 Key'}
        </span>
        {provider.isDefault ? <span className="provider-state-badge is-default">默认</span> : null}
        <button
          className="provider-model-count"
          type="button"
          title={`${modelCountState.title}；点击查看远端模型索引`}
          aria-label={`${provider.name}远端模型索引，${provider.remoteModelCount} 个`}
          disabled={mutationsBlocked}
          onClick={onManageModels}
        >
          <Boxes className="provider-model-count-icon" size={13} aria-hidden="true" />
          <strong>{provider.remoteModelCount}</strong>
        </button>
      </div>
      <div className="provider-card-actions">
        <button
          className="provider-card-action"
          type="button"
          title={isTestingConnection ? '正在测速' : '测速（只测试连接，不发起生成）'}
          aria-label={`${provider.name}测试连接`}
          disabled={
            mutationsBlocked ||
            isTestingConnection ||
            isPulling ||
            Boolean(providerPullBlockReason(provider, false))
          }
          onClick={onTestConnection}
        >
          <Wifi size={16} aria-hidden="true" />
          <span className="sr-only">测速</span>
        </button>
        <button
          className="provider-card-action"
          type="button"
          title={pullBlockReason || '拉取模型'}
          aria-label={`${provider.name}拉取模型`}
          disabled={mutationsBlocked || isPulling || isTestingConnection || Boolean(pullBlockReason)}
          onClick={onPull}
        >
          <DownloadCloud size={16} aria-hidden="true" />
          <span className="sr-only">拉取模型</span>
        </button>
        <button
          className="provider-card-action"
          type="button"
          title={provider.isDefault ? '当前默认中转站' : '设为默认中转站'}
          aria-label={
            provider.isDefault ? `${provider.name}默认中转站` : `设${provider.name}为默认`
          }
          disabled={mutationsBlocked || provider.isDefault || !provider.enabled}
          onClick={onSetDefault}
        >
          <Check size={16} aria-hidden="true" />
          <span className="sr-only">{provider.isDefault ? '默认中转站' : '设为默认'}</span>
        </button>
        <button
          className="provider-card-action"
          type="button"
          title="修改配置"
          aria-label={`修改中转站：${provider.name}`}
          disabled={mutationsBlocked}
          onClick={onEdit}
        >
          <Settings2 size={16} aria-hidden="true" />
          <span className="sr-only">修改配置</span>
        </button>
        <button
          className="provider-card-action"
          type="button"
          title="管理可供四类能力模块选择的模型"
          aria-label={`管理${provider.name}可用模型`}
          disabled={mutationsBlocked}
          onClick={onManageAvailableModels}
        >
          <List size={16} aria-hidden="true" />
          <span className="sr-only">可用模型</span>
        </button>
        <button
          className="provider-card-action"
          type="button"
          title={provider.enabled ? '停用中转站' : '启用中转站'}
          aria-label={provider.enabled ? `停用${provider.name}` : `启用${provider.name}`}
          disabled={mutationsBlocked}
          onClick={onToggle}
        >
          <Power size={16} aria-hidden="true" />
          <span className="sr-only">{provider.enabled ? '停用中转站' : '启用中转站'}</span>
        </button>
        <button
          className="provider-card-action is-danger"
          type="button"
          title="删除中转站"
          aria-label={`删除${provider.name}中转站`}
          disabled={mutationsBlocked}
          onClick={onRequestDelete}
        >
          <Trash2 size={16} aria-hidden="true" />
          <span className="sr-only">删除中转站</span>
        </button>
      </div>
      {isConfirmingDelete ? (
        <div
          className="provider-delete-confirm"
          role="group"
          aria-label={`${provider.name}删除确认`}
        >
          <span>删除?</span>
          <button
            className="confirm-icon-action is-danger"
            type="button"
            title="确认删除"
            aria-label="确认删除中转站"
            disabled={mutationsBlocked}
            onClick={onDelete}
          >
            <Check size={13} />
            <span className="sr-only">确认删除</span>
          </button>
          <button
            className="confirm-icon-action"
            type="button"
            title="取消删除"
            aria-label="取消删除中转站"
            onClick={onCancelDelete}
          >
            <X size={13} />
            <span className="sr-only">取消删除</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

function providerModelCountState(provider: ProviderCardState, isPulling = false) {
  const count = provider.remoteModelCount;
  const hasIndexedModels = count > 0;
  const isFailed =
    provider.modelIndexState === 'failed' ||
    provider.modelIndexState === 'stale' ||
    provider.modelIndexStatus === 'failed';

  if (!provider.enabled) {
    return {
      className: 'is-muted',
      label: hasIndexedModels ? '历史索引' : '已停用',
      title: hasIndexedModels
        ? `中转站已停用，保留 ${count} 个历史模型索引`
        : '中转站已停用，暂无模型索引',
    };
  }

  if (
    isPulling ||
    provider.modelIndexState === 'syncing' ||
    provider.modelIndexStatus === 'loading'
  ) {
    return {
      className: 'is-loading',
      label: '拉取中',
      title: '正在拉取模型索引',
    };
  }

  if (isFailed) {
    return {
      className: hasIndexedModels ? 'is-stale' : 'is-failed',
      label: hasIndexedModels ? '上次索引' : '拉取失败',
      title: hasIndexedModels
        ? `拉取失败，保留 ${count} 个模型索引`
        : providerFailureSummary(provider.probeMessage),
    };
  }

  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      className: 'is-warning',
      label: hasIndexedModels ? '历史索引' : '待补全',
      title: hasIndexedModels
        ? `配置待补全，保留 ${count} 个历史模型索引`
        : '配置待补全，暂无模型索引',
    };
  }

  if (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready') {
    return {
      className: hasIndexedModels ? 'is-ready' : 'is-idle',
      label: hasIndexedModels ? '模型' : '空索引',
      title: hasIndexedModels
        ? `当前已建立 ${count} 个模型索引`
        : '模型索引已更新，但没有解析到模型',
    };
  }

  if (hasIndexedModels) {
    return {
      className: 'is-stale',
      label: '历史索引',
      title: `配置已变化或尚未复核，保留 ${count} 个历史模型索引`,
    };
  }

  return {
    className: 'is-idle',
    label: '未拉取',
    title: '等待拉取模型索引',
  };
}

function providerHealthStatus(
  provider: ProviderCardState,
  providerModels: ToolModelRecord[],
  connectionTest?: ProviderConnectionUiState,
  isTestingConnection = false,
) {
  if (!provider.enabled) {
    return {
      label: '已停用',
      title: '中转站已停用',
      className: 'is-status-disabled',
      badgeClass: 'is-disabled',
    };
  }

  const effectiveConnectionState =
    connectionTest?.status === 'failed'
      ? 'failed'
      : connectionTest?.status === 'passed'
        ? 'passed'
        : connectionTest?.status === 'cancelled'
          ? 'cancelled'
          : provider.connectionState;
  if (
    isTestingConnection ||
    connectionTest?.status === 'testing' ||
    effectiveConnectionState === 'running'
  ) {
    return {
      label: '正在测速',
      title: '正在测试中转站连接',
      className: 'is-loading',
      badgeClass: 'is-loading',
    };
  }

  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) {
    return {
      label: '地址不可用',
      title: '当前仍是示例地址，无法建立连接',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (effectiveConnectionState === 'failed') {
    const detail = sanitizeProbeMessage(
      connectionTest?.message || provider.probeMessage || '',
    ).trim();
    return {
      label: '连接失败',
      title: detail ? `连接失败：${detail}` : '中转站连接失败，请重试测速',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (effectiveConnectionState === 'passed') {
    const usableCount = providerModels.filter(
      (model) => model.enabled && model.activeForTools && !model.requiresProtocolReview,
    ).length;
    const totalCount = providerModels.length;
    const indexUnavailable =
      provider.modelIndexState === 'stale' ||
      provider.modelIndexState === 'failed' ||
      provider.modelIndexStatus === 'failed';
    const majorityUsable = totalCount > 0 && usableCount > totalCount / 2;
    // A freshly pulled Provider normally has a remote index before the user
    // chooses capability bindings.  Counting only state.models made a
    // successful 565-model connection permanently yellow (0/0 configured
    // bindings), even though the remote index was ready.  Keep the two facts
    // separate: green means the connection and remote index are usable; once
    // bindings exist, the majority rule additionally reflects their exposure
    // to the four capability lanes.  A stale/failed index remains yellow when
    // there are no usable bindings, but it must not suppress green evidence
    // from already-configured usable bindings.
    const remoteIndexUsable =
      totalCount === 0 &&
      provider.remoteModelCount > 0 &&
      !indexUnavailable &&
      (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready');
    if (majorityUsable || remoteIndexUsable) {
      return {
        label:
          totalCount > 0
            ? `已连通，${usableCount}/${totalCount} 个模型可用`
            : '已连通，模型索引可用',
        title:
          totalCount > 0
            ? `连接正常；${totalCount} 个已配置模型中有 ${usableCount} 个可供能力模块选择`
            : `连接正常；远端模型索引包含 ${provider.remoteModelCount} 个模型，可继续配置能力模块`,
        className: 'is-ready',
        badgeClass: 'is-ready',
      };
    }
    return {
      label: '已连通，模型大多不可用',
      title:
        totalCount > 0
          ? `连接正常；${usableCount}/${totalCount} 个已配置模型可供能力模块选择`
          : '连接正常；还没有把远端模型加入四类能力模块',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  if (effectiveConnectionState === 'stale' || effectiveConnectionState === 'cancelled') {
    return {
      label: '需要重新测速',
      title: '连接结果已过期，请重新测速',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  if (provider.modelIndexState === 'failed' || provider.modelIndexStatus === 'failed') {
    return {
      label: '连接失败',
      title: '模型列表服务不可达；请重新测速确认连接后重试',
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }

  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      label: '配置未完成',
      title: '请先补全 API Key 和模型列表配置，再测速',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }

  return {
    label: '尚未测速',
    title: '尚未确认中转站连接，请点击测速',
    className: 'is-warning',
    badgeClass: 'is-warning',
  };
}

function providerStatus(provider: ProviderCardState) {
  if (!provider.enabled) {
    return {
      label: '已停用',
      className: 'is-status-disabled',
      badgeClass: 'is-disabled',
    };
  }
  if (provider.modelIndexState === 'syncing' || provider.modelIndexStatus === 'loading') {
    return {
      label: '拉取中',
      className: 'is-loading',
      badgeClass: 'is-loading',
    };
  }
  if (!provider.apiKeyStored || missingModelListContractInputs(provider.modelListContract).length) {
    return {
      label: '待补全',
      className: 'is-warning',
      badgeClass: 'is-warning',
    };
  }
  if (
    provider.modelIndexState === 'failed' ||
    provider.modelIndexState === 'stale' ||
    provider.modelIndexStatus === 'failed'
  ) {
    return {
      label: modelIndexLabel(provider),
      className: 'is-failed',
      badgeClass: 'is-failed',
    };
  }
  if (provider.modelIndexState === 'ready' || provider.modelIndexStatus === 'ready') {
    return {
      label: modelIndexLabel(provider),
      className: 'is-ready',
      badgeClass: 'is-ready',
    };
  }
  return {
    label: '未拉取',
    className: 'is-idle',
    badgeClass: 'is-idle',
  };
}

function providerPullBlockReason(provider: ProviderCardState | undefined, isPulling = false) {
  if (!provider) return '先新增中转站';
  if (isPulling) return '正在拉取模型';
  if (!provider.enabled) return '中转站已停用';
  if (!provider.apiKeyStored) return '先保存 API Key';
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实中转站地址后再拉取模型';
  if (!provider.modelListContract?.path?.trim()) return '请重新保存服务类型';
  const missingInputs = missingModelListContractInputs(provider.modelListContract);
  if (missingInputs.length) return `先填写${missingInputs.join('、')}`;
  return '';
}

function providerFailureSummary(message?: string) {
  const sanitized = sanitizeProbeMessage(message ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!sanitized) return '模型列表读取失败';
  const detail = sanitized.replace(/^模型列表读取失败[：:]?/, '').trim();
  if (!detail) return '模型列表读取失败';
  const firstCause = detail.split(' / ')[0]?.split('（')[0]?.trim() || detail;
  return `模型列表读取失败：${clipText(firstCause, 52)}`;
}

function providerIndexFailureToast(
  provider: ProviderCardState,
  retainedCount: number,
  detail?: string,
  errorCode?: ProviderRequestErrorCode,
) {
  const summary = retainedCount > 0 ? `拉取失败，保留 ${retainedCount} 个索引` : '模型列表读取失败';
  const recovery = providerModelListRecovery(errorCode, provider);
  const diagnostic = errorCode ? ` [${errorCode}]` : '';
  const requestPath = provider.lastRequestError?.path?.trim()
    || provider.modelListContract.modelsUrl?.trim()
    || provider.modelListContract.path?.trim();
  const requestHint = requestPath ? `；请求 ${clipText(requestPath, 44)}` : '';
  const safeDetail = sanitizeProbeMessage(detail ?? '').trim();
  if (!safeDetail || safeDetail === '模型列表读取失败。') {
    return `${summary}${diagnostic}${requestHint}；${recovery}。`;
  }
  return `${summary}${diagnostic}${requestHint}；${recovery}（${clipText(safeDetail, 54)}）。`;
}

function providerModelListRecovery(
  errorCode: ProviderRequestErrorCode | undefined,
  provider: ProviderCardState,
) {
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实地址后重拉';
  switch (errorCode) {
    case 'AUTH_FAILED':
      return '服务返回 401，请重新保存有效 Key';
    case 'FORBIDDEN':
      return provider.profileId === 'dmxapi'
        ? '服务返回 403，请在 DMXAPI 后台检查这个 Key 的额度和分组'
        : '服务返回 403，请核对 Key 与模型列表权限';
    case 'RATE_LIMITED':
      return '服务正在限流，请稍后重拉';
    case 'TIMEOUT':
      return '请求超时，请检查中转站可用性后重拉';
    case 'BROWSER_NETWORK_BLOCKED':
      return '浏览器未收到响应，请检查中转站 CORS、证书或本机网络';
    case 'WORKSPACE_SESSION_UNAVAILABLE':
      return '先通过页面顶部的恢复入口重新连接工作台，再重试；无需重填 Key';
    case 'INVALID_JSON':
      return '服务返回的不是 JSON，请检查模型列表路径';
    case 'INVALID_RESPONSE_SHAPE':
      return '服务响应结构不兼容，请确认服务类型和模型列表接口';
    case 'UNSAFE_TARGET':
    case 'INVALID_BASE_URL':
      return '地址不合法或不在安全请求范围内，请修正后重拉';
    case 'RESPONSE_TOO_LARGE':
    case 'RESPONSE_STREAM_UNAVAILABLE':
      return '模型列表响应不可读取，请检查中转站响应';
    case 'STORAGE_DENIED':
      return '浏览器存储不可用，请恢复本地存储权限';
    case 'CONCURRENT_MODIFICATION':
      return '配置已被其他操作更新，请刷新后重拉';
    case 'ABORTED':
      return '请求已取消，请重试';
    case 'REQUEST_TOO_LARGE':
    case 'HTTP_ERROR':
    default:
      return provider.profileId === 'dmxapi'
        ? `检查地址（${DMXAPI_BASE_URL}）和 Key 后重拉`
        : '检查地址、Key 与模型列表权限后重拉';
  }
}

function sanitizeProbeMessage(message: string) {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer ***')
    .replace(/(api[_-]?key|key|token)=([^&\s]+)/gi, '$1=***')
    .replace(/secret[-_ ]?key/gi, '***');
}

function safeUiErrorMessage(error: unknown, fallback: string) {
  const message = sanitizeProbeMessage(error instanceof Error ? error.message : '').trim();
  return message || fallback;
}

function clipText(value: string, maxLength: number) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function ProviderAvailableModelsDialog({
  provider,
  indexedModels,
  availableModelIds,
  mutationsBlocked,
  onClose,
  onSave,
}: {
  provider: ProviderCardState;
  indexedModels: RemoteModelOption[];
  availableModelIds: string[];
  mutationsBlocked: boolean;
  onClose: () => void;
  onSave: (availableRemoteModelIds: string[]) => string | null;
}) {
  const [search, setSearch] = useState('');
  const [draftAvailableModelIds, setDraftAvailableModelIds] = useState(() => availableModelIds);
  const [saveError, setSaveError] = useState('');
  const availableSet = new Set(draftAvailableModelIds);
  const initialAvailableSet = new Set(availableModelIds);
  const visibleModels = filterRemoteModels(indexedModels, search);
  const availableCount = indexedModels.filter((model) =>
    availableSet.has(model.remoteModelId),
  ).length;
  const hasChanges =
    draftAvailableModelIds.length !== availableModelIds.length ||
    draftAvailableModelIds.some((remoteModelId) => !initialAvailableSet.has(remoteModelId));
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);

  const toggleDraftAvailability = (remoteModelId: string, available: boolean) => {
    setSaveError('');
    setDraftAvailableModelIds((current) =>
      available
        ? current.includes(remoteModelId)
          ? current
          : [...current, remoteModelId]
        : current.filter((candidate) => candidate !== remoteModelId),
    );
  };

  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog provider-available-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={`${provider.name}可用模型管理`}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">可用模型列表</span>
            <h2>{provider.name} 可用模型</h2>
          </div>
          <div className="dialog-head-actions">
            <span className="dialog-count-pill">
              可用 {availableCount} / 全部 {indexedModels.length}
            </span>
            <button
              className="icon-tool"
              type="button"
              title="关闭"
              aria-label="关闭可用模型管理"
              onClick={onClose}
            >
              <X size={16} />
              <span className="sr-only">关闭</span>
            </button>
          </div>
        </header>
        <p className="provider-available-dialog-help">
          这里仅显示当前中转站的推理与生图模型。加入列表后，模型才会出现在对应能力模块的添加选项中；移出只取消可用资格，不删除远端索引。
        </p>
        <div className="manager-toolbar">
          <label className="compact-search manager-search">
            <Search size={14} />
            <input
              data-dialog-initial-focus
              aria-label="搜索可用模型列表"
              placeholder="搜索模型名称或 ID"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <span className="manager-muted">列表外模型不会出现在能力模块添加项中</span>
        </div>
        <div
          className="manager-model-list provider-available-model-list"
          aria-label={`${provider.name}全部可用模型`}
        >
          {visibleModels.length ? (
            visibleModels.map((model) => {
              const isAvailable = availableSet.has(model.remoteModelId);
              return (
                <article
                  className={`manager-model-row provider-available-model-row ${
                    isAvailable ? 'is-available' : 'is-unavailable'
                  }`}
                  key={model.id}
                >
                  <span className="provider-available-category-icon" aria-hidden="true">
                    {laneIcon(model.inferredCategory)}
                  </span>
                  <div className="manager-model-main">
                    <strong title={model.remoteModelId}>{model.displayName}</strong>
                    <small>
                      <span>{model.remoteModelId}</span>
                      <span>{REMOTE_CATEGORY_CONTEXT_LABELS[model.inferredCategory]}</span>
                    </small>
                  </div>
                  <div
                    className="mini-tag-row manager-tags manager-index-tags"
                    aria-label={`${model.displayName}模型能力`}
                  >
                    {uniqueFunctionTags(model.inferredTags).map((tag) => (
                      <span className="mini-tag model-function-tag" key={tag}>
                        {FUNCTION_TAG_LABELS[tag]}
                      </span>
                    ))}
                  </div>
                  <span
                    className={`provider-available-status ${isAvailable ? 'is-ready' : 'is-muted'}`}
                  >
                    {isAvailable ? '已加入' : '未加入'}
                  </span>
                  <button
                    className={`icon-tool ${isAvailable ? 'danger-tool' : ''}`}
                    type="button"
                    title={isAvailable ? '移出可用列表' : '加入可用列表'}
                    aria-label={`${isAvailable ? '移出' : '加入'}可用模型 ${model.remoteModelId}`}
                    disabled={mutationsBlocked}
                    onClick={() => toggleDraftAvailability(model.remoteModelId, !isAvailable)}
                  >
                    {isAvailable ? <Minus size={14} /> : <Plus size={14} />}
                    <span className="sr-only">{isAvailable ? '移出可用列表' : '加入可用列表'}</span>
                  </button>
                </article>
              );
            })
          ) : (
            <div className="model-grid-empty">
              {indexedModels.length
                ? '没有匹配的模型。'
                : '尚未拉取模型，请先在中转站卡片上拉取模型。'}
            </div>
          )}
        </div>
        <footer className="api-dialog-actions provider-available-dialog-actions">
          <span className="provider-available-save-feedback">
            {saveError ? (
              <span role="alert" className="provider-available-save-error">
                {saveError}
              </span>
            ) : null}
          </span>
          <span className="dialog-head-actions">
            <button className="secondary-action" type="button" onClick={onClose}>
              取消
            </button>
            <button
              className="api-primary-icon"
              type="button"
              disabled={mutationsBlocked || !hasChanges}
              onClick={() => {
                const error = onSave(draftAvailableModelIds);
                if (error) setSaveError(error);
              }}
            >
              <Save size={16} />
              <span>保存</span>
            </button>
          </span>
        </footer>
      </section>
    </div>
  );
}

function ProviderModelIndexDialog({
  provider,
  indexedModels,
  isPulling,
  mutationsBlocked,
  onClose,
  onPull,
  onDelete,
}: {
  provider: ProviderCardState;
  indexedModels: RemoteModelOption[];
  isPulling: boolean;
  mutationsBlocked: boolean;
  onClose: () => void;
  onPull: () => void;
  onDelete: (remoteModelId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [confirmingRemoteId, setConfirmingRemoteId] = useState('');
  const visibleModels = filterRemoteModels(indexedModels, search);
  const indexStatus = providerStatus(provider);
  const pullBlockReason = providerPullBlockReason(provider, isPulling);
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);

  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog api-manager-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={`${provider.name}模型索引管理`}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">远端索引</span>
            <h2>{provider.name} 模型索引</h2>
          </div>
          <div className="dialog-head-actions">
            <span className="dialog-count-pill">{indexedModels.length} 个</span>
            <button
              className="icon-tool"
              type="button"
              title={pullBlockReason || '重拉模型索引'}
              aria-label={`重拉${provider.name}模型索引`}
              disabled={mutationsBlocked || Boolean(pullBlockReason)}
              onClick={onPull}
            >
              <RefreshCw size={15} />
              <span className="sr-only">重拉模型索引</span>
            </button>
            <button
              className="icon-tool"
              type="button"
              title="关闭"
              aria-label="关闭模型索引管理"
              onClick={onClose}
            >
              <X size={16} />
              <span className="sr-only">关闭</span>
            </button>
          </div>
        </header>
        <div className="manager-toolbar">
          <label className="compact-search manager-search">
            <Search size={14} />
            <input
              data-dialog-initial-focus
              aria-label="搜索远端模型索引"
              placeholder="搜索远端模型"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          {indexStatus.label ? (
            <span className={`provider-state-badge ${indexStatus.badgeClass}`}>
              {indexStatus.label}
            </span>
          ) : null}
          {provider.modelIndexUpdatedAt ? (
            <span className="manager-muted">
              更新 {formatDateTime(provider.modelIndexUpdatedAt)}
            </span>
          ) : null}
        </div>
        <div className="manager-model-list" aria-label={`${provider.name}远端模型索引`}>
          {visibleModels.length ? (
            visibleModels.map((model) => {
              const isConfirming = confirmingRemoteId === model.remoteModelId;
              return (
                <article className="manager-model-row is-index-row" key={model.id}>
                  <div className="manager-model-main">
                    <strong title={model.remoteModelId}>{model.displayName}</strong>
                    <small>
                      <span>
                        {model.displayName !== model.remoteModelId
                          ? model.remoteModelId
                          : '远端模型'}
                      </span>
                      <span>{REMOTE_CATEGORY_CONTEXT_LABELS[model.inferredCategory]}</span>
                    </small>
                  </div>
                  <div
                    className="mini-tag-row manager-tags manager-index-tags"
                    aria-label={`${model.displayName}远端模型能力`}
                  >
                    {uniqueFunctionTags(model.inferredTags).map((tag) => (
                      <span className="mini-tag model-function-tag" key={tag}>
                        {FUNCTION_TAG_LABELS[tag]}
                      </span>
                    ))}
                  </div>
                  {isConfirming ? (
                    <span className="confirm-inline">
                      <button
                        className="confirm-icon-action is-danger"
                        type="button"
                        title="确认删除索引"
                        aria-label="确认删除索引"
                        disabled={mutationsBlocked}
                        onClick={() => {
                          onDelete(model.remoteModelId);
                          setConfirmingRemoteId('');
                        }}
                      >
                        <Check size={13} />
                        <span className="sr-only">确认删除索引</span>
                      </button>
                      <button
                        className="confirm-icon-action"
                        type="button"
                        title="取消删除"
                        aria-label="取消删除索引"
                        onClick={() => setConfirmingRemoteId('')}
                      >
                        <X size={13} />
                        <span className="sr-only">取消删除索引</span>
                      </button>
                    </span>
                  ) : (
                    <button
                      className="icon-tool danger-tool model-card-tool minus-tool"
                      type="button"
                      title="删除索引"
                      aria-label={`删除索引 ${model.remoteModelId}`}
                      disabled={mutationsBlocked}
                      onClick={() => setConfirmingRemoteId(model.remoteModelId)}
                    >
                      <Minus size={14} />
                      <span className="sr-only">删除索引</span>
                    </button>
                  )}
                </article>
              );
            })
          ) : (
            <div className="model-grid-empty">没有匹配的远端模型索引。</div>
          )}
        </div>
      </section>
    </div>
  );
}

function CapabilityModelManagerDialog({
  category,
  draft,
  effectiveProviderId,
  initialView,
  mutationsBlocked,
  models,
  providerGroups,
  providers,
  remoteOptionCount,
  selectedRemote,
  unfilteredRemoteCount,
  onAdd,
  onChangeDraft,
  onChangeFunctionTag,
  onClose,
  onDelete,
  onDetail,
  onSelectRemote,
  onTestConnection,
  connectionBlockReason,
  connectionTests,
  providerName,
}: {
  category: ModelCategory;
  draft: AddModelDraft;
  effectiveProviderId: string;
  initialView: 'added' | 'add';
  mutationsBlocked: boolean;
  models: ToolModelRecord[];
  providerGroups: RemoteModelProviderGroup[];
  providers: ProviderCardState[];
  remoteOptionCount: number;
  selectedRemote?: RemoteModelOption;
  unfilteredRemoteCount: number;
  onAdd: () => boolean;
  onChangeDraft: (patch: Partial<AddModelDraft>) => void;
  onChangeFunctionTag: (functionTag: ModelFunctionTag) => void;
  onClose: () => void;
  onDelete: (model: ToolModelRecord) => void;
  onDetail: (model: ToolModelRecord) => void;
  onSelectRemote: (remoteModelId: string) => void;
  onTestConnection: (model: ToolModelRecord) => void;
  connectionBlockReason: (model: ToolModelRecord) => string;
  connectionTests: Record<string, ModelConnectionUiState>;
  providerName: (providerId: string) => string;
}) {
  const [confirmingModelId, setConfirmingModelId] = useState('');
  const [activeView, setActiveView] = useState<'added' | 'add'>(() =>
    initialView === 'added' && !models.length ? 'add' : initialView,
  );
  const categoryLabel = MODEL_CATEGORY_LABELS[category];
  const currentProviderId = draft.providerId || effectiveProviderId;
  const currentProvider = providers.find((provider) => provider.id === currentProviderId);
  const selectedVideoAuthStrategy = draft.videoOperationProfileId
    ? videoOperationForProfile(draft.videoOperationProfileId).authStrategy
    : undefined;
  const bindingCategory = FUNCTION_TAG_CATEGORY[draft.functionTag];
  const remoteEmptyLabel = remoteOptionCount
    ? '选择远端模型'
    : emptyGroupedRemoteOptionLabel(providers, unfilteredRemoteCount, draft.search);
  const duplicateModel = models.find((model) =>
    isSameProviderOperation(
      model,
      currentProviderId,
      draft.remoteModelId,
      bindingCategory,
      draft.functionTag,
      draft.operationProfileId,
      draft.videoOperationProfileId,
      draft.audioOperationProfileId,
    ),
  );
  const addBlockReason = addModelBlockReason(
    draft,
    currentProviderId,
    duplicateModel,
    currentProvider,
    unfilteredRemoteCount,
    selectedRemote,
  );
  const addButtonEnabled = !mutationsBlocked && !addBlockReason;
  const addHint =
    addBlockReason ||
    reskinNote(category, draft.remoteModelId) ||
    addModelFlowHint(unfilteredRemoteCount, Boolean(selectedRemote));
  const modelIdHelper = modelIdCorrectionHint(unfilteredRemoteCount, Boolean(selectedRemote));
  const reasoningProtocol = reasoningModelProtocolForRemoteModel(draft.remoteModelId);
  const reasoningProfileSource =
    reasoningProtocol.status === 'registered'
      ? '精确模型默认'
      : draft.operationProfileId
        ? '手动确认'
        : '协议待确认';
  const reasoningEvidenceSummary =
    reasoningProtocol.status === 'needs_confirmation' && draft.operationProfileId
      ? '这个精确模型尚未登记协议；当前选择由你手动确认，只作用于本次模型绑定。'
      : reasoningProtocol.evidenceSummary;
  const selectedRemoteValue = selectedRemote
    ? createRemoteSelectionValue(selectedRemote.providerId, selectedRemote.remoteModelId)
    : '';
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);
  const changeManualRemoteId = (remoteModelId: string) => {
    const providerId = draft.providerId || effectiveProviderId;
    const reasoningProtocol = reasoningModelProtocolForRemoteModel(remoteModelId);
    const operationProfileId =
      category === 'reasoning_multimodal' ? reasoningProtocol.recommendedProfileId : undefined;
    const audioOperationProfileId =
      category === 'audio'
        ? defaultAudioOperationProfileForModel(draft.functionTag, remoteModelId)
        : undefined;
    const functionTag = chooseFunctionTagForBinding(
      category,
      draft.functionTag,
      undefined,
      remoteModelId,
      providerId,
      models,
      draft.operationProfileId,
      draft.videoOperationProfileId,
      audioOperationProfileId,
    );
    const patch: Partial<AddModelDraft> = {
      providerId,
      remoteModelId,
      functionTag,
      featureNote: '',
    };
    if (category === 'reasoning_multimodal') {
      patch.operationProfileId = operationProfileId;
      patch.authStrategy = operationProfileId
        ? defaultReasoningAuthStrategy(operationProfileId, currentProvider?.profileId)
        : undefined;
      patch.reasoningProviderProfileId = currentProvider?.profileId;
    }
    if (category === 'video') {
      patch.videoOperationProfileId = defaultVideoOperationProfileForFunctionTag(
        functionTag,
        remoteModelId,
      );
    }
    if (category === 'audio') {
      patch.audioOperationProfileId = defaultAudioOperationProfileForModel(
        functionTag,
        remoteModelId,
      );
    }
    if (
      !draft.modelName.trim() ||
      draft.modelName.trim() === draft.remoteModelId.trim() ||
      Boolean(selectedRemote)
    ) {
      patch.modelName = remoteModelId;
    }
    onChangeDraft(patch);
  };
  const selectableFunctionTags = selectableFunctionTagsForDraft(category, draft, selectedRemote);
  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog api-manager-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={`${MODEL_CATEGORY_LABELS[category]}管理`}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">模型管理</span>
            <h2>{categoryLabel}管理</h2>
          </div>
          <div className="dialog-head-actions">
            <span className="dialog-count-pill">可添加 {remoteOptionCount}</span>
            <span className="dialog-count-pill is-muted">已添加 {models.length}</span>
            <button
              className="icon-tool"
              type="button"
              title="关闭"
              aria-label={`关闭${categoryLabel}管理`}
              onClick={onClose}
            >
              <X size={16} />
              <span className="sr-only">关闭</span>
            </button>
          </div>
        </header>
        <div
          className="segmented-control manager-view-tabs"
          role="tablist"
          aria-label={`${categoryLabel}管理视图`}
        >
          <button
            data-dialog-initial-focus={activeView === 'added' ? '' : undefined}
            className={activeView === 'added' ? 'is-active' : ''}
            type="button"
            role="tab"
            aria-label="切换到已添加模型"
            aria-selected={activeView === 'added'}
            onClick={() => setActiveView('added')}
          >
            已添加模型
          </button>
          <button
            data-dialog-initial-focus={activeView === 'add' ? '' : undefined}
            className={activeView === 'add' ? 'is-active' : ''}
            type="button"
            role="tab"
            aria-label="切换到添加模型"
            aria-selected={activeView === 'add'}
            onClick={() => setActiveView('add')}
          >
            添加模型
          </button>
        </div>

        {activeView === 'add' ? (
          <section className="manager-add-panel" aria-label={`${categoryLabel}添加模型`}>
            <div className="manager-section-title">
              <div>
                <strong>添加模型</strong>
                <span
                  className={addBlockReason ? 'manager-add-hint is-blocked' : 'manager-add-hint'}
                >
                  {addHint}
                </span>
              </div>
            </div>
            <div className="manager-add-grid">
              <label className="compact-search manager-remote-search">
                <Search size={14} />
                <input
                  aria-label={`${categoryLabel}可添加模型搜索`}
                  placeholder="搜索可添加模型"
                  value={draft.search}
                  onChange={(event) => onChangeDraft({ search: event.target.value })}
                />
              </label>
              <label className="field-stack manager-remote-select">
                <span>模型 ID</span>
                <select
                  aria-label={`${categoryLabel}可添加模型下拉`}
                  value={selectedRemoteValue}
                  onChange={(event) => onSelectRemote(event.target.value)}
                  disabled={mutationsBlocked || !remoteOptionCount}
                >
                  <option value="">{remoteEmptyLabel}</option>
                  {providerGroups.flatMap((group) =>
                    category === 'image'
                      ? [
                          { ...group, label: `${group.provider.name} · 可换皮`, options: group.options.filter((model) => reskinModelIssue(model.remoteModelId) === null) },
                          { ...group, label: `${group.provider.name} · 不能换皮`, options: group.options.filter((model) => reskinModelIssue(model.remoteModelId) !== null) },
                        ].filter((part) => part.options.length)
                      : [{ ...group, label: group.provider.name }],
                  ).map((group) => (
                    <optgroup key={`${group.provider.id}:${group.label}`} label={group.label}>
                      {group.options.map((model) => (
                        <option
                          key={`${model.id}:${model.remoteModelId}`}
                          value={createRemoteSelectionValue(group.provider.id, model.remoteModelId)}
                        >
                          {model.remoteModelId}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="field-stack manager-manual-field">
                <span>当前模型 ID（可修正）</span>
                <input
                  aria-label="当前模型 ID"
                  title={modelIdHelper}
                  value={draft.remoteModelId}
                  onChange={(event) => changeManualRemoteId(event.target.value)}
                  placeholder="选择后自动带出"
                />
              </label>
              <label className="field-stack manager-name-field">
                <span>模型名称</span>
                <input
                  aria-label="模型名称"
                  value={draft.modelName}
                  onChange={(event) => onChangeDraft({ modelName: event.target.value })}
                  placeholder="例如：GPT Image 2"
                />
              </label>
            </div>

            {category === 'reasoning_multimodal' ? (
              <div className="manager-reasoning-options" aria-label="推理请求设置">
                <label className="field-stack">
                  <span>调用协议</span>
                  <select
                    aria-label="推理调用协议"
                    value={draft.operationProfileId ?? ''}
                    onChange={(event) => {
                      const operationProfileId = event.target.value as ReasoningOperationProfileId;
                      onChangeDraft({
                        operationProfileId,
                        authStrategy: defaultReasoningAuthStrategy(
                          operationProfileId,
                          currentProvider?.profileId,
                        ),
                        reasoningProviderProfileId: currentProvider?.profileId,
                      });
                    }}
                  >
                    {draft.operationProfileId ? null : (
                      <option value="">请选择并确认调用协议</option>
                    )}
                    {reasoningProtocol.allowedProfileIds.map((profileId) => (
                      <option key={profileId} value={profileId}>
                        {REASONING_OPERATION_PROFILE_LABELS[profileId]}
                      </option>
                    ))}
                  </select>
                  <small className="manager-field-help">
                    {draft.operationProfileId
                      ? reasoningProtocolSummaryForProfile(draft.operationProfileId)
                      : '先确认模型使用哪种请求方式，再设置鉴权。'}
                  </small>
                </label>
                <label className="field-stack">
                  <span>鉴权方式</span>
                  <select
                    aria-label="推理鉴权方式"
                    value={draft.authStrategy ?? ''}
                    disabled={!draft.operationProfileId}
                    onChange={(event) =>
                      onChangeDraft({
                        authStrategy: event.target.value as ModelInvocationAuthStrategy,
                        reasoningProviderProfileId: currentProvider?.profileId,
                      })
                    }
                  >
                    {draft.operationProfileId ? null : <option value="">先确认调用协议</option>}
                    {draft.operationProfileId
                      ? reasoningAuthStrategiesForProfile(draft.operationProfileId).map(
                          (authStrategy) => (
                            <option key={authStrategy} value={authStrategy}>
                              {MODEL_AUTH_STRATEGY_LABELS[authStrategy]}
                            </option>
                          ),
                        )
                      : null}
                  </select>
                  <small className="manager-field-help">
                    由调用协议和当前中转站共同确定；这里不会显示密钥。
                  </small>
                </label>
                <div
                  className={`reasoning-protocol-note ${
                    reasoningProtocol.status === 'registered' ? 'is-registered' : 'is-warning'
                  }`}
                  role="status"
                  aria-label={`推理协议来源：${reasoningProfileSource}`}
                >
                  <ShieldCheck size={16} />
                  <div>
                    <strong>{reasoningProfileSource}</strong>
                    <p>{reasoningEvidenceSummary}</p>
                  </div>
                </div>
              </div>
            ) : null}

            {category === 'video' ? (
              <div className="manager-reasoning-options" aria-label="视频请求设置">
                <label className="field-stack">
                  <span>调用协议</span>
                  <select
                    aria-label="视频调用协议"
                    value={draft.videoOperationProfileId ?? ''}
                    onChange={(event) =>
                      onChangeDraft({
                        videoOperationProfileId: event.target.value as VideoOperationProfileId,
                      })
                    }
                  >
                    {videoOperationProfilesForFunctionTag(draft.functionTag, draft.remoteModelId)
                      .length ? null : (
                      <option value="">当前用途暂无协议</option>
                    )}
                    {videoOperationProfilesForFunctionTag(
                      draft.functionTag,
                      draft.remoteModelId,
                    ).map((profileId) => (
                      <option key={profileId} value={profileId}>
                        {VIDEO_OPERATION_PROFILE_LABELS[profileId]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="field-stack">
                  <span>鉴权方式</span>
                  <strong aria-label="视频鉴权方式">
                    {selectedVideoAuthStrategy
                      ? MODEL_AUTH_STRATEGY_LABELS[selectedVideoAuthStrategy]
                      : '先确认调用协议'}
                  </strong>
                  <small className="manager-field-help" aria-label="视频鉴权说明">
                    {selectedVideoAuthStrategy === 'bearer'
                      ? '请求时自动使用 Authorization: Bearer；这里不会显示密钥。'
                      : selectedVideoAuthStrategy === 'raw-authorization'
                        ? '请求时直接写入 Authorization，不添加 Bearer；这里不会显示密钥。'
                        : '鉴权方式由所选调用协议固定。'}
                  </small>
                </div>
              </div>
            ) : null}

            {category === 'audio' ? (
              <div className="manager-reasoning-options" aria-label="音乐请求设置">
                <label className="field-stack">
                  <span>调用协议</span>
                  <select
                    aria-label="音乐调用协议"
                    value={draft.audioOperationProfileId ?? ''}
                    onChange={(event) =>
                      onChangeDraft({
                        audioOperationProfileId: event.target.value as AudioOperationProfileId,
                      })
                    }
                  >
                    {audioOperationProfilesForModel(draft.functionTag, draft.remoteModelId)
                      .length ? null : (
                      <option value="">当前模型暂无协议</option>
                    )}
                    {audioOperationProfilesForModel(draft.functionTag, draft.remoteModelId).map(
                      (profileId) => (
                        <option key={profileId} value={profileId}>
                          {AUDIO_OPERATION_PROFILE_LABELS[profileId]}
                        </option>
                      ),
                    )}
                  </select>
                </label>
                <div className="field-stack">
                  <span>鉴权方式</span>
                  <strong>{MODEL_AUTH_STRATEGY_LABELS['raw-authorization']}</strong>
                </div>
              </div>
            ) : null}

            <div className="tag-picker-row manager-tag-row" aria-label="添加为模型入口">
              {selectableFunctionTags.map((functionTag) => {
                const alreadyAdded = models.some((model) =>
                  isSameProviderOperation(
                    model,
                    currentProviderId,
                    draft.remoteModelId,
                    FUNCTION_TAG_CATEGORY[functionTag],
                    functionTag,
                    draft.operationProfileId,
                    draft.videoOperationProfileId,
                    draft.audioOperationProfileId,
                  ),
                );
                const isSelected = draft.functionTag === functionTag;
                return (
                  <button
                    key={functionTag}
                    className={[
                      'tag-choice',
                      isSelected ? 'is-selected' : '',
                      alreadyAdded ? 'is-added' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    type="button"
                    title={
                      alreadyAdded
                        ? `${FUNCTION_TAG_LABELS[functionTag]}已添加`
                        : FUNCTION_TAG_LABELS[functionTag]
                    }
                    aria-label={
                      alreadyAdded
                        ? `${FUNCTION_TAG_LABELS[functionTag]}已添加`
                        : `选择${FUNCTION_TAG_LABELS[functionTag]}标签`
                    }
                    disabled={mutationsBlocked || (alreadyAdded && !isSelected)}
                    onClick={() => onChangeFunctionTag(functionTag)}
                  >
                    {FUNCTION_TAG_LABELS[functionTag]}
                    {alreadyAdded ? <span>已添加</span> : null}
                  </button>
                );
              })}
            </div>
            <footer className="manager-add-actions">
              <button
                className="api-primary-icon"
                type="button"
                title={addBlockReason || '保存模型'}
                aria-label={addBlockReason ? `保存模型：${addBlockReason}` : '保存模型'}
                disabled={!addButtonEnabled}
                onClick={() => {
                  if (onAdd()) setActiveView('added');
                }}
              >
                <Save size={16} />
                <span>保存模型</span>
              </button>
            </footer>
          </section>
        ) : (
          <section className="manager-added-section" aria-label={`${categoryLabel}已添加模型`}>
            <div className="manager-section-title">
              <div>
                <strong>已添加模型</strong>
                <span>已添加模型会同步到创作流程；是否可选取决于调用适配与当前配置。</span>
              </div>
            </div>
            <div className="manager-model-list">
              {models.length ? (
                models.map((model) => {
                  const isConfirming = confirmingModelId === model.id;
                  const displayState = visibleModelState(
                    providers.find((provider) => provider.id === model.providerId),
                    model,
                  );
                  const connectionTest = connectionTests[model.id];
                  const isConnected = connectionTest?.status === 'connected';
                  const isTesting = connectionTest?.status === 'testing';
                  const connectionLabel = isTesting
                    ? '测试中'
                    : isConnected
                      ? '已连通'
                      : connectionTest?.status === 'failed'
                        ? '连接失败'
                        : '未测试';
                  const testBlockReason = connectionBlockReason(model);
                  return (
                    <article className="manager-model-row" key={model.id}>
                      <div className="manager-model-main">
                        <strong title={model.remoteModelId}>{modelDisplayName(model)}</strong>
                        <small>
                          <span>
                            {[providerName(model.providerId), reskinNote(category, model.remoteModelId)].filter(Boolean).join(' · ')}
                          </span>
                        </small>
                        {connectionTest?.status === 'failed' ? (
                          <span className="manager-model-test-message" role="status">
                            {connectionTest.message}
                          </span>
                        ) : null}
                      </div>
                      <div
                        className="mini-tag-row manager-tags"
                        aria-label={`${modelDisplayName(model)}模型能力`}
                      >
                        {uniqueFunctionTags(model.functionTags).map((tag) => (
                          <span className="mini-tag model-function-tag" key={tag}>
                            {FUNCTION_TAG_LABELS[tag]}
                          </span>
                        ))}
                      </div>
                      <div className="manager-model-statuses">
                        <span className={`model-status-chip is-${displayState.key}`}>
                          {displayState.key === 'active' ? <CheckCircle2 size={13} /> : null}
                          {displayState.label}
                        </span>
                        <span
                          className={`model-status-chip model-connection-chip ${
                            isConnected
                              ? 'is-connected'
                              : connectionTest?.status === 'failed'
                                ? 'is-failed'
                                : ''
                          }`}
                          title={
                            isConnected
                              ? '当前中转站模型列表已确认包含该模型，未发起生成。'
                              : connectionTest?.message
                          }
                        >
                          {isTesting ? <RefreshCw className="spin" size={13} /> : null}
                          {isConnected ? <CheckCircle2 size={13} /> : null}
                          {connectionLabel}
                        </span>
                      </div>
                      <div className="manager-row-actions">
                        <>
                            <button
                              className="icon-tool model-card-tool"
                              type="button"
                              title={testBlockReason || '测试连通（不发起生成）'}
                              aria-label={`测试${modelDisplayName(model)}连通`}
                              disabled={mutationsBlocked || Boolean(testBlockReason) || isTesting}
                              onClick={() => onTestConnection(model)}
                            >
                              <Wifi size={14} />
                              <span className="sr-only">测试连通</span>
                            </button>
                            <button
                              className="icon-tool model-card-tool"
                              type="button"
                              title="编辑模型配置"
                              aria-label={`编辑${modelDisplayName(model)}配置`}
                              onClick={() => onDetail(model)}
                            >
                              <Settings2 size={14} />
                              <span className="sr-only">编辑模型配置</span>
                            </button>
                            {isConfirming ? (
                              <span className="confirm-inline">
                                <button
                                  className="confirm-icon-action is-danger"
                                  type="button"
                                  title="确认删除模型"
                                  aria-label="确认删除模型"
                                  disabled={mutationsBlocked}
                                  onClick={() => {
                                    onDelete(model);
                                    setConfirmingModelId('');
                                  }}
                                >
                                  <Check size={13} />
                                  <span className="sr-only">确认删除模型</span>
                                </button>
                                <button
                                  className="confirm-icon-action"
                                  type="button"
                                  title="取消删除"
                                  aria-label="取消删除模型"
                                  onClick={() => setConfirmingModelId('')}
                                >
                                  <X size={13} />
                                  <span className="sr-only">取消删除模型</span>
                                </button>
                              </span>
                            ) : (
                              <button
                                className="icon-tool model-card-tool danger-tool minus-tool"
                                type="button"
                                title="删除模型"
                                aria-label={`删除${modelDisplayName(model)}`}
                                disabled={mutationsBlocked}
                                onClick={() => setConfirmingModelId(model.id)}
                              >
                                <Minus size={14} />
                                <span className="sr-only">删除模型</span>
                              </button>
                            )}
                          </>
                      </div>
                    </article>
                  );
                })
              ) : (
                <div className="model-grid-empty">还没有添加{categoryLabel}。</div>
              )}
            </div>
          </section>
        )}
      </section>
    </div>
  );
}

function modelConnectionBlockReason(provider: ProviderCardState | undefined, hasSecret: boolean) {
  if (!provider) return '找不到模型所属中转站。';
  if (!provider.enabled) return '先启用模型所属中转站。';
  if (!hasSecret) return '先保存中转站 API Key。';
  return '';
}

function ModelDetailDialog({
  model,
  providerName,
  providerProfileId,
  mutationsBlocked,
  onClose,
  onSave,
}: {
  model: ToolModelRecord;
  providerName: string;
  providerProfileId?: ProviderProfileId;
  mutationsBlocked: boolean;
  onClose: () => void;
  onSave: (input: {
    modelName: string;
    operationProfileId?: ReasoningOperationProfileId;
    authStrategy?: ModelInvocationAuthStrategy;
  }) => boolean;
}) {
  const initialReasoningProfileId =
    model.category === 'reasoning_multimodal'
      ? (model.operation.profileId as ReasoningOperationProfileId)
      : undefined;
  const [modelName, setModelName] = useState(modelStoredName(model));
  const [operationProfileId, setOperationProfileId] = useState<
    ReasoningOperationProfileId | undefined
  >(initialReasoningProfileId);
  const [authStrategy, setAuthStrategy] = useState<ModelInvocationAuthStrategy | undefined>(
    model.category === 'reasoning_multimodal' ? model.operation.authStrategy : undefined,
  );
  const isConfigured = model.enabled && model.activeForTools && !model.requiresProtocolReview;
  const reasoningProfileLabel =
    model.category === 'reasoning_multimodal'
      ? REASONING_OPERATION_PROFILE_LABELS[model.operation.profileId as ReasoningOperationProfileId]
      : undefined;
  const reasoningProfileId =
    model.category === 'reasoning_multimodal'
      ? (model.operation.profileId as ReasoningOperationProfileId)
      : undefined;
  const reasoningProtocol = reasoningModelProtocolForRemoteModel(model.remoteModelId);
  const reasoningProfileIds = uniqueValues([
    ...reasoningProtocol.allowedProfileIds,
    ...(initialReasoningProfileId ? [initialReasoningProfileId] : []),
  ]);
  const availableAuthStrategies = operationProfileId
    ? reasoningAuthStrategiesForProfile(operationProfileId)
    : [];
  const reasoningProfileSource =
    reasoningProfileId &&
    reasoningProtocol.status === 'registered' &&
    reasoningProtocol.allowedProfileIds.includes(reasoningProfileId)
      ? '精确模型登记'
      : '显式保存';
  const videoProfileLabel =
    model.category === 'video'
      ? VIDEO_OPERATION_PROFILE_LABELS[model.operation.profileId as VideoOperationProfileId]
      : undefined;
  const audioProfileLabel =
    model.category === 'audio'
      ? AUDIO_OPERATION_PROFILE_LABELS[model.operation.profileId as AudioOperationProfileId]
      : undefined;
  const requestProfileLabel = reasoningProfileLabel ?? videoProfileLabel ?? audioProfileLabel;
  const dirty =
    modelName.trim() !== modelStoredName(model) ||
    operationProfileId !== initialReasoningProfileId ||
    authStrategy !==
      (model.category === 'reasoning_multimodal' ? model.operation.authStrategy : undefined);
  const saveBlocked =
    mutationsBlocked ||
    !dirty ||
    !modelName.trim() ||
    (model.category === 'reasoning_multimodal' &&
      (!operationProfileId || !authStrategy || !availableAuthStrategies.includes(authStrategy)));
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);
  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog model-detail-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={`编辑模型 ${modelDisplayName(model)}`}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">模型配置</span>
            <div className="model-detail-title-row">
              <h2>{modelDisplayName(model)}</h2>
              <span className="provider-mini-tag model-detail-provider-tag">{providerName}</span>
            </div>
          </div>
          <button
            className="icon-tool"
            type="button"
            title="关闭"
            aria-label="关闭模型配置"
            onClick={onClose}
          >
            <X size={16} />
            <span className="sr-only">关闭</span>
          </button>
        </header>
        <div className="model-detail-body">
          <section className="model-detail-section model-detail-edit-section" aria-label="可编辑模型配置">
            <span className="model-detail-section-title">可编辑配置</span>
            <label className="field-stack">
              <span>模型名称</span>
              <input
                data-dialog-initial-focus
                aria-label="编辑模型名称"
                maxLength={120}
                value={modelName}
                onChange={(event) => setModelName(event.target.value)}
              />
            </label>
            {model.category === 'reasoning_multimodal' ? (
              <div className="model-detail-edit-grid">
                <label className="field-stack">
                  <span>调用协议</span>
                  <select
                    aria-label="编辑推理调用协议"
                    value={operationProfileId ?? ''}
                    onChange={(event) => {
                      const profileId = event.target.value as ReasoningOperationProfileId;
                      setOperationProfileId(profileId);
                      setAuthStrategy(defaultReasoningAuthStrategy(profileId, providerProfileId));
                    }}
                  >
                    {reasoningProfileIds.map((profileId) => (
                      <option key={profileId} value={profileId}>
                        {REASONING_OPERATION_PROFILE_LABELS[profileId]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field-stack">
                  <span>鉴权方式</span>
                  <select
                    aria-label="编辑推理鉴权方式"
                    value={authStrategy ?? ''}
                    onChange={(event) =>
                      setAuthStrategy(event.target.value as ModelInvocationAuthStrategy)
                    }
                  >
                    {availableAuthStrategies.map((strategy) => (
                      <option key={strategy} value={strategy}>
                        {MODEL_AUTH_STRATEGY_LABELS[strategy]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            ) : null}
            <small className="model-detail-edit-hint">
              修改协议或鉴权后会清除旧连通状态；重新测试成功即自动生效。
            </small>
          </section>
          <div className="model-detail-id-card">
            <span>模型 ID</span>
            <code>{model.remoteModelId}</code>
          </div>
          <div className="model-detail-state-row" aria-label="模型状态">
            {model.requiresProtocolReview ? (
              <span className="detail-state-pill is-review">需确认协议</span>
            ) : null}
            {model.activeForTools && !model.requiresProtocolReview ? (
              <span className="detail-state-pill is-active">配置已启用</span>
            ) : null}
            <span className={`detail-state-pill ${isConfigured ? 'is-callable' : 'is-muted'}`}>
              {isConfigured
                ? '仍需索引与本地合同验证'
                : model.requiresProtocolReview
                  ? '删除后重新添加'
                  : '配置尚未启用'}
            </span>
            <span className="detail-state-pill is-muted">
              {MODEL_CATEGORY_LABELS[model.category]}
            </span>
          </div>
          <section className="model-detail-section" aria-label="生产入口">
            <span className="model-detail-section-title">生产入口</span>
            <span className="model-binding-chip is-inline">
              入口 {FUNCTION_TAG_LABELS[model.operationTag]}
            </span>
          </section>
          {requestProfileLabel ? (
            <section className="model-detail-section" aria-label="模型请求设置">
              <span className="model-detail-section-title">请求方式</span>
              <div className="detail-tag-row">
                <span className="model-binding-chip is-inline">{requestProfileLabel}</span>
                <span className="model-binding-chip is-inline">
                  {MODEL_AUTH_STRATEGY_LABELS[model.operation.authStrategy]}
                </span>
              </div>
              {reasoningProfileId ? (
                <div className="model-request-explanation">
                  <strong>{reasoningProfileSource}</strong>
                  <p>{reasoningProtocolSummaryForProfile(reasoningProfileId)}</p>
                  <p>鉴权由调用协议和所属中转站共同确定；详情不会显示密钥。</p>
                </div>
              ) : null}
            </section>
          ) : null}
          <section
            className="model-detail-section"
            aria-label={`${modelDisplayName(model)}模型能力`}
          >
            <span className="model-detail-section-title">能力标签</span>
            <div className="detail-tag-row">
              {model.functionTags.map((tag) => (
                <span className="mini-tag" key={tag}>
                  {FUNCTION_TAG_LABELS[tag]}
                </span>
              ))}
            </div>
          </section>
        </div>
        <footer className="api-dialog-actions model-detail-actions">
          <button className="secondary-action" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="api-primary-icon"
            type="button"
            disabled={saveBlocked}
            title={saveBlocked && !dirty ? '配置没有变化' : '保存模型配置'}
            onClick={() =>
              onSave({
                modelName,
                operationProfileId,
                authStrategy,
              })
            }
          >
            <Save size={15} />
            <span>保存配置</span>
          </button>
        </footer>
      </section>
    </div>
  );
}

function ProviderDialog({
  error,
  draft,
  hasStoredSecret,
  mutationsBlocked,
  isEdit,
  onChange,
  onClearSecret,
  onClose,
  onSave,
}: {
  error: string;
  draft: ProviderDialogDraft;
  hasStoredSecret: boolean;
  mutationsBlocked: boolean;
  isEdit: boolean;
  onChange: (draft: ProviderDialogDraft) => void;
  onClearSecret: () => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const [confirmingClearSecret, setConfirmingClearSecret] = useState(false);
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);
  const canSave = !mutationsBlocked && Boolean(draft.name.trim() && draft.baseUrl.trim());
  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog api-provider-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={isEdit ? '管理中转站' : '新增中转站'}
        aria-describedby={error ? 'api-provider-save-error' : undefined}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">{isEdit ? '管理' : '新增'}</span>
            <h2>{isEdit ? '管理中转站' : '新增中转站'}</h2>
          </div>
          <button
            className="icon-tool"
            type="button"
            title="关闭"
            aria-label="关闭中转站配置"
            onClick={onClose}
          >
            <X size={16} />
            <span className="sr-only">关闭</span>
          </button>
        </header>
        <div className="api-dialog-grid">
          <label className="field-stack">
            <span>名称</span>
            <input
              data-dialog-initial-focus
              value={draft.name}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="field-stack">
            <span>中转站地址</span>
            <input
              aria-label="中转站地址"
              value={draft.baseUrl}
              onChange={(event) => onChange({ ...draft, baseUrl: event.target.value })}
              placeholder="https://example.com/v1"
            />
            <small className="field-help">填写该中转站自己的 API 基址；可包含网关前缀和版本，例如 https://example.com/openai/v1。具体模型端点由调用协议拼接。</small>
          </label>
          <div className="field-stack api-provider-secret-field">
            <span>API Key</span>
            <SecretInput
              value={draft.apiKeyDraft}
              onChange={(apiKeyDraft) => onChange({ ...draft, apiKeyDraft })}
              placeholder={isEdit ? '留空则不覆盖' : ''}
            />
            <small>Key 使用加密 Vault 保存；不会写入配置 DTO、日志、文件或导出包。通过 SPINE Host 启动时会同步到当前 Node 会话。</small>
            {isEdit && hasStoredSecret ? (
              confirmingClearSecret ? (
                <SecretClearDialog
                  onCancel={() => setConfirmingClearSecret(false)}
                  onConfirm={() => {
                    onClearSecret();
                    setConfirmingClearSecret(false);
                  }}
                  returnFocus={() =>
                    dialogRef.current?.querySelector<HTMLElement>('[data-clear-secret-trigger]') ??
                    null
                  }
                />
              ) : (
                <button
                  data-clear-secret-trigger
                  className="text-action danger-link"
                  type="button"
                  disabled={mutationsBlocked}
                  onClick={() => setConfirmingClearSecret(true)}
                >
                  清除当前会话 Key
                </button>
              )
            ) : null}
          </div>
          <label className="field-stack">
            <span>服务类型</span>
            <select
              value={draft.profileId}
              onChange={(event) =>
                onChange({
                  ...draft,
                  profileId: event.target.value as ProviderProfileId,
                  modelListPath: modelListContractForProviderProfile(
                    event.target.value as ProviderProfileId,
                  ).path,
                  modelsUrl: '',
                  modelListUser: event.target.value === 'dmxapi' ? draft.modelListUser : '',
                })
              }
            >
              {Object.entries(PROVIDER_PROFILE_LABELS).map(([profileId, label]) => (
                <option key={profileId} value={profileId}>
                  {label}
                </option>
              ))}
            </select>
            {draft.profileId === 'dmxapi' ? (
              <small className="field-help">DMXAPI 只需要地址和 Key；地址填 {DMXAPI_BASE_URL}。</small>
            ) : null}
          </label>
          {draft.profileId === 'dmxapi' ? (
            <label className="field-stack">
              <span>模型列表账号标识（可选）</span>
              <textarea
                aria-label="模型列表账号标识"
                aria-multiline="false"
                autoCapitalize="none"
                autoComplete="off"
                data-1p-ignore="true"
                data-bwignore="true"
                data-form-type="other"
                data-lpignore="true"
                value={draft.modelListUser}
                rows={1}
                spellCheck={false}
                wrap="off"
                onChange={(event) =>
                  onChange({ ...draft, modelListUser: event.target.value.replace(/[\r\n]/g, '') })
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.preventDefault();
                }}
                placeholder="一般留空"
              />
            </label>
          ) : null}
          <label className="field-stack">
            <span>模型列表路径</span>
            <input
              value={draft.modelListPath}
              onChange={(event) => onChange({ ...draft, modelListPath: event.target.value })}
              placeholder="/models 或 /v1/models"
            />
            <small className="field-help">按该中转站文档填写；版本段会自动去重，且会保留中转站地址中的网关前缀。</small>
          </label>
          <label className="field-stack">
            <span>模型列表完整地址（可选）</span>
            <input
              value={draft.modelsUrl}
              onChange={(event) => onChange({ ...draft, modelsUrl: event.target.value })}
              placeholder="留空则使用上方路径"
            />
            <small className="field-help">只允许与中转站地址同源的 HTTP/HTTPS 地址。</small>
          </label>
        </div>
        {error ? <p className="api-provider-save-error" id="api-provider-save-error" role="alert">{error}</p> : null}
        <footer className="api-dialog-actions">
          <button className="secondary-action" type="button" onClick={onClose}>
            取消
          </button>
          <button className="api-primary-icon" type="button" disabled={!canSave} onClick={onSave}>
            <Check size={16} />
            <span>保存</span>
          </button>
        </footer>
      </section>
    </div>
  );
}

function SecretClearDialog({
  onCancel,
  onConfirm,
  returnFocus,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  returnFocus: () => HTMLElement | null;
}) {
  const dialogRef = useApiDialogFocusTrap<HTMLDivElement>(onCancel, returnFocus);
  return (
    <div
      ref={dialogRef}
      className="secret-clear-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-label="确认清除 API Key"
      tabIndex={-1}
    >
      <span>清除后，该中转站不能拉取模型或调用，直到重新填写 Key。</span>
      <span className="secret-clear-actions">
        <button data-dialog-initial-focus type="button" onClick={onCancel}>
          保留
        </button>
        <button className="danger-link" type="button" onClick={onConfirm}>
          确认清除
        </button>
      </span>
    </div>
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

/** https://doc.dmxapi.cn/baseurl.html; a new relay starts as DMXAPI, so only the key is left to fill in. */
const DMXAPI_BASE_URL = 'https://www.dmxapi.cn/v1';

function createProviderDraft(provider?: ProviderCardState): ProviderDialogDraft {
  const profileId =
    provider?.profileId ?? inferProviderProfileFromContract(provider?.modelListContract);
  const contract = provider?.modelListContract ?? modelListContractForProviderProfile(profileId);
  return {
    name: provider?.name ?? 'DMXAPI 默认配置',
    baseUrl: provider?.baseUrl ?? DMXAPI_BASE_URL,
    apiKeyDraft: '',
    profileId,
    modelListPath: contract.path || '/models',
    modelsUrl: contract.modelsUrl ?? '',
    modelListUser:
      provider?.modelListAccountId ??
      contract.headers.find((header) => isDmxModelListUserHeader(header.name))?.value ??
      '',
  };
}

function createModelListContract(draft: ProviderDialogDraft): ModelListContract {
  const source = modelListContractForProviderProfile(draft.profileId);
  return {
    ...cloneModelListContract(source),
    path: normalizeDraftModelListPath(draft.modelListPath || source.path),
    modelsUrl: normalizeDraftModelListUrl(draft.modelsUrl),
    headers: source.headers.map((header) =>
      isDmxModelListUserHeader(header.name)
        ? { ...header, value: draft.modelListUser.trim() }
        : { ...header },
    ),
  };
}

function normalizeDraftModelListUrl(modelsUrl: string) {
  return modelsUrl.trim() || undefined;
}

function normalizeDraftModelListPath(path: string) {
  const trimmed = path.trim() || '/models';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function inferProviderProfileFromContract(contract?: ModelListContract): ProviderProfileId {
  if (!contract) return 'dmxapi';
  if (contract.headers.some((header) => isDmxModelListUserHeader(header.name))) return 'dmxapi';
  if (contract.headers.some((header) => header.name.toLowerCase() === 'x-goog-api-key'))
    return 'gemini';
  if (contract.authStrategy === 'bearer') return 'openai-compatible';
  return 'custom';
}

function isDmxModelListUserHeader(name: string) {
  const normalized = name.trim().toLowerCase();
  return normalized === 'dmx-api-user' || normalized === 'rix-api-user';
}

function createEmptyAddModelDraft(category: ModelCategory): AddModelDraft {
  const functionTag = defaultFunctionTagForCategory(category);
  return {
    providerId: '',
    search: '',
    remoteModelId: '',
    functionTag,
    modelName: '',
    featureNote: '',
    videoOperationProfileId: undefined,
    audioOperationProfileId: undefined,
  };
}

function addModelBlockReason(
  draft: AddModelDraft,
  providerId: string,
  duplicateModel?: ToolModelRecord,
  provider?: ProviderCardState,
  unfilteredRemoteCount = 0,
  selectedRemote?: RemoteModelOption,
) {
  if (!providerId) return '先新增 API 配置';
  if (!provider) return '先选择有效 API 配置';
  if (isPlaceholderModelListBaseUrl(provider.baseUrl)) return '换成真实中转站地址后再添加模型';
  if (!provider.enabled) return '中转站已停用，启用后再添加模型';
  if (!draft.remoteModelId.trim()) {
    return unfilteredRemoteCount > 0 ? '先从可用模型列表选择模型 ID' : '先拉取模型并加入可用列表';
  }
  if (!selectedRemote) {
    return '请先在可用模型列表中加入并选择模型';
  }
  if (duplicateModel) return `${FUNCTION_TAG_LABELS[draft.functionTag]}已添加`;
  if (
    FUNCTION_TAG_CATEGORY[draft.functionTag] === 'reasoning_multimodal' &&
    !draft.operationProfileId
  ) {
    return '协议待确认：请选择并确认调用协议';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'reasoning_multimodal' && !draft.authStrategy) {
    return '先选择推理鉴权方式';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'video' && !draft.videoOperationProfileId) {
    return '当前视频用途还没有已注册调用协议';
  }
  if (FUNCTION_TAG_CATEGORY[draft.functionTag] === 'audio' && !draft.audioOperationProfileId) {
    return '当前音乐用途还没有已注册调用协议';
  }
  if (!draft.modelName.trim()) return '先填写模型名称';
  return '';
}

function addModelFlowHint(unfilteredRemoteCount: number, hasSelectedRemote: boolean) {
  if (hasSelectedRemote) return '已从可用模型列表带出；这里只能添加列表内模型。';
  if (unfilteredRemoteCount > 0) return '先在可用模型列表中加入模型，再从这里选择。';
  return '先拉取模型，再在可用模型列表中加入要使用的模型。';
}

function modelIdCorrectionHint(unfilteredRemoteCount: number, hasSelectedRemote: boolean) {
  if (hasSelectedRemote) return '来自可用模型列表；移出列表后不能添加。';
  if (unfilteredRemoteCount > 0) return '请先在可用模型列表中加入并选择模型。';
  return '模型 ID 来自可用模型列表。';
}

function isSameProviderOperation(
  model: ToolModelRecord,
  providerId: string,
  remoteModelId: string,
  category: ModelCategory,
  functionTag: ModelFunctionTag,
  operationProfileId?: ReasoningOperationProfileId,
  videoOperationProfileId?: VideoOperationProfileId,
  audioOperationProfileId?: AudioOperationProfileId,
) {
  const isSameBinding =
    model.providerId === providerId &&
    model.category === category &&
    model.operationTag === functionTag &&
    model.remoteModelId.trim().toLowerCase() === remoteModelId.trim().toLowerCase();
  if (!isSameBinding) return false;
  if (category === 'reasoning_multimodal') {
    return model.operation.profileId === operationProfileId;
  }
  if (category === 'video') return model.operation.profileId === videoOperationProfileId;
  if (category === 'audio') return model.operation.profileId === audioOperationProfileId;
  return true;
}

function chooseFunctionTag(
  category: ModelCategory,
  current: ModelFunctionTag,
  remote?: RemoteModelOption,
  remoteModelId = '',
) {
  const selectable = selectableFunctionTagsForModel(category, remote, remoteModelId);
  if (selectable.includes(current)) return current;
  return selectable[0] ?? defaultFunctionTagForCategory(category);
}

function chooseFunctionTagForBinding(
  category: ModelCategory,
  current: ModelFunctionTag,
  remote: RemoteModelOption | undefined,
  remoteModelId: string,
  providerId: string,
  models: ToolModelRecord[],
  operationProfileId?: ReasoningOperationProfileId,
  videoOperationProfileId?: VideoOperationProfileId,
  audioOperationProfileId?: AudioOperationProfileId,
) {
  const selectable = selectableFunctionTagsForModel(category, remote, remoteModelId);
  const usedTags = new Set(
    models
      .filter((model) =>
        isSameProviderOperation(
          model,
          providerId,
          remoteModelId,
          category,
          model.operationTag,
          operationProfileId,
          videoOperationProfileId,
          audioOperationProfileId,
        ),
      )
      .map((model) => model.operationTag),
  );
  if (selectable.includes(current) && !usedTags.has(current)) return current;
  return (
    selectable.find((functionTag) => !usedTags.has(functionTag)) ??
    chooseFunctionTag(category, current, remote, remoteModelId)
  );
}

function selectableFunctionTagsForDraft(
  category: ModelCategory,
  draft: AddModelDraft,
  remote?: RemoteModelOption,
) {
  return selectableFunctionTagsForModel(category, remote, draft.remoteModelId);
}

function selectableFunctionTagsForModel(
  category: ModelCategory,
  remote?: RemoteModelOption,
  remoteModelId = '',
) {
  const categoryAllowed = FUNCTION_TAGS_BY_CATEGORY[category];
  const identityTags = remoteModelId.trim()
    ? inferFunctionTagsForRemoteModel(remoteModelId, category)
    : [];
  const inferredTags = [...(remote?.inferredTags ?? []), ...identityTags];
  const filtered = inferredTags.filter((tag) => categoryAllowed.includes(tag));
  if (remoteModelId.trim() && (category === 'image' || category === 'audio')) {
    return uniqueFunctionTags(filtered);
  }
  const fallback = defaultFunctionTagForCategory(category);
  const next = filtered.length ? filtered : [fallback];
  return uniqueFunctionTags(next.filter((tag) => categoryAllowed.includes(tag)));
}

function defaultFunctionTagForCategory(category: ModelCategory): ModelFunctionTag {
  return FUNCTION_TAGS_BY_CATEGORY[category][0] ?? 'reasoning';
}

function uniqueFunctionTags(tags: ModelFunctionTag[]) {
  return Array.from(new Set(tags));
}

function uniqueValues<T>(values: T[]) {
  return Array.from(new Set(values));
}

function recommendedModelName(remote: RemoteModelOption, functionTag: ModelFunctionTag) {
  if (
    remote.remoteModelId === 'wan2.7-i2v-2026-04-25' ||
    remote.remoteModelId === 'wan2.7-r2v-2026-06-12'
  ) {
    const profileId = defaultVideoOperationProfileForFunctionTag(functionTag, remote.remoteModelId);
    const profileLabel = profileId ? VIDEO_OPERATION_PROFILE_LABELS[profileId] : undefined;
    if (profileLabel) return profileLabel.replace(/^DMXAPI\s+/, '');
  }
  return remote.displayName || remote.remoteModelId;
}

function createRemoteSelectionValue(providerId: string, remoteModelId: string) {
  return `${providerId}::${remoteModelId}`;
}

function parseRemoteSelectionValue(value: string) {
  const separatorIndex = value.indexOf('::');
  if (separatorIndex < 1) return null;
  const providerId = value.slice(0, separatorIndex);
  const remoteModelId = value.slice(separatorIndex + 2);
  if (!providerId || !remoteModelId) return null;
  return { providerId, remoteModelId };
}

function emptyGroupedRemoteOptionLabel(
  providers: ProviderCardState[],
  unfilteredRemoteCount: number,
  search: string,
) {
  if (!providers.length) return '先新增 API 配置';
  if (search.trim() && unfilteredRemoteCount > 0) return '没有匹配模型';
  if (providers.some((provider) => provider.modelIndexStatus === 'failed')) {
    return '拉取失败，请先重试或检查可用列表';
  }
  if (!providers.some((provider) => provider.modelIndexStatus === 'ready')) {
    return '先拉取模型索引';
  }
  return '当前类别暂无模型';
}

function defaultProviderId(state: ApiSettingsState) {
  return state.providers.find((provider) => provider.isDefault)?.id ?? state.providers[0]?.id ?? '';
}

function providerName(state: ApiSettingsState, providerId: string) {
  return state.providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

function modelStoredName(model: ToolModelRecord) {
  const name = model.modelName || model.displayName || model.remoteModelId;
  return name.trim() || model.remoteModelId;
}

function modelDisplayName(model: ToolModelRecord) {
  const name = modelStoredName(model);
  const profileDisplayName = findModelCapabilityProfile(model.remoteModelId)?.displayName;
  // Legacy records generated names by appending a capability label to the
  // remote model's canonical name (for example, `gpt-image-2 生图`). Keep
  // that narrow compatibility projection, but only when the prefix is a
  // known canonical name. A user supplied name such as `主力生图` stays intact.
  return (
    stripGeneratedFunctionSuffix(
      name,
      model.functionTags,
      [model.remoteModelId, profileDisplayName].filter(
        (value): value is string => Boolean(value),
      ),
    ) || model.remoteModelId
  );
}

function stripGeneratedFunctionSuffix(
  name: string,
  functionTags: ModelFunctionTag[],
  generatedBases: string[],
) {
  const trimmed = name.trim();
  const hasCanonicalPrefix = generatedBases.some((base) => {
    const normalizedBase = base.trim();
    return (
      normalizedBase.length > 0 &&
      (trimmed === normalizedBase || trimmed.startsWith(`${normalizedBase} `))
    );
  });
  if (!hasCanonicalPrefix) return trimmed;
  const tagLabels = functionTags
    .map((tag) => FUNCTION_TAG_LABELS[tag])
    .sort((a, b) => b.length - a.length);
  for (const label of tagLabels) {
    const suffix = ` ${label}`;
    if (trimmed.endsWith(suffix)) return trimmed.slice(0, -suffix.length).trim();
  }
  return trimmed;
}

function sumIndexedModels(state: ApiSettingsState) {
  return state.modelIndexes.reduce(
    (sum, index) =>
      sum + index.models.filter((model) => isSupportedModelCategory(model.inferredCategory)).length,
    0,
  );
}

function isSupportedModelCategory(category: ModelCategory): category is SupportedModelCategory {
  return SUPPORTED_CATEGORY_SET.has(category);
}

function isRemoteModelInIndex(
  state: ApiSettingsState,
  model: Pick<ToolModelRecord, 'providerId' | 'remoteModelId'>,
) {
  const index = state.modelIndexes.find((item) => item.providerId === model.providerId);
  // A missing index is a legacy/manual binding created before the first model
  // pull. Once an index exists, it is authoritative for connection-result
  // presentation just as it is for callable-model filtering.
  return !index || index.models.some((item) => item.remoteModelId === model.remoteModelId);
}

function loadDiagnosticReason(diagnostic: ApiSettingsLoadDiagnostic) {
  if (diagnostic.code === 'settings-migration-not-persisted') {
    return '配置已读取，但更新保存失败；请重试读取或重新保存配置。';
  }
  if (diagnostic.code === 'vault_mismatch') {
    return '发现未关联当前中转站的本地 Key；请检查并清理不再使用的配置。';
  }
  return diagnostic.reason;
}

function filterRemoteModels(models: RemoteModelOption[], search = '') {
  const query = search.trim().toLowerCase();
  if (!query) return models;
  return models.filter((model) => remoteModelOptionSearchText(model).includes(query));
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function modelIndexLabel(provider: ProviderCardState) {
  if (provider.modelIndexStatus === 'loading') return '拉取中';
  if (provider.modelIndexStatus === 'failed') return '失败';
  if (provider.modelIndexStatus === 'ready') return '';
  return '未拉取';
}

function modelGroupConnectionIdentity(state: ApiSettingsState, category: ModelCategory) {
  return state.models
    .filter((model) => model.category === category)
    .map((model) => {
      const provider = state.providers.find((item) => item.id === model.providerId);
      return [
        model.id,
        model.remoteModelId,
        provider
          ? `${providerVerificationFingerprint(provider)}@${provider.configRevision ?? 0}`
          : 'provider-missing',
      ].join(':');
    })
    .sort()
    .join('|');
}

function laneIcon(category: ModelCategory) {
  if (category === 'image') return <ImageIcon size={20} strokeWidth={2} />;
  return <BrainCircuit size={20} strokeWidth={2} />;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function readImportFileText(file: File) {
  if (typeof file.text === 'function') return file.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('配置文件读取失败。'));
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.readAsText(file);
  });
}

async function saveSessionCredential(providerId: string, credential: string) {
  return mutateSessionCredential('PUT', { providerId, credential });
}

async function clearSessionCredential(providerId: string) {
  return mutateSessionCredential('DELETE', { providerId });
}

async function mutateSessionCredential(method: 'PUT' | 'DELETE', body: Record<string, string>) {
  const response = await fetch('/api/session/provider-credential', {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(parsed?.error?.code ?? `HTTP_${response.status}`);
  window.dispatchEvent(new CustomEvent('spine:provider-credentials-changed'));
  return parsed;
}
