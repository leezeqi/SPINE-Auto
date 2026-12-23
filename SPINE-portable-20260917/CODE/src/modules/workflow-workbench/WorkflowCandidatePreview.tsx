import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { exportPixelCandidate, type PixelCandidate, type PixelSource } from '../workflow-pixels';
import { Modal, errorText } from './ui';
import { WorkflowSplitPreview } from './WorkflowSplitPreview';
import './workflow-candidate-preview.css';

export const candidateName = (index: number) => `组件 ${String(index + 1).padStart(3, '0')}`;

export function CandidatePreview({ candidate, source, large = false }: { candidate: PixelCandidate; source: PixelSource; large?: boolean }) {
  const [result, setResult] = useState<{ candidate: PixelCandidate; source: PixelSource; url?: string; error?: string } | null>(null);
  useEffect(() => {
    let active = true, owned = '';
    void exportPixelCandidate(source, candidate).then(output => {
      if (!active) return;
      owned = URL.createObjectURL(output.png);
      setResult({ candidate, source, url: owned });
    }).catch(error => { if (active) setResult({ candidate, source, error: errorText(error) }); });
    return () => { active = false; if (owned) URL.revokeObjectURL(owned); };
  }, [candidate, source]);
  const current = result?.candidate === candidate && result.source === source ? result : null;
  return <div className={large ? 'wf-component-preview-image' : 'wf-candidate-thumb'} aria-busy={!current}>
    {current?.url ? <img src={current.url} alt="候选组件实际像素" /> : current?.error ? <span role="alert">{large ? `组件预览失败：${current.error}` : '预览失败'}</span> : <span role="status">读取中…</span>}
  </div>;
}

export function WorkflowCandidatePreview({ source, candidates, initialId, onClose }: { source: PixelSource; candidates: PixelCandidate[]; initialId: string | null; onClose: () => void }) {
  const [mode, setMode] = useState<'single' | 'all'>(initialId ? 'single' : 'all');
  const [currentId, setCurrentId] = useState(initialId || candidates[0]?.id);
  const index = Math.max(0, candidates.findIndex(candidate => candidate.id === currentId));
  const candidate = candidates[index];
  if (!candidate) return null;
  const select = (id: string) => { setCurrentId(id); setMode('single'); };
  return <Modal title="组件预览" wide onClose={onClose}>
    <div className="wf-component-preview" data-split-preview-mode={mode}>
      <div className="wf-component-preview-toolbar">
        <div className="wf-tabs" role="group" aria-label="组件预览方式">
          <button aria-pressed={mode === 'single'} onClick={() => setMode('single')}>单个组件</button>
          <button aria-pressed={mode === 'all'} onClick={() => setMode('all')}>全部组件排列</button>
        </div>
        <span>共 {candidates.length} 个组件</span>
      </div>
      <div className="wf-component-preview-navigation">
        <button aria-label="上一个组件" disabled={index === 0} onClick={() => select(candidates[index - 1]!.id)}><ChevronLeft size={16} />上一个</button>
        <label>预览组件<select aria-label="预览组件" value={candidate.id} onChange={event => select(event.target.value)}>{candidates.map((item, i) => <option key={item.id} value={item.id}>{candidateName(i)} · {item.rect.width} × {item.rect.height}</option>)}</select></label>
        <button aria-label="下一个组件" disabled={index === candidates.length - 1} onClick={() => select(candidates[index + 1]!.id)}>下一个<ChevronRight size={16} /></button>
      </div>
      {mode === 'single' ? <CandidatePreview candidate={candidate} source={source} large /> : <div className="wf-component-preview-arrangement">
        <WorkflowSplitPreview source={source} candidates={candidates} />
        <svg viewBox={`0 0 ${source.sourceKey.width} ${source.sourceKey.height}`} preserveAspectRatio="xMidYMid meet" aria-label="全部组件原图排列">
          {candidates.map((item, i) => <g key={item.id} role="button" tabIndex={0} aria-label={`查看${candidateName(i)}`} onClick={() => select(item.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(item.id); } }}>
            <rect x={item.rect.x} y={item.rect.y} width={item.rect.width} height={item.rect.height} />
            <text x={item.rect.x + 2} y={item.rect.y + 2} dominantBaseline="hanging" fontSize={Math.max(source.sourceKey.width, source.sourceKey.height) / 65}>{i + 1}</text>
          </g>)}
        </svg>
      </div>}
      <p className="wf-component-preview-caption">{mode === 'single' ? `${candidateName(index)} · ${candidate.rect.width} × ${candidate.rect.height} 像素 · 原图位置 (${candidate.rect.x}, ${candidate.rect.y})` : `按原图位置与比例展示全部 ${candidates.length} 个组件（包含未勾选项），点击轮廓可单独预览。`}</p>
    </div>
  </Modal>;
}
