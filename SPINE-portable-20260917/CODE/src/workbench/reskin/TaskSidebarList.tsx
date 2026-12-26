import { useEffect, useMemo, useState } from 'react';
import { Check, CheckSquare, Clock3, Cpu, Download, Image as ImageIcon, LoaderCircle, Square, Trash2, X, Zap } from 'lucide-react';
import type { ReskinRunRecord } from '../../modules/reskin/core/contracts.ts';
import { isPendingStatus, STATUS_TEXT } from '../../modules/reskin/messages';
import { isRunExportable } from '../../modules/reskin/runner';
import { MAX_CONCURRENCY, MIN_CONCURRENCY, type PoolSnapshot } from '../../modules/reskin/scheduler';
import type { LiveTask } from '../../modules/reskin/taskManager';
import { splitKey } from '../../modules/reskin/templateLibrary';
import { formatClock } from './GeneratingFeedback';
import { extractProviderFromModelTitle } from './ModelSourceSelect';

type FilterKind = 'all' | 'active' | 'waiting' | 'done';

type Props = {
  runs: ReskinRunRecord[];
  thumbs: Record<string, string>;
  tasks: Readonly<Record<string, LiveTask>>;
  pool: PoolSnapshot;
  activeRunId: string;
  openingRunId: string;
  deletingIds: string[];
  batchExporting: boolean;
  onOpen: (run: ReskinRunRecord) => void;
  onCancel: (runId: string) => void;
  onDelete: (run: ReskinRunRecord) => void;
  onSetConcurrency: (limit: number) => void;
  onBatchExport: (runIds: string[]) => Promise<void>;
};

const timeText = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const runTemplateName = (run: ReskinRunRecord) => run.templateName ?? splitKey(run.templateId).name;

function liveModelInfo(task: LiveTask | undefined, run: ReskinRunRecord): { text: string; title: string } | null {
  if (task && task.kind !== 'edit') {
    if (task.kind === 'prepare' || task.fake || !task.modelName) return null;
    const provider = extractProviderFromModelTitle(task.modelTitle);
    const parts = [task.modelName, provider, task.modelDetail].filter(Boolean);
    return { text: parts.join(' · '), title: task.modelTitle ?? `当前调用模型：${task.modelName}` };
  }
  if (isPendingStatus(run.status) && !run.fake) {
    const sentReq = [...(run.requests ?? [])].reverse().find((req) => req.status === 'sent' && (req.modelName || req.remoteModelId));
    const fallback = (sentReq?.modelName || sentReq?.remoteModelId || run.remoteModelId || '').trim();
    if (fallback) return { text: fallback, title: `当前调用模型：${fallback}` };
  }
  return null;
}

function liveStatusText(task: LiveTask | undefined, run: ReskinRunRecord, nowMs: number): { text: string; tone: 'queued' | 'running' | 'waiting' | 'done' | 'error' } {
  if (task && task.kind !== 'edit') {
    const sec = Math.max(0, Math.floor((nowMs - task.startedAt) / 1000));
    const clock = formatClock(sec);
    if (task.progress.stage === 'queued') {
      return { text: task.autoAdvance ? '自动直出 · 排队中' : '排队中', tone: 'queued' };
    }
    if (task.progress.stage === 'processing') {
      return { text: `贴回部件中 ${clock}`, tone: 'running' };
    }
    if (task.progress.stage === 'preparing') {
      return { text: task.autoStepText ? `${task.autoStepText}` : '准备中', tone: 'running' };
    }
    const detail = task.progress.detail ? ` ${task.progress.detail.sheet}/${task.progress.detail.of}` : '';
    const prefix = task.autoStepText ?? (task.kind === 'repaint' ? '重画中' : task.kind === 'design' ? '三视图' : task.kind === 'pose' ? '同姿势图' : task.kind === 'exploded' ? '拆件图' : '生成中');
    return { text: `${prefix}${detail} ${clock}`, tone: 'running' };
  }
  if (isPendingStatus(run.status)) {
    return { text: STATUS_TEXT[run.status] ?? '生成中', tone: 'running' };
  }
  if (run.status === 'done') return { text: '已完成', tone: 'done' };
  if (run.status === 'waiting') {
    const stepText = run.checkpoint === 'design' ? '三视图等你确认'
      : run.checkpoint === 'pose' ? '同姿势图等你确认'
        : run.checkpoint === 'sheets' ? '部件版等你确认'
          : run.checkpoint === 'preview' ? '贴回预览待验收'
            : '等你确认';
    return { text: stepText, tone: 'waiting' };
  }
  return { text: STATUS_TEXT[run.status] ?? run.status, tone: 'error' };
}

