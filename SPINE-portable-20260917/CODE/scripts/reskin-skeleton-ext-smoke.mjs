#!/usr/bin/env node
// Tier 3 (P2): per-slot weapon visibility (listWeaponSlots, expandHiddenWeaponSlots, hideSkeletonSlots)
// and template-external back-accessory extraction + Spine skeleton attachment (extractBackAccessory,
// pickBackAccessoryBone, attachBackAccessory, buildShapedOutput).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { codeRoot, listDistTemplateIds, loadDistTemplate, makeImage, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { renderIdle, skeletonDataOf, spine, spineBase } from './reskin-pose-render.mjs';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { readSkel, refString, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { BACK_ACCESSORY_REGION, attachBackAccessory, backAccessoryRegions, backAccessorySlotCount, extractBackAccessory, pickBackAccessoryBone } from '../src/modules/reskin/core/backAccessory.ts';
import { isHead } from '../src/modules/reskin/core/bodyParts.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { channelDistance, createImage, premultiply, readRect, unpremultiply } from '../src/modules/reskin/core/image.ts';
import { poseMaps, shownRegions, slotsOnHead } from '../src/modules/reskin/core/poseGeometry.ts';
import { buildShapedOutput } from '../src/modules/reskin/core/shapedOutput.ts';
import { attachmentPath, expandHiddenWeaponSlots, hideSkeletonSlots, listWeaponSlots, weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { unpackAtlasRegionsTo1x } from '../src/modules/reskin/spineBundle.ts';

const templates = readDistCatalog().templates;
const byId = (id) => templates.find((template) => template.templateId === id);
const skelBytesOf = (template) => new Uint8Array(fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'))));
const atlasTextOf = (template) => fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].atlasPath.split('/')), 'utf8');

function pixiSkeleton(bytes) {
  const skeleton = new spine.Skeleton(skeletonDataOf(bytes));
  skeleton.setToSetupPose();
  skeleton.updateWorldTransform();
  return skeleton;
}

function pixiAtlasNames(text) {
  const atlas = new spineBase.TextureAtlas();
  atlas.addSpineAtlas(text, (pageName, done) => done({ width: 1, height: 1, valid: true, on() {}, once() {}, scaleMode: 0, mipmap: 0, alphaMode: 0, setStyle() {} }), null);
  return { pages: atlas.pages.map((page) => page.name), regions: atlas.regions.map((region) => region.name) };
}

function loadTemplateAll(id) {
  const loaded = loadDistTemplate(id);
  const skel = loaded.readBytes(loaded.runtime.skeletonPath);
  const atlasText = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));
  const pagePma = loaded.loadPagePma();
  const orig = loaded.loadOriginals();
  const all = new Map(loaded.runtime.parts.map((part) => [part.regionName, orig.get(part.regionName) ?? extractOriginalPart(pagePma, part.region)]));
  const doc = readSkel(skel);
  const hiddenSlots = weaponSlots(loaded.template, doc);
  const frame = renderIdle(skel, all, { hiddenSlots });
  return { id, template: loaded.template, skel, atlasText, pagePma, all, doc, frame };
}

