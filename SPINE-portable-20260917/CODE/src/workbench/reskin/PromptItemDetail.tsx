import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import {
  copyTextToClipboard,
  promptKeyOf,
  type SlotReviewState,
} from './promptPreviewHelpers';

export function PromptItemDetail({
  item,
  overrideValue,
  aiOptimizedPrompt,
  reviewState,
  editable,
  disabled = false,
  compact = false,
  inDialog = false,
  onChange,
  onAdoptOriginal,
  onApplyAiOptimized,
}: {
  item: ReskinPromptPreviewItem;
  overrideValue?: string;
  aiOptimizedPrompt?: string | null;
  reviewState?: SlotReviewState;
  editable: boolean;
  disabled?: boolean;
  compact?: boolean;
  inDialog?: boolean;
  onChange?: (next: string | null) => void;
  onAdoptOriginal?: () => void;
  onApplyAiOptimized?: () => void;
}) {
  const effectiveText = overrideValue !== undefined ? overrideValue : item.finalPrompt;
  const hasAiVersion = Boolean(aiOptimizedPrompt && aiOptimizedPrompt !== item.finalPrompt);
  const isExactAiOptimized = editable && hasAiVersion && overrideValue === aiOptimizedPrompt;
  const isManualEdited = editable && overrideValue !== undefined && overrideValue !== item.finalPrompt && !isExactAiOptimized;
  const isUsingOriginalDespiteAi = editable && hasAiVersion && overrideValue === undefined;

  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [effectiveText]);

  const handleCopy = async () => {
    if (await copyTextToClipboard(effectiveText)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className="rs-prompt-detail"
      data-compact={compact || undefined}
      data-dialog={inDialog || undefined}
      data-edited={isManualEdited || isExactAiOptimized || undefined}
      data-ai-optimized={isExactAiOptimized || undefined}
    >
      <div className="rs-prompt-meta-row">
        <strong className="rs-prompt-item-title">{item.title}</strong>
        <div className="rs-prompt-specs">
          {isExactAiOptimized && (
            <span className="rs-prompt-ai-pill" title="视觉 AI 已根据参考图特征自动补充防翻车约束">
              <Sparkles size={11} aria-hidden="true" />视觉 AI 已优化
            </span>
          )}
          {isManualEdited && hasAiVersion && (
            <span className="rs-prompt-edited-pill">AI 优化 + 已手动微调</span>
          )}
          {isManualEdited && !hasAiVersion && (
            <span className="rs-prompt-edited-pill">已手动修改</span>
          )}
          <span className="rs-prompt-spec">{item.size}</span>
          <span className="rs-prompt-spec" title={item.backgroundApproximate ? '实际发送前会按输入图颜色自动挑一个不冲突的纯色抠图底色并自动同步色号' : '本次纯色背景色号'}>
            底色 {item.backgroundColor}{item.backgroundApproximate ? '（自动避色）' : ''}
          </span>
          {item.modelLabel && <span className="rs-prompt-spec">模型 {item.modelLabel}</span>}
          {isManualEdited && hasAiVersion && onApplyAiOptimized && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-ai"
              disabled={disabled}
              title="恢复为视觉 AI 自动优化后的提示词"
              onClick={onApplyAiOptimized}
            >
              <Sparkles size={11} aria-hidden="true" />恢复 AI 优化版
            </button>
          )}
          {isUsingOriginalDespiteAi && onApplyAiOptimized && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-ai"
              disabled={disabled}
              title="应用视觉 AI 优化后的提示词"
              onClick={onApplyAiOptimized}
            >
              <Sparkles size={11} aria-hidden="true" />采用 AI 优化版
            </button>
          )}
          {(isExactAiOptimized || isManualEdited) && (onAdoptOriginal || onChange) && (
            <button
              type="button"
              className="rs-prompt-mini-btn is-reset"
              disabled={disabled}
              title="恢复为系统按规则生成的原提示词（不含视觉 AI 补充与手动修改）"
              onClick={() => (onAdoptOriginal ? onAdoptOriginal() : onChange?.(null))}
            >
              <RotateCcw size={11} aria-hidden="true" />{hasAiVersion ? '采用原提示词' : '恢复默认'}
            </button>
          )}
          {inDialog && (
            <button type="button" className="rs-prompt-mini-btn" onClick={() => void handleCopy()}>
              {copied ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制本条</>}
            </button>
          )}
        </div>
      </div>

      {editable && reviewState?.status === 'done' && reviewState.verdict.status === 'optimized' && (
        <div className="rs-vlm-verdict-card" data-tone="optimized" role="status">
          <div className="rs-vlm-verdict-head">
            <Sparkles size={13} aria-hidden="true" />
            <strong>视觉 AI 审稿优化：{reviewState.verdict.summary}</strong>
            {reviewState.modelLabel && <span className="rs-vlm-model-tag">{reviewState.modelLabel}</span>}
          </div>
          {reviewState.verdict.issues.length > 0 && (
            <ul className="rs-vlm-issues">
              {reviewState.verdict.issues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {editable && reviewState?.status === 'done' && reviewState.verdict.status === 'pass' && (
        <div className="rs-vlm-verdict-card" data-tone="pass" role="status">
          <div className="rs-vlm-verdict-head">
            <CheckCircle2 size={13} aria-hidden="true" />
            <span>视觉 AI 审核通过：{reviewState.verdict.summary}（保持原提示词）</span>
            {reviewState.modelLabel && <span className="rs-vlm-model-tag">{reviewState.modelLabel}</span>}
          </div>
        </div>
      )}

      {editable && reviewState?.status === 'error' && (
        <div className="rs-vlm-verdict-card" data-tone="warn" role="status">
          <div className="rs-vlm-verdict-head">
            <AlertCircle size={13} aria-hidden="true" />
            <span>{reviewState.message}</span>
          </div>
        </div>
      )}

      {item.images.length > 0 && (
        <div className="rs-prompt-images" aria-label="附图对应关系">
          <span className="rs-prompt-sub-label">附图对应：</span>
          {item.images.map((img) => (
            <span key={img.index} className="rs-prompt-img-chip" title={img.role}>
              <b>图{img.index}</b>
              <span>{img.label}</span>
            </span>
          ))}
        </div>
      )}

      <div className="rs-prompt-raw-wrap">
        <div className="rs-prompt-raw-head">
          <span className="rs-prompt-sub-label">
            {editable
              ? (isManualEdited
                ? `发送时将使用你二次编辑后的中文提示词（${effectiveText.length.toLocaleString()} 字）：`
                : isExactAiOptimized
                  ? `发送时将使用视觉 AI 优化后的提示词（${effectiveText.length.toLocaleString()} 字 · 可继续二次修改）：`
                  : `发送给生图模型的完整中文提示词（${effectiveText.length.toLocaleString()} 字 · 发送前可直接修改）：`)
              : `实际已发送给生图模型的完整提示词（${effectiveText.length.toLocaleString()} 字）：`}
          </span>
        </div>
        {editable ? (
          <>
            <textarea
              className="rs-prompt-editor"
              aria-label={`${item.title} 提示词编辑`}
              data-reskin-prompt-editor={promptKeyOf(item)}
              data-reskin-final-prompt={item.outputKind}
              disabled={disabled}
              rows={inDialog ? 16 : compact ? 6 : 8}
              spellCheck={false}
              value={effectiveText}
              onChange={(event) => {
                const next = event.target.value;
                onChange?.(next === item.finalPrompt ? null : next);
              }}
            />
            {!effectiveText.trim() && (
              <small className="rs-prompt-empty-warn">提示词当前为空，发送时会自动回退为默认提示词；也可点击「恢复默认」。</small>
            )}
          </>
        ) : (
          <pre className="rs-prompt-raw" data-reskin-final-prompt={item.outputKind}>{effectiveText}</pre>
        )}
      </div>
    </div>
  );
}
