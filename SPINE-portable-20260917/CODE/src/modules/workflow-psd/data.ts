import { sha256Bytes } from '../contracts/canonical.ts';
import {
  workflowPsdError,
  type WorkflowPsdCatalog,
  type WorkflowPsdCatalogDocument,
  type WorkflowPsdDocument,
  type WorkflowPsdLayer,
} from './contracts.ts';

const HASH_PATTERN = /^sha256-[a-f0-9]{64}$/u;

export async function loadWorkflowPsdCatalog(signal?: AbortSignal): Promise<WorkflowPsdCatalog> {
  const response = await fetch('/template-assets/workflow-psd/catalog.json', { signal, redirect: 'error' });
  if (!response.ok) throw workflowPsdError('WORKFLOW_PSD_CATALOG_UNAVAILABLE', `PSD层目录读取失败（HTTP ${response.status}）。`);
  return parseWorkflowPsdCatalog(await response.json());
}

export async function loadWorkflowPsdDocument(
  summary: WorkflowPsdCatalogDocument,
  signal?: AbortSignal,
): Promise<WorkflowPsdDocument> {
  const response = await fetch(summary.manifestUrl, { signal, redirect: 'error' });
  if (!response.ok) throw workflowPsdError('WORKFLOW_PSD_DOCUMENT_UNAVAILABLE', `PSD文档索引读取失败（HTTP ${response.status}）。`);
  const document = parseWorkflowPsdDocument(await response.json());
  if (document.document.documentId !== summary.documentId || document.document.sourceHash !== summary.sourceHash
    || document.document.width !== summary.width || document.document.height !== summary.height
    || document.layers.length !== summary.layerCount) {
    throw workflowPsdError('WORKFLOW_PSD_DOCUMENT_IDENTITY_MISMATCH');
  }
  return document;
}

export async function loadWorkflowPsdLayer(layer: WorkflowPsdLayer, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(layer.rgba.url, { signal, redirect: 'error' });
  if (!response.ok) throw workflowPsdError('WORKFLOW_PSD_LAYER_UNAVAILABLE', `PSD层读取失败（HTTP ${response.status}）。`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== layer.rgba.byteLength || await sha256Bytes(bytes) !== layer.rgba.sha256) {
    throw workflowPsdError('WORKFLOW_PSD_LAYER_HASH_MISMATCH');
  }
  return bytes;
}

export function parseWorkflowPsdCatalog(value: unknown): WorkflowPsdCatalog {
  const source = object(value, 'WORKFLOW_PSD_CATALOG_INVALID');
  if (source.schemaVersion !== 1 || typeof source.generatedBy !== 'string' || !Array.isArray(source.templates)) invalid('WORKFLOW_PSD_CATALOG_INVALID');
  const templates = source.templates.map((entry) => {
    const template = object(entry, 'WORKFLOW_PSD_CATALOG_INVALID');
    if (typeof template.templateId !== 'string' || !template.templateId || !['ready', 'unavailable'].includes(String(template.status))
      || !Array.isArray(template.issues) || template.issues.some((issue) => typeof issue !== 'string') || !Array.isArray(template.documents)) invalid('WORKFLOW_PSD_CATALOG_INVALID');
    const documents = template.documents.map(parseCatalogDocument);
    return { templateId: template.templateId, status: template.status as 'ready' | 'unavailable', issues: [...template.issues] as string[], documents };
  });
  return { schemaVersion: 1, generatedBy: source.generatedBy, templates };
}

