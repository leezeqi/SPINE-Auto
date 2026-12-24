import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ArrowUp, CopyPlus, ImagePlus, LoaderCircle, Sword, Trash2, X, Zap } from 'lucide-react';
import type { ImageDetail, ImageQuality, ImageResolution } from '../../domain/api-settings/imageDetail';
import { imagePixels } from '../../domain/api-settings/imageDetail';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import type { ReskinPartMode } from '../../modules/reskin/core/contracts.ts';
import type { ReskinStylePresetId } from '../../modules/reskin/core/stylePresets.ts';
import { skinNameFromFile } from '../../modules/reskin/messages';
import { buildComposerPromptPreviews } from '../../modules/reskin/promptPreview';
import { canReshapeWeaponInMode, estimateFirstGenerationSheets, firstGenerationRequests, firstGenerationSkippedWeapons } from '../../modules/reskin/requestPlan';
import { templateLabel } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import { PromptPreviewBox } from './PromptPreviewBox';
import { StylePresetBox } from './StylePresetBox';
import { VlmReviewingInlineStatus, type VlmReviewLiveProgress } from './GeneratingFeedback';

export type BatchDraftItem = {
  id: string;
  templateId: string;
  reference: Blob;
  referenceUrl: string;
  skinName: string;
  weaponPicture: Blob | null;
  weaponUrl: string;
  prompt: string;
  promptOverrides?: Record<string, string>;
};

type DetailOptions = { resolutions: ImageResolution[]; qualities: ImageQuality[] } | null;

type Props = {
  templates: StaticTemplate[];
  defaultTemplateId: string;
  onDefaultTemplateChange: (templateId: string) => void;
  models: HostGenerationModelChoice[];
  model: HostGenerationModelChoice | null;
  modelId: string;
  fake: boolean;
  needsSetup: boolean;
  detailOptions: DetailOptions;
  detail: ImageDetail;
  withDesign: boolean;
  partMode: ReskinPartMode;
  stylePresetId: ReskinStylePresetId;
  customStylePrompt: string;
  autoAdvance: boolean;
  maxConcurrency: number;
  submitting: boolean;
  onPickModel: (id: string) => void;
  onPickDetail: (change: { resolution?: ImageResolution; quality?: ImageQuality }) => void;
  onWithDesignChange: (checked: boolean) => void;
  onPartModeChange: (mode: ReskinPartMode) => void;
  onStylePresetChange: (presetId: ReskinStylePresetId) => void;
  onCustomStylePromptChange: (text: string) => void;
  onAutoAdvanceChange: (checked: boolean) => void;
  onOpenSettings: () => void;
  onSubmitBatch: (items: Array<{
    template: StaticTemplate;
    reference: Blob;
    weaponPicture: Blob | null;
    skinName: string;
    prompt: string;
    customPrompts?: Readonly<Record<string, string>>;
  }>) => Promise<boolean>;
};

const QUALITY_TEXT: Record<ImageQuality, string> = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

