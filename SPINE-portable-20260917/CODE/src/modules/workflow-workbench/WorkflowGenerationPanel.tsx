import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Plus, RefreshCw, Sparkles, Upload, X } from 'lucide-react';
import type { ImageRecord, ReadyImageRecord } from '../role-production-workbench/projectDb';
import { projectDb } from '../role-production-workbench/projectDb';
import type { WorkflowRecord } from '../role-production-workbench/workflowContracts';
import { setWorkflowCore, updateWorkflow } from '../role-production-workbench/workflowRepository';
import { readImageBlob } from '../role-production-workbench/projectRepository';
import { listGenerationModelCatalogFromHost, type HostGenerationModelChoice, type UnavailableGenerationModel } from '../component-editor/generationModelChoices';
import { loadStaticTemplateCatalog } from '../template-index/staticTemplateRepository';
import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import { prepareWorkflowGeneration, createWorkflowPreparationBatch, planWorkflowGeneration, workflowBlobHash, SPLIT_RICHNESS_LABELS, WORKFLOW_REFERENCE_PURPOSES, STYLE_LOCK_PROMPT, type FrozenWorkflowGeneration, type WorkflowGenerationPlanInput, type WorkflowOutputKind, type WorkflowReferenceInput, type SplitRichness } from '../workflow-generation';
import { WorkflowFramePanel } from './WorkflowFramePanel';
import { WorkflowSliceSources } from './WorkflowSliceSources';
import { WorkflowImageOptions } from './WorkflowImageOptions';
import { WorkflowPromptEditor } from './WorkflowPromptEditor';
import { WorkflowExportInputs, exportPreviewKey, type ExportPreviewStatus } from './WorkflowExportInputs';
import { WorkflowGenerationStatus, WorkflowGenerationPlaceholders, WorkflowGenerationRecords } from './WorkflowGenerationStatus';
import { ImageTile, Empty, frameName, errorText } from './ui';
import { announceWorkflow, patchWorkflowForms } from './workflowActions';
import { runGenerationQueue, cancelGenerationQueue, recoverGenerationQueue, isGenerationQueueActive, isGenerationQueueRecovering, type GenerationQueueItem } from './generationRunner';
import { canGenerateCharacterSplit, characterSplitUnavailableReason } from './characterEligibility';
import './workflow-export-composer.css';

type Props = { project: WorkflowRecord; images: ImageRecord[]; onSaved: () => void; onImport: (purpose: 'reference' | 'weapon', replaceImageId?: string, referencePurpose?: string) => void; skipInitialRecovery?: boolean; restoredFormId?: string; onOpen: (image: ImageRecord) => void; onUseForSplit?: (image: ImageRecord) => Promise<void>; weaponPanel?: React.ReactNode; parent?: { image: ReadyImageRecord; intent: 'again' | 'correct' }; onCloseParent?: () => void; onSelectFrames?: () => void };
type CharacterTab = 'frames' | 'compose' | 'results';
type ActionScope = 'selected' | 'all' | 'remaining';
const outputNames: Record<WorkflowOutputKind, string> = { character: '角色', 'character-slice': '拆分图', weapon: '独立武器', 'export-components': 'EXPORT', 'reskin-sheet': '一键换皮', 'reskin-sheet-free': '换皮自由造型', 'reskin-weapon': '换皮武器', 'reskin-design': '换皮设定图', 'reskin-pose': '换皮同姿势图', 'reskin-pose-master': '换皮2K同姿势母版', 'reskin-appendages': '换皮连续柔体武器版', 'reskin-paperdoll': '换皮解剖展开躯干版', 'reskin-exploded': '换皮自由拆件图' };
type WorkingReference = { blob: Blob; sha256: string };
const workingKey = (image: ImageRecord) => JSON.stringify([image.imageId, image.blobId, image.pixelHash]);
const imageRef = (image: ImageRecord, working: WorkingReference, roles: WorkflowReferenceInput['roles'], purpose?: string): WorkflowReferenceInput => ({ imageId: image.imageId, version: image.pixelHash || image.fileHash, sha256: working.sha256, roles, sourceKind: image.generationId ? 'generated' : image.kind === 'character' ? 'imported-character' : image.kind === 'source-frame' ? 'template' : image.kind === 'weapon-reference' ? 'composed' : 'uploaded', purpose, templateId: image.templateId || undefined, blob: working.blob, ...(image.sourceDetails ? { frame: { animationName: image.sourceDetails.capture.spec.animationName, timeSeconds: image.sourceDetails.capture.spec.effectiveTimeMicros / 1e6, frameIndex: Math.round(image.sourceDetails.capture.spec.effectiveTimeMicros * 30 / 1e6), fps: 30, resourceHash: image.templateVersion || image.fileHash } } : {}) });
const backgroundOf = (value: unknown): FrozenWorkflowGeneration['parameters']['background'] => value === 'solid' || value === 'transparent' ? value : 'white';

