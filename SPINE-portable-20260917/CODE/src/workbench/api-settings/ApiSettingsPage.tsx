import { useCallback, useEffect, useRef, useState } from 'react';
import { syncApiSettingsToHost } from '../../modules/component-editor/generationModelChoices';
import { AppShell, type ShellStatus } from '../shell/AppShell';
import { ApiSettingsWorkbench } from './ApiSettingsWorkbench';
import './settings-page.css';

type SessionBootstrap = Promise<'absent' | 'established' | 'failed'>;
type HostSyncState =
  | { state: 'syncing' }
  | { state: 'synced'; providerCount: number; credentialCount: number }
  | { state: 'failed'; code: 'SESSION_BOOTSTRAP_FAILED' | 'WORKSPACE_SESSION_UNAVAILABLE' | 'WORKSPACE_HOST_UNAVAILABLE' | 'HOST_SETTINGS_SYNC_FAILED' };

/** Keeps the local Host in step with the settings saved in this browser. */
function useHostSync(sessionBootstrap: SessionBootstrap) {
  const [hostSync, setHostSync] = useState<HostSyncState>({ state: 'syncing' });
  const syncGeneration = useRef(0);
  const synchronize = useCallback(async () => {
    const generation = ++syncGeneration.current;
    setHostSync({ state: 'syncing' });
    try {
      const bootstrap = await sessionBootstrap.catch(() => 'failed' as const);
      const result = await syncApiSettingsToHost();
      if (isSyncSkipped(result)) {
        throw new HostSyncError(result.reason === 'workspace-host-unavailable'
          ? 'WORKSPACE_HOST_UNAVAILABLE'
          : bootstrap === 'failed' ? 'SESSION_BOOTSTRAP_FAILED' : 'WORKSPACE_SESSION_UNAVAILABLE');
      }
      const counts = hostSyncCounts(result);
      if (generation === syncGeneration.current) setHostSync({ state: 'synced', ...counts });
    } catch (error) {
      if (generation === syncGeneration.current) setHostSync({ state: 'failed', code: hostSyncErrorCode(error) });
    }
  }, [sessionBootstrap]);
  useEffect(() => {
    void synchronize();
    return () => { syncGeneration.current += 1; };
  }, [synchronize]);
  useEffect(() => {
    if (hostSync.state !== 'failed') return;
    const recheck = () => { if (document.visibilityState === 'visible') void synchronize(); };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [hostSync.state, synchronize]);
  return { hostSync, synchronize };
}

/** The settings editor with its Host sync line; used by the settings page and the drawer on the reskin page. */
export function ApiSettingsPanel({ sessionBootstrap, onChanged }: { sessionBootstrap: SessionBootstrap; onChanged?: () => void }) {
  const { hostSync, synchronize } = useHostSync(sessionBootstrap);
  return <ApiSettingsBody hostSync={hostSync} synchronize={synchronize} onChanged={onChanged} />;
}

function ApiSettingsBody({ hostSync, synchronize, onChanged }: { hostSync: HostSyncState; synchronize: () => Promise<void>; onChanged?: () => void }) {
  const [showRecovery, setShowRecovery] = useState(false);
  useEffect(() => { if (hostSync.state === 'synced') setShowRecovery(false); }, [hostSync.state]);
  return <>
    <div className="st-sync-row"><HostSyncStatus value={hostSync} onRetry={() => void synchronize()} showRecovery={showRecovery} onRecover={() => setShowRecovery(value => !value)} /></div>
    {showRecovery && <aside id="api-host-recovery" className="spine-api-settings-recovery" aria-label="恢复工作台连接">
      <strong>重新连接本地工作台</strong>
      <p>先等正在生成的换皮结束，再双击 CODE 文件夹里的「重新连接工作台.cmd」。它会重启本地服务；浏览器里已保存的接口、Key 和模型都会保留。</p>
      <p>在新打开的页面回到这里，点「重试同步」即可，不用重填 Key。</p>
    </aside>}
    <ApiSettingsWorkbench onSettingsChanged={() => {
      window.dispatchEvent(new CustomEvent('spine:api-settings-changed'));
      void synchronize().then(() => onChanged?.());
    }} />
  </>;
}

export function ApiSettingsPage({ sessionBootstrap }: { sessionBootstrap: SessionBootstrap }) {
  const { hostSync, synchronize } = useHostSync(sessionBootstrap);
  return <AppShell active="settings" status={shellStatus(hostSync)}>
    <main className="sh-content spine-api-settings-page st-page" data-api-owner="api-settings-store">
      <header className="st-head">
        <h1>接口设置</h1>
        <p>填好接口地址和 Key，添加标着「可换皮」的生图模型即可换皮；同时可添加「推理与视觉分析模型（VLM）」，在每次生图前自动看图审核并优化提示词。Key 只保存在这台电脑的浏览器里。</p>
      </header>
      <ApiSettingsBody hostSync={hostSync} synchronize={synchronize} />
    </main>
  </AppShell>;
}

function shellStatus(value: HostSyncState): ShellStatus {
  if (value.state === 'synced') return { tone: 'ok', text: '本地服务已连接' };
  if (value.state === 'syncing') return { tone: 'pending', text: '正在连接本地服务' };
  return { tone: 'warn', text: '本地服务未连接' };
}

function HostSyncStatus({ value, onRetry, showRecovery, onRecover }: { value: HostSyncState; onRetry: () => void; showRecovery: boolean; onRecover: () => void }) {
  if (value.state === 'syncing') return <div className="spine-api-settings-host-sync is-syncing" data-host-sync-state="syncing" role="status" aria-live="polite">正在同步到本地服务</div>;
  if (value.state === 'synced') return <div className="spine-api-settings-host-sync is-synced" data-host-sync-state="synced" data-provider-count={value.providerCount} data-credential-count={value.credentialCount} role="status" aria-live="polite">已同步到本地服务：{value.providerCount} 个接口，{value.credentialCount} 个 Key</div>;
  const message = value.code === 'WORKSPACE_HOST_UNAVAILABLE' ? '本地服务没有运行'
    : value.code === 'HOST_SETTINGS_SYNC_FAILED' ? '同步到本地服务失败' : '这个页面和本地服务的连接已断开';
  return <div className="spine-api-settings-host-sync is-failed" data-host-sync-state="failed" data-host-sync-code={value.code} role="alert"><span title={value.code}>{message}</span><button type="button" aria-controls="api-host-recovery" aria-expanded={showRecovery} onClick={onRecover}>怎么恢复</button><button type="button" onClick={onRetry}>重试同步</button></div>;
}

function isSyncSkipped(value: unknown): value is { synchronized: false; reason?: string } {
  return isRecord(value) && value.synchronized === false;
}

function hostSyncCounts(value: unknown) {
  if (!isRecord(value)) return { providerCount: 0, credentialCount: 0 };
  const credentialSync = isRecord(value.credentialSync) ? value.credentialSync : {};
  return {
    providerCount: nonNegativeCount(value.providerCount),
    credentialCount: nonNegativeCount(credentialSync.synchronized),
  };
}

function nonNegativeCount(value: unknown) {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

function hostSyncErrorCode(error: unknown): Extract<HostSyncState, { state: 'failed' }>['code'] {
  return error instanceof HostSyncError ? error.code : 'HOST_SETTINGS_SYNC_FAILED';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

class HostSyncError extends Error {
  readonly code: Extract<HostSyncState, { state: 'failed' }>['code'];
  constructor(code: Extract<HostSyncState, { state: 'failed' }>['code']) {
    super(code);
    this.code = code;
  }
}
