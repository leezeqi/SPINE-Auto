import { sameSource, type Rect, type SourceKey } from '../component-editor/cutSession.ts';
import {
  WORKFLOW_PIXELS_POLICY,
  workflowPixelsError,
  type ConnectedForeground,
  type GridGap,
  type GridInsets,
  type PixelCandidate,
  type PixelCandidateKind,
  type PixelCrop,
  type PixelPreviewRequest,
  type PixelPreviewResult,
  type PixelSource,
} from './contracts.ts';
import { colorRegionMask } from './colorMask.ts';

const encoder = new TextEncoder();
const HASH_PATTERN = /^sha256-[a-f0-9]{64}$/u;

export function previewWorkflowPixels(request: PixelPreviewRequest): PixelPreviewResult {
  validateRequestId(request.requestId);
  const source = validatePixelSource(request);
  let candidates: PixelCandidate[];
  let filteredOut = { candidateCount: 0, pixelCount: 0 };
  if (request.mode === 'connected') {
    const minimumArea = request.connected.minimumArea ?? 0;
    if (!Number.isSafeInteger(minimumArea) || minimumArea < 0) fail('WORKFLOW_PIXELS_MINIMUM_AREA_INVALID');
    const connectivity = request.connected.connectivity ?? WORKFLOW_PIXELS_POLICY.foregroundConnectivity;
    const alphaThreshold = request.connected.alphaThreshold ?? 0;
    if (connectivity !== 4 && connectivity !== 8) fail('WORKFLOW_PIXELS_CONNECTIVITY_INVALID');
    if (!Number.isSafeInteger(alphaThreshold) || alphaThreshold < 0 || alphaThreshold > 254) fail('WORKFLOW_PIXELS_ALPHA_THRESHOLD_INVALID');
    const keep = foregroundMask(source, request.connected.foreground);
    for (let index = 0; index < keep.length; index += 1) {
      keep[index] = keep[index]! > 0 && source.rgba[index * 4 + 3]! > alphaThreshold ? 255 : 0;
    }
    const detected = connectedCandidates(
      source.sourceKey,
      keep,
      connectivity,
      `connectivity=${connectivity};alphaThreshold=${alphaThreshold}`,
    );
    const filtered = detected.filter((candidate) => candidate.pixelCount < minimumArea);
    candidates = detected.filter((candidate) => candidate.pixelCount >= minimumArea);
    filteredOut = {
      candidateCount: filtered.length,
      pixelCount: filtered.reduce((total, candidate) => total + candidate.pixelCount, 0),
    };
  } else if (request.mode === 'grid') {
    candidates = gridRects(source.sourceKey, request.grid).map((rect) => rectangularCandidate(source.sourceKey, rect, 'grid-cell'));
  } else {
    if (!Array.isArray(request.rects.rects)) fail('WORKFLOW_PIXELS_RECTS_INVALID');
    candidates = request.rects.rects.map((rect) => rectangularCandidate(source.sourceKey, validateRect(rect, source.sourceKey), 'position-rect'));
  }
  return {
    requestId: request.requestId,
    sourceKey: { ...source.sourceKey },
    algorithmId: WORKFLOW_PIXELS_POLICY.algorithmId,
    algorithmVersion: WORKFLOW_PIXELS_POLICY.algorithmVersion,
    persisted: false,
    candidates,
    filteredOut,
  };
}

