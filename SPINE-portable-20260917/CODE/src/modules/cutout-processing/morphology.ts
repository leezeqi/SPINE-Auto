const FOUR = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const;
const EIGHT = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
] as const;

export function offsetBinaryMask(
  input: Uint8Array,
  width: number,
  height: number,
  offset: number,
): Uint8Array {
  let output: Uint8Array = new Uint8Array(input);
  const iterations = Math.abs(Math.trunc(offset));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    output = offset > 0
      ? dilateBinary(output, width, height, FOUR)
      : erodeBinary(output, width, height, FOUR, true);
  }
  return output;
}

export function closeForGrouping(
  input: Uint8Array,
  width: number,
  height: number,
  iterations: number,
): Uint8Array {
  let output: Uint8Array = new Uint8Array(input);
  for (let pass = 0; pass < iterations; pass += 1) output = dilateBinary(output, width, height, EIGHT);
  for (let pass = 0; pass < iterations; pass += 1) output = erodeBinary(output, width, height, EIGHT, false);
  return output;
}

export function erodeAlphaMinimum(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  passes: number,
): void {
  let read = new Uint8ClampedArray(rgba);
  let write = new Uint8ClampedArray(rgba);
  for (let pass = 0; pass < passes; pass += 1) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        const offset = pixel * 4;
        let minimum = read[offset + 3]!;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            minimum = Math.min(minimum, read[(ny * width + nx) * 4 + 3]!);
          }
        }
        write[offset] = read[offset]!;
        write[offset + 1] = read[offset + 1]!;
        write[offset + 2] = read[offset + 2]!;
        write[offset + 3] = minimum;
      }
    }
    [read, write] = [write, read];
  }
  rgba.set(read);
}

export function spatiallySoftenMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const distance = new Uint8Array(mask.length);
  distance.fill(255);
  const queue = new Int32Array(mask.length);
  let head = 0;
  let tail = 0;
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    if (mask[pixel] === 0) {
      distance[pixel] = 0;
      queue[tail++] = pixel;
    }
  }
  while (head < tail) {
    const pixel = queue[head++]!;
    const current = distance[pixel]!;
    if (current >= radius) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    for (const [dx, dy] of EIGHT) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const next = ny * width + nx;
      if (distance[next]! <= current + 1) continue;
      distance[next] = current + 1;
      queue[tail++] = next;
    }
  }
  const output = new Uint8Array(mask);
  for (let pixel = 0; pixel < output.length; pixel += 1) {
    const d = distance[pixel]!;
    if (output[pixel]! > 0 && d > 0 && d <= radius) output[pixel] = Math.round(255 * d / (radius + 1));
  }
  return output;
}

export function labelComponents8(mask: Uint8Array, width: number, height: number): { labels: Int32Array; sizes: number[] } {
  const labels = new Int32Array(mask.length);
  labels.fill(-1);
  const sizes: number[] = [];
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] === 0 || labels[start] !== -1) continue;
    const label = sizes.length;
    let head = 0;
    let tail = 0;
    labels[start] = label;
    queue[tail++] = start;
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (const [dx, dy] of EIGHT) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (mask[next] === 0 || labels[next] !== -1) continue;
        labels[next] = label;
        queue[tail++] = next;
      }
    }
    sizes.push(tail);
  }
  return { labels, sizes };
}

export function nearTransparentAlpha(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const horizontal = new Uint8Array(width * height);
  const output = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    let transparent = 0;
    for (let x = -radius; x < width; x += 1) {
      const added = x + radius;
      if (added < width && rgba[(y * width + added) * 4 + 3] === 0) transparent += 1;
      const removed = x - radius - 1;
      if (removed >= 0 && rgba[(y * width + removed) * 4 + 3] === 0) transparent -= 1;
      if (x >= 0) horizontal[y * width + x] = transparent > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x += 1) {
    let nearby = 0;
    for (let y = -radius; y < height; y += 1) {
      const added = y + radius;
      if (added < height && horizontal[added * width + x]! > 0) nearby += 1;
      const removed = y - radius - 1;
      if (removed >= 0 && horizontal[removed * width + x]! > 0) nearby -= 1;
      if (y >= 0) output[y * width + x] = nearby > 0 ? 1 : 0;
    }
  }
  return output;
}

function dilateBinary(
  input: Uint8Array,
  width: number,
  height: number,
  neighbors: readonly (readonly [number, number])[],
): Uint8Array {
  const output = new Uint8Array(input);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (input[pixel] !== 0) continue;
      for (const [dx, dy] of neighbors) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height && input[ny * width + nx]! > 0) {
          output[pixel] = 255;
          break;
        }
      }
    }
  }
  return output;
}

function erodeBinary(
  input: Uint8Array,
  width: number,
  height: number,
  neighbors: readonly (readonly [number, number])[],
  outsideIsBackground: boolean,
): Uint8Array {
  const output = new Uint8Array(input);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (input[pixel] === 0) continue;
      for (const [dx, dy] of neighbors) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
          if (outsideIsBackground) output[pixel] = 0;
          continue;
        }
        if (input[ny * width + nx] === 0) output[pixel] = 0;
      }
    }
  }
  return output;
}
