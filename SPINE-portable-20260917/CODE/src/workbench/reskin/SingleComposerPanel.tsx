import type { RefObject } from 'react';
import { ArrowRight, Bird, ChevronDown, Cpu, Dna, FileImage, Ghost, ImagePlus, LoaderCircle, PawPrint, PersonStanding, Settings2, Sparkles, Sword, X, Zap } from 'lucide-react';
import { imagePixels, type ImageDetail, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import type {
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
} from '../../modules/reskin/core/contracts.ts';
import type { ReskinStylePresetId } from '../../modules/reskin/core/stylePresets.ts';
import type { CompanionAsset, CompanionKind, TemplateDnaV23 } from '../../modules/reskin/core/templateDna.ts';
import type { ReskinPromptPreviewItem } from '../../modules/reskin/promptPreview';
import type { DeletedTemplate, LibraryState, TemplateSummary } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import { VlmReviewingInlineStatus, type VlmReviewLiveProgress } from './GeneratingFeedback';
import { GenerationModelSourceSelect } from './ModelSourceSelect';
import { PromptPreviewBox, type PromptReviewImageMap, type VlmPromptActionGate } from './PromptPreviewBox';
import { StylePresetBox } from './StylePresetBox';
import { TemplatePicker } from './TemplatePicker';
import { firstImage, OWN_NAMES, QUALITY_TEXT, type OwnKind } from './reskinPrefs';

const COMPANION_KIND_LABELS: Record<CompanionKind, string> = {
  phantom_avatar: '守护魂体/法相',
  mount: '骑乘战马/坐骑',
  pet_bird: '伴生灵禽',
  floating_construct: '悬浮机关',
  pure_creature: '独立异兽',
};

const COMPANION_POLICY_CHOICES: ReadonlyArray<{ value: ReskinCompanionPolicy; label: string; tip: string }> = [
  { value: 'redesign', label: '全新重画', tip: '按新角色主题生成独立同姿势图并重画副主体' },
  { value: 'harmonize', label: '仅同调换色', tip: '保留副主体原造型，主色相自动跟随新角色' },
  { value: 'hide', label: '隐藏', tip: '在成品动画中隐藏该副主体槽位' },
];

function cleanUiLabel(raw: string): string {
  return raw.replace(/region|atlas|mesh/giu, '').replace(/\s+/gu, ' ').trim();
}

export function formatCompanionDisplayName(comp: Pick<CompanionAsset, 'kind' | 'label' | 'instances'>): string {
  const baseKind = COMPANION_KIND_LABELS[comp.kind] ?? '副主体';
  const cleaned = cleanUiLabel(comp.label);
  const hasDistinctChinese = Boolean(cleaned && /[\u4e00-\u9fff]/u.test(cleaned) && !baseKind.includes(cleaned));
  const title = hasDistinctChinese ? `${baseKind}（${cleaned}）` : baseKind;
  return comp.instances.length > 1 ? `${title}×${comp.instances.length}` : title;
}

function companionUploadCopy(kind: CompanionKind | null): { title: string; alt: string; hint: string } {
  switch (kind) {
    case 'phantom_avatar':
      return { title: '魂体参考图', alt: '魂体参考图', hint: '可选 · 不传随角色' };
    case 'mount':
      return { title: '坐骑参考图', alt: '坐骑参考图', hint: '可选 · 不传随角色' };
    case 'pet_bird':
      return { title: '灵禽参考图', alt: '灵禽参考图', hint: '可选 · 不传随角色' };
    case 'floating_construct':
      return { title: '机关参考图', alt: '机关参考图', hint: '可选 · 不传随角色' };
    case 'pure_creature':
      return { title: '伴生参考图', alt: '伴生参考图', hint: '可选 · 不传随角色' };
    default:
      return { title: '坐骑/魂体图', alt: '坐骑/魂体参考图', hint: '当前模板无坐骑/魂体' };
  }
}

function renderCompanionIcon(kind: CompanionKind | null, size = 19) {
  switch (kind) {
    case 'mount':
      return <PawPrint size={size} />;
    case 'pet_bird':
      return <Bird size={size} />;
    case 'floating_construct':
      return <Cpu size={size} />;
    default:
      return <Ghost size={size} />;
  }
}

export function SingleComposerPanel({
  templates,
  deletedTemplates,
  template,
  templateDna,
  templateId,
  library,
  referenceUrl,
  weaponUrl,
  companionUrl,
  extraCompanionUrls,
  canReshape,
  hasTemplateWeapons,
  hasTemplateEffectsOrCompanions,
  weaponPolicy,
  companionPolicies,
  sharedLRPolicy,
  harmonizeEffects,
  autoBudgetCap,
  budgetCapWarning,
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
  composerPromptGate = null,
  fileInput,
  weaponBox,
  weaponInput,
  companionBox,
  companionInput,
  ownBoxes,
  ownInputs,
  onChoosePicture,
  onRemovePicture,
  onChooseWeaponPicture,
  onRemoveWeaponPicture,
  onChooseCompanionPicture,
  onRemoveCompanionPicture,
  onWeaponPolicyChange,
  onCompanionPolicyChange,
  onSharedLRPolicyChange,
  onHarmonizeEffectsChange,
  onAutoBudgetCapChange,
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
  onPromptGateChange,
  onOpenSettings,
  onSubmitSingle,
}: {
  templates: TemplateSummary[];
  deletedTemplates: DeletedTemplate[];
  template: StaticTemplate | null;
  templateDna: TemplateDnaV23 | null;
  templateId: string;
  library: LibraryState | 'loading';
  referenceUrl: string;
  weaponUrl: string;
  companionUrl: string;
  extraCompanionUrls: Readonly<Record<string, string>>;
  canReshape: boolean;
  hasTemplateWeapons: boolean;
  hasTemplateEffectsOrCompanions: boolean;
  weaponPolicy: ReskinWeaponPolicy;
  companionPolicies: Readonly<Record<string, ReskinCompanionPolicy>>;
  sharedLRPolicy: ReskinSharedLrPolicy;
  harmonizeEffects: boolean;
  autoBudgetCap: number | null;
  budgetCapWarning?: string;
  effectiveReference?: Blob | null;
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
  composerPromptGate?: VlmPromptActionGate | null;
  fileInput: RefObject<HTMLInputElement | null>;
  weaponBox: RefObject<HTMLDivElement | null>;
  weaponInput: RefObject<HTMLInputElement | null>;
  companionBox: RefObject<HTMLDivElement | null>;
  companionInput: RefObject<HTMLInputElement | null>;
  ownBoxes: Record<OwnKind, RefObject<HTMLDivElement | null>>;
  ownInputs: Record<OwnKind, RefObject<HTMLInputElement | null>>;
  onChoosePicture: (file: Blob | null) => void;
  onRemovePicture: () => void;
  onChooseWeaponPicture: (file: Blob | null) => void;
  onRemoveWeaponPicture: () => void;
  onChooseCompanionPicture: (file: Blob | null, assetId?: string) => void;
  onRemoveCompanionPicture: (assetId?: string) => void;
  onWeaponPolicyChange: (policy: ReskinWeaponPolicy) => void;
  onCompanionPolicyChange: (assetId: string, policy: ReskinCompanionPolicy) => void;
  onSharedLRPolicyChange: (policy: ReskinSharedLrPolicy) => void;
  onHarmonizeEffectsChange: (enabled: boolean) => void;
  onAutoBudgetCapChange: (cap: number | null) => void;
  onSetDragging: (dragging: boolean) => void;
  onSkinNameChange: (val: string) => void;
  onPromptChange: (val: string) => void;
  onChooseOwn: (kind: OwnKind, file: Blob | null) => void;
  onRemoveOwn: (kind: OwnKind) => void;
  onPickTemplate: (id: string) => void;
  onPreviewTemplate: (entry: TemplateSummary) => void;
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
  onPromptGateChange?: (gate: VlmPromptActionGate | null) => void;
  onOpenSettings: () => void;
  onSubmitSingle: () => void;
}) {
  const hasOwnEarly = Boolean(own.design || own.pose);
  const needsPromptGen = Boolean(composerPromptGate && canStart && !submitting && !composerVlmProgress);
  const companions = templateDna?.companions ?? [];
  const primaryCompanion = companions[0] ?? null;
  const hasCompanions = companions.length > 0;
  const primaryCompCopy = companionUploadCopy(primaryCompanion?.kind ?? null);
  const sharedLrCount = templateDna?.sharedLrPairs.length ?? 0;
  const rigidWeaponUnitsCount = (templateDna?.weaponGroups ?? []).reduce(
    (sum, g) => sum + g.units.filter((u) => u.strategy === 'rigid_free_reshape').length,
    0,
  );
  const weaponDnaTag = !hasTemplateWeapons
    ? '无独立武器'
    : rigidWeaponUnitsCount > 1
      ? `刚性多武×${rigidWeaponUnitsCount}`
      : rigidWeaponUnitsCount === 1
        ? '刚性可换形'
        : '保原生形变重绘';

  return (
    <div className="rs-single-studio">
      <div className="rs-single-config">
        <section className="rs-studio-card">
          <div className="rs-card-title-row">
            <strong>1. 上传角色参考与补充说明</strong>
            <small>支持拖入或 Ctrl+V 粘贴</small>
          </div>

          <div className="rs-composer-uploads">
            <div className="rs-picture">
              {referenceUrl ? (
                <figure>
                  <img src={referenceUrl} alt="角色图" data-reskin-reference-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除角色图" disabled={submitting} onClick={onRemovePicture}>
                    <X size={13} />
                  </button>
                </figure>
              ) : (
                <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => fileInput.current?.click()}>
                  <ImagePlus size={20} />
                  <span>上传角色原画</span>
                  <small>PNG / JPG · 必选</small>
                </button>
              )}
              <input
                ref={fileInput}
                className="rs-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                tabIndex={-1}
                aria-label="上传角色图"
                data-reskin-reference-input
                disabled={submitting}
                onChange={(event) => { onChoosePicture(event.target.files?.[0] ?? null); event.target.value = ''; }}
              />
            </div>

            <div
              ref={weaponBox}
              className="rs-picture rs-picture-weapon"
              data-reskin-weapon-box
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onSetDragging(false);
                if (canReshape) onChooseWeaponPicture(firstImage(event.dataTransfer?.files));
              }}
            >
              {weaponUrl && canReshape ? (
                <figure>
                  <img src={weaponUrl} alt="武器图" data-reskin-weapon-preview />
                  <button type="button" className="rs-picture-remove" aria-label="移除武器图" disabled={submitting} onClick={onRemoveWeaponPicture}>
                    <X size={13} />
                  </button>
                </figure>
              ) : (
                <button
                  type="button"
                  className="rs-picture-empty"
                  disabled={submitting || !canReshape}
                  title={template && !canReshape ? '当前模板武器由多块拼接，这个模板的武器不能换形' : '不传用模板武器，也可在下方策略切换自动配武'}
                  onClick={() => weaponInput.current?.click()}
                >
                  <Sword size={19} />
                  <span>独立武器图</span>
                  <small>{template && !canReshape ? '这个模板的武器不能换形' : '可选 · 不传用模板武器'}</small>
                </button>
              )}
              <input
                ref={weaponInput}
                className="rs-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                tabIndex={-1}
                aria-label="上传武器图"
                data-reskin-weapon-input
                disabled={submitting || !canReshape}
                onChange={(event) => { onChooseWeaponPicture(event.target.files?.[0] ?? null); event.target.value = ''; }}
              />
            </div>

            <div
              ref={companionBox}
              className="rs-picture rs-picture-companion"
              data-reskin-companion-box
              onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
              onDrop={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onSetDragging(false);
                if (hasCompanions) onChooseCompanionPicture(firstImage(event.dataTransfer?.files), primaryCompanion?.assetId);
              }}
            >
              {companionUrl && hasCompanions ? (
                <figure>
                  <img src={companionUrl} alt={primaryCompCopy.alt} data-reskin-companion-preview />
                  <button
                    type="button"
                    className="rs-picture-remove"
                    aria-label="移除坐骑/魂体参考图"
                    disabled={submitting}
                    onClick={() => onRemoveCompanionPicture(primaryCompanion?.assetId)}
                  >
                    <X size={13} />
                  </button>
                </figure>
              ) : (
                <button
                  type="button"
                  className="rs-picture-empty"
                  disabled={submitting || !hasCompanions}
                  title={
                    !hasCompanions
                      ? (template && !templateDna ? '正在解析模板骨架…' : '当前模板没有独立的坐骑或魂体轨道')
                      : `可选上传${primaryCompCopy.title}；不传则按角色图风格自动重绘${formatCompanionDisplayName(primaryCompanion!)}`
                  }
                  onClick={() => companionInput.current?.click()}
                >
                  {renderCompanionIcon(primaryCompanion?.kind ?? null, 19)}
                  <span>{primaryCompCopy.title}</span>
                  <small>{template && !templateDna ? '正在解析骨架…' : primaryCompCopy.hint}</small>
                </button>
              )}
              <input
                ref={companionInput}
                className="rs-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                tabIndex={-1}
                aria-label="上传坐骑/魂体参考图"
                data-reskin-companion-input
                disabled={submitting || !hasCompanions}
                onChange={(event) => { onChooseCompanionPicture(event.target.files?.[0] ?? null, primaryCompanion?.assetId); event.target.value = ''; }}
              />
            </div>
          </div>

          {companions.length > 1 && (
            <div className="rs-extra-companions" data-reskin-extra-companions>
              {companions.slice(1).map((comp) => {
                const url = extraCompanionUrls[comp.assetId] ?? '';
                const title = formatCompanionDisplayName(comp);
                return (
                  <div
                    key={comp.assetId}
                    className="rs-picture rs-picture-small"
                    data-reskin-extra-companion-box={comp.assetId}
                    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
                    onDrop={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onSetDragging(false);
                      onChooseCompanionPicture(firstImage(event.dataTransfer?.files), comp.assetId);
                    }}
                  >
                    {url ? (
                      <figure>
                        <img src={url} alt={`${title}参考图`} data-reskin-extra-companion-preview={comp.assetId} />
                        <button
                          type="button"
                          className="rs-picture-remove"
                          aria-label={`移除${title}参考图`}
                          disabled={submitting}
                          onClick={() => onRemoveCompanionPicture(comp.assetId)}
                        >
                          <X size={12} />
                        </button>
                      </figure>
                    ) : (
                      <label className={`rs-picture-empty${submitting ? ' is-disabled' : ''}`}>
                        {renderCompanionIcon(comp.kind, 15)}
                        <span>{title}参考图</span>
                        <input
                          className="rs-file"
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          tabIndex={-1}
                          aria-label={`上传${title}参考图`}
                          data-reskin-extra-companion-input={comp.assetId}
                          disabled={submitting}
                          onChange={(event) => { onChooseCompanionPicture(event.target.files?.[0] ?? null, comp.assetId); event.target.value = ''; }}
                        />
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="rs-skin-name-row">
            <input
              type="text"
              maxLength={60}
              aria-label="皮肤名称"
              data-reskin-skin-name
              disabled={submitting}
              placeholder="皮肤名称（可选，如：冰霜皮肤 · 自动带入导出文件名）"
              value={skinName}
              onChange={(event) => onSkinNameChange(event.target.value)}
            />
          </div>

          <div className="rs-composer-text">
            <textarea
              value={prompt}
              disabled={submitting}
              maxLength={500}
              rows={2}
              aria-label="补充说明"
              data-reskin-prompt-input="single-composer"
              placeholder="一句话强调细节（可选），如：保留银灰长发与腰间红符牌"
              onChange={(event) => onPromptChange(event.target.value)}
            />
          </div>

          <details className="rs-fold-box" data-reskin-own-early open={hasOwnEarly || undefined}>
            <summary>
              <span>已有三视图 / 同姿势图（可选，跳过对应生成）</span>
              {hasOwnEarly && <em className="rs-fold-badge">已上传</em>}
              <ChevronDown size={14} className="rs-fold-chevron" aria-hidden="true" />
            </summary>
            <div className="rs-fold-content">
              <div className="rs-own-boxes">
                {(['design', 'pose'] as const).map((kind) => (
                  <div
                    key={kind}
                    ref={ownBoxes[kind]}
                    className="rs-picture rs-picture-small"
                    data-reskin-own={kind}
                    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
                    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); onSetDragging(false); onChooseOwn(kind, firstImage(event.dataTransfer?.files)); }}
                  >
                    {ownUrls[kind] ? (
                      <figure>
                        <img src={ownUrls[kind]} alt={OWN_NAMES[kind]} data-reskin-own-preview={kind} />
                        <button type="button" className="rs-picture-remove" aria-label={`移除${OWN_NAMES[kind]}`} disabled={submitting} onClick={() => onRemoveOwn(kind)}>
                          <X size={12} />
                        </button>
                      </figure>
                    ) : (
                      <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => ownInputs[kind].current?.click()}>
                        {kind === 'design' ? <FileImage size={15} /> : <PersonStanding size={15} />}
                        <span>{OWN_NAMES[kind]}</span>
                      </button>
                    )}
                    <input
                      ref={ownInputs[kind]}
                      className="rs-file"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      tabIndex={-1}
                      aria-label={`上传${OWN_NAMES[kind]}`}
                      data-reskin-own-input={kind}
                      disabled={submitting}
                      onChange={(event) => { onChooseOwn(kind, event.target.files?.[0] ?? null); event.target.value = ''; }}
                    />
                  </div>
                ))}
              </div>
            </div>
          </details>
        </section>

        <section className="rs-studio-card">
          <div className="rs-card-title-row">
            <strong>2. 模型与生成策略</strong>
            {!fake && (
              <button type="button" className="rs-link-btn" onClick={onOpenSettings}>
                <Settings2 size={12} />管理模型
              </button>
            )}
          </div>

          <div className="rs-composer-options">
            {fake ? (
              <span className="rs-model">离线模拟模式</span>
            ) : (
              <GenerationModelSourceSelect
                models={models}
                model={model}
                modelId={modelId}
                ariaLabel="生图模型"
                disabled={submitting}
                onPickModel={onPickModel}
                onOpenSettings={onOpenSettings}
              />
            )}

            {model && detailOptions && (
              <label className="rs-detail" title={`输出像素：${imagePixels(model.remoteModelId, '1536x1024', detail.resolution ?? detailOptions.resolutions[0] ?? '2K')}`}>
                <span>画质</span>
                <select
                  aria-label="画质"
                  data-reskin-resolution
                  value={detail.resolution}
                  disabled={submitting || detailOptions.resolutions.length < 2}
                  onChange={(event) => onPickDetail({ resolution: event.target.value as ImageResolution })}
                >
                  {detailOptions.resolutions.map((entry) => (
                    <option key={entry} value={entry}>{entry}</option>
                  ))}
                </select>
              </label>
            )}

            {model && detailOptions && detailOptions.qualities.length > 0 && (
              <label className="rs-detail" title="精细度越高越慢、费用越高">
                <span>精细度</span>
                <select
                  aria-label="精细度"
                  data-reskin-quality
                  value={detail.quality}
                  disabled={submitting}
                  onChange={(event) => onPickDetail({ quality: event.target.value as ImageQuality })}
                >
                  {detailOptions.qualities.map((entry) => (
                    <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <div className="rs-mode-row">
            <span>生成模式</span>
            <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-part-mode>
              <button
                type="button"
                aria-pressed={partMode === 'free'}
                disabled={submitting}
                title="1:1 原槽位完整自由重画，还原新角色造型并自适应外推骨骼权重"
                onClick={() => onPartModeChange('free')}
              >
                按皮肤全新生成
              </button>
              <button
                type="button"
                aria-pressed={partMode === 'template'}
                disabled={submitting}
                title="严格贴合原模板轮廓，仅换配色、材质与头部"
                onClick={() => onPartModeChange('template')}
              >
                沿用模板轮廓
              </button>
            </div>
          </div>

          <StylePresetBox
            scope="single-composer"
            compact
            presetId={stylePresetId}
            customPrompt={customStylePrompt}
            disabled={submitting}
            onChangePreset={onPickStylePreset}
            onChangeCustomPrompt={onChangeCustomStylePrompt}
          />

          {template && (
            <div className="rs-strategy-card" data-reskin-dna-strategy>
              <div className="rs-strategy-head">
                <span className="rs-strategy-title">
                  <Dna size={14} aria-hidden="true" />
                  <strong>模板专属换皮策略（DNA 自动识别）</strong>
                </span>
                <em className="rs-strategy-pill is-accent">
                  {!templateDna
                    ? '正在解析骨架…'
                    : companions.length > 0
                      ? `主副共 ${1 + companions.length} 轨`
                      : '单主体骨架'}
                </em>
              </div>

              {companions.length > 0 && (
                <div className="rs-strategy-companions">
                  {companions.map((comp, compIdx) => {
                    const currentPolicy = companionPolicies[comp.assetId] ?? comp.defaultPolicy;
                    const displayTitle = formatCompanionDisplayName(comp);
                    const hasCompRef = compIdx === 0 ? Boolean(companionUrl) : Boolean(extraCompanionUrls[comp.assetId]);
                    return (
                      <div key={comp.assetId} className="rs-strategy-comp-item" data-reskin-companion-row={comp.assetId}>
                        <span className="rs-strategy-label">
                          <span>{displayTitle}</span>
                          <em className="rs-strategy-pill">{comp.activeRegions.length} 件</em>
                          {comp.activation.presenceMode === 'skill_summoned' && (
                            <em className="rs-strategy-pill is-accent">技能召唤</em>
                          )}
                          {hasCompRef && (
                            <em className="rs-strategy-pill is-accent">独立参考图</em>
                          )}
                        </span>
                        <div
                          className="rs-segment rs-strategy-comp-seg"
                          role="group"
                          aria-label={`${displayTitle}处理策略`}
                          data-reskin-companion-policy={comp.assetId}
                        >
                          {COMPANION_POLICY_CHOICES.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={currentPolicy === opt.value}
                              disabled={submitting}
                              title={opt.tip}
                              onClick={() => onCompanionPolicyChange(comp.assetId, opt.value)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        {hasCompRef && currentPolicy !== 'redesign' && (
                          <p className="rs-strategy-hint is-full-row">
                            已上传独立参考图，当前为「{currentPolicy === 'harmonize' ? '仅同调换色' : '隐藏'}」不会按参考图重画；
                            <button
                              type="button"
                              className="rs-link-btn"
                              disabled={submitting}
                              onClick={() => onCompanionPolicyChange(comp.assetId, 'redesign')}
                            >
                              切为全新重画
                            </button>
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="rs-strategy-row">
                <span className="rs-strategy-label">
                  <span>武器策略</span>
                  <em className="rs-strategy-pill">{weaponDnaTag}</em>
                </span>
                <select
                  className="rs-strategy-select"
                  aria-label="武器处理策略"
                  data-reskin-weapon-policy
                  value={weaponPolicy}
                  disabled={submitting || !hasTemplateWeapons}
                  onChange={(event) => {
                    const next = event.target.value as ReskinWeaponPolicy;
                    onWeaponPolicyChange(next);
                    if (next === 'custom_ref' && !weaponUrl && canReshape) {
                      weaponInput.current?.click();
                    }
                  }}
                >
                  <option value="custom_ref" disabled={!canReshape}>上传参考武器</option>
                  <option value="auto_theme" disabled={!hasTemplateWeapons}>按新角色自动配武</option>
                  <option value="keep_original">保留原版武器</option>
                  <option value="hide" disabled={!hasTemplateWeapons}>隐藏武器</option>
                </select>
              </div>

              {weaponPolicy === 'custom_ref' && !weaponUrl && canReshape && (
                <p className="rs-strategy-hint">
                  尚未上传独立武器图，提交时将保留原版武器；
                  <button type="button" className="rs-link-btn" disabled={submitting} onClick={() => weaponInput.current?.click()}>
                    点此上传参考武器
                  </button>
                </p>
              )}

              {(sharedLrCount > 0 || hasTemplateEffectsOrCompanions) && (
                <div className="rs-strategy-toggles">
                  {sharedLrCount > 0 && (
                    <label className="rs-design-toggle">
                      <input
                        type="checkbox"
                        data-reskin-shared-lr-toggle
                        checked={sharedLRPolicy === 'auto_dna'}
                        disabled={submitting}
                        onChange={(event) => onSharedLRPolicyChange(event.target.checked ? 'auto_dna' : 'force_symmetric_reuse')}
                      />
                      <span>左右共用部件独立生成（避免顺拐镜像 · {sharedLrCount} 对）</span>
                    </label>
                  )}
                  {hasTemplateEffectsOrCompanions && (
                    <label className="rs-design-toggle">
                      <input
                        type="checkbox"
                        data-reskin-harmonize-effects-toggle
                        checked={harmonizeEffects}
                        disabled={submitting}
                        onChange={(event) => onHarmonizeEffectsChange(event.target.checked)}
                      />
                      <span>特效序列帧主色自动同调</span>
                    </label>
                  )}
                </div>
              )}

              <label className="rs-strategy-budget-row">
                <span>单任务自动请求上限（可选）</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  step={1}
                  className="rs-strategy-budget-input"
                  aria-label="单任务自动请求上限"
                  data-reskin-auto-budget-cap
                  placeholder="不设上限"
                  disabled={submitting}
                  value={autoBudgetCap ?? ''}
                  onChange={(event) => {
                    const raw = event.target.value.trim();
                    if (!raw) {
                      onAutoBudgetCapChange(null);
                      return;
                    }
                    const parsed = Math.floor(Number(raw));
                    onAutoBudgetCapChange(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
                  }}
                />
              </label>

              {budgetCapWarning && (
                <p className="rs-strategy-hint is-warn" role="status">{budgetCapWarning}</p>
              )}
            </div>
          )}

          <div className="rs-toggle-stack">
            <label className="rs-design-toggle">
              <input
                type="checkbox"
                data-reskin-design-toggle
                checked={withDesign}
                disabled={submitting}
                onChange={(event) => onWithDesignChange(event.target.checked)}
              />
              <span>先生成三视图和同姿势图（推荐 · 结构与还原度最稳）</span>
            </label>
            <label className="rs-design-toggle rs-auto-toggle">
              <input
                type="checkbox"
                data-reskin-auto-toggle
                checked={autoAdvance}
                disabled={submitting}
                onChange={(event) => onToggleAutoAdvance(event.target.checked)}
              />
              <Zap size={13} aria-hidden="true" />
              <span>自动直出到动画预览（后台自动推进，跑完统一微调）</span>
            </label>
          </div>
        </section>

        <PromptPreviewBox
          ownerKey={composerOverrideScope}
          scope="single-composer"
          compact
          items={composerPromptPreview.items}
          overrides={composerOverrides}
          onChangeOverride={onUpdateComposerOverride}
          reviewImages={composerReviewImages}
          onReviewProgressChange={onReviewProgressChange}
          onPromptGateChange={onPromptGateChange}
          disabled={submitting}
          heading="即将发送的提示词"
        />

        <div className="rs-composer-bar">
          {composerVlmProgress ? (
            <VlmReviewingInlineStatus progress={composerVlmProgress} />
          ) : (
            <p className="rs-cost">{singleCostText}</p>
          )}
          {needsSetup ? (
            <button type="button" className="rs-send rs-send-full" onClick={onOpenSettings}>
              先配置模型接口
            </button>
          ) : (
            <button
              type="button"
              className={needsPromptGen ? 'rs-send rs-send-full is-prompt-gen' : 'rs-send rs-send-full'}
              data-generating={submitting || undefined}
              data-reskin-prompt-gate={needsPromptGen ? 'single-composer' : undefined}
              disabled={!canStart || Boolean(composerVlmProgress)}
              onClick={() => {
                if (needsPromptGen) {
                  composerPromptGate?.generatePrompt();
                } else {
                  onSubmitSingle();
                }
              }}
            >
              {submitting ? (
                <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在加入队列…</>
              ) : composerVlmProgress ? (
                <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
              ) : needsPromptGen ? (
                <><Sparkles size={16} aria-hidden="true" />生成提示词</>
              ) : (
                <>{singleStartLabel}<ArrowRight size={16} /></>
              )}
            </button>
          )}
        </div>
      </div>

      <div className="rs-single-gallery">
        <TemplatePicker
          templates={templates}
          deleted={deletedTemplates}
          selectedId={templateId}
          busy={submitting}
          loaded={library !== 'loading'}
          onPick={onPickTemplate}
          onPreview={onPreviewTemplate}
          onUpload={onOpenUpload}
          onRestore={onRestoreTemplate}
        />
      </div>
    </div>
  );
}
