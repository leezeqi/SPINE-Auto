import { decodeStrictRgbaPng, encodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { invertMatrix, transformPoint, type AffineMatrix, type RegistrationBounds } from '../spatial-registration/matrix.ts';
import { hashBytes } from '../workspace-kernel/contracts.ts';

export type CropEditCommand =
  | { commandId: string; kind: 'translate'; x: number; y: number }
  | { commandId: string; kind: 'scale'; x: number; y: number }
  | { commandId: string; kind: 'rotate'; degrees: number }
  | { commandId: string; kind: 'flip'; axis: 'x' | 'y' }
  | { commandId: string; kind: 'expand-canvas'; left: number; top: number; right: number; bottom: number }
  | { commandId: string; kind: 'alpha-brush' | 'alpha-eraser'; points: Array<{ x: number; y: number }>; radius: number };

export type CropRenderResult = {
  pngBytes: Uint8Array;
  width: number;
  height: number;
  sourceBounds: RegistrationBounds;
  paddedSourceBounds: RegistrationBounds;
  visibleBounds: RegistrationBounds;
  anchor: { x: number; y: number; policy: 'profile-canvas-center-v1'; attachmentBindingApplied: false };
  forward: AffineMatrix;
  inverse: AffineMatrix;
  rgbaHash: string;
  alphaHash: string;
  stats: { transparent: number; semitransparent: number; opaque: number; touchesEdge: boolean };
};

export function renderComponentCrop(input: {
  sourcePngBytes: Uint8Array;
  maskPngBytes: Uint8Array;
  geometryPolicy: {
    canvasWidth: number;
    canvasHeight: number;
    padding: number;
    allowTouchingEdge: boolean;
    transparent: boolean;
    coordinateSpace: string;
  };
  commands: CropEditCommand[];
}): CropRenderResult {
  const source = decode(input.sourcePngBytes, 'CROP_SOURCE_IMAGE_INVALID');
  const mask = decode(input.maskPngBytes, 'CROP_MASK_IMAGE_INVALID');
  if (source.width !== mask.width || source.height !== mask.height) throw cropRenderError('CROP_INPUT_DIMENSIONS_MISMATCH');
  const policy = parsePolicy(input.geometryPolicy);
  const commands = input.commands.map(parseCommand);
  if (new Set(commands.map((entry) => entry.commandId)).size !== commands.length) throw cropRenderError('CROP_COMMAND_ID_DUPLICATE');

  const maskedAlpha = new Uint8Array(source.width * source.height);
  for (let index = 0; index < maskedAlpha.length; index += 1) {
    maskedAlpha[index] = Math.round(source.rgba[index * 4 + 3]! * mask.rgba[index * 4 + 3]! / 255);
  }
  const sourceBounds = visibleBounds(maskedAlpha, source.width, source.height, 'CROP_MASK_EMPTY');
  const paddedSourceBounds = {
    x: sourceBounds.x - policy.padding,
    y: sourceBounds.y - policy.padding,
    width: sourceBounds.width + policy.padding * 2,
    height: sourceBounds.height + policy.padding * 2,
  };

  const state = replayGeometryCommands(commands, policy.canvasWidth, policy.canvasHeight);
  assertCanvas(state.width, state.height);
  const anchor = {
    x: policy.canvasWidth / 2 + state.expandLeft,
    y: policy.canvasHeight / 2 + state.expandTop,
    policy: 'profile-canvas-center-v1' as const,
    attachmentBindingApplied: false as const,
  };
  const sourceCenter = { x: sourceBounds.x + sourceBounds.width / 2, y: sourceBounds.y + sourceBounds.height / 2 };
  const radians = state.rotation * Math.PI / 180;
  const sx = state.scaleX * (state.flipX ? -1 : 1);
  const sy = state.scaleY * (state.flipY ? -1 : 1);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const forward: AffineMatrix = {
    a: cos * sx,
    b: sin * sx,
    c: -sin * sy,
    d: cos * sy,
    tx: anchor.x + state.translateX - (cos * sx * sourceCenter.x - sin * sy * sourceCenter.y),
    ty: anchor.y + state.translateY - (sin * sx * sourceCenter.x + cos * sy * sourceCenter.y),
  };
  const inverse = invertMatrix(forward);
  assertPaddedBoundsInside(paddedSourceBounds, forward, state.width, state.height);

  const rgba = new Uint8Array(state.width * state.height * 4);
  const revealAlpha = new Uint8Array(state.width * state.height);
  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      const point = transformPoint(inverse, { x: x + 0.5, y: y + 0.5 });
      const sourceX = Math.floor(point.x);
      const sourceY = Math.floor(point.y);
      if (sourceX < 0 || sourceY < 0 || sourceX >= source.width || sourceY >= source.height) continue;
      const sourceIndex = sourceY * source.width + sourceX;
      const outputIndex = y * state.width + x;
      const sourceOffset = sourceIndex * 4;
      const outputOffset = outputIndex * 4;
      rgba[outputOffset] = source.rgba[sourceOffset]!;
      rgba[outputOffset + 1] = source.rgba[sourceOffset + 1]!;
      rgba[outputOffset + 2] = source.rgba[sourceOffset + 2]!;
      rgba[outputOffset + 3] = maskedAlpha[sourceIndex]!;
      revealAlpha[outputIndex] = source.rgba[sourceOffset + 3]!;
    }
  }

  applyPixelCommands(rgba, revealAlpha, state.width, state.height, commands);
  let transparent = 0;
  let semitransparent = 0;
  let opaque = 0;
  const alpha = new Uint8Array(state.width * state.height);
  for (let index = 0; index < alpha.length; index += 1) {
    const value = rgba[index * 4 + 3]!;
    alpha[index] = value;
    if (value === 0) {
      transparent += 1;
      rgba[index * 4] = 0;
      rgba[index * 4 + 1] = 0;
      rgba[index * 4 + 2] = 0;
    } else if (value === 255) {
      opaque += 1;
    } else {
      semitransparent += 1;
    }
  }
  const outputBounds = visibleBounds(alpha, state.width, state.height, 'CROP_OUTPUT_EMPTY');
  const touchesEdge = outputBounds.x === 0 || outputBounds.y === 0
    || outputBounds.x + outputBounds.width === state.width
    || outputBounds.y + outputBounds.height === state.height;
  if (touchesEdge && !policy.allowTouchingEdge) throw cropRenderError('CROP_TOUCHING_EDGE_FORBIDDEN');
  const pngBytes = encodeStrictRgbaPng({ width: state.width, height: state.height, alphaMode: 'straight', rgba });
  const decoded = decode(pngBytes, 'CROP_OUTPUT_IMAGE_INVALID');
  return {
    pngBytes,
    width: state.width,
    height: state.height,
    sourceBounds,
    paddedSourceBounds,
    visibleBounds: outputBounds,
    anchor,
    forward,
    inverse,
    rgbaHash: decoded.rgbaHash,
    alphaHash: hashBytes(alpha),
    stats: { transparent, semitransparent, opaque, touchesEdge },
  };
}