export function TaskSidebarList({
  runs, thumbs, tasks, pool, activeRunId, openingRunId, deletingIds, batchExporting,
  onOpen, onCancel, onDelete, onSetConcurrency, onBatchExport,
}: Props) {
  const [filter, setFilter] = useState<FilterKind>('all');
  const [templateFilter, setTemplateFilter] = useState('');
  const [exportSelectMode, setExportSelectMode] = useState(false);
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasLiveTask = useMemo(() => Object.values(tasks).some((task) => task.kind !== 'edit'), [tasks]);
  useEffect(() => {
    if (!hasLiveTask) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLiveTask]);

  const counts = useMemo(() => {
    let active = 0, waiting = 0, done = 0;
    for (const run of runs) {
      const task = tasks[run.runId];
      if ((task && task.kind !== 'edit') || isPendingStatus(run.status)) active += 1;
      else if (run.status === 'waiting') waiting += 1;
      else if (run.status === 'done') done += 1;
    }
    return { active, waiting, done };
  }, [runs, tasks]);

  const templateOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const run of runs) {
      if (!map.has(run.templateId)) map.set(run.templateId, runTemplateName(run));
    }
    return [...map.entries()];
  }, [runs]);

  const filtered = useMemo(() => {
    return runs.filter((run) => {
      if (templateFilter && run.templateId !== templateFilter) return false;
      const task = tasks[run.runId];
      const live = Boolean((task && task.kind !== 'edit') || isPendingStatus(run.status));
      if (filter === 'active') return live;
      if (filter === 'waiting') return !live && run.status === 'waiting';
      if (filter === 'done') return !live && run.status === 'done';
      return true;
    }).slice(0, 60);
  }, [runs, tasks, filter, templateFilter]);

  const exportableInView = useMemo(
    () => filtered.filter((run) => isRunExportable(run) && !tasks[run.runId]),
    [filtered, tasks],
  );
  const validSelectedIds = useMemo(
    () => selectedExportIds.filter((id) => exportableInView.some((run) => run.runId === id)),
    [selectedExportIds, exportableInView],
  );

  const toggleExportId = (runId: string) => {
    setSelectedExportIds((prev) => (prev.includes(runId) ? prev.filter((id) => id !== runId) : [...prev, runId]));
  };

  const handleBatchExportClick = async () => {
    if (!validSelectedIds.length || batchExporting) return;
    await onBatchExport(validSelectedIds);
    setExportSelectMode(false);
    setSelectedExportIds([]);
  };

  const concurrencyOptions = Array.from({ length: MAX_CONCURRENCY - MIN_CONCURRENCY + 1 }, (_, i) => MIN_CONCURRENCY + i);

  return (
    <div className="rs-task-sidebar" data-reskin-task-sidebar>
      <div className="rs-task-toolbar">
        <label className="rs-concurrency-pick" title="同时发向生图模型的最大请求数；超出数量的任务自动排队">
          <span>并发</span>
          <select
            aria-label="最大并发数"
            data-reskin-concurrency
            value={pool.maxConcurrency}
            onChange={(event) => onSetConcurrency(Number(event.target.value))}
          >
            {concurrencyOptions.map((n) => <option key={n} value={n}>{n} 路</option>)}
          </select>
        </label>
        {runs.some((run) => isRunExportable(run)) && (
          <button
            type="button"
            className="rs-task-mini-btn"
            data-reskin-batch-export-toggle
            aria-pressed={exportSelectMode}
            onClick={() => {
              setExportSelectMode((value) => !value);
              setSelectedExportIds([]);
            }}
          >
            <Download size={12} aria-hidden="true" />
            <span>{exportSelectMode ? '退出批量' : '批量导出'}</span>
          </button>
        )}
      </div>

      {runs.length > 0 && (
        <>
          <div className="rs-task-filters" role="group" aria-label="筛选换皮任务">
            <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部 {runs.length}</button>
            <button type="button" aria-pressed={filter === 'active'} data-has-count={counts.active > 0 || undefined} onClick={() => setFilter('active')}>进行中 {counts.active}</button>
            <button type="button" aria-pressed={filter === 'waiting'} data-has-count={counts.waiting > 0 || undefined} onClick={() => setFilter('waiting')}>待确认 {counts.waiting}</button>
            <button type="button" aria-pressed={filter === 'done'} onClick={() => setFilter('done')}>完成 {counts.done}</button>
          </div>
          {templateOptions.length > 1 && (
            <select
              className="rs-task-tpl-filter"
              aria-label="按模板筛选任务"
              value={templateFilter}
              onChange={(event) => setTemplateFilter(event.target.value)}
            >
              <option value="">全部模板（{templateOptions.length}）</option>
              {templateOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
        </>
      )}

      {exportSelectMode && (
        <div className="rs-batch-export-bar" data-reskin-batch-export-bar>
          <button
            type="button"
            className="rs-task-mini-btn"
            disabled={!exportableInView.length}
            onClick={() => setSelectedExportIds(validSelectedIds.length === exportableInView.length ? [] : exportableInView.map((run) => run.runId))}
          >
            {validSelectedIds.length === exportableInView.length && exportableInView.length > 0 ? '取消全选' : `全选(${exportableInView.length})`}
          </button>
          <button
            type="button"
            className="rs-task-mini-btn is-primary"
            data-reskin-batch-export-run
            disabled={!validSelectedIds.length || batchExporting}
            onClick={() => void handleBatchExportClick()}
          >
            {batchExporting ? <LoaderCircle size={12} className="rs-spin" aria-hidden="true" /> : <Download size={12} aria-hidden="true" />}
            <span>{batchExporting ? '打包中…' : `下载(${validSelectedIds.length})`}</span>
          </button>
        </div>
      )}

      {runs.length === 0 ? (
        <p className="rs-recent-empty">换好的结果会出现在这里。</p>
      ) : filtered.length === 0 ? (
        <p className="rs-recent-empty">当前筛选下没有任务。</p>
      ) : (
        <ul className="rs-recent" data-reskin-recent>
          {filtered.map((run) => {
            const name = runTemplateName(run);
            const task = tasks[run.runId];
            const activeItem = activeRunId === run.runId;
            const loadingItem = openingRunId === run.runId;
            const deletingItem = deletingIds.includes(run.runId);
            const liveGen = Boolean((task && task.kind !== 'edit') || isPendingStatus(run.status));
            const queued = Boolean(task && task.progress.stage === 'queued');
            const statusInfo = liveStatusText(task, run, nowMs);
            const liveModel = liveGen ? liveModelInfo(task, run) : null;
            const thumb = thumbs[run.runId];
            const exportable = isRunExportable(run) && !task;
            const checked = validSelectedIds.includes(run.runId);
            const canQuickCancel = Boolean(task && task.kind !== 'edit' && task.kind !== 'prepare' && task.progress.stage !== 'processing');

            return (
              <li
                key={run.runId}
                className="rs-recent-item"
                data-active={activeItem || undefined}
                data-loading={loadingItem || undefined}
                data-generating={liveGen || undefined}
                data-queued={queued || undefined}
                data-tone={statusInfo.tone}
              >
                {exportSelectMode && (
                  <button
                    type="button"
                    className="rs-recent-check"
                    disabled={!exportable}
                    aria-pressed={checked}
                    aria-label={checked ? `取消选择 ${name}` : `选择导出 ${name}`}
                    onClick={() => toggleExportId(run.runId)}
                  >
                    {checked ? <CheckSquare size={15} aria-hidden="true" /> : <Square size={15} aria-hidden="true" />}
                  </button>
                )}
                <button
                  type="button"
                  className="rs-recent-open"
                  data-reskin-recent-open={run.runId}
                  aria-current={activeItem ? 'true' : undefined}
                  aria-busy={loadingItem || liveGen || undefined}
                  onClick={() => {
                    if (exportSelectMode) {
                      if (exportable) toggleExportId(run.runId);
                    } else {
                      onOpen(run);
                    }
                  }}
                >
                  <span className="rs-recent-thumb" aria-hidden="true">
                    {thumb ? <img src={thumb} alt="" loading="lazy" /> : <ImageIcon size={14} />}
                  </span>
                  <span className="rs-recent-body">
                    <span className="rs-recent-title">
                      <strong>{name}</strong>
                      {(task?.autoAdvance || run.autoAdvance) && <Zap size={11} className="rs-recent-auto-icon" aria-label="自动直出" />}
                      {loadingItem
                        ? <LoaderCircle size={12} className="rs-recent-spin" aria-hidden="true" />
                        : queued
                          ? <Clock3 size={12} className="rs-recent-queue-icon" aria-hidden="true" />
                          : liveGen
                            ? <LoaderCircle size={12} className="rs-recent-spin rs-recent-gen-spin" aria-hidden="true" />
                            : statusInfo.tone === 'done'
                              ? <Check size={12} className="rs-recent-done-icon" aria-hidden="true" />
                              : null}
                    </span>
                    {run.skinName && <span className="rs-recent-skin" title={run.skinName}>{run.skinName}</span>}
                    <small className={liveGen ? 'rs-recent-live' : undefined} data-tone={statusInfo.tone}>
                      {liveGen && !queued && <span className="rs-pulse-dot rs-pulse-dot-sm" aria-hidden="true" />}
                      {statusInfo.tone === 'waiting' && <span className="rs-wait-dot" aria-hidden="true" />}
                      <span>{statusInfo.text}{run.fake ? '（模拟）' : ''}</span>
                    </small>
                    {liveModel && (
                      <span className="rs-recent-model" data-reskin-recent-model title={liveModel.title}>
                        <Cpu size={10} aria-hidden="true" />
                        <span>{liveModel.text}</span>
                      </span>
                    )}
                    <span className="rs-recent-time">{timeText(run.createdAt)}</span>
                  </span>
                </button>
                <div className="rs-recent-actions">
                  {canQuickCancel && !exportSelectMode && (
                    <button
                      type="button"
                      className="rs-recent-cancel"
                      data-reskin-recent-cancel={run.runId}
                      title="取消本次生成"
                      aria-label={`取消 ${name}${run.skinName ? ` ${run.skinName}` : ''}`}
                      onClick={() => onCancel(run.runId)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                  {!exportSelectMode && (
                    <button
                      type="button"
                      className="rs-recent-delete"
                      data-reskin-recent-delete={run.runId}
                      disabled={deletingItem}
                      title="删除这条"
                      aria-label={`删除 ${name} ${timeText(run.createdAt)}`}
                      onClick={() => onDelete(run)}
                    >
                      {deletingItem ? <LoaderCircle size={13} className="rs-recent-spin" aria-hidden="true" /> : <Trash2 size={13} aria-hidden="true" />}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