/** Synthesizes a pose image from a captured idle frame, optionally adding far-outside ribbons and/or hair tufts. */
function makeSyntheticPose(posed, { ribbons = false, hairTuft = false, bg = [220, 30, 220, 255], ribbonColor = [140, 50, 175, 255] } = {}) {
  const { frame, doc, template, all } = posed;
  const { width, height } = frame.guide;
  const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && frame.guide.rgba[(y * width + x) * 4 + 3] >= 128;

  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const charSlots = new Set(poseMaps(doc, frame, all).filter((map) => lanes.get(map.regionName) === 'character').map((map) => map.slot + 1));

  let cMinX = width, cMinY = height, cMaxX = -1, cMaxY = -1;
  const headSlots = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  let hMinX = width, hMinY = height, hMaxX = -1, hMaxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x;
    if (!solid(x, y)) continue;
    if (charSlots.has(frame.slotAt[at])) {
      if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
      if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
    }
    if (headSlots.has(frame.slotAt[at] - 1)) {
      if (x < hMinX) hMinX = x; if (x > hMaxX) hMaxX = x;
      if (y < hMinY) hMinY = y; if (y > hMaxY) hMaxY = y;
    }
  }
  const charH = cMaxY - cMinY + 1;
  const ribbonMask = new Uint8Array(width * height);
  const hairMask = new Uint8Array(width * height);

  if (ribbons) {
    // Flowing ribbons/cape extending ~26% of character height into open air from non-head character body edges.
    const yStart = Math.round(cMinY + charH * 0.34);
    const yEnd = Math.round(cMinY + charH * 0.80);
    const reach = Math.round(charH * 0.28);
    for (let y = yStart; y <= yEnd; y += 1) {
      let leftEdge = -1, rightEdge = -1;
      for (let x = 0; x < width; x += 1) {
        const s = frame.slotAt[y * width + x];
        if (solid(x, y) && charSlots.has(s) && !headSlots.has(s - 1)) {
          if (leftEdge < 0) leftEdge = x;
          rightEdge = x;
        }
      }
      if (leftEdge < 0) continue;
      const wave = Math.round(Math.sin((y - yStart) * 0.06) * 14);
      const thickness = y - yStart < (yEnd - yStart) * 0.55 ? reach : Math.round(reach * 0.78);
      // Extend leftward only when the left body edge is open air (not occluded by a mount or head).
      if (leftEdge > 4 && !solid(leftEdge - 1, y)) {
        for (let k = 1; k <= thickness; k += 1) {
          const lx = leftEdge - k;
          if (lx < 4 || solid(lx, y)) break;
          ribbonMask[y * width + lx] = 1;
        }
      }
      // Extend rightward only when the right body edge is open air.
      if (rightEdge + 1 < width - 4 && !solid(rightEdge + 1, y)) {
        for (let rx = rightEdge + 1; rx <= Math.min(width - 5, rightEdge + thickness + Math.max(0, wave)); rx += 1) {
          if (solid(rx, y)) break;
          ribbonMask[y * width + rx] = 1;
        }
      }
    }
  }

  if (hairTuft && hMaxX >= 0) {
    const reach = Math.round(charH * 0.16);
    const y0 = Math.max(8, hMinY + Math.round((hMaxY - hMinY) * 0.1));
    const y1 = Math.min(height - 8, hMinY + Math.round((hMaxY - hMinY) * 0.55));
    for (let y = y0; y <= y1; y += 1) {
      let rightEdge = -1;
      for (let x = hMinX; x <= hMaxX; x += 1) if (headSlots.has(frame.slotAt[y * width + x] - 1)) rightEdge = x;
      if (rightEdge < 0) continue;
      for (let k = 1; k <= reach; k += 1) {
        const x = rightEdge + k;
        if (x < width - 4 && !solid(x, y)) hairMask[y * width + x] = 1;
      }
    }
  }

  const image = makeImage(width, height, (x, y) => {
    const at = y * width + x;
    if (solid(x, y)) {
      const from = at * 4;
      return [frame.guide.rgba[from], frame.guide.rgba[from + 1], frame.guide.rgba[from + 2], 255];
    }
    if (ribbonMask[at]) return ribbonColor;
    if (hairMask[at]) return [30, 32, 42, 255];
    return bg;
  });
  return { image, ribbonMask, hairMask };
}

/** Projects a Pixi MeshAttachment's world vertices into guide image pixels using `worldToImage`. */
function meshGuideBounds(slot, attachment, worldToImage) {
  const pts = new Float32Array(attachment.worldVerticesLength);
  attachment.computeWorldVertices(slot, 0, attachment.worldVerticesLength, pts, 0, 2);
  const [a, b, c, d, tx, ty] = worldToImage;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    const gx = a * pts[i] + c * pts[i + 1] + tx;
    const gy = b * pts[i] + d * pts[i + 1] + ty;
    if (gx < minX) minX = gx;
    if (gx > maxX) maxX = gx;
    if (gy < minY) minY = gy;
    if (gy > maxY) maxY = gy;
  }
  return { minX, minY, maxX, maxY };
}

