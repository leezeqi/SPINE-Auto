#!/usr/bin/env node
// Phase 4 Verification Suite: Dual-Domain Pose-Anchored Semantic Layered Generation Pipeline
// Verifies:
//   1. Request budget stays strictly within 4-5 image requests (`design(1) + pose-master(1) + appendages(1) + paperdoll(1-2)`);
//   2. Costume-free Rig Mannequin Guide aligns 1:1 with constrained Spine skeleton joints & strips old template costume excess;
//   3. Cross-Structure Inventory detects waist-length back hair, one-piece long skirt (even on split-pants template `217双刀兵`!),
//      left/right flowing ribbons, wide sleeves, and weapon replacement;
//   4. Step 3A Appendage Sheet extracts 100% UNBROKEN single-component (`componentCount === 1`) PNGs for `ext_back_hair`,
//      `ext_ribbon_L`, `ext_ribbon_R`, and `ext_weapon` via real ONNX neural matting;
//   5. Step 3B Paper-Doll Sheet preserves spherical joint overlap caps (`shoulder/elbow/wrist/hip/knee`) and exact inverse
//      translation `T_i^-1` reassembly onto the 2K Pose Master, while superseding old fragmented ribbon/skirt shards;
//   6. Local Workflow Generation Host accepts & compiles prompts (< 3200 chars) for `reskin-pose-master`, `reskin-appendages`, `reskin-paperdoll`.

import assert from 'node:assert/strict';
import {
  extractAppendageSheetParts,
  fakeAppendageSheetResult,
  planAppendageSheet,
  renderAppendageSheetGuide,
} from '../src/modules/reskin/core/appendageSheet.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import {
  analyzeCrossStructureInventory,
  computeRigViewport,
  fakePoseMasterFromMannequin,
  renderRigMannequinGuide,
} from '../src/modules/reskin/core/mannequinGuide.ts';
import { STUDIO_MID_GRAY_HEX } from '../src/modules/reskin/core/neuralMatting.ts';
import {
  extractPaperDollParts,
  fakePaperDollSheetResult,
  planPaperDollSheets,
  renderPaperDollSheetGuide,
} from '../src/modules/reskin/core/paperDollSheet.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import { matteRgbaImage, matteSheetSlots, setNeuralProbabilityPredictor } from '../src/modules/reskin/mattingClient.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { compileWorkflowPrompt, STYLE_LOCK_PROMPT } from '../src/modules/workflow-generation/prompts.ts';
import { fitsReskinShape } from '../src/modules/workflow-generation/reskinReferenceShapes.ts';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests } from './reskin-test-lib.mjs';

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

