#!/usr/bin/env node
// Route B smoke suite: universal procedural multi-bone ribbon rigging & offline spring-damper physics baking
// across all 17 templates (pelvis/waist bone selection, per-side strand splitting, confetti scrap rejection,
// clean rounded root reconstruction, 3-bone appended chains + 5x2 weighted SkelMesh, multi-slot +N shifting,
// byte-exact roundtrip, and multi-animation @pixi-spine/runtime-3.8 playback with ground clamping).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { codeRoot, loadDistTemplate, makeImage, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';
import { renderIdle, skeletonDataOf, spine, spineBase } from './reskin-pose-render.mjs';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import {
  BACK_ACCESSORY_REGION,
  attachAnimatedRibbons,
  attachBackAccessory,
  backAccessoryRegions,
  backAccessorySlotCount,
  extractBackAccessory,
  pickBackAccessoryBone,
} from '../src/modules/reskin/core/backAccessory.ts';
import { isHead } from '../src/modules/reskin/core/bodyParts.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { channelDistance, createImage, premultiply } from '../src/modules/reskin/core/image.ts';
import { poseMaps, shownRegions, slotsOnHead } from '../src/modules/reskin/core/poseGeometry.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { unpackAtlasRegionsTo1x } from '../src/modules/reskin/spineBundle.ts';

const templates = readDistCatalog().templates;
const skelBytesOf = (template) => new Uint8Array(
  fs.readFileSync(path.join(templateAssetRoot, template.templateId, template.version, ...template.runtimeSets[0].skeletonPath.split('/'))),
);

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
  return { id, template: loaded.template, skel, atlasText, pagePma, all, doc, frame, hiddenSlots };
}

/** Synthesizes a pose image with independent left + right flowing ribbons (plus optional tiny confetti specks). */
function makeDualRibbonPose(posed, { confetti = false, bg = [220, 30, 220, 255] } = {}) {
  const { frame, doc, template, all } = posed;
  const { width, height } = frame.guide;
  const solid = (x, y) => x >= 0 && y >= 0 && x < width && y < height && frame.guide.rgba[(y * width + x) * 4 + 3] >= 128;

  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const charSlots = new Set(poseMaps(doc, frame, all).filter((map) => lanes.get(map.regionName) === 'character').map((map) => map.slot + 1));
  const headSlots = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));

  let cMinX = width, cMinY = height, cMaxX = -1, cMaxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x;
    if (solid(x, y) && charSlots.has(frame.slotAt[at])) {
      if (x < cMinX) cMinX = x; if (x > cMaxX) cMaxX = x;
      if (y < cMinY) cMinY = y; if (y > cMaxY) cMaxY = y;
    }
  }
  const charH = cMaxY - cMinY + 1;
  const leftMask = new Uint8Array(width * height);
  const rightMask = new Uint8Array(width * height);
  const confettiMask = new Uint8Array(width * height);

  const yStart = Math.round(cMinY + charH * 0.42);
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
    const t = (y - yStart) / Math.max(1, yEnd - yStart);
    const wave = Math.round(Math.sin(t * Math.PI * 2.2) * 16);
    const lenL = Math.round(reach * (0.75 + 0.35 * Math.sin(t * Math.PI)));
    const lenR = Math.round(reach * (0.78 + 0.32 * Math.sin(t * Math.PI))) + Math.max(0, wave);

    if (leftEdge > 8 && !solid(leftEdge - 1, y)) {
      for (let k = 1; k <= lenL; k += 1) {
        const lx = leftEdge - k;
        if (lx < 4 || solid(lx, y)) break;
        leftMask[y * width + lx] = 1;
      }
    }
    if (rightEdge + 1 < width - 8 && !solid(rightEdge + 1, y)) {
      for (let k = 1; k <= lenR; k += 1) {
        const rx = rightEdge + k;
        if (rx >= width - 4 || solid(rx, y)) break;
        rightMask[y * width + rx] = 1;
      }
    }
  }

  if (confetti) {
    // Tiny 8x8 (64 px < 120 px) detached confetti dots floating far outside left & right — must be dropped!
    for (const [cx, cy] of [[Math.max(20, cMinX - 110), Math.round(cMinY + charH * 0.32)], [Math.min(width - 20, cMaxX + 110), Math.round(cMinY + charH * 0.32)]]) {
      for (let oy = -4; oy < 4; oy += 1) for (let ox = -4; ox < 4; ox += 1) {
        const x = cx + ox, y = cy + oy;
        if (x >= 0 && y >= 0 && x < width && y < height && !solid(x, y)) confettiMask[y * width + x] = 1;
      }
    }
  }

  const image = makeImage(width, height, (x, y) => {
    const at = y * width + x;
    if (solid(x, y)) {
      const from = at * 4;
      return [frame.guide.rgba[from], frame.guide.rgba[from + 1], frame.guide.rgba[from + 2], 255];
    }
    if (leftMask[at]) return [150, 48, 62, 255];
    if (rightMask[at]) return [102, 54, 148, 255];
    if (confettiMask[at]) return [210, 180, 50, 255];
    return bg;
  });
  return { image, leftMask, rightMask, confettiMask };
}

