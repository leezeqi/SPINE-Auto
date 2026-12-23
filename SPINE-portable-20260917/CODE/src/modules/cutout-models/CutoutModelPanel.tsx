import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { importCutoutModelAsset, installCutoutModel, listCutoutModels, verifyCutoutModel } from './client';
import type { BiRefNetParameters, CorridorKeyParameters, CutoutModelId, CutoutModelParameters, CutoutModelStatus, EsrSmoothingParameters, IsnetGeneralParameters, U2NetParameters } from './contracts';
import { CUTOUT_MODEL_REGISTRY, getCutoutModelRegistration } from './registry';
import './CutoutModelPanel.css';

export type CutoutModelPanelProps = {
  modelId: CutoutModelId | null;
  parameters: CutoutModelParameters | null;
  onModelId?(modelId: CutoutModelId | null): void;
  onParameters(parameters: CutoutModelParameters): void;
  onRun(signal: AbortSignal): void | Promise<void>;
  onStatus?(status: CutoutModelStatus | null): void;
  disabled?: boolean;
};

const STATE_LABEL: Record<CutoutModelStatus['state'], string> = {
  'not-installed': '未安装', installing: '安装中', 'verification-failed': '校验失败', 'runtime-unavailable': '运行时不可用',
  'awaiting-inference-verification': '待推理验证', ready: '可用', 'runtime-failed': '运行失败',
};

