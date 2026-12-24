import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import { loadStaticTemplateCatalog } from '../template-index/staticTemplateRepository';
import type { StaticTemplateCatalog } from '../template-index/staticTemplateContracts';
import { TemplateSpinePlayer } from '../role-production-workbench/TemplateSpinePlayer';
import { getProject, listSavedFrames, saveCapturedFrame } from '../role-production-workbench/projectRepository';
import { updateWorkflow } from '../role-production-workbench/workflowRepository';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
import type { ReadyImageRecord } from '../role-production-workbench/projectDb';
import { ImageTile, Empty, frameName, errorText } from './ui';
import '../role-production-workbench/template-library.css';
import '../role-production-workbench/template-frame-references.css';

export function WorkflowFramePanel({ project, onSaved, onGenerate, selectedFrameId }: { project: WorkflowRecord; onSaved: () => void; onGenerate: (image: ReadyImageRecord) => void; selectedFrameId?: string }) {
  const [catalog, setCatalog] = useState<StaticTemplateCatalog | null>(null), [frames, setFrames] = useState<ReadyImageRecord[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false), [capturing, setCapturing] = useState(false);
  useEffect(() => { const ac = new AbortController(); void loadStaticTemplateCatalog(ac.signal).then(setCatalog).catch(e => { if (!ac.signal.aborted) setError(errorText(e)); }); return () => ac.abort(); }, []);
  useEffect(() => { let active = true; void listSavedFrames(project.projectId).then(x => { if (active) setFrames(x); }).catch(e => { if (active) setError(errorText(e)); }); return () => { active = false; }; }, [project.projectId, project.revision]);
  const template = catalog?.templates.find(t => t.templateId === project.templateId && t.version === project.templateVersion);
  const runtime = template?.runtimeSets.find(r => r.runtimeSetId === project.runtimeSetId);
  const ids = project.workflow.orderedFrameIds;
  async function select(next: string[]) { setBusy(true); setError(''); try { await updateWorkflow(project.projectId, { orderedFrameIds: next }); onSaved(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  const ordered = ids.map(id => frames.find(f => f.imageId === id)).filter((f): f is ReadyImageRecord => !!f);
  return <section className="wf-frame-panel" data-workflow-frames>
    <div className="wf-frame-player-area">
    <div className="wf-panel-heading"><h2>SPINE 动画选帧</h2><span>{template?.templateKey || '读取模板…'}</span></div>
    {error && <p className="wf-error" role="alert">{error}</p>}
    {template && runtime ? <TemplateSpinePlayer compact template={template} runtime={runtime} onCaptureStateChange={setCapturing} onCapture={async (result, signal) => {
      const latest = await getProject(project.projectId); signal.throwIfAborted();
      if (!latest || latest.templateId !== template.templateId || latest.templateVersion !== template.version) throw new Error('模板已改变，请重新打开选帧。');
      await saveCapturedFrame(project.projectId, result, { expectedRevision: latest.revision, captureId: crypto.randomUUID(), binding: { templateId: template.templateId, templateVersion: template.version, runtimeSetId: runtime.runtimeSetId }, signal, selectAsReference: true });
      onSaved();
    }} /> : <Empty title={catalog ? '模板资源不可用' : '正在加载真实动画'}><p>已选模板的版本和资源必须可读，才能捕获当前帧。</p></Empty>}
    </div>
    <aside className="wf-frame-library">
    <div className="wf-frame-library-title"><h2>已保存帧 <span className="wf-count">{ids.length}</span></h2><p>点击一张帧图，设置角色描述并生成。</p></div>
    <div className="wf-frame-strip">{ordered.map((image, index) => <article key={image.imageId} data-frame-id={image.imageId} className={`wf-frame-card ${selectedFrameId === image.imageId ? 'is-selected' : ''}`}><button className="wf-frame-open" aria-label={`使用此帧生成角色 ${frameName(image)}`} disabled={busy || capturing} onClick={() => onGenerate(image)}><ImageTile image={image} /><span>生图</span></button><div><strong>{index + 1}. {frameName(image)}</strong><small>{template?.templateKey}</small><div className="wf-actions"><button aria-label={`前移第${index + 1}帧`} disabled={busy || capturing || index === 0} onClick={() => { const n = [...ids]; [n[index - 1], n[index]] = [n[index], n[index - 1]]; void select(n); }}><ArrowLeft size={14} /></button><button aria-label={`后移第${index + 1}帧`} disabled={busy || capturing || index === ids.length - 1} onClick={() => { const n = [...ids]; [n[index + 1], n[index]] = [n[index], n[index + 1]]; void select(n); }}><ArrowRight size={14} /></button><button aria-label={`移除参考帧 ${frameName(image)}`} disabled={busy || capturing} onClick={() => void select(ids.filter(id => id !== image.imageId))}><X size={14} /></button></div></div></article>)}</div>
    {!ids.length && <Empty title="先截取一个动作"><p>在左侧暂停到需要的姿态，点击“加入当前帧”。保存后可从这里进入生图。</p></Empty>}
    {frames.some(f => !ids.includes(f.imageId)) && <details open className="wf-stored-frames"><summary>已保存的其它帧</summary><p>这些帧仍在本工作流中，点击可重新加入参考。</p><div className="wf-frame-strip">{frames.filter(f => !ids.includes(f.imageId)).map(f => <button className="wf-frame-card" key={f.imageId} disabled={busy || capturing} onClick={() => void select([...ids, f.imageId])}><ImageTile image={f} /><span>{frameName(f)} <Check size={14} /></span></button>)}</div></details>}
    <div className="wf-frame-library-note">帧图随工作流保存，返回管理页后可继续使用。</div>
    </aside>
  </section>;
}