export function parseWorkflowPsdDocument(value: unknown): WorkflowPsdDocument {
  const source = object(value, 'WORKFLOW_PSD_DOCUMENT_INVALID');
  const document = object(source.document, 'WORKFLOW_PSD_DOCUMENT_INVALID');
  if (source.schemaVersion !== 1 || source.composition !== 'source-rgba-over-original-canvas-v1' || !HASH_PATTERN.test(String(source.indexerHash))
    || typeof document.templateId !== 'string' || !document.templateId || typeof document.documentId !== 'string' || !document.documentId
    || typeof document.relativePath !== 'string' || !document.relativePath || !HASH_PATTERN.test(String(document.sourceHash))
    || !positiveInteger(document.width) || !positiveInteger(document.height) || typeof document.colorMode !== 'string'
    || !positiveInteger(document.depth) || !Array.isArray(source.layers)) invalid('WORKFLOW_PSD_DOCUMENT_INVALID');
  const layers = source.layers.map((entry) => parseLayer(entry, document.documentId as string, document.width as number, document.height as number));
  if (new Set(layers.map((layer) => layer.layerId)).size !== layers.length
    || layers.some((layer, index) => index > 0 && layer.order < layers[index - 1]!.order)) invalid('WORKFLOW_PSD_LAYER_ORDER_INVALID');
  return {
    schemaVersion: 1,
    document: {
      templateId: document.templateId,
      documentId: document.documentId,
      relativePath: document.relativePath,
      sourceHash: document.sourceHash,
      width: document.width,
      height: document.height,
      colorMode: document.colorMode,
      depth: document.depth,
    } as WorkflowPsdDocument['document'],
    composition: 'source-rgba-over-original-canvas-v1',
    indexerHash: source.indexerHash as string,
    layers,
  };
}

function parseCatalogDocument(value: unknown): WorkflowPsdCatalogDocument {
  const source = object(value, 'WORKFLOW_PSD_CATALOG_INVALID');
  if (typeof source.documentId !== 'string' || !source.documentId || typeof source.relativePath !== 'string' || !source.relativePath
    || !HASH_PATTERN.test(String(source.sourceHash)) || !positiveInteger(source.width) || !positiveInteger(source.height)
    || !Number.isSafeInteger(source.layerCount) || (source.layerCount as number) < 1
    || typeof source.manifestUrl !== 'string' || !source.manifestUrl.startsWith('/template-assets/workflow-psd/')) invalid('WORKFLOW_PSD_CATALOG_INVALID');
  return source as WorkflowPsdCatalogDocument;
}

function parseLayer(value: unknown, documentId: string, canvasWidth: number, canvasHeight: number): WorkflowPsdLayer {
  const source = object(value, 'WORKFLOW_PSD_LAYER_INVALID');
  const bounds = object(source.bounds, 'WORKFLOW_PSD_LAYER_INVALID');
  const rgba = object(source.rgba, 'WORKFLOW_PSD_LAYER_INVALID');
  if (source.documentId !== documentId || typeof source.layerId !== 'string' || !source.layerId
    || typeof source.name !== 'string' || typeof source.treePath !== 'string' || !Number.isSafeInteger(source.order)
    || (source.order as number) < 0 || !positiveInteger(source.traversalIndex)
    || ![bounds.x, bounds.y].every(Number.isSafeInteger) || !positiveInteger(bounds.width) || !positiveInteger(bounds.height)
    || (bounds.x as number) >= canvasWidth || (bounds.y as number) >= canvasHeight
    || (bounds.x as number) + (bounds.width as number) <= 0 || (bounds.y as number) + (bounds.height as number) <= 0
    || typeof source.visible !== 'boolean' || typeof source.kind !== 'string' || !HASH_PATTERN.test(String(source.rgbaHash))
    || typeof rgba.url !== 'string' || !rgba.url.startsWith('/template-assets/workflow-psd/') || !HASH_PATTERN.test(String(rgba.sha256))
    || !positiveInteger(rgba.byteLength) || rgba.width !== bounds.width || rgba.height !== bounds.height) invalid('WORKFLOW_PSD_LAYER_INVALID');
  return source as unknown as WorkflowPsdLayer;
}

function object(value: unknown, code: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(code);
  return value as Record<string, unknown>;
}
function positiveInteger(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) > 0; }
function invalid(code: string): never { throw workflowPsdError(code); }
