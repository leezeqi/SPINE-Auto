// Can this template take a new weapon, and the skeleton rewrite that puts one in. Pure module.
// A weapon is replaced only when it is one image (possibly shown by several slots) held rigidly:
// fixed-image attachments keep their rotation and scale and get a new box; a mesh becomes a fixed
// image on its slot's bone, placed where its texture sat in the setup pose, and loses its deform keys.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import { readSkel, refString, writeSkel, type SkelDoc, type SkelMesh, type SkelRegion } from '../skel/codec.ts';
import { dominantBoneShare, meshSetupPointsInBone, setupWorldTransforms } from '../skel/pose.ts';
import { classifyParts, idleAnimationOf } from './classify.ts';
import type { PartPlacement, WeaponPlacement, WeaponTarget, WeaponTargetResult, WeaponTurn, WeaponUse } from './contracts.ts';

/** One weapon-carrying slot in a skeleton, for per-slot visibility toggles. */
export type WeaponSlotInfo = {
  slotIndex: number;
  slotName: string;
  boneName: string;
  regionName: string;
  attachmentName: string;
  label: string;
};

/** A mesh weapon must be mostly driven by its slot's bone… */
export const MIN_GRIP_SHARE = 0.10;
/** …and its texture must sit undistorted in the setup pose (largest fit error, in image pixels). */
export const MAX_FIT_ERROR_PX = 1.5;

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);
/** The atlas region an attachment shows. */
export const attachmentPath = (doc: SkelDoc, key: number, attachment: { name: number; path?: number }) =>
  refString(doc, attachment.path ?? 0) ?? refString(doc, attachment.name) ?? refString(doc, key);
function entryOf(doc: SkelDoc, use: Pick<WeaponUse, 'skin' | 'slot' | 'attachment'>) {
  const entry = doc.skins[use.skin]?.slots.find((group) => group.slot === use.slot)?.entries.find((candidate) => refString(doc, candidate.key) === use.attachment);
  if (!entry) throw new Error('RESKIN_WEAPON_ATTACHMENT_MISSING');
  return entry;
}

/** Least-squares affine map from image pixels (x right, y down) to the slot bone's space: [a, b, c, d, e, f] with x = a·px + b·py + c, y = d·px + e·py + f. */
function fitAffine(pixels: Array<[number, number]>, points: Array<[number, number]>): { affine: number[]; maxError: number } {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], rx = [0, 0, 0], ry = [0, 0, 0];
  pixels.forEach(([px, py], index) => {
    const row = [px, py, 1];
    for (let i = 0; i < 3; i += 1) { for (let j = 0; j < 3; j += 1) m[i][j] += row[i] * row[j]; rx[i] += row[i] * points[index][0]; ry[i] += row[i] * points[index][1]; }
  });
  const det3 = (a: number[][]) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const solve = (rhs: number[]) => { const d = det3(m); return [0, 1, 2].map((column) => det3(m.map((row, i) => row.map((value, j) => (j === column ? rhs[i] : value)))) / d); };
  const [a, b, c] = solve(rx), [d, e, f] = solve(ry);
  const unitsPerPixel = Math.sqrt(Math.abs(a * e - b * d)) || 1;
  let maxError = 0;
  pixels.forEach(([px, py], index) => { maxError = Math.max(maxError, Math.hypot(a * px + b * py + c - points[index][0], d * px + e * py + f - points[index][1]) / unitsPerPixel); });
  return { affine: [a, b, c, d, e, f], maxError };
}

function meshFit(doc: SkelDoc, use: Pick<WeaponUse, 'skin' | 'slot' | 'attachment'>, original: { width: number; height: number }) {
  const mesh = entryOf(doc, use).attachment as SkelMesh;
  const slotBone = doc.slots[use.slot].bone;
  const points = meshSetupPointsInBone(doc, mesh, slotBone, slotBone);
  const pixels = points.map((_, index): [number, number] => [mesh.uvs[index * 2] * original.width, mesh.uvs[index * 2 + 1] * original.height]);
  return { mesh, slotBone, ...fitAffine(pixels, points) };
}