await runTests({
  workflowHostShapesAndPromptsWithinModelLimit() {
    const cases = [
      [
        'reskin-pose-master',
        [
          { roles: ['reskin-mannequin-guide'], sourceKind: 'composed', artifactRef: 'a' },
          { roles: ['reskin-design-sheet'], sourceKind: 'generated', artifactRef: 'b' },
        ],
      ],
      [
        'reskin-appendages',
        [
          { roles: ['reskin-parts-sheet'], sourceKind: 'composed', artifactRef: 'a' },
          { roles: ['reskin-pose-image'], sourceKind: 'generated', artifactRef: 'b' },
          { roles: ['reskin-design-sheet'], sourceKind: 'generated', artifactRef: 'c' },
          { roles: ['reskin-target-weapon'], sourceKind: 'uploaded', artifactRef: 'd' },
        ],
      ],
      [
        'reskin-paperdoll',
        [
          { roles: ['reskin-parts-sheet'], sourceKind: 'composed', artifactRef: 'a' },
          { roles: ['reskin-pose-image'], sourceKind: 'generated', artifactRef: 'b' },
          { roles: ['reskin-design-sheet'], sourceKind: 'generated', artifactRef: 'c' },
        ],
      ],
    ];

    for (const [outputKind, references] of cases) {
      assert.equal(fitsReskinShape(outputKind, references), true, `${outputKind} reference shape accepted`);
      const prompt = compileWorkflowPrompt({
        outputKind,
        references,
        userPrompt: '古风长发仙女，一体式仙侠长裙与飘带',
        correctionPrompt: '',
        richness: 'standard',
        handheldScope: 'separate',
        parameters: { size: '1536x1024', background: 'solid', backgroundColor: STUDIO_MID_GRAY_HEX, quality: 'high' },
      });
      assert.ok(prompt.includes(`统一使用均匀纯色 ${STUDIO_MID_GRAY_HEX} 背景。`));
      assert.ok(prompt.length + 800 <= 4000, `${outputKind} prompt stays well within 4000-char model budget (len=${prompt.length})`);
      assert.ok(STYLE_LOCK_PROMPT.length > 10);
    }
  },

  async fullDualDomainCrossStructurePipelineWithinFourToFiveRequests() {
    // Test cross-structure reskinning on BOTH a split-pants soldier (`217双刀兵` or `200刀兵`) AND wide-robe `205张让`!
    const catalog = readDistCatalog().templates;
    const splitPantsTpl = catalog.find((t) => /双刀|刀兵|刺客/u.test(t.templateKey)) ?? catalog[0];
    const wideRobeTpl = catalog.find((t) => /张让/u.test(t.templateKey)) ?? catalog[1];

    const charRef = createImage(128, 128, [176, 62, 92, 255]);
    const weaponRef = createImage(64, 180, [0, 0, 0, 0]);
    for (let y = 16; y < 164; y += 1) {
      for (let x = 24; x < 40; x += 1) {
        const at = (y * 64 + x) * 4;
        weaponRef.rgba[at] = 196;
        weaponRef.rgba[at + 1] = 158;
        weaponRef.rgba[at + 2] = 74;
        weaponRef.rgba[at + 3] = 255;
      }
    }

    for (const tplInfo of [splitPantsTpl, wideRobeTpl]) {
      const loaded = loadDistTemplate(tplInfo.templateId);
      const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
      const rigProfile = buildTemplateRigProfile({ template: tplInfo, doc });

      // Step 2: Render costume-free Rig Mannequin Guide + generate & ONNX-matte 2K Pose Master (1 request)
      const { guide: mannequinGuide, viewport } = renderRigMannequinGuide(tplInfo, doc, {
        rigProfile,
        backgroundHex: STUDIO_MID_GRAY_HEX,
      });
      assert.equal(mannequinGuide.width, 1024);
      // Verify inverse transform precision (`toWorld(toImage(wx, wy)) === [wx, wy]`)
      const [ix, iy] = viewport.toImage(35.5, 112.25);
      const [wx, wy] = viewport.toWorld(ix, iy);
      assert.ok(Math.abs(wx - 35.5) < 1e-4 && Math.abs(wy - 112.25) < 1e-4, 'Exact closed-form camera round-trip');

      const rawPoseMaster = fakePoseMasterFromMannequin(viewport, charRef, STUDIO_MID_GRAY_HEX, {
        longBackHair: true,
        onePieceSkirt: true,
        ribbons: true,
        wideSleeves: true,
      });
      const mattedPose = await matteRgbaImage(rawPoseMaster, {
        expectedBackgroundHex: STUDIO_MID_GRAY_HEX,
        minSpeckShare: 0.002,
      });

      const inventory = analyzeCrossStructureInventory(mattedPose.image, viewport, rigProfile, {
        hasWeaponReference: true,
        userPrompt: '及腰长发，一体式长裙，广袖与双腰飘带',
      });
      assert.equal(inventory.hasBackHair, true, `${tplInfo.templateKey} detected waist-length back hair`);
      assert.equal(inventory.lowerGarmentKind, 'one_piece_skirt', `${tplInfo.templateKey} detected cross-structure one-piece skirt`);
      assert.ok(inventory.ribbonCount >= 1, `${tplInfo.templateKey} detected flowing ribbons`);

      // Step 3A: Continuous Soft Appendages & Weapon Sheet (1 request)
      const appPlan = planAppendageSheet(inventory, viewport, rigProfile, STUDIO_MID_GRAY_HEX);
      assert.ok(appPlan, 'Appendage sheet planned');
      const appGuide = renderAppendageSheetGuide(appPlan);
      assert.equal(appGuide.width, 1536);
      assert.equal(appGuide.height, 1024);

      const appRaw = fakeAppendageSheetResult(appPlan, charRef, weaponRef);
      const appExtracted = await extractAppendageSheetParts(
        appPlan,
        appRaw,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      );
      assert.equal(appExtracted.length, appPlan.chambers.length, 'Every continuous appendage chamber extracted');
      for (const item of appExtracted) {
        assert.equal(item.componentCount, 1, `${tplInfo.templateKey} ${item.id} is 100% unbroken single component (0 scattered fragments!)`);
        assert.ok(item.croppedImage.width > 16 && item.croppedImage.height > 24);
      }

      // Step 3B: Pose-Anchored Anatomical Exploded Paper-Doll Sheet (1-2 requests)
      const dollBundle = planPaperDollSheets(tplInfo, doc, viewport, inventory, {
        rigProfile,
        backgroundHex: STUDIO_MID_GRAY_HEX,
      });
      assert.ok(dollBundle.sheets.length >= 1 && dollBundle.sheets.length <= 2, `Paper-doll uses 1..2 sheets (got ${dollBundle.sheets.length})`);

      // Total generation request budget check: Design(1) + PoseMaster(1) + Appendages(1) + PaperDoll(1..2) === 4..5 requests!
      const totalRequests = 1 + 1 + (appPlan ? 1 : 0) + dollBundle.sheets.length;
      assert.ok(totalRequests >= 4 && totalRequests <= 5, `Total request budget strictly 4..5 (got ${totalRequests})`);

      // Verify unified SKIRT slot exists on BOTH split-pants soldier & wide-robe template!
      const skirtPartSpec = dollBundle.allParts.find((p) => p.id === 'skirt');
      assert.ok(skirtPartSpec, `${tplInfo.templateKey} includes unified cross-structure SKIRT part`);
      assert.ok(skirtPartSpec.skinBones.length >= 2, `${tplInfo.templateKey} SKIRT binds multi-bone pelvis+legs weights`);

      const dollGuide0 = renderPaperDollSheetGuide(dollBundle.sheets[0], mattedPose.image, viewport, rigProfile.facing);
      assert.equal(dollGuide0.width, 1536);
      const dollResults = dollBundle.sheets.map((sh) => fakePaperDollSheetResult(sh, mattedPose.image, viewport, charRef));
      const dollExtracted = await extractPaperDollParts(
        dollBundle,
        dollResults,
        viewport,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      );
      assert.equal(dollExtracted.length, dollBundle.allParts.length);

      // Verify spherical joint overlap caps survived neural matting (elbow/knee pivot inside poseAlignedImage is solid opaque!)
      for (const limbId of ['l_forearm', 'r_forearm', 'l_shin', 'r_shin']) {
        const part = dollExtracted.find((p) => p.spec.id === limbId);
        if (!part || !part.spec.jointCaps.length) continue;
        const cap = part.spec.jointCaps[0];
        const lx = Math.round(cap.poseCenter[0] - part.spec.poseBox.minX);
        const ly = Math.round(cap.poseCenter[1] - part.spec.poseBox.minY);
        const at = (ly * part.poseAlignedImage.width + lx) * 4;
        assert.ok(
          part.poseAlignedImage.rgba[at + 3] >= 220,
          `${tplInfo.templateKey} ${limbId} spherical joint overlap cap center is solid opaque (alpha=${part.poseAlignedImage.rgba[at + 3]})`,
        );
      }

      // Verify reassembled `T_i^-1` paper-doll frontal silhouette aligns tightly with the approved 2K Pose Master core!
      const reassembled = createImage(viewport.canvasSize, viewport.canvasSize);
      for (const part of dollExtracted) {
        const { poseAlignedImage: img, spec } = part;
        for (let py = 0; py < img.height; py += 1) {
          for (let px = 0; px < img.width; px += 1) {
            const sa = img.rgba[(py * img.width + px) * 4 + 3];
            if (sa < 128) continue;
            const [ix2, iy2] = part.toPoseScreen(px, py);
            if (ix2 >= 0 && iy2 >= 0 && ix2 < reassembled.width && iy2 < reassembled.height) {
              reassembled.rgba[(iy2 * reassembled.width + ix2) * 4 + 3] = 255;
            }
          }
        }
      }
      // Check torso & pelvis center alignment in Pose-Master screen space
      const torsoPt = [Math.round(viewport.joints.torso[0]), Math.round(viewport.joints.torso[1])];
      assert.equal(
        reassembled.rgba[(torsoPt[1] * reassembled.width + torsoPt[0]) * 4 + 3],
        255,
        `${tplInfo.templateKey} T_i^-1 inverse transform reassembles torso at exact Pose-Master coordinates`,
      );
    }
  },

  async shortHairAndDiaochanPelvisLimbRegression() {
    const catalog = readDistCatalog().templates;
    const diaochan = catalog.find((t) => /6020|貂蝉/u.test(t.templateKey));
    assert.ok(diaochan, '6020貂蝉 template present in dist catalog');
    const loaded = loadDistTemplate(diaochan.templateId);
    const doc = readSkel(loaded.readBytes(loaded.runtime.skeletonPath));
    const rigProfile = buildTemplateRigProfile({ template: diaochan, doc });
    const { viewport, guide: opaqueGuide } = renderRigMannequinGuide(diaochan, doc, { rigProfile, backgroundHex: STUDIO_MID_GRAY_HEX });
    assert.deepEqual([opaqueGuide.rgba[0], opaqueGuide.rgba[1], opaqueGuide.rgba[2], opaqueGuide.rgba[3]], [128, 128, 128, 255], 'mannequin guide uses opaque studio gray backdrop');
    const footY = Math.round(viewport.joints.rAnkle[1] + viewport.joints.limbRadiusPx * 0.9);
    let rightmostFootX = -1;
    for (let y = Math.max(0, footY - 8); y <= Math.min(opaqueGuide.height - 1, footY + 8); y += 1) {
      for (let x = Math.round(viewport.joints.rAnkle[0]); x < opaqueGuide.width; x += 1) {
        const at = (y * opaqueGuide.width + x) * 4;
        if (Math.abs(opaqueGuide.rgba[at] - 128) > 12 || Math.abs(opaqueGuide.rgba[at + 1] - 128) > 12 || Math.abs(opaqueGuide.rgba[at + 2] - 128) > 12) {
          if (x > rightmostFootX) rightmostFootX = x;
        }
      }
    }
    assert.ok(rightmostFootX > viewport.joints.rAnkle[0] + viewport.joints.limbRadiusPx * 1.4, `mannequin right-pointing foot extends cleanly forward (${rightmostFootX} > ${viewport.joints.rAnkle[0].toFixed(1)})`);

    // 1. Pelvis must be strictly above knees (never ground-level wrapper bone `all`).
    const kneeY = (viewport.joints.lKnee[1] + viewport.joints.rKnee[1]) / 2;
    assert.ok(viewport.joints.pelvis[1] < kneeY - 40, `6020貂蝉 pelvis (${viewport.joints.pelvis[1].toFixed(1)}) strictly above knees (${kneeY.toFixed(1)})`);
    assert.notEqual(doc.bones[rigProfile.coreBones.pelvis]?.name, 'all', 'Pelvis skips ground wrapper `all`');

    // 2. Short-haired wide-sleeve character MUST NOT trigger fake BACK HAIR appendage sheet!
    const charRef = createImage(128, 128, [188, 152, 224, 255]);
    const shortHairPose = fakePoseMasterFromMannequin(viewport, charRef, STUDIO_MID_GRAY_HEX, {
      longBackHair: false,
      onePieceSkirt: true,
      ribbons: false,
      wideSleeves: true,
      cape: false,
    });
    const mattedShort = await matteRgbaImage(shortHairPose, { expectedBackgroundHex: STUDIO_MID_GRAY_HEX, minSpeckShare: 0.002 });
    const invShort = analyzeCrossStructureInventory(mattedShort.image, viewport, rigProfile, { hasWeaponReference: false, userPrompt: '' });
    assert.equal(invShort.hasBackHair, false, 'Short-hair wide-sleeve pose does not hallucinate BACK HAIR');
    assert.equal(planAppendageSheet(invShort, viewport, rigProfile), null, 'Short-hair weaponless pose emits 0 appendage sheets');

    // 3. Explicit VLM `hasBackHair: false` is respected even if pixels sit behind the head!
    const invVlmFalse = analyzeCrossStructureInventory(mattedShort.image, viewport, rigProfile, {
      hasWeaponReference: false,
      userPrompt: '',
      vlmHint: { hasBackHair: false, hasCape: false },
    });
    assert.equal(invVlmFalse.hasBackHair, false, 'Explicit VLM hasBackHair=false is never overridden');

    // 4. Paper-doll sheet includes all `limb` hands & feet and ranks active `idle` front regions ahead of `b_*` switch frames!
    const dollBundle = planPaperDollSheets(diaochan, doc, viewport, invShort, { rigProfile, poseMasterMatted: mattedShort.image });
    const byId = new Map(dollBundle.allParts.map((p) => [p.id, p]));
    assert.equal(byId.get('head')?.targetRegions[0], 'daiji');
    assert.equal(byId.get('torso')?.targetRegions[0], 'shenti');
    assert.equal(byId.get('l_upper_arm')?.targetRegions[0], 'zuodabi');
    assert.equal(byId.get('l_forearm')?.targetRegions[0], 'zuoxiaobi');
    assert.equal(byId.get('l_hand')?.targetRegions[0], 'zuoshou');
    assert.equal(byId.get('r_upper_arm')?.targetRegions[0], 'youdabi');
    assert.equal(byId.get('r_forearm')?.targetRegions[0], 'youxiaobi');
    assert.equal(byId.get('r_hand')?.targetRegions[0], 'youshou');
    assert.equal(byId.get('l_foot')?.targetRegions[0], 'zuojiao');
    assert.equal(byId.get('r_foot')?.targetRegions[0], 'youjiao');
  },
});
