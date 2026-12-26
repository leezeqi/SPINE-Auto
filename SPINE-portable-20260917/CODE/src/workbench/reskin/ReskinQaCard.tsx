import { CheckCircle2, AlertTriangle, Clock3, Download, XCircle } from 'lucide-react';
import type { ReskinQaReport } from '../../modules/reskin/core/qaGate';

type Props = {
  report: ReskinQaReport | null;
  outputScale: 1 | 2;
  onDownloadDiagnostic?: () => void;
  diagnosticDownloading?: boolean;
};

export function ReskinQaCard({
  report,
  outputScale,
  onDownloadDiagnostic,
  diagnosticDownloading = false,
}: Props) {
  if (!report) {
    return (
      <div className="rs-qa-inline" data-reskin-qa-card data-qa-status="is-unrun">
        <span className="rs-qa-badge is-warn" data-reskin-qa-badge>
          <Clock3 size={12} aria-hidden="true" />
          <span>导出时将自动执行 Spine 3.8 交付校验</span>
        </span>
      </div>
    );
  }

  const badgeTone = !report.ok ? 'is-fail' : report.hasWarnings ? 'is-warn' : 'is-pass';
  const badgeText = !report.ok
    ? '交付体检含阻断项'
    : report.hasWarnings
      ? `体检通过 · 含提示项（${report.animationCount} 动作）`
      : `Spine 3.8 体检通过（${report.animationCount} 动作 · ${outputScale === 2 ? '2x 高清' : '1x 原寸'}）`;

  return (
    <div className="rs-qa-inline" data-reskin-qa-card data-qa-status={badgeTone}>
      <details className="rs-qa-details" open={!report.ok}>
        <summary>
          <span className={`rs-qa-badge ${badgeTone}`} data-reskin-qa-badge>
            {!report.ok ? <XCircle size={12} aria-hidden="true" /> : report.hasWarnings ? <AlertTriangle size={12} aria-hidden="true" /> : <CheckCircle2 size={12} aria-hidden="true" />}
            <span>{badgeText}</span>
          </span>
          <small className="rs-qa-expand-hint">查看明细</small>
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
          <small>存在阻断项，已暂停常规导出以避免异常文件流入下游。</small>
          {onDownloadDiagnostic && (
            <button
              type="button"
              className="rs-quiet"
              data-reskin-download-diagnostic
              disabled={diagnosticDownloading}
              onClick={onDownloadDiagnostic}
            >
              <Download size={12} aria-hidden="true" />
              <span>{diagnosticDownloading ? '正在生成诊断包…' : '下载诊断文件'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
