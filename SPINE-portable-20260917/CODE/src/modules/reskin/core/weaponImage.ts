// The weapon request's canvas and what comes back from it. The canvas is a one-slot sheet with room for a
// weapon WEAPON_EXPANSION× the template's, placed so the grip sits at the same relative spot on the canvas
// as on the image (a longer weapon held the same way grows around the grip). It does not show the template
// weapon (an image model redraws whatever object it is given), only a faint ring at the grip and a line
// along the old weapon, in a tone the cut-out treats as background. The result is cut out by
// its distance from that background — not locked to the old outline, so the new weapon keeps its own
// shape — cleaned like any redrawn part, and mapped back to the original weapon image's pixels.
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import type { RgbaImage, SheetPlan, WeaponPlacement, WeaponTurn } from './contracts.ts';
import { channelDistance, createImage, parseHexColor, readRect } from './image.ts';
import { KEY_NEAR, borderBackground, keyOut } from './keying.ts';
import { bleedEdges, decontaminateSoftEdges, despillOutline, removeOutlineSpill } from './recover.ts';
import { resizeRgba } from './resample.ts';
import { SHEET_MAX_SCALE, matchResult, renderSheet } from './sheet.ts';

export const WEAPON_EXPANSION = 2.4;
/** How far the grip guide is from the background: visible, but well inside what the cut-out ignores. */
const GUIDE_DISTANCE = 36;
/** A result with fewer opaque pixels than this share of the template weapon's own box holds no weapon. */
const MIN_WEAPON_SHARE = 0.0128;
const CANVASES: Array<[1536 | 1024, 1024 | 1536]> = [[1536, 1024], [1024, 1536], [1024, 1024]];

/**
 * `grip`: where the weapon is held, in the image's pixels (the slot bone's origin); the centre when unknown.
 * The scale never drops so low that something cut out of the canvas comes back larger than one atlas page.
 */
export function planWeaponCanvas(regionName: string, original: RgbaImage, backgroundColor: string, grip: { x: number; y: number; dirX?: number; dirY?: number } | null = null): SheetPlan {
  const boxW = original.width * WEAPON_EXPANSION, boxH = original.height * WEAPON_EXPANSION;
  const [width, height] = CANVASES.reduce((best, size) => (Math.abs(Math.log((size[0] / size[1]) / (boxW / boxH))) < Math.abs(Math.log((best[0] / best[1]) / (boxW / boxH))) ? size : best));
  const scale = Math.max(Math.max(width, height) / ATLAS_MAX_SIDE, Math.min(width / boxW, height / boxH, SHEET_MAX_SCALE));
  const slotW = Math.max(1, Math.round(original.width * scale)), slotH = Math.max(1, Math.round(original.height * scale));
  const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Number.isFinite(value) ? value : max / 2));
  const gx = clamp(grip?.x ?? original.width / 2, original.width) / original.width, gy = clamp(grip?.y ?? original.height / 2, original.height) / original.height;
  const slot = { regionName, x: Math.round(gx * (width - slotW)), y: Math.round(gy * (height - slotH)), width: slotW, height: slotH };
  const toCanvas = ([x, y]: [number, number]): [number, number] => [slot.x + x * scale, slot.y + y * scale];
  const gripPoint: [number, number] = [gx * original.width, gy * original.height];
  const axis = weaponAxis(original, gripPoint, grip?.dirX !== undefined && grip.dirY !== undefined ? [grip.dirX, grip.dirY] : null);
  return {
    sheetIndex: 0, width, height, scale, backgroundColor, detailLossWarning: false, slots: [slot],
    guide: { grip: toCanvas(gripPoint), from: toCanvas(axis.from), to: toCanvas(axis.to) },
  };
}

/**
 * The line the old weapon runs along through the grip, from its last opaque pixel on one side to the other
 * (image pixels): along `direction` (the bone) when known, else along the opaque pixels' main axis.
 */
