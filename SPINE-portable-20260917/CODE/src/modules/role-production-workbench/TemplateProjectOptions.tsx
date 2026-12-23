import { useEffect, useState } from 'react';
import type { StaticTemplate, StaticTemplateCatalog } from '../template-index/staticTemplateContracts';
import { loadStaticTemplateCatalog } from '../template-index/staticTemplateRepository';

export type ProjectTemplateBinding = { template: StaticTemplate; runtimeSetId: string };

export function TemplateProjectOptions({ mode, binding, disabled, onChange }: {
  mode: 'new-character' | 'template'; binding: ProjectTemplateBinding | null; disabled: boolean;
  onChange: (mode: 'new-character' | 'template', binding: ProjectTemplateBinding | null) => void;
}) {
  const [catalog, setCatalog] = useState<StaticTemplateCatalog | null>(null);
  const [error, setError] = useState(''); const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (mode !== 'template') return;
    const controller = new AbortController(); setCatalog(null); setError('');
    void loadStaticTemplateCatalog(controller.signal).then(setCatalog).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '模板清单加载失败。');
    });
    return () => controller.abort();
  }, [mode, retry]);
  return <fieldset className="lp-project-modes" disabled={disabled}><legend>项目模式</legend>
    <label><input type="radio" name="project-mode" value="new-character" checked={mode === 'new-character'} onChange={() => onChange('new-character', null)} /><span><strong>新角色模式</strong><small>上传参考图开始创作，无需模板或 API 配置。</small></span></label>
    <label><input type="radio" name="project-mode" value="template" checked={mode === 'template'} onChange={() => onChange('template', null)} /><span><strong>模板角色</strong><small>自选原角色动作帧，保存为新皮肤的参考。</small></span></label>
    {mode === 'template' && <div className="lp-template-choice">
      {error ? <div role="alert"><p>{error}</p><button type="button" className="lp-button" onClick={() => setRetry(value => value + 1)}>重新读取模板</button></div> : !catalog ? <p role="status">正在读取模板…</p> : <>
        <label className="lp-field">角色模板<select aria-label="项目模板" required value={binding?.template.templateId ?? ''} onChange={event => {
          const template = catalog.templates.find(item => item.templateId === event.target.value);
          const runtime = template?.runtimeSets.find(item => item.status === 'ready' && item.animations.length > 0);
          onChange('template', template && runtime ? { template, runtimeSetId: runtime.runtimeSetId } : null);
        }}><option value="">请选择模板</option>{catalog.templates.map(template => <option key={template.templateId} value={template.templateId} disabled={template.status !== 'ready' || !template.runtimeSets.some(runtime => runtime.status === 'ready' && runtime.animations.length > 0)}>{template.templateKey}{template.status !== 'ready' ? '（资源异常）' : ''}</option>)}</select></label>
        {binding && binding.template.runtimeSets.length > 1 && <label className="lp-field">运行资源<select aria-label="项目运行资源" value={binding.runtimeSetId} onChange={event => onChange('template', { ...binding, runtimeSetId: event.target.value })}>{binding.template.runtimeSets.map(runtime => <option key={runtime.runtimeSetId} value={runtime.runtimeSetId} disabled={runtime.status !== 'ready' || !runtime.animations.length}>{runtime.skeletonPath}</option>)}</select></label>}
        {binding && <p className="lp-helper">此项目使用 {binding.template.templateKey} · 版本 {binding.template.version.replace('sha256-', '').slice(0, 10)}</p>}
      </>}
    </div>}
  </fieldset>;
}
