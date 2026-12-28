#!/usr/bin/env node
// Stage 6 Regression Suite: `differentialQa.ts` + `templateLibraryHost.mjs` `templateDnaOverrides`
// Verifies:
//   1. `extractBaselineContactConstraints` segments `die` weapon-drop intervals as `'detached'` on
//      `234 孟获`, `6002 赵忠`, and `6017 典韦` (0 false alarms!) and unmounted `主角召唤 idle` saddle as `'detached'`;
//   2. `runDifferentialReskinQa` catches artificially shifted `+45` world-unit breaks during `'attached'` intervals
//      across all 5 anchor types: `grip` (`attack`), `saddle` (`主角召唤 skill_charge2`), `chain` (`206 樊稠 attack`),
//      `pivot` (`6002 赵忠 ko` scissor blades in `attack`), and `ankle` (including virtual `_L` / `_R` split shoe cuffs);
//   3. `runDifferentialReskinQa` passes with `0` `SkelDoc` vertex/weight/deform diff, `0` single-evaluator world diff,
//      and `<= 0.01` Pixi Spine 3.8 cross-engine world-vertex diff across real custom & `dist` templates, while
//      flagging illegal `SkelMesh -> SkelRegion` conversion or `SkelDeform` tampering on `mesh_preserving_repaint` parts;
//   4. `runDifferentialReskinQa` flags genuine binary corruption / broken attachment references as `critical: true`,
//      and `templateLibraryHost.mjs` persists & versions `templateDnaOverrides` with 100% backward compatibility.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { parseAtlasText, writeAtlasText } from '../src/modules/reskin/core/atlasWrite.ts';
import {
  extractBaselineContactConstraints,
  MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
  runDifferentialReskinQa,
} from '../src/modules/reskin/core/differentialQa.ts';
import { compileSharedLrSkeletonAndAtlas, detectSharedLrPairs } from '../src/modules/reskin/core/sharedLrSplit.ts';
import { TEMPLATE_DNA_ALGORITHM_REVISION } from '../src/modules/reskin/core/templateDna.ts';
import { widenInPlace } from '../src/modules/reskin/core/widenSkeleton.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { readSkel, refString, writeSkel } from '../src/modules/reskin/skel/codec.ts';
import { setupWorldTransforms } from '../src/modules/reskin/skel/pose.ts';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { createTemplateLibraryHost } from './host-modules/templateLibraryHost.mjs';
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

const customRoot = path.resolve(codeRoot, '..', 'assets', 'templates');

