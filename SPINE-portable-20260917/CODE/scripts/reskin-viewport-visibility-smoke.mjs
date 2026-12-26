#!/usr/bin/env node
// Stage 2 Regression Suite:
// 1. `evaluator.ts` slot RGBA / alpha & two-color timeline sampling (linear, stepped, 10-segment Bezier) + Pixi Spine parity.
// 2. `CanonicalTrackViewport` (`SpineWorldSpace` Y-up <-> `ImagePixelSpace` Y-down) round-trip & Pixi `localBounds` parity.
// 3. Reverse-DrawOrder (front-to-back) `T_front` transmittance visibility:
//    - 30% normal-blend flame in front of solid arm -> BOTH > 0 contribution (0.30 & 0.70) + back-to-front color compositing;
//    - Non-normal blends (`additive / multiply / screen`) record separate effect coverage without zeroing `T_front`;
//    - Shared textures across multiple slots accumulate per-slot then aggregate by `regionName`.
// 4. 5-Tier Resource Lifecycle on real templates:
//    - `225 于禁` (`custom-b78a865c4d47`): exact 56 `static_unreferenced` effects;
//    - `200 刀兵` (`custom-f0cf5b135f86`): `dao2` `static_unmounted` vs `dao1` `visible_resident`;
//    - `sampled_transparent` (`alpha <= 0.02` preserved) & `sampled_occluded` (100% occluded preserved/harmonized).
// 5. `502 魔神司马懿` (`custom-c512e00e16e6`):
//    - Protagonist `visible-slots` framing occupies >= 75% of safe canvas height (`canvasSize - padding * 2`);
//    - Floating/airborne mannequin posture (`isFloating === true`, `groundLineDrawn === false`, un-clamped angled airborne feet)
//      contrasted against grounded `主角召唤（白色）` / `217双刀兵` (`isFloating === false`, `groundLineDrawn === true`);
//    - `kl_fa6` reverse-DrawOrder visibility: `0%` in `idle@0s` vs `> 30%` (`~39%`) in `hit@0.496s` -> `visible_intermittent`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import {
  buildRigPoseFrame,
  computeRigViewport,
  isFloatingRigPosture,
  protagonistHiddenSlots,
  protagonistVisibleSlots,
  renderRigMannequinGuide,
} from '../src/modules/reskin/core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../src/modules/reskin/core/neuralMatting.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import {
  analyzeTemplateVisibility,
  buildTrackCaptureSpec,
  computeVisibleSlotsViewport,
  evaluateLayerStackTransmittance,
  evaluatePoseFrameVisibility,
  imageToWorldPoint,
  viewportFromPixiCapture,
  viewportFromWorldBounds,
  viewportToPixiLocalBounds,
  worldToImagePoint,
} from '../src/modules/reskin/core/trackViewport.ts';
import { internString, readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import {
  createSkeletonEvaluator,
  decodeRgba8888,
  evaluateAnimationPose,
  skelAnimationDuration,
} from '../src/modules/reskin/skel/evaluator.ts';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests, templateAssetRoot } from './reskin-test-lib.mjs';

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
const quietError = console.error;
console.error = (...args) => {
  if (!String(args[0]).includes('3.8.75 is deprecated')) quietError(...args);
};

const npmUrl = (...parts) => pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', ...parts)).href;
const pixiSpine = await import(npmUrl('@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs'));
const pixiBase = await import(npmUrl('@pixi-spine', 'base', 'lib', 'index.mjs'));
pixiBase.settings.yDown = false;

const attachmentLoader = {
  newRegionAttachment: (_s, name, p) => Object.assign(new pixiSpine.RegionAttachment(name), { path: p }),
  newMeshAttachment: (_s, name, p) => Object.assign(new pixiSpine.MeshAttachment(name), { path: p }),
  newBoundingBoxAttachment: (_s, name) => new pixiSpine.BoundingBoxAttachment(name),
  newPathAttachment: (_s, name) => new pixiSpine.PathAttachment(name),
  newPointAttachment: (_s, name) => new pixiSpine.PointAttachment(name),
  newClippingAttachment: (_s, name) => new pixiSpine.ClippingAttachment(name),
};

function packRgba8888(r, g, b, a) {
  return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) | 0;
}