function verifyMultiAnimationPlayback({ id, doc, skelBytes, frame, extracted, groundToleranceWorld }) {
  const attachedDoc = attachBackAccessory(doc, { ...extracted, frame });
  const attachedBytes = writeSkel(attachedDoc);
  const rt = readSkel(attachedBytes);
  assert.ok(Buffer.from(writeSkel(rt)).equals(Buffer.from(attachedBytes)), `${id}: readSkel(writeSkel(doc)) byte-exact roundtrip`);

  const nStrands = extracted.strands.length;
  assert.equal(rt.bones.length, doc.bones.length + nStrands * 3, `${id}: appended 3 bones per strand`);
  assert.equal(rt.slots.length, doc.slots.length + nStrands, `${id}: prepended ${nStrands} strand slots`);

  // Verify ZERO shift of existing bone indices or names!
  for (let i = 0; i < doc.bones.length; i += 1) {
    assert.equal(rt.bones[i].name, doc.bones[i].name, `${id}: old bone ${i} untouched`);
    assert.equal(rt.bones[i].parent, doc.bones[i].parent, `${id}: old bone ${i} parent untouched`);
  }
  // Verify each strand's 3 sequential child bones are parented off the pelvis bone & weighted 5x2 mesh!
  for (let s = 0; s < nStrands; s += 1) {
    const b0 = doc.bones.length + s * 3;
    assert.equal(rt.bones[b0].parent, extracted.boneIndex, `${id}: strand ${s} bone0 parented to pelvis ${extracted.boneIndex}`);
    assert.equal(rt.bones[b0 + 1].parent, b0, `${id}: strand ${s} bone1 parented to bone0`);
    assert.equal(rt.bones[b0 + 2].parent, b0 + 1, `${id}: strand ${s} bone2 parented to bone1`);

    const group = rt.skins[0].slots.find((g) => g.slot === s);
    assert.ok(group && group.entries.length === 1, `${id}: default skin has slot ${s} mesh`);
    const mesh = group.entries[0].attachment;
    assert.equal(mesh.type, 'mesh', `${id}: strand ${s} is weighted SkelMesh (NOT rigid SkelRegion)`);
    assert.equal(mesh.uvs.length, 20, `${id}: strand ${s} has 10 vertices (5x2 strip)`);
    assert.equal(mesh.triangles.length, 24, `${id}: strand ${s} has 8 triangles`);
    assert.equal(mesh.hullLength, 10, `${id}: strand ${s} hullLength === 10`);
    assert.equal(mesh.vertices.weighted, true, `${id}: strand ${s} vertices are weighted`);
    for (const uv of mesh.uvs) assert.ok(uv >= 0 && uv <= 1, `${id}: strand ${s} UV ${uv} strictly in [0, 1]`);
    if (rt.nonessential) {
      assert.ok(mesh.nonessential && mesh.nonessential.edges.length === 20, `${id}: strand ${s} has valid nonessential edges`);
    } else {
      assert.equal(mesh.nonessential, null, `${id}: strand ${s} nonessential null when doc.nonessential null`);
    }
  }

  // Play EVERY animation in @pixi-spine/runtime-3.8 at 10+ timestamps each and compare vs original skeleton!
  const before = new spine.Skeleton(skeletonDataOf(skelBytes));
  const after = new spine.Skeleton(skeletonDataOf(attachedBytes));
  const [, , , d, , ty] = frame.worldToImage;
  const groundPixiY = (extracted.groundY - ty) / d;
  const ribbonBoneStart = doc.bones.length;

  let dynamicAnims = 0;
  for (const origAnim of before.data.animations) {
    const newAnim = after.data.findAnimation(origAnim.name);
    assert.ok(newAnim, `${id}: animation ${origAnim.name} preserved`);

    const minRot = new Float64Array(nStrands * 3).fill(Infinity);
    const maxRot = new Float64Array(nStrands * 3).fill(-Infinity);
    const prevRot = new Float64Array(nStrands * 3);
    let maxStepJump30fps = 0;
    let maxTipPixiY = -Infinity;

    const sampleSteps = Math.max(10, Math.ceil(origAnim.duration * 30));
    for (let step = 0; step <= sampleSteps; step += 1) {
      const time = (origAnim.duration * step) / sampleSteps;
      before.setToSetupPose();
      origAnim.apply(before, 0, time, false, [], 1, 0, 0);
      before.updateWorldTransform();

      after.setToSetupPose();
      newAnim.apply(after, 0, time, false, [], 1, 0, 0);
      after.updateWorldTransform();

      // 1) Original drawOrder, attachments, and bone world positions remain 100% intact!
      for (let s = 0; s < nStrands; s += 1) {
        assert.equal(after.drawOrder[s].data.index, s, `${id} ${origAnim.name}@${time.toFixed(2)}: ribbon slot ${s} stays at drawOrder[${s}]`);
      }
      assert.deepEqual(
        after.drawOrder.slice(nStrands).map((s) => s.data.index - nStrands),
        before.drawOrder.map((s) => s.data.index),
        `${id} ${origAnim.name}@${time.toFixed(2)}: original drawOrder 100% preserved`,
      );
      for (let s = 0; s < before.slots.length; s += 1) {
        assert.equal(
          after.slots[s + nStrands].getAttachment()?.name ?? null,
          before.slots[s].getAttachment()?.name ?? null,
          `${id} ${origAnim.name}@${time.toFixed(2)}: slot ${s} attachment preserved`,
        );
      }
      for (let b = 0; b < before.bones.length; b += 1) {
        const bm = before.bones[b].matrix, am = after.bones[b].matrix;
        assert.ok(Math.abs(bm.tx - am.tx) < 1e-3 && Math.abs(bm.ty - am.ty) < 1e-3, `${id} ${origAnim.name}: old bone ${b} unchanged`);
      }

      // 2) Check all ribbon mesh vertices: ZERO NaN/Infinity!
      for (let s = 0; s < nStrands; s += 1) {
        const slot = after.slots[s];
        const att = slot.getAttachment();
        assert.ok(att instanceof spine.MeshAttachment);
        const verts = new Float32Array(att.worldVerticesLength);
        att.computeWorldVertices(slot, 0, att.worldVerticesLength, verts, 0, 2);
        for (let i = 0; i < verts.length; i += 2) {
          assert.ok(Number.isFinite(verts[i]) && Number.isFinite(verts[i + 1]), `${id} ${origAnim.name}@${time.toFixed(2)}: finite mesh vertex`);
        }
      }

      // 3) Track ribbon bone angular swing, temporal smoothness (no single-frame snaps!), and bone tip elevation.
      for (let k = 0; k < nStrands * 3; k += 1) {
        const bone = after.bones[ribbonBoneStart + k];
        const delta = bone.rotation - bone.data.rotation;
        if (delta < minRot[k]) minRot[k] = delta;
        if (delta > maxRot[k]) maxRot[k] = delta;
        if (step > 0) {
          let jump = Math.abs(delta - prevRot[k]);
          if (jump > 180) jump = 360 - jump;
          if (jump > maxStepJump30fps) maxStepJump30fps = jump;
        }
        prevRot[k] = delta;
        const tipY = bone.matrix.b * bone.data.length + bone.matrix.ty;
        if (tipY > maxTipPixiY) maxTipPixiY = tipY;
      }
    }

    // Temporal smoothness: no violent single-frame 30fps snaps or ±180° folds!
    assert.ok(
      maxStepJump30fps <= 14.0,
      `${id} ${origAnim.name}: 30fps maxStepJump ${maxStepJump30fps.toFixed(1)} deg > 14 deg`,
    );
    for (let k = 0; k < nStrands * 3; k += 1) {
      assert.ok(
        Math.abs(minRot[k]) <= 85 && Math.abs(maxRot[k]) <= 85,
        `${id} ${origAnim.name}: bone ${k} rotation [${minRot[k].toFixed(1)}..${maxRot[k].toFixed(1)}] stays within ±85 deg (no 180 deg fold)`,
      );
    }

    let maxSwing = 0;
    for (let k = 0; k < nStrands * 3; k += 1) maxSwing = Math.max(maxSwing, maxRot[k] - minRot[k]);
    if (origAnim.duration > 0.1 && maxSwing >= 2.0) dynamicAnims += 1;

    // Ground clamp assertion on bone tips: non-die animations stay at/above feet groundPixiY, and die drapes smoothly!
    const isDie = /^die/iu.test(origAnim.name);
    const limit = isDie ? groundToleranceWorld.die : groundToleranceWorld.normal;
    const below = maxTipPixiY - groundPixiY;
    assert.ok(
      below <= limit,
      `${id} ${origAnim.name}: bone tip ground clamp exceeded (${below.toFixed(1)} > ${limit}, maxTipPixiY=${maxTipPixiY.toFixed(1)}, ground=${groundPixiY.toFixed(1)})`,
    );

    if (/^(?:run|attack)/iu.test(origAnim.name) && origAnim.duration > 0.2) {
      assert.ok(maxSwing >= 3.0, `${id} ${origAnim.name}: expected active ribbon swing >= 3 deg, got ${maxSwing.toFixed(2)} deg`);
    }
  }
  assert.ok(dynamicAnims >= 3, `${id}: dynamic ribbon motion across ${dynamicAnims} animations`);
  return { attachedDoc, attachedBytes };
}

