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
import { repaintPrompt } from '../src/modules/reskin/core/revisions.ts';
import {
  composeOriginalStyleAnchorImage,
  DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
  DARK_COMIC_CHIBI_4H_WEAPON_STYLE_PROMPT,
  DEFAULT_UI_STYLE_PRESET_ID,
  resolveReskinStylePrompt,
  STYLE_ANCHOR_CANVAS_SIZE,
} from '../src/modules/reskin/core/stylePresets.ts';
import {
  buildComposerPromptPreviews,
  buildDesignStepPromptPreview,
  buildExplodedPromptPreview,
  buildPoseStepPromptPreview,
  buildRepaintPromptPreviews,
  buildRunSentPromptItems,
  buildSheetsStepPromptPreviews,
} from '../src/modules/reskin/promptPreview.ts';
import {
  applyVisualReviewToPrompt,
  promptReviewSignature,
  sanitizeVlmVisualGuidance,
} from '../src/modules/reskin/promptReview.ts';
import { createVlmAnalysisHost } from './host-modules/vlmAnalysisHost.mjs';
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

    // Pose step in free mode uses reskin-pose (template pose image reference) and strips weapon clause ("手里拿毛笔") via poseDesignNote!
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
      backgroundColor: '#22d922',
    });
    assert.equal(repaintPreviews.length, 1);
    const expectedRepaint = planWorkflowGeneration({
      projectId: 'reskin-r2',
      outputKind: 'reskin-sheet-free',
      intent: 'new',
      userPrompt: repaintPrompt('玄甲刺客', '护心镜改成暗金色'),
      parameters: { size: '1024x1536', background: 'solid', backgroundColor: '#22d922', quality: 'auto' },
      references: [
        ref('s-rep', 'reskin-parts-sheet', 'composed', 1),
        ref('pose', 'reskin-pose-image', 'generated', 2),
        ref('design', 'reskin-design-sheet', 'generated', 3),
        ref('anchor', 'reskin-style-anchor', 'composed', 4),
      ],
    });
    assert.equal(repaintPreviews[0].finalPrompt, expectedRepaint.finalPrompt);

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
    for (const rel of [
      'GeneratingFeedback.tsx',
      'PromptPreviewBox.tsx',
      'StylePresetBox.tsx',
      'RepaintPanel.tsx',
      'ExplodedPanel.tsx',
      'BatchComposer.tsx',
      'ReskinPage.tsx',
    ]) {
      const tsx = fs.readFileSync(
        path.join(codeRoot, 'src', 'workbench', 'reskin', rel),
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

    // Pose step attaches 图3: reskin-style-anchor (original FLUX character style anchor) and matches planWorkflowGeneration byte-for-byte
    assert.deepEqual(
      poseItem.images.map((i) => i.role),
      ['reskin-assembly-guide', 'reskin-design-sheet', 'reskin-style-anchor'],
    );
    const expectedPose = planWorkflowGeneration({
      projectId: 'reskin-style-test',
      outputKind: 'reskin-pose',
      intent: 'new',
      userPrompt: '黑耳狐妖侠客',
      reskinStylePrompt: DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
      parameters: { size: '1024x1024', background: 'solid', backgroundColor: '#22d922', quality: 'auto' },
      references: [
        ref('guide', 'reskin-assembly-guide', 'composed', 1),
        ref('design', 'reskin-design-sheet', 'generated', 2),
        ref('orig-anchor', 'reskin-style-anchor', 'composed', 3),
      ],
    });
    assert.equal(poseItem.finalPrompt, expectedPose.finalPrompt);

    // Sheet 1 ALSO attaches 图4: reskin-style-anchor so Hop 3 never washes out thick comic outlines
    assert.deepEqual(
      sheet1Item.images.map((i) => i.role),
      ['reskin-parts-sheet', 'reskin-pose-image', 'reskin-design-sheet', 'reskin-style-anchor'],
    );
    assert.ok(sheet1Item.finalPrompt.includes('【画风与比例锁定】'));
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

  'VLM auto-review waits until prompt inputs blur or Ctrl+Enter (never triggers mid-typing)'() {
    const readReskinUi = (name) => fs.readFileSync(
      path.join(codeRoot, 'src', 'workbench', 'reskin', name),
      'utf8',
    );
    const reskinPage = readReskinUi('ReskinPage.tsx');
    const repaintPanel = readReskinUi('RepaintPanel.tsx');
    const explodedPanel = readReskinUi('ExplodedPanel.tsx');
    const batchComposer = readReskinUi('BatchComposer.tsx');
    const stylePresetBox = readReskinUi('StylePresetBox.tsx');
    const previewBox = readReskinUi('PromptPreviewBox.tsx');

    assert.ok(reskinPage.includes('data-reskin-prompt-input="single-composer"'));
    assert.ok(reskinPage.includes('data-reskin-prompt-input="step-design"'));
    assert.ok(reskinPage.includes('data-reskin-prompt-input="step-pose"'));
    assert.ok(repaintPanel.includes('data-reskin-prompt-input="repaint"'));
    assert.ok(explodedPanel.includes('data-reskin-prompt-input="exploded"'));
    assert.ok(batchComposer.includes('data-reskin-prompt-input="batch-composer"'));
    assert.ok(stylePresetBox.includes('data-reskin-prompt-input={promptInputScope}'));

    assert.ok(previewBox.includes('if (isEditingInput || currentlyFocusedInDom || composingInputRef.current)'));
    assert.ok(previewBox.includes('data-reskin-vlm-controls'));
    assert.equal(
      previewBox.includes('Lock Generate buttons and display live reviewing status immediately (even during typing debounce)'),
      false,
      'PromptPreviewBox must not lock or show overlay immediately while user is typing',
    );
  },

  async 'separate skin portrait + uploaded design sheet ALWAYS attaches original skin face anchor on Pose step & faceless dummy head strips template face across all 17 templates'() {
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
      ['reskin-assembly-guide', 'reskin-design-sheet', 'reskin-style-anchor'],
    );
    assert.ok(composerWithOwnDesign.items[0].finalPrompt.includes('原始皮肤特写'));

    const { buildRigPoseFrame, overlayFacelessPoseDummyHead, poseGuideHeadHiddenSlots } = await import('../src/modules/reskin/core/mannequinGuide.ts');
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
      let diffVsFull = 0;
      for (let i = 0; i < faceless.rgba.length; i += 4) {
        if (headlessPose.frame.guide.rgba[i + 3] >= 128) headlessSolid += 1;
        if (faceless.rgba[i + 3] >= 128) facelessSolid += 1;
        const delta = Math.abs(fullPose.frame.guide.rgba[i] - faceless.rgba[i])
          + Math.abs(fullPose.frame.guide.rgba[i + 1] - faceless.rgba[i + 1])
          + Math.abs(fullPose.frame.guide.rgba[i + 2] - faceless.rgba[i + 2])
          + Math.abs(fullPose.frame.guide.rgba[i + 3] - faceless.rgba[i + 3]);
        if (delta > 32) diffVsFull += 1;
      }
      assert.ok(headlessSolid > 500, `${entry.templateId}: body pose must remain visible (${headlessSolid})`);
      assert.ok(facelessSolid > headlessSolid + 400, `${entry.templateId}: faceless Loomis dummy head must be drawn (${facelessSolid} vs ${headlessSolid})`);
      assert.ok(diffVsFull > 500, `${entry.templateId}: template face must be replaced (${diffVsFull})`);
    }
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
});
