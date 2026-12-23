import type { RgbaImage } from './contracts.ts';

export function createImage(width: number, height: number, fill: [number, number, number, number] = [0, 0, 0, 0]): RgbaImage {
  const rgba = new Uint8Array(width * height * 4);
  if (fill.some((value) => value !== 0)) for (let index = 0; index < rgba.length; index += 4) rgba.set(fill, index);
  return { width, height, rgba };
}

export function cloneImage(image: RgbaImage): RgbaImage {
  return { width: image.width, height: image.height, rgba: new Uint8Array(image.rgba) };
}

export function readRect(image: RgbaImage, x: number, y: number, width: number, height: number): RgbaImage {
  const out = createImage(width, height);
  for (let row = 0; row < height; row += 1) {
    const sourceY = y + row;
    if (sourceY < 0 || sourceY >= image.height) continue;
    for (let column = 0; column < width; column += 1) {
      const sourceX = x + column;
      if (sourceX < 0 || sourceX >= image.width) continue;
      const from = (sourceY * image.width + sourceX) * 4;
      out.rgba.set(image.rgba.subarray(from, from + 4), (row * width + column) * 4);
    }
  }
  return out;
}

export function writeRect(target: RgbaImage, source: RgbaImage, x: number, y: number): void {
  for (let row = 0; row < source.height; row += 1) {
    const targetY = y + row;
    if (targetY < 0 || targetY >= target.height) continue;
    for (let column = 0; column < source.width; column += 1) {
      const targetX = x + column;
      if (targetX < 0 || targetX >= target.width) continue;
      const from = (row * source.width + column) * 4;
      target.rgba.set(source.rgba.subarray(from, from + 4), (targetY * target.width + targetX) * 4);
    }
  }
}

export function parseHexColor(hex: string): [number, number, number] {
  return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16)) as [number, number, number];
}

/** Largest per-channel difference between the pixel at byte `index` and an RGB colour. */
export function channelDistance(data: Uint8Array, index: number, rgb: [number, number, number]): number {
  return Math.max(Math.abs(data[index] - rgb[0]), Math.abs(data[index + 1] - rgb[1]), Math.abs(data[index + 2] - rgb[2]));
}

/** c' = floor((c·a + 127) / 255), the rounding the shipped atlases use. */
export function premultiplyChannel(value: number, alpha: number): number {
  return Math.floor((value * alpha + 127) / 255);
}

export function premultiply(image: RgbaImage): RgbaImage {
  const out = cloneImage(image);
  const data = out.rgba;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    data[index] = premultiplyChannel(data[index], alpha);
    data[index + 1] = premultiplyChannel(data[index + 1], alpha);
    data[index + 2] = premultiplyChannel(data[index + 2], alpha);
  }
  return out;
}

export function unpremultiply(image: RgbaImage): RgbaImage {
  const out = cloneImage(image);
  const data = out.rgba;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    for (let channel = 0; channel < 3; channel += 1) {
      data[index + channel] = alpha === 0 ? 0 : Math.min(255, Math.round((data[index + channel] * 255) / alpha));
    }
  }
  return out;
}