export function CutoutModelPanel(props: CutoutModelPanelProps) {
  const [statuses, setStatuses] = useState<CutoutModelStatus[]>([]);
  const [busy, setBusy] = useState<'loading' | 'installing' | 'importing' | 'verifying' | 'running' | null>('loading');
  const [error, setError] = useState('');
  const [assetId, setAssetId] = useState('');
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const priorModelId = useRef(props.modelId);
  const titleId = useId();
  const registration = useMemo(() => props.modelId ? getCutoutModelRegistration(props.modelId) : undefined, [props.modelId]);
  const status = statuses.find((entry) => entry.modelId === props.modelId) ?? null;
  const deviceAllowed = !props.parameters || props.parameters.device === 'auto' || registration?.supportedDevices.some(device => device === props.parameters?.device);

  useEffect(() => {
    const abort = new AbortController();
    const epoch = ++generation.current;
    void refresh(abort.signal, epoch).finally(() => { if (generation.current === epoch) setBusy((value) => value === 'loading' ? null : value); });
    return () => { abort.abort(); generation.current += 1; controller.current?.abort(); controller.current = null; };
  }, []);
  useEffect(() => { props.onStatus?.(status); }, [props.onStatus, status]);
  useEffect(() => {
    if (priorModelId.current !== props.modelId) { generation.current += 1; controller.current?.abort(); controller.current = null; setBusy(null); }
    priorModelId.current = props.modelId;
    setAssetId(registration?.importAssets[0]?.id ?? ''); setError('');
  }, [props.modelId, registration]);

  async function refresh(signal?: AbortSignal, epoch?: number) {
    try {
      const response = await listCutoutModels(signal);
      if (epoch === undefined || generation.current === epoch) setStatuses(response.models);
    } catch (reason) {
      if ((epoch === undefined || generation.current === epoch) && !(reason instanceof DOMException && reason.name === 'AbortError')) setError(message(reason));
    }
  }

  async function act(kind: Exclude<typeof busy, 'loading' | 'running' | null>, action: (signal: AbortSignal) => Promise<{ models: CutoutModelStatus[] }>) {
    controller.current?.abort();
    const current = new AbortController(); const epoch = ++generation.current; controller.current = current; setBusy(kind); setError('');
    try { const response = await action(current.signal); if (generation.current === epoch) setStatuses(response.models); }
    catch (reason) { if (generation.current === epoch && !(reason instanceof DOMException && reason.name === 'AbortError')) setError(message(reason)); }
    finally { if (generation.current === epoch && controller.current === current) { controller.current = null; setBusy(null); } }
  }

  async function run() {
    if (!props.modelId || !props.parameters || status?.state !== 'ready' || !deviceAllowed) return;
    controller.current?.abort(); const current = new AbortController(); const epoch = ++generation.current; controller.current = current; setBusy('running'); setError('');
    try { await props.onRun(current.signal); }
    catch (reason) { if (generation.current === epoch && !(reason instanceof DOMException && reason.name === 'AbortError')) setError(message(reason)); }
    finally { if (generation.current === epoch && controller.current === current) { controller.current = null; setBusy(null); } }
  }

  function cancel() { generation.current += 1; controller.current?.abort(); controller.current = null; setBusy(null); }
  function choose(next: CutoutModelId | null) {
    cancel(); props.onModelId?.(next);
    if (next) props.onParameters(getCutoutModelRegistration(next)!.defaultParameters);
  }
  function update(patch: Record<string, unknown>) { if (props.parameters) props.onParameters({ ...props.parameters, ...patch } as CutoutModelParameters); }

  const controlsDisabled = props.disabled || busy !== null;
  const verification = verificationSteps(status);
  return <section className="cutout-model-panel" aria-labelledby={titleId} data-cutout-model-state={status?.state ?? 'unselected'}>
    <header className="cutout-model-header">
      <div><h3 id={titleId}>{registration?.displayName ?? '本地模型'}</h3><p>{status?.state === 'ready' ? `已通过本机推理验证 · ${status.actualDevice?.toUpperCase() ?? '本地设备'}` : '使用本机模型处理当前图片'}</p></div>
      <span className="cutout-model-state" role="status">{busyLabel(busy) ?? (status ? STATE_LABEL[status.state] : '未选择')}</span>
    </header>

    {props.onModelId && <label className="cutout-model-field cutout-model-choice">处理功能
      <select value={props.modelId ?? ''} disabled={controlsDisabled || !props.onModelId} onChange={(event) => choose((event.target.value || null) as CutoutModelId | null)}>
        <option value="">选择本地处理功能</option>
        {CUTOUT_MODEL_REGISTRY.map((entry) => <option key={entry.id} value={entry.id}>{entry.displayName}{statuses.find((item) => item.modelId === entry.id) ? ` · ${STATE_LABEL[statuses.find((item) => item.modelId === entry.id)!.state]}` : ''}</option>)}
      </select>
    </label>}

    {!props.modelId || !registration || !props.parameters ? <p className="cutout-model-empty">选择后才显示参数。页面不会自动安装、下载或运行模型。</p> : <>
      {status && status.state !== 'ready' && <p className="cutout-model-status-message" role="status">{status.message}</p>}
      {!deviceAllowed && <p className="cutout-model-status-message" role="alert">已保存的 CPU 配方未通过此模型的限时验证。请选择自动检测或 CUDA 后继续。</p>}
      <div className="cutout-model-parameters">{parameterControls(props.modelId, props.parameters, update, Boolean(controlsDisabled))}</div>
      <div className="cutout-model-run-actions">
        <button type="button" className="cutout-model-primary" disabled={controlsDisabled || status?.state !== 'ready' || !deviceAllowed} onClick={() => void run()}>运行模型预览</button>
        {busy && busy !== 'loading' && <button type="button" onClick={cancel}>取消当前任务</button>}
      </div>
      <details className="cutout-model-resources"><summary>模型与资源</summary>
      <div className="cutout-model-identity"><span>{status?.modelName ?? registration.modelName}</span><span>版本 {status?.modelVersion ?? registration.modelVersion}</span><span>适配器 {status?.adapterVersion ?? registration.adapterVersion}</span></div>
      <ol className="cutout-model-verification" aria-label="资源验证进度">
        {verification.map((step) => <li key={step.label} data-state={step.state}><span>{step.label}</span><small>{step.detail}</small></li>)}
      </ol>
      <div className="cutout-model-resource-actions">
        <button type="button" disabled={controlsDisabled} onClick={() => void act('installing', (signal) => installCutoutModel(props.modelId!, true, signal))}>安装固定资源</button>
        <button type="button" disabled={controlsDisabled || status?.state === 'not-installed' || !deviceAllowed} onClick={() => void act('verifying', (signal) => verifyCutoutModel(props.modelId!, requestedDevice(props.parameters!), signal))}>校验并运行探针</button>
        <label>导入固定资源
          <select aria-label="待导入资源" value={assetId} disabled={controlsDisabled} onChange={(event) => setAssetId(event.target.value)}>{registration.importAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.fileName}</option>)}</select>
          <input type="file" disabled={controlsDisabled || !assetId} onChange={(event) => { const file = event.target.files?.[0]; const asset = registration.importAssets.find((item) => item.id === assetId); event.currentTarget.value = ''; if (file && asset) void act('importing', (signal) => importCutoutModelAsset({ modelId: props.modelId!, assetId: asset.id, fileName: asset.fileName, sha256: asset.sha256, bytes: file }, signal)); }} />
        </label>
      </div>
      <p className="cutout-model-resource-summary">{status ? `${formatBytes(status.installedBytes)} / ${formatBytes(status.expectedBytes)} 模型资源；${status.message}` : '正在读取资源状态。'} 安装动作还会建立固定版本的 SPINE 私有运行时。</p>
      {status && <details className="cutout-model-details"><summary>设备与校验详情</summary><dl><div><dt>实际设备</dt><dd>{status.actualDevice ?? '尚未验证'}</dd></div><div><dt>上次验证</dt><dd>{status.lastVerifiedAt ? new Date(status.lastVerifiedAt).toLocaleString() : '尚未验证'}</dd></div></dl><ul>{status.checks.map((check) => <li key={check.id} data-state={check.state}><span>{check.id}</span><span>{check.actualVersion ?? check.actualSha256?.slice(0, 14) ?? check.detail ?? check.state}</span></li>)}</ul></details>}
      </details>
    </>}
    {error && <p className="cutout-model-error" role="alert">{error}</p>}
  </section>;
}

