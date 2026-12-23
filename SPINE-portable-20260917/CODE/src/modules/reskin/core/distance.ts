// Distances inside and around black-and-white masks. Pure module.
export type Mask = { width: number; height: number; bits: Uint8Array };

/** Per pixel, the (chamfer) distance to the nearest set pixel of the mask; 0 on it. */
export function distanceFrom({ width, height, bits }: Mask): Float32Array {
  const far = 1e6, out = new Float32Array(bits.length), diagonal = Math.SQRT2;
  for (let index = 0; index < bits.length; index += 1) out[index] = bits[index] ? 0 : far;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x; let best = out[at];
    if (x) best = Math.min(best, out[at - 1] + 1);
    if (y) { best = Math.min(best, out[at - width] + 1); if (x) best = Math.min(best, out[at - width - 1] + diagonal); if (x + 1 < width) best = Math.min(best, out[at - width + 1] + diagonal); }
    out[at] = best;
  }
  for (let y = height - 1; y >= 0; y -= 1) for (let x = width - 1; x >= 0; x -= 1) {
    const at = y * width + x; let best = out[at];
    if (x + 1 < width) best = Math.min(best, out[at + 1] + 1);
    if (y + 1 < height) { best = Math.min(best, out[at + width] + 1); if (x + 1 < width) best = Math.min(best, out[at + width + 1] + diagonal); if (x) best = Math.min(best, out[at + width - 1] + diagonal); }
    out[at] = best;
  }
  return out;
}

/** The largest circle that fits inside the picture's outline (gaps inside count as filled, the picture's own edge as outside), in its pixels; null when it is empty. */
export function largestCircle(image: { width: number; height: number; rgba: Uint8Array }): { x: number; y: number; radius: number } | null {
  const width = image.width + 2, height = image.height + 2, bits = new Uint8Array(width * height), queue = [0];
  const empty = (at: number) => { const x = at % width - 1, y = Math.floor(at / width) - 1; return x < 0 || y < 0 || x >= image.width || y >= image.height || image.rgba[(y * image.width + x) * 4 + 3] <= 128; };
  bits[0] = 1;
  for (let head = 0; head < queue.length; head += 1) {
    const at = queue[head], x = at % width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, at - width, at + width]) if (next >= 0 && next < bits.length && !bits[next] && empty(next)) { bits[next] = 1; queue.push(next); }
  }
  const depth = distanceFrom({ width, height, bits });
  let best = 0;
  for (let at = 1; at < depth.length; at += 1) if (depth[at] > depth[best]) best = at;
  return depth[best] ? { x: best % width - 0.5, y: Math.floor(best / width) - 0.5, radius: depth[best] } : null;
}
