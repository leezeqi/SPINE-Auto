import { useState } from 'react';
import { ArrowLeft, Download, RefreshCw, RotateCcw } from 'lucide-react';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
import type { ImageRecord } from '../role-production-workbench/projectDb';
import type { FrozenWorkflowGeneration } from '../workflow-generation/contracts';
import { restoreWorkflowHistoryForm, type WorkflowHistoryRestoreResult } from '../role-production-workbench/workflowHistoryRestore';
import { recoverGenerationQueue, type GenerationQueueItem } from './generationRunner';
import { ImageTile, Empty, errorText } from './ui';
const statusNames: Record<GenerationQueueItem['status'], string> = { queued: '未发送', sending: '正在发送', generating: '生成中', saved: '已保存', 'save-failed': '保存失败，可继续收图', failed: '生成失败', unknown: '结果未知', cancelled: '已取消' };
const outputNames = { character: '新角色', 'character-slice': '拆分图', weapon: '独立武器', 'export-components': 'EXPORT', 'reskin-sheet': '一键换皮', 'reskin-sheet-free': '换皮自由造型', 'reskin-weapon': '换皮武器', 'reskin-design': '换皮设定图', 'reskin-pose': '换皮同姿势图', 'reskin-pose-master': '换皮2K同姿势母版', 'reskin-appendages': '换皮连续柔体武器版', 'reskin-paperdoll': '换皮解剖展开躯干版', 'reskin-exploded': '换皮自由拆件图' };
const roleNames = { 'generated-character': '原核心角色', 'template-pose': '原姿态帧', 'uploaded-reference': '上传参考', 'weapon-reference': '武器参考', 'template-export-layout': '模板 EXPORT', 'parent-image': '原父图', 'reskin-parts-sheet': '换皮部件版', 'reskin-target-character': '换皮参考角色', 'reskin-assembly-guide': '换皮整身对照', 'reskin-mannequin-guide': '换皮骨架体块引导', 'reskin-style-anchor': '换皮上一张结果', 'reskin-weapon-canvas': '换皮武器画布', 'reskin-design-sheet': '换皮设定图', 'reskin-target-weapon': '换皮武器图', 'reskin-pose-image': '换皮同姿势图', 'reskin-part-reference': '换皮部件参考图' };
export function WorkflowHistory({ project, images, onReturn, onBackup, onOpen, onSaved, onRestored }: { project: WorkflowRecord; images: ImageRecord[]; onReturn: () => void; onBackup: () => void; onOpen: (image: ImageRecord) => void; onSaved: () => void; onRestored?: (result: WorkflowHistoryRestoreResult) => void }) {
  const queue = (project.workflow.forms.generationQueue || []) as GenerationQueueItem[], historical = (project.workflow.forms.historicalGenerationQueue || []) as GenerationQueueItem[];
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const records = new Map<string, { request: FrozenWorkflowGeneration; label: string; error?: string }>();
  for (const image of images) {
    const request = image.generationSnapshot?.requestSnapshot as unknown as FrozenWorkflowGeneration | undefined;
    if (request?.schemaVersion === 'workflow-generation-1') records.set(request.operationId, { request, label: image.historicalExecution ? '备份中的历史结果' : '已保存结果' });
  }
  for (const item of historical) records.set(item.request.operationId, { request: item.request, label: '备份中的历史任务', error: item.error });
  for (const item of queue) records.set(item.request.operationId, { request: item.request, label: statusNames[item.status], error: item.error });
  async function restore(request: FrozenWorkflowGeneration) {
    setBusy(true); setError(''); setNotice('');
    try { const result = await restoreWorkflowHistoryForm(project.projectId, request, project.revision); setNotice('已恢复这次操作的表单与实际输入；尚未发送生成请求。'); onSaved(); onRestored?.(result); }
    catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  }
  async function recover() { setBusy(true); setError(''); try { await recoverGenerationQueue(project.projectId); onSaved(); } catch(e) { setError(errorText(e)); } finally { setBusy(false); } }
  return <section className="wf-panel wf-history"><div className="wf-panel-heading"><button onClick={onReturn}><ArrowLeft size={16} />返回工作流</button><h1>历史与备份</h1><div className="wf-spacer" /><button disabled={busy} onClick={() => void recover()}><RefreshCw size={15} />检查待收结果</button><button className="wf-primary" onClick={onBackup}><Download size={16} />导出工作流备份</button></div><p>恢复表单会检查原输入，恢复这一次操作的设置；开始生成仍需点击生成按钮。备份中的任务仅供查看。</p>{error && <p className="wf-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {[...records.values()].reverse().map(({ request, label, error: requestError }) => {
      const results = images.filter(image => image.generationId === request.operationId || image.generationSnapshot?.requestSnapshot.operationId === request.operationId);
      return <article className="wf-history-request" key={request.operationId} data-history-operation={request.operationId}>
        <div><strong>{outputNames[request.outputKind]}</strong><span className="wf-badge">{label}</span><span>{request.intent === 'correct' ? '修正生成' : request.intent === 'again' ? '再次生成' : '新生成'} · 已保存 {results.length} 张</span><small>{request.model.remoteModelId}</small><button disabled={busy || project.lifecycle !== 'active'} onClick={() => void restore(request)}><RotateCcw size={15} />恢复当时表单</button></div>
        {requestError && <p className="wf-error">{requestError}</p>}
        <p>{request.parameters.size} · {request.parameters.background === 'transparent' ? '透明背景' : request.parameters.background === 'solid' ? `纯色 ${request.parameters.backgroundColor}` : '纯白背景'}</p>
        <details><summary>查看原输入（{request.references.length} 张）与关联结果（{results.length} 张）</summary><div className="wf-history-list">{request.references.map((reference, index) => {
          const image = images.find(item => item.imageId === reference.imageId);
          const purpose = reference.roles.map(role => roleNames[role]).join(' / ');
          const templateUrl = reference.roles.includes('template-export-layout') && reference.templateId && reference.templateResourceId && /^export\/[^/\\]+\.png$/iu.test(reference.templateResourceId) ? `/template-assets/${encodeURIComponent(reference.templateId)}/${encodeURIComponent(reference.version)}/${reference.templateResourceId.split('/').map(encodeURIComponent).join('/')}` : null;
          return image ? <button key={`${reference.imageId}:${index}`} onClick={() => onOpen(image)}><ImageTile image={image} /><span>{purpose}<small>{image.displayName || image.fileName}{image.lifecycle === 'trashed' ? '（已回收）' : ''}</small>{reference.purpose && <small>{reference.purpose}</small>}</span></button>
            : <div key={`${reference.imageId}:${index}`}>{templateUrl && <div className="wf-image"><img src={templateUrl} alt="原模板 EXPORT 参考" loading="lazy" /></div>}<strong>{purpose}</strong><small>{templateUrl ? reference.templateResourceId : '原输入记录缺失，不能完整恢复'}</small></div>;
        })}</div>{results.length > 0 && <><h3>这次操作的结果</h3><div className="wf-history-list">{results.map(image => <button key={image.imageId} onClick={() => onOpen(image)}><ImageTile image={image} /><span>{image.displayName || image.fileName}</span></button>)}</div></>}</details>
        <details><summary>查看完整请求与来源</summary><pre>{JSON.stringify(request, null, 2)}</pre></details>
      </article>;
    })}
    <div className="wf-history-list">{images.filter(i => i.generationId || i.parentImageId || i.kind === 'component-output' || i.resultCollection).map(image => <button key={image.imageId} onClick={() => onOpen(image)}><ImageTile image={image} /><span><strong>{image.displayName || image.fileName}</strong><small>{new Date(image.createdAt).toLocaleString('zh-CN')}</small></span></button>)}</div>{!images.length && !queue.length && <Empty title="尚无生成或编辑记录" />}
  </section>;
}
