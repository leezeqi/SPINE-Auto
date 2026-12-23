import type { FrozenWorkflowGeneration } from '../workflow-generation';

type Background = FrozenWorkflowGeneration['parameters']['background'];
type Props = {
  size: string;
  supportedSizes: string[];
  background: Background;
  backgroundColor: string;
  supportsAlpha: boolean;
  alphaPreview?: boolean;
  whiteOnly: boolean;
  onSize: (size: string) => void;
  onBackground: (background: Background, color: string) => void;
};

const COLORS = [
  { name: '白', value: '#ffffff' },
  { name: '绿', value: '#00ff00' },
  { name: '蓝', value: '#0000ff' },
  { name: '红', value: '#ff0000' },
];
function ratioOf(size: string) {
  if (size === 'auto') return '自动';
  const match = /^(\d+)x(\d+)$/u.exec(size);
  if (!match) return '不支持的尺寸';
  const width = Number(match[1]), height = Number(match[2]);
  if (!width || !height) return '不支持的尺寸';
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const unit = gcd(width, height);
  return `${width / unit}:${height / unit}`;
}

export function WorkflowImageOptions({ size, supportedSizes, background, backgroundColor, supportsAlpha, alphaPreview, whiteOnly, onSize, onBackground }: Props) {
  const solid = whiteOnly || background !== 'transparent';
  const selectedColor = whiteOnly || background === 'white' ? '#ffffff' : backgroundColor.toLowerCase();
  const legacyColor = solid && !COLORS.some(color => color.value === selectedColor);
  const sizes = [...new Set(['auto', ...supportedSizes, size])];
  const automatic = size === 'auto';
  const dimensions = /^(\d+)x(\d+)$/u.exec(size);
  return <>
    <section className="wf-background-options" aria-label="背景设置">
      <h3>背景</h3>
      <div className="wf-segment">
        <button aria-pressed={solid} onClick={() => onBackground(selectedColor === '#ffffff' ? 'white' : 'solid', selectedColor)}>纯色</button>
        <button aria-pressed={!solid} disabled={whiteOnly || !supportsAlpha} title={whiteOnly ? '拆分图固定白底' : !supportsAlpha ? '所选模型的透明输出能力未确认' : alphaPreview ? 'GPT Image 2 透明背景为预览功能' : '生成透明背景 PNG'} onClick={() => onBackground('transparent', backgroundColor)}>透明</button>
      </div>
      {solid && <div className="wf-background-colors" role="group" aria-label="背景颜色">
        {COLORS.map(color => <button key={color.value} aria-label={`背景${color.name}色`} aria-pressed={selectedColor === color.value} disabled={whiteOnly && color.value !== '#ffffff'} onClick={() => onBackground(color.value === '#ffffff' ? 'white' : 'solid', color.value)}>
          <span className="wf-color-swatch" aria-hidden="true" style={{ backgroundColor: color.value }} /><span>{color.name}</span>{selectedColor === color.value && <span className="wf-color-check" aria-hidden="true">✓</span>}
        </button>)}
      </div>}
      {whiteOnly ? <small>拆分图固定白底。</small> : legacyColor ? <small role="status">保留已保存的旧背景色；点击上方颜色可替换。</small> : !supportsAlpha ? <small>所选模型的透明输出能力未确认。</small> : null}
      {!whiteOnly && supportsAlpha && alphaPreview && <small>GPT Image 2 透明背景为预览功能。</small>}
    </section>
    <div className="wf-two">
      <label>比例<select aria-label="生成比例" value={size} onChange={event => onSize(event.target.value)}>{sizes.map(value => <option key={value} value={value} disabled={!supportedSizes.includes(value)}>{ratioOf(value)}</option>)}</select></label>
      <label>尺寸<select aria-label="生成尺寸" value={size} onChange={event => onSize(event.target.value)}>{sizes.map(value => <option key={value} value={value} disabled={!supportedSizes.includes(value)}>{value === 'auto' ? '自动（模型决定）' : value.replace('x', ' × ')}</option>)}</select></label>
    </div>
    <div className="wf-two">
      <label>宽度<input aria-label="生成宽度" disabled value={automatic ? '模型决定' : dimensions?.[1] || '—'} /></label>
      <label>高度<input aria-label="生成高度" disabled value={automatic ? '模型决定' : dimensions?.[2] || '—'} /></label>
    </div>
    <small>{!supportedSizes.length ? '选择模型后显示可用尺寸。' : !supportedSizes.includes('auto') ? '所选模型未提供自动尺寸，请选择支持的固定尺寸。' : automatic ? '尺寸与比例由模型决定，生成后显示实际宽高。' : '可选自动或固定尺寸；固定尺寸与比例同步。'}</small>
  </>;
}
