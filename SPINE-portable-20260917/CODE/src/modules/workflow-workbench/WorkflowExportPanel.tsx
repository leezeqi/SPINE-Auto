import { useEffect, useRef, useState } from 'react';
import { prepareWorkflowSelection, retryWorkflowExportFailures, packageWorkflowSelection, type PreparedWorkflowExport } from '../role-production-workbench/workflowExport';
import { downloadWorkflowBlob } from './workflowActions';
import { ImageTile, Modal, errorText } from './ui';

const exportKindNames: Record<string, string> = { character: '完整角色', 'character-slice': '拆分整图', weapon: '独立武器', 'export-components': 'EXPORT 整图', 'component-output': '单件组件', 'whole-image-version': '编辑版本', 'three-view': '历史图片' };

export function WorkflowExportPanel({ imageIds, onClose, onExported }: { imageIds: string[]; onClose: () => void; onExported: (message: string) => void }) {
  const [fixed] = useState(() => [...imageIds]), [prepared, setPrepared] = useState<PreparedWorkflowExport | null>(null), [phase, setPhase] = useState<'reading' | 'review' | 'packing'>('reading');
  const [progress, setProgress] = useState({ completed: 0, total: fixed.length }), [error, setError] = useState('');
  const locked = useRef(false), controller = useRef<AbortController | null>(null), mounted = useRef(true);
  useEffect(() => { let active = true; mounted.current = true; void prepareWorkflowSelection(fixed, { onProgress: value => { if (active) setProgress(value); } }).then(value => { if (active) setPrepared(value); }).catch(reason => { if (active) setError(errorText(reason)); }).finally(() => { if (active) setPhase('review'); }); return () => { active = false; mounted.current = false; controller.current?.abort(); }; }, [fixed]);
  async function retry() {
    if (!prepared || locked.current) return; locked.current = true; setPhase('reading'); setError('');
    try { const value = await retryWorkflowExportFailures(prepared, { onProgress: value => { if (mounted.current) setProgress(value); } }); if (mounted.current) setPrepared(value); } catch (reason) { if (mounted.current) setError(errorText(reason)); } finally { locked.current = false; if (mounted.current) setPhase('review'); }
  }
  async function download(allowPartial = false) {
    if (!prepared || locked.current) return; locked.current = true; setPhase('packing'); setError(''); controller.current = new AbortController();
    setProgress({ completed: 0, total: prepared.entries.length + (prepared.complete ? 0 : 1) });
    try {
      const exported = await packageWorkflowSelection(prepared, { allowPartial, signal: controller.current.signal, onProgress: setProgress });
      if (!exported.blob || !exported.fileName) throw new Error('没有可导出的图片，请检查失败项。');
      if (!mounted.current) return;
      downloadWorkflowBlob(exported.blob, exported.fileName);
      onExported(exported.complete ? `已导出 ${exported.count} 张图片。` : `已导出部分包：${exported.count} 张图片，${exported.issues.length} 项失败；包内附缺项清单。`); onClose();
    } catch (reason) { if (mounted.current) setError(errorText(reason)); } finally { locked.current = false; if (mounted.current) setPhase('review'); }
  }
  return <Modal wide title="导出所选素材" onClose={() => phase !== 'packing' && onClose()}><div className="wf-stack">
    <p>本批 {fixed.length} 项。核对文件名、来源与保存版本后导出。</p>
    {phase !== 'review' && <div role="status" className="wf-export-progress"><span>{phase === 'reading' ? '读取与校验图片' : '正在生成文件包'} · {progress.completed} / {progress.total}</span><progress value={progress.completed} max={Math.max(1, progress.total)} /></div>}
    {error && <p className="wf-error" role="alert">{error}</p>}
    <div className="wf-export-items">{prepared?.items.map(item => <article key={item.imageId} className="wf-export-item" data-export-image={item.imageId} data-export-state={item.error ? 'failed' : 'ready'}>{item.image ? <ImageTile image={item.image} /> : <div className="wf-image">图片不存在</div>}<div className="wf-stack"><strong>{item.fileName}</strong><span>{item.ownerName} · {item.image ? exportKindNames[item.image.kind] || '图片' : '来源不可读'}</span>{item.image && <small title={item.image.pixelHash || item.image.fileHash}>{item.image.width || item.image.originalWidth} × {item.image.height || item.image.originalHeight} · 保存版本 {(item.image.pixelHash || item.image.fileHash).slice(-12)}</small>}{item.error ? <p className="wf-error" role="alert">{item.error}</p> : <small>{item.entry?.blob.size.toLocaleString()} 字节 · PNG 校验通过</small>}</div></article>)}</div>
    {!!prepared?.issues.length && <p role="status">{prepared.issues.length} 项未能读取。重试只读取失败项，部分包会附缺项清单。</p>}
    <div className="wf-actions"><button disabled={phase === 'packing'} onClick={onClose}>返回修改选择</button>{!!prepared?.issues.length && <button disabled={phase !== 'review'} onClick={() => void retry()}>仅重试失败项</button>}{prepared?.complete ? <button className="wf-primary" disabled={phase !== 'review'} onClick={() => void download()}>导出所选 · {prepared.entries.length} 项</button> : <button className="wf-primary" disabled={phase !== 'review' || !prepared?.entries.length} onClick={() => void download(true)}>导出可读 {prepared?.entries.length || 0} 项（部分包）</button>}</div>
  </div></Modal>;
}
