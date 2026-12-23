import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { workflowPsdError, type WorkflowPsdComposition, type WorkflowPsdDocument, type WorkflowPsdLayer } from './contracts.ts';

export function composeWorkflowPsdLayers(
  document: WorkflowPsdDocument,
  selectedLayers: readonly WorkflowPsdLayer[],
  layerPngBytes: ReadonlyMap<string, Uint8Array>,
): WorkflowPsdComposition {
  if (!document || document.composition !== 'source-rgba-over-original-canvas-v1' || !Array.isArray(selectedLayers) || selectedLayers.length < 1) {
    throw workflowPsdError('WORKFLOW_PSD_COMPOSITION_INPUT_INVALID');
  }
  const known = new Map(document.layers.map((layer) => [layer.layerId, layer]));
  if (new Set(selectedLayers.map((layer) => layer.layerId)).size !== selectedLayers.length
    || selectedLayers.some((layer) => layer.documentId !== document.document.documentId || !known.has(layer.layerId))) {
    throw workflowPsdError('WORKFLOW_PSD_CROSS_DOCUMENT_MIX_FORBIDDEN');
  }
  const ordered = selectedLayers.map((layer) => known.get(layer.layerId)!).sort((left, right) => left.order - right.order || (left.layerId < right.layerId ? -1 : 1));
  const rgba = new Uint8ClampedArray(document.document.width * document.document.height * 4);
  for (const layer of ordered) {
    const bytes = layerPngBytes.get(layer.layerId);
    if (!(bytes instanceof Uint8Array)) throw workflowPsdError('WORKFLOW_PSD_LAYER_BYTES_MISSING');
    let decoded: ReturnType<typeof decodeBrowserRgbaPng>;
    try { decoded = decodeBrowserRgbaPng(bytes); }
    catch (error) { throw workflowPsdError('WORKFLOW_PSD_LAYER_DECODE_FAILED', error instanceof Error ? error.message : String(error)); }
    if (decoded.width !== layer.bounds.width || decoded.height !== layer.bounds.height) throw workflowPsdError('WORKFLOW_PSD_LAYER_DIMENSIONS_MISMATCH');
    compositeLayer(rgba, document.document.width, document.document.height, decoded.rgba, layer);
  }
  const pngBytes = encodeBrowserRgbaPng({ width: document.document.width, height: document.document.height, rgba });
  const buffer = new ArrayBuffer(pngBytes.byteLength);
  new Uint8Array(buffer).set(pngBytes);
  return {
    blob: new Blob([buffer], { type: 'image/png' }),
    pngBytes,
    rgba,
    width: document.document.width,
    height: document.document.height,
    metadata: {
      templateId: document.document.templateId,
      documentId: document.document.documentId,
      documentRelativePath: document.document.relativePath,
      documentSourceHash: document.document.sourceHash,
      canvas: { width: document.document.width, height: document.document.height },
      selectedLayers: ordered.map((layer) => ({
        layerId: layer.layerId,
        name: layer.name,
        treePath: layer.treePath,
        order: layer.order,
        bounds: { ...layer.bounds },
        rgbaHash: layer.rgbaHash,
      })),
      composition: document.composition,
    },
  };
}

function compositeLayer(
  destination: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  source: Uint8ClampedArray,
  layer: WorkflowPsdLayer,
): void {
  for (let localY = 0; localY < layer.bounds.height; localY += 1) {
    const targetY = layer.bounds.y + localY;
    if (targetY < 0 || targetY >= canvasHeight) continue;
    for (let localX = 0; localX < layer.bounds.width; localX += 1) {
      const targetX = layer.bounds.x + localX;
      if (targetX < 0 || targetX >= canvasWidth) continue;
      const sourceOffset = (localY * layer.bounds.width + localX) * 4;
      const targetOffset = (targetY * canvasWidth + targetX) * 4;
      sourceOver(destination, targetOffset, source, sourceOffset);
    }
  }
}

function sourceOver(destination: Uint8ClampedArray, targetOffset: number, source: Uint8ClampedArray, sourceOffset: number): void {
  const sourceAlpha = source[sourceOffset + 3]!;
  if (sourceAlpha === 0) return;
  const destinationAlpha = destination[targetOffset + 3]!;
  const inverse = 255 - sourceAlpha;
  const alphaNumerator = sourceAlpha * 255 + destinationAlpha * inverse;
  if (alphaNumerator === 0) return;
  for (let channel = 0; channel < 3; channel += 1) {
    destination[targetOffset + channel] = Math.round((source[sourceOffset + channel]! * sourceAlpha * 255
      + destination[targetOffset + channel]! * destinationAlpha * inverse) / alphaNumerator);
  }
  destination[targetOffset + 3] = Math.round(alphaNumerator / 255);
}
