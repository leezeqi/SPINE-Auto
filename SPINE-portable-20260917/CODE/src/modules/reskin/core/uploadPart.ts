// 上传替换: the user's own picture of one part, put into the box that part has now. Pure module: no DOM, no bare package imports.
import type { RgbaImage } from './contracts.ts';
import { cloneImage, createImage, writeRect } from './image.ts';
import { resizeRgba } from './resample.ts';
import { MAX_ASPECT_ERROR } from './sheet.ts';

/**
 * What the user is told after an upload: 'aspect' = other proportions than the box, put in at its own; 'opaque' = no
 * transparency, cut to the part's outline; 'cut' = what lay outside the part's outline was cut away; 'small' = enlarged a good deal.
 */
export type UploadNote = 'aspect' | 'opaque' | 'cut' | 'small';
export type UploadBox = { width: number; height: number };

/** A picture with no pixel below this alpha has no transparency: a JPG, or a PNG flattened onto a background. */
const OPAQUE_ALPHA = 250;
/** Pixels above this alpha count as drawn. */
const DRAWN_ALPHA = 8;
/** Enlarged by more than this to fill the box, a picture comes out soft. */
const SMALL_SCALE = 1.25;
/** The most anything reads from the detail, in boxes: the 2× output of a head enlarged 1.4× to fit, at 160 % 头部大小. */
const MAX_DETAIL = 4.5;
/** And never longer than this (the long side an upload is read at). */
const MAX_DETAIL_SIDE = 4000;
/** Drawn (alpha ≥ 128) where the outline is empty (< 16) is cut away; that is said when it is more than this share of the outline and at least CUT_PIXELS. */
const CUT_SHARE = 0.005, CUT_PIXELS = 20;

function anyDrawn(image: RgbaImage): boolean {
  for (let index = 3; index < image.rgba.length; index += 4) if (image.rgba[index] > DRAWN_ALPHA) return true;
  return false;
}

function isOpaque(image: RgbaImage): boolean {
  for (let index = 3; index < image.rgba.length; index += 4) if (image.rgba[index] < OPAQUE_ALPHA) return false;
  return true;
}

/**
 * The picture at its own resolution, but no finer than MAX_DETAIL boxes (nor longer than MAX_DETAIL_SIDE); with `contain`,
 * centred on a transparent canvas with the box's proportions.
 */
function detailOf(picture: RgbaImage, box: UploadBox, contain: boolean): RgbaImage {
  const own = Math.max(picture.width / box.width, picture.height / box.height);
  const scale = Math.min(own, MAX_DETAIL, MAX_DETAIL_SIDE / Math.max(box.width, box.height));
  const sized = (width: number, height: number) => [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))] as const;
  if (!contain) return scale < own ? resizeRgba(picture, ...sized(box.width * scale, box.height * scale)) : cloneImage(picture);
  const placed = scale < own ? resizeRgba(picture, ...sized((picture.width * scale) / own, (picture.height * scale) / own)) : picture;
  const canvas = createImage(...sized(box.width * scale, box.height * scale));
  writeRect(canvas, placed, Math.floor((canvas.width - placed.width) / 2), Math.floor((canvas.height - placed.height) / 2));
  return canvas;
}

/** Lowers each pixel's alpha to the shape's, at the image's size; colours stay. */
function keepWithin(image: RgbaImage, shape: RgbaImage): void {
  const at = shape.width === image.width && shape.height === image.height ? shape : resizeRgba(shape, image.width, image.height);
  for (let index = 3; index < image.rgba.length; index += 4) if (at.rgba[index] < image.rgba[index]) image.rgba[index] = at.rgba[index];
}

/** Drawn pixels outside the outline, and the outline's own drawn pixels (both box-sized). */
function outsideOf(image: RgbaImage, outline: RgbaImage): { outside: number; inside: number } {
  let outside = 0, inside = 0;
  for (let index = 3; index < image.rgba.length; index += 4) {
    if (outline.rgba[index] >= 128) inside += 1;
    else if (outline.rgba[index] < 16 && image.rgba[index] >= 128) outside += 1;
  }
  return { outside, inside };
}

/**
 * The user's picture in a part's box. `outline` (box-sized) is the shape ordinary parts and widened clothes keep: alpha
 * becomes min(upload, outline). Null for heads and new-shape weapons, which bring their own outline; an opaque upload then
 * takes `current`'s alpha (current is the box-sized picture shown before). `detail` is the same at the upload's own
 * resolution (bounded) and the box's aspect. `scale` is how many output pixels stand for one of the box (2 with
 * 成品清晰度 2 倍): what is enlarged by more than 1.25× to that is noted as small. Throws RESKIN_UPLOAD_EMPTY / RESKIN_UPLOAD_OUTSIDE.
 */
export function fitUpload(input: { picture: RgbaImage; box: UploadBox; outline: RgbaImage | null; current: RgbaImage; scale?: number }): { image: RgbaImage; detail: RgbaImage; notes: UploadNote[] } {
  const { picture, box, outline, current, scale = 1 } = input;
  for (const shape of [outline, current]) if (shape && (shape.width !== box.width || shape.height !== box.height)) throw new Error('RESKIN_UPLOAD_BOX_MISMATCH');
  if (!anyDrawn(picture)) throw new Error('RESKIN_UPLOAD_EMPTY');
  const notes: UploadNote[] = [];
  const opaque = isOpaque(picture);
  const wanted = box.width / box.height, aspectOff = Math.abs(picture.width / picture.height - wanted) / wanted > MAX_ASPECT_ERROR;
  if (aspectOff) notes.push('aspect');
  const detail = detailOf(picture, box, aspectOff);
  const image = resizeRgba(detail, box.width, box.height);
  const shape = outline ?? (opaque ? current : null);
  if (shape) {
    const { outside, inside } = outsideOf(image, shape);
    keepWithin(image, shape); keepWithin(detail, shape);
    if (opaque) notes.push('opaque');
    else if (outline && outside > Math.max(CUT_PIXELS, CUT_SHARE * inside)) notes.push('cut');
  }
  if (Math.max((box.width * scale) / detail.width, (box.height * scale) / detail.height) > SMALL_SCALE) notes.push('small');
  if (!anyDrawn(image)) throw new Error('RESKIN_UPLOAD_OUTSIDE');
  return { image, detail, notes };
}
