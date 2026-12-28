import { X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  listGenerationModelCatalogFromHost,
  syncApiSettingsToHost,
  type HostGenerationModelChoice,
} from '../../modules/component-editor/generationModelChoices';
import { isReskinModel } from '../../modules/reskin/runner';
import {
  listVlmModelChoices,
  readPreferredVlmModelId,
  readVlmAutoReviewEnabled,
  writePreferredVlmModelId,
  writeVlmAutoReviewEnabled,
  type VlmModelChoice,
} from '../../modules/reskin/vlmClient';
import { LAST_MODEL_KEY, modelKeyOf, readLastModel } from '../reskin/reskinPrefs';
import { AppShell, type ShellStatus } from '../shell/AppShell';
import { ApiSettingsWorkbench } from './ApiSettingsWorkbench';
import { IdrawAccountCard } from './IdrawAccountPanel';
import type { IdrawAccountStatus } from './idrawClient';
import './settings-page.css';

type SessionBootstrap = Promise<'absent' | 'established' | 'failed'>;
type HostSyncState =
  | { state: 'syncing' }
  | { state: 'synced'; providerCount: number; credentialCount: number }
  | {
      state: 'failed';
      code:
        | 'SESSION_BOOTSTRAP_FAILED'
        | 'WORKSPACE_SESSION_UNAVAILABLE'
        | 'WORKSPACE_HOST_UNAVAILABLE'
        | 'HOST_SETTINGS_SYNC_FAILED';
    };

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
        throw new HostSyncError(
          result.reason === 'workspace-host-unavailable'
            ? 'WORKSPACE_HOST_UNAVAILABLE'
            : bootstrap === 'failed'
              ? 'SESSION_BOOTSTRAP_FAILED'
              : 'WORKSPACE_SESSION_UNAVAILABLE',
        );
      }
      const counts = hostSyncCounts(result);
      if (generation === syncGeneration.current) setHostSync({ state: 'synced', ...counts });
    } catch (error) {
      if (generation === syncGeneration.current) {
        setHostSync({ state: 'failed', code: hostSyncErrorCode(error) });
      }
    }
  }, [sessionBootstrap]);
  useEffect(() => {
    void synchronize();
    return () => {
      syncGeneration.current += 1;
    };
  }, [synchronize]);
  useEffect(() => {
    if (hostSync.state !== 'failed') return;
    const recheck = () => {
      if (document.visibilityState === 'visible') void synchronize();
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [hostSync.state, synchronize]);
  return { hostSync, synchronize };
}

/** The settings editor used by `/api-settings` and the Reskin slide-over drawer. */
export function ApiSettingsPanel({
  sessionBootstrap,
  onChanged,
  onClose,
}: {
  sessionBootstrap: SessionBootstrap;
  onChanged?: () => void;
  onClose?: () => void;
}) {
  const { hostSync, synchronize } = useHostSync(sessionBootstrap);
  const [showRecovery, setShowRecovery] = useState(false);

  useEffect(() => {
    if (hostSync.state === 'synced') setShowRecovery(false);
  }, [hostSync.state]);

  if (onClose) {
    return (
      <div className="st-drawer-shell">
        <header className="st-clean-header is-drawer">
          <div className="st-clean-header-left">
            <h2>模型与通道</h2>
            <HostSyncStatus
              value={hostSync}
              onRetry={() => void synchronize()}
              showRecovery={showRecovery}
              onRecover={() => setShowRecovery((v) => !v)}
            />
          </div>
          <button
            type="button"
            className="st-header-close"
            aria-label="关闭接口设置"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <div className="st-drawer-scroll">
          <div className="st-container">
            <ApiSettingsBody
              hostSync={hostSync}
              synchronize={synchronize}
              showRecovery={showRecovery}
              onChanged={onChanged}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="st-container">
      <header className="st-clean-header is-page">
        <div className="st-clean-header-left">
          <h1>模型与通道</h1>
          <HostSyncStatus
            value={hostSync}
            onRetry={() => void synchronize()}
            showRecovery={showRecovery}
            onRecover={() => setShowRecovery((v) => !v)}
          />
        </div>
      </header>
      <ApiSettingsBody
        hostSync={hostSync}
        synchronize={synchronize}
        showRecovery={showRecovery}
        onChanged={onChanged}
      />
    </div>
  );
}

function ApiSettingsBody({
  hostSync,
  synchronize,
  showRecovery,
  onChanged,
}: {
  hostSync: HostSyncState;
  synchronize: () => Promise<void>;
  showRecovery: boolean;
  onChanged?: () => void;
}) {
  const [idrawStatus, setIdrawStatus] = useState<IdrawAccountStatus | null>(null);
  const [imageChoices, setImageChoices] = useState<HostGenerationModelChoice[]>([]);
  const [vlmChoices, setVlmChoices] = useState<VlmModelChoice[]>([]);
  const [preferredImageKey, setPreferredImageKey] = useState<string>(() => readLastModel());
  const [preferredVlmId, setPreferredVlmId] = useState<string>(() => readPreferredVlmModelId());
  const [vlmMasterEnabled, setVlmMasterEnabled] = useState<boolean>(() =>
    readVlmAutoReviewEnabled(),
  );

  const reloadLiveChoices = useCallback(async () => {
    try {
      const [genCatalog, vlms] = await Promise.all([
        listGenerationModelCatalogFromHost('component').catch(() => ({ choices: [], unavailable: [] })),
        listVlmModelChoices({ forceSync: false }).catch(() => []),
      ]);
      const usableImages = genCatalog.choices.filter(
        (entry) => isReskinModel(entry) && entry.credentialConfigured,
      );
      setImageChoices(usableImages);
      setVlmChoices(vlms);
    } catch {
      // Ignore transient host errors
    }
  }, []);

  const idrawEnabledKey = idrawStatus?.enabledModelIds?.join(',') ?? '';
  useEffect(() => {
    if (hostSync.state === 'synced') {
      void reloadLiveChoices();
    }
  }, [hostSync.state, idrawStatus?.loggedIn, idrawEnabledKey, reloadLiveChoices]);

  const activeImageChoice =
    imageChoices.find((entry) => modelKeyOf(entry) === preferredImageKey) ??
    imageChoices[0] ??
    null;

  const activeVlmChoice = (() => {
    if (!vlmChoices.length) return null;
    if (preferredVlmId) {
      const hit = vlmChoices.find(
        (c) => c.id === preferredVlmId || c.remoteModelId === preferredVlmId,
      );
      if (hit) return hit;
    }
    return vlmChoices.find((c) => c.activeForTools) ?? vlmChoices[0];
  })();

  const pickPrimaryImageKey = useCallback(
    (nextKey: string) => {
      setPreferredImageKey(nextKey);
      try {
        if (nextKey) window.localStorage.setItem(LAST_MODEL_KEY, nextKey);
      } catch {
        // Ignore storage errors
      }
      window.dispatchEvent(new CustomEvent('spine:preferred-model-changed', { detail: { modelKey: nextKey } }));
      onChanged?.();
    },
    [onChanged],
  );

  const pickPrimaryVlmId = useCallback(
    (nextId: string) => {
      setPreferredVlmId(nextId);
      writePreferredVlmModelId(nextId);
      window.dispatchEvent(new CustomEvent('spine:vlm-prefs-changed'));
      onChanged?.();
    },
    [onChanged],
  );

  const toggleVlmMaster = useCallback(
    (enabled: boolean) => {
      setVlmMasterEnabled(enabled);
      writeVlmAutoReviewEnabled(enabled);
      window.dispatchEvent(new CustomEvent('spine:vlm-prefs-changed'));
      onChanged?.();
    },
    [onChanged],
  );

  const activePrimaryImageKey = activeImageChoice ? modelKeyOf(activeImageChoice) : preferredImageKey;
  const activePrimaryVlmKey = activeVlmChoice?.id ?? preferredVlmId;

  return (
    <>
      {showRecovery && (
        <aside id="api-host-recovery" className="spine-api-settings-recovery" aria-label="恢复工作台连接">
          <strong>重新连接本地工作台</strong>
          <p>
            先等正在生成的换皮结束，再双击 CODE 文件夹里的「重新连接工作台.cmd」重启本地服务；已保存的接口、Key 和模型均会保留。
          </p>
        </aside>
      )}

      {/* 1. Top Layer: Company iDraw Account Banner */}
      <IdrawAccountCard
        hostReady={hostSync.state === 'synced'}
        onStatusLoaded={setIdrawStatus}
        onChanged={() => {
          void reloadLiveChoices();
          onChanged?.();
        }}
      />

      {/* 2 & 3. Middle API Channels Flat List + Bottom Dual-Column Radio Model Lists */}
      <ApiSettingsWorkbench
        idrawStatus={idrawStatus}
        activePrimaryImageKey={activePrimaryImageKey}
        activePrimaryVlmKey={activePrimaryVlmKey}
        vlmMasterEnabled={vlmMasterEnabled}
        onToggleVlmMaster={toggleVlmMaster}
        onPickPrimaryImageModel={(provId, remoteId) =>
          pickPrimaryImageKey(`${provId}/${remoteId}`)
        }
        onPickPrimaryVlmModel={(provId, localId) => pickPrimaryVlmId(`${provId}:${localId}`)}
        onSettingsChanged={() => {
          window.dispatchEvent(new CustomEvent('spine:api-settings-changed'));
          void synchronize().then(() => {
            void reloadLiveChoices();
            onChanged?.();
          });
        }}
      />
    </>
  );
}

export function ApiSettingsPage({ sessionBootstrap }: { sessionBootstrap: SessionBootstrap }) {
  const { hostSync } = useHostSync(sessionBootstrap);
  return (
    <AppShell active="settings" status={shellStatus(hostSync)}>
      <main className="sh-content spine-api-settings-page st-page" data-api-owner="api-settings-store">
        <ApiSettingsPanel sessionBootstrap={sessionBootstrap} />
      </main>
    </AppShell>
  );
}

function shellStatus(value: HostSyncState): ShellStatus {
  if (value.state === 'synced') return { tone: 'ok', text: '本地服务已连接' };
  if (value.state === 'syncing') return { tone: 'pending', text: '正在连接本地服务' };
  return { tone: 'warn', text: '本地服务未连接' };
}

function HostSyncStatus({
  value,
  onRetry,
  showRecovery,
  onRecover,
}: {
  value: HostSyncState;
  onRetry: () => void;
  showRecovery: boolean;
  onRecover: () => void;
}) {
  if (value.state === 'syncing') {
    return (
      <div
        className="st-host-status is-syncing"
        data-host-sync-state="syncing"
        role="status"
        aria-live="polite"
      >
        <span className="st-status-dot is-warn" aria-hidden="true" />
        <span>正在连接本地服务…</span>
      </div>
    );
  }
  if (value.state === 'synced') {
    return (
      <div
        className="st-host-status is-synced"
        data-host-sync-state="synced"
        data-provider-count={value.providerCount}
        data-credential-count={value.credentialCount}
        role="status"
        aria-live="polite"
      >
        <span className="st-status-dot is-ok" aria-hidden="true" />
        <span>本地服务已连接</span>
      </div>
    );
  }
  const message =
    value.code === 'WORKSPACE_HOST_UNAVAILABLE'
      ? '本地服务未运行'
      : value.code === 'HOST_SETTINGS_SYNC_FAILED'
        ? '同步本地服务失败'
        : '与本地服务的会话已断开';
  return (
    <div
      className="st-host-status is-failed"
      data-host-sync-state="failed"
      data-host-sync-code={value.code}
      role="alert"
    >
      <span className="st-status-dot is-danger" aria-hidden="true" />
      <span title={value.code}>{message}</span>
      <button type="button" aria-controls="api-host-recovery" aria-expanded={showRecovery} onClick={onRecover}>
        如何恢复
      </button>
      <button type="button" onClick={onRetry}>
        重试
      </button>
    </div>
  );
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
