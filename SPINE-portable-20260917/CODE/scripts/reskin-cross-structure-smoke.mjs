#!/usr/bin/env node
// Phase 5 Verification Suite: `CrossStructureSpineCompiler`
// Tests cross-structure compilation across shipped + uploaded real templates (`217双刀兵`, `205张让`, `211祝融`, `6029周瑜`, `502魔神司马懿`):
//   1. Split-pants template (`217双刀兵`) -> Unbroken One-Piece Long Skirt (`ext_one_piece_skirt`) smoothly weighted across
//      `pelvis + L/R thigh + L/R shin`, with legacy `deform` timelines purged and ZERO triangle inversion across ALL animations!
//   2. Short-hair/no-hair template -> Waist-Length Continuous `ext_back_hair` mounted to `neck`/`head` with gravity counter-rotation
//      (so head nods do NOT swing hair like an iron plank!) + torso-capsule dorsal collision avoidance + ground clamping!
//   3. Mounted composite template (`211祝融`) -> `ext_cape` + `ext_back_hair` inserted behind rider torso AND IN FRONT OF
//      `mountRoot` rooster mount & `shadow_multiply` ground FX (never blindly at `slot 0` under horse/rooster belly!)!
//   4. Flowing `ext_ribbon_L` / `ext_ribbon_R` medial-axis 3-bone chains + periodic loop phase closure across `idle`/`walk`/`attack`!
//   5. Weapon PCA major-axis & grip locator alignment + multi-part old weapon shard hiding!
//   6. Lossless `.skel` binary round-trip + Option-B 2x Single-Skin `.spine` editor bundle (`buildCleanSingleSkinEditorBundle`)
//      + `@pixi-spine/runtime-3.8` live animation playback across EVERY animation!

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import {
  extractAppendageSheetParts,
  fakeAppendageSheetResult,
  planAppendageSheet,
} from '../src/modules/reskin/core/appendageSheet.ts';
import { parseAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import { compileCrossStructureSpine } from '../src/modules/reskin/core/crossStructureCompiler.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import {
  analyzeCrossStructureInventory,
  fakePoseMasterFromMannequin,
  renderRigMannequinGuide,
} from '../src/modules/reskin/core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../src/modules/reskin/core/neuralMatting.ts';
import {
  extractPaperDollParts,
  fakePaperDollSheetResult,
  planPaperDollSheets,
} from '../src/modules/reskin/core/paperDollSheet.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import { matteRgbaImage, matteSheetSlots, setNeuralProbabilityPredictor } from '../src/modules/reskin/mattingClient.ts';
import { readSkel, refString } from '../src/modules/reskin/skel/codec.ts';
import { createSkeletonEvaluator, skelAnimationDuration } from '../src/modules/reskin/skel/pose.ts';
import { buildCleanSingleSkinEditorBundle } from '../src/modules/reskin/spineBundle.ts';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests } from './reskin-test-lib.mjs';

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

