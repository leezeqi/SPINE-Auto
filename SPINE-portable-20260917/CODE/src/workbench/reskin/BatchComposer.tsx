import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { ArrowRight, CopyPlus, Dna, Ghost, ImagePlus, LoaderCircle, PawPrint, Settings2, Sparkles, Sword, Trash2, X, Zap } from 'lucide-react';
import type { ImageDetail, ImageQuality, ImageResolution } from '../../domain/api-settings/imageDetail';
import { imagePixels } from '../../domain/api-settings/imageDetail';
import type { HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import { classifyParts } from '../../modules/reskin/core/classify.ts';
import type {
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  UserReskinConfig,
} from '../../modules/reskin/core/contracts.ts';
import type { ReskinStylePresetId } from '../../modules/reskin/core/stylePresets.ts';
import {
  buildTemplateDna,
  defaultUserReskinConfig,
  type TemplateDnaUserOverrides,
  type TemplateDnaV23,
} from '../../modules/reskin/core/templateDna.ts';
import { skinNameFromFile } from '../../modules/reskin/messages';
import { buildComposerPromptPreviews } from '../../modules/reskin/promptPreview';
import {
  canReshapeWeaponInMode,
  estimateBatchRequestBudget,
  formatBudgetCountText,
  resolveTemplateDnaForPlan,
} from '../../modules/reskin/requestPlan';
import { readSkel } from '../../modules/reskin/skel/codec.ts';
import { loadTemplateSpineFiles } from '../../modules/reskin/templateFiles';
import { templateLabel, type TemplateSummary } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import { GenerationModelSourceSelect } from './ModelSourceSelect';
import { PromptPreviewBox, type VlmPromptActionGate } from './PromptPreviewBox';
import { formatCompanionDisplayName } from './SingleComposerPanel';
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
  companionPicture: Blob | null;
  companionUrl: string;
  prompt: string;
  promptOverrides?: Record<string, string>;
};

type DetailOptions = { resolutions: ImageResolution[]; qualities: ImageQuality[] } | null;

type Props = {
  templates: TemplateSummary[];
  templateDetails: Readonly<Record<string, StaticTemplate>>;
  onEnsureTemplateDetail: (summary: TemplateSummary) => Promise<StaticTemplate | null>;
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
    companionReferences?: Readonly<Record<string, Blob>>;
    skinName: string;
    prompt: string;
    customPrompts?: Readonly<Record<string, string>>;
    userConfig: UserReskinConfig;
    weaponPolicy: ReskinWeaponPolicy;
    companionPolicies: Record<string, ReskinCompanionPolicy>;
    sharedLRPolicy: ReskinSharedLrPolicy;
    harmonizeEffects: boolean;
    autoBudgetCap: number | null;
  }>) => Promise<boolean>;
};

const QUALITY_TEXT: Record<ImageQuality, string> = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

function templateHasEffectsOrCompanions(tpl: StaticTemplate, dna: TemplateDnaV23 | null): boolean {
  if (dna && (dna.effectRegions.length > 0 || dna.companions.length > 0 || dna.visibility.sampledOccludedRegions.length > 0)) {
    return true;
  }
  return classifyParts(tpl).some((p) => p.lane === 'effect');
}

