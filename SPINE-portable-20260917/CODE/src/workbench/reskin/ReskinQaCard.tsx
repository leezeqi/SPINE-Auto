import { CheckCircle2, AlertTriangle, Clock3, Download, XCircle } from 'lucide-react';
import type { ReskinQaReport } from '../../modules/reskin/core/qaGate';

type Props = {
  report: ReskinQaReport | null;
  outputScale: 1 | 2;
  /** Whether the local host detected an installed Spine 3.8.75 CLI (`null` = not checked yet). */
  spineCliAvailable?: boolean | null;
  /** Optional callback to export a diagnostic ZIP when blocking QA items exist. */
  onDownloadDiagnostic?: () => void;
  diagnosticDownloading?: boolean;
};

export function ReskinQaCard({
  report,
  outputScale,
  spineCliAvailable = null,
  onDownloadDiagnostic,
  diagnosticDownloading = false,
}: Props) {
  if (!report) {
    return (
      <div className="rs-side-card rs-qa-card" data-reskin-qa-card data-qa-status="is-unrun">
        <div className="rs-section-head">
          <strong>Spine 3.8 交付体检门禁</strong>
          <span className="rs-qa-badge is-warn" data-reskin-qa-badge>
            <Clock3 size={13} aria-hidden="true" />
            <span>尚未运行体检</span>
          </span>
        </div>
        <small className="rs-qa-handoff-tip">
          当前记录尚未完成预览体检，正式导出时将自动对最终骨骼、图集与 PNG 贴图执行完整交付校验。
        </small>
      </div>
    );
  }

  const badgeTone = !report.ok ? 'is-fail' : report.hasWarnings ? 'is-warn' : 'is-pass';
  const badgeText = !report.ok
    ? '体检发现阻断项'
    : report.hasWarnings
      ? '体检通过 · 含提示项'
      : `全动作体检通过（${report.animationCount} 动作）`;

  const handoffTip = spineCliAvailable === true
    ? '已检测到本机 Spine 3.8.75 CLI：打包时将自动生成原生 .spine 工程、单 Skin 满分辨率 images/*.png 与参考底图层，解压后可直接双击打开。'
    : spineCliAvailable === false
      ? '本机未检测到 Spine 3.8.75 CLI：压缩包内含骨骼 (.skel)、图集 (.atlas/.png)、images/*.png 散件与「双击打开Spine工程.cmd」启动脚本（在装有 Spine 3.8.75 的电脑上双击脚本或通过「导入数据」即可打开，包内不含预生成的 .spine）。'
      : '打包时将自动附带单 Skin 满分辨率 images/*.png 散件与「双击打开Spine工程.cmd」启动脚本；若本机装有 Spine 3.8.75 CLI 会额外生成原生 .spine 工程。';

  return (
    <div className="rs-side-card rs-qa-card" data-reskin-qa-card data-qa-status={badgeTone}>
      <div className="rs-section-head">
        <strong>Spine 3.8 交付体检门禁</strong>
        <span className={`rs-qa-badge ${badgeTone}`} data-reskin-qa-badge>
          {!report.ok ? <XCircle size={13} aria-hidden="true" /> : report.hasWarnings ? <AlertTriangle size={13} aria-hidden="true" /> : <CheckCircle2 size={13} aria-hidden="true" />}
          <span>{badgeText}</span>
        </span>
      </div>
      <details className="rs-qa-details" open={!report.ok || report.hasWarnings}>
        <summary>
          已自动巡检 {report.animationCount} 个动作 · {report.checkedFrames} 个关键采样帧 · 单 Skin（{outputScale === 2 ? '2x 真高清散件' : '1x 原尺寸散件'}）
        </summary>
        <ul className="rs-qa-list">
          {report.checks.map((item) => (
            <li key={item.id} className={`rs-qa-item is-${item.status}`} data-qa-check={item.id}>
              <span className="rs-qa-dot" aria-hidden="true">
                {item.status === 'pass' ? '✓' : item.status === 'warn' ? '!' : '✕'}
              </span>
              <div className="rs-qa-item-text">
                <strong>{item.label}</strong>
                <span>{item.detail}</span>
              </div>
            </li>
          ))}
        </ul>
      </details>
      {!report.ok && (
        <div className="rs-qa-blocked-box" role="alert" data-reskin-qa-blocked>
          <small>存在阻断项，正常交付导出已暂停（避免将错误尺寸、越界切片或损坏骨骼交给美术）。</small>
          {onDownloadDiagnostic && (
            <button
              type="button"
              className="rs-quiet"
              data-reskin-download-diagnostic
              disabled={diagnosticDownloading}
              onClick={onDownloadDiagnostic}
            >
              <Download size={13} aria-hidden="true" />
              <span>{diagnosticDownloading ? '正在生成诊断包…' : '单独下载诊断文件'}</span>
            </button>
          )}
        </div>
      )}
      <small className="rs-qa-handoff-tip">
        {handoffTip}
      </small>
    </div>
  );
}