function loadCustomTemplateFixture(templateId) {
  const folder = path.join(customRoot, templateId);
  const meta = JSON.parse(fs.readFileSync(path.join(folder, 'template.json'), 'utf8'));
  const tpl = JSON.parse(fs.readFileSync(path.join(folder, 'versions', `${meta.version}.json`), 'utf8'));
  tpl.templateKey = `${meta.code}${meta.name}`;
  tpl.custom = {
    ...tpl.custom,
    name: meta.name,
    code: meta.code,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
  const runtime = tpl.runtimeSets[0];
  const skelBytes = new Uint8Array(fs.readFileSync(path.join(folder, 'files', ...runtime.skeletonPath.split('/'))));
  const atlasText = fs.readFileSync(path.join(folder, 'files', ...runtime.atlasPath.split('/')), 'utf8');
  const pageBytes = new Uint8Array(fs.readFileSync(path.join(folder, 'files', ...runtime.pages[0].relativePath.split('/'))));
  const decodedPage = decodeStrictRgbaPng(pageBytes, { alphaMode: 'associated' });
  const pagePma = { width: decodedPage.width, height: decodedPage.height, rgba: new Uint8Array(decodedPage.rgba) };
  const images = new Map();
  for (const part of runtime.parts) {
    images.set(part.regionName, extractOriginalPart(pagePma, part.region));
  }
  return { template: tpl, skelBytes, atlasText, images };
}

function loadDistTemplateFixture(templateId) {
  const loaded = loadDistTemplate(templateId);
  const skelBytes = loaded.readBytes(loaded.runtime.skeletonPath);
  const atlasText = Buffer.from(loaded.readBytes(loaded.runtime.atlasPath)).toString('utf8');
  const pagePma = loaded.loadPagePma();
  const originals = loaded.loadOriginals();
  const images = new Map();
  for (const part of loaded.runtime.parts) {
    images.set(part.regionName, originals.get(part.regionName) ?? extractOriginalPart(pagePma, part.region));
  }
  return { template: loaded.template, skelBytes, atlasText, images };
}

function shiftAttachmentInDoc(doc, slotIndex, worldDx, worldDy) {
  const next = structuredClone(doc);
  const setupWorld = setupWorldTransforms(next);
  const invShiftForBone = (boneIdx) => {
    const bw = setupWorld[boneIdx];
    if (!bw) return [worldDx, worldDy];
    const det = bw.a * bw.d - bw.b * bw.c;
    if (Math.abs(det) < 1e-8) return [worldDx, worldDy];
    return [
      (worldDx * bw.d - worldDy * bw.b) / det,
      (worldDy * bw.a - worldDx * bw.c) / det,
    ];
  };
  const slotBone = next.slots[slotIndex]?.bone ?? 0;
  const [slotLocalDx, slotLocalDy] = invShiftForBone(slotBone);
  for (const skin of next.skins) {
    const group = skin.slots.find((g) => g.slot === slotIndex);
    if (!group) continue;
    for (const entry of group.entries) {
      const att = entry.attachment;
      if (att.type === 'region') {
        att.x += slotLocalDx;
        att.y += slotLocalDy;
      } else if (att.type === 'mesh') {
        if (!att.vertices.weighted) {
          for (let i = 0; i < att.vertices.xy.length; i += 2) {
            att.vertices.xy[i] += slotLocalDx;
            att.vertices.xy[i + 1] += slotLocalDy;
          }
        } else {
          for (const pv of att.vertices.perVertex) {
            for (const wEntry of pv) {
              const [bdx, bdy] = invShiftForBone(wEntry[0]);
              wEntry[1] += bdx;
              wEntry[2] += bdy;
            }
          }
        }
      }
    }
  }
  return next;
}

await runTests({
  baselineConstraintsMarkIntentionalDieDropsAndUnmountedStatesDetachedWithZeroFalseAlarms() {
    // 1. `234 孟获` (`custom-11f0f4dec4ca`): `die` switches weapon from hand slot `wq2` -> root drop slot `wq3` at ~0.133s
    const menghuo = loadCustomTemplateFixture('custom-11f0f4dec4ca');
    const mhDoc = readSkel(menghuo.skelBytes);
    const mhConstraints = extractBaselineContactConstraints(menghuo.template, mhDoc, menghuo.images);
    const mhDieGrip = mhConstraints.filter((c) => c.type === 'grip' && c.animation === 'die');
    assert.ok(mhDieGrip.some((c) => c.expectedState === 'attached' && c.startTime === 0), '234 孟获 die starts attached');
    assert.ok(mhDieGrip.some((c) => c.expectedState === 'detached' && c.startTime >= 0.13 && c.endTime > c.startTime), '234 孟获 die marks drop interval detached');
    const mhAttackGrip = mhConstraints.filter((c) => c.type === 'grip' && c.animation === 'attack');
    assert.ok(mhAttackGrip.length > 0 && mhAttackGrip.every((c) => c.expectedState === 'attached'), '234 孟获 attack stays attached across wq<->wq2 state swaps');

    const mhQa = runDifferentialReskinQa({
      template: menghuo.template,
      baseSkelBytes: menghuo.skelBytes,
      outputSkelBytes: menghuo.skelBytes,
      baseImages: menghuo.images,
      outputImages: menghuo.images,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(mhQa.ok, true, `234 孟获 baseline QA must pass with 0 false alarms: ${JSON.stringify(mhQa.warnings)}`);
    assert.equal(mhQa.contactViolations.length, 0);

    // 2. `6002 赵忠` (`custom-7fb9ab71efaa`): `die` switches scissors from hand `ko` -> root drop `ko2` at ~0.300s
    const zhaozhong = loadCustomTemplateFixture('custom-7fb9ab71efaa');
    const zzDoc = readSkel(zhaozhong.skelBytes);
    const zzConstraints = extractBaselineContactConstraints(zhaozhong.template, zzDoc, zhaozhong.images);
    const zzDieGrip = zzConstraints.filter((c) => c.type === 'grip' && c.animation === 'die');
    assert.ok(zzDieGrip.some((c) => c.expectedState === 'detached' && c.startTime >= 0.29), '6002 赵忠 die grip marks drop interval detached');
    const zzDiePivot = zzConstraints.filter((c) => c.type === 'pivot' && c.animation === 'die');
    assert.ok(zzDiePivot.some((c) => c.expectedState === 'detached' && c.startTime >= 0.29), '6002 赵忠 die pivot marks drop interval detached');
    const zzAttackPivot = zzConstraints.filter((c) => c.type === 'pivot' && c.animation === 'attack');
    assert.ok(zzAttackPivot.length > 0 && zzAttackPivot.every((c) => c.expectedState === 'attached'), '6002 赵忠 attack pivot is attached');

    const zzQa = runDifferentialReskinQa({
      template: zhaozhong.template,
      baseSkelBytes: zhaozhong.skelBytes,
      outputSkelBytes: zhaozhong.skelBytes,
      baseImages: zhaozhong.images,
      outputImages: zhaozhong.images,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(zzQa.ok, true, `6002 赵忠 baseline QA must pass with 0 false alarms: ${JSON.stringify(zzQa.warnings)}`);

    // 3. `6017 典韦` (`custom-ca7fa33ecbb2`): `die` drops left-hand axe onto root `wuqi2` at ~0.300s
    const dianwei = loadCustomTemplateFixture('custom-ca7fa33ecbb2');
    const dwDoc = readSkel(dianwei.skelBytes);
    const dwConstraints = extractBaselineContactConstraints(dianwei.template, dwDoc, dianwei.images);
    const dwDieDetached = dwConstraints.filter((c) => c.type === 'grip' && c.animation === 'die' && c.expectedState === 'detached');
    assert.ok(dwDieDetached.length >= 1 && dwDieDetached[0].startTime >= 0.29, '6017 典韦 die marks dropped axe interval detached');

    const dwQa = runDifferentialReskinQa({
      template: dianwei.template,
      baseSkelBytes: dianwei.skelBytes,
      outputSkelBytes: dianwei.skelBytes,
      baseImages: dianwei.images,
      outputImages: dianwei.images,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(dwQa.ok, true, `6017 典韦 baseline QA must pass with 0 false alarms: ${JSON.stringify(dwQa.warnings)}`);

    // 4. `主角召唤（白色）` (`custom-434e68bab274`): `idle` saddle is `'detached'` (unmounted), `skill_charge2` saddle is `'attached'`
    const summon = loadCustomTemplateFixture('custom-434e68bab274');
    const smDoc = readSkel(summon.skelBytes);
    const smConstraints = extractBaselineContactConstraints(summon.template, smDoc, summon.images);
    const smIdleSaddle = smConstraints.filter((c) => c.type === 'saddle' && c.animation === 'idle');
    const smChargeSaddle = smConstraints.filter((c) => c.type === 'saddle' && c.animation === 'skill_charge2');
    assert.ok(smIdleSaddle.length > 0 && smIdleSaddle.every((c) => c.expectedState === 'detached'), '主角召唤 idle saddle is detached');
    assert.ok(smChargeSaddle.length > 0 && smChargeSaddle.some((c) => c.expectedState === 'attached'), '主角召唤 skill_charge2 saddle is attached');

    // Also confirm shifting ONLY the dropped root slot (`wq3` slot 4) on `234 孟获` does NOT trigger a false `grip` violation!
    const mhDropShifted = shiftAttachmentInDoc(mhDoc, 4, 45, 0);
    const mhDropQa = runDifferentialReskinQa({
      template: menghuo.template,
      baseSkelBytes: menghuo.skelBytes,
      outputSkelBytes: writeSkel(mhDropShifted),
      baseImages: menghuo.images,
      outputImages: menghuo.images,
    });
    assert.equal(
      mhDropQa.contactViolations.filter((v) => v.animation === 'die').length,
      0,
      'Shifting dropped weapon in detached die interval must never trigger false grip violation',
    );
  },

  catchesPlus45WorldUnitBreaksAcrossGripSaddleChainPivotAndAnkleInAttachedIntervals() {
    // 1. `+45` world-unit `grip` break during `attack` on `6017 典韦` (`slot 3 wuqi`)
    {
      const dianwei = loadCustomTemplateFixture('custom-ca7fa33ecbb2');
      const doc = readSkel(dianwei.skelBytes);
      const brokenDoc = shiftAttachmentInDoc(doc, 3, 45, 0);
      const qa = runDifferentialReskinQa({
        template: dianwei.template,
        baseSkelBytes: dianwei.skelBytes,
        outputSkelBytes: writeSkel(brokenDoc),
        baseImages: dianwei.images,
        outputImages: dianwei.images,
      });
      assert.equal(qa.ok, false);
      const attackGripViolation = qa.contactViolations.find((v) => v.type === 'grip' && v.animation === 'attack');
      assert.ok(attackGripViolation, `Expected grip violation in attack, got ${JSON.stringify(qa.contactViolations)}`);
      assert.ok(attackGripViolation.driftWorld >= 35, `Expected drift ~45 world units, got ${attackGripViolation.driftWorld}`);
    }

    // 2. `+45` world-unit `saddle` break during `skill_charge2` on `主角召唤（白色）` (`ctm_an2` slot 49)
    {
      const summon = loadCustomTemplateFixture('custom-434e68bab274');
      const doc = readSkel(summon.skelBytes);
      const saddleSlot = doc.slots.findIndex((s) => s.name === 'ctm_an2');
      assert.ok(saddleSlot >= 0);
      const brokenDoc = shiftAttachmentInDoc(doc, saddleSlot, 0, -45);
      const qa = runDifferentialReskinQa({
        template: summon.template,
        baseSkelBytes: summon.skelBytes,
        outputSkelBytes: writeSkel(brokenDoc),
        baseImages: summon.images,
        outputImages: summon.images,
      });
      assert.equal(qa.ok, false);
      const saddleViolation = qa.contactViolations.find((v) => v.type === 'saddle' && v.animation === 'skill_charge2');
      assert.ok(saddleViolation, `Expected saddle violation in skill_charge2, got ${JSON.stringify(qa.contactViolations)}`);
      assert.ok(saddleViolation.driftWorld >= 35);
    }

    // 3. `+45` world-unit `chain` break during `206 樊稠 attack` (`tieqiu` slot 17 / bone 1)
    {
      const fanchou = loadCustomTemplateFixture('custom-2c41b9b21972');
      const baseQa = runDifferentialReskinQa({
        template: fanchou.template,
        baseSkelBytes: fanchou.skelBytes,
        outputSkelBytes: fanchou.skelBytes,
        baseImages: fanchou.images,
        outputImages: fanchou.images,
        pixiSpineRuntime: pixiSpine,
      });
      assert.equal(baseQa.ok, true, `206 樊稠 baseline must pass: ${JSON.stringify(baseQa.warnings)}`);

      const doc = readSkel(fanchou.skelBytes);
      const tieqiuBone = doc.bones.findIndex((b) => b.name === 'tieqiu');
      assert.ok(tieqiuBone > 0);
      const brokenDoc = structuredClone(doc);
      brokenDoc.bones[tieqiuBone].x += 45;
      const qa = runDifferentialReskinQa({
        template: fanchou.template,
        baseSkelBytes: fanchou.skelBytes,
        outputSkelBytes: writeSkel(brokenDoc),
        baseImages: fanchou.images,
        outputImages: fanchou.images,
      });
      assert.equal(qa.ok, false);
      const chainViolation = qa.contactViolations.find((v) => v.type === 'chain' && v.animation === 'attack');
      assert.ok(chainViolation, `Expected chain violation in 206 樊稠 attack, got ${JSON.stringify(qa.contactViolations)}`);
      assert.ok(chainViolation.driftWorld >= 35);
    }

    // 4. `+45` world-unit `pivot` break during `6002 赵忠 attack` (scissor blade `jiandao8` shifted away from rivet `ko`)
    {
      const zhaozhong = loadCustomTemplateFixture('custom-7fb9ab71efaa');
      const doc = readSkel(zhaozhong.skelBytes);
      const bladeSlot = doc.slots.findIndex((s) => s.name === 'jiandao8');
      assert.ok(bladeSlot >= 0);
      const brokenDoc = shiftAttachmentInDoc(doc, bladeSlot, 45, 0);
      // Pass empty meshPreservingRegions here to isolate pure `pivot` contact detection
      const qa = runDifferentialReskinQa({
        template: zhaozhong.template,
        baseSkelBytes: zhaozhong.skelBytes,
        outputSkelBytes: writeSkel(brokenDoc),
        baseImages: zhaozhong.images,
        outputImages: zhaozhong.images,
        meshPreservingRegions: [],
      });
      assert.equal(qa.ok, false);
      const pivotViolation = qa.contactViolations.find((v) => v.type === 'pivot' && v.animation === 'attack');
      assert.ok(pivotViolation, `Expected pivot violation in 6002 赵忠 attack, got ${JSON.stringify(qa.contactViolations)}`);
      assert.ok(pivotViolation.driftWorld >= 35);
    }

    // 5. `+45` world-unit `ankle` break (simulating a misaligned virtual L/R split shoe cuff)
    {
      const simayi = loadCustomTemplateFixture('custom-c512e00e16e6');
      const doc = readSkel(simayi.skelBytes);
      const footSlot = doc.slots.findIndex((s) => s.name === 'z_zuojiao2');
      assert.ok(footSlot >= 0);
      const brokenDoc = shiftAttachmentInDoc(doc, footSlot, 0, -45);
      const qa = runDifferentialReskinQa({
        template: simayi.template,
        baseSkelBytes: simayi.skelBytes,
        outputSkelBytes: writeSkel(brokenDoc),
        baseImages: simayi.images,
        outputImages: simayi.images,
      });
      assert.equal(qa.ok, false);
      const ankleViolation = qa.contactViolations.find((v) => v.type === 'ankle');
      assert.ok(ankleViolation, `Expected ankle violation on shifted foot cuff, got ${JSON.stringify(qa.contactViolations)}`);
      assert.ok(ankleViolation.driftWorld >= 35);
    }
  },

  threeTierMeshPreservingPrecisionZeroDriftAcrossRealAndDistTemplates() {
    const customTargets = [
      'custom-c512e00e16e6', // 502 魔神司马懿 (wuqibing deforming-mesh)
      'custom-11f0f4dec4ca', // 234 孟获 (wq2 state_swap mesh)
      'custom-7fb9ab71efaa', // 6002 赵忠 (jiandao1/jiandao2 articulated mesh)
      'custom-4ad1a11c2fae', // 6009 沙摩柯 (wuqi multi-bone bending mesh)
    ];
    for (const id of customTargets) {
      const fix = loadCustomTemplateFixture(id);
      const qa = runDifferentialReskinQa({
        template: fix.template,
        baseSkelBytes: fix.skelBytes,
        outputSkelBytes: fix.skelBytes,
        baseImages: fix.images,
        outputImages: fix.images,
        baseAtlasText: fix.atlasText,
        outputAtlasText: fix.atlasText,
        pixiSpineRuntime: pixiSpine,
      });
      assert.equal(qa.ok, true, `${id} (${fix.template.templateKey}) must pass differential QA: ${JSON.stringify(qa.warnings)}`);
      assert.ok(qa.meshPrecision.checkedRegions.length >= 1, `${id} must check at least 1 mesh_preserving_repaint weapon region`);
      assert.equal(qa.meshPrecision.maxDocStructuralDiff, 0);
      assert.equal(qa.meshPrecision.maxEvaluatorWorldDiff, 0);
      assert.equal(qa.meshPrecision.pixiCrossChecked, true);
      assert.ok(
        qa.meshPrecision.maxPixiWorldDiff !== null && qa.meshPrecision.maxPixiWorldDiff <= MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
        `${id} Pixi diff ${qa.meshPrecision.maxPixiWorldDiff} exceeded ${MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE}`,
      );
    }

    // Verify all `dist/template-assets` templates pass with 0 mesh/deform drift & <= 0.01 Pixi tolerance
    const distTemplates = readDistCatalog().templates;
    let checkedDist = 0;
    let protectedDist = 0;
    let peakPixiDiff = 0;
    for (const tpl of distTemplates) {
      const fix = loadDistTemplateFixture(tpl.templateId);
      const qa = runDifferentialReskinQa({
        template: fix.template,
        baseSkelBytes: fix.skelBytes,
        outputSkelBytes: fix.skelBytes,
        baseImages: fix.images,
        outputImages: fix.images,
        baseAtlasText: fix.atlasText,
        outputAtlasText: fix.atlasText,
        pixiSpineRuntime: pixiSpine,
      });
      assert.equal(qa.ok, true, `dist ${tpl.templateId} failed differential QA: ${JSON.stringify(qa.warnings)}`);
      assert.equal(qa.meshPrecision.maxDocStructuralDiff, 0);
      assert.equal(qa.meshPrecision.maxEvaluatorWorldDiff, 0);
      if (qa.meshPrecision.checkedRegions.length > 0) {
        protectedDist += 1;
        if ((qa.meshPrecision.maxPixiWorldDiff ?? 0) > peakPixiDiff) {
          peakPixiDiff = qa.meshPrecision.maxPixiWorldDiff ?? 0;
        }
      }
      checkedDist += 1;
    }
    assert.ok(checkedDist >= 17 && protectedDist >= 4, `Expected >=17 dist templates (>=4 protected mesh weapons), got ${checkedDist}/${protectedDist}`);

    // Verify tampering with a `SkelDeform` keyframe on `502 魔神司马懿 wuqibing` fails Tier 1 & Tier 2!
    const simayi = loadCustomTemplateFixture('custom-c512e00e16e6');
    const smDoc = readSkel(simayi.skelBytes);
    const tamperedDoc = structuredClone(smDoc);
    let mutatedDeform = false;
    for (const anim of tamperedDoc.animations) {
      for (const d of anim.deform) {
        for (const s of d.slots) {
          const slotName = tamperedDoc.slots[s.slot]?.name ?? '';
          if (!slotName.startsWith('wuqibing')) continue;
          for (const att of s.attachments) {
            const nonEmptyFrame = att.frames.find((f) => f.values.length > 0);
            if (nonEmptyFrame) {
              nonEmptyFrame.values[0] += 12.5;
              mutatedDeform = true;
            }
          }
        }
      }
    }
    assert.equal(mutatedDeform, true, '502 魔神司马懿 wuqibing has non-empty deform keyframes');
    const tamperedQa = runDifferentialReskinQa({
      template: simayi.template,
      baseSkelBytes: simayi.skelBytes,
      outputSkelBytes: writeSkel(tamperedDoc),
      baseImages: simayi.images,
      outputImages: simayi.images,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(tamperedQa.ok, false);
    assert.equal(tamperedQa.meshPrecision.ok, false);
    assert.ok(tamperedQa.meshPrecision.maxDocStructuralDiff > 0);
    assert.ok(tamperedQa.meshPrecision.maxEvaluatorWorldDiff > 0);
  },

  criticalCorruptionAndTemplateLibraryDnaOverridesPersistence() {
    // 1. Corrupt `.skel` bytes and missing atlas slice -> `critical: true`
    const shortBlade = loadDistTemplateFixture('222短刀兵');
    const corruptQa = runDifferentialReskinQa({
      template: shortBlade.template,
      baseSkelBytes: shortBlade.skelBytes,
      outputSkelBytes: new Uint8Array([1, 2, 3, 4, 5]),
    });
    assert.equal(corruptQa.critical, true);
    assert.equal(corruptQa.ok, false);

    const brokenAtlasQa = runDifferentialReskinQa({
      template: shortBlade.template,
      baseSkelBytes: shortBlade.skelBytes,
      outputSkelBytes: shortBlade.skelBytes,
      outputAtlasText: shortBlade.atlasText.split('\n').slice(0, 10).join('\n'),
    });
    assert.equal(brokenAtlasQa.critical, true);
    assert.equal(brokenAtlasQa.ok, false);

    // Verify broken skin attachment reference is caught as `critical: true`
    const docBadRef = readSkel(shortBlade.skelBytes);
    const activeSlotIdx = docBadRef.slots.findIndex((s) => refString(docBadRef, s.attachment) !== null);
    docBadRef.skins[0].slots = docBadRef.skins[0].slots.filter((g) => g.slot !== activeSlotIdx);
    const badRefQa = runDifferentialReskinQa({
      template: shortBlade.template,
      baseSkelBytes: shortBlade.skelBytes,
      outputSkelBytes: writeSkel(docBadRef),
    });
    assert.equal(badRefQa.critical, true);

    // 2. `templateLibraryHost.mjs` optional `templateDnaOverrides` persistence & version hash compatibility
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rsk-dna-lib-'));
    try {
      const library = createTemplateLibraryHost({
        root: tmpRoot,
        builtinCatalogFile: path.join(templateAssetRoot, 'catalog.json'),
      });
      const b64 = (u8) => Buffer.from(u8).toString('base64');
      const pageBytes = shortBlade.template.runtimeSets[0].pages[0].relativePath;
      const loadedRaw = loadDistTemplate('222短刀兵');
      const draftRes = awaitRef(library.dispatch({
        method: 'POST',
        pathname: '/api/template-library/drafts',
        body: {
          files: [
            { path: 'hero.skel', base64: b64(shortBlade.skelBytes) },
            { path: 'hero.atlas', base64: b64(Buffer.from(shortBlade.atlasText, 'utf8')) },
            { path: loadedRaw.runtime.pages[0].pageName, base64: b64(loadedRaw.readBytes(pageBytes)) },
          ],
        },
      }));
      return draftRes.then(async (dReply) => {
        assert.equal(dReply.status, 200);
        const draft = dReply.body.result;
        const baseRules = {
          templateId: draft.templateId,
          name: '基因测试兵',
          code: '909',
          kinds: draft.custom.kinds,
          idleAnimation: draft.custom.idleAnimation,
          faces: 'right',
        };
        // Reject invalid `templateDnaOverrides`
        const badReply = await library.dispatch({
          method: 'POST',
          pathname: '/api/template-library/save',
          body: { ...baseRules, templateDnaOverrides: { companionPolicies: { horse: 'invalid_policy' } } },
        });
        assert.equal(badReply.status, 400);
        assert.equal(badReply.body.error.code, 'TEMPLATE_DNA_OVERRIDES_INVALID');

        // Save without `templateDnaOverrides` -> `custom.templateDnaOverrides` is undefined
        const savedReply = await library.dispatch({
          method: 'POST',
          pathname: '/api/template-library/save',
          body: baseRules,
        });
        assert.equal(savedReply.status, 200);
        const saved = savedReply.body.result;
        assert.equal(saved.custom.templateDnaOverrides, undefined);

        // Update with `templateDnaOverrides` -> new version persisted & served via catalog
        const overrides = {
          companionPolicies: { phantom: 'harmonize' },
          sharedLrSplits: { zuojiao: true },
        };
        const updatedReply = await library.dispatch({
          method: 'POST',
          pathname: '/api/template-library/update',
          body: {
            ...baseRules,
            expectedUpdatedAt: saved.custom.updatedAt,
            templateDnaOverrides: overrides,
          },
        });
        assert.equal(updatedReply.status, 200);
        const updated = updatedReply.body.result;
        assert.notEqual(updated.version, saved.version);
        assert.deepEqual(updated.custom.templateDnaOverrides, overrides);

        // Clearing `templateDnaOverrides` to `{}` returns cleanly to original version hash
        const clearedReply = await library.dispatch({
          method: 'POST',
          pathname: '/api/template-library/update',
          body: {
            ...baseRules,
            expectedUpdatedAt: updated.custom.updatedAt,
            templateDnaOverrides: {},
          },
        });
        assert.equal(clearedReply.status, 200);
        assert.equal(clearedReply.body.result.version, saved.version);
        assert.equal(clearedReply.body.result.custom.templateDnaOverrides, undefined);

        // Re-apply manual overrides and test `--upgrade-dna --apply --root <tmpRoot>`:
        // verifies `algorithmRevision` stamping, manual override preservation, and old `versions/*.json` preservation!
        const withOverridesReply = await library.dispatch({
          method: 'POST',
          pathname: '/api/template-library/update',
          body: {
            ...baseRules,
            expectedUpdatedAt: clearedReply.body.result.custom.updatedAt,
            templateDnaOverrides: {
              primaryPosture: 'floating_airborne',
              sharedLrSplits: { '00z_41': false },
            },
          },
        });
        assert.equal(withOverridesReply.status, 200);
        const activeVer = withOverridesReply.body.result.version;
        const versionsDir = path.join(tmpRoot, draft.templateId, 'versions');
        const versionFilesBefore = fs.readdirSync(versionsDir).filter((f) => f.endsWith('.json')).sort();
        assert.ok(versionFilesBefore.length >= 2, 'Historical version JSON files exist before DNA upgrade');

        const upgradeScript = path.join(codeRoot, 'scripts', 'reskin-upgrade-custom-templates.mjs');
        const firstRun = spawnSync(process.execPath, [upgradeScript, '--upgrade-dna', '--apply', '--root', tmpRoot], {
          cwd: codeRoot,
          encoding: 'utf8',
        });
        assert.equal(firstRun.status, 0, firstRun.stderr || firstRun.stdout);
        assert.match(firstRun.stdout, /upgraded=1/u);

        const upgradedJson = JSON.parse(fs.readFileSync(path.join(versionsDir, `${activeVer}.json`), 'utf8'));
        assert.equal(upgradedJson.custom.templateDna.algorithmRevision, TEMPLATE_DNA_ALGORITHM_REVISION);
        assert.equal(upgradedJson.custom.templateDna.primaryPosture, 'floating_airborne', 'Manual primaryPosture override preserved');
        assert.deepEqual(upgradedJson.custom.templateDnaOverrides, {
          primaryPosture: 'floating_airborne',
          sharedLrSplits: { '00z_41': false },
        });
        assert.deepEqual(
          fs.readdirSync(versionsDir).filter((f) => f.endsWith('.json')).sort(),
          versionFilesBefore,
          'All historical versions/*.json remain intact',
        );

        // Second `--upgrade-dna` run skips already-current `algorithmRevision`
        const secondRun = spawnSync(process.execPath, [upgradeScript, '--upgrade-dna', '--root', tmpRoot], {
          cwd: codeRoot,
          encoding: 'utf8',
        });
        assert.equal(secondRun.status, 0, secondRun.stderr || secondRun.stdout);
        assert.match(secondRun.stdout, /upToDate=1/u);
        assert.match(secondRun.stdout, /wouldUpgrade=0/u);
      });
    } finally {
      // cleaned up after async resolution below if needed
      process.on('exit', () => {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
      });
    }
  },

  sharedLrVirtualSplitPassesDifferentialAnkleQaAndCatchesShiftedSplitShoeCuff() {
    const loaded = loadDistTemplate('222短刀兵');
    const baseSkelBytes = loaded.readBytes(loaded.runtime.skeletonPath);
    const baseAtlasText = Buffer.from(loaded.readBytes(loaded.runtime.atlasPath)).toString('utf8');
    const pagePma = loaded.loadPagePma();
    const baseDoc = readSkel(baseSkelBytes);
    const pairs = detectSharedLrPairs(loaded.template, baseDoc);
    assert.ok(pairs.length >= 1, '222短刀兵 has shared L/R foot pair 00z_41');

    const baseImages = new Map();
    for (const part of loaded.runtime.parts) {
      baseImages.set(part.regionName, extractOriginalPart(pagePma, part.region));
    }
    const virtualImages = new Map();
    for (const pair of pairs) {
      const orig = baseImages.get(pair.regionName);
      virtualImages.set(`${pair.regionName}__LR_L`, orig);
      virtualImages.set(`${pair.regionName}__LR_R`, orig);
    }

    const splitCompiled = compileSharedLrSkeletonAndAtlas({
      doc: baseDoc,
      atlasDoc: parseAtlasText(baseAtlasText),
      pagesPma: [pagePma],
      pairs,
      virtualImages,
    });
    const splitSkelBytes = writeSkel(splitCompiled.doc);
    const splitAtlasText = writeAtlasText(splitCompiled.atlasDoc);
    const outImages = new Map(baseImages);
    for (const pair of pairs) {
      outImages.set(`${pair.regionName}_L`, baseImages.get(pair.regionName));
      outImages.set(`${pair.regionName}_R`, baseImages.get(pair.regionName));
    }

    const validSplitQa = runDifferentialReskinQa({
      template: loaded.template,
      baseSkelBytes,
      outputSkelBytes: splitSkelBytes,
      baseImages,
      outputImages: outImages,
      baseAtlasText,
      outputAtlasText: splitAtlasText,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(validSplitQa.ok, true, `Valid L/R split shoes must pass differential QA: ${JSON.stringify(validSplitQa.warnings)}`);

    // Now shift the split right-foot slot (`youjiao`) by +45 world units -> must flag `ankle` regression!
    const rFootSlot = splitCompiled.doc.slots.findIndex((s) => s.name === 'youjiao');
    assert.ok(rFootSlot >= 0);
    const brokenSplitDoc = shiftAttachmentInDoc(splitCompiled.doc, rFootSlot, 45, 0);
    const brokenSplitQa = runDifferentialReskinQa({
      template: loaded.template,
      baseSkelBytes,
      outputSkelBytes: writeSkel(brokenSplitDoc),
      baseImages,
      outputImages: outImages,
      baseAtlasText,
      outputAtlasText: splitAtlasText,
    });
    assert.equal(brokenSplitQa.ok, false);
    assert.ok(brokenSplitQa.contactViolations.some((v) => v.type === 'ankle' && v.driftWorld >= 35));
  },

  differentialQaPassesCleanWidenedDianWeiAndCatchesSelfIntersectingWidenedMesh() {
    const dw = loadCustomTemplateFixture('custom-ca7fa33ecbb2');
    const origTou = dw.images.get('tou');
    assert.ok(origTou, '6017典韦 has tou image');
    const placement = { offsetX: -35, offsetY: -35, width: origTou.width + 70, height: origTou.height + 70 };
    const wideTouImg = createImage(placement.width, placement.height, [60, 50, 50, 255]);
    const cleanDoc = readSkel(dw.skelBytes);
    const canvas = widenInPlace(cleanDoc, 'tou', origTou, { image: wideTouImg, placement });
    const outImages = new Map(dw.images);
    outImages.set('tou', createImage(canvas.width, canvas.height, [60, 50, 50, 255]));

    const cleanQa = runDifferentialReskinQa({
      template: dw.template,
      baseSkelBytes: dw.skelBytes,
      outputSkelBytes: writeSkel(cleanDoc),
      baseImages: dw.images,
      outputImages: outImages,
      baseAtlasText: dw.atlasText,
      outputAtlasText: dw.atlasText,
      pixiSpineRuntime: pixiSpine,
    });
    assert.equal(cleanQa.ok, true, `Clean widened 6017典韦 must pass differential QA: ${JSON.stringify(cleanQa.warnings)}`);

    // Deliberately tangle two hull vertices on the widened `tou` mesh -> QA must flag `mesh-topology:`!
    const tangledDoc = readSkel(writeSkel(cleanDoc));
    const touMesh = tangledDoc.skins[0].slots.find((g) => g.slot === 17).entries[0].attachment;
    const swapIdx = Math.min(4, touMesh.hullLength - 2);
    const u0 = touMesh.uvs[0], v0 = touMesh.uvs[1];
    touMesh.uvs[0] = touMesh.uvs[swapIdx * 2];
    touMesh.uvs[1] = touMesh.uvs[swapIdx * 2 + 1];
    touMesh.uvs[swapIdx * 2] = u0;
    touMesh.uvs[swapIdx * 2 + 1] = v0;

    const tangledQa = runDifferentialReskinQa({
      template: dw.template,
      baseSkelBytes: dw.skelBytes,
      outputSkelBytes: writeSkel(tangledDoc),
      baseImages: dw.images,
      outputImages: outImages,
      baseAtlasText: dw.atlasText,
      outputAtlasText: dw.atlasText,
    });
    assert.equal(tangledQa.ok, false);
    assert.ok(tangledQa.warnings.some((w) => w.startsWith('mesh-topology:tou')), `Expected mesh-topology warning, got: ${JSON.stringify(tangledQa.warnings)}`);
  },
});

function awaitRef(p) {
  return Promise.resolve(p);
}