function makeId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `b-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function BatchComposer({
  templates, templateDetails, onEnsureTemplateDetail, defaultTemplateId, onDefaultTemplateChange,
  models, model, modelId, fake, needsSetup, detailOptions, detail,
  withDesign, partMode, stylePresetId, customStylePrompt, autoAdvance, maxConcurrency, submitting,
  onPickModel, onPickDetail, onWithDesignChange, onPartModeChange,
  onStylePresetChange, onCustomStylePromptChange, onAutoAdvanceChange,
  onOpenSettings, onSubmitBatch,
}: Props) {
  const [items, setItems] = useState<BatchDraftItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [previewItemId, setPreviewItemId] = useState('');
  const [batchCompanionPolicy, setBatchCompanionPolicy] = useState<ReskinCompanionPolicy>('redesign');
  const [batchDefaultWeaponPolicy, setBatchDefaultWeaponPolicy] = useState<Exclude<ReskinWeaponPolicy, 'custom_ref'>>('keep_original');
  const [batchSplitSharedLr, setBatchSplitSharedLr] = useState(true);
  const [batchHarmonizeEffects, setBatchHarmonizeEffects] = useState(true);
  const [batchAutoBudgetCap, setBatchAutoBudgetCap] = useState<number | null>(null);
  const [asyncDnaByKey, setAsyncDnaByKey] = useState<Record<string, TemplateDnaV23>>({});
  const multiInput = useRef<HTMLInputElement>(null);
  const weaponInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const companionInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => () => {
    for (const item of itemsRef.current) {
      if (item.referenceUrl) URL.revokeObjectURL(item.referenceUrl);
      if (item.weaponUrl) URL.revokeObjectURL(item.weaponUrl);
      if (item.companionUrl) URL.revokeObjectURL(item.companionUrl);
    }
  }, []);

  const summaryMap = useMemo(() => new Map(templates.map((tpl) => [tpl.templateId, tpl])), [templates]);
  const templateMap = useMemo(() => {
    const map = new Map<string, StaticTemplate>();
    for (const summary of templates) {
      const full = templateDetails[`${summary.templateId}:${summary.version}`];
      if (full) map.set(summary.templateId, full);
    }
    return map;
  }, [templates, templateDetails]);
  const fallbackTemplateId = defaultTemplateId || templates[0]?.templateId || '';

  const syncDnaMap = useMemo(() => {
    const map = new Map<string, TemplateDnaV23 | null>();
    for (const [id, tpl] of templateMap) {
      map.set(id, resolveTemplateDnaForPlan(tpl));
    }
    return map;
  }, [templateMap]);

  useEffect(() => {
    const wantedIds = new Set<string>();
    if (fallbackTemplateId) wantedIds.add(fallbackTemplateId);
    for (const item of items) if (item.templateId) wantedIds.add(item.templateId);
    for (const id of wantedIds) {
      const summary = summaryMap.get(id);
      if (summary && !templateDetails[`${summary.templateId}:${summary.version}`]) {
        void onEnsureTemplateDetail(summary);
      }
    }
  }, [items, fallbackTemplateId, summaryMap, templateDetails, onEnsureTemplateDetail]);

  useEffect(() => {
    const wantedIds = new Set<string>();
    if (fallbackTemplateId) wantedIds.add(fallbackTemplateId);
    for (const item of items) if (item.templateId) wantedIds.add(item.templateId);
    const missing: StaticTemplate[] = [];
    for (const id of wantedIds) {
      const tpl = templateMap.get(id);
      if (!tpl) continue;
      if (syncDnaMap.get(id)) continue;
      const key = `${tpl.templateId}:${tpl.version}`;
      if (asyncDnaByKey[key]) continue;
      missing.push(tpl);
    }
    if (!missing.length) return undefined;
    const controller = new AbortController();
    void Promise.all(missing.map(async (tpl) => {
      try {
        const { skeletonBytes } = await loadTemplateSpineFiles(tpl, controller.signal);
        if (controller.signal.aborted) return;
        const doc = readSkel(skeletonBytes);
        const overrides = (tpl.custom as (StaticTemplate['custom'] & { templateDnaOverrides?: TemplateDnaUserOverrides | null }) | undefined)?.templateDnaOverrides ?? null;
        const dna = buildTemplateDna(tpl, doc, {
          rigProfile: tpl.custom?.rigProfile,
          overrides,
        });
        const key = `${tpl.templateId}:${tpl.version}`;
        setAsyncDnaByKey((prev) => (prev[key] ? prev : { ...prev, [key]: dna }));
      } catch {
        // Non-fatal fallback
      }
    }));
    return () => { controller.abort(); };
  }, [items, fallbackTemplateId, templateMap, syncDnaMap, asyncDnaByKey]);

  const dnaOfTemplate = (tpl: StaticTemplate | undefined | null): TemplateDnaV23 | null => {
    if (!tpl) return null;
    return syncDnaMap.get(tpl.templateId) ?? asyncDnaByKey[`${tpl.templateId}:${tpl.version}`] ?? null;
  };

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
        companionPicture: null,
        companionUrl: '',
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

  const batchPromptScope = `${partMode}:${stylePresetId}:${stylePresetId === 'custom' ? customStylePrompt : ''}:${batchCompanionPolicy}:${batchDefaultWeaponPolicy}:${batchSplitSharedLr ? '1' : '0'}:${batchHarmonizeEffects ? '1' : '0'}:${batchAutoBudgetCap ?? ''}`;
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

  const setItemCompanion = (id: string, file: Blob | null) => {
    setItems((prev) => prev.map((item) => {
      if (item.id !== id) return item;
      if (item.companionUrl) URL.revokeObjectURL(item.companionUrl);
      return { ...item, companionPicture: file, companionUrl: file ? URL.createObjectURL(file) : '' };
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
        companionPicture: source.companionPicture,
        companionUrl: source.companionPicture ? URL.createObjectURL(source.companionPicture) : '',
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
      if (target?.companionUrl) URL.revokeObjectURL(target.companionUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const clearAll = () => {
    for (const item of items) {
      if (item.referenceUrl) URL.revokeObjectURL(item.referenceUrl);
      if (item.weaponUrl) URL.revokeObjectURL(item.weaponUrl);
      if (item.companionUrl) URL.revokeObjectURL(item.companionUrl);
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

  const resolveConfigForItem = (tpl: StaticTemplate, dna: TemplateDnaV23 | null, weaponBlob: Blob | null): UserReskinConfig => {
    const canReshape = canReshapeWeaponInMode(tpl, partMode, dna);
    const hasWeaponRef = Boolean(weaponBlob && canReshape);
    const hasAnyWeapons = Boolean((dna?.weaponGroups.length ?? 0) > 0 || canReshape || classifyParts(tpl).some((p) => p.lane === 'weapon'));
    const companionPolicies: Record<string, ReskinCompanionPolicy> = {};
    for (const comp of dna?.companions ?? []) {
      companionPolicies[comp.assetId] = batchCompanionPolicy;
    }
    const weaponPolicy: ReskinWeaponPolicy = hasWeaponRef
      ? 'custom_ref'
      : hasAnyWeapons
        ? batchDefaultWeaponPolicy
        : 'keep_original';
    const sharedLRPolicy: ReskinSharedLrPolicy =
      batchSplitSharedLr && dna?.sharedLrPairs.some((p) => p.splitByDefault)
        ? 'auto_dna'
        : 'force_symmetric_reuse';
    const harmonizeEffects = Boolean(batchHarmonizeEffects && templateHasEffectsOrCompanions(tpl, dna));
    return defaultUserReskinConfig(dna, {
      partMode,
      withDesign,
      hasWeaponReference: hasWeaponRef,
      weaponPolicy,
      companionPolicies,
      sharedLRPolicy,
      harmonizeEffects,
      autoBudgetCap: batchAutoBudgetCap,
    });
  };

  const resolvedItems = useMemo(() => items.flatMap((item) => {
    const tpl = templateMap.get(item.templateId);
    if (!tpl) return [];
    const dna = dnaOfTemplate(tpl);
    const canReshape = canReshapeWeaponInMode(tpl, partMode, dna);
    const weaponPic = canReshape ? item.weaponPicture : null;
    const userConfig = resolveConfigForItem(tpl, dna, weaponPic);
    const primaryComp = dna?.companions[0] ?? null;
    const companionReferences = item.companionPicture && primaryComp && userConfig.companionPolicies[primaryComp.assetId] !== 'hide'
      ? { [primaryComp.assetId]: item.companionPicture }
      : undefined;
    return [{
      template: tpl,
      dna,
      reference: item.reference,
      weaponPicture: weaponPic,
      ...(companionReferences ? { companionReferences } : {}),
      skinName: item.skinName.trim(),
      prompt: item.prompt.trim(),
      customPrompts: item.promptOverrides,
      userConfig,
      weaponPolicy: userConfig.weaponPolicy,
      companionPolicies: userConfig.companionPolicies,
      sharedLRPolicy: userConfig.sharedLRPolicy,
      harmonizeEffects: userConfig.harmonizeEffects,
      autoBudgetCap: userConfig.autoBudgetCap,
    }];
  }), [
    items, templateMap, syncDnaMap, asyncDnaByKey, partMode, withDesign,
    batchCompanionPolicy, batchDefaultWeaponPolicy, batchSplitSharedLr, batchHarmonizeEffects, batchAutoBudgetCap,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const batchBudgetSummary = useMemo(() => estimateBatchRequestBudget(
    resolvedItems.map((entry) => ({
      template: entry.template,
      partMode,
      withDesign,
      hasWeaponReference: entry.userConfig.hasWeaponReference,
      userPrompt: entry.prompt,
      dna: entry.dna,
      weaponPolicy: entry.weaponPolicy,
      companionPolicies: entry.companionPolicies,
      sharedLRPolicy: entry.sharedLRPolicy,
      harmonizeEffects: entry.harmonizeEffects,
      autoBudgetCap: entry.autoBudgetCap,
    })),
  ), [resolvedItems, partMode, withDesign]);

  const estimateSummary = useMemo(() => {
    if (!resolvedItems.length) return '先在左侧拖入一张或多张角色原画，每条可独立指定不同模板。';
    const count = resolvedItems.length;
    const fakeText = fake ? '（离线模拟）' : '';
    const budgetText = formatBudgetCountText(batchBudgetSummary);
    if (!autoAdvance) {
      if (withDesign) return `共 ${count} 个任务 · 先各自生成三视图（全流程共${budgetText} · ${maxConcurrency} 路并发）${fakeText}`;
      return `共 ${count} 个任务 · 先排部件版待确认（确认后共${budgetText}）${fakeText}`;
    }
    if (batchBudgetSummary.dynamicAfterPose && batchBudgetSummary.minTotal !== batchBudgetSummary.maxTotal) {
      return `共 ${count} 个任务 · 自动直出预计 ${batchBudgetSummary.likelyTotal} 次请求（范围 ${batchBudgetSummary.minTotal}–${batchBudgetSummary.maxTotal} 次 · ${maxConcurrency} 路并发）${fakeText}`;
    }
    return `共 ${count} 个任务 · 自动直出预计 ${batchBudgetSummary.likelyTotal} 次请求（${maxConcurrency} 路并发）${fakeText}`;
  }, [resolvedItems.length, batchBudgetSummary, autoAdvance, withDesign, maxConcurrency, fake]);

  const canSubmit = resolvedItems.length > 0 && !submitting && (fake || Boolean(model));

  const activePreviewItem = useMemo(
    () => items.find((item) => item.id === previewItemId) ?? items[0] ?? null,
    [items, previewItemId],
  );

  const batchPreview = useMemo(() => {
    const tpl = activePreviewItem ? (templateMap.get(activePreviewItem.templateId) ?? null) : (templateMap.get(fallbackTemplateId) ?? null);
    if (!tpl) return { immediateSend: withDesign || autoAdvance, items: [], label: '' };
    const dna = dnaOfTemplate(tpl);
    const cfg = resolveConfigForItem(tpl, dna, activePreviewItem?.weaponPicture ?? null);
    const primaryComp = dna?.companions[0] ?? null;
    const compRefIds = activePreviewItem?.companionPicture && primaryComp && cfg.companionPolicies[primaryComp.assetId] !== 'hide'
      ? [primaryComp.assetId]
      : undefined;
    const built = buildComposerPromptPreviews({
      template: tpl,
      userPrompt: activePreviewItem?.prompt ?? '',
      partMode,
      withDesign,
      autoAdvance,
      hasWeaponReference: cfg.hasWeaponReference,
      ...(compRefIds ? { companionReferenceAssetIds: compRefIds } : {}),
      stylePresetId,
      stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
      dna,
      weaponPolicy: cfg.weaponPolicy,
      companionPolicies: cfg.companionPolicies,
      sharedLRPolicy: cfg.sharedLRPolicy,
      harmonizeEffects: cfg.harmonizeEffects,
      autoBudgetCap: cfg.autoBudgetCap,
    });
    const idx = activePreviewItem ? items.indexOf(activePreviewItem) : -1;
    const label = activePreviewItem
      ? `第 ${idx + 1} 条 · ${activePreviewItem.skinName || templateLabel(tpl).name}`
      : `默认模板 · ${templateLabel(tpl).name}`;
    return { ...built, label };
  }, [
    items, activePreviewItem, templateMap, fallbackTemplateId, syncDnaMap, asyncDnaByKey,
    partMode, withDesign, autoAdvance, stylePresetId, customStylePrompt,
    batchCompanionPolicy, batchDefaultWeaponPolicy, batchSplitSharedLr, batchHarmonizeEffects, batchAutoBudgetCap,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  const [batchVlmState, setBatchVlmState] = useState<{ itemId: string; progress: VlmReviewLiveProgress } | null>(null);
  const [batchPromptGateState, setBatchPromptGateState] = useState<{ itemId: string; gate: VlmPromptActionGate } | null>(null);
  const activePreviewItemId = activePreviewItem?.id ?? 'batch-empty';
  const batchVlmProgress = activePreviewItem && batchVlmState?.itemId === activePreviewItem.id ? batchVlmState.progress : null;
  const batchPromptGate = activePreviewItem && batchPromptGateState?.itemId === activePreviewItem.id ? batchPromptGateState.gate : null;
  const needsBatchPromptGen = Boolean(batchPromptGate && canSubmit && !submitting && !batchVlmProgress);
  const batchReviewImages = useMemo(() => ({
    byRole: {
      'reskin-target-character': activePreviewItem?.reference ?? null,
      'reskin-target-weapon': activePreviewItem?.weaponPicture ?? null,
      'reskin-target-companion': activePreviewItem?.companionPicture ?? null,
      'reskin-style-anchor': activePreviewItem?.reference ?? null,
    },
    hasRedrawIntent: Boolean(activePreviewItem?.prompt.trim() || (stylePresetId === 'custom' && customStylePrompt.trim())),
    onOpenSettings,
  }), [activePreviewItem?.reference, activePreviewItem?.weaponPicture, activePreviewItem?.companionPicture, activePreviewItem?.prompt, stylePresetId, customStylePrompt, onOpenSettings]);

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
      className="rs-batch-studio"
      data-reskin-batch-composer
      data-dragging={dragging || undefined}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={onDropZone}
    >
      <div className="rs-batch-main">
        <button
          type="button"
          className="rs-batch-dropzone"
          data-reskin-batch-add
          onClick={() => multiInput.current?.click()}
        >
          <ImagePlus size={22} aria-hidden="true" />
          <strong>拖入或多选角色原画（支持一次批量导入多张）</strong>
          <small>每张图自动按文件名提取皮肤名；点卡片右上角复制按钮可将同一皮肤同时投递给多个模板</small>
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
            <strong>待投递队列（{items.length} 条）</strong>
            <button type="button" className="rs-quiet" onClick={clearAll}>清空全部</button>
          </div>
        )}

        <ul className="rs-batch-list" data-reskin-batch-list>
          {items.map((item, idx) => {
            const tpl = templateMap.get(item.templateId);
            const itemDna = dnaOfTemplate(tpl);
            const canWeapon = tpl ? canReshapeWeaponInMode(tpl, partMode, itemDna) : false;
            const hasCompanions = (itemDna?.companions.length ?? 0) > 0;
            const hasSplitLr = Boolean(batchSplitSharedLr && itemDna?.sharedLrPairs.some((p) => p.splitByDefault));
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
                {(hasCompanions || hasSplitLr) && itemDna && (
                  <div className="rs-batch-dna-tags">
                    {itemDna.companions.map((comp) => (
                      <em key={comp.assetId} className="rs-strategy-pill is-accent">
                        {formatCompanionDisplayName(comp)} · {batchCompanionPolicy === 'redesign' ? '重画' : batchCompanionPolicy === 'harmonize' ? '同调' : '隐藏'}
                      </em>
                    ))}
                    {hasSplitLr && (
                      <em className="rs-strategy-pill">左右拆槽</em>
                    )}
                  </div>
                )}
                <div className="rs-batch-card-extra">
                  <input
                    type="text"
                    maxLength={500}
                    aria-label={`第 ${idx + 1} 条补充说明`}
                    data-reskin-prompt-input="batch-composer"
                    placeholder="补充说明（可选）"
                    value={item.prompt}
                    onFocus={() => setPreviewItemId(item.id)}
                    onChange={(event) => {
                      setPreviewItemId(item.id);
                      updateItem(item.id, { prompt: event.target.value });
                    }}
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
                        title="可选上传独立武器图"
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
                  {hasCompanions && itemDna?.companions[0] && (
                    item.companionUrl ? (
                      <span className="rs-batch-weapon-chip" data-reskin-batch-companion-chip={idx}>
                        <img src={item.companionUrl} alt="坐骑/魂体图" />
                        <button type="button" aria-label="移除坐骑/魂体图" onClick={() => setItemCompanion(item.id, null)}><X size={11} /></button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="rs-quiet rs-batch-weapon-btn"
                        data-reskin-batch-companion-btn={idx}
                        title={`可选上传${itemDna.companions[0].kind === 'phantom_avatar' ? '魂体参考图' : '坐骑参考图'}`}
                        onClick={() => companionInputs.current[item.id]?.click()}
                      >
                        {itemDna.companions[0].kind === 'mount' ? <PawPrint size={13} aria-hidden="true" /> : <Ghost size={13} aria-hidden="true" />}
                        {itemDna.companions[0].kind === 'phantom_avatar' ? '魂体图' : '坐骑图'}
                      </button>
                    )
                  )}
                  <input
                    ref={(el) => { companionInputs.current[item.id] = el; }}
                    className="rs-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    tabIndex={-1}
                    onChange={(event) => {
                      const f = event.target.files?.[0] ?? null;
                      if (f) setItemCompanion(item.id, f);
                      event.target.value = '';
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="rs-batch-side">
        <section className="rs-studio-card">
          <div className="rs-card-title-row">
            <strong>批量全局参数</strong>
            {!fake && (
              <button type="button" className="rs-link-btn" onClick={onOpenSettings}>
                <Settings2 size={12} />管理模型
              </button>
            )}
          </div>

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

          <div className="rs-composer-options">
            {fake ? (
              <span className="rs-model">离线模拟</span>
            ) : (
              <GenerationModelSourceSelect
                models={models}
                model={model}
                modelId={modelId}
                ariaLabel="批量生图模型"
                disabled={submitting}
                onPickModel={onPickModel}
                onOpenSettings={onOpenSettings}
              />
            )}

            {model && detailOptions && (
              <label className="rs-detail" title={`输出像素：${imagePixels(model.remoteModelId, '1536x1024', detail.resolution ?? detailOptions.resolutions[0] ?? '2K')}`}>
                <span>画质</span>
                <select aria-label="批量画质" value={detail.resolution} disabled={detailOptions.resolutions.length < 2} onChange={(event) => onPickDetail({ resolution: event.target.value as ImageResolution })}>
                  {detailOptions.resolutions.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
              </label>
            )}
            {model && detailOptions && detailOptions.qualities.length > 0 && (
              <label className="rs-detail">
                <span>精细度</span>
                <select aria-label="批量精细度" value={detail.quality} onChange={(event) => onPickDetail({ quality: event.target.value as ImageQuality })}>
                  {detailOptions.qualities.map((entry) => <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>)}
                </select>
              </label>
            )}
          </div>

          <div className="rs-mode-row">
            <span>生成模式</span>
            <div className="rs-segment" role="group" aria-label="批量部件生成方式">
              <button type="button" aria-pressed={partMode === 'free'} onClick={() => onPartModeChange('free')}>按皮肤全新生成</button>
              <button type="button" aria-pressed={partMode === 'template'} onClick={() => onPartModeChange('template')}>沿用模板轮廓</button>
            </div>
          </div>

          <StylePresetBox
            scope="batch-composer"
            compact
            presetId={stylePresetId}
            customPrompt={customStylePrompt}
            disabled={submitting}
            onChangePreset={onStylePresetChange}
            onChangeCustomPrompt={onCustomStylePromptChange}
          />

          <div className="rs-strategy-card" data-reskin-batch-dna-strategy>
            <div className="rs-strategy-head">
              <span className="rs-strategy-title">
                <Dna size={14} aria-hidden="true" />
                <strong>模板专属换皮策略（DNA 自动识别）</strong>
              </span>
            </div>

            <div className="rs-strategy-row">
              <span className="rs-strategy-label">副主体默认策略</span>
              <select
                className="rs-strategy-select"
                aria-label="批量副主体默认策略"
                value={batchCompanionPolicy}
                disabled={submitting}
                onChange={(event) => setBatchCompanionPolicy(event.target.value as ReskinCompanionPolicy)}
              >
                <option value="redesign">全新重画（按新角色主题）</option>
                <option value="harmonize">仅同调换色</option>
                <option value="hide">隐藏副主体</option>
              </select>
            </div>

            <div className="rs-strategy-row">
              <span className="rs-strategy-label">未传武器图时</span>
              <select
                className="rs-strategy-select"
                aria-label="批量默认武器策略"
                value={batchDefaultWeaponPolicy}
                disabled={submitting}
                onChange={(event) => setBatchDefaultWeaponPolicy(event.target.value as Exclude<ReskinWeaponPolicy, 'custom_ref'>)}
              >
                <option value="keep_original">保留原版武器</option>
                <option value="auto_theme">按新角色自动配武</option>
                <option value="hide">隐藏武器</option>
              </select>
            </div>

            <div className="rs-strategy-toggles">
              <label className="rs-design-toggle">
                <input
                  type="checkbox"
                  checked={batchSplitSharedLr}
                  disabled={submitting}
                  onChange={(event) => setBatchSplitSharedLr(event.target.checked)}
                />
                <span>左右共用部件独立生成（避免顺拐镜像）</span>
              </label>
              <label className="rs-design-toggle">
                <input
                  type="checkbox"
                  checked={batchHarmonizeEffects}
                  disabled={submitting}
                  onChange={(event) => setBatchHarmonizeEffects(event.target.checked)}
                />
                <span>特效序列帧主色自动同调</span>
              </label>
            </div>

            <label className="rs-strategy-budget-row">
              <span>单任务自动请求上限（可选）</span>
              <input
                type="number"
                min={1}
                max={99}
                step={1}
                className="rs-strategy-budget-input"
                aria-label="批量单任务自动请求上限"
                placeholder="不设上限"
                disabled={submitting}
                value={batchAutoBudgetCap ?? ''}
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  if (!raw) {
                    setBatchAutoBudgetCap(null);
                    return;
                  }
                  const parsed = Math.floor(Number(raw));
                  setBatchAutoBudgetCap(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
                }}
              />
            </label>
          </div>

          <div className="rs-toggle-stack">
            <label className="rs-design-toggle">
              <input type="checkbox" checked={withDesign} onChange={(event) => onWithDesignChange(event.target.checked)} />
              <span>先生成三视图和同姿势图（推荐）</span>
            </label>
            <label className="rs-design-toggle rs-auto-toggle">
              <input type="checkbox" data-reskin-batch-auto-toggle checked={autoAdvance} onChange={(event) => onAutoAdvanceChange(event.target.checked)} />
              <Zap size={13} aria-hidden="true" />
              <span>自动直出到动画预览（免中间确认）</span>
            </label>
          </div>
        </section>

        {items.length > 1 && (
          <label className="rs-batch-prompt-picker">
            <span>审稿预览条目</span>
            <select
              aria-label="选择要预览提示词的批量任务"
              value={items.some((entry) => entry.id === previewItemId) ? previewItemId : items[0].id}
              onChange={(event) => setPreviewItemId(event.target.value)}
            >
              {items.map((entry, idx) => {
                const tpl = templateMap.get(entry.templateId) ?? summaryMap.get(entry.templateId);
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
          onPromptGateChange={(gate) => {
            setBatchPromptGateState((prev) => {
              if (gate) return { itemId: activePreviewItemId, gate };
              return prev?.itemId === activePreviewItemId ? null : prev;
            });
          }}
          disabled={submitting || !activePreviewItem}
          heading="批量提示词"
          badge={batchPreview.label || undefined}
        />

        <div className="rs-composer-bar">
          {batchVlmProgress ? (
            <VlmReviewingInlineStatus progress={batchVlmProgress} />
          ) : (
            <p className="rs-cost">{estimateSummary}</p>
          )}
          {needsSetup ? (
            <button type="button" className="rs-send rs-send-full" onClick={onOpenSettings}>先配置模型接口</button>
          ) : (
            <button
              type="button"
              className={needsBatchPromptGen ? 'rs-send rs-send-full is-prompt-gen' : 'rs-send rs-send-full'}
              data-reskin-batch-submit
              data-reskin-prompt-gate={needsBatchPromptGen ? 'batch-composer' : undefined}
              disabled={!canSubmit || Boolean(batchVlmProgress)}
              onClick={() => {
                if (needsBatchPromptGen) {
                  batchPromptGate?.generatePrompt();
                } else {
                  void handleSubmit();
                }
              }}
            >
              {submitting
                ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在加入队列…</>
                : batchVlmProgress
                  ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在生成提示词…</>
                  : needsBatchPromptGen
                    ? <><Sparkles size={16} aria-hidden="true" />生成提示词</>
                    : <>全部开始{resolvedItems.length > 0 ? `（${resolvedItems.length} 个任务）` : ''}<ArrowRight size={16} /></>}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