export function mergePixelCandidates(candidates: readonly PixelCandidate[]): PixelCandidate {
  if (!Array.isArray(candidates) || candidates.length < 1) fail('WORKFLOW_PIXELS_MERGE_EMPTY');
  const sourceKey = candidates[0]!.sourceKey;
  validateSourceKey(sourceKey);
  for (const candidate of candidates) {
    validateCandidate(candidate);
    if (!sameSource(candidate.sourceKey, sourceKey)) fail('WORKFLOW_PIXELS_SOURCE_MISMATCH');
  }
  const left = Math.min(...candidates.map((candidate) => candidate.rect.x));
  const top = Math.min(...candidates.map((candidate) => candidate.rect.y));
  const right = Math.max(...candidates.map((candidate) => candidate.rect.x + candidate.rect.width));
  const bottom = Math.max(...candidates.map((candidate) => candidate.rect.y + candidate.rect.height));
  const rect = { x: left, y: top, width: right - left, height: bottom - top };
  const mask = new Uint8Array(rect.width * rect.height);
  for (const candidate of candidates) {
    for (let y = 0; y < candidate.rect.height; y += 1) {
      for (let x = 0; x < candidate.rect.width; x += 1) {
        const sourceIndex = y * candidate.rect.width + x;
        const targetIndex = (candidate.rect.y - top + y) * rect.width + candidate.rect.x - left + x;
        mask[targetIndex] = Math.max(mask[targetIndex]!, candidate.mask.data[sourceIndex]!);
      }
    }
  }
  return makeCandidate(sourceKey, 'merged-region', rect, mask);
}

/** Source alpha and candidate keep ratio are multiplied exactly once. */
export function cropPixelCandidate(sourceInput: PixelSource, candidate: PixelCandidate): PixelCrop {
  const source = validatePixelSource(sourceInput);
  validateCandidate(candidate);
  if (!sameSource(source.sourceKey, candidate.sourceKey)) fail('WORKFLOW_PIXELS_SOURCE_MISMATCH');
  const rect = validateRect(candidate.rect, source.sourceKey);
  const rgba = new Uint8ClampedArray(rect.width * rect.height * 4);
  for (let y = 0; y < rect.height; y += 1) {
    for (let x = 0; x < rect.width; x += 1) {
      const sourcePixel = (rect.y + y) * source.sourceKey.width + rect.x + x;
      const sourceOffset = sourcePixel * 4;
      const outputOffset = (y * rect.width + x) * 4;
      rgba[outputOffset] = source.rgba[sourceOffset]!;
      rgba[outputOffset + 1] = source.rgba[sourceOffset + 1]!;
      rgba[outputOffset + 2] = source.rgba[sourceOffset + 2]!;
      rgba[outputOffset + 3] = Math.round(source.rgba[sourceOffset + 3]! * candidate.mask.data[y * rect.width + x]! / 255);
    }
  }
  return {
    candidateId: candidate.id,
    sourceKey: { ...candidate.sourceKey },
    rect: { ...rect },
    width: rect.width,
    height: rect.height,
    rgba,
  };
}

export function expandCandidateMask(candidate: PixelCandidate): Uint8Array {
  validateCandidate(candidate);
  const output = new Uint8Array(candidate.sourceKey.width * candidate.sourceKey.height);
  for (let y = 0; y < candidate.rect.height; y += 1) {
    const outputStart = (candidate.rect.y + y) * candidate.sourceKey.width + candidate.rect.x;
    const inputStart = y * candidate.rect.width;
    output.set(candidate.mask.data.subarray(inputStart, inputStart + candidate.rect.width), outputStart);
  }
  return output;
}

function connectedCandidates(
  sourceKey: SourceKey,
  keep: Uint8Array,
  connectivity: 4 | 8,
  parameterIdentity: string,
): PixelCandidate[] {
  const { width, height } = sourceKey;
  const visited = new Uint8Array(keep.length);
  const queue = new Int32Array(keep.length);
  const members = new Int32Array(keep.length);
  const candidates: PixelCandidate[] = [];
  for (let start = 0; start < keep.length; start += 1) {
    if (visited[start] || keep[start] === 0) continue;
    let head = 0;
    let tail = 0;
    let memberCount = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const index = queue[head++]!;
      members[memberCount++] = index;
      const x = index % width;
      const y = Math.floor(index / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          if (connectivity === 4 && dx !== 0 && dy !== 0) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextY < 0 || nextX >= width || nextY >= height) continue;
          const next = nextY * width + nextX;
          if (visited[next] || keep[next] === 0) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    const rect = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
    const mask = new Uint8Array(rect.width * rect.height);
    for (let index = 0; index < memberCount; index += 1) {
      const sourceIndex = members[index]!;
      const x = sourceIndex % width;
      const y = Math.floor(sourceIndex / width);
      mask[(y - rect.y) * rect.width + x - rect.x] = keep[sourceIndex]!;
    }
    candidates.push(makeCandidate(sourceKey, 'connected-region', rect, mask, parameterIdentity));
  }
  return candidates.sort(compareCandidates);
}

