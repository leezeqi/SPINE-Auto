#!/usr/bin/env node
// Route A smoke tests:
// 1. Universal skeleton-topology cloth chain detection across all 17 shipped templates (zero template-ID hacks).
// 2. Chain-projected mesh weighting + deform-frame remapping in widenSkeleton.ts with @pixi-spine/runtime-3.8
//    playback across all 7 animations of 217双刀兵 when jia1 & jia2 widen 2×.
// 3. Complete-ribbon free-mode routing (extractFreePartsFromPose + clothChains), side-aware cloth slot labels,
//    soft silhouette clamping of AI-completed roots, and anti-fragmentation prompt budgets.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { isFreeShapeCandidate, isHead, isJointAnchor } from '../src/modules/reskin/core/bodyParts.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { clothChainRegions, detectClothChains, hasSideClothChains } from '../src/modules/reskin/core/clothChains.ts';
import { adaptiveFreePlacement, FREE_CLOTH_MAX_ROOM, freePlacement, freeSheetSlotNote } from '../src/modules/reskin/core/freePart.ts';
import { extractFreePartsFromPose } from '../src/modules/reskin/core/growth.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { prepareReskin } from '../src/modules/reskin/core/pipeline.ts';
import { buildPoseReferenceContext, clampPartToPoseSilhouette } from '../src/modules/reskin/core/poseConsistency.ts';
import { buildSlotLabels } from '../src/modules/reskin/core/slotLabels.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { partUses, widenInPlace } from '../src/modules/reskin/core/widenSkeleton.ts';
import { readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { compileWorkflowPrompt, WORKFLOW_REFERENCE_RULE_VERSION } from '../src/modules/workflow-generation/prompts.ts';
import { renderIdle, skeletonDataOf, spine } from './reskin-pose-render.mjs';
import { codeRoot, listDistTemplateIds, loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';

function loadTemplateWithIdle(id) {
  const loaded = loadDistTemplate(id);
  const skel = loaded.readBytes(loaded.runtime.skeletonPath);
  const doc = readSkel(skel);
  const orig = loaded.loadOriginals();
  let page = null;
  const all = new Map(loaded.runtime.parts.map((p) => [
    p.regionName,
    orig.get(p.regionName) ?? extractOriginalPart(page ??= loaded.loadPagePma(), p.region),
  ]));
  const frame = renderIdle(skel, all, { hiddenSlots: weaponSlots(loaded.template, doc) });
  return { id, loaded, template: loaded.template, skel, doc, orig, all, frame };
}

/** Expands a part image by `expand` px outward on left, right, and bottom with solid cloth pixels. */
function growCloth2x(original, expandLeft, expandRight, expandBottom, expandTop = 12) {
  const width = original.width + expandLeft + expandRight;
  const height = original.height + expandTop + expandBottom;
  const image = createImage(width, height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ox = x - expandLeft, oy = y - expandTop;
      const to = (y * width + x) * 4;
      if (ox >= 0 && oy >= 0 && ox < original.width && oy < original.height && original.rgba[(oy * original.width + ox) * 4 + 3] > 0) {
        image.rgba.set(original.rgba.subarray((oy * original.width + ox) * 4, (oy * original.width + ox) * 4 + 4), to);
      } else if (x >= 4 && x < width - 4 && y >= 4 && y < height - 4) {
        image.rgba.set([135, 55, 165, 255], to);
      }
    }
  }
  return { image, placement: { width, height, offsetX: -expandLeft, offsetY: -expandTop } };
}

/** Synthesizes a 217双刀兵 pose with a SINGLE continuous left flowing sash and SINGLE continuous right flowing ribbon (cohesive cloth). */
function make217CohesiveClothPose(t217) {
  const { frame } = t217;
  const bg = [33, 217, 33];
  const pose = makeImage(1024, 1024, (x, y) => {
    const at = (y * 1024 + x) * 4;
    if (frame.guide.rgba[at + 3] >= 128) {
      return [frame.guide.rgba[at + 2], Math.min(frame.guide.rgba[at + 1], 160), frame.guide.rgba[at], 255];
    }
    return [...bg, 255];
  });
  const paintOutside = (x0, y0, x1, y1, rgb) => {
    for (let y = Math.max(0, y0); y < Math.min(1024, y1); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(1024, x1); x += 1) {
        const at = (y * 1024 + x) * 4;
        if (frame.guide.rgba[at + 3] < 128) pose.rgba.set([...rgb, 255], at);
      }
    }
  };
  // One continuous flowing cloth flap connected smoothly to jia1 on the left and one connected smoothly to jia2 on the right.
  paintOutside(150, 690, 390, 815, [130, 55, 145]);
  paintOutside(610, 650, 845, 765, [120, 50, 150]);
  return pose;
}

