// Offline stand-in for the image model: rotates the hue of everything that is not
// background by 120° and nudges the whole sheet by (+3, −2) px, the way a model drifts.
import type { RgbaImage } from './contracts.ts';
import { channelDistance, createImage, parseHexColor } from './image.ts';

const BACKGROUND_DISTANCE = 48;

function rotateHue(r: number, g: number, b: number, degrees: number): [number, number, number] {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  let hue = 0;
  if (delta) hue = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  const saturation = max ? delta / max : 0, value = max / 255;
  hue = (hue * 60 + degrees) % 360;
  const f = (n: number) => { const k = (n + hue / 60) % 6; return Math.round((value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
  return [f(5), f(3), f(1)];
}

/** `degrees` lets repeated offline repaints come out in visibly different colours. */
export function fakeRepaintSheet(sheet: RgbaImage, backgroundColor: string, degrees = 120): RgbaImage {
  const background = parseHexColor(backgroundColor);
  const out = createImage(sheet.width, sheet.height, [...background, 255]);
  for (let y = 0; y < sheet.height; y += 1) for (let x = 0; x < sheet.width; x += 1) {
    const sourceX = x - 3, sourceY = y + 2;
    if (sourceX < 0 || sourceY >= sheet.height) continue;
    const from = (sourceY * sheet.width + sourceX) * 4, to = (y * sheet.width + x) * 4;
    const data = sheet.rgba;
    if (channelDistance(data, from, background) > BACKGROUND_DISTANCE) out.rgba.set(rotateHue(data[from], data[from + 1], data[from + 2], degrees), to);
    else out.rgba.set(data.subarray(from, from + 3), to);
    out.rgba[to + 3] = 255;
  }
  return out;
}
