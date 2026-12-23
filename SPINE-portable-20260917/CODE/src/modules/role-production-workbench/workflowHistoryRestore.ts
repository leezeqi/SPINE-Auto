import Dexie from 'dexie';
import { canonicalJson, sha256Bytes } from '../contracts/canonical';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec';
import type { FrozenWorkflowGeneration, WorkflowReference } from '../workflow-generation/contracts';
import { projectDb, type ReadyImageRecord } from './projectDb';
import { ProjectRepositoryError } from './projectRepository';
import { requireWritableWorkflow, safeWorkflowMetadata } from './workflowRepository';
import type { WorkflowRecord, WorkflowStep } from './workflowContracts';

export interface WorkflowHistoryRestoreResult {
  project: WorkflowRecord;
  restoreId: string;
  parent?: { image: ReadyImageRecord; intent: 'again' | 'correct' };
}
function invalid(message: string): never { throw new ProjectRepositoryError('invalid-input', message); }
// Only six-step workflow kinds restore into a workflow; one-click reskin requests are rejected below.
const steps: Partial<Record<FrozenWorkflowGeneration['outputKind'], WorkflowStep>> = { character: 1, 'character-slice': 2, weapon: 3, 'export-components': 4 };

/** Reads only published local template bytes. No Host generation or Provider endpoint is used. */
async function verifyTemplateReference(reference: WorkflowReference): Promise<void> {
  if (reference.sourceKind !== 'template' || !reference.templateId || !reference.templateResourceId || !/^export\/[^/\\]+\.png$/iu.test(reference.templateResourceId)) invalid('原 EXPORT 模板输入缺少有效 PNG 定位，未恢复表单。');
  const response = await fetch('/template-assets/catalog.json', { redirect: 'error' });
  if (!response.ok) invalid('原 EXPORT 模板目录读取失败，未恢复表单。');
  const catalog = await response.json();
  const templates = Array.isArray(catalog?.templates) ? catalog.templates.filter((item: { templateId?: string }) => item.templateId === reference.templateId) : [];
  if (templates.length !== 1 || templates[0].version !== reference.version || !Array.isArray(templates[0].files)) invalid('原 EXPORT 模板版本已变化或不存在，未恢复表单。');
  const files = templates[0].files.filter((file: { relativePath?: string }) => file.relativePath === reference.templateResourceId);
  const expectedUrl = `/template-assets/${encodeURIComponent(reference.templateId)}/${encodeURIComponent(reference.version)}/${reference.templateResourceId.split('/').map(encodeURIComponent).join('/')}`;
  if (files.length !== 1 || files[0].url !== expectedUrl || files[0].sha256 !== reference.sha256) invalid('原 EXPORT PNG 已缺失或版本不符，未恢复表单。');
  const asset = await fetch(expectedUrl, { redirect: 'error' });
  if (!asset.ok) invalid('原 EXPORT PNG 文件读取失败，未恢复表单。');
  const bytes = new Uint8Array(await asset.arrayBuffer());
  if (bytes.length !== files[0].byteLength || await sha256Bytes(bytes) !== reference.sha256) invalid('原 EXPORT PNG 文件校验失败，未恢复表单。');
  decodeBrowserRgbaPng(bytes);
}

