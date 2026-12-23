import { useState } from 'react';
import { RotateCcw, Search, Upload } from 'lucide-react';
import { templateLabel, thumbUrl, type DeletedTemplate } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';

type Props = {
  templates: StaticTemplate[];
  deleted: DeletedTemplate[];
  selectedId: string;
  busy: boolean;
  /** The list was read: until then it is not known whether the workbench has a library. */
  loaded: boolean;
  onPick: (templateId: string) => void;
  onPreview: (template: StaticTemplate) => void;
  onUpload: () => void;
  onRestore: (entry: DeletedTemplate) => void;
};

const dayText = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });

/** The templates as cards: a click takes one, 预览 plays it first. */
export function TemplatePicker({ templates, deleted, selectedId, busy, loaded, onPick, onPreview, onUpload, onRestore }: Props) {
  const [wanted, setWanted] = useState('');
  const words = wanted.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const shown = templates.filter((template) => { const { name, code } = templateLabel(template), text = `${code}${name} ${name} ${code}`.toLowerCase(); return words.every((word) => text.includes(word)); });

  return <section className="rs-templates" aria-label="模板">
    <header className="rs-templates-head">
      <strong>模板</strong>
      <label className="rs-search"><Search size={14} aria-hidden="true" /><input type="search" value={wanted} placeholder="搜索名字或编号" aria-label="搜索模板" onChange={(event) => setWanted(event.target.value)} /></label>
      <button type="button" className="rs-quiet" data-reskin-upload-template disabled={busy || !loaded} onClick={onUpload}><Upload size={15} />上传模板</button>
    </header>
    <div className="rs-template-grid" role="group" aria-label="选择模板">
      {shown.map((template) => {
        const { name, code } = templateLabel(template);
        return <div key={template.templateId} className="rs-template" data-selected={template.templateId === selectedId || undefined}>
          <button type="button" className="rs-template-pick" data-reskin-template-card data-template-id={template.templateId} aria-pressed={template.templateId === selectedId} disabled={busy} onClick={() => onPick(template.templateId)}>
            {/* A template without its picture is still found by its name. */}
            <span className="rs-template-image"><img key={template.version} src={thumbUrl(template)} alt="" loading="lazy" draggable={false} onError={(event) => { event.currentTarget.hidden = true; }} /></span>
            <span className="rs-template-name"><strong>{name}</strong>{code && <small>{code}</small>}</span>
          </button>
          <button type="button" className="rs-template-preview" data-reskin-preview-template={template.templateId} aria-label={`预览 ${name}`} onClick={() => onPreview(template)}>预览</button>
        </div>;
      })}
      {!shown.length && <p className="rs-notice">{templates.length ? '没有找到这个模板，换个名字或编号试试。' : '正在读取模板…'}</p>}
    </div>
    {deleted.length > 0 && <details className="rs-deleted" data-reskin-deleted><summary>已删除（{deleted.length}）</summary>
      <ul>{deleted.map((entry) => <li key={entry.templateId}><span>{entry.name}{entry.code && <small> {entry.code}</small>}</span><small>{dayText(entry.deletedAt)} 删除</small>
        <button type="button" className="rs-quiet" disabled={busy} aria-label={`恢复 ${entry.name}`} onClick={() => onRestore(entry)}><RotateCcw size={14} />恢复</button></li>)}</ul>
    </details>}
  </section>;
}
