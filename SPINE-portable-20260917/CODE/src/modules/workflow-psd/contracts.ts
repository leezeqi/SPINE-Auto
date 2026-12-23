export type WorkflowPsdBounds = { x: number; y: number; width: number; height: number };

export type WorkflowPsdCatalogDocument = {
  documentId: string;
  relativePath: string;
  sourceHash: string;
  width: number;
  height: number;
  layerCount: number;
  manifestUrl: string;
};

export type WorkflowPsdCatalogTemplate = {
  templateId: string;
  status: 'ready' | 'unavailable';
  issues: string[];
  documents: WorkflowPsdCatalogDocument[];
};

export type WorkflowPsdCatalog = {
  schemaVersion: 1;
  generatedBy: string;
  templates: WorkflowPsdCatalogTemplate[];
};

export type WorkflowPsdLayer = {
  layerId: string;
  documentId: string;
  name: string;
  treePath: string;
  order: number;
  traversalIndex: number;
  bounds: WorkflowPsdBounds;
  visible: boolean;
  kind: string;
  rgbaHash: string;
  rgba: { url: string; sha256: string; byteLength: number; width: number; height: number };
};

export type WorkflowPsdDocument = {
  schemaVersion: 1;
  document: {
    templateId: string;
    documentId: string;
    relativePath: string;
    sourceHash: string;
    width: number;
    height: number;
    colorMode: string;
    depth: number;
  };
  composition: 'source-rgba-over-original-canvas-v1';
  indexerHash: string;
  layers: WorkflowPsdLayer[];
};

export type WorkflowPsdReferenceMetadata = {
  templateId: string;
  documentId: string;
  documentRelativePath: string;
  documentSourceHash: string;
  canvas: { width: number; height: number };
  selectedLayers: Array<{
    layerId: string;
    name: string;
    treePath: string;
    order: number;
    bounds: WorkflowPsdBounds;
    rgbaHash: string;
  }>;
  composition: WorkflowPsdDocument['composition'];
};

export type WorkflowPsdComposition = {
  blob: Blob;
  pngBytes: Uint8Array;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  metadata: WorkflowPsdReferenceMetadata;
};

export function workflowPsdError(code: string, message = code): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}
