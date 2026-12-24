// The pose request: the target character standing exactly as the assembled template does, in the same
// picture frame, so the two can be compared and the parts sheets painted piece by piece after it.
import type { RgbaImage, SheetPlan } from './contracts.ts';
import { channelDistance, createImage, parseHexColor } from './image.ts';

/** The same size as the template picture (the assembly guide) it has to match. */
export const POSE_SIZE = 1024;

export function planPoseRequest(backgroundColor: string): SheetPlan {
  return { sheetIndex: 0, width: POSE_SIZE, height: POSE_SIZE, scale: 1, backgroundColor, detailLossWarning: false, slots: [] };
}

/** The picture's typical colour, counting its vivid pixels most (a white page around the character hardly counts). */
function typicalColour({ rgba }: RgbaImage): [number, number, number] {
  let total = 0; const sum = [0, 0, 0];
  for (let index = 0; index < rgba.length; index += 4) {
    if (rgba[index + 3] < 128) continue;
    const max = Math.max(rgba[index], rgba[index + 1], rgba[index + 2]), min = Math.min(rgba[index], rgba[index + 1], rgba[index + 2]), weight = 0.001 + (max ? (max - min) / max : 0);
    total += weight; for (let channel = 0; channel < 3; channel += 1) sum[channel] += rgba[index + channel] * weight;
  }
  return total ? [sum[0] / total, sum[1] / total, sum[2] / total] : [150, 90, 90];
}

/** Offline stand-in for the pose request: the template in the character picture's colours, with clothes a little wider. */
export function fakePoseImage(guide: RgbaImage, character: RgbaImage, backgroundColor: string): RgbaImage {
  const pose = createImage(POSE_SIZE, POSE_SIZE, [...parseHexColor(backgroundColor), 255]), colour = typicalColour(character);
  const corners = guide.width > 0 && guide.height > 0
    ? [
      0,
      (guide.width - 1) * 4,
      ((guide.height - 1) * guide.width) * 4,
      ((guide.height - 1) * guide.width + (guide.width - 1)) * 4,
    ]
    : [];
  const bg0: [number, number, number] = [guide.rgba[0] ?? 0, guide.rgba[1] ?? 0, guide.rgba[2] ?? 0];
  const opaqueBg: [number, number, number] | null = corners.length === 4
    && corners.every((at) => guide.rgba[at + 3] >= 128 && channelDistance(guide.rgba, at, bg0) <= 12)
    ? bg0
    : null;
  const solid = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= guide.width || y >= guide.height) return false;
    const at = (y * guide.width + x) * 4;
    if (guide.rgba[at + 3] < 128) return false;
    return opaqueBg ? channelDistance(guide.rgba, at, opaqueBg) > 18 : true;
  };
  const put = (x: number, y: number, light: number) => { for (let channel = 0; channel < 3; channel += 1) pose.rgba[(y * POSE_SIZE + x) * 4 + channel] = Math.round(Math.min(255, colour[channel] * light)); };
  let top = guide.height, bottom = -1;
  for (let y = 0; y < guide.height; y += 1) for (let x = 0; x < guide.width; x += 1) if (solid(x, y)) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
  const wider = Math.round((bottom - top) * 0.025), from = top + (bottom - top) * 0.45, to = top + (bottom - top) * 0.8;
  for (let y = 0; y < Math.min(guide.height, POSE_SIZE); y += 1) for (let x = 0; x < Math.min(guide.width, POSE_SIZE); x += 1) {
    if (!solid(x, y)) continue;
    const at = (y * guide.width + x) * 4;
    put(x, y, 0.45 + (0.3 * guide.rgba[at] + 0.59 * guide.rgba[at + 1] + 0.11 * guide.rgba[at + 2]) / 255 * 0.8);
    if (y >= from && y < to) for (const step of [-1, 1]) for (let k = 1; k <= wider && !solid(x + step * k, y); k += 1) if (x + step * k >= 0 && x + step * k < POSE_SIZE) put(x + step * k, y, 0.8);
  }
  return pose;
}
