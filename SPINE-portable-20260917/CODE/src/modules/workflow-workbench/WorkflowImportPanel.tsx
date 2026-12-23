import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { prepareImageInput } from '../image-processing/browserImageInput';
import { MAX_WORKING_PIXELS, type PreparedImageInput } from '../image-processing/workSource';
import { getProject, savePreparedImage } from '../role-production-workbench/projectRepository';
import { getWorkflow, importWorkflowResult } from '../role-production-workbench/workflowRepository';
import { announceWorkflow, patchWorkflowForms } from './workflowActions';
import { Modal, errorText } from './ui';
import { WorkflowReferenceImportPanel } from './WorkflowReferenceImportPanel';

export type ImportPurpose = 'reference' | 'weapon' | 'result';
type Pending = { id: string; file: File; width: number; height: number; targetWidth: number; targetHeight: number; kind: string };
type Props = { projectId: string; purpose: ImportPurpose; replaceImageId?: string; initialReferencePurpose?: string; onClose: () => void; onSaved: () => void };
export function WorkflowImportPanel(props: Props) {
  return props.purpose === 'result' ? <WorkflowResultImportPanel {...props} /> : <WorkflowReferenceImportPanel {...props} purpose={props.purpose} />;
}
function WorkflowResultImportPanel({ projectId, purpose, onClose, onSaved }: Props) {
  const input = useRef<HTMLInputElement>(null), locked = useRef(false);
  const [kind, setKind] = useState('character'), [busy, setBusy] = useState(false), [jobs, setJobs] = useState<string[]>([]), [pending, setPending] = useState<Pending[]>([]);
  async function save(prepared: PreparedImageInput, resultKind: string) {
    if (purpose === 'result') await importWorkflowResult(projectId, prepared, resultKind === 'export' ? 'export' : 'character-skins', { completeCharacter: resultKind === 'character' });
    else {
      const latest = await getProject(projectId); if (!latest) throw new Error('工作流不存在。');
      const saved = await savePreparedImage(projectId, prepared, { expectedRevision: latest.revision, importId: `image-${crypto.randomUUID()}` });
      const current = await getWorkflow(projectId); if (!current) throw new Error('工作流不存在。');
      await patchWorkflowForms(projectId, purpose === 'weapon' ? { weaponImageId: saved.image.imageId } : { referenceIds: [...(current.workflow.forms.referenceIds as string[] || []), saved.image.imageId] });
    }
    setJobs(previous => [...previous, `${prepared.fileName} · 已保存`]); announceWorkflow(projectId); onSaved();
  }
  async function files(selected: FileList | File[]) {
    if (locked.current) return; locked.current = true; setBusy(true);
    try { for (const file of [...selected]) try {
      const prepared = await prepareImageInput(file, file.name);
      if (prepared.kind === 'ready') await save(prepared, kind);
      else { const { width, height } = prepared.originalSize, ratio = Math.min(1, Math.sqrt(MAX_WORKING_PIXELS / (width * height)));
        setPending(previous => [...previous, { id: crypto.randomUUID(), file, width, height, targetWidth: Math.floor(width * ratio), targetHeight: Math.floor(height * ratio), kind }]);
      }
    } catch (e) { setJobs(previous => [...previous, `${file.name} · ${errorText(e)}`]); } }
    finally { locked.current = false; setBusy(false); }
  }
  async function copy(item: Pending) {
    if (locked.current) return; locked.current = true; setBusy(true);
    try { const prepared = await prepareImageInput(item.file, item.file.name, { copySize: { width: item.targetWidth, height: item.targetHeight } });
      if (prepared.kind !== 'ready') throw new Error('无法制作工作副本。');
      await save(prepared, item.kind); setPending(previous => previous.filter(p => p.id !== item.id));
    } catch (e) { setJobs(previous => [...previous, `${item.file.name} · ${errorText(e)}`]); }
    finally { locked.current = false; setBusy(false); }
  }
  return <Modal title={purpose === 'result' ? '导入已有结果' : purpose === 'weapon' ? '上传武器参考' : '上传参考图'} onClose={() => !busy && onClose()}>
    <div className="wf-stack">{purpose === 'result' && <label>图片用途<select aria-label="导入图片用途" disabled={busy} value={kind} onChange={e => setKind(e.target.value)}><option value="character">完整角色 · 可以设为核心</option><option value="sheet">角色拆分整图</option><option value="export">EXPORT 整图</option></select></label>}
      <div className="wf-upload-area" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void files(e.dataTransfer.files); }}><Upload size={30} /><strong>拖入 PNG、JPEG 或 WebP</strong><button className="wf-primary" disabled={busy} onClick={() => input.current?.click()}>选择图片</button></div>
      <input hidden ref={input} aria-label="导入图片文件" type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={e => { if (e.target.files) void files(e.target.files); e.target.value = ''; }} />
      {pending.map(item => <section className="wf-copy-request wf-stack" key={item.id}><strong>{item.file.name}</strong><span>原图 {item.width} × {item.height} · 超过 1600 万工作像素</span><div className="wf-two"><label>副本宽度<input type="number" aria-label={`副本宽度 ${item.file.name}`} min={1} disabled={busy} value={item.targetWidth} onChange={e => setPending(p => p.map(v => v.id === item.id ? { ...v, targetWidth: Number(e.target.value), targetHeight: Math.max(1, Math.round(Number(e.target.value) * item.height / item.width)) } : v))} /></label><label>副本高度<input type="number" aria-label={`副本高度 ${item.file.name}`} min={1} disabled={busy} value={item.targetHeight} onChange={e => setPending(p => p.map(v => v.id === item.id ? { ...v, targetHeight: Number(e.target.value), targetWidth: Math.max(1, Math.round(Number(e.target.value) * item.width / item.height)) } : v))} /></label></div><small>保留原始文件，以独立副本进行编辑和生成。</small><div className="wf-actions"><button disabled={busy} onClick={() => setPending(p => p.filter(v => v.id !== item.id))}>跳过此图</button><button className="wf-primary" disabled={busy || item.targetWidth < 1 || item.targetHeight < 1 || item.targetWidth * item.targetHeight > MAX_WORKING_PIXELS} onClick={() => void copy(item)}>制作工作副本并导入</button></div></section>)}
      {busy && <p role="status">正在校验并保存图片…</p>}{jobs.map((job, i) => <p key={i} role="status">{job}</p>)}<button disabled={busy} onClick={onClose}>完成</button>
    </div>
  </Modal>;
}
