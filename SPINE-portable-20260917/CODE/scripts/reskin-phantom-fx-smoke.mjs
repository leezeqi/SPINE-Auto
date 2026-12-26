#!/usr/bin/env node
// Stage 5 regression & verification suite:
// 1. 90°-rotated Sobel contour tangent `(-gy, gx)` & 2×2 Structure-Tensor minimum-eigenvector orientation matching
//    (`|cos(theta)| > 0.9` on bone-aligned hair stripes; rejects perpendicular cross-stripes).
// 2. Adjacent-strip boundary separation check: 3 independently-moving hair bones painted as 1 solid featureless
//    fused cape block fail `boundarySeparation` and demote to `completionRegions` instead of tearing a cape.
// 3. 4-way 2D (`V_ref × G_match`) routing & real `502 魔神司马懿` (`custom-c512e00e16e6`) validation:
//    - `kl_fa6` (`idle@0s` 0%, `hit@0.496s` ~39.3%) promoted into `completionRegions` laid out via real `planSheets()`;
//    - High-visibility phantom parts (`kl_tou`/`kl_3`, `kl_shenti`/`kl_4`, unobstructed `kl_fa*`) extract clean UV textures
//      with outward edge dilation and `0` mesh vertex/weight/deform modifications;
//    - `V_max <= 0.02` or unconfirmed slices return `'preserve_or_harmonize'` (never deleted!).
// 4. Perceptual OKLab / OKLCh color conversion, dominant character palette extraction, and `harmonizeTextureOklab`
//    (straight-alpha & PMA) shifting purple magic fire (`502` effects) to Gold & Cyan palettes while keeping alpha
//    byte-identical and bright white glow cores unsaturated.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { codeRoot, makeImage, runTests } from './reskin-test-lib.mjs';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import {
  circularHueDistanceDeg,
  clampOklchToSrgbGamut,
  extractDominantOklchPalette,
  harmonizePmaTextureOklab,
  harmonizeTextureOklab,
  linearRgbToOklab,
  oklabToLinearRgb,
  oklabToOklch,
  oklchToOklab,
  oklchToSrgb,
  srgbToLinearRgb,
  srgbToOklch,
} from '../src/modules/reskin/core/effectHarmonizer.ts';
import { cloneImage, createImage, premultiply } from '../src/modules/reskin/core/image.ts';
import {
  compilePhantomTexturesIntoAtlas,
  computePhantomVisibilityStats,
  computeSobelGradientAt,
  DEFAULT_PHANTOM_SPLIT_THRESHOLDS,
  detectPhantomSubtree,
  evaluatePhantomStripGeometryMatch,
  planAndExtractPhantomAvatar,
  renderPhantomReferencePose,
  resolvePhantomSplitThresholds,
  rotateSobelGradientToTangent,
} from '../src/modules/reskin/core/phantomSplit.ts';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { internString, readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';

function assertAlphaByteIdentical(before, after, label) {
  assert.equal(after.width, before.width, `${label}: width mismatch`);
  assert.equal(after.height, before.height, `${label}: height mismatch`);
  for (let i = 3; i < before.rgba.length; i += 4) {
    if (after.rgba[i] !== before.rgba[i]) {
      assert.fail(`${label}: alpha byte changed at pixel ${(i - 3) / 4} (${before.rgba[i]} -> ${after.rgba[i]})`);
    }
  }
}

function meanChromaticHueOf(image, minAlpha = 96, minChroma = 0.05, maxLightness = 0.86) {
  let cosSum = 0;
  let sinSum = 0;
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    const a = image.rgba[i + 3];
    if (a < minAlpha) continue;
    const lch = srgbToOklch(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]);
    if (lch.C < minChroma || lch.L > maxLightness) continue;
    const rad = (lch.h * Math.PI) / 180;
    cosSum += lch.C * Math.cos(rad);
    sinSum += lch.C * Math.sin(rad);
    count += 1;
  }
  assert.ok(count > 0, 'expected chromatic mid-tone pixels to measure dominant hue');
  const deg = (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
  return (deg + 360) % 360;
}

/**
 * Builds a deterministic synthetic `SkelDoc` + original textures representing a phantom avatar rig:
 * - `kl_tou` (head RegionAttachment, V_ref = 1.0)
 * - `kl_shenti` (torso MeshAttachment, V_ref >= 0.85, covers `kl_fa6` during `idle@0s`!)
 * - `kl_fa1`, `kl_fa2`, `kl_fa3` (3 adjacent multi-bone vertical hair strip MeshAttachments that swing apart in `attack`)
 * - `kl_fa_mid` (partially occluded multi-bone vertical hair strip with `V_ref ≈ 0.58` behind torso edge)
 * - `kl_fa6` (occluded behind `kl_shenti` at `idle@0s` -> `V_ref = 0`, swings out at `hit@0.496s` -> `V_max ≈ 0.393`)
 * - `kl_dormant` (mounted transparent/dormant backup slice with `V_max = 0.01 <= 0.02`)
 */