function weaponAxis(original: RgbaImage, grip: [number, number], direction: [number, number] | null): { from: [number, number]; to: [number, number] } {
  const points: number[] = [];
  for (let y = 0; y < original.height; y += 1) for (let x = 0; x < original.width; x += 1) if (original.rgba[(y * original.width + x) * 4 + 3] > 128) points.push(x + 0.5, y + 0.5);
  if (!points.length) return { from: grip, to: grip };
  const count = points.length / 2;
  let mx = 0, my = 0;
  for (let i = 0; i < points.length; i += 2) { mx += points[i]; my += points[i + 1]; }
  mx /= count; my /= count;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < points.length; i += 2) { const dx = points[i] - mx, dy = points[i + 1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const angle = direction ? Math.atan2(direction[1], direction[0]) : Math.atan2(2 * sxy, sxx - syy) / 2, ux = Math.cos(angle), uy = Math.sin(angle);
  let low = 0, high = 0;
  for (let i = 0; i < points.length; i += 2) { const t = (points[i] - grip[0]) * ux + (points[i + 1] - grip[1]) * uy; low = Math.min(low, t); high = Math.max(high, t); }
  return { from: [grip[0] + low * ux, grip[1] + low * uy], to: [grip[0] + high * ux, grip[1] + high * uy] };
}

/** The canvas sent with the weapon request: the background and the grip guide (a plan without a guide, from before, shows the template weapon). */
export function renderWeaponCanvas(plan: SheetPlan, original: RgbaImage): RgbaImage {
  if (!plan.guide) return renderSheet(plan, new Map([[plan.slots[0].regionName, original]]));
  const background = parseHexColor(plan.backgroundColor);
  const out = createImage(plan.width, plan.height, [...background, 255]);
  // Darker on a light background, lighter on a dark one, by GUIDE_DISTANCE on the strongest channel.
  const brightest = Math.max(...background);
  const tone = (brightest >= 128 ? background.map((channel) => Math.round(channel * (brightest - GUIDE_DISTANCE) / brightest))
    : background.map((channel) => Math.min(255, channel + GUIDE_DISTANCE))) as [number, number, number];
  const side = Math.min(plan.width, plan.height);
  const halfLine = Math.max(3, Math.round(side * 0.004)), ringOuter = Math.max(10, Math.round(side * 0.025)), ringInner = ringOuter - Math.max(4, Math.round(side * 0.006));
  const { grip: [gx, gy], from: [ax, ay], to: [bx, by] } = plan.guide;
  const dx = bx - ax, dy = by - ay, lengthSq = dx * dx + dy * dy;
  for (let y = 0; y < plan.height; y += 1) for (let x = 0; x < plan.width; x += 1) {
    const px = x + 0.5, py = y + 0.5;
    const t = lengthSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0;
    const onLine = lengthSq > 0 && Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= halfLine;
    const fromGrip = Math.hypot(px - gx, py - gy);
    if (onLine || (fromGrip <= ringOuter && fromGrip >= ringInner)) out.rgba.set(tone, (y * plan.width + x) * 4);
  }
  return out;
}

/** `detail`: how many pixels of the cut-out stand for one of the template's, up to what the model drew; its place stays the same. */
export function extractWeapon(plan: SheetPlan, result: RgbaImage, detail = 1): { image: RgbaImage; placement: WeaponPlacement; touchesEdge: boolean } | null {
  const { plan: sized, result: canvas } = matchResult(plan, result), scaleX = plan.scale * canvas.width / plan.width, scaleY = plan.scale * canvas.height / plan.height;
  const background = borderBackground(canvas), { keyed, opaque } = keyOut(canvas, background);
  const [slot] = sized.slots;
  if (opaque < slot.width * slot.height * MIN_WEAPON_SHARE) return null;
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let index = 0; index < keyed.width * keyed.height; index += 1) {
    if (!keyed.rgba[index * 4 + 3]) continue;
    const x = index % keyed.width, y = (index - x) / keyed.width;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const crop = readRect(keyed, minX, minY, maxX - minX + 1, maxY - minY + 1);
  decontaminateSoftEdges(crop, background);
  removeOutlineSpill(crop, background);
  despillOutline(crop, background);
  bleedEdges(crop, background);
  const width = Math.max(1, Math.round(crop.width / scaleX)), height = Math.max(1, Math.round(crop.height / scaleY));
  const fine = Math.max(1, Math.min(detail, scaleX, scaleY)), image = resizeRgba(crop, Math.round(width * fine), Math.round(height * fine));
  const touchesEdge = minX <= 0 || minY <= 0 || maxX >= keyed.width - 1 || maxY >= keyed.height - 1;
  return { image, placement: { width, height, offsetX: (minX - slot.x) / scaleX, offsetY: (minY - slot.y) / scaleY }, touchesEdge };
}

/**
 * How long a weapon is along the grip line, in the original weapon image's pixels: the span of its opaque
 * pixels projected on `direction`, with the image drawn at `placement` (the template weapon: its own box).
 */
export function weaponLengthAlong(image: RgbaImage, placement: WeaponPlacement, direction: [number, number]): number {
  const norm = Math.hypot(direction[0], direction[1]) || 1, ux = direction[0] / norm, uy = direction[1] / norm;
  const sx = placement.width / image.width, sy = placement.height / image.height;
  let low = Infinity, high = -Infinity;
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (image.rgba[(y * image.width + x) * 4 + 3] <= 128) continue;
    const t = (placement.offsetX + (x + 0.5) * sx) * ux + (placement.offsetY + (y + 0.5) * sy) * uy;
    if (t < low) low = t; if (t > high) high = t;
  }
  // Pixel centres span one pixel less than the pixels themselves.
  return high < low ? 0 : high - low + Math.abs(ux) * sx + Math.abs(uy) * sy;
}

