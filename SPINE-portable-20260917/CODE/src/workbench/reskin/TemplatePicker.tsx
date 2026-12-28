import { useMemo, useState } from 'react';
import { Check, Eye, RotateCcw, Search, Upload } from 'lucide-react';
import { templateLabel, thumbUrl, type DeletedTemplate, type TemplateSummary } from '../../modules/reskin/templateLibrary';

type Props = {
  templates: TemplateSummary[];
  deleted: DeletedTemplate[];
  selectedId: string;
  busy: boolean;
  loaded: boolean;
  onPick: (templateId: string) => void;
  onPreview: (template: TemplateSummary) => void;
  onUpload: () => void;
  onRestore: (entry: DeletedTemplate) => void;
};

const dayText = (iso: string) => new Date(iso).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });

export function TemplatePicker({ templates, deleted, selectedId, busy, loaded, onPick, onPreview, onUpload, onRestore }: Props) {
  const [wanted, setWanted] = useState('');
  const shown = useMemo(() => {
    const words = wanted.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    if (!words.length) return templates;
    return templates.filter((template) => {
      const { name, code } = templateLabel(template);
      const text = `${code}${name} ${name} ${code}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [templates, wanted]);

  const selectedLabel = useMemo(() => {
    const selectedTpl = templates.find((t) => t.templateId === selectedId);
    return selectedTpl ? templateLabel(selectedTpl) : null;
  }, [templates, selectedId]);

  return (
    <section className="rs-templates" aria-label="选择 Spine 模板">
      <header className="rs-templates-head">
        <div className="rs-templates-title">
          <strong>选择 Spine 模板</strong>
          <span className="rs-templates-count">{templates.length} 套</span>
          {selectedLabel && (
            <span className="rs-templates-current">
              当前：<b>{selectedLabel.name}</b>{selectedLabel.code ? ` (${selectedLabel.code})` : ''}
            </span>
          )}
        </div>
        <div className="rs-templates-tools">
          <label className="rs-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={wanted}
              placeholder="搜索角色名或编号…"
              aria-label="搜索模板"
              onChange={(event) => setWanted(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="rs-quiet"
            data-reskin-upload-template
            disabled={busy || !loaded}
            onClick={onUpload}
          >
            <Upload size={14} />上传模板
          </button>
        </div>
      </header>

      <div className="rs-template-grid" role="group" aria-label="选择模板">
        {shown.map((template) => {
          const { name, code } = templateLabel(template);
          const isSelected = template.templateId === selectedId;
          return (
            <div key={template.templateId} className="rs-template" data-selected={isSelected || undefined}>
              <button
                type="button"
                className="rs-template-pick"
                data-reskin-template-card
                data-template-id={template.templateId}
                aria-pressed={isSelected}
                disabled={busy}
                onClick={() => onPick(template.templateId)}
              >
                <span className="rs-template-image">
                  <img
                    key={template.version}
                    src={thumbUrl(template)}
                    alt=""
                    loading="lazy"
                    draggable={false}
                    onError={(event) => { event.currentTarget.hidden = true; }}
                  />
                  {isSelected && (
                    <span className="rs-template-selected-pill" aria-hidden="true">
                      <Check size={11} />已选
                    </span>
                  )}
                </span>
                <span className="rs-template-name">
                  <strong>{name}</strong>
                  {code && <small>{code}</small>}
                </span>
              </button>
              <button
                type="button"
                className="rs-template-preview"
                data-reskin-preview-template={template.templateId}
                aria-label={`预览 ${name}`}
                title={`预览 ${name} 动画与部件`}
                onClick={() => onPreview(template)}
              >
                <Eye size={12} aria-hidden="true" />预览
              </button>
            </div>
          );
        })}
        {!shown.length && (
          <p className="rs-notice">
            {templates.length ? '未找到匹配的模板，请尝试其他名字或编号。' : '正在加载模板库…'}
          </p>
        )}
      </div>

      {deleted.length > 0 && (
        <details className="rs-deleted" data-reskin-deleted>
          <summary>已删除模板（{deleted.length}）</summary>
          <ul>
            {deleted.map((entry) => (
              <li key={entry.templateId}>
                <span>{entry.name}{entry.code && <small> {entry.code}</small>}</span>
                <small>{dayText(entry.deletedAt)} 删除</small>
                <button type="button" className="rs-quiet" disabled={busy} aria-label={`恢复 ${entry.name}`} onClick={() => onRestore(entry)}>
                  <RotateCcw size={13} />恢复
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
