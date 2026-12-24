import { useState } from 'react';
import {
  BrainCircuit,
  Check,
  Image as ImageIcon,
  Minus,
  Plus,
  RefreshCw,
  Save,
  Search,
  X,
} from 'lucide-react';
import {
  FUNCTION_TAG_LABELS,
  type ModelCategory,
  type ProviderCardState,
  type RemoteModelOption,
} from '../../domain/api-settings';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import {
  REMOTE_CATEGORY_CONTEXT_LABELS,
  filterRemoteModels,
  formatDateTime,
  providerPullBlockReason,
  providerStatus,
  uniqueFunctionTags,
} from './workbenchHelpers';

export function laneIcon(category: ModelCategory) {
  if (category === 'image') return <ImageIcon size={20} strokeWidth={2} />;
  return <BrainCircuit size={20} strokeWidth={2} />;
}

export function ProviderAvailableModelsDialog({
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

export function ProviderModelIndexDialog({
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
