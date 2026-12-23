// When parts take another shape — the new weapon, or clothes widened after the pose image: the template
// skeleton changed to show them, and the atlas pages with their pictures added. Pure module.
import { readSkel, writeSkel } from '../skel/codec.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from './atlasWrite.ts';
import { attachBackAccessory, backAccessoryRegions, type BackAccessoryAttachment } from './backAccessory.ts';
import type { PartPlacement, RgbaImage, WeaponPlacement, WeaponTarget, WeaponTurn, WidenedPart } from './contracts.ts';
import { createImage, premultiply, writeRect } from './image.ts';
import type { PoseBones } from './poseGeometry.ts';
import { hideSkeletonSlots, replaceWeapon } from './weaponSkeleton.ts';
import { widenInPlace } from './widenSkeleton.ts';

export type ShapedWeapon = { target: WeaponTarget; original: { width: number; height: number }; image: RgbaImage; placement: WeaponPlacement; turn?: WeaponTurn | null };
/** `image` is the version shown, with the size of `widened.image`; `original` is the template's own picture. */
export type ShapedPart = { regionName: string; original: RgbaImage; widened: WidenedPart; image: RgbaImage };

/**
 * `pagesPma` are the template's pages with every other picked part already written in (premultiplied); `idle` is the pose the widening was found in.
 * `boxes` say, for every widened part, which box of its template picture's pixels its picture in the atlas shows.
 */
export function buildShapedOutput(input: {
  skelBytes: Uint8Array;
  atlasText: string;
  pagesPma: RgbaImage[];
  weapon?: ShapedWeapon | null;
  widened?: ShapedPart[];
  idle?: PoseBones | null;
  hiddenWeaponSlots?: readonly number[];
  backAccessory?: BackAccessoryAttachment | null;
}): { skeleton: Uint8Array; atlasText: string; pagesPma: Array<{ name: string; image: RgbaImage }>; boxes: Map<string, PartPlacement> } {
  const boxes = new Map<string, PartPlacement>();
  let doc = readSkel(input.skelBytes);
  const replace = (input.widened ?? []).map(({ regionName, original, widened, image }) => {
    const canvas = widenInPlace(doc, regionName, original, widened, input.idle ?? null);
    boxes.set(regionName, canvas);
    const picture = createImage(canvas.width, canvas.height);
    writeRect(picture, image, widened.placement.offsetX - canvas.offsetX, widened.placement.offsetY - canvas.offsetY);
    return { name: regionName, image: premultiply(picture) };
  });
  if (input.weapon) {
    doc = replaceWeapon(doc, input.weapon.target, input.weapon.original, input.weapon.placement, input.weapon.turn);
    replace.push({ name: input.weapon.target.regionName, image: premultiply(input.weapon.image) });
  }
  if (input.hiddenWeaponSlots?.length) {
    doc = hideSkeletonSlots(doc, input.hiddenWeaponSlots);
  }
  if (input.backAccessory) {
    doc = attachBackAccessory(doc, input.backAccessory);
    for (const region of backAccessoryRegions(input.backAccessory)) {
      replace.push({ name: region.name, image: premultiply(region.image) });
    }
  }
  const atlas = repackAtlas({ doc: parseAtlasText(input.atlasText), pagesPma: input.pagesPma, replace });
  return { skeleton: writeSkel(doc), atlasText: writeAtlasText(atlas.doc), pagesPma: atlas.doc.pages.map((page, index) => ({ name: page.name, image: atlas.pagesPma[index] })), boxes };
}
