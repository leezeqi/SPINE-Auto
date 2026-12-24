import { useEffect, useMemo, useRef, useState } from 'react';
import { TemplateSpinePlayer } from '../../modules/role-production-workbench/TemplateSpinePlayer';
import type { RgbaImage } from '../../modules/reskin/core/contracts.ts';
import { PART_KINDS } from '../../modules/reskin/core/partKinds.ts';
import { chineseSlotLabelOf, sanitizeSlotLabel, SLOT_LABEL_PRESETS, type PartAuditIssue } from '../../modules/reskin/core/slotLabels.ts';
import { partPictures } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate, TemplatePartKind } from '../../modules/template-index/staticTemplateContracts';

export const KIND_TEXT: Record<TemplatePartKind, { name: string; hint: string }> = {
  body: { name: '身体', hint: '衣服、躯干、胳膊、腿、头发。会重画，可以跟着同姿势图变宽' },
  head: { name: '头', hint: '脸和头发画在一起的那块。会重画，轮廓按新角色的样子来' },
  limb: { name: '手脚', hint: '手、脚、胡子。会重画，不变宽' },
  ornament: { name: '挂饰', hint: '耳坠、垂在脸旁的发带和发饰。会重画，不变宽' },
  weapon: { name: '武器', hint: '手里拿的东西。会重画，只有一块时还能换形' },
  mount: { name: '坐骑', hint: '马和马具。保持原样' },
  effect: { name: '特效', hint: '光、火、影子、召唤物。保持原样' },
};

