// Dedicated export deliverable validation module extracted from `runner.ts`.
// Validates the exact final `.skel`, `.atlas`, and PNG texture bytes about to be written into a delivery ZIP,
// blocking corrupt or out-of-bounds deliverables while allowing explicit diagnostic package export.

import type { StaticTemplate } from '../template-index/staticTemplateContracts.ts';
import { createFailedQaReport, runReskinQaGate, type ReskinQaReport } from './core/qaGate.ts';
import { decodePng } from './templateFiles.ts';

export class ReskinExportBlockedError extends Error {
  readonly code = 'RESKIN_QA_EXPORT_BLOCKED';
  readonly report: ReskinQaReport;
  readonly reasons: string[];

  constructor(report: ReskinQaReport, reasons: string[]) {
    super('RESKIN_QA_EXPORT_BLOCKED');
    this.name = 'ReskinExportBlockedError';
    this.report = report;
    this.reasons = reasons;
  }
}

export function summarizeQaBlockingReasons(report: ReskinQaReport): string[] {
  const failed = report.checks.filter((c) => c.status === 'fail');
  if (!failed.length) return ['交付体检未通过'];
  return failed.map((c) => `${c.label}：${c.detail}`);
}

export type ValidateExportDeliverablesInput = {
  template: StaticTemplate;
  skeletonBytes: Uint8Array;
  atlasText: string;
  pages: ReadonlyArray<{ name: string; png: Uint8Array }>;
  reskinnedRegions?: ReadonlySet<string>;
  hiddenRegions?: ReadonlySet<string>;
};

/**
 * Decodes every final PNG page to verify actual pixel dimensions, runs the 5-gate Spine 3.8 QA audit
 * against the exact bytes entering the ZIP, and never swallows exceptions into a passing/empty state.
 */
export function evaluateExportDeliverablesQa(input: ValidateExportDeliverablesInput): ReskinQaReport {
  if (!input.skeletonBytes || input.skeletonBytes.byteLength === 0) {
    return createFailedQaReport('导出骨骼文件为空');
  }
  if (!input.atlasText || !input.atlasText.trim()) {
    return createFailedQaReport('导出图集文件为空', 'atlas-integrity');
  }
  if (!input.pages.length) {
    return createFailedQaReport('导出贴图页为空', 'atlas-integrity');
  }

  const actualPages: Array<{ name: string; width: number; height: number }> = [];
  for (const page of input.pages) {
    try {
      const decoded = decodePng(page.png);
      if (decoded.width <= 0 || decoded.height <= 0) {
        return createFailedQaReport(`贴图页 ${page.name} 尺寸无效`, 'atlas-integrity');
      }
      actualPages.push({ name: page.name, width: decoded.width, height: decoded.height });
    } catch (err) {
      return createFailedQaReport(
        `贴图页 ${page.name} PNG 解码失败：${err instanceof Error ? err.message : String(err)}`,
        'atlas-integrity',
      );
    }
  }

  try {
    return runReskinQaGate({
      template: input.template,
      skeletonBytes: input.skeletonBytes,
      atlasText: input.atlasText,
      actualPages,
      reskinnedRegions: input.reskinnedRegions,
      hiddenRegions: input.hiddenRegions,
      rigProfile: input.template.custom?.rigProfile,
    });
  } catch (err) {
    return createFailedQaReport(`交付体检执行异常：${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Throws `ReskinExportBlockedError` if any blocking QA check fails unless `allowDiagnostic === true`. */
export function assertExportDeliverablesValid(
  input: ValidateExportDeliverablesInput,
  options: { allowDiagnostic?: boolean } = {},
): ReskinQaReport {
  const report = evaluateExportDeliverablesQa(input);
  if (!report.ok && !options.allowDiagnostic) {
    throw new ReskinExportBlockedError(report, summarizeQaBlockingReasons(report));
  }
  return report;
}
