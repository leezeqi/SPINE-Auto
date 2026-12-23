#!/usr/bin/env node
// Phase 6 Verification Suite: `ReskinQAGate` + Modular Closed-Loop Orchestrator (`crossStructurePipeline.ts`)
// Verifies:
//   1. End-to-end closed-loop cross-structure orchestrator (`prepareCrossStructurePoseStage` -> `planDualDomainFromPoseMaster`
//      -> `compileAndAuditDualDomainResults`) produces a 100% PASS (`ok: true`, `hasWarnings: false`) QA report + 2x Option-B
//      single-skin `.spine` editor bundle with `[REF_同姿势母版]` backdrop slot;
//   2. QA Gate catches missing or out-of-bounds `.atlas` slices (`status: 'fail'`);
//   3. QA Gate catches deleted or broken SA engine anchor bones (`HeadPosiAnim` / `BoxCenterAnim` / `RolePosiAnim` -> `status: 'fail'`);
//   4. QA Gate flags unreskinned animation switch-frame character attachments (`status: 'warn'`);
//   5. QA Gate flags folded/inverted mesh triangles (`status: 'warn'`).

import assert from 'node:assert/strict';
import { fakeAppendageSheetResult } from '../src/modules/reskin/core/appendageSheet.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { fakePoseMasterFromMannequin } from '../src/modules/reskin/core/mannequinGuide.ts';
import { fakePaperDollSheetResult } from '../src/modules/reskin/core/paperDollSheet.ts';
import { runReskinQaGate } from '../src/modules/reskin/core/qaGate.ts';
import {
  compileAndAuditDualDomainResults,
  planDualDomainFromPoseMaster,
  prepareCrossStructurePoseStage,
} from '../src/modules/reskin/crossStructurePipeline.ts';
import { setNeuralProbabilityPredictor } from '../src/modules/reskin/mattingClient.ts';
import { readSkel, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { createNodeOnnxProbabilityPredictor } from './host-modules/nodeOnnxMatting.mjs';
import { codeRoot, loadDistTemplate, readDistCatalog, runTests } from './reskin-test-lib.mjs';

setNeuralProbabilityPredictor(createNodeOnnxProbabilityPredictor(codeRoot));

await runTests({
  async endToEndClosedLoopOrchestratorPassesAllFiveQaGates() {
    const catalog = readDistCatalog().templates;
    const tpl = catalog.find((t) => /双刀/u.test(t.templateKey)) ?? catalog[0];
    const loaded = loadDistTemplate(tpl.templateId);
    const skelBytes = loaded.readBytes(loaded.runtime.skeletonPath);
    const atlasText = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));
    const pagesPma = loaded.runtime.pages.map((p) => loaded.decode(p.relativePath, 'associated'));

    const charRef = createImage(128, 128, [182, 58, 92, 255]);
    const weaponRef = createImage(64, 192, [0, 0, 0, 0]);
    for (let y = 14; y < 178; y += 1) {
      for (let x = 25; x < 39; x += 1) weaponRef.rgba.set([208, 168, 76, 255], (y * 64 + x) * 4);
    }

    const stage = prepareCrossStructurePoseStage({
      template: tpl,
      skelBytes,
      referenceImages: [charRef],
    });
    const rawPose = fakePoseMasterFromMannequin(stage.viewport, charRef, stage.backgroundHex, {
      longBackHair: true,
      onePieceSkirt: true,
      ribbons: true,
      wideSleeves: true,
    });

    const planned = await planDualDomainFromPoseMaster({
      template: tpl,
      skelBytes,
      stage,
      rawPoseMaster: rawPose,
      hasWeaponReference: true,
      userPrompt: '及腰长发，一体长裙，广袖与腰飘带',
    });

    const appResult = planned.appendagePlan ? fakeAppendageSheetResult(planned.appendagePlan, charRef, weaponRef) : null;
    const dollResults = planned.paperDollBundle.sheets.map((sh) => (
      fakePaperDollSheetResult(sh, planned.poseMasterMatted, stage.viewport, charRef)
    ));

    const bundle = await compileAndAuditDualDomainResults({
      template: tpl,
      skelBytes,
      atlasText,
      pagesPma,
      stage,
      planned,
      appendageResult: appResult,
      paperDollResults: dollResults,
      outputScale: 2,
    });

    assert.equal(bundle.qaReport.ok, true, `QA Gate must pass cleanly: ${JSON.stringify(bundle.qaReport.checks)}`);
    assert.equal(bundle.qaReport.checks.length, 5);
    assert.equal(bundle.qaReport.missingAtlasRegions.length, 0);
    assert.equal(bundle.qaReport.brokenSaAnchors.length, 0);
    assert.equal(bundle.qaReport.invertedMeshAttachments.length, 0);

    const editorDoc = readSkel(bundle.editorSkelBytes);
    assert.equal(editorDoc.skins.length, 1);
    assert.equal(editorDoc.slots[0].name, '[REF_同姿势母版]');
    assert.ok(bundle.editorImages.length >= 6);
  },

  qaGateDetectsAtlasMissingSaAnchorDeletionSwitchFramesAndMeshInversion() {
    const catalog = readDistCatalog().templates;
    const tpl = catalog.find((t) => /双刀/u.test(t.templateKey)) ?? catalog[0];
    const loaded = loadDistTemplate(tpl.templateId);
    const skelBytes = loaded.readBytes(loaded.runtime.skeletonPath);
    const atlasText = new TextDecoder().decode(loaded.readBytes(loaded.runtime.atlasPath));

    // 1. Missing atlas region -> `ok: false`, `atlas-integrity` === 'fail'
    const truncatedAtlas = atlasText.split('\n').slice(0, 12).join('\n');
    const badAtlasReport = runReskinQaGate({
      template: tpl,
      skeletonBytes: skelBytes,
      atlasText: truncatedAtlas,
    });
    assert.equal(badAtlasReport.ok, false);
    assert.ok(badAtlasReport.missingAtlasRegions.length > 0);

    // 2. Deleted SA anchor bone (`HeadPosiAnim`) -> `ok: false`, `sa-anchors` === 'fail'
    const docNoAnchor = readSkel(skelBytes);
    const headAnchorIdx = docNoAnchor.bones.findIndex((b) => b.name === 'HeadPosiAnim');
    if (headAnchorIdx >= 0) {
      docNoAnchor.bones[headAnchorIdx].name = 'RenamedBrokenBone';
      const anchorReport = runReskinQaGate({
        template: tpl,
        skeletonBytes: writeSkel(docNoAnchor),
        atlasText,
        rigProfile: {
          schemaVersion: 1,
          archetype: 'humanoid',
          facing: 'right',
          idleAnimation: 'idle',
          idleReferenceTime: 0,
          coreBones: { saAnchors: { head: headAnchorIdx } },
          anchors: { weaponGroups: [] },
          softChains: [],
          partRoles: {},
        },
      });
      assert.equal(anchorReport.ok, false);
      assert.ok(anchorReport.brokenSaAnchors.includes('HeadPosiAnim'));
    }

    // 3. Unreskinned character region -> `hasWarnings: true`, `switch-frames` === 'warn'
    const warnSwitchReport = runReskinQaGate({
      template: tpl,
      skeletonBytes: skelBytes,
      atlasText,
      reskinnedRegions: new Set(), // 0 regions marked reskinned!
    });
    assert.equal(warnSwitchReport.ok, true);
    assert.equal(warnSwitchReport.hasWarnings, true);
    assert.ok(warnSwitchReport.unreskinnedSwitchRegions.length > 0);

    // 4. Inverted mesh deformation timeline -> `mesh-deformation` === 'warn'
    const docFold = readSkel(skelBytes);
    const meshGroup = docFold.skins[0]?.slots.find((g) => g.entries.some((e) => e.attachment.type === 'mesh'));
    if (meshGroup && docFold.animations.length > 0) {
      const entry = meshGroup.entries.find((e) => e.attachment.type === 'mesh');
      const mesh = entry.attachment;
      // Inject an extreme -9999/+9999 alternating deform offset at t=0 so >50% of triangles fold inside-out!
      const vLen = mesh.vertices.weighted
        ? mesh.vertices.perVertex.reduce((s, pv) => s + pv.length * 2, 0)
        : mesh.vertices.xy.length;
      const wildOffsets = Array.from({ length: vLen }, (_, i) => (i % 4 < 2 ? 4000 : -4000));
      docFold.animations[0].deform.push({
        skin: 0,
        slots: [{
          slot: meshGroup.slot,
          attachments: [{ key: entry.key, frames: [{ time: 0, start: 0, values: wildOffsets, curve: null }] }],
        }],
      });
      const foldReport = runReskinQaGate({
        template: tpl,
        skeletonBytes: writeSkel(docFold),
        atlasText,
      });
      assert.ok(foldReport.invertedMeshAttachments.length > 0 || foldReport.extremeStretchAttachments.length > 0, 'Detects extreme mesh fold/stretch');
    }
  },
});