function replayGeometryCommands(commands: CropEditCommand[], canvasWidth: number, canvasHeight: number) {
  const state = {
    width: canvasWidth,
    height: canvasHeight,
    expandLeft: 0,
    expandTop: 0,
    translateX: 0,
    translateY: 0,
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    flipX: false,
    flipY: false,
  };
  for (const command of commands) {
    if (command.kind === 'translate') {
      state.translateX += command.x;
      state.translateY += command.y;
    } else if (command.kind === 'scale') {
      state.scaleX *= command.x;
      state.scaleY *= command.y;
    } else if (command.kind === 'rotate') {
      state.rotation += command.degrees;
    } else if (command.kind === 'flip') {
      if (command.axis === 'x') state.flipX = !state.flipX;
      else state.flipY = !state.flipY;
    } else if (command.kind === 'expand-canvas') {
      state.width += command.left + command.right;
      state.height += command.top + command.bottom;
      state.expandLeft += command.left;
      state.expandTop += command.top;
    }
  }
  if (
    ![state.translateX, state.translateY, state.scaleX, state.scaleY, state.rotation].every(Number.isFinite)
    || state.scaleX <= 0 || state.scaleY <= 0 || state.scaleX > 16 || state.scaleY > 16
  ) {
    throw cropRenderError('CROP_TRANSFORM_INVALID');
  }
  return state;
}

