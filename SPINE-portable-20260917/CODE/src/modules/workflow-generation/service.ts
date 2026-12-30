import { fitsReskinShape, isReskinOutputKind, reskinRolePosition } from './reskinReferenceShapes.ts';
import { ensureWorkspaceNodeSession } from '../../workbench/sessionBootstrap';
import { compileWorkflowPrompt, splitPrompt, STYLE_LOCK_PROMPT, WORKFLOW_REFERENCE_RULE_VERSION } from './prompts';
import { PROMPT_SOURCES } from './promptSources';
import { workflowRead } from './readScheduler';
import type { FrozenWorkflowGeneration, PrepareWorkflowGenerationInput, SaveWorkflowGenerationOutput, WorkflowGenerationReceipt, WorkflowReference, WorkflowReferenceInput } from './contracts';
export const WORKFLOW_GENERATION_API = '/api/local-workflow-generation';
async function api<T>(suffix: string, body?: unknown): Promise<T> {
  // Read endpoints enforce the same HttpOnly session at the Host; no duplicate status preflight.
  if (body !== undefined && typeof window !== 'undefined' && !(await ensureWorkspaceNodeSession())) throw new Error('WORKSPACE_SESSION_UNAVAILABLE');
  const send = () => fetch(`${WORKFLOW_GENERATION_API}${suffix}`, { credentials: 'same-origin', ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const response = body === undefined ? await workflowRead(send) : await send();
  const result = await response.json();
  if (!response.ok) { const code = result?.error?.code ?? `WORKFLOW_HTTP_${response.status}`; throw Object.assign(new Error(code), { code, statusCode: response.status, outcomeKnown: response.status >= 400 && response.status < 500 }); }
  return result as T;
}
export async function workflowBlobHash(blob: Blob): Promise<string> { const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()); return `sha256-${[...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, '0')).join('')}`; }
async function textHash(value: string) { return workflowBlobHash(new Blob([value])); }
type PreparationBatch = { readonly projectId: string; readonly artifacts: Map<string, { artifact: Promise<string>; blob?: Blob }> };
/** Lifetime is one explicitly prepared batch, never a cross-owner or global upload cache. */
export function createWorkflowPreparationBatch(projectId: string): PreparationBatch { return { projectId, artifacts: new Map() }; }
async function resolveReference(projectId: string, input: WorkflowReferenceInput, batch?: PreparationBatch): Promise<WorkflowReference> {
  if (batch && batch.projectId !== projectId) throw new Error('WORKFLOW_PREPARATION_OWNER_MISMATCH');
  const { blob, ...metadata } = input;
  if (metadata.artifactRef && metadata.artifactRef !== 'pending' && !blob) return metadata as WorkflowReference;
  const key = JSON.stringify([projectId,input.sha256,input.sourceKind,input.templateId ?? '',input.templateResourceId ?? '']);
  if (!batch) return uploadReference(projectId, input);
  let cached = batch.artifacts.get(key);
  if (!cached) { cached = { artifact: uploadReference(projectId, input).then(reference => reference.artifactRef), blob }; batch.artifacts.set(key, cached); }
  else if (blob && blob !== cached.blob && await workflowBlobHash(blob) !== input.sha256) throw new Error('WORKFLOW_REFERENCE_HASH_MISMATCH');
  return { ...metadata, artifactRef: await cached.artifact } as WorkflowReference;
}
async function uploadReference(projectId: string, input: WorkflowReferenceInput): Promise<WorkflowReference> {
  const { blob, ...metadata } = input;
  if (metadata.roles.includes('template-export-layout')) return api('/references/template-export', { projectId, reference: metadata });
  if (blob) {
    const sha256 = await workflowBlobHash(blob);
    if (sha256 !== input.sha256) throw new Error('WORKFLOW_REFERENCE_HASH_MISMATCH');
    const bytes = new Uint8Array(await blob.arrayBuffer()); let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    return api('/references', { projectId, reference: metadata, base64: btoa(binary) });
  }
  if (!input.artifactRef) throw new Error('WORKFLOW_REFERENCE_UNREADABLE');
  return metadata as WorkflowReference;
}
export type WorkflowGenerationPlanInput = Omit<PrepareWorkflowGenerationInput, 'operationId' | 'model' | 'capabilities'>;
/** Pure preview/validation path shared with freezing; performs no upload or Provider request. */
export function planWorkflowGeneration(input: WorkflowGenerationPlanInput) {
  const intent = input.intent ?? 'new'; let refs = input.references; let userPrompt = input.userPrompt;
  let richness = input.richness ?? 'standard'; let handheldScope = input.handheldScope ?? 'include'; let outputKind = input.outputKind;
  if (intent !== 'new') {
    if (!input.parent) throw new Error('WORKFLOW_PARENT_REQUIRED');
    const original = input.parent.request;
    if (original) { if (original.projectId !== input.projectId) throw new Error('WORKFLOW_PARENT_OWNER_MISMATCH'); refs = original.references; userPrompt = original.userPrompt; richness = original.richness ?? 'standard'; handheldScope = original.handheldScope ?? 'include'; outputKind = original.outputKind; }
    else if (intent === 'again' || outputKind !== 'character') throw new Error('WORKFLOW_ORIGINAL_BINDING_UNAVAILABLE');
    else refs = [];
    if (intent === 'correct') {
      if (!('sha256' in input.parent.image)) throw new Error('WORKFLOW_PARENT_IMAGE_REQUIRED');
      if (!input.correctionPrompt?.trim()) throw new Error('WORKFLOW_CORRECTION_REQUIRED');
      if (!refs.some(ref => ref.roles.includes('generated-character'))) {
        if (outputKind !== 'character') throw new Error('WORKFLOW_ORIGINAL_BINDING_UNAVAILABLE');
        refs = [...refs, { ...input.parent.image, roles: ['generated-character', 'parent-image'] }];
      } else refs = [...refs, { ...input.parent.image, roles: ['parent-image'] }];
    }
  }
  const merged: WorkflowReferenceInput[] = [];
  for (const ref of refs) {
    const previous = merged.find(x => x.sha256 === ref.sha256);
    if (!previous) { merged.push({ ...ref, roles: [...ref.roles] }); continue; }
    const previousIsCore = previous.roles.includes('generated-character');
    const incomingIsCore = ref.roles.includes('generated-character');
    const roles = [...new Set([...(incomingIsCore && !previousIsCore ? ref.roles : previous.roles), ...(incomingIsCore && !previousIsCore ? previous.roles : ref.roles)])];
    const purpose = mergeReferencePurposes(previous.purpose, ref.purpose);
    if (incomingIsCore && !previousIsCore) Object.assign(previous, ref);
    previous.roles = roles;
    if (purpose) previous.purpose = purpose;
  }
  const core = merged.find(ref => ref.roles.includes('generated-character'));
  if (['character-slice', 'weapon', 'export-components'].includes(outputKind) && (!core || !['generated','imported-character'].includes(core.sourceKind))) throw new Error('WORKFLOW_GENERATED_CHARACTER_REQUIRED');
  if (outputKind === 'export-components') {
    if (!merged.some(ref => ref.roles.includes('template-export-layout') && ref.sourceKind === 'template')) throw new Error('WORKFLOW_TEMPLATE_EXPORT_REQUIRED');
    merged.sort((a,b) => (a.roles.includes('generated-character') ? 0 : a.roles.includes('template-export-layout') ? 1 : 2) - (b.roles.includes('generated-character') ? 0 : b.roles.includes('template-export-layout') ? 1 : 2));
  }
  if (isReskinOutputKind(outputKind)) {
    // Preserve intentional multi-view shape order (e.g. design-leading [sheet, design, pose] for back/side sheets)
    // when the caller already satisfies an allowed shape; otherwise sort to the canonical role order.
    if (!fitsReskinShape(outputKind, merged)) {
      merged.sort((a, b) => reskinRolePosition(outputKind, a.roles[0]) - reskinRolePosition(outputKind, b.roles[0]));
    }
    if (intent !== 'new' || input.parameters.background !== 'solid') throw new Error('WORKFLOW_RESKIN_PARAMETERS_INVALID');
    if (!fitsReskinShape(outputKind, merged)) throw new Error('WORKFLOW_RESKIN_REFERENCES_INVALID');
  } else if (merged.some(ref => ref.roles.some(role => role.startsWith('reskin-')))) throw new Error('WORKFLOW_RESKIN_REFERENCES_INVALID');
  if (outputKind === 'weapon' && !userPrompt.trim() && !merged.some(ref => ref.roles.includes('weapon-reference'))) throw new Error('WORKFLOW_WEAPON_BASIS_REQUIRED');
  const parameters = { ...input.parameters, ...(outputKind === 'character-slice' ? { background: 'white' as const } : {}) };
  if (parameters.background !== 'solid') delete parameters.backgroundColor;
  if (parameters.background === 'solid' && !/^#[a-f0-9]{6}$/iu.test(parameters.backgroundColor ?? '')) throw new Error('WORKFLOW_BACKGROUND_COLOR_INVALID');
  const cleanedCustomPrompt = isReskinOutputKind(outputKind) && typeof input.customFinalPrompt === 'string' && input.customFinalPrompt.trim().length > 0
    ? input.customFinalPrompt.trim()
    : null;
  const cleanedReskinStylePrompt = isReskinOutputKind(outputKind) && typeof input.reskinStylePrompt === 'string' && input.reskinStylePrompt.trim().length > 0
    ? input.reskinStylePrompt.replace(/\r\n/gu, '\n').trim()
    : null;
  const plan = { outputKind, intent, userPrompt, correctionPrompt: input.correctionPrompt ?? '', ...(cleanedCustomPrompt ? { customFinalPrompt: cleanedCustomPrompt } : {}), ...(cleanedReskinStylePrompt ? { reskinStylePrompt: cleanedReskinStylePrompt } : {}), richness, handheldScope, parameters, references: merged, parentImageId: input.parent?.image.imageId ?? null };
  const finalPrompt = compileWorkflowPrompt({ ...plan, references: merged.map(ref => ({ ...ref, artifactRef: ref.artifactRef ?? 'pending' })) });
  return { ...plan, finalPrompt };
}
export async function prepareWorkflowGeneration(input: PrepareWorkflowGenerationInput, batch?: PreparationBatch): Promise<FrozenWorkflowGeneration> {
  if (batch && batch.projectId !== input.projectId) throw new Error('WORKFLOW_PREPARATION_OWNER_MISMATCH');
  const plan = planWorkflowGeneration(input);
  const { outputKind, intent, userPrompt, richness, handheldScope, parameters } = plan;
  const merged = await resolveParentReferences(input, plan.references);
  if (merged.length > input.capabilities.maxReferenceCount) throw new Error('WORKFLOW_REFERENCE_CAPACITY');
  if (!input.capabilities.supportedSizes.includes(input.parameters.size)) throw new Error('WORKFLOW_SIZE_UNSUPPORTED');
  if (parameters.background === 'transparent' && input.capabilities.supportsAlpha !== true) throw new Error('WORKFLOW_TRANSPARENCY_UNSUPPORTED');
  const references = []; for (const ref of merged) references.push(await resolveReference(input.projectId, ref, batch));
  const request: FrozenWorkflowGeneration = { schemaVersion: 'workflow-generation-1', operationId: input.operationId ?? crypto.randomUUID(), projectId: input.projectId, outputKind, intent, userPrompt, correctionPrompt: input.correctionPrompt ?? '', ...(plan.customFinalPrompt ? { customFinalPrompt: plan.customFinalPrompt } : {}), ...(plan.reskinStylePrompt ? { reskinStylePrompt: plan.reskinStylePrompt } : {}), finalPrompt: '', styleLockPrompt: STYLE_LOCK_PROMPT, styleLockVersion: 'short-style-4.8.1', styleLockHash: await textHash(STYLE_LOCK_PROMPT), styleLockSent: outputKind !== 'character-slice', splitRuleId: outputKind === 'character-slice' ? 'spine-exploded-v5' : null, richness, handheldScope, ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION, ruleHash: await textHash(`${WORKFLOW_REFERENCE_RULE_VERSION}\n${outputKind === 'character-slice' ? splitPrompt(richness, handheldScope) : outputKind === 'export-components' ? PROMPT_SOURCES.export : outputKind}`), promptLanguage: outputKind === 'character-slice' && !/[^\x00-\x7f]/u.test(userPrompt + (input.correctionPrompt ?? '')) ? 'en' : 'mixed', model: selectionOnly(input.model), capabilities: structuredClone(input.capabilities), parameters, references, parentImageId: input.parent?.image.imageId ?? null };
  request.finalPrompt = plan.finalPrompt; return structuredClone(request);
}
/** Parent operations require the original business-library pixels even when Host staging still has an artifact. */
async function resolveParentReferences(input: PrepareWorkflowGenerationInput, references: WorkflowReferenceInput[]): Promise<WorkflowReferenceInput[]> {
  // Non-browser adapter callers have no local library; their references still undergo Host ownership validation.
  if (typeof window === 'undefined' || !input.parent || (input.intent ?? 'new') === 'new') return references;
  const { projectDb } = await import('../role-production-workbench/projectDb');
  const captured = await projectDb.transaction('r', [projectDb.images, projectDb.imageBlobs], async () => {
    const parent = await projectDb.images.get(input.parent!.image.imageId);
    if (!parent || parent.workingStatus !== 'ready') throw new Error('WORKFLOW_PARENT_IMAGE_REQUIRED');
    if (parent.projectId !== input.projectId) throw new Error('WORKFLOW_PARENT_OWNER_MISMATCH');
    const parentBlob = await projectDb.imageBlobs.get(parent.blobId);
    if (!parentBlob?.blob?.size || parentBlob.imageId !== parent.imageId) throw new Error('WORKFLOW_PARENT_IMAGE_REQUIRED');
    const result: Array<{ reference: WorkflowReferenceInput; blobs: Blob[]; image?: typeof parent; working?: Blob }> = [];
    for (const reference of references) {
      if (reference.roles.includes('template-export-layout')) { result.push({ reference, blobs: [] }); continue; }
      const image = await projectDb.images.get(reference.imageId);
      if (!image || image.projectId !== input.projectId || image.workingStatus !== 'ready') throw new Error('WORKFLOW_REFERENCE_UNREADABLE');
      const working = await projectDb.imageBlobs.get(image.blobId);
      if (!working?.blob?.size || working.imageId !== image.imageId) throw new Error('WORKFLOW_REFERENCE_UNREADABLE');
      const rows = await projectDb.imageBlobs.bulkGet([...new Set([image.blobId, image.originalBlobId])]);
      result.push({ reference, blobs: rows.filter(row => row?.imageId === image.imageId && row.blob?.size).map(row => row!.blob), image, working: working.blob });
    }
    return { parent, parentBlob: parentBlob.blob, references: result };
  });
  const { decodeBrowserRgbaPng } = await import('../image-processing/browserPngCodec');
  async function validateWorking(image: typeof captured.parent, blob: Blob) {
    const pixels = decodeBrowserRgbaPng(new Uint8Array(await blob.arrayBuffer()));
    if (pixels.width !== image.width || pixels.height !== image.height || await workflowBlobHash(new Blob([new Uint8Array(pixels.rgba)])) !== image.pixelHash) throw new Error('WORKFLOW_REFERENCE_HASH_MISMATCH');
  }
  await validateWorking(captured.parent, captured.parentBlob);
  const result: WorkflowReferenceInput[] = [];
  for (const { reference, blobs, image, working } of captured.references) {
    const { artifactRef: _historicalArtifact, blob: _callerBlob, ...metadata } = reference;
    if (reference.roles.includes('template-export-layout')) { result.push(metadata); continue; }
    await validateWorking(image!, working!);
    if (/^sha256-/u.test(reference.version) && reference.version !== image!.pixelHash && reference.version !== image!.fileHash) throw new Error('WORKFLOW_REFERENCE_HASH_MISMATCH');
    let matching: Blob | undefined;
    for (const blob of blobs) if (await workflowBlobHash(blob) === reference.sha256) { matching = blob; break; }
    if (!matching) throw new Error('WORKFLOW_REFERENCE_UNREADABLE');
    result.push(captured.parent.historicalExecution ? { ...metadata, blob: matching } : reference);
  }
  return result;
}
function mergeReferencePurposes(...values: Array<string | undefined>): string | undefined {
  const purposes = values.flatMap(value => (value ?? '').split(/[;；]/u)).map(value => value.trim()).filter(Boolean);
  return purposes.length ? [...new Set(purposes)].join('; ') : undefined;
}
function selectionOnly(model: PrepareWorkflowGenerationInput['model']) { return Object.fromEntries(['providerId','providerProfileId','localModelId','remoteModelId','providerConfigRevision','manifestRevision','operationProfileId','bindingId','requestCodecId','resultCodecId'].map(key => [key, model[key as keyof typeof model]])) as typeof model; }
export const startWorkflowGeneration = (request: FrozenWorkflowGeneration) => api<WorkflowGenerationReceipt>('/requests', request);
export const listWorkflowGenerations = (projectId: string) => api<WorkflowGenerationReceipt[]>(`/requests?projectId=${encodeURIComponent(projectId)}`);
export const getWorkflowGeneration = (operationId: string, projectId: string) => api<WorkflowGenerationReceipt>(`/requests/${encodeURIComponent(operationId)}?projectId=${encodeURIComponent(projectId)}`);
export type WorkflowBatchStatusEntry =
  | { operationId: string; projectId: string; notFound: false; receipt: WorkflowGenerationReceipt }
  | { operationId: string; projectId: string; notFound: true; receipt: null };
/** Queries status for up to 50 in-flight requests in a single Host round-trip, paced via workflowRead. */
export async function getWorkflowGenerationBatch(items: Array<{ operationId: string; projectId: string }>): Promise<WorkflowBatchStatusEntry[]> {
  if (!items.length) return [];
  const response = await workflowRead(() => fetch(`${WORKFLOW_GENERATION_API}/requests/batch-status`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  }));
  const result = await response.json();
  if (!response.ok) {
    const code = result?.error?.code ?? `WORKFLOW_HTTP_${response.status}`;
    throw Object.assign(new Error(code), { code, statusCode: response.status, outcomeKnown: response.status >= 400 && response.status < 500 });
  }
  return (result?.results ?? []) as WorkflowBatchStatusEntry[];
}
export const cancelWorkflowGeneration = (operationId: string, projectId: string) => api<WorkflowGenerationReceipt>(`/requests/${encodeURIComponent(operationId)}/cancel`, { projectId });
export async function receiveWorkflowGeneration(receipt: WorkflowGenerationReceipt, save: SaveWorkflowGenerationOutput): Promise<void> {
  for (const output of receipt.outputs) {
    if (output.acknowledged) continue;
    if (!output.available) throw new Error('WORKFLOW_OUTPUT_UNRECOVERABLE');
    const response = await workflowRead(() => fetch(`${WORKFLOW_GENERATION_API}/requests/${encodeURIComponent(receipt.generationId)}/outputs/${output.outputIndex}?projectId=${encodeURIComponent(receipt.projectId)}`, { credentials: 'same-origin' }));
    if (!response.ok) throw new Error('WORKFLOW_OUTPUT_UNREADABLE');
    const blob = await response.blob(); if (await workflowBlobHash(blob) !== output.sha256) throw new Error('WORKFLOW_OUTPUT_HASH_MISMATCH');
    await save({ request: receipt.request, generationId: receipt.generationId, outputIndex: output.outputIndex, sha256: output.sha256, width: output.width, height: output.height, blob });
    await api(`/requests/${encodeURIComponent(receipt.generationId)}/ack`, { projectId: receipt.projectId, outputIndex: output.outputIndex, sha256: output.sha256 });
  }
}
