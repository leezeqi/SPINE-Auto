import { Clock3, ImagePlus, LoaderCircle } from 'lucide-react';
import type { GenerationQueueItem } from './generationRunner';
import { Modal } from './ui';

const outputNames = { character: '角色', 'character-slice': '拆分图', weapon: '独立武器', 'export-components': 'EXPORT', 'reskin-sheet': '一键换皮', 'reskin-sheet-free': '换皮自由造型', 'reskin-weapon': '换皮武器', 'reskin-design': '换皮设定图', 'reskin-pose': '换皮同姿势图', 'reskin-pose-master': '换皮2K同姿势母版', 'reskin-appendages': '换皮连续柔体武器版', 'reskin-paperdoll': '换皮解剖展开躯干版', 'reskin-exploded': '换皮自由拆件图' };

const names: Record<GenerationQueueItem['status'], string> = { queued: '等待发送', sending: '正在发送请求', generating: '模型生成中', saved: '已保存', 'save-failed': '收图／保存失败', failed: '生成失败', unknown: '状态待确认', cancelled: '已取消' };
export function generationStage(item: GenerationQueueItem) {
  if (['sending', 'generating'].includes(item.status)) {
    if (item.phase === 'receiving') return '正在接收结果';
    if (item.phase === 'saving') return '正在保存图片';
    if (item.phase === 'confirming') return '正在确认收图';
  }
  if (item.status === 'generating' && item.remoteStatus === 'receiving') return '正在接收结果';
  if (item.status === 'sending' && item.remoteStatus === 'queued') return '等待服务处理';
  return names[item.status];
}

export function WorkflowGenerationStatus({ queue, preparing, active, resultsCount, recordCount, onOpenRecords }: { queue: GenerationQueueItem[]; preparing: boolean; active: boolean; resultsCount: number; recordCount: number; onOpenRecords: () => void }) {
  const saved = queue.reduce((sum, item) => sum + (item.savedOutputIndices?.length || 0), 0);
  const running = queue.find(item => ['sending', 'generating'].includes(item.status));
  const issues = queue.filter(item => ['unknown', 'save-failed', 'failed'].includes(item.status));
  const waiting = queue.filter(item => item.status === 'queued').length;
  const stage = preparing ? '正在准备参考图' : running ? generationStage(running) : active ? '正在同步结果' : issues.length ? `${generationStage(issues[0])} · ${issues.length} 项需要处理` : waiting ? `${waiting} 项等待发送` : queue.length ? queue.every(item => item.status === 'saved') ? '全部请求已保存' : '任务已结束' : '尚未开始生成';
  const summary = `${stage}${running ? ` · 请求 ${queue.indexOf(running) + 1} / ${queue.length}` : ''}${waiting > 0 && running ? ` · 等待 ${waiting} 项` : ''}${running && issues.length ? ` · ${issues.length} 项需处理` : ''} · ${queue.length ? `已保存 ${saved} 张` : `已有 ${resultsCount} 张`}`;
  return <div className="wf-generation-status" data-generation-status>
    <h3>生成进度</h3>
    <p role="status" aria-live="polite" aria-atomic="true" title={summary}><span className={preparing || active ? 'wf-status-indicator is-active' : 'wf-status-indicator'} aria-hidden="true" /><span>{summary}</span></p>
    <button type="button" aria-haspopup="dialog" onClick={onOpenRecords}>查看记录 · {recordCount}</button>
  </div>;
}

export function WorkflowGenerationPlaceholders({ queue, preparing, preparingCount, label }: { queue: GenerationQueueItem[]; preparing: boolean; preparingCount: number; label: string }) {
  // Every frozen workflow request asks for one image. Once saved, that image is
  // already usable even if the receipt acknowledgement is still in progress.
  const pending = queue.filter(item => ['queued', 'sending', 'generating'].includes(item.status) && !item.savedOutputIndices?.length);
  const slots = preparing ? [{ id: 'preparing', stage: '正在准备参考图', animated: true }] : pending.slice(0, 4).map(item => ({ id: item.request.operationId, stage: generationStage(item), animated: item.status !== 'queued' }));
  if (!slots.length) return null;
  return <div className="wf-generation-placeholders" data-generation-placeholders aria-label={`${label}生成占位`}>
    {slots.map((slot, index) => <article className={`wf-generation-placeholder ${slot.animated ? 'is-active' : ''}`} key={slot.id} data-pending-operation={slot.id}>
      <div className="wf-placeholder-art" aria-hidden="true"><ImagePlus size={32} /><span className="wf-placeholder-line" /></div>
      <div className="wf-placeholder-copy">{slot.animated ? <LoaderCircle className="wf-spin" size={18} aria-hidden="true" /> : <Clock3 size={18} aria-hidden="true" />}<strong>{slot.stage}</strong></div>
      <small>{preparing ? `本次 ${preparingCount} 张` : `${label} · 待出图 ${index + 1}`}{slot.animated ? ' · 完成后自动显示' : ' · 尚未发送'}</small>
    </article>)}
    {pending.length > 4 && !preparing && <p className="wf-placeholder-more">另有 {pending.length - 4} 张等待处理，全部任务可在记录中查看。</p>}
  </div>;
}

export function WorkflowGenerationRecords({ queue, busy, readOnly, error, onClose, onRecover, onContinue, onCancel }: { queue: GenerationQueueItem[]; busy: boolean; readOnly: boolean; error: string; onClose: () => void; onRecover: () => void; onContinue: () => void; onCancel: () => void }) {
  const ongoing = queue.some(item => ['sending', 'generating'].includes(item.status));
  const waiting = queue.filter(item => item.status === 'queued').length;
  const saved = queue.reduce((sum, item) => sum + (item.savedOutputIndices?.length || 0), 0);
  return <Modal title="生成与结果记录" onClose={onClose}>
    <section className="wf-generation-records" data-generation-records>
      <p>本工作流全部步骤 · {queue.length} 次请求 · 已保存 {saved} 张</p>
      <p>按实际任务阶段更新，模型未提供完成百分比。</p>
      {queue.length ? <ol className="wf-generation-record-list" aria-label="全部生成记录" tabIndex={0}>{queue.map((item, index) => <li key={item.request.operationId} data-generation-record={item.request.operationId}>
        <div><strong>{index + 1}. {outputNames[item.request.outputKind]}</strong><span>{generationStage(item)}</span></div>
        {!!item.savedOutputIndices?.length && <small>已保存 {item.savedOutputIndices.length} 张</small>}
        {item.error && <small className="wf-error">{item.error}</small>}
        {item.status === 'unknown' && <small>先同步状态确认结果，避免重复生成。</small>}
      </li>)}</ol> : <p className="wf-dock-empty">尚无生成记录，开始生成后会在这里显示。</p>}
      {queue.length > 0 && <div className="wf-actions">
        <button disabled={busy || ongoing} onClick={onRecover}>只重试收图／保存</button>
        {waiting > 0 && <button disabled={busy || ongoing || readOnly} onClick={onContinue}>继续未发送 · {waiting} 次请求（费用未知）</button>}
        {(ongoing || waiting > 0) && <button onClick={onCancel}>取消未完成</button>}
      </div>}
      {(ongoing || waiting > 0) && <small>取消停止未发送项。已发送项可能继续执行和计费，晚到结果仍保存到原工作流。</small>}
      {error && <p className="wf-error" role="alert">{error}</p>}
    </section>
  </Modal>;
}