function foregroundMask(source: ReturnType<typeof validatePixelSource>, foreground: ConnectedForeground): Uint8Array {
  const pixelCount = source.sourceKey.width * source.sourceKey.height;
  if (foreground.kind === 'keep-mask') {
    if (!(foreground.mask instanceof Uint8Array) || foreground.mask.length !== pixelCount) fail('WORKFLOW_PIXELS_KEEP_MASK_INVALID');
    const output = new Uint8Array(pixelCount);
    for (let index = 0; index < pixelCount; index += 1) {
      output[index] = source.rgba[index * 4 + 3]! > 0 ? foreground.mask[index]! : 0;
    }
    return output;
  }
  if (foreground.kind === 'alpha') {
    const output = new Uint8Array(pixelCount);
    for (let index = 0; index < pixelCount; index += 1) output[index] = source.rgba[index * 4 + 3]! > 0 ? 255 : 0;
    return output;
  }
  if (foreground.kind === 'color-regions') {
    return colorRegionMask(source.rgba, source.sourceKey.width, source.sourceKey.height, foreground);
  }
  const color = foreground.color;
  if (!Array.isArray(color) || color.length !== 3 || color.some((value) => !Number.isSafeInteger(value) || value < 0 || value > 255)
    || !Number.isFinite(foreground.tolerance) || foreground.tolerance < 0 || foreground.tolerance > 255) {
    fail('WORKFLOW_PIXELS_BACKGROUND_OPTIONS_INVALID');
  }
  const background = boundaryBackground(source, color, foreground.tolerance);
  const output = new Uint8Array(pixelCount);
  for (let index = 0; index < pixelCount; index += 1) {
    output[index] = source.rgba[index * 4 + 3]! > 0 && background[index] === 0 ? 255 : 0;
  }
  return output;
}

function boundaryBackground(
  source: ReturnType<typeof validatePixelSource>,
  color: [number, number, number],
  tolerance: number,
): Uint8Array {
  const { width, height } = source.sourceKey;
  const total = width * height;
  const background = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const enqueue = (index: number) => {
    if (background[index] || !matchesColor(source.rgba, index, color, tolerance)) return;
    background[index] = 1;
    queue[tail++] = index;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    if (height > 1) enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    enqueue(y * width);
    if (width > 1) enqueue(y * width + width - 1);
  }
  while (head < tail) {
    const index = queue[head++]!;
    const x = index % width;
    const y = Math.floor(index / width);
    if (y > 0) enqueue(index - width);
    if (x > 0) enqueue(index - 1);
    if (x + 1 < width) enqueue(index + 1);
    if (y + 1 < height) enqueue(index + width);
  }
  return background;
}

function matchesColor(
  rgba: Uint8Array | Uint8ClampedArray,
  index: number,
  color: [number, number, number],
  tolerance: number,
): boolean {
  const offset = index * 4;
  const red = rgba[offset]! - color[0];
  const green = rgba[offset + 1]! - color[1];
  const blue = rgba[offset + 2]! - color[2];
  return red * red + green * green + blue * blue <= 3 * tolerance * tolerance;
}

