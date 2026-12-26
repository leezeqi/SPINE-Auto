import { useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import {
  PROVIDER_DRIVER_PRESETS,
  PROVIDER_PROFILE_LABELS,
  modelListContractForProviderProfile,
  suggestDistinctProviderName,
  type ProviderCardState,
  type ProviderDriverPreset,
  type ProviderProfileId,
  type SanitizedImportPreview,
} from '../../domain/api-settings';
import { SecretInput } from './SecretInput';
import { useApiDialogFocusTrap } from './useApiDialogFocusTrap';
import {
  GEMINI_OFFICIAL_BASE_URL,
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
      aria-label="团队配置模板导入预览"
      tabIndex={-1}
    >
      <strong>确认导入配置模板</strong>
      <span>
        将导入 {preview.added} 个接口通道与 {preview.modelBindings.length} 个模型配置（导入后默认停用且不含他人密钥，只需填入你自己的 API Key 即可使用）。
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

function inferPresetIdFromDraft(draft: ProviderDialogDraft): ProviderDriverPreset['presetId'] {
  const url = draft.baseUrl.trim().toLowerCase();
  if (draft.profileId === 'gemini' || url.includes('generativelanguage.googleapis.com')) return 'gemini';
  if (url.includes('api.hajimi.chat')) return 'hajimi';
  if (draft.profileId === 'dmxapi' && (!url || url.includes('dmxapi.cn'))) return 'dmxapi';
  return 'custom';
}

export function ProviderDialog({
  error,
  draft,
  existingProviders = [],
  editingProviderId = '',
  hasStoredSecret,
  mutationsBlocked,
  isEdit,
  isSaving = false,
  onChange,
  onClearSecret,
  onClose,
  onSave,
}: {
  error: string;
  draft: ProviderDialogDraft;
  existingProviders?: ReadonlyArray<Pick<ProviderCardState, 'id' | 'name' | 'profileId' | 'baseUrl'>>;
  editingProviderId?: string;
  hasStoredSecret: boolean;
  mutationsBlocked: boolean;
  isEdit: boolean;
  isSaving?: boolean;
  onChange: (draft: ProviderDialogDraft) => void;
  onClearSecret: () => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const [confirmingClearSecret, setConfirmingClearSecret] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<ProviderDriverPreset['presetId']>(() =>
    inferPresetIdFromDraft(draft),
  );
  const dialogRef = useApiDialogFocusTrap<HTMLElement>(onClose);
  const activePreset =
    PROVIDER_DRIVER_PRESETS.find((item) => item.presetId === selectedPresetId) ??
    PROVIDER_DRIVER_PRESETS[0];

  const sameHostCount = existingProviders.filter((p) => {
    if (p.id === editingProviderId) return false;
    if (selectedPresetId === 'gemini') return p.profileId === 'gemini';
    if (selectedPresetId === 'dmxapi') return p.baseUrl.toLowerCase().includes('dmxapi.cn');
    if (selectedPresetId === 'hajimi') return p.baseUrl.toLowerCase().includes('hajimi.chat');
    return false;
  }).length;

  const selectPreset = (preset: ProviderDriverPreset) => {
    setSelectedPresetId(preset.presetId);
    const nextContract = modelListContractForProviderProfile(preset.profileId);
    const suggestedName = suggestDistinctProviderName(
      preset.defaultAlias,
      existingProviders,
      editingProviderId,
    );
    onChange({
      ...draft,
      name: suggestedName,
      baseUrl: preset.defaultBaseUrl,
      profileId: preset.profileId,
      modelListPath: nextContract.path,
      modelsUrl: '',
      modelListUser: preset.profileId === 'dmxapi' ? draft.modelListUser : '',
    });
  };

  const showDirectBaseUrl = isEdit || activePreset.needsBaseUrlInput;
  const canSave = !mutationsBlocked && !isSaving && Boolean(draft.name.trim() && draft.baseUrl.trim());

  return (
    <div className="api-dialog-backdrop" role="presentation">
      <section
        ref={dialogRef}
        className="api-dialog api-provider-dialog st-provider-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-label={isEdit ? '修改配置通道' : '新增配置通道'}
        aria-describedby={error ? 'api-provider-save-error' : undefined}
      >
        <header className="api-dialog-head">
          <div>
            <span className="section-kicker">{isEdit ? '编辑配置通道' : '一步接入 API 通道'}</span>
            <h2>{isEdit ? `修改「${draft.name || '接口配置'}」` : '新增 API 配置通道'}</h2>
          </div>
          <button
            className="icon-tool"
            type="button"
            title="关闭"
            aria-label="关闭中转站配置"
            disabled={isSaving}
            onClick={onClose}
          >
            <X size={16} />
            <span className="sr-only">关闭</span>
          </button>
        </header>

        {!isEdit && (
          <div className="st-preset-picker" role="radiogroup" aria-label="选择接口平台类型">
            {PROVIDER_DRIVER_PRESETS.map((preset) => {
              const active = preset.presetId === selectedPresetId;
              return (
                <button
                  key={preset.presetId}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`st-preset-card ${active ? 'is-active' : ''}`}
                  onClick={() => selectPreset(preset)}
                >
                  <div className="st-preset-card-top">
                    <span className={`st-channel-badge is-${preset.kind}`}>
                      {preset.kind === 'official' ? '官方' : preset.kind === 'relay' ? '中转' : '自定义'}
                    </span>
                    <strong>{preset.title}</strong>
                  </div>
                  <small>{preset.subtitle}</small>
                </button>
              );
            })}
          </div>
        )}

        <div className="st-provider-form">
          <label className="field-stack">
            <span>配置别名（选模型时显示，方便区分不同额度/账号）</span>
            <input
              data-dialog-initial-focus={!isEdit ? undefined : true}
              value={draft.name}
              placeholder="例如：DMX-项目组正式 / Gemini 个人付费号"
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
            />
            {sameHostCount > 0 && !isEdit ? (
              <small className="field-help is-highlight">
                检测到你已有 {sameHostCount} 个同平台配置，建议用别名注明用途（如「个人测试」「项目组」），选模型时会自动按此别名分组并显示 Key 尾号。
              </small>
            ) : null}
          </label>

          {showDirectBaseUrl && (
            <label className="field-stack">
              <span>接口地址 (Base URL)</span>
              <input
                aria-label="中转站地址"
                value={draft.baseUrl}
                onChange={(event) => onChange({ ...draft, baseUrl: event.target.value })}
                placeholder={
                  draft.profileId === 'gemini' ? GEMINI_OFFICIAL_BASE_URL : 'https://example.com/v1'
                }
              />
            </label>
          )}

          <div className="field-stack api-provider-secret-field">
            <span>{isEdit && hasStoredSecret ? '更换 API Key（留空则保留原 Key）' : 'API Key'}</span>
            <SecretInput
              value={draft.apiKeyDraft}
              onChange={(apiKeyDraft) => onChange({ ...draft, apiKeyDraft })}
              placeholder={
                isEdit && hasStoredSecret
                  ? '已保存加密 Key；如需更换请粘贴新 Key'
                  : activePreset.keyPlaceholder
              }
            />
            <small className="field-help">
              {activePreset.keyHelp} 密钥仅加密保存在本机浏览器与当前本地会话，不会写入任何导出文件。
            </small>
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
                  清除已保存的 Key
                </button>
              )
            ) : null}
          </div>

          <details className="st-advanced-details">
            <summary>
              <span>高级连接参数（协议类型 / 接口基址 / 列表路径，一般无需修改）</span>
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="st-advanced-grid">
              {!showDirectBaseUrl && (
                <label className="field-stack">
                  <span>接口地址（已自动预填，可改为自建反代地址）</span>
                  <input
                    aria-label="中转站地址"
                    value={draft.baseUrl}
                    onChange={(event) => onChange({ ...draft, baseUrl: event.target.value })}
                  />
                </label>
              )}
              <label className="field-stack">
                <span>底层服务类型</span>
                <select
                  value={draft.profileId}
                  onChange={(event) => {
                    const nextProfileId = event.target.value as ProviderProfileId;
                    const nextContract = modelListContractForProviderProfile(nextProfileId);
                    onChange({
                      ...draft,
                      profileId: nextProfileId,
                      modelListPath: nextContract.path,
                      modelsUrl: '',
                      modelListUser: nextProfileId === 'dmxapi' ? draft.modelListUser : '',
                    });
                  }}
                >
                  {Object.entries(PROVIDER_PROFILE_LABELS).map(([profileId, label]) => (
                    <option key={profileId} value={profileId}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field-stack">
                <span>模型列表路径</span>
                <input
                  value={draft.modelListPath}
                  onChange={(event) => onChange({ ...draft, modelListPath: event.target.value })}
                  placeholder="/models 或 /v1/models"
                />
              </label>
              <label className="field-stack">
                <span>模型列表完整地址（可选，同源覆盖）</span>
                <input
                  value={draft.modelsUrl}
                  onChange={(event) => onChange({ ...draft, modelsUrl: event.target.value })}
                  placeholder="留空则自动按上方路径拼接"
                />
              </label>
              {draft.profileId === 'dmxapi' ? (
                <label className="field-stack">
                  <span>DMX 账号标识头（可选，一般留空）</span>
                  <input
                    aria-label="模型列表账号标识"
                    autoComplete="off"
                    value={draft.modelListUser}
                    onChange={(event) =>
                      onChange({ ...draft, modelListUser: event.target.value.replace(/[\r\n]/g, '') })
                    }
                    placeholder="一般留空"
                  />
                </label>
              ) : null}
            </div>
          </details>
        </div>

        {error ? (
          <p className="api-provider-save-error" id="api-provider-save-error" role="alert">
            {error}
          </p>
        ) : null}

        <footer className="api-dialog-actions">
          <button className="secondary-action" type="button" disabled={isSaving} onClick={onClose}>
            取消
          </button>
          <button className="api-primary-icon" type="button" disabled={!canSave} onClick={onSave}>
            <Check size={16} />
            <span>
              {isSaving
                ? '正在保存并同步…'
                : isEdit
                  ? '保存并同步模型'
                  : '保存并自动获取模型'}
            </span>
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
      <span>清除后，该通道不能获取模型或发起生成，直到重新填写 Key。</span>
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