/** The weapon image's pixels → its slot bone's space, as the template places them in the setup pose. */
export function weaponImageAffine(doc: SkelDoc, use: WeaponUse, original: { width: number; height: number }): number[] {
  const attachment = entryOf(doc, use).attachment;
  if (attachment.type === 'mesh') return meshFit(doc, use, original).affine;
  const region = attachment as SkelRegion;
  const kx = region.width / original.width * region.scaleX, ky = region.height / original.height * region.scaleY;
  const r = region.rotation * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  // local = R · (kx·(px − W/2), ky·(H/2 − py)) + (x, y)
  return [cos * kx, sin * ky, region.x - cos * kx * original.width / 2 - sin * ky * original.height / 2,
    sin * kx, -cos * ky, region.y - sin * kx * original.width / 2 + cos * ky * original.height / 2];
}

/**
 * Where and along which line the template holds its weapon: the first use's slot bone origin in the image's
 * pixels (y down), kept on the image, and the direction of the bone's x axis there (weapon bones run along
 * the shaft, unlike the outline: a whisk's hair or a fan's edge). Null when degenerate.
 */
export function weaponGrip(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }): { x: number; y: number; dirX: number; dirY: number } | null {
  const [a, b, c, d, e, f] = weaponImageAffine(doc, target.uses[0], original);
  const det = a * e - b * d;
  const x = (b * f - c * e) / det, y = (c * d - a * f) / det;
  const length = Math.hypot(e, d);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(length > 0)) return null;
  return { x: Math.min(original.width, Math.max(0, x)), y: Math.min(original.height, Math.max(0, y)), dirX: e / det / (length / Math.abs(det)), dirY: -d / det / (length / Math.abs(det)) };
}

/** Every slot that can show a weapon part, in any skin (ascending): hidden when the template is pictured without its weapon. */
export function weaponSlots(template: StaticTemplate, doc: SkelDoc): number[] {
  const regions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
  const slots = new Set<number>();
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
    const path = attachmentPath(doc, entry.key, attachment);
    if (path && regions.has(path)) slots.add(group.slot);
  }
  return [...slots].sort((a, b) => a - b);
}

const RIGHT_SIDE_PATTERN = /(?:^|[_/\d-])(?:you|right)(?=[_a-z0-9-]|$)|(?:^|[_/])y(?:shou|sho|xiaobi|dabi|bi|xiu|wuqi)|(?:^|[_-])r(?:$|[_-])/iu;
const LEFT_SIDE_PATTERN = /(?:^|[_/\d-])(?:zuo|left)(?=[_a-z0-9-]|$)|(?:^|[_/])z(?:shou|sho|xiaobi|dabi|bi|xiu|wuqi)|(?:^|[_-])l(?:$|[_-])/iu;

function inferWeaponSide(doc: SkelDoc, slotIndex: number, attachmentName: string): '右手' | '左手' | null {
  const slot = doc.slots[slotIndex];
  const names: string[] = [];
  if (slot?.name) names.push(slot.name);
  if (attachmentName) names.push(attachmentName);
  for (let at = slot?.bone ?? -1, guard = 0; at > 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    const boneName = doc.bones[at]?.name;
    if (boneName) names.push(boneName);
  }
  for (const name of names) {
    const right = RIGHT_SIDE_PATTERN.test(name), left = LEFT_SIDE_PATTERN.test(name);
    if (right && !left) return '右手';
    if (left && !right) return '左手';
  }
  return null;
}

type SlotWeaponEntry = { key: number; attachmentName: string; regionName: string };

