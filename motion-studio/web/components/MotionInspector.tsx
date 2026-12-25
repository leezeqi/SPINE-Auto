import { Download, LoaderCircle, Sparkles, Square } from 'lucide-react';
import type { MotionSpec } from '../../core/motion-spec/types.ts';
import type { QaReport } from '../../core/qa/gate.ts';
import { VARIANT_PRESETS, type Mode, type ReviewEntry } from '../workflow/motionWorkflow';

export interface MotionInspectorProps {
  mode: Mode;
  hasTarget: boolean;
  targetActionName: string;
  onChangeTargetActionName: (val: string) => void;
  targetDuration: number;
  onChangeTargetDuration: (val: number) => void;
  maxReviewRounds: number;
  onChangeMaxReviewRounds: (val: number) => void;
  targetLoop: boolean;
  onChangeTargetLoop: (loop: boolean) => void;
  prompt: string;
  onChangePrompt: (val: string) => void;
  running: boolean;
  stageText: string;
  error: string;
  onCancel: () => void;
  onLocalPreview: () => void;
  onGenerateWithAi: () => void;
  qa: QaReport | null;
  canExport: boolean;
  activeSpec: MotionSpec | null;
  onExportZip: () => void;
  reviews: ReviewEntry[];
  onZoomSheet: (url: string) => void;
}

export function MotionInspector({
  mode,
  hasTarget,
  targetActionName,
  onChangeTargetActionName,
  targetDuration,
  onChangeTargetDuration,
  maxReviewRounds,
  onChangeMaxReviewRounds,
  targetLoop,
  onChangeTargetLoop,
  prompt,
  onChangePrompt,
  running,
  stageText,
  error,
  onCancel,
  onLocalPreview,
  onGenerateWithAi,
  qa,
  canExport,
  activeSpec,
  onExportZip,
  reviews,
  onZoomSheet,
}: MotionInspectorProps) {
  return (
    <aside className="ms-panel right">
      <div className="ms-sec">
        <div className="ms-sec-title"><span>生成参数</span></div>
        <div className="ms-row">
          <label style={{ flex: 1 }}>
            新动作名（独立追加）
            <input value={targetActionName} onChange={(e) => onChangeTargetActionName(e.target.value)} />
          </label>
          {(mode === 'text' || mode === 'video') && (
            <label style={{ width: 82 }}>
              时长(s)
              <input type="number" step={0.1} min={0.3} max={6} value={targetDuration} onChange={(e) => onChangeTargetDuration(Number(e.target.value))} />
            </label>
          )}
        </div>
        <div className="ms-row">
          <label style={{ flex: 1 }}>
            视觉自审轮数（预估 {1 + maxReviewRounds} 次请求）
            <select value={maxReviewRounds} onChange={(e) => onChangeMaxReviewRounds(Number(e.target.value))}>
              <option value={0}>0 轮（仅 1 次）</option>
              <option value={1}>1 轮（共 2 次）</option>
              <option value={2}>2 轮（共 3 次，推荐）</option>
              <option value={3}>3 轮（共 4 次）</option>
              <option value={4}>4 轮（共 5 次）</option>
            </select>
          </label>
          <label style={{ width: 78 }}>
            循环
            <select value={targetLoop ? '1' : '0'} onChange={(e) => onChangeTargetLoop(e.target.value === '1')}>
              <option value="0">单次</option>
              <option value="1">循环</option>
            </select>
          </label>
        </div>
        <label>
          动作导演指令
          <textarea value={prompt} onChange={(e) => onChangePrompt(e.target.value)} placeholder="描述希望的蓄力、爆发、武器弧线、情绪和收招…" />
        </label>
        {mode === 'variant' && (
          <div className="ms-chips">
            {VARIANT_PRESETS.map((p, i) => (
              <button key={i} type="button" className="ms-chip" onClick={() => onChangePrompt(p)}>预设 {i + 1}</button>
            ))}
          </div>
        )}
      </div>

      <div className="ms-row">
        {running ? (
          <button type="button" className="ms-btn danger" style={{ flex: 1 }} onClick={onCancel}>
            <Square size={14} />取消（{stageText || '进行中'}）
          </button>
        ) : (
          <>
            <button type="button" className="ms-btn ghost" onClick={onLocalPreview} disabled={!hasTarget} title="不调 AI，立即体验本地物理与迁移编译">
              本地试算
            </button>
            <button type="button" className="ms-btn primary" style={{ flex: 1 }} onClick={onGenerateWithAi} disabled={!hasTarget}>
              <Sparkles size={14} />AI 生成并自审
            </button>
          </>
        )}
      </div>

      {running && (
        <div className="ms-probe ok">
          <LoaderCircle size={15} className="spin" />
          <div>{stageText || '正在执行多模态闭环…'}</div>
        </div>
      )}

      {error && <div className="ms-error-box">{error}</div>}

      {/* SA Game-Ready QA Report */}
      {qa && (
        <div className="ms-qa-box">
          <div className="ms-qa-score">
            <span>SA 游戏可用性体检</span>
            <span className={qa.passed ? 'ms-pill-ok' : 'ms-pill-err'}>
              {qa.passed ? `通过 ${qa.score}` : `需修复 ${qa.score}`}/100
            </span>
          </div>
          <div className="ms-muted small">
            {qa.duration.toFixed(2)}s · {qa.frameCount} 帧(30fps) · 挂点 {qa.metrics.anchorPresentCount}/{qa.metrics.anchorExpectedCount} · Events {qa.metrics.eventCount} · 体积 {(qa.roundTripBytes / 1024).toFixed(1)}KB
          </div>
          {qa.findings.map((f, i) => (
            <div key={i} className={`ms-finding ${f.severity}`}>[{f.code}] {f.message}</div>
          ))}
          {!qa.findings.length && <div className="ms-pill-ok">✓ 全部 SA 硬规则检查通过（3.8.75 / 30fps / 无脏 Event / 挂点已同步）</div>}
        </div>
      )}

      {/* Export */}
      <button type="button" className="ms-btn primary" disabled={!canExport || !activeSpec} onClick={onExportZip}>
        <Download size={14} />导出 Spine ZIP（保留原动作 + {activeSpec?.name || '新动作'}）
      </button>

      {/* AI Review Iterations */}
      {reviews.length > 0 && (
        <div className="ms-sec">
          <div className="ms-sec-title"><span>视觉自审记录</span></div>
          {reviews.map((r) => (
            <div key={r.round} className="ms-review-card">
              <div className="ms-qa-score">
                <span>第 {r.round} 轮审片</span>
                <span className={r.report.gameReady ? 'ms-pill-ok' : 'ms-pill-warn'}>
                  {r.report.overallScore}/100 {r.report.gameReady ? '· 可进游戏' : '· 已修补'}
                </span>
              </div>
              <div className="ms-muted small">{r.report.summary}</div>
              {r.sheetDataUrl && (
                <img src={r.sheetDataUrl} alt={`第${r.round}轮诊断图`} className="ms-sheet-thumb" onClick={() => onZoomSheet(r.sheetDataUrl!)} />
              )}
              {r.report.issues.slice(0, 4).map((iss, idx) => (
                <div key={idx} className={`ms-finding ${iss.severity}`}>
                  @{iss.time.toFixed(2)}s [{iss.role}] {iss.description}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
