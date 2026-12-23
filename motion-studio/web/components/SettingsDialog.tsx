import { useState } from 'react';
import { CheckCircle2, LoaderCircle, X, XCircle } from 'lucide-react';
import { studioApi, type ProbeResult, type StudioConfig } from '../api';

type Props = {
  config: StudioConfig;
  onClose: () => void;
  onSaved: (cfg: StudioConfig) => void;
};

export function SettingsDialog({ config, onClose, onSaved }: Props) {
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState('');
  const [maxRounds, setMaxRounds] = useState(config.defaultMaxReviewRounds);
  const [schemaMode, setSchemaMode] = useState<StudioConfig['preferredSchemaMode']>(config.preferredSchemaMode);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [error, setError] = useState('');

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const saved = await studioApi.saveConfig({
        baseUrl,
        model,
        defaultMaxReviewRounds: maxRounds,
        preferredSchemaMode: schemaMode,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    try {
      const saved = await studioApi.saveConfig({ clearApiKey: true });
      onSaved(saved);
      setApiKey('');
    } finally {
      setSaving(false);
    }
  };

  const handleProbe = async () => {
    setProbing(true);
    setProbe(null);
    setError('');
    try {
      const r = await studioApi.probeAi({
        baseUrl,
        model,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setProbe(r);
    } catch (err) {
      setProbe({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="ms-modal-backdrop" role="dialog" aria-modal="true" aria-label="独立 API 设置">
      <div className="ms-modal">
        <div className="ms-modal-head">
          <h2>独立 API 设置（OpenAI Responses）</h2>
          <button type="button" className="ms-icon-btn" onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </div>
        <p className="ms-muted">本配置独立保存在 <code>%LOCALAPPDATA%\SPINE\motion-studio-v1\config.json</code>，与「SPINE 换皮」完全隔离，Key 不回传浏览器、不写入项目目录。</p>
        <div className="ms-form">
          <label>
            中转站地址（Base URL）
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://www.dmxapi.cn/v1" />
          </label>
          <label>
            模型 ID（支持多图输入）
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-6.3-astra" />
          </label>
          <label>
            协议（锁定）
            <input value="openai.responses.v1 (/v1/responses)" disabled />
          </label>
          <label>
            API Key {config.hasApiKey ? <span className="ms-pill-ok">已保存 {config.apiKeyHint}</span> : <span className="ms-pill-warn">未配置</span>}
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={config.hasApiKey ? '留空表示沿用已保存 Key' : 'sk-...'} />
          </label>
          <div className="ms-row">
            <label style={{ flex: 1 }}>
              默认多模态自审轮数
              <select value={maxRounds} onChange={(e) => setMaxRounds(Number(e.target.value))}>
                <option value={0}>0 轮（仅生成，不审片）</option>
                <option value={1}>1 轮</option>
                <option value={2}>2 轮（推荐）</option>
                <option value={3}>3 轮</option>
                <option value={4}>4 轮（精修）</option>
              </select>
            </label>
            <label style={{ flex: 1 }}>
              JSON 结构化输出策略
              <select value={schemaMode} onChange={(e) => setSchemaMode(e.target.value as StudioConfig['preferredSchemaMode'])}>
                <option value="auto">自动（优先 json_schema，失败降级 json_object）</option>
                <option value="json_schema">强制 json_schema</option>
                <option value="json_object">强制 json_object</option>
              </select>
            </label>
          </div>
        </div>
        {probe && (
          <div className={`ms-probe ${probe.ok ? 'ok' : 'err'}`}>
            {probe.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}
            <div>
              {probe.ok
                ? `连通成功 · 模型 ${probe.model} · 模式 ${probe.schemaMode} · 多图识别 OK · 耗时 ${probe.latencyMs}ms · 返回 ${JSON.stringify(probe.parsed)}`
                : `测试失败：${probe.error}`}
            </div>
          </div>
        )}
        {error && <div className="ms-error-box">{error}</div>}
        <div className="ms-modal-foot">
          {config.hasApiKey && (
            <button type="button" className="ms-btn ghost" onClick={handleClearKey} disabled={saving}>清除 Key</button>
          )}
          <div style={{ flex: 1 }} />
          <button type="button" className="ms-btn ghost" onClick={handleProbe} disabled={probing}>
            {probing ? <LoaderCircle size={15} className="spin" /> : null}
            测试连通 + 多图 + Schema
          </button>
          <button type="button" className="ms-btn primary" onClick={handleSave} disabled={saving}>
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
}
