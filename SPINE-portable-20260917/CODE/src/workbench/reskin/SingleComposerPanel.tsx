import type { RefObject } from 'react';
import { ArrowUp, FileImage, ImagePlus, LoaderCircle, PersonStanding, Sword, X, Zap } from 'lucide-react';
import { imagePixels, type ImageDetail, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import type { ReskinStylePresetId } from '../../modules/reskin/core/stylePresets.ts';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import type { DeletedTemplate, LibraryState } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import { VlmReviewingInlineStatus, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { PromptPreviewBox, type PromptReviewImageMap } from './PromptPreviewBox';
import { StylePresetBox } from './StylePresetBox';
import { TemplatePicker } from './TemplatePicker';
import { firstImage, OWN_NAMES, QUALITY_TEXT, type OwnKind } from './reskinPrefs';

export function SingleComposerPanel({
  templates,
  deletedTemplates,
  template,
  templateId,
  library,
  referenceUrl,
  weaponUrl,
  canReshape,
  effectiveReference,
  skinName,
  prompt,
  own,
  ownUrls,
  models,
  model,
  modelId,
  fake,
  needsSetup,
  detailOptions,
  detail,
  withDesign,
  partMode,
  stylePresetId,
  customStylePrompt,
  autoAdvance,
  submitting,
  canStart,
  singleCostText,
  singleStartLabel,
  composerOverrideScope,
  composerPromptPreview,
  composerOverrides,
  composerReviewImages,
  composerVlmProgress,
  fileInput,
  weaponBox,
  weaponInput,
  ownBoxes,
  ownInputs,
  onChoosePicture,
  onRemovePicture,
  onChooseWeaponPicture,
  onRemoveWeaponPicture,
  onSetDragging,
  onSkinNameChange,
  onPromptChange,
  onChooseOwn,
  onRemoveOwn,
  onPickTemplate,
  onPreviewTemplate,
  onOpenUpload,
  onRestoreTemplate,
  onPickModel,
  onPickDetail,
  onWithDesignChange,
  onToggleAutoAdvance,
  onPartModeChange,
  onPickStylePreset,
  onChangeCustomStylePrompt,
  onUpdateComposerOverride,
  onReviewProgressChange,
  onOpenSettings,
  onSubmitSingle,
}: {
  templates: StaticTemplate[];
  deletedTemplates: DeletedTemplate[];
  template: StaticTemplate | null;
  templateId: string;
  library: LibraryState | 'loading';
  referenceUrl: string;
  weaponUrl: string;
  canReshape: boolean;
  effectiveReference: Blob | null;
  skinName: string;
  prompt: string;
  own: Record<OwnKind, Blob | null>;
  ownUrls: Record<OwnKind, string>;
  models: HostGenerationModelChoice[];
  model: HostGenerationModelChoice | null;
  modelId: string;
  fake: boolean;
  needsSetup: boolean;
  detailOptions: { resolutions: ImageResolution[]; qualities: ImageQuality[] } | null;
  detail: ImageDetail;
  withDesign: boolean;
  partMode: ReskinPartMode;
  stylePresetId: ReskinStylePresetId;
  customStylePrompt: string;
  autoAdvance: boolean;
  submitting: boolean;
  canStart: boolean;
  singleCostText: string;
  singleStartLabel: string;
  composerOverrideScope: string;
  composerPromptPreview: { immediateSend: boolean; items: readonly ReskinPromptPreviewItem[] };
  composerOverrides: Readonly<Record<string, string>>;
  composerReviewImages: PromptReviewImageMap;
  composerVlmProgress: VlmReviewLiveProgress | null;
  fileInput: RefObject<HTMLInputElement | null>;
  weaponBox: RefObject<HTMLDivElement | null>;
  weaponInput: RefObject<HTMLInputElement | null>;
  ownBoxes: Record<OwnKind, RefObject<HTMLDivElement | null>>;
  ownInputs: Record<OwnKind, RefObject<HTMLInputElement | null>>;
  onChoosePicture: (file: Blob | null) => void;
  onRemovePicture: () => void;
  onChooseWeaponPicture: (file: Blob | null) => void;
  onRemoveWeaponPicture: () => void;
  onSetDragging: (dragging: boolean) => void;
  onSkinNameChange: (val: string) => void;
  onPromptChange: (val: string) => void;
  onChooseOwn: (kind: OwnKind, file: Blob | null) => void;
  onRemoveOwn: (kind: OwnKind) => void;
  onPickTemplate: (id: string) => void;
  onPreviewTemplate: (entry: StaticTemplate) => void;
  onOpenUpload: () => void;
  onRestoreTemplate: (entry: DeletedTemplate) => void;
  onPickModel: (id: string) => void;
  onPickDetail: (change: { resolution?: ImageResolution; quality?: ImageQuality }) => void;
  onWithDesignChange: (checked: boolean) => void;
  onToggleAutoAdvance: (checked: boolean) => void;
  onPartModeChange: (mode: ReskinPartMode) => void;
  onPickStylePreset: (preset: ReskinStylePresetId) => void;
  onChangeCustomStylePrompt: (text: string) => void;
  onUpdateComposerOverride: (slotKey: string, next: string | null) => void;
  onReviewProgressChange: (progress: VlmReviewLiveProgress | null) => void;
  onOpenSettings: () => void;
  onSubmitSingle: () => void;
}) {
  return (
    <>
      <div className="rs-composer-body">
        <div className="rs-composer-main">
          <div className="rs-composer-uploads">
            <div className="rs-picture">
              {referenceUrl
                ? <figure><img src={referenceUrl} alt="角色图" data-reskin-reference-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除角色图" disabled={submitting} onClick={onRemovePicture}><X size={14} /></button></figure>
                : <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => fileInput.current?.click()}><ImagePlus size={20} /><span>角色图</span></button>}
              <input ref={fileInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传角色图" data-reskin-reference-input disabled={submitting}
                onChange={(event) => { onChoosePicture(event.target.files?.[0] ?? null); event.target.value = ''; }} />
            </div>
            <div ref={weaponBox} className="rs-picture rs-picture-weapon" data-reskin-weapon-box
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); if (canReshape) onChooseWeaponPicture(firstImage(event.dataTransfer?.files)); }}>
              {weaponUrl && canReshape
                ? <figure><img src={weaponUrl} alt="武器图" data-reskin-weapon-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除武器图" disabled={submitting} onClick={onRemoveWeaponPicture}><X size={14} /></button></figure>
                : <button type="button" className="rs-picture-empty" disabled={submitting || !canReshape} title={template && !canReshape ? '这个模板的武器不能换形' : '不传时默认直接沿用模板原版武器'} onClick={() => weaponInput.current?.click()}><Sword size={18} /><span>武器图（可选）</span>{canReshape && <small>不传用模板武器</small>}</button>}
              <input ref={weaponInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传武器图" data-reskin-weapon-input disabled={submitting || !canReshape}
                onChange={(event) => { onChooseWeaponPicture(event.target.files?.[0] ?? null); event.target.value = ''; }} />
              {template && !canReshape && <small className="rs-picture-note">这个模板的武器不能换形</small>}
            </div>
          </div>
          <div className="rs-skin-name-row">
            <input
              type="text"
              maxLength={60}
              aria-label="皮肤名称"
              data-reskin-skin-name
              disabled={submitting}
              placeholder="皮肤名称（可选，如：冰霜皮肤；多套并行时方便区分）"
              value={skinName}
              onChange={(event) => onSkinNameChange(event.target.value)}
            />
          </div>
          <div className="rs-composer-text">
            <p className="rs-drop-hint">{effectiveReference ? '图片已放好。想强调的细节可以写在下面；提交后可直接换图或换模板继续并行。' : '拖入角色图（或直接在下方放入已有三视图/同姿势图），Ctrl+V 粘贴或点上方上传（PNG/JPG，20 MB 内）。'}</p>
            <textarea value={prompt} disabled={submitting} maxLength={500} rows={2} aria-label="补充说明" data-reskin-prompt-input="single-composer" placeholder="补充说明（可以不填），比如：保留银灰长发和红色披帛" onChange={(event) => onPromptChange(event.target.value)} />
          </div>
        </div>

        <div className="rs-own-early" data-reskin-own-early>
          <div className="rs-own-boxes">
            {(['design', 'pose'] as const).map((kind) => <div key={kind} ref={ownBoxes[kind]} className="rs-picture rs-picture-small" data-reskin-own={kind}
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); onChooseOwn(kind, firstImage(event.dataTransfer?.files)); }}>
              {ownUrls[kind]
                ? <figure><img src={ownUrls[kind]} alt={OWN_NAMES[kind]} data-reskin-own-preview={kind} />
                  <button type="button" className="rs-picture-remove" aria-label={`移除${OWN_NAMES[kind]}`} disabled={submitting} onClick={() => onRemoveOwn(kind)}><X size={14} /></button></figure>
                : <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => ownInputs[kind].current?.click()}>{kind === 'design' ? <FileImage size={16} /> : <PersonStanding size={16} />}<span>{OWN_NAMES[kind]}</span><small>可选</small></button>}
              <input ref={ownInputs[kind]} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label={`上传${OWN_NAMES[kind]}`} data-reskin-own-input={kind} disabled={submitting}
                onChange={(event) => { onChooseOwn(kind, event.target.files?.[0] ?? null); event.target.value = ''; }} />
            </div>)}
          </div>
          <p className="rs-own-hint">{own.design && own.pose
            ? '已放三视图和同姿势图，将直接使用它们排部件版，不再重新生成（省 2 次请求）。'
            : own.pose
              ? '已放同姿势图，将直接使用它排部件版，不再重新生成三视图和同姿势图（省 2 次请求）。'
              : own.design && withDesign
                ? '已放三视图，将跳过三视图生成，直接生成同姿势图（省 1 次请求）。'
                : own.design
                  ? '已放三视图，将直接使用它排部件版，不再重新生成。'
                  : '已有三视图或同姿势图可直接放这里——传了就跳过对应生成，不浪费算力。'}</p>
        </div>

        <TemplatePicker templates={templates} deleted={deletedTemplates} selectedId={templateId} busy={submitting} loaded={library !== 'loading'} onPick={onPickTemplate} onPreview={onPreviewTemplate} onUpload={onOpenUpload} onRestore={onRestoreTemplate} />

        <div className="rs-composer-settings">
          <div className="rs-composer-options">
            {fake ? <span className="rs-model">离线模拟</span>
              : models.length > 1 ? <select className="rs-model" aria-label="生图模型" value={modelId} disabled={submitting} onChange={(event) => onPickModel(event.target.value)}>{models.map((entry) => <option key={entry.id} value={entry.id}>{models.some((other) => other.providerId !== entry.providerId) ? entry.label || entry.modelName : entry.modelName}</option>)}</select>
                : model ? <span className="rs-model">{model.modelName}</span> : null}
            {model && detailOptions && <label className="rs-detail" title={detailOptions.resolutions.length > 1 ? '模型画出来的图有多大。越大越清楚，也越慢、越贵' : '这个模型只有这一档'}>画质
              <select aria-label="画质" data-reskin-resolution value={detail.resolution} disabled={submitting || detailOptions.resolutions.length < 2} onChange={(event) => onPickDetail({ resolution: event.target.value as ImageResolution })}>
                {detailOptions.resolutions.map((entry) => <option key={entry} value={entry}>{entry}（{imagePixels(model.remoteModelId, '1536x1024', entry).replace('x', '×')}）</option>)}
              </select></label>}
            {model && detailOptions && detailOptions.qualities.length > 0 && <label className="rs-detail" title="模型画得有多细。越高越慢、越贵">精细度
              <select aria-label="精细度" data-reskin-quality value={detail.quality} disabled={submitting} onChange={(event) => onPickDetail({ quality: event.target.value as ImageQuality })}>
                {detailOptions.qualities.map((entry) => <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>)}
              </select></label>}
            {model && !detailOptions && <span className="rs-detail-note" data-reskin-detail-note>重启一次工作台就能选画质，现在还是 1K</span>}
            <label className="rs-design-toggle"><input type="checkbox" data-reskin-design-toggle checked={withDesign} disabled={submitting} onChange={(event) => onWithDesignChange(event.target.checked)} />{own.pose ? '先生成三视图和同姿势图（已上传同姿势图，将自动跳过）' : own.design ? '先生成三视图和同姿势图（已上传三视图，仅生成同姿势图，多 1 次请求）' : '先生成三视图和同姿势图（推荐，多 2 次请求）'}</label>
            <label className="rs-design-toggle rs-auto-toggle"><input type="checkbox" data-reskin-auto-toggle checked={autoAdvance} disabled={submitting} onChange={(event) => onToggleAutoAdvance(event.target.checked)} /><Zap size={13} aria-hidden="true" /><span>自动直出到贴回预览（中间免确认，跑完统一微调）</span></label>
          </div>
          <div className="rs-mode-row">
            <span>部件生成方式</span>
            <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-part-mode>
              <button type="button" aria-pressed={partMode === 'template'} disabled={submitting} onClick={() => onPartModeChange('template')}>沿用模板轮廓</button>
              <button type="button" aria-pressed={partMode === 'free'} disabled={submitting} onClick={() => onPartModeChange('free')}>按皮肤全新生成</button>
            </div>
            <small className="rs-mode-hint">{partMode === 'free'
              ? `1:1 原槽位完整部件自由生成：按模板原姿势图对齐动作与朝向 → 每个原模板部件留足防裁切边距独立完整重画（不增删野生部件）→ 自适应外推原骨骼权重贴回全部动作。${detail.resolution === '1K' ? '（强烈建议上方画质选 2K，避免小槽位细节拥挤）' : ''}`
              : '严格贴合模板轮廓：只换颜色、花纹和材质（头部除外），手型和衣服轮廓跟模板一致，动画最稳。'}</small>
          </div>
          <StylePresetBox
            scope="single-composer"
            presetId={stylePresetId}
            customPrompt={customStylePrompt}
            disabled={submitting}
            onChangePreset={onPickStylePreset}
            onChangeCustomPrompt={onChangeCustomStylePrompt}
          />
        </div>

        <PromptPreviewBox
          ownerKey={composerOverrideScope}
          scope="single-composer"
          compact
          items={composerPromptPreview.items}
          overrides={composerOverrides}
          onChangeOverride={onUpdateComposerOverride}
          reviewImages={composerReviewImages}
          onReviewProgressChange={onReviewProgressChange}
          disabled={submitting}
          heading={composerPromptPreview.immediateSend
            ? (autoAdvance ? '自动直出各步即将发送的提示词' : '本次开始即将发送给生图模型的提示词')
            : '排好部件版后即将发送给生图模型的提示词'}
          emptyHint="先选择一个模板，这里会实时显示并可直接编辑即将发送给生图模型的完整中文提示词"
        />
      </div>

      <div className="rs-composer-bar">
        {composerVlmProgress ? <VlmReviewingInlineStatus progress={composerVlmProgress} /> : <p className="rs-cost">{singleCostText}</p>}
        {needsSetup
          ? <button type="button" className="rs-send rs-send-full" onClick={onOpenSettings}>先配置接口</button>
          : <button type="button" className="rs-send rs-send-full" data-generating={submitting || undefined} disabled={!canStart || Boolean(composerVlmProgress)} onClick={onSubmitSingle}>
            {submitting
              ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在加入队列…</>
              : composerVlmProgress
                ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿优化中，请稍候…</>
                : <>{singleStartLabel}<ArrowUp size={16} /></>}
          </button>}
      </div>
    </>
  );
}
