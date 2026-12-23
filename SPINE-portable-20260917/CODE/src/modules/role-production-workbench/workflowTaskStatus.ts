import type { ProjectRecord } from './projectDb.ts';

export type WorkflowTaskStatus = 'idle' | 'queued' | 'running' | 'partial' | 'save-failed' | 'failed' | 'unknown' | 'cancelled' | 'complete';
export const workflowTaskStatusNames: Record<WorkflowTaskStatus, string> = {
  idle: '尚无生成任务', queued: '等待发送', running: '生成或收图中', partial: '部分成功',
  'save-failed': '保存失败', failed: '生成失败', unknown: '结果待确认', cancelled: '已取消', complete: '任务已保存',
};

/** Read persisted task facts only; a step number or a recovery mutex is not task progress. */
export function getWorkflowTaskStatus(project: Pick<ProjectRecord, 'workflow'>): WorkflowTaskStatus {
  const raw = project.workflow?.forms?.generationQueue;
  const queue = Array.isArray(raw) ? raw.filter((item): item is { status: string; savedOutputIndices?: unknown[] } => !!item && typeof item === 'object' && typeof item.status === 'string') : [];
  if (!queue.length) return 'idle';
  if (queue.some(item => item.status === 'save-failed')) return 'save-failed';
  if (queue.some(item => item.status === 'unknown')) return 'unknown';
  if (queue.some(item => item.status === 'sending' || item.status === 'generating')) return 'running';
  const saved = queue.some(item => item.status === 'saved' || (item.savedOutputIndices?.length ?? 0) > 0);
  if (saved && queue.some(item => item.status !== 'saved')) return 'partial';
  if (queue.some(item => item.status === 'queued')) return 'queued';
  if (queue.some(item => item.status === 'failed')) return 'failed';
  if (queue.every(item => item.status === 'saved')) return 'complete';
  return 'cancelled';
}