function gridRects(sourceKey: SourceKey, input: Extract<PixelPreviewRequest, { mode: 'grid' }>['grid']): Rect[] {
  if (!input || !Number.isSafeInteger(input.rows) || !Number.isSafeInteger(input.columns) || input.rows < 1 || input.columns < 1) {
    fail('WORKFLOW_PIXELS_GRID_INVALID');
  }
  const scope = validateRect(input.scope ?? { x: 0, y: 0, width: sourceKey.width, height: sourceKey.height }, sourceKey);
  const margin = normalizeInsets(input.margin);
  const gap = normalizeGap(input.gap);
  const availableWidth = scope.width - margin.left - margin.right - gap.x * (input.columns - 1);
  const availableHeight = scope.height - margin.top - margin.bottom - gap.y * (input.rows - 1);
  if (availableWidth < input.columns || availableHeight < input.rows) fail('WORKFLOW_PIXELS_GRID_EMPTY_CELL');
  const rects: Rect[] = [];
  for (let row = 0; row < input.rows; row += 1) {
    const y0 = scope.y + margin.top + Math.floor(row * availableHeight / input.rows) + row * gap.y;
    const y1 = scope.y + margin.top + Math.floor((row + 1) * availableHeight / input.rows) + row * gap.y;
    for (let column = 0; column < input.columns; column += 1) {
      const x0 = scope.x + margin.left + Math.floor(column * availableWidth / input.columns) + column * gap.x;
      const x1 = scope.x + margin.left + Math.floor((column + 1) * availableWidth / input.columns) + column * gap.x;
      rects.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    }
  }
  return rects;
}

function normalizeInsets(value: number | GridInsets | undefined): GridInsets {
  if (value === undefined) return { left: 0, top: 0, right: 0, bottom: 0 };
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) fail('WORKFLOW_PIXELS_GRID_MARGIN_INVALID');
    return { left: value, top: value, right: value, bottom: value };
  }
  if (!value || ![value.left, value.top, value.right, value.bottom].every((part) => Number.isSafeInteger(part) && part >= 0)) {
    fail('WORKFLOW_PIXELS_GRID_MARGIN_INVALID');
  }
  return { ...value };
}

function normalizeGap(value: number | GridGap | undefined): GridGap {
  if (value === undefined) return { x: 0, y: 0 };
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) fail('WORKFLOW_PIXELS_GRID_GAP_INVALID');
    return { x: value, y: value };
  }
  if (!value || ![value.x, value.y].every((part) => Number.isSafeInteger(part) && part >= 0)) {
    fail('WORKFLOW_PIXELS_GRID_GAP_INVALID');
  }
  return { ...value };
}

function rectangularCandidate(sourceKey: SourceKey, rect: Rect, kind: 'grid-cell' | 'position-rect'): PixelCandidate {
  return makeCandidate(sourceKey, kind, rect, new Uint8Array(rect.width * rect.height).fill(255));
}

function makeCandidate(sourceKey: SourceKey, kind: PixelCandidateKind, rect: Rect, mask: Uint8Array, parameterIdentity = ''): PixelCandidate {
  const pixelCount = countNonZero(mask);
  const id = stableCandidateId(sourceKey, kind, rect, mask, parameterIdentity);
  return {
    id,
    sourceKey: { ...sourceKey },
    kind,
    rect: { ...rect },
    mask: { width: rect.width, height: rect.height, data: mask },
    pixelCount,
  };
}

function stableCandidateId(sourceKey: SourceKey, kind: PixelCandidateKind, rect: Rect, mask: Uint8Array, parameterIdentity: string): string {
  const prefix = encoder.encode([
    WORKFLOW_PIXELS_POLICY.algorithmVersion,
    sourceKey.kind ?? 'image',
    sourceKey.kind === 'working-version' ? sourceKey.documentId : '',
    sourceKey.kind === 'working-version' ? sourceKey.workingVersionId : '',
    sourceKey.imageId,
    sourceKey.pixelHash,
    sourceKey.width,
    sourceKey.height,
    kind,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    parameterIdentity,
  ].join('\0'));
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  const update = (byte: number) => {
    first = Math.imul(first ^ byte, 0x01000193) >>> 0;
    second = Math.imul(second ^ byte, 0x85ebca6b) >>> 0;
    second = ((second << 13) | (second >>> 19)) >>> 0;
  };
  for (const byte of prefix) update(byte);
  update(0);
  for (const byte of mask) update(byte);
  return `pixel-candidate-${first.toString(16).padStart(8, '0')}${second.toString(16).padStart(8, '0')}`;
}

