import type { ConnectedForeground } from '../workflow-pixels/contracts';

export type ColorPoint = { x: number; y: number };
export type ForegroundParameters = {
  foreground: 'white' | 'alpha' | 'enclosed' | 'all' | 'marked';
  color: string;
  tolerance: number;
  minimumEnclosedArea: number;
  edgeSoftness: number;
  removePoints: ColorPoint[];
  keepPoints: ColorPoint[];
};
export type MarkTool = 'remove' | 'keep' | 'sample' | null;
export const foregroundDefaults = (): ForegroundParameters => ({
  foreground: 'enclosed', color: '#ffffff', tolerance: 24,
  minimumEnclosedArea: 1024, edgeSoftness: 8, removePoints: [], keepPoints: [],
});
export function makeForeground(parameters: ForegroundParameters): ConnectedForeground {
  if (parameters.foreground === 'alpha') return { kind: 'alpha' };
  const color: [number, number, number] = [1, 3, 5].map(start => parseInt(parameters.color.slice(start, start + 2), 16)) as [number, number, number];
  if (parameters.foreground === 'white') return { kind: 'boundary-color', color, tolerance: parameters.tolerance };
  return {
    kind: 'color-regions', color, tolerance: parameters.tolerance,
    regionMode: parameters.foreground === 'marked' ? 'boundary' : parameters.foreground,
    minimumEnclosedArea: parameters.minimumEnclosedArea, edgeSoftness: parameters.edgeSoftness,
    removePoints: parameters.removePoints, keepPoints: parameters.keepPoints,
  };
}
export function WorkflowForegroundControls({ parameters: p, disabled, tool, onTool, onChange }: {
  parameters: ForegroundParameters; disabled: boolean; tool: MarkTool;
  onTool(tool: MarkTool): void; onChange(patch: Partial<ForegroundParameters>): void;
}) {
  const enhanced = !['white', 'alpha'].includes(p.foreground);
  return <>
    <label>背景判断<select aria-label="前景提取方式" value={p.foreground} disabled={disabled} onChange={e => { onTool(null); onChange({ foreground: e.target.value as ForegroundParameters['foreground'] }); }}>
      <option value="enclosed">纯色增强 · 清理封闭空隙</option>
      <option value="marked">边缘＋点选背景区域</option>
      <option value="all">全图去除同色</option>
      <option value="white">从边缘去除所选纯色</option>
      <option value="alpha">使用原图透明度</option>
    </select></label>
    {p.foreground !== 'alpha' && <>
      <label>背景采样色<input type="color" aria-label="背景采样色" value={p.color} disabled={disabled} onChange={e => onChange({ color: e.target.value })} /></label>
      <button disabled={disabled} aria-pressed={tool === 'sample'} onClick={() => onTool(tool === 'sample' ? null : 'sample')}>从原图取背景色</button>
      <label>颜色容差<input type="number" min={0} max={255} aria-label="背景容差" value={p.tolerance} disabled={disabled} onChange={e => onChange({ tolerance: Number(e.target.value) })} /></label>
      {enhanced && <>
        {p.foreground === 'enclosed' && <label>封闭区域最小面积（像素）<input type="number" min={1} max={16000000} aria-label="封闭区域最小面积" value={p.minimumEnclosedArea} disabled={disabled} onChange={e => onChange({ minimumEnclosedArea: Number(e.target.value) })} /></label>}
        <label>边缘柔化<input type="number" min={0} max={32} aria-label="边缘柔化" value={p.edgeSoftness} disabled={disabled} onChange={e => onChange({ edgeSoftness: Number(e.target.value) })} /></label>
        <div className="wf-two"><button disabled={disabled} aria-pressed={tool === 'remove'} onClick={() => onTool(tool === 'remove' ? null : 'remove')}>点选去除</button><button disabled={disabled} aria-pressed={tool === 'keep'} onClick={() => onTool(tool === 'keep' ? null : 'keep')}>点选保留</button></div>
        <p className="wf-help">去除 {p.removePoints.length} 处 · 保留 {p.keepPoints.length} 处。标记只影响与背景色相近的连通区域，保留优先。</p>
        {!!(p.removePoints.length + p.keepPoints.length) && <button disabled={disabled} onClick={() => onChange({ removePoints: [], keepPoints: [] })}>清除所有标记</button>}
        <p className="wf-help">{p.foreground === 'enclosed' ? '清理较大的封闭同色空隙；小高光默认保留。若白色饰面被误去，请点选保留。' : p.foreground === 'all' ? '同时去除内外同色区域，白色高光也可能受影响；可点选保留。' : '保留封闭区域，仅去除边缘背景与明确点选的同色空隙。'} 改参数和标记后点击重新预览。</p>
      </>}
    </>}
  </>;
}