export function WorkflowGenerationPanel({ project, images, onSaved, onImport, onOpen, onUseForSplit, weaponPanel, parent, onCloseParent, onSelectFrames, skipInitialRecovery = false, restoredFormId }: Props) {
  const wf = project.workflow, forms = wf.forms;
  const stepKinds: Partial<Record<number, WorkflowOutputKind>> = { 1: 'character', 2: 'character-slice', 3: 'weapon', 4: 'export-components' };
  const outputKind: WorkflowOutputKind = parent?.image.generationSnapshot?.outputKind || (parent ? 'character' : stepKinds[wf.step] || 'character');
  const slicePage = outputKind === 'character-slice' && !parent;
  const exportPage = outputKind === 'export-components';
  const [sliceTab, setSliceTab] = useState<'sources' | 'results'>(forms.sliceTab === 'results' ? 'results' : 'sources');
  const [selectingSliceId, setSelectingSliceId] = useState<string | null>(null);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [tab, setTab] = useState<CharacterTab>(['frames', 'compose', 'results'].includes(String(forms.characterTab)) ? forms.characterTab === 'frames' && project.mode !== 'template' ? 'compose' : forms.characterTab as CharacterTab : project.mode === 'template' ? 'frames' : 'compose');
  const [selectedFrameId, setSelectedFrameId] = useState(String(forms.characterFrameId || '')), [selectingFrame, setSelectingFrame] = useState(false);
  const [description, setDescription] = useState(slicePage ? String(forms.sliceDescription || '') : wf.description), [correction, setCorrection] = useState(''), [error, setError] = useState(''), [preparing, setPreparing] = useState(false), [modelsBusy, setModelsBusy] = useState(false);
  const [choices, setChoices] = useState<HostGenerationModelChoice[]>([]), [modelId, setModelId] = useState(String(wf.generationConfig.modelId || '')), [modelReload, setModelReload] = useState(0);
  const [unavailableModels, setUnavailableModels] = useState<UnavailableGenerationModel[]>([]), [providerId, setProviderId] = useState('');
  const [modelsError, setModelsError] = useState('');
  const [size, setSize] = useState(String(wf.generationConfig.size || '1024x1024')), [background, setBackground] = useState(backgroundOf(wf.generationConfig.background)), [backgroundColor, setBackgroundColor] = useState(String(wf.generationConfig.backgroundColor || '#ffffff')), [count, setCount] = useState(Number(wf.generationConfig.count || 1));
  const [actionScope, setActionScope] = useState<ActionScope>(forms.actionScope === 'all' || forms.actionScope === 'remaining' ? forms.actionScope : 'selected');
  const preparingRef = useRef(false);
  const modelSelectionRevision = useRef(0);
  const [workingInputs, setWorkingInputs] = useState<{ key: string; entries: Record<string, WorkingReference>; error: string }>({ key: '', entries: {}, error: '' });
  const [richness, setRichness] = useState<SplitRichness>((forms.richness as SplitRichness) || 'standard'), [scope, setScope] = useState<'include' | 'separate'>(forms.handheldScope === 'separate' ? 'separate' : 'include');
  const [templates, setTemplates] = useState<StaticTemplate[]>([]), [exportTemplateId, setExportTemplateId] = useState(String(forms.exportTemplateId || project.templateId || '')), [exportPath, setExportPath] = useState(String(forms.exportPath || ''));
  const [templatesLoading, setTemplatesLoading] = useState(true), [templatesError, setTemplatesError] = useState('');
  const [exportPreview, setExportPreview] = useState<{ key: string; status: ExportPreviewStatus }>({ key: '', status: 'loading' });
  const ids = (forms.referenceIds as string[] | undefined) || [], purposes = (forms.referencePurposes as Record<string, string> | undefined) || {};
  const refs = ids.map(id => images.find(i => i.imageId === id)).filter((x): x is ImageRecord => !!x && x.lifecycle === 'active');
  const frames = wf.orderedFrameIds.map(id => images.find(i => i.imageId === id)).filter((x): x is ReadyImageRecord => !!x && x.kind === 'source-frame' && x.workingStatus === 'ready' && x.lifecycle === 'active');
  const selectedFrame = frames.find(image => image.imageId === selectedFrameId);
  const currentCore = images.find(i => i.imageId === wf.coreImageId && i.lifecycle === 'active');
  const sliceSources = images.filter(image => image.projectId === project.projectId && image.kind === 'character' && image.lifecycle === 'active' && !!image.generationId);
  const parentRequest = parent?.image.generationSnapshot?.requestSnapshot as unknown as FrozenWorkflowGeneration | undefined;
  const originalCoreId = parentRequest?.references.find(ref => ref.roles.includes('generated-character'))?.imageId ?? (parent && outputKind === 'character' ? parent.image.imageId : null);
  const core = parent ? images.find(image => image.imageId === originalCoreId) ?? (parent.image.imageId === originalCoreId ? parent.image : undefined) : slicePage ? sliceSources.find(image => image.imageId === wf.coreImageId && image.workingStatus === 'ready') : currentCore;
  const characters = images.filter(i => i.kind === 'character' && i.workingStatus === 'ready' && i.lifecycle === 'active');
  const weapon = images.find(i => i.imageId === forms.weaponImageId && i.workingStatus === 'ready');
  const boundExport = parentRequest?.references.find(reference => reference.roles.includes('template-export-layout'));
  const effectiveExportTemplateId = parent ? boundExport?.templateId || '' : exportTemplateId;
  const exportTemplate = templates.find(t => t.templateId === effectiveExportTemplateId), exportFiles = exportTemplate?.files.filter(f => /^export\//i.test(f.relativePath) && /\.png$/i.test(f.relativePath)) || [];
  const effectiveExportPath = parent ? boundExport?.templateResourceId || '' : exportPath || (exportFiles.length === 1 ? exportFiles[0].relativePath : '');
  const exportFile = exportFiles.find(f => f.relativePath === effectiveExportPath);
  const exportImageKey = exportPreviewKey(effectiveExportTemplateId, exportFile), exportImageStatus = exportPreview.key === exportImageKey ? exportPreview.status : 'loading';
  const choice = choices.find(c => c.id === modelId), caps = choice?.capabilities;
  const providers = [...new Map([...choices, ...unavailableModels].map(model => [model.providerId, model])).values()];
  const selectedProviderId = choice?.providerId || providerId || providers[0]?.providerId || '';
  const visibleChoices = choices.filter(model => model.providerId === selectedProviderId);
  const unavailableChoices = unavailableModels.filter(model => model.providerId === selectedProviderId);
  const queue = (forms.generationQueue as GenerationQueueItem[] | undefined) || [];
  const queueBusy = isGenerationQueueActive(project.projectId), recovering = isGenerationQueueRecovering(project.projectId);
  const ongoing = queue.some(i => ['sending', 'generating'].includes(i.status));
  const outputQueue = queue.filter(item => item.request.outputKind === outputKind);
  const outputOngoing = outputQueue.some(item => ['sending', 'generating'].includes(item.status));
  const hasPendingOutput = preparing || outputQueue.some(item => ['queued', 'sending', 'generating'].includes(item.status) && !item.savedOutputIndices?.length);
  const otherRunning = queue.find(item => item.request.outputKind !== outputKind && ['sending', 'generating'].includes(item.status));
  const remainingFrames = currentCore?.sourceFrameId ? frames.filter(frame => frame.imageId !== currentCore.sourceFrameId) : frames;
  const planFrames = outputKind === 'character' && project.mode === 'template' ? !currentCore || actionScope === 'selected' ? selectedFrame ? [selectedFrame] : [] : actionScope === 'remaining' ? remainingFrames : frames : [null];
  const requestCount = parent ? 1 : planFrames.length * count;
  const parentReferences = parentRequest?.references.filter(reference => !reference.roles.includes('template-export-layout')) || [];
  const workingImages = [...new Map((parent ? [parent.image] : [...(core ? [core] : []), ...(outputKind === 'character' ? [...planFrames.filter((frame): frame is ReadyImageRecord => !!frame), ...refs] : []), ...(outputKind === 'weapon' && weapon ? [weapon] : [])]).map(image => [workingKey(image), image])).values()];
  const workingInputKey = JSON.stringify([project.projectId, workingImages.map(workingKey), parentReferences.map(reference => [reference.imageId, reference.sha256, reference.version])]);
  const referencesLoading = workingInputs.key !== workingInputKey;
  useEffect(() => {
    let active = true;
    void (async () => {
      const requiredImages = [...workingImages];
      if (parent) {
        for (const imageId of new Set([parent.image.imageId, ...parentReferences.map(reference => reference.imageId)])) {
          const image = await projectDb.images.get(imageId);
          if (!image || image.projectId !== project.projectId || image.workingStatus !== 'ready') throw new Error('父图或原绑定参考不可读，请恢复原图后再试。');
          const row = await projectDb.imageBlobs.get(image.blobId);
          if (!row?.blob?.size || row.imageId !== image.imageId) throw new Error('父图或原绑定参考的工作 PNG 已丢失，请恢复原图后再试。');
          const expected = parentReferences.filter(reference => reference.imageId === imageId);
          if (expected.length) {
            const hashes = [await workflowBlobHash(row.blob)];
            if (expected.some(reference => !hashes.includes(reference.sha256)) && image.originalBlobId !== image.blobId) {
              const original = await projectDb.imageBlobs.get(image.originalBlobId);
              if (original?.imageId === imageId && original.blob?.size) hashes.push(await workflowBlobHash(original.blob));
            }
            if (expected.some(reference => !hashes.includes(reference.sha256))) throw new Error('原绑定参考与历史记录不一致，请恢复原图后再试。');
          }
          if (!requiredImages.some(existing => existing.imageId === imageId)) requiredImages.push(image);
        }
      }
      return Promise.all(requiredImages.map(async image => {
      if (image.workingStatus !== 'ready') throw new Error('参考图尚未准备为工作 PNG。');
      const blob = await readImageBlob(image.blobId);
      return [workingKey(image), { blob, sha256: await workflowBlobHash(blob) }] as const;
      }));
    })().then(entries => { if (active) setWorkingInputs({ key: workingInputKey, entries: Object.fromEntries(entries), error: '' }); }).catch(reason => { if (active) setWorkingInputs({ key: workingInputKey, entries: {}, error: errorText(reason) }); });
    return () => { active = false; };
  }, [workingInputKey]);
  function referenceFor(image: ImageRecord, roles: WorkflowReferenceInput['roles'], purpose?: string) {
    const working = workingInputs.entries[workingKey(image)];
    if (referencesLoading || !working) throw new Error(workingInputs.error || '正在读取工作 PNG 参考…');
    return imageRef(image, working, roles, purpose);
  }
  useEffect(() => {
    let active = true;
    const selectionRevision = modelSelectionRevision.current;
    setModelsBusy(true); setModelsError('');
    void listGenerationModelCatalogFromHost('component').then(({ choices: available, unavailable }) => {
      if (!active) return;
      setChoices(available); setUnavailableModels(unavailable);
      // A late refresh may update the catalog, but must not undo a user's selection.
      if (modelSelectionRevision.current === selectionRevision) setModelId(current => current || available.find(model => !providerId || model.providerId === providerId)?.id || '');
    }).catch(e => { if (active) setModelsError(errorText(e)); }).finally(() => { if (active) setModelsBusy(false); });
    return () => { active = false; };
  }, [modelReload]);
  useEffect(() => {
    if (!modelsError) return;
    const retry = () => { if (document.visibilityState === 'visible') setModelReload(n => n + 1); };
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    document.addEventListener('visibilitychange', retry);
    return () => { window.removeEventListener('focus', retry); window.removeEventListener('online', retry); document.removeEventListener('visibilitychange', retry); };
  }, [modelsError]);
  useEffect(() => { const ac = new AbortController(); void loadStaticTemplateCatalog(ac.signal).then(c => { setTemplates(c.templates); setTemplatesError(''); }).catch(e => { if (!ac.signal.aborted) setTemplatesError(errorText(e)); }).finally(() => { if (!ac.signal.aborted) setTemplatesLoading(false); }); return () => ac.abort(); }, []);
  useEffect(() => {
    if (!exportPage || parent || exportPath || !effectiveExportPath) return;
    setExportPath(effectiveExportPath);
    void form({ exportTemplateId: effectiveExportTemplateId, exportPath: effectiveExportPath });
  }, [exportPage, !!parent, exportPath, effectiveExportPath, effectiveExportTemplateId]);
  useEffect(() => { setDescription(slicePage ? String(forms.sliceDescription || '') : wf.description); setSize(String(wf.generationConfig.size || '1024x1024')); setBackground(backgroundOf(wf.generationConfig.background)); setBackgroundColor(String(wf.generationConfig.backgroundColor || '#ffffff')); setCount(Number(wf.generationConfig.count || 1)); setModelId(String(wf.generationConfig.modelId || '')); setProviderId(''); setSelectedFrameId(String(forms.characterFrameId || '')); setActionScope(forms.actionScope === 'all' || forms.actionScope === 'remaining' ? forms.actionScope : 'selected'); setRichness((forms.richness as SplitRichness) || 'standard'); setScope(forms.handheldScope === 'separate' ? 'separate' : 'include'); setExportTemplateId(String(forms.exportTemplateId || project.templateId || '')); setExportPath(String(forms.exportPath || '')); }, [project.projectId, forms.historyRestoreId]);
  useEffect(() => { if (['frames', 'compose', 'results'].includes(String(forms.characterTab))) setTab(forms.characterTab === 'frames' && project.mode !== 'template' ? 'compose' : forms.characterTab as CharacterTab); }, [forms.characterTab, project.mode]);
  useEffect(() => { setSelectedFrameId(String(forms.characterFrameId || '')); }, [forms.characterFrameId]);
  useEffect(() => { setSliceTab(forms.sliceTab === 'results' ? 'results' : 'sources'); }, [forms.sliceTab, project.projectId]);
  useEffect(() => { if (selectingSliceId === wf.coreImageId) setSelectingSliceId(null); }, [selectingSliceId, wf.coreImageId]);
  useEffect(() => { setCorrection(restoredFormId && forms.historyRestoreId === restoredFormId && forms.restoredHistoryIntent === 'correct' && wf.focusedImageId === parent?.image.imageId ? String(forms.restoredCorrection || '') : ''); if(parent) setTab('results'); }, [parent?.image.imageId, parent?.intent, restoredFormId]);
  useEffect(() => { if (!skipInitialRecovery) void recoverGenerationQueue(project.projectId).catch(e => setError(errorText(e))); }, [project.projectId]);
  useEffect(() => { if (!queue.some(item => ['sending','generating'].includes(item.status))) return; const timer = setInterval(() => { void recoverGenerationQueue(project.projectId).catch(e => setError(errorText(e))); }, 3000); return () => clearInterval(timer); }, [project.projectId, queue.some(item => ['sending','generating'].includes(item.status))]);
  async function settings(patch: Record<string, unknown>) { try { await updateWorkflow(project.projectId, { generationConfig: { ...wf.generationConfig, modelId, size, background, backgroundColor, count, ...patch } }); onSaved(); } catch(e) { setError(errorText(e)); } }
  async function form(patch: Record<string, unknown>) { try { await patchWorkflowForms(project.projectId, patch); onSaved(); } catch(e) { setError(errorText(e)); } }
  async function saveDescription() {
    if (slicePage) await patchWorkflowForms(project.projectId, { sliceDescription: description });
    else await updateWorkflow(project.projectId, { description });
    onSaved();
  }
  function showTab(next: CharacterTab) { setTab(next); if (!parent && outputKind === 'character') void form({ characterTab: next }); }
  function showSliceTab(next: 'sources' | 'results') { setSliceTab(next); void form({ sliceTab: next }); }
  async function selectSliceSource(image: ImageRecord) {
    if (selectingSliceId || preparing || !sliceSources.some(source => source.imageId === image.imageId && source.workingStatus === 'ready')) return;
    setError(''); setSelectingSliceId(image.imageId);
    try {
      await setWorkflowCore(project.projectId, image.imageId);
      onSaved();
    } catch (reason) { setSelectingSliceId(null); setError(errorText(reason)); }
  }
  async function openFrame(image: ReadyImageRecord) {
    if (selectingFrame) return;
    setSelectingFrame(true); setError('');
    try {
      await patchWorkflowForms(project.projectId, { characterFrameId: image.imageId, characterTab: 'compose', actionScope: 'selected' });
      setSelectedFrameId(image.imageId); setActionScope('selected'); setTab('compose'); onSaved();
    } catch (reason) { setError(errorText(reason)); } finally { setSelectingFrame(false); }
  }
  function currentRefs(frame?: ImageRecord | null): WorkflowReferenceInput[] {
    if (parent?.image.generationSnapshot?.requestSnapshot) return (parent.image.generationSnapshot.requestSnapshot as unknown as FrozenWorkflowGeneration).references;
    const result: WorkflowReferenceInput[] = [];
    if (core) result.push(referenceFor(core, ['generated-character']));
    if (outputKind === 'character') { if (frame) result.push(referenceFor(frame, ['template-pose'])); refs.forEach(image => result.push(referenceFor(image, ['uploaded-reference'], purposes[image.imageId] || '角色内容'))); }
    if (outputKind === 'weapon' && weapon) result.push(referenceFor(weapon, ['weapon-reference']));
    if (outputKind === 'export-components' && exportTemplate && exportFile) result.push({ imageId: `${exportTemplate.templateId}:${exportFile.relativePath}`, version: exportTemplate.version, sha256: exportFile.sha256, roles: ['template-export-layout'], sourceKind: 'template', templateId: exportTemplate.templateId, templateResourceId: exportFile.relativePath, artifactRef: 'pending' });
    return result;
  }
  function planInput(frame?: ImageRecord | null): WorkflowGenerationPlanInput { return { projectId: project.projectId, outputKind, intent: parent?.intent || 'new', userPrompt: description, correctionPrompt: parent?.intent === 'correct' ? correction : '', richness, handheldScope: scope, parameters: { size, background, ...(background === 'solid' ? { backgroundColor } : {}), quality: 'auto' }, references: currentRefs(frame), ...(parent ? { parent: { image: parent.intent === 'correct' ? referenceFor(parent.image, ['parent-image']) : { imageId: parent.image.imageId }, request: parentRequest || null } } : {}) }; }
  let plans: ReturnType<typeof planWorkflowGeneration>[] = [], planError = '';
  try { plans = (parent ? [null] : planFrames).map(frame => planWorkflowGeneration(planInput(frame))); } catch(error) { planError = errorText(error); }
  const planned = plans[0], previewRefs = planned?.references ?? [], prompt = planned?.finalPrompt || '';
  const actualRichness = planned?.richness ?? parentRequest?.richness ?? richness, actualScope = planned?.handheldScope ?? parentRequest?.handheldScope ?? scope;
  const maxReferences = Math.max(0, ...plans.map(plan => plan.references.length));
  const frameIssue = !parent && outputKind === 'character' && project.mode === 'template'
    ? selectingFrame ? '正在保存所选帧…' : (!currentCore || actionScope === 'selected') && !selectedFrame ? '请点击一张已保存帧，明确本次生图的姿态来源。' : actionScope !== 'selected' && frames.length !== wf.orderedFrameIds.length ? '有参考帧不可读，请返回选帧页检查。' : '' : '';
  const sliceIssue = slicePage ? selectingSliceId ? '正在保存所选角色图…' : !core ? wf.coreImageId ? '原选图不可用于生成拆分图，请从上一步角色结果重新选择。' : '请从上一步角色结果中选择一张图。' : '' : '';
  const exportIssue = exportPage ? templatesLoading ? '正在读取模板 EXPORT…' : templatesError || (!exportFile ? effectiveExportPath ? '原选模板 PNG 不可用，请重新选择。' : '请选择模板 export 目录中的实际 PNG。' : exportImageStatus === 'loading' ? '正在加载模板 PNG…' : exportImageStatus === 'failed' ? '模板 EXPORT PNG 读取失败，请重新加载或换图。' : '') : '';
  const invalid = exportIssue || (modelsBusy ? '正在读取已配置模型…' : modelsError) || frameIssue || sliceIssue || (!choice ? modelsBusy ? '正在读取已配置模型…' : '没有可用于参考图生成的模型，请打开 API 与模型。' : !choice.credentialConfigured ? '所选供应商尚未配置可用凭据。' : !['fixture_verified','live_safe_verified','live_verified'].includes(choice.verificationState) ? '所选模型的当前配置尚未验证，请在 API 与模型中检查。' : !caps?.supportedSizes.includes(size) ? '所选模型不支持当前尺寸，请重新选择。' : !Number.isInteger(count) || count < 1 || count > 8 ? '候选数量须为 1 至 8。' : !parent && outputKind === 'character' && !frames.length && !refs.length && !core ? '请先选择动作帧或上传参考图。' : !requestCount ? '没有待生成动作；可选择全部所选帧或添加动作帧。' : parent?.intent === 'correct' && !correction.trim() ? '请填写本次修正内容。' : referencesLoading ? '正在读取工作 PNG 参考…' : workingInputs.error || planError || (maxReferences > (caps?.maxReferenceCount || 0) ? `本次最多需要 ${maxReferences} 张实际参考，模型最多支持 ${caps?.maxReferenceCount || 0} 张。` : planned?.parameters.background === 'transparent' && caps?.supportsAlpha !== true ? '所选模型的透明输出能力未确认。' : ''));
  function selectFrames() { if(outputKind === 'character' && !parent) showTab('frames'); else onSelectFrames?.(); }
  async function generate() {
    if (invalid || !choice || !caps || preparingRef.current || isGenerationQueueActive(project.projectId)) return; preparingRef.current = true; setPreparing(true); setError('');
    if (slicePage) setSliceTab('results');
    try {
      await updateWorkflow(project.projectId, { ...(parent || slicePage ? {} : { description }), generationConfig: { modelId, size, background, backgroundColor, count } });
      if (slicePage) await patchWorkflowForms(project.projectId, { sliceDescription: description });
      const frozen: FrozenWorkflowGeneration[] = [];
      const batch = createWorkflowPreparationBatch(project.projectId);
      for (const [frameIndex, frame] of (parent ? [null] : planFrames).entries()) for (let n = 0; n < (parent ? 1 : count); n++) {
        const input = planInput(frame);
        const request = await prepareWorkflowGeneration({ ...input, model: choice, capabilities: caps }, batch);
        if (request.finalPrompt !== plans[frameIndex]?.finalPrompt) throw new Error('发送提示词与预览不一致，已停止发送。');
        frozen.push(request);
      }
      if (slicePage) { await patchWorkflowForms(project.projectId, { sliceTab: 'results' }); setSliceTab('results'); }
      if (parent || outputKind !== 'character') setTab('results');
      onCloseParent?.();
      void runGenerationQueue(project.projectId, frozen).catch(e => setError(errorText(e))).finally(onSaved);
      announceWorkflow(project.projectId);
    } catch (e) { setError(errorText(e)); } finally { preparingRef.current = false; setPreparing(false); }
  }
  const results = images.filter(i => i.projectId === project.projectId && i.lifecycle === 'active' && i.kind === outputKind);
  const characterPage = outputKind === 'character' && !parent;
  async function continueActions(image: ImageRecord) {
    try { await setWorkflowCore(project.projectId, image.imageId); await patchWorkflowForms(project.projectId, { actionScope: 'remaining', characterTab: 'compose' }); setActionScope('remaining'); setTab('compose'); onSaved(); }
    catch (reason) { setError(errorText(reason)); }
  }
  const splitControls = outputKind === 'character-slice' && <div className="wf-highlight-controls"><label>拆分丰富度<select aria-label="拆分丰富度" disabled={!!parent} value={actualRichness} onChange={e => { setRichness(e.target.value as SplitRichness); void form({ richness: e.target.value }); }}>{Object.entries(SPLIT_RICHNESS_LABELS).map(([id, name]) => <option key={id} value={id}>{name}{id === 'standard' ? '（默认）' : ''}</option>)}</select></label><label>手持物<select aria-label="手持物范围" disabled={!!parent} value={actualScope} onChange={e => { setScope(e.target.value as 'include' | 'separate'); void form({ handheldScope: e.target.value }); }}><option value="include">完整拆出原手持物</option><option value="separate">由独立武器步骤处理</option></select></label>{actualRichness === 'detailed' && <small>完整脸部独立为一件</small>}{parent && !parentRequest?.richness && <small>历史来源未记录档位，本次采用标准拆件。</small>}</div>;
  const finalPromptDetails = <details open className="wf-prompt"><summary>查看最终提示词</summary>{plans.length > 1 ? plans.map((plan,index) => <div key={index}><strong>动作 {index + 1} · 每次 1 张</strong><p>{plan.finalPrompt}</p></div>) : <p>{prompt || planError || '补齐参考与修正内容后显示。'}</p>}<small>首项实际附图 {previewRefs.length} 张；同图的多个用途合并发送一次。</small></details>;
  const placeholders = <WorkflowGenerationPlaceholders queue={outputQueue} preparing={preparing} preparingCount={requestCount} label={outputNames[outputKind]} />;
  return <div className={`wf-generation ${characterPage ? `wf-character-page wf-character-${tab}` : ''} ${slicePage ? 'wf-slice-page' : ''} ${exportPage ? 'wf-export-page' : ''}`} data-generation-kind={outputKind} data-character-view={characterPage ? tab : undefined} data-slice-view={slicePage ? sliceTab : undefined}>
    {!slicePage && !exportPage && <aside className="wf-reference-rail">
      <section className="wf-panel"><div className="wf-panel-heading"><h2>{outputKind === 'character' ? '角色与参考' : '核心角色'}</h2></div><div className="wf-panel-body wf-stack">
        <label>{parent ? '父图原绑定角色' : '保持同一角色'}<select aria-label="核心角色" disabled={!!parent} value={parent ? originalCoreId || '' : wf.coreImageId || ''} onChange={e => { void setWorkflowCore(project.projectId, e.target.value || null).then(onSaved).catch(e => setError(errorText(e))); }}><option value="">{outputKind === 'character' ? '创建新角色' : '请选择角色'}</option>{parent && originalCoreId && !characters.some(image => image.imageId === originalCoreId) && <option value={originalCoreId}>{core?.displayName || core?.fileName || '原绑定角色（本地预览不可用）'}</option>}{characters.map(i => <option key={i.imageId} value={i.imageId}>{i.displayName || i.fileName}</option>)}</select></label>
        {core && <button className="wf-open-image" onClick={() => onOpen(core)}><ImageTile image={core} /></button>}
        {parent && <small>本次保留父图的原角色及参考，当前工作流核心不参与替换。</small>}
        {project.mode === 'template' && <><span className="wf-badge">{project.templateId}</span><button onClick={selectFrames} disabled={(outputKind !== 'character' || !!parent) && !onSelectFrames}>SPINE 动画选帧 <ChevronRight size={15} /></button></>}
        {outputKind === 'character' && project.mode === 'template' && currentCore && !parent && <div className="wf-stack"><label>动作生成范围<select aria-label="动作生成范围" value={actionScope} onChange={event => { setActionScope(event.target.value as ActionScope); void form({ actionScope: event.target.value }); }}><option value="selected">仅当前帧</option><option value="all">全部所选帧（{frames.length} 帧）</option><option value="remaining">其余动作（{remainingFrames.length} 帧）</option></select></label><small>每张动作图都引用上方实际角色。其余动作排除该角色图的来源帧。</small></div>}
        {outputKind === 'character' && !parent && <><button onClick={() => onImport('reference')}><Upload size={16} />上传参考图</button>{refs.map(image => <div className="wf-reference-card" key={image.imageId}><button className="wf-open-image" onClick={() => onOpen(image)}><ImageTile image={image} /></button><div><select aria-label={`${image.fileName} 的参考用途`} value={purposes[image.imageId] || '角色内容'} onChange={e => void form({ referencePurposes: { ...purposes, [image.imageId]: e.target.value } })}>{Object.keys(WORKFLOW_REFERENCE_PURPOSES).map(s => <option key={s}>{s}</option>)}</select><small>{image.width || image.originalWidth} × {image.height || image.originalHeight}</small><small>{WORKFLOW_REFERENCE_PURPOSES[(purposes[image.imageId] || '角色内容') as keyof typeof WORKFLOW_REFERENCE_PURPOSES]}</small><button aria-label={`替换参考 ${image.fileName}`} onClick={() => onImport('reference', image.imageId, purposes[image.imageId] || '角色内容')}>替换</button><button aria-label={`移除参考 ${image.fileName}`} onClick={() => void form({ referenceIds: ids.filter(id => id !== image.imageId) })}><X size={14} /></button></div></div>)}</>}
        {outputKind === 'weapon' && !parent && <><button onClick={() => onImport('weapon')}><Plus size={16} />上传武器参考</button>{weapon && <ImageTile image={weapon} />}</>}
      </div></section>
      {frames.length > 0 && !parent && <section className="wf-panel"><div className="wf-panel-heading"><h3>已保存动作帧</h3><span>{frames.length} 张</span></div><div className="wf-panel-body wf-stack">{frames.map((f, i) => <button className="wf-reference-card" key={f.imageId} aria-pressed={characterPage && selectedFrameId === f.imageId} aria-label={`切换生图参考帧 ${frameName(f)}`} onClick={() => characterPage ? void openFrame(f) : selectFrames()} disabled={selectingFrame || outputKind !== 'character' && !onSelectFrames}><ImageTile image={f} /><span>{i + 1}. {frameName(f)}</span></button>)}</div></section>}
    </aside>}
    <section className="wf-center wf-panel"><div className="wf-panel-heading"><div className="wf-tabs">{exportPage ? <h2>生成 EXPORT</h2> : slicePage ? <><button aria-label="上一步角色结果" aria-pressed={sliceTab === 'sources'} onClick={() => showSliceTab('sources')}>上一步角色结果 <span className="wf-count">{sliceSources.length}</span></button><button aria-label="拆分图结果" aria-pressed={sliceTab === 'results'} onClick={() => showSliceTab('results')}>拆分图结果 <span className="wf-count">{results.length}</span></button></> : <>{characterPage && project.mode === 'template' && <button aria-pressed={tab === 'frames'} onClick={() => showTab('frames')}>SPINE 动画选帧 <span className="wf-count">{frames.length}</span></button>}{characterPage && <button aria-pressed={tab === 'compose'} onClick={() => showTab('compose')}>角色生图</button>}<button aria-pressed={tab === 'results' || outputKind !== 'character'} onClick={() => showTab('results')}>{outputNames[outputKind]}结果 <span className="wf-count">{results.length}</span></button></>}</div>{characterPage && <span>{tab === 'frames' ? '先选姿态，再生成角色' : tab === 'compose' ? '核对输入后开始生成' : '选择实际结果继续创作'}</span>}</div>
      <WorkflowGenerationStatus queue={outputQueue} preparing={preparing} active={outputOngoing} resultsCount={results.length} recordCount={queue.length} onOpenRecords={() => setRecordsOpen(true)} />
      {characterPage && tab === 'frames' && error && <p className="wf-error" role="alert">{error}</p>}
      {characterPage && project.mode === 'template' && tab === 'frames' ? <WorkflowFramePanel project={project} onSaved={onSaved} onGenerate={image => void openFrame(image)} selectedFrameId={selectedFrameId} /> : <div className="wf-center-scroll">
        {slicePage && sliceTab === 'sources' && <WorkflowSliceSources images={sliceSources} frames={images.filter(image => image.projectId === project.projectId && image.kind === 'source-frame')} results={results} selectedId={core?.imageId} selectingId={selectingSliceId} disabled={preparing || !!selectingSliceId} onSelect={image => void selectSliceSource(image)} onOpen={onOpen} />}
        {characterPage && tab === 'compose' && <section className="wf-composition" data-generation-input>
          <div className="wf-input-title"><h2>{project.mode === 'template' ? '本次姿态参考' : '本次参考图'}</h2><span>{planFrames.filter(Boolean).length || refs.length} 张 · 点击可查看大图</span>{project.mode === 'template' && <button onClick={selectFrames}>更换 / 添加帧</button>}</div>
          {project.mode === 'template' ? planFrames.length ? <div className={`wf-input-stage ${planFrames.length > 1 ? 'wf-input-stage-multiple' : ''}`}>{planFrames.map(frame => frame && <figure key={frame.imageId} data-generation-frame-id={frame.imageId}><button className="wf-open-image" aria-label={`查看本次参考帧 ${frameName(frame)}`} onClick={() => onOpen(frame)}><ImageTile image={frame} original /></button><figcaption><strong>{frameName(frame)}</strong><span>{project.templateId} · 仅参考姿态</span></figcaption></figure>)}</div> : <Empty title="选择一张帧图开始"><p>在选帧页点击已保存帧，图片会在这里显示。</p><button className="wf-primary" onClick={selectFrames}>选择动作帧</button></Empty> : refs.length || core ? <div className="wf-input-stage wf-input-stage-multiple">{[...(core ? [core] : []), ...refs.filter(image => image.imageId !== core?.imageId)].map(image => <figure key={image.imageId}><button className="wf-open-image" onClick={() => onOpen(image)}><ImageTile image={image} original /></button><figcaption><strong>{image.displayName || image.fileName}</strong><span>{image.imageId === core?.imageId ? '保持此角色' : purposes[image.imageId] || '角色内容'}</span></figcaption></figure>)}</div> : <Empty title="添加角色参考图"><p>可组合角色内容、画风、姿态和服装装备参考。</p><button className="wf-primary" onClick={() => onImport('reference')}>上传参考图</button></Empty>}

          <WorkflowPromptEditor value={description} onChange={setDescription} onSave={() => updateWorkflow(project.projectId, { description }).then(onSaved)} onError={reason => setError(errorText(reason))} />

        </section>}
        {characterPage && tab === 'compose' && <section className="wf-generation-dock" aria-label="生成进度与结果">
          {otherRunning && <p className="wf-other-task">{outputNames[otherRunning.request.outputKind]}任务仍在进行，请到对应步骤查看进度。</p>}
          <div className="wf-dock-actions"><h3>最近结果</h3><button onClick={() => showTab('results')}>查看全部角色结果 · {results.length}</button></div>
          {results.length > 0 || hasPendingOutput ? <div className="wf-recent-results">{placeholders}{results.slice(-3).reverse().map(image => <article key={image.imageId} data-recent-result-id={image.imageId}><button className="wf-open-image" aria-label={`查看生成结果 ${image.displayName || image.fileName}`} onClick={() => onOpen(image)}><ImageTile image={image} /></button><div><strong>{image.displayName || image.fileName}</strong><small>{frames.find(frame => frame.imageId === image.sourceFrameId) ? `来源：${frameName(frames.find(frame => frame.imageId === image.sourceFrameId)!)}` : image.generationId ? '角色生成结果' : '导入的完整角色'}</small><button disabled={!canGenerateCharacterSplit(image) || !onUseForSplit} title={characterSplitUnavailableReason(image)} onClick={() => void onUseForSplit?.(image).catch(reason => setError(errorText(reason)))}>用此图生成拆分图</button>{!canGenerateCharacterSplit(image) && <small>{characterSplitUnavailableReason(image)}</small>}</div></article>)}</div> : !hasPendingOutput && <p className="wf-dock-empty">生成结果将在这里显示，可直接选择一张继续生成拆分图。</p>}
        </section>}
        {outputKind === 'weapon' && !parent && weaponPanel}
        {parent && <section className="wf-parent-card"><ImageTile image={parent.image} /><strong>{parent.intent === 'correct' ? '修正此图' : '再次生成'}</strong><button onClick={onCloseParent}>关闭修正</button></section>}
        {exportPage && <section className="wf-export-composition">
          <WorkflowExportInputs core={core} characters={characters} coreId={parent ? originalCoreId || '' : wf.coreImageId || ''} bound={!!parent}
            templates={templates} templateId={effectiveExportTemplateId} files={exportFiles} file={exportFile} path={effectiveExportPath}
            catalogLoading={templatesLoading} catalogError={templatesError} status={exportImageStatus}
            onCore={id => { void setWorkflowCore(project.projectId, id || null).then(onSaved).catch(e => setError(errorText(e))); }}
            onTemplate={id => { setExportTemplateId(id); setExportPath(''); void form({ exportTemplateId: id, exportPath: '' }); }}
            onPath={path => { setExportPath(path); void form({ exportPath: path }); }}
            onStatus={(key, status) => setExportPreview({ key, status })} onOpen={onOpen} />
          <WorkflowPromptEditor label={parent?.intent === 'correct' ? '修正内容' : 'EXPORT补充要求'} title={parent?.intent === 'correct' ? 'EXPORT 修正提示词' : parent ? 'EXPORT 原请求提示词' : 'EXPORT 提示词 / 补充要求'}
            value={parent?.intent === 'correct' ? correction : parent?.intent === 'again' ? parentRequest?.userPrompt || '' : description}
            readOnly={parent?.intent === 'again'} onChange={parent?.intent === 'correct' ? setCorrection : setDescription}
            onSave={parent ? async () => {} : saveDescription} onError={reason => setError(errorText(reason))}
            placeholder="补充本次 EXPORT 的服装、部件和细节要求。角色外观与模板布局由上方两张实际参考图提供。" />
          {finalPromptDetails}
          <div className="wf-dock-actions"><h3>EXPORT 结果</h3><small>生成后逐张保存在下方</small></div>
        </section>}
        {(!characterPage || tab === 'results') && (!slicePage || sliceTab === 'results') && <>{placeholders}<div className="wf-result-grid">{results.map(image => <article key={image.imageId} data-result-image-id={image.imageId} className={`wf-result-card ${core?.imageId === image.imageId ? 'is-selected' : ''}`}><button className="wf-open-image" onClick={() => onOpen(image)}><ImageTile image={image} /></button><div className="wf-card-copy"><strong>{image.displayName || image.fileName}</strong>{outputKind === 'character-slice' && <small>来源角色：{images.find(source => source.imageId === image.generationSnapshot?.coreImageId)?.displayName || images.find(source => source.imageId === image.generationSnapshot?.coreImageId)?.fileName || '原角色图（本地不可用）'}</small>}{outputKind === 'character' && <><small>{frames.find(frame => frame.imageId === image.sourceFrameId) ? `来源帧：${frameName(frames.find(frame => frame.imageId === image.sourceFrameId)!)}` : image.generationId ? '角色生成结果' : '导入的完整角色'}</small><button className="wf-primary" disabled={!canGenerateCharacterSplit(image) || !onUseForSplit} title={characterSplitUnavailableReason(image)} onClick={() => void onUseForSplit?.(image).catch(reason => setError(errorText(reason)))}>用此图生成拆分图</button>{!canGenerateCharacterSplit(image) && <small>{characterSplitUnavailableReason(image)}</small>}<button aria-pressed={core?.imageId === image.imageId} onClick={() => void setWorkflowCore(project.projectId, image.imageId).then(onSaved).catch(e => setError(errorText(e)))}>{core?.imageId === image.imageId ? '当前核心角色' : '选为核心角色'}</button>{project.mode === 'template' && <button onClick={() => void continueActions(image)}>用此角色生成其余动作</button>}</>}<button onClick={() => onOpen(image)}>查看与操作</button></div></article>)}</div>
        {!results.length && !hasPendingOutput && <Empty title={outputOngoing ? `正在生成${outputNames[outputKind]}，结果会逐张保存` : recovering ? '正在检查已有任务…' : `尚未生成${outputNames[outputKind]}`}><p>{outputOngoing ? '可以离开此页，回来后继续查看结果。' : recovering ? '正在读取已有任务状态，没有开始新的生成。' : '选好输入图片，填写描述与配置后开始生成。'}</p>{characterPage && <button className="wf-primary" onClick={() => showTab('compose')}>返回角色生图</button>}</Empty>}
        {characterPage && results.length > 0 && <div className="wf-results-return"><button onClick={() => showTab('compose')}>返回角色生图</button><span>选择哪张结果，拆分图就使用哪张角色图。</span></div>}
        {characterPage && error && <p className="wf-error" role="alert">{error}</p>}</>}
      </div>}
    </section>
    <aside className="wf-config wf-panel"><div className="wf-panel-heading"><h2>本次生成</h2><button aria-label="重新读取模型配置" onClick={() => setModelReload(n => n + 1)}><RefreshCw size={15} /></button></div><div className="wf-config-scroll">
      {slicePage && <section className="wf-slice-selected" data-slice-selected-source={core?.imageId || ''}><h3>本次拆分源图</h3>{core ? <><div><button className="wf-open-image" aria-label="查看本次拆分源图" onClick={() => onOpen(core)}><ImageTile image={core} /></button><div><strong>{core.displayName || core.fileName}</strong><small>{core.width} × {core.height} · 继承此图画风</small><button onClick={() => showSliceTab('sources')}>从角色结果换图</button></div></div></> : <p>{sliceIssue || '在左侧角色结果中点击一张图。'}</p>}{(selectingSliceId || workingInputs.error) && <p className="wf-error" role="alert">{selectingSliceId ? '正在保存所选角色图…' : workingInputs.error}</p>}</section>}
      {slicePage && splitControls}
      {characterPage && <details className="wf-style-lock"><summary><strong>风格锁 · 已内置</strong><span>自动随角色提示词发送</span><span>查看内容</span></summary><p>{STYLE_LOCK_PROMPT}</p><small>模板帧仅提供姿态。补充画风参考与此风格锁共同约束生成，实际效果以模型结果为准。</small></details>}
      {!characterPage && !exportPage && <label>{parent?.intent === 'correct' ? '本次修正内容' : parent ? '原请求内容' : outputKind === 'character' ? '角色描述' : '补充要求'}<textarea aria-label={parent?.intent === 'correct' ? '修正内容' : slicePage ? '拆分补充要求' : '角色描述'} readOnly={parent?.intent === 'again'} value={parent?.intent === 'correct' ? correction : parent?.intent === 'again' ? parentRequest?.userPrompt || '' : description} onChange={e => parent?.intent === 'correct' ? setCorrection(e.target.value) : setDescription(e.target.value)} onBlur={() => { if(!parent) void saveDescription().catch(e => setError(errorText(e))); }} placeholder={outputKind === 'character' ? '描述角色外观、服装和装备' : '可选，补充本次生成要求'} /></label>}
      <div className="wf-two"><label>供应商<select aria-label="生图供应商" value={selectedProviderId} onChange={e => { modelSelectionRevision.current++; const id = e.target.value; const next = choices.find(c => c.providerId === id)?.id || ''; setProviderId(id); setModelId(next); void settings({ modelId: next }); }}><option value="" disabled>选择供应商</option>{providers.map(provider => <option key={provider.providerId} value={provider.providerId}>{provider.providerName}</option>)}</select></label><label>模型<select aria-label="生图模型" value={modelId} onChange={e => { modelSelectionRevision.current++; setModelId(e.target.value); void settings({ modelId: e.target.value }); }}><option value="">选择模型</option>{modelId && !choice && <option value={modelId} disabled>原选模型已不可用，请重新选择</option>}{visibleChoices.map(c => <option key={c.id} value={c.id}>{c.modelName}</option>)}{unavailableChoices.map(model => <option key={model.localModelId} value={`unavailable:${model.localModelId}`} disabled>{model.modelName} · {model.reason}</option>)}</select></label></div>
      {modelsBusy && <p className="wf-model-availability" role="status">正在连接工作台并读取模型配置…</p>}
      {modelsError && <div className="wf-model-availability" role="alert" aria-label="模型配置加载状态"><p>{modelsError}</p><small>{providers.length ? '保留上次读取的选项，重新连接成功后才能生成。' : '模型配置尚未读到，不能据此判断已添加数量。'}</small><p><a href={`/api-settings?returnTo=${encodeURIComponent(location.pathname + location.search)}`}>打开 API 与模型恢复连接</a></p><button type="button" onClick={() => setModelReload(n => n + 1)}>重新连接并读取模型</button></div>}
      {!modelsBusy && !modelsError && <div className="wf-model-availability" aria-label="生图模型可选状态"><small>已添加 {visibleChoices.length + unavailableChoices.length} · 可选 {visibleChoices.length} · 不可选 {unavailableChoices.length}</small>{unavailableChoices.length > 0 && <details><summary>查看不可选原因</summary>{unavailableChoices.map(model => <p key={model.localModelId}>{model.modelName}：{model.reason}</p>)}<a href={`/api-settings?returnTo=${encodeURIComponent(location.pathname + location.search)}`}>前往 API 与模型处理</a></details>}</div>}
      {!slicePage && splitControls}
      <WorkflowImageOptions size={size} supportedSizes={caps?.supportedSizes || []} background={background} backgroundColor={backgroundColor} supportsAlpha={caps?.supportsAlpha === true} alphaPreview={choice?.remoteModelId === 'gpt-image-2'} whiteOnly={outputKind === 'character-slice'} onSize={value => { setSize(value); void settings({ size: value }); }} onBackground={(next, color) => { setBackground(next); setBackgroundColor(color); void settings({ background: next, backgroundColor: color }); }} />
      <div className="wf-two"><label>质量<select aria-label="生成质量" disabled><option>自动 · 模型决定</option></select></label><label>{outputKind === 'character' ? '每帧候选数' : '生成张数'}<div className="wf-number"><button disabled={count <= 1 || !!parent} onClick={() => { setCount(count - 1); void settings({ count: count - 1 }); }}>−</button><input aria-label="生成张数" type="number" min={1} max={8} value={count} disabled={!!parent} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 8) { setCount(n); void settings({ count: n }); } }} /><button disabled={count >= 8 || !!parent} onClick={() => { setCount(count + 1); void settings({ count: count + 1 }); }}>＋</button></div></label></div>
      {!exportPage && finalPromptDetails}<a href={`/api-settings?returnTo=${encodeURIComponent(location.pathname + location.search)}`}>API 与模型配置</a>
      {otherRunning && <p className="wf-queue-other" role="status">正在处理{outputNames[otherRunning.request.outputKind]}任务，请到对应步骤查看进度；结束后可生成{outputNames[outputKind]}。</p>}
      {(error || invalid) && <p className="wf-error" role="alert">{error || invalid}</p>}
    </div><footer className="wf-generate-footer"><div><strong>本次 {requestCount} 张</strong><span>{requestCount} 次请求 · PNG</span></div><div><span>{!core && project.mode === 'template' && outputKind === 'character' ? '先生成候选，再选择实际角色' : '生成后保存到本工作流'}</span><span>费用未知</span></div><button className="wf-primary" disabled={!!invalid || preparing || queueBusy || ongoing || project.lifecycle === 'trashed'} onClick={() => void generate()}><Sparkles size={17} />{recovering && !ongoing ? '正在检查已有任务…' : referencesLoading ? '正在读取工作 PNG…' : preparing ? '正在准备参考…' : `${parent?.intent === 'correct' ? '修正生成' : parent?.intent === 'again' ? '再次生成' : `生成${outputNames[outputKind]}`} · ${requestCount} 张`}</button></footer></aside>
    {recordsOpen && <WorkflowGenerationRecords queue={queue} busy={queueBusy} readOnly={project.lifecycle === 'trashed'} error={error} onClose={() => setRecordsOpen(false)}
      onRecover={() => void recoverGenerationQueue(project.projectId).catch(e => setError(errorText(e))).finally(onSaved)}
      onContinue={() => void runGenerationQueue(project.projectId).catch(e => setError(errorText(e))).finally(onSaved)}
      onCancel={() => void cancelGenerationQueue(project.projectId).catch(e => setError(errorText(e))).finally(onSaved)} />}
  </div>;
}