function buildSyntheticPhantomFixture() {
  const doc = {
    hash: 'synthetic-phantom-v23',
    version: '3.8.75',
    x: -300,
    y: -300,
    width: 600,
    height: 600,
    nonessential: null,
    strings: [],
    bones: [],
    slots: [],
    ik: [],
    transform: [],
    paths: [],
    skins: [],
    events: [],
    animations: [],
  };

  const addBone = (name, parent, x, y, rotation = 0, length = 60) => {
    const idx = doc.bones.length;
    doc.bones.push({
      name,
      parent,
      rotation,
      x,
      y,
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length,
      transformMode: 0,
      skinRequired: false,
      color: null,
    });
    return idx;
  };

  const bRoot = addBone('root', -1, 0, 0, 0, 0);
  const bPhantom = addBone('kl_root', bRoot, 0, 0, 0, 0);
  const bTorso = addBone('kl_shenti_bone', bPhantom, 0, 40, 0, 120);
  const bHead = addBone('kl_tou_bone', bTorso, 0, 130, 0, 80);
  const bNeckA = addBone('kl_neck_branch_a', bTorso, -40, 90, 0, 30);
  const bNeckB = addBone('kl_neck_branch_b', bTorso, 40, 90, 0, 30);
  void bNeckA;
  void bNeckB;

  const makeHairChain = (prefix, rootX, rootY) => {
    const b1 = addBone(`${prefix}_b1`, bPhantom, rootX, rootY, -90, 70);
    const b2 = addBone(`${prefix}_b2`, b1, 70, 0, 0, 70);
    const b3 = addBone(`${prefix}_b3`, b2, 70, 0, 0, 70);
    return [b1, b2, b3];
  };

  // 3 side-by-side unobstructed vertical hair strips on the right side (x = 120, 158, 196; width = 40 -> touching borders!)
  const chainFa1 = makeHairChain('kl_fa1', 120, 120);
  const chainFa2 = makeHairChain('kl_fa2', 158, 120);
  const chainFa3 = makeHairChain('kl_fa3', 196, 120);
  // Partially occluded strip whose top 43% root sits behind `kl_shenti` and bottom 57% hangs cleanly below (`V_ref ≈ 0.57`)
  const chainFaMid = makeHairChain('kl_fa_mid', -45, -15);
  // `kl_fa6`: 100% occluded behind `kl_shenti` (`x = 0, y = [110..-100]`) at `idle@0`, swings out in `hit@0.496`!
  const chainFa6 = makeHairChain('kl_fa6', 0, 110);
  const bDormant = addBone('kl_dormant_bone', bPhantom, -180, 40, 0, 40);

  const skinSlots = [];
  const addSlotWithAttachment = (slotName, bone, color8888, regionName, attachment) => {
    const slotIndex = doc.slots.length;
    const attRef = internString(doc, regionName);
    doc.slots.push({
      name: slotName,
      bone,
      color: color8888,
      darkColor: -1,
      attachment: attRef,
      blendMode: 0,
    });
    skinSlots.push({
      slot: slotIndex,
      entries: [{ key: attRef, attachment }],
    });
    return slotIndex;
  };

  const makeVerticalStripMesh = (regionName, chain, stripHalfW = 20) => {
    const ref = internString(doc, regionName);
    // 4 rows (y = 0, 70, 140, 210 along -Y because bone1 is rotated -90° so bone +X points straight down -Y in world!)
    const uvs = [
      0, 0, 1, 0,
      0, 0.3333, 1, 0.3333,
      0, 0.6667, 1, 0.6667,
      0, 1, 1, 1,
    ];
    const triangles = [
      0, 2, 1, 1, 2, 3,
      2, 4, 3, 3, 4, 5,
      4, 6, 5, 5, 6, 7,
    ];
    // In bone-local space (`rotation = -90°`): local +X points world -Y (down), local +Y points world +X (right).
    const perVertex = [
      [[chain[0], 0, -stripHalfW, 1]],
      [[chain[0], 0, stripHalfW, 1]],
      [[chain[0], 70, -stripHalfW, 0.5], [chain[1], 0, -stripHalfW, 0.5]],
      [[chain[0], 70, stripHalfW, 0.5], [chain[1], 0, stripHalfW, 0.5]],
      [[chain[1], 70, -stripHalfW, 0.5], [chain[2], 0, -stripHalfW, 0.5]],
      [[chain[1], 70, stripHalfW, 0.5], [chain[2], 0, stripHalfW, 0.5]],
      [[chain[2], 70, -stripHalfW, 1]],
      [[chain[2], 70, stripHalfW, 1]],
    ];
    return {
      type: 'mesh',
      name: ref,
      path: ref,
      color: 0xffffffff,
      uvs,
      triangles,
      vertices: { weighted: true, perVertex },
      hullLength: 8,
      nonessential: null,
    };
  };

  const makeTorsoMesh = (regionName) => {
    const ref = internString(doc, regionName);
    return {
      type: 'mesh',
      name: ref,
      path: ref,
      color: 0xffffffff,
      uvs: [0, 0, 1, 0, 0, 1, 1, 1],
      triangles: [0, 2, 1, 1, 2, 3],
      vertices: {
        weighted: false,
        xy: [-75, 95, 75, 95, -75, -148, 75, -148],
      },
      hullLength: 4,
      nonessential: null,
    };
  };

  const makeRegionAtt = (regionName, w, h) => {
    const ref = internString(doc, regionName);
    return {
      type: 'region',
      name: ref,
      path: ref,
      rotation: 0,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      width: w,
      height: h,
      color: 0xffffffff,
    };
  };

  // Back-to-front drawOrder:
  // 0: kl_fa6 (behind torso!), 1: kl_fa_mid (58% visible left of torso), 2..4: kl_fa1..3 (unobstructed right),
  // 5: kl_dormant (alpha = 2 / 255 ≈ 0.0078 <= 0.02), 6: kl_shenti (torso), 7: kl_tou (head)
  addSlotWithAttachment('kl_fa6', chainFa6[0], 0xffffffff, 'kl_fa6', makeVerticalStripMesh('kl_fa6', chainFa6, 20));
  addSlotWithAttachment('kl_fa_mid', chainFaMid[0], 0xffffffff, 'kl_fa_mid', makeVerticalStripMesh('kl_fa_mid', chainFaMid, 24));
  addSlotWithAttachment('kl_fa1', chainFa1[0], 0xffffffff, 'kl_fa1', makeVerticalStripMesh('kl_fa1', chainFa1, 20));
  addSlotWithAttachment('kl_fa2', chainFa2[0], 0xffffffff, 'kl_fa2', makeVerticalStripMesh('kl_fa2', chainFa2, 20));
  addSlotWithAttachment('kl_fa3', chainFa3[0], 0xffffffff, 'kl_fa3', makeVerticalStripMesh('kl_fa3', chainFa3, 20));
  addSlotWithAttachment('kl_dormant', bDormant, 0xffffff02, 'kl_dormant', makeRegionAtt('kl_dormant', 48, 48));
  addSlotWithAttachment('kl_shenti', bTorso, 0xffffffff, 'kl_shenti', makeTorsoMesh('kl_shenti'));
  addSlotWithAttachment('kl_tou', bHead, 0xffffffff, 'kl_tou', makeRegionAtt('kl_tou', 96, 96));

  doc.skins.push({
    isDefault: true,
    name: 0,
    bones: [],
    ik: [],
    transform: [],
    path: [],
    slots: skinSlots,
  });

  // Animations:
  // - `idle`: steady reference pose
  // - `attack`: `kl_fa1`, `kl_fa2`, `kl_fa3` fan apart independently (-25°, +5°, +32°) + deform on `kl_shenti`
  // - `hit`: at `t = 0.496s`, `kl_fa6` swings out from behind `kl_shenti` by +36° so ~39.3% of it becomes visible!
  doc.animations.push(
    {
      name: 'idle',
      slots: [],
      bones: [
        {
          bone: chainFa1[0],
          timelines: [{ type: 0, frames: [{ values: [0, 0], curve: null }, { values: [1.0, 0], curve: null }] }],
        },
      ],
      ik: [],
      transform: [],
      paths: [],
      deform: [
        {
          skin: 0,
          slots: [
            {
              slot: 6,
              attachments: [
                {
                  key: internString(doc, 'kl_shenti'),
                  frames: [{ time: 0, start: 0, values: [0, 0, 0, 0], curve: null }],
                },
              ],
            },
          ],
        },
      ],
      drawOrder: [],
      events: [],
    },
    {
      name: 'attack',
      slots: [],
      bones: [
        {
          bone: chainFa1[0],
          timelines: [{ type: 0, frames: [{ values: [0, 0], curve: null }, { values: [0.5, -26], curve: null }] }],
        },
        {
          bone: chainFa2[0],
          timelines: [{ type: 0, frames: [{ values: [0, 0], curve: null }, { values: [0.5, 6], curve: null }] }],
        },
        {
          bone: chainFa3[0],
          timelines: [{ type: 0, frames: [{ values: [0, 0], curve: null }, { values: [0.5, 34], curve: null }] }],
        },
      ],
      ik: [],
      transform: [],
      paths: [],
      deform: [],
      drawOrder: [],
      events: [],
    },
    {
      name: 'hit',
      slots: [],
      bones: [
        {
          bone: chainFa6[0],
          timelines: [
            {
              type: 0,
              frames: [
                { values: [0, 0], curve: null },
                { values: [0.496, -37], curve: null },
                { values: [0.8, 0], curve: null },
              ],
            },
          ],
        },
      ],
      ik: [],
      transform: [],
      paths: [],
      deform: [],
      drawOrder: [],
      events: [],
    },
  );

  // Paint vertical bone-aligned hair strand textures with dark border ink lines and longitudinal highlights
  const makeHairStripTexture = (w, h, baseRgb) =>
    makeImage(w, h, (x) => {
      const u = (x + 0.5) / w;
      if (x === 0 || x === w - 1) return [24, 14, 38, 255];
      if (x === 1 || x === w - 2) return [38, 22, 58, 255];
      const wave = 0.72 + 0.28 * Math.sin(u * Math.PI * 5);
      return [
        Math.min(255, Math.round(baseRgb[0] * wave)),
        Math.min(255, Math.round(baseRgb[1] * wave)),
        Math.min(255, Math.round(baseRgb[2] * wave)),
        255,
      ];
    });

  const originals = new Map([
    [
      'kl_tou',
      makeImage(96, 96, (x, y) => {
        const d = Math.hypot(x - 47.5, y - 47.5);
        if (d > 44) return [0, 0, 0, 0];
        if (d > 40) return [45, 28, 68, 255];
        return [185, 130, 230, 255];
      }),
    ],
    [
      'kl_shenti',
      makeImage(150, 230, (x, y) => {
        if (x < 3 || x >= 147 || y < 3 || y >= 227) return [42, 24, 65, 255];
        const rib = Math.sin(y * 0.25) > 0.3 ? 1.15 : 0.9;
        return [Math.round(135 * rib), Math.round(85 * rib), Math.round(190 * rib), 255];
      }),
    ],
    ['kl_fa1', makeHairStripTexture(40, 210, [70, 195, 235])],
    ['kl_fa2', makeHairStripTexture(40, 210, [52, 165, 215])],
    ['kl_fa3', makeHairStripTexture(40, 210, [82, 210, 245])],
    ['kl_fa_mid', makeHairStripTexture(48, 210, [68, 188, 228])],
    ['kl_fa6', makeHairStripTexture(40, 210, [180, 100, 225])],
    ['kl_dormant', makeImage(48, 48, () => [140, 80, 200, 220])],
  ]);

  return { doc, originals };
}

