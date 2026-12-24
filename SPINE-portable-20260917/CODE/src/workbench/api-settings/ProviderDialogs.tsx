import { useState } from 'react';
import { Check, X } from 'lucide-react';
import {
  PROVIDER_PROFILE_LABELS,
  modelListContractForProviderProfile,
  type ProviderProfileId,
  type SanitizedImportPreview,
} from '../../domain/api-settings';
import { SecretInput } from './SecretInput';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import {
  DMXAPI_BASE_URL,
  type ApiToast,
  type ProviderDialogDraft,
} from './workbenchHelpers';

export function ApiToastRegion({ toast }: { toast: ApiToast }) {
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

export function ApiImportPreviewDialog({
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

export function ProviderDialog({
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

export function SecretClearDialog({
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
