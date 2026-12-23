import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Combine, Play, Plus, Save, X } from 'lucide-react';
import type { ImageRecord, ReadyImageRecord } from '../role-production-workbench/projectDb';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
import { listSourceComponents } from '../role-production-workbench/cutRepository';
import { getProject } from '../role-production-workbench/projectRepository';
import { getWorkflowAutoState, saveWorkflowAutoState } from '../role-production-workbench/workflowAutoStateRepository';
import { WorkflowPixelsClient, loadStoredReadyImagePixels, mergePixelCandidates, savePixelCandidateWithCutRepository, type PixelCandidate, type PixelPreviewRequest, type PixelSource } from '../workflow-pixels';
import type { SourceKey } from '../image-processing/workSource';
import { loadSourcePixels } from '../role-production-workbench/sourceResolver';
import { sameSource } from '../component-editor/cutSession';
import { useImageBlobUrl } from '../role-production-workbench/imageBlobUrls';
import { ImageTile, Empty, errorText } from './ui';
import { WorkflowPositionsPicker } from './WorkflowPositionsPicker';
import { bindCutoutSplitSource } from '../role-production-workbench/cutoutSourceBinding';
import { foregroundDefaults, makeForeground, type ForegroundParameters, type MarkTool } from './WorkflowForegroundControls';
import { WorkflowSplitPreview } from './WorkflowSplitPreview';
import { CandidatePreview, WorkflowCandidatePreview, candidateName } from './WorkflowCandidatePreview';
type Mode = 'connected' | 'grid' | 'rects';
type Rect = { x: number; y: number; width: number; height: number };
type Parameters = ForegroundParameters & { filteredCount: number; positionReference?: Record<string, unknown>; tolerance: number; minimumArea: number; connectivity: 4 | 8; alphaThreshold: number; rows: number; columns: number; margin: number; gap: number; rects: Rect[]; previewRunId: string };
type Checkpoint = { mode: Mode; parameters: Parameters; candidates: PixelCandidate[]; selectedIds: string[]; savedIds: string[] };
const defaults = (): Parameters => ({ ...foregroundDefaults(), filteredCount: 0, minimumArea: 0, connectivity: 8, alphaThreshold: 0, rows: 4, columns: 4, margin: 0, gap: 0, rects: [], previewRunId: crypto.randomUUID() });