function makeId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `b-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function BatchComposer({
  templates, defaultTemplateId, onDefaultTemplateChange,
  models, model, modelId, fake, needsSetup, detailOptions, detail,
  withDesign, partMode, stylePresetId, customStylePrompt, autoAdvance, maxConcurrency, submitting,
  onPickModel, onPickDetail, onWithDesignChange, onPartModeChange,
  onStylePresetChange, onCustomStylePromptChange, onAutoAdvanceChange,
  onOpenSettings, onSubmitBatch,
}: Props) {
  const [items, setItems] = useState<BatchDraftItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [previewItemId, setPreviewItemId] = useState('');
  const multiInput = useRef<HTMLInputElement>(null);
  const weaponInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => () => {
    for (const item of itemsRef.current) {
      if (item.referenceUrl) URL.revokeObjectURL(item.referenceUrl);
      if (item.weaponUrl) URL.revokeObjectURL(item.weaponUrl);
    }
  }, []);

  const templateMap = useMemo(() => new Map(templates.map((tpl) => [tpl.templateId, tpl])), [templates]);
  const fallbackTemplateId = defaultTemplateId || templates[0]?.templateId || '';

  const addFiles = (files: FileList | File[] | null | undefined) => {
    const list = [...(files ?? [])].filter((file) => file.type.startsWith('image/'));
    if (!list.length) return;
    const targetTemplateId = fallbackTemplateId;
    setItems((prev) => [
      ...prev,
      ...list.map((file) => ({
        id: makeId(),
        templateId: targetTemplateId,
        reference: file,
        referenceUrl: URL.createObjectURL(file),
        skinName: skinNameFromFile(file),
        weaponPicture: null,
        weaponUrl: '',
        prompt: '',
      })),
    ]);
  };

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
      if (!files.length) return;
      event.preventDefault();
      addFiles(files);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const batchPromptScope = `${partMode}:${stylePresetId}:${stylePresetId === 'custom' ? customStylePrompt : ''}`;
  const [syncedBatchScope, setSyncedBatchScope] = useState(batchPromptScope);
  if (syncedBatchScope !== batchPromptScope) {
    setSyncedBatchScope(batchPromptScope);
    if (items.some((item) => item.promptOverrides && Object.keys(item.promptOverrides).length > 0)) {
      setItems((prev) => prev.map((item) => (item.promptOverrides ? { ...item, promptOverrides: undefined } : item)));
    }
  }

  const updateItem = (id: string, patch: Partial<BatchDraftItem>) => {
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const clearOverrides = 'templateId' in patch && patch.templateId !== item.templateId;
      return { ...item, ...patch, ...(clearOverrides ? { promptOverrides: undefined } : {}) };
    }));
  };

  const updateItemPromptOverride = (id: string, slotKey: string, next: string | null) => {
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      const current = item.promptOverrides ?? {};
      if (next == null || !next.trim()) {
        if (!(slotKey in current)) return item;
        const copy = { ...current };
        delete copy[slotKey];
        return { ...item, promptOverrides: Object.keys(copy).length > 0 ? copy : undefined };
      }
      if (current[slotKey] === next) return item;
      return { ...item, promptOverrides: { ...current, [slotKey]: next } };
    }));
  };

  const setItemWeapon = (id: string, file: Blob | null) => {
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      if (item.weaponUrl) URL.revokeObjectURL(item.weaponUrl);
      return { ...item, weaponPicture: file, weaponUrl: file ? URL.createObjectURL(file) : '' };
    }));
  };

  const duplicateItem = (source: BatchDraftItem) => {
    const nextTemplate = templates.find((tpl) => tpl.templateId !== source.templateId)?.templateId ?? source.templateId;
    setItems((prev) => [
      ...prev,
      {
        id: makeId(),
        templateId: nextTemplate,
        reference: source.reference,
        referenceUrl: URL.createObjectURL(source.reference),
        skinName: source.skinName,
        weaponPicture: source.weaponPicture,
        weaponUrl: source.weaponPicture ? URL.createObjectURL(source.weaponPicture) : '',
        prompt: source.prompt,
        ...(nextTemplate === source.templateId && source.promptOverrides
          ? { promptOverrides: { ...source.promptOverrides } }
          : {}),
      },
    ]);
  };

  const removeItem = (id: string) => {
    setItems((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.referenceUrl) URL.revokeObjectURL(target.referenceUrl);
      if (target?.weaponUrl) URL.revokeObjectURL(target.weaponUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearAll = () => {
    for (const item of items) {
      if (item.referenceUrl) URL.revokeObjectURL(item.referenceUrl);
      if (item.weaponUrl) URL.revokeObjectURL(item.weaponUrl);
    }
    setItems([]);
  };

  const applyTemplateToAll = (templateId: string) => {
    onDefaultTemplateChange(templateId);
    if (!templateId) return;
    setItems((prev) => prev.map((item) => (
      item.templateId === templateId ? item : { ...item, templateId, promptOverrides: undefined }
    )));
  };

  const resolvedItems = useMemo(() => items.flatMap((item) => {
    const tpl = templateMap.get(item.templateId);
    if (!tpl) return [];
    const canReshape = canReshapeWeaponInMode(tpl, partMode);
    return [{
      template: tpl,
      reference: item.reference,
      weaponPicture: canReshape ? item.weaponPicture : null,
      skinName: item.skinName.trim(),
      prompt: item.prompt.trim(),
      customPrompts: item.promptOverrides,
    }];
  }), [items, templateMap, partMode]);

  const estimateSummary = useMemo(() => {
    if (!resolvedItems.length) return '先拖入或选择一张或多张角色图，可同模板多皮肤，也可每条单独选不同模板。';
    const count = resolvedItems.length;
    const fakeText = fake ? '（离线模拟，不会真正发送）' : '';
    if (!autoAdvance) {
      if (withDesign) return `共 ${count} 个任务：先各自生成三视图（共 ${count} 次请求，按 ${maxConcurrency} 路并发），画完等你逐个确认${fakeText}`;
      return `共 ${count} 个任务：先本地排好部件版（暂不发请求），确认后再开始生成${fakeText}`;
    }
    let totalRequests = 0;
    for (const entry of resolvedItems) {
      const hasWeaponRef = Boolean(entry.weaponPicture && canReshapeWeaponInMode(entry.template, partMode));
      const skip = firstGenerationSkippedWeapons(entry.template, partMode, hasWeaponRef);
      const sheets = estimateFirstGenerationSheets(entry.template, partMode, skip.size ? skip : undefined).length;
      const first = firstGenerationRequests(entry.template, sheets, hasWeaponRef).total;
      totalRequests += (withDesign ? 2 : 0) + first;
    }
    const detailWarn = (detail.resolution === '2K' || detail.resolution === '4K') ? `。${detail.resolution} 比 1K 慢，也更贵` : '';
    return `共 ${count} 个任务 · 自动直出到贴回预览，预计共 ${totalRequests} 次生图请求 · 按 ${maxConcurrency} 路并发执行${fakeText}${detailWarn}`;
  }, [resolvedItems, autoAdvance, withDesign, partMode, maxConcurrency, fake, detail.resolution]);

  const canSubmit = resolvedItems.length > 0 && !submitting && (fake || Boolean(model));

  const activePreviewItem = useMemo(
    () => items.find((item) => item.id === previewItemId) ?? items[0] ?? null,
    [items, previewItemId],
  );

  const batchPreview = useMemo(() => {
    const tpl = activePreviewItem ? (templateMap.get(activePreviewItem.templateId) ?? null) : (templateMap.get(fallbackTemplateId) ?? null);
    if (!tpl) return { immediateSend: withDesign || autoAdvance, items: [], label: '' };
    const built = buildComposerPromptPreviews({
      template: tpl,
      userPrompt: activePreviewItem?.prompt ?? '',
      partMode,
      withDesign,
      autoAdvance,
      hasWeaponReference: Boolean(activePreviewItem?.weaponPicture),
      stylePresetId,
      stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
    });
    const idx = activePreviewItem ? items.indexOf(activePreviewItem) : -1;
    const label = activePreviewItem
      ? `第 ${idx + 1} 条 · ${activePreviewItem.skinName || templateLabel(tpl).name}`
      : `默认模板 · ${templateLabel(tpl).name}`;
    return { ...built, label };
  }, [items, activePreviewItem, templateMap, fallbackTemplateId, partMode, withDesign, autoAdvance, stylePresetId, customStylePrompt]);

  const [batchVlmState, setBatchVlmState] = useState<{ itemId: string; progress: VlmReviewLiveProgress } | null>(null);
  const activePreviewItemId = activePreviewItem?.id ?? 'batch-empty';
  const batchVlmProgress = activePreviewItem && batchVlmState?.itemId === activePreviewItem.id ? batchVlmState.progress : null;
  const batchReviewImages = useMemo(() => ({
    byRole: {
      'reskin-target-character': activePreviewItem?.reference ?? null,
      'reskin-target-weapon': activePreviewItem?.weaponPicture ?? null,
      'reskin-style-anchor': activePreviewItem?.reference ?? null,
    },
    onOpenSettings,
  }), [activePreviewItem?.reference, activePreviewItem?.weaponPicture, onOpenSettings]);

  const handleSubmit = async () => {
    if (!canSubmit || batchVlmProgress) return;
    const ok = await onSubmitBatch(resolvedItems);
    if (ok) clearAll();
  };

  const onDropZone = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    addFiles(event.dataTransfer?.files);
  };

  return (
    <div
      className="rs-batch-composer"
      data-reskin-batch-composer
      data-dragging={dragging || undefined}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={onDropZone}
    >
      <div className="rs-composer-body">
        <div className="rs-batch-default-tpl">
          <label>
            <span>默认模板</span>
            <select
              aria-label="批量默认模板"
              data-reskin-batch-default-template
              value={fallbackTemplateId}
              onChange={(event) => onDefaultTemplateChange(event.target.value)}
            >
              {templates.map((tpl) => {
                const { name, code } = templateLabel(tpl);
                return <option key={tpl.templateId} value={tpl.templateId}>{code ? `${name} (${code})` : name}</option>;
              })}
            </select>
          </label>
          {items.length > 1 && (
            <button type="button" className="rs-quiet rs-batch-apply-all" onClick={() => applyTemplateToAll(fallbackTemplateId)}>
              全部套用
            </button>
          )}
        </div>

        <button
          type="button"
          className="rs-batch-dropzone"
          data-reskin-batch-add
          onClick={() => multiInput.current?.click()}
        >
          <ImagePlus size={18} aria-hidden="true" />
          <strong>拖入或多选角色图（支持一次选多张）</strong>
          <small>每张图会自动按文件名命名；也可点卡片里的复制按钮把同一皮肤派给多个模板</small>
        </button>
        <input
          ref={multiInput}
          className="rs-file"
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp"
          tabIndex={-1}
          aria-label="批量上传角色图"
          data-reskin-batch-input
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
        />

        {items.length > 0 && (
          <div className="rs-batch-list-head">
            <span>待投递列表（{items.length} 条）</span>
            <button type="button" className="rs-quiet" onClick={clearAll}>清空</button>
          </div>
        )}

        <ul className="rs-batch-list" data-reskin-batch-list>
          {items.map((item, idx) => {
            const tpl = templateMap.get(item.templateId);
            const canWeapon = tpl ? canReshapeWeaponInMode(tpl, partMode) : false;
            return (
              <li key={item.id} className="rs-batch-card" data-reskin-batch-item={idx}>
                <div className="rs-batch-card-top">
                  <img className="rs-batch-thumb" src={item.referenceUrl} alt={item.skinName || `角色图 ${idx + 1}`} />
                  <div className="rs-batch-fields">
                    <select
                      aria-label={`第 ${idx + 1} 条模板`}
                      data-reskin-batch-item-template={idx}
                      value={item.templateId}
                      onChange={(event) => updateItem(item.id, { templateId: event.target.value })}
                    >
                      {templates.map((entry) => {
                        const { name, code } = templateLabel(entry);
                        return <option key={entry.templateId} value={entry.templateId}>{code ? `${name} (${code})` : name}</option>;
                      })}
                    </select>
                    <input
                      type="text"
                      maxLength={60}
                      aria-label={`第 ${idx + 1} 条皮肤名`}
                      data-reskin-batch-item-skin={idx}
                      placeholder="皮肤名（如：冰霜、暗黑）"
                      value={item.skinName}
                      onChange={(event) => updateItem(item.id, { skinName: event.target.value })}
                    />
                  </div>
                  <div className="rs-batch-card-btns">
                    <button
                      type="button"
                      className="rs-batch-icon-btn"
                      title="复制这张角色图到另一个模板"
                      aria-label="复制一条换模板"
                      onClick={() => duplicateItem(item)}
                    >
                      <CopyPlus size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="rs-batch-icon-btn is-danger"
                      title="移除这条"
                      aria-label={`移除第 ${idx + 1} 条`}
                      onClick={() => removeItem(item.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="rs-batch-card-extra">
                  <input
                    type="text"
                    maxLength={500}
                    aria-label={`第 ${idx + 1} 条补充说明`}
                    data-reskin-prompt-input="batch-composer"
                    placeholder="补充说明（可选）"
                    value={item.prompt}
                    onChange={(event) => updateItem(item.id, { prompt: event.target.value })}
                  />
                  {canWeapon && (
                    item.weaponUrl ? (
                      <span className="rs-batch-weapon-chip">
                        <img src={item.weaponUrl} alt="武器图" />
                        <button type="button" aria-label="移除武器图" onClick={() => setItemWeapon(item.id, null)}><X size={11} /></button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="rs-quiet rs-batch-weapon-btn"
                        title="可选上传武器图（不传时默认直接沿用模板原版武器）"
                        onClick={() => weaponInputs.current[item.id]?.click()}
                      >
                        <Sword size={13} aria-hidden="true" />武器图
                      </button>
                    )
                  )}
                  <input
                    ref={(el) => { weaponInputs.current[item.id] = el; }}
                    className="rs-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    tabIndex={-1}
                    onChange={(event) => {
                      const f = event.target.files?.[0] ?? null;
                      if (f) setItemWeapon(item.id, f);
                      event.target.value = '';
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>

        <div className="rs-composer-settings">
          <div className="rs-composer-options">
            {fake ? <span className="rs-model">离线模拟</span>
              : models.length > 1 ? <select className="rs-model" aria-label="批量生图模型" value={modelId} onChange={(event) => onPickModel(event.target.value)}>{models.map((entry) => <option key={entry.id} value={entry.id}>{models.some((other) => other.providerId !== entry.providerId) ? entry.label || entry.modelName : entry.modelName}</option>)}</select>
                : model ? <span className="rs-model">{model.modelName}</span> : null}
            {model && detailOptions && <label className="rs-detail">画质
              <select aria-label="批量画质" value={detail.resolution} disabled={detailOptions.resolutions.length < 2} onChange={(event) => onPickDetail({ resolution: event.target.value as ImageResolution })}>
                {detailOptions.resolutions.map((entry) => <option key={entry} value={entry}>{entry}（{imagePixels(model.remoteModelId, '1536x1024', entry).replace('x', '×')}）</option>)}
              </select></label>}
            {model && detailOptions && detailOptions.qualities.length > 0 && <label className="rs-detail">精细度
              <select aria-label="批量精细度" value={detail.quality} onChange={(event) => onPickDetail({ quality: event.target.value as ImageQuality })}>
                {detailOptions.qualities.map((entry) => <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>)}
              </select></label>}
            <label className="rs-design-toggle">
              <input type="checkbox" checked={withDesign} onChange={(event) => onWithDesignChange(event.target.checked)} />
              先生成三视图和同姿势图（推荐，每条多 2 次请求）
            </label>
            <label className="rs-design-toggle rs-auto-toggle">
              <input type="checkbox" data-reskin-batch-auto-toggle checked={autoAdvance} onChange={(event) => onAutoAdvanceChange(event.target.checked)} />
              <Zap size={13} aria-hidden="true" />
              <span>自动直出到贴回预览（中间免确认，跑完统一验收微调）</span>
            </label>
          </div>
          <div className="rs-mode-row">
            <span>部件生成方式</span>
            <div className="rs-segment" role="group" aria-label="批量部件生成方式">
              <button type="button" aria-pressed={partMode === 'template'} onClick={() => onPartModeChange('template')}>沿用模板轮廓</button>
              <button type="button" aria-pressed={partMode === 'free'} onClick={() => onPartModeChange('free')}>按皮肤全新生成</button>
            </div>
          </div>
          <StylePresetBox
            scope="batch-composer"
            presetId={stylePresetId}
            customPrompt={customStylePrompt}
            disabled={submitting}
            onChangePreset={onStylePresetChange}
            onChangeCustomPrompt={onCustomStylePromptChange}
          />
        </div>

        {items.length > 1 && (
          <label className="rs-batch-prompt-picker">
            <span>预览哪条任务的提示词</span>
            <select
              aria-label="选择要预览提示词的批量任务"
              value={items.some((entry) => entry.id === previewItemId) ? previewItemId : items[0].id}
              onChange={(event) => setPreviewItemId(event.target.value)}
            >
              {items.map((entry, idx) => {
                const tpl = templateMap.get(entry.templateId);
                return (
                  <option key={entry.id} value={entry.id}>
                    第 {idx + 1} 条 · {entry.skinName || (tpl ? templateLabel(tpl).name : '未选模板')}
                  </option>
                );
              })}
            </select>
          </label>
        )}

        <PromptPreviewBox
          key={activePreviewItemId}
          ownerKey={activePreviewItemId}
          scope="batch-composer"
          compact
          items={batchPreview.items}
          overrides={activePreviewItem?.promptOverrides}
          onChangeOverride={activePreviewItem ? (slotKey, next) => updateItemPromptOverride(activePreviewItem.id, slotKey, next) : undefined}
          reviewImages={batchReviewImages}
          onReviewProgressChange={(prog) => {
            setBatchVlmState((prev) => {
              if (prog) return { itemId: activePreviewItemId, progress: prog };
              return prev?.itemId === activePreviewItemId ? null : prev;
            });
          }}
          disabled={submitting || !activePreviewItem}
          heading={batchPreview.immediateSend
            ? (autoAdvance ? '批量自动直出即将发送的提示词' : '批量开始即将发送的提示词')
            : '批量排好部件版后即将发送的提示词'}
          badge={batchPreview.label || undefined}
          emptyHint="先选择一个模板并拖入角色图，这里会实时显示并可直接编辑即将发送给生图模型的完整中文提示词"
        />
      </div>

      <div className="rs-composer-bar">
        {batchVlmProgress ? (
          <VlmReviewingInlineStatus progress={batchVlmProgress} />
        ) : (
          <p className="rs-cost">{estimateSummary}</p>
        )}
        {needsSetup ? (
          <button type="button" className="rs-send rs-send-full" onClick={onOpenSettings}>先配置接口</button>
        ) : (
          <button
            type="button"
            className="rs-send rs-send-full"
            data-reskin-batch-submit
            disabled={!canSubmit || Boolean(batchVlmProgress)}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在加入并行队列…</>
              : batchVlmProgress
                ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿优化中，请稍候…</>
                : <>全部开始{resolvedItems.length > 0 ? `（${resolvedItems.length} 个任务）` : ''}<ArrowUp size={16} /></>}
          </button>
        )}
      </div>
    </div>
  );
}
