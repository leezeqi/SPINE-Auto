import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';

export type DetectionBounds = { x: number; y: number; width: number; height: number };
export type DetectedRegion = {
  bounds: DetectionBounds;
  pixelCount: number;
  touchesCanvasEdge: boolean;
  fillPermille: number;
};

/** Legacy signature with current-contract eight-neighbour foreground connectivity. */
export function detectConnectedRegions(maskPngBytes: Uint8Array): DetectedRegion[] {
  let image;
  try {
    image = decodeStrictRgbaPng(maskPngBytes, {
      alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true,
    });
  } catch {
    throw detectionAlgorithmError('DETECTION_MASK_INVALID');
  }
  const count = image.width * image.height;
  const visited = new Uint8Array(count);
  const queue = new Int32Array(count);
  const regions: DetectedRegion[] = [];
  for (let start = 0; start < count; start += 1) {
    if (visited[start] || image.rgba[start * 4 + 3] === 0) continue;
    let head = 0;
    let tail = 0;
    let minX = image.width;
    let minY = image.height;
    let maxX = -1;
    let maxY = -1;
    let pixels = 0;
    let touches = false;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const index = queue[head++]!;
      const x = index % image.width;
      const y = Math.floor(index / image.width);
      pixels += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      if (x === 0 || y === 0 || x === image.width - 1 || y === image.height - 1) touches = true;
      for (let deltaY = -1; deltaY <= 1; deltaY += 1) {
        for (let deltaX = -1; deltaX <= 1; deltaX += 1) {
          if (deltaX === 0 && deltaY === 0) continue;
          const nextX = x + deltaX;
          const nextY = y + deltaY;
          if (nextX < 0 || nextY < 0 || nextX >= image.width || nextY >= image.height) continue;
          const next = nextY * image.width + nextX;
          if (visited[next] || image.rgba[next * 4 + 3] === 0) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;
    regions.push({
      bounds: { x: minX, y: minY, width, height }, pixelCount: pixels, touchesCanvasEdge: touches,
      fillPermille: Math.round(pixels * 1000 / (width * height)),
    });
  }
  return regions.sort((left, right) => left.bounds.y - right.bounds.y || left.bounds.x - right.bounds.x
    || left.bounds.width - right.bounds.width || left.bounds.height - right.bounds.height);
}

export function countVisibleInBounds(maskPngBytes: Uint8Array, bounds: DetectionBounds): DetectedRegion {
  const image = decodeStrictRgbaPng(maskPngBytes, {
    alphaMode: 'straight', maxDecodedBytes: 64 * 1024 * 1024, rejectColorInterpretationMetadata: true,
  });
  const rect = parseBounds(bounds, image.width, image.height);
  let count = 0;
  for (let y = rect.y; y < rect.y + rect.height; y += 1) {
    for (let x = rect.x; x < rect.x + rect.width; x += 1) {
      if (image.rgba[(y * image.width + x) * 4 + 3]! > 0) count += 1;
    }
  }
  return {
    bounds: rect, pixelCount: count,
    touchesCanvasEdge: rect.x === 0 || rect.y === 0 || rect.x + rect.width === image.width || rect.y + rect.height === image.height,
    fillPermille: Math.round(count * 1000 / (rect.width * rect.height)),
  };
}

export function boundsOverlap(left: DetectionBounds, right: DetectionBounds): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height;
}

function parseBounds(value: DetectionBounds, width: number, height: number): DetectionBounds {
  if (!value || ![value.x, value.y, value.width, value.height].every(Number.isInteger)
    || value.width < 1 || value.height < 1 || value.x < 0 || value.y < 0
    || value.x + value.width > width || value.y + value.height > height) {
    throw detectionAlgorithmError('DETECTION_BOUNDS_INVALID');
  }
  return { ...value };
}

export function detectionAlgorithmError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
