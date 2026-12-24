import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PencilLine, Trash2, X } from 'lucide-react';
import { classifyParts, idleAnimationOf, presetOf } from '../../modules/reskin/core/classify.ts';
import type { WeaponTargetResult } from '../../modules/reskin/core/contracts.ts';
import { partKindsOf } from '../../modules/reskin/core/partKinds.ts';
import { buildSlotLabels } from '../../modules/reskin/core/slotLabels.ts';
import { deleteTemplate, templateErrorText, templateLabel } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate, TemplatePartKind } from '../../modules/template-index/staticTemplateContracts';
import { TemplateParts, TemplateStage, usePartPictures } from './TemplateParts';

/** A window over the page. Escape and the cross both ask `onClose`, which may keep it open. */
export function TemplateWindow({ title, label, children, onClose }: { title: ReactNode; label: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const element = dialog.current; if (element && !element.open) element.showModal(); return () => element?.close(); }, []);
  return <dialog ref={dialog} className="rs-window" aria-label={label}
    // Escape arrives here wherever the focus is; a file box that was closed without a choice sends the same event from inside.
    onCancel={(event) => { if (event.target !== dialog.current) return; event.preventDefault(); onClose(); }}
    // The browser may shut it without asking (a second Escape in a row does that): whether it stays is for `onClose` to say.
    onClose={(event) => { if (event.target === dialog.current && dialog.current?.isConnected && !dialog.current.open) { dialog.current.showModal(); onClose(); } }}
    // A picture pasted or files dropped here are not meant for the page below.
    onPaste={(event) => event.nativeEvent.stopPropagation()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}>
    <header className="rs-window-head"><h2>{title}</h2><button type="button" className="rs-icon" aria-label="关闭" onClick={onClose}><X size={18} /></button></header>
    {children}
  </dialog>;
}

export function weaponText(weapon: WeaponTargetResult): string {
  if (weapon.ok) return '武器会照角色图换形，每次换皮多 1 次请求。';
  if (weapon.reason === 'no-weapon') return '没有标出武器，换皮时不单独画武器。';
  if (weapon.reason === 'multi-part') return '武器由几块拼成，只换颜色和花纹，不换形状。';
  return '武器会跟着动作变形，只换颜色和花纹，不换形状。';
}
export function partsText(kinds: Record<string, TemplatePartKind>): string {
  const count = (...wanted: TemplatePartKind[]) => Object.values(kinds).filter((kind) => wanted.includes(kind)).length, kept = [count('mount') && `坐骑 ${count('mount')} 个`, count('effect') && `特效 ${count('effect')} 个`].filter(Boolean);
  return `会重画 ${count('body', 'head', 'limb', 'ornament', 'weapon')} 个部件${kept.length ? `；${kept.join('、')}保持原样` : ''}。`;
}

type Props = { template: StaticTemplate; busy: boolean; onUse: () => void; onEdit: () => void; onDeleted: () => void; onClose: () => void };

/** 预览: the template moving, and what a reskin does with its parts. */
export function TemplateDialog({ template, busy, onUse, onEdit, onDeleted, onClose }: Props) {
  const { name, code } = templateLabel(template), kinds = useMemo(() => partKindsOf(template), [template]), { pictures, failed } = usePartPictures(template);
  const defaultLabels = useMemo(() => buildSlotLabels(template, classifyParts(template)), [template]);
  const [animation, setAnimation] = useState(() => idleAnimationOf(template));
  const [asking, setAsking] = useState(false), [deleting, setDeleting] = useState(false), [problem, setProblem] = useState('');
  const weapon = presetOf(template)?.weapon;

  async function remove() {
    setDeleting(true); setProblem('');
    try { await deleteTemplate(template); onDeleted(); }
    catch (reason) { setProblem(templateErrorText(reason)); setDeleting(false); setAsking(false); }
  }

  return <TemplateWindow label={`预览 ${name}`} title={<>{name}{code && <small>{code}</small>}</>} onClose={onClose}>
    <div className="rs-window-body" data-reskin-template-dialog={template.templateId}>
      <TemplateStage template={template} animation={animation} onAnimation={setAnimation} />
      <div className="rs-window-side">
        <p>{partsText(kinds)}{weapon && weaponText(weapon)}</p>
        {failed && <p className="rs-notice">部件图没有读出来，换皮时多半也读不出来。关掉窗口再打开一次试试。</p>}
        <TemplateParts kinds={kinds} pictures={pictures} defaultLabels={defaultLabels} />
      </div>
    </div>
    <footer className="rs-window-foot">
      {problem && <p className="rs-window-problem" role="alert">{problem}</p>}
      {asking ? <>
        <p role="alert">删除「{name}」？全组都会看不到它。用它做过的换皮照常能打开和下载，以后可以在「已删除」里恢复。</p>
        <button type="button" className="rs-quiet" disabled={deleting} onClick={() => setAsking(false)}>不删</button>
        <button type="button" className="rs-quiet rs-danger" data-reskin-confirm-delete disabled={deleting} onClick={() => void remove()}><Trash2 size={15} />{deleting ? '正在删除…' : '删除'}</button>
      </> : <>
        {template.custom && <><button type="button" className="rs-quiet rs-danger" disabled={busy} onClick={() => setAsking(true)}><Trash2 size={15} />删除</button>
          <button type="button" className="rs-quiet" disabled={busy} onClick={onEdit}><PencilLine size={15} />修改</button></>}
        <div className="rs-spacer" />
        <button type="button" className="rs-send" disabled={busy} onClick={onUse}>用这个模板</button>
      </>}
    </footer>
  </TemplateWindow>;
}