function validatePixelSource(input: PixelSource): { sourceKey: SourceKey; rgba: Uint8Array | Uint8ClampedArray } {
  if (!input || typeof input !== 'object') fail('WORKFLOW_PIXELS_SOURCE_INVALID');
  validateSourceKey(input.sourceKey);
  if (!(input.rgba instanceof Uint8Array) && !(input.rgba instanceof Uint8ClampedArray)) fail('WORKFLOW_PIXELS_RGBA_INVALID');
  if (input.rgba.length !== input.sourceKey.width * input.sourceKey.height * 4) fail('WORKFLOW_PIXELS_RGBA_INVALID');
  return { sourceKey: input.sourceKey, rgba: input.rgba };
}

function validateCandidate(candidate: PixelCandidate): void {
  if (!candidate || typeof candidate.id !== 'string' || !candidate.id) fail('WORKFLOW_PIXELS_CANDIDATE_INVALID');
  validateSourceKey(candidate.sourceKey);
  validateRect(candidate.rect, candidate.sourceKey);
  if (!candidate.mask || candidate.mask.width !== candidate.rect.width || candidate.mask.height !== candidate.rect.height
    || !(candidate.mask.data instanceof Uint8Array) || candidate.mask.data.length !== candidate.rect.width * candidate.rect.height
    || !Number.isSafeInteger(candidate.pixelCount) || candidate.pixelCount !== countNonZero(candidate.mask.data)) {
    fail('WORKFLOW_PIXELS_CANDIDATE_INVALID');
  }
}

function validateSourceKey(sourceKey: SourceKey): void {
  if (!sourceKey || typeof sourceKey.imageId !== 'string' || !sourceKey.imageId || !HASH_PATTERN.test(sourceKey.pixelHash)
    || !Number.isSafeInteger(sourceKey.width) || !Number.isSafeInteger(sourceKey.height) || sourceKey.width < 1 || sourceKey.height < 1
    || sourceKey.width * sourceKey.height > WORKFLOW_PIXELS_POLICY.maximumPixels
    || !['image', 'working-version'].includes(sourceKey.kind ?? 'image')
    || (sourceKey.kind === 'working-version' && (
      typeof sourceKey.documentId !== 'string' || !sourceKey.documentId
      || typeof sourceKey.workingVersionId !== 'string' || !sourceKey.workingVersionId
    ))) {
    fail('WORKFLOW_PIXELS_SOURCE_KEY_INVALID');
  }
}

function validateRect(rect: Rect, sourceKey: SourceKey): Rect {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger)
    || rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1
    || rect.x + rect.width > sourceKey.width || rect.y + rect.height > sourceKey.height) {
    fail('WORKFLOW_PIXELS_RECT_INVALID');
  }
  return { ...rect };
}

function validateRequestId(requestId: string): void {
  if (typeof requestId !== 'string' || !requestId || requestId.includes('\0')) fail('WORKFLOW_PIXELS_REQUEST_ID_INVALID');
}

function compareCandidates(left: PixelCandidate, right: PixelCandidate): number {
  return left.rect.y - right.rect.y || left.rect.x - right.rect.x || left.rect.width - right.rect.width
    || left.rect.height - right.rect.height || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

function countNonZero(mask: Uint8Array): number {
  let count = 0;
  for (const value of mask) if (value > 0) count += 1;
  return count;
}

function fail(code: string): never {
  throw workflowPixelsError(code);
}
