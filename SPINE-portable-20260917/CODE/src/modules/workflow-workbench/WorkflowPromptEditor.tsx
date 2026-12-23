import { useRef } from 'react';
import { Maximize2, X } from 'lucide-react';

type Props = { value: string; onChange: (value: string) => void; onSave: () => Promise<unknown>; onError: (reason: unknown) => void; label?: string; title?: string; placeholder?: string; readOnly?: boolean };

export function WorkflowPromptEditor({ value, onChange, onSave, onError, label = '角色描述', title = '角色描述与提示词', placeholder = '描述角色外观、服装、装备、材质与细节。支持粘贴长提示词；风格锁会自动加入。', readOnly = false }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const save = () => { if (!readOnly) void onSave().catch(onError); };
  return <section className="wf-character-prompt wf-prompt-editor" aria-label={label === '角色描述' ? '角色提示词编辑区' : `${label}编辑区`}>
    <div className="wf-prompt-heading"><label htmlFor="wf-character-description">{title}</label><span>{value.length.toLocaleString()} 字符</span><button onClick={() => dialog.current?.showModal()}><Maximize2 size={14} />展开编辑</button></div>
    <textarea id="wf-character-description" aria-label={label} value={value} readOnly={readOnly} onChange={event => onChange(event.target.value)} onBlur={save} placeholder={placeholder} spellCheck={false} />
    <dialog ref={dialog} className="wf-prompt-dialog" aria-labelledby="wf-prompt-dialog-title">
      <div className="wf-prompt-heading"><h2 id="wf-prompt-dialog-title">{label === '角色描述' ? '编辑角色提示词' : title}</h2><span>{value.length.toLocaleString()} 字符</span><button aria-label="关闭提示词编辑" onClick={() => dialog.current?.close()}><X size={18} /></button></div>
      <textarea aria-label={`${label}（展开编辑）`} value={value} readOnly={readOnly} onChange={event => onChange(event.target.value)} onBlur={save} spellCheck={false} autoFocus />
      <footer><span>修改同步到生图页，关闭后可继续配置与生成。</span><button className="wf-primary" onClick={() => { save(); dialog.current?.close(); }}>完成编辑</button></footer>
    </dialog>
  </section>;
}
