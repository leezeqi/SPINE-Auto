import { useEffect, useState } from 'react';
import { inspectWorkflowBackup, importWorkflowBackup, type WorkflowBackupInspection } from '../role-production-workbench/workflowBackup';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
import { Modal, errorText } from './ui';

export function WorkflowBackupImport({ file, onClose, onImported }: { file: File; onClose: () => void; onImported: (project: WorkflowRecord) => void }) {
  const [inspection, setInspection] = useState<WorkflowBackupInspection | null>(null), [checking, setChecking] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => { let active = true; void inspectWorkflowBackup(file).then(value => { if (active) setInspection(value); }).catch(reason => { if (active) setError(errorText(reason)); }).finally(() => { if (active) setChecking(false); }); return () => { active = false; }; }, [file]);
  async function restore() { if (!inspection?.valid || busy) return; setBusy(true); setError(''); try { onImported(await importWorkflowBackup(file)); } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); } }
  return <Modal title="检查并恢复工作流备份" onClose={() => !busy && onClose()}><div className="wf-stack"><strong>{file.name}</strong><small>{(file.size / 1048576).toFixed(2)} MiB</small>{checking && <p role="status">正在校验实际文件和来源关系…</p>}{inspection && <><h3>{inspection.projectName || '无法读取工作流名称'}</h3><p>{inspection.counts.images} 张图片 · {inspection.counts.components} 个组件 · {inspection.counts.drafts} 份草稿</p><ul className="wf-check-list">{inspection.checks.map(check => <li key={check.id} data-check-status={check.status}><strong>{check.status === 'passed' ? '通过' : check.status === 'failed' ? '失败' : '未检查'} · {check.label}</strong><small>{check.detail}</small></li>)}</ul></>}{error && <p role="alert" className="wf-error">{error}</p>}<small>创建独立副本，保留原工作流；历史请求不会重新发送。</small><div className="wf-actions"><button disabled={busy} onClick={onClose}>返回</button><button className="wf-primary" disabled={checking || busy || !inspection?.valid} onClick={() => void restore()}>{busy ? '正在创建副本…' : '创建副本'}</button></div></div></Modal>;
}
