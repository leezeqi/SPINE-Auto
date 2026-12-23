// Pure engineering guardrails for VLM pre-generation prompt review & optimization.
// Guarantees that VLM visual refinements only enrich character/slot disambiguation while preserving
// `图1..N` reference bindings, label/guide suppression rules, and exact chroma-key solid `#xxxxxx` hex.

import { syncReskinPromptBackgroundHex } from '../workflow-generation/prompts.ts';
import type { ReskinOutputKind } from '../workflow-generation/reskinReferenceShapes.ts';

export type VlmPromptReviewVerdict = {
  status: 'pass' | 'optimized';
  summary: string;
  issues: string[];
  visualGuidance: string;
};

export type VlmPromptReviewContext = {
  outputKind: ReskinOutputKind;
  outputKindLabel: string;
  title: string;
  imageRoles: Array<{ index: number; role: string; label: string }>;
  attachedImages: Array<{ label: string }>;
  hasPreviousAttempt?: boolean;
  regions?: string[];
  backgroundColor: string;
  userInstruction: string;
  originalPrompt: string;
};

const VISUAL_PREFIX = '视觉审稿补充：';

/** Sanitizes VLM visual guidance so it cannot inject markdown fences, alter background hex, or break section headers. */
export function sanitizeVlmVisualGuidance(raw: string): string {
  if (typeof raw !== 'string') return '';
  let cleaned = raw
    .trim()
    .replace(/^```(?:[a-zA-Z0-9_-]+)?\s*/u, '')
    .replace(/\s*```$/u, '')
    .replace(/```/gu, '')
    .replace(/\r\n/gu, '\n')
    .replace(/【(?:参考图说明|参考优先级|画风与比例锁定|补充说明与槽位约束|绘制要求|背景要求)】/gu, '')
    .replace(/^[\s\-*•\d.、）)]*(?:视觉(?:AI)?审稿补充|优化补充|补充约束)[：:]\s*/iu, '')
    .replace(/统一使用均匀纯色\s*#[0-9a-f]{6}\s*背景[。.]?/giu, '')
    .replace(/Uniform solid #[0-9a-f]{6} background\.?/giu, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
  cleaned = cleaned.replace(/\s{2,}/gu, ' ').trim();
  if (cleaned && !/[。！？.!?]$/u.test(cleaned)) {
    cleaned += '。';
  }
  return cleaned;
}

/**
 * Merges VLM `visualGuidance` into a rule-compiled `originalPrompt` without mutating reference roles,
 * priority hierarchy, hard drawing contracts, or trailing chroma-key background color.
 * When `verdict.status === 'pass'` or `visualGuidance` sanitizes to empty, returns `originalPrompt` verbatim.
 */
export function applyVisualReviewToPrompt(
  originalPrompt: string,
  verdict: Pick<VlmPromptReviewVerdict, 'status' | 'visualGuidance'>,
  backgroundColor?: string,
): string {
  if (verdict.status !== 'optimized') return originalPrompt;
  const guidance = sanitizeVlmVisualGuidance(verdict.visualGuidance);
  if (!guidance) return originalPrompt;

  const normalized = originalPrompt.replace(/\r\n/gu, '\n').trim();
  const injection = `${VISUAL_PREFIX}${guidance}`;
  const constraintHeader = '【补充说明与槽位约束】\n';
  const drawingMarker = '\n\n【绘制要求】\n';
  const bgMarker = '\n\n【背景要求】\n';

  let merged: string;
  const constraintIdx = normalized.indexOf(constraintHeader);
  const drawingIdx = normalized.indexOf(drawingMarker);

  if (constraintIdx >= 0 && drawingIdx > constraintIdx) {
    const existingBody = normalized.slice(constraintIdx + constraintHeader.length, drawingIdx).trim();
    const nextBody = existingBody ? `${existingBody}\n${injection}` : injection;
    merged = `${normalized.slice(0, constraintIdx)}${constraintHeader}${nextBody}${normalized.slice(drawingIdx)}`;
  } else if (drawingIdx >= 0) {
    merged = `${normalized.slice(0, drawingIdx)}\n\n${constraintHeader}${injection}${normalized.slice(drawingIdx)}`;
  } else {
    const bgIdx = normalized.indexOf(bgMarker);
    if (bgIdx >= 0) {
      merged = `${normalized.slice(0, bgIdx)}\n\n${constraintHeader}${injection}${normalized.slice(bgIdx)}`;
    } else {
      merged = `${normalized}\n\n${constraintHeader}${injection}`;
    }
  }

  return syncReskinPromptBackgroundHex(merged, backgroundColor);
}

/** Stable prompt fingerprint ignoring transient chroma-key hex shifts while `backgroundApproximate` resolves. */
export function promptReviewSignature(input: {
  modelId: string;
  outputKind: string;
  slotKey: string;
  originalPrompt: string;
  imageFingerprints: readonly string[];
}): string {
  const promptSkeleton = input.originalPrompt
    .replace(/统一使用均匀纯色\s*#[0-9a-f]{6}\s*背景/giu, '统一使用均匀纯色 #HEX 背景')
    .trim();
  return [
    input.modelId || 'auto',
    input.outputKind,
    input.slotKey,
    input.imageFingerprints.join(','),
    promptSkeleton,
  ].join('|');
}