function packRgb888(r, g, b) {
  return (((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) | 0;
}

function loadCustomTemplateFixture(templateId) {
  const folder = path.resolve(codeRoot, '..', 'assets', 'templates', templateId);
  if (!fs.existsSync(folder)) return null;
  const meta = JSON.parse(fs.readFileSync(path.join(folder, 'template.json'), 'utf8'));
  const template = JSON.parse(fs.readFileSync(path.join(folder, 'versions', `${meta.version}.json`), 'utf8'));
  template.templateKey = `${meta.code ?? ''}${meta.name ?? ''}`.trim() || template.templateKey;
  template.custom = { ...template.custom, name: meta.name, code: meta.code };
  const runtime = template.runtimeSets[0];
  const readBytes = (rel) => new Uint8Array(fs.readFileSync(path.join(folder, 'files', ...rel.split('/'))));
  const skelBytes = readBytes(runtime.skeletonPath);
  const doc = readSkel(skelBytes);
  const loadOriginals = () => {
    const pagesByName = new Map();
    for (const page of runtime.pages) {
      const decoded = decodeStrictRgbaPng(readBytes(page.relativePath), { alphaMode: 'associated' });
      pagesByName.set(page.pageName, { width: decoded.width, height: decoded.height, rgba: new Uint8Array(decoded.rgba) });
    }
    const fallbackPage = [...pagesByName.values()][0];
    const originals = new Map();
    for (const part of runtime.parts) {
      const pagePma = pagesByName.get(part.region.pageName) ?? fallbackPage;
      originals.set(part.regionName, extractOriginalPart(pagePma, part.region));
    }
    return originals;
  };
  return { template, doc, skelBytes, loadOriginals };
}

function measureNonBackgroundBounds(image, bgRgb = [128, 128, 128], tol = 3) {
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const at = (y * image.width + x) * 4;
      const a = image.rgba[at + 3];
      if (a === 0) continue;
      const isBg = bgRgb
        && Math.abs(image.rgba[at] - bgRgb[0]) <= tol
        && Math.abs(image.rgba[at + 1] - bgRgb[1]) <= tol
        && Math.abs(image.rgba[at + 2] - bgRgb[2]) <= tol;
      if (isBg) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return maxX >= minX
    ? { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 }
    : null;
}

await runTests({
  evaluatorSlotRgbaAndTwoColorTimelinesMatchPixiSpine() {
    // 1. Deterministic synthetic `.skel` round-trip with Bezier `SLOT_COLOR` (1) and `SLOT_TWO_COLOR` (2) timelines.
    const synDoc = {
      hash: 'stage2hash',
      version: '3.8.75',
      x: -50,
      y: 0,
      width: 100,
      height: 100,
      nonessential: null,
      strings: [],
      bones: [
        {
          name: 'root',
          parent: -1,
          rotation: 0,
          x: 0,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          shearX: 0,
          shearY: 0,
          length: 0,
          transformMode: 0,
          skinRequired: false,
          color: null,
        },
      ],
      slots: [
        {
          name: 'flame_slot',
          bone: 0,
          color: packRgba8888(255, 128, 64, 204), // setup alpha = 0.8
          darkColor: -1,
          attachment: 0,
          blendMode: 0,
        },
        {
          name: 'tint_slot',
          bone: 0,
          color: packRgba8888(255, 255, 255, 255),
          darkColor: packRgb888(32, 16, 64),
          attachment: 0,
          blendMode: 0,
        },
      ],
      ik: [],
      transform: [],
      paths: [],
      skins: [{ isDefault: true, name: 0, bones: [], ik: [], transform: [], path: [], slots: [] }],
      events: [],
      animations: [
        {
          name: 'fade',
          slots: [
            {
              slot: 0,
              timelines: [
                {
                  type: 1, // SLOT_COLOR
                  frames: [
                    { values: [0, packRgba8888(255, 100, 50, 255)], curve: { type: 2, bezier: [0.25, 0.1, 0.75, 0.9] } },
                    { values: [0.5, packRgba8888(120, 200, 255, 51)], curve: { type: 1, bezier: null } }, // stepped -> alpha 0.2
                    { values: [1.0, packRgba8888(255, 255, 255, 0)], curve: null },
                  ],
                },
              ],
            },
            {
              slot: 1,
              timelines: [
                {
                  type: 2, // SLOT_TWO_COLOR
                  frames: [
                    { values: [0.2, packRgba8888(200, 150, 100, 230), packRgb888(10, 20, 30)], curve: { type: 0, bezier: null } },
                    { values: [0.8, packRgba8888(50, 100, 200, 77), packRgb888(110, 120, 130)], curve: null },
                  ],
                },
              ],
            },
          ],
          bones: [],
          ik: [],
          transform: [],
          paths: [],
          deform: [],
          drawOrder: [],
          events: [],
        },
      ],
    };
    const roundTrippedBytes = writeSkel(synDoc);
    const decodedDoc = readSkel(roundTrippedBytes);
    const evaluator = createSkeletonEvaluator(decodedDoc);
    const pixiData = new pixiSpine.SkeletonBinary(attachmentLoader).readSkeletonData(roundTrippedBytes);
    const pixiSkeleton = new pixiSpine.Skeleton(pixiData);
    const pixiAnim = pixiData.findAnimation('fade');

    // Setup pose check
    evaluator.setToSetupPose();
    const setupSnap = evaluator.snapshot();
    assert.ok(Math.abs(setupSnap.slotAlphas[0] - 204 / 255) < 1e-6);
    assert.deepEqual(decodeRgba8888(packRgba8888(255, 0, 128, 51)).map((v) => Math.round(v * 255)), [255, 0, 128, 51]);

    for (const t of [0, 0.1, 0.25, 0.49, 0.5, 0.75, 0.8, 1.0]) {
      pixiSkeleton.setToSetupPose();
      pixiAnim.apply(pixiSkeleton, 0, t, false, [], 1, 0, 0);
      evaluator.setToSetupPose();
      evaluator.applyAnimation('fade', t, false);
      const snap = evaluator.snapshot();
      for (let s = 0; s < 2; s += 1) {
        const pc = pixiSkeleton.slots[s].color;
        const tc = snap.slotColors[s];
        assert.ok(Math.abs(pc.r - tc[0]) < 1e-5, `t=${t} slot=${s} R mismatch: ${pc.r} vs ${tc[0]}`);
        assert.ok(Math.abs(pc.g - tc[1]) < 1e-5, `t=${t} slot=${s} G mismatch: ${pc.g} vs ${tc[1]}`);
        assert.ok(Math.abs(pc.b - tc[2]) < 1e-5, `t=${t} slot=${s} B mismatch: ${pc.b} vs ${tc[2]}`);
        assert.ok(Math.abs(pc.a - snap.slotAlphas[s]) < 1e-5, `t=${t} slot=${s} A mismatch: ${pc.a} vs ${snap.slotAlphas[s]}`);
      }
      const pd = pixiSkeleton.slots[1].darkColor;
      const td = snap.slotDarkColors[1];
      assert.ok(pd && td);
      assert.ok(Math.abs(pd.r - td[0]) < 1e-5 && Math.abs(pd.g - td[1]) < 1e-5 && Math.abs(pd.b - td[2]) < 1e-5);
    }

    // 2. Cross-check slot RGBA parity across shipped `dist` templates containing `SLOT_COLOR` / `SLOT_TWO_COLOR` timelines.
    let colorTimelineFramesChecked = 0;
    for (const tpl of readDistCatalog().templates) {
      const skelFile = path.join(templateAssetRoot, tpl.templateId, tpl.version, ...tpl.runtimeSets[0].skeletonPath.split('/'));
      const bytes = new Uint8Array(fs.readFileSync(skelFile));
      const doc = readSkel(bytes);
      const ev = createSkeletonEvaluator(doc);
      const skData = new pixiSpine.SkeletonBinary(attachmentLoader).readSkeletonData(bytes);
      const skel = new pixiSpine.Skeleton(skData);
      for (const anim of doc.animations) {
        const hasColorTl = anim.slots.some((s) => s.timelines.some((tl) => tl.type === 1 || tl.type === 2));
        if (!hasColorTl) continue;
        const pAnim = skData.findAnimation(anim.name);
        const dur = skelAnimationDuration(anim);
        for (const frac of [0, 0.2, 0.5, 0.8, 1]) {
          const t = dur * frac;
          skel.setToSetupPose();
          pAnim.apply(skel, 0, t, false, [], 1, 0, 0);
          ev.setToSetupPose();
          ev.applyAnimation(anim.name, t, false);
          const snap = ev.snapshot();
          colorTimelineFramesChecked += 1;
          for (let s = 0; s < doc.slots.length; s += 1) {
            const diffA = Math.abs(Math.max(0, Math.min(1, skel.slots[s].color.a)) - snap.slotAlphas[s]);
            assert.ok(diffA < 1e-4, `${tpl.templateId} ${anim.name}@${t} slot ${s} alpha diff=${diffA}`);
          }
        }
      }
    }
    assert.ok(colorTimelineFramesChecked > 0, 'verified real dist template slot color timelines against Pixi');
  },

  canonicalTrackViewportYUpYDownRoundTripAndFramingContracts() {
    // Spine Y-up world box: x in [-80, 120] (w=200), y in [20, 270] (h=250) on 1024x1024 canvas with padding=62 (safe=900)
    const vp = viewportFromWorldBounds({ minX: -80, minY: 20, maxX: 120, maxY: 270 }, { width: 1024, height: 1024, padding: 62 });
    // Safe height = 900, height = 250 -> scale = min(900/200, 900/250) = 3.6
    assert.ok(Math.abs(vp.scale - 3.6) < 1e-9);
    assert.deepEqual(vp.worldToImage, [vp.scale, 0, 0, -vp.scale, vp.tx, vp.ty]);

    // Top of Spine world (wy = 270) maps to top padding `iy = 62`; bottom (wy = 20) maps to `iy = 1024 - 62 = 962`!
    const topPx = worldToImagePoint(vp, 20, 270);
    const botPx = worldToImagePoint(vp, 20, 20);
    assert.ok(Math.abs(topPx[0] - 512) < 1e-9 && Math.abs(topPx[1] - 62) < 1e-9);
    assert.ok(Math.abs(botPx[0] - 512) < 1e-9 && Math.abs(botPx[1] - 962) < 1e-9);

    for (const [wx, wy] of [[-80, 20], [120, 270], [0, 0], [-33.75, 184.125], [95.4, -12.8]]) {
      const [ix, iy] = worldToImagePoint(vp, wx, wy);
      assert.ok(Math.abs(ix - (vp.scale * wx + vp.tx)) < 1e-9);
      assert.ok(Math.abs(iy - (-vp.scale * wy + vp.ty)) < 1e-9);
      const [rwx, rwy] = imageToWorldPoint(vp, ix, iy);
      assert.ok(Math.hypot(rwx - wx, rwy - wy) < 1e-9, `round-trip drift at (${wx}, ${wy})`);
    }

    // Pixi Y-down `localBounds` <-> `CanonicalTrackViewport` round-trip
    const pixiBounds = viewportToPixiLocalBounds(vp);
    assert.ok(Math.abs(pixiBounds.x - (-80)) < 1e-9);
    assert.ok(Math.abs(pixiBounds.y - (-270)) < 1e-9);
    assert.ok(Math.abs(pixiBounds.width - 200) < 1e-9);
    assert.ok(Math.abs(pixiBounds.height - 250) < 1e-9);
    const vpFromPixi = viewportFromPixiCapture(pixiBounds, { width: 1024, height: 1024, padding: 62 });
    assert.ok(Math.abs(vpFromPixi.scale - vp.scale) < 1e-9);
    assert.ok(Math.abs(vpFromPixi.tx - vp.tx) < 1e-9);
    assert.ok(Math.abs(vpFromPixi.ty - vp.ty) < 1e-9);

    // `buildTrackCaptureSpec` / `guideSpec` 3 framing modes backward-compatibility check
    const sampleTpl = readDistCatalog().templates[0];
    const defaultSpec = buildTrackCaptureSpec(sampleTpl);
    assert.equal(defaultSpec.framing, 'full-skeleton');
    assert.equal('fixedLocalBounds' in defaultSpec, false, 'default full-skeleton guideSpec must not add fixedLocalBounds');

    const visibleSpec = buildTrackCaptureSpec(sampleTpl, { framing: 'visible-slots' });
    assert.equal(visibleSpec.framing, 'visible-slots');
    assert.equal('fixedLocalBounds' in visibleSpec, false);

    const fixedSpec = buildTrackCaptureSpec(sampleTpl, { trackViewport: vp });
    assert.equal(fixedSpec.framing, 'fixed-viewport');
    assert.deepEqual(fixedSpec.fixedLocalBounds, pixiBounds);
  },

  reverseDrawOrderSemiTransparentAndAdditiveEffectTransmittance() {
    // 4x4 pixel patch (16 pixels total), covered completely by overlapping layers.
    const allPixels = Int32Array.from({ length: 16 }, (_, i) => i);
    const fillAlpha = (a) => new Float32Array(16).fill(a);
    const fillRgb = (r, g, b) => {
      const out = new Uint8Array(16 * 3);
      for (let i = 0; i < 16; i += 1) {
        out[i * 3] = r;
        out[i * 3 + 1] = g;
        out[i * 3 + 2] = b;
      }
      return out;
    };

    // Case A: 30% normal-blend flame (`drawIndex = 1`, front) over 100% solid arm (`drawIndex = 0`, back).
    const resFlameOverArm = evaluateLayerStackTransmittance(
      [
        {
          slotIndex: 0,
          slotName: 'arm_slot',
          regionName: 'arm_tex',
          blendMode: 0, // normal
          pixels: allPixels,
          alphas: fillAlpha(1.0),
          rgbs: fillRgb(40, 100, 200),
        },
        {
          slotIndex: 1,
          slotName: 'flame_slot',
          regionName: 'flame_tex',
          blendMode: 0, // normal semi-transparent
          pixels: allPixels,
          alphas: fillAlpha(0.30),
          rgbs: fillRgb(240, 100, 0),
        },
      ],
      4,
      4,
      { compositeColor: true },
    );

    const flameVis = resFlameOverArm.regions.get('flame_tex');
    const armVis = resFlameOverArm.regions.get('arm_tex');
    assert.ok(flameVis && armVis);
    // Front 30% flame: T_front = 1.0 -> deltaC = 0.30 per pixel (visibleRatio = 1.0, sum = 4.8 > 0)
    // Back 100% arm:   T_front = 0.70 -> deltaC = 0.70 per pixel (visibleRatio = 0.70 > 0, sum = 11.2 > 0)
    assert.ok(flameVis.transmittedContributionSum > 0 && Math.abs(flameVis.visibleRatio - 1.0) < 1e-5);
    assert.ok(armVis.transmittedContributionSum > 0 && Math.abs(armVis.visibleRatio - 0.70) < 1e-5);

    // Back-to-front color composite check: `0.30 * (240, 100, 0) + 0.70 * (40, 100, 200) = (100, 100, 140)`
    const comp = resFlameOverArm.compositeImage;
    assert.ok(comp);
    assert.ok(Math.abs(comp.rgba[0] - 100) <= 1);
    assert.ok(Math.abs(comp.rgba[1] - 100) <= 1);
    assert.ok(Math.abs(comp.rgba[2] - 140) <= 1);
    assert.equal(comp.rgba[3], 255);

    // Case B: Additive (`blendMode = 1`) 100%-alpha glow in front of solid body MUST NOT zero `T_front`!
    const resAdditiveOverBody = evaluateLayerStackTransmittance(
      [
        {
          slotIndex: 0,
          regionName: 'torso_tex',
          blendMode: 0,
          pixels: allPixels,
          alphas: fillAlpha(1.0),
        },
        {
          slotIndex: 1,
          regionName: 'additive_glow',
          blendMode: 1, // additive
          pixels: allPixels,
          alphas: fillAlpha(1.0),
        },
      ],
      4,
      4,
    );
    assert.ok(Math.abs(resAdditiveOverBody.regions.get('additive_glow').effectCoverageRatio - 1.0) < 1e-5);
    assert.ok(
      Math.abs(resAdditiveOverBody.regions.get('torso_tex').visibleRatio - 1.0) < 1e-5,
      'additive foreground glow must not decrement T_front of solid body behind it',
    );

    // Case C: Shared texture across 2 slots (left shoe unoccluded, right shoe 50% occluded by foreground skirt)
    const halfOccluder = new Float32Array(16).fill(0.5);
    const leftPixels = Int32Array.from({ length: 8 }, (_, i) => i);
    const rightPixels = Int32Array.from({ length: 8 }, (_, i) => i + 8);
    const resShared = evaluateLayerStackTransmittance(
      [
        { slotIndex: 0, regionName: 'shared_shoe', blendMode: 0, pixels: rightPixels, alphas: new Float32Array(8).fill(1.0) },
        { slotIndex: 1, regionName: 'skirt_hem', blendMode: 0, pixels: rightPixels, alphas: halfOccluder.subarray(0, 8) },
        { slotIndex: 2, regionName: 'shared_shoe', blendMode: 0, pixels: leftPixels, alphas: new Float32Array(8).fill(1.0) },
      ],
      4,
      4,
    );
    const sharedShoe = resShared.regions.get('shared_shoe');
    assert.deepEqual(sharedShoe.mountedSlotIndices, [0, 2]);
    assert.ok(Math.abs(sharedShoe.visibleRatio - 0.75) < 1e-5, `expected aggregated ratio 0.75, got ${sharedShoe.visibleRatio}`);
    assert.ok(Math.abs(sharedShoe.maxSlotVisibleRatio - 1.0) < 1e-5);
  },

  staticAndSampledFiveTierVisibilityOn225YuJinAnd200DaoBing() {
    // 1. `225 于禁` (`custom-b78a865c4d47`): 56 `static_unreferenced` effects in atlas with 0 skin references.
    const yuJin = loadCustomTemplateFixture('custom-b78a865c4d47');
    if (yuJin) {
      const report = analyzeTemplateVisibility(yuJin.template, yuJin.doc, yuJin.loadOriginals());
      assert.equal(
        report.tierCounts.static_unreferenced,
        56,
        `expected 225 于禁 to have 56 static_unreferenced regions, got ${report.tierCounts.static_unreferenced}`,
      );
      for (const rName of report.byTier.static_unreferenced) {
        assert.equal(report.regions[rName].action, 'skip_generation');
      }
      process.stdout.write(`  [metrics] 225于禁 tierCounts=${JSON.stringify(report.tierCounts)}\n`);
    }

    // 2. `200 刀兵` (`custom-f0cf5b135f86`): `dao2` is in `doc.skins` on slot 23 (`dao4`), but 0 setup & 0 animation mounts -> `static_unmounted`.
    const daoBing = loadCustomTemplateFixture('custom-f0cf5b135f86');
    if (daoBing) {
      const report = analyzeTemplateVisibility(daoBing.template, daoBing.doc, daoBing.loadOriginals());
      assert.equal(report.regions.dao2?.tier, 'static_unmounted', `expected dao2 to be static_unmounted, got ${report.regions.dao2?.tier}`);
      assert.equal(report.regions.dao2?.action, 'skip_generation');
      assert.equal(report.regions.dao1?.tier, 'visible_resident', `expected dao1 to be visible_resident, got ${report.regions.dao1?.tier}`);
      process.stdout.write(`  [metrics] 200刀兵 dao1=${report.regions.dao1.tier}, dao2=${report.regions.dao2.tier}\n`);
    }

    // 3. Deterministic verification of `sampled_transparent` (`alpha <= 0.02` -> `preserve_original`) and `sampled_occluded` (`preserve_or_harmonize`).
    const baseLoaded = loadDistTemplate(readDistCatalog().templates[0].templateId);
    const synDoc = {
      hash: 'vis5tier',
      version: '3.8.75',
      x: -50,
      y: -50,
      width: 100,
      height: 100,
      nonessential: null,
      strings: [],
      bones: [{ name: 'root', parent: -1, rotation: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, length: 0, transformMode: 0, skinRequired: false, color: null }],
      slots: [],
      ik: [],
      transform: [],
      paths: [],
      skins: [{ isDefault: true, name: 0, bones: [], ik: [], transform: [], path: [], slots: [] }],
      events: [],
      animations: [{ name: 'idle', slots: [], bones: [], ik: [], transform: [], paths: [], deform: [], drawOrder: [], events: [] }],
    };
    const rOccluded = internString(synDoc, 'back_occluded');
    const rFront = internString(synDoc, 'front_shield');
    const rGhost = internString(synDoc, 'ghost_alpha01');
    const rUnmounted = internString(synDoc, 'spare_blade');
    synDoc.slots.push(
      { name: 's_back', bone: 0, color: packRgba8888(255, 255, 255, 255), darkColor: -1, attachment: rOccluded, blendMode: 0 },
      { name: 's_front', bone: 0, color: packRgba8888(255, 255, 255, 255), darkColor: -1, attachment: rFront, blendMode: 0 },
      { name: 's_ghost', bone: 0, color: packRgba8888(255, 255, 255, 3), darkColor: -1, attachment: rGhost, blendMode: 0 }, // 3/255 = 0.0117 <= 0.02
      { name: 's_spare', bone: 0, color: packRgba8888(255, 255, 255, 255), darkColor: -1, attachment: 0, blendMode: 0 },
    );
    const makeQuad = (strRef, size) => ({
      type: 'region',
      name: strRef,
      path: strRef,
      rotation: 0,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      width: size,
      height: size,
      color: packRgba8888(255, 255, 255, 255),
    });
    synDoc.skins[0].slots.push(
      { slot: 0, entries: [{ key: rOccluded, attachment: makeQuad(rOccluded, 40) }] }, // smaller quad completely behind 80x80 front_shield
      { slot: 1, entries: [{ key: rFront, attachment: makeQuad(rFront, 80) }] },
      { slot: 2, entries: [{ key: rGhost, attachment: makeQuad(rGhost, 60) }] },
      { slot: 3, entries: [{ key: rUnmounted, attachment: makeQuad(rUnmounted, 50) }] },
    );
    const fakeRegion = baseLoaded.template.runtimeSets[0].parts[0].region;
    const synTpl = {
      ...baseLoaded.template,
      templateId: 'syn-5tier',
      runtimeSets: [
        {
          ...baseLoaded.template.runtimeSets[0],
          animations: [{ name: 'idle', durationMicros: 1_000_000 }],
          parts: ['unref_fx', 'spare_blade', 'ghost_alpha01', 'back_occluded', 'front_shield'].map((name) => ({
            originalPartId: name,
            regionName: name,
            originalRelativePath: null,
            region: { ...fakeRegion, name },
            attachmentUses: [],
          })),
        },
      ],
    };
    const solidTex = createImage(32, 32, [255, 255, 255, 255]);
    const synOriginals = new Map([
      ['unref_fx', solidTex],
      ['spare_blade', solidTex],
      ['ghost_alpha01', solidTex],
      ['back_occluded', solidTex],
      ['front_shield', solidTex],
    ]);
    const synReport = analyzeTemplateVisibility(synTpl, synDoc, synOriginals);
    assert.equal(synReport.regions.unref_fx.tier, 'static_unreferenced');
    assert.equal(synReport.regions.spare_blade.tier, 'static_unmounted');
    assert.equal(synReport.regions.ghost_alpha01.tier, 'sampled_transparent');
    assert.equal(synReport.regions.ghost_alpha01.action, 'preserve_original');
    assert.equal(synReport.regions.back_occluded.tier, 'sampled_occluded');
    assert.equal(synReport.regions.back_occluded.action, 'preserve_or_harmonize');
    assert.equal(synReport.regions.front_shield.tier, 'visible_resident');
    assert.equal(synReport.regions.front_shield.action, 'generate_or_complete');
  },

  simaYi502ProtagonistVisibleSlotsFramingFloatingMannequinAndKlFa6Reveal() {
    const simaYi = loadCustomTemplateFixture('custom-c512e00e16e6');
    assert.ok(simaYi, 'expected 502 魔神司马懿 (custom-c512e00e16e6) in assets/templates');
    const originals = simaYi.loadOriginals();
    const profile = simaYi.template.custom?.rigProfile ?? buildTemplateRigProfile({ template: simaYi.template, doc: simaYi.doc });

    // 1. Protagonist slot isolation (`protagonistHiddenSlots` / `protagonistVisibleSlots`)
    const hiddenSlots = protagonistHiddenSlots(simaYi.template, simaYi.doc, profile);
    const visibleSlots = protagonistVisibleSlots(simaYi.template, simaYi.doc, profile);
    // All 40 phantom subtree slots (0..39, including slots 10..16 phantom ribbons/sleeves/back-hair under bone196) + weapon slots 43,44 must be hidden!
    for (let s = 0; s <= 39; s += 1) {
      assert.ok(hiddenSlots.includes(s), `expected phantom subtree slot ${s} (${simaYi.doc.slots[s].name}) to be hidden in protagonist track`);
    }
    assert.ok(hiddenSlots.includes(43) && hiddenSlots.includes(44), 'expected weapon slots 43 & 44 to be hidden in protagonist track');
    assert.ok(visibleSlots.length >= 25, `expected >= 25 protagonist slots, got ${visibleSlots.length}`);

    // 2. Protagonist `visible-slots` framing occupies >= 75% of safe canvas height (`1024 - 2*48 = 928px`)
    const canvasSize = 1024;
    const padding = 48;
    const safeHeight = canvasSize - padding * 2;
    const idlePose = evaluateAnimationPose(simaYi.doc, profile.idleAnimation, profile.idleReferenceTime);
    const trackVp = computeVisibleSlotsViewport(simaYi.doc, idlePose, visibleSlots, canvasSize, padding, originals);
    const protagonistTrackHeightShare = (trackVp.worldBounds.height * trackVp.scale) / safeHeight;
    assert.ok(
      protagonistTrackHeightShare >= 0.75,
      `expected 502 protagonist visible-slots viewport height share >= 0.75, got ${protagonistTrackHeightShare.toFixed(3)}`,
    );

    // Textured CPU PoseFrame with `framing: 'visible-slots'`
    const { frame: isolatedPoseFrame } = buildRigPoseFrame(simaYi.template, simaYi.doc, originals, {
      rigProfile: profile,
      canvasSize,
      padding,
      framing: 'visible-slots',
    });
    const poseBounds = measureNonBackgroundBounds(isolatedPoseFrame.guide, null);
    assert.ok(poseBounds, 'isolated protagonist PoseFrame has opaque pixels');
    const posePixelHeightShare = poseBounds.height / safeHeight;
    assert.ok(
      posePixelHeightShare >= 0.75,
      `expected 502 isolated textured protagonist pixel height share >= 0.75, got ${posePixelHeightShare.toFixed(3)}`,
    );

    // 3. Floating/airborne mannequin posture (`isFloating === true`, `groundLineDrawn === false`, bent-knee airborne feet)
    const { guide: mannequinImg, viewport: mannequinVp, groundLineDrawn } = renderRigMannequinGuide(
      simaYi.template,
      simaYi.doc,
      {
        rigProfile: profile,
        canvasSize,
        padding,
        framing: 'visible-slots',
        backgroundHex: STUDIO_MID_GRAY_HEX,
        originals,
      },
    );
    assert.equal(mannequinVp.isFloating, true, 'expected 502 魔神司马懿 to be detected as floating/airborne posture');
    assert.equal(groundLineDrawn, false, 'expected artificial ground baseline tick to be suppressed on floating 502 mannequin');
    assert.ok(
      Math.abs(mannequinVp.joints.lAnkle[1] - mannequinVp.joints.rAnkle[1]) >= 25,
      'expected bent-knee airborne ankle vertical asymmetry to be preserved in screen space',
    );
    // Compare against legacy full-skeleton framing where phantom bloated bounds and shrank protagonist to ~36%!
    const legacyFullMannequin = renderRigMannequinGuide(simaYi.template, simaYi.doc, {
      rigProfile: profile,
      canvasSize,
      padding,
      framing: 'full-skeleton',
      backgroundHex: STUDIO_MID_GRAY_HEX,
      originals,
    });
    const legacyMannequinBounds = measureNonBackgroundBounds(legacyFullMannequin.guide, [128, 128, 128], 3);
    assert.ok(legacyMannequinBounds);

    const mannequinBounds = measureNonBackgroundBounds(mannequinImg, [128, 128, 128], 3);
    assert.ok(mannequinBounds);
    const mannequinHeightShare = mannequinBounds.height / safeHeight;
    assert.ok(
      Math.abs(mannequinVp.scale - trackVp.scale) < 1e-6,
      `expected 1:1 scale parity between CanonicalTrackViewport (${trackVp.scale}) and RigViewport (${mannequinVp.scale})`,
    );
    assert.ok(
      mannequinBounds.height > legacyMannequinBounds.height * 2.0 && mannequinHeightShare >= 0.60,
      `expected 502 visible-slots bare mannequin (${mannequinHeightShare.toFixed(3)}) > 2x full-skeleton (${(legacyMannequinBounds.height / safeHeight).toFixed(3)}) with crown headroom`,
    );

    // Contrast against grounded standing templates (`主角召唤（白色）` & `217双刀兵`): `isFloating === false` and `groundLineDrawn === true`!
    const groundedSummon = loadCustomTemplateFixture('custom-434e68bab274');
    if (groundedSummon) {
      const gProf = groundedSummon.template.custom?.rigProfile
        ?? buildTemplateRigProfile({ template: groundedSummon.template, doc: groundedSummon.doc });
      const gRender = renderRigMannequinGuide(groundedSummon.template, groundedSummon.doc, { rigProfile: gProf });
      assert.equal(gRender.viewport.isFloating, false, '主角召唤（白色） idle must remain grounded standing (not floating)');
      assert.equal(gRender.groundLineDrawn, true, 'grounded standing rig must draw ground baseline');
    } else {
      const distGrounded = loadDistTemplate('217双刀兵');
      const gDoc = readSkel(distGrounded.readBytes(distGrounded.runtime.skeletonPath));
      const gProf = buildTemplateRigProfile({ template: distGrounded.template, doc: gDoc });
      assert.equal(isFloatingRigPosture(gDoc, gProf, computeRigViewport(distGrounded.template, gDoc, gProf).bones), false);
    }

    // 4. `kl_fa6` reverse-DrawOrder visibility: `0%` in `idle@0s` vs `> 30%` (`~39%`) in `hit@0.496s`!
    const idleFrameVis = evaluatePoseFrameVisibility(simaYi.doc, idlePose, originals, { rasterSize: 512 });
    const hitPose = evaluateAnimationPose(simaYi.doc, 'hit', 0.496);
    const hitFrameVis = evaluatePoseFrameVisibility(simaYi.doc, hitPose, originals, { rasterSize: 512 });
    const klFa6Idle = idleFrameVis.regions.get('kl_fa6')?.visibleRatio ?? 0;
    const klFa6Hit = hitFrameVis.regions.get('kl_fa6')?.visibleRatio ?? 0;
    assert.equal(klFa6Idle, 0, `expected kl_fa6 visibility in idle@0s to be 0%, got ${klFa6Idle}`);
    assert.ok(klFa6Hit > 0.30, `expected kl_fa6 visibility in hit@0.496s > 30%, got ${(klFa6Hit * 100).toFixed(2)}%`);

    const fullReport = analyzeTemplateVisibility(simaYi.template, simaYi.doc, originals);
    const klFa6Profile = fullReport.regions.kl_fa6;
    assert.ok(klFa6Profile);
    assert.equal(klFa6Profile.idleVisibility, 0);
    assert.ok(klFa6Profile.maxVisibility > 0.30, `expected kl_fa6 multi-anim maxVisibility > 0.30, got ${klFa6Profile.maxVisibility}`);
    assert.equal(klFa6Profile.tier, 'visible_intermittent');
    assert.ok(klFa6Profile.activeAnimations.includes('hit'));

    process.stdout.write(
      `  [metrics] 502魔神司马懿 protagonistHeightShare=${(posePixelHeightShare * 100).toFixed(1)}% `
      + `(mannequin=${(mannequinHeightShare * 100).toFixed(1)}%, floating=${mannequinVp.isFloating}, groundLine=${groundLineDrawn}), `
      + `kl_fa6 idle=${(klFa6Idle * 100).toFixed(1)}% -> hit@0.496s=${(klFa6Hit * 100).toFixed(1)}%\n`,
    );
  },
});