function slotWeaponEntries(doc: SkelDoc, slotIndex: number, weaponRegions: ReadonlySet<string>): SlotWeaponEntry[] {
  const out: SlotWeaponEntry[] = [];
  const seen = new Set<string>();
  for (const skin of doc.skins) {
    const group = skin.slots.find((candidate) => candidate.slot === slotIndex);
    if (!group) continue;
    for (const entry of group.entries) {
      const attachment = entry.attachment;
      if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
      const regionName = attachmentPath(doc, entry.key, attachment);
      const attachmentName = refString(doc, entry.key) ?? refString(doc, attachment.name) ?? regionName ?? '';
      if (!regionName || !weaponRegions.has(regionName)) continue;
      const sig = `${attachmentName}\0${regionName}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({ key: entry.key, attachmentName, regionName });
    }
  }
  return out;
}

/**
 * Lists the active weapon-carrying slots in `doc` (ordered by draw order) with clear Chinese UI labels.
 * Skips animation-only auxiliary swap/drop slots (empty in setup pose and idle) unless no active weapon slot exists.
 */
export function listWeaponSlots(template: StaticTemplate, doc: SkelDoc): WeaponSlotInfo[] {
  const weaponRegions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
  if (!weaponRegions.size) return [];
  const idleName = idleAnimationOf(template);
  const idleAnim = doc.animations.find((animation) => animation.name === idleName);

  const candidates: Array<{ slotIndex: number; active: boolean; chosen: SlotWeaponEntry }> = [];
  for (let slotIndex = 0; slotIndex < doc.slots.length; slotIndex += 1) {
    const entries = slotWeaponEntries(doc, slotIndex, weaponRegions);
    if (!entries.length) continue;
    const slot = doc.slots[slotIndex];
    const setupName = refString(doc, slot.attachment);
    const setupMatch = setupName ? entries.find((entry) => entry.attachmentName === setupName) : undefined;
    const idleAttachmentTimeline = idleAnim?.slots.find((entry) => entry.slot === slotIndex)?.timelines.find((timeline) => timeline.type === 0);

    let idleMatch: SlotWeaponEntry | undefined;
    let activeInIdle = Boolean(setupMatch);
    if (idleAttachmentTimeline && idleAttachmentTimeline.frames.length) {
      activeInIdle = false;
      for (const frame of idleAttachmentTimeline.frames) {
        const frameName = refString(doc, Number(frame.values[1] ?? 0));
        const matched = frameName ? entries.find((entry) => entry.attachmentName === frameName) : undefined;
        if (matched) { idleMatch = matched; activeInIdle = true; break; }
      }
    }

    const active = Boolean(setupMatch) || activeInIdle;
    candidates.push({ slotIndex, active, chosen: setupMatch ?? idleMatch ?? entries[0] });
  }

  const selected = candidates.some((candidate) => candidate.active)
    ? candidates.filter((candidate) => candidate.active)
    : candidates;

  return selected.map(({ slotIndex, chosen }, index) => {
    const slot = doc.slots[slotIndex];
    const slotName = slot.name ?? '';
    const boneName = doc.bones[slot.bone]?.name ?? '';
    let label = '武器';
    if (selected.length > 1) {
      const side = inferWeaponSide(doc, slotIndex, chosen.attachmentName);
      const detail = side && slotName ? `${side}/${slotName}` : side || slotName;
      label = detail ? `武器 ${index + 1}（${detail}）` : `武器 ${index + 1}`;
    }
    return {
      slotIndex,
      slotName,
      boneName,
      regionName: chosen.regionName,
      attachmentName: chosen.attachmentName,
      label,
    };
  });
}

/**
 * Expands a list of hidden active weapon slot indices to also cover auxiliary animation-only weapon slots
 * (e.g. death-drop or hand-swap slots) whenever every active slot for that weapon region is hidden.
 */
export function expandHiddenWeaponSlots(template: StaticTemplate, doc: SkelDoc, slotIndices: readonly number[]): number[] {
  const hidden = new Set(slotIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < doc.slots.length));
  if (!hidden.size) return [];
  const active = listWeaponSlots(template, doc);
  const activeSet = new Set(active.map((info) => info.slotIndex));
  const activeByRegion = new Map<string, number[]>();
  for (const info of active) {
    const list = activeByRegion.get(info.regionName) ?? [];
    list.push(info.slotIndex);
    activeByRegion.set(info.regionName, list);
  }
  const fullyHiddenRegions = new Set<string>();
  for (const [regionName, indices] of activeByRegion) {
    if (indices.every((slotIndex) => hidden.has(slotIndex))) fullyHiddenRegions.add(regionName);
  }
  if (fullyHiddenRegions.size) {
    const weaponRegions = new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName));
    for (const slotIndex of weaponSlots(template, doc)) {
      if (activeSet.has(slotIndex) || hidden.has(slotIndex)) continue;
      const entries = slotWeaponEntries(doc, slotIndex, weaponRegions);
      if (entries.length && entries.every((entry) => fullyHiddenRegions.has(entry.regionName))) hidden.add(slotIndex);
    }
  }
  return [...hidden].sort((a, b) => a - b);
}

/**
 * Returns a cloned `SkelDoc` where every slot in `slotIndices` has its setup attachment cleared (`0` / null)
 * and all `SLOT_ATTACHMENT` (`type === 0`) animation timelines for that slot stripped across every animation,
 * ensuring hidden slots never pop back in during idle/walk/attack/skill/die playback.
 */
export function hideSkeletonSlots(doc: SkelDoc, slotIndices: readonly number[]): SkelDoc {
  const next = structuredClone(doc);
  const hidden = new Set(slotIndices.filter((index) => Number.isInteger(index) && index >= 0 && index < next.slots.length));
  if (!hidden.size) return next;
  for (const slotIndex of hidden) next.slots[slotIndex].attachment = 0;
  for (const animation of next.animations) {
    for (const slotEntry of animation.slots) {
      if (hidden.has(slotEntry.slot)) {
        slotEntry.timelines = slotEntry.timelines.filter((timeline) => timeline.type !== 0);
      }
    }
    animation.slots = animation.slots.filter((slotEntry) => slotEntry.timelines.length > 0);
  }
  return next;
}

export function analyzeWeaponTarget(template: StaticTemplate, skelBytes: Uint8Array): WeaponTargetResult {
  let doc: SkelDoc;
  try { doc = readSkel(skelBytes); } catch { return { ok: false, reason: 'roundtrip-mismatch' }; }
  if (!sameBytes(writeSkel(doc), skelBytes)) return { ok: false, reason: 'roundtrip-mismatch' };
  const weapons = [...new Set(classifyParts(template).filter((part) => part.lane === 'weapon').map((part) => part.regionName))];
  if (!weapons.length) return { ok: false, reason: 'no-weapon' };
  if (weapons.length > 1) return { ok: false, reason: 'multi-part' };
  const regionName = weapons[0];
  const part = template.runtimeSets[0].parts.find((candidate) => candidate.regionName === regionName);
  if (!part) return { ok: false, reason: 'no-weapon' };
  const original = { width: part.region.originalWidth, height: part.region.originalHeight };
  const uses: WeaponUse[] = [];
  let linked = false;
  doc.skins.forEach((skin, skinIndex) => skin.slots.forEach((group) => group.entries.forEach((entry) => {
    const attachment = entry.attachment;
    if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return;
    if (attachmentPath(doc, entry.key, attachment) !== regionName) return;
    if (attachment.type === 'linkedmesh') { linked = true; return; }
    uses.push({ skin: skinIndex, slot: group.slot, attachment: refString(doc, entry.key)!, kind: attachment.type });
  })));
  // A linked mesh borrowing a weapon mesh's geometry would lose it.
  const meshKeys = new Set(uses.filter((use) => use.kind === 'mesh').map((use) => `${use.slot}/${use.attachment}`));
  for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
    if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) linked = true;
  }
  if (linked) return { ok: false, reason: 'linked-mesh' };
  if (!uses.length) return { ok: false, reason: 'no-weapon' };
  for (const use of uses.filter((candidate) => candidate.kind === 'mesh')) {
    const fit = meshFit(doc, use, original);
    if (dominantBoneShare(fit.mesh, fit.slotBone) < MIN_GRIP_SHARE || fit.maxError > MAX_FIT_ERROR_PX) return { ok: false, reason: 'not-rigid-grip' };
  }
  return { ok: true, target: { regionName, uses } };
}

/** Gives a fixed-image attachment the box of a picture of another size and place (in the original picture's pixels). */
export function resizeRegionAttachment(region: SkelRegion, original: { width: number; height: number }, placement: PartPlacement): void {
  const kx = region.width / original.width, ky = region.height / original.height;
  const dx = (placement.offsetX + placement.width / 2 - original.width / 2) * kx * region.scaleX, dy = (original.height / 2 - placement.offsetY - placement.height / 2) * ky * region.scaleY;
  const r = region.rotation * Math.PI / 180;
  region.x += dx * Math.cos(r) - dy * Math.sin(r);
  region.y += dx * Math.sin(r) + dy * Math.cos(r);
  region.width *= placement.width / original.width;
  region.height *= placement.height / original.height;
}

/** The fixed image each use of the weapon becomes, in their order, with a picture of `placement`'s size and place, turned when `turn` says so. */
export function weaponRegions(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }, placement: WeaponPlacement, turn: WeaponTurn | null = null): SkelRegion[] {
  const centerX = placement.offsetX + placement.width / 2, centerY = placement.offsetY + placement.height / 2;
  const affines = target.uses.map((use) => weaponImageAffine(doc, use, original)), mirrors = ([a, b, , d, e]: number[]) => a * e - b * d > 0;
  let degrees = turn?.degrees ?? 0;
  if (degrees) {
    // Clockwise for the one who looks at it, also when the hand is mirrored.
    const bone = setupWorldTransforms(doc)[doc.slots[target.uses[0].slot].bone];
    if (mirrors(affines[0]) !== bone.a * bone.d - bone.b * bone.c < 0) degrees = -degrees;
  }
  return target.uses.map((use, index) => {
    const attachment = entryOf(doc, use).attachment, affine = affines[index], [a, b, c, d, e, f] = affine;
    let region: SkelRegion;
    if (attachment.type === 'region') { region = { ...attachment }; resizeRegionAttachment(region, original, placement); }
    else {
      const mesh = attachment as SkelMesh;
      // Image +x is (a, d) per pixel; image up is −(b, e) per pixel.
      const rotation = Math.atan2(d, a);
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      const scaleX = Math.hypot(a, d);
      const scaleY = -b * -sin + -e * cos; // the up vector expressed along the rotated y axis (negative when mirrored)
      region = {
        type: 'region', name: mesh.name, path: mesh.path, rotation: rotation * 180 / Math.PI,
        x: a * centerX + b * centerY + c, y: d * centerX + e * centerY + f,
        scaleX, scaleY, width: placement.width, height: placement.height, color: mesh.color,
      };
    }
    if (!turn || !degrees) return region;
    // The picture's y points down and the bone's up, so clockwise on the picture is clockwise there too unless the picture is mirrored.
    const angle = mirrors(affine) ? degrees : -degrees, r = angle * Math.PI / 180, px = a * turn.x + b * turn.y + c, py = d * turn.x + e * turn.y + f, dx = region.x - px, dy = region.y - py;
    return { ...region, rotation: region.rotation + angle, x: px + dx * Math.cos(r) - dy * Math.sin(r), y: py + dx * Math.sin(r) + dy * Math.cos(r) };
  });
}

/** A new skeleton document with the weapon image replaced by one of `placement`'s size and place, turned when `turn` says so. */
export function replaceWeapon(doc: SkelDoc, target: WeaponTarget, original: { width: number; height: number }, placement: WeaponPlacement, turn: WeaponTurn | null = null): SkelDoc {
  const next = structuredClone(doc), regions = weaponRegions(doc, target, original, placement, turn);
  for (const [index, use] of target.uses.entries()) {
    const entry = entryOf(next, use), wasMesh = entry.attachment.type !== 'region';
    entry.attachment = regions[index];
    if (wasMesh) for (const animation of next.animations) {
      for (const deform of animation.deform) {
        if (deform.skin !== use.skin) continue;
        for (const slot of deform.slots) if (slot.slot === use.slot) slot.attachments = slot.attachments.filter((attachment) => refString(next, attachment.key) !== use.attachment);
        deform.slots = deform.slots.filter((slot) => slot.attachments.length);
      }
      animation.deform = animation.deform.filter((deform) => deform.slots.length);
    }
  }
  return next;
}