function countOpaqueComponents(image) {
  const { width: w, height: h, rgba } = image;
  const seen = new Uint8Array(w * h);
  const sizes = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || rgba[start * 4 + 3] < 128) continue;
    const comp = [start]; seen[start] = 1;
    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % w, y = (at - x) / w;
      for (const next of [x ? at - 1 : -1, x + 1 < w ? at + 1 : -1, y ? at - w : -1, y + 1 < h ? at + w : -1]) {
        if (next >= 0 && !seen[next] && rgba[next * 4 + 3] >= 128) { seen[next] = 1; comp.push(next); }
      }
    }
    sizes.push(comp.length);
  }
  sizes.sort((a, b) => b - a);
  return sizes;
}

/** Synthesizes a realistic 217双刀兵 pose with a left red-seal banner + lower-left flap (occluded by left hand!) and 3 right purple ribbons. */
function make217RibbonPose(t217) {
  const { frame } = t217;
  const bg = [33, 217, 33];
  const pose = makeImage(1024, 1024, (x, y) => {
    const at = (y * 1024 + x) * 4;
    if (frame.guide.rgba[at + 3] >= 128) {
      return [frame.guide.rgba[at + 2], Math.min(frame.guide.rgba[at + 1], 160), frame.guide.rgba[at], 255];
    }
    return [...bg, 255];
  });
  const paintOutside = (x0, y0, x1, y1, rgb) => {
    for (let y = Math.max(0, y0); y < Math.min(1024, y1); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(1024, x1); x += 1) {
        const at = (y * 1024 + x) * 4;
        if (frame.guide.rgba[at + 3] < 128) pose.rgba.set([...rgb, 255], at);
      }
    }
  };
  // Left red-seal talisman banner extending far left from left forearm/hand (x=100..280, y=565..695)
  paintOutside(100, 565, 280, 695, [165, 45, 55]);
  // Lower-left dark flap & purple ribbon extending far left from jia1/L SHIN (x=125..360, y=710..875)
  paintOutside(125, 710, 360, 815, [65, 60, 95]);
  paintOutside(160, 815, 340, 875, [120, 55, 145]);
  // Right 3 flowing purple ribbons extending far right from jia2 / R THIGH / R SHIN (x=630..875)
  paintOutside(650, 585, 865, 645, [130, 55, 155]);
  paintOutside(640, 690, 845, 745, [115, 50, 140]);
  paintOutside(620, 795, 875, 870, [105, 60, 115]);
  return pose;
}

