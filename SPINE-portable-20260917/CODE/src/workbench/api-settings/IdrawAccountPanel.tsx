import {
  Check,
  LogIn,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_IDRAW_ENABLED_MODEL_IDS,
  IDRAW_FAMILY_LABELS,
  IDRAW_FAMILY_ORDER,
  type IdrawModelFamily,
  type IdrawOuValue,
} from '../../domain/api-settings/idrawImageCatalog';
import {
  fetchIdrawStatus,
  IDRAW_OU_CHOICES,
  loginIdraw,
  logoutIdraw,
  pullIdrawModels,
  saveIdrawEnabledModels,
  subscribeIdrawChanged,
  type IdrawAccountStatus,
  type IdrawModelSummary,
} from './idrawClient';
import './idraw-panel.css';

function formatPulledTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function IdrawLoginDialog({
  currentStatus,
  onClose,
  onSuccess,
}: {
  currentStatus?: IdrawAccountStatus | null;
  onClose: () => void;
  onSuccess?: (status: IdrawAccountStatus) => void;
}) {
  const [account, setAccount] = useState(currentStatus?.account ?? '');
  const [password, setPassword] = useState('');
  const [ou, setOu] = useState<IdrawOuValue>(
    (IDRAW_OU_CHOICES.some((item) => item.value === currentStatus?.ou) ? currentStatus?.ou : '') as IdrawOuValue,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const accountInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    accountInputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (!account.trim() || !password) {
      setErrorMessage('请填写小绘的域账号和密码。');
      return;
    }
    setSubmitting(true);
    setErrorMessage('');
    const result = await loginIdraw({ account, password, ou });
    setSubmitting(false);
    if (!result.ok) {
      setErrorMessage(result.message);
      return;
    }
    setPassword('');
    onSuccess?.(result.status);
    onClose();
  };

  const isSwitch = Boolean(currentStatus?.loggedIn);
  const currentWho = currentStatus?.name
    ? `${currentStatus.name}${currentStatus.account ? `（${currentStatus.account}）` : ''}`
    : currentStatus?.account || '';

  return (
    <div className="idraw-dialog-backdrop" onClick={() => !submitting && onClose()}>
      <section
        className="idraw-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={isSwitch ? '切换小绘账号' : '登录公司小绘'}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="idraw-dialog-head">
          <div>
            <h2>{isSwitch ? '切换小绘账号' : '登录公司小绘'}</h2>
            <p>
              {isSwitch && currentWho
                ? `当前已登录 ${currentWho}，输入另一个账号登录即可切换。`
                : '登录公司域账号后无需 API Key，支持随时拉取公司小绘最新生图模型并自主启用（凭据本机加密存储）。'}
            </p>
          </div>
          <button
            type="button"
            className="idraw-dialog-close"
            aria-label="关闭登录窗口"
            disabled={submitting}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>

        <form className="idraw-form" onSubmit={(event) => void handleSubmit(event)}>
          <label className="idraw-field">
            <span>公司域账号</span>
            <input
              ref={accountInputRef}
              type="text"
              value={account}
              placeholder="例如 zhangsan（可省略 @dobest.com）"
              autoComplete="username"
              disabled={submitting}
              onChange={(event) => setAccount(event.target.value)}
            />
          </label>
          <label className="idraw-field">
            <span>密码</span>
            <input
              type="password"
              value={password}
              autoComplete="current-password"
              disabled={submitting}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="idraw-field">
            <span>组织</span>
            <select
              value={ou}
              disabled={submitting}
              onChange={(event) => setOu(event.target.value as IdrawOuValue)}
            >
              {IDRAW_OU_CHOICES.map((option) => (
                <option key={option.value || 'default'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {errorMessage && (
            <p className="idraw-card-error" role="alert">
              {errorMessage}
            </p>
          )}

          <div className="idraw-dialog-foot">
            <button type="button" className="idraw-btn" disabled={submitting} onClick={onClose}>
              取消
            </button>
            <button type="submit" className="idraw-btn is-primary" disabled={submitting}>
              <LogIn size={14} />
              <span>{submitting ? '正在登录…' : isSwitch ? '登录并切换' : '登录'}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

export function IdrawModelManagerDialog({
  status,
  pulling,
  onPull,
  onStatusUpdated,
  onClose,
}: {
  status: IdrawAccountStatus;
  pulling: boolean;
  onPull: () => Promise<void>;
  onStatusUpdated: (next: IdrawAccountStatus) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [familyFilter, setFamilyFilter] = useState<'all' | IdrawModelFamily>('all');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [showDeprecated, setShowDeprecated] = useState(false);
  const [draftEnabled, setDraftEnabled] = useState<string[]>(() => [...status.enabledModelIds]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  // Keep draft synchronized with any newly-removed models after a fresh pull while preserving user's choices.
  const readyIdSet = useMemo(
    () => new Set(status.models.filter((m) => m.ready && !m.disabledOnServer).map((m) => m.remoteModelId)),
    [status.models],
  );

  useEffect(() => {
    setDraftEnabled((prev) => {
      const filtered = prev.filter((id) => readyIdSet.has(id));
      return filtered.length ? filtered : [...status.enabledModelIds];
    });
  }, [readyIdSet, status.enabledModelIds]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving && !pulling) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving, pulling]);

  const draftSet = useMemo(() => new Set(draftEnabled), [draftEnabled]);
  const initialSet = useMemo(() => new Set(status.enabledModelIds), [status.enabledModelIds]);
  const hasChanges =
    draftEnabled.length !== status.enabledModelIds.length ||
    draftEnabled.some((id) => !initialSet.has(id));

  const familyCounts = useMemo(() => {
    const counts: Partial<Record<IdrawModelFamily, number>> = {};
    for (const model of status.models) {
      if (model.disabledOnServer && !showDeprecated) continue;
      counts[model.family] = (counts[model.family] ?? 0) + 1;
    }
    return counts;
  }, [status.models, showDeprecated]);

  const availableFamilies = useMemo(
    () => IDRAW_FAMILY_ORDER.filter((fam) => (familyCounts[fam] ?? 0) > 0),
    [familyCounts],
  );

  const deprecatedCount = useMemo(
    () => status.models.filter((m) => m.disabledOnServer).length,
    [status.models],
  );

  const readyCount = useMemo(
    () => status.models.filter((m) => m.ready && !m.disabledOnServer).length,
    [status.models],
  );

  const visibleModels = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return status.models.filter((model) => {
      if (model.disabledOnServer && !showDeprecated) return false;
      if (familyFilter !== 'all' && model.family !== familyFilter) return false;
      if (onlyEnabled && !draftSet.has(model.remoteModelId)) return false;
      if (!kw) return true;
      const hay = [
        model.displayName,
        model.shortName,
        model.remoteModelId,
        model.upstreamModelId ?? '',
        model.payloadKey,
        model.description ?? '',
        IDRAW_FAMILY_LABELS[model.family] ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [status.models, showDeprecated, familyFilter, onlyEnabled, draftSet, search]);

  const toggleModel = (model: IdrawModelSummary) => {
    if (!model.ready || model.disabledOnServer) return;
    setSaveError('');
    setDraftEnabled((current) =>
      current.includes(model.remoteModelId)
        ? current.filter((id) => id !== model.remoteModelId)
        : [...current, model.remoteModelId],
    );
  };

  const selectAllReskinCompatible = () => {
    setSaveError('');
    const ids = status.models
      .filter((m) => m.ready && !m.disabledOnServer && m.maxReferenceCount >= 4)
      .map((m) => m.remoteModelId);
    setDraftEnabled(ids);
  };

  const selectAllReady = () => {
    setSaveError('');
    const ids = status.models
      .filter((m) => m.ready && !m.disabledOnServer)
      .map((m) => m.remoteModelId);
    setDraftEnabled(ids);
  };

  const resetToDefault = () => {
    setSaveError('');
    setDraftEnabled(DEFAULT_IDRAW_ENABLED_MODEL_IDS.filter((id) => readyIdSet.has(id)));
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    const result = await saveIdrawEnabledModels(draftEnabled);
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.message);
      return;
    }
    onStatusUpdated(result.status);
    onClose();
  };

  const pulledLabel = formatPulledTime(status.pulledAt);

  return (
    <div className="idraw-dialog-backdrop" onClick={() => !saving && !pulling && onClose()}>
      <section
        className="idraw-dialog idraw-manager-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="公司小绘模型管理"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="idraw-dialog-head">
          <div>
            <div className="idraw-manager-title-row">
              <h2>公司小绘 · 模型管理</h2>
              <span className="idraw-pill is-accent">
                已启用 {draftEnabled.length} / 可用 {readyCount}
              </span>
              {status.appRelease ? (
                <span className="idraw-pill">小绘 v{status.appRelease.split('-')[0]}</span>
              ) : null}
            </div>
            <p>
              勾选启用的模型会同步至下方「生图模型」列表与换皮选择器。
              {pulledLabel ? ` 上次实时拉取：${pulledLabel}。` : ' 点击右上角「拉取最新」即可从小绘实时同步最新上架模型。'}
            </p>
          </div>
          <div className="idraw-manager-head-actions">
            <button
              type="button"
              className="idraw-btn"
              disabled={pulling || saving}
              onClick={() => void onPull()}
            >
              <RefreshCw size={13} className={pulling ? 'idraw-spin' : undefined} />
              <span>{pulling ? '拉取中…' : '拉取最新'}</span>
            </button>
            <button
              type="button"
              className="idraw-dialog-close"
              aria-label="关闭模型管理"
              disabled={saving || pulling}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {status.newlyDiscoveredIds.length > 0 ? (
          <div className="idraw-new-banner" role="status">
            <Sparkles size={14} />
            <span>
              最近一次拉取发现 <strong>{status.newlyDiscoveredIds.length}</strong> 款新上线模型，已在下方标出「新增」，可按需勾选启用。
            </span>
          </div>
        ) : null}

        <div className="idraw-manager-toolbar">
          <label className="idraw-search-box">
            <Search size={14} />
            <input
              type="text"
              placeholder="搜索模型名、底层模型 ID 或功能…"
              aria-label="搜索公司小绘模型"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <div className="idraw-quick-actions">
            <button type="button" className="idraw-link-btn" onClick={selectAllReskinCompatible}>
              全选换皮可用(≥4图)
            </button>
            <button type="button" className="idraw-link-btn" onClick={selectAllReady}>
              全选全部
            </button>
            <button type="button" className="idraw-link-btn" onClick={resetToDefault}>
              恢复默认
            </button>
          </div>
        </div>

        <div className="idraw-filter-bar">
          <div className="idraw-family-tabs" role="tablist" aria-label="按小绘系列筛选">
            <button
              type="button"
              role="tab"
              aria-selected={familyFilter === 'all'}
              className={`idraw-tab ${familyFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setFamilyFilter('all')}
            >
              全部 ({status.models.filter((m) => showDeprecated || !m.disabledOnServer).length})
            </button>
            {availableFamilies.map((fam) => (
              <button
                key={fam}
                type="button"
                role="tab"
                aria-selected={familyFilter === fam}
                className={`idraw-tab ${familyFilter === fam ? 'is-active' : ''}`}
                onClick={() => setFamilyFilter(fam)}
              >
                {IDRAW_FAMILY_LABELS[fam]} ({familyCounts[fam] ?? 0})
              </button>
            ))}
          </div>

          <div className="idraw-filter-toggles">
            <label className="idraw-check-inline">
              <input
                type="checkbox"
                checked={onlyEnabled}
                onChange={(event) => setOnlyEnabled(event.target.checked)}
              />
              <span>仅看已启用</span>
            </label>
            {deprecatedCount > 0 ? (
              <label className="idraw-check-inline">
                <input
                  type="checkbox"
                  checked={showDeprecated}
                  onChange={(event) => setShowDeprecated(event.target.checked)}
                />
                <span>显示已下架 ({deprecatedCount})</span>
              </label>
            ) : null}
          </div>
        </div>

        <div className="idraw-model-list" aria-label="小绘模型列表">
          {visibleModels.length > 0 ? (
            visibleModels.map((model) => {
              const selectable = model.ready && !model.disabledOnServer;
              const isEnabled = selectable && draftSet.has(model.remoteModelId);
              const refLimited = selectable && model.maxReferenceCount > 0 && model.maxReferenceCount < 4;
              return (
                <article
                  key={model.remoteModelId}
                  className={[
                    'idraw-model-item',
                    isEnabled ? 'is-enabled' : '',
                    !selectable ? 'is-unavailable' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => selectable && toggleModel(model)}
                >
                  <div className="idraw-model-item-main">
                    <div className="idraw-model-item-title">
                      <strong>{model.displayName}</strong>
                      <span className="idraw-tag is-family">{IDRAW_FAMILY_LABELS[model.family]}</span>
                      {model.isNew && selectable ? <span className="idraw-tag is-new">新增</span> : null}
                      {model.disabledOnServer ? <span className="idraw-tag is-off">已下架</span> : null}
                      {!model.ready && !model.disabledOnServer ? (
                        <span className="idraw-tag is-warn">待适配</span>
                      ) : null}
                      {model.supportsAlpha === true ? <span className="idraw-tag">透明底</span> : null}
                      {model.supportsLayerDecomposition ? <span className="idraw-tag">图片分层</span> : null}
                      {model.supportsHd ? <span className="idraw-tag">原生 2K</span> : null}
                      {model.resolutions.length > 0 ? (
                        <span className="idraw-tag">{model.resolutions.join('/')}</span>
                      ) : null}
                      {selectable ? (
                        <span className={`idraw-tag ${refLimited ? 'is-warn' : ''}`}>
                          {model.maxReferenceCount > 0
                            ? `最多 ${model.maxReferenceCount} 图${refLimited ? ' · 不满4图换皮' : ''}`
                            : '仅文生图'}
                        </span>
                      ) : null}
                      {selectable && model.maxPromptChars && model.maxPromptChars <= 1024 ? (
                        <span
                          className="idraw-tag"
                          title={`小绘服务端该型号提示词上限为 ${model.maxPromptChars} 字，超出时会自动按优先级精简`}
                        >
                          提示词≤{model.maxPromptChars}字
                        </span>
                      ) : null}
                    </div>
                    <div className="idraw-model-item-desc">
                      {model.description ? <span>{model.description}</span> : null}
                      {model.pendingNote && !selectable ? (
                        <span className="idraw-pending-note">{model.pendingNote}</span>
                      ) : null}
                      <code className="idraw-model-id">{model.upstreamModelId || model.remoteModelId}</code>
                    </div>
                  </div>

                  <div className="idraw-model-item-action" onClick={(e) => e.stopPropagation()}>
                    {selectable ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isEnabled}
                        aria-label={`${isEnabled ? '停用' : '启用'} ${model.displayName}`}
                        className={`idraw-toggle-btn ${isEnabled ? 'is-on' : ''}`}
                        onClick={() => toggleModel(model)}
                      >
                        {isEnabled ? <Check size={13} /> : null}
                        <span>{isEnabled ? '已启用' : '启用'}</span>
                      </button>
                    ) : (
                      <span className="idraw-disabled-label">
                        {model.disabledOnServer ? '已下架' : '不可用'}
                      </span>
                    )}
                  </div>
                </article>
              );
            })
          ) : (
            <div className="idraw-model-empty">没有匹配的小绘模型，可尝试清空搜索词或点击「拉取最新」。</div>
          )}
        </div>

        <footer className="idraw-manager-foot">
          <div className="idraw-manager-foot-status">
            {saveError ? (
              <span className="idraw-foot-error" role="alert">{saveError}</span>
            ) : (
              <span>已选 {draftEnabled.length} 款模型，保存后立即生效。</span>
            )}
          </div>
          <div className="idraw-dialog-foot">
            <button type="button" className="idraw-btn" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="idraw-btn is-primary"
              disabled={saving || !hasChanges}
              onClick={() => void handleSave()}
            >
              <Save size={14} />
              <span>{saving ? '保存中…' : '保存更改'}</span>
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

export function IdrawAccountCard({
  hostReady,
  onStatusLoaded,
  onChanged,
}: {
  hostReady?: boolean;
  onStatusLoaded?: (status: IdrawAccountStatus | null) => void;
  onChanged?: () => void;
}) {
  const [status, setStatus] = useState<IdrawAccountStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [busyLogout, setBusyLogout] = useState(false);
  const [busyPull, setBusyPull] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [noticeMessage, setNoticeMessage] = useState('');

  const updateStatus = useCallback(
    (next: IdrawAccountStatus | null) => {
      setStatus(next);
      onStatusLoaded?.(next);
    },
    [onStatusLoaded],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    const next = await fetchIdrawStatus();
    updateStatus(next);
    setLoading(false);
  }, [updateStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh, hostReady]);

  useEffect(
    () =>
      subscribeIdrawChanged((next) => {
        if (next) updateStatus(next);
        else void refresh();
      }),
    [refresh, updateStatus],
  );

  const handlePullModels = async () => {
    if (busyPull) return;
    setBusyPull(true);
    setErrorMessage('');
    setNoticeMessage('');
    const result = await pullIdrawModels();
    setBusyPull(false);
    if (!result.ok) {
      setErrorMessage(result.message);
      return;
    }
    updateStatus(result.status);
    onChanged?.();
    const { readyCount, newCount, pulledCount } = result.pullSummary;
    const deprecated = Math.max(0, pulledCount - readyCount);
    setNoticeMessage(
      `已同步小绘最新模型：可用 ${readyCount} 款${newCount > 0 ? `（发现 ${newCount} 款新模型）` : ''}${deprecated > 0 ? `，另有 ${deprecated} 款已下架/待适配` : ''}`,
    );
  };

  const handleLogout = async () => {
    if (busyLogout) return;
    setBusyLogout(true);
    setErrorMessage('');
    setNoticeMessage('');
    const result = await logoutIdraw();
    setBusyLogout(false);
    if (!result.ok) {
      setErrorMessage(result.message);
      return;
    }
    updateStatus(result.status);
    onChanged?.();
  };

  const loggedIn = Boolean(status?.loggedIn);
  const identityText =
    status?.name && status?.account && status.name !== status.account
      ? `${status.name} (${status.account})`
      : status?.name || status?.account || '';
  const readyCount = (status?.models ?? []).filter((model) => model.ready && !model.disabledOnServer).length;
  const enabledCount = (status?.models ?? []).filter((model) => model.ready && !model.disabledOnServer && model.enabled).length;
  const pulledLabel = formatPulledTime(status?.pulledAt);

  return (
    <section className="st-idraw-banner" data-idraw-account-card aria-label="公司小绘配置">
      <div className="st-idraw-main">
        <div className="st-idraw-avatar" aria-hidden="true">
          <Sparkles size={17} />
        </div>
        <div className="st-idraw-copy">
          <div className="st-idraw-title-row">
            <strong>公司小绘</strong>
            {loading && !status ? (
              <span className="st-idraw-state-text">正在检查…</span>
            ) : !status ? (
              <span className="st-idraw-state-text is-warn">本地服务未连接</span>
            ) : loggedIn ? (
              <span className="st-idraw-user-pill">
                <span className="st-status-dot is-ok" aria-hidden="true" />
                <span>{identityText || '已登录'}</span>
              </span>
            ) : (
              <span className="st-idraw-state-text">未登录</span>
            )}
          </div>
          <p className="st-idraw-sub">
            {loggedIn
              ? `个人额度已激活 · 已启用 ${enabledCount} / 可用 ${readyCount} 款生图模型${pulledLabel ? ` · 拉取于 ${pulledLabel}` : ''}`
              : '登录内部域账号即可免 Key 拉取并选用公司小绘全部生图模型（个人额度）'}
          </p>
          {noticeMessage ? (
            <p className="idraw-card-notice" role="status">
              {noticeMessage}
            </p>
          ) : null}
          {errorMessage ? (
            <p className="idraw-card-error" role="alert">
              {errorMessage}
            </p>
          ) : null}
        </div>
      </div>

      <div className="st-idraw-actions">
        {loggedIn ? (
          <>
            <button
              type="button"
              className="st-ghost-btn"
              disabled={busyPull || busyLogout || !status}
              title="从小绘实时拉取最新上架模型与参数"
              onClick={() => void handlePullModels()}
            >
              <RefreshCw size={13} className={busyPull ? 'idraw-spin' : undefined} />
              <span>{busyPull ? '拉取中…' : '拉取模型'}</span>
            </button>
            <button
              type="button"
              className="st-ghost-btn"
              disabled={busyLogout || !status}
              title="选择要启用的小绘生图模型"
              onClick={() => setManagerOpen(true)}
            >
              <SlidersHorizontal size={13} />
              <span>管理模型</span>
            </button>
            <button
              type="button"
              className="st-ghost-btn"
              disabled={busyLogout || !status}
              onClick={() => setDialogOpen(true)}
            >
              切换账号
            </button>
            <button
              type="button"
              className="st-ghost-btn is-danger"
              disabled={busyLogout || !status}
              onClick={() => void handleLogout()}
            >
              {busyLogout ? '退出中…' : '退出'}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="st-primary-btn"
            disabled={!status}
            onClick={() => setDialogOpen(true)}
          >
            登录账号
          </button>
        )}
      </div>

      {dialogOpen && (
        <IdrawLoginDialog
          currentStatus={status}
          onClose={() => setDialogOpen(false)}
          onSuccess={(nextStatus) => {
            updateStatus(nextStatus);
            onChanged?.();
          }}
        />
      )}

      {managerOpen && status && (
        <IdrawModelManagerDialog
          status={status}
          pulling={busyPull}
          onPull={handlePullModels}
          onStatusUpdated={(nextStatus) => {
            updateStatus(nextStatus);
            onChanged?.();
          }}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </section>
  );
}
