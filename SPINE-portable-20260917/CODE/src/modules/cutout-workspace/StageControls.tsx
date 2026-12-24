import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { getDefaultStages, getStageParameterSpecs } from '../cutout-processing'
import type { CutoutStage, StagePresetId } from '../cutout-processing/types'
import { ParameterControls } from './ParameterControls'
const definitions: ReadonlyArray<{ label: string; stage: CutoutStage }> = [
  { label: '边缘颜色转透明', stage: { id: 'edge-color-to-alpha', enabled: true, color: [255, 255, 255], boundaryRadius: 1, strength: 100 } },
  { label: '色幕边缘抑色', stage: { id: 'chroma-edge-despill', enabled: true, color: [0, 255, 0], boundaryRadius: 2, luminanceLimit: 90, strength: 100 } },
  { label: '颜色锐化（保留透明度）', stage: { id: 'edge-sharpen', enabled: true, factor: 3 } },
  { label: '透明度增强', stage: { id: 'alpha-overlay', enabled: true, passes: 4 } },
  { label: '低透明度清理', stage: { id: 'low-alpha-cleanup', enabled: true, threshold: 51 } },
  { label: '散点清理', stage: { id: 'island-cleanup', enabled: true, minimumArea: 10, alphaThreshold: 0, connectivity: 8 } },
  { label: '分层边缘收缩', stage: { id: 'layered-edge-erosion', enabled: true, iterations: 1, boundaryThreshold: 240, decrement: 32, dimRgb: true } },
  { label: '内描边', stage: { id: 'inner-stroke', enabled: true, width: 1, color: [0, 0, 0], transparentThreshold: 5 } },
  { label: '残色转黑', stage: { id: 'residual-to-black', enabled: true, colorDistance: 60, dominantDistance: 20, boundaryRadius: 1, alphaMin: 1 } },
  { label: '边缘残色去饱和', stage: { id: 'residual-desaturate', enabled: true, colorDistance: 60, dominantDistance: 20, boundaryRadius: 1, alphaMin: 1 } },
  { label: '半透明转黑', stage: { id: 'semi-transparent-to-black', enabled: true, alphaMin: 1, alphaMax: 254 } },
  { label: '半透明实化', stage: { id: 'semi-transparent-solidify', enabled: true, alphaMin: 1, alphaMax: 254 } },
  { label: '线条透明度截断', stage: { id: 'line-alpha-cutoff', enabled: true, threshold: 8 } },
  { label: '线条锐化', stage: { id: 'line-sharpen', enabled: true, amount: 80 } },
  { label: '颜色量化', stage: { id: 'color-quantize', enabled: true, colors: 128 } },
]
const stagePresets: StagePresetId[] = ['透明度增强与散点清理', '逐层收缩', '内描边', '背景残色转黑', '背景残色去色', '半透明转黑', '半透明实化', '线条清理']
export function StageControls({ stages, pixelCount, onChange }: { stages: CutoutStage[]; pixelCount: number; onChange: (stages: CutoutStage[]) => void }) {
  return <div className="cutout-stages"><label className="cutout-field"><span>添加处理组合</span><select aria-label="添加处理组合" value="" onChange={e => { const preset = stagePresets.find(p => p === e.target.value); if (preset) onChange([...stages, ...getDefaultStages(preset)]) }}><option value="">选择处理组合…</option>{stagePresets.map(p => <option key={p} value={p}>{p}</option>)}</select></label><label className="cutout-field"><span>添加边缘处理</span><select aria-label="添加边缘处理" value="" onChange={e => { const found = definitions.find(v => v.stage.id === e.target.value); if (found) onChange([...stages, structuredClone(found.stage)]) }}><option value="">选择处理功能…</option>{definitions.map(v => <option key={v.stage.id} value={v.stage.id}>{v.label}</option>)}</select></label>
    {stages.map((stage, index) => <details key={`${index}-${stage.id}`} className="cutout-stage" open><summary><input aria-label={`启用${definitions.find(d => d.stage.id === stage.id)?.label ?? '边缘处理'}`} type="checkbox" checked={stage.enabled} onClick={e => e.stopPropagation()} onChange={e => onChange(stages.map((s, i) => i === index ? { ...s, enabled: e.target.checked } : s))} /><span>{definitions.find(d => d.stage.id === stage.id)?.label ?? '边缘处理'}</span></summary><div className="cutout-stage-body">{stage.id === 'island-cleanup' && <label className="cutout-checkbox"><input type="checkbox" checked={stage.minimumArea === 'reference-by-image-size'} onChange={e => onChange(stages.map((s, i) => i === index ? { ...s, minimumArea: e.target.checked ? 'reference-by-image-size' : (pixelCount > 2_000_000 ? 20 : pixelCount > 800_000 ? 16 : 12) } as CutoutStage : s))} />按图像尺寸设置面积</label>}<ParameterControls specs={getStageParameterSpecs(stage.id)} values={(stage.id === 'island-cleanup' && stage.minimumArea === 'reference-by-image-size' ? { ...stage, minimumArea: pixelCount > 2_000_000 ? 20 : pixelCount > 800_000 ? 16 : 12 } : stage) as unknown as Record<string, unknown>} onChange={(key, value) => onChange(stages.map((s, i) => i === index ? { ...s, [key]: value } as CutoutStage : s))} /><div className="cutout-stage-actions"><button aria-label="前移处理" disabled={index === 0} onClick={() => { const next = [...stages]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; onChange(next) }}><ArrowUp size={13} />前移</button><button aria-label="后移处理" disabled={index === stages.length - 1} onClick={() => { const next = [...stages]; [next[index + 1], next[index]] = [next[index], next[index + 1]]; onChange(next) }}><ArrowDown size={13} />后移</button><button aria-label="移除处理" onClick={() => onChange(stages.filter((_, i) => i !== index))}><X size={13} /></button></div></div></details>)}
  </div>
}