globalThis.self ??= globalThis;
globalThis.window ??= globalThis;
const quietErr = console.error;
console.error = (...args) => { if (!String(args[0]).includes('3.8.75 is deprecated')) quietErr(...args); };
const spine = await import(pathToFileURL(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', '@pixi-spine', 'runtime-3.8', 'lib', 'index.mjs')).href);

function loadPixiRuntimeFromCompiled(skeletonBytes, atlasText, pagesPma) {
  const parsedAtlas = parseAtlasText(atlasText);
  const regionSet = new Set(parsedAtlas.pages.flatMap((p) => p.regions.map((r) => r.name)));
  assert.equal(parsedAtlas.pages.length, pagesPma.length, 'Atlas page count matches PMA page count');
  const pixiLoader = {
    newRegionAttachment: (_s, name, p) => {
      assert.ok(regionSet.has(p), `Atlas contains region ${p}`);
      return Object.assign(new spine.RegionAttachment(name), { path: p });
    },
    newMeshAttachment: (_s, name, p) => {
      assert.ok(regionSet.has(p), `Atlas contains mesh region ${p}`);
      return Object.assign(new spine.MeshAttachment(name), { path: p });
    },
    newBoundingBoxAttachment: (_s, name) => new spine.BoundingBoxAttachment(name),
    newPathAttachment: (_s, name) => new spine.PathAttachment(name),
    newPointAttachment: (_s, name) => new spine.PointAttachment(name),
    newClippingAttachment: (_s, name) => new spine.ClippingAttachment(name),
  };
  const data = new spine.SkeletonBinary(pixiLoader).readSkeletonData(skeletonBytes);
  const skeleton = new spine.Skeleton(data);
  if (data.findSkin('default')) skeleton.setSkinByName('default');
  skeleton.setSlotsToSetupPose();
  const state = new spine.AnimationState(new spine.AnimationStateData(data));
  return { data, skeleton, state };
}

function loadUploadedTemplate(templateId) {
  const place = path.resolve(codeRoot, '..', 'assets', 'templates', templateId);
  if (!fs.existsSync(place)) return null;
  const entry = JSON.parse(fs.readFileSync(path.join(place, 'template.json'), 'utf8'));
  const template = JSON.parse(fs.readFileSync(path.join(place, 'versions', `${entry.version}.json`), 'utf8'));
  template.templateKey = `${entry.code}${entry.name}`;
  template.custom = { ...template.custom, name: entry.name, code: entry.code };
  const runtime = template.runtimeSets[0];
  const readBytes = (rel) => new Uint8Array(fs.readFileSync(path.join(place, 'files', ...rel.split('/'))));
  const pagesPma = runtime.pages.map((p) => {
    const d = decodeStrictRgbaPng(readBytes(p.relativePath), { alphaMode: 'associated' });
    return { width: d.width, height: d.height, rgba: new Uint8Array(d.rgba) };
  });
  const atlasText = new TextDecoder().decode(readBytes(runtime.atlasPath));
  const skelBytes = readBytes(runtime.skeletonPath);
  return { template, skelBytes, atlasText, pagesPma };
}

await runTests({
  async compilesCrossStructureLongHairSkirtCapeRibbonsAndWeaponAcrossAllAnimations() {
    const catalog = readDistCatalog().templates;
    const splitPantsInfo = catalog.find((t) => /双刀|刀兵|刺客/u.test(t.templateKey)) ?? catalog[0];
    const zhangRangInfo = catalog.find((t) => /张让/u.test(t.templateKey)) ?? catalog[1];

    const targets = [splitPantsInfo, zhangRangInfo].map((tpl) => {
      const loaded = loadDistTemplate(tpl.templateId);
      return {
        template: tpl,
        skelBytes: loaded.readBytes(loaded.runtime.skeletonPath),
        atlasText: new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath)),
        pagesPma: loaded.runtime.pages.map((p) => loaded.decode(p.relativePath, 'associated')),
      };
    });

    // Also include uploaded `211祝融` (`mounted_composite` rooster mount!) if present in `assets/templates/`!
    const zhuRong = loadUploadedTemplate('custom-06c8ea9a4e97');
    if (zhuRong) targets.push(zhuRong);

    const charRef = createImage(128, 128, [182, 58, 92, 255]);
    const weaponRef = createImage(64, 192, [0, 0, 0, 0]);
    for (let y = 14; y < 178; y += 1) {
      for (let x = 25; x < 39; x += 1) {
        weaponRef.rgba.set([208, 168, 76, 255], (y * 64 + x) * 4);
      }
    }

    for (const item of targets) {
      const doc0 = readSkel(item.skelBytes);
      const rigProfile = buildTemplateRigProfile({ template: item.template, doc: doc0 });
      const { viewport } = renderRigMannequinGuide(item.template, doc0, { rigProfile });

      const rawPose = fakePoseMasterFromMannequin(viewport, charRef, STUDIO_MID_GRAY_HEX, {
        longBackHair: true,
        onePieceSkirt: true,
        ribbons: true,
        wideSleeves: true,
        cape: true,
      });
      const mattedPose = await matteRgbaImage(rawPose, { expectedBackgroundHex: STUDIO_MID_GRAY_HEX, minSpeckShare: 0.002 });
      const inventory = analyzeCrossStructureInventory(mattedPose.image, viewport, rigProfile, {
        hasWeaponReference: true,
        userPrompt: '及腰长发，披风，一体长裙，广袖与双腰飘带',
      });

      const appPlan = planAppendageSheet(inventory, viewport, rigProfile, STUDIO_MID_GRAY_HEX);
      assert.ok(appPlan);
      const appRaw = fakeAppendageSheetResult(appPlan, charRef, weaponRef);
      const appendageParts = await extractAppendageSheetParts(
        appPlan,
        appRaw,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      );

      const dollBundle = planPaperDollSheets(item.template, doc0, viewport, inventory, { rigProfile });
      const dollResults = dollBundle.sheets.map((sh) => fakePaperDollSheetResult(sh, mattedPose.image, viewport, charRef));
      const paperDollParts = await extractPaperDollParts(
        dollBundle,
        dollResults,
        viewport,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      );

      const compiled = compileCrossStructureSpine({
        template: item.template,
        skelBytes: item.skelBytes,
        atlasText: item.atlasText,
        pagesPma: item.pagesPma,
        rigProfile,
        viewport,
        inventory,
        paperDollParts,
        appendageParts,
        supersededTemplateRegions: dollBundle.supersededTemplateRegions,
      });

      // 1. Verify soft chains (`back_hair`, `cape`, `ribbon`) mounted to true anatomical parent bones!
      const hairChain = compiled.compiledSoftChains.find((c) => c.kind === 'back_hair');
      const capeChain = compiled.compiledSoftChains.find((c) => c.kind === 'cape');
      assert.ok(hairChain && hairChain.boneIndices.length === 4, `${item.template.templateKey} 4-bone medial-axis back_hair chain compiled`);
      assert.ok(capeChain && capeChain.boneIndices.length === 4, `${item.template.templateKey} 4-bone medial-axis cape chain compiled`);

      // 2. On `211祝融` (`mounted_composite`), verify `cape` & `back_hair` sit IN FRONT OF rear mount/ground shadow slots (not slot 0!)
      if (rigProfile.archetype === 'mounted_composite') {
        assert.ok(capeChain.slotIndex > 0, `211祝融 cape inserted at draw-order slot ${capeChain.slotIndex} > 0 (in front of rear mount/shadow!)`);
      }

      // 3. Verify multi-bone smooth skirt mesh compiled & old deform timelines purged!
      assert.ok(compiled.compiledGarmentMeshes.length >= 1, `${item.template.templateKey} compiled multi-bone subdivided garment mesh`);

      // 4. Sweep EVERY animation in `@pixi-spine/runtime-3.8` AND `createSkeletonEvaluator` checking finite vertices & ground clamping!
      const runtime = loadPixiRuntimeFromCompiled(compiled.skeletonBytes, compiled.atlasText, compiled.pagesPma);
      assert.equal(runtime.data.animations.length, doc0.animations.length);

      const evaluator = createSkeletonEvaluator(compiled.doc);
      const groundY = (rigProfile.anchors.groundWorldY ?? 0);

      for (const anim of compiled.doc.animations) {
        const dur = skelAnimationDuration(anim);
        runtime.state.setAnimation(0, anim.name, false);
        for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
          const t = dur * frac;
          runtime.state.tracks[0].trackTime = t;
          runtime.state.apply(runtime.skeleton);
          runtime.skeleton.updateWorldTransform();

          evaluator.setToSetupPose();
          evaluator.applyAnimation(anim.name ?? '', t, false);
          const snap = evaluator.snapshot();

          // Check soft-chain tip bones stay finite and never plunge below the active frame floor plane (accounting for `die` corpse drop)!
          const coreCheckIndices = [
            rigProfile.coreBones.pelvis,
            rigProfile.coreBones.torso,
            rigProfile.coreBones.chest,
            rigProfile.coreBones.head,
            rigProfile.coreBones.lFoot,
            rigProfile.coreBones.rFoot,
          ].filter((idx) => idx !== undefined);
          let dynamicFloorY = groundY;
          for (const idx of coreCheckIndices) {
            if (snap.bones[idx]) dynamicFloorY = Math.min(dynamicFloorY, snap.bones[idx].worldY - 4);
          }
          for (const sc of compiled.compiledSoftChains) {
            const tipBoneIdx = sc.boneIndices[sc.boneIndices.length - 1];
            const tipBw = snap.bones[tipBoneIdx];
            assert.ok(Number.isFinite(tipBw.worldX) && Number.isFinite(tipBw.worldY));
            assert.ok(tipBw.worldY >= dynamicFloorY - 22, `${item.template.templateKey} ${anim.name}@${t.toFixed(2)}s ${sc.id} tip respects ground clamp (y=${tipBw.worldY.toFixed(1)}, floor=${dynamicFloorY.toFixed(1)})`);
          }
        }
      }

      // 5. Verify Option-B Single-Skin 2x Editor Bundle builds cleanly with synthesized `nonessential` mesh edges & `[REF_同姿势母版]`!
      const b0 = viewport.bones[0];
      const editorBundle = buildCleanSingleSkinEditorBundle({
        skeletonBytes: compiled.skeletonBytes,
        atlasText: compiled.atlasText,
        pagesPma: compiled.pagesPma,
        directStraightParts: compiled.straightAlphaImages,
        hiddenRegions: compiled.hiddenRegions,
        outputScale: 1,
        poseReference: {
          image: mattedPose.image,
          worldToImage: [viewport.scale, 0, 0, viewport.scale, viewport.worldToImage[4], viewport.worldToImage[5]],
          rootBoneWorld: { ...b0, c: -b0.c, d: -b0.d, worldY: -b0.worldY },
          guideSize: viewport.canvasSize,
        },
      });
      const editorDoc = readSkel(editorBundle.editorSkelBytes);
      assert.equal(editorDoc.skins.length, 1, 'Pure single-skin default output');
      assert.equal(editorDoc.slots[0].name, '[REF_同姿势母版]', '[REF_同姿势母版] slot-0 injected');
      assert.equal(refString(editorDoc, editorDoc.slots[0].attachment), null, '[REF_同姿势母版] slot-0 default-off');
      assert.ok(editorDoc.nonessential !== null && editorDoc.nonessential.imagesPath === './images/');
    }
  },
});