await runTests({
  listWeaponSlotsDetectsDualAndSingleTemplates() {
    const t217 = byId('217双刀兵');
    const doc217 = readSkel(skelBytesOf(t217));
    const slots217 = listWeaponSlots(t217, doc217);
    assert.deepEqual(slots217.map((s) => s.slotName), ['wuqi', 'wuqi2'], '217双刀兵 detects exactly dual active weapon slots');
    assert.equal(slots217[0].label, '武器 1（右手/wuqi）');
    assert.equal(slots217[1].label, '武器 2（左手/wuqi2）');
    assert.equal(slots217[0].regionName, 'wuqi');
    assert.equal(slots217[1].regionName, 'wuqi');
    assert.ok(slots217[0].boneName && slots217[1].boneName);

    // Expanding all active weapon slots on 217双刀兵 includes die-only auxiliary slots wuqi3 & wuqi4.
    const expandedAll = expandHiddenWeaponSlots(t217, doc217, slots217.map((s) => s.slotIndex));
    assert.deepEqual(expandedAll, weaponSlots(t217, doc217), 'hiding both weapons expands to all 4 weapon slots');
    // Hiding only 1 weapon keeps the other hand & auxiliary slots untouched.
    const expandedOne = expandHiddenWeaponSlots(t217, doc217, [slots217[0].slotIndex]);
    assert.deepEqual(expandedOne, [slots217[0].slotIndex], 'single-wield keeps only the chosen slot');

    // Single-weapon templates across the catalog get crisp '武器' label.
    for (const id of ['205张让', '222短刀兵', '6028吕布', '主角1']) {
      const template = byId(id);
      const doc = readSkel(skelBytesOf(template));
      const list = listWeaponSlots(template, doc);
      assert.equal(list.length, 1, `${id}: single active weapon slot`);
      assert.equal(list[0].label, '武器', `${id}: single weapon label`);
    }

    // Multi-part weapon templates also list active slots with unique labels.
    for (const id of ['216火攻兵1', '500魔神张飞', '6013孙尚香']) {
      const template = byId(id);
      const doc = readSkel(skelBytesOf(template));
      const list = listWeaponSlots(template, doc);
      assert.ok(list.length >= 2, `${id}: multiple active weapon slots`);
      assert.equal(new Set(list.map((s) => s.label)).size, list.length, `${id}: unique labels`);
    }
  },

  hideSkeletonSlotsSingleWieldAndWeaponless() {
    for (const id of ['217双刀兵', '205张让', '6028吕布', '主角1']) {
      const template = byId(id);
      const origBytes = skelBytesOf(template);
      const origDoc = readSkel(origBytes);
      const activeSlots = listWeaponSlots(template, origDoc);
      const allSlots = weaponSlots(template, origDoc);

      // 1) Weaponless: hide all weapon slots.
      const hiddenAllDoc = hideSkeletonSlots(origDoc, allSlots);
      const hiddenAllBytes = writeSkel(hiddenAllDoc);
      const roundtripAll = readSkel(hiddenAllBytes);
      assert.ok(Buffer.from(writeSkel(roundtripAll)).equals(Buffer.from(hiddenAllBytes)), `${id}: weaponless binary roundtrip`);

      for (const si of allSlots) {
        assert.equal(roundtripAll.slots[si].attachment, 0, `${id}: setup attachment cleared on slot ${si}`);
        for (const anim of roundtripAll.animations) {
          for (const st of anim.slots) {
            if (st.slot === si) {
              assert.ok(st.timelines.every((tl) => tl.type !== 0), `${id} ${anim.name}: zero attachment timelines on hidden slot ${si}`);
            }
          }
        }
      }

      // Play EVERY animation in pixi-spine 3.8 and verify hidden slots NEVER pop back in!
      const skelAll = pixiSkeleton(hiddenAllBytes);
      for (const anim of skelAll.data.animations) {
        for (let step = 0; step <= 6; step += 1) {
          const time = (anim.duration * step) / 6;
          skelAll.setToSetupPose();
          anim.apply(skelAll, 0, time, false, [], 1, 0, 0);
          skelAll.updateWorldTransform();
          for (const si of allSlots) {
            assert.equal(skelAll.slots[si].getAttachment(), null, `${id} ${anim.name}@${time.toFixed(2)}: slot ${si} stays hidden`);
          }
        }
      }

      // 2) Dual-wield single-hide test on 217双刀兵: hide slot wuqi, keep wuqi2 visible!
      if (id === '217双刀兵') {
        const hideIdx = activeSlots[0].slotIndex;
        const keepIdx = activeSlots[1].slotIndex;
        const singleDoc = hideSkeletonSlots(origDoc, [hideIdx]);
        const singleBytes = writeSkel(singleDoc);
        assert.ok(readSkel(singleBytes), '217 single-wield reads back');

        const skelSingle = pixiSkeleton(singleBytes);
        let keptSeen = 0;
        for (const anim of skelSingle.data.animations) {
          for (let step = 0; step <= 6; step += 1) {
            const time = (anim.duration * step) / 6;
            skelSingle.setToSetupPose();
            anim.apply(skelSingle, 0, time, false, [], 1, 0, 0);
            skelSingle.updateWorldTransform();
            assert.equal(skelSingle.slots[hideIdx].getAttachment(), null, `217 single-wield ${anim.name}@${time.toFixed(2)}: wuqi hidden`);
            if (skelSingle.slots[keepIdx].getAttachment()) keptSeen += 1;
          }
        }
        assert.ok(keptSeen > 0, '217 single-wield: wuqi2 remains visible during playback');

        // Also test buildShapedOutput with ONLY hiddenWeaponSlots (empty widened, null weapon).
        const loaded = loadDistTemplate(id);
        const shapedOnlyHide = buildShapedOutput({
          skelBytes: origBytes,
          atlasText: atlasTextOf(template),
          pagesPma: [loaded.loadPagePma()],
          hiddenWeaponSlots: [hideIdx],
        });
        const skelFromShaped = pixiSkeleton(shapedOnlyHide.skeleton);
        assert.equal(skelFromShaped.slots[hideIdx].getAttachment(), null, 'buildShapedOutput hides weapon even without widened/weapon');
        assert.ok(skelFromShaped.slots[keepIdx].getAttachment() !== null, 'buildShapedOutput keeps other weapon');
      }
    }
  },

  backupSkelDirectLoadWorks() {
    const backupSkel = path.join(codeRoot, '..', 'assets', 'backup', '217双刀兵', 'export', 'enemy_0217.skel.bytes');
    if (!fs.existsSync(backupSkel)) return;
    const bytes = new Uint8Array(fs.readFileSync(backupSkel));
    const doc = readSkel(bytes);
    const list = listWeaponSlots(byId('217双刀兵'), doc);
    assert.deepEqual(list.map((s) => s.slotName), ['wuqi', 'wuqi2'], 'backup 217 skel detects wuqi + wuqi2');
    const hidden = hideSkeletonSlots(doc, list.map((s) => s.slotIndex));
    const rt = readSkel(writeSkel(hidden));
    assert.equal(rt.slots[list[0].slotIndex].attachment, 0);
    assert.equal(rt.slots[list[1].slotIndex].attachment, 0);
  },

  pickBackAccessoryBoneNeverPicksMountOrLimb() {
    for (const template of templates) {
      const doc = readSkel(skelBytesOf(template));
      const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
      // Check BOTH with `template` (authoritative lane filtering) AND template-less fallback!
      for (const [mode, boneIdx] of [['with-template', pickBackAccessoryBone(doc, undefined, template)], ['fallback', pickBackAccessoryBone(doc)]]) {
        assert.ok(boneIdx >= 0 && boneIdx < doc.bones.length, `${template.templateId} (${mode}): valid bone index`);
        const chain = [];
        for (let at = boneIdx; at >= 0; at = doc.bones[at].parent) chain.push(doc.bones[at].name ?? '');
        assert.ok(!chain.some((name) => /^(?:ma|mount|horse|lu)\d*$/iu.test(name)), `${template.templateId} (${mode}): did not pick mount bone (${chain.join('<-')})`);
        const chosenName = doc.bones[boneIdx].name ?? '';
        assert.ok(!/(?:shou|jiao|wuqi|tou|head)/iu.test(chosenName), `${template.templateId} (${mode}): did not pick limb/head/weapon bone (${chosenName})`);

        // Verify the picked bone carries NO mount-only or companion-pet-only slots!
        const boneSlots = doc.slots.map((slot, index) => ({ slot, index })).filter((entry) => entry.slot.bone === boneIdx);
        const slotLanes = new Set();
        for (const { slot, index } of boneSlots) {
          assert.ok(!/^(?:ctm_|niao\/|pet_)|_m\d*$/iu.test(slot.name ?? ''), `${template.templateId} (${mode}): picked bone does not carry mount/pet slot ${slot.name}`);
          for (const skin of doc.skins) {
            const grp = skin.slots.find((g) => g.slot === index);
            for (const entry of grp?.entries ?? []) {
              const region = attachmentPath(doc, entry.key, entry.attachment);
              if (region && lanes.has(region)) slotLanes.add(lanes.get(region));
            }
          }
        }
        if (slotLanes.size > 0) {
          assert.ok(slotLanes.has('character'), `${template.templateId} (${mode}): picked bone carries character-lane slots (got ${[...slotLanes].join(',')})`);
        }
        // Verify pelvis/waist hub selection on key templates (never upper chest xiashen/shenti!).
        if (template.templateId === '217双刀兵') {
          assert.equal(chosenName, 'yaodai', `217双刀兵 (${mode}): selects pelvis bone yaodai (not xiashen)`);
        }
      }
    }
  },

  attachBackAccessoryPreservesAllSlotsAnimationsAndDrawOrder() {
    // Test across diverse templates including drawOrder-heavy, deform-heavy, and mounted skeletons.
    for (const id of ['217双刀兵', '205张让', '6028吕布', '6020貂蝉', '主角1']) {
      const posed = loadTemplateAll(id);
      const fakeImg = createImage(120, 80, [160, 40, 190, 255]);
      const guideBounds = { minX: 120, minY: 500, maxX: 359, maxY: 659 };
      const attachedDoc = attachBackAccessory(posed.doc, {
        image: fakeImg,
        regionName: BACK_ACCESSORY_REGION,
        guideBounds,
        frame: posed.frame,
      });
      const attachedBytes = writeSkel(attachedDoc);
      const roundtrip = readSkel(attachedBytes);
      assert.ok(Buffer.from(writeSkel(roundtrip)).equals(Buffer.from(attachedBytes)), `${id}: attached skel roundtrip byte-exact`);
      assert.equal(roundtrip.slots.length, posed.doc.slots.length + 1, `${id}: slot count +1`);
      assert.equal(roundtrip.slots[0].name, BACK_ACCESSORY_REGION, `${id}: new slot at index 0`);
      assert.equal(refString(roundtrip, roundtrip.slots[0].attachment), BACK_ACCESSORY_REGION, `${id}: slot 0 default attachment`);
      for (let i = 0; i < posed.doc.slots.length; i += 1) {
        assert.equal(roundtrip.slots[i + 1].name, posed.doc.slots[i].name, `${id}: old slot ${i} shifted to ${i + 1}`);
      }

      // Compare pixi-spine playback of EVERY animation before vs after attachment!
      const before = pixiSkeleton(posed.skel);
      const after = pixiSkeleton(attachedBytes);
      for (const anim of before.data.animations) {
        const afterAnim = after.data.findAnimation(anim.name);
        assert.ok(afterAnim, `${id}: animation ${anim.name} present`);
        for (let step = 0; step <= 3; step += 1) {
          const time = (anim.duration * step) / 3;
          before.setToSetupPose();
          anim.apply(before, 0, time, false, [], 1, 0, 0);
          before.updateWorldTransform();
          after.setToSetupPose();
          afterAnim.apply(after, 0, time, false, [], 1, 0, 0);
          after.updateWorldTransform();

          // Back accessory MUST stay at drawOrder[0] (very backmost!), and every other slot preserves exact order!
          assert.equal(after.drawOrder[0].data.index, 0, `${id} ${anim.name}@${time.toFixed(2)}: back accessory stays at drawOrder[0]`);
          assert.deepEqual(
            after.drawOrder.slice(1).map((s) => s.data.index - 1),
            before.drawOrder.map((s) => s.data.index),
            `${id} ${anim.name}@${time.toFixed(2)}: drawOrder of all original slots preserved`,
          );
          for (let s = 0; s < before.slots.length; s += 1) {
            assert.equal(
              after.slots[s + 1].getAttachment()?.name ?? null,
              before.slots[s].getAttachment()?.name ?? null,
              `${id} ${anim.name}@${time.toFixed(2)}: slot ${s} attachment preserved`,
            );
          }
        }
      }

      // Verify weighted quad-strip MeshAttachment + 3 appended bones + pixel-exact idle frame 0 bounds!
      assert.equal(roundtrip.bones.length, posed.doc.bones.length + 3, `${id}: appended 3 ribbon bones without shifting old bones`);
      after.setToSetupPose();
      after.data.findAnimation(posed.frame.animation).apply(after, 0, 0, false, [], 1, 0, 0);
      after.updateWorldTransform();
      const att0 = after.slots[0].getAttachment();
      assert.ok(att0 instanceof spine.MeshAttachment, `${id}: slot 0 uses weighted MeshAttachment`);
      assert.equal(att0.worldVerticesLength, 20, `${id}: 5x2 quad strip has 10 vertices`);
      assert.equal(att0.triangles.length, 24, `${id}: 5x2 quad strip has 8 triangles`);
      assert.equal(att0.hullLength, 20, `${id}: hullLength covers all 10 perimeter vertices`);
      const box = meshGuideBounds(after.slots[0], att0, posed.frame.worldToImage);
      for (const [label, actual, target] of [
        ['minX', box.minX, guideBounds.minX],
        ['minY', box.minY, guideBounds.minY],
        ['maxX', box.maxX, guideBounds.maxX + 1],
        ['maxY', box.maxY, guideBounds.maxY + 1],
      ]) {
        const err = Math.abs(actual - target);
        assert.ok(err < 0.05, `${id}: idle frame 0 ${label} alignment error ${err.toFixed(4)} px (${actual.toFixed(2)} vs ${target})`);
      }
    }

    // Synthetic edge case: verify path constraint target, clipping endSlot, and missing default skin all shift cleanly!
    const syntheticDoc = {
      hash: 'test', version: '3.8.75', x: 0, y: 0, width: 100, height: 100, nonessential: null,
      strings: ['skinA', 'clip0', 'path0', 'reg0'],
      bones: [{ name: 'root', parent: -1, rotation: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, length: 0, transformMode: 0, skinRequired: false, color: null }],
      slots: [
        { name: 's0', bone: 0, color: -1, darkColor: -1, attachment: 0, blendMode: 0 },
        { name: 's1', bone: 0, color: -1, darkColor: -1, attachment: 0, blendMode: 0 },
      ],
      ik: [], transform: [],
      paths: [{ name: 'p', order: 0, skinRequired: false, bones: [0], target: 1, positionMode: 0, spacingMode: 0, rotateMode: 0, offsetRotation: 0, position: 0, spacing: 0, rotateMix: 1, translateMix: 1 }],
      skins: [{
        isDefault: false, name: 1, bones: [], ik: [], transform: [], path: [],
        slots: [{
          slot: 0,
          entries: [{ key: 2, attachment: { type: 'clipping', name: 2, endSlot: 1, vertexCount: 3, vertices: { weighted: false, xy: [0, 0, 10, 0, 0, 10] }, color: null } }],
        }],
      }],
      events: [],
      animations: [{
        name: 'a', slots: [], bones: [], ik: [], transform: [], paths: [],
        deform: [{ skin: 0, slots: [{ slot: 0, attachments: [{ key: 2, frames: [{ time: 0, start: 0, values: [], curve: null }] }] }] }],
        drawOrder: [{ time: 0, offsets: [[1, -1]] }],
        events: [],
      }],
    };
    const fakeFrame = { bones: [{ a: 1, b: 0, c: 0, d: -1, worldX: 0, worldY: 0 }], worldToImage: [1, 0, 0, 1, 50, 50] };
    const shifted = attachBackAccessory(syntheticDoc, {
      image: createImage(20, 20, [255, 0, 0, 255]),
      regionName: BACK_ACCESSORY_REGION,
      guideBounds: { minX: 40, minY: 40, maxX: 59, maxY: 59 },
      frame: fakeFrame,
    });
    assert.equal(shifted.paths[0].target, 2, 'path constraint target shifted +1');
    assert.equal(shifted.skins.length, 2, 'default skin prepended');
    assert.equal(shifted.skins[0].isDefault, true);
    assert.equal(shifted.skins[1].slots[0].slot, 1, 'named skin slot shifted +1');
    assert.equal(shifted.skins[1].slots[0].entries[0].attachment.endSlot, 2, 'clipping endSlot shifted +1');
    assert.equal(shifted.animations[0].deform[0].skin, 1, 'deform skin index shifted +1 when default skin prepended');
    assert.equal(shifted.animations[0].deform[0].slots[0].slot, 1, 'deform slot shifted +1');
    assert.deepEqual(shifted.animations[0].drawOrder[0].offsets, [[2, -1]], 'drawOrder slot shifted +1, offset delta unchanged');
    assert.ok(readSkel(writeSkel(shifted)), 'synthetic edge-case skeleton roundtrips');
  },

  extractBackAccessorySyntheticCasesAndBuildShapedOutput() {
    for (const id of ['217双刀兵', '205张让', '505魔神马超', '6028吕布']) {
      const posed = loadTemplateAll(id);

      // 1) Plain matching pose (no ribbons) -> returns null.
      const plainPose = makeSyntheticPose(posed, { ribbons: false, hairTuft: false });
      assert.equal(
        extractBackAccessory({ template: posed.template, doc: posed.doc, frame: posed.frame, pose: plainPose.image, originals: posed.all }),
        null,
        `${id}: plain pose returns null`,
      );

      // 2) Only huge head hair tuft (no body ribbons) -> head exclusion returns null!
      const hairOnlyPose = makeSyntheticPose(posed, { ribbons: false, hairTuft: true });
      assert.equal(
        extractBackAccessory({ template: posed.template, doc: posed.doc, frame: posed.frame, pose: hairOnlyPose.image, originals: posed.all }),
        null,
        `${id}: head-only hair tuft is excluded and returns null`,
      );

      // 3) Synthetic pose with long ribbons + hair tuft -> keeps ribbons, excludes hair!
      const ribbonPose = makeSyntheticPose(posed, { ribbons: true, hairTuft: true });
      const extracted = extractBackAccessory({ template: posed.template, doc: posed.doc, frame: posed.frame, pose: ribbonPose.image, originals: posed.all });
      assert.ok(extracted, `${id}: extracts synthetic ribbons`);
      assert.equal(extracted.regionName, BACK_ACCESSORY_REGION);
      assert.ok(extracted.shareOfCharacter >= 0.012, `${id}: share ${(extracted.shareOfCharacter * 100).toFixed(2)}% >= 1.2%`);
      assert.ok(extracted.pixelCount > 500, `${id}: pixelCount ${extracted.pixelCount}`);
      assert.equal(extracted.boneIndex, pickBackAccessoryBone(posed.doc, posed.frame, posed.template), `${id}: boneIndex matches template torso bone`);
      assert.equal(extracted.outsideMask.width, posed.frame.guide.width, `${id}: outsideMask width matches guide`);
      assert.equal(extracted.outsideMask.height, posed.frame.guide.height, `${id}: outsideMask height matches guide`);
      let outsideMaskCount = 0, solidOverlap = 0;
      for (let i = 0; i < extracted.outsideMask.bits.length; i += 1) {
        if (!extracted.outsideMask.bits[i]) continue;
        outsideMaskCount += 1;
        if (posed.frame.guide.rgba[i * 4 + 3] >= 128) solidOverlap += 1;
      }
      assert.equal(outsideMaskCount, extracted.pixelCount, `${id}: outsideMask pixel count matches pixelCount`);
      assert.equal(solidOverlap, 0, `${id}: outsideMask excludes inward body tuck (zero overlap with template solid)`);

      // Verify zero magenta background spill on opaque pixels.
      const bg = [220, 30, 220];
      for (let i = 0; i < extracted.image.rgba.length; i += 4) {
        if (extracted.image.rgba[i + 3] >= 200) {
          assert.ok(channelDistance(extracted.image.rgba, i, bg) >= 48, `${id}: opaque pixel free of bg color`);
        }
      }

      // On mounted templates, verify the extracted back accessory never tucks behind mount-only pixels!
      if (id === '505魔神马超') {
        const lanes = new Map(classifyParts(posed.template).map((part) => [part.regionName, part.lane]));
        const charSlots = new Set(poseMaps(posed.doc, posed.frame, posed.all).filter((map) => lanes.get(map.regionName) === 'character').map((map) => map.slot + 1));
        const { minX, minY, maxX, maxY } = extracted.guideBounds;
        let mountOverlap = 0;
        for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
          const at = y * posed.frame.guide.width + x;
          const isMount = posed.frame.guide.rgba[at * 4 + 3] >= 128 && !charSlots.has(posed.frame.slotAt[at]);
          if (isMount && extracted.image.rgba[((y - minY) * extracted.image.width + (x - minX)) * 4 + 3] > 0) mountOverlap += 1;
        }
        assert.equal(mountOverlap, 0, '505魔神马超: back accessory never tucks behind mount pixels');
      }

      // Build full shaped output combining hiddenWeaponSlots + legacy single-strand backAccessory!
      const wSlots = listWeaponSlots(posed.template, posed.doc);
      const legacySingleBack = {
        image: extracted.image,
        regionName: extracted.regionName,
        guideBounds: extracted.guideBounds,
        boneIndex: extracted.boneIndex,
        groundY: extracted.groundY,
        frame: posed.frame,
      };
      const output = buildShapedOutput({
        skelBytes: posed.skel,
        atlasText: posed.atlasText,
        pagesPma: [posed.pagePma],
        hiddenWeaponSlots: [wSlots[0].slotIndex],
        backAccessory: legacySingleBack,
      });

      // Verify skeleton roundtrips and loads cleanly in pixi-spine 3.8.
      const outDoc = readSkel(output.skeleton);
      assert.ok(Buffer.from(writeSkel(outDoc)).equals(Buffer.from(output.skeleton)), `${id}: buildShapedOutput skeleton roundtrip`);
      const skel = pixiSkeleton(output.skeleton);
      assert.equal(skel.slots[0].data.name, BACK_ACCESSORY_REGION, `${id}: slot 0 is back accessory`);
      // Original hidden weapon slot shifted by +1!
      assert.equal(skel.slots[wSlots[0].slotIndex + 1].getAttachment(), null, `${id}: hidden weapon stays hidden after backAccessory +1 shift`);

      // Verify atlas contains the new region and pixi-spine reads it cleanly.
      const atlasNames = pixiAtlasNames(output.atlasText);
      assert.ok(atlasNames.regions.includes(BACK_ACCESSORY_REGION), `${id}: pixi-spine atlas contains back accessory region`);
      const parsedAtlas = parseAtlasText(output.atlasText);
      let foundEntry = null, foundPage = -1;
      parsedAtlas.pages.forEach((p, idx) => {
        const hit = p.regions.find((r) => r.name === BACK_ACCESSORY_REGION);
        if (hit) { foundEntry = hit; foundPage = idx; }
      });
      assert.ok(foundEntry && foundPage >= 0, `${id}: region packed in atlas`);
      const unpacked = unpremultiply(readRect(output.pagesPma[foundPage].image, foundEntry.x, foundEntry.y, foundEntry.packedWidth, foundEntry.packedHeight));
      assert.equal(unpacked.width, extracted.image.width);
      assert.equal(unpacked.height, extracted.image.height);

      // Verify Spine bundle 1x unpacking includes the new region cleanly!
      const bundleRegions = unpackAtlasRegionsTo1x(output.atlasText, output.pagesPma, 1);
      assert.ok(bundleRegions.some((r) => r.regionName === BACK_ACCESSORY_REGION), `${id}: unpackAtlasRegionsTo1x extracts back accessory`);

      // Also verify multi-strand animated ribbon rig + backAccessoryRegions + atlas repacking + idle render!
      assert.ok(extracted.strands.length >= 1, `${id}: extracted structured strands`);
      assert.ok(Number.isFinite(extracted.groundY) && extracted.groundY > 0, `${id}: valid groundY`);
      const multiDoc = attachBackAccessory(hideSkeletonSlots(posed.doc, [wSlots[0].slotIndex]), { ...extracted, frame: posed.frame, template: posed.template });
      const multiBytes = writeSkel(multiDoc);
      const multiRt = readSkel(multiBytes);
      assert.ok(Buffer.from(writeSkel(multiRt)).equals(Buffer.from(multiBytes)), `${id}: multi-strand roundtrip byte-exact`);
      const slotShift = backAccessorySlotCount(extracted);
      assert.equal(multiRt.slots.length, posed.doc.slots.length + slotShift, `${id}: slot count shifted by +${slotShift}`);
      assert.equal(multiRt.bones.length, posed.doc.bones.length + slotShift * 3, `${id}: 3 bones appended per strand`);
      const multiAtlas = repackAtlas({
        doc: parseAtlasText(posed.atlasText),
        pagesPma: [posed.pagePma],
        replace: backAccessoryRegions(extracted).map((entry) => ({ name: entry.name, image: premultiply(entry.image) })),
      });
      const multiAtlasText = writeAtlasText(multiAtlas.doc);
      const multiBundle = unpackAtlasRegionsTo1x(multiAtlasText, multiAtlas.doc.pages.map((p, i) => ({ name: p.name, image: multiAtlas.pagesPma[i] })), 1);
      for (const strand of extracted.strands) {
        assert.ok(multiBundle.some((r) => r.regionName === strand.regionName), `${id}: atlas unpacks strand ${strand.regionName}`);
      }

      // Render idle frame with the attached multi-strand ribbons and verify ribbon pixels render behind the body!
      const allWithBack = new Map(posed.all);
      for (const entry of backAccessoryRegions(extracted)) allWithBack.set(entry.name, entry.image);
      const rendered = renderIdle(multiBytes, allWithBack, {
        hiddenSlots: weaponSlots(posed.template, posed.doc).map((si) => si + slotShift),
        view: posed.frame.worldToImage,
      });
      let coveredRibbon = 0, totalRibbon = 0;
      for (let i = 0; i < ribbonPose.ribbonMask.length; i += 1) {
        if (!ribbonPose.ribbonMask[i]) continue;
        totalRibbon += 1;
        if (rendered.guide.rgba[i * 4 + 3] >= 128) coveredRibbon += 1;
      }
      assert.ok(coveredRibbon / totalRibbon >= 0.9, `${id}: rendered idle covers ${(coveredRibbon / totalRibbon * 100).toFixed(1)}% of synthetic ribbons`);
    }
  },

  extractBackAccessoryPreservesDarkRibbonsOnTransparentBackground() {
    const posed = loadTemplateAll('217双刀兵');
    const darkColor = [10, 12, 18, 255];
    const darkPose = makeSyntheticPose(posed, {
      ribbons: true,
      hairTuft: false,
      bg: [0, 0, 0, 0],
      ribbonColor: darkColor,
    });
    const extracted = extractBackAccessory({
      template: posed.template,
      doc: posed.doc,
      frame: posed.frame,
      pose: darkPose.image,
      originals: posed.all,
    });
    assert.ok(extracted, 'transparent-bg pose with pitch-black ribbons is extracted without erosion');
    let kept = 0, total = 0, exactColor = 0;
    const { minX, minY, maxX, maxY } = extracted.guideBounds;
    const { width } = posed.frame.guide;
    for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
      if (!darkPose.ribbonMask[y * width + x]) continue;
      total += 1;
      const at = ((y - minY) * extracted.image.width + (x - minX)) * 4;
      if (extracted.image.rgba[at + 3] >= 240) {
        kept += 1;
        if (Math.abs(extracted.image.rgba[at] - darkColor[0]) <= 3 && Math.abs(extracted.image.rgba[at + 1] - darkColor[1]) <= 3 && Math.abs(extracted.image.rgba[at + 2] - darkColor[2]) <= 3) {
          exactColor += 1;
        }
      }
    }
    assert.ok(total > 1000 && kept / total >= 0.95, `dark ribbon opaque survival ${(kept / Math.max(1, total) * 100).toFixed(1)}% >= 95%`);
    assert.ok(exactColor / Math.max(1, kept) >= 0.95, `dark ribbon color intact ${(exactColor / Math.max(1, kept) * 100).toFixed(1)}% >= 95%`);
  },

  extractBackAccessoryRealPoseOn217() {
    const realPosePath = path.join(codeRoot, '..', 'outputs', 'jobs', 'local-workflow-generation', 'references', '6b3d709576e7d00339d59816490205f206b1d8a27154293d04c2e12fade4510a.png');
    if (!fs.existsSync(realPosePath)) {
      console.log('  (skipping real pose fixture: file not found)');
      return;
    }
    const posed = loadTemplateAll('217双刀兵');
    const decoded = decodeStrictRgbaPng(new Uint8Array(fs.readFileSync(realPosePath)), { alphaMode: 'straight' });
    const realPose = { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) };

    const extracted = extractBackAccessory({
      template: posed.template,
      doc: posed.doc,
      frame: posed.frame,
      pose: realPose,
      originals: posed.all,
    });
    assert.ok(extracted, 'real 217 pose extracts red-seal banner & long ribbons');
    console.log(`  real 217 backAccessory: ${extracted.strands.length} strands, composite=${extracted.image.width}x${extracted.image.height}, bounds=${JSON.stringify(extracted.guideBounds)}, pixels=${extracted.pixelCount}, share=${(extracted.shareOfCharacter * 100).toFixed(2)}%`);
    assert.ok(extracted.shareOfCharacter >= 0.10, `expected >10% share for banner+ribbons, got ${(extracted.shareOfCharacter * 100).toFixed(2)}%`);
    assert.equal(extracted.strands.length, 2, 'real 217 splits cleanly into left & right strands');
    assert.equal(posed.doc.bones[extracted.boneIndex]?.name, 'yaodai', 'real 217 attaches to pelvis bone yaodai');
    // Head/topknot hair MUST be excluded (head sits in y=51..450; banner & ribbons sit below y=550).
    assert.ok(extracted.guideBounds.minY >= 500, `head hair excluded: minY=${extracted.guideBounds.minY}`);
    // Covers both far-left red-seal banner (x ~ 81) and far-right purple ribbons (x ~ 875).
    assert.ok(extracted.guideBounds.minX <= 110, `left red-seal banner captured: minX=${extracted.guideBounds.minX}`);
    assert.ok(extracted.guideBounds.maxX >= 840, `right purple ribbons captured: maxX=${extracted.guideBounds.maxX}`);

    // Attach multi-strand animated rig + hidden weapons and verify end-to-end runtime & atlas!
    const allWeaponSlots = weaponSlots(posed.template, posed.doc);
    const attachedDoc = attachBackAccessory(hideSkeletonSlots(posed.doc, allWeaponSlots), { ...extracted, frame: posed.frame, template: posed.template });
    const attachedBytes = writeSkel(attachedDoc);
    const rt = readSkel(attachedBytes);
    assert.ok(Buffer.from(writeSkel(rt)).equals(Buffer.from(attachedBytes)), 'real 217 multi-strand skeleton roundtrips');
    const shift = backAccessorySlotCount(extracted);
    const skel = pixiSkeleton(attachedBytes);
    for (let i = 0; i < extracted.strands.length; i += 1) {
      assert.equal(skel.slots[i].data.name, extracted.strands[i].regionName);
    }
    const repacked = repackAtlas({
      doc: parseAtlasText(posed.atlasText),
      pagesPma: [posed.pagePma],
      replace: backAccessoryRegions(extracted).map((entry) => ({ name: entry.name, image: premultiply(entry.image) })),
    });
    const atlasNames = pixiAtlasNames(writeAtlasText(repacked.doc));
    for (const s of extracted.strands) assert.ok(atlasNames.regions.includes(s.regionName));
    // Verify all weapon slots stay hidden across all animations!
    for (const anim of skel.data.animations) {
      skel.setToSetupPose();
      anim.apply(skel, 0, anim.duration * 0.5, false, [], 1, 0, 0);
      for (const si of allWeaponSlots) {
        assert.equal(skel.slots[si + shift].getAttachment(), null, `real 217 ${anim.name}: shifted weapon slot ${si + shift} stays hidden`);
      }
    }
  },
});
