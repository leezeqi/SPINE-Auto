#!/usr/bin/env node
// Verifies 100% byte-for-byte parity between `promptPreview.ts` and `planWorkflowGeneration`
// across every reskin step (Composer, Design, Pose template/free, Sheets template/free + anchor,
// Weapon, Repaint, Exploded, and Stored/Fake request history), plus strict CSP (no inline style={{}}).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileWorkflowPrompt, syncReskinPromptBackgroundHex } from '../src/modules/workflow-generation/prompts.ts';
import { fitsReskinShape, reskinRolePosition } from '../src/modules/workflow-generation/reskinReferenceShapes.ts';
import { freeSheetSlotNote } from '../src/modules/reskin/core/freePart.ts';
import { createImage } from '../src/modules/reskin/core/image.ts';
import { classifyParts } from '../src/modules/reskin/core/classify.ts';
import { repaintPrompt } from '../src/modules/reskin/core/revisions.ts';
import {
  buildSlotLabels,
  chineseSlotLabelOf,
  resolveSlotLabelInput,
  SLOT_LABEL_PRESETS,
} from '../src/modules/reskin/core/slotLabels.ts';
import {
  composeOriginalStyleAnchorImage,
  DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
  DARK_COMIC_CHIBI_4H_PART_REPAINT_STYLE_PROMPT,
  DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT,
  DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT,
  DEFAULT_UI_STYLE_PRESET_ID,
  resolveReskinStylePrompt,
  STYLE_ANCHOR_CANVAS_SIZE,
} from '../src/modules/reskin/core/stylePresets.ts';
import {
  buildComposerPromptPreviews,
  buildComposerReviewImages,
  buildDesignStepPromptPreview,
  buildExplodedPromptPreview,
  buildPoseReviewImages,
  buildPoseStepPromptPreview,
  buildRepaintPromptPreviews,
  buildRepaintReviewImages,
  buildRepaintSheetPromptText,
  buildRunSentPromptItems,
  buildSheetsReviewImages,
  buildSheetsStepPromptPreviews,
  rewritePosePromptForCompanion,
} from '../src/modules/reskin/promptPreview.ts';
import { resolveTemplateDnaForPlan } from '../src/modules/reskin/requestPlan.ts';
import {
  buildPromptReviewMemoryKey,
  clearPromptReviewMemory,
  decidePromptReviewTrigger,
  deletePromptReviewMemory,
  readPromptReviewMemory,
  resolveEntryReviewBlobs,
  stableReviewImageSig,
  writePromptReviewMemory,
} from '../src/workbench/reskin/promptPreviewHelpers.ts';
import {
  applyVisualReviewToPrompt,
  promptReviewSignature,
  sanitizeVlmVisualGuidance,
} from '../src/modules/reskin/promptReview.ts';
import { createVlmAnalysisHost, normalizePoseResultAudit } from './host-modules/vlmAnalysisHost.mjs';
import { reasoningModelProtocolForRemoteModel } from '../src/domain/api-settings/reasoningModelProtocolRegistry.ts';
import { codeRoot, runTests } from './reskin-test-lib.mjs';

const catalog = JSON.parse(
  fs.readFileSync(path.join(codeRoot, 'dist', 'template-assets', 'catalog.json'), 'utf8'),
);
const template = catalog.templates.find((t) => t.templateId === '217双刀兵') ?? catalog.templates[0];
assert.ok(template, 'shipped catalog must contain at least one template');

const ref = (id, role, sourceKind, idx) => ({
  imageId: id,
  version: 'v1',
  sha256: `sha256-${String(idx).padStart(64, '0')}`,
  roles: [role],
  sourceKind,
  artifactRef: 'pending',
});

function planWorkflowGeneration(input) {
  const sorted = [...input.references].sort(
    (a, b) => reskinRolePosition(input.outputKind, a.roles[0]) - reskinRolePosition(input.outputKind, b.roles[0]),
  );
  assert.equal(fitsReskinShape(input.outputKind, sorted), true, `invalid shape for ${input.outputKind}`);
  return {
    finalPrompt: compileWorkflowPrompt({
      outputKind: input.outputKind,
      userPrompt: input.userPrompt,
      ...(input.customFinalPrompt ? { customFinalPrompt: input.customFinalPrompt } : {}),
      ...(input.reskinStylePrompt ? { reskinStylePrompt: input.reskinStylePrompt } : {}),
      correctionPrompt: '',
      richness: 'standard',
      handheldScope: 'include',
      parameters: input.parameters,
      references: sorted,
    }),
  };
}

