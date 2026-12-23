import { arrayOf, bool, enumeration, exactKeys, hash, integer, record, text, uuidOrHash } from './validation.ts';

export type ArtifactPointer = {
  artifactRef: string;
  sha256: string;
  mediaType: string;
  byteLength: number;
};

export type ComponentDiagnostic = {
  code: string;
  severity: 'info' | 'warning';
  messageZh: string;
  componentId: string | null;
  revisionId: string | null;
  dismissible: true;
  blocksEditing: false;
  blocksPartialExport: false;
};

export function parseArtifactPointer(value: unknown, path = '$'): ArtifactPointer {
  const source = record(value, path);
  exactKeys(source, ['artifactRef', 'sha256', 'mediaType', 'byteLength'], path);
  return {
    artifactRef: text(source.artifactRef, `${path}.artifactRef`),
    sha256: hash(source.sha256, `${path}.sha256`),
    mediaType: text(source.mediaType, `${path}.mediaType`),
    byteLength: integer(source.byteLength, `${path}.byteLength`, 0),
  };
}

export function parseComponentDiagnostic(value: unknown, path = '$'): ComponentDiagnostic {
  const source = record(value, path);
  exactKeys(source, ['code', 'severity', 'messageZh', 'componentId', 'revisionId', 'dismissible', 'blocksEditing', 'blocksPartialExport'], path);
  const dismissible = bool(source.dismissible, `${path}.dismissible`);
  const blocksEditing = bool(source.blocksEditing, `${path}.blocksEditing`);
  const blocksPartialExport = bool(source.blocksPartialExport, `${path}.blocksPartialExport`);
  if (dismissible !== true || blocksEditing !== false || blocksPartialExport !== false) {
    throw new Error(`contract-diagnostic-must-be-non-blocking at ${path}`);
  }
  return {
    code: text(source.code, `${path}.code`),
    severity: enumeration(source.severity, ['info', 'warning'] as const, `${path}.severity`),
    messageZh: text(source.messageZh, `${path}.messageZh`),
    componentId: source.componentId === null ? null : uuidOrHash(source.componentId, `${path}.componentId`),
    revisionId: source.revisionId === null ? null : uuidOrHash(source.revisionId, `${path}.revisionId`),
    dismissible: true,
    blocksEditing: false,
    blocksPartialExport: false,
  };
}

export function parseDiagnostics(value: unknown, path: string): ComponentDiagnostic[] {
  return arrayOf(value, path, parseComponentDiagnostic);
}

export type Bounds = { x: number; y: number; width: number; height: number };
export function parseBounds(value: unknown, path: string): Bounds {
  const source = record(value, path);
  exactKeys(source, ['x', 'y', 'width', 'height'], path);
  return {
    x: integer(source.x, `${path}.x`),
    y: integer(source.y, `${path}.y`),
    width: integer(source.width, `${path}.width`, 1),
    height: integer(source.height, `${path}.height`, 1),
  };
}
export function parseCanvas(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['width', 'height'], path);
  return { width: integer(source.width, `${path}.width`, 1), height: integer(source.height, `${path}.height`, 1) };
}
