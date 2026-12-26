import { LogIn, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { type IdrawOuValue } from '../../domain/api-settings/idrawImageCatalog';
import {
  fetchIdrawStatus,
  IDRAW_OU_CHOICES,
  loginIdraw,
  logoutIdraw,
  subscribeIdrawChanged,
  type IdrawAccountStatus,
} from './idrawClient';
import './idraw-panel.css';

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
                : '登录公司域账号后无需 API Key，内置生图模型将自动同步至下方列表（凭据本机加密存储）。'}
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
  const [busyLogout, setBusyLogout] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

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

  const handleLogout = async () => {
    if (busyLogout) return;
    setBusyLogout(true);
    setErrorMessage('');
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
  const readyCount = (status?.models ?? []).filter((model) => model.ready).length;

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
              ? `个人额度已激活 · ${readyCount} 款内置生图模型已同步至下方列表`
              : '登录内部域账号即可免 Key 使用内置换皮模型（个人额度）'}
          </p>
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
    </section>
  );
}