await runTests({
  pickBackAccessoryBoneSelectsPelvisHubAcrossAll17Templates() {
    const expectedExact = new Map([
      ['205张让', 'bone2'],
      ['216火攻兵1', 'bone'],
      ['217双刀兵', 'yaodai'],
      ['222短刀兵', 'bone'],
      ['500魔神张飞', 'bone'],
      ['501魔神诸葛亮', 'z_yaodai'],
      ['505魔神马超', 'bone'],
      ['506魔神张角', 'z_yaodai'],
      ['6013孙尚香', 'yaodai'],
      ['6014蔡文姬', 'bone'],
      ['6018董卓', 'bone'],
      ['6019甄姬', 'bone'],
      ['6020貂蝉', 'bone'],
      ['6025关羽', 'bone'],
      ['6028吕布', 'bone'],
      ['主角1', 'bone2'],
      ['主角2', 'bone2'],
    ]);
    assert.equal(templates.length, 17, 'all 17 shipped templates verified');
    for (const template of templates) {
      const doc = readSkel(skelBytesOf(template));
      const bWith = pickBackAccessoryBone(doc, undefined, template);
      const bFall = pickBackAccessoryBone(doc);
      assert.equal(bWith, bFall, `${template.templateId}: template & fallback pick identical pelvis bone`);
      const chosenName = doc.bones[bWith]?.name ?? '';
      const want = expectedExact.get(template.templateId);
      assert.equal(chosenName, want, `${template.templateId}: picks pelvis bone ${want} (got ${bWith}:${chosenName})`);
      // Never a mount, pet, chest-only child, limb, head, or weapon bone!
      const chain = [];
      for (let at = bWith; at >= 0; at = doc.bones[at].parent) chain.push(doc.bones[at].name ?? '');
      assert.ok(!chain.some((n) => /^(?:ma|mount|horse|lu)\d*$/iu.test(n)), `${template.templateId}: no mount ancestor`);
      assert.ok(!/(?:xiashen|shangshen|shenti|shou|jiao|wuqi|tou|head)/iu.test(chosenName), `${template.templateId}: never chest/limb/head/weapon (${chosenName})`);
    }
  },

  multiStrandSplitRootReconstructionAndPhysicsOn217() {
    const posed = loadTemplateAll('217双刀兵');

    // 1) Self-contained dual-ribbon + confetti test on 217双刀兵 (always executes!).
    const synth = makeDualRibbonPose(posed, { confetti: true });
    const ext = extractBackAccessory({
      template: posed.template,
      doc: posed.doc,
      frame: posed.frame,
      pose: synth.image,
      originals: posed.all,
    });
    assert.ok(ext, '217 synthetic dual-ribbon extracted');
    assert.equal(ext.boneIndex, 1, '217 selects pelvis bone 1:yaodai');
    assert.equal(ext.strands.length, 2, '217 splits cleanly into left & right strands (NEVER 1 plank)');
    assert.deepEqual(ext.strands.map((s) => s.side), ['left', 'right']);
    assert.equal(ext.strands[0].regionName, `${BACK_ACCESSORY_REGION}_L`);
    assert.equal(ext.strands[1].regionName, `${BACK_ACCESSORY_REGION}_R`);

    // Verify tiny 64px confetti scraps were dropped!
    let confettiKept = 0;
    for (let i = 0; i < synth.confettiMask.length; i += 1) {
      if (synth.confettiMask[i] && ext.outsideMask.bits[i]) confettiKept += 1;
    }
    assert.equal(confettiKept, 0, 'tiny detached confetti scraps dropped');

    // Verify root reconstruction extends cleanly inward behind the non-head body silhouette (opaque pixels overlap body!).
    for (const s of ext.strands) {
      let inwardOpaque = 0;
      const { minX, minY, maxX, maxY } = s.guideBounds;
      const gw = posed.frame.guide.width;
      for (let y = minY; y <= maxY; y += 1) for (let x = minX; x <= maxX; x += 1) {
        const at = y * gw + x;
        const isSolid = posed.frame.guide.rgba[at * 4 + 3] >= 128;
        const alpha = s.image.rgba[((y - minY) * s.image.width + (x - minX)) * 4 + 3];
        if (isSolid && alpha >= 200) inwardOpaque += 1;
      }
      assert.ok(inwardOpaque >= 120, `217 ${s.id} strand reconstructs intact opaque waist root (${inwardOpaque} px inside body)`);
      // Verify zero magenta background spill on opaque pixels.
      for (let i = 0; i < s.image.rgba.length; i += 4) {
        if (s.image.rgba[i + 3] >= 200) {
          assert.ok(channelDistance(s.image.rgba, i, [220, 30, 220]) >= 48, `217 ${s.id}: opaque pixel free of bg spill`);
        }
      }
    }

    // Verify multi-animation @pixi-spine/runtime-3.8 playback across all 7 animations (including attack flip & die)!
    const { attachedBytes } = verifyMultiAnimationPlayback({
      id: '217双刀兵(synth)',
      doc: posed.doc,
      skelBytes: posed.skel,
      frame: posed.frame,
      extracted: ext,
      groundToleranceWorld: { normal: 4.0, die: 28.0 },
    });

    // Verify atlas repack + 1x unpack + idle render coverage!
    const regions = backAccessoryRegions(ext);
    assert.equal(regions.length, 2);
    const repacked = repackAtlas({
      doc: parseAtlasText(posed.atlasText),
      pagesPma: [posed.pagePma],
      replace: regions.map((r) => ({ name: r.name, image: premultiply(r.image) })),
    });
    const atlasText = writeAtlasText(repacked.doc);
    const atlas = new spineBase.TextureAtlas();
    atlas.addSpineAtlas(atlasText, (_p, done) => done({ width: 1, height: 1, valid: true, on() {}, once() {}, scaleMode: 0, mipmap: 0, alphaMode: 0, setStyle() {} }), null);
    assert.ok(atlas.regions.some((r) => r.name === `${BACK_ACCESSORY_REGION}_L`));
    assert.ok(atlas.regions.some((r) => r.name === `${BACK_ACCESSORY_REGION}_R`));
    const unpacked = unpackAtlasRegionsTo1x(atlasText, repacked.doc.pages.map((p, i) => ({ name: p.name, image: repacked.pagesPma[i] })), 1);
    assert.ok(unpacked.some((r) => r.regionName === `${BACK_ACCESSORY_REGION}_L`));
    assert.ok(unpacked.some((r) => r.regionName === `${BACK_ACCESSORY_REGION}_R`));

    const allWithRibbons = new Map(posed.all);
    for (const r of regions) allWithRibbons.set(r.name, r.image);
    const rendered = renderIdle(attachedBytes, allWithRibbons, {
      hiddenSlots: posed.hiddenSlots.map((si) => si + backAccessorySlotCount(ext)),
      view: posed.frame.worldToImage,
    });
    let covered = 0, total = 0;
    for (let i = 0; i < synth.leftMask.length; i += 1) {
      if (!synth.leftMask[i] && !synth.rightMask[i]) continue;
      total += 1;
      if (rendered.guide.rgba[i * 4 + 3] >= 128) covered += 1;
    }
    assert.ok(covered / total >= 0.92, `217 idle render covers ${(covered / total * 100).toFixed(1)}% of dual ribbons`);

    // 2) If real 217 pose fixture is present on disk, run full multi-animation verification on it too!
    const realPosePath = path.join(codeRoot, '..', 'outputs', 'jobs', 'local-workflow-generation', 'references', '6b3d709576e7d00339d59816490205f206b1d8a27154293d04c2e12fade4510a.png');
    if (fs.existsSync(realPosePath)) {
      const dec = decodeStrictRgbaPng(new Uint8Array(fs.readFileSync(realPosePath)), { alphaMode: 'straight' });
      const realExt = extractBackAccessory({
        template: posed.template,
        doc: posed.doc,
        frame: posed.frame,
        pose: { width: dec.width, height: dec.height, rgba: new Uint8Array(dec.rgba) },
        originals: posed.all,
      });
      assert.ok(realExt && realExt.strands.length === 2, 'real 217 pose splits into left + right strands');
      assert.ok(realExt.strands[0].image.width < 420 && realExt.strands[1].image.width < 420, 'neither strand is an 800px rigid plank');
      verifyMultiAnimationPlayback({
        id: '217双刀兵(real-pose)',
        doc: posed.doc,
        skelBytes: posed.skel,
        frame: posed.frame,
        extracted: realExt,
        groundToleranceWorld: { normal: 4.0, die: 28.0 },
      });
    }
  },

  noClothChainTemplatesRouteBRibbonRigAcrossAllAnimations() {
    for (const id of ['500魔神张飞', '6019甄姬']) {
      const posed = loadTemplateAll(id);
      const synth = makeDualRibbonPose(posed, { confetti: true });
      const ext = extractBackAccessory({
        template: posed.template,
        doc: posed.doc,
        frame: posed.frame,
        pose: synth.image,
        originals: posed.all,
      });
      assert.ok(ext, `${id}: extracts synthetic dual ribbons`);
      assert.equal(posed.doc.bones[ext.boneIndex]?.name, 'bone', `${id}: selects pelvis bone 2:bone`);
      assert.equal(ext.strands.length, 2, `${id}: splits left & right into 2 independent strands`);
      assert.deepEqual(ext.strands.map((s) => s.side), ['left', 'right']);
      assert.ok(ext.strands[0].guideBounds.maxX < ext.strands[1].guideBounds.minX, `${id}: left and right strands are cleanly separated horizontally`);

      // Note: 500魔神张飞 is ~2.5x larger in Spine world units (~360 units vs 170 on 217), so scale tolerance by world scale.
      const [, , , d] = posed.frame.worldToImage;
      const worldHeight = 900 / Math.abs(d);
      verifyMultiAnimationPlayback({
        id,
        doc: posed.doc,
        skelBytes: posed.skel,
        frame: posed.frame,
        extracted: ext,
        // Note: on `500魔神张飞`, the entire pelvis bone itself drops deep below y=0 during `die` (heroic leap-fall off-screen);
        // non-die tips stay strictly above ground, while `die` stays smoothly bounded within ±85° without snapping!
        groundToleranceWorld: { normal: worldHeight * 0.03, die: worldHeight * 0.55 },
      });
    }
  },

  multiSlotShiftOnPathClippingDeformDrawOrderAndMissingDefaultSkin() {
    const syntheticDoc = {
      hash: 'multi', version: '3.8.75', x: 0, y: 0, width: 100, height: 100,
      nonessential: { fps: 30, imagesPath: './images/', audioPath: null },
      strings: ['skinA', 'clip0', 'path0', 'reg0'],
      bones: [{ name: 'root', parent: -1, rotation: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, length: 0, transformMode: 0, skinRequired: false, color: -1 }],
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
          entries: [{ key: 2, attachment: { type: 'clipping', name: 2, endSlot: 1, vertexCount: 3, vertices: { weighted: false, xy: [0, 0, 10, 0, 0, 10] }, color: -1 } }],
        }],
      }],
      events: [],
      animations: [{
        name: 'idle', slots: [{ slot: 1, timelines: [{ type: 0, frames: [{ values: [0, 0], curve: null }] }] }],
        bones: [], ik: [], transform: [], paths: [],
        deform: [{ skin: 0, slots: [{ slot: 0, attachments: [{ key: 2, frames: [{ time: 0, start: 0, values: [], curve: null }] }] }] }],
        drawOrder: [{ time: 0, offsets: [[1, -1]] }],
        events: [],
      }],
    };
    const fakeFrame = { bones: [{ a: 1, b: 0, c: 0, d: -1, worldX: 0, worldY: 0 }], worldToImage: [1, 0, 0, 1, 50, 50] };
    const strandL = {
      id: 'left', regionName: `${BACK_ACCESSORY_REGION}_L`, image: createImage(20, 20, [200, 30, 30, 255]),
      guideBounds: { minX: 10, minY: 40, maxX: 29, maxY: 59 }, anchorGuide: [30, 50], tipGuide: [10, 50], pixelCount: 400, side: 'left',
    };
    const strandR = {
      id: 'right', regionName: `${BACK_ACCESSORY_REGION}_R`, image: createImage(20, 20, [30, 30, 200, 255]),
      guideBounds: { minX: 70, minY: 40, maxX: 89, maxY: 59 }, anchorGuide: [70, 50], tipGuide: [90, 50], pixelCount: 400, side: 'right',
    };
    const shifted = attachAnimatedRibbons(syntheticDoc, {
      image: strandL.image,
      regionName: BACK_ACCESSORY_REGION,
      guideBounds: { minX: 10, minY: 40, maxX: 89, maxY: 59 },
      frame: fakeFrame,
      strands: [strandL, strandR],
      groundY: 65,
    });
    assert.equal(shifted.bones.length, 7, '1 root + 6 appended ribbon bones');
    assert.equal(shifted.slots.length, 4, '2 new strand slots + 2 original slots');
    assert.equal(shifted.paths[0].target, 3, 'path constraint target shifted +2');
    assert.equal(shifted.skins.length, 2, 'default skin prepended');
    assert.equal(shifted.skins[0].slots.length, 2, 'default skin holds both strand meshes at slots 0 and 1');
    assert.equal(shifted.skins[1].slots[0].slot, 2, 'named skin slot shifted +2');
    assert.equal(shifted.skins[1].slots[0].entries[0].attachment.endSlot, 3, 'clipping endSlot shifted +2');
    assert.equal(shifted.animations[0].slots[0].slot, 3, 'animation slot timeline shifted +2');
    assert.equal(shifted.animations[0].deform[0].skin, 1, 'deform skin index shifted +1');
    assert.equal(shifted.animations[0].deform[0].slots[0].slot, 2, 'deform slot shifted +2');
    assert.deepEqual(shifted.animations[0].drawOrder[0].offsets, [[3, -1]], 'drawOrder slot shifted +2');
    const bytes = writeSkel(shifted);
    assert.ok(Buffer.from(writeSkel(readSkel(bytes))).equals(Buffer.from(bytes)), 'nonessential multi-strand edge case roundtrips byte-exact');
  },
});