/** Restore one recorded operation, never its execution queue. Validation and writes share one transaction. */
export async function restoreWorkflowHistoryForm(projectId: string, requestInput: FrozenWorkflowGeneration, expectedRevision: number): Promise<WorkflowHistoryRestoreResult> {
  const request = safeWorkflowMetadata(requestInput);
  if (request.schemaVersion !== 'workflow-generation-1' || request.projectId !== projectId || !steps[request.outputKind] || !['new', 'again', 'correct'].includes(request.intent) || !Array.isArray(request.references)) invalid('历史请求的归属或操作类型无效，未恢复表单。');
  if (!request.parameters || request.parameters.quality !== 'auto' || !['white', 'solid', 'transparent'].includes(request.parameters.background)
    || typeof request.parameters.size !== 'string' || !request.parameters.size || request.parameters.background === 'solid' && !/^#[a-f0-9]{6}$/iu.test(request.parameters.backgroundColor ?? '')) invalid('历史生图参数不完整，未恢复表单。');
  if (typeof request.userPrompt !== 'string' || request.intent === 'correct' && !request.correctionPrompt?.trim()) invalid('历史描述或修正说明缺失，未恢复表单。');
  for (const reference of request.references) if (reference.roles.includes('template-export-layout')) await verifyTemplateReference(reference);
  return projectDb.transaction('rw', [projectDb.projects, projectDb.images, projectDb.imageBlobs], async () => {
    const project = await requireWritableWorkflow(projectId);
    if (project.revision !== expectedRevision) throw new ProjectRepositoryError('revision-conflict', '工作流已更新，请刷新历史后再恢复。');
    const images = await projectDb.images.where('projectId').equals(projectId).toArray();
    const known = [...(project.workflow.forms.generationQueue as Array<{ request?: unknown }> ?? []), ...(project.workflow.forms.historicalGenerationQueue as Array<{ request?: unknown }> ?? [])].some(item => item.request && canonicalJson(item.request) === canonicalJson(request))
      || images.some(image => image.generationSnapshot?.requestSnapshot && canonicalJson(image.generationSnapshot.requestSnapshot) === canonicalJson(request));
    if (!known) invalid('这次请求已不在本工作流历史中，未恢复表单。');
    const ready = new Map<string, ReadyImageRecord>();
    async function readImage(imageId: string, reference?: WorkflowReference): Promise<ReadyImageRecord> {
      const image = images.find(item => item.imageId === imageId);
      const label = image?.displayName || image?.fileName || imageId;
      if (!image) invalid(`原输入 ${label} 不存在，未恢复表单。`);
      if (image.lifecycle !== 'active') invalid(`原输入 ${label} 已回收，请恢复素材后重试。`);
      if (image.workingStatus !== 'ready') invalid(`原输入 ${label} 没有可读工作像素，未恢复表单。`);
      const working = await projectDb.imageBlobs.get(image.blobId);
      if (!working?.blob?.size || working.imageId !== image.imageId) invalid(`原输入 ${label} 的实际像素文件缺失，未恢复表单。`);
      await Dexie.waitFor((async () => {
        const bytes = new Uint8Array(await working.blob.arrayBuffer());
        let decoded: ReturnType<typeof decodeBrowserRgbaPng>;
        try { decoded = decodeBrowserRgbaPng(bytes); } catch { invalid(`原输入 ${label} 的工作 PNG 损坏，未恢复表单。`); }
        if (decoded.width !== image.width || decoded.height !== image.height || await sha256Bytes(new Uint8Array(decoded.rgba)) !== image.pixelHash) invalid(`原输入 ${label} 的像素版本不符，未恢复表单。`);
        if (reference) {
          if (/^sha256-/u.test(reference.version) && reference.version !== image.pixelHash && reference.version !== image.fileHash) invalid(`原输入 ${label} 的历史版本不符，未恢复表单。`);
          if (await sha256Bytes(bytes) !== reference.sha256) invalid(`原输入 ${label} 与历史实际参考不一致，未恢复表单。`);
        }
      })());
      ready.set(image.imageId, image); return image;
    }
    for (const reference of request.references) if (!reference.roles.includes('template-export-layout')) await readImage(reference.imageId, reference);
    const role = (value: WorkflowReference['roles'][number]) => request.references.filter(reference => reference.roles.includes(value));
    const core = role('generated-character'), frames = role('template-pose'), weapon = role('weapon-reference'), layout = role('template-export-layout');
    if ([core, frames, weapon, layout].some(items => items.length > 1)) invalid('历史请求含有当前表单不能完整表达的多项输入，未恢复表单。');
    if (request.outputKind !== 'character' && !core.length) invalid('原操作缺少绑定角色，未恢复表单。');
    if (core[0] && ready.get(core[0].imageId)?.kind !== 'character') invalid('历史核心不是完整角色图，未恢复表单。');
    if (request.outputKind === 'character-slice' && request.intent === 'new' && core[0] && !ready.get(core[0].imageId)?.generationId) invalid('原拆分输入不是已保存角色生成结果，未恢复表单。');
    if (frames[0] && ready.get(frames[0].imageId)?.kind !== 'source-frame') invalid('原姿态输入不是已保存实际帧，未恢复表单。');
    if (request.outputKind === 'export-components' && !layout.length) invalid('原 EXPORT 缺少模板 PNG，未恢复表单。');
    let parent: WorkflowHistoryRestoreResult['parent'];
    if (request.intent !== 'new') {
      if (!request.parentImageId) invalid('历史父图定位缺失，未恢复表单。');
      const image = ready.get(request.parentImageId) ?? await readImage(request.parentImageId);
      if (!image.generationSnapshot && (request.intent === 'again' || request.outputKind !== 'character')) invalid('父图原始生成绑定缺失，未恢复表单。');
      parent = { image, intent: request.intent };
    }
    const m = request.model;
    const modelId = m && [m.providerId, m.providerConfigRevision, m.manifestRevision, m.bindingId, m.localModelId].every(value => value !== undefined && value !== '')
      ? `${m.providerId}:${m.providerConfigRevision}:${m.manifestRevision}:${m.bindingId}:${m.localModelId}` : `unavailable-history:${request.operationId}`;
    const restoreId = crypto.randomUUID();
    // Selecting one historical frame does not discard the user's other captured frames.
    const orderedFrameIds = [...new Set([...project.workflow.orderedFrameIds, ...frames.map(reference => reference.imageId)])];
    const references = role('uploaded-reference');
    const forms = { ...project.workflow.forms, historyRestoreId: restoreId, restoredHistoryIntent: request.intent, restoredCorrection: request.correctionPrompt || '',
      referenceIds: references.map(reference => reference.imageId), referencePurposes: Object.fromEntries(references.map(reference => [reference.imageId, reference.purpose || '角色内容'])),
      characterFrameId: frames[0]?.imageId || '', actionScope: 'selected', characterTab: 'compose', sliceTab: 'sources',
      richness: request.richness || 'standard', handheldScope: request.handheldScope || 'include',
      weaponImageId: weapon[0]?.imageId || '', exportTemplateId: layout[0]?.templateId || '', exportPath: layout[0]?.templateResourceId || '',
      ...(request.outputKind === 'character-slice' ? { sliceDescription: request.userPrompt } : {}),
    };
    const updated: WorkflowRecord = { ...project, workflow: { ...project.workflow, step: steps[request.outputKind]!,
      ...(request.outputKind === 'character-slice' ? {} : { description: request.userPrompt }),
      coreImageId: core[0]?.imageId || null, orderedFrameIds, focusedImageId: request.parentImageId,
      generationConfig: { modelId, ...request.parameters, backgroundColor: request.parameters.backgroundColor || '#ffffff', count: 1 }, forms,
    }, selectedFrameIds: orderedFrameIds, revision: project.revision + 1, updatedAt: Math.max(Date.now(), project.updatedAt + 1) };
    await projectDb.projects.put(updated);
    return { project: updated, restoreId, ...(parent ? { parent } : {}) };
  });
}
