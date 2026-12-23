import { getWorkflow, updateWorkflow } from '../role-production-workbench/workflowRepository';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
export const announceWorkflow = (projectId: string) => window.dispatchEvent(new CustomEvent('spine-workflow-updated', { detail: projectId }));
export async function patchWorkflowForms(projectId: string, patch: Record<string, unknown>): Promise<WorkflowRecord> {
  for (let n = 0; n < 4; n++) {
    const p = await getWorkflow(projectId); if (!p) throw new Error('工作流不存在。');
    try { const next = await updateWorkflow(projectId, { forms: { ...p.workflow.forms, ...patch } }, p.revision); announceWorkflow(projectId); return next; }
    catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'revision-conflict') || n === 3) throw error; }
  }
  throw new Error('工作流更新冲突，请重试。');
}
export function downloadWorkflowBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = fileName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
