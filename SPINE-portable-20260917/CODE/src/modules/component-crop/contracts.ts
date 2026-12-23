import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { transformPoint, type AffineMatrix, type RegistrationBounds } from '../spatial-registration/matrix.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { CropEditCommand } from './renderer.ts';

export type ComponentCropRevision = {
  schemaVersion: 'component-crop-revision-1';
  cropId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  planRevision: string;
  taskId: string;
  componentId: string;
  pixelOwnerId: string;
  inputHeads: { profileRevision: string; normalizedImageRevision: string; componentMaskRevision: string };
  geometryPolicy: {
    canvasWidth: number;
    canvasHeight: number;
    padding: number;
    allowTouchingEdge: boolean;
    coordinateSpace: string;
  };
  sourceBounds: RegistrationBounds;
  paddedSourceBounds: RegistrationBounds;
  canvas: { width: number; height: number; coordinateUnits: 'source-pixel'; devicePixelRatioIndependent: true };
  anchor: { x: number; y: number; policy: 'profile-canvas-center-v1'; attachmentBindingApplied: false };
  forward: AffineMatrix;
  inverse: AffineMatrix;
  commands: CropEditCommand[];
  outputArtifact: ArtifactPointer;
  output: {
    visibleBounds: RegistrationBounds;
    rgbaHash: string;
    alphaHash: string;
    transparent: number;
    semitransparent: number;
    opaque: number;
    touchesEdge: boolean;
  };
  renderer: {
    id: 'component-crop-renderer-v1';
    version: '1.0.0';
    commandHash: string;
    sourceEvidenceRefs: string[];
    previewAndExportSame: true;
  };
  decision: { status: 'pending' | 'accepted'; userActionId: string | null };
  technical: { contentGateApplied: false; blocksProgress: false };
  createdAt: string;
};

