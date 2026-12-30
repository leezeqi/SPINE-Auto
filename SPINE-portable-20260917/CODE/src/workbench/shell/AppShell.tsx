import type { ReactNode } from 'react';
import { ArrowLeft, Moon, Plus, Settings2, Sun } from 'lucide-react';
import { useTheme } from './theme';
import './app-shell.css';

export type ShellStatus = { tone: 'ok' | 'warn' | 'pending'; text: string };

type Props = {
  active: 'reskin' | 'settings';
  /** True when the right workspace is showing the New Run creation studio (no open run). */
  creatingNew?: boolean;
  /** On the reskin page this opens the New Run studio without interrupting background tasks. */
  onNewRun?: () => void;
  newRunDisabled?: boolean;
  /** Opens settings as an instant slide-over drawer when on the reskin page, preserving running tasks. */
  onOpenSettings?: () => void;
  recent?: ReactNode;
  status?: ShellStatus;
  children: ReactNode;
};

export function AppShell({
  active,
  creatingNew = false,
  onNewRun,
  newRunDisabled,
  onOpenSettings,
  recent,
  status,
  children,
}: Props) {
  const [theme, toggleTheme] = useTheme();
  return (
    <div className="sh-app">
      <nav className="sh-sidebar" aria-label="主导航">
        <div className="sh-brand-row">
          <a
            className="sh-brand"
            href="/"
            aria-label="SPINE 换皮工作台首页"
            onClick={(event) => {
              if (
                active === 'reskin'
                && onNewRun
                && event.button === 0
                && !event.metaKey
                && !event.ctrlKey
                && !event.shiftKey
                && !event.altKey
              ) {
                event.preventDefault();
                onNewRun();
              }
            }}
          >
            <span className="sh-seal" aria-hidden="true">换</span>
            <span className="sh-brand-text">
              <strong>SPINE 换皮</strong>
              <small>STUDIO</small>
            </span>
          </a>
        </div>

        {active === 'settings' ? (
          <a className="sh-new is-secondary" href="/">
            <ArrowLeft size={16} />
            <span>返回换皮工作台</span>
          </a>
        ) : onNewRun ? (
          <button
            type="button"
            className={`sh-new${creatingNew ? ' is-active' : ''}`}
            disabled={newRunDisabled}
            onClick={onNewRun}
          >
            <Plus size={16} />
            <span>新建换皮</span>
          </button>
        ) : (
          <a className="sh-new" href="/">
            <Plus size={16} />
            <span>新建换皮</span>
          </a>
        )}

        {recent && (
          <section className="sh-recent" aria-label="任务队列与历史">
            <div className="sh-recent-head">
              <h2>任务队列</h2>
            </div>
            {recent}
          </section>
        )}

        <div className="sh-foot">
          {onOpenSettings ? (
            <button
              type="button"
              className="sh-foot-btn"
              onClick={onOpenSettings}
            >
              <Settings2 size={15} />
              <span>接口与模型设置</span>
            </button>
          ) : (
            <a
              className={`sh-foot-btn${active === 'settings' ? ' is-current' : ''}`}
              href="/api-settings"
              aria-current={active === 'settings' ? 'page' : undefined}
            >
              <Settings2 size={15} />
              <span>接口与模型设置</span>
            </a>
          )}

          <div className="sh-foot-meta">
            {status ? (
              <p className="sh-status" data-tone={status.tone} role="status" title={status.text}>
                <span aria-hidden="true" />
                <em>{status.text}</em>
              </p>
            ) : <span />}
            <button
              type="button"
              className="sh-theme-icon"
              data-theme-toggle
              title={theme === 'dark' ? '切换为日间浅色模式' : '切换为夜间深色模式'}
              aria-label={theme === 'dark' ? '切换为日间模式' : '切换为夜间模式'}
              onClick={toggleTheme}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </div>
      </nav>
      {children}
    </div>
  );
}
