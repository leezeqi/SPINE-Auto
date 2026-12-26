import { Check, RefreshCw, Trash2, X } from 'lucide-react';
import {
  resolveSourceIdentity,
  type ProviderCardState,
} from '../../domain/api-settings';
import {
  providerFailureSummary,
  providerPullBlockReason,
} from './workbenchHelpers';

export function ProviderCard({
  provider,
  keyFingerprint,
  isPulling,
  isConfirmingDelete,
  mutationsBlocked,
  onPull,
  onToggle,
  onEdit,
  onRequestDelete,
  onDelete,
  onCancelDelete,
}: {
  provider: ProviderCardState;
  keyFingerprint?: string;
  isPulling: boolean;
  isConfirmingDelete: boolean;
  mutationsBlocked: boolean;
  onPull: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
}) {
  const identity = resolveSourceIdentity({
    providerId: provider.id,
    providerName: provider.name,
    providerProfileId: provider.profileId,
    baseUrl: provider.baseUrl,
    fingerprints: keyFingerprint ? { [provider.id]: keyFingerprint } : undefined,
  });

  const pullBlockReason = providerPullBlockReason(provider, isPulling);
  const syncing = isPulling || provider.modelIndexStatus === 'loading';
  const indexFailed =
    provider.enabled &&
    provider.apiKeyStored &&
    (provider.modelIndexState === 'failed' || provider.modelIndexStatus === 'failed');

  const dotTone = !provider.enabled
    ? 'is-muted'
    : !provider.apiKeyStored
      ? 'is-warn'
      : indexFailed && provider.remoteModelCount === 0
        ? 'is-danger'
        : provider.remoteModelCount > 0
          ? 'is-ok'
          : 'is-warn';

  const hostDisplay = identity.hostHint || provider.baseUrl || '未填写地址';

  return (
    <div
      className={`st-channel-row ${provider.enabled ? '' : 'is-disabled'}`}
      aria-label={`${provider.name}接口配置`}
    >
      <div className="st-channel-main">
        <span className={`st-status-dot ${dotTone}`} aria-hidden="true" />
        <div className="st-channel-info">
          <div className="st-channel-title-line">
            <strong className="st-channel-name" title={provider.name}>
              {provider.name}
            </strong>
            <span className="st-channel-kind-tag">{identity.kindLabel}</span>
          </div>
          <div className="st-channel-meta-line">
            {provider.apiKeyStored ? (
              <span>{identity.credentialHint || 'Key 已保存'}</span>
            ) : (
              <span className="is-warn-text">尚未填写 Key</span>
            )}
            <span aria-hidden="true">·</span>
            <span className="st-channel-host" title={provider.baseUrl}>
              {hostDisplay}
            </span>
            {indexFailed && provider.probeMessage ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="is-danger-text" role="status">
                  {providerFailureSummary(provider.probeMessage)}
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="st-channel-controls">
        {isConfirmingDelete ? (
          <div className="st-channel-confirm" role="group" aria-label={`${provider.name}删除确认`}>
            <span>确认删除？</span>
            <button
              type="button"
              className="st-mini-icon-btn is-danger"
              title="确认删除"
              aria-label="确认删除中转站"
              disabled={mutationsBlocked}
              onClick={onDelete}
            >
              <Check size={13} />
            </button>
            <button
              type="button"
              className="st-mini-icon-btn"
              title="取消删除"
              aria-label="取消删除中转站"
              onClick={onCancelDelete}
            >
              <X size={13} />
            </button>
          </div>
        ) : (
          <>
            {!provider.apiKeyStored ? (
              <button
                type="button"
                className="st-inline-link is-accent"
                disabled={mutationsBlocked}
                onClick={onEdit}
              >
                填写 Key
              </button>
            ) : syncing ? (
              <span className="st-channel-count">正在同步…</span>
            ) : provider.remoteModelCount > 0 ? (
              <span className="st-channel-count">{provider.remoteModelCount} 款可用</span>
            ) : provider.enabled ? (
              <button
                type="button"
                className="st-inline-link"
                disabled={mutationsBlocked || Boolean(pullBlockReason)}
                title={pullBlockReason || '从该通道获取可用模型'}
                onClick={onPull}
              >
                同步模型
              </button>
            ) : null}

            {provider.apiKeyStored && (
              <button
                type="button"
                className="st-mini-icon-btn"
                title={pullBlockReason || '同步远端模型库'}
                aria-label={`${provider.name}刷新模型列表`}
                disabled={mutationsBlocked || syncing || Boolean(pullBlockReason)}
                onClick={onPull}
              >
                <RefreshCw className={syncing ? 'spin' : ''} size={13} aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              className="st-ghost-btn is-compact"
              title="编辑通道名称、API Key 或接口地址"
              aria-label={`修改配置：${provider.name}`}
              disabled={mutationsBlocked}
              onClick={onEdit}
            >
              编辑
            </button>

            <button
              type="button"
              className="st-mini-icon-btn is-danger-hover"
              title="删除此通道及本地保存的 Key"
              aria-label={`删除${provider.name}`}
              disabled={mutationsBlocked}
              onClick={onRequestDelete}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>

            <button
              type="button"
              role="switch"
              aria-checked={provider.enabled}
              aria-label={provider.enabled ? `停用${provider.name}` : `启用${provider.name}`}
              title={provider.enabled ? '停用此通道' : '启用此通道'}
              className="st-ui-switch"
              data-on={provider.enabled}
              disabled={mutationsBlocked}
              onClick={onToggle}
            >
              <span className="st-ui-switch-thumb" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
