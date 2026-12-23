import { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { prepareImageInput } from '../image-processing/browserImageInput';
import { MAX_WORKING_PIXELS, type PreparedImageInput } from '../image-processing/workSource';
import { WORKFLOW_REFERENCE_PURPOSES } from '../workflow-generation/prompts';
import { adoptWorkflowReference } from '../role-production-workbench/workflowReferenceAdoption';
import { announceWorkflow } from './workflowActions';
import { Modal, errorText } from './ui';

type Entry = { id: string; file: File; prepared?: PreparedImageInput; preview?: string; purpose: string; error?: string; adopted?: boolean; targetWidth?: number; targetHeight?: number };
export function WorkflowReferenceImportPanel({ projectId, purpose, replaceImageId, initialReferencePurpose, onClose, onSaved }: {
  projectId: string; purpose: 'reference' | 'weapon'; replaceImageId?: string; initialReferencePurpose?: string; onClose: () => void; onSaved: () => void;
}) {
  const input = useRef<HTMLInputElement>(null), replacement = useRef<HTMLInputElement>(null), replacementId = useRef(''), locked = useRef(false), urls = useRef(new Set<string>()), mounted = useRef(true);
  const [entries, setEntries] = useState<Entry[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const single = purpose === 'weapon' || !!replaceImageId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; for (const url of urls.current) URL.revokeObjectURL(url); urls.current.clear(); }; }, []);
  function release(url?: string) { if (url) { URL.revokeObjectURL(url); urls.current.delete(url); } }
  function preview(prepared: PreparedImageInput) { if (prepared.kind !== 'ready' || !mounted.current) return undefined; const url = URL.createObjectURL(prepared.working.thumbnail); urls.current.add(url); return url; }
  function patch(id: string, value: Partial<Entry>) { if (mounted.current) setEntries(rows => rows.map(row => row.id === id ? { ...row, ...value } : row)); }
  async function stage(files: FileList | File[], replaceId?: string) {
    if (locked.current) return;
    if (single && files.length !== 1) { setError('每次请选择一张替换图或武器参考。'); return; }
    if (single && !replaceId && entries.some(row => !row.adopted)) { setError('请替换或移除当前图片后再选择。'); return; }
    locked.current = true; setBusy(true); setError('');
    try { for (const file of [...files]) {
      const id = replaceId || crypto.randomUUID(), base: Entry = { id, file, purpose: initialReferencePurpose || '角色内容' };
      if (replaceId) { release(entries.find(row => row.id === id)?.preview); setEntries(rows => rows.map(row => row.id === id ? { ...base, purpose: row.purpose } : row)); } else setEntries(rows => [...rows, base]);
      try {
        const prepared = await prepareImageInput(file, file.name);
        const ratio = Math.min(1, Math.sqrt(MAX_WORKING_PIXELS / (prepared.originalSize.width * prepared.originalSize.height)));
        patch(id, { prepared, preview: preview(prepared), targetWidth: Math.floor(prepared.originalSize.width * ratio), targetHeight: Math.floor(prepared.originalSize.height * ratio), error: undefined });
      } catch (reason) { patch(id, { error: errorText(reason) }); }
    } } finally { locked.current = false; if (mounted.current) setBusy(false); }
  }
  async function makeCopy(entry: Entry) {
    if (locked.current) return; locked.current = true; setBusy(true);
    try { const prepared = await prepareImageInput(entry.file, entry.file.name, { copySize: { width: entry.targetWidth!, height: entry.targetHeight! } }); if (prepared.kind !== 'ready') throw new Error('工作副本尺寸仍超出可用范围。'); patch(entry.id, { prepared, preview: preview(prepared), error: undefined }); }
    catch (reason) { patch(entry.id, { error: errorText(reason) }); } finally { locked.current = false; setBusy(false); }
  }
  async function adopt(retryId?: string) {
    if (locked.current) return; locked.current = true; setBusy(true); setError('');
    try { for (const entry of entries.filter(row => !row.adopted && row.prepared?.kind === 'ready' && (retryId ? row.id === retryId : !row.error))) {
      try { await adoptWorkflowReference(projectId, entry.prepared!, { purpose, referencePurpose: entry.purpose, replaceImageId }); patch(entry.id, { adopted: true, error: undefined }); announceWorkflow(projectId); onSaved(); }
      catch (reason) { patch(entry.id, { error: errorText(reason) }); }
    } } finally { locked.current = false; setBusy(false); }
  }
  const ready = entries.filter(row => !row.adopted && row.prepared?.kind === 'ready' && !row.error).length;
  return <Modal wide title={replaceImageId ? '替换参考图' : purpose === 'weapon' ? '上传武器参考' : '上传参考图'} onClose={() => !busy && onClose()}>
    <div className="wf-stack">
      <div className="wf-upload-area" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void stage(e.dataTransfer.files); }}><Upload size={25} /><strong>选择后核对图片与用途</strong><button disabled={busy || single && entries.length > 0} onClick={() => input.current?.click()}>选择图片</button></div>
      <input hidden ref={input} aria-label="导入图片文件" type="file" multiple={!single} accept="image/png,image/jpeg,image/webp" onChange={e => { if (e.target.files) void stage(e.target.files); e.target.value = ''; }} />
      <input hidden ref={replacement} aria-label="替换导入图片文件" type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { if (e.target.files?.length) void stage(e.target.files, replacementId.current); e.target.value = ''; }} />
      {error && <p className="wf-error" role="alert">{error}</p>}
      <div className="wf-import-preview-list">{entries.map(entry => <article key={entry.id} className="wf-import-preview-card" data-staged-reference={entry.id}>
        <div className="wf-image">{entry.preview ? <img src={entry.preview} alt={`待采用 ${entry.file.name}`} /> : <span>{entry.error ? '图片不可读' : entry.prepared?.kind === 'needs-copy' ? '待制作工作副本' : '正在读取…'}</span>}</div>
        <div className="wf-stack"><strong>{entry.file.name}</strong>{entry.prepared && <small>原图 {entry.prepared.originalSize.width} × {entry.prepared.originalSize.height}{entry.prepared.kind === 'ready' && ` · 工作图 ${entry.prepared.working.width} × ${entry.prepared.working.height}`}</small>}
          {purpose === 'reference' && <label>参考用途<select aria-label={`${entry.file.name} 的待采用用途`} disabled={busy || entry.adopted} value={entry.purpose} onChange={e => patch(entry.id, { purpose: e.target.value })}>{Object.keys(WORKFLOW_REFERENCE_PURPOSES).map(name => <option key={name}>{name}</option>)}</select></label>}
          {entry.prepared?.kind === 'needs-copy' && <><small>原文件保留不变；请将工作副本控制在1600万像素以内。</small><div className="wf-two"><label>副本宽度<input type="number" min={1} disabled={busy} value={entry.targetWidth} onChange={e => patch(entry.id, { targetWidth: Number(e.target.value), targetHeight: Math.max(1, Math.round(Number(e.target.value) * entry.prepared!.originalSize.height / entry.prepared!.originalSize.width)) })} /></label><label>副本高度<input type="number" min={1} disabled={busy} value={entry.targetHeight} onChange={e => patch(entry.id, { targetHeight: Number(e.target.value), targetWidth: Math.max(1, Math.round(Number(e.target.value) * entry.prepared!.originalSize.width / entry.prepared!.originalSize.height)) })} /></label></div><button disabled={busy || !entry.targetWidth || !entry.targetHeight || entry.targetWidth * entry.targetHeight > MAX_WORKING_PIXELS} onClick={() => void makeCopy(entry)}>制作工作副本</button></>}
          {entry.error && <p className="wf-error" role="alert">{entry.error}</p>}{entry.adopted ? <span role="status">{entry.file.name} · 已保存</span> : <div className="wf-actions">{entry.error && entry.prepared?.kind === 'ready' && <button disabled={busy} onClick={() => void adopt(entry.id)}>重试保存此图</button>}<button disabled={busy} onClick={() => { replacementId.current = entry.id; replacement.current?.click(); }}>替换此图</button><button disabled={busy} onClick={() => { release(entry.preview); setEntries(rows => rows.filter(row => row.id !== entry.id)); }}>移除此图</button></div>}
        </div>
      </article>)}</div>
      {busy && <p role="status">正在处理图片…</p>}<div className="wf-actions"><button disabled={busy} onClick={onClose}>完成</button><button className="wf-primary" disabled={busy || !ready} onClick={() => void adopt()}>{purpose === 'weapon' ? '采用武器参考' : replaceImageId ? '使用此图替换参考' : '使用这些参考'}{ready > 0 ? ` · ${ready} 张` : ''}</button></div>
    </div>
  </Modal>;
}
