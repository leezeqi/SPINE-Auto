// The design sheet request: one landscape image of the target character in three views (front, side,
// back) with the held object drawn alone on the right. It has no parts, so its plan has no slots.
import type { RgbaImage, SheetPlan } from './contracts.ts';
import { createImage, parseHexColor } from './image.ts';
import { resizeRgba } from './resample.ts';

export const DESIGN_SIZE = { width: 1536, height: 1024 } as const;

export function planDesignRequest(backgroundColor: string): SheetPlan {
  return { sheetIndex: 0, width: DESIGN_SIZE.width, height: DESIGN_SIZE.height, scale: 1, backgroundColor, detailLossWarning: false, slots: [] };
}

/** Draws `image` scaled to fit the box (keeping its proportions), centred, blended over what is there. */
export function drawFitted(target: RgbaImage, image: RgbaImage, box: { x: number; y: number; width: number; height: number }): void {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  const width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale));
  const fitted = resizeRgba(image, width, height);
  const left = box.x + Math.round((box.width - width) / 2), top = box.y + Math.round((box.height - height) / 2);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const from = (y * width + x) * 4, to = ((top + y) * target.width + left + x) * 4, alpha = fitted.rgba[from + 3] / 255;
    for (let channel = 0; channel < 3; channel += 1) target.rgba[to + channel] = Math.round(fitted.rgba[from + channel] * alpha + target.rgba[to + channel] * (1 - alpha));
  }
}

/** Offline stand-in for the design request: three character views evenly spaced (or in the left three quarters with the weapon image on the right). */
export function fakeDesignSheet(reference: RgbaImage, weapon: RgbaImage | null, backgroundColor: string): RgbaImage {
  const sheet = createImage(DESIGN_SIZE.width, DESIGN_SIZE.height, [...parseHexColor(backgroundColor), 255]);
  const column = DESIGN_SIZE.width / (weapon ? 4 : 3), pad = 32;
  for (let view = 0; view < 3; view += 1) drawFitted(sheet, reference, { x: Math.round(view * column) + pad, y: pad, width: Math.round(column) - 2 * pad, height: DESIGN_SIZE.height - 2 * pad });
  if (weapon) drawFitted(sheet, weapon, { x: Math.round(3 * column) + pad, y: pad, width: Math.round(column) - 2 * pad, height: DESIGN_SIZE.height - 2 * pad });
  return sheet;
}