/** How big a weapon is altogether, whichever way it points: its greatest extent in any direction, measured as weaponLengthAlong does. */
export function weaponSpan(image: RgbaImage, placement: WeaponPlacement): number {
  const sx = placement.width / image.width, sy = placement.height / image.height, ends: Array<[number, number]> = [];
  // The outermost pixels of every row hold every corner of the outline.
  for (let y = 0; y < image.height; y += 1) {
    const opaque = (x: number) => image.rgba[(y * image.width + x) * 4 + 3] > 128;
    let left = 0, right = image.width - 1;
    while (left < image.width && !opaque(left)) left += 1;
    if (left === image.width) continue;
    while (!opaque(right)) right -= 1;
    ends.push([left * sx, y * sy], [(right + 1) * sx, (y + 1) * sy], [left * sx, (y + 1) * sy], [(right + 1) * sx, y * sy]);
  }
  let span = 0;
  for (let degrees = 0; degrees < 180; degrees += 3) {
    const ux = Math.cos(degrees * Math.PI / 180), uy = Math.sin(degrees * Math.PI / 180);
    let low = Infinity, high = -Infinity;
    for (const [x, y] of ends) { const t = x * ux + y * uy; if (t < low) low = t; if (t > high) high = t; }
    span = Math.max(span, high - low);
  }
  return span;
}

/** Opaque pixel centres of an image drawn at `placement`, as [along, across] the grip line, measured from the grip. */
function gripCoordinates(image: RgbaImage, placement: WeaponPlacement, grip: { x: number; y: number }, ux: number, uy: number): Array<[number, number]> {
  const sx = placement.width / image.width, sy = placement.height / image.height, points: Array<[number, number]> = [];
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    if (image.rgba[(y * image.width + x) * 4 + 3] <= 128) continue;
    const dx = placement.offsetX + (x + 0.5) * sx - grip.x, dy = placement.offsetY + (y + 0.5) * sy - grip.y;
    points.push([dx * ux + dy * uy, dy * ux - dx * uy]);
  }
  return points;
}

/**
 * Moves the new weapon so it is held like the template's: the grip sits at the same fraction of its length
 * (butt to tip along the grip line) as on the template weapon, and the middle of the weapon where the hand
 * holds it lies on the grip line. A translation only: the size stays. The model draws the right kind of
 * object at the right angle, but not reliably through the grip ring.
 */
export function snapPlacementToGrip(image: RgbaImage, placement: WeaponPlacement, template: RgbaImage, grip: { x: number; y: number }, direction: [number, number]): WeaponPlacement {
  const norm = Math.hypot(direction[0], direction[1]) || 1, ux = direction[0] / norm, uy = direction[1] / norm;
  const held = gripCoordinates(template, { width: template.width, height: template.height, offsetX: 0, offsetY: 0 }, grip, ux, uy);
  const drawn = gripCoordinates(image, placement, grip, ux, uy);
  if (!held.length || !drawn.length) return placement;
  const span = (points: Array<[number, number]>) => points.reduce(([low, high], [along]) => [Math.min(low, along), Math.max(high, along)], [Infinity, -Infinity]);
  const [heldLow, heldHigh] = span(held), [low, high] = span(drawn);
  const fraction = heldHigh > heldLow ? Math.min(1, Math.max(0, -heldLow / (heldHigh - heldLow))) : 0.5;
  const at = low + fraction * (high - low), reach = Math.max(1, 0.1 * (high - low));
  const near = drawn.filter(([along]) => Math.abs(along - at) <= reach).map(([, across]) => across);
  const acrossAll = drawn.map(([, across]) => across).sort((a, b) => a - b);
  const middle = near.length ? (Math.min(...near) + Math.max(...near)) / 2 : acrossAll[acrossAll.length >> 1];
  const shiftAlong = -at, shiftAcross = -middle;
  return { ...placement, offsetX: placement.offsetX + ux * shiftAlong - uy * shiftAcross, offsetY: placement.offsetY + uy * shiftAlong + ux * shiftAcross };
}

