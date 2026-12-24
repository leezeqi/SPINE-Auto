import {
  Boxes,
  Check,
  DownloadCloud,
  KeyRound,
  List,
  Power,
  Settings2,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type { ProviderCardState, ToolModelRecord } from '../../domain/api-settings';
import {
  providerHealthStatus,
  providerModelCountState,
  providerPullBlockReason,
  type ProviderConnectionUiState,
} from './workbenchHelpers';

export function ProviderCard({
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
