import { isReskinOutputKind } from '../workflow-generation/reskinReferenceShapes';
import { getWorkflow, patchWorkflowReceiptState, saveGeneratedWorkflowImage } from '../role-production-workbench/workflowRepository';
import { prepareImageInput } from '../image-processing/browserImageInput';
import { startWorkflowGeneration, getWorkflowGeneration, listWorkflowGenerations, receiveWorkflowGeneration, cancelWorkflowGeneration, type FrozenWorkflowGeneration, type WorkflowGenerationReceipt } from '../workflow-generation';
import { announceWorkflow, patchWorkflowForms } from './workflowActions';
import { WORKFLOW_POLL_MS } from '../workflow-generation/readScheduler';

export type GenerationQueuePhase = 'receiving' | 'saving' | 'confirming';
export type GenerationQueueItem = { request: FrozenWorkflowGeneration; status: 'queued' | 'sending' | 'generating' | 'saved' | 'save-failed' | 'failed' | 'unknown' | 'cancelled'; phase?: GenerationQueuePhase; error?: string; savedOutputIndices?: number[]; remoteStatus?: WorkflowGenerationReceipt['status']; providerIssued?: boolean };
type QueueControl = { cancelled: boolean; queue: GenerationQueueItem[] | null; kind: 'generation' | 'recovery' | 'cancellation' };
const active = new Map<string, QueueControl>();
const pause = () => new Promise(resolve => setTimeout(resolve, WORKFLOW_POLL_MS));
const message = (error: unknown) => error instanceof Error ? error.message : '结果同步失败。';
const knownRejection = (error: unknown) => Boolean(error && typeof error === 'object' && 'outcomeKnown' in error && error.outcomeKnown === true);
export function isGenerationQueueActive(projectId: string) { return active.has(projectId); }
export function isGenerationQueueRecovering(projectId: string) { return active.get(projectId)?.kind === 'recovery'; }
function claim(projectId: string, kind: QueueControl['kind'] = 'generation') {
  if (active.has(projectId)) throw new Error('本工作流正在生成或同步结果，请稍后重试。');
  const control: QueueControl = { cancelled: false, queue: null, kind }; active.set(projectId, control); announceWorkflow(projectId); return control;
}
async function storeQueue(projectId: string, queue: GenerationQueueItem[]) { await patchWorkflowReceiptState(projectId, { generationQueue: queue }); announceWorkflow(projectId); }
export async function saveReceivedWorkflowOutput(input: Parameters<typeof receiveWorkflowGeneration>[1] extends (v: infer V) => unknown ? V : never) {
  const request = input.request, core = request.references.find(r => r.roles.includes('generated-character')), frame = request.references.find(r => r.roles.includes('template-pose'));
  if (isReskinOutputKind(request.outputKind)) throw new Error('WORKFLOW_RESKIN_NOT_A_WORKFLOW_RESULT');
  const prepared = await prepareImageInput(input.blob, `${request.outputKind}_${input.generationId.slice(-8)}_${input.outputIndex + 1}.png`);
  await saveGeneratedWorkflowImage(request.projectId, input.generationId, input.outputIndex, prepared, { outputKind: request.outputKind, coreImageId: core?.imageId ?? null, sourceFrameId: frame?.imageId ?? null, parentImageId: request.parentImageId, templateId: frame?.templateId ?? request.references.find(r => r.templateId)?.templateId ?? null, requestSnapshot: JSON.parse(JSON.stringify(request)) });
  announceWorkflow(request.projectId);
}
function receiptStatus(receipt: WorkflowGenerationReceipt): GenerationQueueItem['status'] {
  if (receipt.status === 'queued' || receipt.status === 'generating' && !receipt.providerIssued) return 'sending';
  if (['generating', 'receiving'].includes(receipt.status)) return 'generating';
  if (receipt.status === 'complete' && receipt.outputs.length > 0) return 'saved';
  if (receipt.status === 'unknown') return 'unknown';
  if (receipt.status === 'cancelled') return 'cancelled';
  return 'failed';
}
async function consume(receipt: WorkflowGenerationReceipt, item: GenerationQueueItem, progress?: () => Promise<void>) {
  if (receipt.projectId !== item.request.projectId || receipt.generationId !== item.request.operationId) throw new Error('结果归属与冻结请求不一致。');
  item.remoteStatus = receipt.status;
  item.providerIssued = receipt.providerIssued;
  const saved = new Set([...(item.savedOutputIndices ?? []), ...receipt.outputs.filter(output => output.acknowledged).map(output => output.outputIndex)]);
  const pending = receipt.outputs.some(output => !output.acknowledged);
  item.status = pending ? receipt.providerIssued ? 'generating' : 'sending' : receiptStatus(receipt);
  item.phase = pending || receipt.status === 'receiving' ? 'receiving' : undefined;
  item.error = receipt.errorCode || undefined;
  try {
    await progress?.();
    await receiveWorkflowGeneration(receipt, async output => {
      item.phase = 'saving'; await progress?.();
      await saveReceivedWorkflowOutput(output); saved.add(output.outputIndex);
      item.savedOutputIndices = [...saved].sort((a,b) => a-b);
      item.phase = 'confirming'; await progress?.();
    });
    item.status = receiptStatus(receipt);
    item.phase = receipt.status === 'receiving' ? 'receiving' : undefined;
    item.error = receipt.errorCode || undefined;
  } catch (error) { item.status = 'save-failed'; item.phase = undefined; item.error = message(error); }
  item.savedOutputIndices = [...saved].sort((a,b) => a-b);
}
/** Only this explicit user action may send queued requests. Recovery never calls start. */
export async function runGenerationQueue(projectId: string, incoming?: FrozenWorkflowGeneration[]) {
  const control = claim(projectId);
  try {
    const project = await getWorkflow(projectId); if (!project || project.lifecycle !== 'active') throw new Error('请先恢复工作流。');
    const queue = structuredClone(project.workflow.forms.generationQueue as GenerationQueueItem[] || []);
    const selected = new Set(incoming?.map(request => request.operationId) ?? queue.filter(item => item.status === 'queued').map(item => item.request.operationId));
    for (const request of incoming ?? []) {
      if (request.projectId !== projectId) throw new Error('生成请求不属于当前工作流。');
      const previous = queue.find(item => item.request.operationId === request.operationId);
      if (previous) { if (JSON.stringify(previous.request) !== JSON.stringify(request)) throw new Error('相同请求标识的冻结输入发生变化。'); }
      else queue.push({ request: structuredClone(request), status: 'queued' });
    }
    if (incoming?.length) await patchWorkflowForms(projectId, { generationQueue: queue });
    control.queue = queue;
    if (control.cancelled) { for (const item of queue) if (item.status === 'queued') { item.status = 'cancelled'; item.phase = undefined; } await storeQueue(projectId, queue); }
    let lastStored = JSON.stringify(queue);
    const store = async () => { const next = JSON.stringify(queue); if (next !== lastStored) { await storeQueue(projectId, queue); lastStored = next; } };
    for (const item of queue) {
      if (item.status !== 'queued' || !selected.has(item.request.operationId)) continue;
      const current = await getWorkflow(projectId);
      if (control.cancelled || !current || current.lifecycle === 'trashed') { item.status = 'cancelled'; item.phase = undefined; await store(); continue; }
      item.status = 'sending'; item.phase = undefined; await store();
      if (control.cancelled) { item.status = 'cancelled'; item.phase = undefined; await store(); continue; }
      let issued = false;
      try {
        let receipt = await startWorkflowGeneration(item.request);
        issued = true;
        while (true) {
          if (control.cancelled && !receipt.cancelled && ['queued','generating','receiving'].includes(receipt.status)) receipt = await cancelWorkflowGeneration(item.request.operationId, projectId);
          await consume(receipt, item, store); await store();
          if (!['queued', 'generating', 'receiving'].includes(receipt.status)) break;
          await pause(); receipt = await getWorkflowGeneration(item.request.operationId, projectId);
        }
      } catch (error) { item.status = !issued && knownRejection(error) ? 'failed' : 'unknown'; item.phase = undefined; item.error = message(error); }
      await store();
    }
    await store();
  } finally { active.delete(projectId); announceWorkflow(projectId); }
}
export async function cancelGenerationQueue(projectId: string) {
  const existing = active.get(projectId), control = existing ?? claim(projectId, 'cancellation'); control.cancelled = true;
  try {
  const project = await getWorkflow(projectId); if (!project) return;
  const queue = control?.queue ?? structuredClone(project.workflow.forms.generationQueue as GenerationQueueItem[] || []);
  for (const item of queue) {
    if (item.status === 'queued') { item.status = 'cancelled'; item.phase = undefined; }
    else if (['sending','generating'].includes(item.status)) {
      try { await cancelWorkflowGeneration(item.request.operationId, projectId); }
      catch (error) { if (!(error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 404)) throw error; }
    }
  }
  if (queue.length) await storeQueue(projectId, queue);
  } finally { if (!existing) { active.delete(projectId); announceWorkflow(projectId); } }
}
/** Read/receive only, including orphaned receipts from an older UI batch. Never resend unknown requests. */
export async function recoverGenerationQueue(projectId: string) {
  if (active.has(projectId)) return;
  const control = claim(projectId, 'recovery');
  try {
    const project = await getWorkflow(projectId); if (!project) return;
    const queue = structuredClone(project.workflow.forms.generationQueue as GenerationQueueItem[] || []);
    const receipts = await listWorkflowGenerations(projectId);
    let added = false;
    for (const receipt of receipts) {
      if (receipt.projectId !== projectId || receipt.request.projectId !== projectId) throw new Error('Host 返回了其它工作流的执行记录。');
      let item = queue.find(entry => entry.request.operationId === receipt.generationId);
      if (!item) {
        item = { request: receipt.request, status: 'unknown' };
        if (project.lifecycle === 'active') { queue.push(item); added = true; }
        else { await consume(receipt, item); continue; }
      }
    }
    if (added) await patchWorkflowForms(projectId, { generationQueue: queue });
    control.queue = queue;
    let lastStored = JSON.stringify(queue);
    const store = async () => { const next = JSON.stringify(queue); if (next !== lastStored) { await storeQueue(projectId, queue); lastStored = next; } };
    for (const receipt of receipts) { const item = queue.find(entry => entry.request.operationId === receipt.generationId); if (item) await consume(receipt, item, store); }
    // A queued item without a Host receipt remains unsent until the user explicitly continues it.
    for (const item of queue) if (!receipts.some(receipt => receipt.generationId === item.request.operationId) && ['sending','generating'].includes(item.status)) { item.status = 'unknown'; item.phase = undefined; item.error = 'Host 未找到该请求；没有自动重发。'; }
    if (queue.length) await store();
  } finally { active.delete(projectId); announceWorkflow(projectId); }
}