await runTests({
  'composer single-step design preview matches planWorkflowGeneration byte-for-byte'() {
    const preview = buildComposerPromptPreviews({
      template,
      userPrompt: '保留银灰长发和红色披帛',
      partMode: 'free',
      withDesign: true,
      autoAdvance: false,
      hasWeaponReference: true,
      initialBackgroundColor: '#22b822',
    });
    assert.equal(preview.immediateSend, true);
    assert.equal(preview.items.length, 1);
    const expected = planWorkflowGeneration({
      projectId: 'reskin-test',
      outputKind: 'reskin-design',
      intent: 'new',
      userPrompt: '保留银灰长发和红色披帛',
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#22b822', quality: 'auto' },
      references: [
        ref('char', 'reskin-target-character', 'uploaded', 1),
        ref('wpn', 'reskin-target-weapon', 'uploaded', 2),
      ],
    });
    assert.equal(preview.items[0].finalPrompt, expected.finalPrompt);
    assert.equal(preview.items[0].slotKey, 'design');
    assert.ok(preview.items[0].finalPrompt.includes('【参考图说明】'), 'reskin prompt uses Chinese sections');
    assert.ok(preview.items[0].finalPrompt.includes('图1：'), 'reskin prompt uses Chinese 图1..N labels');
    assert.equal(/Image 1:|Reference priority:|Uniform solid/u.test(preview.items[0].finalPrompt), false, 'no English prompt boilerplate');
    assert.deepEqual(
      preview.items[0].images.map((i) => i.role),
      ['reskin-target-character', 'reskin-target-weapon'],
    );
  },

  'composer auto-advance preview lists design + pose + all sheets (+ weapon)'() {
    const preview = buildComposerPromptPreviews({
      template,
      userPrompt: '白衣剑客',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: true,
      initialBackgroundColor: '#22b822',
    });
    assert.equal(preview.immediateSend, true);
    assert.equal(preview.items[0].outputKind, 'reskin-design');
    assert.equal(preview.items[1].outputKind, 'reskin-pose');
    assert.deepEqual(
      preview.items[1].images.map((i) => i.role),
      ['reskin-assembly-guide', 'reskin-design-sheet'],
    );
    assert.ok(preview.items.some((item) => item.outputKind === 'reskin-sheet-free'));
  },

  'design redraw & pose step previews match planWorkflowGeneration including filtered design note'() {
    const record = {
      runId: 'r1',
      createdAt: '2026-12-23T00:00:00.000Z',
      templateId: template.templateId,
      templateVersion: template.version,
      userPrompt: '蓝金古风侠客',
      status: 'waiting',
      checkpoint: 'pose',
      partMode: 'free',
      hasWeaponReference: true,
      design: 0,
      requests: [
        {
          kind: 'design',
          group: 0,
          plan: { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false },
          note: '袖子改宽，手里拿毛笔',
          operationId: 'op-d1',
          finalPrompt: 'sent-design-prompt',
          status: 'received',
          errorCode: null,
          suspects: [],
          aspectMismatch: false,
        },
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: 0,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: false,
      remoteModelId: 'gpt-image-2',
    };

    const designNext = buildDesignStepPromptPreview({
      record,
      note: '发冠改成银白色',
      hasExtraReference: true,
      backgroundColor: '#22cc44',
    });
    const expectedDesign = planWorkflowGeneration({
      projectId: 'reskin-r1',
      outputKind: 'reskin-design',
      intent: 'new',
      userPrompt: '蓝金古风侠客\n修改要求：发冠改成银白色',
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
      references: [
        ref('char', 'reskin-target-character', 'uploaded', 1),
        ref('wpn', 'reskin-target-weapon', 'uploaded', 2),
        ref('extra', 'reskin-part-reference', 'uploaded', 3),
      ],
    });
    assert.equal(designNext.finalPrompt, expectedDesign.finalPrompt);

    // Free mode Pose step now uses `reskin-pose` (desaturated grayscale faceless template guide) and strips weapon clause ("手里拿毛笔") via poseDesignNote!
    const poseNext = buildPoseStepPromptPreview({
      record,
      note: '表情微笑',
      hasExtraReference: false,
      backgroundColor: '#22aa88',
    });
    assert.ok(poseNext.userInstruction.includes('袖子改宽'), 'non-weapon design note must be kept');
    assert.equal(poseNext.userInstruction.includes('毛笔'), false, 'weapon clause must be stripped on weaponless pose step');
    const expectedPose = planWorkflowGeneration({
      projectId: 'reskin-r1',
      outputKind: 'reskin-pose',
      intent: 'new',
      userPrompt: '蓝金古风侠客\n设定图已经按这个要求改过，要保持：袖子改宽\n修改要求：表情微笑',
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22aa88', quality: 'auto' },
      references: [
        ref('guide', 'reskin-assembly-guide', 'composed', 1),
        ref('design', 'reskin-design-sheet', 'generated', 2),
      ],
    });
    assert.equal(poseNext.finalPrompt, expectedPose.finalPrompt);
    assert.ok(poseNext.finalPrompt.includes('朝向画面右侧') && poseNext.finalPrompt.includes('双脚鞋尖'), 'pose prompt locks full-body right facing including toes');
    assert.ok(poseNext.finalPrompt.length < 3200, `pose prompt length (${poseNext.finalPrompt.length}) < 3200`);

    // Local-edit pose redraw (`basePoseIndex`) attaches `reskin-pose-image` as `图2` and matches `planWorkflowGeneration`!
    const recordWithPose = {
      ...record,
      requests: [
        ...record.requests,
        {
          kind: 'pose',
          design: 0,
          group: 0,
          plan: { sheetIndex: 0, width: 1024, height: 1024, scale: 1, backgroundColor: '#22aa88', slots: [], detailLossWarning: false },
          note: '马尾接到后脑发髻上',
          operationId: 'op-p1',
          finalPrompt: 'sent-pose-1',
          status: 'received',
          errorCode: null,
          suspects: [],
          aspectMismatch: false,
        },
      ],
    };
    const localEditPose = buildPoseStepPromptPreview({
      record: recordWithPose,
      note: '右手改成纤细手掌',
      hasExtraReference: false,
      backgroundColor: '#22aa88',
      isRedraw: true,
      basePoseIndex: 1,
    });
    assert.deepEqual(
      localEditPose.images.map((i) => i.role),
      ['reskin-assembly-guide', 'reskin-pose-image', 'reskin-design-sheet'],
    );
    const expectedLocalEdit = planWorkflowGeneration({
      projectId: 'reskin-r1',
      outputKind: 'reskin-pose',
      intent: 'new',
      userPrompt: '蓝金古风侠客\n设定图已经按这个要求改过，要保持：袖子改宽\n修改要求：右手改成纤细手掌',
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22aa88', quality: 'auto' },
      references: [
        ref('guide', 'reskin-assembly-guide', 'composed', 1),
        ref('base-pose', 'reskin-pose-image', 'generated', 2),
        ref('design', 'reskin-design-sheet', 'generated', 3),
      ],
    });
    assert.equal(localEditPose.finalPrompt, expectedLocalEdit.finalPrompt);
  },

  'sheets step, repaint, exploded, and run history previews match planWorkflowGeneration'() {
    const sheet1Plan = {
      sheetIndex: 0,
      width: 1536,
      height: 1024,
      scale: 1,
      backgroundColor: '#22cc44',
      slots: [
        { regionName: 'xiashen', x: 24, y: 50, width: 200, height: 240, label: 'TORSO' },
        { regionName: 'yaodai', x: 260, y: 50, width: 180, height: 120, label: 'BELT' },
        { regionName: 'xiabai', x: 480, y: 50, width: 200, height: 180, label: 'FRONT HEM' },
      ],
      detailLossWarning: false,
    };
    const sheet2Plan = {
      sheetIndex: 1,
      width: 1536,
      height: 1024,
      scale: 1,
      backgroundColor: '#cc22cc',
      slots: [
        { regionName: 'zuoxiaobi', x: 24, y: 50, width: 140, height: 140, label: 'L FOREARM' },
        { regionName: 'zuoshou', x: 200, y: 50, width: 110, height: 110, label: 'L HAND' },
      ],
      detailLossWarning: false,
    };
    const record = {
      runId: 'r2',
      createdAt: '2026-12-23T00:00:00.000Z',
      templateId: template.templateId,
      templateVersion: template.version,
      userPrompt: '玄甲刺客',
      status: 'waiting',
      checkpoint: 'sheets',
      partMode: 'free',
      design: 0,
      pose: 1,
      requests: [
        { kind: 'design', group: 0, plan: sheet1Plan, note: '', operationId: 'op0', finalPrompt: 'Image 1: is the target character. Uniform solid #22cc44 background.', status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'pose', group: 0, design: 0, plan: sheet1Plan, note: '', operationId: 'op1', finalPrompt: 'Image 1: mannequin. Image 2: design sheet. Uniform solid #22cc44 background.', status: 'received', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'sheet', group: 0, partMode: 'free', plan: sheet1Plan, note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false },
        { kind: 'sheet', group: 0, partMode: 'free', plan: sheet2Plan, note: '', operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false },
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: 2,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: false,
      remoteModelId: 'gpt-image-2',
    };

    const sheetPreviews = buildSheetsStepPromptPreviews({ record, template });
    assert.equal(sheetPreviews.length, 2);

    const expectedS1 = planWorkflowGeneration({
      projectId: 'reskin-r2',
      outputKind: 'reskin-sheet-free',
      intent: 'new',
      userPrompt: ['玄甲刺客', freeSheetSlotNote(sheet1Plan)].filter(Boolean).join('\n'),
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
      references: [
        ref('s1', 'reskin-parts-sheet', 'composed', 1),
        ref('pose', 'reskin-pose-image', 'generated', 2),
        ref('design', 'reskin-design-sheet', 'generated', 3),
      ],
    });
    assert.equal(sheetPreviews[0].finalPrompt, expectedS1.finalPrompt);

    // Sheet 2 automatically includes Image 4: reskin-style-anchor!
    const expectedS2 = planWorkflowGeneration({
      projectId: 'reskin-r2',
      outputKind: 'reskin-sheet-free',
      intent: 'new',
      userPrompt: ['玄甲刺客', freeSheetSlotNote(sheet2Plan)].filter(Boolean).join('\n'),
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#cc22cc', quality: 'auto' },
      references: [
        ref('s2', 'reskin-parts-sheet', 'composed', 1),
        ref('pose', 'reskin-pose-image', 'generated', 2),
        ref('design', 'reskin-design-sheet', 'generated', 3),
        ref('anchor', 'reskin-style-anchor', 'composed', 4),
      ],
    });
    assert.equal(sheetPreviews[1].finalPrompt, expectedS2.finalPrompt);

    // Mark sheets received and test Repaint + Exploded + History
    record.requests[2].status = 'received';
    record.requests[2].finalPrompt = expectedS1.finalPrompt;
    record.requests[3].status = 'received';
    record.requests[3].finalPrompt = expectedS2.finalPrompt;

    const sizes = [
      { regionName: 'xiashen', width: 200, height: 240 },
      { regionName: 'yaodai', width: 180, height: 120 },
      { regionName: 'xiabai', width: 200, height: 180 },
      { regionName: 'zuoxiaobi', width: 140, height: 140 },
      { regionName: 'zuoshou', width: 110, height: 110 },
    ];
    const repaintPreviews = buildRepaintPromptPreviews({
      record,
      template,
      selectedRegions: ['xiashen'],
      partMode: 'free',
      note: '护心镜改成暗金色',
      hasPartReference: false,
      templateSizes: sizes,
      freeSizes: sizes,
      slotLabels: { xiashen: 'TORSO' },
      backgroundColor: '#22d922',
    });
    assert.equal(repaintPreviews.length, 1);
    const expectedRepaint = planWorkflowGeneration({
      projectId: 'reskin-r2',
      outputKind: 'reskin-sheet-free',
      intent: 'new',
      userPrompt: buildRepaintSheetPromptText({
        userPrompt: '玄甲刺客',
        note: '护心镜改成暗金色',
        plan: { sheetIndex: 0, width: 1024, height: 1536, scale: 1, backgroundColor: '#22d922', labelBand: 24, slots: [{ regionName: 'xiashen', x: 24, y: 48, width: 200, height: 240, label: 'TORSO' }], detailLossWarning: false },
        labels: { xiashen: 'TORSO' },
        hasPartReference: false,
        outputKind: 'reskin-sheet-free',
      }),
      parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#22d922', quality: 'auto' },
      references: [
        ref('s-rep', 'reskin-parts-sheet', 'composed', 1),
        ref('pose', 'reskin-pose-image', 'generated', 2),
        ref('design', 'reskin-design-sheet', 'generated', 3),
        ref('anchor', 'reskin-style-anchor', 'composed', 4),
      ],
    });
    assert.equal(repaintPreviews[0].finalPrompt, expectedRepaint.finalPrompt);
    assert.ok(repaintPreviews[0].finalPrompt.includes('最高权威'), 'focused repaint edit sets user edit/reference as highest authority');
    assert.equal(repaintPreviews[0].finalPrompt.includes('HEAD 槽位保持'), false, 'non-head repaint omits irrelevant HEAD instructions');
    assert.equal(repaintPreviews[0].finalPrompt.includes('HAND/FINGERS/FOOT'), false, 'non-hand repaint omits irrelevant HAND/FOOT instructions');
    assert.ok(repaintPreviews[0].finalPrompt.length < 1400, `focused repaint prompt stays concise (${repaintPreviews[0].finalPrompt.length})`);

    // Explicit edit note also suppresses conflicting historical slotAlignment absorptions/trims on edited slot,
    // while switching to a non-head concise style lock when stylePresetId='dark-comic-chibi-4h'.
    const styledAlignedRecord = {
      ...record,
      stylePresetId: 'dark-comic-chibi-4h',
      slotAlignment: {
        schemaVersion: 1,
        poseIndex: 1,
        source: 'vlm',
        verdict: 'skin_has_more',
        summary: 'test',
        omittedRegions: [],
        absorptions: [{ id: 'a1', feature: '胸口虎头徽', hostRegion: 'xiashen', expandTier: 'standard', directions: ['bottom'] }],
        trims: [{ regionName: 'xiashen', trimEdges: ['bottom'], trimRatio: 0.3, reason: '短款修身' }],
        regionNotes: { xiashen: '务必画满胸甲下缘' },
      },
    };
    const editWithNote = buildRepaintPromptPreviews({
      record: styledAlignedRecord,
      template,
      selectedRegions: ['xiashen'],
      partMode: 'free',
      note: '不需要下方多余衣摆',
      hasPartReference: true,
      templateSizes: sizes,
      freeSizes: sizes,
      slotLabels: { xiashen: 'TORSO' },
      backgroundColor: '#22d922',
    });
    assert.ok(editWithNote[0].finalPrompt.includes(DARK_COMIC_CHIBI_4H_PART_REPAINT_STYLE_PROMPT), 'non-head repaint uses compact part style lock');
    assert.equal(editWithNote[0].finalPrompt.includes('胸口虎头徽'), false, 'explicit repaint edit suppresses conflicting absorption note on edited slot');
    assert.equal(editWithNote[0].finalPrompt.includes('务必画满胸甲下缘'), false, 'explicit repaint edit suppresses conflicting regionNote on edited slot');
    assert.equal(editWithNote[0].finalPrompt.includes('【轮廓缩减】'), false, 'explicit repaint edit suppresses prior trim note on edited slot');

    const plainReroll = buildRepaintPromptPreviews({
      record: styledAlignedRecord,
      template,
      selectedRegions: ['xiashen'],
      partMode: 'free',
      note: '',
      hasPartReference: false,
      templateSizes: sizes,
      freeSizes: sizes,
      slotLabels: { xiashen: 'TORSO' },
      backgroundColor: '#22d922',
    });
    assert.ok(plainReroll[0].finalPrompt.includes('胸口虎头徽'), 'plain reroll without edit keeps slotAlignment directives');

    const explodedPreview = buildExplodedPromptPreview({
      record,
      note: '披风单独拆开',
      hasExtraReference: false,
      backgroundColor: '#22cc44',
    });
    const expectedExploded = planWorkflowGeneration({
      projectId: 'reskin-r2',
      outputKind: 'reskin-exploded',
      intent: 'new',
      userPrompt: '玄甲刺客\n修改要求：披风单独拆开',
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#22cc44', quality: 'auto' },
      references: [ref('design', 'reskin-design-sheet', 'generated', 1)],
    });
    assert.equal(explodedPreview.finalPrompt, expectedExploded.finalPrompt);

    const history = buildRunSentPromptItems(record);
    assert.equal(history.length, 4);
    // Legacy English stored prompts and new Chinese stored prompts both parse reference image roles cleanly.
    assert.equal(history[0].images.length, 1);
    assert.equal(history[2].images.length, 3);
  },

  'customFinalPrompt user edits preserve custom Chinese wording and sync solid background hex'() {
    const edited = [
      '【参考图说明】',
      '图1：目标角色参考图。',
      '',
      '【绘制要求】',
      '请把披风改成深蓝色星纹长披风，保留银色发冠。',
      '',
      '【背景要求】',
      '统一使用均匀纯色 #22cc44 背景。',
    ].join('\n');
    const planned = planWorkflowGeneration({
      projectId: 'reskin-custom',
      outputKind: 'reskin-design',
      intent: 'new',
      userPrompt: '原始补充说明',
      customFinalPrompt: edited,
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: '#cc22cc', quality: 'auto' },
      references: [ref('char', 'reskin-target-character', 'uploaded', 1)],
    });
    assert.ok(planned.finalPrompt.includes('请把披风改成深蓝色星纹长披风，保留银色发冠。'));
    assert.equal(planned.finalPrompt.includes('原始补充说明'), false, 'customFinalPrompt overrides default template');
    assert.ok(planned.finalPrompt.endsWith('统一使用均匀纯色 #cc22cc 背景。'), 'background hex synced to actual canvas color');
    assert.equal(syncReskinPromptBackgroundHex('自定义自由提示词（无背景尾句）', '#cc22cc'), '自定义自由提示词（无背景尾句）');
  },

  'PromptPreviewBox and reskin workbench panels have zero inline style attributes (strict CSP style-src self)'() {
    const reskinUiDir = path.join(codeRoot, 'src', 'workbench', 'reskin');
    const tsxFiles = fs
      .readdirSync(reskinUiDir)
      .filter((name) => name.endsWith('.tsx') && name !== 'TemplateEditor.tsx');
    assert.ok(tsxFiles.length >= 10, `expected split reskin workbench tsx files, found ${tsxFiles.length}`);
    for (const rel of tsxFiles) {
      const tsx = fs.readFileSync(
        path.join(reskinUiDir, rel),
        'utf8',
      );
      assert.equal(/style=\{\{/u.test(tsx), false, `${rel} must not contain inline style={{}}`);
    }
    const settingsCss = fs.readFileSync(
      path.join(codeRoot, 'src', 'workbench', 'api-settings', 'settings-page.css'),
      'utf8',
    );
    assert.equal(
      /\.lane-reasoning\s*\{\s*display\s*:\s*none/u.test(settingsCss),
      false,
      'settings-page.css must expose the VLM reasoning model lane',
    );
  },

  'VLM promptReview guardrails preserve reference roles, drawing rules, and exact solid background hex'() {
    const baseDesign = buildComposerPromptPreviews({
      template,
      userPrompt: '',
      partMode: 'free',
      withDesign: true,
      autoAdvance: false,
      hasWeaponReference: false,
      initialBackgroundColor: '#22b822',
    }).items[0].finalPrompt;

    // 1. `pass` leaves prompt 100% untouched byte-for-byte
    assert.equal(
      applyVisualReviewToPrompt(baseDesign, { status: 'pass', visualGuidance: '不应被插入' }, '#22b822'),
      baseDesign,
    );

    // 2. `optimized` without prior user note creates 【补充说明与槽位约束】 before 【绘制要求】 and strips rogue hex/fences
    const optimized = applyVisualReviewToPrompt(
      baseDesign,
      {
        status: 'optimized',
        visualGuidance: '```视觉AI审稿补充：图1右手握持黑杆白毫毛笔，三视图双手必须保持空手严禁画毛笔。统一使用均匀纯色 #ffffff 背景。```',
      },
      '#d921d9',
    );
    assert.ok(optimized.includes('【补充说明与槽位约束】\n视觉审稿补充：图1右手握持黑杆白毫毛笔，三视图双手必须保持空手严禁画毛笔。'));
    assert.equal(optimized.includes('#ffffff'), false, 'rogue VLM background hex must be stripped');
    assert.ok(optimized.endsWith('统一使用均匀纯色 #d921d9 背景。'), 'actual canvas background hex must remain authoritative');
    assert.ok(optimized.indexOf('【补充说明与槽位约束】') < optimized.indexOf('【绘制要求】'));

    // 3. `optimized` with existing slot constraints appends cleanly inside 【补充说明与槽位约束】
    const baseWithNote = buildComposerPromptPreviews({
      template,
      userPrompt: '保留银灰长发',
      partMode: 'free',
      withDesign: true,
      autoAdvance: false,
      hasWeaponReference: true,
      initialBackgroundColor: '#22b822',
    }).items[0].finalPrompt;
    const mergedWithNote = applyVisualReviewToPrompt(
      baseWithNote,
      { status: 'optimized', visualGuidance: '右侧独立武器栏严格按图2绘制青玉竹节毛笔' },
      '#22b822',
    );
    assert.ok(mergedWithNote.includes('保留银灰长发\n视觉审稿补充：右侧独立武器栏严格按图2绘制青玉竹节毛笔。'));
    assert.equal(sanitizeVlmVisualGuidance(''), '');

    // 4. Signature ignores approximate hex drift
    const sigA = promptReviewSignature({
      modelId: 'm1',
      outputKind: 'reskin-design',
      slotKey: 'design',
      originalPrompt: baseDesign,
      imageFingerprints: ['fp1'],
    });
    const sigB = promptReviewSignature({
      modelId: 'm1',
      outputKind: 'reskin-design',
      slotKey: 'design',
      originalPrompt: baseDesign.replace('#22b822', '#d921d9'),
      imageFingerprints: ['fp1'],
    });
    assert.equal(sigA, sigB);
  },

  async 'vlmAnalysisHost supports prompt-review-optimize and Chat Completions HTTP 400 fallback'() {
    let callCount = 0;
    const vlmHost = createVlmAnalysisHost({
      sessions: {
        defaultProviderId: () => 'p1',
        providerConfigs: () => [{
          providerId: 'p1',
          profileId: 'dmxapi',
          name: 'DMXAPI',
          baseUrl: 'https://www.dmxapi.cn/v1',
          enabled: true,
          models: [
            {
              localModelId: 'unconfirmed',
              remoteModelId: 'gpt-unconfirmed',
              category: 'reasoning_multimodal',
              enabled: true,
              activeForTools: true,
              requiresProtocolReview: true,
            },
            {
              localModelId: 'vlm1',
              remoteModelId: 'gpt-6.2-astra',
              displayName: 'gpt-6.2-astra',
              category: 'reasoning_multimodal',
              operationProfileId: 'openai.chat-completions.v1',
              authStrategy: 'raw-authorization',
              enabled: true,
              activeForTools: true,
              requiresProtocolReview: false,
            },
          ],
        }],
        credentialStatus: () => ({ configured: true }),
        readCredential: () => 'sk-test-dummy',
      },
      assertPublicProviderEndpoint: async () => {},
      fetchImpl: async (_url, init) => {
        callCount += 1;
        const parsedBody = JSON.parse(init.body);
        if (callCount === 1) {
          assert.equal(parsedBody.temperature, 0.1);
          return new Response('temperature unsupported', { status: 400 });
        }
        assert.equal('temperature' in parsedBody, false, 'fallback omits temperature & response_format');
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '```json\n{"status":"optimized","summary":"已点名剥离右手毛笔","issues":["原图右手持毛笔易混入空手视图"],"visualGuidance":"图1角色右手握持的黑杆毛笔严禁画入空手三视图。"}\n```',
            },
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    const choices = vlmHost.listChoices('s1');
    assert.equal(choices.body.choices.length, 1, 'requiresProtocolReview models must be skipped');
    assert.equal(choices.body.choices[0].remoteModelId, 'gpt-6.2-astra');

    const onePixelPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const analyzed = await vlmHost.analyze('s1', {
      task: 'prompt-review-optimize',
      images: [{ label: '图1：角色参考图', pngBase64: onePixelPng }],
      context: {
        outputKind: 'reskin-design',
        outputKindLabel: '设定图（三视图）',
        title: '设定图',
        attachedImages: [{ label: '图1：角色参考图' }],
        backgroundColor: '#22b822',
        originalPrompt: '【参考图说明】\n图1：角色图',
      },
    });
    assert.equal(callCount, 2);
    assert.equal(analyzed.body.ok, true);
    assert.equal(analyzed.body.data.status, 'optimized');
    assert.equal(analyzed.body.data.issues.length, 1);
    assert.ok(analyzed.body.data.visualGuidance.includes('毛笔'));

    // `gpt-6.2-sol` is registered under `openai.responses.v1` and ignores reasoning trace braces
    const solProto = reasoningModelProtocolForRemoteModel('gpt-6.2-sol');
    assert.equal(solProto.status, 'registered');
    assert.equal(solProto.recommendedProfileId, 'openai.responses.v1');

    const solHost = createVlmAnalysisHost({
      sessions: {
        defaultProviderId: () => 'p1',
        providerConfigs: () => [{
          providerId: 'p1',
          profileId: 'dmxapi',
          name: 'DMXAPI',
          baseUrl: 'https://www.dmxapi.cn/v1',
          enabled: true,
          models: [{
            localModelId: 'sol1',
            remoteModelId: 'gpt-6.2-sol',
            displayName: 'gpt-6.2-sol',
            category: 'reasoning_multimodal',
            operationProfileId: 'openai.responses.v1',
            authStrategy: 'raw-authorization',
            enabled: true,
            activeForTools: true,
            requiresProtocolReview: false,
          }],
        }],
        credentialStatus: () => ({ configured: true }),
        readCredential: () => 'sk-test-dummy',
      },
      assertPublicProviderEndpoint: async () => {},
      fetchImpl: async () => new Response(JSON.stringify({
        output: [
          {
            type: 'reasoning',
            content: [{ type: 'reasoning_text', text: 'Let me inspect {"broken": braces in thinking...' }],
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '{"status":"pass","summary":"无冲突","issues":[],"visualGuidance":""}' }],
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    const solAnalyzed = await solHost.analyze('s1', {
      task: 'prompt-review-optimize',
      images: [{ label: '图1：角色参考图', pngBase64: onePixelPng }],
      context: {
        outputKind: 'reskin-design',
        outputKindLabel: '设定图（三视图）',
        title: '设定图',
        attachedImages: [{ label: '图1：角色参考图' }],
        backgroundColor: '#22b822',
        originalPrompt: '【参考图说明】\n图1：角色图',
      },
    });
    assert.equal(solAnalyzed.body.ok, true);
    assert.equal(solAnalyzed.body.modelId, 'gpt-6.2-sol');
    assert.equal(solAnalyzed.body.data.status, 'pass');
  },

  'default dark-comic-chibi-4h style preset locks style across all steps and attaches original style anchor on Pose & Sheet 1'() {
    assert.equal(DEFAULT_UI_STYLE_PRESET_ID, 'dark-comic-chibi-4h');
    const preview = buildComposerPromptPreviews({
      template,
      userPrompt: '黑耳狐妖侠客',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: true,
      initialBackgroundColor: '#22b822',
      stylePresetId: DEFAULT_UI_STYLE_PRESET_ID,
    });
    const designItem = preview.items.find((i) => i.outputKind === 'reskin-design');
    const poseItem = preview.items.find((i) => i.outputKind === 'reskin-pose');
    const sheet1Item = preview.items.find((i) => i.slotKey === 'sheet:0');
    const weaponItem = preview.items.find((i) => i.outputKind === 'reskin-weapon');
    assert.ok(designItem && poseItem && sheet1Item && weaponItem);

    // Design step contains 【画风与比例锁定】 with 4头身 + thick black outlines + negative rules
    assert.ok(designItem.finalPrompt.includes(`【画风与比例锁定】\n${DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT}`));

    // Pose step attaches 图1: reskin-assembly-guide, 图2: reskin-design-sheet (omitting competing full-body reskin-style-anchor) while keeping skeleton-faithful pose style lock!
    assert.deepEqual(
      poseItem.images.map((i) => i.role),
      ['reskin-assembly-guide', 'reskin-design-sheet'],
    );
    assert.ok(poseItem.finalPrompt.includes(`【画风与比例锁定】\n${DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT}`));
    assert.equal(poseItem.finalPrompt.includes('严禁2～3头身大头短腿娃娃'), false, 'pose step must not conflict with squat template proportions');
    const expectedPose = planWorkflowGeneration({
      projectId: 'reskin-style-test',
      outputKind: 'reskin-pose',
      intent: 'new',
      userPrompt: '黑耳狐妖侠客',
      reskinStylePrompt: DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT,
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22d922', quality: 'auto' },
      references: [
        ref('guide', 'reskin-assembly-guide', 'composed', 1),
        ref('design', 'reskin-design-sheet', 'generated', 2),
      ],
    });
    assert.equal(poseItem.finalPrompt, expectedPose.finalPrompt);

    // Template-mode pose step also uses DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT without 4头身 conflict
    const tplPosePreview = buildComposerPromptPreviews({
      template,
      userPrompt: '黑耳狐妖侠客',
      partMode: 'template',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: false,
      initialBackgroundColor: '#22b822',
      stylePresetId: DEFAULT_UI_STYLE_PRESET_ID,
    }).items.find((i) => i.outputKind === 'reskin-pose');
    assert.ok(tplPosePreview?.finalPrompt.includes(`【画风与比例锁定】\n${DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT}`));
    assert.equal(tplPosePreview?.finalPrompt.includes('严禁2～3头身大头短腿娃娃'), false);

    // Sheet 1 ALSO attaches 图4: reskin-style-anchor so Hop 3 never washes out thick comic outlines
    assert.deepEqual(
      sheet1Item.images.map((i) => i.role),
      ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-style-anchor'],
    );
    assert.ok(sheet1Item.finalPrompt.includes(`【画风与比例锁定】\n${DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT}`));
    assert.equal(sheet1Item.finalPrompt.includes('严禁2～3头身大头短腿娃娃'), false);
    assert.ok(sheet1Item.finalPrompt.length + 800 <= 4000, `sheet1 prompt within 4000 budget: ${sheet1Item.finalPrompt.length}`);

    // Weapon step uses weapon-specific style prompt (no character 4-heads-tall / face text)
    assert.ok(weaponItem.finalPrompt.includes(`【画风与比例锁定】\n${DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT}`));
    assert.equal(weaponItem.finalPrompt.includes('4头身'), false, 'weapon style prompt must not mention character body ratio');

    // VLM optimization preserves 【画风与比例锁定】 above 【补充说明与槽位约束】
    const vlmMerged = applyVisualReviewToPrompt(
      poseItem.finalPrompt,
      { status: 'optimized', visualGuidance: '【画风与比例锁定】外轮廓保持图3粗黑折角墨线与暗部黑块压暗' },
      '#22d922',
    );
    const styleHeaderCount = [...vlmMerged.matchAll(/【画风与比例锁定】/gu)].length;
    assert.equal(styleHeaderCount, 1, 'VLM cannot duplicate 【画风与比例锁定】 header');
    assert.ok(vlmMerged.indexOf('【画风与比例锁定】') < vlmMerged.indexOf('【补充说明与槽位约束】'));
    assert.ok(vlmMerged.indexOf('【补充说明与槽位约束】') < vlmMerged.indexOf('【绘制要求】'));

    // Style anchor compositor produces opaque 768x768 RGBA canvas from transparent input
    const transparentInput = createImage(400, 600, [30, 30, 35, 128]);
    const composed = composeOriginalStyleAnchorImage(transparentInput);
    assert.equal(composed.width, STYLE_ANCHOR_CANVAS_SIZE);
    assert.equal(composed.height, STYLE_ANCHOR_CANVAS_SIZE);
    assert.equal(composed.rgba[3], 255, 'corner background pixel is opaque');
    assert.equal(resolveReskinStylePrompt({ stylePresetId: 'none' }), '');
  },

  'modification inputs gate Generate/Redraw buttons behind "生成提示词" instead of auto-triggering on blur'() {
    // 1. Pure state-machine checks for `decidePromptReviewTrigger`
    // Redraw step with empty note -> idle (no auto-trigger, no button gate)
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: false,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'none');

    // Redraw step WITH modification input -> button-gate ("生成提示词"), NEVER 'auto'!
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: true,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'button-gate');

    // Initial step WITH modification input -> also button-gate ("生成提示词"), NEVER 'auto'!
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: true,
      triggerMode: 'immediate',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'button-gate');

    // Initial step WITHOUT modification input -> 'auto' (initial image review still works)
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: false,
      triggerMode: 'immediate',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'auto');

    // After clicking "生成提示词": while reviewing -> 'none' (shows loading state); once completed (pendingTargetCount=0) -> 'none' (button becomes regenerate!)
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: true,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 1,
      isReviewing: true,
    }), 'none');
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: true,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 0,
      isReviewing: false,
    }), 'none');

    // When autoReview is OFF or no VLM choice is configured -> 'none' (button directly generates)
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: false,
      disabled: false,
      hasActiveVlmChoice: true,
      hasModificationInput: true,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'none');
    assert.equal(decidePromptReviewTrigger({
      supportsVlmReview: true,
      autoReview: true,
      disabled: false,
      hasActiveVlmChoice: false,
      hasModificationInput: true,
      triggerMode: 'on-note-or-manual',
      pendingTargetCount: 1,
      isReviewing: false,
    }), 'none');

    // 2. Structural wiring checks across every workbench panel
    const readReskinUi = (name) => fs.readFileSync(
      path.join(codeRoot, 'src', 'workbench', 'reskin', name),
      'utf8',
    );
    const singleComposerPanel = readReskinUi('SingleComposerPanel.tsx');
    const designStepView = readReskinUi('DesignStepView.tsx');
    const poseStepView = readReskinUi('PoseStepView.tsx');
    const sheetsStepView = readReskinUi('SheetsStepView.tsx');
    const repaintPanel = readReskinUi('RepaintPanel.tsx');
    const batchComposer = readReskinUi('BatchComposer.tsx');
    const stylePresetBox = readReskinUi('StylePresetBox.tsx');
    const previewBox = readReskinUi('PromptPreviewBox.tsx');

    assert.ok(singleComposerPanel.includes('data-reskin-prompt-input="single-composer"'));
    assert.ok(designStepView.includes('data-reskin-prompt-input="step-design"'));
    assert.ok(poseStepView.includes('data-reskin-prompt-input="step-pose"'));
    assert.ok(repaintPanel.includes('data-reskin-prompt-input="repaint"'));
    assert.ok(batchComposer.includes('data-reskin-prompt-input="batch-composer"'));
    assert.ok(stylePresetBox.includes('data-reskin-prompt-input={promptInputScope}'));

    for (const [name, src] of [
      ['SingleComposerPanel.tsx', singleComposerPanel],
      ['DesignStepView.tsx', designStepView],
      ['PoseStepView.tsx', poseStepView],
      ['SheetsStepView.tsx', sheetsStepView],
      ['RepaintPanel.tsx', repaintPanel],
      ['BatchComposer.tsx', batchComposer],
    ]) {
      assert.ok(src.includes('生成提示词'), `${name} must switch primary generate/redraw button to "生成提示词"`);
      assert.ok(src.includes('onPromptGateChange'), `${name} must wire onPromptGateChange from PromptPreviewBox`);
      assert.ok(src.includes('data-reskin-prompt-gate'), `${name} must expose data-reskin-prompt-gate attribute`);
    }

    assert.ok(previewBox.includes('decidePromptReviewTrigger'));
    assert.ok(previewBox.includes('handleGeneratePromptFromGate'));
    assert.ok(previewBox.includes('data-reskin-vlm-controls'));
    assert.equal(
      previewBox.includes('justBlurredInputRef'),
      false,
      'PromptPreviewBox must not auto-trigger VLM review on input blur',
    );
    assert.equal(
      previewBox.includes('输完修改要求离开输入框后将自动视觉审稿'),
      false,
      'PromptPreviewBox copy must no longer describe auto-triggering on input blur',
    );
  },

  async 'free-mode Pose step omits competing full-body style anchor & desaturated grayscale faceless dummy head strips hue/face while preserving contrast across all 17 templates'() {
    const composerWithOwnDesign = buildComposerPromptPreviews({
      template,
      userPrompt: '',
      partMode: 'free',
      withDesign: true,
      autoAdvance: false,
      hasWeaponReference: false,
      hasOwnDesign: true,
      hasSeparateCharacterAndDesign: true,
      initialBackgroundColor: '#22cc44',
      stylePresetId: 'none',
    });
    assert.equal(composerWithOwnDesign.items.length, 1);
    assert.equal(composerWithOwnDesign.items[0].outputKind, 'reskin-pose');
    assert.deepEqual(
      composerWithOwnDesign.items[0].images.map((i) => i.role),
      ['reskin-assembly-guide', 'reskin-design-sheet'],
    );

    const {
      buildRigPoseFrame,
      overlayFacelessPoseDummyHead,
      POSE_GUIDE_PAPER_HEX,
      poseGuideHeadHiddenSlots,
    } = await import('../src/modules/reskin/core/mannequinGuide.ts');
    const { channelDistance, parseHexColor } = await import('../src/modules/reskin/core/image.ts');
    const { readSkel } = await import('../src/modules/reskin/skel/codec.ts');
    const { weaponSlots } = await import('../src/modules/reskin/core/weaponSkeleton.ts');
    const { loadDistTemplate } = await import('./reskin-test-lib.mjs');

    for (const entry of catalog.templates) {
      const loaded = loadDistTemplate(entry.templateId);
      const skelPath = path.join(codeRoot, 'dist', 'template-assets', entry.templateId, entry.version, ...entry.runtimeSets[0].skeletonPath.split('/'));
      const doc = readSkel(new Uint8Array(fs.readFileSync(skelPath)));
      const originals = loaded.loadOriginals();
      const headHidden = poseGuideHeadHiddenSlots(entry, doc);
      assert.ok(headHidden.length >= 1, `${entry.templateId}: must hide at least 1 head/face slot`);

      const wpnHidden = weaponSlots(entry, doc);
      const fullPose = buildRigPoseFrame(entry, doc, originals, {
        canvasSize: 512,
        hiddenSlotIndices: new Set(wpnHidden),
      });
      const headlessPose = buildRigPoseFrame(entry, doc, originals, {
        canvasSize: 512,
        hiddenSlotIndices: new Set([...wpnHidden, ...headHidden]),
      });
      const faceless = overlayFacelessPoseDummyHead(headlessPose.frame.guide, {
        template: entry,
        doc,
        originals,
      });

      let headlessSolid = 0;
      let facelessSolid = 0;
      let addedDummyHead = 0;
      let erasedOrphanScraps = 0;
      let bodyHueBleed = 0;
      let diffVsFull = 0;
      for (let i = 0; i < faceless.rgba.length; i += 4) {
        const hadBody = headlessPose.frame.guide.rgba[i + 3] >= 128;
        const hasOut = faceless.rgba[i + 3] >= 128;
        if (hadBody) headlessSolid += 1;
        if (hasOut) {
          facelessSolid += 1;
          if (Math.abs(faceless.rgba[i] - faceless.rgba[i + 2]) > 22) bodyHueBleed += 1;
        }
        if (!hadBody && hasOut) addedDummyHead += 1;
        if (hadBody && !hasOut) erasedOrphanScraps += 1;
        const delta = Math.abs(fullPose.frame.guide.rgba[i] - faceless.rgba[i])
          + Math.abs(fullPose.frame.guide.rgba[i + 1] - faceless.rgba[i + 1])
          + Math.abs(fullPose.frame.guide.rgba[i + 2] - faceless.rgba[i + 2])
          + Math.abs(fullPose.frame.guide.rgba[i + 3] - faceless.rgba[i + 3]);
        if (delta > 32) diffVsFull += 1;
      }
      assert.ok(headlessSolid > 500, `${entry.templateId}: body pose must remain visible (${headlessSolid})`);
      assert.ok(facelessSolid > 500 && addedDummyHead > 400, `${entry.templateId}: faceless Q-chibi dummy head must be drawn (added=${addedDummyHead}, total=${facelessSolid})`);
      assert.equal(bodyHueBleed, 0, `${entry.templateId}: desaturated pose guide must strip template costume hue bleed (${bodyHueBleed})`);
      if (entry.templateId === '6019甄姬') {
        // With reconciled `coreBones.head = bone4(6)`, all 8 head/hair/earring slots hide cleanly at skeleton level!
        assert.ok(headHidden.length >= 8, `6019甄姬 must hide all head/hair/earring slots (${headHidden.length})`);
        // Also verify `overlayFacelessPoseDummyHead` still strips any stray floating head-tassel orphan island near the head.
        const withOrphan = {
          width: headlessPose.frame.guide.width,
          height: headlessPose.frame.guide.height,
          rgba: new Uint8Array(headlessPose.frame.guide.rgba),
        };
        for (let oy = 24; oy < 40; oy += 1) {
          for (let ox = 200; ox < 216; ox += 1) {
            const p = (oy * withOrphan.width + ox) * 4;
            withOrphan.rgba[p] = 180;
            withOrphan.rgba[p + 1] = 190;
            withOrphan.rgba[p + 2] = 220;
            withOrphan.rgba[p + 3] = 255;
          }
        }
        const strippedOrphan = overlayFacelessPoseDummyHead(withOrphan, { template: entry, doc, originals });
        let orphanRemaining = 0;
        for (let oy = 24; oy < 40; oy += 1) {
          for (let ox = 200; ox < 216; ox += 1) {
            if (strippedOrphan.rgba[(oy * strippedOrphan.width + ox) * 4 + 3] >= 128) orphanRemaining += 1;
          }
        }
        assert.equal(orphanRemaining, 0, `6019甄姬 floating orphan island must be stripped (${orphanRemaining})`);
      }
      assert.ok(diffVsFull > 500, `${entry.templateId}: template face must be replaced (${diffVsFull})`);
    }

    // Desaturated grayscale preserves internal anatomical/ink contrast while eliminating hue,
    // `backgroundHex` composites onto opaque studio paper (#eef0f3), and quadruped_creature skips humanoid head overlay.
    const sampleTpl = catalog.templates[0];
    const sampleLoaded = loadDistTemplate(sampleTpl.templateId);
    const sampleSkelPath = path.join(codeRoot, 'dist', 'template-assets', sampleTpl.templateId, sampleTpl.version, ...sampleTpl.runtimeSets[0].skeletonPath.split('/'));
    const sampleDoc = readSkel(new Uint8Array(fs.readFileSync(sampleSkelPath)));
    const sampleOriginals = sampleLoaded.loadOriginals();
    const { buildTemplateRigProfile } = await import('../src/modules/reskin/core/rigProfiler.ts');
    const sampleProfile = buildTemplateRigProfile({ template: sampleTpl, doc: sampleDoc });
    const samplePose = buildRigPoseFrame(sampleTpl, sampleDoc, sampleOriginals, {
      canvasSize: 512,
      hiddenSlotIndices: new Set([...weaponSlots(sampleTpl, sampleDoc), ...poseGuideHeadHiddenSlots(sampleTpl, sampleDoc)]),
    });
    const monoTransparent = overlayFacelessPoseDummyHead(samplePose.frame.guide, { template: sampleTpl, doc: sampleDoc, originals: sampleOriginals });
    let minBodyLuma = 255;
    let maxBodyLuma = 0;
    for (let i = 0; i < monoTransparent.rgba.length; i += 4) {
      if (samplePose.frame.guide.rgba[i + 3] < 128 || monoTransparent.rgba[i + 3] < 128) continue;
      assert.ok(Math.abs(monoTransparent.rgba[i] - monoTransparent.rgba[i + 2]) <= 16, 'body pixel must remain neutral cool gray');
      const luma = 0.299 * monoTransparent.rgba[i] + 0.587 * monoTransparent.rgba[i + 1] + 0.114 * monoTransparent.rgba[i + 2];
      minBodyLuma = Math.min(minBodyLuma, luma);
      maxBodyLuma = Math.max(maxBodyLuma, luma);
    }
    assert.ok(maxBodyLuma - minBodyLuma >= 60, `desaturated pose guide must preserve internal anatomical ink contrast (range=${(maxBodyLuma - minBodyLuma).toFixed(1)})`);

    const paperGuide = overlayFacelessPoseDummyHead(samplePose.frame.guide, {
      template: sampleTpl,
      doc: sampleDoc,
      originals: sampleOriginals,
      backgroundHex: POSE_GUIDE_PAPER_HEX,
    });
    const paperRgb = parseHexColor(POSE_GUIDE_PAPER_HEX);
    assert.deepEqual([...paperGuide.rgba.subarray(0, 4)], [...paperRgb, 255], 'top-left corner is opaque studio paper');
    const bottomRightAt = (paperGuide.rgba.length - 4);
    assert.deepEqual([...paperGuide.rgba.subarray(bottomRightAt, bottomRightAt + 4)], [...paperRgb, 255], 'bottom-right corner is opaque studio paper');
    let solidPaperForeground = 0;
    for (let i = 0; i < paperGuide.rgba.length; i += 4) {
      assert.equal(paperGuide.rgba[i + 3], 255, 'opaque studio paper canvas has alpha=255 everywhere');
      if (channelDistance(paperGuide.rgba, i, paperRgb) > 18) solidPaperForeground += 1;
    }
    assert.ok(solidPaperForeground > 5000, `studio-paper guide preserves distinct foreground pixels (${solidPaperForeground})`);

    const quadGray = overlayFacelessPoseDummyHead(samplePose.frame.guide, {
      template: sampleTpl,
      doc: sampleDoc,
      originals: sampleOriginals,
      rigProfile: { ...sampleProfile, archetype: 'quadruped_creature' },
    });
    let quadAdded = 0;
    for (let i = 0; i < quadGray.rgba.length; i += 4) {
      if (samplePose.frame.guide.rgba[i + 3] < 16 && quadGray.rgba[i + 3] >= 16) quadAdded += 1;
    }
    assert.equal(quadAdded, 0, 'quadruped_creature must not get a humanoid dummy head overlaid');
  },

  'normalizePoseResultAudit enforces hard fail + reroll guardrails for template bleed and anatomy defects'() {
    // 1. Even if VLM returns status='pass', templateBleed=true forces fail + reroll + actionable fixPrompt
    const bleedForced = normalizePoseResultAudit({
      status: 'pass',
      templateBleed: true,
      anatomyDefect: false,
      recommendedAction: 'accept',
      summary: '看起来通过',
      defects: [{ kind: 'template_bleed', severity: 'high', detail: '下半身仍保留原模板绿色鳞甲与靴子' }],
      fixPrompt: '',
    });
    assert.equal(bleedForced.status, 'fail');
    assert.equal(bleedForced.templateBleed, true);
    assert.equal(bleedForced.recommendedAction, 'reroll');
    assert.ok(bleedForced.fixPrompt.includes('绿色鳞甲'));

    // 2. High-severity double_limbs forces fail + reroll
    const doubleForced = normalizePoseResultAudit({
      status: 'warn',
      templateBleed: false,
      anatomyDefect: false,
      recommendedAction: 'edit',
      summary: '肩部有轻微重影',
      defects: [{ kind: 'double_limbs', severity: 'high', detail: '模板肩膀上方叠出第二对红袖肩膀' }],
      fixPrompt: '',
    });
    assert.equal(doubleForced.status, 'fail');
    assert.equal(doubleForced.anatomyDefect, true);
    assert.equal(doubleForced.recommendedAction, 'reroll');
    assert.ok(doubleForced.fixPrompt.includes('第二对红袖肩膀'));

    // 3. Opposite facing (explicit flag, facing_mismatch defect, or pose_mismatch citing opposite facing) forces fail + reroll
    const facingFlagged = normalizePoseResultAudit({
      status: 'warn',
      templateBleed: false,
      anatomyDefect: false,
      facingMismatch: true,
      recommendedAction: 'edit',
      summary: '人物朝左',
      defects: [],
      fixPrompt: '',
    });
    assert.equal(facingFlagged.status, 'fail');
    assert.equal(facingFlagged.facingMismatch, true);
    assert.equal(facingFlagged.recommendedAction, 'reroll');
    assert.ok(facingFlagged.fixPrompt.includes('朝向画面右侧'));

    const facingDefectText = normalizePoseResultAudit({
      status: 'warn',
      templateBleed: false,
      anatomyDefect: false,
      poseMismatch: true,
      recommendedAction: 'edit',
      summary: '姿态略有偏差',
      defects: [{ kind: 'pose_mismatch', severity: 'medium', detail: '角色面部与身体朝向画面左侧，与模板朝右相反' }],
      fixPrompt: '',
    });
    assert.equal(facingDefectText.status, 'fail');
    assert.equal(facingDefectText.facingMismatch, true);
    assert.equal(facingDefectText.recommendedAction, 'reroll');

    // 4. Clean pass clears defects and fixPrompt
    const cleanPass = normalizePoseResultAudit({
      status: 'pass',
      templateBleed: false,
      anatomyDefect: false,
      facingMismatch: false,
      poseMismatch: false,
      identityDrift: false,
      recommendedAction: 'accept',
      summary: '姿势对齐且人物特征完整',
      defects: [],
      fixPrompt: '不应保留',
    });
    assert.equal(cleanPass.status, 'pass');
    assert.equal(cleanPass.facingMismatch, false);
    assert.equal(cleanPass.recommendedAction, 'accept');
    assert.deepEqual(cleanPass.defects, []);
    assert.equal(cleanPass.fixPrompt, '');
  },

  async 'all React TSX components obey Rules of Hooks via TypeScript AST (no conditional or post-early-return hooks)'() {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const ts = require(path.join(codeRoot, '.toolchain', 'npm-workspace', 'node_modules', 'typescript'));

    function walkTsx(dir) {
      const out = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walkTsx(p));
        else if (ent.name.endsWith('.tsx')) out.push(p);
      }
      return out;
    }

    const hookRe = /^use[A-Z]/u;
    for (const file of walkTsx(path.join(codeRoot, 'src'))) {
      const src = fs.readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

      const checkComponentBody = (compName, body) => {
        if (!body || !ts.isBlock(body)) return;
        let seenEarlyReturn = false;
        for (const stmt of body.statements) {
          let stmtHasReturn = false;
          const scan = (node, inControlFlow) => {
            if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)) {
              return;
            }
            if (ts.isCallExpression(node)) {
              const expr = node.expression;
              const name = ts.isIdentifier(expr) ? expr.text : (ts.isPropertyAccessExpression(expr) ? expr.name.text : '');
              if (hookRe.test(name)) {
                const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
                const rel = path.relative(codeRoot, file);
                assert.equal(seenEarlyReturn, false, `${rel}:${line} (${compName}): hook ${name}() called after an early return`);
                assert.equal(inControlFlow, false, `${rel}:${line} (${compName}): hook ${name}() called conditionally`);
              }
            }
            if (ts.isReturnStatement(node)) {
              stmtHasReturn = true;
            }
            const nextControl = inControlFlow
              || ts.isIfStatement(node)
              || ts.isConditionalExpression(node)
              || ts.isForStatement(node)
              || ts.isForOfStatement(node)
              || ts.isForInStatement(node)
              || ts.isWhileStatement(node)
              || ts.isSwitchStatement(node);
            ts.forEachChild(node, (child) => scan(child, nextControl));
          };
          scan(stmt, false);
          if (stmtHasReturn) seenEarlyReturn = true;
        }
      };

      const visit = (node) => {
        if (ts.isFunctionDeclaration(node) && node.name && /^(?:[A-Z]|use[A-Z])/u.test(node.name.text)) {
          checkComponentBody(node.name.text, node.body);
        } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && /^(?:[A-Z]|use[A-Z])/u.test(node.name.text) && node.initializer) {
          let fn = node.initializer;
          if (ts.isCallExpression(fn) && fn.arguments[0]) fn = fn.arguments[0];
          if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body)) {
            checkComponentBody(node.name.text, fn.body);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  },

  'Chinese slot label mapping and per-run customSlotLabels override repaint titles & prompts': () => {
    assert.equal(chineseSlotLabelOf('R ARMOR 1'), '右护甲 1');
    assert.equal(chineseSlotLabelOf('HEAD'), '头部');
    assert.equal(chineseSlotLabelOf('R RIBBON UP'), '右飘带（上）');
    assert.equal(chineseSlotLabelOf('L RIBBON'), '左飘带');
    assert.equal(chineseSlotLabelOf('FRONT HEM'), '前下摆');
    assert.equal(chineseSlotLabelOf('BACK HAIR'), '后发');
    assert.equal(chineseSlotLabelOf('TORSO'), '躯干');
    assert.equal(chineseSlotLabelOf('BELT'), '腰带');
    assert.equal(chineseSlotLabelOf('BK R SHLDR'), '背面右肩部');

    assert.equal(resolveSlotLabelInput('披风'), 'CAPE');
    assert.equal(resolveSlotLabelInput('右领口'), 'R COLLAR');
    assert.equal(resolveSlotLabelInput('左衣袖'), 'L SLEEVE');
    assert.equal(resolveSlotLabelInput('背面右肩甲'), 'BK R SHLDR');
    assert.equal(resolveSlotLabelInput('cape'), 'CAPE');

    for (const preset of SLOT_LABEL_PRESETS) {
      const zh = chineseSlotLabelOf(preset);
      assert.equal(/region|atlas|mesh/iu.test(`${preset} ${zh}`), false, `preset ${preset} (${zh}) has no banned technical words`);
    }

    const tpl = template;
    const overriddenLabels = buildSlotLabels(tpl, classifyParts(tpl), undefined, undefined, undefined, { jia2: 'CAPE' });
    assert.equal(overriddenLabels.get('jia2'), 'CAPE');

    const rec = {
      runId: 'r-label-override',
      createdAt: '2026-12-25T10:00:00Z',
      templateId: tpl.templateId,
      templateVersion: tpl.version,
      userPrompt: '暗金国师',
      status: 'waiting',
      checkpoint: 'preview',
      partMode: 'free',
      customSlotLabels: { jia2: 'CAPE' },
      requests: [],
      picks: { jia2: -1 },
      lastRepaint: null,
      sheetCount: 1,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: true,
      remoteModelId: null,
    };
    const previews = buildRepaintPromptPreviews({
      record: rec,
      template: tpl,
      selectedRegions: ['jia2'],
      partMode: 'free',
      note: '',
      hasPartReference: false,
      templateSizes: [{ regionName: 'jia2', width: 180, height: 100 }],
      freeSizes: [{ regionName: 'jia2', width: 220, height: 140 }],
      backgroundColor: '#22d922',
    });
    assert.equal(previews.length, 1);
    assert.ok(previews[0].title.includes('披风（CAPE · jia2）'), `title shows mapped Chinese + prompt label + raw id: ${previews[0].title}`);
    assert.ok(previews[0].finalPrompt.includes('【本次重画槽位：CAPE（披风）】'), 'finalPrompt carries overridden slot label + Chinese name');
  },

  'companion reference image routes reskin-target-companion across composer, pose, sheets, repaint & review images (505 mount)'() {
    const tpl505 = catalog.templates.find((t) => t.templateId === '505魔神马超');
    assert.ok(tpl505, 'shipped catalog must contain 505魔神马超');
    const dna505 = resolveTemplateDnaForPlan(tpl505);
    const mountComp = dna505?.companions.find((c) => c.kind === 'mount');
    assert.ok(mountComp, '505魔神马超 DNA must expose a mount companion');
    const mountAssetId = mountComp.assetId;

    const composer = buildComposerPromptPreviews({
      template: tpl505,
      userPrompt: '银白霜甲女将',
      partMode: 'free',
      withDesign: true,
      autoAdvance: true,
      hasWeaponReference: false,
      companionReferenceAssetIds: [mountAssetId],
      initialBackgroundColor: '#22cc44',
      stylePresetId: DEFAULT_UI_STYLE_PRESET_ID,
    });
    const protagPose = composer.items.find((i) => i.slotKey === 'pose');
    const compPose = composer.items.find((i) => i.slotKey === `pose:companion:${mountAssetId}`);
    const compSheet = composer.items.find((i) => i.trackRole === 'companion-sheet' && i.trackEntityId === mountAssetId);
    assert.ok(protagPose && compPose && compSheet, '505 composer preview must include protagonist pose, mount pose, and mount sheet');

    // Protagonist pose keeps protagonist design sheet; companion pose & sheet switch strictly to reskin-target-companion (no protagonist design sheet or style anchor).
    assert.deepEqual(protagPose.images.map((i) => i.role), ['reskin-assembly-guide', 'reskin-design-sheet']);
    assert.deepEqual(compPose.images.map((i) => i.role), ['reskin-assembly-guide', 'reskin-target-companion']);
    assert.equal(compPose.images[1].label, '坐骑/魂体参考图');
    assert.equal(compPose.finalPrompt.includes('图0'), false);
    assert.ok(compPose.finalPrompt.includes('坐骑/魂体参考图（图2）'));
    assert.equal(compPose.finalPrompt.includes('按主角角色图与三视图设定图的统一画风'), false);

    assert.deepEqual(compSheet.images.map((i) => i.role), ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion']);
    assert.equal(compSheet.finalPrompt.includes('图0'), false);
    assert.ok(compSheet.finalPrompt.includes('坐骑/魂体参考图（图3）'));

    const expectedCompPose = planWorkflowGeneration({
      projectId: 'reskin-505-comp',
      outputKind: 'reskin-pose',
      intent: 'new',
      userPrompt: compPose.userInstruction,
      reskinStylePrompt: DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT,
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: compPose.backgroundColor, quality: 'auto' },
      references: [
        ref('guide', 'reskin-assembly-guide', 'composed', 1),
        ref('comp', 'reskin-target-companion', 'uploaded', 2),
      ],
    });
    assert.equal(compPose.finalPrompt, rewritePosePromptForCompanion(expectedCompPose.finalPrompt, mountComp, true));
    assert.ok(compPose.finalPrompt.includes('按图2坐骑/魂体参考图重绘为唯一完整坐骑/骑兽'));

    const expectedCompSheet = planWorkflowGeneration({
      projectId: 'reskin-505-comp',
      outputKind: 'reskin-sheet-free',
      intent: 'new',
      userPrompt: compSheet.userInstruction,
      reskinStylePrompt: DARK_COMIC_CHIBI_4H_POSE_STYLE_PROMPT,
      parameters: { size: '1536x1024', background: 'solid', backgroundColor: compSheet.backgroundColor, quality: 'auto' },
      references: [
        ref('sheet', 'reskin-parts-sheet', 'composed', 1),
        ref('pose', 'reskin-pose-image', 'generated', 2),
        ref('comp', 'reskin-target-companion', 'uploaded', 3),
      ],
    });
    assert.equal(compSheet.finalPrompt, expectedCompSheet.finalPrompt);

    // Review image routing attaches uploaded mount blob ONLY to companion tracks, never protagonist.
    const charBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    const designBlob = new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' });
    const mountBlob = new Blob([new Uint8Array([7, 8, 9])], { type: 'image/png' });
    const mountGuideBlob = new Blob([new Uint8Array([10, 11, 12])], { type: 'image/png' });
    const mountPoseBlob = new Blob([new Uint8Array([13, 14, 15])], { type: 'image/png' });
    const protagGuideBlob = new Blob([new Uint8Array([16, 17, 18])], { type: 'image/png' });
    const protagPoseBlob = new Blob([new Uint8Array([19, 20, 21])], { type: 'image/png' });

    const compRev = buildComposerReviewImages({
      items: composer.items,
      characterReference: charBlob,
      companionReferences: { [mountAssetId]: mountBlob },
    });
    const resolvedCompPose = resolveEntryReviewBlobs(compPose, compRev);
    const resolvedProtagPose = resolveEntryReviewBlobs(protagPose, compRev);
    assert.equal(resolvedCompPose.attached.some((a) => a.blob === mountBlob), true);
    assert.equal(resolvedCompPose.attached.some((a) => a.blob === charBlob), false);
    assert.equal(resolvedProtagPose.attached.some((a) => a.blob === mountBlob), false);

    // Step 2 (Pose fresh + edit), Step 3 (Sheets), and Step 4 (Repaint) with record.companionReferenceAssetIds.
    const sampleMountRegion = mountComp.activeRegions[0];
    const rec505 = {
      runId: 'r-505-comp',
      createdAt: '2026-12-26T00:00:00Z',
      templateId: tpl505.templateId,
      templateVersion: tpl505.version,
      userPrompt: '银白霜甲女将',
      status: 'waiting',
      checkpoint: 'sheets',
      partMode: 'free',
      stylePresetId: DEFAULT_UI_STYLE_PRESET_ID,
      companionReferenceAssetIds: [mountAssetId],
      design: 0,
      pose: 1,
      companionPoses: { [mountAssetId]: 2 },
      requests: [
        { kind: 'design', status: 'received', group: 0, plan: { width: 1536, height: 1024, backgroundColor: '#22cc44', slots: [] } },
        { kind: 'pose', status: 'received', group: 1, trackRole: 'protagonist', plan: { width: 1024, height: 1024, backgroundColor: '#22cc44', slots: [] } },
        { kind: 'pose', status: 'received', group: 1, trackRole: 'companion-pose', trackEntityId: mountAssetId, plan: { width: 1024, height: 1024, backgroundColor: '#22cc44', slots: [] } },
        {
          kind: 'sheet',
          status: 'pending',
          group: 2,
          trackRole: 'companion-sheet',
          trackEntityId: mountAssetId,
          freeParts: { [sampleMountRegion]: { offsetX: -12, offsetY: -12, width: 140, height: 120, trim: false } },
          plan: { width: 1536, height: 1024, backgroundColor: '#22cc44', slots: [{ regionName: sampleMountRegion, x: 40, y: 40, width: 140, height: 120 }] },
        },
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: 1,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: false,
      remoteModelId: 'gemini-nano-banana-3',
    };

    const step2Edit = buildPoseStepPromptPreview({
      record: rec505,
      template: tpl505,
      note: '加强冰霜铠甲纹理',
      hasExtraReference: false,
      isRedraw: true,
      basePoseIndex: 2,
      trackEntityId: mountAssetId,
      companion: { assetId: mountAssetId, kind: 'mount', label: mountComp.label },
      backgroundColor: '#22cc44',
    });
    assert.deepEqual(step2Edit.images.map((i) => i.role), ['reskin-assembly-guide', 'reskin-pose-image', 'reskin-target-companion']);
    assert.equal(step2Edit.finalPrompt.includes('图0'), false);
    assert.ok(step2Edit.finalPrompt.includes('坐骑/魂体参考图（图3）'));

    const poseTracks = [
      { slotKey: 'pose', entityId: null, kind: 'protagonist', title: '主角', poseImage: protagPoseBlob, poseAiGuide: protagGuideBlob, poseTemplate: protagGuideBlob, requestIndex: 1 },
      { slotKey: `pose:companion:${mountAssetId}`, entityId: mountAssetId, kind: 'mount', title: '坐骑', poseImage: mountPoseBlob, poseAiGuide: mountGuideBlob, poseTemplate: mountGuideBlob, requestIndex: 2 },
    ];
    const step2Rev = buildPoseReviewImages({
      poseTracks,
      redrawModeBySlot: { [`pose:companion:${mountAssetId}`]: 'edit' },
      designSheet: designBlob,
      characterReference: charBlob,
      companionReferences: { [mountAssetId]: mountBlob },
    });
    const resolvedStep2 = resolveEntryReviewBlobs(step2Edit, step2Rev);
    assert.equal(resolvedStep2.attached.some((a) => a.blob === mountBlob), true);
    assert.equal(resolvedStep2.attached.some((a) => a.blob === designBlob || a.blob === charBlob), false);

    const step3Items = buildSheetsStepPromptPreviews({ record: rec505, template: tpl505 });
    assert.equal(step3Items.length, 1);
    assert.deepEqual(step3Items[0].images.map((i) => i.role), ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion']);
    const sheetBlob = new Blob([new Uint8Array([22, 23, 24])], { type: 'image/png' });
    const step3Rev = buildSheetsReviewImages({
      record: rec505,
      sheets: [{ index: 3, sheet: sheetBlob, result: null, regions: [sampleMountRegion], state: 'pending', errorCode: null }],
      poseTracks,
      poseImage: protagPoseBlob,
      poseTemplate: protagGuideBlob,
      poseAiGuide: protagGuideBlob,
      designSheet: designBlob,
      characterReference: charBlob,
      companionReferences: { [mountAssetId]: mountBlob },
    });
    const resolvedStep3 = resolveEntryReviewBlobs(step3Items[0], step3Rev);
    assert.equal(resolvedStep3.attached.some((a) => a.blob === mountBlob), true);
    assert.equal(resolvedStep3.attached.some((a) => a.blob === mountPoseBlob), true);
    assert.equal(resolvedStep3.attached.some((a) => a.blob === designBlob || a.blob === protagPoseBlob), false);

    const step4Items = buildRepaintPromptPreviews({
      record: { ...rec505, checkpoint: 'generated' },
      template: tpl505,
      selectedRegions: [sampleMountRegion],
      partMode: 'free',
      note: '换成冰晶甲片',
      hasPartReference: false,
      templateSizes: [{ regionName: sampleMountRegion, width: 120, height: 100 }],
      freeSizes: [{ regionName: sampleMountRegion, width: 140, height: 120 }],
      backgroundColor: '#22cc44',
    });
    assert.equal(step4Items.length, 1);
    assert.deepEqual(step4Items[0].images.map((i) => i.role), ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-target-companion']);
    const step4Rev = buildRepaintReviewImages({
      items: step4Items,
      parts: [{ regionName: sampleMountRegion, thumb: sheetBlob }],
      poseTracks,
      poseImage: protagPoseBlob,
      poseTemplate: protagGuideBlob,
      poseAiGuide: protagGuideBlob,
      designSheet: designBlob,
      characterReference: charBlob,
      companionReferences: { [mountAssetId]: mountBlob },
    });
    const resolvedStep4 = resolveEntryReviewBlobs(step4Items[0], step4Rev);
    assert.equal(resolvedStep4.attached.some((a) => a.blob === mountBlob), true);
    assert.equal(resolvedStep4.attached.some((a) => a.blob === designBlob || a.blob === charBlob), false);
  },

  'prompt review memory stays stable across Blob reloads/remounts and prevents duplicate auto-review on page/task switch'() {
    clearPromptReviewMemory();
    const rec = {
      runId: 'run-switch-mem',
      createdAt: '2026-12-28T10:00:00Z',
      templateId: template.templateId,
      templateVersion: template.version,
      userPrompt: '青金仙侠剑士',
      status: 'waiting',
      checkpoint: 'pose',
      partMode: 'free',
      design: 0,
      requests: [
        {
          kind: 'design',
          group: 0,
          plan: { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: '#22cc44', slots: [], detailLossWarning: false },
          note: '',
          operationId: 'op-d1',
          finalPrompt: 'design-prompt',
          status: 'received',
          errorCode: null,
          suspects: [],
          aspectMismatch: false,
        },
      ],
      picks: {},
      lastRepaint: null,
      sheetCount: 0,
      warnings: [],
      suspectRegions: [],
      errorCode: null,
      fake: false,
      remoteModelId: 'idraw-gpt-image-2.5-sunburst',
    };

    const poseA = buildPoseStepPromptPreview({ record: rec, template, note: '', hasExtraReference: false, backgroundColor: '#22cc44' });
    const poseB = buildPoseStepPromptPreview({ record: rec, template, note: '', hasExtraReference: false, backgroundColor: '#11aa66' });
    const poseNoteChanged = buildPoseStepPromptPreview({ record: rec, template, note: '披风改为冰蓝', hasExtraReference: false, backgroundColor: '#22cc44' });

    // Distinct Blob instances returned by IndexedDB after switching away and coming back must yield identical stable keys!
    const guide1 = new Blob([new Uint8Array(128)], { type: 'image/png' });
    const design1 = new Blob([new Uint8Array(256)], { type: 'image/png' });
    const guide2 = new Blob([new Uint8Array(128)], { type: 'image/png' });
    const design2 = new Blob([new Uint8Array(256)], { type: 'image/png' });

    const imgs1 = { byRole: { 'reskin-assembly-guide': guide1, 'reskin-design-sheet': design1 } };
    const imgs2 = { byRole: { 'reskin-assembly-guide': guide2, 'reskin-design-sheet': design2 } };

    assert.equal(
      stableReviewImageSig(poseA, imgs1, 'run-switch-mem'),
      stableReviewImageSig(poseB, imgs2, 'run-switch-mem'),
      'stableReviewImageSig must match across distinct Blob instances of same size/type',
    );
    const key1 = buildPromptReviewMemoryKey(poseA, imgs1, 'vlm-1', 'run-switch-mem');
    const key2 = buildPromptReviewMemoryKey(poseB, imgs2, 'vlm-1', 'run-switch-mem');
    const keyDiffVlm = buildPromptReviewMemoryKey(poseB, imgs2, 'vlm-2', 'run-switch-mem');
    const keyDiffNote = buildPromptReviewMemoryKey(poseNoteChanged, imgs2, 'vlm-1', 'run-switch-mem');
    assert.equal(key1, key2, 'memory key ignores transient background hex & Blob object identity');
    assert.notEqual(key1, keyDiffVlm, 'switching VLM model invalidates review memory');
    assert.notEqual(key1, keyDiffNote, 'entering a new modification note invalidates review memory');

    writePromptReviewMemory(key1, {
      status: 'done',
      verdict: { status: 'pass', summary: '无冲突', issues: [], visualGuidance: '' },
      modelLabel: 'Test VLM',
      basePrompt: poseA.finalPrompt,
    });
    const restored = readPromptReviewMemory(key2);
    assert.ok(restored && restored.status === 'done' && restored.verdict.status === 'pass');

    writePromptReviewMemory(keyDiffNote, { status: 'skipped', basePrompt: poseNoteChanged.finalPrompt });
    assert.equal(readPromptReviewMemory(keyDiffNote)?.status, 'skipped');
    deletePromptReviewMemory(keyDiffNote);
    assert.equal(readPromptReviewMemory(keyDiffNote), null);
    clearPromptReviewMemory();

    // Structural wiring checks for page/task switch preservation
    const readSrc = (rel) => fs.readFileSync(path.join(codeRoot, 'src', ...rel.split('/')), 'utf8');
    const appShell = readSrc('workbench/shell/AppShell.tsx');
    const reskinPage = readSrc('workbench/reskin/ReskinPage.tsx');
    const poseStepView = readSrc('workbench/reskin/PoseStepView.tsx');
    const previewBox = readSrc('workbench/reskin/PromptPreviewBox.tsx');
    const vlmClient = readSrc('modules/reskin/vlmClient.ts');

    assert.ok(appShell.includes('event.preventDefault()') && appShell.includes('onNewRun()'), 'AppShell logo click must stay in-SPA on ReskinPage');
    assert.ok(reskinPage.includes('reskinTaskManager.resumePendingRuns()'), 'ReskinPage must resume pending runs via reskinTaskManager');
    assert.ok(reskinPage.includes('describePendingRunTask'), 'ReskinPage must preserve live generating UI for persisted pending runs');
    assert.ok(poseStepView.includes('ownerKey={activeView.record.runId}'), 'PoseStepView must keep stable runId ownerKey across pose track switches');
    assert.ok(previewBox.includes('readPromptReviewMemory') && previewBox.includes('writePromptReviewMemory'), 'PromptPreviewBox must read/write persistent review memory');
    assert.ok(vlmClient.includes('VLM_PROMPT_REVIEW_SESSION_CACHE_KEY'), 'vlmClient must persist prompt review cache in sessionStorage');
  },
});
