import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { reskinModelIssue } from '../../src/domain/api-settings/dmxImageBindingManifest.ts';
import { IMAGE_QUALITIES, IMAGE_RESOLUTIONS } from '../../src/domain/api-settings/imageDetail.ts';
import { canonicalJson } from '../../src/modules/contracts/canonical.ts';
import { decodeStrictRgbaPng } from '../../src/modules/image-processing/pngCodec.ts';
import { compileWorkflowPrompt, STYLE_LOCK_PROMPT } from '../../src/modules/workflow-generation/prompts.ts';
import { RESKIN_OUTPUT_KINDS, RESKIN_REFERENCE_ROLES, fitsReskinShape } from '../../src/modules/workflow-generation/reskinReferenceShapes.ts';

const PREFIX = '/api/local-workflow-generation';
const hash = bytes => `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
const fail = (code, statusCode = 400) => { throw Object.assign(new Error(code), { code, statusCode }); };
const id = value => { if (typeof value !== 'string' || !/^[\p{L}\p{N}_-]{1,180}$/u.test(value)) fail('WORKFLOW_ID_INVALID'); return value; };
const png = bytes => { const image = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: false }); if (image.width * image.height > 16_000_000) fail('WORKFLOW_PIXEL_BUDGET'); return image; };
function atomic(filename, bytes) { fs.mkdirSync(path.dirname(filename), { recursive: true }); const tmp = `${filename}.${crypto.randomUUID()}.tmp`; fs.writeFileSync(tmp, bytes, { flag: 'wx' }); const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } fs.renameSync(tmp, filename); }
function safeCode(error) { const code = error?.code ?? error?.safeCode; return typeof code === 'string' && /^(?:WORKFLOW_|PROVIDER_|provider-)[A-Za-z0-9_-]{1,100}$/u.test(code) ? code : 'WORKFLOW_EXECUTION_FAILED'; }
function safeResponseDiagnostics(error) {
  const value = error?.responseDiagnostics;
  if (!value || !Number.isInteger(value.httpStatus) || value.httpStatus < 100 || value.httpStatus > 599 || !['json','sse','html','other'].includes(value.contentType) || !['images-data','responses-output','dashscope-choices','gemini-candidates','legacy-extra','error','other'].includes(value.envelope)) return undefined;
  return { httpStatus: value.httpStatus, contentType: value.contentType, envelope: value.envelope };
}
function assertNoSecrets(value) { if (typeof value === 'string' && /\bsk-[A-Za-z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{20,}\b|-----BEGIN .*PRIVATE KEY-----|\bBearer\s+\S+/u.test(value)) fail('WORKFLOW_SECRET_CONTENT_FORBIDDEN'); if (!value || typeof value !== 'object') return; for (const [key, item] of Object.entries(value)) { if (/^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|credentials?|authorization|secret|password|baseUrl)$/iu.test(key)) fail('WORKFLOW_SECRET_FIELD_FORBIDDEN'); assertNoSecrets(item); } }

/** Execution staging only: the browser business library remains the sole image owner. */
/**
 * One-click reskin requests have one fixed shape each (reskinReferenceShapes.ts, shared with the browser),
 * and reskin roles never appear in other requests.
 */
function validateReskinShape(request) {
  const refs = request.references;
  const reskinRoles = ref => ref.roles.filter(role => RESKIN_REFERENCE_ROLES.includes(role));
  if (!RESKIN_OUTPUT_KINDS.includes(request.outputKind)) { if (refs.some(ref => reskinRoles(ref).length)) fail('WORKFLOW_RESKIN_REFERENCES_INVALID'); return; }
  if (request.intent !== 'new' || request.parameters.background !== 'solid' || !/^reskin-[a-f0-9]{32}$/u.test(request.projectId)) fail('WORKFLOW_RESKIN_PARAMETERS_INVALID');
  if (!fitsReskinShape(request.outputKind, refs)) fail('WORKFLOW_RESKIN_REFERENCES_INVALID');
  if (reskinModelIssue(request.model?.remoteModelId ?? '') !== null) fail('WORKFLOW_RESKIN_MODEL_UNSUPPORTED');
}

export function createLocalWorkflowGenerationHost({ root, templateRoot, validateSelection, executeProvider, normalizeOutput = bytes => bytes }) {
  const records = new Map(); const running = new Set();
  fs.mkdirSync(root, { recursive: true });
  const file = generationId => path.join(root, 'requests', `${id(generationId)}.json`);
  const save = record => { atomic(file(record.generationId), `${JSON.stringify(record)}\n`); records.set(record.generationId, record); };
  const load = generationId => {
    if (records.has(generationId)) return records.get(generationId);
    let record; try { record = JSON.parse(fs.readFileSync(file(generationId), 'utf8')); } catch { fail('WORKFLOW_REQUEST_NOT_FOUND', 404); }
    if (['queued', 'generating', 'receiving'].includes(record.status)) { record.status = record.providerIssued ? 'unknown' : 'cancelled'; record.errorCode = record.providerIssued ? 'WORKFLOW_RESTART_OUTCOME_UNKNOWN' : 'WORKFLOW_RESTART_BEFORE_SEND'; save(record); }
    records.set(generationId, record); return record;
  };
  const owned = (generationId, projectId) => { const record = load(generationId); if (record.projectId !== id(projectId)) fail('WORKFLOW_OWNER_MISMATCH', 409); return record; };
  const refPath = artifactRef => { if (typeof artifactRef !== 'string' || !/^workflow-ref:[a-f0-9]{64}$/u.test(artifactRef)) fail('WORKFLOW_REFERENCE_INVALID'); return path.join(root, 'references', `${artifactRef.slice(13)}.png`); };
  const readReference = (ref, projectId) => {
    let bytes, metadata; try { bytes = fs.readFileSync(refPath(ref.artifactRef)); metadata = JSON.parse(fs.readFileSync(`${refPath(ref.artifactRef)}.json`, 'utf8')); } catch { fail('WORKFLOW_REFERENCE_UNREADABLE'); }
    if (metadata.projectId !== projectId || metadata.sha256 !== ref.sha256 || hash(bytes) !== ref.sha256 || metadata.sourceKind !== ref.sourceKind) fail('WORKFLOW_REFERENCE_IDENTITY_MISMATCH');
    if (ref.roles.includes('template-export-layout') && (!metadata.verifiedTemplateExport || metadata.templateId !== ref.templateId || metadata.templateResourceId !== ref.templateResourceId)) fail('WORKFLOW_TEMPLATE_EXPORT_INVALID');
    png(bytes); return { bytes, mediaType: 'image/png' };
  };
  const putReference = (body, fromTemplate) => {
    id(body.projectId); const ref = structuredClone(body.reference); assertNoSecrets(ref);
    if (!ref || !Array.isArray(ref.roles) || !ref.roles.length || typeof ref.imageId !== 'string' || typeof ref.version !== 'string') fail('WORKFLOW_REFERENCE_INVALID');
    let bytes;
    if (fromTemplate) {
      id(ref.templateId);
      if (ref.sourceKind !== 'template' || typeof ref.templateResourceId !== 'string' || !/^export\/[^/\\]+\.png$/iu.test(ref.templateResourceId)) fail('WORKFLOW_TEMPLATE_EXPORT_INVALID');
      const base = fs.realpathSync(templateRoot); const filename = path.resolve(base, ref.templateId, ref.templateResourceId);
      let real; try { real = fs.realpathSync(filename); } catch { fail('WORKFLOW_TEMPLATE_EXPORT_UNREADABLE'); }
      if (!real.startsWith(`${base}${path.sep}`) || real !== filename) fail('WORKFLOW_TEMPLATE_EXPORT_INVALID');
      bytes = fs.readFileSync(real);
    } else {
      if (ref.roles.includes('template-export-layout') || ref.sourceKind === 'template' && !ref.roles.includes('template-pose')) fail('WORKFLOW_TEMPLATE_EXPORT_HOST_ONLY');
      if (typeof body.base64 !== 'string' || body.base64.length > 44 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(body.base64)) fail('WORKFLOW_REFERENCE_INVALID');
      bytes = Buffer.from(body.base64, 'base64');
    }
    png(bytes); if (hash(bytes) !== ref.sha256) fail('WORKFLOW_REFERENCE_HASH_MISMATCH');
    const artifactRef = `workflow-ref:${hash(Buffer.from(`${body.projectId}\0${ref.sha256}\0${ref.sourceKind}\0${ref.templateId ?? ''}\0${ref.templateResourceId ?? ''}`)).slice(7)}`;
    atomic(refPath(artifactRef), bytes); atomic(`${refPath(artifactRef)}.json`, JSON.stringify({ projectId: body.projectId, sha256: ref.sha256, sourceKind: ref.sourceKind, verifiedTemplateExport: fromTemplate, templateId: ref.templateId ?? null, templateResourceId: ref.templateResourceId ?? null }));
    return { ...ref, artifactRef };
  };
  const outputPath = (generationId, index) => path.join(root, 'outputs', id(generationId), `${index}.png`);
  const project = record => ({ ...record, outputs: record.outputs.map(output => { let available = false; try { available = hash(fs.readFileSync(outputPath(record.generationId, output.outputIndex))) === output.sha256; } catch {} return { ...output, available }; }) });
  const validate = async (request, sessionHash) => {
    assertNoSecrets(request); id(request.operationId); id(request.projectId);
    if (request.schemaVersion !== 'workflow-generation-1' || !['character','character-slice','weapon','export-components',...RESKIN_OUTPUT_KINDS].includes(request.outputKind) || !Array.isArray(request.references) || request.references.length > 15 || !['new','again','correct'].includes(request.intent)) fail('WORKFLOW_REQUEST_INVALID');
    if (!request.parameters || !IMAGE_QUALITIES.includes(request.parameters.quality) || (request.parameters.resolution !== undefined && !IMAGE_RESOLUTIONS.includes(request.parameters.resolution)) || !['white','transparent','solid'].includes(request.parameters.background)) fail('WORKFLOW_PARAMETERS_UNSUPPORTED');
    if (request.parameters.background === 'solid' && !/^#[a-f0-9]{6}$/iu.test(request.parameters.backgroundColor ?? '')) fail('WORKFLOW_BACKGROUND_COLOR_INVALID');
    if (request.reskinStylePrompt !== undefined && request.reskinStylePrompt !== null && (typeof request.reskinStylePrompt !== 'string' || request.reskinStylePrompt.length > 2000 || !RESKIN_OUTPUT_KINDS.includes(request.outputKind))) fail('WORKFLOW_REQUEST_INVALID');
    validateReskinShape(request);
    if (typeof request.finalPrompt !== 'string' || request.finalPrompt.length > 100000 || request.finalPrompt !== compileWorkflowPrompt(request) || request.styleLockPrompt !== STYLE_LOCK_PROMPT) fail('WORKFLOW_PROMPT_MISMATCH');
    const refs = request.references; const core = refs.find(ref => ref.roles.includes('generated-character'));
    if (['character-slice','weapon','export-components'].includes(request.outputKind) && (!core || !['generated','imported-character'].includes(core.sourceKind))) fail('WORKFLOW_GENERATED_CHARACTER_REQUIRED');
    if (request.outputKind === 'character-slice' && (request.parameters.background !== 'white' || refs.some(ref => !ref.roles.every(role => ['generated-character','parent-image'].includes(role))))) fail('WORKFLOW_SPLIT_REFERENCE_INVALID');
    if (request.outputKind === 'export-components' && (refs.length < 2 || !refs[0].roles.includes('generated-character') || !refs[1].roles.includes('template-export-layout') || refs[0].sha256 === refs[1].sha256)) fail('WORKFLOW_TEMPLATE_EXPORT_REQUIRED');
    for (const ref of refs) readReference(ref, request.projectId);
    const capabilities = await validateSelection(sessionHash, request);
    if (refs.length > capabilities.maxReferenceCount || !capabilities.supportedSizes.includes(request.parameters.size)) fail('WORKFLOW_MODEL_CAPACITY');
    if ((request.parameters.resolution !== undefined && !capabilities.resolutions?.includes(request.parameters.resolution)) || (request.parameters.quality !== 'auto' && !capabilities.qualities?.includes(request.parameters.quality))) fail('WORKFLOW_DETAIL_UNSUPPORTED');
    if (request.parameters.background === 'transparent' && capabilities.supportsAlpha !== true) fail('WORKFLOW_TRANSPARENCY_UNSUPPORTED');
    if (canonicalJson(request.capabilities) !== canonicalJson(capabilities)) fail('WORKFLOW_CAPABILITIES_STALE', 409);
  };
  const run = async (record, sessionHash) => {
    running.add(record.generationId);
    try {
      if (record.cancelled) return;
      await validate(record.request, sessionHash);
      if (record.cancelled) return;
      record.status = 'generating'; save(record);
      const persistOutput = entry => {
        if (entry.errorCode || !entry.bytes?.length) return;
        const outputIndex = entry.outputIndex;
        if (!Number.isInteger(outputIndex) || outputIndex < 0 || outputIndex >= 15) fail('WORKFLOW_OUTPUT_INDEX_INVALID');
        const rawPath = path.join(root, 'raw-outputs', id(record.generationId), `${outputIndex}.bin`);
        if (!fs.existsSync(rawPath)) atomic(rawPath, Buffer.from(entry.bytes));
        let bytes, decoded; try { bytes = Buffer.from(normalizeOutput(entry.bytes)); decoded = png(bytes); } catch { return; }
        const sha256 = hash(bytes); const previous = record.outputs.find(x => x.outputIndex === outputIndex);
        if (previous) { if (previous.sha256 !== sha256) fail('WORKFLOW_OUTPUT_CONFLICT'); return; }
        atomic(outputPath(record.generationId, outputIndex), bytes);
        record.outputs.push({ outputIndex, artifactRef: `workflow-output:${record.generationId}:${outputIndex}`, sha256, width: decoded.width, height: decoded.height, mediaType: 'image/png', acknowledged: false, available: true });
        record.status = 'receiving'; save(record);
      };
      const result = await executeProvider(sessionHash, { request: record.request, markProviderIssued: () => { if (record.cancelled && !record.providerIssued) fail('WORKFLOW_CANCELLED_BEFORE_SEND'); record.providerIssued = true; save(record); }, resolveArtifact: artifactRef => { const ref = record.request.references.find(x => x.artifactRef === artifactRef); if (!ref) fail('WORKFLOW_REFERENCE_INVALID'); return readReference(ref, record.projectId); }, onOutputReceived: persistOutput });
      if (Array.isArray(result.receivedOutputs)) {
        for (const entry of result.receivedOutputs) persistOutput({ outputIndex: entry.outputIndex, bytes: entry.inspectionPngBytes ?? entry.bytes, errorCode: entry.errorCode });
      } else {
        persistOutput({ outputIndex: 0, bytes: result.bytes });
        for (const [index, output] of (result.additionalOutputs ?? []).entries()) persistOutput({ outputIndex: index + 1, bytes: output.bytes });
      }
      if (!record.outputs.length) fail('WORKFLOW_OUTPUT_UNRECOVERABLE');
      let expectedCount = result.receivedOutputs?.length ?? record.outputs.length;
      if (result.sanitizedResponseBytes) { try { const metadata = JSON.parse(new TextDecoder().decode(result.sanitizedResponseBytes)); if (Number.isInteger(metadata.itemCount)) expectedCount = metadata.itemCount; } catch {} }
      record.status = record.outputs.length < expectedCount ? 'failed' : 'complete';
      if (record.status === 'failed') record.errorCode = 'WORKFLOW_PARTIAL_OUTPUTS_UNRECOVERABLE';
      save(record);
    } catch (error) { record.status = record.cancelled && !record.providerIssued ? 'cancelled' : record.providerIssued && error?.outcomeKnown !== true ? 'unknown' : 'failed'; record.errorCode = safeCode(error); const diagnostics = safeResponseDiagnostics(error); if (diagnostics) record.responseDiagnostics = diagnostics; save(record); }
    finally { running.delete(record.generationId); }
  };
  return {
    async dispatch({ method, pathname, body, searchParams, sessionHash }) {
      if (!pathname.startsWith(PREFIX)) return { handled: false };
      try {
        const route = pathname.slice(PREFIX.length); let value;
        if (method === 'POST' && ['/references','/references/template-export'].includes(route)) value = putReference(body, route.endsWith('template-export'));
        else if (method === 'POST' && route === '/requests') {
          id(body.operationId); const existing = fs.existsSync(file(body.operationId)) ? load(body.operationId) : null;
          if (existing) { if (canonicalJson(existing.request) !== canonicalJson(body)) fail('WORKFLOW_IDEMPOTENCY_CONFLICT', 409); value = project(existing); }
          else { await validate(body, sessionHash);
            if (fs.existsSync(file(body.operationId))) { const raced = load(body.operationId); if (canonicalJson(raced.request) !== canonicalJson(body)) fail('WORKFLOW_IDEMPOTENCY_CONFLICT', 409); value = project(raced); }
            else { const record = { schemaVersion: 'workflow-generation-receipt-1', generationId: body.operationId, projectId: body.projectId, request: structuredClone(body), status: 'queued', providerIssued: false, cancelled: false, outputs: [], errorCode: null }; save(record); value = project(record); setImmediate(() => { void run(record, sessionHash); }); }
          }
        } else if (method === 'POST' && route === '/requests/batch-status') {
          if (!body || typeof body !== 'object' || !Array.isArray(body.items) || body.items.length > 50) fail('WORKFLOW_BATCH_STATUS_INVALID');
          const results = body.items.map((item) => {
            if (!item || typeof item !== 'object') fail('WORKFLOW_BATCH_STATUS_INVALID');
            const operationId = id(item.operationId);
            const projectId = id(item.projectId);
            try {
              return { operationId, projectId, notFound: false, receipt: project(owned(operationId, projectId)) };
            } catch (error) {
              if (error?.code === 'WORKFLOW_REQUEST_NOT_FOUND') return { operationId, projectId, notFound: true, receipt: null };
              throw error;
            }
          });
          value = { schemaVersion: 'workflow-generation-batch-status-1', results };
        } else if (method === 'GET' && route === '/requests') {
          const projectId = id(searchParams.get('projectId')); const directory = path.join(root, 'requests');
          value = fs.existsSync(directory) ? fs.readdirSync(directory).filter(name => name.endsWith('.json')).map(name => load(name.slice(0,-5))).filter(record => record.projectId === projectId).map(project) : [];
        } else {
          const match = /^\/requests\/([^/]+)(?:\/(ack|cancel|outputs)(?:\/(\d+))?)?$/u.exec(route);
          if (!match) fail('WORKFLOW_ROUTE_NOT_FOUND', 404);
          const record = owned(match[1], body?.projectId ?? searchParams.get('projectId'));
          if (method === 'GET' && !match[2]) value = project(record);
          else if (method === 'POST' && match[2] === 'cancel') { record.cancelled = true; if (!record.providerIssued && record.status === 'queued') record.status = 'cancelled'; save(record); value = project(record); }
          else if (method === 'POST' && match[2] === 'ack') { const output = record.outputs.find(x => x.outputIndex === body.outputIndex && x.sha256 === body.sha256); if (!output) fail('WORKFLOW_ACK_MISMATCH', 409); output.acknowledged = true; save(record); value = project(record); }
          else if (method === 'GET' && match[2] === 'outputs') { const output = project(record).outputs.find(x => x.outputIndex === Number(match[3])); if (!output?.available) fail('WORKFLOW_OUTPUT_UNRECOVERABLE', 410); return { handled: true, status: 200, binary: { bytes: fs.readFileSync(outputPath(record.generationId, output.outputIndex)), mediaType: 'image/png' } }; }
          else fail('WORKFLOW_ROUTE_NOT_FOUND', 404);
        }
        return { handled: true, status: 200, body: value };
      } catch (error) { return { handled: true, status: error.statusCode ?? 400, body: { error: { code: safeCode(error) } } }; }
    },
    async settle() { while (running.size) await new Promise(resolve => setTimeout(resolve, 5)); },
  };
}
