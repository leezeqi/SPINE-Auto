#!/usr/bin/env node
// Verification Suite for Template View-Driven Multi-View Reskin Pipeline:
//   1. Real custom template view clustering (570 Tamamo, 511 He Jin, 800 Zhao Yun, 91407 Cai Wenji, 1502451 Lu Zhi, 316 Zhou Tai)
//   2. View-isolated sheet packing (`planSheetsByViewGroup`) & zero regression on single-view templates
//   3. Cross-view `structureFamily` omission cascade with core-anatomy protection
//   4. Design-leading `[sheet, design, pose]` vs pose-leading `[sheet, pose, design]` reference routing & zero-drift prompt compilation
//   5. Single-view design-skip `reskin-pose` shape (`[guide, target-character]`) with zero `图0` artifacts
//   6. Mode A `1536x1024` composite multi-view pose guide composition & lossless panel slicing
//   7. VLM calibration patch normalization for `viewGroups` + `structureFamily` + `dropAsCompanion`

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decodeStrictRgbaPng } from '../src/modules/image-processing/pngCodec.ts';
import { extractOriginalPart } from '../src/modules/reskin/core/atlasPage.ts';
import { normalizeVlmCalibrationPatch } from '../src/modules/reskin/core/calibrationSheet.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { viewSheetPromptNote } from '../src/modules/reskin/core/freePart.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { buildTemplateRigProfile } from '../src/modules/reskin/core/rigProfiler.ts';
import { buildTemplateDna } from '../src/modules/reskin/core/templateDna.ts';
import { buildRigPoseFrame, overlayFacelessPoseDummyHead } from '../src/modules/reskin/core/mannequinGuide.ts';
import { fitHead, headGauge } from '../src/modules/reskin/core/headFit.ts';
import { headPlacement } from '../src/modules/reskin/core/headPicture.ts';
import { extractFreePartsFromPose, headMarks, lineUp, MIN_MATCH } from '../src/modules/reskin/core/growth.ts';
import { planSheets, planSheetsByViewGroup } from '../src/modules/reskin/core/sheet.ts';
import {
  describeTemplateAlignmentSlots,
  sanitizeAndEnforceSlotAlignment,
} from '../src/modules/reskin/core/slotAlignment.ts';
import { buildSlotLabels, chineseSlotLabelOf } from '../src/modules/reskin/core/slotLabels.ts';
import {
  analyzeTemplateViewGroups,
  attachViewGroupsToRigProfile,
  composeMultiViewPoseGuide,
  computeCompositePanelViewports,
  MULTI_VIEW_PANEL_H,
  sliceMultiViewPoseResult,
} from '../src/modules/reskin/core/viewGroups.ts';
import {
  buildMultiViewPosePromptExtra,
  buildSheetsStepPromptPreviews,
  buildSingleSecondaryViewPosePromptExtra,
  compileReskinPreviewPrompt,
} from '../src/modules/reskin/promptPreview.ts';
import { readSkel } from '../src/modules/reskin/skel/codec.ts';
import { compileWorkflowPrompt } from '../src/modules/workflow-generation/prompts.ts';
import { fitsReskinShape, reskinRolePosition } from '../src/modules/workflow-generation/reskinReferenceShapes.ts';
import { codeRoot, loadDistTemplate, pixelAt, runTests } from './reskin-test-lib.mjs';

const customTemplatesRoot = path.resolve(codeRoot, '..', 'assets', 'templates');

function findCustomTemplate(matcher) {
  if (!fs.existsSync(customTemplatesRoot)) return null;
  for (const dir of fs.readdirSync(customTemplatesRoot)) {
    const tJson = path.join(customTemplatesRoot, dir, 'template.json');
    if (!fs.existsSync(tJson)) continue;
    const meta = JSON.parse(fs.readFileSync(tJson, 'utf8'));
    const hay = `${dir} ${meta.name ?? ''} ${meta.code ?? ''} ${meta.templateKey ?? ''}`;
    if (!matcher(hay, meta)) continue;
    const baseDir = path.join(customTemplatesRoot, dir);
    const verFile = path.join(baseDir, 'versions', `${meta.version}.json`);
    if (!fs.existsSync(verFile)) continue;
    const vj = JSON.parse(fs.readFileSync(verFile, 'utf8'));
    const template = vj.template ?? vj;
    const runtime = template.runtimeSets[0];
    const filesDir = path.join(baseDir, 'files', 'export');
    const exportFiles = fs.existsSync(filesDir) ? fs.readdirSync(filesDir) : [];
    const skelFile = exportFiles.find((f) => f.endsWith('.skel'));
    const pngFile = exportFiles.find((f) => f.endsWith('.png'));
    if (!skelFile || !pngFile) continue;
    const readSkelBytes = () => new Uint8Array(fs.readFileSync(path.join(filesDir, skelFile)));
    const loadOriginals = () => {
      const pngBytes = new Uint8Array(fs.readFileSync(path.join(filesDir, pngFile)));
      const pageImg = decodeStrictRgbaPng(pngBytes, {
        alphaMode: 'associated',
        rejectColorInterpretationMetadata: false,
        maxDecodedBytes: 128 * 1024 * 1024,
      });
      const originals = new Map();
      for (const part of runtime.parts) {
        try {
          originals.set(
            part.regionName,
            extractOriginalPart({ width: pageImg.width, height: pageImg.height, rgba: pageImg.rgba }, part.region),
          );
        } catch {
          // optional
        }
      }
      return originals;
    };
    return { template, runtime, readSkelBytes, loadOriginals };
  }
  return null;
}