export function WorkflowAutoSplit({ project, images, onManual, onSaved }: { project: WorkflowRecord; images: ImageRecord[]; onManual: (image: ReadyImageRecord, editor: 'background' | 'image-editor') => void; onSaved: () => void }) {
  const [componentPreview, setComponentPreview] = useState<{ sourceIdentity: string; candidates: PixelCandidate[]; id: string | null } | null>(null);
  const [markTool, setMarkTool] = useState<MarkTool>(null), [showOriginal, setShowOriginal] = useState(false);
  const stageSvg = useRef<SVGSVGElement>(null);
  const [adjustPositions, setAdjustPositions] = useState(false), [moving, setMoving] = useState<{ index: number; rect: Rect } | null>(null);
  const positionDrag = useRef<{ index: number; rect: Rect; x: number; y: number; resize: boolean } | null>(null);
  const sourceId = String(project.workflow.forms.splitSourceImageId || ''), image = images.find(i => i.imageId === sourceId && i.workingStatus === 'ready') as ReadyImageRecord | undefined;
  const selectedSource = project.workflow.forms.splitSourceRef as SourceKey | undefined;
  const workingSource = selectedSource?.kind === 'working-version' && selectedSource.imageId === sourceId ? selectedSource : undefined;
  const sourceIdentity = JSON.stringify(workingSource ?? image?.source ?? null);
  const activeSourceIdentity = useRef(sourceIdentity); activeSourceIdentity.current = sourceIdentity;
  const rowRevisions = useRef(new Map<string, number>()), writeFailures = useRef(new Map<string, string>());
  const [sourceReload, setSourceReload] = useState(0), [savingComponents, setSavingComponents] = useState(false);
  const [modeSelected, setModeSelected] = useState(false), [changeRun, setChangeRun] = useState(0);
  const [mode, setMode] = useState<Mode>('connected'), [params, setParams] = useState<Parameters>(defaults), [candidates, setCandidates] = useState<PixelCandidate[]>([]), [selected, setSelected] = useState<string[]>([]), [savedIds, setSavedIds] = useState<string[]>([]), [adopted, setAdopted] = useState(false), [status, setStatus] = useState('empty');
  const [pixels, setPixels] = useState<PixelSource | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const loadEpoch = useRef(0), pendingWrite = useRef<Promise<unknown>>(Promise.resolve()), [checkpoint, setCheckpoint] = useState<Checkpoint | null>(null);
  const epoch = useRef(0), client = useRef<WorkflowPixelsClient | null>(null), abort = useRef<AbortController | null>(null);
  const url = useImageBlobUrl(image?.blobId || '');
  useEffect(() => { client.current = new WorkflowPixelsClient(); return () => { epoch.current++; abort.current?.abort(); client.current?.dispose(); }; }, []);
  useEffect(() => {
    const request = ++loadEpoch.current; epoch.current++; abort.current?.abort(); setCheckpoint(null); setChangeRun(0); setModeSelected(false); setMarkTool(null); setShowOriginal(false); setBusy(false); setPixels(null); setCandidates([]); setSelected([]); setSavedIds([]); setAdopted(false); setStatus('empty'); setError(''); setNotice('');
    if (!image) return;
    void Promise.all([workingSource ? loadSourcePixels(project.projectId, workingSource) : loadStoredReadyImagePixels(image), getWorkflowAutoState(project.projectId, workingSource ?? image.source)]).then(([source, stored]) => {
      if (loadEpoch.current !== request) return; setPixels(source); rowRevisions.current.set(JSON.stringify(source.sourceKey), stored?.revision ?? 0); writeFailures.current.delete(JSON.stringify(source.sourceKey));
      if (stored && sameSource(stored.sourceKey, source.sourceKey)) { setModeSelected(stored.parameters.methodSelected !== false); setMode(stored.mode); setParams({ ...defaults(), ...stored.parameters } as Parameters); const shown = stored.parameters.visibleCandidateIds as string[] | undefined; setCandidates(shown ? stored.candidates.filter(c => shown.includes(c.id)) : stored.candidates);
        const previous = stored.parameters.adoptedCheckpoint as Omit<Checkpoint, 'candidates'> & { candidateIds: string[] } | undefined; if(previous) setCheckpoint({ ...previous, parameters: { ...defaults(), ...previous.parameters }, candidates: stored.candidates.filter(c => previous.candidateIds.includes(c.id)) }); setSelected(stored.selectedIds); setAdopted(stored.adopted); setStatus(stored.status); setSavedIds(stored.savedIds); }
      else { setMode('connected'); setParams(defaults()); }
    }).catch(e => { if (request === loadEpoch.current) setError(errorText(e)); });
    return () => { loadEpoch.current++; epoch.current++; abort.current?.abort(); };
  }, [project.projectId, sourceId, sourceIdentity, sourceReload]);
  async function persist(patch: Partial<{ mode: Mode; parameters: Parameters; candidates: PixelCandidate[]; selectedIds: string[]; adopted: boolean; status: string; savedIds: string[] }> = {}, previous: Checkpoint | null = checkpoint) {
    if (!image || !pixels) return;
    const next = { sourceKey: pixels.sourceKey, mode, parameters: params, candidates, selectedIds: selected, adopted, status, savedIds, ...patch };
    const parameters: Record<string, unknown> = { ...next.parameters, methodSelected: true, visibleCandidateIds: next.candidates.map(c => c.id) };
    delete parameters.adoptedCheckpoint;
    if(previous) { const { candidates: kept, ...metadata } = previous; parameters.adoptedCheckpoint = { ...metadata, candidateIds: kept.map(c => c.id) }; }
    const all = new Map([...(previous?.candidates || []), ...next.candidates].map(c => [c.id, c]));
    const record = { ...next, candidates: [...all.values()], parameters };
    const key = JSON.stringify(record.sourceKey); const writing = pendingWrite.current.then(async () => { const stored = await saveWorkflowAutoState(project.projectId, record, rowRevisions.current.get(key) ?? 0); rowRevisions.current.set(key, stored.revision); return stored; }); pendingWrite.current = writing.then(() => undefined, () => undefined);
    try { await writing; writeFailures.current.delete(key); } catch (reason) { writeFailures.current.set(key, errorText(reason)); throw reason; }
  }
  function keepAdopted(): Checkpoint | null {
    if (!adopted) return checkpoint;
    const clean = { ...params } as Parameters & { adoptedCheckpoint?: unknown; visibleCandidateIds?: unknown }; delete clean.adoptedCheckpoint; delete clean.visibleCandidateIds;
    const previous = { mode, parameters: clean, candidates, selectedIds: selected, savedIds }; setCheckpoint(previous); return previous;
  }
  async function cancelPreview() {
    if (!checkpoint) return;
    try { await persist({ ...checkpoint, adopted: true, status: 'adopted' }, null); setMode(checkpoint.mode); setParams({ ...defaults(), ...checkpoint.parameters }); setCandidates(checkpoint.candidates); setSelected(checkpoint.selectedIds); setSavedIds(checkpoint.savedIds); setAdopted(true); setStatus('adopted'); setCheckpoint(null); setNotice('已恢复上次采用的候选与选择。'); } catch(e) { setError(errorText(e)); }
  }
  async function manual(editor: 'background' | 'image-editor' = 'background') { if(!image || busy) return; try { await pendingWrite.current; const failure = writeFailures.current.get(sourceIdentity); if (failure) throw new Error(failure); onManual(image, editor); } catch(e) { setError(`现场尚未保存：${errorText(e)}`); } }
  async function storedPositions() { if(!image) return; try { const rows = await listSourceComponents(project.projectId, image.imageId); await change({ rects: rows.map(c => ({ ...c.cropRect })) }); } catch(e) { setError(errorText(e)); } }
  async function change(patch: Partial<Parameters>, nextMode = mode) {
    if (savingComponents) return;
    const sourceEpoch = loadEpoch.current;
    const previous = keepAdopted(); const next = { ...params, ...patch }; epoch.current++; abort.current?.abort(); setBusy(false); setParams(next); setMode(nextMode); if (nextMode !== 'connected') setMarkTool(null); setAdopted(false); setStatus(candidates.length ? 'stale' : 'empty');
    try { await persist({ parameters: next, mode: nextMode, adopted: false, status: candidates.length ? 'stale' : 'empty' }, previous); if (sourceEpoch === loadEpoch.current) setChangeRun(n => n + 1); } catch(e) { setError(errorText(e)); }
  }
  async function preview() {
    if (activeSourceIdentity.current !== sourceIdentity) return;
    if (!image || !pixels || !client.current || !modeSelected || !workingSource || !sameSource(pixels.sourceKey, workingSource)) return; const request = ++epoch.current, controller = new AbortController(); abort.current?.abort(); abort.current = controller; setBusy(true); setError(''); setNotice('');
    const previous = keepAdopted(); const newParams = { ...params, previewRunId: crypto.randomUUID() };
    const common = { ...pixels, requestId: newParams.previewRunId };
    const input: PixelPreviewRequest = mode === 'grid' ? { ...common, mode, grid: { rows: params.rows, columns: params.columns, margin: params.margin, gap: params.gap } } : mode === 'rects' ? { ...common, mode, rects: { rects: params.rects } } : { ...common, mode, connected: { minimumArea: params.minimumArea, connectivity: params.connectivity, alphaThreshold: params.alphaThreshold, foreground: workingSource ? { kind: 'alpha' } : makeForeground(params) } };
    try {
      const result = await client.current.preview(input, { signal: controller.signal }); if (request !== epoch.current) return;
      newParams.filteredCount = result.filteredOut.candidateCount;
      result.candidates = result.candidates.map(c => ({ ...c, id: `${newParams.previewRunId}:${c.id}` }));
      setMarkTool(null); setShowOriginal(false); setParams(newParams); setCandidates(result.candidates); setSelected([]); setSavedIds([]); setAdopted(false); setStatus('preview');
      await persist({ parameters: newParams, candidates: result.candidates, selectedIds: [], savedIds: [], adopted: false, status: 'preview' }, previous); setNotice(`找到 ${result.candidates.length} 个候选，过滤 ${result.filteredOut.candidateCount} 个碎片；采用后才能保存组件。`);
    } catch(e) { if (request === epoch.current && !controller.signal.aborted) setError(errorText(e)); } finally { if (request === epoch.current) setBusy(false); }
  }
  useEffect(() => { if (!changeRun || !modeSelected || !workingSource) return; const timer = setTimeout(() => void preview(), 180); return () => clearTimeout(timer); }, [changeRun, sourceIdentity]);
  async function selectCandidates(next: string[]) { if (busy || status === 'stale' || !pixels) return; setSelected(next); try { await persist({ selectedIds: next }); } catch(e) { setError(errorText(e)); } }
  function choose(id: string) { return selectCandidates(selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id]); }
  function openComponentPreview(id: string | null) { if (!pixels || busy || status === 'stale' || !candidates.length) return; setComponentPreview({ sourceIdentity, candidates, id }); }
  async function adopt() { setError(''); try { await persist({ adopted: true, status: 'adopted' }, null); setAdopted(true); setCheckpoint(null); setStatus('adopted'); setNotice('已采用当前候选，点击保存会生成独立组件。'); } catch(e) { setError(errorText(e)); } }
  async function merge() { try { const previous = keepAdopted(); const chosen = candidates.filter(c => selected.includes(c.id)), merged = mergePixelCandidates(chosen); const next = [...candidates.filter(c => !selected.includes(c.id)), merged]; await persist({ candidates: next, selectedIds: [merged.id], adopted: false }, previous); setCandidates(next); setSelected([merged.id]); setAdopted(false); } catch(e) { setError(errorText(e)); } }
  async function save() {
    if (!image || !adopted || status === 'stale' || savingComponents) return; setSavingComponents(true); setBusy(true); setError(''); let done = [...savedIds];
    try {
      for (const candidate of candidates.filter(c => selected.includes(c.id) && !done.includes(c.id))) {
        const latest = await getProject(project.projectId); if (!latest) throw new Error('工作流不存在。');
        await savePixelCandidateWithCutRepository({ projectId: project.projectId, image, candidate, adoption: { draftId: `auto-${params.previewRunId}-${candidate.id}`, editRevision: 0 }, options: { expectedRevision: latest.revision, operationId: `auto-${params.previewRunId}-${candidate.id}` } });
        done.push(candidate.id); setSavedIds([...done]); await persist({ savedIds: [...done] }); onSaved();
      }
      setNotice(`已保存 ${done.length} 个独立组件，可在“角色组件”集合查看。`);
    } catch(e) { setError(`已保存 ${done.length} 件。${errorText(e)}，可保留当前选择重试剩余项。`); } finally { setSavingComponents(false); setBusy(false); }
  }
  function stageClick(event: React.MouseEvent<HTMLDivElement>) {
    if (!markTool) { void manual('image-editor'); return; }
    if (busy || !pixels || !stageSvg.current) return;
    const matrix = stageSvg.current.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const x = Math.floor(point.x), y = Math.floor(point.y), { width, height } = pixels.sourceKey;
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const offset = (y * width + x) * 4;
    if (!pixels.rgba[offset + 3]) { setNotice('这里已经透明，请选择有颜色的区域。'); return; }
    if (markTool === 'sample') {
      const color = '#' + Array.from(pixels.rgba.slice(offset, offset + 3), n => n.toString(16).padStart(2, '0')).join('');
      void change({ color }); setMarkTool(null); setNotice('已取背景色，点击重新预览查看结果。'); return;
    }
    const color = [1, 3, 5].map(start => parseInt(params.color.slice(start, start + 2), 16));
    if (color.reduce((distance, channel, c) => distance + (channel - pixels.rgba[offset + c]) ** 2, 0) > 3 * params.tolerance ** 2) {
      setNotice('此处与背景采样色不同；请先取背景色或调整颜色容差。'); return;
    }
    if (params.removePoints.length + params.keepPoints.length >= 128) { setNotice('最多保留 128 个标记，请先清除不需要的标记。'); return; }
    const field = markTool === 'keep' ? 'keepPoints' : 'removePoints';
    void change({ [field]: [...params[field], { x, y }] });
    setNotice('已添加区域标记，点击重新预览后生效。');
  }
  function point(event: PointerEvent<SVGGElement>) { const matrix = event.currentTarget.ownerSVGElement?.getScreenCTM(); return matrix ? new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()) : null; }
  function clampPosition(rect: Rect): Rect {
    if (!image) return rect;
    const width = Math.max(1, Math.min(image.width, Math.round(rect.width)));
    const height = Math.max(1, Math.min(image.height, Math.round(rect.height)));
    return {
      x: Math.max(0, Math.min(image.width - width, Math.round(rect.x))),
      y: Math.max(0, Math.min(image.height - height, Math.round(rect.y))),
      width,
      height,
    };
  }
  function keyboardPosition(event: React.KeyboardEvent<SVGGElement>, index: number) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (busy || !image || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const current = clampPosition(params.rects[index]!);
    const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = event.shiftKey
      ? clampPosition({ ...current, ...(event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? { width: current.width + direction } : { height: current.height + direction }) })
      : clampPosition({ ...current, ...(event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? { x: current.x + direction } : { y: current.y + direction }) });
    void change({ rects: params.rects.map((rect, position) => position === index ? next : rect) });
  }
  function startPosition(event: PointerEvent<SVGGElement>, index: number) { if(busy || event.button !== 0) return; const p = point(event); if(!p) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); positionDrag.current = { index, rect: params.rects[index], x: p.x, y: p.y, resize: (event.target as Element).getAttribute('data-resize') === 'true' }; }
  function movePosition(event: PointerEvent<SVGGElement>) { const drag = positionDrag.current, p = point(event); if(!drag || !p || !image) return; const dx = Math.round(p.x-drag.x), dy = Math.round(p.y-drag.y); const rect = clampPosition(drag.resize ? { ...drag.rect, width: drag.rect.width+dx, height: drag.rect.height+dy } : { ...drag.rect, x: drag.rect.x+dx, y: drag.rect.y+dy }); setMoving({ index: drag.index, rect }); }
  function finishPosition(event: PointerEvent<SVGGElement>) { if(!positionDrag.current) return; event.stopPropagation(); event.currentTarget.releasePointerCapture(event.pointerId); positionDrag.current=null; if(moving) void change({ rects: params.rects.map((r, i) => i === moving.index ? moving.rect : r) }); setMoving(null); }
  const sources = images.filter(i => i.workingStatus === 'ready' && i.lifecycle === 'active' && !['source-frame', 'uploaded-reference', 'weapon-reference'].includes(i.kind));
  const candidateActionsDisabled = busy || status === 'stale' || !pixels || !candidates.length;
  const allSelected = candidates.length > 0 && candidates.every(candidate => selected.includes(candidate.id));
  useEffect(() => { setComponentPreview(null); }, [sourceIdentity, candidates, busy, status]);
  return <div className="wf-split-layout" data-auto-split aria-busy={busy}>
    <aside className="wf-panel wf-split-input"><div className="wf-panel-heading"><h2>透明组件拆分</h2><span className="wf-badge">{workingSource ? '已采用精修图' : '先去背景'}</span></div><div className="wf-panel-body wf-stack">
      <label>自动源图<select aria-label="自动拆分源图" value={sourceId} disabled={busy} onChange={e => { if (writeFailures.current.has(sourceIdentity)) { setError('当前现场未保存，请先重试保存或重新读取已保存现场。'); return; } void bindCutoutSplitSource(project.projectId, e.target.value, project.revision).then(onSaved).catch(e => setError(errorText(e))); }}><option value="">选择需要拆分的结果</option>{sources.map(i => <option key={i.imageId} value={i.imageId}>{i.fileName}</option>)}</select></label>
      {image && <button className="wf-open-image" aria-label="手工编辑源图" aria-haspopup="dialog" onClick={() => void manual('image-editor')}><ImageTile image={image} /></button>}
      <label>拆分算法<select aria-label="拆分算法" value={modeSelected ? mode : ''} disabled={!pixels || !workingSource || savingComponents} onChange={e => { setModeSelected(!!e.target.value); if (e.target.value) void change({}, e.target.value as Mode); }}><option value="">请选择拆分方式…</option><option value="connected">连通区域</option><option value="grid">规则格位</option><option value="rects">已有位置</option></select></label>
      {modeSelected && mode === 'connected' && <><label>像素连接方式<select disabled={savingComponents} aria-label="像素连接方式" value={params.connectivity} onChange={e => void change({ connectivity: Number(e.target.value) as 4 | 8 })}><option value="8">八邻域（包含对角）</option><option value="4">四邻域（上下左右）</option></select></label><label>透明度阈值<input disabled={savingComponents} aria-label="透明度阈值" type="range" min={0} max={254} value={params.alphaThreshold} onChange={e => void change({ alphaThreshold: Number(e.target.value) })} /><output>{params.alphaThreshold}</output></label><label>最小像素面积<input type="number" min={0} aria-label="最小区域面积" value={params.minimumArea} disabled={busy || !pixels} onChange={e => void change({ minimumArea: Number(e.target.value) })} /></label></>}
      {mode === 'grid' && <div className="wf-two"><label>边距<input type="number" aria-label="格位边距" min={0} disabled={busy || !pixels} value={params.margin} onChange={e => void change({ margin: Number(e.target.value) })} /></label><label>间隔<input type="number" aria-label="格位间隔" min={0} disabled={busy || !pixels} value={params.gap} onChange={e => void change({ gap: Number(e.target.value) })} /></label><label>行数<input type="number" min={1} max={64} aria-label="切格行数" value={params.rows} disabled={busy || !pixels} onChange={e => void change({ rows: Number(e.target.value) })} /></label><label>列数<input type="number" min={1} max={64} aria-label="切格列数" value={params.columns} disabled={busy || !pixels} onChange={e => void change({ columns: Number(e.target.value) })} /></label></div>}
      {mode === 'rects' && <><button aria-pressed={adjustPositions} disabled={busy || !params.rects.length} onClick={() => setAdjustPositions(v => !v)}>{adjustPositions ? '完成位置调整' : '调整位置框'}</button>{image && <WorkflowPositionsPicker width={image.width} height={image.height} initialTemplateId={project.templateId} disabled={busy || !pixels} onApply={(rects, positionReference) => change({ rects: rects.map(clampPosition), positionReference })} />}<button disabled={!image || busy} onClick={() => void storedPositions()}>采用本图已存组件位置</button>{params.rects.map((r, i) => <div className="wf-rect-fields" key={i}>{(['x', 'y', 'width', 'height'] as const).map(k => <label key={k}>{({ x: 'X', y: 'Y', width: '宽', height: '高' })[k]}<input type="number" min={k === 'x' || k === 'y' ? 0 : 1} max={image ? (k === 'x' ? image.width - Math.min(image.width, Math.max(1, r.width)) : k === 'y' ? image.height - Math.min(image.height, Math.max(1, r.height)) : k === 'width' ? image.width - Math.max(0, r.x) : image.height - Math.max(0, r.y)) : undefined} value={r[k]} onChange={e => void change({ rects: params.rects.map((v, n) => n === i ? clampPosition({ ...v, [k]: Number(e.target.value) }) : v) })} /></label>)}<button aria-label={`移除位置${i + 1}`} onClick={() => void change({ rects: params.rects.filter((_, n) => n !== i) })}><X size={14} /></button></div>)}<button disabled={!image} onClick={() => void change({ rects: [...params.rects, { x: 0, y: 0, width: Math.min(128, image!.width), height: Math.min(128, image!.height) }] })}><Plus size={14} />添加位置</button></>}
    </div><footer className="wf-panel-body wf-stack wf-split-input-actions"><button className="wf-primary" disabled={!pixels || busy || !modeSelected || !workingSource} onClick={() => void preview()}><Play size={16} />{busy ? '处理中…' : candidates.length ? '重新预览' : '预览自动拆分'}</button><button disabled={!image || busy} onClick={() => void manual('background')}>去背景</button><button disabled={!image || busy} onClick={() => void manual('image-editor')} aria-haspopup="dialog">手工编辑</button>
    {writeFailures.current.has(sourceIdentity) && <><button onClick={() => void persist().then(() => setError('')).catch(e => setError(errorText(e)))}>重试保存拆分现场</button><button onClick={() => setSourceReload(n => n + 1)}>重新读取已保存现场</button></>}</footer></aside>
    <section className="wf-panel wf-split-stage"><div className="wf-panel-heading"><h2>{image?.fileName || '选择源图开始'}</h2><span>{status === 'stale' ? '参数已变更，正在更新预览' : `候选 ${candidates.length} · 过滤 ${params.filteredCount} 个`}</span></div><div className="wf-split-preview-toolbar"><button disabled={!pixels || !candidates.length || !!markTool} aria-pressed={!showOriginal} onClick={() => setShowOriginal(false)}>透明组件预览</button><button disabled={!pixels || !!markTool} aria-pressed={showOriginal || !!markTool} onClick={() => setShowOriginal(true)}>查看原图</button>{markTool && <><span role="status">{markTool === 'sample' ? '点击背景取色' : markTool === 'remove' ? '点击要去除的同色区域' : '点击要保留的同色区域'}</span><button onClick={() => setMarkTool(null)}>结束标记</button></>}</div><div className={`wf-split-canvas ${markTool ? 'is-marking' : ''}`} onClick={stageClick}>{image && url.url ? <>{pixels && !showOriginal && !markTool && (workingSource || candidates.length > 0) ? <WorkflowSplitPreview source={pixels} candidates={candidates} showWhole={!['preview', 'adopted', 'stale'].includes(status)} /> : <img src={url.url} alt="点击图片打开手工编辑" />}<svg ref={stageSvg} viewBox={`0 0 ${image.width} ${image.height}`} preserveAspectRatio="xMidYMid meet">{markTool ? null : mode === 'rects' && adjustPositions ? params.rects.map((original, i) => { const r = moving?.index === i ? moving.rect : original; return <g key={`position-${i}`} className="is-selected wf-position-handle" tabIndex={0} role="button" aria-label={`调整位置${i+1}，方向键移动，Shift加方向键调整大小`} onClick={e => e.stopPropagation()} onKeyDown={e => keyboardPosition(e, i)} onPointerDown={e => startPosition(e,i)} onPointerMove={movePosition} onPointerUp={finishPosition} onPointerCancel={e => { if(e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); positionDrag.current=null; setMoving(null); }}><rect x={r.x} y={r.y} width={r.width} height={r.height} /><text x={r.x+4} y={r.y+16}>{i+1}</text><rect data-resize="true" x={r.x+r.width-8} y={r.y+r.height-8} width={8} height={8} /></g>; }) : candidates.map((c, i) => <g key={c.id} className={selected.includes(c.id) ? 'is-selected' : ''} tabIndex={0} role="button" aria-label={`预览候选${i + 1}`} aria-haspopup="dialog" aria-disabled={candidateActionsDisabled} onClick={e => { e.stopPropagation(); openComponentPreview(c.id); }} onKeyDown={e => { if(e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); openComponentPreview(c.id); } }}><rect x={c.rect.x} y={c.rect.y} width={c.rect.width} height={c.rect.height} /><text x={c.rect.x + 4} y={c.rect.y + 16}>{i + 1}</text></g>)}{mode === 'connected' && !['white', 'alpha'].includes(params.foreground) && [...params.removePoints.map(p => ({ ...p, keep: false })), ...params.keepPoints.map(p => ({ ...p, keep: true }))].map((p, i) => <g key={`mark-${i}`} className="wf-color-mark" aria-hidden="true"><circle cx={p.x} cy={p.y} r={Math.max(image.width, image.height) / 100} className={p.keep ? 'is-keep' : 'is-remove'} /><text x={p.x} y={p.y} textAnchor="middle" dominantBaseline="central">{p.keep ? '+' : '−'}</text></g>)}</svg></> : <Empty title="选择一张结果图"><p>先在去背景中采用透明工作图，再选择拆分方式。</p></Empty>}</div>{error && <p className="wf-error" role="alert">{error}</p>}{notice && <p className="wf-notice" role="status">{notice}</p>}</section>
    <aside className="wf-panel wf-candidates"><div className="wf-panel-heading"><h2>候选组件</h2><span aria-live="polite">已选 {selected.length} / {candidates.length}</span></div>
      <div className="wf-candidate-selection">
        <button disabled={candidateActionsDisabled || allSelected} onClick={() => void selectCandidates(candidates.map(candidate => candidate.id))}>全选组件</button>
        <button disabled={candidateActionsDisabled || !selected.length} onClick={() => void selectCandidates([])}>取消全选</button>
        <button disabled={candidateActionsDisabled} aria-haspopup="dialog" onClick={() => openComponentPreview(null)}>预览全部排列</button>
      </div>
      <div className="wf-candidate-list">{candidates.map((c, index) => <div key={c.id} className={`wf-candidate-card ${selected.includes(c.id) ? 'is-selected' : ''}`}>
        <label className="wf-candidate-select"><input type="checkbox" aria-label={`选择${candidateName(index)}`} checked={selected.includes(c.id)} disabled={candidateActionsDisabled} onChange={() => void choose(c.id)} /></label>
        <button className="wf-candidate-open" aria-label={`预览${candidateName(index)}`} aria-haspopup="dialog" disabled={candidateActionsDisabled} onClick={() => openComponentPreview(c.id)}>
          {pixels && <CandidatePreview candidate={c} source={pixels} />}<span>{candidateName(index)}<small>{c.rect.width} × {c.rect.height}</small><small>{savedIds.includes(c.id) ? '已保存 · 点击预览' : '点击预览'}</small></span>
        </button>
      </div>)}{!candidates.length && <Empty title="等待预览" />}</div><footer className="wf-stack wf-panel-body"><button disabled={selected.length < 2 || busy || status === 'stale'} onClick={() => void merge()}><Combine size={16} />合并所选</button><button disabled={!selected.length || busy || status === 'stale'} onClick={() => void adopt()}>{adopted ? '已采用当前候选' : '采用当前候选'}</button>{checkpoint && <button disabled={busy} onClick={() => void cancelPreview()}>取消预览，恢复已采用</button>}<button className="wf-primary" disabled={!adopted || !selected.some(id => !savedIds.includes(id)) || busy || status === 'stale'} onClick={() => void save()}><Save size={16} />保存所选组件</button></footer></aside>
    {componentPreview && pixels && !candidateActionsDisabled && componentPreview.sourceIdentity === sourceIdentity && componentPreview.candidates === candidates && <WorkflowCandidatePreview source={pixels} candidates={candidates} initialId={componentPreview.id} onClose={() => setComponentPreview(null)} />}
  </div>;
}
