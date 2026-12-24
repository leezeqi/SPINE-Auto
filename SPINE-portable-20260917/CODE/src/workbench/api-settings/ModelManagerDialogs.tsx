import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Minus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  AUDIO_OPERATION_PROFILE_LABELS,
  FUNCTION_TAG_LABELS,
  MODEL_AUTH_STRATEGY_LABELS,
  MODEL_CATEGORY_LABELS,
  REASONING_OPERATION_PROFILE_LABELS,
  VIDEO_OPERATION_PROFILE_LABELS,
  audioOperationProfilesForModel,
  defaultAudioOperationProfileForModel,
  defaultReasoningAuthStrategy,
  defaultVideoOperationProfileForFunctionTag,
  reasoningAuthStrategiesForProfile,
  reasoningModelProtocolForRemoteModel,
  reasoningProtocolSummaryForProfile,
  reskinModelIssue,
  videoOperationForProfile,
  videoOperationProfilesForFunctionTag,
  type AudioOperationProfileId,
  type ModelCategory,
  type ModelFunctionTag,
  type ModelInvocationAuthStrategy,
  type ProviderCardState,
  type ProviderProfileId,
  type ReasoningOperationProfileId,
  type RemoteModelOption,
  type ToolModelRecord,
  type VideoOperationProfileId,
} from '../../domain/api-settings';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import {
  FUNCTION_TAG_CATEGORY,
  addModelBlockReason,
  addModelFlowHint,
  chooseFunctionTagForBinding,
  createRemoteSelectionValue,
  emptyGroupedRemoteOptionLabel,
  isSameProviderOperation,
  modelDisplayName,
  modelIdCorrectionHint,
  modelStoredName,
  reskinNote,
  selectableFunctionTagsForDraft,
  uniqueFunctionTags,
  uniqueValues,
  visibleModelState,
  type AddModelDraft,
  type ModelConnectionUiState,
  type RemoteModelProviderGroup,
} from './workbenchHelpers';

export function CapabilityModelManagerDialog({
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
    const nextReasoningProtocol = reasoningModelProtocolForRemoteModel(remoteModelId);
    const operationProfileId =
      category === 'reasoning_multimodal' ? nextReasoningProtocol.recommendedProfileId : undefined;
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

export function ModelDetailDialog({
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