await runTests({
  chineseLabelsSupportSidePrefixAndBackHead() {
    assert.equal(chineseSlotLabelOf('SIDE HEAD'), '侧面头部');
    assert.equal(chineseSlotLabelOf('BK HEAD'), '背面头部');
    assert.equal(chineseSlotLabelOf('SIDE L SKIRT'), '侧面左裙摆');
  },

  compositeMultiViewPoseGuideAndLosslessSlicing() {
    const p1 = createImage(256, 256, [210, 40, 40, 255]);
    const p2 = createImage(256, 256, [40, 195, 60, 255]);
    const p3 = createImage(256, 256, [45, 80, 220, 255]);
    const composed = composeMultiViewPoseGuide(
      [
        { viewGroupId: 'view_front', view: 'front', label: '正面', guide: p1 },
        { viewGroupId: 'view_side_r', view: 'side_right', label: '右侧面', guide: p2 },
        { viewGroupId: 'view_back', view: 'back', label: '背面', guide: p3 },
      ],
      '#eef0f3',
    );
    assert.equal(composed.image.width, 1536);
    assert.equal(composed.image.height, 1024);
    assert.equal(composed.panels.length, 3);

    const sliced = sliceMultiViewPoseResult(composed.image, composed.panels);
    assert.equal(sliced.size, 3);
    const fPanel = sliced.get('view_front');
    const sPanel = sliced.get('view_side_r');
    const bPanel = sliced.get('view_back');
    const fCenter = pixelAt(fPanel, fPanel.width >> 1, fPanel.height >> 1);
    const sCenter = pixelAt(sPanel, sPanel.width >> 1, sPanel.height >> 1);
    const bCenter = pixelAt(bPanel, bPanel.width >> 1, bPanel.height >> 1);
    assert.ok(fCenter[0] > 180 && fCenter[1] < 80, `front panel red intact: ${fCenter}`);
    assert.ok(sCenter[1] > 160 && sCenter[0] < 80, `side panel green intact: ${sCenter}`);
    assert.ok(bCenter[2] > 180 && bCenter[0] < 80, `back panel blue intact: ${bCenter}`);

    // Verify 976x976 center-crop -> slice roundtrip is an exact 1:1 coordinate identity!
    const sq1 = createImage(MULTI_VIEW_PANEL_H, MULTI_VIEW_PANEL_H, [230, 232, 236, 255]);
    const markX = MULTI_VIEW_PANEL_H >> 1;
    const markY = 312;
    for (let dy = -6; dy <= 6; dy += 1) {
      for (let dx = -6; dx <= 6; dx += 1) {
        const idx = ((markY + dy) * MULTI_VIEW_PANEL_H + (markX + dx)) * 4;
        sq1.rgba[idx] = 220;
        sq1.rgba[idx + 1] = 30;
        sq1.rgba[idx + 2] = 40;
        sq1.rgba[idx + 3] = 255;
      }
    }
    const comp976 = composeMultiViewPoseGuide(
      [
        { viewGroupId: 'v1', view: 'front', label: '正面', guide: sq1 },
        { viewGroupId: 'v2', view: 'side_right', label: '右侧面', guide: sq1 },
        { viewGroupId: 'v3', view: 'back', label: '背面', guide: sq1 },
      ],
      '#e6e8ec',
    );
    const sliced976 = sliceMultiViewPoseResult(comp976.image, comp976.panels);
    const backV1 = sliced976.get('v1');
    assert.equal(backV1.width, MULTI_VIEW_PANEL_H);
    assert.equal(backV1.height, MULTI_VIEW_PANEL_H);
    const roundtripPx = pixelAt(backV1, markX, markY);
    assert.ok(roundtripPx[0] === 220 && roundtripPx[1] === 30, `exact 1:1 pixel identity at (${markX},${markY}), got ${roundtripPx}`);
  },

  planSheetsByViewGroupIsolatesViewsAndPreservesSingleView() {
    const singleSizes = [
      { regionName: 'tou', width: 120, height: 120, weapon: false },
      { regionName: 'shenzi', width: 140, height: 180, weapon: false },
      { regionName: 'zuobi', width: 60, height: 110, weapon: false },
    ];
    const singleMeta = new Map([
      ['tou', { viewGroupId: 'view_front', view: 'front' }],
      ['shenzi', { viewGroupId: 'view_front', view: 'front' }],
      ['zuobi', { viewGroupId: 'view_front', view: 'front' }],
    ]);
    const baseline = planSheets(singleSizes, '#22cc44', 3);
    const singleGrouped = planSheetsByViewGroup(singleSizes, '#22cc44', 3, undefined, singleMeta);
    assert.equal(singleGrouped.length, baseline.length, 'single-view template adds 0 extra sheets');
    assert.equal(singleGrouped[0]?.viewKind, 'front');

    const multiSizes = [
      { regionName: 'tou', width: 120, height: 120, weapon: false },
      { regionName: 'shenzi', width: 140, height: 180, weapon: false },
      { regionName: 'tou_blink', width: 110, height: 110, weapon: false },
      { regionName: 'c_tou', width: 120, height: 120, weapon: false },
      { regionName: 'c_shenzi', width: 140, height: 180, weapon: false },
      { regionName: 'b_tou', width: 120, height: 120, weapon: false },
      { regionName: 'b_shenzi', width: 140, height: 180, weapon: false },
    ];
    const multiMeta = new Map([
      ['tou', { viewGroupId: 'view_front', view: 'front' }],
      ['shenzi', { viewGroupId: 'view_front', view: 'front' }],
      ['tou_blink', { viewGroupId: 'view_local', view: 'local_variant' }],
      ['c_tou', { viewGroupId: 'view_side_r', view: 'side_right' }],
      ['c_shenzi', { viewGroupId: 'view_side_r', view: 'side_right' }],
      ['b_tou', { viewGroupId: 'view_back', view: 'back' }],
      ['b_shenzi', { viewGroupId: 'view_back', view: 'back' }],
    ]);
    const grouped = planSheetsByViewGroup(multiSizes, '#22cc44', 6, undefined, multiMeta);
    assert.equal(grouped.length, 3, 'front(+local_variant), side_right, back occupy 3 isolated sheets');
    assert.deepEqual(
      grouped.map((g) => g.viewKind),
      ['front', 'side_right', 'back'],
    );
    const frontSlots = new Set(grouped[0].plan.slots.map((s) => s.regionName));
    const sideSlots = new Set(grouped[1].plan.slots.map((s) => s.regionName));
    const backSlots = new Set(grouped[2].plan.slots.map((s) => s.regionName));
    assert.ok(frontSlots.has('tou') && frontSlots.has('tou_blink'), 'local_variant bundled into front sheet');
    assert.ok(!frontSlots.has('b_tou') && !frontSlots.has('c_tou'), 'front sheet never mixes back/side');
    assert.ok(sideSlots.has('c_tou') && sideSlots.has('c_shenzi') && sideSlots.size === 2);
    assert.ok(backSlots.has('b_tou') && backSlots.has('b_shenzi') && backSlots.size === 2);
  },

  crossViewStructureFamilyCascadeProtectsCoreAnatomy() {
    const slots = [
      {
        regionName: 'tou',
        lane: 'character',
        label: 'HEAD',
        chineseLabel: '头部',
        anatomyRole: 'head',
        kind: 'head',
        boneName: 'tou',
        parentBoneName: 'shenzi',
        idleActive: true,
        canOmit: false,
        primaryGroupRegion: 'tou',
        view: 'front',
        viewGroupId: 'v1',
        structureFamily: 'head',
      },
      {
        regionName: 'b_tou',
        lane: 'character',
        label: 'BK HEAD',
        chineseLabel: '背面头部',
        anatomyRole: 'head',
        kind: 'head',
        boneName: 'tou',
        parentBoneName: 'shenzi',
        idleActive: false,
        canOmit: false,
        primaryGroupRegion: 'b_tou',
        view: 'back',
        viewGroupId: 'v3',
        structureFamily: 'head',
      },
      {
        regionName: 'weiba1',
        lane: 'character',
        label: 'TAIL 1',
        chineseLabel: '尾部 1',
        anatomyRole: 'tail',
        kind: 'part',
        boneName: 'weiba',
        parentBoneName: 'shenzi',
        idleActive: true,
        canOmit: true,
        primaryGroupRegion: 'weiba1',
        view: 'front',
        viewGroupId: 'v1',
        structureFamily: 'tail',
      },
      {
        regionName: 'b_weiba1',
        lane: 'character',
        label: 'BK TAIL 1',
        chineseLabel: '背面尾部 1',
        anatomyRole: 'tail',
        kind: 'part',
        boneName: 'weiba',
        parentBoneName: 'shenzi',
        idleActive: false,
        canOmit: true,
        primaryGroupRegion: 'b_weiba1',
        view: 'back',
        viewGroupId: 'v3',
        structureFamily: 'tail',
      },
      {
        regionName: 'c_weiba1',
        lane: 'character',
        label: 'SIDE TAIL 1',
        chineseLabel: '侧面尾部 1',
        anatomyRole: 'tail',
        kind: 'part',
        boneName: 'weiba',
        parentBoneName: 'shenzi',
        idleActive: false,
        canOmit: true,
        primaryGroupRegion: 'c_weiba1',
        view: 'side_right',
        viewGroupId: 'v2',
        structureFamily: 'tail',
      },
    ];
    const plan = sanitizeAndEnforceSlotAlignment(
      {
        source: 'vlm',
        omittedRegions: ['tou', 'weiba1'],
        absorptions: [],
      },
      slots,
      { poseIndex: 1 },
    );
    assert.ok(!plan.omittedRegions.includes('tou') && !plan.omittedRegions.includes('b_tou'), 'core head never omitted');
    assert.ok(plan.omittedRegions.includes('weiba1'), 'front tail omitted');
    assert.ok(plan.omittedRegions.includes('b_weiba1'), 'back tail cascaded via structureFamily');
    assert.ok(plan.omittedRegions.includes('c_weiba1'), 'side tail cascaded via structureFamily');
  },

  designLeadingBackSheetAndSingleViewPoseSkipCompileZeroDrift() {
    const designLeadingRefs = [
      { imageId: 's1', version: 'v1', sha256: 'a'.repeat(64), roles: ['reskin-parts-sheet'], sourceKind: 'composed' },
      { imageId: 'd1', version: 'v1', sha256: 'b'.repeat(64), roles: ['reskin-design-sheet'], sourceKind: 'generated' },
      { imageId: 'p1', version: 'v1', sha256: 'c'.repeat(64), roles: ['reskin-pose-image'], sourceKind: 'generated' },
    ];
    for (const kind of ['reskin-sheet-free', 'reskin-sheet']) {
      assert.equal(fitsReskinShape(kind, designLeadingRefs), true, `${kind} accepts [sheet, design, pose]`);
      // Mirror `service.ts`: preserve caller order when `fitsReskinShape` already passes, else sort by `reskinRolePosition`.
      const merged = [...designLeadingRefs];
      if (!fitsReskinShape(kind, merged)) {
        merged.sort((a, b) => reskinRolePosition(kind, a.roles[0]) - reskinRolePosition(kind, b.roles[0]));
      }
      assert.deepEqual(
        merged.map((r) => r.roles[0]),
        ['reskin-parts-sheet', 'reskin-design-sheet', 'reskin-pose-image'],
        `${kind} preserves design-leading order without re-sorting pose ahead of design`,
      );
      const userPrompt = viewSheetPromptNote('back', false);
      const workflowFinalPrompt = compileWorkflowPrompt({
        outputKind: kind,
        userPrompt,
        correctionPrompt: '',
        richness: 'standard',
        handheldScope: 'include',
        parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
        references: merged.map((r) => ({ ...r, artifactRef: 'pending' })),
      });
      const preview = compileReskinPreviewPrompt({
        outputKind: kind,
        roles: ['reskin-parts-sheet', 'reskin-design-sheet', 'reskin-pose-image'],
        userPrompt,
        width: 1024,
        height: 1024,
        backgroundColor: '#22cc44',
      });
      assert.equal(preview.finalPrompt, workflowFinalPrompt, `${kind} preview matches workflow prompt byte-for-byte`);
      assert.match(preview.finalPrompt, /三视图设定图（图2）|图2：权威三视图设定图/u);
      assert.match(preview.finalPrompt, /严禁.*正脸|严禁将其正面五官/u);
    }

    // Also verify `service.ts` guards `merged.sort` behind `if (!fitsReskinShape(outputKind, merged))`
    const serviceSrc = fs.readFileSync(path.join(codeRoot, 'src/modules/workflow-generation/service.ts'), 'utf8');
    assert.match(serviceSrc, /if\s*\(!fitsReskinShape\(outputKind,\s*merged\)\)/u, 'service.ts preserves valid multi-view shape order');

    // Single-view design-skip pose: `[guide, target-character]` must fit shape and NEVER emit `图0`!
    const singlePoseRefs = [
      { imageId: 'g1', version: 'v1', sha256: 'd'.repeat(64), roles: ['reskin-assembly-guide'], sourceKind: 'composed' },
      { imageId: 'r1', version: 'v1', sha256: 'e'.repeat(64), roles: ['reskin-target-character'], sourceKind: 'uploaded' },
    ];
    assert.equal(fitsReskinShape('reskin-pose', singlePoseRefs), true);
    const singlePosePrompt = compileWorkflowPrompt({
      outputKind: 'reskin-pose',
      userPrompt: '古风红衣女侠',
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
      references: singlePoseRefs.map((r) => ({ ...r, artifactRef: 'pending' })),
    });
    assert.ok(!singlePosePrompt.includes('图0'), 'no 图0 artifact when design sheet is skipped');
    assert.match(singlePosePrompt, /目标角色参考图（图2）/u);

    // `buildSheetsStepPromptPreviews` checks both with and without own back view pose
    const loaded = loadDistTemplate('217双刀兵');
    const backPlan = {
      sheetIndex: 1,
      width: 1024,
      height: 1024,
      scale: 1,
      backgroundColor: '#22cc44',
      detailLossWarning: false,
      slots: [{ regionName: 'tou', x: 64, y: 64, width: 160, height: 160 }],
    };
    const makeRecord = (withBackPose) => ({
      runId: 'run-mv-test',
      createdAt: new Date().toISOString(),
      templateId: loaded.template.templateId,
      templateVersion: loaded.template.version,
      templateName: loaded.template.displayName,
      userPrompt: '九尾白狐新皮肤',
      status: 'waiting',
      checkpoint: 'sheets',
      partMode: 'free',
      design: 0,
      pose: 1,
      ...(withBackPose ? { viewPoses: { view_back: 1 } } : {}),
      requests: [
        { kind: 'design', group: 0, status: 'received', plan: { ...backPlan, slots: [] }, note: '' },
        {
          kind: 'pose',
          group: 0,
          status: 'received',
          plan: { ...backPlan, slots: [] },
          note: '',
          ...(withBackPose
            ? {
                multiViewPanels: [
                  { viewGroupId: 'view_front', view: 'front', label: '正面', x: 0, y: 0, width: 512, height: 1024 },
                  { viewGroupId: 'view_back', view: 'back', label: '背面', x: 512, y: 0, width: 512, height: 1024 },
                ],
              }
            : {}),
        },
        {
          kind: 'sheet',
          group: 1,
          status: 'pending',
          partMode: 'free',
          viewGroupId: 'view_back',
          viewKind: 'back',
          plan: backPlan,
          note: '',
        },
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: 1,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
    });
    const prevDesignLead = buildSheetsStepPromptPreviews({ record: makeRecord(false), template: loaded.template });
    assert.equal(prevDesignLead.length, 1);
    assert.match(prevDesignLead[0].tabLabel, /背面.*部件版/u);
    assert.deepEqual(
      prevDesignLead[0].images.map((i) => i.role),
      ['reskin-parts-sheet', 'reskin-design-sheet', 'reskin-pose-image'],
      'without dedicated back pose, preview promotes design sheet ahead of front pose',
    );
    const prevOwnPoseLead = buildSheetsStepPromptPreviews({ record: makeRecord(true), template: loaded.template });
    assert.deepEqual(
      prevOwnPoseLead[0].images.map((i) => i.role),
      ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet'],
      'with dedicated back pose panel, preview keeps own back pose at Image 2',
    );
  },

  vlmCalibrationPatchNormalizesViewGroupsAndFamilies() {
    const raw = {
      facing: 'right',
      viewGroups: [
        { tag: 'V1', view: 'front', label: '正面立绘' },
        { tag: 'V2', view: 'side_right', label: '右侧蓄力' },
        { tag: 'V3', view: 'back', label: '纯背视角' },
        { tag: 'V4', view: 'back', dropAsCompanion: true },
      ],
      partRoles: {
        b_tou: { view: 'back', viewGroupId: 'V3', structureFamily: 'head', label: 'BK HEAD' },
        c_tou: { view: 'side_right', viewGroupId: 'V2', structureFamily: 'head', label: 'SIDE HEAD' },
        weiba1: { view: 'front', viewGroupId: 'V1', structureFamily: 'tail', kind: 'part' },
      },
    };
    const items = [
      { tag: 'P01', regionName: 'b_tou' },
      { tag: 'P02', regionName: 'c_tou' },
      { tag: 'P03', regionName: 'weiba1' },
    ];
    const viewGroupTags = [
      { tag: 'V1', viewGroupId: 'view_front_0' },
      { tag: 'V2', viewGroupId: 'view_side_1' },
      { tag: 'V3', viewGroupId: 'view_back_2' },
      { tag: 'V4', viewGroupId: 'view_dragon_3' },
    ];
    const patch = normalizeVlmCalibrationPatch(raw, items, ['b_tou', 'c_tou', 'weiba1'], viewGroupTags);
    assert.equal(patch.viewGroups?.length, 4);
    assert.equal(patch.viewGroups?.[2]?.id, 'view_back_2');
    assert.equal(patch.viewGroups?.[2]?.view, 'back');
    assert.equal(patch.viewGroups?.[3]?.dropAsCompanion, true);
    assert.equal(patch.partRoles?.b_tou?.viewGroupId, 'view_back_2');
    assert.equal(patch.partRoles?.b_tou?.view, 'back');
    assert.equal(patch.partRoles?.c_tou?.structureFamily, 'head');
  },

  sixRealCustomTemplatesViewGroupingAndSheetIsolation() {
    const tamamo = findCustomTemplate((_h, m) => String(m.code) === '570');
    const hejin = findCustomTemplate((_h, m) => String(m.code) === '511');
    const zhaoyun = findCustomTemplate((_h, m) => String(m.code) === '800');
    const caiwenji = findCustomTemplate((_h, m) => String(m.code) === '91407');
    const luzhi = findCustomTemplate((_h, m) => String(m.code) === '1502451');
    const zhoutai = findCustomTemplate((_h, m) => String(m.code) === '316');
    if (!tamamo && !hejin) {
      console.log('  (custom-templates directory absent in this checkout; skipping 6-template local check)');
      return;
    }

    if (tamamo) {
      const doc = readSkel(tamamo.readSkelBytes());
      const originals = tamamo.loadOriginals();
      const rigBase = buildTemplateRigProfile({ template: tamamo.template, doc });
      const dna = buildTemplateDna(tamamo.template, doc, { rigProfile: rigBase });
      const companionRegions = new Set(dna.companions.flatMap((c) => c.regions));
      const analysis = analyzeTemplateViewGroups({ template: tamamo.template, doc, originals, rigProfile: rigBase, companionRegions });
      assert.equal(analysis.majorViewGroups.length, 3, `Tamamo 570 should have 3 major views, got ${analysis.majorViewGroups.length}`);
      assert.equal(analysis.regionToView.c_tou, 'side_right', 'Tamamo c_tou classified as side_right');
      assert.equal(analysis.regionToView.b_tou, 'back', 'Tamamo b_tou classified as back');
      assert.equal(analysis.regionToView.b_tou2, 'back', 'Tamamo b_tou2 classified as back');
      assert.ok(
        !analysis.protagonistSlotIndices.some((si) => /wuqi/iu.test(doc.slots[si]?.name ?? '')),
        'Tamamo 570 companion floating lantern strictly excluded from protagonist view guide slots',
      );

      const rig = attachViewGroupsToRigProfile(rigBase, analysis);
      const calibrated = { ...tamamo.template, custom: { ...(tamamo.template.custom ?? {}), rigProfile: rig } };
      const labels = buildSlotLabels(calibrated, classifyParts(calibrated));
      assert.equal(labels.get('c_tou'), 'SIDE HEAD', 'Tamamo c_tou labeled SIDE HEAD');
      assert.match(labels.get('b_tou') ?? '', /^BK HEAD/u, 'Tamamo b_tou labeled BK HEAD');
      const descriptors = describeTemplateAlignmentSlots({ template: calibrated, doc, rigProfile: rig, labels });
      assert.ok(descriptors.some((d) => d.view === 'back'), 'alignment descriptors carry back view');
      assert.ok(descriptors.some((d) => d.structureFamily), 'alignment descriptors carry structureFamily');

      // Forearm-less rig outer sleeves stay protected against amputation while dark linings/fur/ankle-cord stay omittable
      for (const integralSleeve of ['z_zuoyixiu', 'z_zuoyixiu2', 'z_youyixiu', 'z_youyixiu2']) {
        const desc = descriptors.find((d) => d.regionName === integralSleeve);
        if (desc) assert.equal(desc.canOmit, false, `integral forearm/upper sleeve ${integralSleeve} must stay locked`);
      }
      for (const omittableName of ['z_zuoyixiuanbu', 'z_zuoyixiu2anbu', 'z_youxiuanbu', 'z_youxiu2anbu', 'z_youshourongmao', 'z_zuojiaoshen']) {
        const desc = descriptors.find((d) => d.regionName === omittableName);
        if (desc) assert.equal(desc.canOmit, true, `${omittableName} must be omittable`);
      }
      // Front-view hair/skirt omission must NEVER cascade onto back/side hair & garment slots
      const cascadeCheck = sanitizeAndEnforceSlotAlignment(
        { source: 'local-fallback', omittedRegions: ['z_houtoufa', 'z_houtoufa2', 'z_dang', 'z_zhenghoubai', 'z_weiba1', 'z_zuoerduo'], absorptions: [] },
        descriptors,
        { poseIndex: 1 },
      );
      for (const mustSurvive of ['b_houtoufa', 'b_houtoufa2', 'b_dang', 'b_zhenghoubai', 'c_dang', 'c_zhenghoubai']) {
        assert.ok(!cascadeCheck.omittedRegions.includes(mustSurvive), `back/side ${mustSurvive} must NOT be cascade-omitted`);
      }
      assert.ok(cascadeCheck.omittedRegions.includes('b_zuoerduo'), 'fox ears still cascade cleanly across views');

      // Uniform multi-view composite framing & exact PIXI/CPU viewport parity check
      const synced = computeCompositePanelViewports(
        doc,
        analysis.majorViewGroups.slice(0, 3),
        new Set(analysis.protagonistSlotIndices),
        rig,
        originals,
        MULTI_VIEW_PANEL_H,
      );
      assert.ok(synced.sharedScale >= 1.25, `Tamamo uniform composite scale should be >= 1.25, got ${synced.sharedScale}`);
      for (const g of analysis.majorViewGroups.slice(0, 3)) {
        const vp = synced.byGroupId.get(g.id)?.viewport;
        assert.ok(vp, `viewport present for ${g.id}`);
        assert.equal(vp.scale, synced.sharedScale, `uniform scale across ${g.id}`);
        const pb = vp.pixiLocalBounds;
        const pixiTx = vp.canvasWidth / 2 - (pb.x + pb.width / 2) * pb.scale;
        const pixiTy = vp.canvasHeight / 2 - (pb.y + pb.height / 2) * pb.scale;
        assert.ok(Math.abs(pixiTx - vp.tx) < 1e-4 && Math.abs(pixiTy - vp.ty) < 1e-4, `PIXI localBounds matches CPU tx/ty on ${g.id}`);
      }

      // Tailless tall-pose alignment regression: a 1.5x tailless skin on 6-tailed Tamamo must align chin-to-chin
      // (never shrinking to 0.8x onto her chest/skirt) and detect active fox tails (`z_weiba*`) as absent.
      const frontGroup = analysis.majorViewGroups[0];
      const frontEntry = synced.byGroupId.get(frontGroup.id);
      const { frame: frontFrame } = buildRigPoseFrame(calibrated, doc, originals, {
        rigProfile: rig,
        canvasSize: MULTI_VIEW_PANEL_H,
        animationName: frontGroup.animation,
        referenceTime: frontGroup.timeSeconds,
        samplingMode: 'at_key',
        trackViewport: frontEntry.viewport,
        visibleSlotIndices: frontEntry.focusedSlots,
      });
      const taillessSlots = new Set(
        [...frontEntry.focusedSlots].filter((si) => !/(?:weiba|houbai|lingjian)/iu.test(doc.slots[si]?.name ?? '')),
      );
      const { frame: taillessRef } = buildRigPoseFrame(calibrated, doc, originals, {
        rigProfile: rig,
        canvasSize: MULTI_VIEW_PANEL_H,
        animationName: frontGroup.animation,
        referenceTime: frontGroup.timeSeconds,
        samplingMode: 'at_key',
        trackViewport: frontEntry.viewport,
        visibleSlotIndices: taillessSlots,
      });
      const synthPose = createImage(MULTI_VIEW_PANEL_H, MULTI_VIEW_PANEL_H, [36, 206, 200, 255]);
      const testScale = 1.48;
      const anchorX = MULTI_VIEW_PANEL_H / 2;
      const anchorY = 580;
      const shiftY = -20;
      for (let py = 0; py < MULTI_VIEW_PANEL_H; py += 1) {
        const sy = Math.round((py - anchorY - shiftY) / testScale + anchorY);
        if (sy < 0 || sy >= MULTI_VIEW_PANEL_H) continue;
        for (let px = 0; px < MULTI_VIEW_PANEL_H; px += 1) {
          const sx = Math.round((px - anchorX) / testScale + anchorX);
          if (sx < 0 || sx >= MULTI_VIEW_PANEL_H) continue;
          const sAt = (sy * MULTI_VIEW_PANEL_H + sx) * 4;
          if (taillessRef.guide.rgba[sAt + 3] < 128) continue;
          const dAt = (py * MULTI_VIEW_PANEL_H + px) * 4;
          synthPose.rgba[dAt] = taillessRef.guide.rgba[sAt];
          synthPose.rgba[dAt + 1] = taillessRef.guide.rgba[sAt + 1];
          synthPose.rgba[dAt + 2] = taillessRef.guide.rgba[sAt + 2];
          synthPose.rgba[dAt + 3] = 255;
        }
      }
      const lined = lineUp({ template: calibrated, doc, frame: frontFrame, pose: synthPose, originals });
      assert.ok(lined.alignment.scale >= 1.32 && lined.alignment.scale <= 1.65, `expected scale ~1.48 on tailless skin, got ${lined.alignment.scale}`);
      assert.ok(lined.alignment.matched >= MIN_MATCH, `tailless alignment matched=${lined.alignment.matched} must be >= ${MIN_MATCH}`);
      const [mark] = headMarks(calibrated, doc, frontFrame, originals);
      assert.ok(mark, 'Tamamo front head mark exists');
      const expectedChinY = (mark.chin[1] - anchorY) * testScale + anchorY + shiftY;
      const [, mappedChinY] = lined.alignment.toPose(...mark.chin);
      assert.ok(Math.abs(mappedChinY - expectedChinY) <= 28, `mapped chin Y ${mappedChinY} drifted from true chin Y ${expectedChinY}`);
      const freeBoxes = new Map();
      for (const [r, img] of originals) freeBoxes.set(r, { width: img.width, height: img.height, offsetX: 0, offsetY: 0 });
      const ext = extractFreePartsFromPose({ template: calibrated, doc, frame: frontFrame, pose: synthPose, originals }, freeBoxes);
      assert.equal(ext.matched, true, 'free pose extraction succeeds on tailless skin');
      assert.ok(ext.absentRegions.has('z_weiba3') && ext.absentRegions.has('z_weiba4'), 'outer absent fox tails detected');
      for (const tailName of ['z_weiba1', 'z_weiba3', 'z_weiba4', 'z_weiba5']) {
        assert.ok((ext.coverage.get(tailName) ?? 0) < 0.15, `absent fox tail ${tailName} has near-zero pose coverage`);
      }

      // Blonde-hair pose-aligned head fit regression: warm golden curls below chin must NEVER lift HEAD off the neck (`dy < 0`).
      const zTouOrig = originals.get('z_tou');
      const zTouGauge = headGauge(calibrated, doc, 'z_tou', zTouOrig);
      const zTouBox = headPlacement(zTouOrig);
      const blondeHead = createImage(zTouBox.width, zTouBox.height, [0, 0, 0, 0]);
      // Paint a realistic warm-blonde flowing head + hair blob (`[18..79] x [28..87]`) matching `isSkin`
      for (let y = 28; y <= 87; y += 1) {
        for (let x = 18; x <= 79; x += 1) {
          const at = (y * blondeHead.width + x) * 4;
          blondeHead.rgba[at] = 232;
          blondeHead.rgba[at + 1] = 200;
          blondeHead.rgba[at + 2] = 166;
          blondeHead.rgba[at + 3] = 255;
        }
      }
      const fitPoseAligned = fitHead(blondeHead, zTouBox, zTouGauge, { poseAligned: true });
      assert.ok(!fitPoseAligned || fitPoseAligned.dy >= 0, `pose-aligned blonde head must never lift off neck, got ${JSON.stringify(fitPoseAligned)}`);

      // Ensure view-isolated packing on Tamamo never mixes front/side_right/back
      const regionViewMeta = new Map(
        Object.entries(analysis.regionToViewGroupId).map(([r, gid]) => [r, { viewGroupId: gid, view: analysis.regionToView[r] }]),
      );
      const sizes = tamamo.runtime.parts
        .filter((p) => regionViewMeta.has(p.regionName))
        .map((p) => ({ regionName: p.regionName, width: p.region.originalWidth, height: p.region.originalHeight, weapon: false }));
      const grouped = planSheetsByViewGroup(sizes, '#22cc44', 12, { maxSlotsPerSheet: 16 }, regionViewMeta);
      for (let i = 0; i < grouped.length; i += 1) {
        const sheetView = grouped[i].viewKind;
        for (const sl of grouped[i].plan.slots) {
          const pv = analysis.regionToView[sl.regionName];
          if (sheetView === 'front') {
            assert.ok(pv === 'front' || pv === 'local_variant', `front sheet ${i} has non-front slot ${sl.regionName} (${pv})`);
          } else {
            assert.equal(pv, sheetView, `${sheetView} sheet ${i} has mismatched slot ${sl.regionName} (${pv})`);
          }
        }
      }
    }

    if (hejin) {
      const doc = readSkel(hejin.readSkelBytes());
      const analysis = analyzeTemplateViewGroups({ template: hejin.template, doc, originals: hejin.loadOriginals() });
      assert.equal(analysis.majorViewGroups.length, 1, 'He Jin 511 is a single-view template');
    }

    if (zhaoyun) {
      const doc = readSkel(zhaoyun.readSkelBytes());
      const analysis = analyzeTemplateViewGroups({ template: zhaoyun.template, doc, originals: zhaoyun.loadOriginals() });
      assert.equal(analysis.majorViewGroups.length, 3, 'Zhao Yun 800 has 3 major views');
      assert.ok(
        !Object.keys(analysis.regionToViewGroupId).some((r) => /long2/iu.test(r)),
        'Zhao Yun 800 dragon summon parts filtered from protagonist view groups',
      );
    }

    if (caiwenji) {
      const doc = readSkel(caiwenji.readSkelBytes());
      const analysis = analyzeTemplateViewGroups({ template: caiwenji.template, doc, originals: caiwenji.loadOriginals() });
      assert.ok(analysis.majorViewGroups.length >= 2, `Cai Wenji 91407 (numeric filenames) discovers >=2 views, got ${analysis.majorViewGroups.length}`);
    }

    if (luzhi) {
      const doc = readSkel(luzhi.readSkelBytes());
      const analysis = analyzeTemplateViewGroups({ template: luzhi.template, doc, originals: luzhi.loadOriginals() });
      assert.ok(analysis.majorViewGroups.length >= 2, 'Lu Zhi 1502451 discovers multiple views');
    }

    if (zhoutai) {
      const doc = readSkel(zhoutai.readSkelBytes());
      const analysis = analyzeTemplateViewGroups({ template: zhoutai.template, doc, originals: zhoutai.loadOriginals() });
      assert.ok(
        !analysis.majorViewGroups.some((g) => /fall|dead|die|ko/iu.test(g.animation)),
        `Zhou Tai 316 rejects knockdown animations: ${analysis.majorViewGroups.map((g) => g.animation).join(', ')}`,
      );
    }
  },

  multiViewPosePromptSideProfileAndVlmAudit() {
    const panels = [
      { viewGroupId: 'view_front', view: 'front', label: '正面视角' },
      { viewGroupId: 'view_side_right', view: 'side_right', label: '右侧面视角' },
      { viewGroupId: 'view_back', view: 'back', label: '背面视角' },
    ];
    const multiExtra = buildMultiViewPosePromptExtra(panels);
    const mvRefs = [
      { imageId: 'g1', version: 'v1', sha256: 'a'.repeat(64), roles: ['reskin-assembly-guide'], sourceKind: 'composed' },
      { imageId: 'd1', version: 'v1', sha256: 'b'.repeat(64), roles: ['reskin-design-sheet'], sourceKind: 'generated' },
    ];
    const mvWorkflow = compileWorkflowPrompt({
      outputKind: 'reskin-pose',
      userPrompt: `古风红衣女侠\n${multiExtra}`,
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
      references: mvRefs.map((r) => ({ ...r, artifactRef: 'pending' })),
    });
    const mvPreview = compileReskinPreviewPrompt({
      outputKind: 'reskin-pose',
      roles: ['reskin-assembly-guide', 'reskin-design-sheet'],
      userPrompt: `古风红衣女侠\n${multiExtra}`,
      width: 1536,
      height: 1024,
      backgroundColor: '#22cc44',
    });
    assert.equal(mvPreview.finalPrompt, mvWorkflow, 'multi-view pose preview matches workflow prompt byte-for-byte');
    assert.ok(
      !mvWorkflow.includes('画面中只绘制唯一一个完整连贯的目标角色'),
      'multi-view composite reskin-pose must not contradict layout with single-character clause',
    );
    assert.match(mvWorkflow, /多视角同姿势拼板图/u);
    assert.match(mvWorkflow, /朝向画面右侧（→）/u);
    assert.match(mvWorkflow, /水平镜像转绘/u);

    // Single secondary view redraws (`side_right`, `side_left`, `back`) never leak conflicting front-right defaults
    for (const [view, label, mustMatch, mustNotContain] of [
      ['side_right', '右侧面视角', /朝向画面右侧（→）/u, '默认 3/4 朝向画面右侧'],
      ['side_left', '左侧面视角', /朝向画面左侧（←）/u, '严禁画成朝向画面左侧'],
      ['back', '背面视角', /纯背面/u, '默认 3/4 朝向画面右侧'],
    ]) {
      const extra = buildSingleSecondaryViewPosePromptExtra({ view, label });
      const compiled = compileWorkflowPrompt({
        outputKind: 'reskin-pose',
        userPrompt: `古风红衣女侠\n${extra}`,
        correctionPrompt: '',
        richness: 'standard',
        handheldScope: 'include',
        parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
        references: mvRefs.map((r) => ({ ...r, artifactRef: 'pending' })),
      });
      assert.match(compiled, mustMatch, `${view} single secondary pose includes expected directional cue`);
      assert.ok(!compiled.includes(mustNotContain), `${view} single secondary pose omits conflicting clause "${mustNotContain}"`);
    }

    // 90° side-profile dummy head renders a protruding nose silhouette on the `+faceDir` side distinct from 3/4 mode
    const loaded217 = loadDistTemplate('217双刀兵');
    const doc217 = readSkel(loaded217.readBytes(loaded217.runtime.skeletonPath));
    const originals217 = loaded217.loadOriginals();
    const baseImg = createImage(512, 512, [244, 245, 247, 255]);
    const img34 = overlayFacelessPoseDummyHead(baseImg, {
      template: loaded217.template,
      doc: doc217,
      originals: originals217,
      profileMode: 'three_quarter',
      neutralizeBody: false,
      backgroundHex: '#f4f5f7',
    });
    const imgSide = overlayFacelessPoseDummyHead(baseImg, {
      template: loaded217.template,
      doc: doc217,
      originals: originals217,
      profileMode: 'side_profile',
      neutralizeBody: false,
      backgroundHex: '#f4f5f7',
    });
    let diffPx = 0;
    let sideMinX = 512;
    let sideMaxX = -1;
    let q34MaxX = -1;
    for (let y = 0; y < 512; y += 1) {
      for (let x = 0; x < 512; x += 1) {
        const at = (y * 512 + x) * 4;
        if (Math.abs(img34.rgba[at] - imgSide.rgba[at]) > 15) diffPx += 1;
        if (imgSide.rgba[at] < 235) {
          if (x < sideMinX) sideMinX = x;
          if (x > sideMaxX) sideMaxX = x;
        }
        if (img34.rgba[at] < 235 && x > q34MaxX) q34MaxX = x;
      }
    }
    assert.ok(diffPx >= 500, `side_profile head must differ materially from three_quarter (diffPx=${diffPx})`);
    assert.ok(sideMaxX > sideMinX + 40, `side_profile head renders valid silhouette bounds [${sideMinX}..${sideMaxX}]`);

    // VLM pose-result-audit must be multi-view aware and forbid single-character reroll chips on composite sheets
    const vlmSrc = fs.readFileSync(path.join(codeRoot, 'scripts/host-modules/vlmAnalysisHost.mjs'), 'utf8');
    assert.match(vlmSrc, /多视角同姿势拼板/u, 'vlmAnalysisHost handles multi-view pose-result-audit');
    assert.match(vlmSrc, /严禁要求“重抽为单个角色”或“不要拼贴三视图”/u, 'vlmAnalysisHost forbids single-character reroll on multi-view sheets');
  },
});
