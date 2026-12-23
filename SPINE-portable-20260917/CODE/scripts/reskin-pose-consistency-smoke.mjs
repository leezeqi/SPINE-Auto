#!/usr/bin/env node
// Smoke tests for Tier 2 pose-consistency guard:
// buildPoseReferenceContext, clampPartToPoseSilhouette, blendVisiblePosePixels, auditIdleAgainstPose.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { freePlacement } from '../src/modules/reskin/core/freePart.ts';
import { layInto } from '../src/modules/reskin/core/headPicture.ts';
import { cloneImage, createImage } from '../src/modules/reskin/core/image.ts';
import {
  auditIdleAgainstPose,
  blendVisiblePosePixels,
  buildPoseReferenceContext,
  clampPartToPoseSilhouette,
} from '../src/modules/reskin/core/poseConsistency.ts';
import { resizeRgba } from '../src/modules/reskin/core/resample.ts';
import { SHARP_SCALE } from '../src/modules/reskin/core/sharpOutput.ts';
import { weaponSlots } from '../src/modules/reskin/core/weaponSkeleton.ts';
import { renderIdle } from './reskin-pose-render.mjs';
import { codeRoot, loadDistTemplate, makeImage, runTests } from './reskin-test-lib.mjs';

const BG = [33, 217, 33];

/**
 * Builds a minimal self-contained synthetic Spine character in a 256×256 guide frame:
 * - Slot 0 (`arm`): back layer, x=[50..110), y=[80..180) — overlaps behind `torso` on x=[90..110) (occluded joint!).
 * - Slot 1 (`torso`): front layer, x=[90..170), y=[70..200) — occludes `arm`'s right 20px.
 * - Slot 2 (`head`): front layer, x=[105..155), y=[20..70) — marked as head kind.
 * - Slot 3 (`trim`, use 1) & Slot 4 (`trim`, use 2): shared region drawn at two separate spots on the torso.
 */
function makeSyntheticFixture({ poseScale = 1, poseDx = 0, poseDy = 0, highResPose = 1, transparentBg = false, poseColor } = {}) {
  const gw = 256, gh = 256;
  const parts = [
    { name: 'arm', kind: 'body', x: 50, y: 80, w: 60, h: 100, color: [160, 120, 80] },
    { name: 'torso', kind: 'body', x: 90, y: 70, w: 80, h: 130, color: [90, 110, 170] },
    { name: 'head', kind: 'head', x: 105, y: 20, w: 50, h: 50, color: [235, 195, 165] },
    { name: 'trim', kind: 'body', x: 100, y: 90, w: 20, h: 20, color: [210, 180, 60] },
    { name: 'trim', kind: 'body', x: 140, y: 90, w: 20, h: 20, color: [210, 180, 60], duplicate: true },
  ];

  // Spine string table: 1-based ref indices (0 = null).
  const strings = ['arm', 'torso', 'head', 'trim', 'root', 'default', 'idle'];
  const strRef = (s) => strings.indexOf(s) + 1;

  // World coordinates match guide coordinates directly with y-flipped (worldY = gh - guideY),
  // worldToImage: gx = wx, gy = gh - wy => [1, 0, 0, -1, 0, gh].
  const worldToImage = [1, 0, 0, -1, 0, gh];
  const bones = [
    { a: 1, b: 0, c: 0, d: 1, worldX: 0, worldY: 0 },
    { a: 1, b: 0, c: 0, d: 1, worldX: 0, worldY: 0 },
  ];
  const docSlots = parts.map((p, i) => ({
    name: `${p.name}_${i}`,
    bone: p.kind === 'head' ? 1 : 0,
    color: 0xffffffff,
    darkColor: -1,
    attachment: strRef(p.name),
    blendMode: 0,
  }));
  const skinSlots = parts.map((p, i) => ({
    slot: i,
    entries: [{
      key: strRef(p.name),
      attachment: {
        type: 'region',
        name: strRef(p.name),
        path: strRef(p.name),
        rotation: 0,
        x: p.x + p.w / 2,
        y: gh - (p.y + p.h / 2),
        scaleX: 1,
        scaleY: 1,
        width: p.w,
        height: p.h,
        color: 0xffffffff,
      },
    }],
  }));

  const doc = {
    hash: 'synthetic',
    version: '3.8.75',
    x: 0, y: 0, width: gw, height: gh,
    nonessential: false,
    strings,
    bones: [
      { name: 'root', parent: -1, rotation: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, length: 0, transformMode: 0, skinRequired: false },
      { name: 'head_bone', parent: 0, rotation: 0, x: 0, y: 0, scaleX: 1, scaleY: 1, shearX: 0, shearY: 0, length: 0, transformMode: 0, skinRequired: false },
    ],
    slots: docSlots,
    ik: [], transform: [], path: [],
    skins: [{ name: 'default', bones: [], ik: [], transform: [], path: [], slots: skinSlots }],
    events: [],
    animations: [{ name: 'idle', slots: [], bones: [], ik: [], transform: [], path: [], deform: [], drawOrder: [], events: [] }],
  };

  const uniqueParts = parts.filter((p) => !p.duplicate);
  const kinds = Object.fromEntries(uniqueParts.map((p) => [p.name, p.kind]));
  const template = {
    templateId: 'custom:pose-consistency-synthetic',
    version: 'v1',
    custom: {
      name: 'synthetic',
      faces: 'right',
      idleAnimation: 'idle',
      kinds,
      selfCheck: { ok: true, maxAlphaDelta: 0, maxRgbDelta: 0, failedRegions: [] },
      weapon: { ok: false, reason: 'no-weapon' },
    },
    files: [],
    runtimeSets: [{
      runtimeSetId: 'r1',
      animations: [{ name: 'idle' }],
      pages: [{ pageName: 'p.png', relativePath: 'p.png' }],
      parts: uniqueParts.map((p) => ({
        regionName: p.name,
        region: {
          name: p.name, pageName: 'p.png', x: 0, y: 0,
          width: p.w, height: p.h, packedWidth: p.w, packedHeight: p.h,
          originalWidth: p.w, originalHeight: p.h, offsetX: 0, offsetY: 0, textureRotate: 0,
        },
        originalRelativePath: null,
        attachmentUses: [],
      })),
    }],
  };

  const originals = new Map(uniqueParts.map((p) => [
    p.name,
    makeImage(p.w, p.h, () => [...p.color, 255]),
  ]));

  const guide = createImage(gw, gh);
  const slotAt = new Uint16Array(gw * gh);
  parts.forEach((p, slotIndex) => {
    for (let y = p.y; y < p.y + p.h; y += 1) {
      for (let x = p.x; x < p.x + p.w; x += 1) {
        const at = y * gw + x;
        guide.rgba.set([...p.color, 255], at * 4);
        slotAt[at] = slotIndex + 1;
      }
    }
  });

  const frame = {
    guide,
    slotAt,
    active: parts.map((p, slot) => ({ slot, attachment: p.name })),
    bones,
    worldToImage,
    animation: 'idle',
  };

  // Build pose image (optionally scaled, shifted, high-res, or transparent background).
  const pw = gw * highResPose, ph = gh * highResPose;
  const cx = 110, cy = 110;
  const pose = createImage(pw, ph, transparentBg ? [0, 0, 0, 0] : [...BG, 255]);
  for (let py = 0; py < ph; py += 1) {
    for (let px = 0; px < pw; px += 1) {
      const gx = ((px + 0.5) / highResPose - cx - poseDx) / poseScale + cx;
      const gy = ((py + 0.5) / highResPose - cy - poseDy) / poseScale + cy;
      const ix = Math.floor(gx), iy = Math.floor(gy);
      if (ix < 0 || iy < 0 || ix >= gw || iy >= gh) continue;
      const s = slotAt[iy * gw + ix];
      if (!s) continue;
      const rgb = poseColor
        ? poseColor(px, py, gx, gy, s)
        : [parts[s - 1].color[2], parts[s - 1].color[0], parts[s - 1].color[1]];
      pose.rgba.set([...rgb, 255], (py * pw + px) * 4);
    }
  }

  return { template, doc, frame, originals, pose, parts };
}

