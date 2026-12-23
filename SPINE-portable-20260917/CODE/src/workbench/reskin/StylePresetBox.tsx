import { Palette, RotateCcw } from 'lucide-react';
import {
  DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
  MAX_RESKIN_STYLE_PROMPT_LENGTH,
  RESKIN_STYLE_PRESET_ORDER,
  RESKIN_STYLE_PRESETS,
  type ReskinStylePresetId,
} from '../../modules/reskin/core/stylePresets';

type Props = {
  presetId: ReskinStylePresetId;
  customPrompt: string;
  disabled?: boolean;
  compact?: boolean;
  scope: string;
  label?: string;
  onChangePreset: (next: ReskinStylePresetId) => void;
  onChangeCustomPrompt: (next: string) => void;
};

function promptInputScopeFor(styleScope: string): string {
  if (styleScope === 'run-design') return 'step-design';
  if (styleScope === 'run-pose') return 'step-pose';
  if (styleScope === 'run-sheets') return 'step-sheets';
  if (styleScope === 'run-generated' || styleScope === 'run-preview') return 'repaint,exploded';
  return styleScope;
}

export function StylePresetBox({
  presetId,
  customPrompt,
  disabled = false,
  compact = false,
  scope,
  label = '画风与比例锁定',
  onChangePreset,
  onChangeCustomPrompt,
}: Props) {
  const activeDef = RESKIN_STYLE_PRESETS[presetId] ?? RESKIN_STYLE_PRESETS.none;
  const isLocked = presetId !== 'none';
  const promptInputScope = promptInputScopeFor(scope);

  return (
    <div
      className="rs-style-lock-box"
      data-reskin-style-lock={scope}
      data-locked={isLocked || undefined}
      data-compact={compact || undefined}
    >
      <div className="rs-style-lock-head">
        <span className="rs-style-lock-title">
          <Palette size={13} aria-hidden="true" />
          <span>{label}</span>
        </span>
        <select
          className="rs-style-lock-select"
          aria-label={`${label}（${scope}）`}
          data-reskin-style-preset-select={scope}
          value={presetId}
          disabled={disabled}
          onChange={(event) => onChangePreset(event.target.value as ReskinStylePresetId)}
        >
          {RESKIN_STYLE_PRESET_ORDER.map((id) => (
            <option key={id} value={id}>
              {RESKIN_STYLE_PRESETS[id].label}
            </option>
          ))}
        </select>
      </div>
      <small className="rs-style-lock-desc">{activeDef.description}</small>
      {presetId === 'custom' && (
        <div className="rs-style-lock-custom">
          <textarea
            rows={compact ? 2 : 3}
            maxLength={MAX_RESKIN_STYLE_PROMPT_LENGTH}
            aria-label={`自定义画风锁定词（${scope}）`}
            data-reskin-style-custom-input={scope}
            data-reskin-prompt-input={promptInputScope}
            disabled={disabled}
            placeholder="填写需要全局锁定的画风、勾线、上色明暗、头身比与负面禁令…"
            value={customPrompt}
            onChange={(event) => onChangeCustomPrompt(event.target.value)}
          />
          {customPrompt.trim() !== DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT && (
            <div className="rs-style-lock-custom-foot">
              <button
                type="button"
                className="rs-quiet rs-style-lock-reset"
                disabled={disabled}
                onClick={() => onChangeCustomPrompt(DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT)}
              >
                <RotateCcw size={12} aria-hidden="true" />
                填入暗黑国风4头身默认模板
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
