import type { ReactNode } from 'react';
import { Moon, Plus, Settings2, Sparkles, Sun } from 'lucide-react';
import { useTheme } from './theme';
import './app-shell.css';

export type ShellStatus = { tone: 'ok' | 'warn' | 'pending'; text: string };

type Props = {
  active: 'reskin' | 'settings';
  /** On the reskin page this clears the screen for a new run; elsewhere the button goes home. */
  onNewRun?: () => void;
  newRunDisabled?: boolean;
  recent?: ReactNode;
  status?: ShellStatus;
  children: ReactNode;
};

export function AppShell({ active, onNewRun, newRunDisabled, recent, status, children }: Props) {
  const [theme, toggleTheme] = useTheme();
  return <div className="sh-app">
    <nav className="sh-sidebar" aria-label="主导航">
      <a className="sh-brand" href="/" aria-label="SPINE 换皮首页"><span className="sh-seal" aria-hidden="true">换</span><span>SPINE 换皮</span></a>
      {onNewRun
        ? <button type="button" className="sh-new" disabled={newRunDisabled} onClick={onNewRun}><Plus size={17} />新建换皮</button>
        : <a className="sh-new" href="/"><Plus size={17} />新建换皮</a>}
      <ul className="sh-nav">
        <li><a href="/" aria-current={active === 'reskin' ? 'page' : undefined}><Sparkles size={17} />换皮</a></li>
        <li><a href="/api-settings" aria-current={active === 'settings' ? 'page' : undefined}><Settings2 size={17} />接口设置</a></li>
      </ul>
      {recent && <section className="sh-recent" aria-label="最近的换皮">
        <h2>最近</h2>
        {recent}
      </section>}
      <div className="sh-foot">
        <button type="button" className="sh-theme" data-theme-toggle onClick={toggleTheme}>
          {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}{theme === 'light' ? '夜间模式' : '日间模式'}
        </button>
        {status && <p className="sh-status" data-tone={status.tone} role="status"><span aria-hidden="true" />{status.text}</p>}
      </div>
    </nav>
    {children}
  </div>;
}