function parameterControls(modelId: CutoutModelId, raw: CutoutModelParameters, update: (patch: Record<string, unknown>) => void, disabled: boolean) {
  const deviceControl = (value: string, options: string[] = ['auto', 'cpu', 'cuda']) => <label className="cutout-model-field">计算设备<select value={value} disabled={disabled} onChange={(event) => update({ device: event.target.value })}>{!options.includes(value) && <option value={value} disabled>{value.toUpperCase()}（未通过验证）</option>}{options.map((item) => <option key={item} value={item}>{item === 'auto' ? '自动检测' : item.toUpperCase()}</option>)}</select></label>;
  if (modelId === 'isnet-general') {
    const p = raw as IsnetGeneralParameters;
    return <>{deviceControl(p.device)}<p className="cutout-model-parameter-note">处理结果保留原图尺寸与已有透明度。</p></>;
  }
  if (modelId === 'isnet-anime') {
    const p = raw as IsnetGeneralParameters;
    return <>{deviceControl(p.device)}<p className="cutout-model-parameter-note">用于动漫主体分割，结果保留原图尺寸。</p></>;
  }
  if (modelId === 'frameronin-u2net' || modelId === 'u2netp') {
    const p = raw as U2NetParameters;
    return <>{deviceControl(p.device)}<Toggle label="完整 alpha matting" checked={p.alphaMatting} disabled={disabled} onChange={(value) => update({ alphaMatting: value })} />{p.alphaMatting && <><NumberField label="前景阈值" value={p.foregroundThreshold} min={1} max={255} disabled={disabled} onChange={(value) => update({ foregroundThreshold: value })} /><NumberField label="背景阈值" value={p.backgroundThreshold} min={0} max={254} disabled={disabled} onChange={(value) => update({ backgroundThreshold: value })} /><NumberField label="Trimap 腐蚀半径（源像素）" value={p.trimapErodeRadius} min={0} max={20} disabled={disabled} onChange={(value) => update({ trimapErodeRadius: value })} /></>}</>;
  }
  if (modelId === 'svl-birefnet-hr') {
    const p = raw as BiRefNetParameters;
    return <>{deviceControl(p.device)}<InferenceSize value={p.inferenceSize} disabled={disabled} onChange={(value) => update({ inferenceSize: value })} /><RgbField value={p.backgroundRgb} disabled={disabled} onChange={(value) => update({ backgroundRgb: value })} /><NumberField label="Alpha 收缩（源像素）" value={p.shrinkRadius} min={0} max={20} disabled={disabled} onChange={(value) => update({ shrinkRadius: value })} /></>;
  }
  if (modelId === 'svl-corridor-key') {
    const p = raw as CorridorKeyParameters;
    return <>{deviceControl(p.device, ['auto', 'cuda'])}<p className="cutout-model-parameter-note">针对绿幕或蓝幕，使用已验证 CUDA 路线；请设置幕布颜色与对应背景 RGB。</p><label className="cutout-model-field">幕布颜色<select value={p.screen} disabled={disabled} onChange={(event) => update({ screen: event.target.value })}><option value="green">绿幕</option><option value="blue">蓝幕</option></select></label><label className="cutout-model-field">粗蒙版来源<select value={p.coarseMask} disabled={disabled} onChange={(event) => update({ coarseMask: event.target.value })}><option value="chroma">颜色距离</option><option value="birefnet">高分辨率抠图</option></select></label><RgbField value={p.backgroundRgb} disabled={disabled} onChange={(value) => update({ backgroundRgb: value })} />{p.coarseMask === 'chroma' ? <><NumberField label="粗蒙版容差" value={p.coarseThreshold} min={0} max={255} disabled={disabled} onChange={(value) => update({ coarseThreshold: value })} /><NumberField label="粗蒙版软化" value={p.coarseSoftness} min={1} max={255} disabled={disabled} onChange={(value) => update({ coarseSoftness: value })} /></> : <InferenceSize value={p.inferenceSize} disabled={disabled} onChange={(value) => update({ inferenceSize: value })} />}<label className="cutout-model-field">颜色空间<select value={p.colorSpace} disabled={disabled} onChange={(event) => update({ colorSpace: event.target.value })}><option value="srgb">sRGB</option><option value="linear">Linear</option></select></label><RangeField label="边缘细化" value={p.refinerScale} min={0} max={3} step={0.05} disabled={disabled} onChange={(value) => update({ refinerScale: value })} /><RangeField label="抑色强度" value={p.despillStrength} min={0} max={1} step={0.05} disabled={disabled} onChange={(value) => update({ despillStrength: value })} /><Toggle label="去散点" checked={p.despeckleEnabled} disabled={disabled} onChange={(value) => update({ despeckleEnabled: value })} />{p.despeckleEnabled && <NumberField label="去散点面积（px²）" value={p.despeckleSize} min={0} max={999999} disabled={disabled} onChange={(value) => update({ despeckleSize: value })} />}<Toggle label="垃圾遮罩" checked={p.garbageMatteEnabled} disabled={disabled} onChange={(value) => update({ garbageMatteEnabled: value })} />{p.garbageMatteEnabled && <NumberField label="垃圾遮罩外扩（源像素）" value={p.garbageMattePixels} min={1} max={500} disabled={disabled} onChange={(value) => update({ garbageMattePixels: value })} />}</>;
  }
  const p = raw as EsrSmoothingParameters;
  return <>{deviceControl(p.device, ['auto', 'vulkan'])}<p className="cutout-model-parameter-note">平滑图像颜色，保留当前透明度与原图尺寸。</p></>;
}