await runTests({
  detectClothChainsAcrossAll17ShippedTemplates() {
    const FALSE_POSITIVE_ANATOMY = /(?:^|[_/])(?:(?:zuo|you|z|y)?(?:da|shang|xiao)?bi\d*|(?:zuo|you|z|y)?(?:da|xiao)?tui\d*|(?:zuo|you|z|y)?jiao\d*|shenti\d*|xiashen\d*|yaodai\d*|yaojia\d*|head\d*|tou\d*|lian\d*)$/iu;
    const summary = new Map();

    for (const id of listDistTemplateIds()) {
      const { template, doc, frame } = loadTemplateWithIdle(id);
      const lanes = new Map(classifyParts(template).map((p) => [p.regionName, p.lane]));

      // Verify both idle-frame and setup-pose detection produce valid topology results.
      const chainsIdle = detectClothChains(template, doc, frame);
      const chainsSetup = detectClothChains(template, doc);
      summary.set(id, chainsIdle);

      for (const [mode, chains] of [['idle', chainsIdle], ['setup', chainsSetup]]) {
        for (const chain of chains) {
          assert.equal(lanes.get(chain.regionName), 'character', `${id} (${mode}): ${chain.regionName} must be character lane`);
          assert.equal(isHead(template, chain.regionName), false, `${id} (${mode}): head ${chain.regionName} excluded`);
          assert.equal(isJointAnchor(template, chain.regionName), false, `${id} (${mode}): anchor ${chain.regionName} excluded`);
          assert.equal(FALSE_POSITIVE_ANATOMY.test(chain.regionName), false, `${id} (${mode}): anatomy/belt ${chain.regionName} must not be classified as cloth`);
          const slotName = doc.slots[chain.slotIndex]?.name ?? '';
          assert.equal(FALSE_POSITIVE_ANATOMY.test(slotName), false, `${id} (${mode}): slot ${slotName} must not be classified as cloth`);
          assert.ok(chain.bones.length >= 2, `${id} (${mode}): ${chain.regionName} chain length >= 2`);
          assert.ok(['left', 'right', 'center'].includes(chain.side), `${id} (${mode}): valid side`);
          const dirLen = Math.hypot(chain.direction[0], chain.direction[1]);
          assert.ok(Math.abs(dirLen - 1) < 1e-4, `${id} (${mode}): ${chain.regionName} direction unit length (${dirLen})`);
          assert.ok(chain.rootWorld.every(Number.isFinite) && chain.tipWorld.every(Number.isFinite));
        }
      }

      // Check backup .skel.bytes directly when present on disk.
      const backupExport = path.join(codeRoot, '..', 'assets', 'backup', id, 'export');
      if (fs.existsSync(backupExport)) {
        const skelFile = fs.readdirSync(backupExport).find((f) => f.endsWith('.skel.bytes'));
        if (skelFile) {
          const backupDoc = readSkel(new Uint8Array(fs.readFileSync(path.join(backupExport, skelFile))));
          const backupChains = detectClothChains(template, backupDoc);
          assert.equal(backupChains.length, chainsSetup.length, `${id}: backup skel chain count matches dist`);
        }
      }
    }

    // Specific shipped templates verification:
    // 1. 217双刀兵: exact jia1 (left, 4 bones), jia2 (right, 3 bones), xiabai (center, 3-4 bones); zero limbs/torso/head/belt.
    const c217 = summary.get('217双刀兵');
    const t217 = loadTemplateWithIdle('217双刀兵');
    assert.equal(hasSideClothChains(c217), true, '217双刀兵 has side cloth chains');
    assert.deepEqual([...clothChainRegions(c217)].sort(), ['jia1', 'jia2', 'xiabai'], `217双刀兵 cloth regions: ${[...clothChainRegions(c217)]}`);
    const jia1 = c217.find((c) => c.regionName === 'jia1');
    const jia2 = c217.find((c) => c.regionName === 'jia2');
    const xiabai = c217.find((c) => c.regionName === 'xiabai');
    assert.equal(jia1.side, 'left');
    assert.deepEqual(jia1.bones.map((b) => t217.doc.bones[b].name), ['yaodai3', 'pifeng2', 'pifeng3', 'pifeng4']);
    assert.equal(jia2.side, 'right');
    assert.deepEqual(jia2.bones.map((b) => t217.doc.bones[b].name), ['yaodai4', 'pifeng5', 'pifeng6']);
    assert.equal(xiabai.side, 'center');
    assert.ok(xiabai.bones.length >= 3 && xiabai.bones.length <= 4);
    assert.deepEqual(xiabai.bones.slice(-3).map((b) => t217.doc.bones[b].name), ['xiabai', 'xiabai2', 'xiabai3']);

    // 2. 222短刀兵: qunbai1/2/3 (regions 00z_34, 00z_35, 00z_31)
    const c222 = summary.get('222短刀兵');
    assert.equal(hasSideClothChains(c222), true);
    assert.deepEqual([...clothChainRegions(c222)].sort(), ['00z_31', '00z_34', '00z_35']);

    // 3. 6025关羽: qunbai1..5 + doupeng1/4
    const c6025 = summary.get('6025关羽');
    assert.equal(hasSideClothChains(c6025), true);
    assert.ok(c6025.length >= 5, `6025关羽 detects >=5 cloth chains, got ${c6025.length}`);

    // 4. 6014蔡文姬: qunbaiz_a + qunbaiy_a
    const c6014 = summary.get('6014蔡文姬');
    assert.equal(hasSideClothChains(c6014), true);
    assert.ok(clothChainRegions(c6014).has('qunbaiz_a') && clothChainRegions(c6014).has('qunbaiy_a'));

    // 5. 6020貂蝉: youqun1, zuopiaodai2, xiabai_b
    const c6020 = summary.get('6020貂蝉');
    assert.equal(hasSideClothChains(c6020), true);
    for (const r of ['youqun1', 'zuopiaodai2', 'xiabai_b']) assert.ok(clothChainRegions(c6020).has(r), `6020貂蝉 detects ${r}`);

    // 6. 主角1: z_xiabai_01, z_xiabai_02, dangjia, houjia1, houjia2
    const czj1 = summary.get('主角1');
    assert.equal(hasSideClothChains(czj1), true);
    for (const r of ['z_xiabai_01', 'z_xiabai_02', 'dangjia', 'houjia1', 'houjia2']) assert.ok(clothChainRegions(czj1).has(r), `主角1 detects ${r}`);

    // 7. Helper behavior on empty / single-center vs side chains.
    assert.equal(hasSideClothChains([]), false);
    assert.equal(hasSideClothChains([{ regionName: 'hem', slotIndex: 0, bones: [1, 2], side: 'center', rootWorld: [0, 0], tipWorld: [0, -10], direction: [0, -1] }]), false);
    assert.equal(hasSideClothChains([{ regionName: 'sash', slotIndex: 0, bones: [1, 2], side: 'left', rootWorld: [0, 0], tipWorld: [-10, -10], direction: [-0.707, -0.707] }]), true);
  },

  chainProjectedWideningOn217PlaysCleanlyAcrossAll7Animations() {
    const t217 = loadTemplateWithIdle('217双刀兵');
    const doc = readSkel(t217.skel);
    const origDoc = readSkel(t217.skel);
    const jia1Orig = t217.all.get('jia1');
    const jia2Orig = t217.all.get('jia2');

    // Widen jia1 leftward + downward by ~2x, and jia2 rightward + downward by ~2x.
    const jia1Wide = growCloth2x(jia1Orig, 78, 10, 74, 32);
    const jia2Wide = growCloth2x(jia2Orig, 10, 76, 70, 20);
    const jia1Canvas = widenInPlace(doc, 'jia1', jia1Orig, jia1Wide, t217.frame);
    const jia2Canvas = widenInPlace(doc, 'jia2', jia2Orig, jia2Wide, t217.frame);
    assert.ok(jia1Canvas.width >= jia1Orig.width * 2, `jia1 canvas widened >=2x (${jia1Canvas.width} vs ${jia1Orig.width})`);
    assert.ok(jia2Canvas.width >= jia2Orig.width * 2, `jia2 canvas widened >=2x (${jia2Canvas.width} vs ${jia2Orig.width})`);

    // Byte-exact binary roundtrip!
    const bytes = writeSkel(doc);
    const roundtrip = readSkel(bytes);
    assert.ok(Buffer.from(writeSkel(roundtrip)).equals(Buffer.from(bytes)), 'widened 217 skeleton roundtrips byte-exact');

    // Inspect chain-projected weights and deform timeline lengths on jia1 & jia2.
    const expectedChains = {
      jia1: [22, 23, 24, 25], // yaodai3 -> pifeng2 -> pifeng3 -> pifeng4
      jia2: [35, 26, 27], // yaodai4 -> pifeng5 -> pifeng6
    };
    for (const [regionName, chain] of Object.entries(expectedChains)) {
      const [use] = partUses(roundtrip, regionName);
      const oldMesh = origDoc.skins[use.skin].slots.find((g) => g.slot === use.slot).entries[use.entry].attachment;
      const newMesh = roundtrip.skins[use.skin].slots.find((g) => g.slot === use.slot).entries[use.entry].attachment;
      const oldVertCount = oldMesh.vertices.perVertex.length;
      const newVertCount = newMesh.vertices.perVertex.length;
      assert.ok(newVertCount > oldVertCount, `${regionName}: added outer ring vertices (${oldVertCount} -> ${newVertCount})`);
      const chainPos = new Map(chain.map((b, i) => [b, i]));
      const totalDeformFloats = newMesh.vertices.perVertex.reduce((sum, list) => sum + list.length * 2, 0);
      let tipOnlyCount = 0;
      for (const list of newMesh.vertices.perVertex) {
        assert.ok(list.length >= 1 && list.length <= 4);
        const wSum = list.reduce((s, [, , , w]) => s + w, 0);
        assert.ok(Math.abs(wSum - 1) < 1e-4, `${regionName}: weight sum ${wSum}`);
        if (list.length === 1 && list[0][0] === chain[chain.length - 1]) tipOnlyCount += 1;
        for (const [b, x, y, w] of list) {
          assert.ok(chainPos.has(b) && Number.isFinite(x) && Number.isFinite(y) && w > 0, `${regionName}: valid chain entry`);
        }
      }
      assert.ok(tipOnlyCount >= 3, `${regionName}: outer tip vertices bind 100% to tip bone (${tipOnlyCount})`);

      // Verify every deform frame fits strictly within totalDeformFloats.
      const entryKey = roundtrip.skins[use.skin].slots.find((g) => g.slot === use.slot).entries[use.entry].key;
      let deformFramesChecked = 0;
      for (const anim of roundtrip.animations) {
        for (const def of anim.deform) if (def.skin === use.skin) {
          for (const sl of def.slots) if (sl.slot === use.slot) {
            for (const att of sl.attachments) if (att.key === entryKey) {
              for (const fr of att.frames) {
                deformFramesChecked += 1;
                assert.ok(fr.start + fr.values.length <= totalDeformFloats, `${regionName} ${anim.name}: deform overflow`);
              }
            }
          }
        }
      }
      assert.ok(deformFramesChecked > 0, `${regionName}: verified ${deformFramesChecked} remapped deform frames`);
    }

    // Play ALL 7 animations in @pixi-spine/runtime-3.8 at 10 timestamps each and verify zero NaN/spikes + dynamic bending!
    const data = skeletonDataOf(bytes);
    const skeleton = new spine.Skeleton(data);
    assert.equal(data.animations.length, 7, `217双刀兵 has 7 animations, got ${data.animations.length}`);
    const jia1SlotIdx = partUses(roundtrip, 'jia1')[0].slot;
    const jia2SlotIdx = partUses(roundtrip, 'jia2')[0].slot;

    const maxEdgeOf = (slot) => {
      const att = slot.getAttachment();
      const verts = new Float32Array(att.worldVerticesLength);
      att.computeWorldVertices(slot, 0, att.worldVerticesLength, verts, 0, 2);
      for (let i = 0; i < verts.length; i += 1) assert.ok(Number.isFinite(verts[i]), 'finite world vertex');
      let maxEdge = 0;
      for (let i = 0; i < att.triangles.length; i += 3) {
        const idx = [att.triangles[i], att.triangles[i + 1], att.triangles[i + 2]];
        for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
          const d = Math.hypot(verts[idx[a] * 2] - verts[idx[b] * 2], verts[idx[a] * 2 + 1] - verts[idx[b] * 2 + 1]);
          if (d > maxEdge) maxEdge = d;
        }
      }
      return { maxEdge, verts };
    };

    skeleton.setToSetupPose();
    data.findAnimation('idle').apply(skeleton, 0, 0, false, [], 1, 0, 0);
    skeleton.updateWorldTransform();
    const idleMax1 = maxEdgeOf(skeleton.slots[jia1SlotIdx]).maxEdge;
    const idleMax2 = maxEdgeOf(skeleton.slots[jia2SlotIdx]).maxEdge;
    let movedCount = 0;

    for (const anim of data.animations) {
      let minX1 = Infinity, maxX1 = -Infinity;
      for (let step = 0; step < 10; step += 1) {
        const time = (anim.duration * step) / 9;
        skeleton.setToSetupPose();
        anim.apply(skeleton, 0, time, false, [], 1, 0, 0);
        skeleton.updateWorldTransform();
        for (const slot of skeleton.slots) {
          const att = slot.getAttachment();
          if (att instanceof spine.MeshAttachment) {
            const pts = new Float32Array(att.worldVerticesLength);
            att.computeWorldVertices(slot, 0, att.worldVerticesLength, pts, 0, 2);
            for (let i = 0; i < pts.length; i += 1) assert.ok(Number.isFinite(pts[i]), `${anim.name}@${time.toFixed(2)} slot ${slot.data.name}: non-finite vertex`);
          }
        }
        const m1 = maxEdgeOf(skeleton.slots[jia1SlotIdx]);
        const m2 = maxEdgeOf(skeleton.slots[jia2SlotIdx]);
        // Smooth bending with zero deform-spike explosion (edge length stays within 2.5× idle).
        assert.ok(m1.maxEdge <= idleMax1 * 2.5, `${anim.name}@${time.toFixed(2)}: jia1 spike ${m1.maxEdge.toFixed(1)} vs idle ${idleMax1.toFixed(1)}`);
        assert.ok(m2.maxEdge <= idleMax2 * 2.5, `${anim.name}@${time.toFixed(2)}: jia2 spike ${m2.maxEdge.toFixed(1)} vs idle ${idleMax2.toFixed(1)}`);
        minX1 = Math.min(minX1, m1.verts[0]);
        maxX1 = Math.max(maxX1, m1.verts[0]);
      }
      if (maxX1 - minX1 > 1) movedCount += 1;
    }
    assert.ok(movedCount >= 5, `widened jia1 actively animates across ${movedCount}/7 animations`);
  },

  routeAFreeExtractionLabelsSoftClampAndRealPoseOn217() {
    const t217 = loadTemplateWithIdle('217双刀兵');
    const chains = detectClothChains(t217.template, t217.doc, t217.frame);
    const chainMap = new Map(chains.map((c) => [c.regionName, c]));
    const classified = classifyParts(t217.template);

    // 1. Side-aware cloth label promotion: ARMOR 1/2 -> L SASH/HEM & R SASH/HEM; FRONT HEM stays FRONT HEM.
    const labels = buildSlotLabels(t217.template, classified, undefined, chainMap);
    assert.equal(labels.get('jia1'), 'L SASH/HEM');
    assert.equal(labels.get('jia2'), 'R SASH/HEM');
    assert.equal(labels.get('xiabai'), 'FRONT HEM');
    assert.equal(labels.get('zuojiao'), 'L SHIN');
    assert.equal(labels.get('youjiao'), 'R SHIN');
    // Backward compatibility without clothChains keeps legacy ARMOR 1/2.
    const legacyLabels = buildSlotLabels(t217.template, classified);
    assert.equal(legacyLabels.get('jia1'), 'ARMOR 1');
    assert.equal(legacyLabels.get('jia2'), 'ARMOR 2');

    // 2. Build freeBoxes and run extractFreePartsFromPose with synthetic left-banner + right-3-ribbons pose (AND real pose if present).
    const freeBoxes = new Map();
    for (const part of classified) {
      if (part.lane === 'character' && isFreeShapeCandidate(t217.template, part.regionName) && partUses(t217.doc, part.regionName).length > 0) {
        freeBoxes.set(part.regionName, freePlacement(t217.all.get(part.regionName)));
      }
    }
    const posesToTest = [['synthetic-217-banner-ribbons', make217RibbonPose(t217)]];
    const realPosePath = path.join(codeRoot, '..', 'outputs', 'jobs', 'local-workflow-generation', 'references', '6b3d709576e7d00339d59816490205f206b1d8a27154293d04c2e12fade4510a.png');
    if (fs.existsSync(realPosePath)) {
      const dec = decodeStrictRgbaPng(new Uint8Array(fs.readFileSync(realPosePath)), { alphaMode: 'straight' });
      posesToTest.push(['real-6b3d7095', { width: dec.width, height: dec.height, rgba: new Uint8Array(dec.rgba) }]);
    }

    for (const [labelName, pose] of posesToTest) {
      const ext = extractFreePartsFromPose(
        { template: t217.template, doc: t217.doc, frame: t217.frame, pose, originals: t217.all },
        freeBoxes,
        { clothChains: chainMap },
      );
      assert.equal(ext.matched, true, `${labelName}: pose matched`);
      assert.equal(ext.absentRegions.has('jia1'), false, `${labelName}: jia1 protected from absentRegions`);
      assert.equal(ext.absentRegions.has('jia2'), false, `${labelName}: jia2 protected from absentRegions`);

      const jia1Orig = t217.all.get('jia1');
      const jia2Orig = t217.all.get('jia2');
      const jia1Place = ext.placements.get('jia1');
      const jia2Place = ext.placements.get('jia2');
      // Left banner routes to jia1 (generous leftward expansion beyond 0.55x limit!); right ribbons route to jia2!
      assert.ok(-jia1Place.offsetX > Math.ceil(0.55 * Math.max(jia1Orig.width, jia1Orig.height)), `${labelName}: jia1 expanded left past 0.55x (offsetX=${jia1Place.offsetX})`);
      assert.ok(jia2Place.offsetX + jia2Place.width - jia2Orig.width > Math.ceil(0.55 * Math.max(jia2Orig.width, jia2Orig.height)), `${labelName}: jia2 expanded right past 0.55x`);
      // Fragmented multi-island cloth ribbons fall back to clean unbroken faint silhouettes (keeping expanded cloth room)
      // instead of leaving floating RGB shards; any kept pose cutout MUST be cohesive (single piece or >=85% largest component).
      for (const [rName, cut] of ext.parts) {
        const comps = countOpaqueComponents(cut);
        const total = comps.reduce((s, n) => s + n, 0);
        assert.ok(comps.length === 1 || comps[0] / Math.max(1, total) >= 0.85, `${labelName}: kept cutout ${rName} must be cohesive (got ${comps.length} comps)`);
      }
      if (labelName === 'synthetic-217-banner-ribbons') {
        assert.equal(ext.parts.has('jia1'), false, `${labelName}: fragmented 2-island jia1 rejects floating RGB shards to clean faint guide`);
        assert.equal(ext.parts.has('jia2'), false, `${labelName}: fragmented 3-bar jia2 rejects floating RGB shards to clean faint guide`);
      }

      // Limbs stay 100% tight & clean (zero ribbon pollution on L SHIN, R SHIN, L FOREARM, R FOREARM!).
      for (const cleanLimb of ['zuojiao', 'youjiao', 'zuoxiaobi', 'youxiaobi']) {
        const expectedTight = adaptiveFreePlacement(t217.all.get(cleanLimb));
        assert.deepEqual(ext.placements.get(cleanLimb), expectedTight, `${labelName}: ${cleanLimb} stays tight with zero ribbon pollution`);
      }

      // Sheet preparation + slot note + 4-ref prompt budget check.
      const prep = prepareReskin({
        template: t217.template,
        pagePma: t217.loaded.loadPagePma(),
        originals: t217.orig,
        heads: true,
        partMode: 'free',
        freeParts: ext.placements,
        poseParts: ext.parts,
        occludedMasks: ext.occludedMasks,
        absentMasks: ext.absentMasks,
        labels,
        skipRegions: new Set(['wuqi', ...ext.absentRegions]),
      });
      const note = freeSheetSlotNote(prep.sheets[0]);
      assert.match(note, /SASH\/RIBBON\/CAPE/u, `${labelName}: sheet note guides SASH/RIBBON/CAPE`);
      const compiled = compileWorkflowPrompt({
        outputKind: 'reskin-sheet-free',
        references: [
          { imageId: 's', version: 'v1', sha256: 'x', sourceKind: 'composed', roles: ['reskin-parts-sheet'] },
          { imageId: 'p', version: 'v1', sha256: 'z', sourceKind: 'generated', roles: ['reskin-pose-image'] },
          { imageId: 'd', version: 'v1', sha256: 'y', sourceKind: 'generated', roles: ['reskin-design-sheet'] },
          { imageId: 'r', version: 'v1', sha256: 'w', sourceKind: 'uploaded', roles: ['reskin-part-reference'] },
        ],
        userPrompt: note,
        correctionPrompt: '',
        richness: 'standard',
        handheldScope: 'include',
        parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#21d9d9', quality: 'auto' },
        ruleVersion: WORKFLOW_REFERENCE_RULE_VERSION,
      });
      assert.ok(compiled.length + 800 <= 4000, `${labelName}: 4-ref compiled prompt stays within budget (${compiled.length})`);

      // Soft clamping preserves cloth-chain roots on real 217 pose reference context.
      const ctx = buildPoseReferenceContext({ template: t217.template, doc: t217.doc, frame: t217.frame, pose, originals: t217.all });
      assert.ok(ctx !== null);
      const clothSet = clothChainRegions(chains);
      const jia1Img = createImage(jia1Place.width, jia1Place.height);
      // Fill a connected solid ribbon + bridged waist root across jia1's placement.
      for (let y = Math.floor(jia1Place.height * 0.2); y < Math.floor(jia1Place.height * 0.8); y += 1) {
        for (let x = Math.floor(jia1Place.width * 0.15); x < Math.floor(jia1Place.width * 0.85); x += 1) {
          jia1Img.rgba.set([135, 55, 165, 255], (y * jia1Place.width + x) * 4);
        }
      }
      const strictClamp = clampPartToPoseSilhouette({ image: jia1Img, placement: jia1Place, regionName: 'jia1', ctx });
      const softClamp = clampPartToPoseSilhouette({ image: jia1Img, placement: jia1Place, regionName: 'jia1', ctx, softClampRegions: clothSet });
      assert.ok(softClamp.trimmedPixels <= strictClamp.trimmedPixels, `${labelName}: soft clamp trims no more than strict clamp`);
    }

    // 2b. Single cohesive connected cloth flaps on jia1 & jia2 ARE kept in ext.parts as unbroken single-piece cutouts with generous expansion!
    const cohesivePose = make217CohesiveClothPose(t217);
    const cohesiveExt = extractFreePartsFromPose(
      { template: t217.template, doc: t217.doc, frame: t217.frame, pose: cohesivePose, originals: t217.all },
      freeBoxes,
      { clothChains: chainMap },
    );
    assert.equal(cohesiveExt.matched, true, 'cohesive cloth pose matched');
    assert.ok(cohesiveExt.parts.has('jia1'), 'single-piece cohesive jia1 cloth flap kept');
    assert.ok(cohesiveExt.parts.has('jia2'), 'single-piece cohesive jia2 cloth flap kept');
    assert.equal(countOpaqueComponents(cohesiveExt.parts.get('jia1')).length, 1, 'cohesive jia1 kept as 1 unbroken component');
    assert.equal(countOpaqueComponents(cohesiveExt.parts.get('jia2')).length, 1, 'cohesive jia2 kept as 1 unbroken component');

    // 3. Cloth-chain slot with erased original footprint is STILL protected from absentRegions when ribbons exist on its side!
    const erasedJia2Pose = make217RibbonPose(t217);
    const jia2SlotId = partUses(t217.doc, 'jia2')[0].slot + 1;
    for (let at = 0; at < t217.frame.slotAt.length; at += 1) {
      if (t217.frame.slotAt[at] === jia2SlotId) erasedJia2Pose.rgba.set([33, 217, 33, 255], at * 4);
    }
    const protectedExt = extractFreePartsFromPose(
      { template: t217.template, doc: t217.doc, frame: t217.frame, pose: erasedJia2Pose, originals: t217.all },
      freeBoxes,
      { clothChains: chainMap },
    );
    assert.equal(protectedExt.absentRegions.has('jia2'), false, 'jia2 protected from absentRegions by right-side ribbons');
    assert.ok(
      protectedExt.placements.get('jia2').width > adaptiveFreePlacement(t217.all.get('jia2')).width,
      'protected jia2 retains expanded right-side cloth room even when fragmented shards fall back to faint silhouette',
    );
    assert.equal(protectedExt.parts.has('jia2'), false, 'fragmented 3-bar right ribbons fall back to unbroken faint silhouette instead of floating shards');

    // 4. Regression: setup-detected chains (detectClothChains without `frame`, Spine Y-up rootWorld) route identically to frame-detected chains!
    const setupChains = detectClothChains(t217.template, t217.doc);
    const setupChainMap = new Map(setupChains.map((c) => [c.regionName, c]));
    const setupPose = make217RibbonPose(t217);
    const setupExt = extractFreePartsFromPose(
      { template: t217.template, doc: t217.doc, frame: t217.frame, pose: setupPose, originals: t217.all },
      freeBoxes,
      { clothChains: setupChainMap },
    );
    const idleExt = extractFreePartsFromPose(
      { template: t217.template, doc: t217.doc, frame: t217.frame, pose: setupPose, originals: t217.all },
      freeBoxes,
      { clothChains: chainMap },
    );
    assert.deepEqual(setupExt.placements.get('jia1'), idleExt.placements.get('jia1'), 'setup-detected clothChains routes jia1 identically to frame-detected');
    assert.deepEqual(setupExt.placements.get('jia2'), idleExt.placements.get('jia2'), 'setup-detected clothChains routes jia2 identically to frame-detected');
    assert.deepEqual(setupExt.placements.get('zuojiao'), adaptiveFreePlacement(t217.all.get('zuojiao')), 'setup-detected clothChains keeps L SHIN clean');
    assert.deepEqual(setupExt.placements.get('youjiao'), adaptiveFreePlacement(t217.all.get('youjiao')), 'setup-detected clothChains keeps R SHIN clean');
    assert.equal(FREE_CLOTH_MAX_ROOM, 1.15);
  },
});
