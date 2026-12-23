// Cutting an object out of a picture by its plain background: everything unlike the background is the object,
// with soft edges and without stray specks. For objects that keep the outline the model gave them (a new
// weapon, a new head), unlike the parts whose outline comes from the template. Pure module.
import type { RgbaImage } from './contracts.ts';
import { channelDistance, createImage } from './image.ts';

/** Up to KEY_NEAR away from the background is background, from KEY_FAR on the object, soft in between. */
export const KEY_NEAR = 48;
/**
 * An area enclosed by the character is a gap showing the background, not an eye or a jewel of a similar colour, when this
 * share of it is this close to the background. On the first real pictures every gap between hair, ribbons and arms had
 * 25–90 % that close, every eye and tassel of a similar colour 0 %.
 */
export const FLAT_DISTANCE = 40, FLAT_SHARE = 0.2;
const KEY_FAR = 96;
/** Blobs smaller than this share of the largest one are specks. */
const SPECK_SHARE = 0.02;

/** The background as the model actually painted it: the median of the picture's border. */
export function borderBackground(image: RgbaImage): [number, number, number] {
  const samples: number[][] = [[], [], []];
  const take = (x: number, y: number) => { const at = (y * image.width + x) * 4; for (let c = 0; c < 3; c += 1) samples[c].push(image.rgba[at + c]); };
  for (let x = 0; x < image.width; x += 4) { take(x, 0); take(x, image.height - 1); }
  for (let y = 0; y < image.height; y += 4) { take(0, y); take(image.width - 1, y); }
  return samples.map((values) => values.sort((a, b) => a - b)[values.length >> 1]) as [number, number, number];
}

/**
 * Drops opaque blobs smaller than `share` of the largest one (with their soft fringe) and, with `atRim`, every other blob that
 * touches the picture's rim: a neighbour reaching in. Returns how many opaque pixels stay, and how many of the largest
 * blob's lie on the rim (it runs out of the picture there).
 */
export function dropSpecks(image: RgbaImage, atRim = false, share = SPECK_SHARE): { opaque: number; onRim: number } {
  const { width, height, rgba } = image;
  const label = new Int32Array(width * height).fill(-1);
  const sizes: number[] = [], rim: number[] = [];
  for (let start = 0; start < width * height; start += 1) {
    if (label[start] !== -1 || rgba[start * 4 + 3] <= 128) continue;
    const id = sizes.length; let size = 0, edge = 0; const stack = [start]; label[start] = id;
    while (stack.length) {
      const index = stack.pop()!; size += 1;
      const x = index % width, y = (index - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) edge += 1;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (label[next] === -1 && rgba[next * 4 + 3] > 128) { label[next] = id; stack.push(next); }
      }
    }
    sizes.push(size); rim.push(edge);
  }
  if (!sizes.length) { for (let index = 3; index < rgba.length; index += 4) rgba[index] = 0; return { opaque: 0, onRim: 0 }; }
  const largest = sizes.reduce((best, size) => Math.max(best, size), 0);
  const main = sizes.indexOf(largest), keep = sizes.map((size, id) => id === main || (size >= largest * share && (!atRim || !rim[id])));
  let kept = 0;
  for (let index = 0; index < width * height; index += 1) {
    if (label[index] >= 0) { if (keep[label[index]]) kept += 1; else rgba[index * 4 + 3] = 0; }
  }
  // Soft pixels survive only next to a kept blob.
  for (let index = 0; index < width * height; index += 1) {
    const alpha = rgba[index * 4 + 3];
    if (alpha === 0 || alpha > 128) continue;
    const x = index % width, y = (index - x) / width;
    let near = false;
    for (let oy = -2; oy <= 2 && !near; oy += 1) for (let ox = -2; ox <= 2; ox += 1) {
      const nx = x + ox, ny = y + oy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height && label[ny * width + nx] >= 0 && keep[label[ny * width + nx]]) { near = true; break; }
    }
    if (!near) rgba[index * 4 + 3] = 0;
  }
  return { opaque: kept, onRim: rim[main] };
}

/** The object on the picture as a transparent copy, and its number of opaque pixels. Its edges still carry the background's colour. */
export function keyOut(image: RgbaImage, background: [number, number, number], atRim = false): { keyed: RgbaImage; opaque: number; onRim: number } {
  const keyed = createImage(image.width, image.height);
  for (let index = 0; index < image.width * image.height; index += 1) {
    const distance = channelDistance(image.rgba, index * 4, background);
    keyed.rgba.set(image.rgba.subarray(index * 4, index * 4 + 3), index * 4);
    keyed.rgba[index * 4 + 3] = distance <= KEY_NEAR ? 0 : distance >= KEY_FAR ? 255 : Math.round((distance - KEY_NEAR) / (KEY_FAR - KEY_NEAR) * 255);
  }
  return { keyed, ...dropSpecks(keyed, atRim) };
}