function NumberField(props: { label: string; value: number; min: number; max: number; disabled: boolean; onChange(value: number): void }) { return <label className="cutout-model-field">{props.label}<input type="number" value={props.value} min={props.min} max={props.max} disabled={props.disabled} onChange={(event) => props.onChange(event.currentTarget.valueAsNumber)} /></label>; }
function RangeField(props: { label: string; value: number; min: number; max: number; step: number; disabled: boolean; onChange(value: number): void }) { return <label className="cutout-model-field cutout-model-range"><span>{props.label}<output>{props.value.toFixed(2)}</output></span><input type="range" value={props.value} min={props.min} max={props.max} step={props.step} disabled={props.disabled} onChange={(event) => props.onChange(event.currentTarget.valueAsNumber)} /></label>; }
function Toggle(props: { label: string; checked: boolean; disabled: boolean; onChange(value: boolean): void }) { return <label className="cutout-model-toggle"><input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(event) => props.onChange(event.currentTarget.checked)} />{props.label}</label>; }
function InferenceSize(props: { value: 'auto' | number; disabled: boolean; onChange(value: 'auto' | number): void }) { return <label className="cutout-model-field">推理边长<select value={String(props.value)} disabled={props.disabled} onChange={(event) => props.onChange(event.target.value === 'auto' ? 'auto' : Number(event.target.value))}><option value="auto">自动（原图长边取 32 倍数）</option>{[256, 512, 768, 1024, 1536, 2048, 2560].map((value) => <option key={value} value={value}>{value} px</option>)}</select></label>; }
function RgbField(props: { value: readonly [number, number, number]; disabled: boolean; onChange(value: readonly [number, number, number]): void }) { return <fieldset className="cutout-model-rgb"><legend>背景 RGB（用于颜色重建）</legend>{props.value.map((value, index) => <label key={index}>{['R', 'G', 'B'][index]}<input type="number" min={0} max={255} value={value} disabled={props.disabled} onChange={(event) => { const next = [...props.value] as [number, number, number]; next[index] = event.currentTarget.valueAsNumber; props.onChange(next); }} /></label>)}</fieldset>; }

function verificationSteps(status: CutoutModelStatus | null) { const checks = status?.checks ?? []; const state = (kinds: string[]) => checks.some((check) => kinds.includes(check.kind) && ['missing', 'mismatch', 'failed'].includes(check.state)) ? 'failed' : checks.some((check) => kinds.includes(check.kind) && check.state === 'passed') ? 'passed' : 'pending'; return [{ label: '依赖锁', state: state(['dependency-lock', 'python-package']), detail: '版本与锁文件' }, { label: '模型资源', state: state(['model-file', 'source-file', 'executable']), detail: '大小与 SHA-256' }, { label: '固定探针', state: state(['probe']), detail: '真实 RGBA 推理' }]; }
function requestedDevice(parameters: CutoutModelParameters): 'auto' | 'cpu' | 'cuda' | 'vulkan' { return parameters.device; }
function busyLabel(value: busyType) { return value === 'loading' ? '检查中' : value === 'installing' ? '安装中' : value === 'importing' ? '导入中' : value === 'verifying' ? '验证中' : value === 'running' ? '推理中' : null; }
type busyType = 'loading' | 'installing' | 'importing' | 'verifying' | 'running' | null;
function formatBytes(value: number) { if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`; if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`; return `${Math.round(value / 1024)} KB`; }
function message(reason: unknown) { return reason instanceof Error ? reason.message : '本地模型操作失败。'; }
