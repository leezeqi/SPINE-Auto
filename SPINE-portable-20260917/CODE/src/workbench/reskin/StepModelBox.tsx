import { Cpu, Settings2 } from 'lucide-react';
import {
  imagePixels,
  type ImageDetail,
  type ImageQuality,
  type ImageResolution,
  type ImageShape,
} from '../../domain/api-settings/imageDetail';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import { GenerationModelSourceSelect } from './ModelSourceSelect';
import { QUALITY_TEXT } from './reskinPrefs';

export type StepModelScope = 'design' | 'pose' | 'sheets' | 'repaint';

export type StepModelBoxProps = {
  scope: StepModelScope;
  layout?: 'stack' | 'inline';
  embedded?: boolean;
  models: readonly HostGenerationModelChoice[];
  model: HostGenerationModelChoice | null;
  modelId: string;
  modelsLoaded?: boolean;
  fake: boolean;
  detailOptions: { resolutions: ImageResolution[]; qualities: ImageQuality[] } | null;
  detail: ImageDetail;
  disabled?: boolean;
  pixelShape?: ImageShape;
  onPickModel: (id: string) => void;
  onPickDetail: (change: { resolution?: ImageResolution; quality?: ImageQuality }) => void;
  onOpenSettings?: () => void;
};

export function StepModelBox({
  scope,
  layout = 'stack',
  embedded = false,
  models,
  model,
  modelId,
  modelsLoaded = true,
  fake,
  detailOptions,
  detail,
  disabled = false,
  pixelShape = '1536x1024',
  onPickModel,
  onPickDetail,
  onOpenSettings,
}: StepModelBoxProps) {
  const showResolution = Boolean(!fake && model && detailOptions && detailOptions.resolutions.length > 0);
  const showQuality = Boolean(!fake && model && detailOptions && detailOptions.qualities.length > 0);
  const effectiveResolution = detail.resolution ?? detailOptions?.resolutions[0] ?? '2K';

  const modelControl = fake ? (
    <span className="rs-model">离线模拟模式</span>
  ) : !modelsLoaded && models.length === 0 ? (
    <span className="rs-model">正在加载模型…</span>
  ) : (
    <GenerationModelSourceSelect
      models={models}
      model={model}
      modelId={modelId}
      ariaLabel="生图模型"
      disabled={disabled}
      onPickModel={onPickModel}
      onOpenSettings={onOpenSettings}
    />
  );

  const detailControls = (
    <>
      {showResolution && model && detailOptions && (
        <label
          className="rs-detail"
          title={`输出像素：${imagePixels(model.remoteModelId, pixelShape, effectiveResolution)}`}
        >
          <span>画质</span>
          <select
            aria-label="画质"
            data-reskin-resolution
            data-reskin-step-resolution={scope}
            value={effectiveResolution}
            disabled={disabled || detailOptions.resolutions.length < 2}
            onChange={(event) => onPickDetail({ resolution: event.target.value as ImageResolution })}
          >
            {detailOptions.resolutions.map((entry) => (
              <option key={entry} value={entry}>{entry}</option>
            ))}
          </select>
        </label>
      )}
      {showQuality && model && detailOptions && (
        <label className="rs-detail" title="精细度越高越慢、费用越高">
          <span>精细度</span>
          <select
            aria-label="精细度"
            data-reskin-quality
            data-reskin-step-quality={scope}
            value={detail.quality}
            disabled={disabled}
            onChange={(event) => onPickDetail({ quality: event.target.value as ImageQuality })}
          >
            {detailOptions.qualities.map((entry) => (
              <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>
            ))}
          </select>
        </label>
      )}
    </>
  );

  const manageBtn = !fake && onOpenSettings ? (
    <button
      type="button"
      className="rs-link-btn rs-step-model-manage"
      onClick={onOpenSettings}
    >
      <Settings2 size={12} aria-hidden="true" />管理模型
    </button>
  ) : null;

  if (layout === 'inline') {
    return (
      <div
        className={`rs-step-model-box is-inline${embedded ? ' is-embedded' : ''}`}
        data-reskin-step-model={scope}
      >
        <span className="rs-step-model-title">
          <Cpu size={14} aria-hidden="true" />
          <strong>生图模型</strong>
        </span>
        <div className="rs-step-model-controls">
          {modelControl}
          {detailControls}
        </div>
        {manageBtn}
      </div>
    );
  }

  return (
    <div
      className={`rs-step-model-box is-stack${embedded ? ' is-embedded' : ' rs-side-card'}`}
      data-reskin-step-model={scope}
    >
      <div className="rs-step-model-head">
        <span className="rs-step-model-title">
          <Cpu size={13} aria-hidden="true" />
          <strong>生图模型</strong>
        </span>
        {manageBtn}
      </div>
      <div className="rs-step-model-controls">
        {modelControl}
        {detailControls}
      </div>
    </div>
  );
}