/** The pictures of a template's parts, read once. */
export function usePartPictures(template: StaticTemplate | null): { pictures: Map<string, RgbaImage> | null; failed: boolean } {
  const [state, setState] = useState<{ pictures: Map<string, RgbaImage> | null; failed: boolean }>({ pictures: null, failed: false });
  const key = template ? `${template.templateId}:${template.version}` : '';
  useEffect(() => {
    if (!template) return;
    const controller = new AbortController();
    setState({ pictures: null, failed: false });
    partPictures(template, controller.signal).then((pictures) => { if (!controller.signal.aborted) setState({ pictures, failed: false }); }, () => { if (!controller.signal.aborted) setState({ pictures: null, failed: true }); });
    return () => controller.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function PartPicture({ image }: { image: RgbaImage | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!image || !canvas.current) return;
    canvas.current.width = image.width; canvas.current.height = image.height;
    canvas.current.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
  }, [image]);
  return <span className="rs-part-image">{image && <canvas ref={canvas} />}</span>;
}

/** The parts under their kinds. With `onToggle` they can be picked, to be given another kind. */
export function TemplateParts({
  kinds, pictures, selected, onToggle, labels, defaultLabels, issues, onlyIssues, onLabelChange, onApplyIssue,
}: {
  kinds: Record<string, TemplatePartKind>;
  pictures: Map<string, RgbaImage> | null;
  selected?: Set<string>;
  onToggle?: (regionName: string) => void;
  labels?: Record<string, string>;
  defaultLabels?: ReadonlyMap<string, string>;
  issues?: ReadonlyMap<string, PartAuditIssue>;
  onlyIssues?: boolean;
  onLabelChange?: (regionName: string, value: string) => void;
  onApplyIssue?: (issue: PartAuditIssue) => void;
}) {
  const groups = useMemo(() => PART_KINDS.map((kind) => {
    const allNames = Object.keys(kinds).filter((name) => kinds[name] === kind);
    const visibleNames = onlyIssues && issues
      ? allNames.filter((name) => issues.has(name) || selected?.has(name))
      : allNames;
    return { kind, total: allNames.length, names: visibleNames };
  }), [kinds, onlyIssues, issues, selected]);
  return <div className="rs-kinds">
    {onLabelChange && <datalist id="rs-label-presets">{SLOT_LABEL_PRESETS.map((preset) => <option key={preset} value={preset} />)}</datalist>}
    {groups.filter(({ names, total }) => names.length || (!onlyIssues && total && onToggle) || (!onlyIssues && onToggle)).map(({ kind, total, names }) => {
      const editable = Boolean(onLabelChange) && kind !== 'mount' && kind !== 'effect';
      const showSemantic = kind !== 'mount' && kind !== 'effect';
      return <section key={kind} data-reskin-kind={kind} aria-label={KIND_TEXT[kind].name}>
        <header><strong>{KIND_TEXT[kind].name}</strong><small>{onlyIssues && names.length !== total ? `${names.length}/${total} 个` : `${total} 个`}</small><small>{KIND_TEXT[kind].hint}</small></header>
        {names.length > 0 && <div className={editable ? 'rs-parts rs-kind-parts rs-kind-parts-editable' : 'rs-parts rs-kind-parts'}>{names.map((name) => {
          const isSelected = selected?.has(name) ?? false;
          const issue = issues?.get(name);
          const effectiveLabel = showSemantic
            ? (sanitizeSlotLabel(labels?.[name] ?? '') || defaultLabels?.get(name) || '')
            : '';
          const chineseLabel = effectiveLabel ? chineseSlotLabelOf(effectiveLabel) : '';
          const inside = <>
            <PartPicture image={pictures?.get(name)} />
            <span className="rs-part-name" title={name}>{name}</span>
            {chineseLabel && (
              <span className="rs-part-semantic" title={`${chineseLabel} (${effectiveLabel})`}>
                {editable ? chineseLabel : `${chineseLabel} · ${effectiveLabel}`}
              </span>
            )}
            {issue && <span className="rs-part-badges"><span className={issue.severity === 'warn' ? 'rs-badge rs-badge-warn' : 'rs-badge rs-badge-info'} title={issue.reason}>{issue.severity === 'warn' ? '待核对' : '待确认'}</span></span>}
          </>;
          if (editable) {
            const placeholder = defaultLabels?.get(name) ?? '';
            return <div key={name} className="rs-part rs-part-editable" data-selected={isSelected || undefined} data-audit={issue?.severity}>
              <button type="button" className="rs-part-pick" data-reskin-kind-part={name} aria-pressed={isSelected} disabled={!onToggle} onClick={() => onToggle?.(name)}>{inside}</button>
              <input
                type="text"
                className="rs-part-label-input"
                list="rs-label-presets"
                maxLength={12}
                disabled={!onToggle}
                aria-label={`${name} 部位标签`}
                placeholder={placeholder}
                title={issue ? `${issue.reason}（建议：${issue.suggestedLabel}）` : '留空则自动推断；仅支持英文、数字和 / ( ) -'}
                value={labels?.[name] ?? ''}
                onChange={(event) => onLabelChange?.(name, event.target.value)}
                onBlur={(event) => {
                  const raw = event.target.value, clean = sanitizeSlotLabel(raw);
                  if (raw.trim() && clean && clean !== raw) onLabelChange?.(name, clean);
                }}
              />
              {issue && onApplyIssue && <button type="button" className="rs-part-suggest" disabled={!onToggle} title={issue.reason} onClick={() => onApplyIssue(issue)}>改用 {issue.suggestedLabel}{issue.suggestedKind ? ` · ${KIND_TEXT[issue.suggestedKind].name}` : ''}</button>}
            </div>;
          }
          return onToggle
            ? <button key={name} type="button" className="rs-part" data-reskin-kind-part={name} aria-pressed={isSelected} onClick={() => onToggle(name)}>{inside}</button>
            : <div key={name} className="rs-part">{inside}</div>;
        })}</div>}
      </section>;
    })}
  </div>;
}

/** Plays one animation over and over, as soon as it is there. */
export function TemplateStage({ template, animation, onAnimation }: { template: StaticTemplate; animation: string; onAnimation: (name: string) => void }) {
  const [wanted, setWanted] = useState(true), [playing, setPlaying] = useState(true);
  // The player stops when it changes the animation; it is started again once it has.
  useEffect(() => {
    setPlaying(false);
    if (!wanted) return;
    const restart = window.setTimeout(() => setPlaying(true), 80);
    return () => window.clearTimeout(restart);
  }, [animation, wanted]);
  const runtime = template.runtimeSets[0];
  return <div className="rs-stage">
    <div className="rs-players"><TemplateSpinePlayer compact template={template} runtime={runtime} title={template.templateKey} syncAnimation={animation} syncPlaying={playing} /></div>
    <div className="rs-stage-bar">
      <label>动作<select aria-label="预览动作" value={animation} onChange={(event) => onAnimation(event.target.value)}>{runtime.animations.map(({ name }) => <option key={name} value={name}>{name}</option>)}</select></label>
      <button type="button" className="rs-quiet" onClick={() => setWanted((value) => !value)}>{wanted ? '暂停' : '播放'}</button>
    </div>
  </div>;
}