function loadCustom502SimaYiIfPresent() {
  const folder = path.resolve(codeRoot, '..', 'assets', 'templates', 'custom-c512e00e16e6');
  const metaPath = path.join(folder, 'template.json');
  if (!fs.existsSync(metaPath)) return null;
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const verPath = path.join(folder, 'versions', `${meta.version}.json`);
  if (!fs.existsSync(verPath)) return null;
  const template = JSON.parse(fs.readFileSync(verPath, 'utf8'));
  const skelEntry = template.files.find((f) => f.kind === 'skeleton');
  const atlasEntry = template.files.find((f) => f.kind === 'atlas');
  const texEntry = template.files.find((f) => f.kind === 'texture');
  if (!skelEntry || !atlasEntry || !texEntry) return null;

  const skelBytes = new Uint8Array(fs.readFileSync(path.join(folder, 'files', skelEntry.relativePath)));
  const atlasText = fs.readFileSync(path.join(folder, 'files', atlasEntry.relativePath), 'utf8');
  const decodedTex = decodeStrictRgbaPng(
    new Uint8Array(fs.readFileSync(path.join(folder, 'files', texEntry.relativePath))),
    { alphaMode: 'associated' },
  );
  const pagePma = { width: decodedTex.width, height: decodedTex.height, rgba: new Uint8Array(decodedTex.rgba) };
  const originals = new Map();
  const regionsByName = new Map();
  for (const part of template.runtimeSets[0].parts) {
    originals.set(part.regionName, extractOriginalPart(pagePma, part.region));
    regionsByName.set(part.regionName, part.region);
  }
  return { template, skelBytes, doc: readSkel(skelBytes), atlasText, pagePma, originals, regionsByName };
}