export function parseComponentCropRevision(value: unknown, path = '$'): ComponentCropRevision {
  const source = record(value, path);
  schema(source, 'component-crop-revision-1', path);
  exactKeys(source, [
    'schemaVersion', 'cropId', 'revision', 'parentRevision', 'draftId', 'planRevision', 'taskId',
    'componentId', 'pixelOwnerId', 'inputHeads', 'geometryPolicy', 'sourceBounds', 'paddedSourceBounds',
    'canvas', 'anchor', 'forward', 'inverse', 'commands', 'outputArtifact', 'output', 'renderer',
    'decision', 'technical', 'createdAt',
  ], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`);
  exactKeys(heads, ['profileRevision', 'normalizedImageRevision', 'componentMaskRevision'], `${path}.inputHeads`);
  const policySource = record(source.geometryPolicy, `${path}.geometryPolicy`);
  exactKeys(policySource, ['canvasWidth', 'canvasHeight', 'padding', 'allowTouchingEdge', 'coordinateSpace'], `${path}.geometryPolicy`);
  const canvasSource = record(source.canvas, `${path}.canvas`);
  exactKeys(canvasSource, ['width', 'height', 'coordinateUnits', 'devicePixelRatioIndependent'], `${path}.canvas`);
  const anchorSource = record(source.anchor, `${path}.anchor`);
  exactKeys(anchorSource, ['x', 'y', 'policy', 'attachmentBindingApplied'], `${path}.anchor`);
  const outputSource = record(source.output, `${path}.output`);
  exactKeys(outputSource, ['visibleBounds', 'rgbaHash', 'alphaHash', 'transparent', 'semitransparent', 'opaque', 'touchesEdge'], `${path}.output`);
  const rendererSource = record(source.renderer, `${path}.renderer`);
  exactKeys(rendererSource, ['id', 'version', 'commandHash', 'sourceEvidenceRefs', 'previewAndExportSame'], `${path}.renderer`);
  const evidence = arrayOf(rendererSource.sourceEvidenceRefs, `${path}.renderer.sourceEvidenceRefs`, (entry, entryPath) => text(entry, entryPath));
  if (evidence.join('\0') !== [...new Set(evidence)].sort().join('\0')) throw cropContractError('COMPONENT_CROP_EVIDENCE_ORDER_INVALID');
  const decisionSource = record(source.decision, `${path}.decision`);
  exactKeys(decisionSource, ['status', 'userActionId'], `${path}.decision`);
  const technicalSource = record(source.technical, `${path}.technical`);
  exactKeys(technicalSource, ['contentGateApplied', 'blocksProgress'], `${path}.technical`);
  const decisionStatus = enumeration(decisionSource.status, ['pending', 'accepted'] as const, `${path}.decision.status`);
  const decisionAction = decisionSource.userActionId === null ? null : text(decisionSource.userActionId, `${path}.decision.userActionId`);
  if ((decisionStatus === 'accepted') !== (decisionAction !== null)) throw cropContractError('COMPONENT_CROP_DECISION_INVALID');
  if (technicalSource.contentGateApplied !== false || technicalSource.blocksProgress !== false) throw cropContractError('COMPONENT_CROP_CONTENT_GATE_FORBIDDEN');
  if (canvasSource.devicePixelRatioIndependent !== true || anchorSource.attachmentBindingApplied !== false || rendererSource.previewAndExportSame !== true) {
    throw cropContractError('COMPONENT_CROP_BOUNDARY_INVALID');
  }
  const artifact = parseArtifactPointer(source.outputArtifact, `${path}.outputArtifact`);
  if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') throw cropContractError('COMPONENT_CROP_ARTIFACT_INVALID');
  const commands = arrayOf(source.commands, `${path}.commands`, parseCommand);
  if (new Set(commands.map((entry) => entry.commandId)).size !== commands.length) throw cropContractError('COMPONENT_CROP_COMMAND_DUPLICATE');
  const forward = matrix(source.forward, `${path}.forward`);
  const inverse = matrix(source.inverse, `${path}.inverse`);
  assertInversePair(forward, inverse);
  const parsed: ComponentCropRevision = {
    schemaVersion: 'component-crop-revision-1',
    cropId: text(source.cropId, `${path}.cropId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    planRevision: hash(source.planRevision, `${path}.planRevision`),
    taskId: text(source.taskId, `${path}.taskId`),
    componentId: text(source.componentId, `${path}.componentId`),
    pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    inputHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`),
      normalizedImageRevision: hash(heads.normalizedImageRevision, `${path}.inputHeads.normalizedImageRevision`),
      componentMaskRevision: hash(heads.componentMaskRevision, `${path}.inputHeads.componentMaskRevision`),
    },
    geometryPolicy: {
      canvasWidth: integer(policySource.canvasWidth, `${path}.geometryPolicy.canvasWidth`, 1),
      canvasHeight: integer(policySource.canvasHeight, `${path}.geometryPolicy.canvasHeight`, 1),
      padding: integer(policySource.padding, `${path}.geometryPolicy.padding`, 0),
      allowTouchingEdge: boolean(policySource.allowTouchingEdge, `${path}.geometryPolicy.allowTouchingEdge`),
      coordinateSpace: text(policySource.coordinateSpace, `${path}.geometryPolicy.coordinateSpace`),
    },
    sourceBounds: bounds(source.sourceBounds, `${path}.sourceBounds`, true),
    paddedSourceBounds: bounds(source.paddedSourceBounds, `${path}.paddedSourceBounds`, false),
    canvas: {
      width: integer(canvasSource.width, `${path}.canvas.width`, 1),
      height: integer(canvasSource.height, `${path}.canvas.height`, 1),
      coordinateUnits: enumeration(canvasSource.coordinateUnits, ['source-pixel'] as const, `${path}.canvas.coordinateUnits`),
      devicePixelRatioIndependent: true,
    },
    anchor: {
      x: finite(anchorSource.x, `${path}.anchor.x`),
      y: finite(anchorSource.y, `${path}.anchor.y`),
      policy: enumeration(anchorSource.policy, ['profile-canvas-center-v1'] as const, `${path}.anchor.policy`),
      attachmentBindingApplied: false,
    },
    forward,
    inverse,
    commands,
    outputArtifact: artifact,
    output: {
      visibleBounds: bounds(outputSource.visibleBounds, `${path}.output.visibleBounds`, true),
      rgbaHash: hash(outputSource.rgbaHash, `${path}.output.rgbaHash`),
      alphaHash: hash(outputSource.alphaHash, `${path}.output.alphaHash`),
      transparent: integer(outputSource.transparent, `${path}.output.transparent`, 0),
      semitransparent: integer(outputSource.semitransparent, `${path}.output.semitransparent`, 0),
      opaque: integer(outputSource.opaque, `${path}.output.opaque`, 0),
      touchesEdge: boolean(outputSource.touchesEdge, `${path}.output.touchesEdge`),
    },
    renderer: {
      id: enumeration(rendererSource.id, ['component-crop-renderer-v1'] as const, `${path}.renderer.id`),
      version: enumeration(rendererSource.version, ['1.0.0'] as const, `${path}.renderer.version`),
      commandHash: hash(rendererSource.commandHash, `${path}.renderer.commandHash`),
      sourceEvidenceRefs: evidence,
      previewAndExportSame: true,
    },
    decision: { status: decisionStatus, userActionId: decisionAction },
    technical: { contentGateApplied: false, blocksProgress: false },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (
    parsed.canvas.width > 8192 || parsed.canvas.height > 8192 || parsed.canvas.width * parsed.canvas.height > 16_777_216
    || parsed.output.transparent + parsed.output.semitransparent + parsed.output.opaque !== parsed.canvas.width * parsed.canvas.height
    || parsed.output.visibleBounds.x + parsed.output.visibleBounds.width > parsed.canvas.width
    || parsed.output.visibleBounds.y + parsed.output.visibleBounds.height > parsed.canvas.height
    || (parsed.output.touchesEdge && !parsed.geometryPolicy.allowTouchingEdge)
  ) {
    throw cropContractError('COMPONENT_CROP_STATE_INVALID');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw cropContractError('COMPONENT_CROP_REVISION_INVALID');
  return parsed;
}

function parseCommand(value: unknown, path: string): CropEditCommand {
  const source = record(value, path);
  const commandId = text(source.commandId, `${path}.commandId`);
  const kind = enumeration(source.kind, ['translate', 'scale', 'rotate', 'flip', 'expand-canvas', 'alpha-brush', 'alpha-eraser'] as const, `${path}.kind`);
  if (kind === 'translate' || kind === 'scale') {
    exactKeys(source, ['commandId', 'kind', 'x', 'y'], path);
    const x = finite(source.x, `${path}.x`);
    const y = finite(source.y, `${path}.y`);
    if (kind === 'scale' && (x <= 0 || y <= 0 || x > 16 || y > 16)) throw cropContractError('COMPONENT_CROP_SCALE_INVALID');
    return { commandId, kind, x, y };
  }
  if (kind === 'rotate') {
    exactKeys(source, ['commandId', 'kind', 'degrees'], path);
    return { commandId, kind, degrees: finite(source.degrees, `${path}.degrees`) };
  }
  if (kind === 'flip') {
    exactKeys(source, ['commandId', 'kind', 'axis'], path);
    return { commandId, kind, axis: enumeration(source.axis, ['x', 'y'] as const, `${path}.axis`) };
  }
  if (kind === 'expand-canvas') {
    exactKeys(source, ['commandId', 'kind', 'left', 'top', 'right', 'bottom'], path);
    return {
      commandId,
      kind,
      left: integer(source.left, `${path}.left`, 0),
      top: integer(source.top, `${path}.top`, 0),
      right: integer(source.right, `${path}.right`, 0),
      bottom: integer(source.bottom, `${path}.bottom`, 0),
    };
  }
  exactKeys(source, ['commandId', 'kind', 'points', 'radius'], path);
  const points = arrayOf(source.points, `${path}.points`, (entry, entryPath) => {
    const point = record(entry, entryPath);
    exactKeys(point, ['x', 'y'], entryPath);
    return { x: finite(point.x, `${entryPath}.x`), y: finite(point.y, `${entryPath}.y`) };
  });
  const radius = integer(source.radius, `${path}.radius`, 1);
  if (points.length < 1 || radius > 256) throw cropContractError('COMPONENT_CROP_PIXEL_COMMAND_INVALID');
  return { commandId, kind, points, radius };
}

function bounds(value: unknown, path: string, nonnegative: boolean): RegistrationBounds {
  const source = record(value, path);
  exactKeys(source, ['x', 'y', 'width', 'height'], path);
  const result = {
    x: finite(source.x, `${path}.x`),
    y: finite(source.y, `${path}.y`),
    width: finite(source.width, `${path}.width`),
    height: finite(source.height, `${path}.height`),
  };
  if (result.width <= 0 || result.height <= 0 || (nonnegative && (result.x < 0 || result.y < 0))) throw cropContractError('COMPONENT_CROP_BOUNDS_INVALID');
  return result;
}

function matrix(value: unknown, path: string): AffineMatrix {
  const source = record(value, path);
  exactKeys(source, ['a', 'b', 'c', 'd', 'tx', 'ty'], path);
  return {
    a: finite(source.a, `${path}.a`), b: finite(source.b, `${path}.b`),
    c: finite(source.c, `${path}.c`), d: finite(source.d, `${path}.d`),
    tx: finite(source.tx, `${path}.tx`), ty: finite(source.ty, `${path}.ty`),
  };
}

function assertInversePair(forward: AffineMatrix, inverse: AffineMatrix) {
  for (const point of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 100, y: 100 }]) {
    const roundTrip = transformPoint(inverse, transformPoint(forward, point));
    if (Math.abs(roundTrip.x - point.x) > 0.0002 || Math.abs(roundTrip.y - point.y) > 0.0002) {
      throw cropContractError('COMPONENT_CROP_INVERSE_MISMATCH');
    }
  }
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw cropContractError(`COMPONENT_CROP_NUMBER_INVALID:${path}`);
  return value;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') throw cropContractError(`COMPONENT_CROP_BOOLEAN_INVALID:${path}`);
  return value;
}

export function cropContractError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
