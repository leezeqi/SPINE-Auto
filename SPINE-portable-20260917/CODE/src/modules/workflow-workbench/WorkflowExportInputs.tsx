import { useEffect, useRef, useState } from 'react';
import { Maximize2, Plus } from 'lucide-react';
import type { ImageRecord } from '../role-production-workbench/projectDb';
import type { StaticTemplate, TemplateAssetFile } from '../template-index/staticTemplateContracts';
import { Empty, ImageTile, Modal } from './ui';

export const exportPreviewKey = (templateId: string, file?: TemplateAssetFile) => JSON.stringify([templateId, file?.relativePath, file?.sha256, file?.url]);
export type ExportPreviewStatus = 'loading' | 'ready' | 'failed';

type Props = {
  core?: ImageRecord; characters: ImageRecord[]; coreId: string; bound: boolean;
  templates: StaticTemplate[]; templateId: string; files: TemplateAssetFile[]; file?: TemplateAssetFile; path: string;
  catalogLoading: boolean; catalogError: string; status: ExportPreviewStatus;
  onCore: (id: string) => void; onTemplate: (id: string) => void; onPath: (path: string) => void;
  onStatus: (key: string, status: ExportPreviewStatus) => void; onOpen: (image: ImageRecord) => void;
};

export function WorkflowExportInputs({ core, characters, coreId, bound, templates, templateId, files, file, path, catalogLoading, catalogError, status, onCore, onTemplate, onPath, onStatus, onOpen }: Props) {
  const [previewOpen, setPreviewOpen] = useState(false), [attempt, setAttempt] = useState(0);
  const previewButton = useRef<HTMLButtonElement>(null), previewWasOpen = useRef(false);
  useEffect(() => {
    if (!previewOpen && previewWasOpen.current) previewButton.current?.focus();
    previewWasOpen.current = previewOpen;
  }, [previewOpen]);
  const template = templates.find(item => item.templateId === templateId), key = exportPreviewKey(templateId, file);
  const missing = catalogLoading ? '正在读取模板 EXPORT…' : catalogError ? catalogError : !templateId ? '请选择带 EXPORT PNG 的模板' : !template ? '所选模板不可用，请重新选择' : path && !file ? '原选 PNG 已不可用，请重新选择' : !files.length ? '此模板没有 export 目录 PNG' : '请选择本次布局 PNG';
  return <div className="wf-export-inputs" aria-label="EXPORT双图参考">
    <section className="wf-export-reference">
      <header><h3>角色外观</h3><small>参考图 1 · 新角色设计</small></header>
      <label>{bound ? '父图原绑定角色' : '实际角色图'}<select aria-label="核心角色" value={coreId} disabled={bound} onChange={event => onCore(event.target.value)}><option value="">请选择角色</option>{coreId && !characters.some(image => image.imageId === coreId) && <option value={coreId}>{core?.displayName || core?.fileName || '原绑定角色（不可用）'}</option>}{characters.map(image => <option key={image.imageId} value={image.imageId}>{image.displayName || image.fileName}</option>)}</select></label>
      {core ? <button className="wf-open-image" aria-label="查看EXPORT角色外观参考" onClick={() => onOpen(core)}><ImageTile image={core} original /></button> : <Empty title="选择实际角色图" />}
      <small>{core ? `${core.width || core.originalWidth} × ${core.height || core.originalHeight} · 点击查看大图` : '先在角色结果中选定一张实际角色图。'}</small>
    </section>
    <Plus className="wf-export-plus" aria-hidden="true" />
    <section className="wf-export-reference">
      <header><h3>模板布局 / 组件组织</h3><small>参考图 2 · 模板 EXPORT 原图</small></header>
      <div className="wf-two"><label>模板<select aria-label="EXPORT模板" disabled={bound || catalogLoading} value={templateId} onChange={event => { setPreviewOpen(false); onTemplate(event.target.value); }}><option value="">选择模板</option>{templateId && !template && <option value={templateId}>原选模板（不可用）</option>}{templates.map(item => <option key={item.templateId} value={item.templateId}>{item.templateKey}</option>)}</select></label>
        <label>实际 PNG<select aria-label="模板EXPORT PNG" disabled={bound || !files.length} value={path} onChange={event => { setPreviewOpen(false); onPath(event.target.value); }}><option value="" disabled={files.length === 1}>选择 PNG</option>{path && !file && <option value={path}>原选 PNG（不可用）</option>}{files.map(item => <option key={item.relativePath} value={item.relativePath}>{item.relativePath}</option>)}</select></label></div>
      {file ? <>
        {status === 'failed' ? <div className="wf-empty" role="alert"><strong>模板 EXPORT PNG 读取失败</strong><button onClick={() => { onStatus(key, 'loading'); setAttempt(value => value + 1); }}>重新加载参考图</button></div> : <button ref={previewButton} className="wf-open-image wf-export-preview" aria-label="查看模板EXPORT布局参考" disabled={status !== 'ready'} onClick={() => setPreviewOpen(true)}><div className="wf-image"><img key={`${key}:${attempt}`} src={file.url} alt="EXPORT布局参考" onLoad={event => onStatus(key, event.currentTarget.naturalWidth > 0 ? 'ready' : 'failed')} onError={() => onStatus(key, 'failed')} /></div>{status === 'ready' && <span><Maximize2 size={13} />查看大图</span>}</button>}
        <small role="status">{status === 'loading' ? '正在加载模板 PNG…' : status === 'failed' ? '参考图不可读，暂不能生成。' : `${template?.templateKey || templateId} · ${file.width} × ${file.height} · 已选${files.length === 1 ? '（唯一 PNG）' : ''}`}</small>
      </> : <div role={catalogLoading ? 'status' : 'alert'}><Empty title={missing} /></div>}
      {files.length > 1 && <div className="wf-export-page-list" aria-label="模板EXPORT页选择">{files.map(item => <button key={item.relativePath} data-export-reference-path={item.relativePath} aria-pressed={path === item.relativePath} disabled={bound} onClick={() => { setPreviewOpen(false); onPath(item.relativePath); }}><div className="wf-image"><img src={item.url} alt={item.relativePath} loading="lazy" /></div><span>{item.relativePath}</span><small>{path === item.relativePath ? '已选' : '选择此页'}</small></button>)}</div>}
      {bound && <small>沿用父图原绑定模板与 PNG。</small>}
    </section>
    {previewOpen && file && <Modal title={`${template?.templateKey || templateId} · ${file.relativePath}`} wide onClose={() => setPreviewOpen(false)}><div className="wf-export-large-preview wf-image"><img src={file.url} alt="模板EXPORT布局参考原图" /></div><p className="wf-export-preview-caption">{file.width} × {file.height} · 仅参考布局与组件组织</p></Modal>}
  </div>;
}