await runTests({
  sobelRotatedTangentAndStructureTensorOrientation() {
    // Verify configurable thresholds & partial overrides
    assert.deepEqual(DEFAULT_PHANTOM_SPLIT_THRESHOLDS, {
      visHigh: 0.70,
      visMid: 0.45,
      minActiveMaxVis: 0.02,
      minForegroundCoverage: 0.82,
      minTangentCosine: 0.65,
      minBoundarySeparation: 0.18,
      edgeDilatePx: 10,
    });
    const overridden = resolvePhantomSplitThresholds({ visHigh: 0.75, edgeDilatePx: 14 });
    assert.equal(overridden.visHigh, 0.75);
    assert.equal(overridden.visMid, 0.45);
    assert.equal(overridden.edgeDilatePx, 14);

    // 1. Vertical hair strand (axis = [0, 1]) -> Sobel gradient is horizontal `(gx != 0, gy = 0)`,
    //    90°-rotated Sobel contour tangent `(-gy, gx) = (0, gx)` is vertical -> `|cos(theta)| > 0.95`!
    const W = 120;
    const H = 240;
    const verticalHairImg = makeImage(W, H, (x) => {
      if (x < 36 || x >= 84) return [0, 0, 0, 0];
      const u = (x - 36) / 48;
      const stripe = 0.65 + 0.35 * Math.sin(u * Math.PI * 6);
      return [Math.round(90 * stripe), Math.round(180 * stripe), Math.round(240 * stripe), 255];
    });
    const footprint = new Uint8Array(W * H);
    for (let y = 16; y < H - 16; y += 1) {
      for (let x = 36; x < 84; x += 1) footprint[y * W + x] = 1;
    }

    const [gxSample, gySample] = computeSobelGradientAt(verticalHairImg, 44, 120);
    assert.ok(Math.abs(gxSample) > 0.05 && Math.abs(gySample) < 1e-6, `raw Sobel gradient on vertical stripe is horizontal: (${gxSample}, ${gySample})`);
    const [txSample, tySample] = rotateSobelGradientToTangent(gxSample, gySample);
    assert.ok(Math.abs(txSample) < 1e-6 && Math.abs(tySample) > 0.05, `90°-rotated Sobel tangent is vertical: (${txSample}, ${tySample})`);

    const verticalMatch = evaluatePhantomStripGeometryMatch({
      regionName: 'vertical_hair',
      poseImage: verticalHairImg,
      footprintMask: footprint,
      axisInImage: [0, 1],
    });
    console.log(
      `  vertical hair match: sobelCos=${verticalMatch.sobelTangentCosine.toFixed(4)} tensorCos=${verticalMatch.tensorTangentCosine.toFixed(4)} effCos=${verticalMatch.effectiveTangentCosine.toFixed(4)} coherence=${verticalMatch.tensorCoherence.toFixed(4)}`,
    );
    assert.equal(verticalMatch.gMatch, 'high');
    assert.ok(verticalMatch.sobelTangentCosine > 0.95, `expected sobelTangentCosine > 0.95, got ${verticalMatch.sobelTangentCosine}`);
    assert.ok(verticalMatch.tensorTangentCosine > 0.98, `expected tensorTangentCosine > 0.98, got ${verticalMatch.tensorTangentCosine}`);
    assert.ok(verticalMatch.effectiveTangentCosine > 0.95);

    // 2. Diagonal 35° hair strand -> scores `|cos(theta)| > 0.92` against 35° bone axis
    const angleRad = (35 * Math.PI) / 180;
    const ux = Math.cos(angleRad);
    const uy = Math.sin(angleRad);
    const nx = -uy;
    const ny = ux;
    const diagImg = makeImage(200, 200, (x, y) => {
      const dx = x - 100;
      const dy = y - 100;
      const s = dx * ux + dy * uy;
      const t = dx * nx + dy * ny;
      if (Math.abs(s) > 75 || Math.abs(t) > 22) return [0, 0, 0, 0];
      const wave = 0.65 + 0.35 * Math.cos((t / 22) * Math.PI * 3);
      return [Math.round(220 * wave), Math.round(170 * wave), Math.round(65 * wave), 255];
    });
    const diagFootprint = new Uint8Array(200 * 200);
    for (let y = 0; y < 200; y += 1) {
      for (let x = 0; x < 200; x += 1) {
        const dx = x - 100;
        const dy = y - 100;
        if (Math.abs(dx * ux + dy * uy) <= 64 && Math.abs(dx * nx + dy * ny) <= 20) {
          diagFootprint[y * 200 + x] = 1;
        }
      }
    }
    const diagMatch = evaluatePhantomStripGeometryMatch({
      regionName: 'diag_hair',
      poseImage: diagImg,
      footprintMask: diagFootprint,
      axisInImage: [ux, uy],
    });
    assert.equal(diagMatch.gMatch, 'high');
    assert.ok(diagMatch.sobelTangentCosine > 0.92, `expected diagonal sobelTangentCosine > 0.92, got ${diagMatch.sobelTangentCosine}`);
    assert.ok(diagMatch.tensorTangentCosine > 0.95, `expected diagonal tensorTangentCosine > 0.95, got ${diagMatch.tensorTangentCosine}`);

    // 3. Perpendicular horizontal cross-bands across a vertical bone chain -> rejected (`|cos(theta)| < 0.2`)!
    const perpImg = makeImage(W, H, (x, y) => {
      if (x < 30 || x >= 90) return [0, 0, 0, 0];
      const band = 0.55 + 0.45 * Math.sin((y / H) * Math.PI * 24);
      return [Math.round(200 * band), Math.round(120 * band), Math.round(230 * band), 255];
    });
    const perpInnerFp = new Uint8Array(W * H);
    for (let y = 20; y < H - 20; y += 1) {
      for (let x = 36; x < 84; x += 1) perpInnerFp[y * W + x] = 1;
    }
    const perpMatch = evaluatePhantomStripGeometryMatch({
      regionName: 'perp_stripes',
      poseImage: perpImg,
      footprintMask: perpInnerFp,
      axisInImage: [0, 1],
    });
    console.log(
      `  perpendicular cross-band match: sobelCos=${perpMatch.sobelTangentCosine.toFixed(4)} tensorCos=${perpMatch.tensorTangentCosine.toFixed(4)} failReasons=${perpMatch.failReasons.join(',')}`,
    );
    assert.equal(perpMatch.gMatch, 'low');
    assert.ok(perpMatch.effectiveTangentCosine < 0.15);
    assert.ok(perpMatch.failReasons.includes('tangent_misaligned'));
  },

  adjacentStripSeparationAnd4WayHybridRoutingOnSyntheticPhantom() {
    const { doc, originals } = buildSyntheticPhantomFixture();
    const skelBefore = writeSkel(doc);

    // Case A: Well-separated bone-aligned hair strands on a 1024x1024 unobstructed phantom reference pose
    const rendered = renderPhantomReferencePose(doc, originals, {
      animation: 'idle',
      timeSeconds: 0,
      canvasWidth: 1024,
      canvasHeight: 1024,
    });
    const resultA = planAndExtractPhantomAvatar({
      doc,
      originals,
      phantomPoseImage: rendered.image,
      viewport: rendered.viewport,
      targetPalette: '#f0b830',
    });

    // Skeleton must remain 100% untouched (`0` mesh vertex/weight/deform modification)
    assert.deepEqual(writeSkel(doc), skelBefore, 'planAndExtractPhantomAvatar must make 0 modifications to SkelDoc');

    // 1. High-visibility core & unobstructed bone-aligned hair strips -> `uv_backproject`
    for (const highPart of ['kl_tou', 'kl_shenti', 'kl_fa1', 'kl_fa2', 'kl_fa3']) {
      const dec = resultA.decisions.get(highPart);
      assert.ok(dec, `missing decision for ${highPart}`);
      assert.equal(dec.route, 'uv_backproject', `${highPart} expected uv_backproject, got ${dec.route} (${dec.reason})`);
      const tex = resultA.uvExtractedTextures.get(highPart);
      const orig = originals.get(highPart);
      assert.ok(tex && orig && tex.width === orig.width && tex.height === orig.height, `${highPart} UV texture dimensions preserved`);
    }
    for (const hairStrip of ['kl_fa1', 'kl_fa2', 'kl_fa3']) {
      const geom = resultA.decisions.get(hairStrip).geometry;
      assert.ok(geom.effectiveTangentCosine > 0.9, `${hairStrip} tangent cosine ${geom.effectiveTangentCosine} should exceed 0.9`);
      assert.ok(geom.boundarySeparation >= DEFAULT_PHANTOM_SPLIT_THRESHOLDS.minBoundarySeparation, `${hairStrip} boundarySeparation ${geom.boundarySeparation} should pass`);
    }

    // 2. Mid-visibility strip (`kl_fa_mid`, ~55% visible) -> `uv_directional_complete` with passing seam self-check
    const midDec = resultA.decisions.get('kl_fa_mid');
    assert.ok(midDec && midDec.vRef >= 0.45 && midDec.vRef < 0.70, `kl_fa_mid vRef=${midDec?.vRef}`);
    assert.equal(midDec.route, 'uv_directional_complete', `kl_fa_mid expected uv_directional_complete, got ${midDec.route} (${midDec.reason})`);
    assert.ok(midDec.seamSelfCheck?.passed, 'kl_fa_mid seam self-check should pass on smooth directional strip');

    // Verify Route 2 seam gradient self-check auto-demotes to `completion_sheet` under DEFAULT thresholds
    // when visible pixels on opposite sides of an occlusion band have a sharp conflicting gradient jump,
    // as well as when an explicit `maxSeamGradientJump` threshold is exceeded!
    const strictSeamPlan = planAndExtractPhantomAvatar({
      doc,
      originals,
      phantomPoseImage: rendered.image,
      viewport: rendered.viewport,
      maxSeamGradientJump: 0.0001,
    });
    const demotedMid = strictSeamPlan.decisions.get('kl_fa_mid');
    assert.equal(demotedMid.route, 'completion_sheet');
    assert.equal(demotedMid.demotedFromDirectionalComplete, true);
    assert.ok(strictSeamPlan.completionRegions.includes('kl_fa_mid'));

    // 3. Low-idle / high-hit strip (`kl_fa6`: idle 0%, hit@0.496s ~39.3%) -> promoted to `completionRegions` + real `planSheets()`!
    const fa6Dec = resultA.decisions.get('kl_fa6');
    console.log(`  synthetic kl_fa6: vRef=${fa6Dec.vRef.toFixed(4)} vMax=${fa6Dec.vMax.toFixed(4)} route=${fa6Dec.route}`);
    assert.equal(fa6Dec.vRef, 0);
    assert.ok(fa6Dec.vMax > 0.30 && fa6Dec.vMax < 0.50, `kl_fa6 vMax expected ~0.39, got ${fa6Dec.vMax}`);
    assert.equal(fa6Dec.route, 'completion_sheet');
    assert.ok(resultA.completionRegions.includes('kl_fa6'));
    assert.ok(resultA.completionSheets.length >= 1, 'completionRegions must be laid out via planSheets()');
    assert.ok(
      resultA.completionSheets.some((sheet) => sheet.slots.some((s) => s.regionName === 'kl_fa6')),
      'kl_fa6 must have a real slot on completionSheets',
    );

    // 4. Conservative non-deletion (`kl_dormant`: V_max <= 0.02) -> `preserve_or_harmonize`
    const dormantDec = resultA.decisions.get('kl_dormant');
    assert.equal(dormantDec.route, 'preserve_or_harmonize');
    assert.ok(resultA.preservedOrHarmonizedRegions.includes('kl_dormant'));
    assert.ok(resultA.preservedTextures.has('kl_dormant'), 'dormant slice texture must never be deleted');

    // Case B: Overpaint `kl_fa1`, `kl_fa2`, `kl_fa3` on the pose image as 1 solid featureless fused cape block!
    const fusedPose = cloneImage(rendered.image);
    const [a, , , d, tx, ty] = rendered.viewport.worldToImage;
    const capeMinX = Math.max(0, Math.floor(a * 95 + tx));
    const capeMaxX = Math.min(fusedPose.width - 1, Math.ceil(a * 225 + tx));
    const capeMinY = Math.max(0, Math.floor(d * 130 + ty));
    const capeMaxY = Math.min(fusedPose.height - 1, Math.ceil(d * -105 + ty));
    for (let y = capeMinY; y <= capeMaxY; y += 1) {
      for (let x = capeMinX; x <= capeMaxX; x += 1) {
        const idx = (y * fusedPose.width + x) * 4;
        fusedPose.rgba[idx] = 88;
        fusedPose.rgba[idx + 1] = 140;
        fusedPose.rgba[idx + 2] = 210;
        fusedPose.rgba[idx + 3] = 255;
      }
    }

    const resultFused = planAndExtractPhantomAvatar({
      doc,
      originals,
      phantomPoseImage: fusedPose,
      viewport: rendered.viewport,
    });
    for (const hairStrip of ['kl_fa1', 'kl_fa2', 'kl_fa3']) {
      const dec = resultFused.decisions.get(hairStrip);
      console.log(
        `  fused cape ${hairStrip}: route=${dec.route} boundarySep=${dec.geometry?.boundarySeparation.toFixed(4)} reasons=${dec.geometry?.failReasons.join(',')}`,
      );
      assert.equal(dec.gMatch, 'low', `${hairStrip} in fused cape block must fail G_match`);
      assert.ok(
        dec.geometry.boundarySeparation < DEFAULT_PHANTOM_SPLIT_THRESHOLDS.minBoundarySeparation,
        `${hairStrip} boundarySeparation (${dec.geometry.boundarySeparation}) must fail minBoundarySeparation`,
      );
      assert.ok(dec.geometry.failReasons.includes('fused_adjacent_strip'));
      assert.equal(dec.route, 'completion_sheet', `${hairStrip} must demote to completion_sheet instead of tearing cape`);
      assert.ok(resultFused.completionRegions.includes(hairStrip));
    }
    // Meanwhile `kl_tou` and `kl_shenti` are unaffected and still extract cleanly via `uv_backproject`
    assert.equal(resultFused.decisions.get('kl_tou').route, 'uv_backproject');
    assert.equal(resultFused.decisions.get('kl_shenti').route, 'uv_backproject');
  },

  real502SimaYiPhantomAvatarRoutingAndZeroMeshDeformDrift() {
    const simaYi = loadCustom502SimaYiIfPresent();
    if (!simaYi) {
      console.log('  (custom-c512e00e16e6 not present in workspace; skipping real 502 Sima Yi check)');
      return;
    }

    const { template, skelBytes, doc, atlasText, pagePma, originals, regionsByName } = simaYi;
    const skelSnapshotBefore = writeSkel(doc);

    // 1. Subtree auto-detection must find bone `38:bone195`, 40 phantom slots, and all 41 phantom regions (34 kl_* + 7 cape/sleeve slices)
    const subtree = detectPhantomSubtree(doc, originals);
    console.log(`  502 Sima Yi phantom subtree: rootBones=${subtree.rootBones.join(',')} slots=${subtree.slotIndices.length} regions=${subtree.regionNames.length}`);
    assert.equal(subtree.slotIndices.length, 40, 'expected 40 phantom slots under bone 38');
    assert.equal(subtree.regionNames.length, 41, 'expected 41 phantom regions (34 kl_* + 7 phantom cape/hair/sleeve parts)');
    assert.ok(subtree.regionNames.includes('kl_fa6'));
    assert.ok(subtree.regionNames.includes('yidai3'));
    assert.ok(subtree.regionNames.includes('z_houfa'));

    // 2. Reverse-DrawOrder transmittance visibility check on `kl_fa6` (`idle@0s` = 0%, `hit@0.496s` ≈ 39.3%)
    const phantomSlotSet = new Set(subtree.slotIndices);
    const visAtHit = computePhantomVisibilityStats(doc, originals, phantomSlotSet, ['kl_fa6'], 'hit', 0.496);
    const visAtIdle = computePhantomVisibilityStats(doc, originals, phantomSlotSet, subtree.regionNames, 'idle', 0);
    const fa6Idle = visAtIdle.get('kl_fa6');
    const fa6HitRef = visAtHit.get('kl_fa6').vRef;
    console.log(`  502 kl_fa6 visibility: idle@0s=${(fa6Idle.vRef * 100).toFixed(2)}%, hit@0.496s=${(fa6HitRef * 100).toFixed(2)}%, max=${(fa6Idle.vMax * 100).toFixed(2)}% (${fa6Idle.maxAnimation}@${fa6Idle.maxTimeSeconds?.toFixed(3)}s)`);
    assert.equal(fa6Idle.vRef, 0, 'kl_fa6 must have 0% visibility at idle@0s');
    assert.ok(fa6HitRef >= 0.35 && fa6HitRef <= 0.44, `kl_fa6 hit@0.496s visibility expected ~39.3%, got ${(fa6HitRef * 100).toFixed(2)}%`);

    // 3. Render a 2K (2048x2048) cyan-gold harmonized unobstructed phantom reference pose & run Stage 5 split
    const harmonizedOriginals = new Map();
    for (const [name, img] of originals) {
      harmonizedOriginals.set(
        name,
        subtree.regionNames.includes(name)
          ? harmonizeTextureOklab(img, { primary: { L: 0.76, C: 0.145, h: 196 } })
          : img,
      );
    }
    const pose2k = renderPhantomReferencePose(doc, harmonizedOriginals, {
      phantomSlots: phantomSlotSet,
      animation: 'idle',
      timeSeconds: 0,
      canvasWidth: 2048,
      canvasHeight: 2048,
    });

    const splitResult = planAndExtractPhantomAvatar({
      doc,
      template,
      originals,
      phantomPoseImage: pose2k.image,
      phantomSlots: phantomSlotSet,
      phantomRegions: subtree.regionNames,
      viewport: pose2k.viewport,
      visibilityByRegion: visAtIdle,
    });

    // Verify `kl_fa6` (and `kl_81`) promoted into `completionRegions` and laid out on `completionSheets`
    assert.equal(splitResult.decisions.get('kl_fa6').route, 'completion_sheet');
    assert.ok(splitResult.completionRegions.includes('kl_fa6'), 'kl_fa6 must be promoted to completionRegions');
    assert.ok(splitResult.completionRegions.includes('kl_81'), 'kl_81 (unmounted in idle, active in attack/skill) must be promoted to completionRegions');
    assert.ok(splitResult.completionSheets.length >= 1, 'completionSheets must be planned via real planSheets()');
    const scheduledCompletionSlots = splitResult.completionSheets.flatMap((s) => s.slots.map((sl) => sl.regionName));
    assert.ok(scheduledCompletionSlots.includes('kl_fa6'), 'kl_fa6 must appear in completionSheets slots');

    // Verify high-visibility phantom head (`kl_3`) & phantom torso (`kl_4`) & unobstructed parts extract clean UV textures
    for (const highPart of ['kl_3', 'kl_4', 'z_houfa']) {
      const dec = splitResult.decisions.get(highPart);
      assert.equal(dec.route, 'uv_backproject', `${highPart} expected uv_backproject, got ${dec?.route} (${dec?.reason})`);
      const extracted = splitResult.uvExtractedTextures.get(highPart);
      const orig = originals.get(highPart);
      assert.ok(extracted && extracted.width === orig.width && extracted.height === orig.height);
      const newHue = meanChromaticHueOf(extracted, 96, 0.04, 0.90);
      assert.ok(circularHueDistanceDeg(newHue, 196) < 20, `${highPart} back-projected texture should carry new cyan pose hue (~196°), got ${newHue.toFixed(1)}°`);
    }

    // Compile extracted UV textures back into the atlas and verify ZERO mesh vertex / weight / deform drift!
    const compiledAtlas = compilePhantomTexturesIntoAtlas({
      atlasText,
      pagesPma: [pagePma],
      textures: splitResult.readyTextures,
      regionsByName,
    });
    assert.equal(compiledAtlas.pagesPma.length, 1, 'in-place UV extraction keeps 1:1 original region dimensions on single atlas page');
    assert.deepEqual(writeSkel(doc), skelSnapshotBefore, '0 mesh vertex, bone weight, or deform timeline changes in SkelDoc');
    assert.equal(Buffer.compare(Buffer.from(writeSkel(readSkel(skelBytes))), Buffer.from(skelBytes)), 0);

    console.log(
      `  502 Stage 5 summary: uvExtracted=${splitResult.uvExtractedTextures.size}, completionRegions=${splitResult.completionRegions.length} (${splitResult.completionSheets.length} sheet(s)), preserved=${splitResult.preservedOrHarmonizedRegions.length}`,
    );
  },

  oklabColorRoundTripPaletteAnd502MagicFireHarmonization() {
    // 1. Perceptual sRGB <-> linear RGB <-> OKLab <-> OKLCh round-trip precision & gamut clamping
    for (const [r, g, b] of [
      [0, 0, 0],
      [255, 255, 255],
      [128, 128, 128],
      [195, 113, 217],
      [242, 188, 44],
      [36, 204, 228],
      [220, 42, 68],
    ]) {
      const lin = srgbToLinearRgb(r, g, b);
      const lab = linearRgbToOklab(lin.r, lin.g, lin.b);
      const lch = oklabToOklch(lab);
      const backLab = oklchToOklab(lch);
      const backLin = oklabToLinearRgb(backLab.L, backLab.a, backLab.b);
      assert.ok(Math.abs(backLin.r - lin.r) < 1e-6 && Math.abs(backLin.g - lin.g) < 1e-6 && Math.abs(backLin.b - lin.b) < 1e-6);
      const [rr, gg, bb] = oklchToSrgb(lch);
      assert.ok(Math.abs(rr - r) <= 1 && Math.abs(gg - g) <= 1 && Math.abs(bb - b) <= 1, `round-trip (${r},${g},${b}) -> (${rr},${gg},${bb})`);
    }

    // Out-of-gamut high chroma clamps C without skewing hue `h` or lightness `L`
    const clampedGold = clampOklchToSrgbGamut({ L: 0.82, C: 0.42, h: 84 });
    assert.ok(Math.abs(clampedGold.L - 0.82) < 1e-6);
    assert.ok(Math.abs(circularHueDistanceDeg(clampedGold.h, 84)) < 1e-6);
    assert.ok(clampedGold.C > 0.12 && clampedGold.C < 0.30);

    // 2. `extractDominantOklchPalette` extracts Gold & Cyan themes cleanly over `#808080` studio backdrop
    const makeCharacterRef = (mainRgb, accentRgb) =>
      makeImage(160, 160, (x, y) => {
        if (x < 16 || x >= 144 || y < 16 || y >= 144) return [128, 128, 128, 255]; // studio gray border
        if (x >= 60 && x < 100 && y >= 24 && y < 52) return [242, 214, 196, 255]; // pale face skin
        if (y >= 115) return accentRgb;
        if (x < 24) return [28, 28, 30, 255]; // neutral dark outline
        return mainRgb;
      });

    const goldRef = makeCharacterRef([236, 178, 38, 255], [198, 52, 46, 255]);
    const cyanRef = makeCharacterRef([34, 196, 218, 255], [46, 98, 224, 255]);
    const goldPalette = extractDominantOklchPalette(goldRef);
    const cyanPalette = extractDominantOklchPalette(cyanRef);
    console.log(
      `  extracted palettes: gold=(L=${goldPalette.primary.L.toFixed(2)}, C=${goldPalette.primary.C.toFixed(3)}, h=${goldPalette.primary.h.toFixed(1)}°), cyan=(L=${cyanPalette.primary.L.toFixed(2)}, C=${cyanPalette.primary.C.toFixed(3)}, h=${cyanPalette.primary.h.toFixed(1)}°)`,
    );
    assert.ok(goldPalette.primary.h >= 68 && goldPalette.primary.h <= 98, `expected gold hue ~84°, got ${goldPalette.primary.h}`);
    assert.ok(cyanPalette.primary.h >= 185 && cyanPalette.primary.h <= 220, `expected cyan hue ~205°, got ${cyanPalette.primary.h}`);
    assert.ok(circularHueDistanceDeg(goldPalette.primary.h, goldPalette.accent.h) >= 35, 'secondary crimson accent extracted');

    // 3. Synthetic purple magic fire fixture (with soft alpha, neutral dark smoke, saturated purple flame, and incandescent white glow core)
    const syntheticFire = makeImage(96, 96, (x, y) => {
      const r = Math.hypot(x - 47.5, y - 47.5) / 46;
      if (r >= 1) return [0, 0, 0, 0];
      if (r < 0.18) return [252, 249, 254, 255]; // incandescent hot white glow core (L > 0.97, C < 0.02)
      if (r < 0.30) return [245, 224, 252, 248]; // near-core hot glow halo (L > 0.91)
      if (r > 0.88) return [42, 41, 44, Math.round((1 - r) * 800)]; // neutral dark smoke fringe
      const alpha = Math.min(255, Math.round((1 - r) * 340));
      return [178, 72, 232, alpha]; // saturated purple magic flame
    });

    for (const [themeName, palette] of [
      ['gold', goldPalette],
      ['cyan', cyanPalette],
    ]) {
      const harmonized = harmonizeTextureOklab(syntheticFire, palette);
      assertAlphaByteIdentical(syntheticFire, harmonized, `syntheticFire->${themeName}`);

      const shiftedHue = meanChromaticHueOf(harmonized, 80, 0.05, 0.85);
      const hueErr = circularHueDistanceDeg(shiftedHue, palette.primary.h);
      console.log(`  synthetic purple fire -> ${themeName}: shiftedHue=${shiftedHue.toFixed(1)}° target=${palette.primary.h.toFixed(1)}° err=${hueErr.toFixed(2)}°`);
      assert.ok(hueErr < 10, `expected ${themeName} hue within 10°, got ${hueErr.toFixed(2)}°`);

      // Verify incandescent white glow core at center (48, 48) stays bright and unsaturated!
      const coreIdx = (48 * 96 + 48) * 4;
      const coreLch = srgbToOklch(harmonized.rgba[coreIdx], harmonized.rgba[coreIdx + 1], harmonized.rgba[coreIdx + 2]);
      assert.ok(coreLch.L > 0.95 && coreLch.C < 0.03, `white glow core must stay bright & unsaturated: L=${coreLch.L}, C=${coreLch.C}`);

      // Verify near-core halo (48, 36) did NOT get oversaturated
      const haloIdx = (36 * 96 + 48) * 4;
      const origHaloLch = srgbToOklch(syntheticFire.rgba[haloIdx], syntheticFire.rgba[haloIdx + 1], syntheticFire.rgba[haloIdx + 2]);
      const newHaloLch = srgbToOklch(harmonized.rgba[haloIdx], harmonized.rgba[haloIdx + 1], harmonized.rgba[haloIdx + 2]);
      assert.ok(newHaloLch.C <= origHaloLch.C + 1e-4, `glow halo chroma must not boost (${origHaloLch.C} -> ${newHaloLch.C})`);

      // Verify neutral smoke pixel stays byte-identical RGB
      const smokeIdx = (48 * 96 + 90) * 4;
      assert.deepEqual(
        Array.from(harmonized.rgba.subarray(smokeIdx, smokeIdx + 4)),
        Array.from(syntheticFire.rgba.subarray(smokeIdx, smokeIdx + 4)),
        'neutral smoke pixel must remain untouched',
      );

      // Verify PMA helper preserves alpha byte-for-byte and premultiplied invariant `r,g,b <= a`
      const firePma = premultiply(syntheticFire);
      const harmonizedPma = harmonizePmaTextureOklab(firePma, palette);
      assertAlphaByteIdentical(firePma, harmonizedPma, `syntheticFirePma->${themeName}`);
      for (let i = 0; i < harmonizedPma.rgba.length; i += 4) {
        const a = harmonizedPma.rgba[i + 3];
        assert.ok(
          harmonizedPma.rgba[i] <= a && harmonizedPma.rgba[i + 1] <= a && harmonizedPma.rgba[i + 2] <= a,
          `PMA invariant violated at byte ${i}`,
        );
      }
    }

    // 4. Real `502 魔神司马懿` purple magic fire textures (`kl_3`, `kl_31`, `kl_35`, `kl_fa6`) when available
    const simaYi = loadCustom502SimaYiIfPresent();
    if (simaYi) {
      for (const fxName of ['kl_3', 'kl_31', 'kl_35', 'kl_fa6']) {
        const src = simaYi.originals.get(fxName);
        assert.ok(src, `missing ${fxName} on 502 Sima Yi`);
        const origHue = meanChromaticHueOf(src, 64, 0.05, 0.86);
        assert.ok(origHue >= 285 && origHue <= 345, `${fxName} original hue should be purple (~310°), got ${origHue.toFixed(1)}°`);

        for (const [themeName, palette] of [
          ['gold', goldPalette],
          ['cyan', cyanPalette],
        ]) {
          const out = harmonizeTextureOklab(src, palette);
          assertAlphaByteIdentical(src, out, `502:${fxName}->${themeName}`);
          const newHue = meanChromaticHueOf(out, 64, 0.05, 0.86);
          const err = circularHueDistanceDeg(newHue, palette.primary.h);
          assert.ok(err < 14, `502 ${fxName} -> ${themeName} hue error ${err.toFixed(2)}° exceeded 14°`);

          // Confirm all bright white glow core pixels in `kl_3` / `kl_31` stay bright (`L >= 0.90`) and unsaturated (`C < 0.045`)
          let checkedWhiteCores = 0;
          for (let i = 0; i < src.rgba.length; i += 4) {
            if (src.rgba[i + 3] < 128) continue;
            const sLch = srgbToOklch(src.rgba[i], src.rgba[i + 1], src.rgba[i + 2]);
            if (sLch.L >= 0.93 && sLch.C <= 0.045) {
              checkedWhiteCores += 1;
              const dLch = srgbToOklch(out.rgba[i], out.rgba[i + 1], out.rgba[i + 2]);
              assert.ok(dLch.L >= 0.91 && dLch.C <= 0.046, `${fxName} glow core pixel oversaturated: L=${dLch.L}, C=${dLch.C}`);
            }
          }
          if (fxName === 'kl_3') {
            assert.ok(checkedWhiteCores >= 200, `expected >= 200 bright white glow core pixels in kl_3, checked ${checkedWhiteCores}`);
          }
        }
      }
      console.log('  502 Sima Yi real purple magic fire textures (kl_3, kl_31, kl_35, kl_fa6) harmonized to Gold & Cyan cleanly');
    }

    // Ensure `createImage` unused import guard isn't needed
    assert.equal(createImage(2, 2).rgba.length, 16);
  },
});