function applyPixelCommands(rgba: Uint8Array, revealAlpha: Uint8Array, width: number, height: number, commands: CropEditCommand[]) {
  for (const command of commands) {
    if (command.kind !== 'alpha-brush' && command.kind !== 'alpha-eraser') continue;
    for (const point of command.points) {
      if (point.x - command.radius < 0 || point.y - command.radius < 0 || point.x + command.radius > width || point.y + command.radius > height) {
        throw cropRenderError('CROP_PIXEL_WRITE_OUT_OF_BOUNDS');
      }
      const minX = Math.floor(point.x - command.radius);
      const maxX = Math.ceil(point.x + command.radius) - 1;
      const minY = Math.floor(point.y - command.radius);
      const maxY = Math.ceil(point.y + command.radius) - 1;
      for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
          if ((x + 0.5 - point.x) ** 2 + (y + 0.5 - point.y) ** 2 > command.radius ** 2) continue;
          const index = y * width + x;
          rgba[index * 4 + 3] = command.kind === 'alpha-brush' ? revealAlpha[index]! : 0;
        }
      }
    }
  }
}

function parsePolicy(value: Parameters<typeof renderComponentCrop>[0]['geometryPolicy']) {
  if (
    !value
    || ![value.canvasWidth, value.canvasHeight, value.padding].every(Number.isInteger)
    || value.canvasWidth < 1 || value.canvasHeight < 1 || value.padding < 0
    || value.transparent !== true || !value.coordinateSpace
  ) {
    throw cropRenderError('CROP_GEOMETRY_POLICY_INVALID');
  }
  assertCanvas(value.canvasWidth, value.canvasHeight);
  return value;
}

function parseCommand(value: CropEditCommand): CropEditCommand {
  if (!value?.commandId || typeof value.commandId !== 'string') throw cropRenderError('CROP_COMMAND_INVALID');
  if (value.kind === 'translate') {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) throw cropRenderError('CROP_TRANSFORM_INVALID');
    return { ...value };
  }
  if (value.kind === 'scale') {
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || value.x <= 0 || value.y <= 0) throw cropRenderError('CROP_TRANSFORM_INVALID');
    return { ...value };
  }
  if (value.kind === 'rotate') {
    if (!Number.isFinite(value.degrees)) throw cropRenderError('CROP_TRANSFORM_INVALID');
    return { ...value };
  }
  if (value.kind === 'flip') {
    if (value.axis !== 'x' && value.axis !== 'y') throw cropRenderError('CROP_COMMAND_INVALID');
    return { ...value };
  }
  if (value.kind === 'expand-canvas') {
    if (![value.left, value.top, value.right, value.bottom].every((entry) => Number.isInteger(entry) && entry >= 0)) {
      throw cropRenderError('CROP_CANVAS_EXPANSION_INVALID');
    }
    return { ...value };
  }
  if (value.kind === 'alpha-brush' || value.kind === 'alpha-eraser') {
    if (!Number.isInteger(value.radius) || value.radius < 1 || value.radius > 256 || !Array.isArray(value.points) || value.points.length < 1) {
      throw cropRenderError('CROP_PIXEL_COMMAND_INVALID');
    }
    if (value.points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) throw cropRenderError('CROP_PIXEL_COMMAND_INVALID');
    return { ...value, points: value.points.map((point) => ({ ...point })) };
  }
  throw cropRenderError('CROP_COMMAND_INVALID');
}

function visibleBounds(alpha: Uint8Array, width: number, height: number, emptyCode: string): RegistrationBounds {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (alpha[y * width + x] === 0) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX) throw cropRenderError(emptyCode);
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function assertPaddedBoundsInside(bounds: RegistrationBounds, forward: AffineMatrix, width: number, height: number) {
  const points = [
    { x: bounds.x, y: bounds.y },
    { x: bounds.x + bounds.width, y: bounds.y },
    { x: bounds.x, y: bounds.y + bounds.height },
    { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
  ].map((point) => transformPoint(forward, point));
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  if (Math.min(...xs) < 0 || Math.min(...ys) < 0 || Math.max(...xs) > width || Math.max(...ys) > height) {
    throw cropRenderError('CROP_TRANSFORM_OUT_OF_CANVAS');
  }
}

function assertCanvas(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 16_777_216) {
    throw cropRenderError('CROP_CANVAS_BUDGET_EXCEEDED');
  }
}

function decode(bytes: Uint8Array, code: string) {
  try {
    return decodeStrictRgbaPng(bytes, { alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true });
  } catch {
    throw cropRenderError(code);
  }
}

export function cropRenderError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
