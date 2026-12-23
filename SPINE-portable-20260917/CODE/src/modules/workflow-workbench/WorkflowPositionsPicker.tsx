import { useEffect, useState } from 'react';
import { loadStaticTemplateCatalog } from '../template-index/staticTemplateRepository';
import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import type { Rect } from '../component-editor/cutSession';
import { errorText } from './ui';

export function WorkflowPositionsPicker({ width, height, initialTemplateId, disabled, onApply }: { width: number; height: number; initialTemplateId?: string | null; disabled: boolean; onApply: (rects: Rect[], reference: Record<string, unknown>) => Promise<void> }) {
  const [templates, setTemplates] = useState<StaticTemplate[]>([]), [templateId, setTemplateId] = useState(initialTemplateId || ''), [pageId, setPageId] = useState(''), [error, setError] = useState('');
  useEffect(() => { const ac = new AbortController(); void loadStaticTemplateCatalog(ac.signal).then(c => setTemplates(c.templates)).catch(e => { if(!ac.signal.aborted) setError(errorText(e)); }); return () => ac.abort(); }, []);
  const template = templates.find(t => t.templateId === templateId);
  const pages = template?.runtimeSets.flatMap(runtime => runtime.pages.map(page => ({ runtime, page, id: `${runtime.runtimeSetId}:${page.relativePath}` }))) || [];
  const chosen = pages.find(p => p.id === pageId), file = template?.files.find(f => f.relativePath === chosen?.page.relativePath);
  async function apply() {
    if (!template || !chosen || !file?.width || !file.height) return;
    try { const sourceWidth = file.width, sourceHeight = file.height;
      const rects = chosen.runtime.parts.filter(p => p.region.pageName === chosen.page.pageName).map(p => { const r = p.region;
        const x = Math.max(0, Math.round(r.x / sourceWidth * width)), y = Math.max(0, Math.round(r.y / sourceHeight * height));
        return { x, y, width: Math.min(width - x, Math.max(1, Math.round((r.x + r.packedWidth) / sourceWidth * width) - x)), height: Math.min(height - y, Math.max(1, Math.round((r.y + r.packedHeight) / sourceHeight * height) - y)) };
      }).filter(r => r.width > 0 && r.height > 0);
      if (!rects.length) throw new Error('这张 atlas 页没有可用矩形。');
      await onApply(rects, { templateId: template.templateId, templateVersion: template.version, runtimeSetId: chosen.runtime.runtimeSetId, page: file.relativePath, sha256: file.sha256, sourceWidth, sourceHeight, mapping: 'normalized-atlas-packed-rect-v1' }); setError('');
    } catch(e) { setError(errorText(e)); }
  }
  return <div className="wf-stack"><label>位置来源模板<select aria-label="位置来源模板" value={templateId} disabled={disabled} onChange={e => { setTemplateId(e.target.value); setPageId(''); }}><option value="">选择模板</option>{templates.map(t => <option key={t.templateId} value={t.templateId}>{t.templateKey}</option>)}</select></label><label>真实 atlas 页<select aria-label="位置来源 atlas 页" value={pageId} disabled={disabled || !template} onChange={e => setPageId(e.target.value)}><option value="">选择实际图片页</option>{pages.map(p => <option key={p.id} value={p.id}>{p.page.relativePath}</option>)}</select></label><button disabled={disabled || !file?.width || !file.height} onClick={() => void apply()}>载入原图矩形位置</button><small>按图片比例粗映射，可调整框；新角色的排列可能不同。</small>{error && <p className="wf-error" role="alert">{error}</p>}</div>;
}