/** The same weapon `factor` times as big, held at the same spot: scaled about the grip. */
export function scalePlacementAboutGrip(placement: WeaponPlacement, grip: { x: number; y: number }, factor: number): WeaponPlacement {
  return {
    width: placement.width * factor, height: placement.height * factor,
    offsetX: grip.x + (placement.offsetX - grip.x) * factor, offsetY: grip.y + (placement.offsetY - grip.y) * factor,
  };
}

/** The scale that gives the new weapon the template weapon's length or span; kept within 0.25–4 (a weapon drawn askew measures short). */
export function autoLengthFactor(templateLength: number, newLength: number): number {
  if (!(templateLength > 0) || !(newLength > 0)) return 1;
  return Math.min(4, Math.max(0.25, templateLength / newLength));
}

/**
 * Where the new weapon goes: moved so the hand holds it like the template weapon (snapPlacementToGrip), as big as the
 * template weapon, then `size` % of that and turned `turn` degrees clockwise, both about the grip. The measuring is
 * done once, so the place for another size or turn costs nothing. Only the skeleton changes. `fitted`: the placement is
 * already where the weapon is held at 100 % (an uploaded weapon keeps the place of the one it replaced): nothing is measured.
 */
export function weaponFitter({ original, image, placement, grip, bySpan, fitted = false }: { original: RgbaImage; image: RgbaImage; placement: WeaponPlacement; grip: { x: number; y: number; dirX: number; dirY: number } | null; bySpan: boolean; fitted?: boolean }): (size: number, turn: number) => { placement: WeaponPlacement; turn: WeaponTurn } {
  let held = placement, factor = 1, about = { x: placement.offsetX + placement.width / 2, y: placement.offsetY + placement.height / 2 };
  if (grip) about = { x: grip.x, y: grip.y };
  if (grip && !fitted) {
    const direction: [number, number] = [grip.dirX, grip.dirY], box = { width: original.width, height: original.height, offsetX: 0, offsetY: 0 };
    held = snapPlacementToGrip(image, placement, original, grip, direction);
    factor = bySpan ? autoLengthFactor(weaponSpan(original, box), weaponSpan(image, held)) : autoLengthFactor(weaponLengthAlong(original, box, direction), weaponLengthAlong(image, held, direction));
  }
  return (size, turn) => ({ placement: scalePlacementAboutGrip(held, about, factor * size / 100), turn: { degrees: turn, ...about } });
}

/** A new-shape weapon shrunk (never enlarged) to fit a width×height box, centred, on transparency: how a sheet layout shows it in the old weapon's slot. */
export function fitWeaponInto(image: RgbaImage, width: number, height: number): RgbaImage {
  const scale = Math.min(1, width / image.width, height / image.height);
  const fitted = scale < 1 ? resizeRgba(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale))) : image;
  const box = createImage(width, height);
  const left = Math.floor((width - fitted.width) / 2), top = Math.floor((height - fitted.height) / 2);
  for (let y = 0; y < fitted.height; y += 1) box.rgba.set(fitted.rgba.subarray(y * fitted.width * 4, (y + 1) * fitted.width * 4), ((top + y) * width + left) * 4);
  return box;
}

/** Offline stand-in for the weapon request: recolours the template weapon and stretches it 1.3× along its long side. */
export function fakeRepaintWeapon(plan: SheetPlan, original: RgbaImage): RgbaImage {
  const [slot] = plan.slots;
  const canvas = renderSheet(plan, new Map([[slot.regionName, original]]));
  const background = parseHexColor(plan.backgroundColor);
  const out = createImage(canvas.width, canvas.height, [...background, 255]);
  const cx = slot.x + slot.width / 2, cy = slot.y + slot.height / 2, alongX = slot.width >= slot.height;
  for (let y = 0; y < canvas.height; y += 1) for (let x = 0; x < canvas.width; x += 1) {
    const sx = alongX ? Math.round(cx + (x + 0.5 - cx) / 1.3 - 0.5) : x, sy = alongX ? y : Math.round(cy + (y + 0.5 - cy) / 1.3 - 0.5);
    if (sx < 0 || sy < 0 || sx >= canvas.width || sy >= canvas.height) continue;
    const from = (sy * canvas.width + sx) * 4;
    if (channelDistance(canvas.rgba, from, background) <= KEY_NEAR) continue;
    const [r, g, b] = canvas.rgba.subarray(from, from + 3);
    out.rgba.set([b, r, g, 255], (y * canvas.width + x) * 4);
  }
  return out;
}