await runTests({
  buildPoseReferenceContextValidatesAspectAlignmentAndBackgrounds() {
    const f = makeSyntheticFixture();
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null, 'matching solid-background pose builds context');
    assert.ok(ctx.alignment.matched >= 0.98, `matched=${ctx.alignment.matched}`);
    assert.equal(ctx.mapsByRegion.get('trim')?.length, 2, 'multi-use region keeps both PoseMaps');

    // Mismatched aspect ratio -> null
    const widePose = createImage(400, 200, [...BG, 255]);
    assert.equal(buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: widePose, originals: f.originals }), null, 'aspect mismatch returns null');

    // Empty background pose -> null
    const emptyPose = createImage(256, 256, [...BG, 255]);
    assert.equal(buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: emptyPose, originals: f.originals }), null, 'empty pose returns null');

    // Framed/solid garbage pose -> null
    const framedPose = createImage(256, 256, [240, 240, 240, 255]);
    for (let y = 12; y < 244; y += 1) for (let x = 12; x < 244; x += 1) framedPose.rgba.set([...BG, 255], (y * 256 + x) * 4);
    assert.ok(buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: framedPose, originals: f.originals }) === null, 'framed pose returns null');

    // Transparent-background pose (with dark interior pixels that must NOT be eaten as background!)
    const fTrans = makeSyntheticFixture({ transparentBg: true, poseColor: () => [18, 18, 22] });
    const ctxTrans = buildPoseReferenceContext({ template: fTrans.template, doc: fTrans.doc, frame: fTrans.frame, pose: fTrans.pose, originals: fTrans.originals });
    assert.ok(ctxTrans !== null && ctxTrans.alignment.matched >= 0.98, 'transparent-bg dark-ink pose builds cleanly');

    // Shifted + scaled pose aligns accurately
    const fShift = makeSyntheticFixture({ poseScale: 1.06, poseDx: 10, poseDy: -8 });
    const ctxShift = buildPoseReferenceContext({ template: fShift.template, doc: fShift.doc, frame: fShift.frame, pose: fShift.pose, originals: fShift.originals });
    assert.ok(ctxShift !== null && ctxShift.alignment.matched >= 0.95, `shifted/scaled pose matched=${ctxShift?.alignment.matched}`);
  },

  clampRemovesHallucinatedBlobsAndPreservesOccludedJointOverlap() {
    const f = makeSyntheticFixture();
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null);

    // `arm` original is 60×100 sitting at guide x=[50..110), y=[80..180).
    // Give it 30px padding on all sides: placement { width: 120, height: 160, offsetX: -30, offsetY: -30 }.
    // - Guide x=[90..110) (part local u=[40..60), img x=[70..90)) is OCCLUDED behind `torso` in frame.slotAt!
    // - Part local u=[-25..0) (img x=[5..30), guide x=[25..50)) is a huge HALLUCINATED BLOB sticking 25px left of pose!
    const placement = { width: 120, height: 160, offsetX: -30, offsetY: -30 };
    const img = createImage(placement.width, placement.height);
    // Paint valid arm (including occluded joint x=70..90) + hallucinated left blob (x=5..30, y=50..110).
    for (let y = 30; y < 130; y += 1) {
      for (let x = 30; x < 90; x += 1) img.rgba.set([180, 70, 90, 255], (y * placement.width + x) * 4);
    }
    for (let y = 50; y < 110; y += 1) {
      for (let x = 5; x < 30; x += 1) img.rgba.set([220, 40, 200, 255], (y * placement.width + x) * 4);
    }
    const snapshot = img.rgba.slice();

    const clamped = clampPartToPoseSilhouette({ image: img, placement, regionName: 'arm', ctx, tolerancePx: 3, featherPx: 2 });
    // Input image must never be mutated.
    assert.deepEqual(img.rgba, snapshot, 'input image is not mutated');
    assert.ok(clamped.trimmedPixels > 1000, `trimmedPixels=${clamped.trimmedPixels} should remove blob`);
    assert.ok(clamped.totalOpaque > clamped.trimmedPixels);

    // 1) Far outside hallucinated blob (x=10, y=80 -> 20px outside pose) is completely erased.
    assert.equal(clamped.image.rgba[(80 * placement.width + 10) * 4 + 3], 0, 'far hallucinated blob is erased');
    // 2) Smooth feather at ~4px outside pose (guide x=46 -> img x=26, y=80) is soft (0 < alpha < 255).
    const featherAlpha = clamped.image.rgba[(80 * placement.width + 26) * 4 + 3];
    assert.ok(featherAlpha > 0 && featherAlpha < 255, `feather alpha=${featherAlpha} is smoothly ramped`);
    // 3) Visible interior of arm (x=45, y=80) is 100% untouched.
    assert.deepEqual([...clamped.image.rgba.subarray((80 * placement.width + 45) * 4, (80 * placement.width + 45) * 4 + 4)], [180, 70, 90, 255]);
    // 4) Occluded joint overlap behind `torso` (x=80, y=80 -> guide x=100, slotAt=torso!) is 100% preserved!
    for (let y = 30; y < 130; y += 1) {
      for (let x = 70; x < 90; x += 1) {
        const idx = (y * placement.width + x) * 4;
        assert.deepEqual(
          [...clamped.image.rgba.subarray(idx, idx + 4)],
          [180, 70, 90, 255],
          `occluded joint pixel (${x},${y}) must remain 100% untouched`,
        );
      }
    }
  },

  clampWorksAt2xSharpScaleMultiUseAndSafetyGuards() {
    const f = makeSyntheticFixture();
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null);

    // 1) 2× SHARP_SCALE test on `arm`: image is 2× placement dimensions.
    const placement = { width: 120, height: 160, offsetX: -30, offsetY: -30 };
    const img2x = createImage(placement.width * SHARP_SCALE, placement.height * SHARP_SCALE);
    for (let y = 60; y < 260; y += 1) {
      for (let x = 60; x < 180; x += 1) img2x.rgba.set([180, 70, 90, 255], (y * img2x.width + x) * 4);
    }
    for (let y = 100; y < 220; y += 1) {
      for (let x = 10; x < 60; x += 1) img2x.rgba.set([220, 40, 200, 255], (y * img2x.width + x) * 4);
    }
    const clamped2x = clampPartToPoseSilhouette({ image: img2x, placement, regionName: 'arm', ctx });
    assert.ok(clamped2x.trimmedPixels > 4000, `2× trimmedPixels=${clamped2x.trimmedPixels}`);
    assert.equal(clamped2x.image.rgba[(160 * img2x.width + 20) * 4 + 3], 0, '2× outside blob removed');
    assert.equal(clamped2x.image.rgba[(160 * img2x.width + 160) * 4 + 3], 255, '2× occluded joint preserved');
    // Check monotonic feather across 2× subpixels spanning the 2.75..5.25 guide px band (img2x x=55..50).
    const alphas = [55, 54, 53, 52, 51, 50].map((x) => clamped2x.image.rgba[(160 * img2x.width + x) * 4 + 3]);
    for (let i = 1; i < alphas.length; i += 1) {
      assert.ok(alphas[i] <= alphas[i - 1], `2× feather must decrease monotonically: ${alphas.join(',')}`);
    }
    assert.ok(alphas[0] === 255 && alphas.at(-1) === 0 && alphas.some((a) => a > 0 && a < 255), `2× feather spans 255..0 cleanly: ${alphas.join(',')}`);

    // 2) Multi-use `trim` region (slot 3 at x=100..120, slot 4 at x=140..160; torso ends at x=170).
    // Expand `trim` box rightward by +35px: local u=20..40 lands at guide x=120..140 on slot 3 (INSIDE torso!)
    // AND at guide x=160..180 on slot 4 (partially OUTSIDE torso!).
    // Because slot 3 keeps u=20..40 inside `drawn`, those pixels MUST stay untouched!
    // Meanwhile local u=75..85 lands at guide x=175..185 (outside) on slot 3 AND x=215..225 (outside) on slot 4 -> trimmed!
    const trimPlace = { width: 110, height: 20, offsetX: 0, offsetY: 0 };
    const trimImg = makeImage(110, 20, () => [210, 180, 60, 255]);
    const trimClamped = clampPartToPoseSilhouette({ image: trimImg, placement: trimPlace, regionName: 'trim', ctx });
    assert.equal(trimClamped.image.rgba[(10 * 110 + 35) * 4 + 3], 255, 'multi-use pixel inside ANY active use is kept');
    assert.equal(trimClamped.image.rgba[(10 * 110 + 82) * 4 + 3], 0, 'multi-use pixel outside ALL active uses is trimmed');

    // 3) Safety guard A: non-idle / unknown region returns untouched with trimmedPixels=0.
    const nonIdle = clampPartToPoseSilhouette({ image: trimImg, placement: trimPlace, regionName: 'non_idle_swap', ctx });
    assert.equal(nonIdle.trimmedPixels, 0);
    assert.equal(nonIdle.image, trimImg, 'missing PoseMap returns original reference untouched');

    // 4) Safety guard B: >92% wipe guard returns original untouched (simulates severe limb misalignment).
    const misalignedPlace = { width: 40, height: 40, offsetX: -120, offsetY: 0 };
    const misalignedImg = makeImage(40, 40, () => [200, 100, 50, 255]);
    const guarded = clampPartToPoseSilhouette({ image: misalignedImg, placement: misalignedPlace, regionName: 'arm', ctx });
    assert.equal(guarded.trimmedPixels, 0, '>92% wipe triggers safety guard');
    assert.equal(guarded.image, misalignedImg, 'safety guard returns original image untouched');
  },

  softClampPreservesClothRootsAndBridgesWhileTrimmingFarOutliers() {
    const f = makeSyntheticFixture();
    // Add a detached outer ribbon piece in pose at guide x=[12..24), y=[110..150) — separated from `arm` (x=50) by a 26px gap!
    for (let y = 110; y < 150; y += 1) {
      for (let x = 12; x < 24; x += 1) f.pose.rgba.set([160, 60, 180, 255], (y * 256 + x) * 4);
    }
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null);

    // `arm` sits at guide x=[50..110), y=[80..180). Give placement covering guide x=[0..110), y=[80..180).
    const placement = { width: 110, height: 100, offsetX: -50, offsetY: 0 };
    const img = createImage(110, 100);
    // Paint: (a) valid body x=50..100, (b) outer ribbon x=12..24, (c) AI-reconstructed waist bridge x=24..50 (y=120..140),
    // (d) 8px soft edge rounding x=42..50 (y=85..100), and (e) far-outer hallucinated spike x=0..1 (guide x=0..1, 12px past ribbon tip!).
    for (let y = 0; y < 100; y += 1) for (let x = 50; x < 100; x += 1) img.rgba.set([140, 70, 170, 255], (y * 110 + x) * 4);
    for (let y = 30; y < 70; y += 1) for (let x = 12; x < 24; x += 1) img.rgba.set([140, 70, 170, 255], (y * 110 + x) * 4);
    for (let y = 40; y < 60; y += 1) for (let x = 24; x < 50; x += 1) img.rgba.set([140, 70, 170, 255], (y * 110 + x) * 4);
    for (let y = 5; y < 20; y += 1) for (let x = 42; x < 50; x += 1) img.rgba.set([140, 70, 170, 255], (y * 110 + x) * 4);
    // Far hallucination sticking 25px ABOVE & LEFT of the arm/ribbon into empty air (x=2..10, y=5..20 -> dist > 20px, nothing beyond it).
    for (let y = 5; y < 20; y += 1) for (let x = 2; x < 10; x += 1) img.rgba.set([230, 30, 190, 255], (y * 110 + x) * 4);

    // Both strict AND soft clamp now universally protect the mid-part connecting bridge (x=37, y=50) from being sliced
    // into 2 floating disconnected shards, while strict clamp STILL trims the 7px outer rim (x=43, y=12) and detached far blob!
    const strict = clampPartToPoseSilhouette({ image: img, placement, regionName: 'arm', ctx });
    assert.equal(strict.image.rgba[(50 * 110 + 37) * 4 + 3], 255, 'strict clamp preserves mid-part bridge instead of shattering into 2 disconnected shards');
    assert.equal(strict.image.rgba[(12 * 110 + 43) * 4 + 3], 0, 'strict clamp trims 7px exterior rim bloat');
    assert.equal(strict.image.rgba[(12 * 110 + 5) * 4 + 3], 0, 'strict clamp trims detached far outer blob');

    // Soft clamp preserves BOTH the 8px rim (<= 10px) AND the AI-completed waist root bridge (x=37, y=50),
    // while STILL trimming the far hallucinated outer blob (x=5, y=12)!
    const soft = clampPartToPoseSilhouette({ image: img, placement, regionName: 'arm', ctx, softClampRegions: new Set(['arm']) });
    assert.equal(soft.image.rgba[(50 * 110 + 37) * 4 + 3], 255, 'soft clamp preserves AI-completed waist-root bridge between ribbon and body');
    assert.equal(soft.image.rgba[(12 * 110 + 43) * 4 + 3], 255, 'soft clamp preserves 7px edge rounding within softTolerancePx=10');
    assert.equal(soft.image.rgba[(12 * 110 + 5) * 4 + 3], 0, 'soft clamp still trims far hallucinated outer blob');
  },

  clampProtectsJointAnchorsRestoresConcaveGougesAndAlignPoseResistsScaleCollapse() {
    // 1. Joint anchors (hands/feet) are NEVER sliced by pose silhouette clamping, even when shifted off the template pose.
    const f = makeSyntheticFixture();
    // Add a joint-anchor hand (`kind: 'limb'`) sitting at guide x=[30..60), y=[80..110), partially outside pose!
    const handTemplate = {
      ...f.template,
      custom: { ...f.template.custom, kinds: { ...f.template.custom.kinds, arm: 'limb' } },
    };
    const handCtx = buildPoseReferenceContext({ template: handTemplate, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(handCtx !== null);
    const handPlace = { width: 120, height: 160, offsetX: -30, offsetY: -30 };
    const handImg = createImage(120, 160);
    for (let y = 30; y < 130; y += 1) for (let x = 5; x < 90; x += 1) handImg.rgba.set([240, 210, 195, 255], (y * 120 + x) * 4);
    const handClamped = clampPartToPoseSilhouette({ image: handImg, placement: handPlace, regionName: 'arm', ctx: handCtx });
    assert.equal(handClamped.trimmedPixels, 0, 'joint anchor hand/foot is never amputated by pose clamping');
    assert.equal(handClamped.image, handImg, 'joint anchor returns untouched image reference');

    // 2. Concave mid-part gouge guard: when a narrow empty gap in the pose bites deeply into the middle of a curved
    //    garment/sleeve (leaving a thin bridge on one side so component count stays 1), opposing surviving walls restore
    //    the gouge while STILL trimming an exterior bloat spike!
    const gougePose = cloneImage(f.pose);
    // Carve an empty pose notch into the middle-left of `arm` (guide x=[50..85), y=[115..145)) while keeping arm top/bottom/right solid!
    for (let y = 115; y < 145; y += 1) for (let x = 50; x < 85; x += 1) gougePose.rgba.set([...BG, 255], (y * 256 + x) * 4);
    const gougeCtx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: gougePose, originals: f.originals });
    assert.ok(gougeCtx !== null);
    const sleevePlace = { width: 120, height: 160, offsetX: -30, offsetY: -30 };
    const sleeveImg = createImage(120, 160);
    // Intact arm/sleeve body covering guide x=[50..110), y=[80..180) (img x=[30..90), y=[30..130))
    for (let y = 30; y < 130; y += 1) for (let x = 30; x < 90; x += 1) sleeveImg.rgba.set([200, 180, 220, 255], (y * 120 + x) * 4);
    // Plus a separate exterior bloat blob sticking far above the arm (guide y=[50..72), img y=[0..22), x=[35..65))
    for (let y = 0; y < 22; y += 1) for (let x = 35; x < 65; x += 1) sleeveImg.rgba.set([230, 40, 180, 255], (y * 120 + x) * 4);
    const sleeveClamped = clampPartToPoseSilhouette({ image: sleeveImg, placement: sleevePlace, regionName: 'arm', ctx: gougeCtx });
    // Center of the mid-part pose notch (guide x=62, y=130 -> img x=42, y=80) is RESTORED intact (no giant hole gouged out!).
    assert.equal(sleeveClamped.image.rgba[(80 * 120 + 42) * 4 + 3], 255, 'mid-part concave gouge between top/bottom sleeve walls is restored intact');
    // Exterior bloat far above the arm (img x=50, y=5) is STILL cleanly erased!
    assert.equal(sleeveClamped.image.rgba[(5 * 120 + 50) * 4 + 3], 0, 'exterior bloat sticking out past top edge is still erased');

    // 3. Anti-collapse alignPose: scaled + shifted + huge extra cape pose on a real template recovers true scale & offset cleanly.
    const loaded217 = loadDistTemplate('217双刀兵');
    const skel217 = loaded217.readBytes(loaded217.runtime.skeletonPath);
    const doc217 = readSkel(skel217);
    const orig217 = loaded217.loadOriginals();
    let page217 = null;
    const all217 = new Map(loaded217.runtime.parts.map((p) => [
      p.regionName,
      orig217.get(p.regionName) ?? extractOriginalPart(page217 ??= loaded217.loadPagePma(), p.region),
    ]));
    const char217 = new Map(classifyParts(loaded217.template).filter((p) => p.lane === 'character').map((p) => [p.regionName, all217.get(p.regionName)]));
    const frame217 = renderIdle(skel217, all217, { hiddenSlots: weaponSlots(loaded217.template, doc217) });
    // Compute character bbox center for exact scale/shift ground truth.
    let minX = 1024, minY = 1024, maxX = -1, maxY = -1;
    for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) {
      if (frame217.guide.rgba[(y * 1024 + x) * 4 + 3] >= 128) {
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    const cx = (minX + maxX + 1) / 2, cy = (minY + maxY + 1) / 2;
    const trueScale = 0.88, trueDx = 20, trueDy = -14;
    const wideCapePose = createImage(1024, 1024, [...BG, 255]);
    for (let y = 0; y < 1024; y += 1) for (let x = 0; x < 1024; x += 1) {
      const gx = Math.floor((x + 0.5 - cx - trueDx) / trueScale + cx);
      const gy = Math.floor((y + 0.5 - cy - trueDy) / trueScale + cy);
      if (gx >= 0 && gy >= 0 && gx < 1024 && gy < 1024 && frame217.guide.rgba[(gy * 1024 + gx) * 4 + 3] >= 128) {
        wideCapePose.rgba.set([120, 90, 170, 255], (y * 1024 + x) * 4);
      }
    }
    // Add huge flowing side cloak/wings (+110px wide on both sides of lower half) that previously caused scale collapse.
    for (let y = Math.floor(cy); y < Math.min(1000, Math.floor(cy + (maxY - cy) * trueScale)); y += 1) {
      for (let x = Math.max(0, Math.floor(cx - 250)); x < Math.min(1024, Math.floor(cx + 250)); x += 1) {
        if (Math.abs(x - cx) > 120) wideCapePose.rgba.set([100, 70, 150, 255], (y * 1024 + x) * 4);
      }
    }
    const capeCtx = buildPoseReferenceContext({ template: loaded217.template, doc: doc217, frame: frame217, pose: wideCapePose, originals: char217 });
    assert.ok(capeCtx !== null, 'wide-cape scaled/shifted pose builds context');
    assert.ok(Math.abs(capeCtx.alignment.scale - trueScale) <= 0.02, `scale resists collapse: got ${capeCtx.alignment.scale} vs ${trueScale}`);
    assert.ok(Math.abs(capeCtx.alignment.dx - trueDx) <= 4, `dx accurate: got ${capeCtx.alignment.dx} vs ${trueDx}`);
    assert.ok(Math.abs(capeCtx.alignment.dy - trueDy) <= 4, `dy accurate: got ${capeCtx.alignment.dy} vs ${trueDy}`);
  },

  blendVisiblePosePixelsPreservesHighResInteriorAndKeepsAiSeamsAndOccluded() {
    // 2× high-res pose image with crisp 1px alternating stripes in `torso` so we verify 2× sharpness!
    const f = makeSyntheticFixture({
      highResPose: 2,
      poseColor: (px, _py, _gx, _gy, slot) => {
        if (slot === 2) return px % 2 === 0 ? [220, 40, 60] : [20, 180, 240];
        if (slot === 1) return [240, 200, 40];
        return [200, 150, 120];
      },
    });
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null);

    // 1) Test `torso` (80×130 at guide x=90..170, y=70..200; note `trim` occludes y=90..110, x=100..120 and 140..160!).
    // Test at 2× SHARP_SCALE with a distinct flat AI RGB [60, 60, 60] + transparent notch on top-left corner.
    const torsoPlace = { width: 80, height: 130, offsetX: 0, offsetY: 0 };
    const aiColor = [60, 60, 60];
    const torsoImg = createImage(80 * SHARP_SCALE, 130 * SHARP_SCALE);
    for (let y = 0; y < torsoImg.height; y += 1) {
      for (let x = 0; x < torsoImg.width; x += 1) {
        if (x < 20 && y < 20) continue; // leave transparent
        torsoImg.rgba.set([...aiColor, 255], (y * torsoImg.width + x) * 4);
      }
    }
    const blended = blendVisiblePosePixels({ image: torsoImg, placement: torsoPlace, regionName: 'torso', ctx });
    assert.ok(blended.blendedPixels > 5000, `blendedPixels=${blended.blendedPixels}`);

    // Alpha must be 100% unchanged everywhere (transparent stays 0, opaque stays 255).
    for (let i = 3; i < torsoImg.rgba.length; i += 4) {
      assert.equal(blended.image.rgba[i], torsoImg.rgba[i], 'blendVisiblePosePixels must never modify alpha');
    }

    // Deep unobstructed interior of torso (guide y=150 -> img2x y=160; guide x=130 -> img2x x=80 & x=81):
    // Adjacent 2× pixels hit opposite 2× pose stripes -> verifies razor-crisp native 2× pose RGB sampling!
    const evenPx = [...blended.image.rgba.subarray((160 * torsoImg.width + 80) * 4, (160 * torsoImg.width + 80) * 4 + 3)];
    const oddPx = [...blended.image.rgba.subarray((160 * torsoImg.width + 81) * 4, (160 * torsoImg.width + 81) * 4 + 3)];
    assert.ok(evenPx[0] > 180 && evenPx[2] < 80, `2× even stripe blended toward [220,40,60], got ${evenPx}`);
    assert.ok(oddPx[0] < 50 && oddPx[2] > 190, `2× odd stripe blended toward [20,180,240], got ${oddPx}`);

    // Seam edge of torso (1 guide px inside left edge: img2x x=2, y=160) keeps 100% AI RGB.
    const seamPx = [...blended.image.rgba.subarray((160 * torsoImg.width + 2) * 4, (160 * torsoImg.width + 2) * 4 + 3)];
    assert.deepEqual(seamPx, aiColor, `seam pixel must keep AI RGB, got ${seamPx}`);

    // Smooth feather ramp (from x=6..16 at y=160, using solid pose arm instead of stripes for clean monotonicity):
    const armPlace = { width: 60, height: 100, offsetX: 0, offsetY: 0 };
    const armImg = makeImage(60, 100, () => [40, 40, 200, 255]);
    const armBlended = blendVisiblePosePixels({ image: armImg, placement: armPlace, regionName: 'arm', ctx });
    // Deep visible arm interior (x=15, y=50 -> guide x=65, y=130) blends strongly toward [240, 200, 40].
    const armInterior = [...armBlended.image.rgba.subarray((50 * 60 + 15) * 4, (50 * 60 + 15) * 4 + 3)];
    assert.ok(armInterior[0] > 200 && armInterior[2] < 80, `arm unobstructed interior blended to pose RGB, got ${armInterior}`);
    // Occluded joint of arm (x=50, y=50 -> guide x=100, behind `torso`) keeps 100% AI RGB [40, 40, 200]!
    const armOccluded = [...armBlended.image.rgba.subarray((50 * 60 + 50) * 4, (50 * 60 + 50) * 4 + 3)];
    assert.deepEqual(armOccluded, [40, 40, 200], `arm occluded interior must keep 100% AI RGB, got ${armOccluded}`);
    // Smooth monotonic ramp from x=1..2 (depth 2..3 <= 3.5 seam -> 40) through x=3..5 (feather) to x=6..7 (depth >= 6.5 -> 210):
    const redRamp = [1, 2, 3, 4, 5, 6, 7].map((x) => armBlended.image.rgba[(50 * 60 + x) * 4]);
    for (let i = 1; i < redRamp.length; i += 1) {
      assert.ok(redRamp[i] >= redRamp[i - 1], `blend ramp must rise smoothly without seam reversal: ${redRamp.join(',')}`);
    }
    assert.ok(redRamp[0] === 40 && redRamp[1] === 40 && redRamp[3] > 40 && redRamp[3] < 210 && redRamp.at(-1) > 200, `smooth ramp 40->210: ${redRamp.join(',')}`);

    // Head safety guard: skipped by default, opt-in via includeHead: true.
    const headPlace = { width: 50, height: 50, offsetX: 0, offsetY: 0 };
    const headImg = makeImage(50, 50, () => [10, 10, 10, 255]);
    assert.equal(blendVisiblePosePixels({ image: headImg, placement: headPlace, regionName: 'head', ctx }).blendedPixels, 0, 'head skipped by default');
    assert.ok(blendVisiblePosePixels({ image: headImg, placement: headPlace, regionName: 'head', ctx, includeHead: true }).blendedPixels > 500, 'head opt-in blends cleanly');
  },

  auditIdleAgainstPoseDetectsCleanBloatedRecoloredMissingAndHidden() {
    const f = makeSyntheticFixture();
    const ctx = buildPoseReferenceContext({ template: f.template, doc: f.doc, frame: f.frame, pose: f.pose, originals: f.originals });
    assert.ok(ctx !== null);

    // Helper: build a weaponless idle render matching the pose image's RGB and silhouette.
    const makeCleanIdle = () => {
      const img = createImage(256, 256);
      for (let i = 0; i < 256 * 256; i += 1) {
        if (!ctx.drawn.bits[i]) continue;
        img.rgba.set(f.pose.rgba.subarray(i * 4, i * 4 + 3), i * 4);
        img.rgba[i * 4 + 3] = 255;
      }
      return img;
    };

    // 1) Clean match: high IoU, near-zero overflow/missing, all parts 'ok'.
    const cleanReport = auditIdleAgainstPose({ renderedIdle: makeCleanIdle(), ctx });
    assert.ok(cleanReport.silhouetteIoU >= 0.99, `clean IoU=${cleanReport.silhouetteIoU}`);
    assert.ok(cleanReport.overflowShare <= 0.01, `clean overflowShare=${cleanReport.overflowShare}`);
    assert.ok(cleanReport.missingShare <= 0.01, `clean missingShare=${cleanReport.missingShare}`);
    assert.ok(cleanReport.parts.length >= 4 && cleanReport.parts.every((p) => p.severity === 'ok'), `all parts ok: ${JSON.stringify(cleanReport.parts)}`);

    // 2) Bloated `arm`: paint a giant 35×90 blob sticking out left of `arm` (x=15..50, y=85..175).
    const bloated = makeCleanIdle();
    for (let y = 85; y < 175; y += 1) for (let x = 15; x < 50; x += 1) bloated.rgba.set([200, 40, 180, 255], (y * 256 + x) * 4);
    const bloatReport = auditIdleAgainstPose({ renderedIdle: bloated, ctx });
    assert.ok(bloatReport.overflowShare > 0.1, `overflowShare=${bloatReport.overflowShare}`);
    assert.equal(bloatReport.parts[0].regionName, 'arm', `worst slot should be arm, got ${bloatReport.parts[0].regionName}`);
    assert.equal(bloatReport.parts[0].severity, 'high');
    assert.equal(bloatReport.parts[0].reason, '轮廓超出同姿势图');

    // 3) Recolored `torso`: paint visible torso bright opposite color [240, 30, 30].
    const recolored = makeCleanIdle();
    for (let i = 0; i < 256 * 256; i += 1) {
      if (f.frame.slotAt[i] === 2) recolored.rgba.set([240, 30, 30, 255], i * 4);
    }
    const colorReport = auditIdleAgainstPose({ renderedIdle: recolored, ctx });
    assert.equal(colorReport.parts[0].regionName, 'torso', `worst slot should be torso, got ${colorReport.parts[0].regionName}`);
    assert.ok(colorReport.parts[0].severity === 'high' || colorReport.parts[0].severity === 'warn');
    assert.ok(colorReport.parts[0].meanColorDelta > 60, `meanColorDelta=${colorReport.parts[0].meanColorDelta}`);
    assert.equal(colorReport.parts[0].reason, '色彩细节偏离同姿势图');

    // 4) Missing `arm`: erase all visible `arm` pixels (slotAt === 1).
    const missing = makeCleanIdle();
    for (let i = 0; i < 256 * 256; i += 1) {
      if (f.frame.slotAt[i] === 1) missing.rgba.fill(0, i * 4, i * 4 + 4);
    }
    const missReport = auditIdleAgainstPose({ renderedIdle: missing, ctx });
    assert.ok(missReport.missingShare > 0.1, `missingShare=${missReport.missingShare}`);
    assert.equal(missReport.parts[0].regionName, 'arm');
    assert.equal(missReport.parts[0].severity, 'high');
    assert.equal(missReport.parts[0].reason, '该部位缺失');
    assert.ok(missReport.parts[0].coverageRatio < 0.05);

    // 5) `hiddenRegions`: hiding `arm` excludes it from flagged diagnostics cleanly.
    const hiddenReport = auditIdleAgainstPose({ renderedIdle: missing, ctx, hiddenRegions: new Set(['arm']) });
    assert.equal(hiddenReport.parts.some((p) => p.regionName === 'arm'), false, 'hidden region excluded from audit parts');
    assert.ok(hiddenReport.parts.every((p) => p.severity === 'ok'), 'remaining parts stay ok');
  },

  realTemplate217ClampBlendAndAuditWorkEndToEnd() {
    const loaded = loadDistTemplate('217双刀兵');
    const skelBytes = loaded.readBytes(loaded.runtime.skeletonPath);
    // Also sanity-check the backup fixture exists and parses cleanly if present on disk.
    const backupSkel = path.resolve(codeRoot, '..', 'assets', 'backup', '217双刀兵', 'export', 'enemy_0217.skel.bytes');
    if (fs.existsSync(backupSkel)) {
      const backupDoc = readSkel(new Uint8Array(fs.readFileSync(backupSkel)));
      assert.ok(backupDoc.slots.length > 0, 'backup enemy_0217.skel.bytes parses');
    }

    const doc = readSkel(skelBytes);
    const originalsMap = loaded.loadOriginals();
    let pagePma = null;
    const allImages = new Map(loaded.runtime.parts.map((part) => [
      part.regionName,
      originalsMap.get(part.regionName) ?? extractOriginalPart(pagePma ??= loaded.loadPagePma(), part.region),
    ]));
    const charParts = classifyParts(loaded.template).filter((p) => p.lane === 'character');
    const charOriginals = new Map(charParts.map((p) => [p.regionName, allImages.get(p.regionName)]));
    const hiddenSlots = weaponSlots(loaded.template, doc);
    const frame = renderIdle(skelBytes, allImages, { hiddenSlots });

    // Create a clean reskinned pose image (recolored, solid green bg, same weaponless silhouette).
    const pose = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (frame.guide.rgba[at + 3] < 128) return [...BG, 255];
      return [
        Math.min(255, frame.guide.rgba[at + 2] + 20),
        Math.min(180, frame.guide.rgba[at + 1]),
        Math.min(255, frame.guide.rgba[at] + 15),
        255,
      ];
    });

    const ctx = buildPoseReferenceContext({ template: loaded.template, doc, frame, pose, originals: charOriginals });
    assert.ok(ctx !== null, '217双刀兵 builds PoseReferenceContext');
    assert.ok(ctx.alignment.matched >= 0.95, `217 matched=${ctx.alignment.matched}`);

    // Test clamp on `jianjia3` (real weighted/deformed mesh part!) with a hallucinated blob in its free-mode padding box.
    const jianjiaOrig = charOriginals.get('jianjia3');
    assert.ok(jianjiaOrig, '217 has jianjia3');
    const freeBox = freePlacement(jianjiaOrig);
    const bloatedPart = layInto(jianjiaOrig, freeBox);
    // Paint an oversized hallucinated purple blob all over the top-left padding corner.
    for (let y = 0; y < Math.floor(freeBox.height * 0.4); y += 1) {
      for (let x = 0; x < Math.floor(freeBox.width * 0.4); x += 1) {
        bloatedPart.rgba.set([190, 40, 210, 255], (y * freeBox.width + x) * 4);
      }
    }
    const clamped1x = clampPartToPoseSilhouette({ image: bloatedPart, placement: freeBox, regionName: 'jianjia3', ctx });
    assert.ok(clamped1x.trimmedPixels > 80, `217 jianjia3 1× trimmed=${clamped1x.trimmedPixels}`);
    assert.ok(clamped1x.totalOpaque - clamped1x.trimmedPixels > 100, '217 jianjia3 real body preserved');

    const bloated2x = resizeRgba(bloatedPart, freeBox.width * SHARP_SCALE, freeBox.height * SHARP_SCALE);
    const clamped2x = clampPartToPoseSilhouette({ image: bloated2x, placement: freeBox, regionName: 'jianjia3', ctx });
    assert.ok(clamped2x.trimmedPixels > clamped1x.trimmedPixels * 3, `217 jianjia3 2× trimmed=${clamped2x.trimmedPixels}`);

    // Test blendVisiblePosePixels on `xiashen` at 2× SHARP_SCALE.
    const torsoOrig = charOriginals.get('xiashen');
    assert.ok(torsoOrig, '217 has xiashen');
    const torso2x = resizeRgba(torsoOrig, torsoOrig.width * SHARP_SCALE, torsoOrig.height * SHARP_SCALE);
    const blendedTorso = blendVisiblePosePixels({
      image: torso2x,
      placement: { width: torsoOrig.width, height: torsoOrig.height, offsetX: 0, offsetY: 0 },
      regionName: 'xiashen',
      ctx,
    });
    assert.ok(blendedTorso.blendedPixels > 200, `217 xiashen 2× blended=${blendedTorso.blendedPixels}`);

    // Test auditIdleAgainstPose on matching recolored idle vs raw template idle (wrong colors).
    const cleanIdle = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (frame.guide.rgba[at + 3] < 128) return [0, 0, 0, 0];
      return [...pose.rgba.subarray(at, at + 3), 255];
    });
    const cleanAudit = auditIdleAgainstPose({ renderedIdle: cleanIdle, ctx });
    assert.ok(cleanAudit.silhouetteIoU >= 0.96, `217 clean IoU=${cleanAudit.silhouetteIoU}`);
    assert.ok(cleanAudit.parts.every((p) => p.severity === 'ok'), `217 clean parts all ok: ${JSON.stringify(cleanAudit.parts.filter((p) => p.severity !== 'ok'))}`);

    // Inject a huge bright-magenta blob outside the right side of `xiabai` (front hem) on cleanIdle.
    const badIdle = cloneImage(cleanIdle);
    const xiabaiSlots = new Set((ctx.mapsByRegion.get('xiabai') ?? []).map((m) => m.slot + 1));
    let cx = 0, cy = 0, n = 0;
    for (let i = 0; i < frame.slotAt.length; i += 1) if (xiabaiSlots.has(frame.slotAt[i])) { cx += i % 1024; cy += Math.floor(i / 1024); n += 1; }
    assert.ok(n > 100);
    // Recolor all visible `xiabai` pixels starkly to neon cyan-green so audit flags `xiabai` cleanly.
    for (let i = 0; i < frame.slotAt.length; i += 1) if (xiabaiSlots.has(frame.slotAt[i])) badIdle.rgba.set([10, 250, 240, 255], i * 4);
    const badAudit = auditIdleAgainstPose({ renderedIdle: badIdle, ctx });
    const xiabaiDev = badAudit.parts.find((p) => p.regionName === 'xiabai');
    assert.ok(xiabaiDev && (xiabaiDev.severity === 'high' || xiabaiDev.severity === 'warn'), `217 xiabai flagged: ${JSON.stringify(xiabaiDev)}`);
    assert.equal(xiabaiDev.reason, '色彩细节偏离同姿势图');

    // Also verify mounted template (`505魔神马超`) builds context cleanly without rejecting the horse as outside bloat.
    const mounted = loadDistTemplate('505魔神马超');
    const mSkel = mounted.readBytes(mounted.runtime.skeletonPath);
    const mDoc = readSkel(mSkel);
    const mOrig = mounted.loadOriginals();
    let mPage = null;
    const mAll = new Map(mounted.runtime.parts.map((p) => [p.regionName, mOrig.get(p.regionName) ?? extractOriginalPart(mPage ??= mounted.loadPagePma(), p.region)]));
    const mChar = new Map(classifyParts(mounted.template).filter((p) => p.lane === 'character').map((p) => [p.regionName, mAll.get(p.regionName)]));
    const mFrame = renderIdle(mSkel, mAll, { hiddenSlots: weaponSlots(mounted.template, mDoc) });
    const mPose = makeImage(1024, 1024, (x, y) => {
      const at = (y * 1024 + x) * 4;
      if (mFrame.guide.rgba[at + 3] < 128) return [...BG, 255];
      return [Math.min(255, mFrame.guide.rgba[at + 2] + 30), Math.min(140, mFrame.guide.rgba[at + 1]), Math.min(255, mFrame.guide.rgba[at] + 30), 255];
    });
    const mCtx = buildPoseReferenceContext({ template: mounted.template, doc: mDoc, frame: mFrame, pose: mPose, originals: mChar });
    assert.ok(mCtx !== null && mCtx.alignment.matched >= 0.95, `505魔神马超 mounted context matched=${mCtx?.alignment.matched}`);
  },
});
